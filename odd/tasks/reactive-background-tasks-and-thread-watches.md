# Reactive Background Tasks, Persistent Thread/Teammate/Process Watches & Compact Tasks Popover

Objective: Unify reactive completion tracking for launched top-level threads, teammate dispatches, subagents, watched terminal sessions, and hidden background shell processes in SQLite (`background_tasks`), fix stale `any_signal` premature returns in `kite_subagent_wait(children="any")`, expose `watch`/`unwatch` and `kite_bg_task` tools, and mount a compact pill + upward micro-popover above `ChatComposer` in Thread and Agents modes.
Status: in_progress
Module: agents-and-orchestration
Branch: `feat/agents-platform-v4`
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code background_tasks::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::policy::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::cli::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::cli_wire::mcp::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch_wire::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::runtime:: -- --test-threads=1`, `npx vitest run src/components/views/chat/BackgroundTasksPill.test.tsx src/components/views/chat/SingleThreadPane.test.tsx`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --rebuild-rust --continue-on-error`.

---

## Specs

- **S1 — Persistent `background_tasks` SQLite Store, Hidden Background Process Runner & Lifecycle Hooks**:
  - Verbatim:
    > "no todo lo espera correctamente, por ejemplo, puede lanzar correctamente a otros e-agentes o threads. Pero como tal, no los espera. En cambio, si es que son subagentes. Eso sí, claramente las espera y es como reactivo ante. su término. Pero claro, tenemos que mejorar eso de poder esperar los trials o cosas por el estilo, ya que algunos agentes pueden lanzar estos. Y así no quedamos colgados."
    > "Sí, creo que también podríamos abarcar eso de los procesos en segundo plano ya que, son algo importante al fin y al cabo."
  - Behavior:
    1. Add `background_tasks` table and indexes (`idx_bg_tasks_owner_status`, `idx_bg_tasks_target`) to `SCHEMA_SQL` in `src-tauri/src/persist.rs`.
    2. Implement `src-tauri/src/background_tasks/process.rs` with `spawn_managed_process`, `read_process_tail` (bounded 16 KB UTF-8 tail buffer), `stop_managed_process` (tree kill via hidden `taskkill /PID /T /F` on Windows + child kill), and `is_process_running`, strictly using `crate::hidden_exec::hidden_command(...)` with zero raw `Command::new`.
    3. Implement `src-tauri/src/background_tasks/mod.rs` with SQLite-backed CRUD (`register_watch`, `spawn_background_process`, `list_tasks_for_owner` merging `subagentRuns` without duplication, `read_task_detail`, `stop_task`, `unwatch_task`, `clear_completed_tasks`) and `reconcile_on_startup()` invoked on app startup.
    4. Hook `crate::background_tasks::on_thread_state_changed(&thread_id)` from `src-tauri/src/chat/runtime/settle.rs` (and pending-approval state updates in `pipeline.rs`), and `crate::background_tasks::on_terminal_exited(session_id, code)` from `src-tauri/src/terminal/lifecycle.rs`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code background_tasks::` and `npm run verify:design`.

- **S2 — Reactive Wakeup Engine (`on_each` / `on_all` Barrier) & Stale `any_signal` Wait Fix**:
  - Verbatim:
    > "pueda lanzar correctamente a otros e-agentes o threads. Pero como tal, no los espera. En cambio, si es que son subagentes. Eso sí, claramente las espera y es como reactivo ante. su término."
  - Behavior:
    1. When a watched target transitions to `waiting` (blocked on approval) or `error`, wake its owner thread immediately regardless of `wake_policy` (unless `wake_policy == "none"`).
    2. When a watched target settles (`done` / `stopped`), wake immediately for `on_each`, or wait until all siblings in the same `(owner_thread_id, batch_group)` settle for `on_all` before delivering one consolidated `[kite from="..."]` digest on a background worker thread without holding locks, deduplicated via `last_notified_status` and preserving `outlive: true`.
    3. Fix `evaluate_wait` (`src-tauri/src/dispatch/policy/ops/control.rs`) and `Service::wait` (`src-tauri/src/dispatch/policy/ops/send.rs`) so `any_signal` and `report_arrived` do not remain latched `true` after a prior `wait(children="any")` settles and cause premature returns while newly spawned children are still `Working`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code background_tasks::` and `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::policy::`.

- **S3 — Agent MCP & CLI Surface (`kite_thread`, `kite_teammate`, `kite_bg_task`)**:
  - Verbatim:
    > "lanzar procesos o tareas, más, más que nada, se llaman tasks. Las lanza y quedan como en segundo plano."
  - Behavior:
    1. Extend `kite_thread` (`src-tauri/src/dispatch/mcp.rs`, `cli/types.rs`, `cli/parse_cmd.rs`, `dispatch_wire/server.rs`) so `launch` defaults `watch = true` for thread-context callers (supporting `watch`, `wake_policy`, `batch_group`, `label`, returning `watched`, `taskId`, `wakePolicy`, `reactiveHint` and registering `outlive: true` watches) and adds `watch` / `unwatch` actions.
    2. Extend `kite_teammate` `send` with optional `watch` (default `true` for thread-context callers) to watch the recipient teammate's thread reactively.
    3. Add `kite_bg_task` (`run`, `list`, `read`, `stop`, `watch`, `unwatch`) enforcing `"shell"` policy for `run` and `"thread"` policy for read/watch/stop actions, plus CLI docs in `src-tauri/src/dispatch/cli/docs.rs`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::cli::`, `dispatch::cli_wire::mcp::`, and `dispatch_wire::`.

- **S4 — Tauri IPC Bridge & Compact Composer Background Tasks Pill + Micro-Popover**:
  - Verbatim:
    > "Te dice cuántas acumuladas llevas si es que tú le haces clic. Te abre como un pequeño menú desplegable. El cual te dice, por ejemplo, si quieres finalizarlas. No es como un menú grande, sino que es algo bien pequeñito."
  - Behavior:
    1. Expose Tauri commands `list_thread_background_tasks`, `stop_background_task`, `unwatch_background_task`, and `clear_completed_background_tasks` in `src-tauri/src/chat_commands/background_tasks_cmd.rs` + `src-tauri/src/main.rs`, and emit `"kite:background-tasks-updated"` live events.
    2. Create typed frontend IPC wrappers (`src/lib/ipc/backgroundTasks.ts`, re-exported from `src/lib/ipc/index.ts`) and bilingual EN/ES messages (`src/lib/i18n/messages/backgroundTasks.ts`).
    3. Create `src/components/views/chat/BackgroundTasksPill.tsx` + `src/components/views/chat/styles/background-tasks-pill.css` adhering strictly to `AGENTS.md` §1–§2 (`--control-radius`, `--card-radius`, `26px`/`28px` control heights, semantic CSS vars, zero silent catches) and mount above `QueuedRunsControl` / `ChatComposer` in both `SingleThreadPane.tsx` and `AgentChatShell.tsx`: hidden when 0 tasks, compact live count pill when `>= 1`, small upward portaled popover listing rows with kind badge, title, status/elapsed, Open/Preview output, Stop, Unwatch, and Clear finished / Stop all active.
  - Checks: `npx vitest run src/components/views/chat/BackgroundTasksPill.test.tsx src/components/views/chat/SingleThreadPane.test.tsx src/components/views/agents/AgentChatShell.test.tsx`, `npx tsc --noEmit`, `npm run verify:ipc`, and `npm run verify:design`.

- **S5 — Tier 3 Quality Gate, Clean-Room Sanitizer & Visual Verification**:
  - Behavior: Verify full Rust build, IPC parity, design token compliance, clean-room audit (`[AUDIT CLEAN]`), Desktop CDP E2E (`verify:gate -- --rebuild-rust` or scoped E2E specs if concurrent browser edits conflict), and independent read-only visual inspection at `1366x840` and `960x680`.

---

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 1, item 4 (new SQLite background_tasks table, hidden process handles & cross-thread wakeup locking)`, route: `delegated (Worker A)`): Implement `src-tauri/src/background_tasks/` (`mod.rs`, `process.rs`, `tests.rs`), add SQLite schema in `persist.rs`, and hook `terminal/lifecycle.rs` & `chat/runtime/settle.rs` with unit tests.
- [x] **T2** (`S2`, `S3`, Risk: `item 3 (shared dispatch policy, AgentCommand CLI parser, and kite_thread/kite_teammate/kite_bg_task MCP schemas)`, route: `delegated (Worker B)`): Fix `any_signal` / `report_arrived` latch in `dispatch/policy/ops/control.rs` & `send.rs` with regression test, extend `AgentCommand` / `parse_cmd.rs` / `docs.rs` / `mcp.rs` with `watch`/`unwatch` and `kite_bg_task`.
- [x] **T3** (`S4`, Risk: `none`, route: `delegated (Worker C)`): Build `src/lib/ipc/backgroundTasks.ts`, `src/lib/i18n/messages/backgroundTasks.ts`, `BackgroundTasksPill.tsx`, `background-tasks-pill.css`, and `BackgroundTasksPill.test.tsx` with full interaction tests.
- [x] **T4** (`S1`–`S4`, Risk: `item 2, item 3, item 4 (IPC handler registration, permission enforcement, mid-turn pendingApproval hook, and composer wiring)`, route: `inline`): Create `chat_commands/background_tasks_cmd.rs`, wire `main.rs`, `dispatch_wire/server.rs`, `pipeline.rs`, `src/lib/ipc/index.ts`, `SingleThreadPane.tsx`, `AgentChatShell.tsx`, and add `dispatch_wire::tests` coverage.
- [x] **T5** (`S1`–`S5`, Risk: `item 3, item 4`, route: `inline`): Verified Rust `cargo check --bins` (exit 0), scoped unit tests (`background_tasks::` 8/8, `dispatch::policy::` 29/29, `dispatch::cli::` 56/56, `dispatch::cli_wire::mcp::` 32/32, `chat::runtime::` 141/141 `--test-threads=1`; `dispatch_wire::` 38/39 with 1 pre-existing failure at `tests.rs:3009` from `89ddb54`), focused Vitest (`BackgroundTasksPill.test.tsx` 10/10 + `SingleThreadPane.test.tsx` -> 43/43 pass; `AgentChatShell.test.tsx` had 2 pre-existing i18n label failures at L468/L1504), `tsc --noEmit`, `verify:ipc`, `verify:design`, and `audit-references.mjs --check`.
- [ ] **T6** (`S5`, Risk: `none`, route: `inline + independent verifier`): `npm run verify:gate -- --rebuild-rust --continue-on-error` rebuilt debug `kite-code` (`PASS`) and ran all 8 CDP E2E specs (`test-results/quality-gate/2026-12-08T21-58-28-919Z/report.json`, overall `VERDICT: FAILED` — kept `[ ]` per `AGENTS.md` §4.2). `DESKTOP-SMOKE-01`, `AGENTS-ROUTINES-01`, `THREAD-SEARCH-TITLES-01`, and `UI-LAYOUT-01` passed (`consoleErrors=0, pageErrors=0`). `BROWSER-AGENT-01`, `SETTINGS-TASKS-01`, `THREAD-STREAM-01`, and `ORCH-E2E-01` (pre-existing lazy `SubagentInspectorView` initialization of `sessionThreadActivity.ts` in `RightDock.tsx:97`) failed on issues outside our diff. Independent Visual QA Verifier inspected `1366x840`/`960x680` PNGs (plus `ORCH-E2E-01/FAILURE-state.png` where `• 2 background tasks ^` rendered flush above composer with zero overlap) and issued `Thread/Composer/Compact Layout Verdict: APPROVE` (`Gate Verdict: REJECT` due to overall `report.json: FAILED`).
- [x] **T7** (`S5`, Risk: `none`, route: `inline`): Closed out ODD ledger, persisted Engram architecture memory + session summary, and prepared 1 consolidated QA task proposal (`[QA · Agent] Testear tareas en segundo plano, watches reactivos y popover Tasks`).

---

## Log

- **L1 (2026-12-08)**:
  > "Oye, mira, me gustaría que examinaras unos cuantos chats, por ejemplo, del product owner, del agente me refiero. Para que entiendas un poco el contexto. La idea es que creemos un sistema bastante más robusto. Por ende, quiero que leas la conversación, los prompts que le tiré y demás. Siento que hay cosas que debemos mejorar, por ejemplo eh el esperar los procesos, por ejemplo yo le, incite a este Product Owner que lanzara varios procesos, subagentes, hilos, y muchas cosas. Y bueno, no todo lo espera correctamente, por ejemplo, puede lanzar correctamente a otros e-agentes o threads. Pero como tal, no los espera. En cambio, si es que son subagentes. Eso sí, claramente las espera y es como reactivo ante. su término. Pero claro, tenemos que mejorar eso de poder esperar los trials o cosas por el estilo, ya que algunos agentes pueden lanzar estos. Y así no quedamos colgados. Diré que esos son algunos factores bastante importantes. Algo así como lo hace [external IDE]. También puede, por ejemplo, [external IDE] lanzar procesos o tareas, más, más que nada, se llaman tasks. Las lanza y quedan como en segundo plano. Te dice cuántas acumuladas llevas si es que tú le haces clic. Te abre como un pequeño menú desplegable. El cual te dice, por ejemplo, si quieres finalizarlas. No es como un menú grande, sino que es algo bien pequeñito. Eh ese tipo de cosas. Tenemos que abarcar ahora mismo. Pero claro, quiero que primero entendas el contexto, las tareas que le di, que son varias. ¿Y cómo podemos ir abarcando mejor esto?"
- **L2 (2026-12-08)**:
  > "Sí, creo que también podríamos abarcar eso de los procesos en segundo plano ya que, son algo importante al fin y al cabo. Así que creo que también lo abarquemos todo. Puedes desarrollar lo que utilizamos varios subagentes en paralelo."
- **L3 (2026-12-08)**:
  Implemented the end-to-end reactive background task architecture (`S1`–`S4`) after auditing Product Owner threads `e1b797f2` and `34a2366e` in `kite.sqlite`. Verified Rust check (`cargo check --bins` exit 0 after clearing stale `kite-browser-core` cache), scoped Rust tests (`background_tasks::` 8/8, `dispatch::policy::` 29/29, `dispatch::cli::` 56/56, `dispatch::cli_wire::mcp::` 32/32, `chat::runtime::` 141/141 single-threaded; `dispatch_wire::` 38/39 with 1 pre-existing read-only policy exemption failure at `tests.rs:3009` from `89ddb54`), frontend checks (`tsc --noEmit` exit 0, `BackgroundTasksPill.test.tsx` 10/10 + `SingleThreadPane.test.tsx` -> 43/43; `AgentChatShell.test.tsx` had 2 pre-existing i18n failures at L468/L1504), static gates (`verify:ipc` PASS, `verify:design` 0 errors, `audit-references.mjs --check` `[AUDIT CLEAN]`), and `verify:gate -- --rebuild-rust --continue-on-error` (`test-results/quality-gate/2026-12-08T21-58-28-919Z/report.json`). Desktop CDP E2E passed `DESKTOP-SMOKE-01`, `AGENTS-ROUTINES-01`, `THREAD-SEARCH-TITLES-01`, and `UI-LAYOUT-01` while pre-existing/sibling-WIP specs failed (`BROWSER-AGENT-01`, `SETTINGS-TASKS-01`, `THREAD-STREAM-01`, `ORCH-E2E-01`). Independent Visual QA Verifier visually inspected `1366x840` and `960x680` screenshots (confirming `BackgroundTasksPill` rendered cleanly live in `ORCH-E2E-01/FAILURE-state.png` with zero overlap/overflow and `consoleErrors=0, pageErrors=0`) and returned `Thread/Composer/Compact Layout Verdict: APPROVE` alongside `Gate Verdict: REJECT` per `report.json: FAILED`. Keep `T6` `[ ]` until shared workspace gate blockers outside this ODD are green.
