import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { configure, createRegistry, Harness, MemoryStorage, type Conversation, type Storage } from "@earendil-works/pi-durable";

/**
 * Regression for the production incident of 2026-12-20: a generation aborted mid-tool-call persisted the in-progress
 * partial verbatim, including truncated tool-call arguments (`{"question":""}` manufactured by the streaming JSON
 * parser). That phantom call sat in every later context and the model imitated it. The conversion of a committed
 * partial into the durable aborted entry must strip tool calls entirely: none of them ever entered the tool round.
 */

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

type Opened = { harness: Harness; conversation: Conversation };

type StreamFactory = (options?: { signal?: AbortSignal }) => ReturnType<typeof createAssistantMessageEventStream>;

async function openHarness(streamFactory: StreamFactory): Promise<Opened> {
	const provider = createProvider({
		id: "faux",
		auth: { apiKey: { name: "Faux", resolve: async () => ({ auth: {} }) } },
		models: [{
			id: "faux-1", name: "faux-1", api: "faux", provider: "faux", baseUrl: "http://localhost:0",
			input: ["text"], reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 16384,
		}],
		api: {
			stream: ((_model: unknown, _ctx: unknown, options?: { signal?: AbortSignal }) => streamFactory(options)) as never,
			streamSimple: ((_model: unknown, _ctx: unknown, options?: { signal?: AbortSignal }) => streamFactory(options)) as never,
		},
	});
	const models = createModels();
	models.setProvider(provider as never);
	const harness = await Harness.open(new MemoryStorage() as unknown as Storage, { registry: createRegistry(), models }, context);
	cleanup.push(() => harness.close(context));
	const conversation = await harness.root(context);
	await harness.commit((tx) => configure(tx, conversation.id, { model: { provider: "faux", modelId: "faux-1" } }), context);
	return { harness, conversation };
}

function partialMessage(calls: { id: string; name: string; arguments: Record<string, unknown> }[], text = "") {
	return {
		role: "assistant",
		content: [
			...(text ? [{ type: "text", text }] : []),
			...calls.map((call) => ({ type: "toolCall", ...call })),
		],
		api: "faux",
		provider: "faux",
		model: "faux-1",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse",
		timestamp: Date.now(),
	};
}

async function waitFor(predicate: () => Promise<boolean> | boolean, what: string, timeoutMs = 8000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error(`timed out waiting for ${what}`);
}

test("an aborted generation's truncated tool call is never persisted in the transcript", async () => {
	const streamStarted = Promise.withResolvers<void>();
	const { harness, conversation } = await openHarness((options) => {
		const stream = createAssistantMessageEventStream();
		// Emit a partial mid-stream: text plus a tool call whose truncated arguments are exactly the
		// streaming-parser artifact seen in production. Then hang: the provider never ends the stream.
		const partial = partialMessage([{ id: "call-1", name: "ask", arguments: { question: "" } }], "잠시만요");
		queueMicrotask(() => {
			streamStarted.resolve();
			stream.push({ type: "start", partial: partial as never });
			stream.push({ type: "toolcall_delta", contentIndex: 1, delta: "{\"question\":\"", partial: partial as never });
		});
		options?.signal?.addEventListener("abort", () => {
			const aborted = { ...partial, stopReason: "aborted", errorMessage: "Request aborted" };
			stream.push({ type: "error", reason: "aborted", error: aborted } as never);
			stream.end(aborted as never);
		}, { once: true });
		return stream;
	});

	const submission = await conversation.submit({ type: "input", content: "hello" }, context);
	await streamStarted.promise;
	// Let the throttle commit the partial (PARTIAL_THROTTLE_MS = 100).
	await new Promise((resolve) => setTimeout(resolve, 600));
	// Abort the running conversation, like the daemon abort does.
	await conversation.abort(context);
	await waitFor(async () => {
		const settled = await (await harness.submission(submission.id as never, context))?.status(context);
		return settled?.status === "unanswered";
	}, "submission settles unanswered");

	// The transcript must not contain any tool call from the aborted partial — truncated or not.
	await waitFor(async () => {
		const entries = await conversation.entries({}, 20, undefined, context);
		return entries.items.some((entry) => entry.kind === "pi.assistant");
	}, "aborted assistant entry lands");
	const entries = await conversation.entries({}, 20, undefined, context);
	const assistant = entries.items.filter((entry) => entry.kind === "pi.assistant");
	expect(assistant.length).toBeGreaterThan(0);
	for (const entry of assistant) {
		for (const message of entry.model ?? []) {
			if (!message || message.role !== "assistant") continue;
			const calls = (Array.isArray(message.content) ? message.content : []).filter((block: { type?: string } | null) => block?.type === "toolCall");
			expect(calls).toEqual([]);
		}
	}
	// The surviving text is kept with the aborted marker.
	const aborted = assistant.flatMap((entry) => entry.model ?? []).find((message) => (message as { stopReason?: string } | null)?.stopReason === "aborted");
	expect(aborted).toBeDefined();
	const texts = (aborted!.content as { type: string; text?: string }[]).filter((block) => block.type === "text").map((block) => block.text);
	expect(texts).toContain("잠시만요");
}, 20000);

test("a tool-call-only aborted partial is dropped entirely instead of persisted as a phantom call entry", async () => {
	const streamStarted = Promise.withResolvers<void>();
	const { harness, conversation } = await openHarness((options) => {
		const stream = createAssistantMessageEventStream();
		const partial = partialMessage([{ id: "call-1", name: "ask", arguments: { question: "[온" } }]);
		queueMicrotask(() => {
			streamStarted.resolve();
			stream.push({ type: "start", partial: partial as never });
			stream.push({ type: "toolcall_delta", contentIndex: 0, delta: "{\"question\":\"[온찬", partial: partial as never });
		});
		options?.signal?.addEventListener("abort", () => {
			const aborted = { ...partial, stopReason: "aborted", errorMessage: "Request aborted" };
			stream.push({ type: "error", reason: "aborted", error: aborted } as never);
			stream.end(aborted as never);
		}, { once: true });
		return stream;
	});
	const submission = await conversation.submit({ type: "input", content: "hello" }, context);
	await streamStarted.promise;
	await new Promise((resolve) => setTimeout(resolve, 600));
	await conversation.abort(context);
	await waitFor(async () => {
		const settled = await (await harness.submission(submission.id as never, context))?.status(context);
		return settled?.status === "unanswered";
	}, "submission settles unanswered");
	const entries = await conversation.entries({}, 20, undefined, context);
	for (const entry of entries.items.filter((item) => item.kind === "pi.assistant")) {
		for (const message of entry.model ?? []) {
			if (!message || message.role !== "assistant") continue;
			const calls = (Array.isArray(message.content) ? message.content : []).filter((block: { type?: string } | null) => block?.type === "toolCall");
			expect(calls).toEqual([]);
		}
	}
}, 20000);
