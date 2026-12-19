import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { type Bot, openBot } from "../src/core/bot.ts";
import { staleBusyCandidates } from "../src/core/session-watchdog.ts";
import type { InboundMessage } from "../src/channels/types.ts";

/**
 * The stale-busy watchdog is the last-resort cleanup for wedged generations (2026-12-20 incident: a thread showed
 * `generating` for 24 hours). The candidate selection is the safety-critical part: only a busy thread with no running
 * tool, no queued input, no live subagent and no durable activity within the window may be aborted — anything making
 * progress or waiting on a human must be left alone.
 */

const context = BACKGROUND_CONTEXT;
let dir: string | undefined;
const open: Bot[] = [];
afterEach(async () => {
	for (const bot of open.splice(0)) await bot.close(context);
	if (dir !== undefined) await rm(dir, { recursive: true, force: true });
	dir = undefined;
});

async function startBot() {
	dir ??= await mkdtemp(join(tmpdir(), "dinobot-watchdog-"));
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	const models = createModels();
	models.setProvider(faux.provider);
	const bot = await openBot(
		{
			storage: await openNodeSqliteStorage(join(dir, "bot.sqlite")),
			models,
			defaultModel: { provider: "faux", modelId: "faux-1" },
			toolMode: "direct",
			plugins: [],
		},
		context,
	);
	open.push(bot);
	return { bot, faux };
}

function message(threadKey: string, messageId: string, text: string): InboundMessage {
	return { channel: "test", threadKey, messageId, userId: "U1", text };
}

test("an idle thread and a freshly active thread are never stale candidates", async () => {
	const { bot, faux } = await startBot();
	faux.setResponses([fauxAssistantMessage("quick answer")]);
	const reply = await bot.handle(message("fresh", "m1", "hi"), context);
	expect((reply as { text?: string }).text ?? "").toContain("quick answer");
	const now = Date.now();
	// The answered thread is idle: never a candidate at any age.
	expect(await staleBusyCandidates(bot.harness, bot.index, context, now + 10 * 60 * 60 * 1000, 45 * 60 * 1000)).toEqual([]);
});

test("a wedged busy thread becomes a candidate only after the stale window, and active threads never do", async () => {
	const { bot, faux } = await startBot();
	const started = Promise.withResolvers<void>();
	faux.setResponses([
		// The wedged generation: hangs forever, honoring abort only when it comes.
		(_transcript: unknown, options?: { signal?: AbortSignal }) => {
			started.resolve();
			return new Promise((resolve) => options?.signal?.addEventListener("abort", () => resolve(fauxAssistantMessage("", { stopReason: "aborted" })), { once: true }));
		},
	]);
	void bot.handle(message("wedged", "m1", "hang"), context).catch(() => {});
	await started.promise;
	// Let the user input commit so the index has an activity record.
	await new Promise((resolve) => setTimeout(resolve, 400));
	const submitted = Date.now();

	// Inside the window: not stale.
	expect(await staleBusyCandidates(bot.harness, bot.index, context, submitted + 44 * 60 * 1000, 45 * 60 * 1000)).toEqual([]);
	// Past the window: the wedged thread is the candidate.
	const candidates = await staleBusyCandidates(bot.harness, bot.index, context, submitted + 46 * 60 * 1000, 45 * 60 * 1000);
	expect(candidates.map((candidate) => candidate.thread)).toEqual(["test:wedged"]);

	// Clean up the hung turn so the bot can close.
	const conversation = await bot.conversation("test", "wedged", context);
	await conversation.abort(context);
}, 15000);
