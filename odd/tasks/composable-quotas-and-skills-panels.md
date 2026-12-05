# Composable Quotas Telemetry & Skills Panels

Objective: Deliver two composable, lazy-loaded RightDock workspace panels (`Quotas & Cost Telemetry` and `Skills & Quick Actions`) built on Kite's `PanelRegistry` and existing Rust IPC data without altering `QuotasTab.tsx` or shipping inactive RAM overhead.
Branch: feat/agents-platform-v4. Test runner: `npx vitest run`, `npm run verify:gate -- --tier large`.
Does not change protected zones (`TitleBar.tsx` `.mode-toggle--stadium` mode switcher).

## Specs

- **S1 — Quotas & Cost Telemetry Panel (Live Data + Switchable Visual Styles)**:
  - Verbatim:
    > "Nuevo panel/widget Cuotas y Costos en vivo conectado a quota.rs y métricas de tokens/kite-ctx, con variantes visuales reales (barras, anillos radiales/sparklines, alertas)."
  - Behavior:
    - Registered in `PanelRegistry` (`builtInPanels.ts`, `KNOWN_DOCK_PANEL_IDS`, `RightDock.tsx`) under id `'quotas'` (`Quotas & Cost`), lazy-loaded (`React.lazy`).
    - Container data module (`src/lib/panels/quotasPanelData.ts`) consumes existing `getSubscriptionQuotas`, `readQuotaCache`, and `readQuotaPreferences` cleanly (zero silent catch blocks; surfaces explicit error/retry state).
    - Visual component (`QuotasTelemetryPanel.tsx` + `quotas-telemetry-panel.css`) uses `PanelPrimitives` and supports 3 switchable presentation variants registered with `SurfaceSlotRegistry` (`quotasVisualizer`: `'bars'` | `'radial-gauges'` | `'compact-hud'`): crisp progress bars, SVG radial gauge rings with reset countdowns and tone thresholds (`ok`/`warn`/`low`), and a dense compact telemetry HUD, plus manual refresh and clean empty/unconfigured state.
  - Checks: `npx vitest run src/lib/panels/quotasPanelData.test.ts src/components/views/panels/QuotasTelemetryPanel.test.tsx src/lib/panels/panelRegistry.test.ts`.

- **S2 — Skills & Quick Actions Panel**:
  - Verbatim:
    > "Panel modular de Skills & Quick Actions enchufable al Dock, todo React.lazy (0 RAM si no se usa)."
  - Behavior:
    - Registered in `PanelRegistry` (`builtInPanels.ts`, `KNOWN_DOCK_PANEL_IDS`, `RightDock.tsx`) under id `'skills'` (`Skills`), lazy-loaded (`React.lazy`).
    - Container data module (`src/lib/panels/skillsPanelData.ts`) aggregates installed plugin skills (`listInstalledPlugins`) and built-in workspace quick actions with deterministic search/category filtering and zero silent catch blocks.
    - Visual component (`SkillsLauncherPanel.tsx` + `skills-launcher-panel.css`) uses `PanelPrimitives`, provides live filter search, skill cards with plugin badge and copy/insert-into-chat action, and clean empty state.
  - Checks: `npx vitest run src/lib/panels/skillsPanelData.test.ts src/components/views/panels/SkillsLauncherPanel.test.tsx`.

- **S3 — Official Region Mods Integration (`quotas` & `skills` in Gallery Mods Tab)**:
  - Verbatim:
    > "Tienen mods. Estos mods, eh, bueno tienen bastante que ver con, eh, agregar componentes si no estoy mal, en partes definidas, por ejemplo, agregarlos en, no lo sé, su, su parte derecha, que en nuestro, en nuestro caso sería como la sidebar derecha."
  - Behavior:
    - Register `quotas` (`Quotas & Cost Telemetry`, regions `['right-dock', 'status-bar']`) and `skills` (`Skills & Quick Actions`, regions `['right-dock', 'sidebar']`) as built-in official Mods in `ModRegistry` so they appear alongside downloadable Mods inside **Settings -> Personalización -> Galería -> Mods**, can be opened directly in `right-dock`, or optionally projected as compact widgets into `status-bar` / `sidebar` without altering default behavior when untouched.
  - Checks: `npx vitest run src/lib/mods/modRegistry.test.ts src/components/views/settings/TemplateMarketplaceSection.test.tsx`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 3 (adds 'quotas' and 'skills' to shared BuiltInPanelId and template panel allowlist)`, route: `delegated` — `gemini-4-hydrogen`): Implement `quotasPanelData.ts`, `skillsPanelData.ts`, register `'quotas'` and `'skills'` in `builtInPanels.ts` and allowlists, and add unit tests.
- [x] **T2** (`S1`, Risk: `none`, route: `delegated` — `gemini-4-neon`): Design and implement `QuotasTelemetryPanel.tsx` + `quotas-telemetry-panel.css` with `bars`, `radial-gauges` (SVG), and `compact-hud` switchable variants using `PanelPrimitives` and Kite design tokens.
- [x] **T3** (`S2`, Risk: `none`, route: `delegated` — `gemini-4-neon`): Design and implement `SkillsLauncherPanel.tsx` + `skills-launcher-panel.css` using `PanelPrimitives` and Kite design tokens.
- [x] **T4** (`S1`, `S2`, Risk: `item 3 (wires new lazy panels into RightDock.tsx and SurfaceSlotRegistry)`, route: `inline`): Wire `'quotas'` and `'skills'` lazy renderers into `RightDock.tsx`, expose `quotasVisualizer` in `SurfaceSlotsSection.tsx`, add component tests, and verify via Tier 3 gate + Visual Verifier.
- [x] **T5** (`S3`, Risk: `none`, route: `delegated + inline seam`): Surface `quotas` and `skills` as official built-in Mods in `ModRegistry` and the Gallery `Mods` tab with multi-region support (`right-dock` + optional compact projection in `status-bar`/`sidebar`), and verify via Vitest + Tier 3 gate.

## Log

- **L1 (2026-12-03)**:
  > "Ok me parece correcto, Quisiera que continuaras con todo. Pero para la parte de diseño específicamente me gustaría que utilizaras. Subagentes con Gemini 4 Neón. Pero para la parte de implementación en código. Quiero decir, cosas que no tengan que ver con la visualización. Ahí si quieres puedes utilizar, cuatro hidrogen."
- **L2 (2026-12-03 — Verified Closeout)**:
  - Unit & component tests PASS (`quotasPanelData.test.ts` 4/4, `skillsPanelData.test.ts` 4/4, `panelRegistry.test.ts` 5/5, `QuotasTelemetryPanel.test.tsx` 7/7, `SkillsLauncherPanel.test.tsx` 8/8, `RightDock.test.tsx` 21/21).
  - Round 1 Visual Verifier caught radial card horizontal overflow in narrow dock and clipped `Context 2` category pill at `960x680`; fixed in `quotas-telemetry-panel.css` and `SkillsLauncherPanel.tsx` (`wrap={true}`).
  - Official Tier 3 Quality Gate (`test-results/quality-gate/2026-12-04T01-52-03-933Z/report.json`): **VERDICT: PASS** (10/10 stages).
  - Independent Read-Only QA & Visual Verifier (`gemini-4-neon`, Round 2): **APPROVE** on `05-dock-quotas-radial-1366x840.png`, `06-dock-skills-1366x840.png`, `07b`, and `08b`.
- **L3 (2026-12-04 — Unify Built-in Panels into Official Region Mods)**:
  > "Tienen mods. Estos mods, eh, bueno tienen bastante que ver con, eh, agregar componentes si no estoy mal, en partes definidas [...] quiero que modifiques todos los ODD y que comiences a implementar como tal. Debes terminar todo."
  - Decision: Expose `quotas` and `skills` as built-in official Mods in `ModRegistry` and the unified Settings Gallery `Mods` tab.
- **L4 (2026-12-04 — S3 Verified Closeout)**:
  - Registered `quotas` (`right-dock`, `status-bar`) and `skills` (`right-dock`, `sidebar`) in `OFFICIAL_BUILTIN_MODS` (`src/lib/mods/modRegistry.ts`) and surfaced them in `Mods -> Instalados` (`ModGalleryCards.tsx`).
  - Observed verification: `npx vitest run src/lib/mods/modRegistry.test.ts src/components/views/settings/TemplateMarketplaceSection.test.tsx` PASS; Round 2 `SETTINGS-TASKS-01` (`2026-12-04T12-08-45-998Z`) + Independent Visual Verifier Round 2 `VERDICT: APPROVE` on `02k-settings-mods-installed-1366x840.png` and `02j-settings-mods-compact-960x680.png` (both `Quotas & Cost Telemetry` and `Skills & Quick Actions` cards verified with `Oficial`/`Declarativo` badges, region selectors, and toggles).
  - Risk: `none`.
