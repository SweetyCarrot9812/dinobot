import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineTask, MemoryStorage, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { type Bot, openBot } from "../src/core/bot.ts";
import { createRun, start, succeed } from "../src/core/dag.ts";
import { canonicalPredicate, nodeKey, type Plan } from "../src/core/plan.ts";
import { subagentsExtension, type SpawnApi, type SubagentSpawner } from "../src/extensions/subagents.ts";
import { childReasoning, THINKING_LEVELS } from "../src/core/reasoning.ts";
import { devinProvider } from "../src/auth/devin.ts";

const bots: Bot[] = [];
afterEach(async () => { for (const bot of bots.splice(0)) await bot.close(context); });

async function makeBot() {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "fixture" }] });
	faux.setResponses([() => fauxAssistantMessage("parent")]);
	// Reasoning-capable fixture model; SWE-2 is registered too so `model: "devin/swe-2"` resolves.
	faux.getModel("fixture")!.reasoning = true;
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(devinProvider());
	const bot = await openBot({ storage: new MemoryStorage(), models, defaultModel: { provider: "faux", modelId: "fixture" }, toolMode: "direct", plugins: [], settings: { retry: { enabled: false } } }, context);
	bots.push(bot);
	return { bot, models };
}

/** Creates a real pending task so task-scoped receipts (non-mission spawn path) validate. */
async function parentTask(bot: Bot, conversationId: ConversationId): Promise<TaskId<string>> {
	const pending = defineTask({ name: "fixture.spawn.pending", version: 1, initial: () => ({ phase: "wait" as const }), phases: { wait: async () => {} }, abort: async () => {} });
	return bot.harness.commit((tx) => tx.createTask(pending, {}, { conversationId, ownership: { kind: "conversation" } }), context) as Promise<TaskId<string>>;
}

describe("childReasoning validation", () => {
	test("rejects values outside the SDK level enum before any catalog lookup", () => {
		expect(() => childReasoning(undefined, undefined, "extreme")).toThrow(/Invalid reasoning level/);
		expect(() => childReasoning(undefined, undefined, 3)).toThrow(/Invalid reasoning level/);
		for (const level of THINKING_LEVELS) expect(childReasoning(undefined, undefined, level)).toBe(level);
	});
	test("rejects a level the resolved child model does not serve", () => {
		// SWE-2 serves only medium/high/max through its thinkingLevelMap.
		expect(() => childReasoning(modelsWithSwe2(), { provider: "devin", modelId: "swe-2" }, "low")).toThrow(/does not support reasoning level "low"/);
		expect(() => childReasoning(modelsWithSwe2(), { provider: "devin", modelId: "swe-2" }, "xhigh")).toThrow(/supported: medium, high, max/);
	});
	test("accepts each SWE-2 supported choice", () => {
		const models = modelsWithSwe2();
		for (const level of ["medium", "high", "max"] as const) {
			expect(childReasoning(models, { provider: "devin", modelId: "swe-2" }, level)).toBe(level);
		}
	});
});

function modelsWithSwe2() {
	const models = createModels();
	models.setProvider(devinProvider());
	return models;
}

describe("spawn reasoning wiring", () => {
	test("a requested level configures the child's thinkingLevel without touching the parent", async () => {
		const { bot, models } = await makeBot();
		const holder: { current?: SubagentSpawner } = {};
		subagentsExtension(() => bot.harness, bot.work, [], holder);
		const parent = await bot.conversation("test", "spawn", context);
		const api: SpawnApi = { conversationId: parent.id, taskId: await parentTask(bot, parent.id), agent: parent.agent.bind(parent), commit: bot.harness.commit.bind(bot.harness), models };
		const ref = await holder.current!.spawn({ description: "reasoned child", prompt: "p", background: true, reasoning: "high" }, api, context);
		const child = (await bot.harness.conversation(ref.conversationId, context))!;
		expect((await child.agent(context)).thinkingLevel).toBe("high");
		expect((await parent.agent(context)).thinkingLevel).toBe("off");
	});

	test("omission keeps legacy parent-level inheritance", async () => {
		const { bot, models } = await makeBot();
		const holder: { current?: SubagentSpawner } = {};
		subagentsExtension(() => bot.harness, bot.work, [], holder);
		const parent = await bot.conversation("test", "spawn-legacy", context);
		const api: SpawnApi = { conversationId: parent.id, taskId: await parentTask(bot, parent.id), agent: parent.agent.bind(parent), commit: bot.harness.commit.bind(bot.harness), models };
		const ref = await holder.current!.spawn({ description: "plain child", prompt: "p", background: true }, api, context);
		const child = (await bot.harness.conversation(ref.conversationId, context))!;
		expect((await child.agent(context)).thinkingLevel).toBe((await parent.agent(context)).thinkingLevel);
	});

	test("an invalid enum fails before a child conversation exists", async () => {
		const { bot, models } = await makeBot();
		const holder: { current?: SubagentSpawner } = {};
		subagentsExtension(() => bot.harness, bot.work, [], holder);
		const parent = await bot.conversation("test", "spawn-invalid", context);
		const api: SpawnApi = { conversationId: parent.id, taskId: await parentTask(bot, parent.id), agent: parent.agent.bind(parent), commit: bot.harness.commit.bind(bot.harness), models };
		await expect(holder.current!.spawn({ description: "bad", prompt: "p", background: true, reasoning: "extreme" as never }, api, context)).rejects.toThrow(/Invalid reasoning level/);
		await expect(holder.current!.spawn({ description: "unsupported", prompt: "p", background: true, model: "devin/swe-2", reasoning: "low" }, api, context)).rejects.toThrow(/does not support/);
	});
});

describe("plan reasoning propagation", () => {
	test("spawned instances inherit the expand node's reasoning and key", () => {
		const plan: Plan = {
			nodes: [
				{ id: "split", kind: "expand", reads: ["src"], reasoning: "max", spawn: { template: { kind: "act", reads: ["src"], writes: ["out"] }, max: 2 } },
				{ id: "check", kind: "verify", reads: ["out"], covers: ["R"] },
			],
			edges: [["split", "check"]],
			goal: { requirements: ["R"] },
		};
		const run = createRun("r", plan, 0);
		start(run, "split", "sa-split", 1, "1");
		succeed(run, "split", JSON.stringify({ instances: [{ description: "a", writes: ["out/a"] }, { description: "b", writes: ["out/b"] }] }), 2);
		expect(run.nodes["split"]!.status).toBe("succeeded");
		const instances = run.plan.nodes.filter((node) => node.origin === "split");
		expect(instances).toHaveLength(2);
		for (const instance of instances) {
			expect(instance.reasoning).toBe("max");
			expect(run.nodes[instance.id]?.key).toBeTruthy();
		}
	});
});

// Golden oracle: an independent reimplementation of the pre-change nodeKey serialization
// (full-byte preimage at .dinobot/swe2-reasoning/author/preimages/src/core/plan.ts). A node that
// omits `reasoning` MUST hash exactly as legacy code did; an explicit level MUST change the key.
describe("legacy nodeKey compatibility", () => {
	const legacyContract = (node: Plan["nodes"][number]) => ({
		kind: node.kind,
		description: node.description ?? null,
		repair: node.repair ?? null,
		pre: (node.pre ?? []).map((p) => canonicalPredicate(p)).sort(),
		post: (node.post ?? []).map((p) => canonicalPredicate(p)).sort(),
		reads: [...(node.reads ?? [])].sort(),
		writes: [...(node.writes ?? [])].sort(),
		covers: [...(node.covers ?? [])].sort(),
		irreversible: node.irreversible ?? false,
		route: node.route ?? null,
		...(node.spawn ? { spawn: node.spawn } : {}),
		...(node.origin !== undefined ? { origin: node.origin } : {}),
	});
	const legacyKey = (node: Plan["nodes"][number], parentKeys: readonly string[] = [], factIds: readonly string[] = []) =>
		createHash("sha256")
			.update(JSON.stringify([node.id, legacyContract(node), [...parentKeys].sort(), [...factIds].sort()]))
			.digest("hex");

	const cases: { name: string; node: Plan["nodes"][number] }[] = [
		{ name: "plain", node: { id: "n", kind: "act", reads: ["src"], writes: ["out"] } },
		{ name: "route", node: { id: "n", kind: "delegate", route: "devin/swe-2", reads: ["a", "b"], covers: ["R"], irreversible: false } },
		{ name: "spawn", node: { id: "n", kind: "expand", spawn: { template: { kind: "act", writes: ["w"] }, max: 3, depth: 2 }, post: [{ kind: "req", id: "R" }] } },
		{ name: "origin", node: { id: "n.instance-1", kind: "act", origin: "split", description: "d", repair: { predecessorId: "x", maxRepairs: 2 }, pre: [{ kind: "file", path: "p", hash: "h" }] } },
	];
	for (const { name, node } of cases) {
		test(`omitted reasoning keeps the legacy key (${name})`, () => {
			expect(nodeKey(node, [])).toBe(legacyKey(node));
			expect(nodeKey(node, ["pb", "pa"], ["f2", "f1"])).toBe(legacyKey(node, ["pa", "pb"], ["f1", "f2"]));
		});
	}
	test("explicit reasoning changes exactly that node's key", () => {
		const base = cases[0]!.node;
		const keys = new Set([nodeKey(base, [])]);
		for (const level of ["medium", "high", "max"] as const) {
			const keyed = nodeKey({ ...base, reasoning: level }, []);
			expect(keyed).not.toBe(nodeKey(base, []));
			expect(keys.has(keyed)).toBe(false);
			keys.add(keyed);
		}
		// Omission on a reasoned variant still serializes legacy-style (no reasoning field at all).
		const { reasoning: _omitted, ...stripped } = { ...base, reasoning: "high" as const };
		expect(nodeKey(stripped, [])).toBe(nodeKey(base, []));
	});
});
