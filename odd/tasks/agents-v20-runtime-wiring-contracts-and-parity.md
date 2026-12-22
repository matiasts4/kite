# Autonomous Agents v20: Runtime Wiring, MCP/CLI Parity, GitHub Templates & Mobile RPC Bridge

- **Slug**: `agents-v20-runtime-wiring-contracts-and-parity`
- **Status**: `completed`
- **Module**: Autonomous Agents Runtime, MCP/CLI, Templates/Reconciliation, Routines/Memory/Groups UI, Remote Gateway (`src-tauri/src/agent_items/`, `src-tauri/src/agent_mind/`, `src-tauri/src/routines/`, `src-tauri/src/chat/`, `src-tauri/src/dispatch/`, `src-tauri/src/dispatch_wire/`, `src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_reconcile.rs`, `src-tauri/src/remote/`, `src/components/views/routines/`, `src/components/views/agents/`, `scripts/e2e/specs/agents-routines.e2e.mjs`)
- **Scope Tier**: Tier 3 (Multi-Module Runtime Wiring, Public MCP/CLI/IPC/RPC Contracts, Template/Prompt Reconciliation v20, Frontend UI & Desktop CDP E2E Alignment)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `yes — wires AgentWorkLink recording/settlement, PR Watch registration/evaluation, First-Run setup-notes.json lifecycle, Close Guard active once-wait check, usage-limit wait/resume, and Re-Add Guard owner-edit tracking into live runtime; extends kite_agent_items and kite_routine MCP/CLI schemas; adds concise runtime reliability contract to compiled agent prompts; upgrades 5 templates (pr-diff-reviewer, ci-health-monitor, issue-repro-triager, autonomous-delivery-watchdog, git-steward) with GitHub suggestedEvents and TS catalog parity; fixes install_agent_template_at contract version stamping; bumps AGENT_CONTRACT_VERSION (19 -> 20) and repairs v18 assertions in agent_reconcile_tests.rs; verified via npm run verify:agent-contracts.`
- **Risk**: `item 1 (persisted work-links, PR watches, setup-notes, re-add guard tombstones, and linkedItemId on routines), item 2 (GitHub CLI hidden_command hygiene and authorized path boundaries), item 3 (new start_pr_watch IPC, extended kite_agent_items & kite_routine MCP/CLI schemas, additive mobile/remote RPC methods, AGENT_CONTRACT_VERSION 20), item 4 (concurrent turn settle / subagent lifecycle work-link updates and memory write race safety), item 6 (Tier 3 verification across Rust tests, Vitest, verify:ipc, verify:design, verify:agent-contracts, behavioral evals, and Desktop CDP E2E + visual review).`
- **Test runner**: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_reconcile::tests:: agent_templates::tests:: agent_items:: agent_mind:: routines:: dispatch::cli:: dispatch::mcp:: remote::agent_cockpit_rpc::`, `npx tsc --noEmit`, `npx vitest run src/components/views/routines/RoutinesView.test.tsx src/components/views/agents/AgentMemoryTab.test.tsx src/components/views/agents/AgentGroupChatView.test.tsx src/components/views/agents/AgentControlPanel.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node --test scripts/evals/agents/grader.test.mjs`, `node scripts/evals/agents/runner.mjs --offline`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT introduce breaking changes to any existing Kite Mobile RPC methods (`agent.list`, `agent.items.list`, `agent.items.answer`, `routine.*`, `subagent.*`, `swarm.*`).
- Does NOT edit external client repositories outside the active `kite` workspace.
- Does NOT exceed the `<= 1,000`-line limit on new modules or regress any `legacyFileLineBaselines` ratchet entry in `scripts/quality/gate.config.json`.
- Does NOT weaken Global E-STOP, Trust Ladder, Hard Budgets, Circuit Breakers, or clean-room public-ODD hygiene.

---

## Specs

### S1 — P0 Backend Runtime Wiring Closures (`agent_items/`, `routines/`, `chat/`, `agent_mind/`, `agent_templates.rs`)
- **Verbatim**:
  > "a mi parecer, tenemos que realizar unas validación de si es que la parte de agentes está correctamente actualizada con respecto a sus configuraciones. Y templates, y bueno, todo básicamente, porque bueno, se hicieron las modificaciones, modificaciones en código, pero tal vez son los perfiles de cada agente y demás. Entonces la idea sería mantener actualizada esa parte. Y también la parte mobile. Aunque no creo que choque tanto con eso, las cosas que hemos desarrollado en estos últimos días. Em, pero igualmente no es malo hacerle una revisión."
  > "Eh, sí, la idea sería, no lo sé. Si es que crear un nuevo ODD con respecto a esto o. Eh, crear. O sea, o actualizar los otros, pero bueno, continuamos con absolutamente todo."
- **Behavior**:
  1. **Close Guard active wait wiring**: Replace the hardcoded `|_id| false` closure in `src-tauri/src/agent_items/mutations.rs` with `crate::routines::active_once_wait_for_item` (guarded appropriately in unit tests only when mocking is needed, with a dedicated integration test proving an active one-shot wait blocks closing unless `force: true` + `forceReason`).
  2. **Live `AgentWorkLink` recording & completion**: Persist an active `AgentWorkLink` when a child subagent spawns from an agent thread (`chat/subagents/spawn.rs` -> `agent_items::record_work_link_for_subagent_spawn`) and mark it `completed` when that child subagent settles (`chat/subagents/lifecycle.rs` -> `agent_items::complete_work_link_for_subagent`).
  3. **PR Watch registration & event evaluation**: Add `register_pr_watch_at`, `#[tauri::command] pub fn start_pr_watch` (registered in `main.rs`), and `process_github_event_for_pr_watches_at` in `routines/pr_watch.rs`; invoke PR watch evaluation from `routines/github_events.rs` when GitHub events arrive; persist optional `linkedItemId` on `routines/commands.rs` `create_routine` / `update_routine`.
  4. **First-Run `setup-notes.json` lifecycle & contract stamp**: Call `write_setup_notes_at` during `install_agent_template_at` (`agent_templates.rs`) for newly installed templates with setup steps/routines, call `mark_setup_notes_completed_at` on first settled agent turn (`chat/runtime/settle.rs`), and stamp `reconciled_contract_version: Some(crate::agent_reconcile::AGENT_CONTRACT_VERSION)` instead of `AGENT_TEMPLATE_CATALOG_VERSION`.
  5. **Automatic `usage-limit` wait/resume**: Wire `set_usage_limit_wait_for_thread_at` on quota exhaustion (`quota_snapshot` in `chat/runtime/settle.rs`) and `clear_usage_limit_wait_for_thread_at` on subsequent successful turn settlement for agent threads.
  6. **Re-Add Guard owner-edit hook on `AgentMemoryTab` saves**: Record owner-deleted lines via `record_owner_memory_edit_at` inside `write_agent_memory_at_with_budget` (`agent_mind/memory.rs`) whenever `target == "memory"`.
- **Checks**: Batched Rust tests across `agent_items::`, `agent_mind::`, `routines::`, `agent_templates::tests::`.

### S2 — MCP & CLI Agent Tool Parity (`dispatch/mcp/`, `dispatch/cli/`, `dispatch_wire/`)
- **Behavior**:
  1. Extend `kite_agent_items` schema & handler (`dispatch/mcp/schemas/services.rs`, `handlers/ops.rs`) with `force`, `force_reason`, `snooze_preset`, `snooze_until_unix_ms`, `linked_dispatch_id`, and read actions `list_work_links` & `list_journal`.
  2. Extract `src-tauri/src/dispatch/cli/parse_routine.rs` from `parse_cmd.rs` (shrinking `parse_cmd.rs` below its `5,255`-line ratchet) and extend `AgentCommand::RoutineCreate`, `dispatch_wire/server.rs`, `services.rs`, and `handlers/tasks.rs` so `kite_routine` supports `once` (`--once`), `deadline_unix_ms` (`--by`), `linked_item_id` (`--linked-item-id`), `cron_expr` (`--cron`), `event_kind` (`--event-kind` including the 4 `on_github_*` events), `precheck_command` (`--precheck`), `precheck_expect` (`--precheck-expect`), `routine_mode` (`--mode`), plus direct PR Watch actions `watch_pr`, `list_pr_watches`, and `pause_pr_watch`.
- **Checks**: `cargo test --bin kite-code -- --test-threads=1 dispatch::cli:: dispatch::mcp::`.

### S3 — Compiled Runtime Contract, GitHub-Aware Templates & Contract v20 Reconciliation
- **Behavior**:
  1. Add concise, cache-stable `src-tauri/src/agent_mind/runtime_contract.rs` appended into `stable_prefix` in `agent_mind/memory.rs` (keeping `memory.rs <= 4,039` lines) instructing agents on workspace boundaries, steering existing `AgentWorkLink` workers, Close Guard + Snooze, one-shot waits / GitHub events / PR Watch caps, monthly work journal, Re-Add Guard, and mission-based subagent `title`/`titles`.
  2. Upgrade 5 templates (`pr-diff-reviewer` v3, `ci-health-monitor` v3, `issue-repro-triager` v3, `autonomous-delivery-watchdog` v3, `git-steward` v6) in `src-tauri/src/agent_templates.rs` and mirror 1:1 in `src/components/views/agents/agentTemplatesCatalog.ts` (`<= 2,182` lines) with matching `on_github_*` entries in `suggested_events`.
  3. Bump `AGENT_CONTRACT_VERSION` from `19` to `20` in `src-tauri/src/agent_reconcile.rs`, fix the stale `== 18` assertions in `src-tauri/src/agent_reconcile_tests.rs` (L2999, L3130, L3393), and pass `npm run verify:agent-contracts`.
- **Checks**: `npm run verify:agent-contracts`, `cargo test --bin kite-code -- --test-threads=1 agent_reconcile::tests:: agent_templates::tests::`.

### S4 — Frontend UI Wiring (Routines GitHub/Once, Memory Journal & Group Cascade Stop)
- **Behavior**:
  1. Extend `RoutineEventKind` (`src/components/views/routines/types.ts`) with the 4 `on_github_*` event kinds and `once?: boolean`; extract `src/components/views/routines/routineEditorConfig.ts` so `RoutineEditorDrawer.tsx` shrinks well below `2,424` lines; expose localized GitHub event options and a one-shot wait (`once`) toggle wired through `RoutinesView.tsx` and EN/ES i18n bundles.
  2. Add `src/components/views/agents/sections/AgentJournalSection.tsx` consuming `listAgentJournalEntries` and mount it in `AgentMemoryTab.tsx` (keeping `AgentMemoryTab.tsx <= 2,234` lines).
  3. Wire `stopAgentGroupCascade` and `replyMode` (`mentions | all | lead`) controls in `AgentGroupChatView.tsx` and `AgentGroupCreateModal.tsx`, and add `startPrWatch` typed IPC wrapper in `src/lib/ipc/agentItems.ts`.
- **Checks**: `npx tsc --noEmit`, `npx vitest run src/components/views/routines/RoutinesView.test.tsx src/components/views/agents/AgentMemoryTab.test.tsx src/components/views/agents/AgentGroupChatView.test.tsx`.

### S5 — Mobile / Remote Gateway Additive Parity (`src-tauri/src/remote/`)
- **Behavior**:
  1. Add `src-tauri/src/remote/agent_cockpit_rpc.rs` (keeping `rpc.rs <= 3,978` lines) exposing additive, backwards-compatible mobile/remote RPCs: `agent.cockpit.summary`, `agent.items.update`, `agent.work_links.list`, `agent.pr_watches.list`, `agent.pr_watches.start`, `agent.pr_watches.pause`, `agent.journal.list`, `agent.groups.list`, `agent.groups.messages`, `agent.groups.post`, `agent.groups.stop_cascade`.
  2. Bridge `kite:agent-items-changed` and `kite:agent-group-updated` into `src-tauri/src/remote/events.rs` (keeping `events.rs <= 1,753` lines) so connected mobile clients receive real-time cockpit and group updates.
- **Checks**: `cargo test --bin kite-code -- --test-threads=1 remote::agent_cockpit_rpc::`.

### S6 — Desktop E2E Alignment & Full Tier 3 Closeout
- **Behavior**:
  1. Align `scripts/e2e/specs/agents-routines.e2e.mjs` with ODD-3's removal of the legacy seeded Orion profile and the new Cockpit-by-default view, unblocking `T11` of `autonomous-agents-reliability-cockpit-and-github-workflows.md` and `T5` of `agent-cockpit-and-calm-sidebar-rows.md`.
  2. Pass all automated static/unit/Rust/contract/eval/sanitizer gates, run `simplify-code` pre-review pass, and execute Desktop CDP E2E + visual verification (`1366x840` & `960x680`).
- **Checks**: `npm run verify:gate -- --tier large` (or targeted Desktop E2E + PNG review) + `node .kite/sanitizer/audit-references.mjs --check`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 2, item 4`, route: `subagent:backend`): Wire Close Guard `active_once_wait_for_item`, live `AgentWorkLink` spawn/settlement hooks, `start_pr_watch` + `process_github_event_for_pr_watches`, `linkedItemId` routine persistence, `mark_setup_notes_completed_at`, and `usage-limit` wait/resume in `agent_items/`, `routines/`, `chat/subagents/`, and `chat/runtime/settle.rs`.
- [x] **T2** (`S2`, Risk: `item 3`, route: `subagent:backend`): Extend `kite_agent_items` and `kite_routine` MCP schemas/handlers, extract `dispatch/cli/parse_routine.rs` (shrinking `parse_cmd.rs <= 5,255`), and wire full `RoutineCreate` fields + PR Watch actions in `dispatch_wire/server.rs`.
- [x] **T3** (`S1, S3`, Risk: `item 3`, route: `subagent:hunter`): Add `agent_mind/runtime_contract.rs`, wire Re-Add Guard owner-edit tracking in `write_agent_memory_at_with_budget`, wire `write_setup_notes_at` + `AGENT_CONTRACT_VERSION` stamping in `install_agent_template_at`, upgrade 5 GitHub-aware templates in Rust + `agentTemplatesCatalog.ts`, bump `AGENT_CONTRACT_VERSION` to `20`, and fix `agent_reconcile_tests.rs`.
- [x] **T4** (`S4`, Risk: `item 6`, route: `subagent:frontend`): Extract `routineEditorConfig.ts`, add 4 `on_github_*` events + `once` toggle to `RoutineEditorDrawer`/`RoutinesView` + EN/ES i18n, add `AgentJournalSection` to `AgentMemoryTab`, wire `stopAgentGroupCascade` & `replyMode` in `AgentGroupChatView`/`AgentGroupCreateModal`, and add `startPrWatch` IPC wrapper + Vitest tests.
- [x] **T5** (`S5`, Risk: `item 3`, route: `subagent:backend`): Add `src-tauri/src/remote/agent_cockpit_rpc.rs` with 11 additive mobile/remote RPC methods + unit tests, delegate cleanly from `remote/rpc.rs` (`<= 3,978`), and bridge `agent-items-changed`/`agent-group-updated` in `remote/events.rs` (`<= 1,753`).
- [x] **T6** (`S1–S5`, Risk: `item 3, item 6`, route: `inline`): Register `routines::start_pr_watch` in `src-tauri/src/main.rs`, run batched Wave 1 Rust `cargo check --bins` + targeted `cargo test`, `npx tsc --noEmit`, Vitest suites, `verify:agent-contracts`, `verify:ipc`, `verify:design`, offline behavioral evals, and sanitizer audit.
- [x] **T7** (`S6`, Risk: `item 6`, route: `inline`): Align `scripts/e2e/specs/agents-routines.e2e.mjs` with ODD-3 & Cockpit default, complete `simplify-code` pass, run Desktop CDP E2E + visual PNG review (`1366x840` & `960x680`), and close this ODD plus linked open E2E tasks in `autonomous-agents-reliability-cockpit-and-github-workflows.md` and `agent-cockpit-and-calm-sidebar-rows.md`.

---

## Log

- **L1 (2026-12-21 — Verbatim builder authorization)**:
  > "Okey, mira, recientemente estuvimos modificando bastante y avanzando bastante en toda la parte de agentes, copiando un poco de [redacted]. Básicamente la parte de bots. Eh, el cómo manejan sus agentes, y demás. Ahora me gustaría llegar a probar incluso todo el sistema. ¿Qué hemos desarrollado hasta ahora? Pero para eso, a mi parecer, tenemos que realizar unas validación de si es que la parte de agentes está correctamente actualizada con respecto a sus configuraciones. Y templates, y bueno, todo básicamente, porque bueno, se hicieron las modificaciones, modificaciones en código, pero tal vez son los perfiles de cada agente y demás. Entonces la idea sería mantener actualizada esa parte. Y también la parte mobile. Aunque no creo que choque tanto con eso, las cosas que hemos desarrollado en estos últimos días. Em, pero igualmente no es malo hacerle una revisión."
  > "Eh, sí, la idea sería, no lo sé. Si es que crear un nuevo ODD con respecto a esto o. Eh, crear. O sea, o actualizar los otros, pero bueno, continuamos con absolutamente todo."
  - Audited full Agents v19 stack and remote gateway; identified 6 P0 runtime wiring/test gaps, P1 MCP/CLI/template/prompt/Routines-UI gaps, additive remote/mobile RPC parity gaps, and open Desktop E2E alignment. Created dedicated clean-room ODD `agents-v20-runtime-wiring-contracts-and-parity` and launched parallel Wave 1 workers (`T1`–`T5`) with strict disjoint file ownership.
- **L2 (2026-12-21 — Completed & Tier 3 Verified)**:
  - **Implemented (`T1`–`T5`)**:
    - P0 backend runtime hooks wired (`active_once_wait_for_item` in Close Guard, live `AgentWorkLink` spawn/settlement in `chat/subagents/{spawn,lifecycle}.rs`, `start_pr_watch` IPC + GitHub events -> PR watch evaluation, `linkedItemId` routine persistence, First-Run `setup-notes.json` creation/completion + `AGENT_CONTRACT_VERSION` stamping, automatic `usage-limit` wait/resume in `chat/runtime/settle.rs`, and Re-Add Guard owner-edit tracking on `MEMORY.md` saves).
    - Extended `kite_agent_items` and `kite_routine` MCP/CLI/wire contracts (`parse_routine.rs` extracted, shrinking `parse_cmd.rs` to 5,138L <= 5,255 baseline) + matching stubs in `src-tauri/src/bin/kite.rs`.
    - Added cache-stable `agent_mind/runtime_contract.rs` (`1,102 chars`, `96%` stable prefix verified live in `Prompt Footprint`), upgraded 5 GitHub-aware templates (`pr-diff-reviewer` v3, `ci-health-monitor` v3, `issue-repro-triager` v3, `autonomous-delivery-watchdog` v3, `git-steward` v6) in Rust + TS catalog, bumped `AGENT_CONTRACT_VERSION` to `20`, and repaired stale assertions in `agent_reconcile_tests.rs` and `agent_templates_tests.rs`.
    - Wired Frontend UI: 4 `on_github_*` events + `once` toggle in `RoutineEditorDrawer`/`RoutinesView` (EN/ES i18n, extracted `routineEditorConfig.ts`), `AgentJournalSection` + `agent-journal.css` in `AgentMemoryTab`, `stopAgentGroupCascade` & `replyMode` (`SelectMenu`) in `AgentGroupChatView`/`AgentGroupCreateModal`, `startPrWatch` IPC wrapper, and fixed real Memory sub-tab bar overlap (`Graph` vs `0 of 2.8k`) in `src/components/views/agents/agent-home.css` caught during visual QA.
    - Added `src-tauri/src/remote/agent_cockpit_rpc.rs` (11 additive mobile/remote RPCs) + bridged `kite:agent-items-changed` & `kite:agent-group-updated` in `src-tauri/src/remote/events.rs`.
  - **Observed Verification Evidence (ALL PASS)**:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` -> **PASS** (`kite` + `kite-code`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agent_reconcile::tests:: agent_templates::tests:: agent_items:: agent_mind::readd_guard:: agent_mind::journal:: agent_mind::first_run:: agent_mind::runtime_contract:: routines::pr_watch:: routines::github_events:: routines::once_wait:: dispatch::cli:: dispatch::mcp:: remote::agent_cockpit_rpc::` -> **142 passed; 0 failed** (`1 ignored`).
    - `npx tsc --noEmit` -> **PASS** (0 errors).
    - `npx vitest run src/components/views/routines/RoutinesView.test.tsx src/components/views/agents/AgentMemoryTab.test.tsx src/components/views/agents/AgentGroupChatView.test.tsx src/components/views/agents/AgentControlPanel.test.tsx src/components/views/agents/AgentTemplatesGallery.test.tsx` -> **5/5 files, 54/54 tests PASS**.
    - `npm run verify:ipc` -> **PASS** (`Registered: 753 | Rust #[tauri::command]: 754 | Zero new broken IPC contracts`).
    - `npm run verify:agent-contracts` -> **PASS** (`Rust: 28 templates, 18 skills, 5 starters | TS: 28 templates, 18 skills`).
    - Scoped `verify-design.mjs` across all 32 touched/created files (`agent-home.css` -> `0 errors, 0 warnings`) -> **PASS** (`Errors: 0`).
    - `npm run verify:quality:test` -> **46/46 PASS**; `node --test scripts/evals/agents/grader.test.mjs` -> **20/20 PASS**; `node scripts/evals/agents/runner.mjs --offline` -> **14/14 PASS** (Wilson 95% CI `[78.5%, 100.0%]`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> **AUDIT CLEAN** (`1,074 files, 0 leaks`).
    - Desktop CDP E2E (`KITE_E2E_BIN=src-tauri\target\debug\deps\kite_code.exe npm run verify:desktop:e2e -- --spec agents-routines`) -> **PASS (`1/1 passed, 0 failed`, `consoleErrors=0, pageErrors=0`)**, including ODD-6 Cockpit-by-default, in-place right-rail Settings Drill-In, v20 Monthly Work Journal, Memory sub-tab overlap guard (`assertNoSiblingOverlap`), and `routine-editor-once-toggle`.
    - Independent Tier 3 Visual Verifier (`scout` subagent `thread:35b43918-2d58-4c75-97f5-5db3cba74ca8`) inspected all 28 PNGs at `1366x840` and `960x680` + re-verified fixed `01d4-agent-memory-journal-1366x840.png` -> **VERDICT: `APPROVED`**.
