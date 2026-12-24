import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireRestartLease } from "../src/cli/legacy-restart.ts";
import { acquireDaemonLock, DAEMON_LOCKED_EXIT_CODE } from "../src/core/daemon-lock.ts";
import { DISABLED_MEMORY } from "../src/core/memory/config.ts";
import type { Manifest } from "../src/manifest.ts";
import { ApiClient } from "../src/tui/client.ts";
import { ensureDaemon } from "../src/tui/daemon.ts";

let dataDir: string;
const children: Bun.Subprocess[] = [];
const lockModule = fileURLToPath(new URL("../src/core/daemon-lock.ts", import.meta.url));

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "tui-daemon-start-"));
});

afterEach(async () => {
	mock.restore();
	for (const child of children.splice(0)) {
		child.kill();
		await child.exited;
	}
	await rm(dataDir, { recursive: true, force: true });
});

function manifest(): Manifest {
	return {
		enabled: false, dataDir, model: { provider: "openai", modelId: "gpt-4o-mini" },
		memory: DISABLED_MEMORY, toolMode: "direct", promptProfile: "full", providers: [],
		api: { port: 18786 }, channels: [], plugins: [], agents: [], commands: { disabled: [] },
	};
}

async function bounded<T>(pending: Promise<T>, ms = 3_000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			pending,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("Operation did not settle before the test deadline")), ms);
			}),
		]);
	} finally { clearTimeout(timer); }
}

/** The ready line is emitted only after a different process owns the actual SQLite lock. */
async function holdLock(directory: string) {
	await mkdir(directory, { recursive: true });
	const child = Bun.spawn([process.execPath, "-e", `
		import { acquireDaemonLock } from ${JSON.stringify(lockModule)};
		const lock = acquireDaemonLock(${JSON.stringify(directory)});
		console.log("ready");
		await Bun.stdin.text();
		lock.release();
	`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
	children.push(child);
	const reader = child.stdout.getReader();
	try {
		const ready = await bounded(reader.read());
		expect(new TextDecoder().decode(ready.value)).toBe("ready\n");
	} finally { reader.releaseLock(); }
	return child;
}

function fastDeadline() {
	let now = 0;
	spyOn(Date, "now").mockImplementation(() => now);
	spyOn(Bun, "sleep").mockImplementation(async () => { now += 5_000; });
}

test("healthy returns false when a listener never sends response headers", async () => {
	// Given a real HTTP listener that accepts the request but never responds.
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch: () => new Promise<Response>(() => {}),
	});
	try {
		const client = new ApiClient(server.url);
		// When probing health, then the request settles without an external cancellation.
		expect(await bounded(client.healthy())).toBe(false);
	} finally { await server.stop(true); }
});

test.each([{ status: 200, healthy: true }, { status: 503, healthy: false }])("healthy reflects HTTP status $status", async ({ status, healthy }) => {
	// Given a real health endpoint with the selected status.
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status }) });
	try {
		const client = new ApiClient(server.url);
		// When probing health, then report the HTTP status.
		expect(await client.healthy()).toBe(healthy);
	} finally { await server.stop(true); }
});

test("ensureDaemon does not spawn when the dataDir lock holder remains unhealthy", async () => {
	// Given a different process owning the daemon lock and no healthy API.
	await holdLock(dataDir);
	fastDeadline();
	spyOn(ApiClient.prototype, "healthy").mockResolvedValue(false);
	const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("Unexpected replacement"); });
	// When attaching, then it fails with recovery guidance without starting a replacement.
	const result: unknown = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml")).catch((error: unknown) => error);
	expect(result).toBeInstanceOf(Error);
	if (!(result instanceof Error)) throw new Error("Expected startup failure");
	expect(result.message).toContain(join(dataDir, "daemon.lock"));
	expect(result.message).toContain("dinobot.log");
	expect(result.message).toMatch(/restart|stop/i);
	expect(spawn).not.toHaveBeenCalled();
});

test("ensureDaemon waits for a starting lock holder to become healthy without spawning", async () => {
	// Given an existing lock holder which is still starting.
	await holdLock(dataDir);
	fastDeadline();
	let probes = 0;
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => ++probes >= 3);
	const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("Unexpected replacement"); });
	// When it becomes healthy, then attach to it rather than replace it.
	const result = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"));
	expect(result.startedPid).toBeUndefined();
	expect(spawn).not.toHaveBeenCalled();
});

test("ensureDaemon tolerates a 140-second cold startup without replacing the lock holder", async () => {
	await holdLock(dataDir);
	fastDeadline();
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => Date.now() >= 140_000);
	const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("Unexpected replacement"); });
	const result = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"));
	expect(result.startedPid).toBeUndefined();
	expect(Date.now()).toBeGreaterThanOrEqual(140_000);
	expect(spawn).not.toHaveBeenCalled();
});

test("ensureDaemon respects another process holding the restart/start lease", async () => {
	// Given a startup operation which owns the existing restart lease.
	await holdLock(join(dataDir, ".restart"));
	fastDeadline();
	let probes = 0;
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => ++probes >= 3);
	const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("Unexpected replacement"); });
	// When that operation becomes healthy, then attach without launching a duplicate.
	const result = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"));
	expect(result.startedPid).toBeUndefined();
	expect(spawn).not.toHaveBeenCalled();
});

test("concurrent ensureDaemon calls start exactly one child when no daemon exists", async () => {
	// Given no daemon or held lock, and a real child object that remains alive.
	const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text()"], { stdin: "pipe" });
	children.push(child);
	const spawn = spyOn(Bun, "spawn").mockReturnValue(child);
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => spawn.mock.calls.length > 0);
	spyOn(Bun, "sleep").mockResolvedValue();
	// When four callers attach concurrently, then all share one successful startup.
	const results = await Promise.all(Array.from({ length: 4 }, () => ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"))));
	expect(spawn).toHaveBeenCalledTimes(1);
	expect(results.map(result => result.startedPid)).toEqual(Array(4).fill(child.pid));
	// Both existing locks must be released by the successful startup.
	const lease = await acquireRestartLease(dataDir);
	lease.release();
	const lock = acquireDaemonLock(dataDir);
	lock.release();
});

test("ensureDaemon releases the startup lease after a spawn failure", async () => {
	// Given no daemon and a failed child launch.
	spyOn(ApiClient.prototype, "healthy").mockResolvedValue(false);
	const failure = new Error("spawn failed");
	spyOn(Bun, "spawn").mockImplementation(() => { throw failure; });
	// When startup fails, then its lease remains available to the next operation.
	await expect(ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"))).rejects.toBe(failure);
	const lease = await acquireRestartLease(dataDir);
	lease.release();
});

test("ensureDaemon waits for its own cold child for 140 seconds", async () => {
	const child = Bun.spawn([process.execPath, "-e", "await Bun.stdin.text()"], { stdin: "pipe" });
	children.push(child);
	fastDeadline();
	const spawn = spyOn(Bun, "spawn").mockReturnValue(child);
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => Date.now() >= 140_000);
	const result = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"));
	expect(result.startedPid).toBe(child.pid);
	expect(spawn).toHaveBeenCalledTimes(1);
});

test("ensureDaemon attaches to the winning starter when its child loses the daemon lock", async () => {
	const child = Bun.spawn([process.execPath, "-e", `process.exit(${DAEMON_LOCKED_EXIT_CODE})`]);
	await child.exited;
	fastDeadline();
	const spawn = spyOn(Bun, "spawn").mockReturnValue(child);
	let probes = 0;
	spyOn(ApiClient.prototype, "healthy").mockImplementation(async () => ++probes >= 3);
	const result = await ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"));
	expect(result.startedPid).toBeUndefined();
	expect(spawn).toHaveBeenCalledTimes(1);
});

test("ensureDaemon still fails immediately when its child exits for a non-lock error", async () => {
	const child = Bun.spawn([process.execPath, "-e", "process.exit(1)"]);
	await child.exited;
	fastDeadline();
	const spawn = spyOn(Bun, "spawn").mockReturnValue(child);
	spyOn(ApiClient.prototype, "healthy").mockResolvedValue(false);
	await expect(ensureDaemon(manifest(), join(dataDir, "dinobot.yaml"))).rejects.toThrow("did not come up");
	expect(Date.now()).toBe(0);
	expect(spawn).toHaveBeenCalledTimes(1);
});
