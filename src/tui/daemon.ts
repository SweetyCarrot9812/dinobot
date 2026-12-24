import { closeSync, openSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { acquireRestartLease } from "../cli/legacy-restart.ts";
import { acquireDaemonLock, DAEMON_LOCKED_EXIT_CODE, DaemonLockError, type DaemonLock } from "../core/daemon-lock.ts";
import { isCompiledBinaryMain } from "../core/daemon-restart.ts";
import type { ManifestConfig } from "../manifest.ts";
import { detectLocale } from "../setup/locale.ts";
import { ApiClient } from "./client.ts";

// Cold plugin/storage initialization can exceed 60 seconds (observed ~140s on Windows).
export const DAEMON_START_TIMEOUT_MS = 180_000;
// OS locks alone do not serialize callers within the same process on POSIX.
const starts = new Map<string, Promise<Daemon>>();

export type Daemon = { readonly client: ApiClient; readonly startedPid?: number; readonly logPath: string };

/**
 * Connect to the daemon of this manifest, starting `dinobot serve` in the background when nothing answers.
 * The daemon owns the SQLite file (single writer), so the TUI never opens storage itself.
 */
export async function ensureDaemon(manifest: ManifestConfig, manifestPath: string): Promise<Daemon> {
	if (manifest.api === undefined) {
		throw new Error(`${manifestPath} has no api section; add \`api: { port: 8786 }\` to use the TUI`);
	}
	const key = resolve(manifest.dataDir);
	const existing = starts.get(key);
	if (existing) return existing;
	const client = new ApiClient(new URL(`http://127.0.0.1:${manifest.api.port}`), resolve(manifest.workspaceRoot ?? process.cwd()), detectLocale());
	const pending = connectDaemon(client, manifest.dataDir, manifestPath);
	starts.set(key, pending);
	try { return await pending; } finally { starts.delete(key); }
}

async function connectDaemon(client: ApiClient, dataDir: string, manifestPath: string): Promise<Daemon> {
	const logPath = daemonLogPath(dataDir);
	if (await client.healthy()) return { client, logPath };

	const deadline = Date.now() + DAEMON_START_TIMEOUT_MS;
	let lease: DaemonLock | undefined;
	let child: Bun.Subprocess | undefined;
	let blockedLock: string | undefined;
	try {
		while (Date.now() < deadline) {
			if (!lease) {
				try { lease = await acquireRestartLease(dataDir); } catch (error) {
					if (!(error instanceof DaemonLockError)) throw error;
					blockedLock = join(dataDir, ".restart", "daemon.lock");
				}
			}
			// Recheck after taking the lease: another starter may have just finished.
			if (await client.healthy()) return { client, logPath, ...(child?.exitCode === null ? { startedPid: child.pid } : {}) };
			if (lease && !child) {
				let available: DaemonLock | undefined;
				try { available = acquireDaemonLock(dataDir); } catch (error) {
					if (!(error instanceof DaemonLockError)) throw error;
					blockedLock = join(dataDir, "daemon.lock");
				}
				if (available) {
					available.release(); // The child, not the TUI, must own the daemon lock.
					blockedLock = undefined;
					child = await spawnDaemon(manifestPath, dataDir);
				}
			}
			if (child && child.exitCode !== null) {
				if (child.exitCode !== DAEMON_LOCKED_EXIT_CODE) break;
				// A direct starter can win between our lock probe and the child's acquire.
				// Wait for that winner; never report the exited loser as the started daemon.
				child = undefined;
				blockedLock = join(dataDir, "daemon.lock");
			}
			await Bun.sleep(100);
		}
	} finally { lease?.release(); }
	const detail = blockedLock
		? `A daemon or startup operation holds ${blockedLock} but remains unhealthy on ${client.base}. Inspect ${logPath} and stop/restart the existing daemon through its original terminal or service manager; no replacement was started.`
		: `dinobot daemon did not come up on ${client.base} (log: ${logPath})`;
	throw new Error(`${detail}\n${await daemonLogTail(dataDir)}\n${reportHint(manifestPath)}`);
}

/** Names the offline report command; it works while the daemon cannot start (ADR 0103). */
export const reportHint = (manifestPath: string) => `To send this failure to the dinobot developer: dinobot report send --trigger daemon-start-failed --config ${JSON.stringify(resolve(manifestPath))}`;

export const daemonLogPath = (dataDir: string) => join(dataDir, "dinobot.log");

/**
 * Start `dinobot serve --config <manifest>` detached, appending to the daemon log. The environment marks it TUI-owned, so a
 * TUI may later restart it (POST /v1/daemon/shutdown); the daemon removes the marker from its own environment.
 */
export async function spawnDaemon(manifestPath: string, dataDir: string): Promise<Bun.Subprocess> {
	await mkdir(dataDir, { recursive: true });
	const log = openSync(daemonLogPath(dataDir), "a");
	try {
		const child = Bun.spawn([...selfCommand(), "serve", "--config", resolve(manifestPath)], {
			stdio: ["ignore", log, log],
			detached: true,
			env: { ...daemonSpawnEnv(), DINOBOT_DAEMON_OWNER: "tui" },
		});
		child.unref();
		return child;
	} finally {
		closeSync(log); // the child holds its own copy
	}
}

/** The last lines of the daemon log, for startup failures. */
export async function daemonLogTail(dataDir: string, lines = 15): Promise<string> {
	return (await readFile(daemonLogPath(dataDir), "utf8").catch(() => "")).split("\n").slice(-lines).join("\n").trim();
}

/** The command that runs this program: the compiled binary itself, or bun plus the entry script. */
function selfCommand(): string[] {
	return isCompiledBinaryMain(Bun.main) ? [process.execPath] : [process.execPath, Bun.main];
}

let userEnvCache: NodeJS.ProcessEnv | undefined;

/**
 * Environment for a spawned daemon. On Windows a starter whose environment predates a persistent
 * (`setx`) variable — a service, a scheduled task or an agent shell — would spawn a daemon that
 * fails its manifest on the missing variables and leaves the server down. Absent keys are filled
 * from the user's persistent environment so the child sees what a normal launch would; the
 * caller's own values always win. Read once per process and best-effort.
 */
function daemonSpawnEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	if (process.platform !== "win32") return env;
	try {
		userEnvCache ??= persistentUserEnv();
		for (const [name, value] of Object.entries(userEnvCache)) if (env[name] === undefined) env[name] = value;
	} catch { /* the child keeps the caller's environment */ }
	return env;
}

function persistentUserEnv(): NodeJS.ProcessEnv {
	const result = Bun.spawnSync([
		"powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		"[Environment]::GetEnvironmentVariables('User') | ConvertTo-Json -Compress",
	], { stdout: "pipe", stderr: "ignore", timeout: 5_000 });
	if (result.exitCode !== 0) return {};
	const parsed: unknown = JSON.parse(result.stdout.toString());
	if (typeof parsed !== "object" || parsed === null) return {};
	return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}
