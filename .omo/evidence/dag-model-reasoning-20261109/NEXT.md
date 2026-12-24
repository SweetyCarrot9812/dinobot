보낼 곳: worker · 전달 시점: send_now
서브에이전트 최대한 사용

# Owner request
User: 'dag 에서도 볼 수 있게 해줘' following request always disclose subagent model and reasoning. Implement visible node-level requested/configured model route and reasoning in Dinobot DAG UI, including /dag detail and compact pane where useful, not just tool JSON. Clarify requested/inherited/unknown, never claim actual provider observation without evidence. No adding non-DAG standalone tasks to graph or runtime/schema workflow redesign. Existing task outside DAG remains outside.

# Exact live source root
C:/Users/tkand/AppData/Local/Packages/OpenAI.Codex_2p2nqsd0c76g0/LocalCache/Local/dinobot/source
Launcher dinobot.cmd uses runtime bun and source/src/main.ts. Existing version0.8.3. Do not modify launchers/config/credentials/providers, install/deploy, Git, daemon restart or unrelated work. TUI code is loaded when client starts; source fix is not current running client acceptance. Do not kill client/daemon or active tasks. Save reload requirement if no safe hot reload.

# Intake evidence and implementation scope
Source root has no AGENTS, src tree search found none; inspect parent guidance as applicable. src/core/ui-contract.ts DagNodeView currently omits route/reasoning; src/core/dag-view.ts projects kind/title/state etc but does not copy plan route/reasoning. src/tui/panes/dag.ts owns compact pane, /dag detail likely src/tui/app.ts and/or src/tui/slash.ts; follow exact consumers (do not change unrelated app code). model/route and reasoning already reside on plan nodes; use existing projection, no redundant persistence. Tests test/dag-view.test.ts,test/tui-dag.test.ts,test/tui-dag-screen.test.ts. Exact allowed product paths: src/core/ui-contract.ts,src/core/dag-view.ts,src/tui/panes/dag.ts,src/tui/app.ts,src/tui/slash.ts and those three tests. Only modify needed ones. Evidence author/ and reviewer/ disjoint under this evidence directory.

# Invariants
Propagate explicit node model route + reasoning without invented values; omitted/inherit must be labelled inherited/unknown accurately not parent config silently substituted. Don't strip provider identity from detail. Non-model nodes/checks cannot be falsely presented as provider-executed children. Pending/running/completed remain truthful. TUI rows obey visibleWidth at narrow/normal widths; terminal escapes/control content sanitization; no row budget/folding/state/race/runtime regressions. Details let user inspect full values even if compact row truncates. Preserve existing CRLF and foreign edits; raw preimage backup and CAS hunks.

# Checks and custody
Writer acquire exact paths before edit, inspect current source dirty status non-destructively + preimage SHA, fresh RAM before heavy run. Existing Bun runtime available ../runtime/bun-windows-x64-baseline/bun.exe relative source parent as launcher shows, determine actual absolute. Run relevant existing three test suites, extra impacted slash tests if needed, typecheck with existing tools. Capture original stdout/stderr/exits/source pins/runtime hashes/start-end. No network installs or new test framework. LSP if in-scope path supported; outside cwd restriction record honestly. Fix regression before report. Independent reviewer checks final bytes and actual tests, not just author's summary; author remains available via native ask reasonable deadline for repair/review completion if workflow allows. Preserve exact own claim release receipts and child cleanup. No restarting shared daemon.

# Outputs
Author save author/RESULT.md + diff/preimages/real run logs. Reviewer save reviewer/RESULT.md, PASS only requested UI scope actually met, distinguish source/test green from already-running client's visible screen. Return <=900 words with absolute paths and exact remaining boundary.

HEAD 반환 문구: saved result path + exact changed paths + actual validation + own claims released.
전달 문구: Implement node model/reasoning display end-to-end across projection and DAG UI, preserving existing runtime and task authority.
