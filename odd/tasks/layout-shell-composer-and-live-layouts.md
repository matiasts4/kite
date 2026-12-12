# Layout Shell Composer & Live-Workspace Gallery Layouts (v3)

Objective: Rebuild Kite Code's Workspace Layout architecture and entire Gallery lineup around a foundational invariant — every Layout is a whole-window composition that keeps the live active workspace (`ChatView` thread or `CodeWorkspace` terminal) permanently visible and interactive in place. Introduce a declarative, strictly sandboxed `shellComposition` engine (`topBand`, `bottomBand`, `workspaceCompanion`, resizable split framing, click-to-focus in-place) across TS and Rust `kite-templates`, replace all 9 legacy v2 layouts with 7 genuinely distinct live-workspace layouts (`board`, `mission`, `threads`, `zen`, `workbench`, `review`, `plans`), retire redundant shell-toggle permutations (`code-cockpit`, `swarm-deck`), regenerate studio-grade real WebP previews, and verify cleanly at `1366x840` and `960x680`.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `node scripts/templates/build-template-catalog.mjs --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large --rebuild-rust --spec settings-tasks --spec ui-layout`.
Agent Impact: none — desktop layout shell composer, gallery layout packs, and preview pipeline only; no changes to agent MCP tools, `agent_mind/` prompt compilation, autonomy/tool policies, routines, ESTOP, or core agent skills.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`), preserves Option 1 strict sandbox (pure declarative JSON + native React band/companion components, zero arbitrary JS/shell eval), keeps `default` 100% pixel-identical, and keeps zero global layout-switch hotkeys.

## Specs

- **S1 — Declarative `shellComposition` Schema & 10-Axis Structural Quality Gate (TS + Rust `kite-templates`)**:
  - Verbatim:
    > "necesito que revises todos los layoutsde la galeria que tengamos, debemos rehacerlos todos, basicamente se entiende mal la logica que deben tener"
    > "si vamos ocn eso"
  - Behavior:
    1. Extend `TemplateLayoutConfig` (TS `surfaceSlotTypes.ts`, `templateTypes.ts`, `templateSchema.ts`, `templateSanitizer.ts`, `templateOptionValidation.ts`, `surfaceSlotRegistry.ts`, `src/lib/ipc/templateCatalog.ts`) and Rust `src-tauri/crates/kite-templates/src/schema.rs` (backward-compatible `schemaVersion: 2`, `#[serde(deny_unknown_fields)]`) with optional `shellComposition`:
       - `topBand`: `'none' | 'agent-board' | 'mission-header' | 'zen-bar' | 'plans-strip' | 'threads-header'`
       - `topBandHeightPx`: clamped integer `36..420`
       - `bottomBand`: `'none' | 'mission-array' | 'zen-dots' | 'ide-status-strip'`
       - `bottomBandHeightPx`: clamped integer `26..320`
       - `workspaceCompanion`: `'none' | 'code-editor-top' | 'review-diff-left' | 'spec-preview-right'`
       - `companionRatioPct`: clamped integer `28..65`
       - `frameWorkspace`: optional boolean framing the live workspace with a subtle context rail (`workspace / thread`).
    2. Allow per-layout functional `options` (`TemplateLayoutPatch`) to patch `shellComposition` fields cleanly, and extend `TemplateWireframeDescriptor` + `TemplateWireframePreview.tsx` + `GalleryLayoutPreviewStage.tsx` so wireframes and capability badges accurately depict composed bands and companions.
    3. Extend `scripts/templates/layout-quality-checks.mjs` and `docs/layouts-and-mods-quality-bar.md` from 7 axes to a **10-axis structural signature** (adding `topBand`, `bottomBand`, `workspaceCompanion`) and enforce that no shipped Layout relies on a workspace-hiding `stagePreset` takeover.
    4. Extend `src/lib/templates/legacyPacks.ts` to detect and offer 1-click migration/cleanup for all retired v1 and v2 layout packs (`atelier-editorial`, `obsidian-grid`, `prism-liquid`, `agent-kanban`, `mission-control`, `threads-inbox`, `focus-studio`, `ide-workbench`, `review-studio`, `plans-workspace`, `code-cockpit`, `swarm-deck`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `npx vitest run src/lib/templates/ src/lib/ipc/templateCatalog.test.ts`, `node --test scripts/quality/quality.test.mjs`.

- **S2 — Always-Live `LayoutShellComposer` Engine & In-Place Workspace Framing (`src/components/layout-composer/`, `src/App.tsx`)**:
  - Verbatim:
    > "debemos rehacerlos todos, basicamente se entiende mal la logica que deben tener"
    > "si vamos ocn eso"
  - Behavior:
    1. Build `LayoutShellComposer` wrapping `<AppMainStage />` inside `.workspace-shell` with a stable React mount (CSS `display: contents` passthrough when `shellComposition` is absent/inactive or when full-stage overlays like `MarketplaceView`/`RoutinesView`/`CampaignsView`/`RemoteNodeWorkspaceView` are open) so live `ChatView` streams and `CodeWorkspace` terminals **never unmount or lose state** when switching, previewing, or reverting layouts.
    2. Support resizable vertical (`ns-resize`) top/bottom bands (when band height >= `140px` top / `>= 120px` bottom) and resizable vertical/horizontal (`ns-resize` / `ew-resize`) workspace companions persisted per `layoutId` (double-click resets to layout seed).
    3. Clicking any thread/agent card, tactical tile, status dot, inbox row, or plan card switches the active thread **in place** (`onSelectThread`) without closing or leaving the active layout.
    4. Zero duplicate panels and zero visual drift on `default`; `TitleBar.tsx` `.mode-toggle--stadium` stays 100% untouched.
  - Checks: Vitest suites for `LayoutShellComposer`, `templateRuntime`, and `AppMainStage`; `npm run verify:design`.

- **S3 — Live Band Components (`AgentBoardBand`, `MissionHeaderBand`, `MissionArrayBand`, `ZenBarBand`, `ZenDotsBand`, `ThreadsHeaderBand`, `PlansStripBand`)**:
  - Verbatim:
    > "si vamos ocn eso"
  - Behavior:
    1. **`AgentBoardBand`** (`topBand: 'agent-board'`): 4-column (or 3-column via layout option) live Kanban strip (`Needs you | Working | Done | Idle`) above the live workspace, with workspace filter chips, live counts, inline Approve/Deny on pending approvals, active-card ring, and click-to-focus in place.
    2. **`MissionHeaderBand` + `MissionArrayBand`** (`topBand: 'mission-header'`, `bottomBand: 'mission-array'`): Top tactical bar with live monospace `T+ HH:MM:SS` session clock, `ACTIVE / NEEDS YOU / COMPLETE` counts, and lowest-quota headroom indicator; bottom distributed array of compact tactical cards for all other threads/subagents with status pulse (honoring `prefers-reduced-motion`) and click-to-promote into the live feed above.
    3. **`ZenBarBand` + `ZenDotsBand`** (`topBand: 'zen-bar'`, `bottomBand: 'zen-dots'`): Thin top bar (`42px`) showing `workspace / thread`, active agent status, clickable `"N needs you"` jump pill, and `‹ ›` prev/next buttons ordered by triage priority (`Needs you -> Done -> Working -> Idle`); bottom `40px` horizontal dot strip representing every thread/agent (active ring, pulsing blocked dots, hover label, click-to-focus).
    4. **`ThreadsHeaderBand`** (`topBand: 'threads-header'`) + upgraded `triage-inbox` sidebar: Calm `40px` breadcrumb header (`workspace / thread`, status badge, 1-click toggles for Terminal bottom drawer, Files, and Diffs review panel) paired with `ThreadRoster` `triage-inbox` featuring Pinned top strip, foldable `Working / Snoozed / Settled` shelves, and 5-second inline `Undo` notice after Settle/Snooze.
    5. **`PlansStripBand`** (`topBand: 'plans-strip'`): Compact 3-column live ODD/Tasks strip (`Pending | In Progress | Done`) with search, source filter (`All | Tasks | Specs`), progress bars, and click selection syncing both the linked Thread and the right-hand Spec Markdown companion.
  - Checks: Focused Vitest component tests for every live band, `triageInboxModel.test.ts`, `ThreadRoster.test.tsx`, and `npm run verify:design` (0 errors, 0 hardcoded hex).

- **S4 — Live Workspace Companions (`WorkbenchEditorCompanion`, `IdeStatusBand`, `ReviewDiffCompanion`, `SpecPreviewCompanion`)**:
  - Verbatim:
    > "si vamos ocn eso"
  - Behavior:
    1. **`WorkbenchEditorCompanion` + `IdeStatusBand`** (`workspaceCompanion: 'code-editor-top'`, `bottomBand: 'ide-status-strip'`): Vertical split placing a real interactive read-only Code/Diff viewer directly above the live Thread/Terminal workspace (auto-loading the first modified file or workspace entry, responding to file clicks from `SidebarFilesExplorerBand` via `kite:open-layout-file`, open file tab bar, `Code | Diff` toggle, `"Send to agent"` prompt action, and 1-click collapse) plus a crisp `26px` bottom IDE status strip (`branch`, changed count, active/blocked agents, workspace).
    2. **`ReviewDiffCompanion`** (`workspaceCompanion: 'review-diff-left'`): Horizontal split placing a wide, legible Diff Review pane (compact collapsible changed-files list with reviewed checkmarks + Unified/Split diff viewer + Stage/Unstage + `"Ask agent to review/fix"` injecting directly into the adjacent live composer) side-by-side with the live active Thread/Code workspace on the right. Folds file list into a compact selector at narrow widths (`960x680`).
    3. **`SpecPreviewCompanion`** (`workspaceCompanion: 'spec-preview-right'`): Horizontal split placing the selected ODD spec's real Markdown preview (header, checklist progress, rendered markdown sections, `"Continue in thread"` action, collapsible toggle) alongside the live active workspace.
  - Checks: Focused Vitest tests for all 3 companions + `IdeStatusBand`, `npm run verify:design`.

- **S5 — Rebuilt 7-Layout Curated Catalog, Preview Captures & Offline Sync**:
  - Verbatim:
    > "necesito que revises todos los layoutsde la galeria que tengamos, debemos rehacerlos todos"
    > "si vamos ocn eso"
  - Behavior:
    1. Replace the 9 legacy packs in `template-packs/packs/` with the 7 rebuilt `schemaVersion: 2` packs: **`board`** (*Agent Board*), **`mission`** (*Mission Control*), **`threads`** (*Threads Inbox*), **`zen`** (*Zen Focus*), **`workbench`** (*Code Workbench*), **`review`** (*Review Split*), and **`plans`** (*Plans & Execution*). Remove retired pack folders and stale `.webp` layout previews.
    2. Update `MarketplaceVisualCard.tsx` and `GalleryLayoutPreviewStage.tsx` so `workbench` (and `default`) prefer `'code'` variant toggles cleanly when a `--code.webp` capture exists, and update `GalleryDetailInspector.tsx` / `TemplateWireframePreview.tsx` descriptions for composed layouts.
    3. Update `scripts/templates/capture-gallery-previews.mjs` to capture rich, populated real WebP screenshots for `default`, `default--code`, `board`, `mission`, `threads`, `zen`, `workbench`, `workbench--code`, `review`, and `plans` (preserving all existing Mod Spotlight captures intact).
    4. Rebuild `template-packs/dist/` via `node scripts/templates/build-template-catalog.mjs --strict-previews`, sync `BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON` in `src-tauri/crates/kite-templates/src/catalog.rs`, and verify `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` passes with `0 KB` optional pack manifests in `public/`/`dist/`/`tauri.conf.json`.
  - Checks: `build-template-catalog.mjs --strict-previews`, `verify-template-bundle.mjs --require-dist --check-offline-sync`, visual audit of all regenerated layout `.webp` captures.

- **S6 — Full Tier 3 Quality Gate, E2E Updates & Independent Visual Verification (`1366x840` & `960x680`)**:
  - Behavior:
    1. Update `scripts/e2e/specs/settings-tasks.e2e.mjs` (and unit tests referencing retired layout IDs) to verify the 7 rebuilt layouts, live preview HUD, applied live-workspace layouts (`threads`, `board`, etc. showing the live thread simultaneously with their bands), and clean `default` teardown at both `1366x840` and `960x680`.
    2. Rebuild the native Rust debug binary, pass official Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec settings-tasks --spec ui-layout`, pass `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`), and obtain Independent Read-Only QA & Visual Verifier `APPROVE` confirming zero visual/layout regressions and untouched `TitleBar.tsx` Protected Zone.
  - Checks: Official Tier 3 `verify:gate` `VERDICT: PASS` (`consoleErrors=0`, `pageErrors=0`), sanitizer `[AUDIT CLEAN]`, Independent Visual Verifier `APPROVE`.

## Tasks

- [ ] **T1** (`S1`, Risk: `item 3 (extends shared TS & Rust template manifest schema, layout quality checks, and legacyPacks migration table)`, route: `delegated (Schema & Rust Backend)`): Add `shellComposition` types, strict validation, sanitization, option patches, and Rust `kite-templates` serde/validator parity; extend `layout-quality-checks.mjs` to 10 structural axes + no workspace-hiding layout rule; update `legacyPacks.ts` with all retired v1/v2 layout migrations; pass Cargo `-p kite-templates` and TS schema tests.
- [ ] **T2** (`S2`, `S3`, Risk: `item 3 (introduces LayoutShellComposer around AppMainStage and upgrades ThreadRoster triage-inbox with Pinned + Undo)`, route: `inline + delegated (Live Bands UI)`): Build `LayoutShellComposer` (`display: contents` passthrough on `default`, resizable bands/companions, click-to-focus in place) + all live bands (`AgentBoardBand`, `MissionHeaderBand`, `MissionArrayBand`, `ZenBarBand`, `ZenDotsBand`, `ThreadsHeaderBand`, `PlansStripBand`) + `triage-inbox` Pinned strip & Undo banner, with strict design-token CSS and Vitest coverage.
- [ ] **T3** (`S4`, Risk: `item 3 (adds live file/diff/spec companion panes wired to App.tsx, SidebarFilesExplorerBand, and live composer events)`, route: `inline + delegated (Workspace Companions UI)`): Build `WorkbenchEditorCompanion`, `IdeStatusBand`, `ReviewDiffCompanion`, and `SpecPreviewCompanion`, wire `LayoutShellComposer` into `App.tsx`, route `SidebarFilesExplorerBand` file clicks to `kite:open-layout-file` when `workbench` is active, update `TemplateWireframePreview` / `GalleryLayoutPreviewStage` / `MarketplaceVisualCard`, and pass Vitest + `verify:design`.
- [ ] **T4** (`S5`, Risk: `item 1 & 3 (replaces 9 legacy layout packs with 7 rebuilt packs and updates offline catalog fallback + bundle tests)`, route: `inline`): Author all 7 rebuilt `template-packs/packs/*/template.json` packs (`board`, `mission`, `threads`, `zen`, `workbench`, `review`, `plans`), remove the 9 retired pack folders and stale layout `.webp`s, update `docs/layouts-and-mods-quality-bar.md` and affected Vitest suites, and verify schema/distinction checks.
- [ ] **T5** (`S5`, Risk: `item 5 (compiles desktop debug binary, captures real WebP previews for all 7 rebuilt layouts + default, and syncs Rust offline catalog SHA-256 digests)`, route: `inline + visual audit`): Update `scripts/templates/capture-gallery-previews.mjs`, build debug `kite-code.exe`, capture populated real WebP previews for all rebuilt layouts, visually verify every capture (confirming live workspace is visible and zero panel clutter/duplication), rebuild `template-packs/dist/` with `--strict-previews`, sync `BUNDLED_OFFLINE_TEMPLATE_CATALOG_JSON` in `catalog.rs`, and pass `verify-template-bundle.mjs --require-dist --check-offline-sync`.
- [ ] **T6** (`S6`, Risk: `item 2, 3 & 5 (updates Desktop CDP E2E specs and runs full Tier 3 Quality Gate + Independent Visual Verifier at 1366x840 & 960x680)`, route: `coordinator + independent visual verifier`): Update `scripts/e2e/specs/settings-tasks.e2e.mjs` for the 7 rebuilt layouts, run full Tier 3 `npm run verify:gate -- --tier large --rebuild-rust --spec settings-tasks --spec ui-layout`, run `node .kite/sanitizer/audit-references.mjs --check`, obtain Independent Read-Only QA & Visual Verifier `APPROVE`, and close `T1`–`T6` `[x]`.

## Log

- **L1 (2026-12-12 — Full Layout Audit & Totality Confirmation, sanitized)**:
  > "necesito que revises todos los layoutsde la galeria que tengamos, debemos rehacerlos todos, basicamente se entiende mal la logica que deben tener"
  > "si vamos ocn eso"
  - Root-cause audit verified all 9 shipped v2 layouts failed along two axes: (1) 4 layouts (`agent-kanban`, `mission-control`, `plans-workspace`, `review-studio`) hid the live `ChatView`/`CodeWorkspace` behind full-screen replacement stages, breaking continuous agent interaction and duplicating panels in RightDock/BottomDrawer; (2) 5 layouts (`code-cockpit`, `swarm-deck`, `focus-studio`, `threads-inbox`, `ide-workbench`) relied on shell-toggle permutations of the fixed 5-slot skeleton rather than distinct whole-window compositions.
  - Confirmed totality: rebuild the engine around an always-live `LayoutShellComposer` (`shellComposition` schema + resizable top/bottom live bands & side/top workspace companions + click-to-focus in place) and ship 7 genuinely distinct live-workspace layouts (`board`, `mission`, `threads`, `zen`, `workbench`, `review`, `plans`), retiring `code-cockpit` and `swarm-deck`. Deferred: Slack-style `channels`, playful visual showcase layouts, global `Ctrl+Shift+L` hotkey, and arbitrary JS script evaluation.
