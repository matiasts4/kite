# Modular Panel Registry, Shell Primitives & Themeable Icon Architecture

Objective: Decouple Kite Code's RightDock and workspace panels into a first-party typed `PanelRegistry`, shared `PanelShell` UI primitives, a pack-ready `<Icon>` resolver, and a unified panel command bus so new components and shapes evolve rapidly without editing monolithic switch statements—while keeping Kite's current visual presentation 100% intact as the default baseline.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — First-Party Declarative `PanelRegistry` for RightDock & Workspace Panels**:
  - Verbatim:
    > "Con creación de componentes, por ejemplo, me refiero a expandir ciertas cosas que ya tenemos, por ejemplo, nuestra sidebar derecha. Cada vez podemos continuar expandiendo. Los componentes utilizados en esta, entonces. Por supuesto. Quiero continuar. Como con. Algo, que nos. De la arquitectura para eso luego, para poder agilizar claramente."
    > "Por supuesto que tienes que ser bastante seguro. Eh. No lo sé, inclusive puede ser que no permitamos. La creación de ellos, si no es algo que nosotros creamos."
  - Behavior:
    1. Create a first-party, compile-time `PanelRegistry` module (`src/lib/panels/panelRegistry.ts` and `src/lib/panels/builtInPanels.ts`) defining a typed `PanelDefinition` contract: `id`, `kind`, `title`, `iconName`, `category` (`'workspace' | 'tool' | 'app' | 'extension'`), `allowMultiple`, `allowedRegions` (`('right-dock' | 'main-stage' | 'overlay')[]`), `defaultRegion`, `pinned`, `shortcut`, `lazyComponent`, and optional `validateStoredTab` / `resolveTitle` codecs.
    2. Register all existing built-in RightDock surfaces (`dashboard`, `browser`, `files`, `diffs`, `tasks`, `prompts`, `subagents`, `voice-transcript`), built-in side-panel mini-apps from `SidePanelAppsView.tsx` (`focusTimer`, `scratchpad`, `bombSprint`, `kiteVerse`), and existing lazy extension hosts (`sidecar`, `mcp-app`) through the single registry.
    3. Refactor `src/components/dock/dockConfig.tsx`, `src/components/dock/DockNewTabMenu.tsx`, and `src/components/RightDock.tsx` so tab validation (`loadInitialTabs`), `+` menu categories, tab icons, and panel body rendering are derived from `PanelRegistry` instead of hardcoded parallel `switch` / `VALID_TAB_KINDS` lists.
    4. Enforce a closed first-party trust boundary: panels are exclusively compiled TypeScript/React modules shipped in Kite (no dynamic JS evaluation or arbitrary user-supplied component code). Existing `localStorage` tab payloads (`kite-code.side-panel.tabs.v1`) remain 100% backward compatible.
  - Checks: Unit and component tests in `src/lib/panels/panelRegistry.test.ts`, `src/components/dock/dockConfig.test.ts`, and `src/components/RightDock.test.tsx`.

- **S2 — Shared `PanelShell` UI Primitives & Icon-Profile-Ready `<Icon>` Abstraction**:
  - Verbatim:
    > "la idea sería poder evolucionar componentes, formas y bueno, todo ese tipo de cosas, también íconos."
    > "No romper lo que se tiene actualmente en la aplicación, con eso me refiero a por ejemplo. Todo lo que hemos estado trabajando."
  - Behavior:
    1. Add composable panel primitives (`PanelShell`, `PanelHeader`, `PanelToolbar`, `PanelSection`, `PanelCard`) under `src/components/ui/PanelPrimitives.tsx` (re-exported from `src/components/ui/index.ts`) and token-driven styles in `src/components/ui/primitives.css`.
    2. Primitives consume Kite's 4-tier semantic radius tokens (`AGENTS.md` §1), 3-tier control height tokens (`AGENTS.md` §2), 4-tier glass tokens (`src/visual-language.css`), and template-ready CSS hooks (`data-layout-template`, `data-density`) without hardcoding pixel radii, arbitrary heights, or opaque backgrounds.
    3. Extend `src/components/ui/Icon.tsx` with a semantic icon token resolver (`IconName`, optional `iconPack` / CSS-attribute-aware stroke & scale defaults via `html[data-icon-pack]` and `--icon-stroke-width`) so future first-party icon styles or shape profiles can be swapped globally without modifying component call sites—while keeping all existing `<Icon icon={LucideIcon}>` props and default `lucide-react` visuals (`1.75` resting / `2` active stroke) strictly backward compatible.
  - Checks: Unit tests in `src/components/ui/primitives.test.tsx` and `src/components/ui/Icon.test.tsx`, plus `npm run verify:design`.

- **S3 — Unified Panel & Dock Command Bus**:
  - Verbatim:
    > "Que lo de unificar comandos también me parece bastante acertado."
  - Behavior:
    1. Introduce a typed workspace/panel command registry (`src/lib/panels/panelCommands.ts`) exposing canonical actions: `panel.open`, `panel.close`, `panel.focus`, `panel.toggle`, and `dock.toggle`, validated against `PanelRegistry`.
    2. Bridge `panelCommands` to existing `src/lib/operator/executor/ui-bus.ts` and `RightDock.tsx` so keyboard shortcuts, UI triggers, and agent automation share one command pathway.
    3. Keep existing window event helpers (`OPEN_RIGHT_DOCK_BROWSER_EVENT`, `OPEN_RIGHT_DOCK_DIFFS_EVENT`, `OPEN_RIGHT_DOCK_SIDECAR_EVENT`, `openFileInRightDock`) as thin backward-compatible shims delegating to the unified command bus so zero existing callers break.
  - Checks: Unit tests in `src/lib/panels/panelCommands.test.ts`, `src/components/RightDock.test.tsx`, and `src/App.startup.test.tsx`.

- **S4 — Zero Visual Regression Baseline & Tier 3 Verification**:
  - Verbatim:
    > "Por supuesto que por ahora mantendremos esta. Visualización, quiero decir. Este será como nuestra visualización por defecto, lo que se tiene ahora mismo. Por ende, no quiero que se comience a modificar como. Todo. Sino que primero tenemos que crear la arquitectura moldeable."
  - Behavior:
    1. All existing RightDock tabs, `DockNewTabMenu`, `SidePanelAppsView`, `SidecarPanelView`, `McpAppFrame`, `TitleBar`, and `AppMainStage` keep identical default visual layout, sizing, and behavior.
    2. Pass static gates, TypeScript, Vitest, clean-room sanitizer, and Tier 3 Desktop CDP visual verification (`1366x840` and `960x680`).
  - Checks: `npx tsc --noEmit`, `npx vitest run`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

- **S5 — Multi-Region Mod Hosting & Safe Declarative Widget Registry**:
  - Verbatim:
    > "Y además tienen otra cosa. Tienen mods. Estos mods, eh, bueno tienen bastante que ver con, eh, agregar componentes si no estoy mal, en partes definidas, por ejemplo, agregarlos en, no lo sé, su, su parte derecha, que en nuestro, en nuestro caso sería como la sidebar derecha. Ese tipo de cosas."
  - Behavior:
    1. Extend Kite's panel & component architecture beyond compiled `right-dock`-only tabs by introducing a typed **Mod Registry** (`src/lib/mods/modRegistry.ts`, `src/lib/mods/modTypes.ts`, `src/lib/mods/modSchema.ts`) supporting defined shell regions: `right-dock`, `sidebar`, and `status-bar` (plus isolated `sidecar` / `mcp-app` sandboxed mod references), without allowing arbitrary JS execution in the main WebView.
    2. Keep all existing built-in RightDock panels and `kite-code.side-panel.tabs.v1` persistence 100% backward compatible, while allowing enabled `right-dock` mods to open cleanly as first-class RightDock tabs (`kind: 'mod'`) and `sidebar` / `status-bar` mods to render via `RegionModHost` with zero visual footprint when disabled.
  - Checks: Unit tests in `src/lib/mods/modSchema.test.ts`, `src/lib/mods/modRegistry.test.ts`, and `src/components/RightDock.test.tsx`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared RightDock/dockConfig/SidePanelAppsView contracts and persisted tab schema)`, route: `delegated (ODD1 Panel Registry Worker)`): Create `src/lib/panels/panelRegistry.ts` and `src/lib/panels/builtInPanels.ts`, migrate `dockConfig.tsx`, `DockNewTabMenu.tsx`, and `RightDock.tsx` to derive tabs/menu/rendering/validation from the registry with 100% backward compatibility for `kite-code.side-panel.tabs.v1`, and add unit tests.
- [x] **T2** (`S2`, Risk: `item 3 (shared src/components/ui primitives and Icon.tsx contract)`, route: `delegated (ODD1 UI Primitives Worker)`): Implement `PanelShell`, `PanelHeader`, `PanelToolbar`, `PanelSection`, and `PanelCard` in `src/components/ui/PanelPrimitives.tsx`, add semantic icon-pack/stroke-profile support in `src/components/ui/Icon.tsx`, adopt primitives cleanly in RightDock shell chrome without altering default appearance, and add unit tests.
- [x] **T3** (`S3`, Risk: `item 3 (shared navigation events and ui-bus contract)`, route: `delegated + inline seam wiring`): Implement `src/lib/panels/panelCommands.ts`, wire `RightDock.tsx`, `App.tsx`, and `ui-bus` through the unified command bus while retaining legacy `*Nav.ts` shims, and verify existing callers via unit tests.
- [x] **T4** (`S1`–`S4`, Risk: `item 3 (shared shell, UI kit, and dock surfaces)`, route: `inline + independent reviewer`): Run full Tier 3 verification (`verify:gate`, `audit-references.mjs --check`, CDP screenshots at `1366x840` and `960x680` confirming zero visual drift vs baseline) and close ODD 1.
- [x] **T5** (`S5`, Risk: `item 2 (strict data-only Mod manifest boundary)` + `item 3 (extends shared panel/dock tab types with optional 'mod' kind)`, route: `delegated + inline seam`): Implement multi-region `ModRegistry` + `KiteModManifest` v1 schema/validator + `right-dock` `'mod'` tab support preserving `kite-code.side-panel.tabs.v1` compatibility, and verify via unit tests + Tier 3 gate.

## Log

- **L1 (2026-12-03 — User words, sanitized)**:
  > "Correcto, la idea sería poder evolucionar componentes, formas y bueno, todo ese tipo de cosas, también íconos. Eh y eso. Son muchas cosas realmente, pero, por supuesto que vale la pena. Llegar hasta esa arquitectura. Porque es muy evolucionable, pero claro. Tenemos que armar una buena planificación. No romper lo que se tiene actualmente en la aplicación, con eso me refiero a por ejemplo. Todo lo que hemos estado trabajando. Sino que hacerlo bastante bien. Bueno, teniendo esos procesos en cuenta, me gustaría que pasemos a crear los ODDs respectivos. Por supuesto que por ahora mantendremos esta. Visualización, quiero decir. Este será como nuestra visualización por defecto, lo que se tiene ahora mismo. Por ende, no quiero que se comience a modificar como. Todo. Sino que primero tenemos que crear la arquitectura moldeable."
  > "Con creación de componentes, por ejemplo, me refiero a expandir ciertas cosas que ya tenemos, por ejemplo, nuestra sidebar derecha. Cada vez podemos continuar expandiendo. Los componentes utilizados en esta, entonces. Por supuesto. Quiero continuar. Como con. Algo, que nos. De la arquitectura para eso luego, para poder agilizar claramente. [...] Por supuesto que tienes que ser bastante seguro. Eh. No lo sé, inclusive puede ser que no permitamos. La creación de ellos, si no es algo que nosotros creamos. ¿A qué me refiero? Que no sean como personalizarlos para el usuario, porque puede significar que vulnera un poco la seguridad de la aplicación, a eso me refiero."
  - Scope decision: ODD 1 of 3 (`modular-panel-registry-and-shell-primitives.md` -> `malleable-design-template-architecture.md` -> `visual-template-marketplace-and-lazy-packs.md`). Planning/spec creation only; implementation has not started yet.
- **L2 (2026-12-03 — Implementation & Tier 3 Verification Closeout)**:
  - Implemented `S1`–`S4`: `src/lib/panels/panelRegistry.ts`, `src/lib/panels/builtInPanels.ts`, `src/lib/panels/panelCommands.ts`, `src/components/ui/PanelPrimitives.tsx`, pack-ready `src/components/ui/Icon.tsx`, `src/components/ui/primitives.css`, `src/components/ui/index.ts`, registry-derived `dockConfig.tsx`, `DockNewTabMenu.tsx`, `RightDock.tsx`, backward-compatible `*Nav.ts` shims, and `App.tsx` `subscribePanelCommands` + `ui-bus` bridge.
  - Observed verification: `verify:gate --tier large` (`2026-12-03T21-34-12-794Z`) `VERDICT: PASS` (`ipc`, `design` [0 errors], `sanitizer` `[AUDIT CLEAN]`, `quality-tests`, `tsc` 0 errors, `vitest`, `cargo:dispatch::`, `cargo:dispatch_wire::`, `e2e` 5/5 passed: `DESKTOP-SMOKE-01`, `UI-KIT-01`, `UI-LAYOUT-01`, `THREAD-DOCK-ISO-01`, `SETTINGS-TASKS-01`); targeted ODD 1–3 Vitest `16/16` files / `106/106` tests passed; Independent Read-Only Visual Verifier inspected `1366x840` and `960x680` CDP PNGs + `process-logs.txt` -> `VERDICT: APPROVE` (zero defects; TitleBar protected mode switcher unchanged).
  - Risk: `item 3 (shared RightDock/dockConfig, UI primitives, Icon.tsx, navigation events, and ui-bus contracts)`.
- **L3 (2026-12-04 — Architectural Pivot to Structural Layouts & Multi-Region Safe Mods, sanitized)**:
  > "Y además tienen otra cosa. Tienen mods. Estos mods, eh, bueno tienen bastante que ver con, eh, agregar componentes si no estoy mal, en partes definidas, por ejemplo, agregarlos en, no lo sé, su, su parte derecha, que en nuestro, en nuestro caso sería como la sidebar derecha. Ese tipo de cosas."
  > "Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así. Bueno, quiero continuar con la, con lo recomendado, entonces quiero que modifiques todos los ODD y que comiences a implementar como tal. Debes terminar todo."
  - Decision: Extend `PanelRegistry` architecture with multi-region `ModRegistry` (declarative safe widgets + sandboxed `sidecar`/`mcp-app` mods; zero arbitrary JS in main process; no quick layout-switcher shortcuts).
- **L4 (2026-12-04 — S5 Verified Closeout)**:
  - Implemented `src/lib/mods/{modTypes,modSchema,modRegistry,modRuntime,useRegionMods}.ts`, `'mod'` tab kind in `panelRegistry.ts`, `builtInPanels.ts`, `dockConfig.tsx`, `DockNewTabMenu.tsx`, and `RightDock.tsx` (`RegionModHost`).
  - Observed verification: `npx vitest run src/lib/mods/ src/lib/panels/panelRegistry.test.ts src/components/dock/dockConfig.test.ts src/components/RightDock.test.tsx` PASS; Official Tier 3 Gate (`test-results/quality-gate/2026-12-04T11-58-36-503Z/report.json`) `VERDICT: PASS` (10/10 stages, 6/6 Desktop CDP E2E specs); Independent Visual Verifier Round 2 `VERDICT: APPROVE`.
  - Risk: `item 2 (strict data-only Mod manifest boundary)` + `item 3 (extends shared panel/dock tab types with optional 'mod' kind)`.
