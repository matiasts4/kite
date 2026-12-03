# Pro Sidebar Architecture, Bottom Utilization, Typography & Quiet Shell Seams

Objective: Deliver a cohesive, space-efficient left `Sidebar` across `Agent`, `Code`, and `Thread` modes—featuring a single-row top toolbar in `Thread` mode, de-duplicated `Code` left navigation, aligned folder+branch headers, `Geist Variable` UI typography with a balanced scale, bottom-anchored secondary shelves across all modes, one compact utility footer, ultra-subtle flat lateral seams, and a calm turn navigator rail.
Branch: `feat/agents-platform-v4`. Test runner: `npx vitest run src/components/Sidebar.test.tsx src/components/sidebar/ src/components/views/chat/ThreadTurnRail.test.tsx src/hooks/useWorkspaceGitSummary.test.ts`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium`).

## Specs

- **S1 — Unified Single-Row Thread Toolbar & De-Duplicated Mode Quick Navigation**:
  - Requirement:
    > "Para la de Threads queremos una sidebar limpia y compacta, con la posición, tamaños e íconos bien ordenados en una sola fila superior."
    > "en la parte de code, veo algunos errores. Principalmente. Se incluyen .diff, .files y .task, pero siendo que eso ya lo tenemos en la sidebar derecha."
  - Behavior:
    1. In `chat` (`Thread`) mode, `Sidebar` omits the stacked `.sidebar__section-heading` and `SidebarQuickNav` chrome (`SidebarQuickNav` returns `null` in `chat` and `code` modes; `<h2 id="rail-heading" className="sr-only">Threads</h2>` keeps accessibility intact).
    2. `ThreadRoster` renders one unified `32px` top toolbar (`.chat-rail__toolbar`, `data-testid="thread-sidebar-toolbar"`): a borderless inline search input (`aria-label="Search threads"`, `placeholder="Search threads…"`, and `button[aria-label="Clear search"]` when populated) paired with right-aligned `26px` icon controls for `Filter threads` (`ListFilter` opening a status filter menu with `All threads`, `Active`, and `Needs You`), `Add project` (`FolderPlus`), and `New thread` (`SquarePen`, keeping class `sidebar__add`).
    3. In `agent` mode, keep the compact `32px` `.sidebar__section-heading` and `SidebarQuickNav` (`Search…` `Ctrl+K` trigger, `button[aria-label="Routines"]`, `Needs You`, `Templates`, `Group Rooms`). In `code` mode, omit redundant `Diffs`/`Files`/`Tasks` items from the left rail (those panels live in Right Dock and `CodeWorkbenchTabBar`).
  - Checks: `npx vitest run src/components/sidebar/SidebarQuickNav.test.tsx src/components/Sidebar.test.tsx src/components/sidebar/ThreadRoster.test.tsx`.

- **S2 — Refined Rosters, Folder Icon Alignment & Bottom-Anchored Secondary Shelves**:
  - Verbatim:
    > "también hay otras cosas que me molestan, por ejemplo, la utilización del espacio de abajo. Que no se está haciendo, quiero decir, hay un espacio en la zona inferior. Que no se está utili- utilizando."
    > "el componente que me dice la carpeta y ruta. O sea, la carpeta y rama. ¿El icono está mal posicionado? de la carpeta."
  - Behavior:
    1. `.sidebar__list` and each mode rail (`.chat-rail`, `.agent-rail`, `.workspace-rail`) expand to full viewport height (`display: flex; flex-direction: column; min-height: 100%`).
    2. In `ThreadRoster`: upgrade `.workspace-item` folder headers to `32px` with expanded/collapsed Lucide folder icons (`FolderOpen`/`Folder`), collapsed status summary dot + thread count, rotating chevron, and always-clickable `New thread in <workspace>` (`SquarePen`); anchor lower secondary shelves (`Snoozed`, collapsible `Settled`, undo banner, and `Archived threads`) inside `.chat-rail__bottom` (`data-testid="thread-rail-bottom"`, `margin-top: auto`) above the single sidebar footer. Preserve `.chat-thread-row` hover clearance (`titleRight <= actionsLeft + 1`) and subagent child rows.
    3. In `AgentRoster`: bottom-anchor `.sidebar-roster__groups` (`Group Rooms`) via `margin-top: auto`.
    4. In `WorkspaceRoster`: retain live git summaries, `>= 4` workspace filter, and empty onboarding card; align `FolderOpenIcon` on line 1 inside `.workspace-row__headline` alongside the workspace name with `.workspace-row__git` indented cleanly beneath it and top-aligned disclosure chevron/actions; when workspaces exist, bottom-anchor `.workspace-roster__bottom` (`margin-top: auto`) with compact `Add folder` and `Connect SSH` actions.
  - Checks: `npx vitest run src/hooks/useWorkspaceGitSummary.test.ts src/components/sidebar/`.

- **S3 — Single Compact Sidebar Footer, Quiet Flat Lateral Seams & Calm Turn Rail**:
  - Verbatim:
    > "En cuanto a los laterales o bordes. No me gustan. Em. Como si se viera raro realmente lo que serían los. Las partes laterales de la aplicación."
    > "vamos con opcion B"
  - Behavior:
    1. Remove the redundant global bottom bar (`StatusBar`) from `App.tsx`, restoring toast bottom offset (`{ bottom: 20, right: 24 }` when voice overlay is inactive).
    2. Consolidate `SidebarFooter` into a single compact `38px` sidebar footer (account avatar + live online dot + running-agent pulse indicator when active, plus compact icon controls: `Command palette`, `UpdateCircularButton`, theme toggle, and `Settings`).
    3. Soften fixed structural pane dividers (`TitleBar`/`WorkspaceShell`, `Sidebar`, `RightDock`, and `AgentControlPanel`) with low-contrast semantic hairline token `--shell-seam`, keep resize handles (`.sidebar__grip`, `.app-browser-sidebar__grip`) invisible at rest and accent-highlighted on hover/drag, and calm `.chat-turn-rail` resting opacity in `chat-rail.css` (without altering `ThreadTurnRail.tsx` DOM structure).
  - Checks: `npx vitest run src/components/sidebar/SidebarFooter.test.tsx src/components/views/chat/ThreadTurnRail.test.tsx`, `npm run verify:design`, `npm run verify:ipc`, `npm run verify:gate -- --tier large`.

- **S4 — Bundled `Geist Variable` UI Typography & Balanced Scale**:
  - Verbatim:
    > "Dentro de estas se encuentran tamaños de fuente, también estilos de las fuentes son bastante característicos ... Sus tipos de letra. Eh, por ende, puede que también sea un factor que podamos llegar a cambiar."
  - Behavior:
    1. Bundle `@fontsource-variable/geist` in `src/main.tsx` and wire `"Geist Variable"` as the primary sans/display font stack in `src/visual-language.css`, `src/index.css`, and `tailwind.config.js` with antialiased legibility and `-0.008em` tracking.
    2. Calibrate the UI scale tokens in `src/visual-language.css` (`--text-row: 13px`, `--text-caption: 12px`, `--text-meta: 11.5px`, `--text-badge: 10.5px`, `--text-body: 13.5px`) while keeping zero overflow or overlap at `1366x840` and `960x680`.
  - Checks: `npm run verify:design`, `npm run verify:gate -- --tier large`.

## Tasks

- [x] **T1** (`S1, S2, S3`, Risk: `none`, route: `delegated (subagent W2)`): Build `useWorkspaceGitSummary.ts`, `SidebarQuickNav.tsx` + `sidebar-pro.css`, compact footer helpers, update `WorkspaceRoster.tsx`, `ThreadRoster.tsx`, `AgentRoster.tsx`, `SidebarFooter.tsx`, and add/update Vitest suites.
- [x] **T2** (`S1, S2, S3`, Risk: `item 3 (shared shell App.tsx, Sidebar.tsx, and RightDock.tsx wiring)`, route: `inline`): Wire `SidebarQuickNav`, git summaries, group rooms, and thread filters into `Sidebar.tsx`, `sidebar/types.ts`, `App.tsx`, and `RightDock.tsx`; verify `Sidebar.test.tsx` and `ThreadRoster.test.tsx`.
- [x] **T3** (`S1, S2, S3`, Risk: `item 3 (shared shell App.tsx, Sidebar.tsx, and RightDock.tsx wiring)`, route: `inline`): Verify zero overflow/overlap across `1366x840` and `960x680` via `verify:gate -- --tier large` and Independent Visual Verifier audit.
- [x] **T4** (`S1, S2`, Risk: `item 3 (shared Sidebar.tsx and ThreadRoster.tsx navigation/toolbar)`, route: `inline`): Replace stacked Thread sidebar chrome with a single `32px` top toolbar (inline search + filter/add-project/new-thread icons), refine `32px` workspace folder headers, merge redundant Agent row running/child-run badges into one trailing pill with clean right-edge margin, and bottom-anchor secondary shelves (`Snoozed`/`Settled`/`Archived`, `Group Rooms`, and `Code` folder actions) with `flex`/`mt-auto`.
- [x] **T5** (`S3`, Risk: `item 3 (shared App.tsx shell, SidebarFooter.tsx, visual-language.css, and chat-rail.css)`, route: `inline`): Remove duplicated global bottom bar, consolidate `SidebarFooter` into one compact `38px` footer, apply Option B quiet flat shell seams with hover-revealed resize grips, and calm the lateral turn rail.
- [x] **T6** (`S1, S2, S3`, Risk: `item 3 (shared shell verification across viewports)`, route: `inline`): Update Vitest suites, update `ui-layout.e2e.mjs` overflow selectors, pass Tier 3 `verify:gate` and read-only `visual-verifier` audit across `1366x840` and `960x680`, and pass clean-room reference audit.
- [x] **T7** (`S1, S2, S4`, Risk: `item 3, item 5 (shared shell/sidebar layout + @fontsource-variable/geist dependency)`, route: `inline`): Bundle `Geist Variable` typography & refined scale, remove redundant `Diffs`/`Files`/`Tasks` from the left `Code` sidebar, align `WorkspaceRoster` folder icon with the title headline and indented git branch, and preserve `sidebar__add` on `ThreadRoster` `New thread`.

## Log

- **L1 (2026-11-28)**:
  > "Por ejemplo la estructura de la sidebar tenemos que hacerla más rellena en nuestra aplicación porque la parte de detrás se nota muy básica."
  > "Okey, me parece correcto. ¿Continuamos con eso por ahora? Quiero ver cómo queda. Haz todo lo de. Luego implementa utilizando subagentes."
- **L2 (2026-11-28)**:
  - Fixed Round 1 `visual-verifier` defect in `src/components/sidebar/sidebar-pro.css`: changed `.sidebar-quick-nav__segmented` from `repeat(3, minmax(0, 1fr))` to `auto auto minmax(0, 1fr)` with `padding: 0 5px` so `"All | Active | Needs You"` renders untruncated at compact `216px` sidebar width (`960x680` and smoke tests).
  - Verified: targeted Vitest `52 passed (52)` files / `316 passed (316)` tests; `verify:gate -- --tier large` (`2026-11-28T17-05-44-309Z`) `VERDICT: PASS`; Round 2 `visual-verifier` inspected `30/30` screenshots -> `VERDICT: APPROVE`.
  - Risk: `item 3 (shared shell App.tsx, Sidebar.tsx, and RightDock.tsx navigation/filter integration)`.
- **L3 (2026-11-28)**:
  > "Para la sidebar de Threads queremos una estructura compacta con posiciones, tamaños e íconos claros en una sola fila superior. También hay un espacio en la zona inferior que no se está utilizando, y los laterales o bordes se ven raros."
  > "vamos con opcion B"
  - Updated `S1–S3` and added `T4–T6` to move Thread mode to a clean single-row toolbar, bottom-anchor lower shelves across modes, consolidate to one sidebar footer without a separate global bottom bar, and apply quiet Option B flat lateral shell seams.
- **L4 (2026-11-28)**:
  > "Dentro de estas se encuentran tamaños de fuente, también estilos de las fuentes ... Sus tipos de letra. Eh, por ende, puede que también sea un factor que podamos llegar a cambiar. ... en la parte de code, veo algunos errores. Principalmente. Se incluyen .diff, .files y .task, pero siendo que eso ya lo tenemos en la sidebar derecha. ... el componente que me dice la carpeta y ruta. O sea, la carpeta y rama. ¿El icono está mal posicionado? de la carpeta."
  > "Sí, quiero aplicar eso."
  - Added `S4` + `T7`: bundled `@fontsource-variable/geist` typography with a calibrated UI type scale, removed redundant `Diffs`/`Files`/`Tasks` items from the left `Code` sidebar, aligned `WorkspaceRoster` folder icons on line 1 with the folder name and indented git branch beneath it, and preserved `sidebar__add` on the `ThreadRoster` `New thread` button for `UI-LAYOUT-01`.
- **L5 (2026-11-28)**:
  > "tambien debemos mejorar esta parte [sidebar Agent row: running count + child run badge]"
  - Refined `AgentRoster` rows and `agent-items.css` under `T4`/`T7`: merged duplicate inline running-count + `N run` badges into one unified interactive pill (`entity-row__children-toggle` inside `.entity-row__trailing` with `8px` right-edge padding and hover-revealed `+` action that never overlaps the toggle pill).
- **L6 (2026-11-28) — Tier 3 Gate & Visual Verification Closeout (`T4–T7`)**:
  - Resolved Round 1 visual review findings in `src/components/sidebar/sidebar-pro.css` (higher specificity `.sidebar-empty--card .sidebar-empty__actions` single-line `Add Local Folder` button) and `src/components/views/agents/agent-hub.css` (`324px` panel with `auto minmax(0, 1fr) auto` tab track so `Items`, `Suggestions`, and `Overview` render untruncated at `1366x840` and `960x680`).
  - Verified Tier 3 `npm run verify:gate -- --tier large` (`test-results/quality-gate/2026-11-28T20-41-56-300Z/report.json`): `VERDICT: PASS` across `ipc`, `design`, `sanitizer`, `quality-tests`, `tsc`, `vitest`, and `e2e` (`5/5` specs: `desktop-smoke`, `ui-layout`, `agents-routines`, `code-diffs`, `topbar-popovers`; `cargo` `not-applicable` — no Rust edits).
  - Independent read-only `visual-verifier` (`867104b9-db3c-41cb-bf06-8533093698a5`) inspected `35/35` E2E PNGs (`1366x840` & `960x680`) and clean `process-logs.txt`, returning `VERDICT: APPROVE`.
  - Risk: `item 3, item 5 (shared shell/sidebar/composer controls and @fontsource-variable/geist dependency)`.
