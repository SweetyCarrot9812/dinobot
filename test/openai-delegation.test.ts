import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { defineTask, MemoryStorage, type TaskId } from "@earendil-works/pi-durable";
import { openBot, type Bot } from "../src/core/bot.ts";
import { subagentsExtension, type SubagentSpawner, type SpawnApi } from "../src/extensions/subagents.ts";
import { registerOpenAITerra } from "../src/auth/openai-terra.ts";
import { HEAD_DELEGATION_POLICY } from "../src/core/delegation-policy.ts";

const bots: Bot[] = [];
afterEach(async () => { for (const bot of bots.splice(0)) await bot.close(context); });

test("task and DAG expose the same quality/token-efficiency policy", async () => {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "fixture" }] });
	const models = createModels(); models.setProvider(faux.provider);
	const bot = await openBot({ storage: new MemoryStorage(), models, defaultModel: { provider: "faux", modelId: "fixture" }, toolMode: "direct", plugins: [] }, context);
	bots.push(bot);
	let seen: TranscriptContext | undefined;
	faux.setResponses([request => { seen = request; return fauxAssistantMessage("ok"); }]);
	const conversation = await bot.conversation("test", "policy", context);
	await (await conversation.submit({ type: "input", content: "hello" }, context)).wait(context);
	expect(getCurrentTools(seen?.messages ?? []).find(tool => tool.name === "task")?.description).toContain(HEAD_DELEGATION_POLICY);
	const system = (seen?.messages ?? []).filter(m => m.role === "system").map(m => JSON.stringify(m)).join(" ");
	expect(system).toContain(HEAD_DELEGATION_POLICY);
	for (const phrase of ["token efficiency", "retry risk", "Do not reduce required verification", "fix every child to medium"]) expect(HEAD_DELEGATION_POLICY).toContain(phrase);
});

for (const [headProvider, headId, provider, modelId, reasoning] of [
	["openai-codex", "gpt-6.1-sol", "openai-codex", "gpt-6-luna", "low"],
	["anthropic", "claude-sonnet-4-6", "openai-codex", "gpt-6.1-terra", "high"],
	["openai-codex", "gpt-6-luna", "anthropic", "claude-sonnet-4-6", "medium"],
] as const) {
	test(headId + " HEAD explicitly configures " + modelId + " / " + reasoning, async () => {
		const models = builtinModels(); registerOpenAITerra(models);
		const bot = await openBot({ storage: new MemoryStorage(), models, defaultModel: { provider: headProvider, modelId: headId }, toolMode: "direct", plugins: [] }, context);
		bots.push(bot);
		const holder: { current?: SubagentSpawner } = {};
		subagentsExtension(() => bot.harness, bot.work, [], holder);
		const parent = await bot.conversation("test", modelId, context);
		const pending = defineTask({ name: "fixture.openai.pending", version: 1, initial: () => ({ phase: "wait" as const }), phases: { wait: async () => {} }, abort: async () => {} });
		const taskId = await bot.harness.commit(tx => tx.createTask(pending, {}, { conversationId: parent.id, ownership: { kind: "conversation" } }), context) as TaskId<string>;
		const api: SpawnApi = { conversationId: parent.id, taskId, agent: parent.agent.bind(parent), commit: bot.harness.commit.bind(bot.harness), models };
		const ref = await holder.current!.spawn({ description: "explicit child", prompt: "no run needed", background: true, model: provider + "/" + modelId, reasoning }, api, context);
		const child = (await bot.harness.conversation(ref.conversationId, context))!;
		expect((await child.agent(context)).model).toEqual({ provider, modelId });
		expect((await child.agent(context)).thinkingLevel).toBe(reasoning);
		expect((await parent.agent(context)).model?.modelId).toBe(headId);
	});
}
