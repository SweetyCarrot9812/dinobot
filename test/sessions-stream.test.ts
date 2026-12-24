import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Commands } from "../src/commands/index.ts";
import { openBot, type Bot } from "../src/core/bot.ts";
import type { SessionsSnapshot } from "../src/core/sessions.ts";
import { startClientApi } from "../src/api/server.ts";
import { ApiClient } from "../src/tui/client.ts";

const commands: Commands = { list: () => [], find: () => undefined, answer: () => false, run() { throw new Error("commands unused"); } };

async function fixture() {
	const dir = await mkdtemp(join(tmpdir(), "sessions-stream-"));
	const bot = await openBot({
		storage: await openNodeSqliteStorage(join(dir, "bot.sqlite")),
		models: createModels(),
		defaultModel: { provider: "unused", modelId: "unused" },
		toolMode: "direct",
		plugins: [],
	}, context);
	const api = startClientApi(bot, 0, context, commands);
	return {
		bot,
		api,
		async close() {
			await api.stop();
			await bot.close(context);
			await rm(dir, { recursive: true, force: true });
		},
	};
}

/** Pause one snapshot at the selected document read. By default hold the first await in listThreads. */
function holdFirstRead(bot: Bot, kind = "dinobot.threads") {
	const harness = bot.harness as unknown as { snapshot: (...args: unknown[]) => Promise<unknown> };
	const original = harness.snapshot;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let armed = true;
	let requested = false;
	harness.snapshot = function (this: unknown, ...args: unknown[]) {
		const token = args[0] as { definition?: { kind?: string } } | undefined;
		if (armed && token?.definition?.kind === kind) {
			armed = false;
			requested = true;
			return gate.then(() => original.apply(this, args));
		}
		return original.apply(this, args);
	};
	return { release: () => release(), requested: () => requested };
}

/** Count sessionsSnapshot computations: each one reads the session index exactly once. */
function countSnapshotReads(bot: Bot) {
	const index = bot.index;
	const original = index.latest;
	let calls = 0;
	index.latest = (conversationIds) => {
		calls++;
		return original(conversationIds);
	};
	return () => calls;
}

async function note(bot: Bot, conversationId: ConversationId, text: string) {
	await bot.harness.commit(async (tx) => {
		await tx.appendEntry(conversationId, {
			kind: "pi.user",
			model: [{ role: "user", content: text, timestamp: Date.now() }],
			data: { text },
		});
	}, context);
}

async function waitFor(check: () => boolean, ms = 4000) {
	for (let i = 0; i < ms / 5 && !check(); i++) await Bun.sleep(5);
	expect(check()).toBe(true);
}

test("sessions events share one refresh per commit across clients and detach independently", async () => {
	const { bot, api, close } = await fixture();
	const conversation = await bot.conversation("tui", "shared", context);
	const reads = countSnapshotReads(bot);
	const clients = Array.from({ length: 3 }, () => {
		const abort = new AbortController();
		const seen: SessionsSnapshot[] = [];
		const stream = new ApiClient(api.url).sessionsEvents((snapshot) => { seen.push(snapshot); }, abort.signal);
		return { abort, seen, stream };
	});
	try {
		await waitFor(() => clients.every((client) => client.seen.length === 1));
		const initial = reads();
		await note(bot, conversation.id, "first");
		await waitFor(() => clients.every((client) => client.seen.length === 2));
		expect(reads() - initial).toBe(1);
		for (const client of clients) expect(client.seen[1]?.sessions[0]?.lastText).toBe("first");

		const [left, ...remaining] = clients;
		left!.abort.abort();
		await left!.stream.catch(() => {});
		await note(bot, conversation.id, "second");
		await waitFor(() => remaining.every((client) => client.seen.length === 3));
		expect(reads() - initial).toBe(2);
		expect(left!.seen).toHaveLength(2);
		for (const client of remaining) expect(client.seen[2]?.sessions[0]?.lastText).toBe("second");

		for (const client of remaining) client.abort.abort();
		await Promise.allSettled(remaining.map((client) => client.stream));
		await Bun.sleep(150);
		await note(bot, conversation.id, "nobody listening");
		await Bun.sleep(400);
		expect(reads() - initial).toBe(2);
	} finally {
		for (const client of clients) client.abort.abort();
		await Promise.allSettled(clients.map((client) => client.stream));
		await close();
	}
}, 15000);

test("a client joining a pending snapshot never receives the pre-join state", async () => {
	const { bot, api, close } = await fixture();
	const conversation = await bot.conversation("tui", "join", context);
	await note(bot, conversation.id, "before");
	// The index is already captured by the time the first live document is read.
	const gate = holdFirstRead(bot, "pi.live");
	const abort = new AbortController();
	const client = new ApiClient(api.url);
	const first: SessionsSnapshot[] = [];
	const late: SessionsSnapshot[] = [];
	const streams = [client.sessionsEvents((snapshot) => { first.push(snapshot); }, abort.signal)];
	try {
		await waitFor(gate.requested);
		await note(bot, conversation.id, "after");
		streams.push(client.sessionsEvents((snapshot) => { late.push(snapshot); }, abort.signal));
		await Bun.sleep(100);
		gate.release();
		await waitFor(() => late.length > 0 && first.at(-1)?.sessions[0]?.lastText === "after");
		expect(late[0]?.sessions[0]?.lastText).toBe("after");
		expect(first[0]?.sessions[0]?.lastText).toBe("before");
	} finally {
		gate.release();
		abort.abort();
		await Promise.allSettled(streams);
		await close();
	}
}, 15000);

// Regression: the old running = running.then(...) chain queued one recomputation per
// debounced notification, so commits landing during a slow snapshot each cost a full pass.
test("sessions events coalesce notifications into one follow-up snapshot", async () => {
	const { bot, api, close } = await fixture();
	const conversation = await bot.conversation("tui", "stream", context);
	const gate = holdFirstRead(bot);
	const reads = countSnapshotReads(bot);
	const abort = new AbortController();
	const seen: SessionsSnapshot[] = [];
	const stream: Promise<void> = new ApiClient(api.url).sessionsEvents((snapshot) => { seen.push(snapshot); }, abort.signal);
	try {
		await waitFor(gate.requested);
		// Three commit notifications, each separated by more than the 250ms debounce,
		// all landing while the first snapshot is still held pending.
		for (const text of ["one", "two", "three"]) {
			await note(bot, conversation.id, text);
			await Bun.sleep(300);
		}
		gate.release();
		await waitFor(() => reads() >= 2 && seen.length === 1);
		// Let any wrongly queued recomputations drain before counting.
		await Bun.sleep(500);
		// First pass plus exactly one coalesced follow-up; the chained implementation ran four.
		expect(reads()).toBe(2);
		expect(seen).toHaveLength(1);
		// The delivered frame is the state after all three commits, not an intermediate one.
		expect(seen[0]!.sessions.find((session) => session.thread === "tui:stream")?.lastText).toBe("three");
	} finally {
		abort.abort();
		await stream.catch(() => {});
		gate.release();
		await close();
	}
}, 15000);

// A burst of commits landing while a pass is in flight must still wait out the
// 250ms debounce before the follow-up pass starts; an immediate dirty flag would
// recompute within milliseconds of the in-flight pass ending.
test("commit bursts during an in-flight pass wait for the debounce", async () => {
	const { bot, api, close } = await fixture();
	const conversation = await bot.conversation("tui", "debounce", context);
	const gate = holdFirstRead(bot);
	const reads = countSnapshotReads(bot);
	const abort = new AbortController();
	const seen: SessionsSnapshot[] = [];
	const stream: Promise<void> = new ApiClient(api.url).sessionsEvents((snapshot) => { seen.push(snapshot); }, abort.signal);
	try {
		await waitFor(gate.requested);
		const started = performance.now();
		// Three commits inside one debounce window, all while the first pass is held.
		for (const text of ["b1", "b2", "b3"]) await note(bot, conversation.id, text);
		// Let the in-flight pass finish while its debounce timer is still pending.
		await Bun.sleep(50);
		gate.release();
		await waitFor(() => reads() >= 2);
		const elapsed = performance.now() - started;
		expect(elapsed).toBeGreaterThanOrEqual(200);
		expect(reads()).toBe(2);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.sessions.find((session) => session.thread === "tui:debounce")?.lastText).toBe("b3");
	} finally {
		abort.abort();
		await stream.catch(() => {});
		gate.release();
		await close();
	}
}, 15000);

test("cancelling during a pending snapshot starts no follow-up and enqueues nothing", async () => {
	const { bot, api, close } = await fixture();
	const conversation = await bot.conversation("tui", "cancel", context);
	const gate = holdFirstRead(bot);
	const reads = countSnapshotReads(bot);
	const abort = new AbortController();
	const seen: SessionsSnapshot[] = [];
	const stream: Promise<void> = new ApiClient(api.url).sessionsEvents((snapshot) => { seen.push(snapshot); }, abort.signal);
	try {
		await waitFor(gate.requested);
		await note(bot, conversation.id, "pending");
		await Bun.sleep(300);
		abort.abort();
		await stream.catch(() => {});
		await Bun.sleep(150);
		gate.release();
		await Bun.sleep(400);
		// The in-flight pass finished but was the only computation; its result was dropped.
		expect(reads()).toBe(1);
		expect(seen).toHaveLength(0);
	} finally {
		abort.abort();
		await stream.catch(() => {});
		gate.release();
		await close();
	}
}, 15000);
