# Code review — startDaemon exit-75 contention fix

Reviewer: omo-native-code-reviewer (st_01a1daa8), native model observed: this session (Kimi K3 host; internal effort not observable).
Scope owned: final startDaemon hunk in `apps/desktop/src/daemon.ts` + new `apps/desktop/test/daemon-start.test.ts` in
`C:/Users/tkand/AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/dinobot-desktop/source`.

## Verified facts

- `apps/desktop/src/daemon.ts` SHA256 = a088327d…9e43 (matches brief). `daemon-start.test.ts` SHA256 = b2cdf8c8…50aece8 (matches).
- Preimage `recurrence-preimage/desktop-daemon.ts` SHA256 = 3a58f12e…1cb2 (matches). Byte-diff preimage→current is exactly
  4 lines in `startDaemon` (lines 282–288): the wait-loop condition, the success return, and the failure `timedOut` flag.
  The `SpawnedDaemon.exitCode?()` accessor and `spawnDaemonProcess` change are already in the preimage (foreign optional
  metadata, as declared) — not part of this hunk.
- Caller `apps/desktop/src/daemon-ensure.ts:322`: pinned `DINOBOT_API_PORT` env branch calls `startDaemon()`; previously
  any child exit (including lock-contention 75) produced `ok:false`, now contention keeps polling within the same 90 s
  deadline and a single spawn.
- Analogous handling `apps/desktop/src/features/setup-apply.ts:265–291`: same pattern — `child.exitCode?.() === 75` is
  treated as "Dinobot's daemon-lock CLI exit status (EX_TEMPFAIL)" belonging to the child, keeps waiting for the real
  winner. The new code is consistent with this established contract.

## Correctness analysis of the hunk (daemon.ts:282–288)

- Loop `(!child.exited() || child.exitCode?.() === 75)`: after a 75 exit the loop keeps polling `/healthz` until deadline;
  a non-75 exit ends the loop on the next condition check. Correct discrimination.
- Success `child.exited() ? { ok: true } : { ok: true, pid: child.pid }`: when our child already exited 75 and the
  existing owner now answers, no dead PID is reported. When our child is alive, its pid is reported as before. Correct.
- Failure `child.exited() && child.exitCode?.() !== 75 ? {} : { timedOut: true }`: ordinary startup failure (exit 1,
  spawn error → exitCode null via "error" event) keeps the old no-`timedOut` shape; a 75-contention that never becomes
  healthy within 90 s reports `timedOut`, which matches the "existing owner still starting/temporarily unresponsive"
  reading and setup-apply's bounded-wait semantics. Acceptable.
- Single spawn preserved: no respawn path added; deadline unchanged (START_TIMEOUT_MS, 90 s).
- Race note: if the child exits 75 between the last healthy() probe and loop re-entry, one extra 150 ms poll cycle is
  spent — benign. `exitCode` is set in the same `exit` event that sets `exited`, so the accessor cannot observe
  exited=true with a stale null code on the exit path.

## Test quality (daemon-start.test.ts)

- Exercises the real `startDaemon` in a real subprocess (`Bun.spawn` of a runner importing `../src/daemon.ts`) against a
  real `Bun.serve` loopback — not mocked internals. Parametrized over exitCode 75 and 1, so it discriminates contention
  from ordinary failure on the same fixture.
- For 75: the fake child writes its pid to a marker then exits; the server counts post-exit liveness probes
  (`process.kill(pid, 0)` → ESRCH) and only answers ok after ≥2 post-exit probes — proves the loop continued past the
  child's exit rather than racing the exit event. Exact `toEqual({ ok: true })` asserts no dead pid leaks into the result.
- For 1: asserts exact failure object including `error` and `logTail` ("synthetic child exit"), confirming ordinary
  failure shape and that logTail reads the spawned child's stderr via the log fd.
- Marker file length 1 asserts exactly one spawn (no respawn).
- Isolation: synthetic HOME/USERPROFILE/XDG_CONFIG_HOME/TEMP/TMP, temp-dir cwd, `DINOBOT_CONFIG`/`DINOBOT_BIN`/
  `DINOBOT_API_PORT` env overrides — no credentials, user profile, or real daemon touched. Fixtures cleaned in `finally`.
- Bounded: 8 s kill deadline + 10 s test timeout; child reaped and server stopped in `finally`. No fixed-sleep flakiness
  inside the test itself (the 150 ms poll lives in production code under test).

## Skill-perspective check

`remove-ai-slops` and `programming` skills are not available in this reviewer's tool set (only the `bun` skill is
registered); applied their documented criteria from the prompt instead. Result: no deletion-only/tautological/
constant-mirroring tests — the 75 constant is the real cross-binary contract, asserted against real behavior, not the
implementation's own constant. No needless production parsing/normalization added; the diff is 4 lines reusing the
existing accessor. No untyped escape hatches or new abstraction.

## Findings

- CRITICAL: none.
- HIGH: none.
- MEDIUM: none.
- LOW: `daemon.ts:288` — a 75-exited child that never yields a healthy owner reports `timedOut: true` on a dead child;
  semantically odd but consistent with the contention interpretation and setup-apply precedent; informational only.
- LOW: test polls `existsSync`/`readFileSync` per request — fine at this scale; noted for completeness.

## Verdict

codeQualityStatus: CLEAR
recommendation: APPROVE
blockers: none

Caveat carried from the brief, not a defect of this diff: this fixes the pinned-env ensureDaemon contention path;
intermittent whole-app death remains unproven/unclaimed.
