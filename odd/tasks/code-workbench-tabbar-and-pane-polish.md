# Code Workbench Top Tab Bar, Repo Context & Launcher Overhaul

Objective: Upgrade Code mode from an isolated pane canvas into a structured multi-pane workbench with a `36px` top Workbench Tab Bar (active workspace/git strip, scrollable session tabs, split/diff/files controls), `32px` pane headers with crisp focus indicators, and structured `CodeHome` / `WorkspaceEmptyLauncher` landing views.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/code/`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium`).

## Specs

- **S1 — `36px` Top Workbench Tab Bar & Repo Context Strip (`CodeWorkbenchTabBar.tsx`)**:
  - Verbatim:
    > "En cuanto a la parte de codec sé que se puede mejorar, actualmente no me gusta mucho el cómo se ve."
    > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
  - Behavior:
    1. Render `CodeWorkbenchTabBar` (`data-testid="code-workbench-tabbar"`, `36px` tall, `border-bottom: 1px solid var(--separator)`) inside `section.workspace-pane-canvas` above `.workspace-pane-canvas__stage` (hidden while a leaf pane is fullscreened).
    2. Left segment shows workspace folder badge (`FolderGit2` icon + displayName), live git branch badge, and clickable dirty-file pill (`+N`) opening `Diffs` in `RightDock`.
    3. Center segment renders clickable session tabs with status indicator, engine/terminal icon, clean title, pane count badge (`paneCount > 1`), close button, active bottom accent highlight, and `+` new-pane/session menu trigger (`CodePaneNewMenu`).
    4. Right segment provides `26px` compact workbench actions (`Split Right`, `Split Down`, `Equalize` when multi-pane, `Diffs`, `Files`, `Multi-Seat Launch`).
  - Checks: `npx vitest run src/components/code/CodeWorkbenchTabBar.test.tsx src/components/code/`.

- **S2 — Refined `32px` Pane Headers & Clean English Titles**:
  - Verbatim:
    > "En cuanto a la parte de codec sé que se puede mejorar, actualmente no me gusta mucho el cómo se ve."
  - Behavior:
    1. Refine `CodePaneHeader.tsx` (`32px` height, sharp focus bar/accent highlight on `.code-pane-panel--focused`, replace Spanish account pill copy `"Cuenta activa de Antigravity..."` / `"Cuenta"` with English `"Active Antigravity account..."` / `"Account"`, replace Unicode `✦` with Lucide `Sparkles`).
    2. Normalize all `"Ventana N"` default tab labels to `"Window N"` across `CodeWorkspace.tsx`, `useWorkspaceLayoutState.ts`, `useWorkspaceEventListeners.ts`, and `workspaceUtils.ts`, and replace inline SVGs in `NewSessionPane.tsx` with `lucide-react`.
  - Checks: `npx vitest run src/components/code/`.

- **S3 — Structured `CodeHome` & `WorkspaceEmptyLauncher` Workbench Landing**:
  - Verbatim:
    > "mejorar utilización de espacios y demás."
  - Behavior:
    1. Upgrade `CodeHome.tsx` (preserving `section.empty-surface.pane.empty-roster-surface` required by E2E) with `ThemeHeroFigure`, clear primary/secondary folder & SSH actions, and compact capability overview cards (`Multi-Pane Terminals`, `Parallel Coding Agents`, `Live Git Diffs`).
    2. Upgrade `WorkspaceEmptyLauncher.tsx` (preserving `section.empty-surface.empty-surface--embedded.workspace-empty`) with structured engine launch cards showing BrandLogo, engine name, vendor, availability dot, plus `Plain Shell` and `Multi-Seat Wizard` triggers.
  - Checks: `npx vitest run src/components/code/`, `npm run verify:design`, `npm run verify:gate -- --tier large`.

## Tasks

- [x] **T1** (`S1, S2, S3`, Risk: `none`, route: `delegated (subagent W3)`): Create `CodeWorkbenchTabBar.tsx`, `code-workbench.css`, and `CodeWorkbenchTabBar.test.tsx`; upgrade `CodeWorkspace.tsx`, `CodePaneHeader.tsx`, `CodeHome.tsx`, `WorkspaceEmptyLauncher.tsx`, `NewSessionPane.tsx`, `useWorkspaceLayoutState.ts`, `useWorkspaceEventListeners.ts`, and `workspaceUtils.ts`.
- [x] **T2** (`S1, S3`, Risk: `item 3 (CodeWorkspace layout stage & tabbar chrome structure)`, route: `inline`): Import `code-workbench.css` via `CodeWorkspace.tsx`/`CodeWorkbenchTabBar.tsx`/`CodeHome.tsx`/`WorkspaceEmptyLauncher.tsx`, fix `.code-home` container-query responsive stacking, and validate Code mode E2E (`CODE-DIFFS-01` + `UI-LAYOUT-01` seeded Code Workbench) + unit tests.
- [x] **T3** (`S1, S2, S3`, Risk: `item 3 (CodeWorkspace layout stage & tabbar chrome structure)`, route: `inline`): Run `verify:gate -- --tier large`, inspect `CODE-DIFFS-01/*` and `UI-LAYOUT-01/08-10` PNGs (`1366x840` & `960x680`) via Independent Visual Verifier, and verify clean-room compliance.

## Log

- **L1 (2026-11-28)**:
  > "En cuanto a la parte de codec sé que se puede mejorar, actualmente no me gusta mucho el cómo se ve."
  > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
- **L2 (2026-11-28)**:
  - Fixed Round 1 `visual-verifier` defect in `src/components/code/code-workbench.css`: added `container-type: inline-size; container-name: code-home` + `@container code-home (max-width: 580px)` responsive 1-column stacking, `min-width: 0; overflow-wrap: anywhere` on cards/headings, and `margin: auto 0` safe vertical scrolling so `CodeHome` never overflows or clips at `960x680` with `RightDock` open.
  - Extended `scripts/e2e/specs/ui-layout.e2e.mjs` to capture and verify seeded `WorkspaceEmptyLauncher` (`08`), active `CodeWorkbenchTabBar` + `CodePaneHeader` at `1366x840` (`09`), and compact adaptive toolbar collapse at `960x680` (`10`).
  - Verified: targeted Vitest `52 passed (52)` files / `316 passed (316)` tests; `verify:gate -- --tier large` (`2026-11-28T17-05-44-309Z`) `VERDICT: PASS`; Round 2 `visual-verifier` -> `VERDICT: APPROVE` across all `30/30` PNGs.
  - Risk: `item 3 (CodeWorkspace layout stage, shared pane chrome, and tab window title normalization)`.
