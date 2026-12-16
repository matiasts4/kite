# Gallery Mods & Layouts Visual Craft and Studio Previews Redesign

Objective: Elevate the visual craft, hierarchy, and cohesion of all 16 official/catalog Mods (highlighted by KiteVerse and Git Timeline) and all 8 Layouts across Kite Code, eliminate duplicate/stale/leaked preview captures, add first-class `titlebar` preview support for Mini-Mods, and upgrade Marketplace and Quick Preview presentation for consistent Light and Dark mode quality.
Branch: feat/linux-port-and-remote-nodes. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npx tsc --noEmit`, `npx vitest run src/components/mods/ src/components/views/marketplace/MarketplaceView.test.tsx src/components/views/settings/ModGalleryCards.test.tsx src/components/views/settings/ModPreviewMini.test.tsx src/components/views/settings/GalleryQuickPreviewModal.test.tsx src/components/layout-composer/LayoutShellComposer.test.tsx`, `node --test scripts/quality/quality.test.mjs`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run build:vite`.
Agent Impact: none — targets visual craft, Mod and Layout React/CSS surfaces, preview variant schema (`titlebar`), Gallery/Quick Preview presentation, and preview capture tooling without modifying core agent MCP tools (`src-tauri/src/dispatch/mcp.rs`), prompt compilation (`src-tauri/src/agent_mind/`), autonomy/tool policies, routines, ESTOP, or bundled core agent templates/skills.
Does not change protected zones (`src/components/TitleBar.tsx` stadium mode switcher and `layoutId="titlebar-mode-toggle-indicator"`, `public/assets/kite-symbol.*`, `src-tauri/icons/*`).

## Non-Goals

- No modification to `TitleBar.tsx` mode switcher geometry (`32px` track, `26px` item, `9999px` radius), tokens, or motion.
- No addition of optional pack manifests, catalogs, or archives to `public/`, `dist/`, or `src-tauri/tauri.conf.json` (preserves hybrid `.webp`-only preview bundling and `0 KB` optional pack bloat).
- No new functional scope or backend features inside existing Mods beyond visual/layout craft, legibility, and accurate preview representation.
- No arbitrary pixel radii or hardcoded hex/rgb colors outside Kite semantic tokens (`AGENTS.md` §1–§2).

## Visual Direction

- **Product**: Modular developer widgets, mini-mods, and structural workspace layouts inside Kite Code (RightDock, Sidebar, Status Bar, Composer, and TitleBar).
- **Character**: Exact, quiet, tactile — precision engineering instruments with zero neon glows, zero decorative stripes, and zero pill clutter.
- **World**: Matte neutral graphite/paper surfaces separated by `1px` hairlines (`--vl-stroke`), reserving color strictly for semantic status, live data deltas, and live PixelFX characters.
- **Moments**: (1) **KiteVerse** showcasing live PixelFX characters cleanly inside balanced studio zones, and (2) **data-dense surfaces** (Git commit rail + diff deltas, Show charts, Quotas/Context bars, Focus ring, and Layout live companions) carrying restrained semantic color inside quiet chrome.
- **Signature**: Crisp `1px` framed stages, aligned `tabular-nums` monospace telemetry, sentence-case micro-hierarchy, and clean surface cues (`TitleBar`, `Dock`, `Sidebar`, `Composer`) instead of floating decorative overlays.

## Specs

- **S1 — Flagship Mods Visual Redesign (`KiteVerse` & `Git Timeline`)**:
  - Verbatim:
    > "también me gustaría mejorar bastante los que se tienen actualmente, porque los noto bastante estándar o bastante feos. Eh, por ejemplo, en las previews de cada uno podrían mejorarse. Bastante. Por ejemplo, el de Kitiverse. ¿Se ve feísimo? El de Git se nota poco profesional. Y bueno, cada uno se nota poco profesional, de hecho. Cada mod."
    > "Auditar y rediseñar las previews y la presentación visual de los mods actuales (incluyendo Kitiverse, Git y el resto del catálogo) para darles un acabado profesional y coherente, armando primero la especificación ODD."
  - Behavior:
    - **`KiteVerseMod`** (`src/components/mods/apps/KiteVerseMod.tsx`, `kite-verse-mod.css`):
      - Replace the dark wireframe blueprint/ring backdrop and cramped `38px` boxes with a calm matte studio stage where live `PixelCharacterV2Sprite` characters (`48px` crisp pixel art, zero blurry `filter: blur(1px)` pad glow) lead each zone (`Command`, `Lab`, `Review`, `Lounge`).
      - Consolidate the top telemetry row into a compact inline instrument bar so all 4 zones AND the active zone/pod inspector fit cleanly inside a `640×400` (`16:10`) dock viewport with zero bottom clipping.
      - Refine `sidebar` and `status-bar` projections for balanced density and crisp tabular counts.
    - **`GitTimelineMod`** (`src/components/mods/widgets/GitTimelineMod.tsx`, `interactive-mods-v3.css`):
      - Replace top pill soup (`branch` + `↑0 · ↓0` + `5 modified files`) with a unified mono Branch & Sync status bar (`branch`, inline `↑ahead ↓behind`, quiet dirty count).
      - Redesign the **Worktrees & Dirty Changes** card with sentence-case headers, aligned mono file paths, split semantic `+ins` / `-del` deltas (`--success` / `--danger-ink`), and a subtle `Review` action.
      - Elevate the **Commit Timeline** rail with crisp HEAD/merge nodes, subtle branch/tag ref chips, tabular short hashes, muted relative timestamps, and a quiet icon/hover `Analyze` action instead of repeating bright blue `Analyze` labels on every row.
      - Fix sidebar projection truncation so branch header + 2 recent commits fit cleanly without bottom clipping.
  - Checks: `npx vitest run src/components/mods/apps/BombSprintAndKiteVerseMod.test.tsx src/components/mods/widgets/InteractiveModsV3.test.tsx`, `npm run verify:design`.

- **S2 — Cohesive Studio Craft Across All Remaining 14 Mods & Sidebar Legibility**:
  - Verbatim:
    > "Y bueno, cada uno se nota poco profesional, de hecho. Cada mod."
    > "La idea sería mejorar bastante lo que se tiene actualmente. Hacerlo más profesional, mejores acabados, eh, que se vea mejor todo, básicamente."
  - Behavior:
    - Upgrade shared mod CSS (`src/components/mods/widgets/high-utility-mods.css`, `interactive-mods-v3.css`, `titlebar-mod-pills.css`, `focus-timer-mod.css`, `scratchpad-mod.css`, `mods.css`):
      - Remove decorative `.hum-panel` `border-top: 2px` colored stripes.
      - Replace colored pill/tinted-border clutter with calm neutral surface steps and `1px` hairlines; keep semantic color strictly for status dots, progress fills, and primary confirm/danger actions.
      - Convert uppercase wide-tracked micro-labels (`.imv3-subbox__label`, `.imv3-radar-label`) to sentence case.
      - Move inline layout styles in `McpHubMiniMod.tsx` and `ContextRadarMiniMod.tsx` into semantic CSS classes.
    - Fix sidebar narrow-container (`260–300px`) clipping and truncation across `AgentRadarMod.tsx` (preserve coordinator title instead of crushing it under badges), `OddTrackerRegionWidget.tsx` (prevent clipped `Continue` buttons), `LocalPortsWatcherMod.tsx` (prevent 3rd port clipping), and refine visual rhythm across `ApprovalsTriageMod`, `ScriptsRunnerMod`, `PromptDeckMod`, `FocusTimerMod`, `ScratchpadMod`, `McpHubMiniMod`, `ContextRadarMiniMod`, and built-ins (`quotas`, `skills`, `project-roadmap`, `show`).
  - Checks: `npx vitest run src/components/mods/`, `npm run verify:design`.

- **S3 — First-Class `titlebar` Preview Variant & Marketplace / Quick-Preview Presentation Redesign**:
  - Verbatim:
    > "Auditar y rediseñar las previews y la presentación visual de los mods actuales (incluyendo Kitiverse, Git y el resto del catálogo) para darles un acabado profesional y coherente"
    > "Sí, me parece correcto. Creo que avancemos con la opción recomendada."
  - Behavior:
    - **First-class `'titlebar'` preview variant**:
      - Add `'titlebar'` to `ALLOWED_PREVIEW_VARIANTS` in Rust (`src-tauri/crates/kite-templates/src/schema.rs`, `preview_images.rs`), TypeScript (`src/lib/templates/templateTypes.ts`, `src/lib/ipc/galleryPreviews.ts`), and catalog tooling (`scripts/templates/build-template-catalog.mjs`, `scripts/templates/layout-quality-checks.mjs`).
      - Update `resolvePrimaryModPreviewVariant` (`galleryPreviews.ts`) so mods defaulting to `titlebar.pill` (`mcp-hub`, `context-radar`) prioritize `'titlebar'` over `'default'`.
      - Add `'titlebar'` region tab and interactive TitleBar pill+popover stage to `ModPreviewMini.tsx` and `GalleryModPreviewStage.tsx`; remove retired mod IDs (`swarm-mini-tree`, `agent-trail`) and replace `kite-verse`'s 3-circle schematic SVG with a clean studio zone mini-preview.
    - **Marketplace & Settings Gallery Cards (`MarketplaceVisualCard.tsx`, `marketplace-view.css`, `ModGalleryCards.tsx`, `mod-gallery.css`, `mod-preview-mini.css`)**:
      - Remove the occluding floating `✨ Official` badge overlay from inside `.mkt-tile__media`; place status/origin cues cleanly in the card footer or non-overlapping quiet metadata.
      - Give `.mkt-tile__media` (for both Mods and Layouts) a calm **Studio Matte Frame** (subtle inner hairline bezel and balanced neutral stage) that harmonizes dark captures in both Dark Mode and Light Mode without harsh raw-box contrast or bottom status-bar cropping on Layout tiles.
      - Replace repetitive `ModGlyph` (`Sparkles` reused on 3 unrelated mods; `SquareTerminal` on Git) and identical `LayoutTemplate` avatars with crisp, domain-accurate Lucide 1.5-stroke icons per mod and layout.
      - Surface primary placement cue (`TitleBar`, `Dock`, `Sidebar`, `Composer`) clearly in the mod card footer.
    - **Quick Preview Modal (`GalleryQuickPreviewModal.tsx`, `GalleryModPreviewStage.tsx`, `GalleryLayoutPreviewStage.tsx`, `gallery-quick-preview.css`, `gallery-real-preview.css`)**:
      - Convert `.gqp-detail-label` to sentence case; refine frame headers; localize all 6 hardcoded English companion labels in `GalleryLayoutPreviewStage.tsx` (`getStageLabel`) into `settingsCustomizationMessages` (`en`/`es`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `npx vitest run src/components/views/marketplace/MarketplaceView.test.tsx src/components/views/settings/ModGalleryCards.test.tsx src/components/views/settings/ModPreviewMini.test.tsx src/components/views/settings/GalleryQuickPreviewModal.test.tsx`, `npm run verify:design`.

- **S4 — Live Layout Companion Craft Polish (`LayoutShellComposer` & Bands)**:
  - Verbatim:
    > "Tanto bueno, cada layout como cada mod y demás."
  - Behavior:
    - Harmonize `LayoutShellComposer` bands and companions (`src/components/layout-composer/layout-composer.css`, `layout-bands.css`, `layout-bands-focus-plans.css`, `layout-companions.css`, `WorkbenchEditorCompanion.tsx`, `ReviewDiffCompanion.tsx`) with the same quiet neutral instrument language (sentence-case refined headers, consistent hairline borders and spacing, clean code wrapping / horizontal overflow protection so lines never clip mid-token in `review` or `workbench`).
  - Checks: `npx vitest run src/components/layout-composer/LayoutShellComposer.test.tsx`, `npm run verify:design`.

- **S5 — Studio Preview Capture Pipeline, Automated Zero-Duplicate Guardrail & Full Regeneration (16 Mods + 8 Layouts)**:
  - Verbatim:
    > "en las previews de cada uno podrían mejorarse. Bastante. Por ejemplo, el de Kitiverse. ¿Se ve feísimo? El de Git se nota poco profesional."
    > "Tanto bueno, cada layout como cada mod y demás."
  - Behavior:
    - **Automated Duplicate & Variant Coverage Guardrail** (`scripts/templates/layout-quality-checks.mjs`, `scripts/quality/quality.test.mjs`):
      - Under `--strict-previews`, fail catalog builds if any two distinct mods share an identical primary `previewImageSha256`, if any secondary region capture (`sidebar`, `status-bar`, `composer`, `titlebar`) is byte-identical to the mod's primary `right-dock` capture, or if a `titlebar.pill` mod lacks its `'titlebar'` variant.
    - **Capture Pipeline Upgrade** (`scripts/templates/capture-gallery-previews.mjs`, `scripts/templates/capture-gallery-helpers.mjs`):
      - Sync `CATALOG_MOD_IDS` 1:1 with the 11 active catalog mods (`agent-radar`, `approvals-triage`, `context-radar`, `focus-timer`, `git-timeline`, `kite-verse`, `local-ports-watcher`, `mcp-hub`, `prompt-deck`, `scratchpad`, `scripts-runner`) + 5 built-ins (`quotas`, `skills`, `odd-tracker`, `project-roadmap`, `show`), removing all 7 retired IDs.
      - **Zero-Tab-Bar RightDock Captures**: Clip RightDock mod previews cleanly to the active mod panel body (`640×400`, `16:10`), excluding the ~40px RightDock tab bar so 100% of the frame showcases the mod with zero bottom clipping and zero mixed-language tab titles.
      - **Quiet Spotlight Framing**: Replace `applyRegionFocusOverlay`'s neon-blue glow rectangle (`rgba(92, 143, 255, 0.72)` + `22px` glow) with a restrained matte scrim and subtle `1px` hairline ring; add clean **`titlebar`** capture mode framing the live TitleBar pill + open popover for `mcp-hub`, `context-radar`, and pill-capable mods.
      - **Clean Seed Fixtures for Mods & Layouts**:
        - Enforce English locale across every surface before capture; eliminate `Kite E2E` commit leaks from `git-timeline`; seed realistic `ahead: 2`, worktrees, and dirty diffs; seed live MCP server & context economy telemetry for `mcp-hub` and `context-radar`; render live PixelFX characters in `kite-verse`.
        - Enrich Layout captures so `board.webp` shows active `Working` agents, `mission.webp` shows `Active > 0`, `plans.webp` renders a full ODD markdown spec preview, `default--code.webp` shows clean tracked code diffs (not untracked `.agents/` clutter), `review.webp` / `workbench.webp` / `workbench--code.webp` show crisp unclipped `src/quota.ts` lines, and `zen.webp` / `threads.webp` / `board.webp` / `mission.webp` show a balanced 2-turn conversation with zero empty voids.
    - **Regenerate & Sync Catalog**:
      - Regenerate all 16 mods' and 8 layouts' `.webp` files, run `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, sync built-in mod & `default` layout SHA-256 digests (`modRegistry.ts`, `templateTypes.ts`), and pass `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`.
  - Checks: `node --test scripts/quality/quality.test.mjs`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, visual audit of all regenerated `.webp` assets.

- **S6 — Tier 3 Quality Gate, Live Desktop Visual Verification & Independent Sentinel Audit**:
  - Behavior:
    - Run `simplify-code` pre-review pass on touched files.
    - Pass all Rust, TypeScript, Vitest, IPC, Design, Offline-Sync, Cleanroom (`[AUDIT CLEAN]`), and Vite build checks.
    - Verify live Desktop WebView2 captures at `1366×840` and `960×680` in both **Dark Mode** and **Light Mode** across Marketplace (Mods + Layouts), Quick Preview modal (including `titlebar` variant, `KiteVerse`, `Git Timeline`), and live mod dock/sidebar views with `0` console/page errors and `0` horizontal overflow.
    - Obtain `APPROVE` from an independent read-only Sentinel Verifier confirming untouched `TitleBar.tsx` Protected Zone.
  - Checks: All commands in Test runner + live WebView2 visual captures + Sentinel Verifier `APPROVE`.

## Tasks

- [x] **T1** (`S3, S5`, Risk: `item 3 (shared ALLOWED_PREVIEW_VARIANTS schema across Rust kite-templates, TS templateTypes, and catalog tooling)`, route: `subagent:backend`): Add `'titlebar'` preview variant across `src-tauri/crates/kite-templates/src/{schema,preview_images}.rs`, `src/lib/templates/templateTypes.ts`, `src/lib/ipc/galleryPreviews.ts`, `scripts/templates/build-template-catalog.mjs`, and `scripts/templates/layout-quality-checks.mjs`; add automated zero-duplicate primary/secondary preview guardrails under `--strict-previews` with RED->GREEN Cargo (`cargo test -p kite-templates`) and Node (`node --test scripts/quality/quality.test.mjs`) tests.
- [x] **T2** (`S1`, Risk: `none`, route: `subagent:frontend`): Redesign flagship `KiteVerseMod` (`KiteVerseMod.tsx`, `kite-verse-mod.css`) with a PixelFX-hero studio stage fitting cleanly in `640×400` and `GitTimelineMod` (`GitTimelineMod.tsx`, `git-timeline-mod.css`) with a unified branch/sync bar, worktrees/dirty semantic deltas, sculpted commit rail, and non-clipping sidebar card; verify with `BombSprintAndKiteVerseMod.test.tsx`, `InteractiveModsV3.test.tsx`, and `npm run verify:design`.
- [x] **T3** (`S2`, Risk: `item 3 (shared mod CSS primitives across 16 mods)`, route: `subagent:frontend`): Elevate shared mod stylesheets (`high-utility-mods.css`, `interactive-mods-v3.css`, `titlebar-mod-pills.css`, `focus-timer-mod.css`, `scratchpad-mod.css`) and polish remaining catalog & built-in mods (`AgentRadarMod`, `ApprovalsTriageMod`, `ScriptsRunnerMod`, `LocalPortsWatcherMod`, `PromptDeckMod`, `McpHubMiniMod`, `ContextRadarMiniMod`, `OddTrackerRegionWidget`, `ProjectRoadmapRegionWidget`), fixing sidebar truncation/clipping and removing decorative top stripes, pill soup, inline styles, and uppercase micro-labels; verify with `npx vitest run src/components/mods/` and `npm run verify:design`.
- [x] **T4** (`S3, S4`, Risk: `item 3 (Marketplace tiles, Quick Preview modal, and LayoutShellComposer shared visual surfaces)`, route: `subagent:frontend`): Redesign Marketplace and Quick Preview presentation (`MarketplaceVisualCard.tsx`, `marketplace-view.css`, `ModGalleryCards.tsx`, `mod-gallery.css`, `ModPreviewMini.tsx`, `mod-preview-mini.css`, `GalleryModPreviewStage.tsx`, `GalleryLayoutPreviewStage.tsx`, `GalleryQuickPreviewModal.tsx`, `gallery-quick-preview.css`, `gallery-real-preview.css`) removing occluding `Official` overlays, adding a Light/Dark studio matte bezel, wiring distinct per-mod/per-layout icons and the `'titlebar'` variant stage, localizing `getStageLabel`, and polishing `LayoutShellComposer` companions/bands (`WorkbenchEditorCompanion.tsx`, `ReviewDiffCompanion.tsx`, `layout-*.css`) to eliminate code clipping; verify with targeted Vitest suites and `npm run verify:design`.
- [x] **T5** (`S5`, Risk: `item 5 (gallery preview capture pipeline and seed fixtures)`, route: `subagent:hunter`): Upgrade `scripts/templates/capture-gallery-previews.mjs` and `scripts/templates/capture-gallery-helpers.mjs` to cover all 16 active mods + 8 layouts (retiring 7 removed IDs), capture zero-tab-bar RightDock bodies (`640×400`), replace neon-blue spotlight boxes with calm hairline framing, add `'titlebar'` pill+popover captures, enforce English locale & zero `Kite E2E` leaks, and enrich Layout seed states (active `Working`/`Active` agents, real ODD spec preview, unclipped `src/quota.ts`, clean tracked diffs, balanced 2-turn threads).
- [x] **T6** (`S5`, Risk: `item 5 (desktop debug build, full WebP regeneration, and offline catalog SHA-256 sync)`, route: `local`): Build debug `kite-code` binary, regenerate all 16 Mod and 8 Layout `.webp` previews, visually verify regenerated captures (zero duplicates, zero clipping, zero ES/EN mixing, crisp KiteVerse PixelFX & Git Timeline & Layouts), run `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, sync built-in SHA-256 digests in `modRegistry.ts` and `templateTypes.ts`, and verify `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` passes.
- [x] **T7** (`S6`, Risk: `item 3 & 6 (Tier 3 quality gate, live Dark/Light WebView2 visual checks, and independent Sentinel audit)`, route: `coordinator + sentinel`): Run `simplify-code` pre-review pass, execute full batched verification (`cargo test -p kite-templates`, `cargo check --bins`, `npx tsc --noEmit`, Vitest suites, `quality.test.mjs`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `npm run build:vite`), inspect live WebView2 captures (`1366×840` & `960×680`, Dark + Light), obtain Independent Sentinel Verifier `APPROVE`, and run compound `reflect` + `correct` closeout.

## Log

- **L1 (2026-12-16 — Originating Voice Request & Initial Audit)**:
  > "también me gustaría mejorar bastante los que se tienen actualmente, porque los noto bastante estándar o bastante feos. Eh, por ejemplo, en las previews de cada uno podrían mejorarse. Bastante. Por ejemplo, el de Kitiverse. ¿Se ve feísimo? El de Git se nota poco profesional. Y bueno, cada uno se nota poco profesional, de hecho. Cada mod."
  > "Auditar y rediseñar las previews y la presentación visual de los mods actuales (incluyendo Kitiverse, Git y el resto del catálogo) para darles un acabado profesional y coherente, armando primero la especificación ODD."
  - Audited all 16 active mods (`5` built-in + `11` catalog) and ~60 `.webp` previews: identified byte-for-byte duplicates (`context-radar == quotas`, `mcp-hub == skills`/`show`, `git-timeline--status-bar == git-timeline`, `scripts-runner--status-bar == scripts-runner`), stale captures (`kite-verse` old robots, `git-timeline` missing worktrees/dirty + `Kite E2E` leak, `agent-radar` old Swarm Mini Tree), 7 retired IDs + 3 missing active IDs in `capture-gallery-previews.mjs`, missing `titlebar` preview variant, 40px RightDock tab-bar waste + bottom clipping, neon-blue glow spotlight boxes, occluding `✨ Official` tile badge, and live mod craft issues across `KiteVerseMod`, `GitTimelineMod`, and shared `.hum-panel` / `.imv3-*` styles.
- **L2 (2026-12-16 — Direction Approval, Layout Expansion & ODD Authoring)**:
  > "Sí, me parece correcto. Creo que avancemos con la opción recomendada. La idea sería mejorar bastante lo que se tiene actualmente. Hacerlo más profesional, mejores acabados, eh, que se vea mejor todo, básicamente. Tanto bueno, cada layout como cada mod y demás."
  - Audited all 8 Layouts (`default`, `board`, `mission`, `plans`, `review`, `threads`, `workbench`, `zen`) and `GalleryLayoutPreviewStage` / `LayoutShellComposer`: identified sparse/empty companion states (`board` `Working: 0`, `mission` `Active: 0`, `plans` placeholder spec), right-edge code clipping in `review`/`workbench`, dark-on-light contrast without studio framing, bottom crop on `.mkt-tile__img`, hardcoded English companion labels in `getStageLabel`, and untracked `.agents/` noise in `default--code.webp`.
  - Authored Tier 3 ODD (`S1`–`S6`, `T1`–`T7`) preserving all protected zones (`TitleBar.tsx` mode switcher, `0 KB` optional pack bloat).
- **L3 (2026-12-16 — Full Execution, Preview Regeneration, `simplify-code` & Sentinel `APPROVE`)**:
  - Completed `T1`–`T7`: added first-class `'titlebar'` preview variant + `--strict-previews` zero-duplicate guardrails; redesigned `KiteVerseMod` (48px PixelFX studio stage fitting `640×400`), `GitTimelineMod` (dedicated `git-timeline-mod.css`, unified branch/sync strip, semantic `+ins/-del`, sculpted commit rail), shared mod surfaces (zero `.hum-panel` top stripes, `.kite-sidebar-mod-strip` `flex: 0 0 auto` anti-crush fix, `modLocalization` widget & Quick Preview EN/ES parity), Marketplace/Quick Preview studio matte framing (removed occluding `Official` overlay, distinct Lucide icons, localized `getStageLabel`), `PlansStripBand` live `oddSpecs` fallback, and `LayoutShellComposer` soft-wrap fixes.
  - Regenerated and visually audited all **10 Layout `.webp` + 70 Mod `.webp` previews** (`build-template-catalog.mjs --sync-rust --strict-previews`: 7 layout packs + 11 catalog mods + 5 built-ins, `0` duplicates, SHA-256 digests synced across `modRegistry.ts` & `templateTypes.ts`).
  - `simplify-code` pass fixed 3 real bugs (`defaultSlots` forwarding on cards/Quick Preview, `prompt-deck` `'composer'` initial region + `KITE_MOD_JSON_SCHEMA` variants, KiteVerse Quick Preview localized zones) plus `SAFE`/`CAREFUL` cleanups; deferred 2 `RISKY` Altitude proposals (`ModIconName` Rust/TS manifest icon unification and `ModRegion` slot-first schema unification).
  - Verification observed after final edits: `cargo test -p kite-templates` (39/39 PASS), `cargo check --bins` (PASS), `npx tsc --noEmit` (PASS), Vitest across mods/marketplace/settings/layout-composer (168/168 PASS; post-fix Quick Preview + Marketplace 20/20 PASS), `node --test scripts/quality/quality.test.mjs` (44/44 PASS), `verify:ipc` (PASS), `verify:design` (133 files, 0 errors, 0 warnings), `audit-references.mjs --check` (`[AUDIT CLEAN]`), `npm run build:vite` + `verify-template-bundle.mjs --require-dist --check-offline-sync` (PASS, 0 KB optional pack bloat), live WebView2 Dark/Light captures (`1366×840` & `960×680`, 0 console/page errors, 0 horizontal overflow), and Independent Sentinel Verifier Round 2 **`APPROVE`** (Protected Zones verified untouched).
