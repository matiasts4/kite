# Unified Thread + Fixed Agents Sidebar & Enhanced 2-Mode TitleBar Switch

Objective: Remove the top-level `Agent` mode from `TitleBar` so Kite Code uses two primary modes (`Code | Thread`), upgrade the `Code <-> Thread` TitleBar switch with icons, spring physics, and a directional luminous sheen animation, and unify Agents (capped at 3 visible priority slots with overflow), Group Rooms, and Routines into the `Thread` sidebar with seamless sub-surface routing on `AppMainStage`.
Branch: `feat/agents-platform-v4`. Do not commit on `main`.
Delivery strategy: Direct inline implementation (`T1`–`T4`), verified via `tsc --noEmit`, targeted Vitest suites, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, Desktop CDP E2E (`desktop-smoke`, `agents-routines`, `ui-layout`, `code-diffs`), and Independent Read-Only Visual Verifier review (`1366x840` & `960x680`).
Protected zone note: User explicitly authorized modifying the `TitleBar.tsx` mode switcher to remove `Agent` (going to 2 modes `Code | Thread`) and upgrading the `Code <-> Thread` switch animation while retaining core stadium pill dimensions (`32px` track, `26px` items, `9999px` radius), glass/light theme adaptations, and `AGENTS.md §1–§2` token compliance.
Test runner: `npx tsc --noEmit`, `npx vitest run src/components/TitleBar.test.tsx src/visual-language.test.ts src/components/Sidebar.test.tsx src/components/sidebar/SidebarAgentsBand.test.tsx src/components/sidebar/ThreadRoster.test.tsx src/components/app/AppMainStage.test.tsx src/App.startup.test.tsx src/components/app/useAppGlobalEvents.test.ts src/components/modals/CommandPaletteModal.test.tsx`, `npm run verify:desktop:e2e -- --spec desktop-smoke|agents-routines|ui-layout|code-diffs`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

### S1 — 2-Mode TitleBar (`Code | Thread`) & Legacy Mode Compatibility
- **Verbatim**:
  > "Sí, quiere que arme ese lo del ODD, y bueno, también que, implementes como tal. Todo.Sí, quiero que lo saques directamente de arriba. Para pasar a los dos modos."
- **Behavior**:
  1. Render only two visible modes (`Code` and `Thread`) in `TitleBar`'s `fieldset[aria-label="Work mode"]`, removing the standalone `Agent` top-bar mode button.
  2. Normalize legacy `'agent'` work-mode values in persisted preferences (`normalizeWorkMode`), `App.tsx` `setWorkMode`, `TitleBar` `activeMode`, `useAppGlobalEvents`, shortcuts, and command palette routing so existing triggers open `Thread` mode with the agent sub-surface active rather than failing or breaking saved state.
- **Checks**: `npx vitest run src/components/TitleBar.test.tsx src/components/app/useAppGlobalEvents.test.ts src/components/modals/CommandPaletteModal.test.tsx`, `desktop-smoke`, `ui-layout`, `code-diffs`.

### S2 — Enhanced `Code <-> Thread` Switch Visuals, Colors, 4-Dot Thread Icon & Animation
- **Verbatim**:
  > "Y de hecho me gustaría mejorar ese switch para pasar de modo code a thread. O de thread a code. Podríamos hacer una buena animación ahí. No lo sé, algo bastante bueno."
  > "Oye, mira, me gustaría mejorar la parte superior, quiero decir. ¿Dónde se ve code y dónde se ve thread? ¿Dirías que esa parte no se ve tan tan bien ni, ni la transición que hace? Se puede mejorar bastante. Me gustaría que nos enfocáramos en eso. Mejorar tal vez la animación que se hace, el color de eso. También el icono, el icono de Kodi me parece correcto, el icono de Tread, me parece muy mejorable. Se ve como muy por defecto, realmente."
  > "Tenemos que corregir algunas cosas, por ejemplo el tema del color. Para pasar a Codo, para pasar a Trail, tiene que haber algún color distinto. Alguno de los dos tiene que tener alguna distinta. Eh, el tema del centrado, como que no se ve tan prolijo. Por ejemplo, está como cargado hacia abajo. Lo que sería la cápsula. Cosa bastante rara. Eh, tenemos que corregir esa parte."
  > "¿Qué tal si colocamos un icono similar a el que indican los estados de una conversación? Por ejemplo, si es que está running, hay cuatro puntitos. Que están como no lo sé. ¿Qué tal si incluimos ese, el de cuatro puntitos?"
- **Behavior**:
  1. Render balanced symmetric dual-column stadium segments (`.mode-toggle--dual`) preserving protected pill height (`32px` track, `26px` items, `9999px` radius) and pixel-centered vertical geometry (`padding: 2px`, `align-content: center` on `.mode-toggle--dual` and `box-sizing: border-box`, `min-height: 0` on `.mode-toggle__stadium-backdrop` so the `26px` active capsule sits symmetrically inside the `32px` track with zero downward drift), along with theme-aware Dark, Light, and Frosted-Glass adaptations.
  2. Differentiate `Code` vs `Thread` unmistakably via `--mode-accent`: electric sky-cyan-blue (`color-mix(in srgb, var(--accent) 38%, #38bdf8 62%)`) for `Code` and vivid luminous violet-purple (`color-mix(in srgb, #a855f7 82%, var(--accent) 18%)`) for `Thread` across the active capsule surface, specular top rim (`.mode-toggle__stadium-edge`), top-center radial aura (`.mode-toggle__stadium-aura`), recessed track ambient wake (`.mode-toggle__track-glow`), and outer indicator bloom.
  3. Keep the `Terminal` (`>_`) visual geometry for `Code` (`CodeModeIcon`, with subtle activation nudge/cursor pulse) and use Kite's signature 2×2 four-rounded-dot neural matrix glyph (`ThreadModeIcon`, `data-icon="thread"`, matching `AgentStatusIndicator`'s `matrix-grid` motif) with a one-shot clockwise ripple animation on mode activation.
  4. Animate the active capsule (`layoutId="titlebar-mode-toggle-indicator"`) with a responsive spring (`stiffness: 420, damping: 28, mass: 0.72`), tactile press scale, specular edge flare, directional luminous sheen sweep (`.mode-toggle__stadium-sheen`), `ArrowLeft`/`ArrowRight` keyboard switching, `prefers-reduced-motion: reduce` support, and a smoother `12px / 220ms` directional GPU stage transition in `AppMainStage` (`src/index.css`).
- **Checks**: `npx vitest run src/components/TitleBar.test.tsx src/visual-language.test.ts`, `node scripts/quality/verify-design.mjs`, `ui-layout`, `desktop-smoke`, `code-diffs`, `agents-routines`.

### S3 — Fixed `Agents` Team Band in Unified Thread Sidebar (Top-3 Priority + Overflow)
- **Verbatim**:
  > "He visto que en otras aplicaciones, en lugar de tener una página dedicada a los agentes o bots, simplemente lo incluyen en su parte de conversaciones, en nuestro caso son threads. Incluyen como en la sidebar, por ejemplo, una parte para bots, o agentes. Nosotros creo que podríamos hacer algo bastante similar a eso. Por ejemplo coccionar o quitar la parte de agents y migrarlo a unif, una unificación."
  > "Podríamos probarlo como un equipo fijo en la sidebar, pero claro, de, ahí estamos dependiendo de el tamaño o la cantidad de agentes que tengamos. Porque si colocamos, por ejemplo, diez agentes. O bots. Fijos en la sidebar, claro nos ocuparían muchísimo espacio. Si colocamos. Unos tres, quedaría bastante bien ahí. La verdad. Diría que eso sería nuestro ideal. Primero partamos con eso, la opción uno. Un equipo fijo visible en la sidebar."
  > "También quiero mejorar el tamaño de la parte de agentes. Eh, ya que se ve muy pequeño cada icono, cada cosa de los agentes, se ve muy pequeño. Eh, y no tiene por qué tener como el mismo tamaño que cada conversación de tres apps que aparece en la sidebar, sino que tiene que ser tal vez un poco más grande. Como son menos."
- **Behavior**:
  1. Render a collapsible `Agents` team band (`SidebarAgentsBand`, `data-testid="sidebar-agents-band"`) at the top of the unified Thread sidebar (`ThreadRoster`), sharing live search filtering and capped at **3 visible agents by default** (`MAX_COLLAPSED_SIDEBAR_AGENTS = 3`).
  2. Order agents by priority: (1) pinned, (2) active (`runningCount > 0` or `needsYou`), (3) most recent activity timestamp / configured order; auto-reveal an active selected agent outside the top 3 when the agent sub-surface is open; expose `+N more` / `Show less` overflow toggle.
  3. Include `+ New agent` (opening Templates / custom creation), `Group Rooms` quick trigger + collapsible rooms sub-list when rooms exist or `rooms` nav is active, prominent `38px` (`--vl-control-lg`) agent rows with `26px` `AgentAvatar` icons, `13.5px` semi-bold agent titles, `4px` list spacing, enlarged header/status/action icons, clickable `Needs You` badge, hover pin & settings actions, full right-click context menu (`Install…`, `New Chat`, `Agent Settings…`, `Pin/Unpin Agent`, `Delete Agent`), and pin `Routines` (`aria-label="Routines"`, `.sidebar__routines-button`) cleanly in the Thread sidebar bottom dock above `Archived threads`.
- **Checks**: `npx vitest run src/components/sidebar/SidebarAgentsBand.test.tsx src/components/Sidebar.test.tsx src/components/sidebar/ThreadRoster.test.tsx`, `agents-routines`.

### S4 — Unified MainStage Sub-Surface Routing (`threadSurface: 'thread' | 'agent'`)
- **Behavior**:
  1. Track `threadSurface: 'thread' | 'agent'` alongside `workMode: 'code' | 'chat'` so clicking an agent, room, `Needs You` badge, or template in the unified Thread sidebar activates `AgentsView` (chat + `AgentControlPanel` + Edit tabs / Group Rooms / Templates) directly inside Thread mode without changing top-level mode.
  2. Clicking any normal thread or `+ New thread` immediately switches `threadSurface` back to `'thread'` (`ChatView`); ensure exclusive active highlighting in the sidebar (never both a thread row and an agent row highlighted simultaneously) and update `RoutinesView` back action label from `Back to Agents` to `Back to Threads`.
- **Checks**: `npx vitest run src/components/app/AppMainStage.test.tsx src/App.startup.test.tsx`, `agents-routines`, `desktop-smoke`, `ui-layout`.

---

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 3 (changes TitleBar WorkMode surface from 3 modes to 2 modes)`): Convert `TitleBar.tsx` to the 2-mode `Code | Thread` switcher with Lucide icons, spring physics, directional sheen sweep, keyboard arrows, and directional `AppMainStage` transition cues (`src/components/TitleBar.tsx`, `src/visual-language.css`, `src/index.css`, `AGENTS.md`, `src/components/TitleBar.test.tsx`).
- [x] **T2** (`S3`, Risk: `none`): Build `SidebarAgentsBand` (top-3 priority cap, `+N more` overflow, auto-reveal active selection, Rooms sub-list, context menus) and integrate it with `Routines` bottom-dock trigger into `ThreadRoster.tsx`, `Sidebar.tsx`, `sidebar/types.ts`, `agentRailHelpers.ts`, and `sidebar-agents-band.css` (`src/components/sidebar/SidebarAgentsBand.tsx`, `src/components/sidebar/SidebarAgentsBand.test.tsx`, `src/components/Sidebar.test.tsx`).
- [x] **T3** (`S1, S3, S4`, Risk: `item 3 (unified mode/sub-surface routing across App shell, shortcuts, events, and persisted workMode prefs)`): Unify `App.tsx`, `AppMainStage.tsx`, `useAppGlobalEvents.ts`, `useAppShortcuts.ts`, `AppModals.tsx`, `kitePrefs.ts`, `CommandPaletteModal.tsx`, `AgentDashboardView.tsx`, and `RoutinesView.tsx` around `workMode: 'code' | 'chat'` + `threadSurface: 'thread' | 'agent'` and update unit tests (`AppMainStage.test.tsx`, `App.startup.test.tsx`, `RoutinesView.test.tsx`).
- [x] **T4** (`S1–S4`, Risk: `item 3`): Update E2E specs (`ui-layout.e2e.mjs`, `code-diffs.e2e.mjs`, `agents-routines.e2e.mjs`), pass `tsc --noEmit`, targeted Vitest, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, Tier 3 `verify:gate`, Desktop CDP E2E (`desktop-smoke`, `agents-routines`, `ui-layout`, `code-diffs`), and Independent Read-Only Visual Verifier (`APPROVE`) before closing out.
- [x] **T5** (`S2`, Risk: `item 3 (refines shared TitleBar WorkMode switcher visuals, Thread icon, and stage transition)`): Polish the top `Code | Thread` switcher with symmetric dual-column sizing, theme-aware cohesive cyan-blue / cobalt-indigo `--mode-accent` coloration across Dark, Light, and Frosted-Glass themes, recessed track ambient wake, specular edge flare, bespoke open-geometry `ThreadModeIcon` + kinetic `CodeModeIcon`, smoother `12px / 220ms` stage slide (`src/index.css`), updated `TitleBar.test.tsx`, Tier 3 `verify:gate`, and Independent Visual Verifier `APPROVE` (`src/components/TitleBar.tsx`, `src/visual-language.css`, `src/index.css`, `AGENTS.md`, `src/components/TitleBar.test.tsx`).
- [x] **T6** (`S2, S3`, Risk: `item 3 (refines shared TitleBar switcher visuals/centering/Thread icon and unified Thread sidebar Agents band sizing)`): Fix TitleBar pill vertical centering (`padding: 2px` + `align-content: center` + inner `box-sizing: border-box`), differentiate `Code` (cyan-blue) vs `Thread` (vivid violet-purple) `--mode-accent`, swap `ThreadModeIcon` to Kite's 4-dot `matrix-grid` glyph, upsize `SidebarAgentsBand` rows to `38px` (`--vl-control-lg`) with `26px` `AgentAvatar`s and enlarged header/action icons, update unit tests, and pass Tier 3 `verify:gate` + Independent Visual Verifier `APPROVE` (`src/components/TitleBar.tsx`, `src/visual-language.css`, `src/components/sidebar/SidebarAgentsBand.tsx`, `src/components/sidebar/sidebar-agents-band.css`, `src/components/TitleBar.test.tsx`, `src/components/sidebar/SidebarAgentsBand.test.tsx`, `AGENTS.md`).

---

## Log

- **L1 (2026-12-01 — Initial Exploration)**:
  > "Bien, estoy pensando actualmente en hacer una modificación de cómo gestionamos estas partes. He visto que en otras aplicaciones, en lugar de tener una página dedicada a los agentes o bots, simplemente lo incluyen en su parte de conversaciones, en nuestro caso son threads. Incluyen como en la sidebar, por ejemplo, una parte para bots, o agentes. Nosotros creo que podríamos hacer algo bastante similar a eso. Por ejemplo coccionar o quitar la parte de agents y migrarlo a unif, una unificación. ¿Me comprendes?Dame como ideas de cómo poder verlo eso."

- **L2 (2026-12-01 — Scope Selection: Option 1, Fixed Team of 3 Visible Agents)**:
  > "Podríamos probarlo como un equipo fijo en la sidebar, pero claro, de, ahí estamos dependiendo de el tamaño o la cantidad de agentes que tengamos. Porque si colocamos, por ejemplo, diez agentes. O bots. Fijos en la sidebar, claro nos ocuparían muchísimo espacio. Si colocamos. Unos tres, quedaría bastante bien ahí. La verdad. Diría que eso sería nuestro ideal. Primero partamos con eso, la opción uno. Un equipo fijo visible en la sidebar."

- **L3 (2026-12-01 — Authorization: ODD + Implementation + 2-Mode Switch + Animation)**:
  > "Sí, quiere que arme ese lo del ODD, y bueno, también que, implementes como tal. Todo.Sí, quiero que lo saques directamente de arriba. Para pasar a los dos modos. Y de hecho me gustaría mejorar ese switch para pasar de modo code a thread. O de thread a code. Podríamos hacer una buena animación ahí. No lo sé, algo bastante bueno."

- **L4 (2026-12-01 — Verification & Closeout)**:
  - **Tier 3 Gate (`2026-12-01T17-59-33-205Z`)**: `VERDICT: PASS` (`report.json` / `verifier-handoff.md`):
    - `ipc`: PASS (`551ms`, `0` new broken calls)
    - `design`: PASS (`114ms`, `0` errors across all 25 touched files; full working-tree `verify-design.mjs` also confirmed `0` errors)
    - `sanitizer`: PASS (`audit-references.mjs --check`, `[AUDIT CLEAN]`)
    - `quality-tests`: PASS (`19/19` tests)
    - `tsc`: PASS (`npx tsc --noEmit`, `0` errors)
    - `vitest`: PASS (`src/components/views/chat`, `ThreadRoster.test.tsx`, `src/components/views/agents`, `src/components/views/routines`, `AgentRoster.test.tsx`, `TitleBar.test.tsx`, `Sidebar.test.tsx`, `App.startup.test.tsx`, `AppMainStage.test.tsx`, `SidebarAgentsBand.test.tsx`, plus targeted runs including `visual-language.test.ts`, `SidebarQuickNav.test.tsx`, `useAppGlobalEvents.test.ts`, `CommandPaletteModal.test.tsx`, `AppModals.test.tsx`, `AgentDashboardView.test.tsx`)
    - `e2e`: PASS (`4/4` specs under `test-results/e2e/2026-12-01T18-01-28-309Z/`: `AGENTS-ROUTINES-01`, `CODE-DIFFS-01`, `DESKTOP-SMOKE-01`, `UI-LAYOUT-01`)
  - **Independent Visual Verifier**:
    - Round 1 (`30a22002-3628-41cf-8c7c-115ffde22526`): `REJECT` on 3 defects — (1) blank lazy `AgentSettingsTab` body in `01d-agent-edit-tabs-1366x840.png` (fixed via visible `<Suspense>` fallback in `AgentsView.tsx` + waiting on `.agent-settings` in `agents-routines.e2e.mjs`), (2) `sidebar-pro.css` >1000-line threshold (fixed by extracting `sidebar-agents-band.css`), and (3) stale `"Code, Agent or Thread"` copy in `AgentDashboardView.tsx:759` (updated to `"Code or Thread"`).
    - Round 2 (`6855be21-bbd2-4b2b-97f4-e561aebaedc3`): **`APPROVE`** after inspecting `report.json`, `verifier-handoff.md`, all 4 `process-logs.txt` (`0` errors), and all 33 `1366x840` & `960x680` screenshots.
  - **Git hygiene note**: Intentionally left unstaged on `feat/agents-platform-v4` alongside pre-existing branch WIP (~600 dirty/untracked files referenced by shared modules) so no partial uncompilable commit or unintended WIP sweep occurs.

- **L5 (2026-12-01 — TitleBar Switch Polish Request)**:
  > "Oye, mira, me gustaría mejorar la parte superior, quiero decir. ¿Dónde se ve code y dónde se ve thread? ¿Dirías que esa parte no se ve tan tan bien ni, ni la transición que hace? Se puede mejorar bastante. Me gustaría que nos enfocáramos en eso. Mejorar tal vez la animación que se hace, el color de eso. También el icono, el icono de Kodi me parece correcto, el icono de Tread, me parece muy mejorable. Se ve como muy por defecto, realmente."

- **L6 (2026-12-01 — TitleBar Switch Verification & Closeout)**:
  - **Unit & Contract Checks**: `npx tsc --noEmit` (`0` errors), `npx vitest run src/components/TitleBar.test.tsx src/visual-language.test.ts` (`2/2` files, `12/12` passed), `node scripts/quality/verify-design.mjs` (`0` errors).
  - **Tier 3 Gate (`2026-12-01T19-05-27-945Z`)**: `VERDICT: PASS` (`report.json` / `verifier-handoff.md`):
    - `ipc`: PASS (`614ms`)
    - `design`: PASS (`99ms`, `0` errors across all 6 changed files)
    - `sanitizer`: PASS (`1380ms`)
    - `quality-tests`: PASS (`232ms`)
    - `tsc`: PASS (`3503ms`)
    - `vitest`: PASS (`10340ms`, `TitleBar.test.tsx` + `Sidebar.test.tsx`)
    - `e2e`: PASS (`80083ms`, `4/4` specs under `test-results/e2e/2026-12-01T19-05-44-442Z/`: `AGENTS-ROUTINES-01`, `CODE-DIFFS-01`, `DESKTOP-SMOKE-01`, `UI-LAYOUT-01`)
  - **Independent Visual Verifier (`f0f47d79-1a0d-4b07-bd70-1b16528417a4`)**: **`APPROVE`** after inspecting `report.json`, `verifier-handoff.md`, all 4 `process-logs.txt` (`0` console/page errors), and all 33 `1366x840` & `960x680` screenshots (`Code` electric cyan-blue vs `Thread` cobalt-indigo `--mode-accent` harmony, symmetric `minmax(92px, 1fr)` track sizing with zero clipping/overlap at `960x680`, crisp `CodeModeIcon` & bespoke `ThreadModeIcon`).

- **L7 (2026-12-01 — TitleBar Centering, Distinct Colors, 4-Dot Thread Icon & Larger Agents Band)**:
  > "También quiero mejorar el tamaño de la parte de agentes. Eh, ya que se ve muy pequeño cada icono, cada cosa de los agentes, se ve muy pequeño. Eh, y no tiene por qué tener como el mismo tamaño que cada conversación de tres apps que aparece en la sidebar, sino que tiene que ser tal vez un poco más grande. Como son menos. A ver. Tenemos que corregir algunas cosas, por ejemplo el tema del color. Para pasar a Codo, para pasar a Trail, tiene que haber algún color distinto. Alguno de los dos tiene que tener alguna distinta. Eh, el tema del centrado, como que no se ve tan prolijo. Por ejemplo, está como cargado hacia abajo. Lo que sería la cápsula. Cosa bastante rara. Eh, tenemos que corregir esa parte. Y bueno, el icono, el icono en sí no me gustó mucho. A ver, si quieres, quitas los iconos. Tanto el de code como el de trea. O me das más opciones para el de trea. Porque ese es el que no me gusta básicamente."
  > "¿Qué tal si colocamos un icono similar a el que indican los estados de una conversación? Por ejemplo, si es que está running, hay cuatro puntitos. Que están como no lo sé. ¿Qué tal si incluimos ese, el de cuatro puntitos?"

- **L8 (2026-12-01 — T6 Verification & Closeout)**:
  - **Unit & Contract Checks**: `npx tsc --noEmit` (`0` errors), `npx vitest run src/components/TitleBar.test.tsx src/visual-language.test.ts src/components/sidebar/SidebarAgentsBand.test.tsx src/components/Sidebar.test.tsx` (`4/4` files, `24/24` passed), `node scripts/quality/verify-design.mjs` (`0` errors across all touched files).
  - **Tier 3 Gate (`2026-12-01T19-53-56-332Z`)**: `VERDICT: PASS` (`report.json` / `verifier-handoff.md`):
    - `ipc`: PASS (`491ms`, `0` new broken calls)
    - `design`: PASS (`81ms`, `0` blocking errors across all 8 changed files)
    - `sanitizer`: PASS (`1254ms`)
    - `quality-tests`: PASS (`206ms`)
    - `tsc`: PASS (`3915ms`)
    - `vitest`: PASS (`14716ms`, `TitleBar.test.tsx` + `Sidebar.test.tsx` + `SidebarAgentsBand.test.tsx`)
    - `e2e`: PASS (`86124ms`, `4/4` specs under `test-results/e2e/2026-12-01T19-54-17-284Z/`: `AGENTS-ROUTINES-01`, `CODE-DIFFS-01`, `DESKTOP-SMOKE-01`, `UI-LAYOUT-01`)
  - **Independent Visual Verifier (`536593b9-fbf5-45c3-a8bd-78e497ec398c`)**: **`APPROVE`** after inspecting `report.json`, `verifier-handoff.md`, all 4 `process-logs.txt` (`consoleErrors=0, pageErrors=0`), and all 33 `1366x840` & `960x680` screenshots confirming pixel-centered capsule inside `32px` track, unmistakable `Code` (cyan-blue) vs `Thread` (violet-purple) distinction, crisp 4-dot `matrix-grid` `Thread` icon, and prominent `38px` / `26px` avatar `Agents` team rows without clipping or overflow.
