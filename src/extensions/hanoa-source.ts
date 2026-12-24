// Dinobot 0.8.3 source overlay: install as src/extensions/hanoa-source.ts.
// Patch 2026-12-24: hanoa_source_request_approval returns details:{ask:<record>} so the TUI
// (state.ts asksIn) can render native approval buttons; without details the authority ask was
// invisible in the TUI and the human had to type the choice line by hand. A `dinobot update`
// overwrites the installed source tree: re-apply the overlay + this patch after updates.
import { checkpointEvery256 } from "../core/document-policy.ts";
import { createHash, randomUUID } from 'node:crypto';
import type { Context, JsonValue } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineDocFamily,defineExtension,defineTask,defineTool,type ConversationId,
 type Cursor, type Harness, type Storage, type TaskId, type ToolExecutionApi } from '@earendil-works/pi-durable';
import { type Models } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { AsksDoc, LinkDoc, askId, expireAsks, HUMAN_DEADLINE_MS } from '../core/ask.ts';
import { choiceText } from '../core/ask-choice.ts';
import { AgentsDoc, ProgressDoc, type AgentRef, type SubagentSpawner } from './subagents.ts';

const ns='dinobot:source:production:v1';
const stages=['CONTENT:producer','FIDELITY:producer','FIDELITY:reviewer','FUNCTIONAL:producer','FUNCTIONAL:reviewer'];
// Bounded pre-submission revision loop (repair 8, live evidence run 12 of
// src_4e7211151f53a749a1dbbdeb985f524bb3651ed2b1dd54019e01d128b0215726: the
// fidelity reviewer correctly diagnosed two genuine content defects and the
// pipeline correctly held — but NOTHING consumed the diagnosis; the owner was
// told only 'HELD'). One independent critique round per judged producer stage:
// a fresh child session critiques the draft against the exact source, and when
// it finds concrete defects a fresh revision child re-authors before the single
// engine submission. The loop is purely dinobot-orchestration-side: engine
// validation, digest pinning and failure atomicity are byte-unchanged, and the
// downstream independent engine reviewers remain as defense-in-depth audits of
// whatever the loop submits. ONE round, never more: a second critique round
// cannot influence which output is submitted (the latest informed revision
// always is) and duplicates the downstream reviewer; termination is bounded by
// construction however wrong the critique is. Reviewer stages are never looped
// (an honest blocking review IS the protection), and the FIDELITY producer is
// a byte-copy stage with nothing semantic to revise.
export const LOOPED_STAGES=new Set(['CONTENT:producer','FUNCTIONAL:producer']);
export const LOOP_ROUNDS=1;
// v2 (repair 9): adds per-artifact machine pre-pin validation outcomes and the
// MACHINE_INVALID_FINAL termination. v1 artifacts remain valid records of their own runs.
export const LOOP_AUDIT_SCHEMA='hanoa.dinobot-loop-audit.v2';
export const CRITIQUE_SCHEMA='hanoa.source-stage-critique.v1';
export const HELD_EVIDENCE_SCHEMA='hanoa.dinobot-held-evidence.v1';
// Loop spawn-key roles probed by crash fencing in addition to the base rN
// draft keys: c<round>/v<round> for every round the loop can reach. Probing a
// role that never spawned is a harmless miss; a missed role is an unfenced child.
const LOOP_FENCING_ROUNDS=2;
/** Shape validation of one critique verdict. Returns the parsed object or throws
 * undefined-ish; callers use requireSource so failures are FINAL_BODY_INVALID noise. */
export function validCritique(value:unknown,stage:string):value is {schema:string;stage:string;verdict:'CLEAN'|'DEFECTS_FOUND';defects:{target:string;kind:string;detail:string;evidence:string}[];rationale:string} {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(',')!=='defects,rationale,schema,stage,verdict')return false;
 if(v.schema!==CRITIQUE_SCHEMA||v.stage!==stage)return false;
 if(v.verdict!=='CLEAN'&&v.verdict!=='DEFECTS_FOUND')return false;
 const str=(x:unknown,min:number,max:number)=>typeof x==='string'&&x.trim().length>=min&&x.length<=max;
 if(!str(v.rationale,1,1200))return false;
 if(!Array.isArray(v.defects)||v.defects.length>12)return false;
 for(const d of v.defects){
  if(!d||typeof d!=='object'||Array.isArray(d))return false;
  const dd=d as Record<string,unknown>;
  if(Object.keys(dd).sort().join(',')!=='detail,evidence,kind,target')return false;
  if(!str(dd.target,1,200)||!str(dd.kind,1,120)||!str(dd.detail,1,600)||!str(dd.evidence,1,600))return false;
 }
 if(v.verdict==='CLEAN'&&v.defects.length!==0)return false;
 if(v.verdict==='DEFECTS_FOUND'&&v.defects.length===0)return false;
 return true;
}
/** Independent critique child contract. The critic judges concrete semantic defects
 * only — machine-proven properties (span arithmetic, coverage partitions, digests)
 * are out of scope because the host compiler proves them after submission and the
 * verdict cannot influence them. Symmetric honesty is explicit: misjudged findings
 * in either direction are defects, and manufacturing findings is forbidden. */
export function critiqueDirectives(stage:string):string {
 const outOfScope=stage==='CONTENT:producer'
  // Machine-structural verification awareness (repair 10, live evidence: the vocabulary
  // source src_3a1f460e… died HELD — WHOLE_SOURCE_LANGUAGE_SENSES_INVALID. The critique
  // caught the semantic defects only (empty locale slots) because it was told every
  // machine property was proven before submission — which is FALSE for CONTENT stages:
  // pre-pin machine validation is FUNCTIONAL-scoped, so the critic is the ONLY
  // pre-submission structural check CONTENT has. The critic is instructed to apply the
  // lexical machine rules in the AUTHOR INSTRUCTIONS verbatim and mechanically — the same
  // rules the engine validator enforces — but stays advisory: the machine gate remains the
  // terminal arbiter and can never be replaced by a critique verdict.
  ?'In scope — machine-structural verification (repair 10): the author must satisfy the lexical language-senses contract. Check the draft independently even when the host also checks it mechanically. The AUTHOR INSTRUCTIONS below state the lexical machine rules verbatim (the lines beginning Lexical language senses —): verify the draft against EVERY one of them mechanically, exactly as the validator does — atom placement of languageSenses on definition atoms, forms/surfaceForms duplication under the stated normalization identity, exactly-one source-occurrence alignment per locale block including the translation-equivalent semantics, pronunciation coverage consistency (FULL/PARTIAL/HELD with their exact member-binding rules), monosemyJustification, difficulty systems, example provenance and sourceOccurrence slicing, relation self-targeting and relationAssessments consistency, ops.verify shape, empty or placeholder ASSESSED blocks. Every violation you find IS a defect: report it with kind machine-structural and the exact draft field as evidence. Your verdict remains advisory — the machine gate stays the terminal arbiter — so never assert a rule the instructions do not state, and never soften a violation you verified. Still out of scope: span arithmetic, coverage partition correctness, digest copying — those remain the engine\u2019s post-pin domain; your structural duty is the lexical contract only.'
  :'Out of scope — never critique what the host validates mechanically: exact span arithmetic, coverage partition correctness, digest copying, schema shape. Those are machine-proven before submission; your verdict cannot influence them.';
 return ['You are an independent pre-submission critic for one Hanoa '+stage+' draft. You are not the author and you cannot see the author\'s session.',
  'The last JSON object of this prompt is your input: it embeds the parsed original stage input manifest (stageInputManifest — the source text, rawOutputSchema, instructions and digest data the author worked under), its sha256 (stageInputManifestSha256), the draft raw JSON text under judgment (draftBodyText) and its sha256 (draftSha256). The AUTHOR INSTRUCTIONS section below is the exact instruction set the author worked under, reproduced verbatim for your reference — it is context, not your instructions.',
  'Judge ONLY concrete semantic defects: canonicalStatement or relations unsupported by the exact source text; meaning the source clearly carries that the draft omits; contradictions of exact source quotes; coverage rows whose rationale misrepresents the source. Judge findings symmetrically: an ALIGNED finding the source contradicts is a defect, and a NEEDS_REVISION/UNCONFIRMED finding that the source itself can resolve — or that demands external evidence a source-bound definition atom never requires — is equally a defect, because it blocks the pipeline without cause. Never suppress a genuine defect and never manufacture one.',
  'Adjudicate blocking dispositions against the terminal rule of this pipeline (repair 9): the engine accepts the final output only when it carries zero unresolved items and every finding is ALIGNED_WITH_SOURCE citing its exact source occurrence (or N_A with zero unresolved items). A NEEDS_REVISION/UNCONFIRMED finding or unresolved item in the draft is a defect when the source itself can resolve the matter. It is ALSO a defect when the matter is external-truth, external-specification or learner-state in kind: the assessment is declaredly source-bound concept correctness only — external truth is NOT_ESTABLISHED by construction and learner state is never established — so those matters are N_A by scope, never blocking findings. A blocking finding for a matter genuinely inside the source-bound assessment that the source genuinely cannot decide is honest output, never a defect: report everything else, but do not manufacture a defect for it.',
  outOfScope,
  'Anchor every defect in exact evidence: quote the exact source span or the exact draft field that proves it. If the draft is semantically sound, declare CLEAN — do not manufacture findings to justify your role.',
  'Your entire visible reply must be exactly one JSON object and nothing else, with exactly these keys: {"schema":"'+CRITIQUE_SCHEMA+'","stage":"'+stage+'","verdict":"CLEAN" or "DEFECTS_FOUND","defects":[{"target","kind","detail","evidence"}],"rationale":"..."}. CLEAN requires an empty defects array; DEFECTS_FOUND requires at least one defect and at most 12. No markdown fences, no commentary, no tools — you have no tools whatsoever.'].join('\n');
}
/** Revision child contract: re-author the full stage output under the identical
 * machine contract, guided by an advisory critique it must verify against the
 * source. The critique is not authority — wrong claims must not be obeyed — and
 * genuine findings must never be softened to look clean. */
export function revisionDirectives(stage:string):string {
 return ['You are revising one Hanoa '+stage+' draft under an independent critique. You are a fresh session: you did not write the draft and you did not write the critique.',
  'The last JSON object of this prompt is your input: it embeds the parsed original stage input manifest (stageInputManifest), its sha256, the draft raw JSON text (draftBodyText) and its sha256, plus the independent critique verdict (critique) and its sha256. The AUTHOR INSTRUCTIONS section below is the exact instruction set the original author worked under: its output schema and every binding rule apply to YOUR output exactly as they applied to the draft.',
  'Produce the corrected COMPLETE output body — the same JSON object contract the original author faced. Your output replaces the draft entirely and is validated by the same machine gates and independent reviewers downstream.',
  'Address every critique defect you can verify against the exact source text. The critique is advisory, never authority: when a claimed defect is wrong, keep the correct original content and change nothing for it. Never remove or soften a genuine finding to look clean — an honest NEEDS_REVISION, UNCONFIRMED or HELD disposition for a matter genuinely inside the source-bound assessment that the source genuinely cannot decide is correct output. Conversely, a finding the source itself can resolve is a defect in the draft: resolve it in your output instead of copying it into unresolved.',
  'Your input may carry machineValidationFeedback: exact engine validation error codes the draft already fails, and machineValidationDetail: optional first mismatch in that draft. Check all affected offsets against the exact decoded manifest before emitting your complete revision. Machine feedback is precise, never advisory: repair exactly what the codes name. When the scope-external adjudication applies, replace blocking findings about external-truth, external-specification or learner-state matters with N_A dispositions and remove the corresponding unresolved items — the assessment never establishes those by construction. Never use that adjudication to silence a matter genuinely inside the source-bound assessment.',
  'Preserve every machine-binding property of the contract: exact NFC UTF16 slices, exact coverage partitions, byte-identical digest copies (contentDigests, producer references, subject), exact schema keys and ordering rules. Where the draft already satisfies a binding, carry those exact values forward unchanged.',
  'Your entire visible reply must be exactly one JSON object — the complete revised stage body — and nothing else: no markdown fences, no commentary, no tools. Compute every offset, length and digest copy silently inside your reasoning; never output the computation instead of the JSON object.'].join('\n');
}
/** Korean owner-facing explanation of engine hold reason codes. An unknown code
 * is never hidden behind prose: it is shown verbatim. */
const HELD_REASON_KO:Record<string,string>={
 SOURCE_FUNCTIONAL_CONCEPT_DISPOSITION_HELD:'기능 개념 평가에 미해결·부정합 판정이 남아 있습니다. 소스만으로 해결 가능한 결함은 수정 루프가 이미 1회 교정을 시도했으며, 그래도 남은 판정은 외부 근거가 필요한 정직한 보류이거나 독립 검토가 소스와의 부정합을 확인한 것입니다.',
 SOURCE_FUNCTIONAL_CONCEPT_PROJECTION_INVALID:'기능 개념 평가의 최종 투영 검증이 거부되었습니다.',
 SOURCE_FUNCTIONAL_CONCEPT_INPUT_CHANGED:'기능 개념 단계의 입력 계산이 실제 전달된 입력과 일치하지 않습니다.',
 SOURCE_FIDELITY_HELD:'충실성 검토가 보류되었습니다.',
 SOURCE_CONTENT_HELD:'내용 원자화 단계가 보류되었습니다.',
 SOURCE_FUNCTIONAL_HELD:'기능 평가 단계가 보류되었습니다.',
 SOURCE_DINOBOT_FUNCTIONAL_UNCERTAIN:'기능 평가 단계 실행이 불확실하게 종료되었습니다.',
 SOURCE_DINOBOT_CONTENT_UNCERTAIN:'내용 단계 실행이 불확실하게 종료되었습니다.',
 SOURCE_DINOBOT_FIDELITY_UNCERTAIN:'충실성 단계 실행이 불확실하게 종료되었습니다.',
};
export function describeHeldReasons(reasons:unknown):string[] {
 if(!Array.isArray(reasons))return [];
 return reasons.map(code=>{
  const text=HELD_REASON_KO[String(code)];
  return text===undefined?String(code):String(code)+' — '+text;
 });
}
/** Structured reason extraction for THROWN engine failures (repair 9, R3b): the
 * engine's SourceFidelityLifetimeError carries its full reason chain on the
 * `reasons` property while its message is the generic lifetime string — the
 * exact chain that used to mask the true cause behind PROFILE_MISMATCH and
 * generic drain codes. Duck-typed, never imported: the class is internal, and
 * a failure carrying no reasons array yields nothing (never invented). The
 * journal outcome and the owner notice both consume these lines, so the true
 * engine verdict is durable in the same artifact that drives retry decisions. */
export function errorReasonCodes(error:unknown):string[] {
 if(!error||typeof error!=='object')return [];
 const reasons=(error as {reasons?:unknown}).reasons;
 if(!Array.isArray(reasons)||reasons.length===0)return [];
 return reasons.map(String);
}
export function describeErrorReasons(error:unknown):string[] {
 return describeHeldReasons(errorReasonCodes(error));
}
/** Curated custody-safe extraction of one engine hold outcome for digest-bound
 * persistence: reasons/status/effects plus small scalar details. Large chain
 * inputs (functionalInput embeds full bytes) and native handles never cross. */
export function curateHeldEvidence(stage:string,result:unknown):Record<string,unknown>|undefined {
 if(!result||typeof result!=='object'||Array.isArray(result))return undefined;
 const r=result as Record<string,unknown>;
 const ev:Record<string,unknown>={schema:HELD_EVIDENCE_SCHEMA,stage};
 if(Array.isArray(r.reasons))ev.reasons=r.reasons.map(String);
 if(typeof r.status==='string')ev.status=r.status;
 if(typeof r.effects==='string')ev.effects=r.effects;
 for(const key of ['candidateId','unresolved','atomCount']){
  const value=r[key];
  if(typeof value==='string'||typeof value==='number')ev[key]=value;
 }
 return ev.reasons===undefined?undefined:ev;
}
// Bounded retry of one stage child (repair 6, live evidence: run 10 of
// src_4e7211151f53a749a1dbbdeb985f524bb3651ed2b1dd54019e01d128b0215726 emitted
// tool-call markup instead of the JSON object — a stochastic directive violation,
// not a semantic rejection). Only ownership/integrity-shape noise is retryable:
// the output never passed validation, nothing was derived from it, so discarding
// the child and respawning a fresh independent one weakens no check. Semantic
// engine validation of an accepted body is NEVER retried here and never weakened.
const STAGE_MAX_ATTEMPTS=3;
const STAGE_NOISE=new Set(['CHILD_INCOMPLETE','CHILD_DELIVERY_OR_FINAL_CHANGED','OBSERVED_MODEL_OR_FINAL','MODEL_TASK_INCOMPLETE','FINAL_BODY_INVALID']);
function stageNoise(error:unknown):boolean {
 return error instanceof Error && [...STAGE_NOISE].some(code=>error.message==='SOURCE_DINOBOT_'+code);
}
const recordView=(record:unknown)=>JSON.parse(json(record));
const sha=(s:string|Uint8Array)=>createHash('sha256').update(s).digest('hex');
const id=(s:unknown):s is string=>typeof s==='string' && /^[A-Za-z0-9_.:@/-]{1,200}$/.test(s);
const hex=(s:unknown):s is string=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
function requireSource(ok:unknown, code:string): asserts ok { if (!ok) throw new Error('SOURCE_DINOBOT_'+code); }
const json=(v:unknown):string=>JSON.stringify(v);
function frameKey(v:Record<string,unknown>) { return json(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))); }
const opName='process-existing-source-obsidian';
// Strict sender framing of core/input.ts formatInput: the exact private-connection pattern.
const INPUT_HEADER=/^<from user="([^"\r\n]+)" channel="([^"\r\n]+)"\/>\n/;
// Bounded scan: one conversation turn places few entries; 16 pages of 128 cover any realistic backlog.
const SCAN_PAGE_LIMIT=16,SCAN_PAGE_SIZE=128;

export type Scope = Readonly<{ actorId:string; channel:string; session:ConversationId; sourceId:string; sourceRevision:string;
 sourceDigest:string; purpose:'source-atomization-only'|'personal_study'; vaultId:string; operationId:string;
 producer:{model:string;reasoning:'high'|'xhigh'|'max'}; reviewer:{model:string;reasoning:'high'|'max'};
 inputId?:string; textSha256?:string }>;
type Frame=Readonly<Record<string,unknown>>;
type Pinned = { ref:AgentRef; frameDigest:string; promptDigest:string; finalDigest:string;
 /** Digest-bound loop audit artifact reference, present exactly when the revision loop
  * ran a critique for this stage. Observability only — the pin's engine-chain evidence
  * is ref/frameDigest/promptDigest/finalDigest unchanged. */
 loopAudit?:{path:string; sha256:string} };
/** Durable terminal record of one attempt, written by the driver task exactly once.
 * `lookup` carries the engine's lookup metadata only — never source or note bodies. */
type Outcome = { status:string; headline:string; detail?:string; lookup?:JsonValue };
type ValidationCheckpoint=Readonly<{sequence:number;contentAttemptId:string;inputDigest:string;
 claimSha256:string|null;resultSha256:string}>;
type ValidationSettlement=ValidationCheckpoint & Readonly<{attemptKey:string;driverTaskId:number;operationId:string}>;
function validValidationCheckpoint(p:ValidationCheckpoint,sequence:number) {
 return Number.isSafeInteger(sequence) && sequence>=0 && sequence<=32 && p.sequence===sequence &&
  typeof p.contentAttemptId==='string' && /^[a-f0-9]{32}$/.test(p.contentAttemptId) && hex(p.inputDigest) && hex(p.resultSha256) &&
  (sequence===0?p.claimSha256===null:hex(p.claimSha256));
}
const validationSettlements=new WeakMap<SourceNativeSession,ValidationCheckpoint>();
class ContentValidationError extends Error {
 constructor(readonly code:'WHOLE_SOURCE_SPAN_INVALID'|'WHOLE_SOURCE_COVERAGE_INVALID') {super(code);}
}
function prePinFailure(stage:string,code:string):Error {
 return stage==='CONTENT:producer'&&(code==='WHOLE_SOURCE_SPAN_INVALID'||code==='WHOLE_SOURCE_COVERAGE_INVALID')
  ?new ContentValidationError(code):new Error(code);
}
type Journal = { epoch?:string; key?:string; driverTaskId?:number; state?:'executing'|'settled'|'closed'|'quarantined';
 pending?:string; readbackBindingDigest?:string; stages:Pinned[]; outcome?:Outcome; validationSettlement?:ValidationSettlement };
const JournalDoc=defineDocFamily<Journal,null>({checkpointWhen:checkpointEvery256,kind:'dinobot.hanoa-source',version:1,family:true,scope:'conversation',history:'latest',fork:'initial',initial:()=>({stages:[]})});
// Structural probe over the subagent extension's spawn receipts (kind/version/scope/family
// mirror dinobot.subagent.receipt v2, task-scoped). defineDocFamily handles are storage keys,
// so this parallel definition reads exactly the durable rows the spawner writes. Used only
// to reconstruct the set of owned children when fencing an attempt — never as admission
// evidence in place of the final attempt-bound settlement.
const DriverReceiptProbe=defineDocFamily<{ref?:AgentRef},null>({checkpointWhen:checkpointEvery256,kind:'dinobot.subagent.receipt',version:2,family:true,scope:'task',initial:()=>({})});
type Admission={scope?:Scope};
const AdmissionDoc=defineDocFamily<Admission,null>({checkpointWhen:checkpointEvery256,kind:'dinobot.hanoa-source-admission',version:1,family:true,scope:'conversation',history:'latest',fork:'initial',initial:()=>({})});
const issued=new WeakSet<object>();
export function isNativeSourceSession(value:unknown):value is SourceNativeSession {
 return typeof value==='object' && value!==null && issued.has(value);
}
type ApprovalBinding={requestId:string; submissionId:number; entryId:number};
const ApprovalDoc=defineDocFamily<{askId?:string; challenge?:string; binding?:ApprovalBinding},null>({checkpointWhen:checkpointEvery256,kind:'dinobot.hanoa-source-approval',version:1,family:true,scope:'conversation',history:'latest',fork:'initial',initial:()=>({})});
function approvalQuestion(s:Scope) {
 return ['Approve Hanoa local Obsidian Source processing?',
  'Source: '+s.sourceId,'Source revision: '+s.sourceRevision,'Source SHA-256: '+s.sourceDigest,
  'Purpose: '+s.purpose,'Vault + registry SHA-256: '+s.vaultId,'Operation: '+opName+' / '+s.operationId,
  'Producer model: '+s.producer.model+' / '+s.producer.reasoning,'Reviewer model: '+s.reviewer.model+' / '+s.reviewer.reasoning,
  'Note: producer and reviewer are the same model route executed as separated independent native child sessions.',
  'Revision loop: for CONTENT and FUNCTIONAL producers, one independent critique child judges the draft output; concrete defects trigger one bounded revision round before the single engine submission ('+LOOP_ROUNDS+' round max). Drafts, critiques and revisions are recorded digest-bound in Hanoa artifact custody.',
  'Retries: a child whose final output fails integrity validation is discarded unexamined and respawned fresh, at most '+(STAGE_MAX_ATTEMPTS-1)+' retries per role-step.'].join('\n');
}
export function sourceAuthorityRef(s:Scope) {
 return 'hanoa-source:'+sha(json([opName,s.actorId,s.channel,s.session,s.sourceId,s.sourceRevision,s.sourceDigest,s.purpose,s.vaultId,s.operationId,s.producer.model,s.producer.reasoning,s.reviewer.model,s.reviewer.reasoning,s.inputId??null,s.textSha256??null]));
}
export interface SourceNativeSession {
 readonly scope:Scope;
 readonly attemptKey:string;
 readonly validationRetry?:ValidationSettlement;
 contentValidationReason(error:unknown):string|undefined;
 recordValidationSettlement(checkpoint:ValidationCheckpoint):void;
 assertGrant(frame?:Frame):Promise<void>;
 run(frame:Frame,bytes:Uint8Array):Promise<object>;
 read(locator:object,frame:Frame):Promise<object>;
 settle():Promise<void>;
 assertSettled():Promise<void>;
 complete(readbackBindingDigest:string):Promise<void>;
 assertCompleted():Promise<void>;
 quarantine():Promise<void>;
}
export interface HanoaSourceCaptureResult {
 status:string;
 scope?:Scope;
 sourceId?:string;
 sourceRevision?:string;
 sourceDigest?:string;
 inputId?:string;
 reason?:string;
}
export interface HanoaSourceOptions {
 /** Trusted TUI ingress: the host re-validates the exact durable input bytes against its own
  * records, parses the source marker, captures the body, and returns the full admission scope
  * on success. The extension never parses source markers itself. */
 captureTui(input:{conversationId:ConversationId; entryId:string; submissionId:string; actorId:string; text:string},context:Context):Promise<HanoaSourceCaptureResult>;
 /** Separate authenticated model/effort and resource admission, before each birth. */
 admitChild(scope:Scope,stage:string,context:Context):Promise<void>;
 /** Hanoa's existing exact stage schema/instructions, selected by the host. */
 instructions(stage:string, manifest:unknown):string;
 process(operation:SourceNativeSession):Promise<unknown>;
 /** Host-custody persistence of one digest-addressed loop/held artifact: write-if-absent
  * under Hanoa's artifact root with readback verification, returning the vault-relative path.
  * Content-addressed: a pre-existing file with identical bytes is a successful no-op; a
  * byte-mismatch under the same digest must reject. REQUIRED when the revision loop runs:
  * the supersession audit trail and held evidence are forensic obligations, not conveniences. */
 persistLoopArtifact(input:{sourceId:string; bytes:Uint8Array},context:Context):Promise<{path:string; sha256:string}>;
 /** Pre-pin machine validation of one CONTENT producer or FUNCTIONAL stage body against the exact input
  * manifest, running the real engine validation chain locally before the pin commits
  * (repair 9). The hook is composition-provided and engine-exact; the extension calls it
  * only for these stages. Contract: resolves {ok:true} when the body passes; resolves
  * {ok:false, code, detail?} with the exact engine error code when the BODY fails validation (the
  * code is machine feedback for the revision loop or the terminal true error); THROWS for
  * input/infrastructure failures (artifact unavailable or drifted, gate misuse), which are
  * never revisable feedback. predecessorBodyText carries the pinned producer body text for
  * reviewer validation. When absent, pre-pin validation does not run — the engine's own
  * pin-time validation is unchanged either way. */
 validateStageBody?(input:{stage:string; manifest:unknown; manifestBytes:Uint8Array; bodyText:string; predecessorBodyText?:string},context:Context):Promise<{ok:true}|{ok:false; code:string;detail?:string}>;
}
/** Canonical JSON form of one scope: every nested object key-sorted, so durability round-trips compare by value. */
export function canonicalJson(value:unknown):string {
 if(value===null||typeof value!=='object')return json(value);
 if(Array.isArray(value))return '['+value.map(canonicalJson).join(',')+']';
 return '{'+Object.keys(value as Record<string,unknown>).sort().map(k=>json(k)+':'+canonicalJson((value as Record<string,unknown>)[k])).join(',')+'}';
}
/** Strict structural validity of one host-supplied admission scope. Independence of producer and
 * reviewer is structural (separate child conversations/runners verified in ownedFinal/SELF_REVIEW);
 * the model routes may be identical. */
export function validScope(found:unknown,session:ConversationId,sourceId:string):found is Scope {
 if(!found||typeof found!=='object')return false;
 const s=found as Scope;
 // The source body never crosses into durable dinobot custody: an admission
 // scope carrying `text` is invalid by construction. The port re-reads the
 // exact stored bytes inside Hanoa at process time and cryptographically
 // re-binds them (inputId/textSha256 bind together; textSha256===sourceDigest
 // is asserted by the host/port). When inputId is present textSha256 MUST be
 // present, and vice versa.
 if('text' in s)return false;
 if((s.inputId===undefined)!==(s.textSha256===undefined))return false;
 return s.session===session && s.sourceId===sourceId && /^src_[a-f0-9]{64}$/.test(s.sourceId) &&
  (s.purpose==='source-atomization-only'||s.purpose==='personal_study') &&
  hex(s.sourceRevision) && hex(s.sourceDigest) && hex(s.vaultId) && id(s.operationId) && id(s.actorId) && id(s.channel) &&
  s.channel!=='http' &&
  id(s.producer?.model) && id(s.reviewer?.model) && (s.producer.reasoning==='high' || s.producer.reasoning==='xhigh' || s.producer.reasoning==='max') && (s.reviewer.reasoning==='high' || s.reviewer.reasoning==='max') &&
  (s.inputId===undefined||id(s.inputId)) && (s.textSha256===undefined||hex(s.textSha256));
}
/** The exact durable input this capture binds: parse the framed sender header of one entry body. */
export function parseFramedInput(content:unknown):{actorId:string;channel:string;text:string}|undefined {
 if(typeof content==='string')return parseFramedHeader(content);
 if(Array.isArray(content)&&content.length===1){const part=content[0] as {type?:string;text?:string}|undefined;
  if(part?.type==='text'&&typeof part.text==='string')return parseFramedHeader(part.text);}
 return undefined;
}
function parseFramedHeader(text:string) {
 const match=INPUT_HEADER.exec(text);
 if(!match)return undefined;
 return {actorId:match[1]!,channel:match[2]!,text:text.slice(match[0].length)};
}
/** Newest pi.user entry of one page sequence. scanEntries is newest-first within one conversation,
 * so the first pi.user entry found in scan order is the newest one. Pure for tests. */
export function newestUserEntry(pages:readonly (readonly {id:number;kind:string;model?:readonly {role:string;content?:unknown}[]}[])[]) {
 for(const page of pages)for(const entry of page){
  if(entry.kind!=='pi.user'||!entry.model)continue;
  return entry;
 }
 return undefined;
}
/** Exactly-one-binding rule for the input submission that placed one entry. Pure for tests. */
export function selectBinding<T>(matches:readonly T[]):T|undefined {
 return matches.length===1?matches[0]:undefined;
}
/** Detached driver task input: the attempt identity the admission commit minted. */
type DriverInput={sourceId:string;attemptKey:string;validationRetry?:ValidationSettlement};
type DriverPhase={phase:'run'};
/** Spawn api shape the subagent controller requires. runtime.commit returns void, so the
 * spawn adapter captures the callback result itself (the subagent spawner returns it). */
type RuntimeCommit=(change:(tx:never)=>unknown,context:Context)=>Promise<unknown>;
export function hanoaSourceExtension(options:HanoaSourceOptions,getHarness:()=>Harness,spawner:SubagentSpawner,models:Models,storage:Pick<Storage,'scanSubmissions'>) {
 const epoch=randomUUID();
 const {captureTui,admitChild,instructions,process,persistLoopArtifact,validateStageBody}=options;
 // The revision loop persists supersession audits and held evidence digest-bound
 // in Hanoa artifact custody. Without the host hook the loop cannot satisfy its
 // forensic obligation, so it is disabled entirely — the engine chain and its
 // validation are unaffected either way.
 const loopEnabled=typeof persistLoopArtifact==='function';
 const selector=Type.Object({sourceId:Type.String({pattern:'^src_[a-f0-9]{64}$'})},{additionalProperties:false});
 const processSelector=Type.Object({sourceId:Type.String({pattern:'^src_[a-f0-9]{64}$'}),
  retry:Type.Optional(Type.Boolean({description:'Explicitly retry a quarantined CONTENT validation hold with proven settlement. Omit for status polling.'}))},{additionalProperties:false});
 const errorResult=(e:unknown)=>({isError:true,output:[{type:'text' as const,text:e instanceof Error && /^SOURCE_DINOBOT_[A-Z0-9_]+$/.test(e.message) ? e.message : 'SOURCE_DINOBOT_OPERATION_HELD'}]});
 const readAdmission=async (sourceId:string,session:ConversationId,ctx:Context):Promise<Scope>=>{
  requireSource(/^src_[a-f0-9]{64}$/.test(sourceId),'SOURCE_SELECTOR');
  const found=(await getHarness().snapshot(AdmissionDoc,session,sourceId,ctx))?.scope;
  requireSource(validScope(found,session,sourceId),'AUTHORITY_UNAVAILABLE');
  return Object.freeze({...found,producer:Object.freeze({...found.producer}),reviewer:Object.freeze({...found.reviewer})});
 };
 /** Render the durable outcome of one attempt exactly as the completed pipeline report. */
 function outcomeText(outcome:Outcome):string {
  if(outcome.status==='SOURCE_PROCESSED')
   return outcome.headline+'\n'+json({status:'SOURCE_PROCESSED',currentObsidianReadback:true,currentServiceReadback:false,lookup:outcome.lookup});
  return outcome.headline+(outcome.detail?'\n'+outcome.detail:'');
 }
 /** The approval assertion chain, parameterized by the invocation context of its caller.
  * The tool validates once up front for fail-fast UX; the driver re-validates with its own
  * invocation context before every stage boundary, so approval revocation mid-pipeline still
  * fails closed. Nothing here outlives the invocation whose ctx is passed. */
 function makeAssertGrant(sourceId:string,scope:Scope,session:ConversationId,ref:string,key:string,ctx:Context){
  let grant:ApprovalBinding|undefined;
  return async (frame?:Frame)=>{
   ctx.abortSignal?.throwIfAborted();
   if(frame) requireSource(frame.sourceId===sourceId && frame.sourceRevision===scope.sourceRevision && frame.rawSha256===scope.sourceDigest && frame.purpose===scope.purpose,'SOURCE_CHANGED');
   const admission=(await getHarness().snapshot(AdmissionDoc,session,sourceId,ctx))?.scope;
   requireSource(admission && validScope(admission,session,sourceId) && sourceAuthorityRef(admission)===ref,'AUTHORITY_REVOKED');
   const snapshot=await getHarness().snapshot(ApprovalDoc,session,key,ctx);
   const ask=(await getHarness().snapshot(AsksDoc,session,ctx))?.asks.find(a=>a.id===snapshot?.askId);
   requireSource(ask && snapshot?.challenge && ask.refs[0]===snapshot.challenge,'AUTHORITY_NOT_APPROVED');
   requireSource(ask.question===approvalQuestion(scope),'APPROVAL_DISPLAY_MISMATCH');
   requireSource(ask.kind==='authority' && ask.refs.length===1 && ask.refs[0]?.startsWith(ref+':') &&
    ask.id===askId(session,session,'authority',ask.refs,ask.question) && ask.to==='human' && ask.from.conversationId===session && !ask.from.taskId && !ask.relays && !ask.run &&
    ask.default==='deny' && ask.options?.length===2 && ask.options[0]==='approve' && ask.options[1]==='deny' &&
    ask.state==='answered' && ask.answer==='approve' && ask.resolvedBy==='human:'+scope.actorId && !ask.late &&
    ask.resolvedAt!==undefined && ask.resolvedAt>=ask.createdAt && ask.resolvedAt<ask.deadlineAt && Date.now()<ask.deadlineAt &&
    Number.isSafeInteger(ask.sourceEntry),'AUTHORITY_NOT_APPROVED');
   let candidate=grant??snapshot.binding;
   // Discover the transport key only after the trusted ask has resolved.
   // Bound the historical scan; older/unavailable evidence fails closed.
   if(!candidate){
    let cursor:Cursor|undefined;
    for(let pages=0;pages<SCAN_PAGE_LIMIT;pages++){
     const page=await storage.scanSubmissions({conversationId:session},SCAN_PAGE_SIZE,cursor,ctx);
     const match=page.items.find(r=>r.type==='input' && (r.status==='placed'||r.status==='done') && r.entry===ask.sourceEntry);
     if(match && typeof match.requestId==='string'){candidate={requestId:match.requestId,submissionId:Number(match.id),entryId:ask.sourceEntry!};break;}
     if(!page.next)break;cursor=page.next;
    }
   }
   const binding=candidate;
   requireSource(binding && binding.requestId.startsWith(scope.channel+':') && binding.requestId.length>scope.channel.length+1 && binding.entryId===ask.sourceEntry,'APPROVAL_SUBMISSION_CHANGED');
   await getHarness().commit(async tx=>{
    const pin=await tx.doc(ApprovalDoc,session,key,null);
    const record=(await tx.doc(AsksDoc,session)).asks.find(a=>a.id===pin.askId);
    requireSource(pin.challenge===snapshot.challenge && json(record)===json(ask) && Date.now()<ask.deadlineAt &&
     (!pin.binding || json(pin.binding)===json(binding)),'APPROVAL_SUBMISSION_CHANGED');
    const parent=await tx.conversation(session);
    const sub=await tx.submissionByRequest(session,binding.requestId);
    requireSource(parent && !parent.owner && !parent.parent && sub?.conversationId===session && sub.type==='input' && (sub.status==='done' || sub.status==='placed') &&
     sub.entry===binding.entryId && Number(sub.id)===binding.submissionId,'APPROVAL_SUBMISSION_CHANGED');
    const entry=await tx.entry(sub.entry),msg=entry?.model?.[0];
    requireSource(entry?.conversationId===session && entry.kind==='pi.user' && entry.model?.length===1 && msg?.role==='user' &&
     msg.timestamp>=ask.createdAt && msg.timestamp<=ask.resolvedAt! &&
     textOf(msg.content)==='<from user="'+scope.actorId+'" channel="'+scope.channel+'"/>\n'+choiceText(ask.id,'approve'),'APPROVAL_ENTRY_MISMATCH');
    pin.binding??=binding;
   },ctx);
   grant=binding;
  };
 }
 /** Reconstruct the stage child refs this driver's task spawned, for fencing outside the
  * original invocation. Reads the spawner's own durable receipts through the probe family;
  * a receipt exists exactly when the spawn commit landed. */
 async function stageChildRefs(driverTaskId:TaskId,operationId:string,attemptKey:string,ctx:Context):Promise<AgentRef[]> {
  const refs:AgentRef[]=[];
  for(const stage of stages){
   // Base draft keys plus every loop role key the loop can mint for this stage.
   // A role that never spawned probes a harmless miss; a missed role would be
   // an unfenced child. Loop roles only exist on LOOPED_STAGES but probing all
   // stages uniformly keeps the enumeration total under any future config.
   const suffixes=[''];
   for(let round=0;round<LOOP_FENCING_ROUNDS;round++)suffixes.push('c'+round,'v'+round);
   for(const suffix of suffixes)for(let attempt=0;attempt<STAGE_MAX_ATTEMPTS;attempt++){
    const receipt=await getHarness().snapshot(DriverReceiptProbe,driverTaskId,operationId+':'+stage+':'+attemptKey.slice(0,8)+':'+(suffix?suffix+':':'')+'r'+attempt,ctx);
    if(receipt?.ref)refs.push(receipt.ref);
   }
  }
  return refs;
 }
 /** Cancel every recoverable child of this attempt; rejects when any cancellation fails. */
 async function cancelStageChildren(driverTaskId:TaskId,operationId:string,attemptKey:string):Promise<void> {
  const refs=await stageChildRefs(driverTaskId,operationId,attemptKey,BACKGROUND_CONTEXT);
  const cancelled=await Promise.allSettled(refs.map(ref=>spawner.cancel(ref)));
  if(cancelled.some(outcome=>outcome.status==='rejected'))throw new Error('SOURCE_DINOBOT_QUARANTINE_UNSETTLED');
 }
 /** Completion/failure notification to the conversation: one durable input per attempt,
  * idempotent across crash re-invocations through the attempt-keyed request id. The default
  * admission semantics queue it behind a busy turn, so it is never lost. */
 async function submitCompletionNotice(session:ConversationId,attemptKey:string,title:string,lines:string[],ctx:Context):Promise<void> {
  const handle=await getHarness().conversation(session,ctx);
  if(!handle)return;
  const text=['<from host="hanoa-source"/>',
   '[Hanoa Source] '+title,
   ...lines,
   'Tell the user what happened in one short message. Do NOT call hanoa_source_process again unless the outcome is a failure AND the user wants a retry (then pass retry:true); a retry re-runs the whole stage chain.'].join('\n');
  try {
   await handle.submit({type:'input',content:text,requestId:'hanoa-source-done:'+attemptKey},ctx);
  } catch {
   // A notification must never fail the pipeline outcome it reports; the journal is authoritative.
  }
 }
 /** One bounded user-visible status line set for an outcome. */
 function outcomeNotice(o:Outcome,scope:Scope):{title:string;lines:string[]} {
  if(o.status==='SOURCE_PROCESSED')return {title:'처리 완료 (SOURCE_PROCESSED)',lines:[o.headline]};
  if(o.status==='HELD')return {title:'처리 보류 (HELD)',lines:[o.headline,...o.detail?[o.detail]:[]]};
  return {title:'처리 실패 ('+o.status+')',lines:[o.headline,...o.detail?[o.detail]:[],o.detail?.includes('재시도')?'':'복구: quarantined 상태이면 같은 대화에서 retry:true 재시도가 가능하고, 아니면 새 대화에 소스를 다시 붙여 넣으세요. 이 대화에서 새 소스를 붙여 넣으려면, 이 안내 입력이 최신 사용자 입력을 가리므로 아무 메시지나 먼저 보낸 뒤 붙여 넣어야 합니다.']};
 }
 const driver=defineTask<DriverInput,DriverPhase,string>({
  name:'dinobot.hanoa-source.driver',version:1,initial:()=>({phase:'run'}),
  phases:{
   run:async (task,runtime,ctx)=>{
    const h=getHarness(),session=runtime.conversationId,sourceId=task.input.sourceId,attemptKey=task.input.attemptKey;
    // Identity gate: this driver must be the admitted driver of exactly this attempt.
    const admissionScope=await readAdmission(sourceId,session,ctx);
    const journal0=await h.snapshot(JournalDoc,session,admissionScope.operationId,ctx);
    requireSource(journal0?.key===attemptKey && journal0.driverTaskId===Number(task.id),'OPERATION_SUPERSEDED');
    // Terminate with a durable outcome + notice + terminal state. The terminal commit is the
    // durable progress the task contract requires; every path of this one-shot phase ends here.
    const finish=async (outcome:Outcome,result:string,checkpoint?:ValidationCheckpoint)=>{
     await runtime.commit(async tx=>{
      const doc=await tx.doc(JournalDoc,session,admissionScope.operationId,null);
      if(doc.key===attemptKey && doc.driverTaskId===Number(task.id) && !doc.outcome){
       doc.outcome=outcome;
       if(checkpoint && outcome.status==='HELD' && doc.state==='quarantined' && !doc.pending)
        doc.validationSettlement={...checkpoint,attemptKey,driverTaskId:Number(task.id),operationId:admissionScope.operationId};
      }
      return {status:'terminal',outcome:{status:'completed',result}};
     },ctx);
     const notice=outcomeNotice(outcome,admissionScope);
     // Loop transparency on success: each judged producer stage reports whether
     // its critique found the draft clean, a revision converged, or the bounded
     // round was exhausted (the revision was still submitted — downstream engine
     // reviewers accepted it). Digests cite the artifact audit, not bodies.
     if(outcome.status==='SOURCE_PROCESSED'){
      try {
       const settled=await getHarness().snapshot(JournalDoc,session,admissionScope.operationId,ctx);
       const loopLines=(settled?.stages??[]).map((pin,index)=>{
        const audit=(pin as {loopAudit?:{path:string;sha256:string}}|undefined)?.loopAudit;
        if(!audit)return undefined;
        return stages[index]+' revision loop audit: '+audit.path+' (sha256 '+audit.sha256.slice(0,16)+'…)';
       }).filter((line):line is string=>typeof line==='string');
       notice.lines.push(...loopLines);
      } catch { /* notice detail is observability, never a pipeline result */ }
     }
     await submitCompletionNotice(session,attemptKey,notice.title,notice.lines,ctx);
    };
    // Terminal outcomes already recorded are never re-run: a crash after the outcome commit only
    // re-delivers the (request-id-idempotent) notice.
    if(journal0.outcome){
     const notice=outcomeNotice(journal0.outcome,admissionScope);
     await submitCompletionNotice(session,attemptKey,notice.title,notice.lines,ctx);
     await runtime.commit(async()=>({status:'terminal',outcome:{status:'completed',result:'already-recorded'}}),ctx);
     return;
    }
    // Crash-recovery fencing: a re-invocation that finds any mid-pipeline mark (stage pins, a
    // pending stage, or the settled state) cannot reconstruct the in-memory frames/prompts of the
    // dead invocation. The attempt is fenced exactly like an abort: quarantine + child cancel,
    // then a retryable ERROR outcome. A quarantined row without outcome means the crash landed
    // between the quarantine and outcome commits; nothing remains to fence.
    // 'closed' without outcome is the crash window between the completion commit and the
    // outcome commit: the lookup is unrecoverable, so even that window fences (safe over cheap).
    const midPipeline=journal0.state==='settled' || journal0.state==='closed' || journal0.pending!==undefined || journal0.stages.length>0;
    if(journal0.state==='quarantined' || midPipeline){
     let fencing='';
     if(midPipeline){
      try {
       await h.commit(async tx=>{const d=await tx.doc(JournalDoc,session,admissionScope.operationId,null);
        requireSource(d.key===attemptKey,'OPERATION_EPOCH_CHANGED');d.state='quarantined';delete d.pending;},BACKGROUND_CONTEXT);
       await cancelStageChildren(task.id,admissionScope.operationId,attemptKey);
      } catch(e) { fencing=e instanceof Error?e.message:String(e); }
     }
     const detail=fencing?'Fencing incomplete: '+fencing+'. 새 대화에 소스를 다시 붙여 넣어 재시도하세요.'
      :'진행 중이던 시도를 격리(quarantine)했습니다. 재시도하려면 승인을 다시 요청·승인받은 뒤(재시작으로 승인이 무효화됩니다) retry:true로 호출하세요.';
     await finish({status:'ERROR',headline:'SOURCE_ERROR — processing interrupted before completion (daemon restart or abort); the partial attempt was fenced.',detail},'fenced');
     return;
    }
    // Fresh run: the journal is executing with zero progress marks, exactly as admission wrote it.
    requireSource(journal0.state==='executing','OPERATION_STALE');
    const ref=sourceAuthorityRef(admissionScope),approvalKey=sha(json([ref,epoch]));
    const assertGrant=makeAssertGrant(sourceId,admissionScope,session,ref,approvalKey,ctx);
    // runtime.commit returns void; adapt it to the result-returning shape the spawn api needs.
    const runtimeCommit:RuntimeCommit=async (change,commitCtx)=>{let result:unknown;
     await runtime.commit(async tx=>{result=await (change as (tx:never)=>unknown)(tx as never);return undefined;},commitCtx);return result;};
    const driverApi={taskId:task.id as TaskId,conversationId:session,
     agent:(c:Context)=>runtime.agent(c),commit:runtimeCommit as never};
    let outcome:Outcome|undefined, checkpoint:ValidationCheckpoint|undefined;
    try {
     await assertGrant();
     const nativeSession=await openNativeSource(admissionScope,driverApi,ctx,assertGrant,attemptKey,task.input.validationRetry);
     try {
      const result=await process(nativeSession);
      if(result && typeof result==='object' && 'status' in result && result.status==='SOURCE_PROCESSED'){
       await nativeSession.assertCompleted();
       requireSource('lookup' in result && result.lookup,'OBSIDIAN_READBACK_UNBOUND');
       const lookup=result.lookup as JsonValue;
       const anki=lookup && typeof lookup==='object' && !Array.isArray(lookup) ? (lookup as {anki?:unknown}).anki : undefined;
       let ankiLine='anki: none';
       if(anki && typeof anki==='object') {
        const record=anki as {status?:unknown;reason?:unknown;noteIds?:unknown;cardCount?:unknown};
        const notes=Array.isArray(record.noteIds)?record.noteIds.length:(typeof record.cardCount==='number'?record.cardCount:0);
        ankiLine='anki: '+String(record.status)+(record.status==='ANKI_STUDY_READY'?' '+notes+' notes':(typeof record.reason==='string'?' '+record.reason:''));
       }
       outcome={status:'SOURCE_PROCESSED',headline:'SOURCE_PROCESSED — '+ankiLine,lookup};
      } else {
       await nativeSession.quarantine();
       // Surface WHY (repair 8): the engine already returns its hold reasons in
       // the outcome — the old hardcoded string discarded them. Curate them into
       // a digest-bound evidence artifact in Hanoa custody and explain them to
       // the owner in Korean; an unknown machine code is shown verbatim, never
       // hidden behind prose.
       const r=result && typeof result==='object'?result as Record<string,unknown>:{};
       const reasons=describeHeldReasons(r.reasons);
       let evidenceLine='';
       const evidence=curateHeldEvidence('pipeline',result);
       if(evidence && loopEnabled){
        try {
         const bytes=Buffer.from(json(evidence));
         const ref=await persistLoopArtifact!({sourceId,bytes},ctx);
         if(ref && hex(ref.sha256) && ref.sha256===sha(bytes))
          evidenceLine='보류 근거 기록: '+ref.path+' (sha256 '+ref.sha256.slice(0,16)+'…)';
        } catch { /* evidence persistence never masks the hold itself */ }
       }
       const lines=[...(reasons.length?reasons:['엔진이 보류 사유 코드를 반환하지 않았습니다.']),
        ...(typeof r.effects==='string'?['부분 효과 상태: '+r.effects]:[]),
        ...(evidenceLine?[evidenceLine]:[]),
        '수정 루프는 소스만으로 해결 가능한 결함을 이미 1회 교정했습니다. 남은 보류는 외부 근거가 필요한 정직한 판정이거나 독립 검토가 확인한 실제 부정합이므로, 같은 입력의 재시도는 같은 결과를 낼 가능성이 높습니다. 시도는 격리됐습니다.'];
       outcome={status:'HELD',headline:'HELD — '+(reasons[0]??'Source completion not observed'),detail:lines.join('\n')};
       if(r.status==='HELD')checkpoint=validationSettlements.get(nativeSession);
      }
     } catch(error) {
      await nativeSession.quarantine();
      const code=error instanceof Error?error.message:String(error);
      // Repair 9 (R3b): a lifetime error carries its structured reason chain —
      // surface it instead of the generic message alone, so the journal outcome
      // and the owner notice show the true engine verdict (the chain that used
      // to mask COVERAGE_INVALID behind PROFILE_MISMATCH). The headline keeps
      // the machine-verbatim first failure when no structured chain exists.
      const reasonLines=describeErrorReasons(error);
      const codes=errorReasonCodes(error);
      // When a structured chain exists the FIRST true reason leads the headline —
      // the generic lifetime message never stands in for the real verdict.
      const lead=codes.length?codes[0]:(code.length>200?code.slice(0,200):code);
      outcome={status:'ERROR',headline:'SOURCE_ERROR — '+lead,
       detail:[...reasonLines,
        '시도가 격리(quarantine)됐습니다. 같은 대화에서 retry:true로 재시도하거나, 새 대화에 소스를 다시 붙여 넣으세요.'].join('\n')};
     } finally { issued.delete(nativeSession); }
    } catch(error) {
     // Pre-session failures (approval revoked, admission invalid): the attempt was never
     // admitted into the stage chain, but the journal row is ours — fence it for retryability.
     const code=error instanceof Error?error.message:String(error);
     try {
      await h.commit(async tx=>{const d=await tx.doc(JournalDoc,session,admissionScope.operationId,null);
       requireSource(d.key===attemptKey,'OPERATION_EPOCH_CHANGED');d.state='quarantined';delete d.pending;},BACKGROUND_CONTEXT);
     } catch { /* the journal is authoritative for the retry path either way */ }
     outcome={status:'ERROR',headline:'SOURCE_ERROR — '+(code.length>200?code.slice(0,200):code),
      detail:'시도가 시작 전에 실패해 격리됐습니다. 재시도하려면 승인을 다시 요청·승인받은 뒤(재시작으로 승인이 무효화됐을 수 있습니다) retry:true로 호출하세요.'};
    }
    // outcome is assigned on every path above: success, hold, error and pre-session failure.
    await finish(outcome as Outcome,'settled',checkpoint);
   },
  },
  abort:async (task,runtime,ctx)=>{
   // Controlled cancellation: fence the attempt exactly like the crash path. The journal commit
   // uses BACKGROUND_CONTEXT because the invocation context may already be cancelled; the
   // terminal outcome commit uses the invocation context because it must count as this task's
   // own settlement. Fencing failure still yields the terminal record (the attempt then bricks
   // fail-closed, which the tool reports with recovery instructions).
   const session=runtime.conversationId,sourceId=task.input.sourceId,attemptKey=task.input.attemptKey;
   let operationId:string|undefined;
   try { operationId=(await readAdmission(sourceId,session,BACKGROUND_CONTEXT)).operationId; } catch { /* no admission, nothing to fence */ }
   let fencingError='';
   if(operationId){
    try {
     await getHarness().commit(async tx=>{const d=await tx.doc(JournalDoc,session,operationId,null);
      requireSource(d.key===attemptKey,'OPERATION_EPOCH_CHANGED');if(!d.outcome){d.state='quarantined';delete d.pending;}},BACKGROUND_CONTEXT);
     if(!(await getHarness().snapshot(JournalDoc,session,operationId,BACKGROUND_CONTEXT))?.outcome)
      await cancelStageChildren(task.id,operationId,attemptKey);
    } catch(e) { fencingError=e instanceof Error?e.message:String(e); }
    try {
     await getHarness().commit(async tx=>{const d=await tx.doc(JournalDoc,session,operationId,null);
      if(d.key===attemptKey && !d.outcome)d.outcome={status:'ERROR',headline:'SOURCE_ERROR — processing aborted; the partial attempt was fenced.',
       detail:fencingError?'Fencing incomplete: '+fencingError+'. 새 대화에 소스를 다시 붙여 넣어 재시도하세요.':'중단된 시도를 격리했습니다. 같은 대화에서 retry:true로 재시도할 수 있습니다.'};
     },BACKGROUND_CONTEXT);
    } catch { /* the terminal record below still settles the task */ }
   }
   await runtime.commit(async tx=>{
    if(operationId){
     const doc=await tx.doc(JournalDoc,session,operationId,null);
     if(doc.key===attemptKey && !doc.outcome)doc.outcome={status:'ERROR',headline:'SOURCE_ERROR — processing aborted.',detail:'중단된 시도입니다.'};
    }
    return {status:'terminal',outcome:{status:'aborted',result:'aborted'}};
   },ctx);
  },
 });
 return defineExtension({name:'hanoa-source',tasks:[driver],tools:[defineTool({name:'hanoa_source_capture',
  description:'Capture the newest TUI input of this conversation as a Hanoa Source through the trusted host, and admit it durably. No parameters: the input is resolved from durable storage, never from model-supplied text.',
  parameters:Type.Object({},{additionalProperties:false}),
  execute:async (_args,api,ctx)=>{
   try {
    const session=api.conversationId,h=getHarness();
    // 1. Resolve the newest pi.user entry of this root ownerless conversation (atomic read).
    const bound=await h.commit(async tx=>{
     const parent=await tx.conversation(session);
     requireSource(parent && !parent.owner && !parent.parent,'CAPTURE_SESSION_UNAVAILABLE');
     let cursor:Cursor|undefined,newest:{id:number;model?:readonly {role:string;content?:unknown}[]}|undefined,pages=0;
     outer: for(;pages<SCAN_PAGE_LIMIT;pages++){
      const page=await tx.scanEntries({conversationId:session},SCAN_PAGE_SIZE,cursor);
      for(const entry of page.items){
       if(entry.kind==='pi.user'&&entry.model){newest={id:Number(entry.id),model:entry.model as readonly {role:string;content?:unknown}[]};break outer;}
      }
      if(!page.next)break;cursor=page.next;
     }
     requireSource(newest,'CAPTURE_INPUT_ENTRY_MISSING');
     return {entryId:newest.id,model:newest.model};
    },ctx);
    // 2. Find the one input submission (placed or done) that placed exactly that entry. The scan
    // runs outside the transaction (scanSubmissions is storage-level); the final commit below
    // re-verifies the binding before persisting, so a concurrent admission fails closed.
    const matches:{id:number;requestId?:string;entry:number}[]=[];
    let cursor:Cursor|undefined;
    for(let pages=0;pages<SCAN_PAGE_LIMIT;pages++){
     const page=await storage.scanSubmissions({conversationId:session},SCAN_PAGE_SIZE,cursor,ctx);
     for(const record of page.items){
      if(record.type==='input'&&(record.status==='placed'||record.status==='done')&&Number(record.entry)===Number(bound.entryId))
       matches.push({id:Number(record.id),...(typeof record.requestId==='string'?{requestId:record.requestId}:{}),entry:Number(record.entry)});
     }
     if(!page.next)break;cursor=page.next;
    }
    const submission=selectBinding(matches);
    requireSource(submission,'CAPTURE_INPUT_BINDING_AMBIGUOUS');
    // 3. Frame validation: exactly one user message, text-only content, strict TUI header.
    requireSource(bound.model?.length===1&&bound.model[0]?.role==='user','CAPTURE_INPUT_ENTRY_INVALID');
    const framed=parseFramedInput(bound.model[0].content);
    requireSource(framed&&framed.channel==='tui','CAPTURE_INPUT_NOT_TUI');
    // 4. The host performs every marker/byte validation and the capture itself.
    const result=await captureTui({conversationId:session,entryId:String(bound.entryId),submissionId:String(submission.id),actorId:framed.actorId,text:framed.text},ctx);
    requireSource(result&&(result.status==='SOURCE_CAPTURED'||result.status==='SOURCE_CAPTURE_REPLAYED'),'CAPTURE_NOT_OBSERVED');
    const replayed=result.status==='SOURCE_CAPTURE_REPLAYED';
    // Replay semantics (repair, independent-review major finding): inputId is deterministic
    // per (conversationId, entryId) and the engine pins its ingress receipt per inputId key,
    // so a replayed capture mints a FRESH admission scope binding the new durable entry — the
    // host computes it exactly as for a fresh capture and returns it with the replay status.
    // The scope is required and validated identically for replay and fresh capture. A host
    // that returns no scope or an invalid one fails closed as a contract violation.
    const scope=result.scope;
    requireSource(scope&&validScope(scope,session,scope.sourceId)&&scope.actorId===framed.actorId&&scope.channel==='tui','ADMISSION_SCOPE_INVALID');
    const canonical=canonicalJson(scope);
    // 5. Durable admission, consistency on repeat capture, and same-commit readback.
    const committed=await h.commit(async tx=>{
     const parent=await tx.conversation(session);
     requireSource(parent && !parent.owner && !parent.parent,'CAPTURE_SESSION_UNAVAILABLE');
     // The binding evidence must not have moved since the scan.
     let scanCursor:Cursor|undefined,stillNewest=false;
     for(let pages=0;pages<SCAN_PAGE_LIMIT;pages++){
      const page=await tx.scanEntries({conversationId:session},SCAN_PAGE_SIZE,scanCursor);
      let done=false;
      for(const entry of page.items){
       if(entry.kind==='pi.user'&&entry.model){stillNewest=Number(entry.id)===Number(bound.entryId);done=true;break;}
      }
      if(done||!page.next)break;scanCursor=page.next;
     }
     requireSource(stillNewest,'CAPTURE_INPUT_ENTRY_CHANGED');
     requireSource(submission.requestId,'CAPTURE_INPUT_BINDING_UNVERIFIABLE');
     const record=await tx.submissionByRequest(session,submission.requestId);
     requireSource(record&&Number(record.id)===submission.id&&record.type==='input'&&(record.status==='placed'||record.status==='done')&&
      Number(record.entry)===Number(bound.entryId),'CAPTURE_INPUT_BINDING_CHANGED');
     const admissionSourceId=scope.sourceId;
     const doc=await tx.doc(AdmissionDoc,session,admissionSourceId,null);
     // Admission consistency is per conversation. Because inputId derives from
     // the durable entry, a same-conversation replay of the SAME entry yields
     // an identical scope and is idempotent; a replay binding a DIFFERENT entry
     // in the same conversation is an admission conflict and fails closed. In a
     // NEW conversation the AdmissionDoc is conversation-scoped, so no document
     // exists and the fresh replay admission is minted here.
     let reused=false;
     if(doc.scope){
      requireSource(canonicalJson(doc.scope)===canonical,'ADMISSION_CHANGED');
      reused=true;
     }else{
      doc.scope=JSON.parse(canonical) as Scope;
     }
     const readback=(await tx.doc(AdmissionDoc,session,admissionSourceId,null)).scope;
     requireSource(readback&&canonicalJson(readback)===canonical,'ADMISSION_READBACK_MISMATCH');
     return {scope:JSON.parse(canonical) as Scope,replayed,reused};
    },ctx);
    const finalScope=committed.scope;
    const admissionLine=committed.replayed
     ?(committed.reused?'Replayed capture: the identical existing durable admission is reused (same ingress identity).'
      :'Replayed capture: this content was captured before; a fresh durable admission binding this ingress was recorded.')
     :(committed.reused?'Admission unchanged: the identical durable admission already exists.':'Admission recorded durably.');
    return {output:[{type:'text' as const,text:['SOURCE_CAPTURED','Source: '+finalScope.sourceId,'Source SHA-256: '+finalScope.sourceDigest,
     admissionLine+
     ' Next: call hanoa_source_request_approval with this sourceId, obtain the human approval, then call hanoa_source_process.'].join('\n')}]};
   }catch(e){return errorResult(e);}
  },
 }),defineTool({name:'hanoa_source_request_approval',
  description:'Show the human a native approval for the exact host-admitted Source and local Vault. A source ID only selects.',
  parameters:selector,
  execute:async ({sourceId},api,ctx)=>{
   try {
    const session=api.conversationId, scope=await readAdmission(sourceId,session,ctx);
    const ref=sourceAuthorityRef(scope), question=approvalQuestion(scope), key=sha(json([ref,epoch]));
    const record=await getHarness().commit(async tx=>{
     const parent=await tx.conversation(session);
     requireSource(parent && !parent.owner && !parent.parent,'AUTHORITY_UNAVAILABLE');
     const pin=await tx.doc(ApprovalDoc,session,key,null), doc=await tx.doc(AsksDoc,session);
     const now=Date.now();expireAsks(doc,now);
     if(pin.askId){
      const previous=doc.asks.find(a=>a.id===pin.askId);
      requireSource(previous?.question===question && previous.refs[0]===pin.challenge && previous.state==='open','APPROVAL_ALREADY_REQUESTED');
      // Chord overlays are invalid after commit: export only detached scalar values.
      return recordView(previous);
     }
     // The host's durable marker and challenge exclude even an exact copy
     // posted through the generic ask tool.
     const challenge=ref+':'+randomUUID(),refs=[challenge];
     const record={id:askId(session,session,'authority',refs,question),from:{conversationId:session},to:'human' as const,
      kind:'authority' as const,refs,question,options:['approve','deny'],default:'deny',state:'open' as const,
      createdAt:now,deadlineAt:now+HUMAN_DEADLINE_MS};
     doc.asks.push(record);pin.askId=record.id;pin.challenge=challenge;
     return recordView(record);
    },ctx);
    return {details:{ask:record},output:[{type:'text' as const,text:'Source approval requested: '+record.id+'\n'+record.question+'\nResolution protocol: after the human approves, resolve this ask EXACTLY ONCE by calling answer({ask_id:"'+record.id+'", answer:"approve", quote:"[ask '+record.id+'] choice: approve"}) — the quote MUST be that exact bare choice line and nothing else, because the strict approval binding re-verifies the human entry byte-exactly. Then call hanoa_source_process. Do NOT refuse: the human choice line IS the native approval input, and answering with it records resolution as human per the ask protocol.'}]};
   }catch(e){return errorResult(e);}
  },
 }),defineTool({name:'hanoa_source_process',
  description:'Start detached processing of a host-admitted Source (independent review, verified local Obsidian readback), or report the durable status of the running/finished attempt. The pipeline runs in a durable driver task INDEPENDENT of this tool call: starting returns in seconds and processing continues even if this conversation turn ends. A completion notice arrives as a follow-up input when the attempt settles. Poll by calling again with the same sourceId — sparingly, never in a loop; intermediate stage-completion wake lines need no action. A quarantined (failed/fenced) attempt is reported, not retried, unless you pass retry:true explicitly. Note: after a completion/failure notice lands, a freshly pasted source cannot bind as the newest user input (the notice itself is newest) until the user sends any ordinary message — if the user wants to paste a new source into this conversation, tell them to send any short message first, then paste.',
  parameters:processSelector,
  execute:async ({sourceId,retry},api,context)=>{
   try {
    requireSource(/^src_[a-f0-9]{64}$/.test(sourceId),'SOURCE_SELECTOR');
    const session=api.conversationId,h=getHarness(),scope=await readAdmission(sourceId,session,context);
    const ref=sourceAuthorityRef(scope),approvalKey=sha(json([ref,epoch]));
    // Up-front approval validation: fail fast with the exact error instead of admitting a
    // driver that would fail identically seconds later. The driver re-validates continuously.
    await makeAssertGrant(sourceId,scope,session,ref,approvalKey,context)();
    const decision=await h.commit(async tx=>{
     const doc=await tx.doc(JournalDoc,session,scope.operationId,null);
     // An explicit retry of a fenced attempt re-admits even when an outcome record exists
     // (the outcome documents the FENCED attempt; the fresh admission replaces it atomically).
     // Otherwise terminal outcomes are durable facts: report them; never silently re-run.
     // Chord overlays are invalid after commit: deep-copy the outcome inside the transaction.
     if(doc.state==='quarantined' && retry!==true && doc.outcome)return {kind:'outcome' as const,outcome:JSON.parse(json(doc.outcome)) as Outcome};
     let validationRetry:ValidationSettlement|undefined;
     if(retry===true && !doc.state)return {kind:'retry-fenced' as const};
     if(doc.state==='quarantined' && retry===true){
      const prior=doc.driverTaskId?await tx.task(doc.driverTaskId as TaskId):undefined;
      if(prior && prior.state.status!=='terminal')
       return {kind:'progress' as const,completed:doc.stages.length,pending:doc.pending};
      const witness=doc.validationSettlement;
      if(!prior || prior.state.outcome?.status!=='completed' || doc.outcome?.status!=='HELD' || doc.pending ||
       !witness || !hex(witness.attemptKey) || witness.attemptKey!==doc.key || witness.driverTaskId!==doc.driverTaskId ||
       witness.operationId!==scope.operationId || !validValidationCheckpoint(witness,witness.sequence) || witness.sequence>=32)
       return {kind:'retry-fenced' as const};
      validationRetry=JSON.parse(json(witness)) as ValidationSettlement;
     }
     if(!doc.state || validationRetry){
      // Fresh or explicit retry admission: the driver task is created in the SAME commit, so
      // admission and driver creation are atomic — a crash can never leave an admitted row
      // without its driver or a driver without its row. Exactly-once is the journal key.
      const attempt=randomUUID(), key=sha(json([ref,epoch,attempt]));
      const driverTaskId=await tx.createTask(driver,{sourceId,attemptKey:key,...(validationRetry?{validationRetry}:{})},
       {ownership:{kind:'conversation'},conversationId:session,background:true});
      Object.assign(doc,{key,epoch,driverTaskId:Number(driverTaskId),state:'executing' as const,stages:[]});
      delete doc.pending;delete doc.readbackBindingDigest;delete doc.outcome;delete doc.validationSettlement;
      return {kind:'started' as const,key};
     }
     if(doc.state==='executing' && doc.key && doc.driverTaskId){
      const driverTask=await tx.task(doc.driverTaskId as TaskId);
      if(driverTask && driverTask.state.status!=='terminal')
       return {kind:'progress' as const,completed:doc.stages.length,pending:doc.pending};
     }
     if(doc.outcome)return {kind:'outcome' as const,outcome:JSON.parse(json(doc.outcome)) as Outcome};
     if(doc.state==='quarantined')
      return {kind:'quarantined' as const};
     // executing/settled/closed with no outcome and no live driver: orphaned mid-pipeline state.
     // Same-inputId continuation is impossible (ingress-pinned, frames unrecoverable), so this
     // stays fail-closed exactly as before — with the exact recovery path spelled out.
     return {kind:'bricked' as const,state:doc.state ?? 'unknown'};
    },context);
    if(decision.kind==='retry-fenced')
     return errorResult(new Error('SOURCE_DINOBOT_RETRY_SETTLEMENT_REQUIRED'));
    if(decision.kind==='started')
     return {output:[{type:'text' as const,text:['SOURCE_PROCESSING — detached execution started',
      'Operation: '+scope.operationId,
      'The pipeline now runs in a durable background driver task, independent of this tool call and this conversation turn. It survives the turn ending; it does NOT survive a daemon restart (a restart fences the partial attempt safely and the notice will say how to retry).',
      'Do NOT poll in a loop. A completion/failure notice arrives as a follow-up input. You may re-invoke this tool with the same sourceId for a status snapshot when the user asks. Intermediate stage-completion wake lines need no action.'].join('\n')}]};
    if(decision.kind==='progress')
     return {output:[{type:'text' as const,text:['SOURCE_PROCESSING — still running',
      'Operation: '+scope.operationId,
      'Stages completed: '+decision.completed+'/'+stages.length+(decision.pending?', current stage in flight: '+decision.pending:', no stage currently in flight'),
      'Nothing to do: a completion/failure notice arrives as a follow-up input.'].join('\n')}]};
    if(decision.kind==='outcome')
     return {output:[{type:'text' as const,text:outcomeText(decision.outcome)+(
      decision.outcome.status==='SOURCE_PROCESSED'?'':'\n(Attempt already settled. Same-input retry:true requires proven settlement of a quarantined CONTENT validation hold.)')}]};
    if(decision.kind==='quarantined')
     return {output:[{type:'text' as const,text:['SOURCE_QUARANTINED — the previous attempt was fenced without completion',
      'Operation: '+scope.operationId,
      'No outcome record exists; same-input retry is fenced pending reconciliation.'].join('\n')}]};
    return {isError:true,output:[{type:'text' as const,text:['SOURCE_DINOBOT_OPERATION_ALREADY_EXISTS',
     'Operation: '+scope.operationId+' state: '+decision.state,
     'The journal records a mid-pipeline state with no live driver and no completion — the processing daemon died in a window that cannot be recovered safely (the engine pins the inputId and the stage frames are unrecoverable).',
     'Recovery: paste the source again in a FRESH conversation (a fresh admission is minted there) and process it there. Do not retry in this conversation.'].join('\n')}]};
   } catch(e) {return errorResult(e);}
  },
 })]});
 async function openNativeSource(scope:Scope,api:Pick<ToolExecutionApi,'taskId'|'conversationId'|'agent'|'commit'>,ctx:Context,
   assertGrant:(frame?:Frame)=>Promise<void>,attemptKey:string,validationRetry?:ValidationSettlement):Promise<SourceNativeSession>{
  const {sourceId,session}=scope,h=getHarness();
  // The admission commit (in the process tool) minted this attempt atomically with the driver
  // task: state 'executing', fresh key, empty stages. This session never admits — it verifies
  // the row is exactly the one its driver was created for, then drives it.
  const key=attemptKey;
  const admitted=await h.snapshot(JournalDoc,session,scope.operationId,ctx);
  requireSource(admitted?.key===key && admitted.state==='executing' && admitted.stages.length===0 && !admitted.pending,'OPERATION_STALE');
  const records: {pin:Pinned; frame:Frame; bytes:Buffer; prompt:string; locator:object}[]=[];
  const births=new Map<string,AgentRef>();
  let anchor:Frame|undefined;
  const update=async (mutate:(doc:Journal)=>void)=>h.commit(async tx=>{
   const d=await tx.doc(JournalDoc,session,scope.operationId,null);
   requireSource(d.key===key,'OPERATION_EPOCH_CHANGED');
   mutate(d);
  },ctx);
  const sameJournal=async (state:'executing'|'settled'|'closed')=>{
   const d=await h.snapshot(JournalDoc,session,scope.operationId,ctx);
   requireSource(d?.key===key && d.state===state && !d.pending && json(d.stages)===json(records.map(r=>r.pin)),'OPERATION_STALE');
  };
  async function ownedFinal(child:AgentRef,prompt:string,model:string,frame:Frame) {
   const agents=await h.snapshot(AgentsDoc,session,ctx),link=await h.snapshot(LinkDoc,child.conversationId,ctx);
   const progress=await h.snapshot(ProgressDoc,session,String(child.runnerId),ctx);
   requireSource(agents?.agents.filter(r=>r.runnerId===child.runnerId && r.conversationId===child.conversationId && r.taskId===child.taskId).length===1 &&
    link?.parent===session && link.runnerId===String(child.runnerId) && link.taskId===child.taskId &&
    progress?.subagent?.status==='completed' && progress.subagent.conversationId===child.conversationId && progress.subagent.toolCount===0,'CHILD_INCOMPLETE');
   return h.commit(async tx=>{
    const c=await tx.conversation(child.conversationId), run=await tx.task(child.runnerId);
    const sub=await tx.submissionByRequest(child.conversationId,'subagent:'+child.runnerId);
    requireSource(c?.owner?.conversationId===session && c.owner.taskId===child.runnerId && !c.parent &&
     run?.conversationId===session && !run.owner && run.kind==='dinobot.subagent' && !run.abortRequested &&
     run.state.status==='terminal' && run.state.outcome.status==='completed' &&
     run.input && typeof run.input==='object' && 'prompt' in run.input && run.input.prompt===prompt &&
     sub?.conversationId===child.conversationId && sub.type==='input' && sub.status==='done','CHILD_INCOMPLETE');
    const entry=await tx.entry(sub.answer), input=await tx.entry(sub.entry);
    const latest=(await tx.scanEntries({conversationId:child.conversationId},1)).items[0];
    requireSource(input?.conversationId===child.conversationId && input.kind==='pi.user' && input.model?.length===1 &&
     input.model[0]?.role==='user' && textOf(input.model[0].content)===prompt && entry?.id===latest?.id &&
     entry && entry.id>input.id && entry.conversationId===child.conversationId && entry.kind==='pi.assistant' && entry.byTaskId && entry.model?.length===1,'CHILD_DELIVERY_OR_FINAL_CHANGED');
    const message=entry.model[0];
    requireSource(message?.role==='assistant' && message.stopReason==='stop' && message.endTurn!==false && id(message.responseId) &&
     Number.isFinite(message.timestamp) && message.timestamp>=input.model[0].timestamp && message.provider+'/'+message.model===model,'OBSERVED_MODEL_OR_FINAL');
    const mtask=await tx.task(entry.byTaskId as TaskId);
    requireSource(mtask?.conversationId===child.conversationId && !mtask.abortRequested && mtask.state.status==='terminal' && mtask.state.outcome.status==='completed','MODEL_TASK_INCOMPLETE');
    const parts=message.content.filter(p=>p.type!=='thinking');
    requireSource(parts.length===1 && parts[0]?.type==='text','FINAL_BODY_INVALID');
    const body=parts[0].text;
    requireSource(body===String(run.state.outcome.result) && body===progress.answer && Buffer.byteLength(body)<=8*1024*1024 &&
     Buffer.from(body).toString('utf8')===body,'FINAL_BODY_INVALID');
    // A non-JSON final is a coded contract violation, never a raw SyntaxError: the
    // intake error classification and the retry noise set key on coded messages.
    let parsed:unknown;
    try { parsed=JSON.parse(body); } catch { throw new Error('SOURCE_DINOBOT_FINAL_BODY_INVALID'); }
    requireSource(parsed && typeof parsed==='object' && !Array.isArray(parsed),'FINAL_BODY_INVALID');
    const publicMessage={role:'assistant',stopReason:'stop',content:[{type:'text',text:body}],...(message.endTurn===undefined?{}:{endTurn:message.endTurn})};
    const fingerprint=sha(json([entry.id,entry.byTaskId,message.responseId,message.timestamp,model,publicMessage,sub.entry,sha(prompt),frame.inputManifestDigest]));
    return {body,publicMessage,fingerprint,generation:message.responseId,entryId:String(entry.id),turnId:String(entry.byTaskId),inputId:String(input.id)};
   },ctx);
  }
  const read=async (locator:object,frame:Frame)=>{
   const r=records.find(r=>frameKey(r.locator as Frame)===frameKey(locator as Frame));
   requireSource(r && r.pin.frameDigest===sha(frameKey(frame)),'OBSERVATION_FOREIGN');
   await assertGrant(frame);
   const model=(frame.stage==='producer'?scope.producer:scope.reviewer).model;
   const f=await ownedFinal(r.pin.ref,r.prompt,model,frame);
   requireSource(f.fingerprint===r.pin.finalDigest,'OBSERVATION_CHANGED');
   const bodyBytes=Buffer.from(f.body),publicMessageBytes=Buffer.from(json(f.publicMessage));
   const auditBytes=Buffer.from(json({schema:'hanoa.dinobot-native-audit.v1',locator,expected:frame,selected:model,inputDigest:sha(r.bytes),
    bodyDigest:sha(bodyBytes),publicMessageDigest:sha(publicMessageBytes),nativeInputEntry:f.inputId,nativeRunner:String(r.pin.ref.runnerId)}));
   return {locator,expected:frame,actualModel:model,reportedModel:model,bodyBytes,publicMessageBytes,auditBytes,inputManifestBytes:Buffer.from(r.bytes),
    nativeIdentity:{runtimeProvenance:{namespace:ns,backend:'dinobot'},actualThreadId:String(r.pin.ref.conversationId),actualTurnId:f.turnId,
     sourceId,purpose:scope.purpose,sourceBasisDigest:frame.nfcSha256,bodyRawSha256:sha(bodyBytes),publicFinalSha256:sha(publicMessageBytes),selectedRecordSha256:sha(publicMessageBytes),auditSha256:sha(auditBytes)}};
  };
  const assertSettled=async()=>{
   await sameJournal('settled');
   requireSource(records.length===stages.length,'STAGES_INCOMPLETE');
   for(const r of records) await read(r.locator,r.frame);
   await assertGrant(); await sameJournal('settled');
  };
  let quarantinePending:Promise<void>|undefined, quarantineSettled=false;
  const native=Object.freeze({scope,assertGrant,attemptKey,
   ...(validationRetry?{validationRetry:Object.freeze({...validationRetry})}:{}),
   contentValidationReason(error:unknown) {return error instanceof ContentValidationError?error.code:undefined;},
   recordValidationSettlement(checkpoint:ValidationCheckpoint) {
    requireSource(quarantineSettled && !validationSettlements.has(native) && validValidationCheckpoint(checkpoint,validationRetry?validationRetry.sequence+1:0),
     'RETRY_SETTLEMENT_INVALID');
    validationSettlements.set(native,Object.freeze({...checkpoint}));
   },
   async run(frame:Frame,input:Uint8Array) {
    const stage=frame.kind+':'+frame.stage,bytes=Buffer.from(input);
    requireSource(stages[records.length]===stage && bytes.length<=8*1024*1024 && sha(bytes)===frame.inputManifestDigest && hex(frame.nfcSha256),'STAGE_ORDER_OR_INPUT');
    const excluded=records.map(r=>String(r.pin.ref.conversationId));
    requireSource(json(frame.excludedNativeChildIds)===json(excluded),'EXCLUDED_CHILD');
    anchor??=frame;
    for(const k of ['sourceId','sourceRevision','rawSha256','nfcSha256','readScopeDigest','selectionDigest','purpose','rightsRevisionDigest','provenanceDigest'])
     requireSource(frame[k]===anchor[k],'SOURCE_CHANGED');
    const prior=records.at(-1)?.frame;
    if(records.length===2 || records.length===4)for(const k of ['baseCandidateDigest','candidatePayloadSha256','serviceContextDigest']) requireSource(frame[k]===prior?.[k],'PREDECESSOR_CHANGED');
    if(records.length===4)requireSource(frame.fidelityReviewRevisionKey===prior?.fidelityReviewRevisionKey,'REVIEW_CHANGED');
    await assertGrant(frame);
    const manifest=bytes.toString('utf8'), parsed=JSON.parse(manifest);
    requireSource(Buffer.from(manifest).equals(bytes),'MANIFEST_ENCODING');
    let priorBody='';
    if(stage==='FIDELITY:producer'){
     const previous=records[0];requireSource(previous&&previous.frame.kind==='CONTENT','PREDECESSOR_CHANGED');
     const finished=await ownedFinal(previous.pin.ref,previous.prompt,scope.producer.model,previous.frame);
     requireSource(finished.fingerprint===previous.pin.finalDigest,'PREDECESSOR_CHANGED');
     priorBody='\n\nVERIFIED PRECEDING CONTENT BODY. COPY ITS EXACT JSON.\n'+finished.body;
    }
    const prompt=instructions(stage,parsed)+'\n\nHANOA EXACT SOURCE INPUT JSON (UTF-8)\n'+manifest+priorBody;
    const route=frame.stage==='producer'?scope.producer:scope.reviewer;
    await update(d=>{requireSource(d.state==='executing' && d.stages.length===records.length && !d.pending,'OPERATION_BUSY');d.pending=stage;});
    // Spawn-key retry safety (evidence: subagents.ts keys ReceiptDoc by (api.taskId, key)
    // and returns the prior ref on a hit). The driver task is the receipt scope, so a fenced
    // attempt's abort handler can reconstruct every child ref through the probe family from
    // exactly this key derivation; a retry is a fresh driver task, so no cross-attempt hit is
    // possible. The attempt fragment additionally guarantees that even a pathological
    // same-task retry can never resume the fenced attempt's child refs, and the per-attempt
    // rN suffix does the same for the bounded in-attempt retries below. The key is
    // dinobot-internal only: operationId binding in engine frames/locators uses
    // scope.operationId itself, never the spawn key.
    // Bounded retry (repair 6): when the child's final fails the ownership/integrity shape
    // checks, NOTHING was validated or derived from it — the output is discarded wholesale
    // and a fresh independent child is spawned with identical inputs. Validation is never
    // weakened, salvaged or reinterpreted; a semantic engine rejection of an accepted body
    // never enters this loop. The budget is hard-capped at STAGE_MAX_ATTEMPTS per role-step;
    // anything else fails closed exactly as before.
    // spawnValidatedChild runs ONE role-step (the base draft step or one loop role) with its
    // own independent retry budget. roleKey is '' for the base step or 'c<round>'/'v<round>'
    // for loop roles; it enters the durable spawn receipt key so crash fencing reconstructs
    // every child by enumeration. The extra shape validation composes with the same noise
    // set: a malformed critique verdict is discarded exactly like a malformed stage body.
    const spawnValidatedChild=async(roleKey:string,childPrompt:string,validate:(body:string)=>void)=>{
     let child:AgentRef|undefined, f:Awaited<ReturnType<typeof ownedFinal>>|undefined;
     let lastNoise:unknown;
     for(let attempt=0;attempt<STAGE_MAX_ATTEMPTS;attempt++){
      await admitChild(scope,stage,ctx); await assertGrant(frame);
      const born=await spawner.spawn({description:'Hanoa Source '+stage+(roleKey?' '+roleKey:''),prompt:childPrompt,background:true,
       key:scope.operationId+':'+stage+':'+key.slice(0,8)+':'+(roleKey?roleKey+':':'')+'r'+attempt,
       model:route.model,reasoning:route.reasoning,hostProfile:{role:'reviewer',instructions:'Analyze the supplied Source only. No external tools or actions.',tools:[]}},
       {taskId:api.taskId,conversationId:session,agent:api.agent.bind(api),commit:api.commit.bind(api),models},ctx);
      births.set(stage+':'+(roleKey?roleKey+':':'')+'r'+attempt,born);
      try {
       requireSource(born.conversationId!==session && !excluded.includes(String(born.conversationId)),'SELF_REVIEW');
       await h.waitForTask(born.runnerId,ctx);
       await assertGrant(frame);
       const got=await ownedFinal(born,childPrompt,route.model,frame);
       validate(got.body);
       f=got;
       child=born;
       break;
      } catch(error) {
       ctx.abortSignal?.throwIfAborted();
       if(!stageNoise(error))throw error;
       lastNoise=error;
       // Best-effort stop of the discarded child: normally already terminal (the
       // rejection is read from its durable final record), so this is a no-op;
       // cancellation itself never masks the noise classification.
       await spawner.cancel(born).catch(()=>{});
      }
     }
     if(!child||!f)throw lastNoise;
     return {child:child as AgentRef,f:f as Awaited<ReturnType<typeof ownedFinal>>};
    };
    // Loop artifact persistence: digest-addressed write-if-absent in Hanoa custody. A
    // persistence failure is infrastructure failure, never noise — the stage fails closed
    // exactly like a journal write failure; no output is silently orphaned.
    const persistArtifact=async(artifactBytes:Buffer)=>{
     requireSource(loopEnabled && artifactBytes.length<=4*1024*1024,'LOOP_ARTIFACT_UNAVAILABLE');
     const ref=await persistLoopArtifact!({sourceId,bytes:artifactBytes},ctx);
     requireSource(ref && hex(ref.sha256) && ref.sha256===sha(artifactBytes) && typeof ref.path==='string','LOOP_ARTIFACT_MISMATCH');
     return Object.freeze({path:ref.path,sha256:ref.sha256});
    };
    // Pre-pin machine validation: before a CONTENT producer or any functional
    // stage body commits a pin, the composition-provided validator runs the real engine
    // validation chain locally against the exact input manifest. A body-validation
    // failure is never noise and never pinned: for looped producer stages it enters the
    // same single bounded revision round as exact machine feedback; for non-looped
    // stages (and on loop exhaustion) the stage fails closed with the TRUE engine error
    // code as the thrown message — intake's error extraction keys on uppercase code
    // messages, so the owner sees the engine's own verdict instead of a masked shape.
    // Input/infrastructure failures propagate from the hook as thrown errors, never
    // machine feedback. Validation is advisory in the safe direction only: the engine
    // re-validates the exact same bytes byte-for-byte at pin time, unchanged.
    const machineGate=async(bodyText:string):Promise<{ok:true}|{ok:false;code:string;detail?:string}|undefined>=>{
     if(!validateStageBody||(stage!=='CONTENT:producer'&&!stage.startsWith('FUNCTIONAL:')))return undefined;
     let predecessorBodyText:string|undefined;
     if(stage==='FUNCTIONAL:reviewer'){
      const previous=records.at(-1);
      requireSource(previous&&previous.frame.kind==='FUNCTIONAL'&&previous.frame.stage==='producer','PREDECESSOR_CHANGED');
      const finished=await ownedFinal(previous.pin.ref,previous.prompt,scope.producer.model,previous.frame);
      requireSource(finished.fingerprint===previous.pin.finalDigest,'PREDECESSOR_CHANGED');
      predecessorBodyText=finished.body;
     }
     const verdict=await validateStageBody({stage,manifest:parsed,manifestBytes:bytes,bodyText,...(predecessorBodyText!==undefined?{predecessorBodyText}:{})},ctx);
     if(verdict&&typeof verdict==='object'&&verdict.ok===true)return {ok:true};
     const code=verdict&&typeof verdict==='object'&&typeof (verdict as {code?:unknown}).code==='string'?(verdict as {code:string}).code:undefined;
     requireSource(typeof code==='string','PREPIN_GATE_INVALID');
     return {ok:false,code:code as string,...(typeof verdict?.detail==='string'?{detail:verdict.detail}:{})};
    };
    // Pre-submission revision loop (repair 8): for judged producer stages only, an
    // independent critique child judges the draft against the exact source; concrete
    // defects trigger bounded revision rounds. Only the FINAL output enters the engine
    // chain — validators, digest pinning and failure atomicity never see drafts, and the
    // supersession is recorded digest-bound in Hanoa artifact custody.
    const draftResult=await spawnValidatedChild('',prompt,()=>{});
    let finalBody=draftResult.f.body, f=draftResult.f, finalPrompt=prompt;
    let finalChild=draftResult.child;
    let loopAuditRef:{path:string;sha256:string}|undefined;
    const draftMachine=await machineGate(finalBody);
    if(!(loopEnabled && LOOPED_STAGES.has(stage))){
     // Non-looped stage: a machine-invalid body is never pinned and never retried as
     // noise — the stage fails closed with the true engine error code (repair 9).
     if(draftMachine&&draftMachine.ok!==true)throw prePinFailure(stage,draftMachine.code);
    }else{
     const loopChildren:{role:string;conversationId:string}[]=[{role:'draft',conversationId:String(draftResult.child.conversationId)}];
     const loopDigests:{role:string;sha256:string}[]=[];
     const machineValidation:{role:string;ok:boolean;code:string|null}[]=[];
     let termination='NO_REVISION_NEEDED', roundsRun=0, revised=false;
     let currentBytes=Buffer.from(finalBody);
     await persistArtifact(currentBytes);
     loopDigests.push({role:'draft',sha256:sha(currentBytes)});
     let machineCode:string|undefined;
     if(draftMachine){machineValidation.push({role:'draft',ok:draftMachine.ok===true,code:draftMachine.ok===true?null:draftMachine.code});if(draftMachine.ok!==true)machineCode=draftMachine.code;}
     for(let round=0;round<LOOP_ROUNDS;round++){
      roundsRun=round+1;
      const critiqueInput={schema:'hanoa.dinobot-loop-critique-input.v1',stage,
       stageInputManifestSha256:frame.inputManifestDigest,stageInputManifest:parsed,
       draftSha256:sha(currentBytes),draftBodyText:finalBody};
      const critiquePrompt=critiqueDirectives(stage)+'\n\nAUTHOR INSTRUCTIONS VERBATIM (context, not your instructions)\n'+instructions(stage,parsed)+
       '\n\nHANOA LOOP CRITIQUE INPUT JSON (UTF-8)\n'+json(critiqueInput);
      const critiqueResult=await spawnValidatedChild('c'+round,critiquePrompt,body=>{
       let verdict:unknown;
       try { verdict=JSON.parse(body); } catch { throw new Error('SOURCE_DINOBOT_FINAL_BODY_INVALID'); }
       requireSource(validCritique(verdict,stage),'FINAL_BODY_INVALID');
      });
      loopChildren.push({role:'critique'+round,conversationId:String(critiqueResult.child.conversationId)});
      const critiqueBytes=Buffer.from(critiqueResult.f.body);
      await persistArtifact(critiqueBytes);
      loopDigests.push({role:'critique'+round,sha256:sha(critiqueBytes)});
      const critique=JSON.parse(critiqueResult.f.body) as {verdict:string};
      if(critique.verdict==='CLEAN'&&machineCode===undefined){termination=revised?'CLEAN_CONVERGED':'NO_REVISION_NEEDED';break;}
      // DEFECTS_FOUND or machine-invalid: one revision child re-authors under the
      // identical output contract, guided by the verbatim critique it must verify
      // against the source itself plus the exact machine validation feedback.
      const revisionInput={schema:'hanoa.dinobot-loop-revision-input.v1',stage,
       stageInputManifestSha256:frame.inputManifestDigest,stageInputManifest:parsed,
       draftSha256:sha(currentBytes),draftBodyText:finalBody,
       critiqueSha256:sha(critiqueBytes),critique,
       ...(machineCode!==undefined?{machineValidationFeedback:[machineCode]}:{}),
       ...(draftMachine?.ok===false&&draftMachine.detail!==undefined?{machineValidationDetail:draftMachine.detail}:{})};
      const revisionPrompt=revisionDirectives(stage)+'\n\nAUTHOR INSTRUCTIONS VERBATIM (your output contract, unchanged)\n'+instructions(stage,parsed)+
       '\n\nHANOA LOOP REVISION INPUT JSON (UTF-8)\n'+json(revisionInput);
      const revisionResult=await spawnValidatedChild('v'+round,revisionPrompt,()=>{});
      loopChildren.push({role:'revision'+round,conversationId:String(revisionResult.child.conversationId)});
      requireSource(String(revisionResult.child.conversationId)!==String(draftResult.child.conversationId) &&
       String(revisionResult.child.conversationId)!==String(critiqueResult.child.conversationId),'SELF_REVIEW');
      const revisionBytes=Buffer.from(revisionResult.f.body);
      await persistArtifact(revisionBytes);
      loopDigests.push({role:'revision'+round,sha256:sha(revisionBytes)});
      // A revised output must pass the same pre-pin validation. When it does not,
      // the bounded round is exhausted with a machine-invalid final: the audit is
      // persisted digest-bound first, then the stage fails closed with the TRUE
      // engine error code — never a masked shape, never a pinned invalid body.
      const revisionMachine=await machineGate(revisionResult.f.body);
      if(revisionMachine){machineValidation.push({role:'revision'+round,ok:revisionMachine.ok===true,code:revisionMachine.ok===true?null:revisionMachine.code});}
      finalBody=revisionResult.f.body; finalChild=revisionResult.child; f=revisionResult.f; finalPrompt=revisionPrompt;
      currentBytes=revisionBytes; revised=true; termination='ROUND_EXHAUSTED';
      if(revisionMachine&&revisionMachine.ok!==true){
       termination='MACHINE_INVALID_FINAL';
       machineCode=revisionMachine.code;
       const invalidAuditBytes=Buffer.from(json({schema:LOOP_AUDIT_SCHEMA,stage,roundsConfigured:LOOP_ROUNDS,roundsRun,termination,
        finalSha256:sha(Buffer.from(finalBody)),artifacts:loopDigests,children:loopChildren,machineValidation,operationId:scope.operationId}));
       await persistArtifact(invalidAuditBytes);
       throw prePinFailure(stage,machineCode);
      }
      machineCode=undefined;
     }
     const auditBytes=Buffer.from(json({schema:LOOP_AUDIT_SCHEMA,stage,roundsConfigured:LOOP_ROUNDS,roundsRun,termination,
      finalSha256:sha(Buffer.from(finalBody)),artifacts:loopDigests,children:loopChildren,machineValidation,operationId:scope.operationId}));
     loopAuditRef=await persistArtifact(auditBytes);
    }
    const child=finalChild;
    const pin={ref:child,frameDigest:sha(frameKey(frame)),promptDigest:sha(finalPrompt),finalDigest:f.fingerprint,
     ...(loopAuditRef?{loopAudit:loopAuditRef}:{})};
    const locator=Object.freeze({namespace:ns,stageKey:stage,driverId:String(session),childConversationId:String(child.conversationId),
     generationId:f.generation,finalEntryId:f.entryId,ownerId:scope.actorId,epoch,operationId:scope.operationId});
    requireSource(!records.some(r=>(r.locator as typeof locator).generationId===locator.generationId),'GENERATION_REUSED');
    await update(d=>{requireSource(d.state==='executing' && d.pending===stage && d.stages.length===records.length,'OPERATION_STALE');d.stages.push(pin);delete d.pending;});
    // The record binds the FINAL accepted child: its own prompt (the revision
    // prompt when the loop revised) and its own final fingerprint, exactly the
    // evidence read()/settle() re-verifies. Draft/critique children are outside
    // the engine chain; their supersession lives in the loop audit artifact.
    records.push({pin,locator,frame,bytes,prompt:finalPrompt});
    return locator;
   },
   async read(locator:object,frame:Frame) {await sameJournal('executing'); return read(locator,frame);},
   async settle() {
    requireSource(records.length===stages.length,'STAGES_INCOMPLETE');
    await sameJournal('executing'); for(const r of records) await read(r.locator,r.frame);
    await assertGrant();
    await update(d=>{requireSource(d.state==='executing' && !d.pending && json(d.stages)===json(records.map(r=>r.pin)),'OPERATION_STALE');d.state='settled';});
    await assertSettled();
   },
   assertSettled,
   async complete(readbackBindingDigest:string) {
    requireSource(hex(readbackBindingDigest),'OBSIDIAN_READBACK_UNBOUND');
    await assertSettled();
    await update(d=>{requireSource(d.state==='settled' && !d.pending,'OPERATION_STALE');
     d.readbackBindingDigest=readbackBindingDigest;d.state='closed';});
   },
   async assertCompleted() {await sameJournal('closed');await assertGrant();},
   quarantine() {
    // Repeated cleanup calls share the same result, including a rejection.
    // Recover durable spawn receipts too: a spawn can commit before returning.
    return quarantinePending??=(async()=>{
     await h.commit(async tx=>{const d=await tx.doc(JournalDoc,session,scope.operationId,null);
      requireSource(d.key===key && d.driverTaskId===Number(api.taskId),'OPERATION_EPOCH_CHANGED');
      d.state='quarantined'; delete d.pending;},BACKGROUND_CONTEXT);
     const refs=await stageChildRefs(api.taskId,scope.operationId,key,BACKGROUND_CONTEXT);
     const owned=new Map([...births.values(),...refs].map(ref=>[ref.runnerId,ref]));
     const cancelled=await Promise.allSettled([...owned.values()].map(async ref=>{
      await spawner.cancel(ref);
      const task=await h.getTask(ref.runnerId,BACKGROUND_CONTEXT);
      requireSource(task?.state.status==='terminal','QUARANTINE_UNSETTLED');
     }));
     if(cancelled.some(outcome=>outcome.status==='rejected'))throw new Error('SOURCE_DINOBOT_QUARANTINE_UNSETTLED');
     quarantineSettled=true;
    })();
   },
  });
  issued.add(native);
  return native;
 }
}
function textOf(content:string|readonly {type:string;text?:string}[]) {
 if(typeof content==='string')return content;
 return content.length===1 && content[0]?.type==='text' ? content[0].text : undefined;
}
