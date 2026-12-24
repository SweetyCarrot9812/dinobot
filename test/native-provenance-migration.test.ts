import { checkpointEvery256 } from "../src/core/document-policy.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { nativeAcquiredTokens, NativeProvenanceDoc } from "../src/core/claim-cleanup.ts";

const LegacyNativeProvenanceDoc = defineDoc<{ calls: any[] }>({ checkpointWhen: checkpointEvery256, kind: "dinobot.native-provenance", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ calls: [] }) });

async function open(file: string) {
	return Harness.open(await openNodeSqliteStorage(file), { registry: createRegistry(), models: createModels() }, context);
}

function revisions(file: string) {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		return db.prepare("SELECT r.kind AS kind, r.version AS version, count(*) AS n FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE d.kind = ? GROUP BY r.kind, r.version").all(JSON.stringify("dinobot.native-provenance")) as { kind: string; version: number; n: number }[];
	} finally {
		db.close();
	}
}

test("native provenance v2 migration narrows duplicated claim snapshots without changing token evidence", async () => {
	const dir = await mkdtemp(join(tmpdir(), "native-provenance-migration-"));
	const file = join(dir, "db.sqlite");
	try {
		const first = await open(file);
		const root = await first.root(context);
		const full = {
			key: "repo:x/file.ts", holder: "conversation:1", token: 7, intent: "a long user-facing purpose",
			acquiredAt: 1, expiresAt: 2, quarantined: "UNKNOWN native process provenance",
			coordinationEndedAt: 3, coordinationWarning: "historical diagnostic", executionObservedAt: 4,
			unknownFutureField: "preserved",
		};
		const other = { ...full, token: 8, quarantined: "UNKNOWN managed effect intent" };
		await first.commit(async tx => {
			(await tx.doc(LegacyNativeProvenanceDoc, root.id)).calls.push(
				{ taskId: "11", kind: "process", tokens: [full], acquiredTokens: [{ ...full }], phase: "unknown", processes: [{ phase: "admitted", nonce: "n", pid: null, startTime: null, controlled: false }] },
				{ taskId: "12", kind: "process", tokens: [full, other], acquiredTokens: [{ ...full }], phase: "settled" },
			);
		}, context);
		await first.close(context);

		const second = await open(file);
		const migrated = await second.commit(async tx => {
			const doc = await tx.doc(NativeProvenanceDoc, root.id);
			return JSON.parse(JSON.stringify(doc)) as typeof doc;
		}, context);
		expect(migrated.calls).toHaveLength(2);
		expect(migrated.calls[0]!.acquiredTokens).toBeUndefined();
		expect(migrated.calls[0]!.acquiredTokenCount).toBe(1);
		expect(migrated.calls[1]!.acquiredTokenCount).toBe(1);
		const snapshot = migrated.calls[0]!.tokens[0]!;
		expect(snapshot).toMatchObject({ key: full.key, holder: full.holder, token: full.token, quarantined: full.quarantined });
		expect((snapshot as Record<string, unknown>).unknownFutureField).toBe("preserved");
		expect(snapshot).not.toHaveProperty("intent");
		expect(snapshot).not.toHaveProperty("expiresAt");
		expect(nativeAcquiredTokens(migrated.calls[0]!)).toEqual([snapshot]);
		expect(nativeAcquiredTokens(migrated.calls[1]!)).toEqual([snapshot]);
		expect(migrated.calls[1]!.tokens[1]).toMatchObject({ key: other.key, holder: other.holder, token: other.token, quarantined: other.quarantined });
		expect((migrated.calls[1]!.tokens[1] as Record<string, unknown>).unknownFutureField).toBe("preserved");
		expect(migrated.calls[0]!.processes).toEqual([{ phase: "admitted", nonce: "n", pid: null, startTime: null, controlled: false }]);
		await second.close(context);

		expect(revisions(file)).toEqual([{ kind: "base", version: 2, n: 1 }]);
		const third = await open(file);
		const roundtrip = await third.commit(async tx => JSON.parse(JSON.stringify(await tx.doc(NativeProvenanceDoc, root.id))), context);
		expect(roundtrip).toEqual(JSON.parse(JSON.stringify(migrated)));
		await third.close(context);
	} finally {
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
	}
});
