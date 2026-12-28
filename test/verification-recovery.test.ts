import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { createWorkService, WorkspaceCoordDoc, type Lease } from "../src/core/verification.ts";

test("recovery keeps unknown native leases while bounding coordination transactions by conversation", async () => {
	const storage = new MemoryStorage();
	const harness = await Harness.open(storage, { registry: createRegistry(), models: createModels() }, context);
	try {
		const first = await harness.root(context);
		const second = await harness.commit(tx => tx.createConversation({ ownership: { kind: "ownerless" } }), context);
		const leases: Lease[] = [first, second].flatMap(conversation => Array.from({ length: 3 }, (_, index) => ({
			id: `native:${conversation.id}:${index}`, root: "UNKNOWN", environment: "UNKNOWN",
			conversationId: String(conversation.id), workId: "", taskId: "999",
			reason: "native external effect provenance", phase: "blocked-unknown",
		})));
		const firstLease = leases[0];
		if (!firstLease) throw new Error("Missing recovery fixture lease");
		await harness.commit(async tx => {
			const coordination = await tx.doc(WorkspaceCoordDoc);
			coordination.leases = leases.map((lease, index) => index === 0 ? { ...lease, phase: "effect-may-have-started" } : lease);
			coordination.leases.push({ ...firstLease, id: "reserved-no-effect", phase: "reserved-no-effect", reason: "verification" });
		}, context);
		let transactions = 0;
		const counted = new Proxy(harness, {
			get(target, key) {
				if (key === "commit") return (...args: unknown[]) => {
					transactions++;
					return Reflect.apply(target.commit, target, args);
				};
				const value = Reflect.get(target, key);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const service = createWorkService({
			getHarness: () => counted, workspaceRoot: process.cwd(),
			hostStorage: { files: [], directories: [] }, evidenceDirectory: process.cwd(),
		});
		await service.recover(context);
		expect((await harness.snapshot(WorkspaceCoordDoc, context))?.leases).toEqual(leases);
		expect(transactions).toBe(2);
		await service.recover(context);
		expect((await harness.snapshot(WorkspaceCoordDoc, context))?.leases).toEqual(leases);
	} finally {
		await harness.close(context);
	}
});
