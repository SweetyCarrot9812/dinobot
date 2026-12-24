import { checkpointEvery256 } from "./document-policy.ts";
import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord";
import { type ConversationId, defineDoc, type EntryId, type Harness, type ToolExecutionApi, ToolTask, type Tx } from "@earendil-works/pi-durable";
import { AUTHORITY_DEFAULT, type AskRecord, AsksDoc, askId, LinkDoc } from "./ask.ts";
import { choiceText } from "./ask-choice.ts";
import { bindingCurrent, RunDoc, type RunState } from "./dag.ts";
import { clone } from "./json.ts";
import { syncGoalHeadTx, validGoalSources, WorkDoc } from "./verification.ts";
import { AgentsDoc, ProgressDoc } from "../extensions/subagents.ts";

export type SourceSelection = Readonly<{
	cardIds: readonly string[]; noteIds: readonly string[]; selectionSha256: string;
	purpose: string; deck: string; deckId: string;
}>;
type Selection = { -readonly [K in keyof SourceSelection]: K extends "cardIds" | "noteIds" ? string[] : SourceSelection[K] };
type GoalBinding = NonNullable<RunState["goalBinding"]>;
type Reviewer = { taskId: string; runnerId: string; conversationId: ConversationId; node: string; nodeKey: string; attempt: number };
type Scope = { id: string; keeper: ConversationId; reviewer: Reviewer; run: string; revision: number; goal: GoalBinding; selection: Selection };
type Approval = { entryId: number; submissionId: string; userId: string; at: number };
type Spend = { id: string; approval: Approval; capture?: CommittedCapture };
type Record = { scope: Scope; preparedAt?: number; spend?: Spend };
const ConnectionDoc = defineDoc<{ current?: Record }>({ checkpointWhen: checkpointEvery256, kind: "dinobot.source-private-connection", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({}),
});

export type CaptureBinding = Readonly<{ sourceId: string; sourceRevision: string; sourceDigest: string; nfcSha256: string }>;
type CaptureOrigin = Readonly<{ actorId: string; inputId: string }>;
type SourceIngress = Readonly<CaptureOrigin & { textSha256: string }>;
type CommittedCapture = Readonly<{ origin: CaptureOrigin; binding: CaptureBinding }>;
type CurrentBinding = Readonly<{ binding: CaptureBinding; assertCurrent(): Promise<void> }>;
type TrustedCapture = Readonly<{
	/** Metadata-only, from the exact selection provider. Must not open card/note bodies. */
	inspectSelection(signal: AbortSignal | undefined): Promise<SourceSelection>;
	readText(selection: SourceSelection, signal: AbortSignal | undefined): Promise<string>;
	/** Host-only supplied-text construction point; never dispatch using a request/model-selected callback. */
	captureText(input: Readonly<{ actorId: string; inputId: string; purpose: string; text: string;
		sourceTextAdmission: Readonly<{ sensitivity: "personal_study"; rights: "personal"; authorize(ingress: SourceIngress): Promise<void> }> }>, signal: AbortSignal | undefined): Promise<CaptureBinding>;
	/** Independently resolve the store-recorded ingress and its linked committed revision by actor/input.
	 * Return undefined if the link is absent, ambiguous, or unprovable. Do not echo the query as origin
	 * or substitute a Source-by-ID or content match for a committed ingress record. */
	readCommittedCapture(origin: CaptureOrigin, signal: AbortSignal | undefined): Promise<CommittedCapture | undefined>;
}>;
export type SourceHumanEvidence = Readonly<Approval & { keeper: ConversationId; askId: string; scopeKey: string; exactChoice: string }>;
/** The native client API accepts caller-chosen user IDs. Only authenticated host ingress may attest this specific submission. */
type AuthenticateHuman = (evidence: SourceHumanEvidence) => Readonly<{ requestId: string }> | undefined;

const APPROVE = "Approve exact private Source capture";
const TTL_MS = 15 * 60_000;
const hash = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const sha = (s: string) => /^[a-f0-9]{64}$/.test(s);
const bounded = (s: string) => typeof s === "string" && s.length > 0 && s.length <= 160 && s.trim() === s && !/[\p{Cc}\p{Cf}]/u.test(s);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function requireSource(condition: unknown, code: string): asserts condition {
	if (!condition) throw new Error(`SOURCE_PRIVATE_${code}`);
}
function selectionOf(value: SourceSelection): Selection {
	const ids = (input: readonly string[]) => {
		requireSource(Array.isArray(input) && input.length > 0 && input.length <= 10 && new Set(input).size === input.length
			&& input.every(x => typeof x === "string" && /^[1-9][0-9]{0,19}$/.test(x)), "SELECTION_INVALID");
		return [...input].sort();
	};
	requireSource(sha(value.selectionSha256) && bounded(value.purpose) && bounded(value.deck) && /^[1-9][0-9]{0,19}$/.test(value.deckId), "SELECTION_INVALID");
	return { cardIds: ids(value.cardIds), noteIds: ids(value.noteIds), selectionSha256: value.selectionSha256, purpose: value.purpose, deck: value.deck, deckId: value.deckId };
}
function scopeKey(scope: Scope): string { return hash(JSON.stringify(scope)); }
function expectedAsk(scope: Scope, at: number): AskRecord {
	const key = scopeKey(scope);
	const refs = [`source-private:${scope.id}`];
	const { cardIds, noteIds, selectionSha256, purpose, deck, deckId } = scope.selection;
	const question = `Authorize private Anki text capture only for cards ${cardIds.join(", ")}, notes ${noteIds.join(", ")}, ` +
		`selection SHA-256 ${selectionSha256}, purpose ${JSON.stringify(purpose)}, deck ${JSON.stringify(deck)} (${deckId}), ` +
		`keeper ${scope.keeper}, independent reviewer ${scope.reviewer.taskId}, run ${scope.run}? ` +
		`No publication, learner-card registration, or deletion. Scope SHA-256 ${key}.`;
	return { id: askId(scope.keeper, scope.keeper, "authority", refs, question), from: { conversationId: scope.keeper }, to: "human",
		kind: "authority", question, refs, keys: [key], run: scope.run, goalBinding: scope.goal, default: AUTHORITY_DEFAULT,
		options: [APPROVE, AUTHORITY_DEFAULT], createdAt: at, deadlineAt: at + TTL_MS, state: "open" };
}
async function activeRun(tx: Tx, keeper: ConversationId) {
	const conversation = await tx.conversation(keeper);
	requireSource(conversation && !conversation.owner && !(await tx.doc(LinkDoc, keeper)).parent, "KEEPER_MISMATCH");
	const runs = await tx.doc(RunDoc, keeper);
	const matches = runs.activeId ? runs.runs.filter(r => r.id === runs.activeId) : [];
	const run = matches[0];
	requireSource(matches.length === 1 && run?.status === "running" && !run.owner && run.goalBinding && !run.goalBinding.conversationId, "RUN_NOT_CURRENT");
	const work = await tx.doc(WorkDoc, keeper);
	await syncGoalHeadTx(tx, keeper, work);
	requireSource(work.goal && work.goal.epoch === run.goalBinding.epoch && work.goal.hash === run.goalBinding.hash
		&& validGoalSources(work), "GOAL_NOT_CURRENT");
	return { run, goal: { epoch: work.goal.epoch, hash: work.goal.hash }, work };
}
async function liveReviewer(tx: Tx, keeper: ConversationId, run: RunState, reviewerTaskId: string): Promise<Reviewer> {
	const agents = (await tx.doc(AgentsDoc, keeper)).agents;
	const refs = agents.filter(a => a.taskId === reviewerTaskId);
	const ref = refs[0];
	requireSource(refs.length === 1 && ref?.owner === "dag" && ref.conversationId !== keeper &&
		agents.filter(a => a.runnerId === ref.runnerId || a.conversationId === ref.conversationId).length === 1, "REVIEWER_UNRELATED");
	const link = await tx.doc(LinkDoc, ref.conversationId);
	const child = await tx.conversation(ref.conversationId);
	const runner = await tx.task(ref.runnerId);
	const runnerId = String(ref.runnerId);
	requireSource(child?.owner?.conversationId === keeper && child.owner.taskId === ref.runnerId && link.parent === keeper &&
		link.runnerId === runnerId && link.taskId === ref.taskId && runner?.kind === "dinobot.subagent" && runner.conversationId === keeper &&
		!runner.owner && !runner.abortRequested && (runner.state.status === "running" || runner.state.status === "waiting"), "REVIEWER_NOT_LIVE");
	const progress = (await tx.doc(ProgressDoc, keeper, runnerId, null)).subagent;
	requireSource(progress?.status === "running" && progress.conversationId === ref.conversationId && progress.taskId === ref.taskId, "REVIEWER_NOT_LIVE");
	const binding = (await tx.doc(WorkDoc, ref.conversationId)).dagParent;
	const node = binding && run.nodes[binding.nodeId];
	const planNodes = binding ? run.plan.nodes.filter(n => n.id === binding.nodeId) : [];
	// A second node sharing either identity is ambiguous, even if its status is not live.
	const matches = Object.keys(run.nodes).filter(id => {
		const state = run.nodes[id];
		return state?.runnerId === runnerId || state?.handle === ref.taskId ||
			state?.binding?.runnerId === runnerId || state?.binding?.handle === ref.taskId;
	});
	requireSource(binding && node?.key && planNodes.length === 1 && planNodes[0]?.kind === "verify" &&
		matches.length === 1 && matches[0] === binding.nodeId &&
		binding.conversationId === String(keeper) && binding.runId === run.id && binding.runnerId === runnerId && binding.attempt === node.attempt &&
		node.runnerId === runnerId && node.handle === ref.taskId && (node.status === "running" || node.status === "waiting") &&
		!node.pendingRepair && !node.unknownEffects, "REVIEWER_UNRELATED");
	requireSource(bindingCurrent(run, binding.nodeId), "REVIEWER_DISPATCH_STALE");
	return { taskId: ref.taskId, runnerId, conversationId: ref.conversationId, node: binding.nodeId, nodeKey: node.key, attempt: node.attempt };
}

async function current(tx: Tx, keeper: ConversationId) {
	const doc = await tx.doc(ConnectionDoc, keeper);
	const rec = doc.current;
	requireSource(rec?.scope.keeper === keeper, "UNREGISTERED");
	const { scope } = rec;
	const { run, goal, work } = await activeRun(tx, keeper);
	requireSource(run.id === scope.run && run.revision === scope.revision && equal(scope.goal, goal), "SCOPE_NOT_CURRENT");
	requireSource(equal(await liveReviewer(tx, keeper, run, scope.reviewer.taskId), scope.reviewer), "REVIEWER_CHANGED");
	return { rec, work };
}
async function boundAsk(tx: Tx, rec: Record) {
	requireSource(rec.preparedAt !== undefined, "ASK_MISSING");
	const expected = expectedAsk(rec.scope, rec.preparedAt);
	const asks = (await tx.doc(AsksDoc, rec.scope.keeper)).asks.filter(a => a.id === expected.id);
	const ask = asks[0];
	requireSource(asks.length === 1 && ask, "ASK_MISSING");
	const { state: _state, answer: _answer, sourceEntry: _sourceEntry, resolvedAt: _resolvedAt, resolvedBy: _resolvedBy, ...actual } = ask;
	const { state: _open, ...contract } = expected;
	// Compare every persisted contract field (including absence of relay, DAG ask node and late response).
	requireSource(Object.keys(actual).length === Object.keys(contract).length && Object.entries(contract).every(([k, v]) =>
		equal(actual[k as keyof typeof actual], v)), "ASK_CHANGED");
	return ask;
}

export function createSourcePrivateConnection(getHarness: () => Harness, authenticateHuman?: AuthenticateHuman) {
	async function register(keeper: ConversationId, reviewerTaskId: string, input: SourceSelection, context: Context): Promise<void> {
		requireSource(authenticateHuman, "HUMAN_INGRESS_UNAVAILABLE");
		const selection = selectionOf(input);
		await getHarness().commit(async tx => {
			const { run, goal } = await activeRun(tx, keeper);
			const reviewer = await liveReviewer(tx, keeper, run, reviewerTaskId);
			const doc = await tx.doc(ConnectionDoc, keeper);
			const scope = { id: doc.current?.scope.id ?? randomUUID(), keeper, reviewer, run: run.id, revision: run.revision, goal, selection };
			if (doc.current) requireSource(equal(doc.current.scope, scope), "REGISTRATION_CONFLICT");
			else doc.current = { scope };
		}, context);
	}
	async function prepare(keeper: ConversationId, context: Context) {
		requireSource(authenticateHuman, "HUMAN_INGRESS_UNAVAILABLE");
		return getHarness().commit(async tx => {
			const { rec } = await current(tx, keeper);
			requireSource(!rec.spend, "ALREADY_SPENT");
			if (rec.preparedAt === undefined) {
				const at = Date.now();
				const ask = expectedAsk(rec.scope, at);
				const { asks } = await tx.doc(AsksDoc, keeper);
				requireSource(!asks.some(a => a.id === ask.id), "ASK_CONFLICT");
				asks.push(ask);
				rec.preparedAt = at;
				return ask;
			}
			const ask = await boundAsk(tx, rec);
			requireSource(ask.state === "open" && Date.now() < ask.deadlineAt, "ASK_NOT_OPEN");
			return clone(ask);
		}, context);
	}
	async function observe(keeper: ConversationId, context: Context) {
		if (!authenticateHuman) return { state: "unavailable" as const };
		return getHarness().commit(async tx => {
			const { rec } = await current(tx, keeper);
			const ask = rec.preparedAt === undefined ? undefined : await boundAsk(tx, rec);
			// This view attests only current native metadata, never effective authority or body eligibility.
			return { state: "observed" as const, scopeKey: scopeKey(rec.scope), run: rec.scope.run,
				ask: ask ? { id: ask.id, state: ask.state === "open" && Date.now() >= ask.deadlineAt ? "expired" : ask.state } : null,
				captureAttempted: rec.spend !== undefined };
		}, context);
	}

	/** Host-only. Do not expose this entry point, callbacks, or the returned closure through model arguments/results. */
	async function capture(api: Pick<ToolExecutionApi, "commit" | "conversationId" | "taskId" | "callId">, adapter: TrustedCapture, context: Context): Promise<CurrentBinding> {
		requireSource(authenticateHuman, "HUMAN_INGRESS_UNAVAILABLE");
		const { conversationId: keeper, taskId } = api;
		const signal = context.abortSignal;
		const notCancelled = () => requireSource(!signal?.aborted, "CANCELLED");
		const readNative = async (tx: Tx) => {
			notCancelled();
			const caller = await tx.task(taskId);
			requireSource(caller?.kind === ToolTask.definition.name && caller.conversationId === keeper && caller.state.status === "running" &&
				!caller.abortRequested && caller.input && typeof caller.input === "object" && "callId" in caller.input && caller.input.callId === api.callId, "KEEPER_INVOCATION_ENDED");
			const { rec, work } = await current(tx, keeper);
			const ask = await boundAsk(tx, rec);
			const now = Date.now();
			requireSource(ask.state === "answered" && ask.answer === APPROVE && Number.isSafeInteger(ask.sourceEntry) &&
				ask.sourceEntry! > 0 && ask.resolvedAt !== undefined && ask.resolvedAt >= ask.createdAt && ask.resolvedAt <= now && now < ask.deadlineAt, "APPROVAL_NOT_CURRENT");
			const entry = await tx.entry(ask.sourceEntry as EntryId);
			const user = entry?.model?.length === 1 ? entry.model[0] : undefined;
			const line = choiceText(ask.id, APPROVE);
			const text = user?.role === "user" ? user.content : undefined;
			const tag = typeof text === "string" ? /^<from user="([^"\r\n]+)" channel="[^"\r\n]+"\/>\n/.exec(text) : null;
			const inputs = work.humanInputs?.filter(i => i.entryId === ask.sourceEntry) ?? [];
			const source = inputs[0];
			requireSource(entry?.kind === "pi.user" && entry.conversationId === keeper && user?.role === "user" && typeof text === "string" &&
				tag && text.slice(tag[0].length) === line && ask.resolvedBy === `human:${tag[1]}` &&
				user.timestamp >= ask.createdAt && user.timestamp <= ask.resolvedAt && inputs.length === 1 && source?.text === text, "HUMAN_ENTRY_INVALID");
			const approval = { entryId: Number(entry.id), submissionId: source.sourceId, userId: tag[1]!, at: ask.resolvedAt };
			const evidence = Object.freeze({ ...approval, keeper, askId: ask.id, scopeKey: scopeKey(rec.scope), exactChoice: line });
			const proof = authenticateHuman(evidence);
			requireSource(proof?.requestId, "HUMAN_INGRESS_UNVERIFIED");
			const submission = await tx.submissionByRequest(keeper, proof.requestId);
			requireSource(submission?.type === "input" && submission.status === "done" && submission.entry === entry.id &&
				submission.conversationId === keeper && String(submission.id) === approval.submissionId, "HUMAN_ENTRY_INVALID");
			return { rec, approval, key: evidence.scopeKey };
		};
		const initial = await api.commit(async tx => {
			const { rec, approval, key } = await readNative(tx);
			requireSource(!rec.spend, "ALREADY_SPENT");
			return { key, approval, selection: clone(rec.scope.selection) };
		}, context);
		const selection = Object.freeze({ ...initial.selection, cardIds: Object.freeze(initial.selection.cardIds), noteIds: Object.freeze(initial.selection.noteIds) });
		const inspectSelection = async () => {
			notCancelled();
			requireSource(equal(selectionOf(await adapter.inspectSelection(signal)), selection), "SELECTION_CHANGED");
			notCancelled();
		};
		const id = randomUUID();
		const origin = Object.freeze({ actorId: String(keeper), inputId: `native-source:${initial.key}:${id}` });
		const check = async (action: "claim" | "check" | CommittedCapture) => {
			await inspectSelection();
			await api.commit(async tx => {
				const { rec, approval, key } = await readNative(tx);
				requireSource(key === initial.key && equal(approval, initial.approval), "APPROVAL_CHANGED");
				if (action === "claim") {
					requireSource(!rec.spend, "ALREADY_SPENT");
					rec.spend = { id, approval };
				} else {
					requireSource(rec.spend?.id === id && equal(rec.spend.approval, approval), "SPEND_MISMATCH");
					if (typeof action === "object") {
						requireSource(!rec.spend.capture || equal(rec.spend.capture, action), "CAPTURE_CHANGED");
						rec.spend.capture ??= action;
					}
				}
			}, context);
			notCancelled();
		};
		// The first body callback is single-use. In-flight/failed effects stay spent, including across restart.
		await check("claim");
		const text = await adapter.readText(selection, signal);
		requireSource(typeof text === "string" && text.length > 0, "TEXT_INVALID");
		const ingress = Object.freeze({ ...origin, textSha256: hash(text) });
		const nfcSha256 = hash(text.normalize("NFC"));
		let ingressOpen = true;
		let checked = false;
		const authorize = async (input: SourceIngress) => {
			requireSource(ingressOpen && input.actorId === ingress.actorId && input.inputId === ingress.inputId && input.textSha256 === ingress.textSha256, "INGRESS_CHANGED");
			await check("check");
			requireSource(ingressOpen, "INGRESS_CLOSED");
			checked = true;
		};
		const captureMetadata = (value: CaptureBinding): CaptureBinding => {
			requireSource(value && bounded(value.sourceId) && bounded(value.sourceRevision) && value.sourceDigest === ingress.textSha256 && value.nfcSha256 === nfcSha256, "CAPTURE_CHANGED");
			return Object.freeze({ sourceId: value.sourceId, sourceRevision: value.sourceRevision, sourceDigest: value.sourceDigest, nfcSha256: value.nfcSha256 });
		};
		await check("check");
		let binding: CaptureBinding;
		try {
			binding = captureMetadata(await adapter.captureText(Object.freeze({ actorId: ingress.actorId, inputId: ingress.inputId, purpose: selection.purpose, text,
				sourceTextAdmission: Object.freeze({ sensitivity: "personal_study", rights: "personal", authorize }) }), signal));
			requireSource(checked, "INGRESS_NOT_CHECKED");
		} finally { ingressOpen = false; }
		const assertCurrent = async () => {
			await check("check");
			const committed = await adapter.readCommittedCapture(origin, signal);
			requireSource(committed?.origin?.actorId === origin.actorId && committed.origin.inputId === origin.inputId, "CAPTURE_PROVENANCE_UNVERIFIED");
			const reopened = captureMetadata(committed.binding);
			requireSource(equal(reopened, binding), "CAPTURE_CHANGED");
			await check({ origin, binding: reopened });
		};
		await assertCurrent();
		return Object.freeze({ binding, assertCurrent });
	}
	return Object.freeze({ register, prepare, observe, capture });
}
