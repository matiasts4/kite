# Calm Subagent Rows, In-Pane Subagent Sheet & Smooth Code Viewer

- **Slug**: `subagent-calm-rows-sheet-and-viewer-perf`
- **Status**: `completed`
- **Module**: Files Code Viewer (`src/components/views/files/`), Chat Subagent Surfaces (`src/components/views/chat/`), Subagent Sheet (`src/components/views/chat/subagents/`), Subagent Inspector Header & Filters (`src/components/views/subagents/`), Navigation (`src/lib/subagentNav.ts`)
- **Scope Tier**: Tier 3 (Multi-Surface Subagent UX Redesign + In-Pane Sheet + Virtualized Viewer Perf)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — strictly presentation, sheet navigation, and virtualized scroll performance; zero MCP tool schema, prompt compilation, policy, routine, or ESTOP contract changes.`
- **Risk**: `item 6 (multi-surface UI regression checks covering code viewer scroll, chat subagent rows/groups, in-pane sheet focus/Escape/approval handling, and inspector filter popover)`
- **Test runner**: `npx vitest run src/components/views/files/VirtualizedCodeViewer.test.tsx src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/chat/ChatItemRow.test.tsx src/components/views/chat/longThreadPerformance.test.tsx src/components/views/chat/subagents/SubagentSheetHost.test.tsx src/components/views/subagents/`, `npx tsc --noEmit`, `node scripts/quality/verify-design.mjs --files <touched>`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Non-Goals

- Does NOT duplicate or alter `odd/tasks/agent-cockpit-and-calm-sidebar-rows.md` (`AgentControlPanel.tsx`, `AgentItemsPanel.tsx`, `SidebarAgentRow`, `agents.rs`, `agent_items.rs`).
- Does NOT modify backend IPC schemas, `dispatch/mcp/`, or subagent persistence formats.
- Does NOT remove existing `SwarmActivityCard`, `SwarmBoardInspector`, or RightDock `SubagentInspectorView` capabilities; reorganizes header switches into calm controls and adds the in-pane sheet as the primary drill-down from chat.

---

## Specs

### S1 — Smooth High-Velocity Scrolling in `VirtualizedCodeViewer`
- **Verbatim requirement**: *"Uno de los problemas que noté al ir como navegando en este archivo de código, eh, no se nota cien por ciento fluido... al navegar rápidamente como que no se nota tan tan fluido. No sé si hay algún límite o algo. Pero es algo que tal vez podamos revisar."*
- **Behavior**:
  1. Coalesce scroll events with `requestAnimationFrame` (canceling on unmount) and quantize window updates by chunk step (`WINDOW_STEP = 16` lines) with larger buffer (`OVERSCAN_LINES = 60`) so fast scrolling cuts React re-renders dramatically without blank gaps.
  2. Apply `transform: translate3d(0, <px>px, 0)` directly on `.files-gutter-window` and `.files-code-window` (with `will-change: transform; contain: layout style;`) instead of updating `--files-code-offset-y` on the `.files-code` parent container.
  3. Memoize individual code line rows and reuse cached token style objects so unchanged lines do not allocate or reconcile on window updates.
  4. On oversized files (`> 150,000` chars), never call synchronous full tokenization on every scroll frame while actively sliding; keep plain lines instant during scroll and trigger async highlighting smoothly once settled (or from cache synchronously if already cached).
- **Risk**: `none`

### S2 — Calm Single-Line Subagent Rows & Collapsed-by-Default Groups
- **Verbatim requirement**: *"La vista de los subagentes, por ejemplo cuando se lanzan en el chat, o en la parte lateral, se ven como poco profesional... analizaras mucho como los muestran ellos, en qué formato, eh, cómo se muestran sus cajitas, qué pasa cuando les haces clic."*
- **Behavior**:
  1. Single subagent entries in the main chat transcript render as calm, flat **single-line rows** (restrained icon/avatar + tiny static status dot while working, label, quiet inline state/meta, hover/focus-within `Stop` and `Open` controls rendered inline in flex flow to the left of the diff chip so diff counts never overlap, jump, or lose clickability, with zero layout shift and full keyboard tab reachability at rest).
  2. Clicking the row expands/toggles an inline quiet disclosure showing current activity or settled result plus compact facts (`role · model · tokens`) and a subtle diff chip only when files changed; clicking `Open` (or the row trigger when backed and appropriate) opens the subagent in the in-pane sheet.
  3. Multi-subagent groups (`SubagentGroupRow`) default to **collapsed** with one calm headline line (`Kicked off N subagents` / `Ran N subagents · verdict · elapsed · tokens`), showing inline adverse alert (`1 failed`) immediately if any sibling already failed while others run. Expanding shows clean flat nested child rows (no heavy tinted card walls, no pulsing fleet bar, no simultaneous `live-tool-shine` text sweep or 2-column cramped boxes).
  4. Unify status glyphs on restrained dots (static dot in transcript rows; animated indicator reserved for focused active headers/switchers; respect `prefers-reduced-motion`).
- **Risk**: `item 6 (updates older card-chrome assertions in SubagentActivityCard.test.tsx / ChatItemRow.test.tsx to match confirmed calm rows)`

### S3 — Companion Split Subagent Pane in Center Workbench
- **Verbatim requirement**: *"Tiene varias partes translúcidas, eh la parte donde se muestra tampoco me gusta mucho... splitear el espacio y ver los subagentes a un lado... la idea no es que sea como, 100% sólido. El color me refiero. Puede tener las traslucidez y bueno, defectos de otras partes, pero, lo que pasa es que era mucho, es lo que me había generado últimamente. Entonces, vamos con eso."*
- **Behavior**:
  1. Add `'subagent'` as a first-class `WorkbenchTabKind` across `src/lib/workbench/types.ts`, `WorkbenchTabStrip.tsx`, `WorkbenchCreateMenu.tsx`, `WorkbenchHost.tsx`, `workbenchUiTypes.ts`, `useWorkbenchController.ts`, and `AppWorkbenchAdapter.tsx`.
  2. Clicking a subagent row in chat dispatches `WORKBENCH_OPEN_SUBAGENT_EVENT` via `openSubagentInWorkbench(req)`, splitting the Center Workbench horizontally beside the active thread and reusing any existing companion `editor | diff | subagent` group (falling back to `openSubagentInRightDock` when no workbench listener is mounted).
  3. Render `<SubagentWorkbenchSurface />` inline in the companion split using Kite's standard `--glass-island-bg` pane translucency (zero scrim, zero `backdrop-filter: blur(...)`, zero floating rounded sheet overlay). Reuse `SubagentSheetHeader` (hierarchical spawn-depth switcher, role chip, `Needs you` pill, subtitle, `Stop`, `Open in dock`, `×`) and `SubagentSheetBody` (`Prompt` folded to 3 lines, step stream, left-bordered `Result`/`Failed` Markdown, approval slot).
  4. Remove the floating `<SubagentSheetHost>` overlay and `inert` lock from `SingleThreadPane.tsx`.
- **Risk**: `item 6 (workbench split tab kind, companion group reuse, and live event sync)`

### S4 — Simplified Inspector Header & Filter Popover
- **Verbatim requirement**: *"actualmente no me gusta mucho la parte de agentes que tenemos. Se puede mejorar mucho. No lo sé, la parte de los switches, em las vistas detalladas de cada uno"*
- **Behavior**:
  1. Replace stacked segmented switch bars inside `AllThreadsAgentsView.tsx` and `GlobalSubagentsView.tsx` with a single compact toolbar line (`status` filter popover + existing `workspace`/`history` select menu) and calm summary counters.
  2. Tighten `SubagentInspectorHeader.tsx` and `inspector.css` so drilled-in views show one quiet header hierarchy without redundant duplicate telemetry bars, while keeping `Swarm`, `All Threads`, `Subagents`, and `This Thread` reachable cleanly.
  3. Keep `SidebarAgentsBand` coordinated with `odd/tasks/agent-cockpit-and-calm-sidebar-rows.md` without conflicting edits.
- **Risk**: `item 6 (updates inspector filter/switch UI cleanly with unit test verification)`

---

## Tasks

- [x] **T1** (`S1`, Risk: `none`, route: `inline`): Optimize `VirtualizedCodeViewer.tsx` + `files.css` (`rAF` scroll coalescing, `WINDOW_STEP`, `OVERSCAN_LINES = 60`, direct `translate3d` GPU layer, memoized line rows + cached token styles, non-blocking oversized-file scroll highlighting) and extend `VirtualizedCodeViewer.test.tsx`.
- [x] **T2** (`S2`, Risk: `item 6`, route: `inline`): Redesign `SubagentActivityCard.tsx`, `SubagentGroupRow`, and `chat-subagents.css` to calm single-line rows, collapsed-by-default group headline, hover-only `Open`/`Stop` with zero rest shift, restrained static status dot, inline disclosure facts/result, and aligned unit tests.
- [x] **T3** (`S3`, Risk: `item 6`, route: `inline`): Add `'subagent'` `WorkbenchTabKind`, `WORKBENCH_OPEN_SUBAGENT_EVENT` / `openSubagentInWorkbench`, `<SubagentWorkbenchSurface />` reusing `SubagentSheetHeader`/`SubagentSheetBody` with standard `--glass-island-bg` translucency (zero scrim/blur overlay), companion group reuse for `editor | diff | subagent`, remove `<SubagentSheetHost>` overlay from `SingleThreadPane.tsx`, and verify in `AppWorkbenchAdapter.test.tsx`.
- [x] **T4** (`S4`, Risk: `item 6`, route: `inline`): Consolidate stacked segmented filter switches in `AllThreadsAgentsView.tsx`, `GlobalSubagentsView.tsx`, and `AgentsFilterMenus.tsx` into one clean toolbar row with compact filter menu, tighten `SubagentInspectorHeader.tsx` / `inspector.css` calm spacing, and update affected subagent inspector tests.
- [x] **T5** (`S1–S4`, Risk: `item 6`, route: `inline`): Run Vitest across all touched suites, `npx tsc --noEmit`, scoped `node scripts/quality/verify-design.mjs`, and `node .kite/sanitizer/audit-references.mjs --check`; mirror closeout to Kite Unified Memory.
- [x] **T6** (`S2`, Risk: `none`, route: `inline`): Fix hover/focus action overlap over `.chat-subagent-row__diff-chip` by moving `.chat-subagent-row__actions` inline before the diff chip (omitted when neither stoppable nor inspectable) and keeping actions visually clipped + focusable at rest with zero overlap or shift on hover/focus.

---

## Log

- **L1 (2026-12-19 — Builder Requirements & Confirmation)**:
  - Builder reported non-100%-fluid fast scrolling in `VirtualizedCodeViewer` and requested a deep comparative redesign of subagent cards, sidebar switches, click behavior, and detail views.
  - Builder confirmed full recommended totality (*"vamos con eso"*): Option 1 (in-pane slide-up sheet with open-in-tab escape hatch), calm collapsed single-line rows, simplified inspector switches/header, and `VirtualizedCodeViewer` scroll optimization.
  - Comparative notes saved separately in gitignored `.kite/tasks/subagents-and-codeviewer-reference.md`.
- **L2 (2026-12-19 — Implementation & Verification Complete)**:
  - T1–T5 completed and verified green: `VirtualizedCodeViewer.test.tsx` (5/5), `SubagentActivityCard.test.tsx` (17/17), `ChatItemRow.test.tsx` (47/47), `SubagentSheetHost.test.tsx` (2/2), `AllThreadsAgentsView.test.tsx` (8/8), `SubagentInspectorView.test.tsx` (27/27), `SwarmBoardInspector.test.tsx` (15/15); `npx tsc --noEmit` exit 0; scoped `node scripts/quality/verify-design.mjs` 0 errors across 21 files; `node .kite/sanitizer/audit-references.mjs --check` `[AUDIT CLEAN]` (656 files).
  - Note: desktop CDP visual inspection in a fresh build remains pending if builder requests `v0.1.146` packaging.
- **L3 (2026-12-19 — Builder Feedback: Replace Floating Sheet With Companion Split)**:
  - Fixed duplicate `@import` on line 307 of `chat-subagents.css` caught by Vite HMR overlay; full `npm run build` (`tsc && vite build`) exited 0 (`7603 modules`).
  - Builder found the floating slide-up sheet overly translucent/foggy and requested a side-by-side companion split matching Kite's normal `--glass-island-bg` translucency (without heavy scrim or `backdrop-filter: blur`).
  - Replaced `<SubagentSheetHost>` overlay in `SingleThreadPane.tsx` with first-class `'subagent'` `WorkbenchTabKind` rendered via `<SubagentWorkbenchSurface />` inside the Center Workbench horizontal companion split (reusing any existing `editor | diff | subagent` group).
- **L4 (2026-12-20 — Builder Report: Subagent Row Action Buttons Overlap Diff Chip)**:
  - Builder reported with screenshot: *"Mira, hay cierta superposición que me gustaría corregir y que se vea en la imagen, donde hay unos cuantos botones. que se ven sobre la parte de modificaciones, o cantidad de líneas modificadas. Esa parte, bueno, me gustaría llegar a mejorarla y corregir, porque se está viendo bastante mal. Superpuesto, básicamente."*
  - Root cause: `.chat-subagent-row__actions` used `position: absolute; right: 30px; z-index: 2` with a translucent `linear-gradient(..., var(--hover-fill) 32%)`, painting `Stop` + `Open` directly over `.chat-subagent-row__diff-chip`.
  - Fix tracked under `T6` (`S2`): move `.chat-subagent-row__actions` inline before `.chat-subagent-row__diff-chip` (only rendered when `canStop || isInspectable`), visually clip while focusable at rest, and restore `position: relative` in normal flex flow on `:hover` / `:focus-within`; stabilize row height (`calc(var(--vl-control-sm, 26px) + 4px)`) and keep role titles readable on narrow panes (`min-width: 48px`).
  - Verified: `SubagentActivityCard.test.tsx` (18/18 green after observed RED), `npx tsc --noEmit` (exit 0), `verify:design` (0 errors, 1 pre-existing `max-file-lines` warning on `SubagentActivityCard.tsx`), `verify:ipc` (0 new errors), `audit-references.mjs --check` (`[AUDIT CLEAN]`, 880 files), and headless Edge Playwright layout matrix (`13/13` assertions passed across `720px` rest/hover/focus-within, no-disclosure hover, and `380px` narrow hover with zero overlap, zero diff-chip X/Y shift, and zero row height shift). Live Tauri desktop CDP re-capture remains pending next desktop build.
