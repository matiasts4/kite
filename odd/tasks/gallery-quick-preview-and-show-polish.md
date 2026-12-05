# Gallery Quick Previews & Show Canvas Polish + Version History

Objective: Eliminate the install/apply friction in Kite's Layouts & Mods galleries by adding an instant interactive Quick Preview modal (`Vista rápida`) directly inside Settings, while elevating the Show Canvas Region Mod (`show`) with pane version history (`v1 -> v2 -> v3`), a real fullscreen Focus Stage overlay, per-block expand/collapse, diagram pan/wheel-zoom/SVG-copy, on-the-fly chart type switching, and studio-grade visual polish across all blocks.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml show_canvas`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --spec show-canvas --spec settings-tasks`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — Instant Gallery Quick Preview (`Vista rápida`) for Mods & Layouts (`src/components/views/settings/`)**:
  - Verbatim:
    > "Es, por ejemplo, en las galerías, colocar mejoras bastante puntuales con respecto a la previsualización de las cosas. Dado que no lo sé, no es tan, bueno, tener que ir probando e instalando, cada uno. O previsualizando aplicado. Eh, eso se demora más. No lo sé, ese tipo de cosas sería bueno acotarlo. Eh, a por ejemplo previsualizar, cortamente."
  - Behavior:
    1. Add a clean, portal-mounted `GalleryQuickPreviewModal` (`--dialog-radius: 14px`, backdrop blur, `Esc` to close, `←` / `→` keyboard stepping across filtered gallery items, `i / N` position indicator) triggered via a compact **"Vista rápida"** action button or by clicking the card's miniature preview stage — with **zero download, zero install, and zero live shell mutation**.
    2. **Mods Quick Preview** (on both `CatalogModCard` and `InstalledModCard`): render a spacious interactive region-switchable stage (`Dock derecho` | `Barra lateral` | `Barra de estado`) with realistic mock visuals tailored per mod — including real native `ShowStatsBlock`, `ShowChartBlock`, `ShowBlueprintBlock`, and `ShowSidebarWidget` previews for `show`, and realistic interactive previews for all official & catalog mods (`approvals-triage`, `git-worktree-pulse`, `swarm-mini-tree`, `quality-gate-pulse`, `context-cost-meter`, `local-ports-watcher`, `focus-timer`, `scratchpad`, `odd-tracker`, `quotas`, `skills`, `kite-verse`, plus generic declarative/sandboxed fallback) — paired with region/slot chips, data slices, runtime badge, size, and direct footer actions (`Instalar`, `Instalar y activar`, `Activar`/`Desactivar`).
    3. **Layouts Quick Preview** (on both `MarketplaceTemplateCard`, `InstalledTemplateCard`, and `DefaultTemplateCard`): render a large, high-clarity annotated desktop shell preview displaying the exact sidebar mode (`workspace-tree`, `icon-rail`, `triage-inbox`, `hidden`), stage arrangement (`Command Center`, `Plans Board`, `Split Par`, `Lectura 780px`, `Estándar`), side/split dock, bottom drawer, status bar, theme swatches, interactive `Modo Thread` / `Modo Code` toggle, recommended mods summary, and a **"Qué cambia vs tu layout actual"** diff list — plus direct footer actions (`Descargar`, `Aplicar`, `Probar en vivo`) and `←` / `→` stepping.
    4. Keep all existing card buttons, `data-action`, and `data-testid` contracts intact so existing tests (`TemplateMarketplaceSection.test.tsx`, `ModGalleryCards.test.tsx`, `ModPreviewMini.test.tsx`, `SETTINGS-TASKS-01`) remain green.
  - Checks: `npx vitest run src/components/views/settings/GalleryQuickPreviewModal.test.tsx src/components/views/settings/ModGalleryCards.test.tsx src/components/views/settings/ModPreviewMini.test.tsx src/components/views/settings/TemplateMarketplaceSection.test.tsx`.

- **S2 — Show Canvas Pane Version History (`v1 -> v2 -> v3`) in Rust Store & Typed IPC (`src-tauri/src/show_canvas/`, `src/lib/ipc/showCanvas.ts`, `src/lib/show/`)**:
  - Verbatim:
    > "De las cosas que me gustaría mejorar también del mod de show. Sería, por ejemplo, a ver, lo de las versiones no está mal."
  - Behavior:
    1. Extend `ShowViewSpec` with `version: u32` (default `1`, incrementing on in-place `upsert_view` for the same `pane` in a thread) and `version_count: u32` (default `1`).
    2. Persist lightweight snapshots per pane in `<roaming_app_dir>/show/<thread_id>/<pane>.history.json` capped at the last 10 versions (`MAX_VIEW_HISTORY = 10`), backfilling legacy views cleanly on first update, and cleaning up `.history.json` on `delete_view` and 7-day pruning.
    3. Register two new Tauri IPC commands in `src-tauri/src/main.rs`:
       - `show_list_versions(thread_id, pane) -> Vec<ShowViewVersionSummary>` (`version`, `title`, `updatedAt`, `blockCount`, `blockTypes`, newest first)
       - `show_get_version(thread_id, pane, version) -> Option<ShowViewSpec>`
    4. Expose typed IPC helpers `listShowVersions` and `getShowVersion` in `src/lib/ipc/showCanvas.ts` and render a compact version selector (`v1`, `v2`, ...) inside `ShowPanel` when `versionCount > 1` (with an unmistakable historical snapshot banner and 1-click **"Volver a vN (actual)"** action when inspecting older snapshots).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml show_canvas` and `npm run verify:ipc`.

- **S3 — Show Canvas Studio-Grade Visual Polish, Real Focus Stage, & Block Ergonomics (`src/components/mods/show/`)**:
  - Verbatim:
    > "Em, pero también de la calidad de los componentes y el cómo se ve. Esas cosas me gustaría corregir o mejorar. Para hacerlo más profesional."
  - Behavior:
    1. **Real Fullscreen Focus Stage**: Upgrade `Ampliar` in `ShowPanel.tsx` into a portal-mounted Focus Stage overlay (`data-testid="show-stage-overlay"`, `Esc` to close) that gives diagrams, split diffs, wide tables, and multi-series charts full viewport breathing room; also add per-block **Expandir bloque** and **Colapsar/Expandir** buttons in `show-card-frame__bar`.
    2. **Ergonomic Navigation & Actionable Empty State**: Auto-scroll focused blocks into view on `j`/`k` navigation; upgrade `show-panel-empty` with 3 crisp quick-prompt chips that insert ready-to-use Show prompts into the active chat composer (`kite:insert-composer-text`).
    3. **Crafted Component Upgrades**:
       - `ShowDiagramBlock` & `ShowBlueprintBlock`: pointer drag-to-pan when zoomed (`grab` / `grabbing`), `Ctrl + rueda` zoom, 1-click **Copiar SVG** button, refined node elevation, crisp directional edges, and subtle technical dot-grid depth.
       - `ShowChartBlock`: on-the-fly cartesian chart switcher (`Líneas` | `Área` | `Barras`), 1-click **Copiar CSV**, richer gradient fills, refined crosshair & tooltip framing.
       - `ShowStatsBlock`, `ShowTableBlock`, `ShowDiffBlock`, `ShowInteractiveBlock`, `ShowPanel`: studio-grade visual polish — subtle semantic accent hairlines on KPI tiles, cleaner card frame headers, sharper typography hierarchy and surface layering, sticky table header polish, refined diff hunk bars and choice/confirm receipts — strictly obeying `AGENTS.md` §1–§2 (4-tier radii, 26/28/32px control heights, zero hardcoded hex/rgb/rgba, zero static inline styles, dark/light parity).
  - Checks: `npx vitest run src/components/mods/show/ src/lib/show/ src/lib/ipc/showCanvas.test.ts` and `npm run verify:design`.

- **S4 — Tier 3 Verification Gate, Desktop CDP E2E & Independent Visual Verification**:
  - Verbatim:
    > "O sea, continuando, me gustaría que lo hicieras."
  - Behavior:
    1. Extend Desktop CDP E2E coverage (`scripts/e2e/specs/show-canvas.e2e.mjs` and `scripts/e2e/specs/settings-tasks.e2e.mjs`) to verify:
       - Mod & Layout **Quick Preview (`Vista rápida`)** opening, region/mode toggles, keyboard `→` navigation, and `Esc` close at `1366x840` & `960x680` with zero overflow.
       - Show Canvas **Pane Version History** (`v1` -> `v2` upsert, switching back to `v1` snapshot banner, returning to `v2`), **Focus Stage overlay** (`Ampliar` + `Esc`), **Chart switcher** (`Área` -> `Barras`), and refined visual craft across `1366x840` & `960x680`.
    2. Rebuild `src-tauri/target/e2e-build/debug/kite-code.exe`, run full Tier 3 `verify:gate`, run `node .kite/sanitizer/audit-references.mjs --check`, and pass Independent Read-Only QA & Visual Verifier over all live Desktop CDP PNGs.
  - Checks: Official Tier 3 `verify:gate` `VERDICT: PASS` (`0` consoleErrors, `0` pageErrors), sanitizer `[AUDIT CLEAN]`, and Independent Visual Verifier `APPROVE`.

## Tasks

- [x] **T1** (`S2`, Risk: `item 3 (adds show_list_versions & show_get_version Tauri commands in main.rs and optional version/versionCount fields on ShowViewSpec)`, route: `delegated (Rust Show Version History Worker)`): Implement pane version history persistence (`.history.json`, max 10 snapshots, legacy backfill, delete/prune cleanup), register `show_list_versions` and `show_get_version` in `src-tauri/src/main.rs`, and pass `cargo test --manifest-path src-tauri/Cargo.toml show_canvas`.
- [x] **T2** (`S1`, Risk: `item 3 (extends shared ModGalleryCards, ModPreviewMini, TemplateMarketplaceCards, and TemplateMarketplaceSection)`, route: `delegated (Gallery Quick Preview Worker)`): Build `GalleryQuickPreviewModal`, `GalleryModPreviewStage`, `GalleryLayoutPreviewStage`, `gallery-quick-preview.css`, wire `Vista rápida` + clickable preview stages into both Layouts & Mods galleries, and pass all Settings/Gallery Vitest suites + `verify:design`.
- [x] **T3** (`S2`, `S3`, Risk: `none`, route: `delegated (Show Polish & Version UI Worker)`): Wire version IPC (`listShowVersions`, `getShowVersion`) into `showCanvas.ts` and `ShowPanel.tsx`, build the real Focus Stage overlay (`Ampliar` + per-block expand/collapse), `j`/`k` auto-scroll, actionable empty state, diagram pan/wheel-zoom/Copy SVG, chart mode switcher/Copy CSV, and elevate visual craft across `show-blocks-visual.css`, `show-blocks-data.css`, and `show-panel.css` with full Vitest coverage.
- [x] **T4** (`S4`, Risk: `item 3 (updates Desktop CDP E2E specs and rebuilds debug desktop binary)`, route: `inline + independent visual verifier`): Extend Desktop CDP E2E (`show-canvas.e2e.mjs` & `settings-tasks.e2e.mjs`), rebuild `e2e-build/debug/kite-code.exe`, run official Tier 3 `verify:gate`, run Independent Read-Only QA & Visual Verifier over `1366x840` & `960x680` PNGs, and close ODD `[x]`.

## Log

- **L1 (2026-12-05)**:
  > "Okey, mira, lo que me gustaría hacer ahora es, con respecto a mejoras. De la parte de la UI, o de, mods. Es, por ejemplo, en las galerías, colocar mejoras bastante puntuales con respecto a la previsualización de las cosas. Dado que no lo sé, no es tan, bueno, tener que ir probando e instalando, cada uno. O previsualizando aplicado. Eh, eso se demora más. No lo sé, ese tipo de cosas sería bueno acotarlo. Eh, a por ejemplo previsualizar, cortamente.De las cosas que me gustaría mejorar también del mod de show. Sería, por ejemplo, a ver, lo de las versiones no está mal. Em, pero también de la calidad de los componentes y el cómo se ve. Esas cosas me gustaría corregir o mejorar.Para hacerlo más profesional. O sea, continuando, me gustaría que lo hicieras."
  - Scope locked: (1) Instant interactive Quick Preview (`Vista rápida`) modal across both **Layouts** and **Mods** galleries with zero install/apply friction; (2) Show Canvas **Pane Version History** (`v1 -> v2 -> v3`, max 10 snapshots) in Rust + IPC + UI; (3) Show Canvas studio-grade visual polish, real Focus Stage overlay, per-block expand/collapse, diagram pan/wheel-zoom/SVG-copy, chart switcher/CSV-copy, and actionable empty state.

- **L2 (2026-12-05 — Tier 3 Verification & Closeout)**:
  - Rebuilt debug desktop binary (`src-tauri/target/e2e-build/debug/kite-code.exe`, exit 0).
  - Official Tier 3 Quality Gate (`test-results/quality-gate/2026-12-05T14-18-11-094Z/report.json`): **VERDICT: PASS** (`ipc` 916ms, `design` 182ms [0 errors / 0 warnings across 33 files], `sanitizer` 2098ms [clean], `quality-tests` 318ms, `tsc` 7880ms, `vitest` 163863ms, `cargo:show_canvas` 1684ms [6/6 passed], `e2e` 67660ms [`SHOW-CANVAS-01` + `SETTINGS-TASKS-01` 2/2 passed]).
  - Independent Read-Only QA & Visual Verifier (thread `453da251-ca17-4127-8782-2d0f83811a04`): **APPROVE** across all specs `S1`–`S4`, both `process-logs.txt` (`consoleErrors=0, pageErrors=0`), and all 18 inspected live Desktop CDP screenshots in `test-results/e2e/2026-12-05T14-21-08-545Z/` (`SHOW-CANVAS-01` `01`–`05` + `SETTINGS-TASKS-01` `02e`/`02f`/`02g`/`02i`/`02j`/`02k`/`02m`/`02n`/`02o`).
  - Final Risk: `Risk: item 3 (adds show_list_versions & show_get_version Tauri commands in main.rs, adds data-escape-layer="nested" handling in useGlobalShortcuts.ts, and extends shared ModGalleryCards, ModPreviewMini, TemplateMarketplaceCards, and TemplateMarketplaceSection)`.
