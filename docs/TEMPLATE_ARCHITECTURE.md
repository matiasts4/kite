# Kite Code — Structural Workspace Layouts & Region Mods Architecture

Kite Code's workspace layout and region mod engine layers strict, **data-only** `KiteTemplateManifest` and `KiteModManifest` (`schemaVersion: 1`) contracts on top of [`themeCustomizations.ts`](../src/lib/themeCustomizations.ts), [`visual-language.css`](../src/visual-language.css), and Kite's composable panel/icon primitives. Production builds ship **only** `DEFAULT_KITE_TEMPLATE` (`id: 'default'`) plus built-in official panels (`quotas`, `skills`) and hydrate **at most one active layout in memory** at runtime.

> **Policy:** All layout selection, preview, reset, and region mod configuration live inside **Settings -> Personalización**. Do **not** register quick layout-switcher hotkeys.

---

## 1. Security Boundary (Closed Data-Only Trust Model)

Layouts and Mods are **declarative configuration data** (or isolated sandboxed `sidecar` / `mcp-app` references for extensions), never executable code or arbitrary stylesheets in the main WebView. Every layout passes [`validateTemplateManifest`](../src/lib/templates/templateSchema.ts) and every mod passes [`validateModManifest`](../src/lib/mods/modSchema.ts).

| Rule | Allowed | Rejected |
| :--- | :--- | :--- |
| **Trust Boundary** | Declarative JSON manifests (`KiteTemplateManifest`, `KiteModManifest`) and validated `sandboxRef` | Executable scripts, dynamic JS/React components, arbitrary CSS blocks |
| **Schema Keys** | Explicit v1 allowlists (`additionalProperties: false`) | Unknown top-level/nested keys, `__proto__`, `constructor`, `prototype` |
| **Payload Size** | Layouts `<= 128 KiB`; Mods `<= 64 KiB` | Oversized manifests or payloads exceeding byte caps |
| **String Values** | Plain labels, valid colors (`#hex`, `rgb()`, `hsl()`), safe identifiers | `url(`, `@import`, `expression(`, `;`, `{`, `}`, `<script`, control chars |
| **URIs & Paths** | `https://` preview URLs (no embedded credentials); clean relative raster/view paths | `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, `http://`, `file:`, `..`, `\` |
| **Bindings & Actions** | Strict `MOD_DATA_KEYS` & `MOD_WIDGET_ACTIONS` allowlists | Unlisted state paths, arbitrary command execution, shell injection |

---

## 2. `KiteTemplateManifest` v1 — Structural Layout Tree

Schema implementation and `KITE_TEMPLATE_JSON_SCHEMA` live in [`src/lib/templates/templateTypes.ts`](../src/lib/templates/templateTypes.ts) and [`src/lib/templates/templateSchema.ts`](../src/lib/templates/templateSchema.ts).

| Field | Type / Values | Purpose |
| :--- | :--- | :--- |
| `schemaVersion` | `1` (literal) | Contract version gate |
| `id` | `^[a-z0-9][a-z0-9-]{0,62}$` | Unique layout identifier (`'default'` reserved for built-in baseline) |
| `name`, `version`, `description`, `author`, `minKiteVersion` | Safe strings + semver | Display metadata and host compatibility |
| `preview` | `wireframe`, `swatches[]`, optional `previewImageUrl` (`https://`), `previewAssetPath` | Lightweight architectural card preview without hydrating full assets |
| `layout` (core) | `sidebarPosition` (`left \| right`), `sidebarVariant` (`full \| compact-rail`), `dockPosition` (`right \| bottom`), `defaultDockPanels[]` | Primary shell region geometry and default panels validated against `PanelRegistry` |
| `layout.stagePreset` | `'default' \| 'command-center' \| 'plans-board'` | Drives the active main-stage workspace mode |
| `layout.sidebarVisibility` / `dockVisibility` | `'visible' \| 'collapsed' \| 'hidden'` | Controls initial collapse/visibility state of shell regions |
| `layout.statusBar` | `'hidden' \| 'visible'` | Mounts the bottom `WorkspaceStatusBar` when `'visible'` (absent on `'default'`) |
| `layout.proportions` | `sidebarWidthPx` (`180..360`), `dockRatioPct` (`22..52`), `bottomDockHeightPx` (`200..420`) | Bounded region sizing emitted as CSS variables |
| `layout.recommendedMods` | `string[]` (max `8` valid non-default slugs) | Suggested Region Mods paired with the layout |
| `layout.regions` | `{ direction: 'row' \| 'col', regions: Array<{ role, weight?, panelIds? }> }` (`1..6`) | Declarative layout tree for runtime sizing and architectural wireframes |
| `slots` | `subagentVisualizer`, `chatComposer`, `quotasVisualizer` | Component presentation variants via [`surfaceSlotRegistry.ts`](../src/lib/templates/surfaceSlotRegistry.ts) |
| `shapes`, `density`, `surfaceStyle`, `tabStyle`, `iconProfile`, `themeDefaults` | Optional secondary polish tokens | Maps onto semantic radius, surface glass, and icon stroke tokens |

---

## 3. `KiteModManifest` v1 — Multi-Region Safe Mods

Implemented in [`src/lib/mods/`](../src/lib/mods/modSchema.ts):

- **`runtimeKind`**: `'declarative' | 'sandboxed-sidecar' | 'sandboxed-mcp'` (zero arbitrary JS in the main WebView).
- **`allowedRegions` & `defaultRegion`**: non-empty subset of `'right-dock' | 'sidebar' | 'status-bar'`.
- **`dataSources`**: explicit read-only bindings allowlist (`agents`, `subagents`, `threads`, `quotas`, `tasks`, `diffs`, `workspace`, `skills`).
- **`widgets`**: `1..12` declarative widgets (`metric-row`, `status-pill`, `progress-meter`, `item-list`, `action-bar`, `callout`) for `'declarative'` mods (`0..12` for sandboxed mods), referencing only allowlisted `dataKey` and `action` tokens.
- **Official Built-In Mods** ([`modRegistry.ts`](../src/lib/mods/modRegistry.ts)): `quotas` (`right-dock`, `status-bar`) and `skills` (`right-dock`, `sidebar`).
- **Runtime Persistence** ([`modRuntime.ts`](../src/lib/mods/modRuntime.ts), [`useRegionMods.ts`](../src/lib/mods/useRegionMods.ts)): lazily persisted under `kite.regionModsState.v1` and broadcast via `kite:region-mods-changed`. Clean boot keeps all mods disabled so Kite's `default` layout stays untouched.

---

## 4. Runtime DOM Hooks & Clean `default` Reset

Implemented in [`templateRuntime.ts`](../src/lib/templates/templateRuntime.ts) and [`surfaceSlotRegistry.ts`](../src/lib/templates/surfaceSlotRegistry.ts) (`resolveEffectiveLayoutStructure()`):

1. **Structural CSS Variables (non-default only)**:
   - `--layout-sidebar-width: <N>px`
   - `--layout-dock-ratio: <N>%`
   - `--layout-bottom-height: <N>px`
2. **Structural Shell Attributes (non-default only)**:
   - `data-shell-statusbar="visible"`
   - `data-shell-stage-preset="command-center|plans-board"`
   - `data-shell-sidebar-visibility="collapsed|hidden"`
   - `data-shell-dock-visibility="collapsed|hidden"`
3. **100% Clean Baseline (`default`)**:
   - Activating `DEFAULT_KITE_TEMPLATE` or reverting an ephemeral preview clears **all** `--layout-*`, `--tpl-*`, `--icon-stroke-width`, and `--vl-radius-*` inline CSS variables and removes all non-default `data-shell-*` attributes.
4. **Protected Zone Invariant**:
   - The `TitleBar` mode switcher (`src/components/TitleBar.tsx`, `.mode-toggle--stadium`) retains its core `32px` track, `26px` item, and `9999px` pill geometry across all layouts.

---

## 5. Out-of-Bundle Packs & Dual SHA-256 Catalog Builder

- **Source Packs** (strictly outside `src/`, `public/`, `dist/`, and `src-tauri/tauri.conf.json`):
  - Structural Layouts (`template-packs/packs/<id>/template.json`): `mission-control`, `plans-workspace`, `threads-inbox`, `focus-studio`.
  - Declarative Region Mods (`template-packs/mods/<id>/mod.json`): `agent-pulse`, `workspace-vitals`, `review-radar`, `focus-hud`.
- **Dual Packager**: `node scripts/templates/build-template-catalog.mjs` emits `template-packs/dist/catalog.json` (+ `packs/*.json`) and `template-packs/dist/mods-catalog.json` (+ `mods/*.json`) with SHA-256 digests and byte lengths.
- **Bundle Exclusion Gate**: `node scripts/quality/verify-template-bundle.mjs` forbids optional `templates/`, `template-packs/`, `mods/`, `mod-packs/`, `template.json`, `catalog.json`, `mod.json`, `mods-catalog.json`, or archives from entering `public/`, `dist/`, or `src-tauri/tauri.conf.json`.

---

## 6. Authoring & Verification Checklist

- [ ] Layout manifests pass `validateTemplateManifest(manifest)` and conform to `KITE_TEMPLATE_JSON_SCHEMA`.
- [ ] Mod manifests pass `validateModManifest(manifest)` and conform to `KITE_MOD_JSON_SCHEMA`.
- [ ] `default` baseline produces zero inline `--layout-*`, `--tpl-*`, or `--vl-radius-*` overrides and zero non-default `data-shell-*` attributes.
- [ ] Run focused verification:
  - `node scripts/templates/build-template-catalog.mjs`
  - `node scripts/quality/verify-template-bundle.mjs`
  - `npx vitest run src/lib/templates/ src/lib/mods/ src/lib/ipc/templateCatalog.test.ts src/lib/ipc/modCatalog.test.ts`
  - `npx tsc --noEmit`
  - `node .kite/sanitizer/audit-references.mjs --check`
