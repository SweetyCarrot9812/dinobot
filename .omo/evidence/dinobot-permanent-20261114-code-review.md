# Code review — dinobot shared-deadline false-timeout fix (2026-11-14)

Reviewer: omo-native-code-reviewer (observed model: swe-2-medium, PI_MODEL)
Scope: src/core/daemon-lifecycle.ts, test/daemon-lifecycle.test.ts, caller src/main.ts, .debug-journal.md, evidence dir.
Read-only review; no edits performed.

## Verification performed

- Preimage SHAs confirmed: `git show HEAD:src/core/daemon-lifecycle.ts` = 56ab5550…8525e and `git show HEAD:test/daemon-lifecycle.test.ts` = 9d66d820…f696 — match task-supplied preimages, so the two files were clean at HEAD.
- Current SHAs (886b70f0…, 9d4f5c90…) differ from preimages → the diff is this task's delta.
- Full git diff inspected: exactly 1 production hunk (deadline race arm) + 1 strengthened test + 1 new test. No other bytes.
- `bun test test/daemon-lifecycle.test.ts` → 12 pass, 0 fail, 46 expects (this session).
- main.ts lifecycle usage inspected (lifecycle.start/own/stop, shutdown signal handler) — consistent with the contract.

## Root cause and fix correctness

Old arm: `remaining > 0 ? timer : Promise.resolve(expired)`. When the shared
budget is exhausted by an earlier hanging resource, `Promise.resolve(expired)`
is already fulfilled and beats `settled` in `Promise.race` even when `settled`
resolves in the same microtask turn — so a synchronous lock release (or any
immediately-settling cleanup) was falsely reported as "exceeded shutdown
deadline". The reproduction in the journal matches this mechanism exactly.

New arm (daemon-lifecycle.ts:66-72): always a real `setTimeout(..., Math.max(0,
Math.ceil(remaining)))`. A fulfilled/microtask-settling `settled` now always
wins over a macrotask timer, so immediately settling cleanup reports its real
result (success or the actual thrown cause). Still-pending work is reported as
expired on the next timer turn — no fresh budget, shared deadline preserved.
`Math.max(0, …)` is required and correct: `setTimeout` clamps negatives anyway,
but the explicit clamp documents intent and keeps the delay honest.
`clearTimeout` after the race is a harmless no-op when the timer already fired.
Late rejections remain observed via the pre-attached `.then` handler on
`settled` — no unhandled-rejection path introduced. Reverse-order iteration,
single-use `stopping` memoization, and start-during-stop handling unchanged.

Error aggregation: the new test asserts exact ordering (hang expired first,
then plugin async failure, then lock sync failure) matching reverse
registration order — verified consistent with `toReversed()` iteration.

## Skill-perspective check

`remove-ai-slops` and `programming` skill files were not loadable as tools in
this session; applied their documented criteria from context instead.

- No deletion-only, tautological, or implementation-mirroring tests. The new
  test asserts external behavior (errors list, causes, timedOut, event order).
- No unnecessary production parsing/normalization; the production delta is one
  race arm, minimal for the stated goal. No needless abstraction.
- Tests are deterministic: no timing luck — expiry is driven by a real hang vs.
  0-delay timer ordering, not wall-clock races (the 20 ms budget + never-
  resolving promise guarantees expiry; async cleanup settles via microtasks).

## Findings

### CRITICAL
None.

### HIGH
None.

### MEDIUM
None.

### LOW
- test/daemon-lifecycle.test.ts:43,56-60 — assertions pin exact error message
  strings ("stop hang exceeded shutdown deadline; operation may still be
  running"). Consistent with the existing suite's style and the message is the
  user-visible behavior being fixed; brittle only if wording is later tweaked.
  No change required.
- daemon-lifecycle.ts:70 — a 0 ms timer is now allocated even when `settled`
  has already resolved (previously a fulfilled-promise short-circuit). Adds one
  macrotask to already-expired waits; negligible and required for correctness.

## Pending external evidence (not duplicated per instructions)

- Six-file lifecycle/SSE/sessions run (mon_XHAHDKHMTQRSFC2W) still pending at
  review time; the lifecycle file itself was run here and is green.
- Live daemon /healthz hang root cause unproven — correctly not claimed fixed.

## Verdict

codeQualityStatus: CLEAR
recommendation: APPROVE
blockers: none
