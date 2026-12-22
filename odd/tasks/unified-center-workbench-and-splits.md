# Unified Center Workbench & Recursive Splits

- **Slug**: `unified-center-workbench-and-splits`
- **Status**: `completed`
- **Module**: Center Workbench (`src/lib/workbench/`, future `src/components/workbench/`, legacy `CodeWorkspace` / `ThreadSplit` migration adapters)
- **Scope Tier**: Tier 3 (Structural Center Stage Architecture, Retained Surface Parking & Cross-View Split Orchestration)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — introduces client-side workbench layout state, unified tab groups, split gestures, and retained surface portal parking without altering agent MCP tools, prompt compilation, autonomy/tool policies, routines, ESTOP, or bundled core agent templates/skills.`
- **Risk**: `item 1 (adds space:<key> dock scope key while preserving legacy thread:<id>/code scopes), item 3 (unifies Center Workbench and RightDock scoping contract around Project/Worktree spaceKey), item 6 (cross-view UI/E2E verification at 1366x840 and 960x680 across Thread, Terminal, Editor, Diff, Browser, and Panel surfaces)`
- **Test runner**: `npx vitest run src/lib/workbench/`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT alter the full-height `36px` top shell chrome, `<WindowCaptionOverlay />`, or `26px` bottom `<StatusBar />` delivered by ODD-1 (`shell-chrome-and-bottom-statusbar`).
- Does NOT redesign the Left Sidebar hierarchy or RightDock inspector roles (tracked separately in ODD-3 `unified-sidebar-and-inspector-roles`).
- Does NOT modify `src-tauri/` Rust IPC commands, ConPTY spawning internals, or `kite-ctx` crates.
- Does NOT mount or modify `App.tsx`, `CodeWorkspace`, or any live view inside Task `T1`; the pure core layout engine lands isolated first so live E2E suites remain green.

---

## Specs

### S1 — Unified Tab Groups & Recursive Vertical/Horizontal Splits
- **Behavior**:
  1. Model the center workbench as a recursive binary layout tree (`WorkbenchLayoutNode`): leaf `group` nodes (`id`, `tabs`, `activeTabId`, `recentTabIds`) and `split` branch nodes (`id`, `direction: 'horizontal' | 'vertical'`, `ratio`, `first`, `second`), where `'horizontal'` lays out `first | second` side-by-side (flex row) and `'vertical'` stacks `first / second` top-to-bottom (flex column).
  2. Support six unified tab kinds in any group or split: `'thread' | 'terminal' | 'editor' | 'diff' | 'browser' | 'panel'`, each carrying a stable `resourceKey`, optional `workspaceId`, `iconKey`, `isPinned`, `isPreview`, `isDirty`, and `metadata`.
  3. Enforce strict invariants in pure immutable operations (`openOrFocusTab`, `closeTab`, `splitGroup`, `moveTabToZone`, `reorderTabInGroup`, `togglePinTab`, `promotePreviewTab`, `setSplitRatio`, `equalizeSplits`):
     - `resourceKey` deduplication (configurable `'all' | 'group'` scope; defaults to `'all'` to guarantee unique retained surface mounts).
     - Single-click preview replacement (`isPreview`) and automatic promotion when pinned or explicitly promoted.
     - Pinned partition ordering (pinned tabs always precede unpinned tabs; reordering respects the pinned boundary).
     - MRU `recentTabIds` tracking and close fallback (MRU -> adjacent neighbor).
     - Automatic empty-split collapse on closing the last tab of any non-root group, while never collapsing the sole root group (empty root transitions to empty picker state).
     - Split ratios clamped cleanly to `[0.15, 0.85]` with recursive `equalizeSplits` resetting nodes to `0.5`.
  4. Provide safe schema-validated JSON persistence (`serializeWorkbenchState` / `deserializeWorkbenchState`, `WORKBENCH_SCHEMA_VERSION = 1`) and a React-friendly reducer (`workbenchReducer`) with `localStorage` load/save/clear helpers scoped by `workspaceId`.
- **Checks**: `npx vitest run src/lib/workbench/`.

### S2 — Retained Surface Portal Parking for ConPTY, Threads & Browser
- **Behavior**:
  1. Maintain a `RetainedSurfaceHost` mounted outside individual tab group subtrees, keyed by the deduplicated output of `selectAllMountedResourceKeys(state)` (and `selectMountedResourceKeysByKind(state, kind)`).
  2. Park live stateful surfaces (ConPTY terminals, streaming threads, embedded browser views) off-screen using stable DOM portals rather than unmounting them when users switch tabs, reorder tabs, drag across split groups, or toggle maximize.
  3. Unmount a retained surface strictly when its `resourceKey` disappears from `selectAllMountedResourceKeys(state)` (i.e., the tab is explicitly closed).
  4. Re-attach portal targets on split/merge transitions with zero terminal process restarts, zero scrollback loss, and zero dropped streaming deltas.
- **Checks**: Unit tests for `selectAllMountedResourceKeys` stability across moves/splits/reorders; integration tests verifying zero unmount on tab switch and clean disposal on close.

### S3 — Universal `+` Omnibox New Tab Menu
- **Behavior**:
  1. Every tab group header exposes a trailing `+` omnibox action (and keyboard trigger) offering quick creation or focus of any unified tab kind: Thread, Terminal, Editor file, Diff view, Browser tab, or registered first-party Panel (reusing `src/lib/panels/panelRegistry.ts` metadata for panel entries).
  2. Filtering matches title, kind, workspace, and shortcut hints, routing selection into the invoking group via `OPEN_TAB` (honoring `resourceKey` deduplication).
  3. When a user invokes `+` while targeting a secondary split, the new tab activates in that split and sets `activeGroupId` without disrupting sibling groups.
- **Checks**: Component Vitest tests for keyboard navigation, filtering, deduplication routing, and target group scoping; Desktop CDP E2E check.

### S4 — Thread <-> Terminal Surface Handoff & Empty Pane Quick Picker
- **Behavior**:
  1. Provide `createThreadTerminalHandoffTab` to construct deterministic handoff tabs between `'thread'` and `'terminal'` surfaces, preserving `workspaceId`, `cwd`, `engine`, and `metadata.{handoffFromKind, handoffFromId}`.
  2. Thread headers and terminal headers expose one-click actions to open or split the paired companion surface (e.g., open paired terminal beside active thread, or return to the originating thread from a terminal session).
  3. Any empty group (`selectIsGroupEmpty(state, groupId) === true`) — such as the empty root group after closing the last tab or a newly opened empty split — renders an inline Empty Pane Quick Picker allowing instant selection of Thread, Terminal, File, Diff, Browser, or Panel.
- **Checks**: Unit tests for bidirectional `createThreadTerminalHandoffTab`; component tests for Empty Pane Quick Picker interactions and handoff dispatch.

### S5 — Migration from Legacy Code|Thread Split Trees & Tier 3 Verification
- **Behavior**:
  1. Provide a one-time, non-destructive migration adapter translating legacy `ThreadSplitNode` (`src/components/views/chat/threadSplitTree.ts`) and legacy `WorkspaceLayout` / `PaneNode` (`src/components/code/types.ts`, `src/components/code/treeUtils.ts`) trees into `WorkbenchState`:
     - **Axis orientation translation**: legacy split trees use divider-axis semantics (`'vertical'` divider = side-by-side, `'horizontal'` divider = stacked), whereas `WorkbenchSplitNode` uses flex-direction semantics (`'horizontal'` = side-by-side, `'vertical'` = stacked). The migration adapter MUST invert `'vertical' <-> 'horizontal'` while folding n-ary `children[]` / `ratios[]` into balanced binary splits preserving normalized proportions clamped to `[0.15, 0.85]`.
  2. Preserve backward compatibility for deep links and Command Palette actions targeting legacy Code/Thread IDs during rollout.
  3. Gate integration with `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`, and Independent Read-Only Visual Verifier PNG audit at `1366x840` and `960x680`.
- **Checks**: Migration adapter unit tests covering 1–4 pane legacy trees + ratio normalization + axis inversion; full Tier 3 gate & CDP layout verification.

---

## Tasks

- [x] **T1** (`S1, S2, S4`, Risk: `item 3 (new unified workbench layout schema, reducer, selectors, and persistence contract)`, route: `subagent:frontend`): Author clean-room ODD-2 specification and build the isolated pure TypeScript core workbench engine (`src/lib/workbench/{types.ts,layoutTree.ts,workbenchStore.ts,index.ts}`) with Vitest coverage (`layoutTree.test.ts`, `workbenchStore.test.ts`).
- [x] **T2** (`S2`, Risk: `item 3 (retained surface portal parking contract for stateful views)`, route: `subagent:frontend`): Implement `RetainedSurfaceHost` and portal slot bindings keyed by `selectAllMountedResourceKeys` so ConPTY terminals, threads, and browsers survive tab switches, reorders, and cross-group drags without remounting.
- [x] **T3** (`S1, S3`, Risk: `item 3 (unified tab strip, drag-drop zone overlay, and universal omnibox UI)`, route: `subagent:frontend`): Build `WorkbenchStage`, recursive split divider resize handles, 5-zone drop overlay (`left | right | top | bottom | center`), pinned/preview tab chrome, and the universal `+` Omnibox menu using Kite semantic radius/control tokens.
- [x] **T4** (`S4`, Risk: `none`, route: `subagent:frontend`): Build the Empty Pane Quick Picker and wire bidirectional Thread <-> Terminal handoff controls using `createThreadTerminalHandoffTab`.
- [x] **T5** (`S1–S5`, Risk: `item 3 (promotes unified 36px Center Tab Strip at y=0, 30px Thread Context Sub-Bar, categorized Split Launcher, RightDock Opción A Move-to-Center, and RightDock + drag-region bugfix)`, route: `swarm`): Promote `AppWorkbenchAdapter` + `WorkbenchHost` to the always-on `36px` Center Tab Strip at `y = 0` (`data-workbench-top-chrome="true"`), drop `SingleThreadHeader` cleanly beneath it as a `30px` Thread Context Sub-Bar (no duplicated dock toggle), upgrade `WorkbenchEmptyPane` + `ThreadSplitPickerPane` into a categorized multi-surface Split Launcher, align RightDock `Files`/`Diffs` to open in Center tabs with 1-click "Move to Center" on Terminal/Browser, and fix the `DockNewTabMenu` native drag-capture click bug.
- [x] **T6** (`S1–S5`, Risk: `item 6 (cross-view unit & Desktop CDP E2E parity at 1366x840 and 960x680)`, route: `inline`): Run batched `tsc`, `verify:ipc`, `verify:design`, `audit-references`, Vitest, Desktop CDP E2E (`desktop-smoke`, `topbar-popovers`, `ui-layout`), complete Independent Read-Only Visual Verifier PNG audit, and close ODD-2.
- [x] **T7** (`S1, S5`, Risk: `item 1 (additive space:<key> persistence keeping legacy thread:<id>/code scopes intact), item 3 (unifies Center Workbench & RightDock scoping under Project/Worktree spaceKey)`, route: `swarm`): Introduce `src/lib/workbench/spaceScope.ts` (`resolveSpaceKey`, `resolveSpaceDockScopeKey`, `spaceKeyFromDockScopeKey`, `parseSpaceKey`, `spaceStorageId`), extend `DockScopeKey` + persistence/store with additive `space:<key>` scoping (zero loss of legacy scopes), wire `App.tsx` + `AppMainStage.tsx` + `AppWorkbenchAdapter.tsx` so switching threads inside the same Space keeps RightDock intact while switching Project/Worktree Spaces swaps both Center Workbench and RightDock together, and align `SidebarUnifiedAdapter.tsx` Space/Worktree session routing.

---

## Log

- **L1 (2026-12-18 — ODD-2 Initialization & Core Engine)**:
  - Scoped ODD-2 as follow-up to ODD-1 (`odd/tasks/shell-chrome-and-bottom-statusbar.md`) to unify Center Stage tab groups, recursive horizontal/vertical splits, retained portal parking, universal `+` omnibox creation, Thread <-> Terminal handoff, and legacy split migration.
  - Confirmed legacy split axis convention during read-only inspection of `src/components/views/chat/threadSplitTree.ts` and `src/components/code/treeUtils.ts` (`'vertical'` = left/right divider, `'horizontal'` = top/bottom divider) and documented the mandatory axis flip in `S5`.
  - **T1 Verified**: `npx vitest run src/lib/workbench/` -> `Test Files 2 passed (2)`, `Tests 20 passed (20)` (`layoutTree.test.ts`: 14 passed, `workbenchStore.test.ts`: 6 passed).
- **L2 (2026-12-18 — Wave B Integration)**:
  - Landed `src/lib/workbench/legacyMigration.ts`, `src/components/workbench/RetainedSurfaceHost.tsx`, `src/components/workbench/WorkbenchStage.tsx`, and `src/components/workbench/WorkbenchStage.test.tsx`.
  - Marked `T2` and `T3` complete in source pending coordinator's batched verification (`npx vitest run src/lib/workbench/ src/components/workbench/`, `npx tsc --noEmit`, `npm run verify:design`, and `verify:gate`).
- **L3 (2026-12-18 — Builder Architectural Alignment: Option A + Option 1 & RightDock `+` Bug)**:
  > "Básicamente hacer algo como pestañas donde se pueda tener abierto ya sea un thread, o un navegador, o una vista de archivo... vamos con la opción A... vamos con la opción 1... En cuanto a las opciones que se despliegan al apretar el split, agregar más diversidad y mejorar la presentación... cuando aprieto el más en New Tab en la sidebar derecha se queda pegado y no aprieta nada."
  - Locked Option A (Center = universal multi-surface tab canvas; RightDock = narrow contextual inspector where Files/Diffs open in Center tabs, Terminal/Browser optional with 1-click "Move to Center") and Option 1 (always-on `36px` Center Tab Strip at `y = 0` + compact `30px` Thread Context Sub-Bar below it + sleek categorized multi-surface Split Launcher).
  - Verified root cause of RightDock `+` New Tab stuck menu: `DockTabBar`'s `.side-panel-header[data-tauri-drag-region]` `onMouseDown` called `windowControls.startDragging()` on `DockNewTabMenu`'s `<div role="menuitem">` and backdrop `<div>` because neither had `data-no-drag` nor matched `NON_DRAG_SELECTOR`. Updated `T5` for Wave E parallel execution.
- **L4 (2026-12-18 — Builder Architectural Pivot: Space = `Project / Worktree` (Option A))**:
  > "Actualmente [el producto de referencia] crea espacios en la parte de projects... la ubicación, las ramas... en cada espacio distintas pestañas y la sidebar... si cambio entre espacios mantengo esa configuración... vamos con la opción A."
  - Eliminated the scope mismatch where `workbenchStore` keyed Center tabs by `workspaceId` while `dockScopeStore` keyed RightDock by `threadId`. Locked **`spaceKey` = `Host + Project + Worktree/Branch`** as the single Space scope shared by Center Workbench (tabs + splits) AND RightDock (inspector state). Threads inside the same Space share the same RightDock and open/switch tabs without resetting sibling panes; switching to a different Project or Worktree Space swaps both Center Workbench and RightDock together. Added `T7` before `T6` closeout.
- **L5 (2026-12-18 — Wave E + F Verification, Live Bug Fixes & Visual Verifier `APPROVE`)**:
  - Landed `T5` (Wave E: 7 parallel workers), `T7` (Wave F: 4 parallel workers + flush on Space switch in `useWorkbenchController.ts`), plus 3 real live bug fixes discovered during E2E and builder dogfooding:
    1. Added `resolveRetainedKey` in `WorkbenchHost.tsx` + `primaryPortalTabId` (`primary-chat-singleton`) in `AppWorkbenchAdapter.tsx` so switching threads or creating ephemeral drafts (`draft-*`) never unmounts the primary `<ChatView>`, and stopped spawning hidden secondary `<ChatView embedded>` instances for inactive background tabs (`if (!isActive) return null`).
    2. Fixed `New thread` showing stale thread content (`useThreadHydration.ts` now materializes a clean blank draft when `switchToThread` hits an unhydrated `draft-*` ID, and `AppWorkbenchAdapter.tsx` dispatches `onNewThread` when returning to a `draft` tab).
    3. Fixed `WorkbenchTabStrip` P1 horizontal clipping (`flex: 0 1 200px`, actions revealed on active/hover/focus/pinned, `ResizeObserver` + `behavior: 'instant'` keeping active tab title, pin, and close `×` visible at `1366x840` and `960x680`) and clipped ancestor overflow bounds in `scripts/e2e/assertions.mjs`.
  - **Verification Passed**:
    - `npx tsc --noEmit`: exit 0 (0 errors)
    - `npm run verify:ipc`: exit 0 (`741` registered commands, zero new broken contracts)
    - `node scripts/quality/verify-design.mjs --files ...`: exit 0 (0 errors; `useThreadHydration.ts` at 991 lines `<= 1,000`, `App.tsx` at 2,692 lines `<= 2,696`)
    - `node .kite/sanitizer/audit-references.mjs --check`: exit 0 (`581` files CLEAN)
    - Vitest: `16/16` files (`178/178` tests) + `AppWorkbenchAdapter.test.tsx` + `useChatSession.test.tsx` (`46/46` tests)
    - Desktop CDP E2E: `DESKTOP-SMOKE-01` (5.9–9.1s), `TOPBAR-POPOVERS-01` (41.7s), `UI-LAYOUT-01` (33.3s) — all PASS
    - Independent Read-Only Visual Verifier Round 3 (`2026-12-19T02-03-59-217Z`): **`APPROVE`** (`07f-thread-split-960x680.png` and `04-compact-open-dock-960x680.png` confirmed active tab, pin, and close `×` fully visible; Round 2 already approved `01`, `02`, `03`, `04`, `07d`, `07g`; Round 1 approved `DESKTOP-SMOKE-01/02`, `TOPBAR-POPOVERS-01/01`, `07`).
