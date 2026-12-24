import type { MutableModels } from "@earendil-works/pi-ai/models";

/** Supplement until pi-ai ships GPT-6.2/6.3; existing entries always win.
 * Model pages: https://pi.dev/models/openai-codex/gpt-6-2-sol and .../gpt-6-2-astra
 * (announcements: https://openai.com/index/introducing-gpt-6-2-astra-sol/ and
 * https://openai.com/index/introducing-gpt-6-3-astra/).
 * Sol: 500K context. Astra: 272K context on the Codex subscription backend (the raw
 * API advertises 1.05M for GPT-6.3 Astra, but the subscription is entitlement-capped;
 * GPT-6.2 Astra documents 272K on pi.dev). Both are subscription/account-entitlement
 * gated server-side; registration only makes the id selectable. Ultra and the 6.3
 * persistent reasoning mode are not pi-ai efforts, so they stay unmapped.
 */
export function registerOpenAIGpt62(models: MutableModels): void {
	for (const id of ["openai", "openai-codex"]) {
		const provider = models.getProvider(id);
		if (!provider) continue;
		const solTemplate = provider.getModels().find(model => model.id === "gpt-6.1-sol");
		const astraTemplate = provider.getModels().find(model => model.id === "gpt-6-astra");
		if (!solTemplate && !astraTemplate) continue;
		const added: ReturnType<typeof provider.getModels>[number][] = [];

		if (solTemplate && !provider.getModels().some(model => model.id === "gpt-6.2-sol")) {
			added.push({
				...solTemplate,
				id: "gpt-6.2-sol", name: "GPT-6.2 Sol",
				contextWindow: 500_000, maxTokens: 128_000,
				cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5,
					tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }] },
				thinkingLevelMap: { off: id === "openai" ? "none" : null, minimal: null,
					low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
			});
		}
		if (astraTemplate && !provider.getModels().some(model => model.id === "gpt-6.2-astra")) {
			added.push({
				...astraTemplate,
				id: "gpt-6.2-astra", name: "GPT-6.2 Astra",
				contextWindow: 272_000, maxTokens: 128_000,
				cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
					tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }] },
				thinkingLevelMap: { off: id === "openai" ? "none" : null, minimal: null,
					low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
			});
		}
		if (astraTemplate && !provider.getModels().some(model => model.id === "gpt-6.3-astra")) {
			// List prices unchanged from GPT-6.2 Astra per https://developers.openai.com/api/docs/models/gpt-6.3-astra
			// (input $8, cached $0.4, cache write $10, output $40; long-context tier above 272K input).
			added.push({
				...astraTemplate,
				id: "gpt-6.3-astra", name: "GPT-6.3 Astra",
				contextWindow: 272_000, maxTokens: 128_000,
				cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
					tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }] },
				thinkingLevelMap: { off: id === "openai" ? "none" : null, minimal: null,
					low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
			});
		}
		if (added.length === 0) continue;
		models.setProvider({
			...provider,
			getModels: () => [...provider.getModels(), ...added],
			...(provider.getAllModels ? { getAllModels: () => [...provider.getAllModels!(), ...added] } : {}),
		});
	}
}
