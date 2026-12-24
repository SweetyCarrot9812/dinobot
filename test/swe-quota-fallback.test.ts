import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Context, Credential, CredentialInfo, CredentialStore, Model, OAuthCredential } from "@earendil-works/pi-ai";
import { createModels, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxProviderHandle, type FauxModelDefinition } from "@earendil-works/pi-ai/providers/faux";
import { createBotModels, openCredentialFile } from "../src/auth/index.ts";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { withSweQuotaFallback } from "../src/auth/swe-quota-fallback.ts";

/**
 * Synthetic regression tests for the SWE quota fallback (devin swe-2 family → openai-codex Sol).
 * No live credentials, network or daemon: faux providers script every stream and the credential
 * store is an in-memory fake or a real auth.json inside a disposable temp dir.
 */

const dirs: string[] = [];
afterEach(async () => {
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const context: Context = { systemPrompt: "Be precise", messages: [{ role: "user", content: "hello", timestamp: 1 }] };
const QUOTA = "resource_exhausted: free model quota exceeded, resets_in_seconds: 90";
const SWE_MODELS: FauxModelDefinition[] = [
	{ id: "swe-2", name: "SWE-2", reasoning: true },
	{ id: "swe-2-flash", name: "SWE-2 Flash", reasoning: true },
];
const SOL_MODELS: FauxModelDefinition[] = [{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: true }];

const ACCESS_TOKEN = "acct-token";
const oauthCredential: OAuthCredential = { type: "oauth", access: ACCESS_TOKEN, refresh: "acct-refresh", expires: Date.now() + 3_600_000 };

/** Minimal in-memory CredentialStore; read()/modify() decide whether an account credential exists. */
function fakeStore(entries: Record<string, Credential | undefined> = {}): CredentialStore {
	const map = new Map(Object.entries(entries).filter((entry): entry is [string, Credential] => entry[1] !== undefined));
	return {
		async read(providerId: string) {
			return map.get(providerId);
		},
		async list(): Promise<readonly CredentialInfo[]> {
			return [...map].map(([providerId, credential]): CredentialInfo => ({ providerId, type: credential.type }));
		},
		async modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>) {
			const next = await fn(map.get(providerId));
			if (next !== undefined) map.set(providerId, next);
			return next;
		},
		async delete(providerId: string) {
			map.delete(providerId);
		},
	};
}

/**
 * A scripted faux provider presenting an OAuth account route, like the real openai-codex provider:
 * checkAuth/getAvailable see type "oauth" and applyAuth derives request auth from the stored
 * credential through toAuth — never from caller options.
 */
function oauthFaux(provider: string, api: string, models: FauxModelDefinition[]): FauxProviderHandle {
	const handle = fauxProvider({ provider, api, models });
	const wrapped: Provider = {
		...handle.provider,
		auth: {
			oauth: {
				name: `${provider} account`,
				login: () => Promise.reject(new Error("test provider has no login")),
				refresh: (credential: OAuthCredential) => Promise.resolve(credential),
				toAuth: (credential: OAuthCredential) => Promise.resolve({ apiKey: credential.access }),
			},
		},
	};
	return { ...handle, provider: wrapped };
}

function clock(start = 1_000_000) {
	let now = start;
	return { now: () => now, advance: (ms: number) => (now += ms) };
}

type Rig = {
	store: CredentialStore;
	models: MutableModels;
	devin: FauxProviderHandle;
	sol: FauxProviderHandle;
	swe2: Model<string>;
	clock: { now: () => number; advance: (ms: number) => number };
	logs: string[];
};

/**
 * Registry with faux devin (SWE-2 family) and faux openai-codex (Sol), wrapped exactly like the
 * createBotModels outermost layer. `codexCredential: null` means no stored account credential.
 */
function rig(opts: { codexCredential?: Credential | null; solModels?: FauxModelDefinition[] } = {}): Rig {
	const codex = opts.codexCredential === undefined ? oauthCredential : opts.codexCredential;
	const store = fakeStore(codex ? { "openai-codex": codex } : {});
	const models = createModels({ credentials: store });
	const devin = fauxProvider({ provider: "devin", api: "devin-agent", models: SWE_MODELS });
	const sol = oauthFaux("openai-codex", "openai-codex-responses", opts.solModels ?? SOL_MODELS);
	models.setProvider(devin.provider);
	models.setProvider(sol.provider);
	const timer = clock();
	const logs: string[] = [];
	withSweQuotaFallback(models, store, { now: timer.now, log: (m) => logs.push(m) });
	return { store, models, devin, sol, swe2: models.getModel("devin", "swe-2")! as Model<string>, clock: timer, logs };
}

const quotaError = (message = QUOTA) => fauxAssistantMessage("", { stopReason: "error", errorMessage: message });

describe("withSweQuotaFallback", () => {
	for (const family of ["simple", "raw"] as const) {
		const complete = (r: Rig) => family === "simple" ? r.models.completeSimple(r.swe2, context) : r.models.complete(r.swe2 as never, context);

		test(`quota guard ${family}: unavailable auth holds cooldown; returning auth and expiry recover`, async () => {
			const r = rig({ codexCredential: null });
			r.devin.setResponses([quotaError(), fauxAssistantMessage("SWE after reset")]);
			r.sol.setResponses([fauxAssistantMessage("auth returned")]);
			expect((await complete(r)).errorMessage).toBe(QUOTA);
			r.clock.advance(89_999);
			const held = await complete(r);
			expect(r.devin.state.callCount).toBe(1);
			expect(r.sol.state.callCount).toBe(0);
			expect(held.provider).toBe("devin");
			expect(held.stopReason).toBe("error");
			expect(held.errorMessage).toContain("cooldown");
			await r.store.modify("openai-codex", async () => oauthCredential);
			expect((await complete(r)).provider).toBe("openai-codex");
			expect(r.devin.state.callCount).toBe(1);
			expect(r.sol.state.callCount).toBe(1);
			await r.store.delete("openai-codex");
			r.clock.advance(1);
			expect((await complete(r)).provider).toBe("devin");
			expect(r.devin.state.callCount).toBe(2);
		});

		for (const content of [
			[{ type: "text" as const, text: "terminal text" }],
			[{ type: "thinking" as const, thinking: "terminal thinking" }],
			[fauxToolCall("bash", { command: "synthetic-only" })],
			[],
		]) {
			test(`quota guard ${family}: terminal-only ${content[0]?.type ?? "empty"} content`, async () => {
				const r = rig();
				let starts = 0;
				const terminal = () => {
					starts++;
					const stream = new AssistantMessageEventStream();
					const failure = { ...quotaError(), content, provider: "devin", api: "devin-agent", model: "swe-2" };
					stream.push({ type: "error", reason: "error", error: failure });
					stream.end(failure);
					return stream;
				};
				r.models.setProvider({ ...r.devin.provider, stream: terminal, streamSimple: terminal });
				r.sol.setResponses([fauxAssistantMessage("eligible only when empty")]);
				const result = await complete(r);
				expect(starts).toBe(1);
				expect(r.sol.state.callCount).toBe(content.length ? 0 : 1);
				if (content.length) {
					expect(result.provider).toBe("devin");
					expect(result.stopReason).toBe("error");
					expect(result.content).toEqual(content);
				}
			});
		}

		for (const message of [
			"request timed out: outcome unknown; previous resource_exhausted quota denial",
			"timeout after HTTP 429 quota message",
			"request aborted; previous resource_exhausted",
			"request cancelled; previous 429 too many requests",
			"execution outcome unknown; resource_exhausted",
			"unknown outcome; quota exceeded",
			"uncertain delivery after resource_exhausted",
			"ambiguous completion after quota denial",
		]) {
			test(`quota guard ${family}: excludes uncertain failure ${message}`, async () => {
				const r = rig();
				r.devin.setResponses([quotaError(message), fauxAssistantMessage("fresh SWE start")]);
				r.sol.setResponses([fauxAssistantMessage("must not run")]);
				const result = await complete(r);
				expect(result.provider).toBe("devin");
				expect(result.errorMessage).toBe(message);
				expect(r.sol.state.callCount).toBe(0);
				// An uncertain failure must not poison the next request with a quota cooldown.
				expect((await complete(r)).provider).toBe("devin");
				expect(r.devin.state.callCount).toBe(2);
				expect(r.sol.state.callCount).toBe(0);
			});
		}
		for (const message of ["resource_exhausted: quota exceeded; reset time unknown", "429 too many requests; unknown reset time"]) {
			test(`quota guard ${family}: definite denial with ${message} remains eligible`, async () => {
				const r = rig();
				r.devin.setResponses([quotaError(message), fauxAssistantMessage("reset SWE")]);
				r.sol.setResponses([fauxAssistantMessage("fallback"), fauxAssistantMessage("cooldown")]);
				expect((await complete(r)).provider).toBe("openai-codex");
				expect((await complete(r)).provider).toBe("openai-codex");
				expect(r.devin.state.callCount).toBe(1);
				r.clock.advance(15 * 60_000);
				expect((await complete(r)).provider).toBe("devin");
				expect(r.devin.state.callCount).toBe(2);
			});
		}
	}

	for (const family of ["simple", "raw"] as const) {
		for (const effort of ["high", "max"] as const) {
			test(`${family} preserves common limits and clamps ${effort} on first fallback and cooldown`, async () => {
				const { models, devin, sol, swe2 } = rig();
				devin.setResponses([quotaError()]);
				const seen: Record<string, unknown>[] = [];
				sol.setResponses(Array.from({ length: 2 }, () => (_c: unknown, options: unknown) => {
					seen.push({ ...(options as object) });
					return fauxAssistantMessage("ok");
				}));
				const signal = new AbortController().signal;
				const request = { maxTokens: 7, timeoutMs: 1234, maxRetries: 0, maxRetryDelayMs: 42, websocketConnectTimeoutMs: 321, signal, sessionId: "limit-test",
					[family === "simple" ? "reasoning" : "reasoningEffort"]: effort,
					headers: { secret: "synthetic" }, baseUrl: "https://unused.invalid", env: { SECRET: "synthetic" },
					fetch: () => { throw new Error("must not cross"); }, transformHeaders: () => ({}), onPayload: () => ({}),
					samplingParams: { max_tokens: 9999 }, metadata: { secret: "synthetic" }, onResponse: () => {},
				};
				for (let i = 0; i < 2; i++) {
					const result = family === "simple" ? await models.completeSimple(swe2, context, request as never) : await models.complete(swe2 as never, context, request as never);
					expect(result.provider).toBe("openai-codex");
				}
				expect(devin.state.callCount).toBe(1);
				expect(sol.state.callCount).toBe(2);
				for (const options of seen) {
					for (const key of ["maxTokens", "timeoutMs", "maxRetries", "maxRetryDelayMs", "websocketConnectTimeoutMs", "signal", "sessionId"] as const) expect(options[key]).toBe(request[key]);
					expect(options[family === "simple" ? "reasoning" : "reasoningEffort"]).toBe("high");
					expect(options[family === "simple" ? "reasoningEffort" : "reasoning"]).toBeUndefined();
					for (const key of ["headers", "baseUrl", "env", "fetch", "transformHeaders", "onPayload", "samplingParams", "metadata", "onResponse"]) expect(options[key]).toBeUndefined();
					expect(options.apiKey).toBe(ACCESS_TOKEN);
				}
			});
		}
	}

	test("newest approved registered Sol wins numerically, not pinned6.1 or an alias", async () => {
		const { models, devin, sol, swe2 } = rig({ solModels: [
			{ id: "gpt-6.1-sol", reasoning: true }, { id: "gpt-6.2-sol", reasoning: true },
			{ id: "gpt-6.10-sol", reasoning: true }, { id: "gpt-99-sol-preview", reasoning: true },
		] });
		devin.setResponses([quotaError()]);
		sol.setResponses([fauxAssistantMessage("latest")]);
		expect((await models.completeSimple(swe2, context)).model).toBe("gpt-6.10-sol");
	});

	test("older-only and alias-only registries cannot substitute an unapproved Sol", async () => {
		for (const id of ["gpt-5.6-sol", "gpt-6-sol", "gpt-6.2-sol-preview"]) {
			const { models, devin, sol, swe2 } = rig({ solModels: [{ id, reasoning: true }] });
			devin.setResponses([quotaError()]);
			expect((await models.completeSimple(swe2, context)).provider).toBe("devin");
			expect(sol.state.callCount).toBe(0);
		}
	});

	test("unknown timeout outcome never falls back", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError("request timed out: outcome unknown")]);
		expect((await models.completeSimple(swe2, context)).provider).toBe("devin");
		expect(sol.state.callCount).toBe(0);
	});
	test("SWE-2 resource_exhausted before output retries once on authenticated Sol", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		sol.setResponses([fauxAssistantMessage("sol answer")]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("stop");
		expect(result.provider).toBe("openai-codex");
		expect(result.model).toBe("gpt-6.1-sol");
		expect(devin.state.callCount).toBe(1);
		expect(sol.state.callCount).toBe(1);
	});

	test("fallback carries only account-derived auth plus signal/session/effort; nothing Devin crosses providers", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		let seen: Record<string, unknown> = {};
		sol.setResponses([(_ctx, options) => {
			seen = { ...(options as object) };
			return fauxAssistantMessage("ok");
		}]);
		const result = await models.completeSimple(swe2, context, {
			reasoning: "low",
			sessionId: "sess-1",
			headers: { "x-devin-secret": "nope" },
			transformHeaders: (h: Record<string, unknown>) => h,
			fetch: (async () => new Response()) as unknown as typeof fetch,
			onPayload: (p: unknown) => p,
			env: { DEVIN_PROXY: "x" },
		} as never);
		expect(result.provider).toBe("openai-codex");
		expect(seen.reasoning).toBe("medium");
		expect(seen.sessionId).toBe("sess-1");
		// The apiKey the provider sees is derived from the stored account credential by toAuth.
		expect(seen.apiKey).toBe(ACCESS_TOKEN);
		for (const key of ["headers", "transformHeaders", "fetch", "baseUrl", "onPayload", "env"]) {
			expect(seen[key], `leaked ${key}`).toBeUndefined();
		}
		expect(devin.state.callCount).toBe(1);
	});

	test("a caller effort above medium is preserved when Sol supports it", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		let seen: Record<string, unknown> = {};
		sol.setResponses([(_c, options) => {
			seen = { ...(options as object) };
			return fauxAssistantMessage("ok");
		}]);
		await models.completeSimple(swe2, context, { reasoning: "high" } as never);
		expect(seen.reasoning).toBe("high");
	});

	test("complete()/stream() path falls back too and forwards reasoningEffort, not a caller key", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		let seen: Record<string, unknown> = {};
		sol.setResponses([(_c, options) => {
			seen = { ...(options as object) };
			return fauxAssistantMessage("ok");
		}]);
		const result = await models.complete(swe2 as never, context);
		expect(result.provider).toBe("openai-codex");
		expect(seen.reasoningEffort).toBe("medium");
		expect(seen.apiKey).toBe(ACCESS_TOKEN);
	});

	test("an aborted failure event never falls back", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([fauxAssistantMessage("", { stopReason: "aborted", errorMessage: "Request aborted" })]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("aborted");
		expect(result.provider).toBe("devin");
		expect(devin.state.callCount).toBe(1);
		expect(sol.state.callCount).toBe(0);
	});

	test("a request aborted before dispatch never reaches either provider", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		const controller = new AbortController();
		controller.abort();
		const result = await models.completeSimple(swe2, context, { signal: controller.signal });
		expect(result.stopReason).not.toBe("stop");
		expect(devin.state.callCount).toBe(0);
		expect(sol.state.callCount).toBe(0);
	});

	test("explicit apiKey opts the request out entirely", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		const result = await models.completeSimple(swe2, context, { apiKey: "caller-key" });
		expect(result.stopReason).toBe("error");
		expect(devin.state.callCount).toBe(1);
		expect(sol.state.callCount).toBe(0);
	});

	test("non-quota failures (auth, 5xx, overloaded, context) keep ordinary behaviour", async () => {
		for (const message of ["401 OAuth refresh failed: invalid_grant", "500 Internal server error", "529 overloaded_error: Overloaded", "prompt is too long: 999999 tokens > 200000 maximum"]) {
			const { models, devin, sol, swe2 } = rig();
			devin.setResponses([quotaError(message)]);
			const result = await models.completeSimple(swe2, context);
			expect(result.stopReason).toBe("error");
			expect(result.provider).toBe("devin");
			expect(sol.state.callCount, `fell back on: ${message}`).toBe(0);
		}
	});

	test("partial output commits the stream: text then quota error never falls back", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([fauxAssistantMessage("visible partial", { stopReason: "error", errorMessage: QUOTA })]);
		sol.setResponses([fauxAssistantMessage("sol answer")]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("error");
		expect(result.provider).toBe("devin");
		expect(sol.state.callCount).toBe(0);
	});

	test("tool call content also commits the stream", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([fauxAssistantMessage([fauxToolCall("bash", { command: "ls" })], { stopReason: "error", errorMessage: QUOTA })]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("error");
		expect(sol.state.callCount).toBe(0);
	});

	test("cooldown redirects later SWE starts to Sol until the observed reset, then SWE resumes", async () => {
		const { models, devin, sol, swe2, clock } = rig();
		// resets_in_seconds: 90 in QUOTA -> 90s cooldown from parseRetryAfterMs.
		devin.setResponses([quotaError(), fauxAssistantMessage("swe again")]);
		sol.setResponses([fauxAssistantMessage("sol 1"), fauxAssistantMessage("sol 2")]);
		expect((await models.completeSimple(swe2, context)).provider).toBe("openai-codex");
		expect(devin.state.callCount).toBe(1);
		// Second request inside cooldown never touches devin.
		expect((await models.completeSimple(swe2, context)).provider).toBe("openai-codex");
		expect(devin.state.callCount).toBe(1);
		expect(sol.state.callCount).toBe(2);
		// After the reset the SWE family is tried first again.
		clock.advance(91_000);
		const third = await models.completeSimple(swe2, context);
		expect(third.provider).toBe("devin");
		expect(third.model).toBe("swe-2");
		expect(devin.state.callCount).toBe(2);
	});

	test("concurrent requests share the cooldown and each falls back at most once", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError(), quotaError()]);
		sol.setResponses([fauxAssistantMessage("a"), fauxAssistantMessage("b")]);
		const [r1, r2] = await Promise.all([models.completeSimple(swe2, context), models.completeSimple(swe2, context)]);
		expect(r1.provider).toBe("openai-codex");
		expect(r2.provider).toBe("openai-codex");
		// At most one SWE attempt per generation; the loser of the race is redirected by the cooldown.
		expect(devin.state.callCount).toBeLessThanOrEqual(2);
		expect(sol.state.callCount).toBe(2);
	});

	test("no stored openai-codex credential -> original SWE error, no fallback", async () => {
		const { models, devin, sol, swe2 } = rig({ codexCredential: null });
		devin.setResponses([quotaError()]);
		sol.setResponses([fauxAssistantMessage("should not run")]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("error");
		expect(result.provider).toBe("devin");
		expect(result.errorMessage).toBe(QUOTA);
		expect(sol.state.callCount).toBe(0);
	});

	test("no registered Sol model -> original SWE error, no fallback call", async () => {
		const { models, devin, sol, swe2 } = rig({ solModels: [{ id: "gpt-6.1-terra", name: "Terra", reasoning: true }] });
		devin.setResponses([quotaError()]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("error");
		expect(result.provider).toBe("devin");
		expect(sol.state.callCount).toBe(0);
	});

	test("a failing fallback is terminal: no second cross-provider attempt, no SWE replay", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([quotaError()]);
		sol.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "sol 429 too many requests" })]);
		const result = await models.completeSimple(swe2, context);
		expect(result.stopReason).toBe("error");
		expect(result.provider).toBe("openai-codex");
		expect(devin.state.callCount).toBe(1);
		expect(sol.state.callCount).toBe(1);
	});

	test("non-SWE providers are a no-op even on quota errors", async () => {
		const { models, devin, sol } = rig();
		const other = fauxProvider({ provider: "openai", api: "openai-responses", models: [{ id: "gpt-6.1", reasoning: true }] });
		models.setProvider(other.provider);
		other.setResponses([quotaError()]);
		const result = await models.completeSimple(models.getModel("openai", "gpt-6.1")! as never, context);
		expect(result.stopReason).toBe("error");
		expect(result.provider).toBe("openai");
		expect(devin.state.callCount).toBe(0);
		expect(sol.state.callCount).toBe(0);
	});

	test("successful SWE response passes through unchanged", async () => {
		const { models, devin, sol, swe2 } = rig();
		devin.setResponses([fauxAssistantMessage("swe answer")]);
		const result = await models.completeSimple(swe2, context);
		expect(result.provider).toBe("devin");
		expect(result.stopReason).toBe("stop");
		expect(sol.state.callCount).toBe(0);
	});
});

describe("createBotModels wiring", () => {
	test("real registry: quota-denied faux devin fail-stops on devin; openai-codex Sol is never invoked (fallback removed 2026-12-19)", async () => {
		const base = join(import.meta.dir, "..", ".dinobot", "quota-closure", "test-temp");
		await mkdir(base, { recursive: true });
		const dir = await mkdtemp(join(base, "fallback-"));
		dirs.push(dir);
		const credentials = openCredentialFile(dir);
		await credentials.addAccount("openai-codex", { ...oauthCredential });
		const models = createBotModels({ credentials });
		// Swap transports after wiring: setProvider replaces by id, so models.stream still applies auth.
		// createBotModels no longer wraps withSweQuotaFallback (Owner decision 2026-12-19): a SWE quota
		// denial settles unanswered on devin even though a stored Sol account credential exists.
		const devin = fauxProvider({ provider: "devin", api: "devin-agent", models: SWE_MODELS });
		const sol = oauthFaux("openai-codex", "openai-codex-responses", SOL_MODELS);
		models.setProvider(devin.provider);
		models.setProvider(sol.provider);
		devin.setResponses([quotaError(), fauxAssistantMessage("SWE recovered")]);
		sol.setResponses([fauxAssistantMessage("MUST NEVER BE SERVED")]);
		const denied = await models.completeSimple(models.getModel("devin", "swe-2")! as never, context);
		expect(denied.stopReason).toBe("error");
		expect(denied.provider).toBe("devin");
		expect(denied.errorMessage).toBe(QUOTA);
		expect(sol.state.callCount).toBe(0);
		const recovered = await models.completeSimple(models.getModel("devin", "swe-2")! as never, context);
		expect(recovered.stopReason).toBe("stop");
		expect(recovered.provider).toBe("devin");
		expect(recovered.model).toBe("swe-2");
		expect(devin.state.callCount).toBe(2);
		expect(sol.state.callCount).toBe(0);
	});
});
