import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Supervisor-less crash recovery (Windows has no systemd/launchd equivalent here).
 *
 * When the daemon is up it spawns a detached `bun -e` watchdog process that polls /healthz. The watchdog is
 * persistent: it never exits after a respawn. That is safe because the daemon lock makes every respawn idempotent —
 * while any daemon (or an update handoff successor) is alive, a spawned duplicate loses the lock and exits by itself.
 * A respawned or updated daemon calling startDaemonWatchdog finds the living watchdog in the pid file and adds no
 * second one. The watchdog never respawns after the daemon wrote the shutdown-intent marker or beyond a bounded
 * respawn budget per window, and it exits when the daemon stops cleanly.
 *
 * The watchdog script is embedded as a string so the same mechanism works for compiled binaries, which cannot be
 * re-launched as `bun <ts file>`. It must stay free of backticks and template interpolation because it is embedded in
 * a template literal.
 */

export const WATCHDOG_POLL_MS = 15_000;
export const WATCHDOG_FAIL_THRESHOLD = 3;
export const WATCHDOG_RESPAWN_DELAY_MS = 60_000;
export const WATCHDOG_MAX_RESPAWNS = 3;
export const WATCHDOG_WINDOW_MS = 10 * 60_000;
/** Grace period for an update handoff successor to boot before the watchdog may act. */
export const RESTART_GRACE_MS = 2 * 60_000;
export const POST_RESPAWN_WAIT_MS = 90_000;

export function watchdogDir(dataDir: string): string {
	return join(dataDir, ".watchdog");
}

export function watchdogPidPath(dataDir: string): string {
	return join(watchdogDir(dataDir), "pid");
}

export function shutdownIntentPath(dataDir: string): string {
	return join(watchdogDir(dataDir), "shutdown-intent");
}

export function respawnDecision(
	timestamps: readonly number[],
	options: { now: number; windowMs?: number; maxRespawns?: number },
): { readonly kept: readonly number[]; readonly allowed: boolean } {
	const windowMs = options.windowMs ?? WATCHDOG_WINDOW_MS;
	const maxRespawns = options.maxRespawns ?? WATCHDOG_MAX_RESPAWNS;
	const kept = timestamps.filter((stamp) => options.now - stamp < windowMs);
	return { kept, allowed: kept.length < maxRespawns };
}

// Embedded watchdog entrypoint; exactly one JSON config argument. Never introduce backticks or template
// interpolation here: this string is itself embedded in a template literal.
export function watchdogScript(): string {
	return [
		"const cfg=JSON.parse(process.argv[1]);",
		"const fs=require('node:fs');",
		"const path=require('node:path');",
		"function alive(pid){try{process.kill(pid,0);return true;}catch(e){return e&&e.code==='EPERM';}}",
		"function readJson(p){try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch{return null;}}",
		"function writeJson(p,v){try{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(v),{mode:0o600});}catch{}}",
		"function restartStamp(){try{const n=Number(fs.readFileSync(path.join(cfg.dataDir,'.restart','last-restart'),'utf8').trim());return Number.isSafeInteger(n)?n:0;}catch{return 0;}}",
		"async function health(){try{const r=await fetch(cfg.healthzUrl,{signal:AbortSignal.timeout(5000)});return r.ok;}catch{return false;}}",
		"const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));",
		"let fails=0;",
		"for(;;){",
		"  await sleep(cfg.pollMs);",
		"  let intent=false;",
		"  try{const im=JSON.parse(fs.readFileSync(cfg.shutdownIntentPath,'utf8'));intent=!!im&&im.pid===cfg.parentPid;}catch{}",
		"  if(intent) process.exit(0);",
		"  if(Date.now()-restartStamp()<cfg.restartGraceMs){fails=0;continue;}",
		"  const parentAlive=alive(cfg.parentPid);",
		"  if(await health()){fails=0;continue;}",
		"  if(parentAlive){fails++;if(fails<cfg.failThreshold)continue;}",
		"  fails=0;",
		"  const statePath=path.join(cfg.dataDir,'.watchdog','respawns.json');",
		"  const now=Date.now();",
		"  const prior=(readJson(statePath)||[]).filter((t)=>now-t<cfg.windowMs);",
		"  if(prior.length>=cfg.maxRespawns) continue;",
		"  await sleep(cfg.respawnDelayMs);",
		"  try{const vm=JSON.parse(fs.readFileSync(cfg.shutdownIntentPath,'utf8'));if(vm&&vm.pid===cfg.parentPid)process.exit(0);}catch{}",
		"  if(await health()) continue;",
		"  prior.push(now);writeJson(statePath,prior);",
		"  try{",
		"    const out=path.join(cfg.dataDir,'watchdog-daemon.out.log');",
		"    const err=path.join(cfg.dataDir,'watchdog-daemon.err.log');",
		"    const outFd=fs.openSync(out,'a');const errFd=fs.openSync(err,'a');",
		"    const child=Bun.spawn(cfg.argv,{cwd:cfg.cwd,env:Object.assign({},process.env,cfg.env),stdio:['ignore',outFd,errFd],detached:true,windowsHide:true});",
		"    child.unref();",
		"    await sleep(cfg.postRespawnWaitMs);",
		"  }catch(e){}",
		"}",
	].join("\n");
}

export type WatchdogConfig = {
	readonly parentPid: number;
	readonly healthzUrl: string;
	readonly argv: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
	readonly dataDir: string;
	readonly shutdownIntentPath: string;
	readonly pollMs: number;
	readonly failThreshold: number;
	readonly respawnDelayMs: number;
	readonly maxRespawns: number;
	readonly windowMs: number;
	readonly restartGraceMs: number;
	readonly postRespawnWaitMs: number;
};

export type SpawnedChild = { readonly pid: number; unref(): void };

export function buildWatchdogConfig(options: {
	parentPid: number;
	healthzUrl: string;
	argv: readonly string[];
	cwd: string;
	env: Readonly<Record<string, string>>;
	dataDir: string;
}): WatchdogConfig {
	return {
		parentPid: options.parentPid,
		healthzUrl: options.healthzUrl,
		argv: options.argv,
		cwd: options.cwd,
		env: options.env,
		dataDir: options.dataDir,
		shutdownIntentPath: shutdownIntentPath(options.dataDir),
		pollMs: WATCHDOG_POLL_MS,
		failThreshold: WATCHDOG_FAIL_THRESHOLD,
		respawnDelayMs: WATCHDOG_RESPAWN_DELAY_MS,
		maxRespawns: WATCHDOG_MAX_RESPAWNS,
		windowMs: WATCHDOG_WINDOW_MS,
		restartGraceMs: RESTART_GRACE_MS,
		postRespawnWaitMs: POST_RESPAWN_WAIT_MS,
	};
}

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export function startDaemonWatchdog(
	options: Parameters<typeof buildWatchdogConfig>[0],
	injected: { spawn?: typeof Bun.spawn; alive?: (pid: number) => boolean } = {},
): number | undefined {
	const alive = injected.alive ?? processAlive;
	try {
		const pidFile = watchdogPidPath(options.dataDir);
		try {
			const prior = Number(readFileSync(pidFile, "utf8").trim());
			if (Number.isSafeInteger(prior) && prior > 0 && alive(prior)) return undefined;
		} catch { /* no prior watchdog */ }
		mkdirSync(watchdogDir(options.dataDir), { recursive: true });
		const config = buildWatchdogConfig(options);
		const spawn = injected.spawn ?? Bun.spawn;
		const child = spawn([process.execPath, "-e", watchdogScript(), JSON.stringify(config)], {
			cwd: options.cwd,
			stdio: ["ignore", "ignore", "ignore"],
			detached: true,
			windowsHide: true,
		}) as unknown as SpawnedChild;
		child.unref();
		writeFileSync(pidFile, String(child.pid), { mode: 0o600 });
		return child.pid;
	} catch {
		return undefined;
	}
}

export async function writeShutdownIntent(dataDir: string, write: (path: string, content: string) => Promise<unknown> = (p, c) => writeFile(p, c, { mode: 0o600 }), pid: number = process.pid): Promise<void> {
	try {
		mkdirSync(watchdogDir(dataDir), { recursive: true });
		// The marker names the daemon that wrote it. A bare file is not enough: a restart handoff or a kill during
		// shutdown can leave the file behind, and only the watchdog of that exact daemon may act on it — a later
		// generation's watchdog must ignore it instead of exiting unguarded.
		await write(shutdownIntentPath(dataDir), JSON.stringify({ pid, at: Date.now() }));
	} catch { /* shutdown must not fail on a marker */ }
}
