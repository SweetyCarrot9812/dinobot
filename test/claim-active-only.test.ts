import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createSession, defineTask, type ConversationId, type ConversationRecord, type StorageWrite, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { openBot } from "../src/core/bot.ts";
import { acquire, claimOnce, ClaimsDoc, release, unfence, type Claim, type ClaimReceipt, type ClaimsState } from "../src/core/claims.ts";
import { NativeProvenanceDoc, unfenceSettledTx } from "../src/core/claim-cleanup.ts";
import { WorkspaceCoordDoc } from "../src/core/verification.ts";
import { refreshClaimActivityTx } from "../src/core/claim-activity.ts";

for (const scenario of ["idle-lease", "cancelled-unknown", "active-owner", "active-descendant", "expired-active-owner", "expired-active-descendant", "expired-active-owner-disjoint", "expired-active-owner-settlement", "native-alive", "native-unknown", "native-observer-error", "codemode-history", "codemode-active"] as const) {
	test("work_claim blocks only an executing owner: " + scenario, async () => {
		// Given: an isolated real durable host with an old holder and an exact claim.
		const dir = await mkdtemp(join(tmpdir(), "claim-active-only-"));
		const storage = await openNodeSqliteStorage(join(dir, "host.sqlite"));
		const models = createModels();
		const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
		models.setProvider(faux.provider);
		faux.setResponses([fauxAssistantMessage("done")]);
		const mode = scenario.startsWith("codemode-") ? "codemode-only" : "direct";
		const bot = await openBot({ storage, models, defaultModel: { provider: "faux", modelId: "m" }, workspaceRoot: dir, toolMode: mode, plugins: [] }, context);
		try {
			const owner = await bot.conversation("test", "old", context);
			await (await owner.submit({ type: "input", content: "finish" }, context)).wait(context);
			const active = scenario.includes("active-") || scenario === "codemode-active";
			const claim: Claim = { key: "repo:x/file.ts", holder: "test:old", token: 100, acquiredAt: 0, expiresAt: scenario.startsWith("expired-") ? 1 : Number.MAX_SAFE_INTEGER, intent: "old work", ...(scenario === "cancelled-unknown" || scenario === "codemode-history" ? { quarantined: "UNKNOWN prior native provenance" } : scenario.endsWith("settlement") ? { quarantined: "UNKNOWN native process provenance" } : {}) };
			let descendantParent: TaskId | undefined;
			await bot.harness.commit(async tx => {
				const state = await tx.doc(ClaimsDoc);
				state.nextToken = 101;
				state.claims.push(claim);
				if (scenario === "cancelled-unknown" || scenario === "codemode-history" || scenario.startsWith("native-")) {
					const terminal = (await tx.scanTasks({ conversationId: owner.id }, 128)).items.find(t => t.state.status === "terminal");
					if (!terminal) throw Error("fixture has no terminal task");
					(await tx.doc(NativeProvenanceDoc, owner.id)).calls.push({
						taskId: String(terminal.id), kind: "process", tokens: [claim], phase: "unknown",
						...(scenario.startsWith("native-") ? { processes: [
							{ phase: "admitted" as const, nonce: "synthetic", pid: null, startTime: null, controlled: false },
							{ phase: "started" as const, nonce: "synthetic", pid: 2147483647, startTime: "synthetic", controlled: false },
						] } : {}),
					});
					if (scenario.startsWith("native-")) {
						(await tx.doc(WorkspaceCoordDoc)).leases.push({ id: "native:" + terminal.id + ":process", root: dir, environment: "fixture", conversationId: String(owner.id), workId: "", taskId: String(terminal.id), reason: "native process provenance", phase: "blocked-unknown" });
					}
				}
				if (active) {
					const task = defineTask({ name: "fixture.active-claim", version: 1, initial: () => ({ phase: "active" as const }), phases: { active: async () => {} }, abort: async () => {} });
					let conversationId = owner.id;
					if (scenario.endsWith("descendant")) {
						descendantParent = await tx.createTask(task, {}, { conversationId: owner.id, ownership: { kind: "conversation" } });
						conversationId = (await tx.createConversation({ ownership: { kind: "task", taskId: descendantParent } })).id;
					}
					await tx.createTask(task, {}, { conversationId, ownership: { kind: "conversation" } });
				}
			}, context);
			if (descendantParent !== undefined) {
				const parentId = descendantParent;
				await bot.harness.commit(async tx => {
					const task = await tx.task(parentId);
					if (!task) throw Error("fixture parent missing");
					const { memos: _memos, ...record } = task;
					// Keep the durable descendant alive behind a terminal parent, as in the incident.
					(tx as Tx & { setTask(record: typeof task): void }).setTask({ ...record, state: { status: "terminal", outcome: { status: "completed", result: {} } } });
				}, context);
			}
			const before = await bot.harness.snapshot(NativeProvenanceDoc, owner.id, context);
			if (scenario === "expired-active-owner-disjoint") {
				await bot.harness.commit(async tx => {
					const state = await tx.doc(ClaimsDoc);
					acquire(state, { key: "repo:other", holder: "other", intent: "unrelated", ttlMs: 10 }, Date.now());
					release(state, "other", "repo:other", Date.now());
				}, context);
			}
			if (scenario === "expired-active-owner-settlement") {
				// A native effect finishing does not finish the still-running author.
				await bot.harness.commit(tx => unfenceSettledTx(tx, [claim], Date.now()), context);
			}

			// When: a different CLI thread asks for the same file through the real tool.
			if (scenario.startsWith("native-")) {
				// Inject only the OS observation boundary; durable state and atomic acquisition remain real.
				await bot.harness.commit(async tx => {
					const request = { key: claim.key, holder: "test:new", intent: "continue", ttlMs: 60_000 };
					await refreshClaimActivityTx(tx, request, async () => {
						if (scenario === "native-observer-error") throw Error("OS inventory unavailable");
						return { state: scenario === "native-alive" ? "alive" : "unknown", evidence: "synthetic observer" };
					});
					acquire(await tx.doc(ClaimsDoc), request, Date.now());
				}, context);
			} else {
				const args = { key: claim.key, intent: "continue" };
				const call = mode === "direct" ? fauxToolCall("work_claim", args) : fauxToolCall("codemode", { code: "text(await tools.work_claim(" + JSON.stringify(args) + "));" });
				faux.setResponses([fauxAssistantMessage(call, { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
				const contender = await bot.conversation("test", "new", context);
				await (await contender.submit({ type: "input", content: "claim" }, context)).wait(context);
			}

			// Then: only actual executing work blocks; historical uncertainty remains unchanged.
			const after = await bot.harness.snapshot(ClaimsDoc, context);
			expect(after?.claims.some(c => c.holder === "test:new")).toBe(!active && scenario !== "native-alive");
			expect((await bot.harness.snapshot(NativeProvenanceDoc, owner.id, context))?.calls ?? []).toEqual(before?.calls ?? []);
			if (scenario === "cancelled-unknown") {
				expect(after?.claims.find(c => c.token === 100)).toMatchObject({ quarantined: claim.quarantined, coordinationEndedAt: expect.any(Number) });
			}
			if (scenario === "native-observer-error") expect(after?.claims.find(c => c.token === 100)?.coordinationWarning).toBeDefined();
		} finally {
			await bot.close(context);
			await storage.close(context);
			Bun.gc(true);
			await rm(dir, { recursive: true, force: true });
		}
	});
}

test("claim activity uses inverse owner lineage for historical tasks and preserves live durable states", async () => {
	const dir = await mkdtemp(join(tmpdir(), "claim-owner-history-"));
	const storage = await openNodeSqliteStorage(join(dir, "fixture.sqlite"));
	const session = createSession(storage);
	try {
		// Use a Session without the scheduler so the synthetic states stay fixed during the transaction.
		const writes: StorageWrite[] = [];
		const addConversation = async (owner?: ConversationRecord["owner"]) => {
			const id = await storage.mintId() as ConversationId;
			writes.push({ type: "conversation", value: { id, ...(owner ? { owner } : {}) } });
			return id;
		};
		type TaskRecord = Extract<StorageWrite, { type: "task" }>["value"];
		const addTask = async (conversationId: ConversationId, state: TaskRecord["state"], background = false, abortRequested = false) => {
			const id = await storage.mintId() as TaskRecord["id"];
			// The fixture uses fields shared by live and terminal records and has no task memos.
			const record = { id, conversationId, kind: "fixture.owner-history", version: 1, input: {}, background, abortRequested, state } as TaskRecord;
			writes.push({ type: "task", value: record });
			return id;
		};
		const completed = { status: "completed", result: {} } as const;
		const terminal = { status: "terminal", outcome: completed } as const;
		const pending = { status: "pending", checkpoint: { phase: "fixture" } } as const;
		const root = await addConversation();
		let lastChild!: ConversationId;
		for (let i = 0; i < 130; i++) {
			const taskId = await addTask(root, terminal);
			lastChild = await addConversation({ conversationId: root, taskId });
		}
		const grandchild = await addConversation({ conversationId: lastChild, taskId: await addTask(lastChild, terminal) });
		await addTask(grandchild, { status: "running", checkpoint: pending.checkpoint }, true, true);
		const dependency = await addTask(await addConversation(), pending);
		const activeOwners = [root];
		for (const state of [pending, { status: "waiting", checkpoint: pending.checkpoint, on: [dependency], policy: "allSettled" }, { status: "completing", outcome: completed }] as const) {
			const owner = await addConversation();
			await addTask(owner, state, true);
			activeOwners.push(owner);
		}
		// A malformed ownership cycle must terminate, and neither it nor a missing owner proves quiescence.
		const first = await storage.mintId() as ConversationId;
		const second = await storage.mintId() as ConversationId;
		const firstTask = await addTask(first, terminal);
		const secondTask = await addTask(second, terminal);
		writes.push(
			{ type: "conversation", value: { id: first, owner: { conversationId: second, taskId: secondTask } } },
			{ type: "conversation", value: { id: second, owner: { conversationId: first, taskId: firstTask } } },
		);
		await storage.commit([writes], () => undefined, context);

		const source = [...activeOwners, first, 999_999_999].map((owner, index): Claim => ({
			key: "repo:history", holder: "conversation:" + owner, token: index + 1, acquiredAt: 0, expiresAt: 1, intent: "fixture",
			quarantined: "UNKNOWN prior native provenance",
		}));
		await session.commit(async tx => {
			(await tx.doc(ClaimsDoc)).claims.push(...source);
		}, context);
		const scan = storage.scanConversations.bind(storage);
		let perTaskChildLookups = 0;
		let rootChildPages = 0;
		let unqualifiedConversationScans = 0;
		storage.scanConversations = (query, limit, cursor, ctx) => {
			if (query.ownerTaskId !== undefined) perTaskChildLookups++;
			if (query.ownerConversationId === root) rootChildPages++;
			if (Object.keys(query).length === 0) unqualifiedConversationScans++;
			return scan(query, limit, cursor, ctx);
		};
		await session.commit(tx => refreshClaimActivityTx(tx, { key: "repo:history" }, undefined, 100), context);
		const updated = (await session.snapshot(ClaimsDoc, context))!.claims;
		expect(updated).toEqual(source.map((claim, i) => ({
			...claim, ...(i < activeOwners.length ? { executionObservedAt: 100 } : { coordinationEndedAt: 100 }),
		})));
		expect(perTaskChildLookups).toBe(0);
		expect(rootChildPages).toBe(0);
		expect(unqualifiedConversationScans).toBe(0);
	} finally {
		await session.close(context);
		Bun.gc(true);
		await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
	}
}, 30_000);

test("retired provenance never renews its old token and receipt replay preserves warnings", () => {
	// Given: an unknown historical token, preserved but no longer coordinating work.
	const historical: Claim = { key: "repo:x", holder: "old", token: 1, intent: "old", acquiredAt: 0, expiresAt: 100, quarantined: "UNKNOWN prior native provenance", coordinationEndedAt: 1 };
	const state: ClaimsState = { claims: [historical], nextToken: 2 };
	const receipt: ClaimReceipt = {};
	const request = { key: "repo:x", holder: "new", intent: "resume", ttlMs: 100 };
	// When: a successor acquires and its durable result is replayed at the same time.
	const first = claimOnce(receipt, state, request, 2);
	const replay = claimOnce(receipt, state, request, 2);
	// Then: a fresh token owns coordination and both responses retain the same warning.
	expect(first).toMatchObject({ status: "granted", warnings: [{ token: 1 }], claims: [{ token: 2 }] });
	expect(replay).toEqual(first);
	expect(acquire(state, { ...request, holder: "old" }, 3).status).toBe("conflict");
	state.claims = [historical];
	expect(acquire(state, { ...request, holder: "old" }, 3)).toMatchObject({ status: "granted", claim: { token: 3 } });
});

test("native settlement keeps executing coordination after TTL and schedules a future wait", () => {
	// Given: execution was confirmed even though the original lease already expired.
	const token: Claim = { key: "repo:x", holder: "owner", token: 1, intent: "running", acquiredAt: 0, expiresAt: 1, executionObservedAt: 2, quarantined: "UNKNOWN native process provenance" };
	const state: ClaimsState = { claims: [token], nextToken: 2 };
	// When: one native effect settles while the owner itself is still executing.
	expect(unfence(state, token, 3)).toMatchObject({ outcome: "unfenced" });
	// Then: the owner remains protected and a bounded waiter cannot enter a past-deadline spin.
	const waiting = claimOnce({}, state, { key: token.key, holder: "next", intent: "wait", ttlMs: 100, waitMs: 10_000 }, 3);
	expect(waiting.status).toBe("waiting");
	expect(waiting.retryAt).toBeGreaterThan(3);
	expect(state.claims.map(c => c.token)).toEqual([1]);
});
