import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	respawnDecision,
	shutdownIntentPath,
	startDaemonWatchdog,
	watchdogPidPath,
	watchdogScript,
	writeShutdownIntent,
	POST_RESPAWN_WAIT_MS,
	RESTART_GRACE_MS,
	WATCHDOG_MAX_RESPAWNS,
	WATCHDOG_WINDOW_MS,
} from "../src/core/daemon-watchdog.ts";

describe("respawnDecision", () => {
	test("drops timestamps outside the window", () => {
		const now = 10 * 60_000 + 1;
		const { kept } = respawnDecision([0, now - 1000], { now });
		expect(kept).toEqual([now - 1000]);
	});

	test("allows respawns below the budget", () => {
		const now = 100_000;
		const { allowed } = respawnDecision([now - 1, now - 2], { now });
		expect(allowed).toBe(true);
	});

	test("refuses respawns once the window budget is spent", () => {
		const now = 100_000;
		const stamps = Array.from({ length: WATCHDOG_MAX_RESPAWNS }, (_, i) => now - (i + 1) * 1000);
		const { kept, allowed } = respawnDecision(stamps, { now });
		expect(allowed).toBe(false);
		expect(kept.length).toBe(WATCHDOG_MAX_RESPAWNS);
	});

	test("a full budget outside the window no longer blocks", () => {
		const now = WATCHDOG_WINDOW_MS + 1000;
		const stamps = Array.from({ length: WATCHDOG_MAX_RESPAWNS }, () => 0);
		expect(respawnDecision(stamps, { now }).allowed).toBe(true);
	});
});

describe("watchdogScript", () => {
	test("contains no backticks or template interpolation markers", () => {
		const script = watchdogScript();
		expect(script.includes("`")).toBe(false);
		expect(script.includes("${")).toBe(false);
	});

	function smokeConfig(dir: string) {
		return {
			parentPid: 999999,
			healthzUrl: "http://127.0.0.1:9/healthz",
			argv: [process.execPath, "--version"],
			cwd: dir,
			env: {},
			dataDir: dir,
			shutdownIntentPath: shutdownIntentPath(dir),
			pollMs: 25,
			failThreshold: 1,
			respawnDelayMs: 25,
			maxRespawns: WATCHDOG_MAX_RESPAWNS,
			windowMs: WATCHDOG_WINDOW_MS,
			restartGraceMs: 0,
			postRespawnWaitMs: 25,
		};
	}

	function runScript(dir: string) {
		return Bun.spawn([process.execPath, "-e", watchdogScript(), JSON.stringify(smokeConfig(dir))], {
			cwd: dir,
			stdio: ["ignore", "ignore", "ignore"],
		});
	}

	test("parses as a program and respawns when the parent died without a shutdown intent", async () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-smoke-"));
		const child = runScript(dir);
		try {
			// The watchdog is persistent: it never exits after a respawn, so the test observes the spawn and then
			// stops the script through the same shutdown-intent marker a clean daemon stop writes.
			const deadline = Date.now() + 10_000;
			while (!existsSync(join(dir, ".watchdog", "respawns.json"))) {
				if (Date.now() > deadline) throw new Error("watchdog never recorded a respawn");
				await Bun.sleep(25);
			}
			const respawns = JSON.parse(readFileSync(join(dir, ".watchdog", "respawns.json"), "utf8"));
			expect(respawns.length).toBeGreaterThanOrEqual(1);
			writeFileSync(shutdownIntentPath(dir), JSON.stringify({ pid: 999999, at: Date.now() }));
			const exitCode = await child.exited;
			expect(exitCode).toBe(0);
		} finally {
			try { child.kill(); } catch { /* already gone */ }
			await Bun.sleep(200);
			rmSync(dir, { recursive: true, force: true });
		}
	}, 15_000);

	test("never respawns a cleanly stopped daemon", async () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-smoke-"));
		try {
			mkdirSync(join(dir, ".watchdog"), { recursive: true });
			writeFileSync(shutdownIntentPath(dir), JSON.stringify({ pid: 999999, at: Date.now() }));
			const exitCode = await runScript(dir).exited;
			expect(exitCode).toBe(0);
			expect(existsSync(join(dir, ".watchdog", "respawns.json"))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 15_000);

	test("ignores a stale intent marker a dead generation left behind", async () => {
		// The original unguarded-daemon bug: a restart handoff wrote the intent, the watchdog exited on it, and the
		// next generation's watchdog exited too because the bare file never expired. The marker is pid-scoped now:
		// a file naming any other daemon must be invisible to this watchdog.
		const dir = mkdtempSync(join(tmpdir(), "watchdog-smoke-"));
		const child = runScript(dir);
		try {
			mkdirSync(join(dir, ".watchdog"), { recursive: true });
			writeFileSync(shutdownIntentPath(dir), JSON.stringify({ pid: 111111, at: Date.now() }));
			const deadline = Date.now() + 10_000;
			while (!existsSync(join(dir, ".watchdog", "respawns.json"))) {
				if (Date.now() > deadline) throw new Error("watchdog exited on a foreign generation's intent marker");
				await Bun.sleep(25);
			}
			expect(child.exitCode).toBeNull();
		} finally {
			try { child.kill(); } catch { /* already gone */ }
			await Bun.sleep(200);
			rmSync(dir, { recursive: true, force: true });
		}
	}, 15_000);
});

describe("startDaemonWatchdog", () => {
	test("does not spawn a second watchdog while the recorded one lives", () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-spawn-"));
		try {
			mkdirSync(join(dir, ".watchdog"), { recursive: true });
			writeFileSync(watchdogPidPath(dir), String(process.pid));
			let spawns = 0;
			const fakeSpawn = (() => {
				spawns++;
				return { pid: 12345, unref() {} };
			}) as never;
			const pid = startDaemonWatchdog(
				{ parentPid: process.pid, healthzUrl: "http://x/", argv: ["x"], cwd: dir, env: {}, dataDir: dir },
				{ spawn: fakeSpawn, alive: () => true },
			);
			expect(pid).toBeUndefined();
			expect(spawns).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("spawns when the recorded watchdog is dead and records the new pid", () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-spawn-"));
		try {
			mkdirSync(join(dir, ".watchdog"), { recursive: true });
			writeFileSync(watchdogPidPath(dir), "424242");
			let captured: readonly string[] | undefined;
			const fakeSpawn = ((argv: readonly string[]) => {
				captured = argv;
				return { pid: 12345, unref() {} };
			}) as never;
			const pid = startDaemonWatchdog(
				{ parentPid: process.pid, healthzUrl: "http://x/", argv: ["x"], cwd: dir, env: {}, dataDir: dir },
				{ spawn: fakeSpawn, alive: () => false },
			);
			expect(pid).toBe(12345);
			expect(captured?.[0]).toBe(process.execPath);
			expect(captured?.[1]).toBe("-e");
			expect(readFileSync(watchdogPidPath(dir), "utf8")).toBe("12345");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("a failing spawn is swallowed instead of taking the daemon down", () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-spawn-"));
		try {
			const pid = startDaemonWatchdog(
				{ parentPid: process.pid, healthzUrl: "http://x/", argv: ["x"], cwd: dir, env: {}, dataDir: dir },
				{
					spawn: (() => {
						throw new Error("no spawn");
					}) as never,
				},
			);
			expect(pid).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("writeShutdownIntent", () => {
	test("writes the marker file the watchdog checks, scoped to the daemon's pid", async () => {
		const dir = mkdtempSync(join(tmpdir(), "watchdog-intent-"));
		try {
			await writeShutdownIntent(dir, undefined, 4321);
			const marker = JSON.parse(readFileSync(shutdownIntentPath(dir), "utf8"));
			expect(marker.pid).toBe(4321);
			expect(Number.isSafeInteger(marker.at)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("never throws even when the write fails", async () => {
		await expect(
			writeShutdownIntent(join(tmpdir(), "watchdog-intent-x"), () => Promise.reject(new Error("readonly fs"))),
		).resolves.toBeUndefined();
	});
});

test("grace windows are ordered for this installation's boot time", () => {
	expect(RESTART_GRACE_MS).toBeGreaterThan(60_000);
	expect(POST_RESPAWN_WAIT_MS).toBeGreaterThanOrEqual(60_000);
});
