import { createProvider, parseStreamingJson, type AssistantMessage, type AssistantMessageEvent, type Model, type SimpleStreamOptions, type StreamOptions, type ToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { clampThinkingLevel, type Provider } from "@earendil-works/pi-ai/models";
import type { Context as DevinContext, Message as DevinMessage, ModelSpec } from "@oh-my-pi/pi-ai/types";
import { classifyAccountFailure } from "./pool.ts";

/** Conservative text-only local profile; account entitlements are still enforced by Devin. */
export const SWE_2: Model<"devin-agent"> = {
	id: "swe-2", name: "SWE-2", api: "devin-agent", provider: "devin",
	baseUrl: "https://server.codeium.com", reasoning: true, input: ["text"],
	contextWindow: 262_000, maxTokens: 128_000,
	// The roster reports zeros; this is catalog accounting, not a billing guarantee.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	// Public family ids are not servable wire ids. Captured from GetCliModelConfigs.
	thinkingLevelMap: { off: null, minimal: null, low: null, medium: "swe-2-medium", high: "swe-2-high", xhigh: null, max: "swe-2-max" },
};

/** Authenticated GetCliModelConfigs roster, 2026-11-07. Zero rates are promotional, not permanent billing guarantees. */
export const SWE_2_FLASH: Model<"devin-agent"> = {
	id: "swe-2-flash", name: "SWE-2 Flash", api: "devin-agent", provider: "devin",
	baseUrl: SWE_2.baseUrl, reasoning: true, input: ["text"],
	contextWindow: 262_144, maxTokens: 131_072,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	thinkingLevelMap: { off: null, minimal: null, low: null, medium: "swe-2-flash-medium", high: "swe-2-flash-high", xhigh: null, max: "swe-2-flash-max" },
};

/**
 * Authenticated GetCliModelConfigs roster, 2026-12-24. Unlike SWE-2, the family serves low and
 * xhigh lanes in the interactive CLI; the server-declared low lane is the bare family uid, and
 * the family default is medium. The parallel `-lightning` lanes (10x credit
 * multiplier, Ultrafast) stay unregistered, matching the SWE-2 roster. Zero rates are
 * promotional, not permanent billing guarantees.
 *
 * 2026-12-31: xhigh is intentionally unmapped even though the roster lists it. Production
 * evidence (2026-12-23/24, Owner directive): xhigh requests through this provider failed with
 * repeated model_error responses while high and max succeeded, so xhigh is withdrawn here and
 * clampThinkingLevel's upward-first normalization sends any xhigh request to max instead. If
 * the upstream lane is fixed, restore the xhigh mapping and the devin.test.ts expectation
 * together.
 */
export const SWE_2_1: Model<"devin-agent"> = {
	id: "swe-2-1", name: "SWE-2.1", api: "devin-agent", provider: "devin",
	baseUrl: SWE_2.baseUrl, reasoning: true, input: ["text"],
	contextWindow: 262_144, maxTokens: 65_536,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	thinkingLevelMap: { off: null, minimal: null, low: "swe-2-1", medium: "swe-2-1-medium", high: "swe-2-1-high", xhigh: null, max: "swe-2-1-max" },
};

function wireModelId(model: Model<string>, options?: SimpleStreamOptions): string {
	// Native task defaults can request low. Use the SDK's upward-first normalization,
	// rather than changing agent settings or sending an unsupported family/effort.
	const level = clampThinkingLevel(model, options?.reasoning ?? (model.id === SWE_2.id ? "high" : "medium"));
	const uid = model.thinkingLevelMap?.[level];
	if (!uid) throw new Error(`Devin model ${model.id} does not support reasoning level ${level}`);
	return uid;
}

/** pi-ai carries prompt/tool deltas in system messages; omp carries their replayed state separately. */
function devinContext(context: TranscriptContext): DevinContext {
	return {
		systemPrompt: [getCurrentSystemPrompt(context.messages)],
		tools: getCurrentTools(context.messages) as unknown as NonNullable<DevinContext["tools"]>,
		// Both libraries share the user/assistant/tool-result wire vocabulary. Never forward system messages.
		messages: context.messages.filter(message => message.role !== "system") as unknown as DevinMessage[],
	};
}

function failure(model: Model<string>, aborted: boolean, error: unknown): AssistantMessage {
	return {
		role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [],
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: aborted ? "aborted" : "error", errorMessage: aborted ? "Request aborted" : error instanceof Error ? error.message : String(error), timestamp: Date.now(),
	};
}

function withLoginHint(message: AssistantMessage): AssistantMessage {
	if (message.stopReason !== "error" || classifyAccountFailure(message.errorMessage)?.kind !== "auth") return message;
	return { ...message, errorMessage: message.errorMessage + " Sign in again with /login devin." };
}

function invalidToolJson(call: ToolCall): string | undefined {
	const parseError = (call.arguments as { __parseError?: unknown }).__parseError;
	return typeof parseError === "string" ? parseError : undefined;
}

function missingCompletionUsage(message: AssistantMessage): boolean {
	const usage = message.usage;
	return usage.input === 0 && usage.output === 0 && usage.cacheRead === 0 && usage.cacheWrite === 0;
}

function invalidDoneToolCall(message: AssistantMessage): { call: ToolCall; parseError: string } | undefined {
	const block = message.content.at(-1);
	if (block?.type !== "toolCall") return undefined;
	const parseError = invalidToolJson(block);
	return parseError === undefined ? undefined : { call: block, parseError };
}

function incompleteResponseFailure(message: AssistantMessage, invalid: { call: ToolCall; parseError: string } | undefined): AssistantMessage {
	const detail = invalid === undefined
		? "before completion metadata"
		: `with incomplete tool call arguments for "${invalid.call.name}" (${invalid.parseError})`;
	return {
		...message,
		content: message.content.filter(block => block.type !== "toolCall"),
		stopReason: "error",
		errorMessage: `${message.provider}/${message.model} response terminated ${detail}; partial output was not committed as complete`,
	};
}

const STREAMING_PARSE_EAGER_LENGTH = 1024;
const STREAMING_PARSE_MIN_GROWTH = 256;
const STREAMING_PARSE_GROWTH_SHIFT = 5;

type StreamingToolCall = ToolCall & { partialJson?: string };

function streamingToolCall(message: AssistantMessage, contentIndex: number): StreamingToolCall | undefined {
	const block = message.content[contentIndex];
	return block?.type === "toolCall" ? block as StreamingToolCall : undefined;
}

function copyMessageWithToolCall(message: AssistantMessage, contentIndex: number, update: (block: StreamingToolCall) => void): AssistantMessage {
	const block = streamingToolCall(message, contentIndex);
	if (!block) return message;
	const copy = { ...block };
	update(copy);
	const content = [...message.content];
	content[contentIndex] = copy;
	return { ...message, content };
}

function shouldParseStreamingArguments(length: number, lastParsedLength: number): boolean {
	if (length === lastParsedLength) return false;
	if (length < STREAMING_PARSE_EAGER_LENGTH) return true;
	return lastParsedLength === 0 || length - lastParsedLength >= Math.max(STREAMING_PARSE_MIN_GROWTH, length >> STREAMING_PARSE_GROWTH_SHIFT);
}

/**
 * Devin's agent backend answers transient server-side incidents (an unhealthy upstream worker dying
 * ~33 s into the request) with a catch-all invalid_argument whose text ends in this advice. Production
 * evidence: identical requests in the same conversation succeed minutes before and after this exact
 * rejection, so it is transient despite its validation-flavoured code. Genuine validation errors
 * (e.g. `messages.12.content.0 type is invalid`) carry a field path instead and never match.
 */
const TRANSIENT_CATCHALL_PATTERN = /there is an issue with this request, please try a different model/i;

export function isTransientCatchallError(errorMessage: string | undefined): boolean {
	return errorMessage !== undefined && TRANSIENT_CATCHALL_PATTERN.test(errorMessage);
}

/**
 * In-stream retries for the transient catch-all. Attempt windows are built for the observed failure
 * shape: the rejection lands ~33 s into the request and the incident lasts minutes, so the short
 * exponential backoff of the harness-level generation retry (base 2 s) gives up inside the window.
 * These delays keep each generation within one bounded in-stream retry loop; once output has started
 * the error passes through untouched so partial content is never hidden or replayed.
 */
const TRANSIENT_CATCHALL_RETRY_DELAYS_MS: readonly number[] = [45_000, 90_000];

function transientCatchallSleep(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve(true);
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			resolve(false);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function stream(model: Model<string>, context: TranscriptContext, options?: StreamOptions): AssistantMessageEventStream {
	const output = new AssistantMessageEventStream();
	const pump = async () => {
		try {
			options?.signal?.throwIfAborted();
			if (!options?.apiKey) throw new Error("Devin requires a credential; use /login devin");
			const chatModelUid = wireModelId(model, options as SimpleStreamOptions | undefined);
			// Loading omp can initialize its native addon. Do not do this during boot/model listing.
			const [{ streamDevin }, { buildModel }] = await Promise.all([
				import("@oh-my-pi/pi-ai/providers/devin"), import("@oh-my-pi/pi-catalog/build"),
			]);
			options?.signal?.throwIfAborted();
			const nativeModel = buildModel({ ...model, api: "devin-agent", compat: { supportsParallelToolCalls: true } } as ModelSpec<"devin-agent">);
			const devinOptions = {
				// Prefix up front: prevent the native SDK from retrying a rejected session as a paid bare API key.
				apiKey: options.apiKey.startsWith("devin-session-token$") ? options.apiKey : "devin-session-token$" + options.apiKey,
				chatModelUid,
				...(options.signal ? { signal: options.signal } : {}),
				...(options.fetch ? { fetch: options.fetch } : {}),
				...(options.headers ? { headers: Object.fromEntries(Object.entries(options.headers).filter((entry): entry is [string, string] => entry[1] !== null)) } : {}),
				...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
				...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
				...(options.sessionId ? { sessionId: options.sessionId } : {}),
			};
			for (let retryIndex = 0; retryIndex <= TRANSIENT_CATCHALL_RETRY_DELAYS_MS.length; retryIndex++) {
				options?.signal?.throwIfAborted();
				const inner = streamDevin(nativeModel, devinContext(context), devinOptions);
				let incomplete: { message: AssistantMessage; invalid: { call: ToolCall; parseError: string } | undefined } | undefined;
				const streamingArguments = new Map<number, string>();
				const streamingArgumentParseLengths = new Map<number, number>();
				let sawOutput = false;
				let transient = false;
				for await (const event of inner) {
				// The public text/thinking/tool event vocabulary is shared; omp-only metadata remains optional.
				const normalized = event as unknown as AssistantMessageEvent;
				let forwarded = normalized;
				if (normalized.type === "toolcall_start") {
					streamingArguments.set(normalized.contentIndex, "");
					streamingArgumentParseLengths.set(normalized.contentIndex, 0);
					forwarded = {
						...normalized,
						partial: copyMessageWithToolCall(normalized.partial, normalized.contentIndex, (block) => { block.partialJson = ""; }),
					} as AssistantMessageEvent;
				} else if (normalized.type === "toolcall_delta") {
					const json = (streamingArguments.get(normalized.contentIndex) ?? "") + normalized.delta;
					streamingArguments.set(normalized.contentIndex, json);
					const lastParsedLength = streamingArgumentParseLengths.get(normalized.contentIndex) ?? 0;
					const parse = shouldParseStreamingArguments(json.length, lastParsedLength);
					if (parse) streamingArgumentParseLengths.set(normalized.contentIndex, json.length);
					forwarded = {
						...normalized,
						partial: copyMessageWithToolCall(normalized.partial, normalized.contentIndex, (block) => {
							block.partialJson = json;
							if (parse) block.arguments = parseStreamingJson(json);
						}),
					} as AssistantMessageEvent;
				} else if (normalized.type === "toolcall_end") {
					forwarded = {
						...normalized,
						partial: copyMessageWithToolCall(normalized.partial, normalized.contentIndex, (block) => { delete block.partialJson; }),
					} as AssistantMessageEvent;
					streamingArguments.delete(normalized.contentIndex);
					streamingArgumentParseLengths.delete(normalized.contentIndex);
				}
					if (forwarded.type === "toolcall_end" && missingCompletionUsage(forwarded.partial)) continue;
					if (forwarded.type === "done" && missingCompletionUsage(forwarded.message)) {
						incomplete = { message: forwarded.message, invalid: invalidDoneToolCall(forwarded.message) };
						continue;
					}
					// The catch-all passes through unchanged once visible output already streamed: retrying then
					// would replay provider effects with the user none the wiser, and suppressing it would hide the failure.
					if (forwarded.type === "error" && isTransientCatchallError(forwarded.error.errorMessage) && !sawOutput && retryIndex < TRANSIENT_CATCHALL_RETRY_DELAYS_MS.length) {
						transient = true;
						break;
					}
					// Content-bearing deltas and tool-call events are user-visible (or effect-bearing) output: a retry
					// is only safe while none of those has streamed yet. Mere block opens (start events) carry no bytes,
					// so they do not count. A toolcall start/delta without its end still counts.
					if (forwarded.type === "text_delta" || forwarded.type === "thinking_delta" || forwarded.type === "toolcall_start" || forwarded.type === "toolcall_delta" || forwarded.type === "toolcall_end") sawOutput = true;
					output.push(forwarded.type === "error" ? { ...forwarded, error: withLoginHint(forwarded.error) } : forwarded);
				}
				if (transient) {
					// Discard the failed attempt's result promise; the server already ended it with the error event.
					void inner.result().catch(() => undefined);
					const retryDelayMs = TRANSIENT_CATCHALL_RETRY_DELAYS_MS[retryIndex] ?? 0;
					const jitteredDelayMs = Math.max(1_000, Math.round(retryDelayMs * (0.8 + Math.random() * 0.4)));
					if (!(await transientCatchallSleep(jitteredDelayMs, options?.signal))) throw new Error("Request aborted");
					continue;
				}
				if (incomplete !== undefined) {
					const failureMessage = incompleteResponseFailure(incomplete.message, incomplete.invalid);
					const message = options?.signal?.aborted ? { ...failureMessage, stopReason: "aborted" as const, errorMessage: "Request aborted" } : failureMessage;
					output.push({ type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message });
					output.end(message);
					return;
				}
				output.end(withLoginHint(await inner.result() as unknown as AssistantMessage));
				return;
			}
		} catch (error) {
			const message = withLoginHint(failure(model, options?.signal?.aborted ?? false, error));
			output.push({ type: "error", reason: message.stopReason as "error" | "aborted", error: message });
			output.end(message);
		}
	};
	void pump();
	return output;
}

/** Uses the ordinary Models auth/refresh path and dinobot account rotation/request budget wrappers. */
export function devinProvider(): Provider {
	return createProvider({
		id: "devin", name: "Devin", baseUrl: SWE_2.baseUrl,
		// Account login only; no DEVIN_API_KEY or stored API-key fallback.
		auth: {},
		models: [SWE_2_1, SWE_2, SWE_2_FLASH], api: { stream, streamSimple: stream },
	});
}
