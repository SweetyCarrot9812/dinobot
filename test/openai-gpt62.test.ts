import { expect, test } from "bun:test";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { registerOpenAIGpt62 } from "../src/auth/openai-gpt62.ts";
import { createBotModels, openCredentialFile } from "../src/auth/index.ts";
import { fastTier } from "../src/core/fast.ts";

for (const provider of ["openai", "openai-codex"]) {
	test(provider + " GPT-6.2 registration preserves catalog and is idempotent", () => {
		const models = builtinModels();
		const before = models.getProvider(provider)!;
		const existing = before.getModels();
		registerOpenAIGpt62(models);
		registerOpenAIGpt62(models);
		const after = models.getProvider(provider)!;
		expect(after.auth).toBe(before.auth);
		expect(after.stream).toBe(before.stream);
		expect(after.getModels().filter(m => m.id === "gpt-6.2-sol")).toHaveLength(1);
		expect(after.getModels().filter(m => m.id === "gpt-6.2-astra")).toHaveLength(1);
		expect(after.getModels().filter(m => m.id === "gpt-6.3-astra")).toHaveLength(1);
		for (const model of existing) expect(models.getModel(provider, model.id)).toEqual(model);
		const sol = models.getModel(provider, "gpt-6.2-sol")!;
		expect(sol).toMatchObject({ name: "GPT-6.2 Sol", contextWindow: 500000, maxTokens: 128000,
			cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
			thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", minimal: null } });
		expect(sol.thinkingLevelMap?.off).toBe(provider === "openai" ? "none" : null);
		const astra = models.getModel(provider, "gpt-6.2-astra")!;
		expect(astra).toMatchObject({ name: "GPT-6.2 Astra", contextWindow: 272000, maxTokens: 128000,
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 } });
		expect(astra.thinkingLevelMap?.off).toBe(provider === "openai" ? "none" : null);
		const astra63 = models.getModel(provider, "gpt-6.3-astra")!;
		expect(astra63).toMatchObject({ name: "GPT-6.3 Astra", contextWindow: 272000, maxTokens: 128000,
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
				tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }] },
			thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", minimal: null } });
		expect(astra63.thinkingLevelMap?.off).toBe(provider === "openai" ? "none" : null);
	});
}

test("fast tier lists GPT-6.2/6.3 models without a Codex default", () => {
	for (const provider of ["openai", "openai-codex"]) {
		expect(fastTier(provider, "gpt-6.2-sol")).toEqual({ kind: "openai", default: false });
		expect(fastTier(provider, "gpt-6.2-astra")).toEqual({ kind: "openai", default: false });
		expect(fastTier(provider, "gpt-6.3-astra")).toEqual({ kind: "openai", default: false });
	}
});

test("daemon model construction exposes GPT-6.2 without changing credentials", async () => {
	// Construction/listing must not read or write the credential file.
	const credentials = openCredentialFile(import.meta.dir + "/nonexistent-gpt62-credentials");
	const models = createBotModels({ credentials });
	for (const provider of ["openai", "openai-codex"]) {
		expect(models.getModel(provider, "gpt-6.2-sol")?.id).toBe("gpt-6.2-sol");
		expect(models.getModel(provider, "gpt-6.2-astra")?.id).toBe("gpt-6.2-astra");
		expect(models.getModel(provider, "gpt-6.3-astra")?.id).toBe("gpt-6.3-astra");
	}
});
