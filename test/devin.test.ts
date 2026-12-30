import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Context, type StreamOptions } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { watchConversation } from "../src/core/conversation-observer.ts";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { create, fromBinary, toBinary } from "@oh-my-pi/pi-catalog/discovery/protobuf";
import { GetUserJwtRequestSchema, GetUserJwtResponseSchema, GetChatMessageRequestSchema, GetChatMessageResponseSchema, ModelUsageStatsSchema, ChatToolCallSchema, type GetChatMessageRequest, type GetChatMessageResponse } from "@oh-my-pi/pi-catalog/discovery/devin-proto";
import { devinProvider, SWE_2_1, SWE_2_FLASH, SWE_2 } from "../src/auth/devin.ts";
import { createBotModels, loginProvider, openAuth, openCredentialFile } from "../src/auth/index.ts";
import { openBot } from "../src/core/bot.ts";
import { ChatState } from "../src/tui/state.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const context: Context = { systemPrompt: "Be precise", messages: [{ role: "user", content: "hello", timestamp: 1 }] };

function frame(payload: Uint8Array, flag = 0) {
	const result = Buffer.alloc(5 + payload.length);
	result[0] = flag;
	result.writeUInt32BE(payload.length, 1);
	result.set(payload, 5);
	return result;
}

/** Real installed protobuf and Connect parser; injected HTTP never accesses a live credential/network. */
function wire(chunks: Partial<GetChatMessageResponse>[] = [{ deltaText: "hello" }], options: { completionUsage?: boolean; frameDelayMs?: number } = {}) {
	const requests: GetChatMessageRequest[] = [];
	const authKeys: string[] = [];
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith("/GetUserJwt")) {
			const req = fromBinary(GetUserJwtRequestSchema, new Uint8Array(init!.body as Uint8Array));
			authKeys.push(req.metadata!.apiKey);
			return new Response(toBinary(GetUserJwtResponseSchema, create(GetUserJwtResponseSchema, { userJwt: "fixture-jwt" })));
		}
		expect(url).toBe(SWE_2.baseUrl + "/exa.api_server_pb.ApiServerService/GetChatMessage");
		const body = Buffer.from(init!.body as Uint8Array);
		requests.push(fromBinary(GetChatMessageRequestSchema, gunzipSync(body.subarray(5))));
		const completionUsage = create(ModelUsageStatsSchema, { inputTokens: 5n, outputTokens: 2n, cacheReadTokens: 1n, cacheWriteTokens: 0n });
		const frames = chunks.map((chunk, index) => {
			const completed = options.completionUsage !== false && index === chunks.length - 1 && chunk.usage === undefined ? { ...chunk, usage: completionUsage } : chunk;
			return frame(toBinary(GetChatMessageResponseSchema, create(GetChatMessageResponseSchema, completed)));
		});
		frames.push(frame(new TextEncoder().encode("{}"), 2));
		const frameDelayMs = options.frameDelayMs;
		if (frameDelayMs === undefined) return new Response(Buffer.concat(frames), { headers: { "content-type": "application/connect+proto" } });
		let index = 0;
		const bodyStream = new ReadableStream<Uint8Array>({
			async pull(controller) {
				if (index >= frames.length) { controller.close(); return; }
				await Bun.sleep(frameDelayMs);
				controller.enqueue(frames[index++]!);
			},
		});
		return new Response(bodyStream, { headers: { "content-type": "application/connect+proto" } });
	}) as unknown as typeof fetch;
	return { fetcher, requests, authKeys };
}

test("Devin login maps to native SWE-2 provider and availability requires auth", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	const models = createBotModels({ credentials });
	expect(loginProvider({ id: "devin", name: "Devin" })).toMatchObject({ storeAs: "devin", modelProvider: "devin" });
	expect(models.getModel("devin", "swe-2")).toMatchObject({ api: "devin-agent", name: "SWE-2" });
	expect(models.getModel("devin", "swe-2-1")).toMatchObject({ api: "devin-agent", name: "SWE-2.1" });
	expect(models.getModel("devin", "gpt-6-1-sol")).toBeUndefined();
	expect(models.getModel("openai-codex", "gpt-6.1-sol")).toBeDefined();
	expect(models.getModel("openai", "gpt-6.1-sol")).toBeDefined();
	const savedEnv = process.env.DEVIN_API_KEY; process.env.DEVIN_API_KEY = "ignored-paid-key";
	try {
		expect(await models.getAvailable("devin")).toEqual([]);
		await credentials.addAccount("devin", { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 60_000, loginProvider: "devin" });
		expect((await models.getAvailable("devin")).map(model => model.id)).toEqual(["swe-2-1", "swe-2", "swe-2-flash"]);
		expect((await models.getAuth("devin"))?.auth).toEqual({ apiKey: "fixture-access" });
		const fixture = wire();
		const result = await models.completeSimple(models.getModel("devin", "swe-2")!, context, { fetch: fixture.fetcher });
		expect(result.stopReason).toBe("stop");
		expect(fixture.authKeys).toEqual(["devin-session-token$fixture-access"]);
	} finally { if (savedEnv === undefined) delete process.env.DEVIN_API_KEY; else process.env.DEVIN_API_KEY = savedEnv; }
});

test("the normal login provider list includes Devin", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-login-")); dirs.push(dir);
	const providers = await openAuth(dir).providers();
	expect(providers.find(provider => provider.id === "devin")).toMatchObject({ modelProvider: "devin" });
});

test("stored API keys do not authorize the auth-only Devin provider", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-api-key-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "api_key", key: "paid-api-key" });
	const models = createBotModels({ credentials });
	expect(await models.getAvailable("devin")).toEqual([]);
});

test("session rejection never retries as a bare API key", async () => {
	const keys: string[] = [];
	const stream = devinProvider().streamSimple(SWE_2_FLASH, normalizeContext(context), { apiKey: "fixture-session", fetch: (async (_url, init) => {
		keys.push(fromBinary(GetUserJwtRequestSchema, new Uint8Array(init!.body as Uint8Array)).metadata!.apiKey);
		return new Response("unauthorized", { status: 401 });
	}) as typeof fetch });
	expect((await stream.result()).stopReason).toBe("error");
	expect(keys).toEqual(["devin-session-token$fixture-session"]);
});

test("native text stream preserves event ordering, prompt, model, tokens and session", async () => {
	const fixture = wire([{ deltaText: "hel" }, { deltaText: "lo", usage: create(ModelUsageStatsSchema, { inputTokens: 5n, outputTokens: 2n, cacheReadTokens: 1n, cacheWriteTokens: 0n }) }]);
	const stream = devinProvider().stream(SWE_2, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher, maxTokens: 123, temperature: 0.2, sessionId: "fixture-session" });
	const events = []; for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(events).toEqual(["start", "text_start", "text_delta", "text_delta", "text_end", "done"]);
	expect(result.content).toEqual([{ type: "text", text: "hello" }]);
	expect(result.usage).toMatchObject({ input: 5, output: 2, cacheRead: 1, totalTokens: 8 });
	expect(fixture.requests[0]).toMatchObject({ chatModelUid: "swe-2-high", prompt: "Be precise", cascadeId: "fixture-session", configuration: { maxTokens: 123n, temperature: 0.2 } });
});

test("system deltas replay tool add/remove and native tool calls return structured arguments", async () => {
	const fixture = wire([{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "lookup", argumentsJson: '{"q":"hello"}' })] }]);
	const tools = [{ name: "old", description: "old", parameters: Type.Object({}) }];
	const input: Context = { ...context, tools, messages: [...context.messages, { role: "system", content: "Updated", sections: { rule: "Current" }, toolsRemoved: [{ name: "old" }], toolsAdded: [{ name: "lookup", description: "Lookup", parameters: Type.Object({ q: Type.String() }) }], timestamp: 2 }] };
	const stream = devinProvider().streamSimple(SWE_2, normalizeContext(input), { apiKey: "fixture", fetch: fixture.fetcher });
	const events = []; for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(events).toEqual(["start", "toolcall_start", "toolcall_delta", "toolcall_end", "done"]);
	expect(result.stopReason).toBe("toolUse");
	expect(result.content).toEqual([{ type: "toolCall", id: "call-1", name: "lookup", arguments: { q: "hello" } }]);
	expect(fixture.requests[0]!.prompt).toContain("Updated");
	expect(fixture.requests[0]!.prompt).toContain("Current");
	expect(fixture.requests[0]!.tools.map(tool => tool.name)).toEqual(["lookup"]);
	expect(JSON.parse(fixture.requests[0]!.tools[0]!.jsonSchemaString).properties.q.type).toBe("string");
});

test("tool call argument deltas expose parsed streaming arguments before finalization", async () => {
	const opening = '{"question":"';
	const growing = '{"question":"범위를';
	const completed = '{"question":"범위를 어떻게 확정할까요?","kind":"clarification","default":"현재 범위 유지"}';
	const fixture = wire([
		{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: opening })] },
		{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: growing })] },
		{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: completed })] },
	], { frameDelayMs: 5 });
	const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher });
	const deltas: { delta: string; arguments: unknown; partialJson: unknown }[] = [];
	for await (const event of stream) {
		if (event.type !== "toolcall_delta") continue;
		const block = event.partial.content[0];
		if (block?.type === "toolCall") deltas.push({ delta: event.delta, arguments: structuredClone(block.arguments), partialJson: (block as { partialJson?: unknown }).partialJson });
	}
	const result = await stream.result();
	expect(deltas).toHaveLength(3);
	expect(deltas[1]).toMatchObject({ delta: "범위를", arguments: { question: "범위를" }, partialJson: growing });
	expect(deltas[2]?.arguments).toMatchObject({ question: "범위를 어떻게 확정할까요?", kind: "clarification" });
	expect(result.content[0]).not.toHaveProperty("partialJson");
});

test("a response ending inside tool call arguments becomes a retryable error, not an executable tool call", async () => {
	const truncatedArguments = '{"question":"[온찬 사이트 1/3 — 화면 수락] 중지됐던 사이트 작업을 확인했습니다. 빌드·계약';
	const fixture = wire([{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: truncatedArguments })] }], { completionUsage: false });
	const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher, reasoning: "max" });
	const events = []; for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("terminated");
	expect(result.errorMessage).toContain("ask");
	expect(result.content.some(block => block.type === "toolCall")).toBe(false);
	expect(isRetryableAssistantError(result)).toBe(true);
	expect(events.at(-1)).toBe("error");
	expect(events).not.toContain("done");
});

test("a response ending before completion metadata becomes a retryable error", async () => {
	const fixture = wire([{ deltaThinking: "partial thinking" }], { completionUsage: false });
	const result = await devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher }).result();
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("terminated before completion metadata");
	expect(isRetryableAssistantError(result)).toBe(true);
	expect(result.content.some(block => block.type === "toolCall")).toBe(false);
});

test("the backend catch-all invalid_argument is retryable, a genuine validation error is not", () => {
	// Production evidence: identical requests in the same conversation succeed minutes before and after
	// this exact rejection, so it is a transient server-side incident despite the validation-flavoured
	// code. The generation retry in pi-durable only engages when pi-ai classifies the error retryable.
	const transient = { role: "assistant" as const, stopReason: "error" as const, errorMessage: "Devin stream error invalid_argument: There is an issue with this request, please try a different model." };
	expect(isRetryableAssistantError(transient as never)).toBe(true);
	const genuine = { role: "assistant" as const, stopReason: "error" as const, errorMessage: "Devin stream error invalid_argument: messages.12.content.0 type is invalid" };
	expect(isRetryableAssistantError(genuine as never)).toBe(false);
});

test("a transient catch-all invalid_argument before output is retried in-stream and never surfaces", async () => {
	const realSetTimeout = globalThis.setTimeout;
	const timeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => realSetTimeout(fn as TimerHandler, 0, ...args)) as typeof setTimeout);
	const trailer = JSON.stringify({ error: { code: "invalid_argument", message: "There is an issue with this request, please try a different model." } });
	let chatCalls = 0;
	const completionUsage = create(ModelUsageStatsSchema, { inputTokens: 5n, outputTokens: 2n, cacheReadTokens: 1n, cacheWriteTokens: 0n });
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith("/GetUserJwt")) {
			return new Response(toBinary(GetUserJwtResponseSchema, create(GetUserJwtResponseSchema, { userJwt: "fixture-jwt" })));
		}
		chatCalls++;
		if (chatCalls === 1) {
			// First attempt: server ends the stream with the transient catch-all trailer.
			const frames = [frame(new TextEncoder().encode(trailer), 2)];
			return new Response(Buffer.concat(frames), { headers: { "content-type": "application/connect+proto" } });
		}
		// Retried attempt: healthy worker answers normally.
		const frames = [
			frame(toBinary(GetChatMessageResponseSchema, create(GetChatMessageResponseSchema, { deltaText: "recovered" }))),
			frame(toBinary(GetChatMessageResponseSchema, create(GetChatMessageResponseSchema, { usage: completionUsage }))),
			frame(new TextEncoder().encode("{}"), 2),
		];
		return new Response(Buffer.concat(frames), { headers: { "content-type": "application/connect+proto" } });
	}) as unknown as typeof fetch;
	try {
		const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fetcher });
		const events = [];
		for await (const event of stream) events.push(event.type);
		const result = await stream.result();
		expect(chatCalls).toBe(2);
		expect(result.stopReason).not.toBe("error");
		expect(result.errorMessage ?? "").not.toContain("try a different model");
		expect(events).not.toContain("error");
		expect(events).toContain("done");
	} finally {
		timeoutSpy.mockRestore();
	}
});

test("a catch-all invalid_argument after visible output passes through without retrying", async () => {
	const trailer = JSON.stringify({ error: { code: "invalid_argument", message: "There is an issue with this request, please try a different model." } });
	let chatCalls = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url.endsWith("/GetUserJwt")) {
			return new Response(toBinary(GetUserJwtResponseSchema, create(GetUserJwtResponseSchema, { userJwt: "fixture-jwt" })));
		}
		chatCalls++;
		const frames = [
			frame(toBinary(GetChatMessageResponseSchema, create(GetChatMessageResponseSchema, { deltaText: "partial" }))),
			frame(new TextEncoder().encode(trailer), 2),
		];
		return new Response(Buffer.concat(frames), { headers: { "content-type": "application/connect+proto" } });
	}) as unknown as typeof fetch;
	const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fetcher });
	const events = [];
	for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(chatCalls).toBe(1);
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("try a different model");
	expect(events).toContain("error");
});

test("a genuine validation invalid_argument is never retried", async () => {
	const trailer = JSON.stringify({ error: { code: "invalid_argument", message: "messages.12.content.0 type is invalid" } });
	let chatCalls = 0;
	const fetcher = (async (input: string | URL | Request) => {
		const url = String(input);
		if (url.endsWith("/GetUserJwt")) {
			return new Response(toBinary(GetUserJwtResponseSchema, create(GetUserJwtResponseSchema, { userJwt: "fixture-jwt" })));
		}
		chatCalls++;
		const frames = [frame(new TextEncoder().encode(trailer), 2)];
		return new Response(Buffer.concat(frames), { headers: { "content-type": "application/connect+proto" } });
	}) as unknown as typeof fetch;
	const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fetcher });
	const events = [];
	for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(chatCalls).toBe(1);
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("type is invalid");
});

test("a complete-looking call without completion metadata is not executable", async () => {
	const fixture = wire([{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "write", argumentsJson: '{"path":"a","content":"b"}' })] }], { completionUsage: false });
	const stream = devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher });
	const events = []; for await (const event of stream) events.push(event.type);
	const result = await stream.result();
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("terminated before completion metadata");
	expect(result.content.some(block => block.type === "toolCall")).toBe(false);
	expect(events).not.toContain("toolcall_end");
});

test("a complete call before a truncated tail is not executed as a partial plan", async () => {
	const fixture = wire([{ deltaToolCalls: [
		create(ChatToolCallSchema, { id: "call-1", name: "write", argumentsJson: '{"path":"a","content":"b"}' }),
		create(ChatToolCallSchema, { id: "call-2", name: "ask", argumentsJson: '{"question":"잘린 질문' }),
	] }], { completionUsage: false });
	const result = await devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher }).result();
	expect(result.stopReason).toBe("error");
	expect(result.errorMessage).toContain("ask");
	expect(result.content.some(block => block.type === "toolCall")).toBe(false);
});

test("a malformed call followed by a complete call is not mistaken for a truncated tail", async () => {
	const fixture = wire([{ deltaToolCalls: [
		create(ChatToolCallSchema, { id: "call-1", name: "write", argumentsJson: '{"path":"a","content":"잘못 닫히지 않은 입력' }),
		create(ChatToolCallSchema, { id: "call-2", name: "write", argumentsJson: '{"path":"a","content":"b"}' }),
	] }]);
	const result = await devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher }).result();
	expect(result.stopReason).toBe("toolUse");
	expect(result.content.filter(block => block.type === "toolCall")).toHaveLength(2);
	expect(JSON.stringify(result.content[0])).toContain("__parseError");
	expect(result.content[1]).toMatchObject({ type: "toolCall", name: "write", arguments: { path: "a", content: "b" } });
});

test("a malformed final call with completion metadata remains validation input", async () => {
	const fixture = wire([{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: '{"question":"모델이 잘못 닫은 입력' })] }]);
	const result = await devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher }).result();
	expect(result.stopReason).toBe("toolUse");
	expect(result.content.filter(block => block.type === "toolCall")).toHaveLength(1);
	expect(JSON.stringify(result.content[0])).toContain("__parseError");
});

test("a durable generation retries a wire-truncated ask instead of committing it", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-truncated-ask-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 60_000, loginProvider: "devin" });
	const models = createBotModels({ credentials });
	const truncatedArguments = '{"question":"[온찬 사이트 1/3 — 화면 수락] 중지됐던 사이트 작업을 확인했습니다. 빌드·계약';
	const fixtures = [
		wire([{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: truncatedArguments })] }], { completionUsage: false }),
		wire([{ deltaText: "recovered" }]),
	];
	let chatRequests = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		if (!String(input).includes("GetChatMessage")) return fixtures[0]!.fetcher(input, init);
		const fixture = fixtures[Math.min(chatRequests, fixtures.length - 1)]!;
		chatRequests++;
		return fixture.fetcher(input, init);
	}) as unknown as typeof fetch;
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fetcher);
	let bot: Awaited<ReturnType<typeof openBot>> | undefined;
	try {
		bot = await openBot({
			storage: new MemoryStorage(), models, defaultModel: { provider: "devin", modelId: "swe-2-1" }, toolMode: "direct", plugins: [],
			settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1, maxAgentDelayMs: 1 } },
		}, BACKGROUND_CONTEXT);
		const parent = await bot.conversation("test", "truncated-ask", BACKGROUND_CONTEXT);
		const settled = await (await parent.submit({ type: "input", content: "START" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		expect(settled.status).toBe("done");
		expect(chatRequests).toBe(2);
		const messages = (await parent.entries({}, 200, undefined, BACKGROUND_CONTEXT)).items.flatMap(entry => entry.model ?? []);
		const assistants = messages.filter(message => message.role === "assistant");
		expect(assistants.filter(message => message.stopReason === "error")).toHaveLength(1);
		expect(assistants.find(message => message.stopReason === "error")?.errorMessage).toContain("terminated");
		expect(JSON.stringify(assistants)).not.toContain("__parseError");
		expect(assistants.some(message => message.stopReason === "stop" && JSON.stringify(message.content).includes("recovered"))).toBe(true);
	} finally {
		await bot?.close(BACKGROUND_CONTEXT);
		fetchSpy.mockRestore();
	}
});

test("a durable live partial exposes growing Devin tool arguments before the response ends", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-live-partial-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 60_000, loginProvider: "devin" });
	const models = createBotModels({ credentials });
	const opening = '{"question":"';
	const growing = '{"question":"범위를';
	const fixture = wire([
		{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: opening })] },
		{ deltaToolCalls: [create(ChatToolCallSchema, { id: "call-1", name: "ask", argumentsJson: growing })] },
		{ deltaThinking: "" },
	], { completionUsage: false, frameDelayMs: 800 });
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(fixture.fetcher);
	const snapshots: { question: unknown; partialJson: unknown; ops: string }[] = [];
	const seenGrowing = Promise.withResolvers<void>();
	const seenTuiGrowing = Promise.withResolvers<void>();
	const tuiState = new ChatState();
	let growingTuiBlock: { kind: string; name: string; status: string; args: unknown } | undefined;
	let bot: Awaited<ReturnType<typeof openBot>> | undefined;
	let eventStream: Awaited<ReturnType<typeof watchConversation>> | undefined;
	let unsubscribe = () => {};
	try {
		bot = await openBot({
			storage: new MemoryStorage(), models, defaultModel: { provider: "devin", modelId: "swe-2-1" }, toolMode: "direct", plugins: [],
			settings: { retry: { enabled: false }, progress: { partialIntervalMs: 50, persistWithinMs: 100 } },
		}, BACKGROUND_CONTEXT);
		const commitObservation = bot.harness.observeCommits({ advance: (publication) => {
			for (const change of publication.changes) {
				if (change.type !== "document" || change.kind !== "change" || change.value === null) continue;
				const generation = (change.value as { generation?: { message?: { content?: unknown } } }).generation;
				const content = generation?.message?.content;
				if (!Array.isArray(content)) continue;
				const call = content.find((block): block is { type: "toolCall"; arguments?: { question?: unknown }; partialJson?: unknown } =>
					typeof block === "object" && block !== null && (block as { type?: unknown }).type === "toolCall");
				if (!call) continue;
				const snapshot = { question: call.arguments?.question, partialJson: call.partialJson, ops: JSON.stringify(change.ops) };
				snapshots.push(snapshot);
				if (snapshot.question === "범위를" && snapshot.partialJson === growing) seenGrowing.resolve();
			}
		}, end: () => undefined });
		unsubscribe = () => commitObservation.detach();
		const parent = await bot.conversation("test", "live-tool-partial", BACKGROUND_CONTEXT);
		eventStream = await watchConversation(bot.harness, parent.id, BACKGROUND_CONTEXT);
		tuiState.apply(eventStream.snapshot, Date.now());
		eventStream.start(async events => {
			for (const event of events) tuiState.apply(event, Date.now());
			const block = tuiState.data.blocks.find(candidate => candidate.kind === "tool" && candidate.name === "ask");
			if (block?.kind === "tool" && block.args?.question === "범위를") {
				growingTuiBlock ??= { kind: block.kind, name: block.name, status: block.status, args: structuredClone(block.args) };
				seenTuiGrowing.resolve();
			}
		});
		await parent.submit({ type: "input", content: "START" }, BACKGROUND_CONTEXT);
		let timeout: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				Promise.all([seenGrowing.promise, seenTuiGrowing.promise]),
				new Promise<void>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error("timed out waiting for the durable growing tool partial")), 5_000); }),
			]);
		} finally { if (timeout !== undefined) clearTimeout(timeout); }
		await parent.abort(BACKGROUND_CONTEXT);
		const growingSnapshot = snapshots.find(snapshot => snapshot.question === "범위를" && snapshot.partialJson === growing);
		expect(growingSnapshot).toBeDefined();
		expect(growingSnapshot?.ops).toContain("partialJson");
		expect(growingSnapshot?.ops).toContain("question");
		expect(growingTuiBlock).toMatchObject({ kind: "tool", name: "ask", status: "pending", args: { question: "범위를" } });
	} finally {
		unsubscribe();
		await eventStream?.stop().catch(() => undefined);
		await bot?.close(BACKGROUND_CONTEXT);
		fetchSpy.mockRestore();
	}
}, 10_000);

test("HTTP auth errors terminate without a success event", async () => {
	const stream = devinProvider().streamSimple(SWE_2, normalizeContext(context), { apiKey: "fixture", fetch: (async () => new Response('{"message":"unauthorized"}', { status: 401 })) as unknown as typeof fetch });
	const events = []; for await (const event of stream) events.push(event.type);
	expect(events).toEqual(["error"]);
	const result = await stream.result();
	expect(result.errorMessage).toContain("401");
	expect(result.errorMessage).toContain("/login devin");
});

test("pre-aborted and in-flight cancellation propagate to injected HTTP and settle", async () => {
	for (const preAbort of [true, false]) {
		const controller = new AbortController(); let calls = 0; let requestSignal: AbortSignal | undefined;
		if (preAbort) controller.abort();
		const fetcher = (async (_input: unknown, init?: RequestInit) => {
			calls++;
			requestSignal = init?.signal ?? undefined;
			controller.abort();
			expect(requestSignal?.aborted).toBe(true);
			throw new DOMException("Aborted", "AbortError");
		}) as unknown as typeof fetch;
		const stream = devinProvider().streamSimple(SWE_2, normalizeContext(context), { apiKey: "fixture", signal: controller.signal, fetch: fetcher });
		expect((await stream.result()).stopReason).toBe("aborted");
		expect(calls).toBe(preAbort ? 0 : 1);
		if (preAbort) expect(requestSignal).toBeUndefined(); else expect(requestSignal).toBeInstanceOf(AbortSignal);
	}
});

test("cancellation wins when an incomplete response ends without completion metadata", async () => {
	const controller = new AbortController();
	const fixture = wire([{ deltaText: "partial" }], { completionUsage: false });
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const response = await fixture.fetcher(input, init);
		controller.abort();
		return response;
	}) as unknown as typeof fetch;
	const result = await devinProvider().streamSimple(SWE_2_1, normalizeContext(context), { apiKey: "fixture", signal: controller.signal, fetch: fetcher }).result();
	expect(result.stopReason).toBe("aborted");
});

test("wire UID follows the server-declared family effort roster", async () => {
	for (const [model, reasoning, uid] of [
		[SWE_2, undefined, "swe-2-high"],
		[SWE_2, "minimal", "swe-2-medium"],
		[SWE_2, "low", "swe-2-medium"],
		[SWE_2, "xhigh", "swe-2-max"],
		[SWE_2, "medium", "swe-2-medium"],
		[SWE_2, "high", "swe-2-high"],
		[SWE_2, "max", "swe-2-max"],
		[SWE_2_FLASH, undefined, "swe-2-flash-medium"],
		[SWE_2_FLASH, "low", "swe-2-flash-medium"],
		[SWE_2_FLASH, "medium", "swe-2-flash-medium"],
		[SWE_2_FLASH, "high", "swe-2-flash-high"],
		[SWE_2_FLASH, "xhigh", "swe-2-flash-max"],
		[SWE_2_FLASH, "max", "swe-2-flash-max"],
		[SWE_2_1, undefined, "swe-2-1-medium"],
		[SWE_2_1, "minimal", "swe-2-1"],
		[SWE_2_1, "low", "swe-2-1"],
		[SWE_2_1, "medium", "swe-2-1-medium"],
		[SWE_2_1, "high", "swe-2-1-high"],
		// xhigh is unmapped on SWE_2_1 (2026-12-31, repeated model_error in production); upward-first
		// normalization sends xhigh requests to the max lane.
		[SWE_2_1, "xhigh", "swe-2-1-max"],
		[SWE_2_1, "max", "swe-2-1-max"],
	] as const) {
		const fixture = wire();
		const stream = devinProvider().streamSimple(model, normalizeContext(context), { apiKey: "fixture", fetch: fixture.fetcher, ...(reasoning ? { reasoning } : {}) });
		expect((await stream.result()).stopReason).toBe("stop");
		expect(fixture.requests[0]!.chatModelUid).toBe(uid);
	}
});

test("missing wire metadata fails before HTTP instead of sending the public family id", async () => {
	const modelWithoutMetadata = { ...SWE_2 };
	delete modelWithoutMetadata.thinkingLevelMap;
	for (const reasoning of ["minimal", "low", "xhigh"] as const) {
		let calls = 0;
		const stream = devinProvider().streamSimple(modelWithoutMetadata, normalizeContext(context), { apiKey: "fixture", reasoning, fetch: (async () => { calls++; throw new Error("must not fetch"); }) as unknown as typeof fetch });
		expect((await stream.result()).errorMessage).toContain("does not support reasoning level");
		expect(calls).toBe(0);
	}
});

test("missing credential never reaches HTTP", async () => {
	let calls = 0;
	const options: StreamOptions & Record<string, unknown> = { fetch: (async () => { calls++; throw new Error("must not fetch"); }) as unknown as typeof fetch };
	const stream = devinProvider().stream(SWE_2, normalizeContext(context), options);
	expect((await stream.result()).stopReason).toBe("error");
	expect(calls).toBe(0);
});


test("expired Devin OAuth requires a new login and preserves the existing credential", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-refresh-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 1, loginProvider: "devin", accountId: "fixture-account" });
	const models = createBotModels({ credentials });
	await expect(models.getAuth("devin")).rejects.toMatchObject({ cause: { message: "Devin session expired. Sign in again with /login devin." } });
	let calls = 0;
	const result = await models.completeSimple(models.getModel("devin", "swe-2")!, context, { fetch: (async () => { calls++; throw new Error("must not fetch"); }) as unknown as typeof fetch });
	expect(result.errorMessage).toContain("/login devin");
	expect(calls).toBe(0);
	expect(await credentials.read("devin")).toMatchObject({ type: "oauth", access: "fixture-access", refresh: "fixture-refresh", accountId: "fixture-account", loginProvider: "devin" });
});

test("a still-valid Devin session survives the proactive refresh window", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-valid-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: Date.now() + 60_000, loginProvider: "devin" });
	const models = createBotModels({ credentials });
	expect((await models.getAuth("devin"))?.auth.apiKey).toBe("fixture-access");
});

test("an expired Devin account rotates to a valid saved account", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-expired-rotation-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-valid", refresh: "fixture-refresh", expires: Date.now() + 60_000, loginProvider: "devin", accountId: "valid" });
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-expired", refresh: "fixture-refresh", expires: 1, loginProvider: "devin", accountId: "expired" });
	const models = createBotModels({ credentials });
	const fixture = wire();
	const result = await models.completeSimple(models.getModel("devin", "swe-2")!, context, { fetch: fixture.fetcher });
	expect(result.stopReason).toBe("stop");
	expect(fixture.authKeys).toEqual(["devin-session-token$fixture-valid"]);
});

test("native pre-output auth failure rotates the existing account pool", async () => {
	const dir = await mkdtemp(join(tmpdir(), "dinobot-devin-rotation-")); dirs.push(dir);
	const credentials = openCredentialFile(dir);
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-one", refresh: "refresh-one", expires: Date.now() + 60000, loginProvider: "devin" });
	await credentials.addAccount("devin", { type: "oauth", access: "fixture-two", refresh: "refresh-two", expires: Date.now() + 60000, loginProvider: "devin" });
	await credentials.activate("devin", "1");
	const models = createBotModels({ credentials });
	const fixture = wire();
	let authAttempts = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		if (String(input).endsWith("/GetUserJwt")) {
			const req = fromBinary(GetUserJwtRequestSchema, new Uint8Array(init!.body as Uint8Array));
			authAttempts++;
			if (req.metadata!.apiKey.includes("fixture-one")) return new Response("unauthorized", { status: 401 });
		}
		return fixture.fetcher(input, init);
	}) as unknown as typeof fetch;
	const result = await models.completeSimple(models.getModel("devin", "swe-2")!, context, { fetch: fetcher });
	expect(result.stopReason).toBe("stop");
	expect(authAttempts).toBe(2); // rejected session then next account; never bare API-key fallback
	expect(fixture.authKeys).toEqual(["devin-session-token$fixture-two"]);
});

test("tool result round trip stays in native conversation history", async () => {
	const fixture = wire();
	const history: Context = { ...context, messages: [
		...context.messages,
		{ role: "assistant", api: "devin-agent", provider: "devin", model: "swe-2", content: [{ type: "toolCall", id: "call-1", name: "lookup", arguments: { q: "hello" } }], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 2 },
		{ role: "toolResult", toolCallId: "call-1", toolName: "lookup", content: [{ type: "text", text: "fixture-tool-result" }], isError: false, timestamp: 3 },
	] };
	const stream = devinProvider().streamSimple(SWE_2, normalizeContext(history), { apiKey: "fixture", fetch: fixture.fetcher });
	expect((await stream.result()).stopReason).toBe("stop");
	const prompts = fixture.requests[0]!.chatMessagePrompts;
	expect(JSON.stringify(prompts)).toContain("fixture-tool-result");
	expect(JSON.stringify(prompts)).toContain("call-1");
});
