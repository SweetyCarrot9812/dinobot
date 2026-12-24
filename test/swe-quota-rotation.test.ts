import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { OAuthCredential } from "@earendil-works/pi-ai";
import { createModels, type Provider } from "@earendil-works/pi-ai/models";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { createBotModels, openCredentialFile } from "../src/auth/index.ts";
import { recordServedAccount, withAccountRotation } from "../src/auth/rotation.ts";

// Owned synthetic account pools only; no env-file, real credentials, daemon or network.
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const context = { messages: [{ role: "user" as const, content: "hello", timestamp: 1 }] };
const credential = (id: string): OAuthCredential => ({ type: "oauth", access: `synthetic-${id}`, refresh: "synthetic-refresh", accountId: id, expires: Date.now() + 3_600_000 });

async function storeFor(provider: string) {
	const base = join(import.meta.dir, "..", ".dinobot", "thread-model-control", "test-temp");
	await mkdir(base, { recursive: true });
	const dir = await mkdtemp(join(base, "accounts-"));
	dirs.push(dir);
	const store = openCredentialFile(dir);
	await store.addAccount(provider, credential("one"));
	await store.addAccount(provider, credential("two"));
	await store.activate(provider, "1");
	return store;
}

function accountFaux(provider: string, ids: string[]) {
	const handle = fauxProvider({ provider, models: ids.map(id => ({ id, reasoning: true })) });
	const transport: Provider = { ...handle.provider, auth: { oauth: { name: provider, login: async () => { throw new Error("no test login"); }, refresh: async c => c, toAuth: async c => ({ apiKey: c.access }) } } };
	return { ...handle, provider: recordServedAccount(transport) };
}

for (const family of ["simple", "raw"] as const) {
	for (const denial of ["429 rate_limit_error: Too Many Requests", "resource_exhausted: free model quota exceeded"]) {
		test(`real createBotModels ${family}: two SWE accounts, one denied generation then one Sol start (${denial})`, async () => {
			const credentials = await storeFor("devin");
			await credentials.addAccount("openai-codex", credential("sol"));
			const logs: string[] = [];
			const models = createBotModels({ credentials }, undefined, { log: m => logs.push(m) });
			const devin = accountFaux("devin", ["swe-2"]);
			const sol = accountFaux("openai-codex", ["gpt-6.1-sol", "gpt-6.2-sol"]);
			models.setProvider(devin.provider);
			models.setProvider(sol.provider);
			devin.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: denial }), fauxAssistantMessage("must not rotate to SWE two")]);
			const seen: Record<string, unknown>[] = [];
			sol.setResponses([(_c, options) => { seen.push({ ...(options as object) }); return fauxAssistantMessage("sol"); }]);
			const model = models.getModel("devin", "swe-2")!;
			const request = { maxTokens: 7, [family === "simple" ? "reasoning" : "reasoningEffort"]: "high" };
			const result = family === "simple" ? await models.completeSimple(model as never, context, request as never) : await models.complete(model as never, context, request as never);
			expect(result.provider).toBe("openai-codex");
			expect(result.model).toBe("gpt-6.2-sol");
			expect(devin.state.callCount).toBe(1);
			expect(sol.state.callCount).toBe(1);
			expect(logs.filter(m => m.includes("falling back to"))).toHaveLength(1);
			expect(seen[0]?.maxTokens).toBe(7);
			expect(seen[0]?.[family === "simple" ? "reasoning" : "reasoningEffort"]).toBe("high");
			expect(seen[0]?.apiKey).toBe("synthetic-sol");
		});
	}
}

for (const family of ["simple", "raw"] as const) {
	for (const message of ["timeout after HTTP 429 quota message", "unknown outcome; quota exceeded"]) {
		test(`combined no-replay ${family}: ${message}`, async () => {
			const store = await storeFor("devin");
			await store.addAccount("openai-codex", credential("sol"));
			const logs: string[] = [];
			const models = createBotModels({ credentials: store }, undefined, { log: m => logs.push(m) });
			const swe = accountFaux("devin", ["swe-2"]);
			const sol = accountFaux("openai-codex", ["gpt-6.1-sol"]);
			models.setProvider(swe.provider);
			models.setProvider(sol.provider);
			swe.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: message }), fauxAssistantMessage("fresh request")]);
			sol.setResponses([fauxAssistantMessage("must not run")]);
			const before = await store.pools();
			const complete = () => family === "simple" ? models.completeSimple(models.getModel("devin", "swe-2")! as never, context) : models.complete(models.getModel("devin", "swe-2")! as never, context);
			const result = await complete();
			const rotations = logs.filter(m => m.includes("switched to")).length;
			expect([swe.state.callCount, sol.state.callCount, rotations]).toEqual([1, 0, 0]);
			expect(result.errorMessage).toBe(message);
			expect(result.stopReason).toBe("error");
			expect(result.provider).toBe("devin");
			expect(await store.pools()).toEqual(before);
			// A new caller request is permitted; the unknown outcome must not create cooldown/block state.
			expect((await complete()).stopReason).toBe("stop");
			expect([swe.state.callCount, sol.state.callCount]).toEqual([2, 0]);
		});
	}
	for (const denial of ["resource_exhausted: quota exceeded; reset time unknown", "429 too many requests; unknown reset time"]) {
		test(`combined definite quota ${family}: ${denial}`, async () => {
			const store = await storeFor("devin");
			await store.addAccount("openai-codex", credential("sol"));
			const logs: string[] = [];
			const models = createBotModels({ credentials: store }, undefined, { log: m => logs.push(m) });
			const swe = accountFaux("devin", ["swe-2"]);
			const sol = accountFaux("openai-codex", ["gpt-6.1-sol"]);
			models.setProvider(swe.provider); models.setProvider(sol.provider);
			swe.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: denial })]);
			sol.setResponses([fauxAssistantMessage("fallback"), fauxAssistantMessage("cooldown")]);
			for (let n = 0; n < 2; n++) {
				const result = family === "simple" ? await models.completeSimple(models.getModel("devin", "swe-2")! as never, context) : await models.complete(models.getModel("devin", "swe-2")! as never, context);
				expect(result.provider).toBe("openai-codex");
			}
			expect([swe.state.callCount, sol.state.callCount, logs.filter(m => m.includes("switched to")).length]).toEqual([1, 2, 0]);
			expect((await store.selected("devin"))?.id).toBe("1");
		});
	}
	test(`combined normal auth rotation ${family}`, async () => {
		const store = await storeFor("devin");
		await store.addAccount("openai-codex", credential("sol"));
		const models = createBotModels({ credentials: store }, undefined, { log: () => {} });
		const swe = accountFaux("devin", ["swe-2"]);
		const sol = accountFaux("openai-codex", ["gpt-6.1-sol"]);
		models.setProvider(swe.provider); models.setProvider(sol.provider);
		swe.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "401 invalid_grant" }), fauxAssistantMessage("second account")]);
		const result = family === "simple" ? await models.completeSimple(models.getModel("devin", "swe-2")! as never, context) : await models.complete(models.getModel("devin", "swe-2")! as never, context);
		expect(result.stopReason).toBe("stop");
		expect([swe.state.callCount, sol.state.callCount]).toEqual([2, 0]);
		expect((await store.selected("devin"))?.id).toBe("2");
	});
	for (const scenario of [{ provider: "devin", optIn: false }, { provider: "other", optIn: true }]) {
		test(`uncertainty guard remains opt-in ${family}: ${JSON.stringify(scenario)}`, async () => {
			const store = await storeFor(scenario.provider);
			const models = createModels({ credentials: store });
			const handle = accountFaux(scenario.provider, ["m"]);
			models.setProvider(handle.provider);
			handle.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "unknown outcome; quota exceeded" }), fauxAssistantMessage("second account")]);
			withAccountRotation(models, store, () => {}, { stopOnSweQuota: scenario.optIn });
			const result = family === "simple" ? await models.completeSimple(models.getModel(scenario.provider, "m")! as never, context) : await models.complete(models.getModel(scenario.provider, "m")! as never, context);
			// Global opt-in also covers non-SWE/fallback providers; preserving UNKNOWN replay is unsafe.
			expect(result.stopReason).toBe(scenario.optIn ? "error" : "stop");
			expect(handle.state.callCount).toBe(scenario.optIn ? 1 : 2);
			expect((await store.selected(scenario.provider))?.id).toBe(scenario.optIn ? "1" : "2");
		});
	}
	for (const content of [[{ type: "text" as const, text: "terminal only" }], [fauxToolCall("bash", { command: "synthetic-only" })]]) {
		test(`combined terminal-only output ${family}: ${content[0]!.type}`, async () => {
			const store = await storeFor("devin");
			await store.addAccount("openai-codex", credential("sol"));
			const models = createBotModels({ credentials: store }, undefined, { log: () => {} });
			const swe = accountFaux("devin", ["swe-2"]);
			const sol = accountFaux("openai-codex", ["gpt-6.1-sol"]);
			let starts = 0;
			const terminal = () => {
				starts++;
				const stream = new AssistantMessageEventStream();
				const failure = { ...fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 quota exceeded" }), content, provider: "devin", model: "swe-2" };
				stream.push({ type: "error", reason: "error", error: failure }); stream.end(failure); return stream;
			};
			models.setProvider({ ...swe.provider, stream: terminal, streamSimple: terminal }); models.setProvider(sol.provider);
			const result = family === "simple" ? await models.completeSimple(models.getModel("devin", "swe-2")! as never, context) : await models.complete(models.getModel("devin", "swe-2")! as never, context);
			expect([starts, sol.state.callCount]).toEqual([1, 0]);
			expect(result.content).toEqual(content);
			expect(result.stopReason).toBe("error");
		});
	}
}

for (const scenario of [
	{ provider: "devin", optIn: false, error: "429 rate_limit_error" },
	{ provider: "other", optIn: true, error: "429 rate_limit_error" },
	{ provider: "devin", optIn: true, error: "401 invalid_grant" },
]) {
	test(`rotation unchanged: ${JSON.stringify(scenario)}`, async () => {
		const store = await storeFor(scenario.provider);
		const models = createModels({ credentials: store });
		const handle = accountFaux(scenario.provider, ["m"]);
		models.setProvider(handle.provider);
		handle.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: scenario.error }), fauxAssistantMessage("second account")]);
		withAccountRotation(models, store, () => {}, { stopOnSweQuota: scenario.optIn });
		const result = await models.completeSimple(models.getModel(scenario.provider, "m")! as never, context);
		expect(result.stopReason).toBe("stop");
		expect(handle.state.callCount).toBe(2);
		expect((await store.selected(scenario.provider))?.id).toBe("2");
	});
}

for (const family of ["simple", "raw"] as const) for (const message of ["timeout after HTTP 429 quota message", "unknown outcome; quota exceeded"]) {
 test(`two SWE + two Sol fallback uncertainty ${family}: ${message}`, async () => {
  const store = await storeFor("devin");
  await store.addAccount("openai-codex", credential("sol-one"));
  await store.addAccount("openai-codex", credential("sol-two"));
  const logs: string[] = [];
  const models = createBotModels({ credentials: store }, undefined, { log: m => logs.push(m) });
  const swe = accountFaux("devin", ["swe-2"]), sol = accountFaux("openai-codex", ["gpt-6.1-sol"]);
  models.setProvider(swe.provider); models.setProvider(sol.provider);
  swe.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "resource_exhausted: quota exceeded" })]);
  sol.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: message }), fauxAssistantMessage("UNSAFE REPLAY")]);
  const before = await store.pools();
  const model = models.getModel("devin", "swe-2")!;
  const result = family === "simple" ? await models.completeSimple(model as never, context) : await models.complete(model as never, context);
  expect([swe.state.callCount, sol.state.callCount, logs.filter(m => m.includes("switched to")).length]).toEqual([1, 1, 0]);
  expect(result.errorMessage).toBe(message); expect(result.stopReason).toBe("error");
  expect(result.provider).toBe("openai-codex"); expect(await store.pools()).toEqual(before);
 });
}
