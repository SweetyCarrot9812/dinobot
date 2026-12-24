import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { startClientApi } from "../src/api/server.ts";
import type { Bot } from "../src/core/bot.ts";
import { NativeProvenanceDoc, OwnerClaimsDoc, type NativeCall } from "../src/core/claim-cleanup.ts";
import { quarantineReport, type QuarantineReport, type TokenRef } from "../src/core/claim-reconcile.ts";
import { ClaimsDoc, type Claim } from "../src/core/claims.ts";

const claim = (token: number, key = "fixture/" + token, holder = "holder"): Claim => ({
	key, holder, token, acquiredAt: 1, expiresAt: 2, intent: "test", quarantined: "UNKNOWN native process provenance",
});
const ref = ({ key, holder, token }: Claim): TokenRef => ({ key, holder, token });
const unknown = (taskId: string, tokens: TokenRef[]): NativeCall => ({ taskId, tokens, phase: "unknown", kind: "process" });

function fixture(claims: Claim[], pages: NativeCall[][], owners: Claim[] = []): Harness {
	const tx = {
		async scanConversations(_filter: unknown, _limit: number, page = 0) {
			return { items: [{ id: page + 1 }], next: page + 1 < pages.length ? page + 1 : undefined };
		},
		async doc(doc: unknown, id: number) {
			if (doc === ClaimsDoc) return { claims };
			if (doc === NativeProvenanceDoc) return { calls: pages[id - 1] };
			if (doc === OwnerClaimsDoc) return { claims: id === 1 ? owners.map(claim => ({ claim })) : [] };
			throw Error("Unexpected document read");
		},
		async task(id: number) { return id === 7 ? undefined : { state: { status: id === 8 ? "running" : "terminal" } }; },
	};
	return { commit: async (fn: (tx: Tx) => Promise<unknown>) => fn(tx as unknown as Tx) } as unknown as Harness;
}

test("quarantine diagnosis keeps ordered transitive evidence, exact identities and unlinked UNKNOWN calls", async () => {
	const a = claim(4), b = claim(2), c = claim(1), missing = claim(4, a.key, "elsewhere"), isolated = claim(4, "other");
	const history = { ...ref(a), quarantined: "prior" };
	const stale = { ...ref(a), token: 99 };
	const harness = fixture([a, missing, b, c, isolated], [
		[
			{ ...unknown("3", []), phase: "settled", tokens: [history, history, { ...ref(b), quarantined: "owned" }, ref(isolated)] },
			{ ...unknown("7", [ref(b)]), acquiredTokens: [ref(c)] },
			unknown("6", [stale]),
		],
		[{ ...unknown("8", [ref(a), ref(b), stale]), acquiredTokenCount: 2 }, unknown("9", [])],
	], [b]);
	const report = await quarantineReport(harness, context);
	expect(report.calls.map(c => c.taskId)).toEqual(["7", "6", "8", "9"]);
	expect(report.quarantined.map(q => q.claim)).toEqual([a, missing, b, c, isolated]);
	const [first, absent, owner, last, settled] = report.quarantined;
	for (const entry of [first!, owner!, last!]) {
		expect(entry.required).toEqual([ref(c), ref(b), ref(a)]);
		expect(entry.calls).toEqual([{ conversationId: 1, taskId: "7" }, { conversationId: 2, taskId: "8" }]);
		expect(entry.blockers).toEqual([
			'token 4 was earlier quarantined by "prior"',
			"task 7: task 7 was not found", "task 7: no admitted process was recorded",
			"task 8: task 8 is still running", "task 8: no admitted process was recorded",
		]);
		expect(entry.reconcilable).toBe(false);
	}
	expect(owner!.release).toBe("owner-cleanup");
	expect(first!.release).toBe("direct");
	expect(absent!.blockers).toEqual(["token 4 has no recorded native call"]);
	expect(settled).toMatchObject({ release: "direct", required: [ref(isolated)], calls: [], reconcilable: true });
	first!.required[0]!.key = "mutated";
	expect(owner!.required[0]).toEqual(ref(c));
});

test("GET quarantine handles dense historical evidence with one report per request", async () => {
	const claims = Array.from({ length: 116 }, (_, i) => claim(i + 1));
	const refs = claims.map(ref);
	const past = Array.from({ length: 600 }, (_, i): NativeCall =>
		({ ...unknown(String(i + 1000), refs), acquiredTokenCount: refs.length, phase: "settled" }));
	const linked = Array.from({ length: 82 }, (_, i) => unknown(String(i + 10), refs));
	const detached = unknown("1", []);
	const harness = fixture(claims, [past, [...linked, detached]]);
	const api = startClientApi({ harness } as Bot, 0, context, {} as never);
	try {
		const url = new URL("/v1/claims/quarantine", api.url);
		const response = await fetch(url);
		expect(response.status).toBe(200);
		const report = await response.json() as QuarantineReport;
		expect(report.calls.length).toBe(83);
		expect(report.quarantined.length).toBe(claims.length);
		expect(report.quarantined.every(q => q.required.length === 116 && q.calls.length === 82 && q.blockers.length === 82)).toBe(true);
		expect(report.quarantined[0]!.required).toEqual(refs);
		claims.length = 0;
		const refreshed = await (await fetch(url)).json() as QuarantineReport;
		expect(refreshed.quarantined).toEqual([]);
		expect(refreshed.calls.length).toBe(83);
	} finally { await api.stop(); }
});
