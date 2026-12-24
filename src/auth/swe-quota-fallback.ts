import type { Api, AssistantMessage, AssistantMessageEvent, CredentialStore, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { MutableModels } from "@earendil-works/pi-ai/models";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { classifyAccountFailure, hasUncertainExecution, parseRetryAfterMs } from "./pool.ts";
import type { RotationLog } from "./rotation.ts";

/**
 * Cross-provider last resort for the SWE-2 family (`provider: "devin"`). SWE-2/SWE-2 Flash are
 * account-authenticated Devin routes whose promotional quota can deny a generation outright
 * (`resource_exhausted`, 429, usage/quota errors). When that happens before any output, the request
 * is retried exactly once on the authenticated OpenAI account route (newest registered approved Sol via `openai-codex`),
 * the user's registered account credential — never an ambient or bare API key.
 *
 * Boundaries, by contract:
 * - At most one cross-provider attempt per generation, only after an explicit SWE quota denial, only
 *   before any visible output/tool content, and only after the failed stream is fully drained.
 * - Timeouts, aborts, unknown outcomes, and requests with an explicit `apiKey` never fall back; their
 *   effects are never replayed.
 * - Non-quota failures (auth, 5xx/overloaded, policy, context overflow) keep ordinary behaviour.
 * - No Devin credential material (`apiKey`, `headers`, `fetch`, `baseUrl`, `transformHeaders`, ...)
 *   ever reaches the OpenAI request; only common execution limits, signal/session and fallback effort are forwarded.
 * - A shared per-registry cooldown redirects subsequent SWE starts until the provider's observed
 *   reset (bounded default when missing); when it expires SWE is tried first again.
 * - Sol is never used to substitute SWE Flash merely because quota ran out, and Flash is never the
 *   fallback target; the fallback keeps the caller's model identity only for the SWE attempt.
 */

/** Provider whose models this wrapper protects. */
const SWE_PROVIDER = "devin";
/** Registered account route that serves the fallback. */
const FALLBACK_PROVIDER = "openai-codex";
/** Approved Sol generation floor; only exact ids returned by the authenticated registry qualify. */
const MIN_SOL_VERSION = [6, 1];
const THINKING_ORDER: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Scalar common execution/output bounds only; no provider options, callbacks or credential containers. */
const SAFE_OPTIONS = ["signal", "sessionId", "maxTokens", "timeoutMs", "maxRetries", "maxRetryDelayMs", "websocketConnectTimeoutMs"] as const;
/** Safe default effort for the fallback route. */
const FALLBACK_EFFORT: ModelThinkingLevel = "medium";

/** Cooldown when a denial names no reset. */
const DEFAULT_COOLDOWN_MS = 15 * 60_000;
/** Same cap pool.ts applies to provider-named resets so a misparsed hint cannot park SWE forever. */
const MAX_COOLDOWN_MS = 8 * 24 * 60 * 60_000;

export type SweQuotaFallbackOptions = {
	readonly log?: RotationLog | undefined;
	/** Clock injection for tests; defaults to Date.now. */
	readonly now?: () => number;
};

/** Whether a partial message already carries anything the consumer may show (same rule as rotation). */
function hasOutput(partial: AssistantMessage): boolean {
	return partial.content.some((block) => (block.type === "text" ? block.text !== "" : block.type === "thinking" ? block.thinking !== "" : true));
}

function setupError(model: { api: string; provider: string; id: string }, error: unknown): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "error",
		errorMessage: error instanceof Error ? error.message : String(error),
		timestamp: Date.now(),
	} as AssistantMessage;
}

/**
 * An explicit SWE quota denial: the account-level quota/rate-limit kinds rotation already recognises
 * (quota words, 429), or Devin's own `resource_exhausted` quota signal. Auth rejections, overloaded
 * and request-shape errors are excluded by `classifyAccountFailure` before this is consulted.
 */
export function isSweQuotaDenial(errorMessage: string | undefined): { readonly retryAfterMs?: number } | undefined {
	if (!errorMessage) return undefined;
	if (hasUncertainExecution(errorMessage)) return undefined;
	const classified = classifyAccountFailure(errorMessage);
	if (classified?.kind === "quota" || classified?.kind === "rate_limit") return classified;
	if (/resource[_ ]?exhausted/i.test(errorMessage)) {
		const retryAfterMs = parseRetryAfterMs(errorMessage);
		return retryAfterMs === undefined ? {} : { retryAfterMs };
	}
	return undefined;
}

/** The newest approved exact registered Sol id; never invent an id or prefer an older pinned version. */
function latestSolModel(candidates: readonly Model<Api>[]): Model<Api> | undefined {
	const version = (id: string) => /^gpt-(\d+(?:\.\d+)*)-sol$/.exec(id)![1]!.split(".").map(Number);
	const sol = candidates.filter((model) => {
		if (model.provider !== FALLBACK_PROVIDER || !/^gpt-\d+(?:\.\d+)*-sol$/.test(model.id)) return false;
		const v = version(model.id);
		return (v[0] ?? 0) > MIN_SOL_VERSION[0]! || (v[0] === MIN_SOL_VERSION[0] && (v[1] ?? 0) >= MIN_SOL_VERSION[1]!);
	});
	return sol.sort((a, b) => {
		const av = version(a.id);
		const bv = version(b.id);
		for (let i = 0; i < Math.max(av.length, bv.length); i++) {
			const diff = (av[i] ?? 0) - (bv[i] ?? 0);
			if (diff !== 0) return diff;
		}
		return 0;
	}).at(-1);
}

/**
 * Wrap the final bot model registry: SWE quota denials get one account-authenticated OpenAI Sol
 * attempt; everything else passes through unchanged. Apply after `withAccountRotation` so the
 * fallback itself keeps the same account pool/rotation semantics.
 */
export function withSweQuotaFallback(
	models: MutableModels,
	store: CredentialStore,
	options: SweQuotaFallbackOptions = {},
): MutableModels {
	const log = options.log ?? ((message: string) => console.error(message));
	const now = options.now ?? Date.now;
	/** Shared per-registry SWE family cooldown; SWE is tried first again once this expires. */
	let sweBlockedUntil = 0;

	for (const kind of ["stream", "streamSimple"] as const) {
		const simple = kind === "streamSimple";
		const original = models[kind].bind(models) as (model: never, context: never, options?: Record<string, unknown>) => AssistantMessageEventStream;

		/** The configured, account-authenticated Sol model, or undefined when the route cannot serve. */
		const resolveFallback = async (signal: AbortSignal | undefined): Promise<Model<Api> | undefined> => {
			// Account route only: a stored credential must exist; ambient/bare API keys never qualify.
			if ((await store.read(FALLBACK_PROVIDER)) === undefined) return undefined;
			const check = await models.checkAuth(FALLBACK_PROVIDER, signal ? { signal } : undefined);
			if (!check) return undefined;
			const candidates = (await models.getAvailable(FALLBACK_PROVIDER, signal ? { signal } : undefined)) as readonly Model<Api>[];
			return latestSolModel(candidates);
		};

		/**
		 * Serve the whole request from the fallback route into `sink`.
		 * Allowlist forwarding only: no apiKey/headers/fetch/baseUrl/transformHeaders/env/onPayload
		 * may cross providers. OpenAI auth is re-resolved by Models.applyAuth from the account store.
		 */
		const serveFallback = async (
			sink: AssistantMessageEventStream,
			target: Model<Api>,
			context: unknown,
			callerOptions: Record<string, unknown> | undefined,
		): Promise<void> => {
			const fallbackOptions: Record<string, unknown> = {};
			for (const key of SAFE_OPTIONS) {
				if (callerOptions?.[key] !== undefined) fallbackOptions[key] = callerOptions[key];
			}
			// Raw APIs use reasoningEffort; simple APIs use reasoning. Clamp higher requests instead
			// of silently resetting an unsupported xhigh/max request back to medium.
			const requested = callerOptions?.[simple ? "reasoning" : "reasoningEffort"] as ModelThinkingLevel | undefined;
			const desired = requested !== undefined && THINKING_ORDER.indexOf(requested) > THINKING_ORDER.indexOf(FALLBACK_EFFORT) ? requested : FALLBACK_EFFORT;
			const effort = clampThinkingLevel(target, desired);
			if (simple) fallbackOptions.reasoning = effort;
			else fallbackOptions.reasoningEffort = effort;
			log(`dinobot: falling back to ${target.provider}/${target.id} (effort ${effort})`);
			const inner = original(target as never, context as never, fallbackOptions);
			for await (const event of inner) sink.push(event);
			sink.end(await inner.result());
		};

		const wrapped = (model: { api: string; provider: string; id: string }, context: unknown, callerOptions?: Record<string, unknown>) => {
			const signal = callerOptions?.signal as AbortSignal | undefined;
			// Pass through: non-SWE models and requests pinned to an explicit key keep ordinary behaviour.
			if (model.provider !== SWE_PROVIDER || callerOptions?.apiKey !== undefined || signal?.aborted) {
				return original(model as never, context as never, callerOptions);
			}
			const sink = new AssistantMessageEventStream();
			const run = async () => {
				if (sweBlockedUntil > now()) {
					const target = await resolveFallback(signal);
					if (target) {
						log(`dinobot: SWE quota cooldown until ${new Date(sweBlockedUntil).toISOString()}; serving ${model.provider}/${model.id} via ${target.provider}/${target.id}`);
						await serveFallback(sink, target, context, callerOptions);
						return;
					}
					// A missing fallback credential cannot lift the observed SWE quota cooldown.
					const message = setupError(model, `SWE quota cooldown until ${new Date(sweBlockedUntil).toISOString()}; no authenticated ${FALLBACK_PROVIDER} Sol route; no provider request started`);
					sink.push({ type: "error", reason: "error", error: message });
					sink.end(message);
					return;
				}
				const inner = original(model as never, context as never, callerOptions);
				const held: AssistantMessageEvent[] = [];
				let committed = false;
				let failure: AssistantMessage | undefined;
				for await (const event of inner) {
					if (committed) sink.push(event);
					else if (event.type !== "error" && event.type !== "done" && !hasOutput(event.partial)) held.push(event);
					else if (event.type === "error") {
						held.push(event);
						failure = event.error;
						// Some providers emit content only on the terminal error, without prior deltas.
						committed = hasOutput(failure);
					} else {
						committed = true;
						for (const early of held.splice(0)) sink.push(early);
						sink.push(event);
					}
				}
				// Terminal stream drained before deciding; unknown outcomes (no end, abort) never fall back.
				if (!failure) {
					for (const early of held) sink.push(early);
					sink.end(await inner.result());
					return;
				}
				const denial = failure.stopReason === "error" && !signal?.aborted ? isSweQuotaDenial(failure.errorMessage) : undefined;
				if (denial && !committed) {
					const reset = Math.min(MAX_COOLDOWN_MS, Math.max(1_000, denial.retryAfterMs ?? DEFAULT_COOLDOWN_MS));
					sweBlockedUntil = Math.max(sweBlockedUntil, now() + reset);
					log(`dinobot: ${model.provider}/${model.id} quota denied; cooling SWE starts until ${new Date(sweBlockedUntil).toISOString()}`);
					const target = await resolveFallback(signal);
					if (target) {
						await serveFallback(sink, target, context, callerOptions);
						return;
					}
					log(`dinobot: no authenticated ${FALLBACK_PROVIDER} Sol route; returning the SWE error`);
				}
				for (const event of held) sink.push(event);
				sink.end(failure);
			};
			run().catch((error: unknown) => {
				const message = setupError(model, error);
				sink.push({ type: "error", reason: "error", error: message });
				sink.end(message);
			});
			return sink;
		};
		(models as unknown as Record<string, unknown>)[kind] = wrapped;
	}
	return models;
}
