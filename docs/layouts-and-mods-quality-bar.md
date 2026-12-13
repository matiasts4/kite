# Layouts & Mods Quality Bar

Every first-party Layout and Mod in Kite Code must deliver a verifiable structural workflow difference, crisp `16:10` preview framing, and clean reversibility back to `default` without bloating the desktop bundle.

## Quick Verification Path

1. Build and validate the catalog, 10-axis structural distance, and schema normalization:
   ```bash
   node scripts/templates/build-template-catalog.mjs
   ```
2. Capture and refresh Layout + Mod Spotlight `.webp` previews:
   ```bash
   node scripts/templates/capture-gallery-previews.mjs
   ```
3. Verify zero optional pack bloat in `public/`, `dist/`, and `tauri.conf.json`, plus offline catalog parity:
   ```bash
   node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync
   ```
4. Run the full quality gate before release:
   ```bash
   npm run verify:gate
   ```

---

## The 5-Dimension Layout Quality Criteria

A Layout pack is eligible for the Kite Code catalog only when it satisfies all five dimensions below. Cosmetic-only theme, color, or font swaps belong to themes, not Layouts.

| Dimension | Requirement | How It Is Verified |
| :--- | :--- | :--- |
| **1. Structural Signature Distance & Always-Live Workspace** | Every Layout pair (and every Layout vs. `default`) must differ on **at least 2 of the 10 canonical structural axes** (or introduce a catalog-unique non-default band/companion/sidebar mode), and every Layout must keep the live active workspace (`ChatView` or `CodeWorkspace`) visible in place (`stagePreset: 'default'`). | `assertDistinctLayoutCatalog()` in `scripts/templates/layout-quality-checks.mjs` (enforced by `build-template-catalog.mjs`) + `layoutQualityBar.test.ts`. |
| **2. Navigation & Chrome Identity** | `shellComposition` (`topBand`, `bottomBand`, `workspaceCompanion`, `frameWorkspace`), `sidebarMode`, `dockVisibility`, and `surfaceStyle.chrome` must serve a distinct developer workflow without duplicating panels across regions. | Manifest audit + `template-packs/packs/*/template.json` schema checks (`surfaceTranslucent`, `surfaceOpacity`, `surfaceBlur`, `surfaceContrast`). |
| **3. Responsive Resilience (`1366x840` & `960x680`)** | Zero horizontal overflow, zero clipped primary actions, and readable live workspace + band proportions at both `1366x840` (desktop) and `960x680` (compact) viewports. | Desktop CDP E2E (`npm run verify:desktop:e2e`) and visual inspection at both viewport sizes. |
| **4. Live Preview & Wireframe Fidelity** | `preview.wireframe` must match `layout.*` properties 1:1, and every Layout + `default` must ship a verified `.webp` preview with a 64-hex `previewImageSha256`. | `build-template-catalog.mjs` (`assertPreviewCoverage`) + `verify-template-bundle.mjs --check-offline-sync`. |
| **5. Clean Teardown & Reversibility** | Activating `default` or uninstalling an active Layout must restore baseline shell attributes, CSS variables, and slot visibility with zero leftover overrides. | `templateRuntime.test.ts` + `templateSanitizer.test.ts` Vitest suites. |

### Canonical 10-Axis Structural Signature

| Axis | Source in `template.json` | Canonical Values |
| :--- | :--- | :--- |
| `stagePreset` | `layout.stagePreset` | `'default'` (required for always-live layouts) |
| `stageArrangement` | `layout.stageArrangement` | `'single'`, `'split-pair'` |
| `sidebarMode` | `layout.sidebarMode` | `'workspace-tree'`, `'files-first'`, `'icon-rail'`, `'triage-inbox'`, `'hidden'` |
| `sidebarPosition` | `layout.sidebarPosition` | `'left'`, `'right'` |
| `sideDockMode` | Derived from `dockPosition`, `dockVisibility`, `sideDockSplit`, `proportions.dockRatioPct` | `'hidden'`, `'single'`, `'wide'` (`>= 36%`), `'split'` (`sideDockSplit: true`) |
| `bottomDrawerVisibility` | `layout.bottomDrawer.visibility` | `'closed'`, `'peek-strip'`, `'open'` |
| `readingMeasure` | `layout.readingMeasure` | `'fluid'`, `'focused'` |
| `topBand` | `layout.shellComposition.topBand` | `'none'`, `'agent-board'`, `'mission-header'`, `'zen-bar'`, `'plans-strip'`, `'threads-header'` |
| `bottomBand` | `layout.shellComposition.bottomBand` | `'none'`, `'mission-array'`, `'zen-dots'`, `'ide-status-strip'` |
| `workspaceCompanion` | `layout.shellComposition.workspaceCompanion` | `'none'`, `'code-editor-left'`, `'code-editor-top'`, `'agent-board-left'`, `'mission-array-right'`, `'zen-rail-left'`, `'review-diff-left'`, `'plans-split'`, `'spec-preview-right'` |

---

## Mod Spotlight Framing Standard (`16:10`)

Mod previews use **region-anchored `16:10` Spotlight captures** so users can immediately read the Mod's actual UI without hunting inside a full-window screenshot.

| Mod Region / Slot | Spotlight Viewport / Crop | Framing Rule |
| :--- | :--- | :--- |
| `right-dock` / `bottom-drawer` | `640x400` (`16:10`) | Anchored strictly to the live dock or drawer bounding box at 640px width with zero sliced chat or sidebar fragments. |
| `sidebar` (`sidebar.top-bar`, `sidebar.mod-dock`, `sidebar.footer-slot`, `*-row.badge`) | `560x350` (`16:10`) | Left-edge contextual crop (`x: 0`, sidebar + 140px dimmed stage seam) vertically centered on the Mod with a focused spotlight scrim and accent ring. |
| `status-bar` | `640x400` (`16:10`) | Bottom-anchored spotlight crop framing the live status-bar pill and its open popover when supported. |
| `composer.toolbar` (`composer` variant) | `640x400` (`16:10`) | Bottom-anchored spotlight crop framing the live composer toolbar and action chips under the dedicated `'composer'` variant key. |
| Full-Context View (`context` variant) | Full window (`16:10`) | Optional contextual capture enabling the `Primer plano | En contexto` toggle inside the Mod detail modal. |

---

## Release & Offline Bundle Checklist

- [ ] Every `template-packs/packs/*/template.json` uses normalized `themeDefaults` (`surfaceTranslucent`, `surfaceOpacity`, `surfaceBlur`, `surfaceContrast`).
- [ ] `node scripts/templates/build-template-catalog.mjs --strict-previews` passes with zero structural distinction or preview coverage errors.
- [ ] `node scripts/quality/verify-template-bundle.mjs --require-dist --check-offline-sync` confirms `0 KB` optional pack assets in `public/`, `dist/`, and `src-tauri/tauri.conf.json`, and 100% SHA-256/URL parity with Rust offline fallback catalogs.
- [ ] `node .kite/sanitizer/audit-references.mjs --check` returns `[AUDIT CLEAN]`.
