import type { ConversationId, Cursor, Tx } from "@earendil-works/pi-durable";
import { observeNativeProcessQuiescence } from "@earendil-works/pi-durable/env/node";
import { ClaimsDoc, overlaps } from "./claims.ts";
import { NativeProvenanceDoc } from "./claim-cleanup.ts";
import type { ObserveQuiescence } from "./claim-reconcile.ts";
import { ThreadIndex } from "./threads.ts";
import { WorkspaceCoordDoc } from "./verification.ts";

const EXECUTING_TASK_STATUSES = ["running", "pending", "waiting", "completing"] as const;
const MAX_OWNER_DEPTH = 64;

/**
 * Coordination is not an effect receipt. Only executing owners/descendants or positively live native
 * processes block a successor. Ending coordination never clears quarantine, settles a native call,
 * releases an external effect or asserts OS quiescence. Historical uncertainty remains diagnostic.
 *
 * Read activity and retire the exact token in the acquisition transaction: a concurrent task or
 * replacement token cannot slip between the check and the grant. Retired tokens never reactivate;
 * a resumed owner must acquire a new token before resuming shared work.
 *
 * Large deployments cannot scan every historical descendant for every contention. Durable ownership is a parent
 * link, so the few currently executing conversations and the native calls currently indexed as UNKNOWN are walked
 * upward instead. This preserves the same execution evidence without an unbounded main-thread scan.
 */
export async function refreshClaimActivityTx(
	tx: Tx,
	request: { key: string; holder?: string },
	observe: ObserveQuiescence = observeNativeProcessQuiescence,
	now = Date.now(),
): Promise<void> {
	const state = await tx.doc(ClaimsDoc);
	const candidates = state.claims.filter(c => c.coordinationEndedAt === undefined && c.holder !== request.holder && overlaps(c.key, request.key));
	if (!candidates.length) return;

	const threads = (await tx.doc(ThreadIndex)).threads;
	const owners = new Map<string, Set<ConversationId>>();
	for (const claim of candidates) {
		if (owners.has(claim.holder)) continue;
		const direct = /^conversation:(\d+)$/.exec(claim.holder);
		const id = direct ? Number(direct[1]) as ConversationId : threads[claim.holder] as ConversationId | undefined;
		if (id !== undefined) owners.set(claim.holder, new Set([id]));
	}
	if (!owners.size) {
		for (const claim of candidates) {
			claim.coordinationEndedAt = now;
			delete claim.executionObservedAt;
		}
		return;
	}

	const activeConversations = new Set<ConversationId>();
	for (const status of EXECUTING_TASK_STATUSES) {
		let tasks: Cursor | undefined;
		do {
			const page = await tx.scanTasks({ status }, 128, tasks);
			for (const task of page.items) activeConversations.add(task.conversationId);
			tasks = page.next;
		} while (tasks);
	}

	const lineageCache = new Map<ConversationId, Promise<readonly ConversationId[]>>();
	const lineage = (id: ConversationId): Promise<readonly ConversationId[]> => {
		const cached = lineageCache.get(id);
		if (cached) return cached;
		const promise = (async () => {
			const result: ConversationId[] = [];
			const seen = new Set<ConversationId>();
			for (let current: ConversationId | undefined = id; current !== undefined && !seen.has(current) && result.length < MAX_OWNER_DEPTH;) {
				seen.add(current);
				result.push(current);
				const record = await tx.conversation(current);
				current = record?.owner?.conversationId;
			}
			return result;
		})();
		lineageCache.set(id, promise);
		return promise;
	};
	const belongsTo = async (id: ConversationId, roots: ReadonlySet<ConversationId>) => (await lineage(id)).some(parent => roots.has(parent));

	const executing = new Set<string>();
	for (const conversationId of activeConversations) {
		const chain = await lineage(conversationId);
		for (const [holder, roots] of owners) {
			if (chain.some(id => roots.has(id))) {
				executing.add(holder);
				break;
			}
		}
	}

	const warnings = new Map<string, string[]>();
	const nativeLeases = (await tx.doc(WorkspaceCoordDoc)).leases.filter(lease =>
		lease.phase === "blocked-unknown" && lease.id.startsWith("native:") && Number.isSafeInteger(Number(lease.conversationId)));
	const provenanceCache = new Map<ConversationId, Promise<{ calls: { taskId: string; kind: string; phase: string; processes?: { phase: string; nonce: string }[] }[] }>>();
	const provenance = (id: ConversationId) => {
		const cached = provenanceCache.get(id);
		if (cached) return cached;
		const promise = tx.doc(NativeProvenanceDoc, id) as Promise<{ calls: { taskId: string; kind: string; phase: string; processes?: { phase: string; nonce: string }[] }[] }>;
		provenanceCache.set(id, promise);
		return promise;
	};

	for (const lease of nativeLeases) {
		const conversationId = Number(lease.conversationId) as ConversationId;
		const chain = await lineage(conversationId);
		const holder = [...owners].find(([, roots]) => chain.some(id => roots.has(id)))?.[0];
		if (holder === undefined || executing.has(holder)) continue;
		const parts = lease.id.split(":");
		const taskId = parts[1];
		const kind = parts.slice(2).join(":");
		const call = (await provenance(conversationId)).calls.find(item => item.taskId === taskId && item.kind === kind && item.phase === "unknown");
		if (!call) continue;
		const events = call.processes ?? [];
		for (const event of events) {
			if (event.phase !== "started" || events.some(e => e.nonce === event.nonce && e.phase === "settled" && (e as { canonical?: boolean }).canonical)) continue;
			// Observation is an OS boundary: failure is uncertainty, never positive execution evidence.
			const evidence = await observe(event).catch(error => ({ state: "unknown" as const, evidence: `observation failed: ${String(error)}` }));
			if (evidence.state === "alive") executing.add(holder);
			if (evidence.state === "unknown") {
				const messages = warnings.get(holder) ?? [];
				messages.push(evidence.evidence);
				warnings.set(holder, messages);
			}
		}
	}

	for (const claim of candidates) {
		if (executing.has(claim.holder)) claim.executionObservedAt = now;
		else {
			claim.coordinationEndedAt = now;
			delete claim.executionObservedAt;
			const messages = warnings.get(claim.holder);
			if (messages?.length) claim.coordinationWarning = [...new Set(messages)].join("; ");
		}
	}
}
