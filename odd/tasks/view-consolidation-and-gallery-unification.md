# View Consolidation & Gallery Unification

Objective: Eliminate duplicated views and state management across Kite Code by making the full-stage Gallery (`MarketplaceView`) the single canonical home for all installable/extensible customizations (Plugins, Mods, Layouts, Characters, Wallpapers), exposing it from the Left Sidebar in place of the redundant Group Rooms slot, removing Layouts & Mods and Plugins from Settings, lifting `LayoutPreviewHud` to app shell level, and retiring verified dead/duplicated non-Gallery views.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx tsc --noEmit`, `npx vitest run ...`, `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — frontend view consolidation, Settings/Gallery navigation routing, and dead-view retirement only; no changes to agent MCP tools, `agent_mind/`, autonomy policies, routines runtime, ESTOP, or bundled skills.
Does not change protected zones (3-column 36px shell chrome, `<WindowCaptionOverlay />`, or 26px bottom `<StatusBar />` structure).

## Specs

- **S1 — Left Sidebar Customizations Entry & Shell-Level `LayoutPreviewHud`**:
  - Verbatim:
    > "Creo que deberíamos colocar algún botón en la sidebar [...]. P.ej., en lugar de group rooms. Una parte de customization o algo similar. Donde estén todas las cosas de la galería."
  - Behavior:
    - Replace the Left Sidebar lower-footer (`Sidebar.tsx` `.sidebar__nav-footer`) and collapsed icon-rail (`SidebarIconRail.tsx`) `Group Rooms` button with a top-level **Customizations** (`Personalización` in ES) button (`data-testid="sidebar-nav-marketplace"`) that invokes `onOpenMarketplace` and highlights when `marketplaceOpen` is true. `Group Rooms` remains accessible in Agents mode (`SidebarQuickNav`, `AgentsEnvironmentHub`, `AgentChatHeader`, `AgentsViewHeader`).
    - Mount `LayoutPreviewHud` at app-shell modal level (`AppModals.tsx`) listening to `SETTINGS_PREVIEW_HUD_EVENT`, independent of `SettingsView` mount state. `Return to Gallery` and `Revert` (including `Escape`) reopen Gallery (`openMarketplace({ pillar: 'layouts', subTab: 'installed' })`); `Confirm` commits the layout and dismisses the HUD.
  - Checks: `Sidebar.test.tsx`, `AppModals.test.tsx`, `LayoutPreviewHud.test.tsx`, `scripts/e2e/specs/campaigns.e2e.mjs`, `scripts/e2e/specs/settings-tasks.e2e.mjs`.

- **S2 — Full Plugin Management Parity inside Gallery (`MarketplacePluginsPillar`)**:
  - Verbatim:
    > "Tendríamos que sacar de las configuraciones la parte de plugins. Completamente, eso sí."
  - Behavior:
    - Migrate the remaining management features from `PluginsView.tsx` into Gallery -> Plugins -> `Installed` (`MarketplacePluginsPillar.tsx`):
      1. Built-in **Kite Core Modules** read-only section (`listKiteCoreModules` / `DEFAULT_KITE_CORE_MODULES`, `data-testid="kite-core-modules-section"`).
      2. **External Host Plugin Roots (Opt-in)** switch (`enableSharedSystemRoots`, `data-testid="shared-roots-optin-card"`).
      3. **Legacy Active Connectors** section (`usePluginConnections`, rendered only when connected legacy entries exist, `data-testid="legacy-connectors-section"`).
      4. Client-side search filtering of installed plugins via the Gallery search input (`filterInstalledPlugins`) plus runtime error banner display.
  - Checks: `MarketplaceView.test.tsx` (core modules, shared roots toggle, installed search filtering, legacy disconnect, drawer/install/MCP modal flows).

- **S3 — Remove Layouts & Mods and Plugins from Settings + Unify Entry Routes**:
  - Verbatim:
    > "O mostramos todos en la parte pertinente de las configuraciones, o pasamos a mostrarlo todo en la galería. Una de dos."
    > "si vamos con lo recomendable"
    > "Tendríamos que sacar de las configuraciones la parte de plugins. Completamente, eso sí."
  - Behavior:
    - Remove `layouts-mods` and `plugins` from `settingsNavConfig.ts`, `SettingsView.tsx` lazy loaders/renderers, and Settings hydration prewarming (`settingsHydrationCache.ts`).
    - Delete duplicated Settings views: `LayoutsModsTab.tsx`, `TemplateMarketplaceSection.tsx`, `LayoutsPillarView.tsx`, `PluginsView.tsx` (and obsolete tests), keeping shared gallery sub-components used by `marketplace/`.
    - Route every legacy/surface trigger directly to Gallery (`openMarketplace`):
      - RightDock `+ -> Explore Mods` (`useDockCommands.ts`) -> `openMarketplace({ pillar: 'mods', subTab: 'gallery' })`
      - `SidebarModStrip` `+` (`SidebarModStrip.tsx`) -> `openMarketplace({ pillar: 'mods', subTab: 'gallery' })`
      - StatusBar active-layout pill (`App.tsx` -> `StatusBar.tsx`) -> `openMarketplace({ pillar: 'layouts', subTab: 'installed' })`
      - `LayoutComposer` `openLayoutsSettings()` -> `openMarketplace({ pillar: 'layouts', subTab: 'gallery' })`
      - Legacy `openSettingsTab('layouts-mods' | 'plugins' | 'integrations')`, `kite:open-settings` events with those tabs, and `settings.open:customizations` / `settings.open:layouts-mods` mod intents redirect to `openMarketplace(...)` without opening Settings.
      - Persisted legacy `localStorage['kite.settingsTab']` values (`layouts-mods`, `plugins`, `integrations`, `routines`) normalize safely to `'general'` in `normalizeLegacySettingsTabId`.
      - Extend voice UI intent `marketplace` aliases (`directorUiIntent.ts`) to match `galería`, `gallery`, `mods`, `layouts`.
  - Checks: `SettingsModal.test.tsx`, `RightDock.test.tsx`, `SidebarSlots.test.tsx`, `directorUiIntent.test.ts`, `ThemeVisuals.test.tsx`, `scripts/e2e/specs/settings-tasks.e2e.mjs`, `roadmap-product-owner.e2e.mjs`, `unified-memory-harness.e2e.mjs`.

- **S4 — Phase 2 Cleanup: Retire Dead & Residual Non-Gallery Views**:
  - Verbatim:
    > "Diría que este patrón se replica en otras partes, así que necesito tu ayuda para que revises, y vayamos reduciendo la duplicación de estas partes."
    > "Eh, sí, creo que continuamos con todo eso."
  - Behavior:
    - Remove residual `activeTab === 'routines'` renderer and lazy chunk from `SettingsView.tsx`.
    - Delete unreachable `WhatsNewModal.tsx` and remove dead `isWhatsNewOpen` / `onOpenWhatsNew` state/props from `App.tsx`, `AppModals.tsx`, `useAppShortcuts.ts`, `SettingsView.tsx`, and `modals/index.ts` (changelog lives solely in Settings -> `What's New` / `ChangelogTab`).
    - Delete orphaned zero-caller views: `WorkspacesView.tsx` (preserving shared `workspaces.css` consumed by `CodeWorkspace.tsx` and `.ui-sheet`, and removing its 4 stale `gate.config.json` `ipc.legacyBaseline` entries) and `AccountTab.tsx` (plus obsolete test `AccountTab.test.tsx` and `AccountTab` assertion from `UnifiedAccountSync.test.tsx`).
  - Checks: `AppModals.test.tsx`, `useAppShortcuts.test.tsx`, `UnifiedAccountSync.test.tsx`, `visual-language.test.ts`, `npm run verify:ipc`, `npx tsc --noEmit`.

- **S5 — Phase 2 Consolidation: Single Canonical Prompts Experience (`PromptDeckMod`)**:
  - Verbatim:
    > "Me preferiría unificar en lugar de tener tantas vistas desplegadas en distintas partes, y que me tienden siempre, o adaptar siempre una vista, siendo que ya la usamos en otra parte."
  - Behavior:
    - Upgrade `PromptDeckMod.tsx` in dock mode with search filtering, inline edit of custom prompts, copy-to-clipboard action, and `canonicalPrompts` syncing alongside its existing `{{branch}}`/`{{workspace}}`/`{{file}}` template expansion, built-in presets, and compact `composer.toolbar` / `sidebar.mod-dock` renderers.
    - Wire `PANEL_VIEW_RENDERERS.prompts` in `src/components/dock/panelRegistry.tsx` to render `PromptDeckMod` directly so `panel.open:prompts` (RightDock panel, `OFFICIAL_PROMPTS_MOD`, Argos UI intent) and `prompt-deck` Mod share one canonical implementation.
    - Delete the redundant 825-line legacy `src/components/views/PromptsView.tsx`.
  - Checks: `InteractiveModsV3.test.tsx`, `RightDock.test.tsx`, `SidecarPanelView.test.tsx`, `dockScopeStore.test.ts`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (Sidebar nav testid/props & LayoutPreviewHud portal move)`, route: `inline`): Replace Left Sidebar footer & icon-rail `Group Rooms` button with `Customizations` (`sidebar-nav-marketplace`) wired to `onOpenMarketplace`/`marketplaceOpen`, and move `LayoutPreviewHud` listener/rendering from `SettingsView.tsx` to `AppModals.tsx` with Gallery return/revert navigation and tests.
- [x] **T2** (`S2`, Risk: `none`, route: `inline`): Migrate Kite Core Modules, External Host Plugin Roots opt-in toggle, Active Legacy Connectors, installed-plugin search filter (`filterInstalledPlugins`), and error banner into `MarketplacePluginsPillar.tsx` / `MarketplaceView.tsx` with RED->GREEN unit coverage.
- [x] **T3** (`S3`, Risk: `item 3 (legacy settings tab redirects & mod intent routing)`, route: `inline`): Remove `layouts-mods` and `plugins` from Settings (`settingsNavConfig.ts`, `SettingsView.tsx`, `settingsHydrationCache.ts`, `types.ts`), delete `LayoutsModsTab.tsx`, `TemplateMarketplaceSection.tsx`, `LayoutsPillarView.tsx`, `PluginsView.tsx`, redirect all legacy/surface callers to `openMarketplace(...)`, and update unit/E2E specs.
- [x] **T4** (`S4`, Risk: `item 3 (stale gate.config.json IPC baseline & modal prop cleanup)`, route: `inline`): Remove residual `routines` tab from `SettingsView.tsx`, delete `WhatsNewModal.tsx` + dead state/props, delete `WorkspacesView.tsx` (updating `gate.config.json`) and `AccountTab.tsx`, and update affected tests.
- [x] **T5** (`S5`, Risk: `item 3 (built-in prompts panel renderer swap)`, route: `inline`): Enhance `PromptDeckMod.tsx` with search/edit/copy parity, wire `panelRegistry.tsx` `'prompts'` panel to `PromptDeckMod`, delete `PromptsView.tsx`, and verify tests.
- [x] **T6** (`S1..S5`, Risk: `item 6 (Tier 3 visual & Desktop CDP E2E verification)`, route: `inline`): Run `simplify-code` pass, `npx tsc --noEmit`, targeted Vitest suites, `npm run verify:gate`, `node .kite/sanitizer/audit-references.mjs --check`, and Independent Tier 3 Visual Verifier; mark ODD `[x]` and sync memory.

## Log

- **L1 (2026-12-24)**:
  > "Oye mira, hay una cosa que me gustaría decirte, es, reduciendo vistas y corrigiendo errores de duplicación en ciertas partes. Me preferiría unificar en lugar de, tener tantas vistas desplegadas en distintas partes, y que me tienden siempre, o adaptar siempre una vista, siendo que ya, la usamos en otra parte. Donde veo que se aplican estos patrones es p.ej. en la, layout y mods. Siento que esto se puede corregir completamente. O mostramos todos. En la parte. Pertinente. De. Las configuraciones, o pasamos a. Mostrarlo todo en la galería. Una de dos. Eh. Diría que este patrón se replica en otras partes, así que necesito tu ayuda para que revises, y vayamos. Reduciendo. La duplicación. De estas partes."
- **L2 (2026-12-24)**:
  > "si vamos con lo recomendable"
- **L3 (2026-12-24)**:
  > "A ver, con respecto a la parte de plugins, eso no me queda muy claro, si que deberíamos moverlo porque los plugins son bastante importantes. Y en todos los otros sitios, p.ej., no lo sé, o sea, entre todos los otros programas siento que... lo dejan, en la parte de configuraciones. O de hecho, bueno, el patrón que veo, p.ej., en [another IDE], es que, colocan una parte en la sidebar [...] de customizations. Ahí como que encasillan todo, esa sería como su, nuestra galería. Creo que deberíamos colocar algún botón en la sidebar [...]. P.ej., en lugar de group rooms. Una parte de customization o algo similar. Donde estén todas las cosas de la galería. Em. Y bueno, podríamos seguir ese patrón realmente. Tendríamos que sacar de las configuraciones la parte de plugins. Completamente, eso sí."
- **L4 (2026-12-24)**:
  > "Eh, sí, creo que continuamos con todo eso."
- **L5 (2026-12-24 — Closeout & Tier 3 Verification)**:
  - Completed `T1`–`T6` (`S1`–`S5`). Deleted 11 obsolete/duplicated view & test files (`LayoutsModsTab.tsx`, `TemplateMarketplaceSection.tsx`, `TemplateMarketplaceSection.test.tsx`, `LayoutsPillarView.tsx`, `PluginsView.tsx`, `PluginsView.test.tsx`, `WhatsNewModal.tsx`, `WorkspacesView.tsx`, `AccountTab.tsx`, `AccountTab.test.tsx`, `PromptsView.tsx`) and retired 4 stale `WorkspacesView.tsx` entries from `gate.config.json` `ipc.legacyBaseline`.
  - Verification observed: `npx tsc --noEmit` (0 errors), `npm run build` (`vite build` PASS), `npm run verify:ipc` (PASS, legacy debt 5 -> 1), `npm run verify:design` (0 errors across all touched frontend files), `node .kite/sanitizer/audit-references.mjs --check` (`AUDIT CLEAN`, 0 leaks), Vitest suites PASS (`MarketplaceView` 10/10, `SettingsModal` 19/19, `AppModals` 2/2, `LayoutPreviewHud` 4/4, `GalleryQuickPreviewModal`, `SidebarSlots` 6/6, `ThemeVisuals`, `directorUiIntent` 8/8, `RightDock` 34/34, `InteractiveModsV3` 6/6, `UnifiedAccountSync` 6/6, `useAppShortcuts` 2/2, `visual-language` 9/9, `SidecarPanelView`), real WebView2 Desktop CDP E2E `SETTINGS-TASKS-01` 1/1 PASS (`consoleErrors=0, pageErrors=0`, `test-results/e2e/2026-12-24T23-04-48-971Z/SETTINGS-TASKS-01`), and Independent Tier 3 Sentinel Verifier (`thread:f4a62fcf-6be2-4278-8010-3cbb5079e179`) `Verdict: APPROVE`, `Defects: None`.
  - Final Risk: `Risk: item 3 (legacy settings tab redirects for layouts-mods/plugins/integrations and built-in prompts panel mapped to PromptDeckMod — verified via unit tests and live Desktop CDP E2E), item 6 (Tier 3 visual & Desktop CDP E2E verified with Independent Sentinel APPROVE)`.
