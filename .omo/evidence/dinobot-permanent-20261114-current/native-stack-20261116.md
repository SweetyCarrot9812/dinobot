# Dinobot 비침습 네이티브 진단 — 2026-11-16

작성자 `st_01a1e432`, 관측 모델 `gpt-6.1-sol`. 제품 소스 변경 없음.

## 실제 사용한 경로

기존 Python3.14 64비트 커널의 ctypes에서 Windows kernel32의 Process Snapshot API와 설치된 `C:/Program Files (x86)/Windows Kits/10/Debuggers/x64/dbghelp.dll`을 사용했다. cdb/procdump 설치나 관리자 권한을 요구하지 않았다.

- 대상 PID17628, 주 스레드36568.
- `OpenProcess(0x410)`: QUERY_INFORMATION와 VM_READ만 요청했다. 쓰기/종료/프로세스 suspend/resume 권한은 요청하지 않았다.
- `QueryFullProcessImageNameW`는 매 샘플에서 지정된 `dinobot/runtime/bun-windows-x64-baseline/bun.exe`와 정확히 일치했다.
- `PssCaptureSnapshot(0x180, 0x100003)`: THREADS + THREAD_CONTEXT, AMD64 CONTROL + INTEGER. VA_CLONE/VA_SPACE/handle payload/메모리 덤프 플래그는 사용하지 않았다.
- 최초 캡처는 스레드45개, 주 스레드 컨텍스트1232바이트를 반환했다. 컨텍스트 원시 바이트나 일반 레지스터 값은 파일로 저장하지 않았다.
- `PssWalkSnapshot(PSS_WALK_THREADS=3)`에서 얻은 RIP/RSP/RBP를 로컬 컨텍스트 복사본의 `StackWalk64` 입력으로 사용했다. RSP/RBP와 함수 인자/메모리 내용은 결과에 출력하지 않았다.
- unwind는 최대64프레임이다. 내부 ReadProcessMemory callback은 스택 포인터 이후256KiB 또는 로드된 이미지 영역만 허용하며, 한 읽기128KiB/한 샘플2MiB로 제한했다. 결과에는 읽은 바이트 수와 주소/모듈/심볼 메타데이터만 남겼다.
- 심볼 검색 경로는 로컬 Bun runtime 디렉터리로 고정했다. NT_SYMBOL_PATH와 CodeView 경로를 무시하고 symbol-server 자동 탐색과 UI prompt를 비활성화했다. 네트워크 심볼 다운로드는 사용하지 않았다.
- DebugActiveProcess, SuspendThread, SetThreadContext, 원격 스레드/신호 주입, WPR 세션, 관리자 전환은 사용하지 않았다. 직접 GetThreadContext는 실행 중 스레드의 유효한 컨텍스트를 보장하지 않아 사용하지 않았다.

컨텍스트는 OS 스냅샷이지만 stack memory는 이후 살아 있는 프로세스에서 읽으므로 전체 스택의 원자적 스냅샷이 아니다. 잘린 tail이나 샘플 간 실행 변화가 가능하며, 부분 결과를 완전한 JS 스택으로 취급하지 않는다.

## 관측 시각과 CPU

모든 시각은 UTC다. CPU는 프로세스 수명이 아닌 **스레드36568의 누적 user+kernel CPU초**다.

| 시각 | 주 스레드 CPU초 | 명령 위치/결과 |
| --- | ---: | --- |
| 12:01:25.109712 | 7135.9531 | `ntdll.dll+0x1693d4`, 최초 컨텍스트 캡처 |
| 12:03:32.898298 | 7138.031250 | `ZwRemoveIoCompletionEx+0x14`, 최초 unwind의 첫 프레임만 기록 |
| 12:04:26.350161 | 7138.890625 | 아래 I/O 대기 스택8프레임 |
| 12:04:55.011249 | 7139.406250 | 동일한 I/O 대기 스택8프레임 |
| 12:05:49.280159 | 7140.093750 | `bun.exe+0x2dbdd2c`, 두 번째 반환 주소는 모듈 미확인 |

12:03:32.898298→12:04:55.011249의82.112951초 동안 주 스레드 CPU는1.375초 증가했다. 이 구간은 약1.67%의 한 논리 CPU 사용량이다. 누적 CPU가 증가했다는 사실만으로 지속적인 동기 무한 루프를 증명하지 못한다.

12:04의 두 샘플은 `PssCaptureSnapshot=0`, 캡처 시 SuspendCount=0이었다. 각각 unwind callback443회, 실제 읽기3298바이트, 지정 범위 밖 읽기2회 거절 후 부분 스택으로 종료했다. 마지막 샘플은64회/396바이트/범위 밖 거절0회다.

## 두 번 일치한 주 스레드 스택

| 순서 | 주소 | 모듈/RVA | 해석 |
| --- | --- | --- | --- |
| 0 | `0x7ffd770b93d4` | `ntdll.dll+0x1693d4` | 로컬 export `ZwRemoveIoCompletionEx+0x14` |
| 1 | `0x7ffd7464294f` | `KERNELBASE.dll+0xc294f` | 로컬 export `GetQueuedCompletionStatusEx+0xcf` |
| 2 | `0x7ff67fac44b0` | `bun.exe+0x3544b0` | export `uv_run+0x380`; PE unwind 함수 범위 `[0x354130,0x354c26)` |
| 3 | `0x7ff68071a1c9` | `bun.exe+0xfaa1c9` | 함수 범위 `[0xfa9e80,0xfaa27a)`, 함수명 미확인 |
| 4 | `0x7ff67f8c8a14` | `bun.exe+0x158a14` | 함수 범위 `[0x158430,0x158c8b)`, 함수명 미확인 |
| 5 | `0x7ff67f7a6543` | `bun.exe+0x36543` | 함수 범위 `[0x35c30,0x36785)`, 함수명 미확인 |
| 6 | `0x7ff67f9e3977` | `bun.exe+0x273977` | 함수 범위 `[0x2738a0,0x273a00)`, 함수명 미확인 |
| 7 | `0x7ff67f7863cb` | `bun.exe+0x163cb` | 함수 범위 `[0x14c00,0x16a6e)`, 함수명 미확인 |

함수 범위는 실제 설치 Bun 파일의 PE `.pdata`에서 읽었다. 해당 PE의 machine은0x8664, COFF symbol count는0이다. PDB가 없는 Bun의 임의 내부 주소에 SymFromAddr가 반환한 먼 export 이름을 실제 함수명으로 채택하지 않았다.

12:05:49의 RIP `bun.exe+0x2dbdd2c`는 `.pdata` 함수 범위 `[0x2dbdce0,0x2dbdfe9)` 안이다. 가장 가까운 export와의 간격이 커서 함수명을 부여할 수 없다. 다음 반환 주소 `0xbc365b4418`은 어떤 로드 이미지에도 대응하지 않았고 SymFromAddr는126을 반환했다. 이를 유효한 JS 호출자나 제품 함수로 단정하지 않는다.

## 별도 HTTP 관측과 자연 회복

동시 timeout 대조를 목적으로 시작한 요청은 실제로 즉시 성공했다. 따라서 마지막 native sample을 “실패한 요청이 대기 중인 순간”의 증거로 부르지 않는다.

```text
curl.exe --noproxy "*" --max-time 5 --silent --show-error --output NUL
  --write-out "HEALTH_HTTP=%{http_code} HEALTH_SECONDS=%{time_total}\n"
  http://127.0.0.1:18786/healthz
HEALTH_HTTP=200 HEALTH_SECONDS=0.010929
exit_code: 0
```

모니터 `mon_5KBADZ97Q608661Y`, 세션 `bash_2`의 완료 출력이다. 이어진 별도 `/v1/daemon` GET은 `2026-11-16T12:06:40.830Z`에 HTTP200, PID17628, version0.8.3, startedAt `2026-11-15T13:23:43.649Z`, owner`tui`를 반환했다. busyCount는 응답의 최상위 필드에서 확인되지 않아 현재 값으로 기록하지 않는다. 개인 대화/세션 목록은 조회하지 않았다.

강제 종료·재시작·코드 변경 없이 **같은 PID의 API가 자연 회복됐다**. 이 관측은 앞선 실제5초 timeout을 취소하지 않으며, 영구 수리나 원인 확정도 아니다. 과거 누적 CPU와 quota 로그만으로 지속적인 event-loop starvation을 확정할 수 없다는 추가 증거다.

## 진단 도구의 정정과 정리

- 첫 PssFreeSnapshot에 잘못된 원격 process handle을 주어299가 반환됐다. Microsoft의 로컬 snapshot 소유 계약을 확인한 뒤 같은 snapshot에 GetCurrentProcess를 전달하여0으로 정상 해제했다. 이후 모든 snapshot/marker 해제는0, SymCleanup은True다. 잘못된 첫 cleanup을 성공으로 기록하지 않는다.
- 최초 StackWalk64가 현재 프레임을 다시 반환했을 때 반복으로 오인해 첫 프레임에서 종료했다. 이 진단 반복문만 수정해 다음 두 샘플에서 호출자8프레임을 얻었다. 제품 코드 변경이 아니다.
- 프로세스/스레드 핸들은 finally에서 닫았고 원시 컨텍스트 복사본은 진단 커널 외부로 저장하지 않았다. healthz 관측 모니터와 이전 합성 검사는 모두 종료됐다. 운영 프로세스는 그대로 남겨 두었다.

현재 가능한 범위는 네이티브 주소/모듈/export/unwind 함수 범위다. 이번에 관측한 native 경로를 정확한 JS/TypeScript 호출 위치로 연결할 PDB/JS stack/profiler 정보가 없고 원래5초 timeout과 동시에 지속되는 실패 스택도 확보하지 못했다. 실제 권한 거절 때문에 캡처가 막힌 것은 아니다. 허용되지 않은 inspector 활성화·신호·설치·덤프 export로 이 한계를 우회하지 않았다.

상태: **NATIVE_CAPTURE_SUCCEEDED / REPEATED_IO_WAIT_STACK / SAME_PID_HTTP_RECOVERED / NO_PRODUCT_PATCH / ROOT_CAUSE_UNPROVEN**.

`WRITE_END st_01a1e432`: 진단 산출물과 기존 결과 문서 작성권을 HEAD에 반환한다. 이 근거로 영구 수정이나 지금도 hung라는 결론을 내리지 않는다. HEAD가 이후 운영 작업 전에 최신 상태를 다시 확인한다.
