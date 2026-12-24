import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { type JsonObject } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage, type Tx } from "@earendil-works/pi-durable";
import { AsksDoc } from "./ask.ts";
import { choiceText } from "./ask-choice.ts";
import { bindingCurrent, RunDoc } from "./dag.ts";
import { formatInput } from "./input.ts";
import { createSourcePrivateConnection, type CaptureBinding, type SourceHumanEvidence, type SourceSelection } from "./source-private-connection.ts";
import { toolExtensions } from "./toolmode.ts";
import { WorkDoc, WorkService } from "./verification.ts";
import { askExtension } from "../extensions/ask.ts";
import { dagExtension } from "../extensions/dag.ts";
import { sourcePrivateConnectionExtension } from "../extensions/source-private-connection.ts";
import { AgentsDoc, subagentsExtension, type SubagentSpawner } from "../extensions/subagents.ts";
import { verificationExtension } from "../extensions/verification.ts";

// Real Harness, tool task, native DAG/subagent runner, source entry and native answer resolver.
// The faux provider, authenticated-ingress receipt and Source/selection adapters are all synthetic.
const selection: SourceSelection = { cardIds: ["11", "12"], noteIds: ["21"], deckId: "42", deck: "synthetic", purpose: "synthetic language study", selectionSha256: "a".repeat(64) };
const body = "Synthetic e\u0301 fixture";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const plan = { nodes: [{ id: "reviewer", kind: "verify", covers: ["R"] }], edges: [], goal: { requirements: ["R"] } };
const dependentPlan = { ...plan, nodes: [{ id: "upstream", kind: "ask" }, ...plan.nodes], edges: [["upstream", "reviewer"]] };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const call = (name: string, args: JsonObject = {}) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

async function fixture(mode: "direct" | "codemode-only" = "direct", withUpstream = false) {
	const models = createModels();
	const faux = fauxProvider({ provider: "faux", models: [{ id: "fixture" }] });
	models.setProvider(faux.provider);
	const registry = createRegistry();
	let harness!: Harness;
	const getHarness = () => harness;
	const work = new WorkService({ getHarness, workspaceRoot: process.cwd(), hostStorage: { files: [], directories: [] }, evidenceDirectory: process.cwd() });
	const spawner: { current?: SubagentSpawner } = {};
	const childReady = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
	let authenticate: ((evidence: SourceHumanEvidence) => string | undefined) | undefined;
	const connection = createSourcePrivateConnection(getHarness, e => {
		const requestId = authenticate?.(e);
		return requestId ? { requestId } : undefined;
	});
	const disabled = createSourcePrivateConnection(getHarness);
	registry.install(subagentsExtension(getHarness, work, [], spawner));
	registry.install(dagExtension(work, spawner, models));
	registry.install(askExtension(work, getHarness));
	registry.install(verificationExtension(work));
	for (const extension of toolExtensions(mode, [sourcePrivateConnectionExtension(connection)], getHarness)) registry.install(extension);
	type Adapter = Parameters<typeof connection.capture>[1];
	type Origin = Parameters<Adapter["readCommittedCapture"]>[0];
	type Stored = NonNullable<Awaited<ReturnType<Adapter["readCommittedCapture"]>>>;
	const keyOf = ({ actorId, inputId }: Origin) => JSON.stringify([actorId, inputId]);
	const store = new Map<string, Stored>();
	let sequence = 0;
	const commitCapture = (origin: Origin, text: string) => {
		const binding = { sourceId: "fixture-source-" + ++sequence, sourceRevision: "fixture-r1", sourceDigest: hash(text), nfcSha256: hash(text.normalize("NFC")) };
		const rec = { origin: { actorId: origin.actorId, inputId: origin.inputId }, binding };
		store.set(keyOf(origin), structuredClone(rec));
		return rec;
	};
	let observedSelection = selection;
	let reopened: Partial<CaptureBinding> | undefined, engineBinding: Partial<CaptureBinding> | undefined;
	let foreign: Stored | undefined, misrouteReadback = false;
	let failIngress = false, failRead = false, skipIngress = false, abortOnInspect = false;
	const counts = { reads: 0, captures: 0, reopens: 0 };
	let problem = "", retained: Awaited<ReturnType<typeof connection.capture>> | undefined;
	let ingress!: Parameters<Adapter["captureText"]>[0];
	registry.install(defineExtension({ name: "synthetic-host-fixture", tools: [defineTool({
		name: "synthetic_host_capture", description: "Test-only host invocation; never deployed", parameters: Type.Object({}, { additionalProperties: false }),
		execute: async (_args, api, invocationContext) => {
			problem = "";
			const abort = new AbortController();
			const captureContext = abortOnInspect ? withAbortSignal(abort.signal, invocationContext) : invocationContext;
			try {
				retained = await connection.capture(api, {
					inspectSelection: async () => { if (abortOnInspect) abort.abort(); return observedSelection; },
					readText: async (pinned) => {
						counts.reads++;
						expect(pinned).toEqual(selection);
						if (failRead) throw new Error("synthetic ambiguous read");
						return body;
					},
					captureText: async (input) => {
						ingress = input;
						if (!skipIngress) await input.sourceTextAdmission.authorize({ actorId: input.actorId, inputId: input.inputId, textSha256: failIngress ? "0".repeat(64) : hash(input.text) });
						counts.captures++;
						const record = foreign ?? commitCapture(input, input.text);
						if (reopened) store.set(keyOf(record.origin), { ...record, binding: { ...record.binding, ...reopened } });
						return { ...record.binding, ...engineBinding };
					},
					readCommittedCapture: async origin => {
						counts.reopens++;
						expect(origin).toEqual({ actorId: ingress.actorId, inputId: ingress.inputId });
						const rec = store.get(keyOf(misrouteReadback ? foreign!.origin : origin));
						return rec && structuredClone(rec);
					},
				}, captureContext);
				await retained.assertCurrent();
				const key = keyOf(ingress);
				const record = store.get(key)!;
				store.set(key, { ...record, binding: { ...record.binding, sourceRevision: "swapped-later" } });
				await expect(retained.assertCurrent()).rejects.toThrow("CAPTURE_CHANGED");
				store.delete(key);
				await expect(retained.assertCurrent()).rejects.toThrow("CAPTURE_PROVENANCE_UNVERIFIED");
				store.set(key, record);
			} catch (error) { problem = error instanceof Error ? error.message : String(error); }
			return { output: [{ type: "text", text: problem || "synthetic ok" }] };
		},
	})] }));
	harness = await Harness.open(new MemoryStorage(), { registry, models, settings: { retry: { enabled: false } } }, context);
	cleanup.push(async () => { release.resolve(); await harness.close(context); });
	const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "fixture" } } });
	const send = async (text: string, requestId?: string) => {
		const sub = await root.submit({ type: "input", content: formatInput({ userId: "synthetic-owner", channel: "fixture", text }), ...(requestId ? { requestId } : {}) }, context);
		expect((await sub.wait(context)).status).toBe("done");
		return sub;
	};
	let askId = "", option = "", quote = "", upstreamAskId = "";
	faux.setResponses(Array.from({ length: 60 }, () => async (t) => {
		const i = t.messages.findLastIndex(m => m.role === "user");
		const last = String(t.messages[i]?.content);
		if (last.includes('plan node "reviewer"')) { childReady.resolve(); await release.promise; return fauxAssistantMessage("fixture finished"); }
		const results = t.messages.slice(i + 1).filter(m => m.role === "toolResult");
		if (last.endsWith("\nBOOT") && results.length === 0) return call("dag_run", { plan: withUpstream ? dependentPlan : plan });
		if (last.endsWith("\nBOOT") && results.length === 1) return call("dag_step");
		if (last.endsWith("\nRESOLVE_UPSTREAM")) {
			if (results.length === 0) return call("answer", { ask_id: upstreamAskId, answer: "synthetic upstream decision" });
			if (results.length === 1) return call("dag_step");
		}
		if (results.length === 0) {
			if (last.endsWith("\nPREPARE")) return mode === "direct" ? call("source_private_connection_prepare")
				: call("codemode", { code: "text(await tools.source_private_connection_prepare({}));" });
			if (last.endsWith("\nSTATUS")) return mode === "direct" ? call("source_private_connection_status")
				: call("codemode", { code: "text(await tools.source_private_connection_status({}));" });
			if (last.endsWith("\nCAPTURE")) return call("synthetic_host_capture");
			if (quote && last.endsWith("\n" + quote)) return call("answer", { ask_id: askId, quote, answer: option });
		}
		return fauxAssistantMessage("fixture done");
	}));
	await send("BOOT");
	if (withUpstream) {
		const upstream = (await harness.snapshot(AsksDoc, root.id, context))?.asks.find(a => a.node === "upstream");
		expect(upstream).toMatchObject({ to: "main", kind: "decision", state: "open" });
		upstreamAskId = upstream!.id;
		await send("RESOLVE_UPSTREAM");
	}
	const refs = (await harness.snapshot(AgentsDoc, root.id, context))?.agents ?? [];
	expect(refs).toHaveLength(1);
	await childReady.promise;
	const ref = refs[0]!;
	const register = () => connection.register(root.id, ref.taskId, selection, context);
	const getAsk = async () => (await harness.snapshot(AsksDoc, root.id, context))?.asks.find(a => a.kind === "authority");
	const prepare = async () => {
		await register();
		await send("PREPARE");
		const ask = await getAsk();
		expect(ask).toMatchObject({ to: "human", kind: "authority", state: "open", default: "deny" });
		askId = ask!.id; option = ask!.options![0]!; quote = choiceText(askId, option);
		return ask!;
	};
	const approve = async (exact = true) => {
		if (!exact) quote = "not approving: " + quote;
		const sub = await send(quote, "synthetic-exact-choice");
		const ask = await getAsk();
		expect(ask).toMatchObject({ state: "answered", answer: option, resolvedBy: "human:synthetic-owner" });
		authenticate = e => e.askId === askId && e.entryId === ask!.sourceEntry && e.submissionId === String(sub.id)
			&& e.keeper === root.id && e.userId === "synthetic-owner" && e.exactChoice === choiceText(askId, option) ? "synthetic-exact-choice" : undefined;
	};
	return { harness, root, ref, connection, disabled, register, prepare, approve, getAsk, counts,
		mutate: (f: (tx: Tx) => Promise<void>) => harness.commit(f, context),
		status: async () => {
			await send("STATUS");
			const results = (await root.context(context)).messages.filter(m => m.role === "toolResult");
			return JSON.stringify(results.at(-1)?.content);
		},
		runCapture: async () => { await send("CAPTURE"); return problem; },
		seedForeign: (misroute = false) => {
			misrouteReadback = misroute;
			foreign = commitCapture({ actorId: String(root.id), inputId: "other-capture-input" }, body);
			return foreign;
		},
		committed: () => store.get(keyOf(ingress)),
		controls: (changes: { selection?: SourceSelection; reopen?: Partial<CaptureBinding>; binding?: Partial<CaptureBinding>; untrusted?: boolean; failIngress?: boolean; skipIngress?: boolean; failRead?: boolean; abort?: boolean }) => {
			if (changes.selection) observedSelection = changes.selection;
			if (changes.reopen) reopened = changes.reopen;
			if (changes.binding) engineBinding = changes.binding;
			if (changes.untrusted) authenticate = undefined;
			failIngress = changes.failIngress ?? false; skipIngress = changes.skipIngress ?? false; failRead = changes.failRead ?? false; abortOnInspect = changes.abort ?? false;
		},
		retained: () => retained,
		oldIngress: () => ingress.sourceTextAdmission.authorize({ actorId: ingress.actorId, inputId: ingress.inputId, textSha256: hash(ingress.text) }),
	};
}

test("native exact ask and live reviewer bind opaque capture, independent reread, and one durable spend", async () => {
	const s = await fixture();
	expect(await s.disabled.observe(s.root.id, context)).toEqual({ state: "unavailable" });
	await expect(s.disabled.prepare(s.root.id, context)).rejects.toThrow("HUMAN_INGRESS_UNAVAILABLE");
	await expect(s.connection.register(s.root.id, String(s.root.id), selection, context)).rejects.toThrow("REVIEWER_UNRELATED");
	const ask = await s.prepare();
	expect(ask.question).toContain("cards 11, 12, notes 21");
	expect(ask.question).not.toContain("fixture-source-");
	await expect(s.connection.register(s.root.id, s.ref.taskId, { ...selection, noteIds: ["99"] }, context)).rejects.toThrow("REGISTRATION_CONFLICT");
	expect(await s.runCapture()).toContain("APPROVAL_NOT_CURRENT");
	expect(s.counts.reads).toBe(0);
	await s.approve();
	const observed = await s.connection.observe(s.root.id, context);
	expect(observed).toMatchObject({ state: "observed", ask: { id: ask.id, state: "answered" } });
	expect(await s.runCapture()).toBe("");
	const committed = s.committed();
	expect(committed?.origin.actorId).toBe(String(s.root.id));
	expect(committed?.origin.inputId).toMatch(new RegExp("^native-source:" + ("scopeKey" in observed ? observed.scopeKey : "missing") + ":[a-f0-9-]{36}$"));
	expect(s.retained()?.binding).toEqual({ sourceId: "fixture-source-1", sourceRevision: "fixture-r1", sourceDigest: hash(body), nfcSha256: hash(body.normalize("NFC")) });
	expect(s.retained()?.binding).toEqual(committed?.binding);
	expect(s.counts).toEqual({ reads: 1, captures: 1, reopens: 4 });
	await expect(s.oldIngress()).rejects.toThrow("INGRESS_CHANGED");
	await expect(s.retained()!.assertCurrent()).rejects.toThrow(); // Native invocation has ended.
	expect(await s.runCapture()).toContain("ALREADY_SPENT");
	expect(s.counts.reads).toBe(1);
});

test("native codemode route only exposes metadata; it does not turn an open ask into authority", async () => {
	const s = await fixture("codemode-only");
	const ask = await s.prepare();
	const status = await s.status();
	expect(status).toContain("observed");
	expect(status).toContain(ask.id);
	expect(status).not.toContain(body);
	expect(await s.runCapture()).toContain("APPROVAL_NOT_CURRENT");
	expect(s.counts.reads).toBe(0);
});

const negativeCases = [
	["defaulted", "APPROVAL_NOT_CURRENT"], ["stale", "APPROVAL_NOT_CURRENT"], ["foreign-scope", "ASK_CHANGED"],
	["different-entry", "HUMAN_ENTRY_INVALID"], ["non-exact-human-text", "HUMAN_ENTRY_INVALID"], ["unauthenticated", "HUMAN_INGRESS_UNVERIFIED"],
	["changed-goal", "GOAL_NOT_CURRENT"], ["cancelled-dag", "RUN_NOT_CURRENT"], ["ended-reviewer", "REVIEWER_NOT_LIVE"],
	["changed-reviewer-binding", "REVIEWER_UNRELATED"], ["digest", "SELECTION_CHANGED"], ["abort", "CANCELLED"],
] as const;
for (const [name, reason] of negativeCases) test("rejects " + name + " before the first body callback", async () => {
	const s = await fixture();
	if (name === "stale") {
		// Simulate wall-clock advance without mutating the ask contract or running a real timer.
		const now = Date.now; let delta = 0;
		Date.now = () => now() + delta;
		try { await s.prepare(); await s.approve(); delta = 16 * 60_000; expect(await s.runCapture()).toContain(reason); }
		finally { Date.now = now; }
	} else {
		await s.prepare();
		if (name !== "defaulted") await s.approve(name !== "non-exact-human-text");
		if (name === "unauthenticated") s.controls({ untrusted: true });
		if (name === "digest") s.controls({ selection: { ...selection, selectionSha256: "b".repeat(64) } });
		if (name === "abort") s.controls({ abort: true });
		if (name === "ended-reviewer") await s.harness.abortTask(s.ref.runnerId, context);
		if (name === "changed-reviewer-binding") await s.mutate(async tx => { (await tx.doc(WorkDoc, s.ref.conversationId)).dagParent!.runId = "foreign"; });
		if (name === "changed-goal") await s.mutate(async tx => { (await tx.doc(WorkDoc, s.root.id)).goal!.epoch++; });
		if (name === "cancelled-dag") await s.mutate(async tx => { (await tx.doc(RunDoc, s.root.id)).runs[0]!.status = "cancelled"; });
		if (name === "foreign-scope") await s.mutate(async tx => { (await tx.doc(AsksDoc, s.root.id)).asks[0]!.keys = ["foreign"]; });
		if (name === "different-entry") await s.mutate(async tx => { (await tx.doc(AsksDoc, s.root.id)).asks[0]!.sourceEntry = 1; });
		if (name === "defaulted") await s.mutate(async tx => { (await tx.doc(AsksDoc, s.root.id)).asks[0]!.state = "defaulted"; });
		expect(await s.runCapture()).toContain(reason);
	}
	expect(s.counts).toEqual({ reads: 0, captures: 0, reopens: 0 });
});

for (const variant of ["run id", "runner id", "task handle"] as const) test("rejects ambiguous native " + variant + " before the first body callback", async () => {
	const s = await fixture(); await s.prepare(); await s.approve();
	await s.mutate(async tx => {
		const runs = await tx.doc(RunDoc, s.root.id);
		const run = runs.runs.find(r => r.id === runs.activeId)!;
		const reviewer = run.nodes.reviewer!;
		if (variant === "run id") runs.runs.push({ ...run, status: "cancelled" });
		else run.nodes.collision = { status: "pending", attempt: 0, runs: 0, facts: [], ...(variant === "runner id"
			? { runnerId: reviewer.runnerId! } : { handle: reviewer.handle! }) };
	});
	const problem = await s.runCapture();
	expect(s.counts).toEqual({ reads: 0, captures: 0, reopens: 0 });
	const reason = variant === "run id" ? "RUN_NOT_CURRENT" : "REVIEWER_UNRELATED";
	expect(problem).toContain(reason);
	expect(s.retained()).toBeUndefined();
	await expect(s.connection.observe(s.root.id, context)).rejects.toThrow(reason);
});

for (const variant of ["missing", "superseded"] as const) test("rejects a " + variant + " native reviewer dispatch before status attestation or body access", async () => {
	const s = await fixture("direct", true);
	const ask = await s.prepare(); await s.approve();
	const statusBefore = await s.status();
	expect(statusBefore).toContain("observed");
	expect(statusBefore).toContain(ask.id);
	await s.mutate(async tx => {
		const runs = await tx.doc(RunDoc, s.root.id);
		const run = runs.runs.find(r => r.id === runs.activeId)!;
		const reviewer = run.nodes.reviewer!;
		const upstream = run.nodes.upstream!;
		expect(upstream.status).toBe("succeeded");
		expect(bindingCurrent(run, "reviewer")).toBe(true);
		// Keep the runner, handle, attempt and reviewer node key intact. Change only the dispatch evidence.
		if (variant === "missing") delete reviewer.binding;
		else upstream.generation = (upstream.generation ?? 0) + 1;
		expect(bindingCurrent(run, "reviewer")).toBe(false);
	});
	const reason = "SOURCE_PRIVATE_REVIEWER_DISPATCH_STALE";
	const status = await s.status();
	const problem = await s.runCapture();
	expect({ statusDenied: status.includes(reason), statusAttests: status.includes("observed") || status.includes(ask.id), problem,
		counts: s.counts, retained: s.retained() }).toEqual({ statusDenied: true, statusAttests: false, problem: reason,
		counts: { reads: 0, captures: 0, reopens: 0 }, retained: undefined });
});

for (const variant of ["missing exact commit", "misrouted readback"] as const) test("retains no binding for identical text from a foreign capture: " + variant, async () => {
	const s = await fixture();
	const foreign = s.seedForeign(variant === "misrouted readback");
	await s.prepare(); await s.approve();
	expect(foreign.binding.sourceDigest).toBe(hash(body));
	expect(foreign.binding.nfcSha256).toBe(hash(body.normalize("NFC")));
	expect(await s.runCapture()).toContain("CAPTURE_PROVENANCE_UNVERIFIED");
	expect(s.committed()).toBeUndefined();
	expect(s.retained()).toBeUndefined();
	expect(await s.runCapture()).toContain("ALREADY_SPENT");
	expect(s.counts).toEqual({ reads: 1, captures: 1, reopens: 1 });
});

for (const variant of ["id", "revision", "raw from writer", "raw from store", "nfc", "ingress", "missing-ingress", "ambiguous-read"] as const) test("holds and never replays synthetic " + variant + " conflict", async () => {
	const s = await fixture(); await s.prepare(); await s.approve();
	if (variant === "id") s.controls({ reopen: { sourceId: "swapped" } });
	if (variant === "revision") s.controls({ reopen: { sourceRevision: "swapped" } });
	if (variant === "raw from writer") s.controls({ binding: { sourceDigest: "b".repeat(64) } });
	if (variant === "raw from store") s.controls({ reopen: { sourceDigest: "b".repeat(64) } });
	if (variant === "nfc") s.controls({ reopen: { nfcSha256: "b".repeat(64) } });
	if (variant === "ingress") s.controls({ failIngress: true });
	if (variant === "missing-ingress") s.controls({ skipIngress: true });
	if (variant === "ambiguous-read") s.controls({ failRead: true });
	const expected = variant === "ingress" ? "INGRESS_CHANGED" : variant === "missing-ingress" ? "INGRESS_NOT_CHECKED" : variant === "ambiguous-read" ? "ambiguous read" : "CAPTURE_CHANGED";
	expect(await s.runCapture()).toContain(expected);
	expect(s.retained()).toBeUndefined();
	expect(await s.runCapture()).toContain("ALREADY_SPENT");
	expect(s.counts.reads).toBe(1);
});
