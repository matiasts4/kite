# Per-Agent Work Items, Structured `Needs You` Decision Queue & Roster Signals

Status: completed
Objective: Add a per-agent deliverable tracker (`planned`, `working`, `waiting`, `needs_you`, `done`, `canceled`) with optimistic concurrency, structured quick-reply decision prompts (`question`, `options[]` with `recommended`, `snooze`), and rich left-rail status signals (usage-limit pause badge, hover activity summary, and collapsible child run rows).
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Wave 2 delegated subagent (`B3`) on disjoint `agent_items` + `AgentRoster` surface, wired into `main.rs`, `agents.rs`, `dispatch/mcp.rs`, `ipc/index.ts`, and `AgentsView.tsx` by parent.
Constraints: Clean-room terminology only; preserve all existing `AgentRoster.test.tsx` assertions and hover spacing; strict design token and IPC hygiene.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_items agents`, `node ./node_modules/vitest/vitest.mjs run src/components/views/agents/AgentItemsPanel.test.tsx src/components/sidebar/AgentRoster.test.tsx`.

---

## Specs

### S1 — Per-Agent Work Items & Optimistic Concurrency (`agent_items.rs`)
- **Verbatim**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **Behavior**:
  1. Persist `AgentWorkItem` records under `<agents_root>/<agent_id>/items.json` supporting statuses `planned`, `working`, `waiting`, `needs_you`, `done`, and `canceled`.
  2. Support structured owner decision prompts (`question`, `options: [{ id, label, description, recommended }]`, `answer`, `waitNote`, `linkedThreadId`, `linkedDispatchId`, `externalUrl`, `snoozeUntilUnixMs`).
  3. Enforce `version` / `expectedVersion` optimistic concurrency on updates and answers, returning a structured `version_conflict` error when stale.
  4. Expose Tauri commands `list_agent_work_items`, `create_agent_work_item`, `update_agent_work_item`, `answer_agent_work_item` (moves `needs_you` -> `working`, records answer, increments `version`), `delete_agent_work_item`, and helper `agent_items_rail_summary(agent_id)` (excluding snoozed items from active `needsYouCount`).
  5. Expose work-item creation/updating/answering actions in MCP (`kite_agent_items`).
- **Checks**: Rust tests for item lifecycle, option answers, snooze exclusion from rail counts, and `version_conflict` enforcement.

### S2 — Decision Queue UI (`AgentItemsPanel.tsx`)
- **Behavior**:
  1. Build `AgentItemsPanel.tsx` with status filters (`Needs You`, `Active`, `Waiting`, `Done`), inline item creation form, prominent `Needs You` decision cards with recommended quick-reply option pills + custom reply box + snooze (`1h` / `1d`), wait notes, status controls, and jump-to-thread action.
- **Checks**: `AgentItemsPanel.test.tsx` verifying filters, quick-reply decision submission, optimistic error handling, and creation.

### S3 — Enhanced Left-Rail Roster Signals (`AgentRoster.tsx`)
- **Behavior**:
  1. Extend `AgentRailActivity` in `src/components/sidebar/types.ts` with optional `needsYouCount`, `usageLimited`, `usageLimitReason`, `activeItemCount`, and `childRuns`.
  2. Render distinct amber usage-limit pause badges on paused agents, compact hover summary details, and collapsible child run rows indented `19px` with subtle vertical guide line in `AgentRoster.tsx`.
- **Checks**: `AgentRoster.test.tsx` covering usage-limit indicator, hover summary, and expandable child run rows alongside existing suite.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 & item 4 (persisted items store & optimistic concurrency versioning)`, Route: `delegated (Wave 2 subagent B3)`): Implemented `src-tauri/src/agent_items.rs` with JSON store, optimistic `version_conflict` guard, rail summary aggregation, snake_case/camelCase normalization, `"kite:agent-items-changed"` events, `Needs You` thread resumption, and Rust tests (`agent_items` passed in `97/97` Cargo run).
- [x] **T2** (`S2, S3`, Risk: `none`, Route: `delegated (Wave 2 subagent B3)`): Created `src/lib/ipc/agentItems.ts`, `AgentItemsPanel.tsx`, `agent-items.css`, `AgentItemsPanel.test.tsx`, updated `src/components/sidebar/types.ts`, `AgentRoster.tsx`, and `AgentRoster.test.tsx`, and verified Vitest (`AgentItemsPanel.test.tsx`: `4/4`, `AgentRoster.test.tsx`: passed in `17 files / 100 tests`).
- [x] **T3** (`S1, S2`, Risk: `item 3 (new IPC commands, MCP tool, & rail activity payload)`, Route: `inline (parent shared integration)`): Registered commands in `main.rs`, enriched `list_agent_rail_activity_sync` in `agents.rs`, added `kite_agent_items` in `dispatch/mcp.rs` + docs in `dispatch/cli/docs.rs`, wired live `Items` tab & event bridge in `useAppGlobalEvents.ts` + `AgentsView.tsx`, and passed consolidated Tier 3 `verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`).

---

## Log

- **L1 (2026-11-28 — User Authorization)**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **L2 (2026-11-28 — Hardening & Unit/Static Reconciliation)**:
  - Reconciled with `odd/tasks/agents-v4-fixes-and-live-control.md` (`T3` & `T5` live Control Panel events, `Needs You` resumption, and MCP docs). All unit/Cargo/static checks passed; `T3` remains open strictly for live Desktop CDP `verify:gate`.
- **L3 (2026-12-08 — Consolidated Tier 3 Gate PASS & Independent Visual Verifier Closeout on `T3`)**:
  - Verified live via consolidated Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`, `consoleErrors=0, pageErrors=0`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a` & `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`). Closed `T3 [x]` and marked `Status: completed`.
  - **Risk:** `Risk: none (consolidated Tier 3 verification gate closeout)`.
