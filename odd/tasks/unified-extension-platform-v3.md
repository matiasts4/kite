# Unified Layouts, Mods & Plugins Technical Foundation (v3)

Objective: Restructure Kite Code's Layouts, Mods, and Plugins foundation into a unified, composable extension platform (`schemaVersion: 3`, backwards-compatible with `1 | 2`) with a declarative recursive Surface Tree engine mounting Kite's real first-class views (`FilesView`, `DiffsView`, `ShowPanel`, `BrowserView`, `SidecarPanelView`, `McpAppFrame`, `RegionModHost`), first-class Mod/Plugin Overlays (`popup` | `dialog`), declarative Command Palette contributions, a typed Cross-Extension Shared State Bus, Plugin UI contributions + manifest capability audit & secret redaction, a flattened Studio Instrument UI Kit, and a 1-command extension scaffold CLI — proven live by migrating `workbench` and `review` layouts to real Kite surfaces.
Branch: feat/linux-port-and-remote-nodes.
Status: completed (Phase 1 of 4 — unlocks `flagship-layouts-rebuild-v3.md`, `flagship-mods-dev-instruments.md`, and `flagship-mods-studio-and-core-upgrades.md`).
Module: layouts-mods-plugins-platform.
Scope Tier: Tier 3 (structural shell composition, shared Rust/TS schemas, new IPC audit command, overlay host, plugin manifest bridge).
Risk: item 2 (plugin manifest audit & secret redaction, strict Option 1 sandbox with zero arbitrary JS eval), item 3 (shared v3 schemas across Rust `kite-templates`, `plugin_runtime`, TS validators, catalog builder, and `ModOverlayHost`/`SurfaceTreeRenderer` contracts), item 6 (Tier 3 quality gate, live Desktop verification, and Sentinel audit).
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::manifest::`, `npx tsc --noEmit`, `npx vitest run src/lib/templates/ src/lib/extensions/ src/lib/mods/ src/lib/surfaces/ src/components/layout-composer/LayoutShellComposer.test.tsx src/components/layout-composer/SurfaceTreeRenderer.test.tsx src/components/mods/ModOverlayHost.test.tsx src/components/mods/kit/InstrumentPrimitives.test.tsx src/components/modals/CommandPaletteModal.test.tsx`, `node --test scripts/quality/quality.test.mjs scripts/templates/scaffold-extension.test.mjs`, `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews`, `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run build:vite`.
Agent Impact: none — targets layout surface-tree runtime, mod/plugin overlay & shared-state bus, plugin manifest UI contributions & capability audit IPC, Studio Instrument UI primitives, and extension scaffolding without altering core agent MCP tools (`src-tauri/src/dispatch/mcp.rs`), prompt compilation (`src-tauri/src/agent_mind/`), autonomy/tool policies, routines, ESTOP, or bundled core agent templates/skills.
Protected Zones: Does NOT modify `src/components/TitleBar.tsx` mode switcher geometry (`32px` track, `26px` item, `9999px` radius) or `layoutId="titlebar-mode-toggle-indicator"`, `public/assets/kite-symbol.*`, or `src-tauri/icons/*`.

## Non-Goals

- No arbitrary untrusted JavaScript or shell eval in WebView — retains Kite's Option 1 strict sandbox (declarative JSON manifests + React/Rust registered surfaces + sandboxed `SidecarPanelView` / `McpAppFrame` + allowlisted intents).
- No optional pack bloat in `public/`, `dist/`, or `src-tauri/tauri.conf.json`.
- Full rebuild of all 6 flagship layouts and 9 flagship developer instrument mods is intentionally tracked in Phases 2–4 (`flagship-layouts-rebuild-v3.md`, `flagship-mods-dev-instruments.md`, `flagship-mods-studio-and-core-upgrades.md`) on top of this Phase 1 foundation.

## Specs

- **S1 — Declarative Composable Surface Tree (`schemaVersion: 3`, Rust + TS + Runtime)**:
  - Verbatim:
    > "La idea es que hagamos una reestructuración. Sobre las cosas que realmente tenemos que llegar a modificar. Para luego pasar a crear, componentes, o bueno, no necesariamente componentes sino que estructuras bastante buenas."
    > "Y mejorar nuestra base técnica que tenemos ahora. Tanto para mods, plugins, layouts. Todo ese tipo de cosas. Eh, comenzamos con eso."
  - Behavior:
    - Extend `kite-templates` Rust (`src-tauri/crates/kite-templates/src/schema.rs`) and TypeScript (`src/lib/templates/surfaceTreeTypes.ts`, `templateTypes.ts`, `templateSchema.ts`, `templateSanitizer.ts`) to accept `schemaVersion: 1 | 2 | 3` and optional `layout.surfaceTree`.
    - `LayoutSurfaceTreeNode` supports 4 composable node kinds:
      - `row` / `column`: `id`, `children[]`, optional `size` (`{ px }` or `{ weight }`), `minPx`, `maxPx`, `gapPx`, `paddingPx`, `resizable`, `hidden`, `chrome` (`canvas | chrome | raised`).
      - `stack`: `id`, `activeId`, `stateKey?` (bound to `extensionSharedBus` or layout option ID), `children[]`, `size?`, `minPx?`, `maxPx?`.
      - `surface`: `id`, `surface` (allowlisted target: `workspace | files | diffs | browser | show | agents | tasks | terminal | quotas | skills | odd-tracker | project-roadmap | band:<slug> | mod:<slug> | plugin-sidecar:<slug> | plugin-mcp:<slug>`), optional `size`, `minPx`, `maxPx`, `resizable`, `hidden`, `title`, `props` (flat safe primitives map, max 16 entries), `paneHeader` (`{ visible?: boolean; showContextPct?: boolean; showSubagentCount?: boolean; revealOnHover?: boolean }`).
    - Hard validator invariants (enforced identically in Rust & TypeScript):
      - `maxDepth <= 5`, `maxNodes <= 24`, unique node `id` slugs (`^[a-z0-9][a-z0-9-]{0,48}$`).
      - Exactly **one** `{ kind: "surface", surface: "workspace" }` node per tree (ensuring live `<AppMainStage />` stays always visible and never remounts).
      - Rejects prototype-pollution keys, invalid surface namespaces, or unsafe text/CSS injection.
      - Layouts without `surfaceTree` (`schemaVersion: 1 | 2`) continue working identically via `shellComposition`.
    - `SurfaceRegistry` (`src/lib/surfaces/surfaceRegistry.tsx`) resolves every allowlisted surface ID to Kite's **real** lazy-loaded views (`FilesView`, `DiffsView`, `BrowserView`, `ShowPanel`, `SubagentInspectorView`, `TicketsView`, `QuotasTelemetryPanel`, `SkillsLauncherPanel`, `OddTrackerPanel`, `ProjectRoadmapPanel`, `RegionModHost`, `SidecarPanelView`, `McpAppFrame`, and registered Layout bands).
    - `SurfaceTreeRenderer` (`src/components/layout-composer/SurfaceTreeRenderer.tsx`) renders the recursive tree with drag-resizable gutters persisted in `layoutPreferences`, stack switching synced to `extensionSharedBus`, and stable React key preservation on the `workspace` node.
  - Risk: `item 3 (shared schema contract across Rust kite-templates, TS validators, catalog tooling, and shell layout renderer)`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `npx vitest run src/lib/templates/ src/lib/surfaces/ src/components/layout-composer/`.

- **S2 — Cross-Extension Shared State Bus, Mod Overlay Host (`popup` | `dialog`) & Declarative Palette Commands**:
  - Verbatim:
    > "Y mejorar nuestra base técnica que tenemos ahora. Tanto para mods, plugins, layouts. Todo ese tipo de cosas."
  - Behavior:
    - **Cross-Extension Shared State Bus** (`src/lib/extensions/extensionSharedBus.ts`):
      - Namespace-scoped reactive store (`getShared(key)`, `setShared(key, value, opts?)`, `deleteShared(key)`, `subscribeShared(key, listener)`, `useExtensionSharedState(key, initialValue)`).
      - Enforces safe key format (`^[a-z0-9][a-z0-9._:-]{1,95}$`), rejects `__proto__`/`constructor`/`prototype` at any nesting depth, enforces 64 KB JSON payload budget per key, and supports optional `sessionStorage` hydration.
    - **Mod Schema v3 Extensions** (`mod_schema.rs` + `modTypes.ts` + `modSchema.ts` + `modIntentDispatcher.ts`):
      - Accept `schemaVersion: 1 | 2 | 3`.
      - Optional `overlay`: `{ kind: 'popup' | 'dialog'; widthPx?: number; heightPx?: number; anchor?: 'center' | 'top' | 'right'; closeOnBackdrop?: boolean }` (bounded: `widthPx` 280..1200, `heightPx` 180..900).
      - Optional `paletteCommands` (max 8): `[{ id, title, subtitle?, keywords?, intent }]`.
      - Extend allowlisted parameterized intents with `overlay.open` (`{ modId?, pluginSidecarId?, mcpServerName?, mcpResourceUri?, title?, kind?, widthPx?, heightPx?, anchor? }`), `overlay.close` (`{ overlayId? }`), and `shared.set` (`{ key, value }`).
    - **`ModOverlayHost`** (`src/components/mods/ModOverlayHost.tsx`, mounted inside `src/components/app/AppModals.tsx`):
      - Opens any Mod (`RegionModHost`), Plugin Sidecar (`SidecarPanelView`), or MCP App (`McpAppFrame`) in a clean Studio `popup` or `dialog` overlay with `Esc` and optional backdrop dismiss, ARIA `role="dialog"`, and zero z-index fighting.
    - **`CommandPaletteModal` Integration**:
      - Surfaces declarative `paletteCommands` from enabled Mods AND UI overlay/dock actions from enabled Plugins (with `uiContributions` or `hasWebUi` sidecars) with keyword search.
  - Risk: `item 2 & 3 (cross-extension payload sanitization, allowlisted overlay intents, shared Mod/Plugin schema contracts)`.
  - Checks: `cargo test -p kite-templates`, `npx vitest run src/lib/extensions/ src/lib/mods/ src/components/mods/ModOverlayHost.test.tsx src/components/modals/CommandPaletteModal.test.tsx`.

- **S3 — Plugin Runtime Unified UI Contributions, Capability Audit & Secret Redaction**:
  - Verbatim:
    > "Y mejorar nuestra base técnica que tenemos ahora. Tanto para mods, plugins, layouts. Todo ese tipo de cosas."
  - Behavior:
    - Extend `src-tauri/src/plugin_runtime/types.rs` and `manifest.rs` with optional declarative `uiContributions` on `plugin.json`:
      - `id`, `title`, `kind` (`sidecar-view | mcp-app | overlay`), `target` (sidecar ID / view path / MCP resource URI), `placement` (`right-dock | bottom-drawer | overlay-dialog | overlay-popup | layout-surface`), optional `overlayWidthPx`, `overlayHeightPx`, `paletteKeywords[]` (capped at 16 contributions per plugin, validated strictly with zero arbitrary script injection).
      - Expose `uiContributions` on `PluginRecordDto` (Rust & `src/lib/ipc/pluginRuntime.ts`).
    - Add deterministic **Capability Audit & Secret Redaction** in `src-tauri/src/plugin_runtime/manifest.rs`:
      - `redact_plugin_secret_values(map, secret_keys)`: replaces values for keys matching secret patterns (`api_key`, `token`, `secret`, `password`, `passwd`, `authorization`, `cookie`, `credential`, `private_key`, `bearer`, or declared `secret: true` config fields) with `"[REDACTED]"`.
      - `audit_plugin_manifest_summary(plugin)`: produces structured `PluginAuditSummaryDto` listing touched surfaces (`runsCommands`, `mcpServers`, `sidecars`, `hasHooks`, `networkEndpoints`, `envVarKeys`, `skillCount`, `uiContributionCount`, `riskLevel: "low" | "medium" | "high"`, `findings[]`) with all secret values redacted before serialization.
      - Expose typed Tauri command `plugin_runtime_audit_manifest` in `src-tauri/src/plugin_runtime/commands.rs`, register in `src-tauri/src/main.rs` `generate_handler![]`, and add typed TS wrapper `auditPluginManifest` in `src/lib/ipc/pluginRuntime.ts`.
  - Risk: `item 2 (secret redaction & capability auditing) & item 3 (new Tauri IPC command parity enforced by verify:ipc)`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::manifest::`, `npm run verify:ipc`, `npx tsc --noEmit`.

- **S4 — Studio Instrument UI Kit, Flattened `ShowPanel` Elevation & 1-Command Extension Scaffold CLI**:
  - Verbatim:
    > "La cosa es que aporten realmente. Funcionalidad, un buen diseño y que mejoren. No que empeoremos. Por implementar cosas tan poco trabajadas."
    > "Para luego pasar a crear, componentes, o bueno, no necesariamente componentes sino que estructuras bastante buenas."
  - Behavior:
    - Create `src/components/mods/kit/InstrumentPrimitives.tsx` + `instrument-kit.css`:
      - `InstrumentShell`, `InstrumentHeader`, `InstrumentSection`, `InstrumentTelemetryStrip`, `InstrumentRow` (with hover-revealed micro-actions instead of repeated button blocks), `InstrumentTabs`, `InstrumentEmpty`.
      - Strictly adheres to Kite semantic tokens (`AGENTS.md` §1–§2): max 1–2 luminance elevation steps, `1px` hairline structural dividers, `tabular-nums`, sentence-case micro-hierarchy, full Light & Dark contrast parity, zero arbitrary hex/px radii.
    - Flatten 3-level nested borders in `src/components/mods/show/show-panel.css` and `show-blocks-data.css` so `Show Canvas` uses crisp surface steps instead of boxes-inside-boxes.
    - Add `scripts/templates/scaffold-extension.mjs` (`--kind layout|mod|plugin --id <slug> --name "<Title>" [--out <dir>]`):
      - Emits schema-valid v3 `template.json` (with `surfaceTree`), v3 `mod.json` (with `overlay` + `paletteCommands` + Instrument Kit component stub + Vitest test stub), or `plugin.json` (with `uiContributions` + `configSchema`), cutting new extension boilerplate setup from ~30 minutes to 1 command.
    - Extend `scripts/templates/build-template-catalog.mjs` and `scripts/templates/layout-quality-checks.mjs` to validate `schemaVersion: 3` and extract `surfaceTree` structural signatures alongside legacy v2 axes.
  - Risk: `item 3 (shared Studio Instrument primitives & catalog validation scripts)`.
  - Checks: `npx vitest run src/components/mods/kit/InstrumentPrimitives.test.tsx src/components/mods/show/`, `node --test scripts/templates/scaffold-extension.test.mjs scripts/quality/quality.test.mjs`, `npm run verify:design`.

- **S5 — Live Platform Proof: Migrate `workbench` & `review` to Compose Real `FilesView` & `DiffsView` via `surfaceTree`**:
  - Verbatim:
    > "Para luego pasar a crear, componentes, o bueno, no necesariamente componentes sino que estructuras bastante buenas."
  - Behavior:
    - Upgrade `template-packs/packs/workbench/template.json` to `schemaVersion: 3` declaring `layout.surfaceTree` (`row` with resizable `surface: "files"` mounting Kite's real `FilesView`/`CodeEditorPane` alongside `surface: "workspace"`, plus bottom `band:ide-status-strip`, respecting `editor-position: side | stacked` option live!).
    - Upgrade `template-packs/packs/review/template.json` to `schemaVersion: 3` declaring `layout.surfaceTree` (`row` with resizable `surface: "diffs"` mounting Kite's real syntax-highlighted `DiffsView` alongside `surface: "workspace"`, eliminating the monochrome unhighlighted diff companion!).
    - Sync offline Rust catalog via `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews` and confirm `verify-template-bundle.mjs --require-dist --check-offline-sync` passes with `0 KB` optional pack bloat.
    - Complete Tier 3 verification gate (`simplify-code` pass, Rust/TS/Vitest/IPC/Design/Cleanroom checks, Vite build, and Independent Sentinel Verifier `APPROVE` confirming untouched Protected Zones).
  - Risk: `item 3 & 6 (layout manifest schema migration, offline catalog parity, Tier 3 gate & Sentinel sign-off)`.
  - Checks: All commands listed in Test runner + Sentinel `APPROVE`.

## Tasks

- [x] **T1** (`S1, S2`, Risk: `item 3 (shared v3 manifest schema in Rust kite-templates and TS template validators)`, route: `subagent:backend`): Add `schemaVersion: 3` and declarative recursive `layout.surfaceTree` (`row | column | stack | surface` with `maxDepth <= 5`, `maxNodes <= 24`, exactly one `workspace` surface, allowlisted surface targets) to Rust `src-tauri/crates/kite-templates/src/schema.rs` + Mod v3 `overlay`/`paletteCommands`/`overlay.open|close`/`shared.set` to `mod_schema.rs` + mirrored TS `src/lib/templates/surfaceTreeTypes.ts`, `templateTypes.ts`, `templateSchema.ts`, `templateSanitizer.ts`, with RED->GREEN Cargo (`cargo test -p kite-templates`) and Vitest (`templateSchema.test.ts`) coverage.
- [x] **T2** (`S2`, Risk: `item 2 & 3 (cross-extension shared state bus, overlay intent sanitization, CommandPalette & AppModals integration)`, route: `subagent:frontend`): Implement `src/lib/extensions/extensionSharedBus.ts` (prototype-safe, 64KB cap, React hook), update `src/lib/mods/{modTypes,modSchema,modIntentDispatcher}.ts` for v3 `overlay`/`paletteCommands`/`overlay.open|close`/`shared.set`, build `src/components/mods/ModOverlayHost.tsx` + CSS mounted in `AppModals.tsx`, and wire declarative Mod `paletteCommands` + Plugin UI surfaces into `CommandPaletteModal.tsx`, verified by focused Vitest suites.
- [x] **T3** (`S3`, Risk: `item 2 & 3 (plugin secret redaction, capability audit IPC parity, manifest parsing)`, route: `subagent:backend`): Extend `src-tauri/src/plugin_runtime/{types,manifest,commands,mod}.rs`, `src-tauri/src/main.rs`, and `src/lib/ipc/pluginRuntime.ts` with declarative `uiContributions`, deterministic `redact_plugin_secret_values`, `audit_plugin_manifest_summary`, and `plugin_runtime_audit_manifest` IPC command with Rust unit tests and `verify:ipc` parity.
- [x] **T4** (`S4`, Risk: `item 3 (shared Studio Instrument primitives, ShowPanel CSS elevation, scaffold CLI & catalog checks)`, route: `subagent:frontend`): Build `src/components/mods/kit/InstrumentPrimitives.tsx` + `instrument-kit.css` + tests, flatten 3-level nested borders in `src/components/mods/show/{show-panel,show-blocks-data}.css`, and create `scripts/templates/scaffold-extension.mjs` + `scaffold-extension.test.mjs`.
- [x] **T5** (`S1, S5`, Risk: `item 3 (composable SurfaceRegistry, SurfaceTreeRenderer, LayoutShellComposer integration, and v3 workbench/review manifest migration)`, route: `subagent:frontend` — Wave 2 after T1+T2): Build `src/lib/surfaces/surfaceRegistry.tsx` and `src/components/layout-composer/SurfaceTreeRenderer.tsx` + CSS, integrate into `LayoutShellComposer.tsx` (preserving `workspace` mount stability and v1/v2 fallback), upgrade `template-packs/packs/{workbench,review}/template.json` to `schemaVersion: 3` composing real `files` & `diffs` surfaces, and update `scripts/templates/{build-template-catalog,layout-quality-checks}.mjs` + `scripts/quality/quality.test.mjs`.
- [x] **T6** (`S5`, Risk: `item 3 & 6 (Tier 3 batched verification, simplify-code cleanup, catalog offline sync, and Independent Sentinel Verifier audit)`, route: `coordinator + sentinel`): Run `simplify-code` pre-review pass, sync offline catalogs (`build-template-catalog.mjs --sync-rust --strict-previews`), execute full batched verification (`cargo test -p kite-templates`, `cargo check --bins`, `cargo test --bin kite-code -- --test-threads=1 plugin_runtime::manifest::`, `npx tsc --noEmit`, Vitest suites, `quality.test.mjs`, `scaffold-extension.test.mjs`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `npm run build:vite`, `verify-template-bundle.mjs --require-dist --check-offline-sync`), obtain Independent Sentinel Verifier `APPROVE`, and close with `reflect` + `correct`.

## Log

- **L1 (2026-12-16 — Architecture Proposal Approved & Multi-Phase ODD Program Launched)**:
  > "Okey, correcto. La idea es que hagamos una reestructuración. Sobre las cosas que realmente tenemos que llegar a modificar. Para luego pasar a crear, componentes, o bueno, no necesariamente componentes sino que estructuras bastante buenas. Copiando un poco el formato. Eh, armemos un varias fases con varios ODDs si es que se requiere. La idea es que lleguemos a implementar algo muy grande ahora. Y mejorar nuestra base técnica que tenemos ahora. Tanto para mods, plugins, layouts. Todo ese tipo de cosas. Eh, comenzamos con eso."
  - Created 4-phase clean-room ODD program (`unified-extension-platform-v3.md` active now; `flagship-layouts-rebuild-v3.md`, `flagship-mods-dev-instruments.md`, and `flagship-mods-studio-and-core-upgrades.md` queued as Phases 2–4).
  - Audited `LayoutShellComposer.tsx`, `panelRegistry.tsx`, `RegionModHost.tsx`, `kite-templates/src/{schema,mod_schema}.rs`, `plugin_runtime/{types,manifest,commands}.rs`, `CommandPaletteModal.tsx`, and `AppModals.tsx` to define clean non-overlapping Wave 1 (`T1`, `T2`, `T3`, `T4`) and Wave 2 (`T5`) slices.
- **L2 (2026-12-16 — Phase 1 Completed & Sentinel `APPROVE`)**:
  - Completed `T1`–`T6` end-to-end across Rust (`kite-templates/src/{surface_tree,mod_schema_v3,schema,mod_schema}.rs`, `plugin_runtime/{types,manifest,audit,commands,mod}.rs`), TypeScript (`src/lib/templates/surfaceTreeTypes.ts`, `src/lib/extensions/extensionSharedBus.ts`, `src/lib/mods/{modSchemaV3,modIntentDispatcher}.ts`, `src/lib/surfaces/surfaceRegistry.tsx`, `src/components/layout-composer/SurfaceTreeRenderer.tsx`, `src/components/mods/{ModOverlayHost,kit/InstrumentPrimitives}.tsx`), CLI/catalog tooling (`scripts/templates/{scaffold-extension,build-template-catalog,layout-quality-checks}.mjs`), and live v3 layout proofs (`template-packs/packs/{workbench,review}/template.json`).
  - Extracted cohesive sibling modules (`surface_tree.rs`, `mod_schema_v3.rs`, `plugin_runtime/audit.rs`, `modSchemaV3.ts`) during the `simplify-code` pass so `npm run verify:design` passed with **0 errors** across 93 scanned files.
  - Observed passing verification: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates` (41/41, 0 warnings), `cargo check --manifest-path src-tauri/Cargo.toml --bins` (exit 0), `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::manifest::` (9/9 prior to unrelated sibling-thread test edit in `src-tauri/src/remote/ws_transport_tests.rs:71`), `npx tsc --noEmit` (exit 0), Vitest 21/21 files / 161/161 tests, `node --test scripts/quality/quality.test.mjs scripts/templates/scaffold-extension.test.mjs` (51/51), `npm run verify:ipc` (PASS), `npm run verify:design` (PASS, 0 errors), `node .kite/sanitizer/audit-references.mjs --check` (`[AUDIT CLEAN]`, 315 files), `node scripts/templates/build-template-catalog.mjs --sync-rust --strict-previews` (PASS), `npm run build:vite` (built in 40.95s), `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` (PASS, 0 KB optional pack bloat), and Independent Sentinel Verifier `VERDICT: APPROVE`.
