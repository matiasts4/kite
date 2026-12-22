# Autonomous Agent Cockpit & Calm 2-Line Sidebar Rows

- **Slug**: `agent-cockpit-and-calm-sidebar-rows`
- **Status**: `completed`
- **Module**: Autonomous Agents UI & Backend Decomposition (`views/agents/`, `AgentsView.tsx`, `AgentControlPanel.tsx`, `AgentChatShell.tsx`, `AgentItemsPanel.tsx`, `sidebar/SidebarAgentsBand.tsx`, `sidebar/AgentRoster.tsx`, `src-tauri/src/agents.rs`, `src-tauri/src/agent_items.rs`)
- **Scope Tier**: Tier 3 (Multi-View Agents UX Consolidation & Monolith Decomposition)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none for tool/prompt/policy contracts — preserves Argos, Voice Mode, E-STOP, Trust Ladder, Routines, Campaigns/Evolution, and opt-in Character Packs with zero MCP schema or agent_mind/ prompt changes. If T5 introduces a read-only agent_cockpit_summary IPC command, it is strictly a UI projection over existing agent/item/approval state (verify npm run verify:ipc and npm run verify:agent-contracts).`
- **Risk**: `item 3 (adds read-only agent_cockpit_summary IPC projection if implemented and consolidates AgentControlPanel / SidebarAgentRow component props), item 4 (unified Needs You queue must preserve live approval decision ordering without stale event races across agentLiveApprovalBridge and pending writes), item 6 (cross-view UI/E2E verification of Agent Cockpit, Settings Drill-In, Needs You keyboard stepping, and Sidebar rows at 1366x840 and 960x680)`
- **Test runner**: `npx tsc --noEmit`, `npx vitest run src/components/views/agents/ src/components/sidebar/SidebarAgentsBand.test.tsx src/components/sidebar/AgentRoster.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents:: agent_items::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT remove or alter Argos primary assistant behavior, Voice Mode calls, E-STOP emergency stop controls, Trust Ladder promotion/decline flows, Routines scheduling, Campaigns/Evolution, or opt-in Character Packs on Autonomous Agents.
- Does NOT change individual subagent icon rendering (tracked separately in ODD-7 `subagent-pro-identity-and-orchestration-ux`).
- Does NOT purge fake seeded agent records from `persist.rs` (tracked in ODD-3 `unified-sidebar-and-inspector-roles`).
- Does NOT alter `agent_mind/` prompt compilation, `dispatch/mcp/` tool schemas, or `agents.rs` autonomy/path-validation semantics during module decomposition.

---

## Specs

### S1 — Calm Single-Scroll `AgentCockpitPanel` With 1 Unified `Needs You` Queue
- **Problem verified in code**:
  - `src/components/views/agents/AgentControlPanel.tsx` (1,383 lines) fragments operator attention across multiple tabs (`items`, `overview`, etc., lines 820–830) and stacks three separate attention surfaces: live thread approval card (`liveApprovalState?.approval`, lines 833–874), `<PendingWritesQueuePanel />` (lines 894–909), and `<AgentItemsPanel />` (lines 910–918; 1,049 lines in `AgentItemsPanel.tsx`).
  - `src/components/views/AgentsView.tsx` (2,198 lines) and `src/components/views/agents/AgentChatShell.tsx` (2,175 lines) duplicate header actions (`Configure`, approval counts, inspector toggle).
- **Behavior**:
  1. Replace the multi-tab `AgentControlPanel.tsx` body with a calm, single-scroll `360px`-tuned `AgentCockpitPanel` (`src/components/views/agents/cockpit/`):
     - **Sticky 1-line status header** (agent identity, single active status dot/label, quick Settings Drill-In trigger, E-STOP access preserved).
     - **Unified `Needs You` queue** combining all three action-required sources in deterministic priority order:
       1. Live thread tool/command approvals (`agentLiveApprovalBridge.ts` + `ChatApprovalCard`)
       2. Pending memory/skill writes (`PendingWritesQueuePanel`)
       3. Actionable work items / proposals (`AgentItemsPanel` open-question/review entries)
       Deduplicate entries whose `approvalRequestId` already matches a live approval so the operator never approves the same request twice.
     - **Keyboard triage**: support `Alt+Cmd/Ctrl+Up` / `Alt+Cmd/Ctrl+Down` stepping across queued `Needs You` items plus instant type-to-reply focus on text-reply items.
     - **Flush 1-line Work rows** with delayed hover preview cards instead of tall multi-line card walls.
     - **Collapsible sections** for `Upcoming` (`Routines` / `Campaigns`) and `Proposals` (`AgentSuggestionsPanel` / `AgentEvolutionPanel`), collapsed by default when empty.
  2. Eliminate duplicate header chrome between `AgentsView.tsx` and `AgentChatShell.tsx` so approval counts, inspector toggle, and settings entry each render in exactly one place.
- **Checks**: `npx vitest run src/components/views/agents/AgentControlPanel.test.tsx src/components/views/agents/AgentItemsPanel.test.tsx src/components/views/agents/AgentsView.test.tsx`, Desktop CDP E2E verifying unified queue deduplication, approval action dispatch, and single header control ownership.

### S2 — In-Place Right-Rail Settings Drill-In (Keeping Chat Visible)
- **Problem verified in code**:
  - Opening `Configure` in `AgentsView.tsx` (line 1680) switches to a full-page configuration surface that hides the live agent chat transcript.
- **Behavior**:
  1. Clicking Settings / Configure from the cockpit header opens an **in-place drill-in view inside the right rail** with a clear breadcrumb (`AgentName / Settings` -> `AgentName / Settings / <Subpage>`), keeping the active chat shell visible and interactive on the left.
  2. Organize existing settings tabs cleanly into concise drill-in subpages (Identity & Avatar/Character Pack, Engine & Model, Autonomy & Trust Ladder, Memory & Skills, Voice & Argos, Routines & Safety/E-STOP) reusing `AgentSettingsTab.tsx`, `AgentMemoryTab.tsx`, `AgentSkillsTab.tsx`, `AgentAvatarCustomizer.tsx`, and `AgentAuditTab.tsx` with zero lost functionality.
  3. Support `Escape` / breadcrumb back-navigation returning cleanly to the cockpit root without losing scroll position or draft reply text in the left chat pane.
- **Checks**: `npx vitest run src/components/views/agents/AgentSettingsTab.test.tsx src/components/views/agents/AgentsView.test.tsx`, Desktop CDP E2E opening Settings subpage while verifying chat composer stays mounted and focusable.

### S3 — Calm 2-Line `SidebarAgentRow` Unifying `SidebarAgentsBand` & `AgentRoster`
- **Problem verified in code**:
  - Agent sidebar rows are split across `src/components/sidebar/SidebarAgentsBand.tsx` (1,054 lines) and `src/components/sidebar/AgentRoster.tsx` (731 lines), packing too many inline horizontal controls per row without a crisp 2nd-line live summary or delayed hover card.
- **Behavior**:
  1. Create one shared `<SidebarAgentRow />` component (`src/components/sidebar/SidebarAgentRow.tsx`) consumed by both `SidebarAgentsBand.tsx` and `AgentRoster.tsx`:
     - **Line 1**: clean avatar (`AgentAvatar` with opt-in Character Pack support; **zero idle gaze tracking** on sidebar avatars to stay calm and CPU-light) + concise name + exception-only status indicator (healthy/idle stays visually unmarked; show corner dot/badge only for `needs-you`, `running`, `error`, or `usage-limit paused`).
     - **Line 2**: calm 1-line truncated live summary (current task, waiting prompt preview, next routine time, or last active age).
     - Hover/focus reveals secondary actions (pin, new chat, pause/settings) cleanly without permanent 7-button row clutter.
  2. Add a delayed `<SidebarAgentHoverCard />` (`~350ms` hover intent, dismiss on pointer-leave/Escape/scroll) displaying full status, live `Needs You` count, active model, and last activity snippet.
- **Checks**: `npx vitest run src/components/sidebar/SidebarAgentsBand.test.tsx src/components/sidebar/AgentRoster.test.tsx`, visual verification at `1366x840` and `960x680` confirming calm 2-line rhythm and zero horizontal overflow.

### S4 — Monolith Decomposition Under the `<= 1,000`-Line Ratchet & Read-Only Cockpit Projection
- **Problem verified in code**:
  - Frontend monoliths: `AgentsView.tsx` (2,198 lines), `AgentChatShell.tsx` (2,175 lines), `AgentControlPanel.tsx` (1,383 lines), `AgentItemsPanel.tsx` (1,049 lines), `SidebarAgentsBand.tsx` (1,054 lines).
  - Backend monoliths: `src-tauri/src/agents.rs` (6,179 lines) and `src-tauri/src/agent_items.rs` (3,208 lines).
- **Behavior**:
  1. Decompose `src-tauri/src/agents.rs` into a module directory `src-tauri/src/agents/{mod.rs, autonomy.rs, paths.rs, crud.rs, availability.rs, tests.rs}` with **zero IPC command name/payload changes** and zero behavior drift (preserving `load_agent_autonomy_config`, `record_agent_trust_outcome_at`, `validate_path_within_authorized_roots`, `ensure_argos_primary_agent`, `create_agent`, `update_agent_profile`, `delete_agent_profile`).
  2. Decompose `src-tauri/src/agent_items.rs` into focused submodules (`mod.rs`, `queries.rs`, `mutations.rs`, `tests.rs`) keeping every file `<= 1,000` lines.
  3. Add a single read-only `agent_cockpit_summary` IPC projection aggregating counts and top preview metadata (`needsYouCount`, `liveApprovalCount`, `pendingWritesCount`, `openItemsCount`, `upcomingCount`, `lastSummary`) so the cockpit and calm sidebar rows read one coherent snapshot instead of fanning out redundant calls.
  4. Split touched frontend monoliths (`AgentsView.tsx`, `AgentChatShell.tsx`, `AgentControlPanel.tsx`, `AgentItemsPanel.tsx`, `SidebarAgentsBand.tsx`) into cohesive `<= 1,000`-line modules under `src/components/views/agents/cockpit/` and `src/components/sidebar/`.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents:: agent_items::`, `npm run verify:ipc`, `npm run verify:design`.

### S5 — Feature Preservation & Tier 3 Visual Verification
- **Behavior**:
  1. Verify zero regressions on Argos, Voice Mode call handoff, E-STOP, Trust Ladder promotion/decline, Routines, Campaigns/Evolution, and opt-in Character Packs.
  2. Strictly obey `AGENTS.md §1–§2` (semantic radii, `26/28/32px` control heights, zero ad-hoc hex colors, Windows hidden subprocess hygiene).
  3. Pass Tier 3 `verify:gate -- --tier large` + Independent Visual Verifier PNG review at `1366x840` and `960x680`.
- **Checks**: `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Tasks

- [x] **T1** (`S4`, Risk: `item 3 (preserves exact existing IPC names while adding optional read-only agent_cockpit_summary projection)`, route: `subagent:backend`): Decompose `src-tauri/src/agents.rs` (6,179L) into `src-tauri/src/agents/{mod,autonomy,paths,crud,availability,tests}.rs` and `src-tauri/src/agent_items.rs` (3,208L) into `src-tauri/src/agent_items/{mod,queries,mutations,tests}.rs` with zero behavior drift; add read-only `agent_cockpit_summary` IPC projection wired in `generate_handler![]`. Ownership: `src-tauri/src/agents.rs` -> `src-tauri/src/agents/`, `src-tauri/src/agent_items.rs` -> `src-tauri/src/agent_items/`, IPC registration file.
- [x] **T2** (`S3`, Risk: `none`, route: `subagent:frontend`): Build shared calm 2-line `<SidebarAgentRow />` (no idle gaze tracking, exception-only indicators, hover-revealed actions) and delayed `<SidebarAgentHoverCard />`; refactor `src/components/sidebar/SidebarAgentsBand.tsx` (1,054L -> `<= 1,000L`) and `src/components/sidebar/AgentRoster.tsx` (731L) to consume them, with Vitest coverage. Ownership: `src/components/sidebar/SidebarAgentRow.tsx`, `src/components/sidebar/SidebarAgentHoverCard.tsx`, `src/components/sidebar/SidebarAgentsBand.tsx`, `src/components/sidebar/AgentRoster.tsx`, `src/components/sidebar/sidebar-agents-band.css`.
- [x] **T3** (`S1`, Risk: `item 4 (unified Needs You queue ordering and approval deduplication)`, route: `subagent:frontend`): Build `src/components/views/agents/cockpit/` (`AgentCockpitPanel.tsx`, `NeedsYouQueue.tsx`, `CockpitWorkList.tsx`, `CockpitCollapsibleSection.tsx`, `cockpit.css`) replacing the multi-tab `AgentControlPanel.tsx` (1,383L) and splitting `AgentItemsPanel.tsx` (1,049L) helpers; deduplicate live approvals vs pending writes vs work items; add `Alt+Cmd/Ctrl+Up/Down` keyboard stepping and instant type-to-reply. Ownership: `src/components/views/agents/cockpit/`, `src/components/views/agents/AgentControlPanel.tsx`, `src/components/views/agents/AgentItemsPanel.tsx`.
- [x] **T4** (`S2, S4`, Risk: `item 3 (replaces full-page Configure switch with in-place right-rail drill-in)`, route: `subagent:frontend`): Implement in-place right-rail Settings Drill-In (`AgentName / Settings / Subpage`) preserving Argos, Voice, E-STOP, Trust Ladder, Routines, Campaigns/Evolution, and Character Packs while keeping chat mounted on the left; remove duplicate header controls and decompose `AgentsView.tsx` (2,198L) and `AgentChatShell.tsx` (2,175L) under `<= 1,000L` per file. Ownership: `src/components/views/AgentsView.tsx`, `src/components/views/agents/AgentChatShell.tsx`, `src/components/views/agents/cockpit/CockpitSettingsDrillIn.tsx`.
- [x] **T5** (`S1–S5`, Risk: `item 6 (cross-view unit & Desktop CDP E2E parity)`, route: `inline`): Update affected unit tests and Desktop CDP E2E specs (`agents-routines`, `ui-layout`), run `simplify-code` pre-review pass, execute `npm run verify:gate -- --tier large`, complete Independent Visual Verifier PNG review at `1366x840` and `960x680`, and close ODD-6.

---

## Log

- **L1 (2026-12-18 — Codebase-Verified Specification)**:
  - Verified exact current locations and line counts: `AgentsView.tsx` (2,198L, `Configure` at L1680), `AgentChatShell.tsx` (2,175L), `AgentControlPanel.tsx` (1,383L, tabs L820–830, live approval L833–874, `PendingWritesQueuePanel` L894–909, `AgentItemsPanel` L910–918), `AgentItemsPanel.tsx` (1,049L), `SidebarAgentsBand.tsx` (1,054L), `AgentRoster.tsx` (731L), `src-tauri/src/agents.rs` (6,179L), `src-tauri/src/agent_items.rs` (3,208L).
  - Authored clean-room ODD-6 ready for Wave B/C execution.
- **L2 (2026-12-18 — Wave C Live Wiring)**:
  - Added `src/components/views/agents/cockpit/cockpitAdapter.ts` (186L) mapping live Kite `AgentProfile`, `AgentLiveApprovalState`, `PendingMindWrite`, `AgentWorkItem`, `RoutineItem`, `EvolutionCampaign`, and `AgentSuggestion` records into `AgentCockpitPanelProps` and `SidebarAgentRowProps` via `mergeNeedsYouQueue`.
  - Wired toggleable Cockpit mode into `src/components/views/agents/AgentControlPanel.tsx` (`data-testid="control-panel-cockpit-toggle"`, defaulting to `'classic'` to preserve all existing `data-testid`s and E2E selectors for `agents-routines` / `campaigns`) with live unified `Needs You` queue dispatch, `Alt+Meta+Up/Down` stepping, instant reply, and in-place right-rail Settings Drill-In (`identity`, `engine`, `autonomy`, `memory`, `voice`, `routines`).
  - Integrated calm 2-line `SidebarAgentRow` presentation into `src/components/sidebar/SidebarAgentsBand.tsx` (shrunk 1,054L -> 1,000L): exception-only corner dots, `PauseCircle` for `usage_limit_paused`, delayed `350ms` hover preview card dismissing on leave/Escape/scroll, `interactive={false}` / `data-gaze-tracking="false"` on `<AgentAvatar />`, and 100% preserved `data-testid`s, Argos avatar, Character Packs, and context-menu behaviors.
  - Verification (`vitest`, `tsc`, `cargo`) deferred to coordinator batched run at Wave C close.
- **L3 (2026-12-20 — T1–T4 Completed & Verified via `odd/tasks/autonomous-agents-reliability-cockpit-and-github-workflows.md`)**:
  - Completed `T1` (`src-tauri/src/agents/` 13 files `<= 725L`, `src-tauri/src/agent_items/` 8 files `<= 803L`, `agent_cockpit_summary` IPC registered in `main.rs`), `T2` (`AgentRoster.tsx` unified onto calm 2-line `SidebarAgentRow` + 350ms hover card + batch actions), `T3` (Cockpit made default in `AgentControlPanel.tsx` 972L with live approvals pinned first & never folded, Snooze/Close Guard/PR Watch controls), and `T4` (`AgentsView.tsx` 744L, `AgentChatShell.tsx` 911L, single-ownership header controls, in-place right-rail Settings Drill-In).
  - Verified with Rust `cargo test` (126/126), Vitest (30/30 files, 252/252 tests), `npx tsc --noEmit` (0 errors), `verify:ipc`, `verify:design` (0 errors), `verify:agent-contracts`, and sanitizer audit (0 leaks). `T5` remains open for Desktop CDP E2E alignment (`agents-routines.e2e.mjs`) and `1366x840`/`960x680` visual PNG review.
- **L4 (2026-12-21 — `T5` Closed & ODD-6 Completed)**:
  - Aligned `scripts/e2e/specs/agents-routines.e2e.mjs` with Cockpit-by-default (`01a0-agent-cockpit-default-1366x840.png`), in-place right-rail Settings Drill-In keeping live chat mounted (`01d0-cockpit-settings-drillin-1366x840.png`), calm 2-line `SidebarAgentRow` split scroll, and `CenterShellHeader` single-control chrome.
  - Passed Desktop CDP E2E (`AGENTS-ROUTINES-01`: **1/1 PASS**, `consoleErrors=0, pageErrors=0`) and Independent Tier 3 Visual Verifier (`scout` `thread:35b43918-2d58-4c75-97f5-5db3cba74ca8`) across all 28 PNGs at `1366x840` & `960x680` -> **`APPROVED`**.
