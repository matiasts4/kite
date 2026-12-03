# Thread Split View

Objective: Upgrade Thread mode (`workMode === 'chat'`) into a resizable multi-pane split view so multiple conversation threads can be docked side-by-side (`Split Right`) or stacked (`Split Down`) in the main stage while `RightDock` remains independent.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/views/chat src/components/sidebar/ThreadRoster.test.tsx`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium`).

## Specs

- **S1 — Resizable Thread Split Tree & Persistence (`threadSplitTree.ts`, `useChatGridPersistence.ts`, `ThreadGrid.tsx`)**:
  - Verbatim:
    > "Quiero que hagamos una mejora en cuanto a algo bien específico. ... splitear y mostrar dos conversaciones? O dos threads, en nuestro caso. En una misma vista. Quedan como acopladas. Y bueno, hay un tercero que sería la sidebar derecha. Eso queda aparte, claramente."
  - Behavior:
    1. Replace fixed grid cell computation with a recursive binary/n-ary split tree (`ThreadSplitNode` supporting `vertical` side-by-side and `horizontal` top-bottom splits, capped at `MAX_THREAD_SPLIT_PANES = 4`).
    2. Render draggable and keyboard-accessible `.thread-split-divider` (`role="separator"`, `data-testid="thread-split-divider"`) between split children, clamping ratios (`minRatio = 0.2`) during pointer drag and committing persistence on `pointerup`. Double-clicking a divider or choosing `Equalize Panes` resets ratios evenly.
    3. Never allow the same `threadId` in two leaves simultaneously: splitting with or switching to an already-open thread moves or focuses that pane instead of duplicating it.
    4. Persist `{ schemaVersion: 2, threadIds, focusedThreadId, root, focusedLeafId }` via `save_thread_grid` / `localStorage`, stripping ephemeral `threadId === null` picker leaves before persistence and hydrating legacy `{ threadIds, focusedThreadId }` payloads seamlessly.
    5. Protect all visible split pane thread IDs in `threadsMap` LRU pruning and ensure `RightDock` stays completely independent of the split tree.
  - Checks: `npx vitest run src/components/views/chat/threadSplitTree.test.ts src/components/views/chat/ThreadGrid.test.tsx`.

- **S2 — Thread Header Split Controls & Quick-Picker Pane (`SingleThreadHeader.tsx`, `ThreadSplitPickerPane.tsx`)**:
  - Verbatim:
    > "dice split. Right, split down. Y bueno, esas serían como las opciones que ofrece."
    > "dale vamos con eso"
  - Behavior:
    1. Add a direct `Split Right` button (`data-testid="thread-split-right-btn"`, `Columns2` icon, `Ctrl+\`) and a Split Layout dropdown menu button (`data-testid="thread-split-menu-btn"`) to `.chat-thread-header__trailing`.
    2. The Split Layout menu offers `Split Right` (`Ctrl+\`) and `Split Down` (`Ctrl+Shift+\`), and when multi-pane (`isMulti`), also offers `Swap Panes`, `Equalize Panes`, `Maximize Pane` / `Restore Pane`, and `Close Pane` (`Ctrl+W`).
    3. When multi-pane, expose direct `Maximize Pane` / `Restore Pane` (`data-testid="thread-pane-maximize-btn"`) and `Close Pane` (`data-testid="thread-pane-close-btn"`) controls in the pane header, and allow dragging `.chat-thread-header__title-wrap` to reorder panes.
    4. Splitting via header button, split menu, or keyboard shortcut opens an inline `ThreadSplitPickerPane` (`data-testid="thread-split-picker"`) in the new pane with search input, `New thread` action (`data-testid="thread-split-picker-new"`), thread list (highlighting threads already open), and `Esc` / `×` dismissal.
  - Checks: `npx vitest run src/components/views/chat/ThreadGrid.test.tsx src/components/views/chat/SingleThreadPane.test.tsx`.

- **S3 — Sidebar Entry Points, Drag-and-Drop & Focus Preservation (`ThreadRoster.tsx`, `useChatSession.ts`)**:
  - Verbatim:
    > "Primero haces clic en un chat apretando el control, clic. ... Luego haces clic derecho y ahí debería aparecer la opción de splitear o hacer algo."
    > "dale vamos con eso"
  - Behavior:
    1. Add right-click context menu entries `Open in Split Right` and `Open in Split Down` on every thread row in `ThreadRoster.tsx`, plus `Ctrl+Click` / `Cmd+Click` on a thread row to open directly in `Split Right`.
    2. Make thread rows draggable (`application/x-kite-thread`) onto 5-zone drop overlays (`left`, `right`, `top`, `bottom`, `replace`) on any `ThreadGrid` leaf while keeping OS file drops (`Files`) into `ChatComposer` untouched.
    3. Render a subtle `.chat-thread-row--in-split` indicator on sidebar rows currently visible in non-focused split panes.
    4. Normal click in `ThreadRoster` replaces only the focused pane (or focuses the pane if the thread is already visible) instead of collapsing the split; clicking a pane focuses it and syncs `selectedThreadId` to `App.tsx` / `RightDock`. Creating a new thread while split places it in the target/focused pane without collapsing siblings; archiving or deleting an open thread removes only its pane.
  - Checks: `npx vitest run src/components/sidebar/ThreadRoster.test.tsx src/components/views/chat/useChatSession.test.tsx`.

- **S4 — Unified Keyboard Shortcuts & Responsive Split Geometry (`useAppShortcuts.ts`, `chat-split.css`)**:
  - Verbatim:
    > "splitear y mostrar dos conversaciones? O dos threads, en nuestro caso. En una misma vista."
    > "dale vamos con eso"
  - Behavior:
    1. Route `split-vertical` (`Ctrl+\`) and `split-horizontal` (`Ctrl+Shift+\`) in `useAppShortcuts.ts` to Thread Split actions when `workMode === 'chat' && !settingsOpen && !routinesOpen`, preserving existing `code` mode splits otherwise. Route `close-pane` to close the focused split pane in Thread mode when multi-pane.
    2. Add `@container chat-thread` responsive rules in `chat-split.css` using semantic design tokens (`AGENTS.md` §1–§2) so narrow split panes at `1366x840` and `960x680` (with or without `RightDock`) collapse non-essential header badges and keep transcripts/composers free of horizontal overflow or sibling overlap. Also collapse the composer permission trigger (`PermissionPickerPopover`) at narrow container widths (`@container composer-main (width <= 560px)`) to an icon-only control with mode-differentiated icons/tints while preserving the full text label on wide containers and lowering the footer two-row wrap threshold (`<= 430px`).
    3. Verify live end-to-end split flow, pane focus preservation, compact permission control, and layout geometry via Desktop CDP E2E (`scripts/e2e/specs/ui-layout.e2e.mjs`) at `1366x840` and `960x680`.
  - Checks: `npm run verify:gate -- --tier large` + Independent Visual Verifier (`1366x840` and `960x680` PNG audit).

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Create `src/components/views/chat/threadSplitTree.ts`, `src/lib/threadSplitNav.ts`, and `src/components/views/chat/threadSplitTree.test.ts` (RED -> GREEN). Working tree verified via `verify:gate` `2026-11-28T23-08-52-269Z`.
- [x] **T2** (`S1, S3`, Risk: `item 3 (shared thread grid persistence schema and sidebar-to-chat selection contract)`, route: `inline`): Upgrade `src/components/views/chat/hooks/useChatGridPersistence.ts` and `src/components/views/chat/useChatSession.ts` for split tree state, v2 persistence, thread loading, focus preservation, and event bus wiring, with regression tests in `useChatSession.test.tsx`. Working tree verified via `verify:gate` `2026-11-28T23-08-52-269Z`.
- [x] **T3** (`S2, S4`, Risk: `item 3 (shared SingleThreadHeader and ThreadGrid UI)`, route: `inline`): Create `src/components/views/chat/styles/chat-split.css` and `src/components/views/chat/pane/ThreadSplitPickerPane.tsx`, and update `SingleThreadHeader.tsx`, `SingleThreadPane.tsx`, `ThreadGrid.tsx`, and `ChatView.tsx` with split controls, draggable dividers, 5-zone drop overlays, and responsive container rules + tests in `ThreadGrid.test.tsx`. Working tree verified via `verify:gate` `2026-11-28T23-08-52-269Z`.
- [x] **T4** (`S3, S4`, Risk: `item 3 (shared ThreadRoster context menu, App shortcuts, and sidebar deletion handlers)`, route: `inline`): Wire `ThreadRoster.tsx`, `sidebar-pro.css`, `useAppShortcuts.ts`, and `useAppSidebarHandlers.ts` for split context menu, `Ctrl+Click`, drag-and-drop, keyboard shortcuts, and pane cleanup + tests in `ThreadRoster.test.tsx`. Working tree verified via `verify:gate` `2026-11-28T23-08-52-269Z`.
- [x] **T5** (`S1, S2, S3, S4`, Risk: `item 3 (Thread split layout across ChatView, Sidebar, and global shortcuts)`, route: `inline`): Extend `scripts/e2e/specs/ui-layout.e2e.mjs`, run `npm run verify:gate -- --tier large`, complete Independent Visual Verifier PNG audit (`1366x840` & `960x680`), and close ODD. Working tree verified via `verify:gate` `2026-11-28T23-08-52-269Z` + Verifier Round 2 `APPROVE`.
- [x] **T6** (`S4`, Risk: `item 3 (shared ChatComposer permission trigger and responsive footer layout)`, route: `inline`): Update `src/components/views/chat/composer/PermissionPickerPopover.tsx`, `src/components/views/chat/composer/composer.css`, `src/components/views/chat/ChatComposer.test.tsx`, and `scripts/e2e/specs/ui-layout.e2e.mjs` for narrow icon-only permission control with distinct mode icons/tints, then re-verify with `verify:gate` and Independent Visual Verifier. Working tree verified via `verify:gate` `2026-11-28T23-30-27-886Z` + Verifier `APPROVE`.

## Log

- **L1 (2026-11-28)**:
  > "Quiero que hagamos una mejora en cuanto a algo bien específico. ... splitear y mostrar dos conversaciones? O dos threads, en nuestro caso. En una misma vista. Quedan como acopladas. Y bueno, hay un tercero que sería la sidebar derecha. Eso queda aparte, claramente."
  > "Primero haces clic en un chat apretando el control, clic. ... Luego haces clic derecho y ahí debería aparecer la opción de splitear o hacer algo. ... dice split. Right, split down. Y bueno, esas serían como las opciones que ofrece."
  > "dale vamos con eso"
  - Created clean-room ODD specification (`S1`–`S4`, `T1`–`T5`) and Engram mirror (`odd/thread-split-view/tasks`).

- **L2 (2026-11-28)**:
  - **Round 1 Verifier Fix**: Fixed narrow split pane header truncation/overlap diagnosed in Round 1 review — updated `src/components/views/chat/styles/chat-split.css` to target `.chat-thread-header__branch-btn` alongside `.chat-thread-header__branch` in `@container chat-thread` rules (`<= 560px` / `<= 460px`), added `overflow: hidden` on `.chat-thread-header__place`, bounded `.chat-thread-header__ws-btn` width, preserved `.chat-thread-header__title-wrap` minimum shrink width, and aligned `.chat-thread-header__split-btn` border radius to `var(--control-radius, 8px)`. Added `assertThreadSplitHeaderGeometry` assertions across all 3 split viewports (`1366x840`, `1366x840 + RightDock`, `960x680`) in `scripts/e2e/specs/ui-layout.e2e.mjs`.
  - **Quality Gate (`2026-11-28T23-08-52-269Z`)**: `npm run verify:gate -- --tier large --files <21 split files> --continue-on-error` -> **`VERDICT: PASS`**. Stages: `ipc` PASS, `design` PASS (0 errors working-tree; 0 warnings on split files), `sanitizer` PASS, `quality-tests` PASS, `tsc` PASS (0 errors repo-wide), `vitest` PASS (`src/components/views/chat` + `ThreadRoster.test.tsx`; 55 files / 511 targeted tests passed earlier with `Sidebar.test.tsx` and `AppMainStage.test.tsx`), `cargo` not-applicable, `e2e` PASS (`2/2`: `thread-streaming`, `ui-layout`).
  - **Independent Visual Verifier (Round 2)**: Explicit **`APPROVE`** after inspecting `report.json`, `verifier-handoff.md`, both `process-logs.txt`, and all 24/24 PNGs under `test-results/e2e/2026-11-28T23-09-22-710Z/` (`07d-thread-split-1366x840.png`, `07e-thread-split-rightdock-1366x840.png`, `07f-thread-split-960x680.png`, plus baseline `01`–`10` and streaming `01`–`05`), confirming zero header crush/overlap, clean divider alignment, independent `RightDock`, intact `.mode-toggle--stadium` TitleBar, and clear `.chat-thread-row--in-split` sidebar indicator.
  - **Working Tree Commit Note**: Feature files remain cleanly uncommitted in the working tree rather than split-committed on top of `1a2a315`, because `feat/agents-platform-v4` contains an active pre-existing uncommitted WIP tree whose modified files (`ThreadRoster.tsx`, `useChatSession.ts`, `SingleThreadPane.tsx`, `ChatView.tsx`, `sidebar-pro.css`) import other uncommitted WIP modules (`SidebarQuickNav.tsx`, `sidebar/types.ts`, `chat/types.ts`, `driverDeclaration.ts`, `catalogEmptyState.ts`).
  - `Risk: item 3 (shared ThreadGrid, SingleThreadHeader, ThreadRoster, thread grid persistence v2 schema, and App shortcut routing)`.

- **L3 (2026-11-28)**:
  > "Ok, no está mal, pero el otro sí algunos problemas con el muestrado completo de todo. Mira, en lugar de tener que mostrar siempre lo de full access en su totalidad. ¿Qué tal si cuando hay espacios reducidos mostramos solamente el logo? Vería que eso soluciona bastante las cosas, ¿no?"
  > "si hazlo"
  - **T6 Implementation**: Differentiated `PermissionPickerPopover.tsx` icons/tones (`LockOpen` amber warning for `fullAccess`, `Eye` accent for `readOnly`, `ShieldCheck` default) with `data-testid="composer-permission-trigger"`, collapsible `.kite-composer-permission-label`/`.kite-composer-permission-chevron`, and icon indicators inside dropdown menu items. Updated `composer.css` (`@container composer-main (width <= 560px)` icon-only `28x28` button with semantic `--warning-tint`/`--accent-tint` fills and lowered footer wrap threshold to `<= 430px`), added unit tests in `ChatComposer.test.tsx`, and added `assertComposerPermissionCompact` checks across `07b` (wide expanded), `07d`, `07e`, and `07f` (narrow icon-only) in `scripts/e2e/specs/ui-layout.e2e.mjs`.
  - **Quality Gate (`2026-11-28T23-30-27-886Z`)**: `npm run verify:gate -- --tier large --files <T6 4 files>` -> **`VERDICT: PASS`** (`ipc` PASS, `design` PASS 0 errors, `sanitizer` PASS, `quality-tests` PASS, `tsc` PASS 0 errors, `vitest` PASS, `e2e` PASS `2/2` `thread-streaming` + `ui-layout`).
  - **Independent Visual Verifier**: **`APPROVE`** across both `process-logs.txt` and all 24/24 PNGs under `test-results/e2e/2026-11-28T23-30-55-046Z/` (`07b-orchestrator-composer-1366x840.png`, `04-compact-open-dock-960x680.png`, `07d-thread-split-1366x840.png`, `07e-thread-split-rightdock-1366x840.png`, `07f-thread-split-960x680.png`, plus baseline & streaming captures). Working tree left cleanly uncommitted on `feat/agents-platform-v4`.
  - `Risk: item 3 (shared ChatComposer permission trigger and responsive footer layout)`.
