# Per-Thread Workbench Views & Explicit Symmetric Thread Fusion

- **Slug**: `thread-scoped-workbench-and-manual-fusion`
- **Status**: `completed`
- **Module**: Center Workbench & RightDock View Scoping (`src/lib/workbench/`, `src/components/workbench/`, `src/components/app/AppWorkbenchAdapter.tsx`, `src/components/dock/dockScopeStore.ts`, `src/App.tsx`, `src/components/views/chat/pane/SingleThreadHeader.tsx`)
- **Scope Tier**: Tier 3 (Workbench Session Model, `+` Omnibox Conversation Search, Cross-View RightDock & Split Isolation)
- **Risk**: `item 1 (persisted thread-to-view association map and workbench layout storage keys per thread view), item 3 (changes WorkbenchCreateMenu catalog with Add Conversation category and updates AppWorkbenchAdapter/useWorkbenchController scope behavior), item 6 (multi-view layout isolation and symmetric unfusion across Left Sidebar, Center Workbench splits, BrowserView, and RightDock)`
- **Agent Impact**: `none` — Frontend workbench/dock view scoping and `+` omnibox UI only; no agent MCP tools, prompt compiler, policies, routines, or skill contracts changed.
- **Test runner**: `npx vitest run src/lib/workbench/threadViewAssociation.test.ts src/components/workbench/WorkbenchComponents.test.tsx src/components/workbench/WorkbenchStage.test.tsx src/components/workbench/WorkbenchHost.test.tsx src/components/app/AppWorkbenchAdapter.test.tsx src/components/dock/dockScopeStore.test.ts src/components/RightDock.test.tsx`

---

## Non-Goals

- Does NOT alter the 3-column flush-to-`y = 0` `36px` shell chrome height, `<WindowCaptionOverlay />`, or bottom `<StatusBar />` (`AGENTS.md §3`).
- Does NOT change Left Sidebar project/branch grouping or thread list persistence in SQLite.
- Does NOT delete or break legacy `spaceScope.ts` helpers used by worktree metadata or remote node resolution.

---

## Specs

- **S1 (Per-Thread Isolated Views by Default — Zero Automatic Tab Piling)**:
  1. Clicking different threads in the Left Sidebar switches to each thread's own isolated Workbench view (`thread:<anchor>`) instead of accumulating every clicked thread into a shared workspace/branch tab strip.
  2. Each unassociated thread owns its own Center Workbench layout (tabs, horizontal/vertical splits, files, diffs, terminals, browser panes) and its own RightDock scope (`thread:<anchor>`).
  3. Clicking **New thread** from the Left Sidebar opens a clean solo draft view rather than stacking into the previously active thread's workbench.
- **S2 (Manual Conversation Search & Addition via `+` Omnibox and Split Launcher)**:
  1. Extend `WorkbenchCreateMenu` (`+` button) and `createMenuCatalog.ts` with an **`Add Conversation`** (`category: 'thread'`) section that lists recent conversations (excluding already-open tabs in the current view) and fuzzy-searches across all conversations when typing.
  2. Selecting a conversation from `+` -> **Add Conversation**, selecting a thread from Split -> **New pane** -> **Recent Threads**, or creating **`+` -> Agent Thread** explicitly associates (fuses) that thread into the active workbench view.
- **S3 (Symmetric Thread Fusion & Clean Separation on Close)**:
  1. When Thread B is manually added into Thread A's view, both threads become symmetrically fused onto that shared view (`thread:<anchor>`): they share Center splits, open files/diffs/terminals/browsers, and the same RightDock scope.
  2. Navigating from the Left Sidebar to an unassociated Thread C switches cleanly to Thread C's isolated view + RightDock. Returning from the Left Sidebar to either Thread A or Thread B restores their shared fused view and focuses the clicked thread tab.
  3. Closing **any** thread tab from a fused view (including closing the original anchor Thread A while Thread B remains open!) cleanly disassociates the closed thread:
     - Remaining open thread(s) keep all open splits, live surfaces, and the shared RightDock in-place via scope rebinding (`REBIND_SCOPE` + `rebindDockScopeState(..., { overwrite: true })`) with zero remount/flicker.
     - The closed thread's old workbench storage and dock scope are separated cleanly so selecting it later from the Left Sidebar opens its own clean, independent view + RightDock.
  4. Materializing an ephemeral draft (`draft` / `draft-*`) into a real thread ID (`kite:thread-materialized` or ID upgrade) preserves both solo view state and fused-group membership seamlessly.

---

## Tasks

- [x] **T1 (S1, S3)**: Create `src/lib/workbench/threadViewAssociation.ts` (persisted symmetric thread-to-view association store + `useThreadViewAnchor` hook + `associateThreadIntoView`, `disassociateThreadFromView`, `rebindThreadAssociation`, `resetThreadViewAssociationsForTests`), add `REBIND_SCOPE` action + `rebindWorkspaceScope` in `workbenchStore.ts`/`useWorkbenchController.ts`, add optional `{ overwrite?: boolean }` to `rebindDockScopeState` in `dockScopeStore.ts`, and cover all fusion/unfusion/anchor-close/materialization cases in `threadViewAssociation.test.ts`. `Risk: item 1`.
- [x] **T2 (S2)**: Extend `workbenchUiTypes.ts`, `createMenuCatalog.ts`, `WorkbenchCreateMenu.tsx`, and `WorkbenchStage.tsx` so the `+` omnibox lists and fuzzy-searches existing conversations (`Add Conversation`), dispatches `onSelectThread` to fuse them into the active pane, and add tests in `WorkbenchComponents.test.tsx`. `Risk: item 3`.
- [x] **T3 (S1, S2, S3)**: Update `AppWorkbenchAdapter.tsx` to scope Workbench views per `thread:<viewAnchor>`, stop auto-stacking threads on sidebar switches, associate threads on manual `+` / `New pane` / `+ Agent Thread` actions, symmetrically disassociate + rebind in-place when any thread tab (anchor or member) is closed, handle draft materialization, pass `scopeKey={workbenchViewScopeId}` to `BrowserView`, and update `AppWorkbenchAdapter.test.tsx`. `Risk: item 6`.
- [x] **T4 (S1, S3)**: Update `src/App.tsx` and `src/components/views/chat/pane/SingleThreadHeader.tsx` to derive `dockScopeKey` from `useThreadViewAnchor(activeDockThreadId)` instead of workspace-wide `spaceKey`, ensuring RightDock isolates per thread and stays shared across fused threads until disassociated. Verify full Vitest, `tsc`, `vite build`, `verify:design`, `verify:ipc`, and `audit-references`. `Risk: item 6`.

---

## Log

- **2026-12-20**: User requested stopping automatic conversation tab stacking in the top Workbench bar when clicking threads in the Left Sidebar, making multi-conversation views strictly manual/optional (via `+` conversation search or splitting), and isolating splits and RightDock per thread unless threads are explicitly fused together. Approved **Option A** (symmetric live fusion: both threads share splits and RightDock while open together, not anchored solely to the original owner; closing either thread cleanly separates it from the surviving view and RightDock).
- **2026-12-20 (Completed)**: Implemented T1–T4 and verified green across 10 Vitest suites (107/107 tests passing: `threadViewAssociation`, `workbenchStore`, `WorkbenchComponents`, `WorkbenchStage`, `WorkbenchHost`, `AppWorkbenchAdapter`, `dockScopeStore`, `RightDock`, `SingleThreadHeader`, `useAppSidebarHandlers`), `npx tsc --noEmit` (0 errors), `npx vite build` (7,643 modules), `verify:design` (13 files, 0 errors), `verify:ipc` (0 new broken calls), and `audit-references` (872 files clean).
- **2026-12-20 (Post-trial fix — non-anchor close ping-pong loop)**: Trialing the installed `v0.1.148` build reproduced an infinite `A <-> B` alternating loop when opening a new thread (`t-2` or `draft-*`) beside an open thread (`t-1`) and closing the newly opened non-anchor tab while it was `selectedThreadId`. Root cause: `handleWorkbenchDispatch` in `AppWorkbenchAdapter.tsx` only called `onSelectThread` when `anchorChanged` was `true`, leaving `selectedThreadId` on the detached non-anchor thread so `storageWorkspaceId` flipped to `thread:<closed>` while child `WorkbenchStage` emitted unguarded `handleActiveTabChange(tab-thread-<anchor>)` and `useWorkbenchController` reloaded the detached scope via `REPLACE_STATE` (and persisted `thread:draft-*`). Fixed by extracting `src/components/app/workbenchThreadClose.ts` (`applyWorkbenchCloseTransition`, keeping `AppWorkbenchAdapter.tsx` under 1,000 lines) to select the surviving thread before disassociation, guarding `handleActiveTabChange` during scope transitions (`state.workspaceId !== storageWorkspaceId || lastSyncedSpaceRef !== storageWorkspaceId`), and skipping `localStorage` persistence for ephemeral `thread:draft-*` scopes via `shouldPersistScope` in `useWorkbenchController.ts`. Added two stateful React-harness regression tests in `AppWorkbenchAdapter.test.tsx` (confirmed RED before fix, GREEN after).
