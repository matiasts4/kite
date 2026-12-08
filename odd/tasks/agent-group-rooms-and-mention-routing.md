# Persistent Multi-Agent Group Rooms & `@mention` Turn Routing

Status: completed
Objective: Introduce persistent multi-agent group conversation rooms (`AgentGroupRoom`) where two or more specialist agents collaborate in shared rooms with deterministic `@mention` targeting, explicit reply audience tracking, and recursion loop guards.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Wave 2 delegated subagent (`B5`) building `agent_groups.rs`, IPC wrapper, and group room UI components; followed by parent wiring into `main.rs`, `ipc/index.ts`, `AgentsView.tsx`, and `Sidebar.tsx`.
Constraints: Enforce loop guard (`turn_depth >= 3`) on agent-to-agent routing; zero external donor terminology; strict design-token and IPC compliance.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_groups`, `node ./node_modules/vitest/vitest.mjs run src/components/views/agents/AgentGroupChatView.test.tsx`.

---

## Specs

### S1 — Persistent Group Rooms & Mention Router (`agent_groups.rs`)
- **Verbatim**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **Behavior**:
  1. Persist group room definitions in `<agents_root>/groups.json` (`id`, `name`, `description`, `memberAgentIds`, `workspaceId`, `createdAtUnixMs`, `updatedAtUnixMs`) and room message logs in `<agents_root>/groups/<group_id>.json`.
  2. Implement deterministic `resolve_group_turn_targets` matching `@AgentName`, quoted `@"Ship Guard"`, or slug `@ship-guard` case-insensitively against room members: route only to mentioned members (excluding self) when mentions exist, to all members when a builder posts without mentions, and halt automatic routing when `turn_depth >= 3`.
  3. Expose Tauri commands `list_agent_groups`, `create_agent_group`, `update_agent_group`, `delete_agent_group`, `load_agent_group_messages`, and `post_agent_group_message` (returning persisted message + `routedAgentIds`).
- **Checks**: Rust tests for room CRUD, mention extraction (`@name`, `@"Multi Word"`, slug), audience selection, and loop guard at depth >= 3.

### S2 — Group Room UI (`AgentGroupChatView.tsx`, `AgentGroupCreateModal.tsx`)
- **Behavior**:
  1. Build `AgentGroupChatView.tsx` displaying room header with member avatar stack, audience indicator, chronological message feed with agent avatars and `@mention` highlights, composer with quick-insert `@member` mention chips, and room edit/delete controls.
  2. Build `AgentGroupCreateModal.tsx` (`--dialog-radius`) allowing room creation and member editing (requiring at least 2 member agents).
- **Checks**: `AgentGroupChatView.test.tsx` testing room creation validation, message posting, `@mention` insertion, and routed agent badges.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (new persisted group room store & mention routing loop safety)`, Route: `delegated (Wave 2 subagent B5)`): Implemented `src-tauri/src/agent_groups.rs` with room/message persistence, mention & audience router, live routed turn execution + `"kite:agent-group-updated"` events, loop protection (`turn_depth >= 3`), and Rust unit tests (`agent_groups` passed in `97/97` Cargo run).
- [x] **T2** (`S2`, Risk: `none`, Route: `delegated (Wave 2 subagent B5)`): Created `src/lib/ipc/agentGroups.ts`, `AgentGroupChatView.tsx` (with live responding indicator & `cancelled` guard), `AgentGroupCreateModal.tsx`, `agent-groups.css`, and verified `AgentGroupChatView.test.tsx` (`5/5`).
- [x] **T3** (`S1, S2`, Risk: `item 3 (new IPC commands & Agents view navigation)`, Route: `inline (parent shared integration)`): Registered group commands in `main.rs`, re-exported in `src/lib/ipc/index.ts`, bridged `"kite:agent-group-updated"` in `useAppGlobalEvents.ts`, integrated `Rooms` mode / modal access in `AgentsView.tsx` & `Sidebar.tsx`, and passed consolidated Tier 3 `verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a`, `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`).

---

## Log

- **L1 (2026-11-28 — User Authorization)**:
  > "Ok, me parece bastante bastante bien. Quiero que continúes con los ODDs. respectivos. En cuanto a el seis, sí, dejemos eso fuera por mientras. Continúa, quiero que armes utilizando sus agentes."
- **L2 (2026-11-28 — Hardening & Unit/Static Reconciliation)**:
  - Reconciled with `odd/tasks/agents-v4-fixes-and-live-control.md` (`T4` live multi-agent room execution + `T5` event bridge). All unit/Cargo/static checks passed; `T3` remains open strictly for live Desktop CDP `verify:gate`.
- **L3 (2026-12-08 — Consolidated Tier 3 Gate PASS & Independent Visual Verifier Closeout on `T3`)**:
  - Verified live via consolidated Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec orchestration --spec agents-routines --spec ui-layout` (`VERDICT: PASS`, `test-results/quality-gate/2026-12-08T18-21-27-093Z/report.json`, `consoleErrors=0, pageErrors=0`), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifiers (`thread:28d8c77d-af88-479c-873b-9935380faa3a` & `thread:0f9cf27b-a40c-4410-a7a9-4f294ebed2b4` `APPROVE`). Closed `T3 [x]` and marked `Status: completed`.
  - **Risk:** `Risk: none (consolidated Tier 3 verification gate closeout)`.
