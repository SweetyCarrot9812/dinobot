import { expect, test } from "bun:test";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { registerOpenAITerra } from "../src/auth/openai-terra.ts";
import { createBotModels, openCredentialFile } from "../src/auth/index.ts";
import { fastPayload, fastState } from "../src/core/fast.ts";

for (const provider of ["openai", "openai-codex"]) {
	test(provider + " Terra registration preserves catalog and is idempotent", () => {
		const models = builtinModels();
		const before = models.getProvider(provider)!;
		const existing = before.getModels();
		registerOpenAITerra(models);
		registerOpenAITerra(models);
		const after = models.getProvider(provider)!;
		expect(after.auth).toBe(before.auth);
		expect(after.stream).toBe(before.stream);
		expect(after.getModels().filter(m => m.id === "gpt-6.1-terra")).toHaveLength(1);
		for (const model of existing) expect(models.getModel(provider, model.id)).toEqual(model);
		// pi-ai ships Terra natively since 1.5.0, so the supplement now no-ops; the entry is correct either way.
		// Pin only what both sources agree on so the test passes whether the native entry or the supplement wins.
		const terra = models.getModel(provider, "gpt-6.1-terra")!;
		expect(terra).toMatchObject({ name: "GPT-6.1 Terra", maxTokens: 128000,
			cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25,
				tiers: [{ inputTokensAbove: 272000, input: 2, output: 7.5, cacheRead: 0.1, cacheWrite: 2.5 }] },
			thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } });
		expect(terra.contextWindow).toBeGreaterThanOrEqual(272000);
		expect(fastState(models, { provider, modelId: terra.id }, null)).toEqual({ fast: false, fastSupported: true });
		expect(fastPayload({ model: terra.id }, provider, terra.id)).toEqual({ model: terra.id, service_tier: "priority" });
	});
}

test("daemon model construction exposes Terra without changing credentials", async () => {
	// Construction/listing must not read or write the credential file.
	const credentials = openCredentialFile(import.meta.dir + "/nonexistent-terra-credentials");
	const models = createBotModels({ credentials });
	for (const provider of ["openai", "openai-codex"]) expect(models.getModel(provider, "gpt-6.1-terra")?.id).toBe("gpt-6.1-terra");
});
