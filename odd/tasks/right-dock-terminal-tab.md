# RightDock Terminal Tab

Objective: Add a multi-instance native Terminal panel to `RightDock`'s `+ New tab` menu so users can run commands alongside conversations in Thread mode (isolated per thread via `dockScopeStore`) and in Code mode, reusing Kite's ConPTY `TerminalView` with live background persistence across tab/thread switches and deterministic PTY teardown on tab close or thread deletion.
Branch: `feat/agents-platform-v4`. Delivery strategy: `ask-on-risk` (forecast ~480 authored lines across panel registry/store, compact dock terminal view, `RightDock` wiring, lifecycle cleanup, unit tests, and CDP E2E). Test runner: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Multi-Instance Terminal Panel in RightDock `+ New tab` Menu**:
  - Verbatim:
    > "Me gustaría que en nuestro sidebar lateral agregáramos una. opción de poder abrir una terminal. Eh, básicamente una new tab. ¿Por qué nos serviría esto? Bueno, en algunos terminales, o sea, en en algunas, opciones de agentes. Se necesita correr algunos códigos y bueno. Sería bueno poder. Desplegar una terminal, al lado de la conversación."
    > "Eh, sí, creo que podríamos continuar con eso." *(confirming multiple terminal tabs per thread: `Terminal`, `Terminal 2`, etc.)*
  - Behavior:
    - Register a built-in `'terminal'` panel in `src/lib/panels/panelRegistry.ts` (`RightDockTabKind`, `PanelIconName` `'terminal'`) and `src/lib/panels/builtInPanels.ts` (`category: 'tool'`, `allowMultiple: true`, `showInNewTabMenu: true`, `allowedRegions: ['right-dock']`, `closable: true`).
    - Selecting `Terminal` from `RightDock`'s `+ New tab` menu (`DockNewTabMenu.tsx`) creates a new terminal tab in the active dock scope (`thread:<id>` in Thread mode, `'code'` in Code mode) with a unique stable `terminalSessionId`, an explicit `terminalEngine` (default `'powershell'`), and sequential labels (`Terminal`, `Terminal 2`, `Terminal 3`, ...) and focuses it immediately.
    - Extended `DockTabItem` fields (`terminalSessionId`, `terminalEngine`, `title`) are validated via `validateStoredTab` in `builtInPanels.ts` and persisted in `dockConfig.tsx` / `dockScopeStore.ts` without breaking existing stored dock tabs or legacy `'code'` migration.
    - `[Assumption]` Global shortcut `Ctrl+Alt+T` (aligned with `Ctrl+Alt+S` Agents, `Ctrl+Alt+F` Files, `Ctrl+Alt+D` Diffs; skipped on Linux where `Ctrl+Alt+T` is OS-reserved) opens `RightDock` and focuses the most recent terminal tab in the current scope, or creates a new terminal tab if none exists.
  - Checks: `npx vitest run src/lib/panels/panelRegistry.test.ts src/components/dock/dockConfig.test.ts src/components/dock/dockScopeStore.test.ts src/components/RightDock.test.tsx`.

- **S2 — Live PTY Keep-Alive Across Tab/Thread Switches & Deterministic Teardown**:
  - Verbatim:
    > "Se necesita correr algunos códigos y bueno. Sería bueno poder. Desplegar una terminal, al lado de la conversación."
  - Behavior:
    - Each dock terminal tab renders `TerminalView` (`chrome="pane"`) with its stable `sessionId={tab.terminalSessionId}`, `workspaceId={effectiveWorkspaceId}` (opening directly in the conversation's active workspace `cwd`), and `initialEngine={tab.terminalEngine ?? 'powershell'}`.
    - Switching to another `RightDock` tab (`Diffs`, `Browser`, `Files`, `Agents`, etc.), collapsing `RightDock`, or switching conversations unmounts the view **without** terminating the underlying PTY; returning to the tab re-attaches via `attach_terminal` with live state and scrollback preserved.
    - Explicitly closing a terminal tab (`handleCloseTab` in `RightDock.tsx`) MUST call `releaseTerminal(tab.terminalSessionId)` so the ConPTY process, `liveTerms` entry, and parked pollers are terminated immediately.
    - Deleting a thread (`handleDeleteThread` in `useAppSidebarHandlers.ts`) and LRU scope eviction (`pruneScopesLru` in `dockScopeStore.ts`) MUST release every `terminalSessionId` owned by that removed scope so zero orphan PTY processes leak.
    - Changing the shell/engine inside a dock terminal tab updates that tab's persisted `terminalEngine` and restarts only that tab's PTY cleanly.
  - Checks: `npx vitest run src/components/views/DockTerminalView.test.tsx src/components/RightDock.test.tsx src/components/dock/dockScopeStore.test.ts src/components/app/useAppSidebarHandlers.test.ts`.

- **S3 — Code-Mode Terminal Parity in Narrow Dock (`320px–440px`)**:
  - Verbatim:
    > "Mira, la idea es que tenga un comportamiento bastante similar a lo que ya tiene la parte de code, porque nosotros ya tenemos esa parte de terminales. Claramente. Entonces, sería simplemente utilizar lo mismo"
  - Behavior:
    - Provide `DockTerminalView` (`src/components/views/DockTerminalView.tsx` + `src/components/views/dock-terminal.css`) wrapping Kite's existing `<TerminalView chrome="pane" ... />` (identical ConPTY engine, `TerminalCanvasSurface`, drag-and-drop `Files` entry insertion, clipboard image staging, `kite:terminal-command` bus, and process-exited Restart overlay used by Code mode).
    - Render a compact `32px` pane header matching Code mode's `code-pane-header` visual language (`AGENTS.md`: `26px`/`28px` compact icon actions, `--control-radius` / `--vl-radius-sm`, zero arbitrary radii/heights): live status dot (`idle`/`working`/`failed`), terminal/engine icon, inline double-click / menu rename (`Terminal`, `Terminal 2`, ...), `+` button to spawn a new terminal tab in the current scope, and a `...` actions menu mirroring `CodePaneActionsMenu` (`Bigger Text`, `Smaller Text`, `Rename…`, `Clear Screen`, `Interrupt (Ctrl+C)`, `Restart`, plus Shell/Engine switch: `PowerShell`, `Gentle Shell`, and CLI engines).
    - During `RightDock` pointer resize (`dragging`) and open/close/inter-thread width glides (`dockMotionActive`), the terminal stays cleanly clipped without overflowing the chat stage and triggers a fit/redraw (`kite:terminal-command` `refresh`) once settled.
  - Checks: `npx vitest run src/components/views/DockTerminalView.test.tsx`, `npm run verify:design`.

- **S4 — Tier 3 Quality Gate & Visual Verification**:
  - Behavior:
    - All static checks (`tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`), unit suites, Vite build, and Desktop CDP E2E (opening multiple terminal tabs from `+ New tab`, switching tabs/threads with keep-alive, closing a tab, and verifying layout at `1366x840` and `960x680`) pass with Independent QA & Visual Verifier `APPROVE`.
  - Checks: `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`, Independent Verifier `APPROVE`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (persisted DockTabItem schema extension), item 3 (shared panelRegistry / dockConfig / dockScopeStore contracts)`, route: `inline`): Added `'terminal'` panel definition (`allowMultiple: true`, `showInNewTabMenu: true`, `TerminalGlyph`) across `dockIcons.tsx`, `panelRegistry.ts`, `builtInPanels.ts`, `dockConfig.tsx`, and `dockScopeStore.ts` (multi-instance `createTerminalDockTab` / `openOrCreateDockTerminalTab`, sequential naming, persisted validation/serialization, `updateDockTerminalTab`, and `subscribeDockScopeRemovals` hook). Evidence: RED->GREEN `panelRegistry.test.ts`, `dockConfig.test.ts`, `dockScopeStore.test.ts` (22/22 pass).
- [x] **T2** (`S2`, `S3`, Risk: `item 4 (async PTY attach/restart/teardown lifecycle)`, route: `inline`): Implemented `src/components/views/DockTerminalView.tsx` and `src/components/views/dock-terminal.css` wrapping `TerminalView` (`chrome="pane"`) with Code-mode parity header controls (status dot, inline rename, `+` new terminal, `...` actions menu with Bigger/Smaller Text, Rename, Clear, Interrupt Ctrl+C, Restart, and Shell/Engine switcher) plus resize/glide refit. Evidence: RED->GREEN `DockTerminalView.test.tsx` (3/3 pass), `verify:design` PASS.
- [x] **T3** (`S1`, `S2`, Risk: `item 3 (shared RightDock shell & panel command bus), item 4 (PTY teardown on tab close & thread delete)`, route: `inline`): Wired `'terminal'` rendering, multi-instance `+ New tab → Terminal` / `panel.open`, `Ctrl+Alt+T` shortcut (both mounted and unmounted via `useAppGlobalEvents`), `handleCloseTab` `releaseTerminal` teardown, engine switch PTY replacement, and `handleDeleteThread` / LRU scope eviction PTY cleanup in `RightDock.tsx`, `useAppGlobalEvents.ts`, and `useAppSidebarHandlers.ts`. Evidence: RED->GREEN `tsc --noEmit` PASS, 7 Vitest suites PASS (`panelRegistry`, `dockConfig`, `dockScopeStore`, `DockTerminalView`, `RightDock`, `useAppGlobalEvents`, `useAppSidebarHandlers`), `verify:ipc` PASS, `verify:design` PASS.
- [x] **T4** (`S4`, Risk: `item 1, item 3, item 4`, route: `delegated verifier`): Added Desktop CDP E2E spec (`scripts/e2e/specs/right-dock-terminal.e2e.mjs` — `RIGHT-DOCK-TERM-01`) and registered it in `docs/qa/catalog.md`. Observed: `verify:gate -- --tier large --spec right-dock-terminal,thread-right-dock-isolation,ui-layout` VERDICT `PASS` (`ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, `vitest`, `e2e` 3/3 passed), `RIGHT-DOCK-TERM-01 --sabotage=overlay` `SABOTAGE CAUGHT` (11.5s), `npx vite build` PASS, and Independent QA & Visual Verifier (`thread:2e4f0462-b3ed-4b85-be26-47ad2e564994`) returned `APPROVE` across 15 PNGs (`1366x840` & `960x680`) and 3 `process-logs.txt` (`consoleErrors=0, pageErrors=0`).

## Log

- **L1 (2026-12-04)**:
  > "Me gustaría que en nuestro sidebar lateral agregáramos una. opción de poder abrir una terminal. Eh, básicamente una new tab. ¿Por qué nos serviría esto? Bueno, en algunos terminales, o sea, en en algunas, opciones de agentes. Se necesita correr algunos códigos y bueno. Sería bueno poder. Desplegar una terminal, al lado de la conversación. Me gustaría, me gustaría que aterrizaras toda esta idea. No lo sé, quizás en un ODD o. Si es que no lo consideras necesario, no lo hagas, en el ODD."
- **L2 (2026-12-04)**:
  > "Eh, sí, creo que podríamos continuar con eso."
  - Confirmed multi-instance Terminal tabs per thread (`Terminal`, `Terminal 2`, ...) and ODD creation before writing source code. Created `odd/tasks/right-dock-terminal-tab.md` and mirrored to Engram (`odd/right-dock-terminal-tab/tasks`).
- **L3 (2026-12-04)**:
  > "Eh, sí, me parece correcto todo. Mira, la idea es que tenga un comportamiento bastante similar a lo que ya tiene la parte de code, porque nosotros ya tenemos esa parte de terminales. Claramente. Entonces, sería simplemente utilizar lo mismo, Teniendo eso en cuenta, quiero que continuemos."
  - Authorized implementation of `T1`–`T4`. Updated `S3` to align `DockTerminalView` directly with Code mode's terminal pane chrome and actions (`chrome="pane"`, `code-pane-header`, `CodePaneActionsMenu` parity).
- **L4 (2026-12-04)**: Implementation and Tier 3 verification completed (`T1`–`T4` `[x]`).
  - Observed checks: `npx tsc --noEmit` PASS; Vitest 62/62 passed across 7 targeted suites (`panelRegistry`, `dockConfig`, `dockScopeStore`, `DockTerminalView`, `RightDock`, `useAppGlobalEvents`, `useAppSidebarHandlers`) plus full `subagents` area inside `verify:gate`; `verify:ipc` PASS (0 broken); `verify:design` PASS (0 errors/warnings on new `dock-terminal.css`/`DockTerminalView.tsx`); `audit-references.mjs --check` CLEAN; `npx vite build` PASS; Tier 3 `verify:gate` (`test-results/quality-gate/2026-12-04T13-41-46-768Z/report.json`) VERDICT `PASS` (`RIGHT-DOCK-TERM-01`, `THREAD-DOCK-ISO-01`, `UI-LAYOUT-01` 3/3 passed); `RIGHT-DOCK-TERM-01 --sabotage=overlay` `SABOTAGE CAUGHT`; Independent QA & Visual Verifier (`thread:2e4f0462-b3ed-4b85-be26-47ad2e564994`) returned `APPROVE` across 15 PNGs (`1366x840` & `960x680`) and 3 logs (`consoleErrors=0, pageErrors=0`).
  - Protected `src/components/TitleBar.tsx` mode switcher confirmed untouched.
  - Git note: Working tree on `feat/agents-platform-v4` already contained pre-existing uncommitted work across shared files (`RightDock.tsx`, `dockConfig.tsx`, `docs/qa/catalog.md`, etc.); left unstaged/uncommitted so unrelated changes are not mixed.
