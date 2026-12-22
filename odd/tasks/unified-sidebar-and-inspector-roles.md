# Unified Sidebar Hierarchy & Contextual Right Inspector Roles

- **Slug**: `unified-sidebar-and-inspector-roles`
- **Status**: `completed`
- **Module**: Shell Navigation & Inspector Roles (`Sidebar.tsx`, `sidebar/`, `RightDock.tsx`, `filePreviewNav.ts`, `FilesView.tsx`, `persist.rs`)
- **Scope Tier**: Tier 3 (Structural Navigation, Right-Inspector Contract & Seeded-Agent Persistence)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `yes — removes synthetic seeded agent profiles ("Orion" and engine-named "Claude Code") from persist.rs seed_agents() while preserving Argos and user-created autonomous agents, and repoints the seeded health-check routine off the retired UUID; bump AGENT_CONTRACT_VERSION (currently 17 in src-tauri/src/agent_reconcile.rs:43) only if reconciliation/Doctor checks inspect seeded agent IDs, and verify npm run verify:agent-contracts.`
- **Risk**: `item 1 (modifies persist.rs seed_agents() and seed_routines() startup seeding without deleting existing user-created agents), item 3 (redirects filePreviewNav.ts openFileInRightDock() contract to Center Workbench tab opening while keeping RightDock as narrow inspector), item 6 (cross-view UI/E2E verification across Left Sidebar, Center Workbench, RightDock Files/Changes, and agent list at 1366x840 and 960x680)`
- **Test runner**: `npx tsc --noEmit`, `npx vitest run src/components/Sidebar.test.tsx src/components/sidebar/ src/components/RightDock.test.tsx src/lib/filePreviewNav.test.ts src/components/views/FilesView.test.tsx`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 persist::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT implement the Center Workbench recursive split engine, tab-group drag zones, or `+` Omnibox itself (tracked in ODD-2 `unified-center-workbench-and-splits`; this ODD consumes its `openWorkbenchTab` / `openFileInWorkbench` / `openDiffInWorkbench` entrypoints).
- Does NOT replace the code editor, Markdown renderer, or diff comment engine inside the Center Workbench (tracked in ODD-4 `pro-code-editor-markdown-and-diff-review`).
- Does NOT redesign the autonomous agent right cockpit or calm 2-line `SidebarAgentRow` hover card internals (tracked in ODD-6 `agent-cockpit-and-calm-sidebar-rows`, which builds on the draggable split seam introduced here).
- Does NOT alter remote SSH / node transport protocols or terminal PTY lifecycle management.
- Does NOT delete or mutate user-created autonomous agent profiles or existing threads during migration.

---

## Specs

### S1 — Unified Left Sidebar: Global Nav, Draggable `Agents` Split, and `Host -> Project -> Worktrees -> Chat + Terminal`
- **Problem verified in code**:
  - `src/components/Sidebar.tsx` (1,648 lines) mounts duplicate file exploration (`<SidebarFilesExplorerBand />` at line 1437; 239 lines in `src/components/sidebar/SidebarFilesExplorerBand.tsx`) AND switches between `<WorkspaceRoster />` (line 1447; 1,022 lines) and `<ThreadRoster />` (line 1469; 2,918 lines), fragmenting terminal sessions and chat threads across two incompatible views while hiding git worktrees outside dedicated workspace dialogs.
  - `src/components/sidebar/SidebarAgentsBand.tsx` (1,054 lines) hard-caps collapsed agents via `MAX_COLLAPSED_SIDEBAR_AGENTS = 3` (line 45) instead of exposing a user-resizable split seam.
- **Behavior**:
  1. Remove `<SidebarFilesExplorerBand />` from `Sidebar.tsx` so file browsing lives exclusively in the Right Sidebar Workspace Inspector (`RightDock` -> `Files`).
  2. Establish one unified vertical Left Sidebar layout (rising flush under the `36px` `SidebarTopChrome` band from ODD-1):
     - **Global Navigation strip** (`SidebarQuickNav.tsx`, 152 lines): compact rows for `Search (Ctrl+K)`, `Tasks`, and `Routines` (plus optional filter toggles without pushing projects below the fold).
     - **Draggable-height `Agents` split** (`SidebarAgentsSplit` wrapper around `SidebarAgentsBand.tsx` / `AgentRoster.tsx` 731 lines): replaces the hard `MAX_COLLAPSED_SIDEBAR_AGENTS = 3` truncation with a persisted vertical resize handle (`localStorage` height ratio clamped with sensible min/max so both Agents and Projects remain usable at `960x680`). Contains only real autonomous agents (`Argos` + user-created/installed specialists).
     - **Unified Execution Tree (`Host -> Project -> Worktrees -> Sessions`)**: merges `WorkspaceRoster.tsx` and `ThreadRoster.tsx` into one hierarchical tree grouped by Host (`Local` and connected remote nodes via `RemoteNodePill.tsx` / `RemoteThreadsSection.tsx`, 341 lines), then Project, then active Git Worktrees, then unified **Chat + Terminal (`>_`) session rows** showing live status dot, model or branch subtitle, and relative timestamp.
  3. Group every project's sessions under clean **Branch / Worktree Group Cards** beneath the uncluttered Project header (Project name only — NEVER cram an inline truncated branch next to the project name):
     - Each distinct Git branch or worktree (`thread.branch`, `thread.worktreePath`, `remote.summary.worktreeBranch`, or the workspace's `workspaceGitSummaries[ws.id].branch`) forms a collapsible **branch group** inside the expanded Project.
     - The active branch group (containing the selected thread) renders with a subtle rounded card border/outline framing both the branch header (`GitBranch` icon + branch name + optional count/age + hover `+` action) and its nested thread rows.
     - Non-git workspaces with zero branch/worktree metadata keep a clean flat list without inventing fake branch labels.
     - Thread rows inside a branch group omit repeating that group's branch label.
  4. Decompose `Sidebar.tsx` (1,648 lines), `ThreadRoster.tsx` (2,918 lines), and `WorkspaceRoster.tsx` (1,022 lines) into focused modules under the `<= 1,000`-line `max-file-lines` ratchet.
- **Checks**: `npx vitest run src/components/Sidebar.test.tsx src/components/sidebar/`, Desktop CDP E2E confirming zero left-sidebar file explorer, persisted draggable Agents split height across reload, and unified Chat + Terminal rows under worktrees at `1366x840` and `960x680`.

### S2 — Right Sidebar Strictly as Contextual Workspace Inspector (Zero Full Previews in Narrow Dock)
- **Problem verified in code**:
  - `src/lib/filePreviewNav.ts` (51 lines) exports `openFileInRightDock()` (lines 17–31), dispatching `panel.open` for `panelId: 'files'` in `region: 'right-dock'` and emitting `OPEN_RIGHT_DOCK_FILE_EVENT` (`kite:open-right-dock-file`).
  - `src/components/RightDock.tsx` (526 lines, line 394) wires `onOpenFileInEditor` directly into `openFileInRightDock()`.
  - `src/components/views/FilesView.tsx` (1,798 lines) listens to `OPEN_RIGHT_DOCK_FILE_EVENT` (lines 1336–1351) and mounts `<CodeEditorPane />` (line 1752) plus Markdown/media previews directly inside the narrow RightDock pane.
- **Behavior**:
  1. Refactor `src/lib/filePreviewNav.ts` to introduce `openFileInWorkbench(req)` / `openDiffInWorkbench(req)` routing file and diff opens strictly into the **Center Workbench** (ODD-2 tab groups). Keep `openFileInRightDock()` only as a deprecated thin forwarder to `openFileInWorkbench()` during transition, then remove narrow-dock preview mounting once all callers migrate.
  2. Refactor `src/components/views/FilesView.tsx` (1,798 lines -> decomposed `<= 1,000`-line inspector tree + git/search helpers) so the RightDock `Files` panel renders a **narrow-friendly explorer tree only**: clicking a file opens/focuses its `editor` (or preview) tab in the Center Workbench; clicking a modified entry opens/focuses its `diff` tab in the Center Workbench.
  3. Update `RightDock.tsx` (`onOpenFileInEditor`, line 393) and all `OPEN_RIGHT_DOCK_FILE_EVENT` listeners/emitters so code editing, file previews, and diffs **never** render inside the narrow right sidebar.
  4. Restrict RightDock panel roles to narrow contextual inspectors: `Files` (tree), `Source Control` (Changes / Stage / AI Commit / Commits / PRs / Checks), `Tasks`, `Subagents / Session History`, `Ports`, `Browser/Android QA` (dockable or movable to Center), and plugin inspector panels.
- **Checks**: `npx vitest run src/components/RightDock.test.tsx src/lib/filePreviewNav.test.ts src/components/views/FilesView.test.tsx`, Desktop CDP E2E clicking a file in RightDock `Files` and verifying the file opens in the Center Workbench while RightDock remains on the compact tree.

### S3 — Purge Synthetic Seeded Agent Profiles While Preserving Real Autonomous Agents
- **Problem verified in code**:
  - `src-tauri/src/persist.rs` (3,671 lines) defines `seed_agents()` (lines 258–308), which hard-seeds three profiles on startup:
    1. `default_argos_primary_agent()` (line 260) — real primary autonomous assistant (`Argos`).
    2. `"Orion"` (`id: "c3333333-3333-4333-8333-333333333333"`, lines 261–283) — non-user synthetic profile.
    3. `"Claude Code"` (`id: "d4444444-4444-4444-8444-444444444444"`, lines 284–306) — CLI engine masquerading as an autonomous agent profile.
  - `seed_routines()` (`src-tauri/src/persist.rs`, lines 317–335) attaches `SEEDED_HEALTH_CHECK_ROUTINE_ID` (`c1111111-1111-4111-8111-111111111111`) to `agentId: "c3333333-3333-4333-8333-333333333333"` (line 322), the retired `"Orion"` UUID.
- **Behavior**:
  1. Update `seed_agents()` so fresh installs seed **only** `default_argos_primary_agent()`. Stop seeding `"Orion"` and `"Claude Code"` profiles.
  2. Repoint `SEEDED_HEALTH_CHECK_ROUTINE_ID` in `seed_routines()` (line 322) to Argos's primary UUID (or omit the disabled placeholder routine when no target agent exists — verify existing `persist` tests before selecting one).
  3. Add an idempotent startup migration guard: remove unmodified legacy seeded `"Orion"` / `"Claude Code"` records only when they carry zero user threads, zero custom routines, zero edits, and match the exact legacy seed IDs; **never** delete `Argos` or any user-created/customized agent.
  4. Verify `src-tauri/src/agent_reconcile.rs` (`AGENT_CONTRACT_VERSION = 17`, line 43) and `verify:agent-contracts` so no bundled template/test assumes the retired seed UUIDs.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 persist::`, `npm run verify:agent-contracts`.

### S4 — Design Token Compliance, Accessibility & Tier 3 Verification
- **Behavior**:
  1. Obey `AGENTS.md §1–§2` (4-tier semantic radius tokens, 3-tier control heights `26/28/32px`, zero arbitrary pixel radii, zero ad-hoc hex colors, Windows hidden subprocess hygiene, `<= 1,000`-line file cap on touched/new files).
  2. Keyboard navigation works across the unified Left Sidebar tree (`ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Enter`) and RightDock inspector tree without trapping focus.
  3. Verify clean visual hierarchy and zero clipped controls at both `1366x840` and `960x680` with Independent Read-Only Visual Verifier review.
- **Checks**: `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Tasks

- [x] **T1** (`S3`, Risk: `item 1 (startup agent/routine seed migration without data loss)`, route: `subagent:backend`): Remove `"Orion"` (`c3333333-...`) and `"Claude Code"` (`d4444444-...`) from `seed_agents()` in `src-tauri/src/persist.rs:258-308`, repoint `SEEDED_HEALTH_CHECK_ROUTINE_ID` in `seed_routines()` (`persist.rs:317-335`) off the retired UUID, add safe idempotent cleanup for untouched legacy seed records (preserving Argos and any user-created/modified agents), update `persist::` unit tests, and run `npm run verify:agent-contracts`. Ownership: `src-tauri/src/persist.rs` (+ scoped test module if split). *(Verified: `persist::` 29/29 passed in 2.68s; `verify:agent-contracts` PASS — 26 templates, 17 skills, 5 starters.)*
- [x] **T2** (`S2`, Risk: `item 3 (updates filePreviewNav.ts opening contract and RightDock Files role)`, route: `subagent:frontend`): Refactor `src/lib/filePreviewNav.ts` to route file/diff opens to Center Workbench (`openFileInWorkbench`, `openDiffInWorkbench`, keeping deprecated forwarder shim during migration), update `src/components/RightDock.tsx:393-398` (`onOpenFileInEditor`), and convert `src/components/views/FilesView.tsx` (1,798 lines, split into `<= 1,000`-line tree/inspector modules) into a tree-only contextual inspector that never mounts `CodeEditorPane`/Markdown/media previews inside RightDock. Ownership: `src/lib/filePreviewNav.ts`, `src/components/RightDock.tsx`, `src/components/views/FilesView.tsx`, `src/components/views/files/` (inspector split only), plus corresponding Vitest specs. *(Verified: `FilesView.tsx` 855L, `filesResolution.ts` 190L, `useFilesDocumentLoader.ts` 759L, `useFilesEntryActions.ts` 303L; `src/components/views/files/` 8/8 files, 54/54 tests PASS.)*
- [x] **T3** (`S1`, Risk: `item 3 (replaces dual WorkspaceRoster/ThreadRoster sidebar with unified hierarchy)`, route: `subagent:frontend`): Introduce the unified `Host -> Project -> Worktrees -> Chat + Terminal` sidebar tree (`src/components/sidebar/unified-tree/`), integrate `RemoteNodePill.tsx` and `RemoteThreadsSection.tsx`, remove `<SidebarFilesExplorerBand />` from `src/components/Sidebar.tsx`, and replace `MAX_COLLAPSED_SIDEBAR_AGENTS = 3` truncation with a persisted draggable `Agents` split seam wrapping `SidebarAgentsBand.tsx`. Decompose touched `> 1,000`-line files under the ratchet. Ownership: `src/components/Sidebar.tsx`, `src/components/sidebar/SidebarAgentsBand.tsx`, `src/components/sidebar/WorkspaceRoster.tsx`, `src/components/sidebar/ThreadRoster.tsx`, `src/components/sidebar/SidebarQuickNav.tsx`, `src/components/sidebar/unified-tree/`, and `SidebarFilesExplorerBand.tsx` (deprecate/remove after caller audit). *(Verified after L4 builder correction: clean Project header with zero inline branch; collapsible rounded Branch/Worktree group cards with active card outline via `workspaceBranchGroups.ts`, `WorkspaceSpaceBranch.tsx`, and `thread-roster-branch.css`; `SidebarAgentsSplit` fixed to `maxHeight` removing empty gap below Argos; `useThreadSearchAndExpansion` auto-expand fix when clearing search; `ThreadRoster.test.tsx` 42/42 PASS.)*
- [x] **T4** (`S1, S2`, Risk: `item 3 (ensures all external callers route file/diff opens to Center Workbench)`, route: `inline`): Audit and migrate remaining `OPEN_RIGHT_DOCK_FILE_EVENT` / `openFileInRightDock` emitters and listeners across chat citations, diff entries, and quick-open actions to `openFileInWorkbench` / `openDiffInWorkbench`; verify Source Control clicks open diffs in Center Workbench. Ownership: callers referencing `openFileInRightDock` or `OPEN_RIGHT_DOCK_FILE_EVENT`. *(Verified: root fix in `filePreviewNav.ts` routes `openFileInRightDock` to `WORKBENCH_OPEN_FILE_EVENT` first without recursion + migrated `PlansBoardStage`, `ReviewStudioStage`, `BottomDrawerHost`, `SwarmBoardInspector`, `useTerminalMouseTracking`, `TicketDetailView`, `SidecarPanelView`, `App.tsx`; 6/6 files, 64/64 tests PASS.)*
- [x] **T5** (`S1–S4`, Risk: `item 6 (cross-view unit & Desktop CDP E2E parity)`, route: `inline`): Update affected unit tests and Desktop CDP E2E specs, run `simplify-code` pre-review pass, execute `npm run verify:gate -- --tier large` (including `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`), inspect `1366x840` and `960x680` screenshots with Independent Visual Verifier, and close ODD-3. *(Verified: `persist::` 29/29, `verify:agent-contracts` PASS, `verify:ipc` PASS, `verify:design` 0 errors, `audit-references` CLEAN 612 files, `tsc --noEmit` 0 errors, Vitest sidebar 4/4 84/84 + `FilesView` 8/8 54/54 + `filePreviewNav` 6/6 64/64, `DESKTOP-SMOKE-01` PASS 12.2s, `UI-LAYOUT-01` PASS 65.9s, Independent Read-Only Visual Verifier `APPROVE` 9/9 PNGs with 0 P0 / 0 P1.)*

---

## Log

- **L1 (2026-12-18 — Codebase-Verified Specification)**:
  - Verified exact current locations and line counts: `Sidebar.tsx` (1,648L), `SidebarFilesExplorerBand.tsx` (239L), `WorkspaceRoster.tsx` (1,022L), `ThreadRoster.tsx` (2,918L), `SidebarAgentsBand.tsx` (1,054L, `MAX_COLLAPSED_SIDEBAR_AGENTS = 3` at L45), `AgentRoster.tsx` (731L), `RightDock.tsx` (526L), `filePreviewNav.ts` (51L), `FilesView.tsx` (1,798L), `persist.rs` (3,671L, `seed_agents()` L258–308, `seed_routines()` L317–335).
  - Authored clean-room ODD-3 ready for Wave B/C execution after ODD-2 Center Workbench tab-opening entrypoints are in place.
- **L2 (2026-12-18 — Wave C Live Wiring, pending batched verification)**:
  - `src/components/views/FilesView.tsx`: routed `handleOpenFile` (for non-directory entries) through `openFileInCenterWorkbench({ path, workspaceId, preview: true })` first, falling back to inline `openCandidate(..., { collapseTree: false })` only when unclaimed. Added `suppressSelfFallbackOpenRef` so the synchronous `OPEN_RIGHT_DOCK_FILE_EVENT` emitted by `openFileInCenterWorkbench`'s unclaimed fallback is consumed without collapsing the file tree or double-invoking `openCandidate`. Updated `handleReloadFromDisk` to reload directly via `openCandidate`, and removed the premature `setMode('files')` in `ChangesView` `onOpenPreview` so RightDock stays on Changes when the Center Workbench claims the file.
  - `src/components/views/diffs/DiffFileTree.tsx`: added optional `workspaceId` and `compact` props plus `asideRef`; clicks inside a `compact` or RightDock inspector (`[data-testid="app-browser-sidebar"]`) surface now attempt `openDiffInCenterWorkbench({ path: file.path, workspaceId, staged: file.staged })` before falling back to `onSelectFile(file.path)`.
  - `src/components/Sidebar.tsx`: guarded `<SidebarFilesExplorerBand />` and its return-to-files row behind `activeLayoutId !== 'default' && sidebarMode === 'files-first'` so default unified Thread/Workspace mode never mounts duplicate left-sidebar file exploration (while preserving opt-in `ide-workbench` template tests), and migrated `handleOpenModFile` from `openFileInRightDock` to `openFileInCenterWorkbench`.
  - Follow-ups noted for coordinator/subsequent wave: pass `workspaceId={currentWsId}` into `<DiffFileTree />` from `src/components/views/diffs/DiffsView.tsx` so thread-scoped RightDock diffs forward the exact workspace ID when opening in Center Workbench; run batched `vitest`, `tsc`, and `verify:gate`.
- **L3 (2026-12-18 — Builder Locked Space = `Project / Worktree` Scope Model)**:
  - Aligned RightDock & unified sidebar hierarchy with ODD-2 `T7`: switching threads inside the same `Project / Worktree` Space opens/focuses tabs inside that Space without resetting RightDock; switching Project/Worktree Spaces swaps both Center Workbench and RightDock together via additive `space:<spaceKey>` scoping.
- **L4 (2026-12-19 — Builder Correction: Branch/Worktree Group Cards Inside Project + App Update)**:
  > "A ver, con respecto a la ubicación, era esto lo que me refería, no a cómo lo colocaste tú, porque, por ejemplo, cómo lo vi. Era el proyecto. O sea, el, el proyecto en grande. Y también la rama a un lado. Eso fue, eso fue lo que vi que generaste, y que bueno, a mi parecer está mal. Lo que yo quería era que se agruparan, como por rama, así como se ve en la imagen, que adjunto. Y bueno, también adjunto lo que quedó mal según lo que se ve. Y bueno, cuando termines, quiero que generes la actualización de la aplicación."
  - Updated `S1` and reopened `T3`: keep Project header clean (name only, zero inline truncated branch); group each project's sessions into nested collapsible **Branch / Worktree Group Cards** (`GitBranch` icon + branch name + active rounded card outline around the active branch group and its nested threads); fix `SidebarAgentsSplit` empty dead void (`height` -> `maxHeight`); re-verify unit + E2E (`desktop-smoke`, `ui-layout`) + Visual Verifier, then run `npm run update`.
- **L5 (2026-12-19 — Verification & Independent Visual Verifier `APPROVE`)**:
  - Added `workspaceBranchGroups.ts` + updated `WorkspaceSpaceBranch.tsx` + `thread-roster-branch.css` so each expanded Project groups threads cleanly into collapsible Branch/Worktree group cards (`data-active="true"` rounded card highlight on active branch; non-git folders stay flat; threads inside a branch card never repeat its branch).
  - Fixed `SidebarAgentsSplit.tsx` (`height` -> `maxHeight`, removed `min-height: 76px`) to eliminate dead gap below Argos when few agents exist.
  - Fixed root-cause bug in `useThreadSearchAndExpansion.ts` where selecting a hidden thread while search was active stamped `lastRevealedSelectionRef` prematurely before search cleared.
  - Split `scripts/e2e/specs/ui-layout.e2e.mjs` (1,056 -> 941L) into `scripts/e2e/helpers/ui-layout-workbench-checks.mjs` and moved branch CSS out of `sidebar-pro.css` (2,165 -> 2,141L) so `verify:design` passed with 0 errors.
  - Independent Read-Only Visual Verifier (`2026-12-19T11-14-43-086Z/UI-LAYOUT-01`): **`APPROVE`** on all 9 PNGs (`01`..`07`, `07f`, `07g`), 0 P0 / 0 P1. Proceeding to `npm run update` per builder request.
