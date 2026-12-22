# RightDock Simplification, Modular Mods, Top Chrome Responsiveness & Split Launcher Redesign

- **Slug**: `dock-simplification-and-top-chrome-responsiveness`
- **Status**: `completed`
- **Module**: RightDock & Top Chrome (`src/lib/panels/`, `src/lib/mods/`, `src/components/RightDock.tsx`, `src/components/dock/`, `src/components/workbench/`, `src/components/views/chat/pane/`)
- **Scope Tier**: Tier 3 (Cross-View Shell Chrome, RightDock Role Simplification, Mod Catalog Parity & Split Launcher UI)
- **Risk**: `item 3 (updates RightDock built-in panel menu, routes browser links to Center Workbench first, and adds prompts official mod), item 6 (cross-view responsive layout across Left Sidebar, Center Workbench tab strip + thread sub-bar, New pane launcher, and RightDock at standard and narrow split widths)`
- **Agent Impact**: `none` — UI shell chrome, RightDock panel menu, and frontend mod catalog only; no agent MCP tool, prompt compiler, policy, routine, or skill contract changes.
- **Test runner**: `npx vitest run src/components/dock/DockNewTabMenu.test.tsx src/components/dock/dockConfig.test.ts src/components/RightDock.test.tsx src/components/workbench/WorkbenchEmptyPane.test.tsx src/components/workbench/WorkbenchStage.test.tsx src/components/workbench/WorkbenchHost.test.tsx`

---

## Non-Goals

- Does NOT alter the 3-column flush-to-`y = 0` `36px` shell chrome height or Windows `<WindowCaptionOverlay />` inset contract (`AGENTS.md §3`).
- Does NOT remove `BrowserView` from Center Workbench tabs or delete existing Mod/sidecar/MCP-app runtime engines.
- Does NOT modify backend Rust IPC commands or agent templates.

---

## Specs

- **S1 (Lightweight RightDock Core & Browser Migration to Center Workbench)**:
  1. Restrict RightDock's core `+` new-tab menu (`builtInPanelRegistry.getStandardMenuPanels()`) strictly to **`Files`**, **`Diffs`**, and **`Terminal`** (alongside the **`Agents`** anchor tab, installed sidecars, standalone MCP Apps, and enabled Mods).
  2. Remove **`Browser`** from RightDock (`allowedRegions` excludes `'right-dock'`, `showInNewTabMenu: false`) so Browser lives strictly in the **Center Workbench** (`openBrowserInRightDock` dispatches cancelable `kite:workbench:open-browser` first so web/localhost links open in Center Workbench tabs).
  3. Remove **`voice-transcript` (`Voz`)** from RightDock (`showInNewTabMenu: false`, stop injecting voice-transcript dock tabs on `kite:open-voice-transcript` in `useDockCommands.ts`) and keep **`Tasks`** off the core RightDock `+` menu (already first-class in Left Sidebar).
- **S2 (Optional Modular Mods for Secondary Panels)**:
  1. Register **`Prompts`** (`id: 'prompts'`, `builtInPanelId: 'prompts'`) as an official built-in Mod in `src/lib/mods/modRegistry.ts` and `modTypes.ts`, alongside existing official Mods **`quotas`**, **`skills`**, **`odd-tracker`**, **`project-roadmap`**, and **`show`**.
  2. Hide all 6 from the core hardcoded RightDock menu (`showInNewTabMenu: false` in `builtInPanels.ts`) and surface them exclusively under **`DockNewTabMenu -> Mods`** when the user has enabled that Mod (`RightDock.tsx` includes `builtInPanelId` mods in `menuDockMods` and `handleOpenModTab` opens their native panel cleanly).
- **S3 (RightDock Top Bar Declutter & Narrow Tab Compaction)**:
  1. In `DockTabBar.tsx`, group secondary dock chrome buttons (*Move to Center*, *Split dock vertically*, *Full screen*) into a single compact `⋯` overflow menu (`dock-more-actions-btn` / `dock-more-actions-menu`), leaving only **`+`**, **`⋯`**, and **Hide panel** on the `36px` bar.
  2. Add container-query responsiveness on the RightDock header (`@container side-panel (width <= 380px)`): collapse inactive tab labels to crisp icon-only buttons (retaining full tooltip & aria-label) so the active tab remains readable instead of truncating every tab to 2 letters.
- **S4 (Center Top Chrome Deduplication & Responsive Sub-Bar)**:
  1. In `WorkbenchTabStrip.tsx` + `WorkbenchPaneMenus.tsx`, keep **`+`**, a single compact **Split Right** action (moving **Split Down** into the existing `⋯` pane menu alongside Split Right), and **`⋯`**, collapsing the standalone Split button on narrow panes (`<= 340px`).
  2. In `SingleThreadHeader.tsx` when mounted inside the Center Workbench (`data-workbench-subbar="true"`):
     - Omit duplicate Split controls (owned by `WorkbenchTabStrip`).
     - Omit the duplicate full thread title string (already displayed in the active Workbench tab directly above), retaining compact rename/regenerate access without crowding Project + Branch.
     - Prioritize readable width for **Project** and **Branch** selectors so Project never collapses to an empty icon; use container queries (`@container chat-thread`) to compact `Port to Node` to icon-only below `<= 640px` and hide the redundant model pill below `<= 520px` (already visible in the composer).
- **S5 (Symmetrical, Calm `New pane` Split Launcher Redesign)**:
  1. Replace the uneven staircase grid in `WorkbenchEmptyPane.tsx` + `chat-split.css` with a **symmetrical 2x2 Quick Launch grid** (`New Thread`, `Open File`, `Git Diffs`, `Browser`) with crisp icon, title, and concise 1-line hint, plus a dedicated **full-width `Terminal` bar** underneath with inline shell chips (`PowerShell`, `CMD`, `Bash`) aligned cleanly on the right (wrapping cleanly on narrow panes).
  2. Reduce visual box-in-box heaviness (hairline `--shell-seam` dividers, subtle ghost `×` close control, balanced spacing and `Recent Threads` hierarchy) while preserving 100% of keyboard navigation (`/` focus, `ArrowUp`/`ArrowDown`/`Enter`, `Escape`), URL detection, shell pills, and `data-testid` contracts.

---

## Tasks

- [x] **T1 (S1, S2)**: Simplify `builtInPanels.ts` core RightDock menu to `files`, `diffs`, `terminal` (+ `agents`), remove `browser` and `voice-transcript` from RightDock, route `openBrowserInRightDock` to Center Workbench `kite:workbench:open-browser` first, register `prompts` official Mod in `modRegistry.ts`/`modTypes.ts`, surface enabled built-in-panel Mods under `RightDock` `Mods` menu, and update tests (`DockNewTabMenu.test.tsx`, `dockConfig.test.ts`, `RightDock.test.tsx`). `Risk: item 3`.
- [x] **T2 (S3)**: Collapse `DockTabBar.tsx` secondary buttons (*Move to Center*, *Split dock*, *Full screen*) into a compact `⋯` menu, add container-query inactive-tab compaction for narrow RightDock widths, and update `RightDock.test.tsx`. `Risk: item 6`.
- [x] **T3 (S4)**: Streamline `WorkbenchTabStrip.tsx` + `WorkbenchPaneMenus.tsx` (single Split Right button + Split Down inside `⋯`, narrow container query) and declutter `SingleThreadHeader.tsx` (`data-workbench-subbar="true"`: remove duplicate splits & duplicate thread title, prioritize Project + Branch width, compact `Port to Node` and `Model` via container queries) with Vitest coverage. `Risk: item 6`.
- [x] **T4 (S5)**: Redesign `WorkbenchEmptyPane.tsx` + `chat-split.css` into a balanced 2x2 Quick Launch grid + full-width Terminal quick-shell bar with calm hairline hierarchy, preserving all keyboard/URL/shell behavior and updating `WorkbenchEmptyPane.test.tsx`. `Risk: item 6`.

---

## Log

- **2026-12-20**: User requested simplifying the RightDock sidebar (removing Browser, keeping Terminal/Files/Diffs + Agents core, converting secondary panels Prompts/Cuotas/Skills/ODD Tracker/Roadmap/Show into optional Mods, and removing unused Voice Transcripts), improving top chrome responsiveness/clutter (screenshot showing squished `Ag... T. Fi` dock tabs and duplicated title/splits/model crushing Project to `📁|v`), and redesigning the split `New pane` launcher (screenshot showing broken staircase grid with orphan holes). Approved Option A for both RightDock and Top Chrome responsiveness.
- **2026-12-20 (Completed)**: Implemented T1–T4 and verified green across 16 Vitest suites (156/156 tests passing including `panelRegistry`, `panelCommands`, `modRegistry`, `dockConfig`, `DockNewTabMenu`, `dockScopeStore`, `BottomDrawerHost`, `RightDock`, `WorkbenchEmptyPane`, `WorkbenchComponents`, `WorkbenchStage`, `WorkbenchHost`, `AppWorkbenchAdapter`, `SingleThreadHeader`, `directorUiIntent`, and `stageSnapshot`), `npx tsc --noEmit` (0 errors), `npx vite build` (7,642 modules), `verify:design` (18 files, 0 errors), `verify:ipc` (0 new broken calls), and `audit-references` (866 files clean).
