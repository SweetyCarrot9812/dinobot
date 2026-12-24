# Dinobot permanent patch apply evidence — 2026-11-14

## Runtime
- bun: C:/Users/tkand/AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/dinobot/runtime/bun-windows-x64-baseline/bun.exe v1.4.2 (744846f84)
- patch SHAs verified: 8ffb2a7b…a95a4e (restart), 6a4606df…12676a3bc1b (retro)

## Preimage hashes (backed up under preimage/)
- src/cli/restart.ts bb83f0c07e653daf1a2529b6dc52fc227c89e1d0b146d1725baffaad884e94fb (dirty before patch, preserved base)
- src/core/memory/retro.ts 322ef1dcd2d526b2193f9fc53374a29669a73efa9aa1434a3892b6691aa3b0c3
- test/restart.test.ts d95db3573391958ad4068b28aaf56496e296399c40dd0415cee65008158e31ee (dirty before patch)
- test/legacy-restart.test.ts 36f9f974f7b309932bc8f548d319e7746fb9711c79c0484d5e1076e1a0122e52
- test/memory-retro.test.ts ad4d58701b1026b3c1f8fc67540d7e6f9cc131e4c70f388b5034aca03a65fbd4

## Post hashes (post-hashes.txt)
- src/cli/restart.ts e31b648ea6740b07694d75c04b23ad43370891671ccbb659daa1f616df0e34e8
- src/core/memory/retro.ts e6c86bd48b1f168c39b3b4243b00a7153c3e0fa32c2c71a319bda9e3f2a12fe6
- test/restart.test.ts f4faf958af37bcb78162dd38fbf8aaca8d4eca5b4ff202aa1d0cce70ba905a59
- test/legacy-restart.test.ts 92e0fad423f8fd19a6bff636935c3fc032448ac31de381cebd09e3f86c1a871c
- test/memory-retro.test.ts 17eb57f20e420f0fa537aa491a1f4b420b5507c38b0e12a03fdd7dc8c13f453d

## Runs (same command, bundled bun test, 3 files)
- baseline before patch: author reported 55 pass / 2 skip / 0 fail, EXIT=0. The retained test-baseline.log contains only EXIT=0; the original test output was not recovered. The baseline count is NOT independently verified and is not used as acceptance evidence.
- tests-only patch on unpatched source (failing-before): 57 pass / 2 skip / 11 fail / 1 error, EXIT=1 (test-failing-before.log)
- after full patch: 68 pass / 2 skip / 0 fail, 250 expect calls, EXIT=0 (test-after.log)
- skips (unchanged pre/post): real isolated external legacy process restart controller/cli — environment-gated, pre-existing
- original tsc --noEmit: author reported EXIT=0, but typecheck.log is empty and does not independently establish an exit code. HEAD started a direct installed-compiler check to supply the missing execution evidence.

## Notes
- git apply applied cleanly; no manual adjustments needed
- foreign dirty changes elsewhere preserved; no commits
- no live daemon restart/probe performed; runtime verification pending

## HEAD operational acceptance - 2026-11-14

- The notes above describe the author's earlier source-only boundary. The following operations were subsequently performed by HEAD.
- Before recovery, PID 30396 owned the listening socket on TCP 18786. Both local health and daemon identity requests timed out after six seconds. Independent `curl.exe --noproxy '*' --max-time 6` returned exit 28, HTTP 000 and zero response bytes.
- Owner explicitly approved forced termination and restart in this conversation. HEAD rechecked the port owner, exact installed Bun executable and `source/src/main.ts serve` command before stopping only PID 30396. `Stop-Process -Id 30396 -Force` returned exit 0 and `STOPPED_DINOBOT_30396`.
- After author WRITE_END, HEAD independently matched all five current source/test SHA-256 values to the post hashes above.
- HEAD ran the existing installed `dinobot.cmd restart` command. Monitor `mon_NKGFWS7527NPZJNT` completed with exit 0 and `Daemon started (pid 17416, dinobot 0.8.3).` No second daemon or lock deletion was used.
- Separate GET observations at `2026-11-14T05:26:47.607Z`: `/healthz` HTTP 200, body `ok`; `/v1/daemon` HTTP 200, PID 17416, version 0.8.3, startedAt `2026-11-14T05:26:16.441Z`, expected installed manifest path, manifestSha256 `82e8fba97d4a966fd62b0b19388db319d5d5c37c3458038f665855fe78295ca8`.
- The recovered daemon reported one busy thread. HEAD performed no further restart or live synthetic memory mutation.
- Read-only Windows scheduled-task and startup-entry searches for Dinobot completed with exit 0 and no matching entries. This does not identify every possible external caller.

## Provenance and remaining acceptance

- Author admission was observed as `devin/swe-2-medium` through the named agent's configured route. This new request had no explicit SWE-2 pin; HEAD identified its dispatch mistake and requested a safe stop and release. The author had already completed the edits, then returned a second WRITE_END with no further tool calls and no running owned checks. This record does not claim that initial model selection complied with the no-pin default.
- Independent review was requested separately as `chatgpt-subscription/gpt-6.1-sol:medium`, task `st_01a1d886`. Its verdict and observed identity remain pending here.
- Recovery proves that the patched source can start and serve its health and identity API. The original unresponsive process's hang cause remains unproven; the two patches do not establish a fix for every historical SSE, shutdown or HTTP timeout warning.
- Existing Darwin-only external legacy process tests remain skipped on Windows. Future updater replacement of locally patched source, prolonged stability and recovery of previously rejected agreement text are not verified.

## Independent review - first disposition

- Native reviewer `st_01a1d886` completed with observed provider/model `chatgpt-subscription/gpt-6.1-sol`; medium reasoning was requested but not independently observed.
- Result: `recommendation: REJECT`, `VERDICT: NOT_VERIFIED`, product code defects found: none.
- Evidence findings: original baseline output missing; original typecheck exit not independently retained; the existing SSE/sessions review does not cover this restart/retro delta.
- The reviewer independently matched all five preimage/post hashes and confirmed the retained failing-before log (11 failures / 1 error) and final log (68 pass / 2 skip / 0 fail). It inspected lock-held launch suppression, manifest identity, bounded capacity repair, human agreement protection and revision/token fences.
- The unrelated SSE/sessions review is not used to accept this patch. This reviewer is the independent code reviewer for the current restart/retro delta; no earlier review is claimed.
- Follow-up uses the already verified failing-before and final behavior evidence, explicitly retracts an independently verified baseline count, and supplements only the missing typecheck execution receipt. No unchanged passing test suite or live restart is repeated.

## HEAD direct typecheck receipt

- Working directory: installed Dinobot `source` root.
- Executable: installed `runtime/bun-windows-x64-baseline/bun.exe`.
- Arguments: `./node_modules/typescript/bin/tsc --noEmit`. This uses the existing local compiler directly, without package installation or a package-manager download.
- An initial PowerShell command failed to parse because its dollar variables were expanded by the outer shell; the compiler did not run in that attempt. It is not a typecheck failure or a successful receipt.
- The corrected PowerShell command used the standard `-EncodedCommand` transport to preserve those variables. Monitor `mon_1AJGHK3NY1AKM6RK`, session `bash_3`, delivered `TYPECHECK_EXIT=0` and completed with exit code 0.
- HEAD retrieved the completed session output through `bash_output`:

```text
status: completed exit_code: 0
TYPECHECK_EXIT=0
```

- This receipt supersedes the missing original typecheck exit evidence. Product and test source bytes were not changed during evidence supplementation.

## Final independent disposition and handoff

The same independent reviewer, `st_01a1d886` run epoch 1, returned:

```text
VERDICT: PASS
FINDINGS: NONE
recommendation: APPROVE
```

- Acceptance covers the unchanged five-file delta against its exact backed-up preimages, the verified failing-before 11 failures / 1 error, final 68 pass / 2 Darwin-only skips / 0 fail, and the supplemented compiler exit 0.
- The reviewer read the programming, testing, junk-classes and remove-ai-slops criteria and applied them directly to this patch. It found no blocking issue in launch suppression, manifest identity checking, capacity repair, data protection or test quality.
- Neither the reviewer nor HEAD repeated passing tests or live daemon operations during this rejudgment. The unverified baseline count is excluded from acceptance.
- Final state: SOURCE_APPLIED / AFFECTED_CHECKS_PASSED / INDEPENDENT_REVIEW_PASSED / RUNTIME_STARTED_AND_HEALTHY_AT_OBSERVATION.
- This closes the bounded restart/retro repair and the authorized recovery. There is no pending author or reviewer work. No Git commit, updater change or global configuration change was performed.
- Residual limitations remain: original hang root cause, long-term stability and retention across future updater source replacement are unverified. The historical author-routing mistake remains recorded above.
- Companion proposal: NO_ENTRY.

## 후속 요청: 종료 시간 초과 거짓 오류 수정 — 2026-11-14

사용자는 첨부 Dinobot 로그의 영구 수정을 요청했고, 후속으로 서브에이전트는 SWE-2 계열을 우선 사용하도록 지정했다. 앞선 재시작/retro 수리의 승인 근거와 이력은 그대로 보존한다. 이번 수정은 아래 두 파일만 대상으로 한다.

- `src/core/daemon-lifecycle.ts`
- `test/daemon-lifecycle.test.ts`

### 확인한 원인과 수정

하나의 종료 작업이 공유 기한을 소진하면, 이후 작업의 `settled` 체인보다 이미 완료된 `Promise.resolve(expired)`가 먼저 선택됐다. 설치된 Bun에서 두 번 재현했으며 두 번 모두 실제 잠금 해제는 실행됐지만, 매번 정상 잠금 해제까지 시간 초과로 기록됐다.

```text
{"events":["released"],"errors":["stop hung plugin exceeded shutdown deadline; operation may still be running","stop daemon lock exceeded shutdown deadline; operation may still be running"],"timedOut":true}
```

수정은 만료 통지를 남은 시간에 대한 타이머로 통일하고, 남은 시간이 음수일 때 0으로 제한한다. 즉시 완료되거나 마이크로태스크에서 완료되는 정리는 실제 성공 또는 실제 실패 원인을 반환한다. 공유 종료 기한, 역순 정리, 단일 종료 실행과 늦은 거부의 관찰은 유지한다. 미완료 작업에는 새 전체 시간 예산을 부여하지 않는다.

기존 종료 기한 검사를 강화해 동기/비동기 정상 정리가 거짓 시간 초과로 기록되지 않도록 검사한다. 별도 검사는 기한 이후 발생한 동기/비동기 실패의 실제 원인이 보존되는지 확인한다.

### 바이트와 작성 경계

두 파일은 작업 시작 시 기존 diff가 없었다. 다른 dirty/staged 파일은 이 작업의 소유로 간주하지 않았으며 변경하지 않았다.

| 파일 | 수정 전 SHA-256 | 수정 후 SHA-256 |
| --- | --- | --- |
| `src/core/daemon-lifecycle.ts` | `56ab55509dfe5b61836c82485b22f1433fce9e26900266fe32bdac0f7438525e` | `886b70f036cb583745d1e4ebd5ffcbaf68e8dae0602555618634f343f1e06842` |
| `test/daemon-lifecycle.test.ts` | `9d66d82072b8fca270fb15fb0a89e4f63d7b54a9771e5cbad89000cf701cf696` | `9d4f5c90bdd68bbf312e9623d437beaf8af7f09e4da99453b75a186276b14504` |

제품 변경은 종료 관리자의 한 hunk이며, 새 도우미/설정/의존성은 없다. 순수 코드 줄 수는 각각 68/136이다. 현재 HEAD가 이 두 파일을 직접 수정했고 독립 검토는 별도 작업자가 수행했다.

### 실제 검사 결과

아래 실행은 모두 기존 `runtime/bun-windows-x64-baseline/bun.exe` v1.4.2를 사용했다. 원본 출력과 종료 코드는 네이티브 모니터 및 세션 출력으로 확인했다.

1. 수정 전 재현: `bun test ./test/daemon-lifecycle.test.ts --timeout 10000` — 10 pass, 2 fail, 44 expect calls, exit 1. 모니터 `mon_KTMNSXH4WZ1MDC43`, 세션 `bash_7`. 제품 코드를 수정하기 전에 새 기대 결과가 실제로 실패했다.
2. 수정 후 영향 검사: `bun test ./test/daemon-lifecycle.test.ts ./test/daemon-process.test.ts ./test/sse-server.test.ts ./test/sse-client.test.ts ./test/sse-large-snapshot.test.ts ./test/sessions-stream.test.ts --timeout 30000` — 46 pass, 3 skip, 0 fail, 226 expect calls, 40.31 s, exit 0. 모니터 `mon_XHAHDKHMTQRSFC2W`, 세션 `bash_8`.
3. 건너뛴 3개는 기존 Windows 조건부 POSIX 프로세스 검사다. 이 실행을 Windows 운영 프로세스 종료의 실사용 증거로 확대하지 않는다.
4. 타입 검사: `bun ./node_modules/typescript/bin/tsc --noEmit` — `TYPECHECK_EXIT=0`, 세션 종료 코드 0. 모니터 `mon_EWDK280PH0PB4BW6`, 세션 `bash_9`.
5. 빌드: 기존 `script/build.ts`의 `buildHost`를 임시 경로 `C:/Users/tkand/AppData/Local/Temp/dinobot-lifecycle-build-01a1da5d`에 실행했다. `build: staged dinobot.exe and 1 host native addon(s)`, `BUILD_EXIT=0`, 세션 종료 코드 0. 모니터 `mon_PKSCGDT7S9P4Q1VP`, 세션 `bash_11`. 운영 실행 파일을 교체하지 않았으며 이번에 생성한 임시 빌드 디렉터리는 정리했다.
6. 공개 산출물 검사: `bun script/public-artifact-guard.ts` — `.dinobot: forbidden directory`, 1 violation, exit 1. 모니터 `mon_74WBW3ZWBXQ3SG0E`, 세션 `bash_12`. `.dinobot` 폴더는 최초 디렉터리 확인 시 이미 존재했던 로컬 상태이며 이번 수정에서 생성하지 않았다. 삭제하거나 검사 규칙을 완화하지 않았다.

### SWE-2 조사와 독립 검토

- 읽기 전용 조사 `st_01a1da61`: 네이티브 완료 기록의 실행 모델은 `devin/swe-2-medium`이다. 내부 reasoning은 관측하지 않았다.
- 조사에서 제안한 MCP stdio 종료의 무제한 대기 가설은 설치된 SDK 소스와 맞지 않았다. SDK에는 이미 stdin 종료, 제한된 대기, SIGTERM/SIGKILL 처리가 있어 추측성 타임아웃/오류 처리기를 추가하지 않았다.
- 독립 검토 `st_01a1da66`: 네이티브 완료 기록은 `omo-native-code-reviewer(devin/swe-2-medium)`, 검토자의 `PI_MODEL` 관측은 `swe-2-medium`이다. 내부 reasoning은 관측하지 않았다.
- 실제 보고서: `.omo/evidence/dinobot-permanent-20261114-code-review.md`.
- 판정: `codeQualityStatus: CLEAR`, `recommendation: APPROVE`, `blockers: none`. CRITICAL/HIGH/MEDIUM 지적은 없었다. 문자열 고정과 0 ms 타이머 비용에 관한 LOW 관찰 두 개는 조치 불필요로 판정했다.
- 검토자는 현재 diff와 preimage를 대조했으며 자체 lifecycle 검사에서 12 pass / 0 fail / 46 expects를 보고했다. HEAD는 이미 통과한 검사를 다시 실행하지 않았다.
- 검토 보고서 작성 당시 pending으로 기록된 6파일 검사는 위 46 pass / 3 skip / 0 fail, exit 0 영수증으로 해소됐다.

### 로그 분류와 남은 운영 문제

- 과거 SSE overflow 오류에 대응하는 두 GET 구독에는 이미 `reconnectOnOverflow: true`가 있고, 네 SSE 경로 모두 요청 idle timeout을 해제한다. 이번 실제 HTTP 재연결·대형 스냅샷·heartbeat 검사들은 통과했다.
- 필수 환경변수 부재, 만료된 인증, 지원하지 않는 모델, 제공자의 쿼터 거절은 로그만으로 제품 결함이라 단정하지 않았다. 자격증명/계정/결제/전역 설정은 읽거나 바꾸지 않았다.
- optional MCP unavailable은 현재 코드의 선택적 연결 실패 처리다. 퇴역한 Ouroboros를 재시작하거나 연결하지 않았다.
- `task-master-ai`의 EPIPE는 첨부 로그상 자식 프로세스 stdout 쓰기에서 발생했다. 현재 제품의 확정된 원인으로 재현되지 않아 의존 패키지에 추측성 수정을 하지 않았다.
- 운영 중 PID 17416의 `http://127.0.0.1:18786/healthz`는 이번 세션의 3500 ms 요청 한도 안에 응답하지 않았다. OS는 같은 포트의 소유자를 PID 17416으로 보고했고 CloseWait 연결 16개와 실행 중인 주 스레드를 관측했다. 이는 앞선 healthy 관측 이후의 별도 현재 증거이며 멈춤 원인은 아직 미확정이다.
- 이번 종료 판정 수정이 이 운영 멈춤을 해결했다고 주장하지 않는다. 실행 중 프로세스는 수정 전 모듈을 로드한 상태일 수 있으며, 이번 세션은 종료/재시작/설정 변경을 수행하지 않았다.
- 남은 작업: 운영 프로세스의 최신 신원을 다시 확인한 뒤 중단을 수반하는 복구의 Owner 승인을 받고, 승인 범위에서 진단·복구·정상 API readback을 수행한다. 기존 세션의 강제 종료 승인을 이번 세션의 승인으로 재사용하지 않는다.

현재 상태: `SOURCE_APPLIED / AFFECTED_CHECKS_PASSED / TYPECHECK_PASSED / BUILD_PASSED / INDEPENDENT_REVIEW_APPROVED / LIVE_HANG_UNRESOLVED / RUNTIME_APPLICATION_UNVERIFIED`.

Git 커밋, 설치, 업데이터 또는 전역 설정 변경은 수행하지 않았다. 향후 업데이터가 이 로컬 소스를 교체할 때의 보존은 검증되지 않았다. Companion proposal: `NO_ENTRY`.

### 이번 세션의 운영 복구 승인

HEAD가 응답하지 않는 Dinobot만 최신 신원을 확인한 뒤 강제 종료·재시작해도 되는지, 진행 중 작업이 중단될 수 있음을 함께 질문했다. 사용자는 이번 대화에서 `ㅇㅇ`이라고 답해 그 작업을 승인했다. 다른 프로세스 종료, 잠금 파일 삭제, 데이터/계정/설정 변경으로 확대하지 않는다.

재개 시 종료 관리자와 검사 파일의 현재 SHA-256은 위 독립 검토 대상의 수정 후 해시와 각각 일치했다. 포트 소유자와 실제 실행 파일·명령줄을 새로 확인하는 절차를 시작했으며, 종료/재시작 결과와 별도 API 관측은 아직 이 항목에서 pending이다.

### 재시작 직전 현재 관측

- 네이티브 세션 `bash_13`은 TCP 18786 소유자가 PID 17416이며, 예상 설치 Bun 실행 파일과 `source/src/main.ts serve --config` 명령줄을 사용하는 것을 새로 확인했다. 프로세스 시작은 `2026-11-14T05:26:15.6394797Z`였다.
- 실제 종료 직전 `curl.exe --noproxy '*' --max-time 4` 재확인은 `ok`, `HTTP=200`, `HEALTH_PROBE_EXIT=0`으로 완료됐다. 모니터 `mon_PHVTDG4SNBCA7ZHE`, 세션 `bash_14`. 앞선 시간 초과 이후 자연적으로 응답이 돌아온 관측이며, 그 원인은 확인되지 않았다.
- 별도 `/v1/daemon` GET은 `2026-11-14T14:21:47.739Z`에 HTTP 200, PID 17416, version 0.8.3, 예상 manifest 경로, 위와 동일한 manifest SHA-256, `startedAt: 2026-11-14T05:26:16.441Z`, `busyCount: 0`, `owner: tui`를 반환했다. 대화 본문이나 개인 세션 목록은 출력하지 않았다.
- 응답이 회복됐으므로 강제 종료를 수행하지 않고, 승인 범위 안에서 기존 `dinobot.cmd restart`를 실행했다. 진행 중 작업 0개인 정상 데몬의 지원 재시작 경로다. 모니터 `mon_ATQEBBRJK2Z10DXF`, 세션 `bash_15`. 완료 및 새 PID에 대한 독립 API readback은 pending이다.

### 재시작 완료와 별도 API 확인

모니터 `mon_ATQEBBRJK2Z10DXF`는 다음 출력과 종료 코드 0으로 완료됐다.

```text
Restarting the daemon (pid 17416)...
Daemon restarted (pid 26476, dinobot 0.8.3).
RESTART_EXIT=0
```

재시작 명령과 별개로 `2026-11-14T14:23:10.122Z`에 실행한 두 GET 관측:

- `/healthz`: HTTP 200, 본문 `ok`.
- `/v1/daemon`: HTTP 200, PID 26476, version 0.8.3, `startedAt: 2026-11-14T14:22:08.421Z`, 예상 설치 manifest 경로, manifest SHA-256 `82e8fba97d4a966fd62b0b19388db319d5d5c37c3458038f665855fe78295ca8`, `busyCount: 0`, `owner: tui`.

설치된 `dinobot.cmd`는 검증된 현재 `source/src/main.ts`를 직접 실행한다. 승인된 정상 재시작은 새 프로세스에 현재 소스를 적용했으며, 운영 실행 파일 교체·강제 종료·잠금 삭제·데이터 변경·전역 설정 변경은 수행하지 않았다. 앞서 통과한 코드 검사나 빌드를 반복하지 않았다.

수정 적용과 운영 복구의 최종 상태는 `SOURCE_APPLIED / AFFECTED_CHECKS_PASSED / TYPECHECK_PASSED / BUILD_PASSED / INDEPENDENT_REVIEW_APPROVED / RUNTIME_RESTARTED / HEALTH_AND_IDENTITY_HTTP_200`이다. 공개 산출물 검사의 기존 `.dinobot` 위반은 그대로 남아 있다.

이전 무응답은 **재시작 전에** 이미 자연 회복됐고 그 원인은 확정되지 않았다. 현재 상태는 재현되지 않는 과거 멈춤의 원인을 증명하지 않으며, 종료 오류 수정이 그 멈춤까지 영구 해결했다고 주장하지 않는다. 원인 확인 항목은 미확정으로 종료하고, 사용자가 승인한 재시작·복구 검증과 구분한다. 미실행 중단 작업이나 대기 중인 하위 작업/모니터는 없다.

## 재발 신고 후 Electron 연결 경합 수리와 OpenAI 기본값 — 2026-11-14

### 최신 요청과 범위

사용자는 중지 이후 새로 재발을 신고했고, Electron 앱을 켜면 종료되며 서버도 반복해서 죽는다고 설명했다. Claude 기본 설정을 제거하라는 지시 뒤에 다음과 같이 정정했다.

> 기본 클로드 설정을 openai 모델로 하는게 나을걸 SWE-2 보다는

**최신 기본 모델 선택은 OpenAI다.** 중간에 선택했던 SWE-2 기본값과 활성 goal의 오래된 SWE-2 문구는 이 후속 지시로 대체된다. 작업용 서브에이전트의 SWE-2 우선 지시와 앱 기본 모델 선택은 별개다.

### 실제 실행 위치와 재현 경계

- 바탕화면 `Dinobot Desktop.lnk`는 `wscript.exe`로 설치된 sibling `dinobot-desktop/launch.vbs`를 연다. 앱 소스는 `C:/Users/tkand/AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/dinobot-desktop/source`이고 실제 entry는 `apps/desktop/dist/main.cjs`다.
- 일반 `Dinobot.lnk`는 별도 cmd wrapper를 통해 기존 core를 실행한다.
- `launch.vbs`에는 `wait-ouroboros.ps1` 호출이 남아 있지만, 현재 설정에는 그 서버가 없어 스크립트는 task 시작/접속 전에 반환한다. 퇴역한 MCP나 예약 작업을 실행하지 않았다. 해당 코드가 이번 종료 원인이라고 단정하지 않았고 수정하지 않았다.
- 환경변수 부재로 `env.Remove`가 실패한다는 가설은 원래 실행기의 exit 0으로 반박됐다.
- 직접 추적한 Electron PID 39060은 실제 창을 열었고, HEAD가 그 진단 창만 정상 종료했을 때 exit 0이었다. 비정상 종료 증거가 아니다.
- 즉시 끝난 PowerShell/cscript 호출은 GUI 자식의 수명/종료 코드를 보증하지 않았다. 이 결과를 앱 충돌로 세지 않는다.
- 전체 빌드 후 Windows shell의 실제 바탕화면 바로가기로 다시 열었다. `bash_34`는 `DESKTOP_SHORTCUT_OPEN_REQUESTED`, exit 0을 반환했고, 별도 창 관측에서 Electron PID 35884, window 41750468, 2880×1704를 확인했다. 대화 본문은 수집하거나 검토자에게 전달하지 않았다.

### 확인한 원인과 최소 수정

현재 실행기는 `DINOBOT_API_PORT=18786`을 고정한다. 이 경우 Electron `ensureDaemon`은 일반 포트 분류 루프를 거치지 않고 `daemon.ts`의 `startDaemon`을 호출한다.

이 함수는 일시적으로 응답하지 않는 기존 서버가 dataDir 잠금을 보유해 새 자식이 core의 **잠금 경합 종료 코드 75(EX_TEMPFAIL)**로 끝나도, 이를 일반 부팅 실패로 반환했다. 같은 저장소의 setup-apply 경로는 이미 그 코드를 구분하고 기존 소유자의 응답을 기다린다. 이 누락을 책임 경계에서 고쳤다.

- 동일한 90초 전체 기한과 단일 spawn을 유지한다.
- 자식이 75로 종료되면 기존 소유자의 정상 응답을 기다린다.
- 기존 소유자가 응답하면 죽은 자식 PID를 반환하지 않는다.
- 종료 1 등 실제 부팅 실패는 기존 실패 형태를 유지한다.
- 포트를 옮기거나 로그 문자열로 실패 원인을 추측하거나 새 재시작 반복을 추가하지 않았다.

이 수정이 증명하는 것은 **고정 포트 시작의 연결 실패 오판 수리**다. 관측하지 못한 프로세스 충돌/과거 무응답의 전체 원인을 해결했다고 주장하지 않는다.

### 소유권·현재 바이트

제품 소유 범위는 desktop `apps/desktop/src/daemon.ts`의 마지막 `startDaemon` hunk와 새 `apps/desktop/test/daemon-start.test.ts`다. 기존 foreign dirty `exitCode?()` 메타데이터, `bridge-types.ts`, `setup-apply.ts`, 관련 기존 검사는 수정하지 않았다.

| 대상 | SHA-256 |
| --- | --- |
| `recurrence-preimage/desktop-daemon.ts` | `3a58f12e2b730f5a0b89153c7fa3d966b83ddbd518c21a903a1255e5d8e61cb2` |
| 현재 desktop `src/daemon.ts` | `a088327d139b3b9f15d46d37c5a5a008c7028b3c2ec86763a48334bae1fb9e43` |
| 새 `test/daemon-start.test.ts` | `b2cdf8c914a0bb1090516968434f6a796e86ff92340a8d380129db88050aece8` |

순수 코드 줄 수는 source 223, 새 검사 90이다. 기존 생성 산출물은 `recurrence-preimage/desktop-generated/{desktop,web,styleguide}`에 보존한 뒤 기존 전체 빌드 명령으로 갱신했다.

### 재현·검사·빌드 결과

설치된 desktop Bun v1.4.3(c6da4a4d3)을 사용했다. 새 검사는 실제 loopback HTTP와 짧게 종료되는 합성 자식, 격리된 HOME/config를 사용한다. 자격증명·실제 모델 호출·사용자 프로필은 사용하지 않는다.

- RED: `bun test ./apps/desktop/test/daemon-start.test.ts --timeout 15000` — 1 pass / 1 fail / 7 expects, exit 1. 75 잠금 패배를 기존 코드가 실제 `{ok:false}`로 반환했다. 모니터 `mon_5ZCRSJM07EJJ550X`, 세션 `bash_27`.
- GREEN: `bun test ./packages ./apps ./scripts --timeout 30000` — **413 pass / 7 skip / 0 fail / 16822 expects**, 420 tests / 39 files / 40.39 s, exit 0. 모니터 `mon_DR4003XWZG814PVE`, 세션 `bash_29`. 새 75/1 판별 검사 모두 통과했다.
- 7개 skip은 기존 Windows에서 지원하지 않는 FIFO/권한/실제 프로세스 명령줄 조건부 검사다.
- 타입 검사: 기존 로컬 `typescript/bin/tsc --noEmit -p tsconfig.json` — exit 0 (`mon_8BG377WGRRKDZ0J2`, `bash_30`).
- 공개 소스 검사: `GIT_MASTER=1 bun scripts/public-snapshot-guard.ts` — 682 files, exit 0 (`mon_MDHZ82KQ7CXJTV1V`, `bash_31`). 이 검사는 tracked 공개 소스 경계를 검사하며 새 untracked 검사는 실제 실행과 독립 검토로 별도 확인했다.
- 전체 빌드: `bun run build` — styleguide/web/main build 완료, `DESKTOP_BUILD_EXIT=0` (`mon_X9PH3JQ64TPVGSX7`, `bash_32`).

현재 desktop 실행 산출물:

| 파일 | 바이트 | SHA-256 |
| --- | ---: | --- |
| `dist/main.cjs` | 1938 | `0382b9a424ef3f4a436074df15e1ae7890f744eae811b8e9f969ec278d470609` |
| `dist/main-bundle.cjs` | 204387 | `3dff0cad2bf46fe14ddf561d56b4aa31ba8403d92807bd1a84b2a4c53ecb671c` |
| `dist/preload.cjs` | 2375 | `5d5fe0029929560e6d83c69af0b1891196dd176c615230d07dea960388177c1f` |

### 별도 독립 검토

- 탐색 `st_01a1da8e`, 독립 검토 `st_01a1daa8`의 요청 모델과 네이티브 완료 라벨은 `devin/swe-2-medium`이다. 실제 내부 effort는 관측하지 않았다.
- 실제 보고서 `recurrence-review.md`를 별도로 읽었다. 판정은 `CLEAR / APPROVE / blockers: none`이다.
- 검토자는 source/test/preimage 해시와 정확한 작은 delta, 같은 저장소의 75 계약, 단일 spawn, 기존 기한, 실패 형태, 죽은 PID 배제 및 실제 자식/HTTP 검사와 격리·정리를 확인했다. 완료된 검사를 반복하지 않았다.
- 보고서 서두의 자기 모델 표기는 네이티브 완료 라벨과 다르므로 검증된 provider 전환 증거로 사용하지 않는다.

### OpenAI 기본 모델 파일 변경과 적용 대기

- `dinobot/dinobot.yaml`의 `bot.model`을 **`openai-codex / gpt-6.1-terra`**로 변경했다. Claude 기본값은 제거됐다. 기존 subscription provider를 쓰며 API-key provider, 로그인, 계정, 과금 설정은 변경하지 않았다.
- 실제 설치 코드의 로컬 모델 등록 확인은 `{"provider":"openai-codex","modelId":"gpt-6.1-terra","api":"openai-codex-responses"}`를 반환했고 exit 0이었다 (`mon_PQKFCYNXGZC861HY`, `bash_33`). 실제 모델 요청이나 결제 호출은 하지 않았다.
- 공식 OpenAI 소개와 모델 문서도 해당 모델/제품 경로를 확인했다. 참고 문서: `https://openai.com/index/introducing-gpt-6-1-terra/`, `https://developers.openai.com/api/docs/models/gpt-6.1-terra`.
- 현재 설정 파일 SHA-256: `d5be9048936924e82d0db093c23c294b85d1b60027b2f9cfe113a475e73245ff`.
- 아직 실행 중인 core PID 26476은 이전 manifest SHA `82e8fba97d4a966fd62b0b19388db319d5d5c37c3458038f665855fe78295ca8`를 보고한다. 따라서 파일 변경을 실행 중 모델 변경 완료로 보고하지 않는다.
- `2026-11-14T15:27:29.244Z`에 `/v1/daemon`은 HTTP 200, PID 26476, `startedAt: 14:22:08.421Z`, **busyCount 2**를 반환했다. 이 시점까지 관측한 core PID는 바뀌지 않았다.
- 진행 중 작업을 방해하지 않는 idle 대기 `mon_TP1EBW773NVSNC52`/`bash_28`는 10분 한도에 도달해 **watcher만** 종료됐다. core나 사용자 작업을 종료하지 않았다.
- 남은 적용은 idle 상태의 정상 재시작 또는 실제 작업 중단에 대한 새 Owner 승인이다. 과거 PID17416에 관한 강제 종료 승인을 PID26476에 재사용하지 않는다.

현재 재발 수리 상태: `DESKTOP_CONTENTION_FIX_BUILT / TESTS_413_PASS / TYPECHECK_PASS / PUBLIC_GUARD_PASS / INDEPENDENT_REVIEW_APPROVED / DESKTOP_SHORTCUT_WINDOW_OBSERVED / OPENAI_CONFIG_SAVED / CORE_MODEL_APPLICATION_PENDING`.

### 현재 대기·재개 지점

- 새 idle 감시 `mon_6CF5V3FAQ6ECAFTK`/`bash_35`는 시작하지 못했다. 실제 출력은 `/usr/bin/bash: line 1: /c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe: Permission denied`, exit 126이다. 다른 도구로 같은 감시를 우회하지 않았으며 idle 구독이 살아 있다고 주장하지 않는다.
- 기존 core PID26476과 실제 shell 실행 Electron PID35884의 비파괴 수명 관측 `mon_C2Q4M6J3ZCEM9Z79`/`bash_36`은 `LIFETIME_WATCH_ARMED core=26476 app=35884`로 시작됐다. 출력은 해당 프로세스의 종료 코드뿐이며 비공개 대화나 모델 요청을 수집하지 않는다. 명시적 정상 재시작이나 사용자 창 닫기는 충돌로 세지 않는다.
- 별도 적용이 승인되거나 idle이 새로 확인되면 먼저 최신 신원·설정 해시·관련 바이트를 대조한다. 정상 `dinobot.cmd restart`를 사용하고, 작업 중단이 필요하면 현재 작업에 대한 명시적 Owner 응답을 받은 뒤 그 범위만 수행한다. API readback의 manifest SHA가 `d5be9048936924e82d0db093c23c294b85d1b60027b2f9cfe113a475e73245ff`인지 확인해야 OpenAI 기본값의 실제 반영을 말할 수 있다.
- 임시 desktop `.debug-journal.md`의 진단·반박·검사·산출물 근거는 이 기존 문서로 옮긴 뒤 정리했다. preimage/검토 보고서와 기존 사용자 앱·설정·dirty 변경은 보존한다.

### 후속 재개 관측 — 적용 승인 전

- 자동 goal 재개는 진행 중 작업 중단에 대한 Owner의 답변이 아니다. OpenAI 정정은 유지하며 재시작/강제 종료를 실행하지 않았다.
- 이번 `/v1/daemon` 읽기는 `AbortSignal.timeout(7000)` 기한에 `TimeoutError: The operation timed out.`으로 끝났다. 이전 busyCount 2를 현재 값이라고 재사용하지 않으며 서버 프로세스 사망으로 단정하지 않는다.
- 기존 수명 관측 `bash_36`의 완료 출력은 `APP_EXIT pid=35884 code=0`, 관측 명령 exit 0이다. `CORE_EXIT` 출력은 없다. 관측기는 첫 종료에 끝나는 형태이므로 이것만으로 현재 core 생존을 입증하지 않는다. 앱의 종료 요청 주체/원인과 정확한 종료 시각은 이 출력으로 알 수 없다.
- 앱의 코드 0 종료와 HTTP 무응답의 관계는 미확정이다. 이미 통과한 코드 검사와 독립 검토를 반복하지 않았으며, 실제 사용자 작업 중단에 대한 답변을 기다린다.

### 현재 작업 중단·재시작 승인 및 실행

- Owner가 작업 중단·지금 재시작 여부에 `ㅇㅇ\`로 답했다. 이 승인으로 현재 서버 작업을 중단할 수 있으며 과거 PID에 대한 승인을 재사용하지 않는다.
- 재시작 직전 설정 SHA는 여전히 `d5be9048936924e82d0db093c23c294b85d1b60027b2f9cfe113a475e73245ff`이고 `bot.model`은 `openai-codex / gpt-6.1-terra`였다.
- 읽기 전용 프로세스 대조 `mon_7WASDMB1MACZZW1D`/`bash_37`은 exit 0으로 PID26476의 정확한 설치 Bun, `source/src/main.ts serve --config .../dinobot.yaml`, 포트18786 소유 PID26476을 확인했다.
- 기존 정상 운영 명령 `dinobot.cmd restart --force`를 `mon_QJPNTN50JHB97MQR`/`bash_38`에서 시작했다. 결과를 확인하기 전에는 재시작 성공이나 모델 적용 완료로 간주하지 않는다.

### 재시작 후 실제 설정 readback

- `mon_QJPNTN50JHB97MQR`/`bash_38`이 `Daemon restarted (pid 25840, dinobot 0.8.3).`, `RESTART_EXIT=0`, 명령 exit 0으로 완료됐다. 별도 강제 프로세스 종료는 사용하지 않았다.
- 독립 GET `/v1/daemon`은 HTTP 200, PID25840, version0.8.3, `startedAt: 2026-11-14T15:44:15.929Z`, owner`tui`를 반환했다.
- 실행 중 manifest SHA는 설정 파일의 `d5be9048936924e82d0db093c23c294b85d1b60027b2f9cfe113a475e73245ff`와 정확히 같다. **OpenAI 기본 모델 설정의 실제 로드가 확인됐다.** 기존 대화별 모델을 일괄 변경하거나 실제 모델 요청을 보내지는 않았다.
- 처음 사용한 `/health`는 정의되지 않은 경로로 404였다. 실제 desktop 코드 및 core 라우터에서 `/healthz`를 확인한 뒤 이 정식 경로의 HTTP 200과 본문 `ok`를 읽었다. 경로 선택 오류를 서버 장애로 세지 않는다.
- 재시작 후 기존 Electron 창은 없었다. 실제 바탕화면 바로가기 실행을 `mon_D7DAVHFY9QCNPGHG`/`bash_39`로 요청했다. 초기 즉시 창 조회는 빈 배열이어서 앱 연결 성공은 아직 판정하지 않았다.

### 실제 앱 화면 검증에서 발견한 미완료 항목

- `bash_39`와 후속 바로가기 조회/분리 실행 진단에는 HEAD가 작성한 JavaScript 경로의 역슬래시 이스케이프 오류가 있었다. PowerShell에 실제 전달된 경로는 `C:Users<TAB>kand...` 형태였다. 따라서 빈 바로가기 대상, WMI returnValue9 및 해당 명령의 창 없음은 제품 실패 증거에서 제외한다. 실제 바로가기 파일은 존재하고 수정하지 않았다.
- 역슬래시를 문자 코드92로 변환해 올바른 경로를 전달한 `mon_NNR4587H2AGFCYP4`/`bash_44`는 `C:\Windows\System32\wscript.exe`와 원래 `launch.vbs` 인수를 확인하고 정상 실행 요청을 완료했다.
- `mon_HM0EBQGDBKPCF9D7`/`bash_45`는 PID13016, window14553248을 확인하고 exit0으로 완료됐다.
- 그러나 실제 창과 전체 디스플레이를 내부 시각 검사했을 때 둘 다 내용 없이 어두운 배경만 표시했다. 시작 창 존재를 제품 UI 성공으로 대체하지 않는다. 앱 제목은 기존 스레드 제목으로 갱신됐으며 접근성 트리에는 내부 textarea가 있으나 화면 본문은 보이지 않았다.
- 일반 Chromium 배경 단축키 거절 후 도구가 안내한 지원 foreground 경로의 명시적 제어 승인을 받아 개발자 도구를 열었지만 그 표면도 보이지 않았다. 제어 권한은 각각 finally에서 해제했다. 캡처와 오류를 외부 검토자에게 비공개 대화로 전달하지 않았다.
- 렌더러 화면 문제를 새 todo `빈 Electron 화면의 렌더러 실패 원인 수리하기`로 추적한다. 현재 서버 OpenAI 설정 로드/HTTP 성공은 유지하지만 앱 화면 검증은 미완료다. GPU/합성 경로는 아직 가설이며 코드를 바꾸지 않았다.

### 그래픽 경로 비교와 로컬 실행기 수정

- 직접 연 PID13016은 신원 대조 후 정상 창 닫기(`CloseMainWindow=True`)로 종료했다. 이 도구의 `ExitCode` 필드는 빈 값이어서 종료 코드0으로 기록하지 않는다. 강제 종료하지 않았다.
- 동일한 Electron/app/user-data/config/고정 포트/PATH 조건에 **`--disable-gpu`만 추가**한 `mon_ZW07Q8A4W51Z4HPD`/`bash_47`은 PID24336, window69968로 열렸다.
- 이 비교 실행은 실제 전체 UI, 입력 영역, 모델명 `gpt-6.1-terra`와 녹색 daemon0.8.3 연결 표시를 정상 렌더링했다. 메시지 전송·로그인·설정 저장·실제 모델 요청 없이 내부 시각 확인만 했다. 비공개 화면은 결과 문서나 검토자에게 첨부하지 않는다.
- 따라서 이 PC의 Electron 하드웨어 가속 경로와 빈 화면의 인과를 재현 가능한 시작 옵션 비교로 좁혔다. 특정 드라이버 결함이나 과거 서버 무응답의 원인까지 확정하지 않는다.
- 현재 설치의 `dinobot-desktop/launch.vbs` 마지막 Run 인수에 `--disable-gpu`와 설명 주석만 추가했다. 다른 앱·전역 그래픽 설정·업데이터·제품의 모든 플랫폼 기본값은 변경하지 않았다. 기존 preflight는 그대로며 현재 설정에서 퇴역 경로를 실행하지 않는 조건도 보존된다.
- 실행기 preimage와 검증한 백업 `recurrence-preimage/launch.vbs` SHA256은 `677af63ba2052430b8b0ccf85891a9f073a64457df88d1256e4d170b425faa38`, 현재 SHA256은 `d2a1b2e2bba5ae96b71a679cd71416b75b742b1cd2d91044ae56ca5cf79c70d3`다.
- 기존 별도 검토자 `st_01a1daa8`에게 이 두 정확한 파일만 읽는 후속 검토를 요청했다. 새 요청/중복 검토자를 만들지 않았고 unchanged413검사를 반복하지 않는다. 현재 바탕화면 바로가기 재실행과 해당 delta 검토 결과가 남았다.

### 실행기 후속 독립 검토 및 진단 정리

- 같은 독립 검토자 `st_01a1daa8`의 네이티브 완료 라벨은 `devin/swe-2-medium`, 판정은 **PASS / FINDINGS NONE**다. 현재/백업 해시는 위 값과 일치했다.
- 검토자는 유일한 delta가 마지막 Run 한 줄과 주석 한 줄이고, 생성 명령이 `"electron.exe" "desktop app path" --disable-gpu`여서 경로 인용과 별도 옵션 전달이 올바름을 확인했다. 기존 환경/cwd/preflight/실패 경로/window style/wait 동작은 동일하다. 비공개 화면이나 대화는 전달하지 않았다.
- 비교용 PID24336의 정상 창 닫기 요청은 True였지만 15초 내 프로세스 종료 확인은 실패했다. 창은 사라졌다. `before-quit`은 브라우저 helper 종료를 기다리는 계약이 있어 창 닫힘과 프로세스 종료를 구분한다. 이 단계만으로 helper의 결함을 확정하지 않았다.
- HEAD가 소유한 비교용 `bash_47` 정리를 요청했고 `Killed bash_47` 영수증과 `DIAGNOSTIC_GPU_DISABLED_EXIT=0` 완료 출력이 경합했다. 이 순서만으로 강제 정리와 자연 종료 중 어느 것이 먼저였는지 단정하지 않는다. 사용자 core 서버를 종료하지 않았다.
- 수정된 원래 바탕화면 바로가기는 `mon_GHZJDPKX0C6YV4RK`/`bash_49`, 정확한 실행 파일의 창 관측은 `mon_X6YTN24W9HZ1KR72`/`bash_50`으로 시작했다. 해당 최종 UI 확인 후 완료 판정을 기록한다.

### 최종 실제 사용 표면 및 완료 대조

- 수정된 원래 `Dinobot Desktop.lnk` 실행 요청은 exit0, 창 관측은 **PID29792 / window9702574**, exit0으로 완료됐다. 실제 창을 내부 시각 확인하여 전체 앱 UI·입력 영역·`gpt-6.1-terra` 모델 표시·녹색 daemon0.8.3 연결 표시가 정상임을 확인했다. 진단 전용 직접 실행 결과를 최종 바로가기 검증으로 대신하지 않았다.
- 최종 앱은 사용자용으로 열어 둔다. 진단용 비교 앱/관측 명령은 종료됐고, 완료를 기다리는 worker·시작/종료 감시·재시작 명령은 없다.

| 요구/종료 조건 | 현재 근거와 판정 범위 |
| --- | --- |
| 중복 기동·잠금 경합을 일반 시작 실패와 구분 | `apps/desktop/src/daemon.ts`의 종료75 계약, 실제 자식/HTTP RED→GREEN, 단일 spawn/공유 기한/실패1 보존 및 별도 독립 검토 승인 |
| Electron 실제 시작 표면 | GPU 활성 상태의 빈 화면과 옵션 하나만 바꾼 정상 화면 비교. 로컬 `launch.vbs` 최소 수정, 별도 PASS/FINDINGS NONE, 원래 바로가기의 최종 정상 UI/연결 관측 |
| 서버 반복 종료와 무응답 구분 | 기존 PID 생존/HTTP 무응답 및 앱 exit0을 별도 기록. 새 승인 후 정상 restart exit0, 새 PID25840 신원 GET200 및 `/healthz`200. 과거 전체 사망 원인은 미확정이며 해결됐다고 주장하지 않음 |
| Claude 기본값 제거와 최신 OpenAI 정정 | 설정 `openai-codex / gpt-6.1-terra`, 로컬 모델 등록 확인, 실행 서버의 manifest SHA가 변경 설정과 정확히 일치 |
| 비례 검증·독립 검토 | 413 pass / 7 기존 Windows skip / 0 fail, 타입/전체 빌드/공개 검사 exit0, 코드 검토 승인. 이후 제품 TS/검사 바이트는 변경하지 않았고 실행기만 실제 실행과 별도 검토로 확인 |
| 범위·권한 | 현재 작업 중단에 대한 새 Owner 답변 후 정상 재시작. 비공개 대화/자격증명 외부 전달·모델 생성 요청·계정/과금/설치/업데이터/전역 설정/Git 전달/퇴역 실행 없음. foreign dirty 보존 |
| 기존 결과 문서 보존 | 이 `EVIDENCE.md`에 동일 작업의 승인·반박·실패·수리·검사·정상 readback과 한계를 누적. 최종 저장 후 별도 readback 필요 |

남는 한계: 실제 OpenAI 생성/인증 호출은 하지 않았으며 설정 로드와 UI 표시까지만 검증했다. 특정 GPU 드라이버 내부 결함, 관측하지 못한 과거 프로세스 사망 및 일시적 서버 무응답의 내부 원인은 확정하지 않았다. 진단 앱 정상 종료 확인의 15초 초과도 숨기지 않았다. 이 한계를 과거 현상 전체의 영구 해결로 표현하지 않는다.

최종 상태: **CONTENTION_FIX_VERIFIED / LOCAL_GPU_LAUNCH_FIX_VERIFIED / OPENAI_DEFAULT_LOADED / REAL_SHORTCUT_UI_CONNECTED / INDEPENDENT_REVIEWS_PASS / HISTORICAL_CRASH_CAUSE_UNPROVEN**. 추가 기능·보너스 수정·반복 검증 없이 이 범위의 결과를 인계한다.

## 재발 무응답의 소스 조사 — 2026-11-16

작성자 `st_01a1e432`의 실제 `PI_MODEL`은 `gpt-6.1-sol`이다. 에이전트 이름의 SWE 표기나 과거 실행 이력으로 이번 모델을 SWE-2라고 기록하지 않는다. 내부 reasoning은 관측하지 않았다.

### 이번 운영 증거와 권한

다음은 HEAD가 이번 조사에 전달한 관측이다. 작성자가 운영 DB나 개인 대화 내용을 읽어 얻은 값이 아니다.

- PID17628, 부모 Electron PID19916, TCP18786과 SQLite daemon.lock의 소유자는 살아 있다. 11월15일부터 실행 중이며 충돌/종료 증거는 없다.
- `/healthz`와 `/v1/daemon`은 각각 5초 한도에서 시간 초과했다. `src/api/server.ts`의 `/healthz`는 정적 응답 경로이므로 모델 쿼터 대기만으로 이 GET의 무응답을 설명할 수 없다.
- CPU 누적은 8040.56초에서 8068.91초로 증가했다. 주 스레드36568은 CPU7078.81초와 Ready 상태, 프로세스 RSS는 약3.1GB, 시스템 RAM은 약72%였다. 이는 실행 루프 정체 가설을 지지하지만 어떤 함수가 점유했는지는 증명하지 않는다.
- 로그 mtime `2026-11-16T11:44:47.350Z`, 크기205255바이트는 관측 중 변하지 않았다. 마지막 quota cooldown의 `2026-11-16T19:35:21.071Z`는 미래 reset 시각이지 마지막 로그 발생 시각이나 충돌 시각이 아니다.
- Owner는 이번에 검증과 별도 검토 이후 해당 무응답 데몬만 강제 종료·재시작하도록 명시 승인했다. 최신 PID/실행 파일/포트를 다시 확인한 HEAD가 수행한다. 작성자는 운영 프로세스 종료·재시작·잠금 삭제·자동 작업 재개를 하지 않았다. 과거 PID30396 승인도 재사용하지 않았다.

### 코드 조사와 실제 검사

`src/auth/{swe-quota-fallback,rotation,index,devin,pool,request-budget,refusal}.ts`와 관련 generation/scheduler/EventStream/OpenAI Codex 구현을 읽었다. 현재 fallback 래퍼 자체는 한 generation당 한 번의 Sol 시도 뒤 반환하며, account rotation은 최대8회이고 generation retry는 저장된 attempt와 sleep을 사용한다. 검토한 파서/이벤트 반복문에서도 이번 무응답을 재현하는 진행 불능 입력을 확보하지 못했다. 이 읽기 결과는 운영 프로세스가 당시 어떤 경로에 있었는지 입증하지 않는다.

등록된 Bun 스킬과 보조 `root-cause-first` 지침을 읽었다. 별도 programming/debugging 스킬은 등록 목록 및 확인한 로컬 스킬 경로에서 찾지 못했으며, 해당 스킬을 읽었다고 주장하지 않는다. 코드 결함을 입증하기 전에 watchdog, retry, yield 또는 재시작 반복을 추가하지 않았다.

기존 지원 런타임 `dinobot/runtime/bun-windows-x64-baseline/bun.exe` v1.4.2(744846f84)로 다음 합성 검사를 한 번 실행했다.

```text
bun test ./test/swe-quota-fallback.test.ts ./test/swe-quota-rotation.test.ts ./test/devin.test.ts --timeout 10000
100 pass
0 fail
665 expect() calls
Ran 100 tests across 3 files. [31.14s]
exit_code: 0
```

네이티브 모니터 `mon_P8B6JK2HJFASASZV`, 세션 `bash_1`의 완료 출력으로 확인했다. 합성 계정·faux 공급자·loopback fixture를 사용하며 실제 모델 API 요청이나 운영 데이터 조회를 하지 않았다. 이 통과는 기존 quota 경계 검사 결과이며 이번 운영 정체의 RED→GREEN 증거가 아니다. 제품 변경이 없어 타입 검사와 빌드를 추가 실행하지 않았다.

### 변경·인계 경계

- 제품 소스와 테스트 변경은 **없다**. 기존 dirty/staged/untracked 제품 파일을 수정하거나 복구하지 않았다.
- 이 기존 결과 문서만 누적했다. 사전 이미지는 `recurrence-preimage/EVIDENCE-before-20261116-author.md`이며 원본과 백업의 SHA-256은 모두 `84e4d9c524b8c162ef9e8246013cd00bdc878124b205d6261344ae9b6ebe3044`다. 별도 작업 원장/중복 완료 기록을 만들지 않았다.
- 이번 author가 시작한 검사 프로세스는 종료 코드0으로 끝났으며 남은 소유 모니터나 합성 프로세스는 없다. 설치·의존성 변경·전역 설정·Git 전달은 하지 않았다.
- 다음 진단에는 실행 중 주 스레드의 함수/스택 또는 같은 정체를 만드는 비공개 데이터 없는 재현 입력이 필요하다. 현재 지표와 quota 로그의 시간적 인접성만으로 quota fallback을 원인으로 확정하지 않는다.

현재 상태: **SOURCE_INVESTIGATION_NO_REPRODUCED_DEFECT / QUOTA_TESTS_100_PASS / NO_PRODUCT_PATCH / LIVE_HANG_ROOT_CAUSE_UNPROVEN**. 영구 수리 완료나 운영 복구 완료를 주장하지 않는다. 독립 검토 및 운영 복구의 소유권은 HEAD에 있다.

`WRITE_END st_01a1e432`: 이 조사에서 제품 작성은 없으며 결과 문서의 작성 소유권을 HEAD에 반환한다.

### 같은 작업의 비침습 런타임 조사 — 2026-11-16 후속

소스 조사 대신 kernel32 Process Snapshot API와 기존 dbghelp를 사용한 실제 native capture를 수행했다. 별도 증거는 같은 디렉터리의 `native-stack-20261116.md`다. PssCaptureSnapshot의 THREADS+THREAD_CONTEXT만 사용했으며 메모리 dump/VA clone/디버거 부착/직접 thread suspend/신호 주입/관리자 전환/설치/전역 변경은 하지 않았다. 캡처 권한 거절은 없었다.

- PID17628/주 스레드36568의 두 스택은 `ZwRemoveIoCompletionEx → GetQueuedCompletionStatusEx → bun.exe uv_run+0x380`로 같았다. 82.112951초 동안 주 스레드 CPU는1.375초 증가했다. 현재 표본은 지속적인 동기 무한 루프를 지지하지 않는다.
- native 주소와 PE unwind 함수 범위를 확보했지만 PDB/JS profiler 정보가 없어 Bun 내부 주소를 정확한 제품 함수로 연결하지 못했다. 먼 export 이름을 실제 내부 함수명으로 취급하지 않았다. 원래 timeout 중의 JS 스택이나 결정적인 원인 재현은 여전히 없다.
- 새 healthz 요청은 HTTP200/0.010929초/exit0으로 자연 성공했다(`mon_5KBADZ97Q608661Y`, `bash_2`). 별도 `2026-11-16T12:06:40.830Z` 신원 GET도 HTTP200/PID17628/startedAt `2026-11-15T13:23:43.649Z`를 반환했다. **동일 PID가 종료·재시작 없이 회복됐다.** 이전 timeout을 거짓 오류로 바꾸거나 영구 해결로 주장하지 않는다.
- 제품 소스 변경, 통과한100검사 재실행, 운영 복구는 하지 않았다. snapshot/marker/심볼/프로세스 핸들은 정리했고 잘못된 첫 snapshot cleanup(299→올바른 로컬 handle로0)과 최초 unwind 반복 정정도 native 증거에 남겼다.
- 누적 전 preimage `recurrence-preimage/EVIDENCE-before-native-20261116.md`의 SHA-256은 `fdcbdd4006ece5fad46aa2f7307dee3a31a2e2b33bde462ea1abe9d8fedbc69c`다. 기존 내용을 삭제하지 않았다.

후속 상태: **NATIVE_CAPTURE_SUCCEEDED / REPEATED_IO_WAIT_STACK / SAME_PID_HTTP_RECOVERED / NO_PRODUCT_PATCH / ROOT_CAUSE_UNPROVEN**. HEAD는 승인된 복구를 실행하기 전에 현재 응답과 신원을 새로 확인해야 한다. 이번 자연 회복으로 지금도 hung라고 가정하지 않는다.

`WRITE_END st_01a1e432` 후속: native 증거와 기존 결과 문서의 작성 소유권을 다시 HEAD에 반환한다.

### HEAD 독립 검토와 승인된 운영 재시작 — 2026-11-16

- 별도 검토자 `st_01a1e43a`, 관측 모델 `gpt-6.1-sol`은 진단 경계와 정상 재시작 계획에 `WATCH / APPROVE`를 반환했다. 제품 패치와 영구 수리는 계속 `NOT_VERIFIED`다. 100개 검사 결과는 author 실행 영수증이며 reviewer가 재실행한 결과로 표기하지 않는다.
- HEAD의 재시작 직전 독립 GET은 `2026-11-16T12:10:17Z`에 `/healthz` HTTP200/`ok`, `/v1/daemon` HTTP200/PID17628/busyCount0을 반환했다. 따라서 강제 종료는 필요하지 않았다.
- Owner의 이번 응답 `실행 복구: 검증 후 종료·재실행 (Recommended)` 범위에서 기존 `dinobot.cmd restart`만 실행했다. 모니터 `mon_TE89DTA8QZ167H9N`은 `Daemon restarted (pid 166532, dinobot 0.8.3).`, `DINOBOT_RESTART_EXIT=0`, 명령 exit0으로 완료됐다. 강제 프로세스 종료, 잠금 삭제, 별도 중복 기동은 하지 않았다.
- 별도 GET readback은 `2026-11-16T12:12:18.858Z`에 `/healthz` HTTP200/`ok`, `12:12:18.882Z`에 `/v1/daemon` HTTP200/PID166532/startedAt `2026-11-16T12:11:02.983Z`/busyCount0을 반환했다.
- 서버가 보고한 manifest 경로는 현재 설치의 `dinobot/dinobot.yaml`이며, manifest SHA-256 `cd64945638942972106bc88565758c6c5db5f9a48f17f076c91a7555943053e1`은 HEAD가 파일 바이트에서 계산한 값과 일치했다. 설정이나 모델은 변경하지 않았다.

현재 운영 상태는 정상 응답과 승인된 정상 재시작까지 확인됐다. 원래 무응답은 재시작 전 자연 회복됐으므로 이번 재시작을 원인 수리로 기록하지 않는다. 제품 패치, 원래 실패 경로의 회귀검사, 영구 수리는 완료하지 못했다. 해당 작업은 미입증으로 남기며 완료 항목으로 계산하지 않는다. 원인 조사 재개에는 실패 시점의 JS 프로파일 또는 동일 실패를 만드는 격리된 재현이 필요하다. 진단 종료 후 남은 author/reviewer/검사/감시 작업은 없다.

최종 상태: **NORMAL_RESTART_EXIT0 / NEW_PID_HEALTH_AND_IDENTITY_200 / MANIFEST_MATCH / NO_PRODUCT_PATCH / PERMANENT_FIX_NOT_VERIFIED**.
