import type { MutableModels } from "@earendil-works/pi-ai/models";

/** Supplement until pi-ai ships Terra; existing entries always win.
 * Pricing/output: https://developers.openai.com/api/docs/models/gpt-6.1-terra (2026-11-08).
 * Conservatively use Codex's advertised 500K window, not the API maximum (1.05M).
 * Ultra is not a pi-ai effort. Keep existing provider authentication and transport.
 */
export function registerOpenAITerra(models: MutableModels): void {
	for (const id of ["openai", "openai-codex"]) {
		const provider = models.getProvider(id);
		if (!provider || provider.getModels().some(model => model.id === "gpt-6.1-terra")) continue;
		const template = provider.getModels().find(model => model.id === "gpt-6.1-sol");
		if (!template) continue;
		const terra = {
			...template,
			id: "gpt-6.1-terra", name: "GPT-6.1 Terra",
			contextWindow: 500_000, maxTokens: 128_000,
			cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25,
				tiers: [{ inputTokensAbove: 272_000, input: 2, output: 7.5, cacheRead: 0.1, cacheWrite: 2.5 }] },
			thinkingLevelMap: { off: id === "openai" ? "none" : null, minimal: null,
				low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
		};
		models.setProvider({
			...provider,
			getModels: () => [...provider.getModels(), terra],
			...(provider.getAllModels ? { getAllModels: () => [...provider.getAllModels!(), terra] } : {}),
		});
	}
}
