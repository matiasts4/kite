# Routines Precheck Gates, One-Shot Deadlines & Proactive Look-Around Suggestions

Status: completed
Objective: Extend Kite Code Routines with zero-token deterministic precheck command gates, one-shot and deadline-bounded executions (`oneShot` / `deadlineUnixMs`), PR-watch presets, and a read-only `Look-Around` mode that populates an agent's proactive Suggestions inbox with Accept/Dismiss memory.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Wave 1 delegated subagent (`B4`) on `agent_suggestions.rs`, `routines.rs`, `RoutinesView` components, and `AgentSuggestionsPanel`; followed by parent wiring into `main.rs`, `agents.rs`, `dispatch/mcp.rs`, and `AgentsView.tsx`.
Constraints: Keep existing persisted Routine JSON backwards-compatible; enforce `readOnly` permission policy on `look_around` routines; clean-room terminology only.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_suggestions routines`, `node ./node_modules/vitest/vitest.mjs run src/components/views/routines/RoutinesView.test.tsx src/components/views/agents/AgentSuggestionsPanel.test.tsx`.

---

## Specs

### S1 — Zero-Token Precheck Gates, One-Shot & Deadline Waits (`routines.rs`)
- **Verbatim**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **Behavior**:
  1. Add optional backwards-compatible fields to Routine definitions: `precheckCommand: Option<String>`, `oneShot: bool`, `deadlineUnixMs: Option<i64>`, and `routineMode: Option<String>` (`"standard" | "look_around" | "watch_pr"`).
  2. Before launching an LLM turn when `precheckCommand` is set, execute the shell check inside the resolved workspace cwd (bounded timeout). If exit code != 0, record a run entry with `status: "skipped"` and `"Precheck exited with code N (0 tokens used)"` without starting a turn.
  3. When `oneShot` is `true`, automatically disable the routine (`enabled = false`) once a non-skipped run completes.
  4. When `deadlineUnixMs` is set and `now >= deadlineUnixMs`, automatically disable expired routines during scheduler evaluation or execution and record an expiration note.
- **Checks**: Rust unit tests covering precheck exit 0 vs non-zero skip, `oneShot` auto-disable, and `deadlineUnixMs` expiry.

### S2 — Look-Around Read-Only Sweeps & Suggestions Store (`agent_suggestions.rs`)
- **Behavior**:
  1. Persist suggestions per agent under `<agents_root>/<agent_id>/suggestions.json` (`id`, `agentId`, `title`, `why`, `ask`, `link`, `workspaceId`, `sourceRoutineId`, `status`, timestamps) plus `dismissedTitles` suppression memory.
  2. When a routine has `routineMode == "look_around"`, enforce `permissionMode = "readOnly"`, inject dismissed-title suppression rules + structured suggestion markers (`build_look_around_instruction_suffix`), and extract new suggestions automatically upon run completion while skipping previously dismissed titles.
  3. Expose Tauri commands `list_agent_suggestions`, `create_agent_suggestion`, `accept_agent_suggestion`, `dismiss_agent_suggestion`, and `clear_dismissed_suggestions`, plus MCP `kite_agent_suggest`.
- **Checks**: Rust tests verifying dismissed title suppression, suggestion parsing, and accept/dismiss state transitions.

### S3 — Routine Controls & Agent Suggestions Panel UI
- **Behavior**:
  1. Update `RoutineEditorDrawer.tsx`, `RoutineCard.tsx`, and `RoutinesView.tsx` to configure `Mode` (`Standard`, `Look Around`, `Watch PR`), `Precheck command`, `Run once`, and `Deadline`, displaying compact badges on cards.
  2. Create `AgentSuggestionsPanel.tsx` showing pending suggestions (`Title`, `Why`, optional `Link`, `Start in chat`, `Dismiss`) and `Clear dismissed memory` button.
- **Checks**: `RoutinesView.test.tsx` and `AgentSuggestionsPanel.test.tsx`.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 1 & item 4 (routine schema backwards compatibility & scheduler execution gating)`, Route: `delegated (Wave 1 subagent B4)`): Created `src-tauri/src/agent_suggestions.rs` (with snake_case/camelCase normalization and `"kite:agent-suggestions-changed"` emission), extended `src-tauri/src/routines.rs` (precheck, oneShot, deadlineUnixMs, look_around enforcement, and `autonomous_outer_wait_timeout` alignment), and verified Rust tests (`agent_suggestions` + `routines::tests` passed in `97/97` Cargo run).
- [x] **T2** (`S3`, Risk: `none`, Route: `delegated (Wave 1 subagent B4)`): Updated `src/components/views/routines/` (`types.ts`, `RoutineEditorDrawer.tsx`, `RoutineCard.tsx`, `RoutinesView.tsx`, `RoutinesView.test.tsx`), created `src/lib/ipc/agentSuggestions.ts`, `AgentSuggestionsPanel.tsx`, `agent-suggestions.css`, `AgentSuggestionsPanel.test.tsx`, and verified Vitest (`RoutinesView.test.tsx` + `AgentSuggestionsPanel.test.tsx`: passed in `17 files / 100 tests`).
- [x] **T3** (`S1, S2, S3`, Risk: `item 3 (new IPC commands & MCP suggestion tool)`, Route: `inline (parent shared integration)`): Registered suggestion commands in `main.rs`, added `kite_agent_suggest` in `dispatch/mcp.rs` + docs in `dispatch/cli/docs.rs`, wired live `Suggestions` tab, `Start in chat`, and event bridge in `useAppGlobalEvents.ts` + `AgentsView.tsx`, and passed consolidated Tier 3 `verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`).

---

## Log

- **L1 (2026-11-28 — User Authorization)**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **L2 (2026-11-28 — Hardening & Unit/Static Reconciliation)**:
  - Reconciled with `odd/tasks/agents-v4-fixes-and-live-control.md` (`T3` live suggestions events + Routines CTA, `T5` event bridge, `T6` `autonomous_outer_wait_timeout` alignment). All unit/Cargo/static checks passed; `T3` remains open strictly for live Desktop CDP `verify:gate`.
- **L3 (2026-12-08 — Consolidated Tier 3 Gate PASS & Independent Visual Verifier Closeout on `T3`)**:
  - Verified live via consolidated Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`, `consoleErrors=0, pageErrors=0`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a` & `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`). Closed `T3 [x]` and marked `Status: completed`.
  - **Risk:** `Risk: none (consolidated Tier 3 verification gate closeout)`.
