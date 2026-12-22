# Workbench Pane & Tab Context Menus

- **Slug**: `workbench-pane-and-tab-menus`
- **Status**: `completed`
- **Module**: Center Workbench (`src/lib/workbench/`, `src/components/workbench/`)
- **Scope Tier**: Tier 2 (Scoped Visual / State)
- **Risk**: `none` (client-side workbench state reducer and UI menus only; no schema, IPC, security, or concurrency changes)
- **Agent Impact**: `none` — UI tab/pane management only; does not alter agent MCP tools, prompt compilation, policies, routines, ESTOP, or skills.
- **Test runner**: `npx vitest run src/lib/workbench/layoutTree.test.ts src/lib/workbench/workbenchStore.test.ts src/components/workbench/WorkbenchStage.test.tsx src/components/workbench/WorkbenchComponents.test.tsx`

## Specs

- **S1 (Pane `...` Overflow Menu)**: Each split pane/group header in `WorkbenchTabStrip` displays a trailing `...` (`MoreHorizontal`) menu button with bulk actions scoped to that pane:
  - Close tab (active unpinned tab, when present)
  - Close others (all other unpinned tabs in the pane)
  - Close to the left (unpinned tabs before the active tab)
  - Close to the right (unpinned tabs after the active tab)
  - Close all tabs (all unpinned tabs in the pane)
  - Maximize / Restore pane (when `totalGroups > 1`)
  - Close pane (when `totalGroups > 1`)
- **S2 (Tab Right-Click Context Menu)**: Right-clicking any tab in `WorkbenchTabStrip` opens an anchored context menu targeting that tab with:
  - Pin / Unpin tab
  - Close (disabled when pinned)
  - Close others
  - Close to the left
  - Close to the right
  - Close all tabs (in this pane)
- **S3 (Pinned Tab & Split Hygiene)**: Bulk close operations (`CLOSE_OTHER_TABS`, `CLOSE_TABS_TO_SIDE`, `CLOSE_ALL_TABS_IN_GROUP`) preserve pinned tabs. If closing all unpinned tabs leaves a group empty inside a split, collapse the empty group only on explicit `Close pane` or when closing the last tab via single `Close`; wait — preserve pinned tabs when present, and if zero tabs remain in a single root group keep the empty launcher. When zero tabs remain in a split group after `Close all tabs`, collapse the empty split group cleanly just like `closeTab`.
- **S4 (Accessibility & Dismissal)**: Both menus support `role="menu"` / `role="menuitem"`, `Escape` and outside-click dismissal, keyboard navigation (`ArrowDown`/`ArrowUp`), and never trigger native window drag (`data-no-drag`).

## Tasks

- [x] **T1 (S3)**: Add pure bulk-close helpers (`closeOtherTabs`, `closeTabsToSide`, `closeAllTabsInGroup`) in `src/lib/workbench/layoutTree.ts` + reducer actions in `src/lib/workbench/workbenchStore.ts` + RED/GREEN unit tests. `Risk: none`.
- [x] **T2 (S1, S2, S4)**: Add `WorkbenchPaneMenu` (`...` button) and tab right-click context menu in `src/components/workbench/WorkbenchTabStrip.tsx` + `WorkbenchStage.tsx` + `workbench.css` + RED/GREEN Vitest coverage. `Risk: none`.

## Log

- **2026-12-19**: User requested adding a three-dots menu to every split view/pane and right-click context menu to every open thread/file tab with Close left, Close right, Close others, Close all in view, and Close pane actions.
