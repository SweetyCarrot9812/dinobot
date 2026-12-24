import { afterEach, expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, configure, createRegistry, defineDoc, Harness, InboxDoc, LiveDoc, MemoryStorage, type TaskId } from "@earendil-works/pi-durable";
import { startClientApi } from "../src/api/server.ts";
import type { Bot } from "../src/core/bot.ts";
import type { Commands } from "../src/commands/index.ts";
import { conversationForThread, listThreads, selectModel, setThreadModel } from "../src/core/threads.ts";
import { withConversationAdmission } from "../src/core/queue.ts";

const closes: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
async function fixture() {
 let authenticated = true, broken = false;
 const credentials = {
  read: async () => authenticated ? { type: "oauth" as const, access: "synthetic", refresh: "synthetic", expires: Date.now() + 3600000 } : undefined,
  list: async () => [], modify: async () => undefined, delete: async () => {},
 };
 const models = createModels({ credentials, authContext: { env: async () => undefined, fileExists: async () => false } });
 const faux = fauxProvider({ provider: "synthetic", models: [{ id: "one", reasoning: true }, { id: "two", reasoning: true }] });
 models.setProvider({ ...faux.provider, auth: { oauth: { name: "synthetic", login: async () => { throw Error("no login"); }, refresh: async c => c, toAuth: async c => { if (broken) throw Error("synthetic auth failure"); return { apiKey: c.access }; } } } });
 const harness = await Harness.open(new MemoryStorage(), { registry: createRegistry(), models }, context);
 closes.push(() => harness.close(context));
 const ref = { provider: "synthetic", modelId: "one" };
 const id = await conversationForThread(harness, models, "telegram:target", ref, context);
 await selectModel(harness, models, id, ref, context);
 const other = await conversationForThread(harness, models, "telegram:other", ref, context);
 // Minimal embedder: these endpoint handlers use only harness/models, not live daemon services.
 const bot = { harness, models } as unknown as Bot;
 const api = startClientApi(bot, 0, context, {} as Commands);
 closes.push(() => api.stop());
 const post = (body: unknown = { model: "synthetic/two", thinkingLevel: "medium" }, thread = "target", signal?: AbortSignal) => fetch(new URL(`/v1/threads/telegram/${encodeURIComponent(thread)}/model`, api.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
 return { harness, models, id, other, post, auth: (value: boolean) => { authenticated = value; }, breakAuth: () => { broken = true; }, faux };
}

test("real endpoint: idle stranded steer + write preserve bytes, IDs, settlement; only AgentDoc changes; unrelated/defaults invariant; repeat idempotent", async () => {
 const f = await fixture();
 const ids = await f.harness.commit(async tx => {
  const inbox = await tx.doc(InboxDoc, f.id);
  const write = await tx.createSubmission({ conversationId: f.id, type: "write", status: "queued", requestId: "write-owned" });
  const steer = await tx.createSubmission({ conversationId: f.id, type: "input", status: "queued", requestId: "steer-owned" });
  inbox.items.push({ id: write.id, mode: "write", entry: { kind: "synthetic", data: "\r\n한글\u0000" } }, { id: steer.id, mode: "steer", content: " \r\n한글 " });
  return [write.id, steer.id];
 }, context);
 const before = JSON.stringify(await f.harness.snapshot(InboxDoc, f.id, context));
 const records = await Promise.all(ids.map(async id => (await f.harness.submission(id, context))!.status(context)));
 const other = await f.harness.snapshot(AgentDoc, f.other, context);
 const changes: string[] = [];
 const commitObservation = f.harness.observeCommits({ advance: (p) => { for (const c of p.changes) changes.push(c.type === "document" ? c.record.kind : c.type); }, end: () => undefined });
	const stop = () => commitObservation.detach();
 expect((await f.post()).status).toBe(200);
 expect((await f.post()).status).toBe(200);
 stop();
 expect(changes.every(k => k === "pi.agent")).toBe(true);
 expect(changes).toContain("pi.agent");
 expect(JSON.stringify(await f.harness.snapshot(InboxDoc, f.id, context))).toBe(before);
 expect(await Promise.all(ids.map(async id => (await f.harness.submission(id, context))!.status(context)))).toEqual(records);
 expect(await f.harness.snapshot(AgentDoc, f.other, context)).toEqual(other);
 expect(await f.harness.snapshot(AgentDoc, f.id, context)).toMatchObject({ model: { provider: "synthetic", modelId: "two" }, thinkingLevel: "medium" });
 const fresh = await conversationForThread(f.harness, f.models, "telegram:new", { provider: "synthetic", modelId: "two" }, context);
 expect(await f.harness.snapshot(AgentDoc, fresh, context)).toMatchObject({ model: { provider: "synthetic", modelId: "one" }, thinkingLevel: "off" });
 expect(f.faux.state.callCount).toBe(0);
});

for (const body of [null, {}, { model: "two", thinkingLevel: "medium" }, { model: "synthetic/missing", thinkingLevel: "medium" }, { model: "synthetic/two", thinkingLevel: "max" }, { model: "synthetic/two", thinkingLevel: "bogus" }]) {
 test(`invalid body/ref/exact effort is atomic: ${JSON.stringify(body)}`, async () => {
  const f = await fixture(), before = await f.harness.snapshot(AgentDoc, f.id, context);
  expect((await f.post(body)).status).toBe(400);
  expect(await f.harness.snapshot(AgentDoc, f.id, context)).toEqual(before);
 });
}
test("missing/wrong/encoded key never creates a thread", async () => {
 const f = await fixture(), before = await listThreads(f.harness, context);
 for (const thread of ["missing", "target/foreign", "other:wrong"]) expect((await f.post(undefined, thread)).status).toBe(404);
 expect(await listThreads(f.harness, context)).toEqual(before);
});
for (const kind of ["run", "tool", "transfer"] as const) test(`refuse live ${kind}, preserve agent/inbox`, async () => {
 const f = await fixture();
 await f.harness.commit(async tx => {
  if (kind === "run") (await tx.doc(LiveDoc, f.id)).run = { taskId: 999 as TaskId, inputs: [], turns: 0 };
  if (kind === "tool") (await tx.doc(LiveDoc, f.id)).tools = [{ callId: "owned", name: "synthetic", status: "running", taskId: 999 as TaskId }];
  if (kind === "transfer") {
   const Transfer = defineDoc<{ pending: { requestId: string; items: [] } | null }>({ checkpointWhen: () => false, kind: "dinobot.queue-transfer", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ pending: null }) });
   (await tx.doc(Transfer, f.id)).pending = { requestId: "owned", items: [] };
  }
 }, context);
 const before = await f.harness.snapshot(AgentDoc, f.id, context);
 expect((await f.post()).status).toBe(409);
 expect(await f.harness.snapshot(AgentDoc, f.id, context)).toEqual(before);
});
for (const broken of [false, true]) test(`missing/failing auth refuses atomically ${broken}`, async () => {
 const f = await fixture(), before = await f.harness.snapshot(AgentDoc, f.id, context);
 if (broken) f.breakAuth(); else f.auth(false);
 expect((await f.post()).status).toBe(401);
 expect(await f.harness.snapshot(AgentDoc, f.id, context)).toEqual(before);
});
test("concurrent endpoint requests serialize behind ingress; auth revalidated after waiting", async () => {
 const f = await fixture(), entered = gate(), release = gate();
 const lock = withConversationAdmission(f.harness, f.id, async () => { entered.resolve(); await release.promise; });
 await entered.promise;
 const first = f.post();
 await Bun.sleep(20);
 const before = await f.harness.snapshot(AgentDoc, f.id, context);
 f.auth(false); release.resolve(); await lock;
 expect((await first).status).toBe(401);
 expect(await f.harness.snapshot(AgentDoc, f.id, context)).toEqual(before);
 f.auth(true);
 const both = await Promise.all([f.post({ model: "synthetic/two", thinkingLevel: "medium" }), f.post({ model: "synthetic/one", thinkingLevel: "high" })]);
 expect(both.map(r => r.status)).toEqual([200, 200]);
 const agent = await f.harness.snapshot(AgentDoc, f.id, context);
 expect([["one", "high"], ["two", "medium"]] as unknown[]).toContainEqual([agent?.model?.modelId, agent?.thinkingLevel]);
});
test("cancel while waiting admission cannot later mutate (same endpoint service)", async () => {
 const f = await fixture(), entered = gate(), release = gate(), controller = new AbortController();
 const lock = withConversationAdmission(f.harness, f.id, async () => { entered.resolve(); await release.promise; });
 await entered.promise;
 const before = await f.harness.snapshot(AgentDoc, f.id, context);
 const pending = setThreadModel(f.harness, f.models, "telegram:target", "synthetic/two", "medium", context, controller.signal);
 await Bun.sleep(10); controller.abort(); release.resolve(); await lock;
 expect((await pending).status).toBe("cancelled");
 expect(await f.harness.snapshot(AgentDoc, f.id, context)).toEqual(before);
});

test("real HTTP disconnect while waiting admission cannot later configure", async () => {
 const f = await fixture(), entered = gate(), release = gate(), reached = gate(), controller = new AbortController();
 const lock = withConversationAdmission(f.harness, f.id, async () => { entered.resolve(); await release.promise; });
 await entered.promise;
 const snapshot = f.harness.snapshot.bind(f.harness);
 f.harness.snapshot = ((...args: unknown[]) => {
  if ((args[0] as { definition?: { kind?: string } }).definition?.kind === "dinobot.threads") reached.resolve();
  return (snapshot as (...a: unknown[]) => unknown)(...args);
 }) as typeof f.harness.snapshot;
 const before = await snapshot(AgentDoc, f.id, context);
 const pending = f.post(undefined, "target", controller.signal).catch(e => e as Error);
 try {
  await reached.promise; await Bun.sleep(20);
  controller.abort();
  const result = await pending;
  expect(result).toBeInstanceOf(Error);
  await Bun.sleep(20); release.resolve(); await lock;
  await withConversationAdmission(f.harness, f.id, async () => {});
  expect(await snapshot(AgentDoc, f.id, context)).toEqual(before);
 } finally { release.resolve(); await lock; f.harness.snapshot = snapshot; }
});
