# Malleable First-Party Visual & Layout Template Engine

Objective: Build a strict, data-only visual and layout template engine layered on top of Kite Code's existing `themeCustomizations.ts` and `visual-language.css` so future templates can evolve shapes, radii, density, chrome styling, icon profiles, and region layout without touching core view logic—shipping ONLY the current `default` template in builds and loading at most one active template in memory at runtime.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — Strict Data-Only `KiteTemplateManifest` Schema (`schemaVersion: 1`)**:
  - Verbatim:
    > "la idea sería poder evolucionar componentes, formas y bueno, todo ese tipo de cosas, también íconos."
    > "Por supuesto que tienes que ser bastante seguro. Eh. No lo sé, inclusive puede ser que no permitamos. La creación de ellos, si no es algo que nosotros creamos. ¿A qué me refiero? Que no sean como personalizarlos para el usuario, porque puede significar que vulnera un poco la seguridad de la aplicación, a eso me refiero."
  - Behavior:
    1. Define a versioned, strictly typed, **data-only** `KiteTemplateManifest` contract in TypeScript (`src/lib/templates/templateSchema.ts`) and Rust (`src-tauri/src/template_catalog/schema.rs` or shared manifest validator) with `schemaVersion: 1`.
    2. Allow only safe declarative visual/structural fields:
       - `id`, `name`, `version`, `description`, `author`, `minKiteVersion`
       - `preview`: lightweight metadata (`wireframe` layout descriptor + palette swatch tokens + optional HTTPS preview image URL; never required to be bundled locally)
       - `shapes`: radius tier preset (`'default' | 'sharp' | 'soft' | 'pill-accent'`) with bounded pixel overrides clamped to safe ranges, plus border/elevation profile (`'hairline' | 'crisp' | 'elevated' | 'soft-glass'`)
       - `density`: `'compact' | 'balanced' | 'spacious'` (adjusting spacing and standard/compact control scales within `AGENTS.md` §2 contract bounds)
       - `surfaceStyle`: structural chrome variant (`'islands' | 'flush-ide' | 'editorial-minimal'`) and tab-strip variant (`'pills' | 'underline' | 'segmented'`)
       - `iconProfile`: first-party icon style profile (`'lucide-default' | 'thin-editorial' | 'bold-geometric' | 'rounded'`) controlling `<Icon>` stroke rhythm and registered first-party pack variant via `html[data-icon-pack]`
       - `layout`: declarative region options (`sidebarPosition: 'left' | 'right'`, `dockPosition: 'right' | 'bottom'`, `defaultDockPanels: string[]` validated against `PanelRegistry`) while keeping `TitleBar.tsx` protected mode switcher immutable
       - `themeDefaults`: optional safe subset of `KiteThemeCustomizations` tokens/surface defaults (`themeCustomizations.ts`)
    3. Explicitly reject unsafe payloads during validation: arbitrary CSS strings, `url(...)` / `@import` / `expression(...)`, `javascript:` / `data:text/html` URIs, executable code references, path traversal (`..`), unknown top-level injection keys, or manifests exceeding strict byte caps (`<= 128 KiB`).
  - Checks: Exhaustive schema validation and negative security tests in `src/lib/templates/templateSchema.test.ts` and Rust manifest schema unit tests.

- **S2 — Single Built-In `default` Template, Single-Active-Template Memory Policy & Safe Fallback**:
  - Verbatim:
    > "Por supuesto que por ahora mantendremos esta. Visualización, quiero decir. Este será como nuestra visualización por defecto, lo que se tiene ahora mismo. Por ende, no quiero que se comience a modificar como. Todo. Sino que primero tenemos que crear la arquitectura moldeable."
    > "Tiene que haber como cierta lógica de, si yo quiero tener como cuatro templates en local, puedo hacerlo, pero eso conlleva costos de memoria. Es decir, van a quedar en memoria. Pero si yo, tengo el por defecto, no debería implicar que yo tenga todos los templates descargados obligatoriamente."
  - Behavior:
    1. Ship **only one** built-in template in the application bundle: `DEFAULT_KITE_TEMPLATE` (`id: 'default'`), whose tokens, shapes, density, icon profile, and region layout reproduce Kite's exact current UI with zero visual drift.
    2. Implement a runtime template controller (`src/lib/templates/templateRuntime.ts` + `useAppTemplate.ts` + synchronous boot preseed in `src/main.tsx`) that applies DOM attributes (`html[data-layout-template]`, `html[data-density]`, `html[data-icon-pack]`, `html[data-surface-style]`) and scoped CSS custom properties strictly for the **single currently active template**.
    3. Enforce a **single-active-template memory lifecycle**: when multiple templates are installed on disk (ODD 3), inactive templates remain unhydrated on disk (zero CSS rules, zero loaded asset blobs/object URLs in RAM). Switching templates revokes/releases the previous template's CSS variables and asset object URLs before hydrating the newly selected template.
    4. Persist `activeTemplateId` cleanly alongside theme preferences (`localStorage` + SQLite `app_state` via `session.rs` / `persist.rs`) with automatic instant fallback to `default` (plus non-blocking user notice) if the saved template is missing, uninstalled, or fails validation.
    5. Wire CSS hooks in `src/visual-language.css` and `src/App.tsx` / `AppMainStage.tsx` / `RightDock.tsx` so `data-layout-template`, `data-density`, `data-surface-style`, and `data-icon-pack` actually drive real structural styling without breaking existing 4-tier glass or `TitleBar` geometry.
  - Checks: Unit and hook tests in `src/lib/templates/templateRuntime.test.ts`, `src/components/app/useAppTemplate.test.tsx`, Rust persistence tests in `src-tauri/src/persist_tests.rs`, and `src/visual-language.test.ts`.

- **S3 — First-Party Internal Template Authoring Contract & Dry-Run Preview Support**:
  - Verbatim:
    > "En un futuro ya crearemos varios templates o, como previews, por así decirlo. De todas estas modificaciones implementadas para llegar a escoger uno bastante bueno. O, bueno, tener un stack de opciones."
  - Behavior:
    1. Export a deterministic JSON Schema artifact and concise internal authoring guide (`docs/TEMPLATE_ARCHITECTURE.md`) documenting `KiteTemplateManifest` v1 (structural layouts + optional appearance), `KiteModManifest` v1, `PanelRegistry`, `PanelShell` primitives, and `data-icon-pack` contracts so first-party engineers and repo agents can author, validate, and preview new layouts and mods safely without touching core shell files.
    2. Support an ephemeral, in-memory **preview / dry-run** activation mode (`previewTemplate(manifest)` + `commitTemplate()` / `revertTemplate()`) with automatic rollback to the previous valid layout (`default` or prior installed layout) so future layouts can be tested live safely before committing.
  - Checks: Unit tests verifying `previewTemplate` -> `revertTemplate` cleanly restores previous DOM attributes, CSS tokens, active stage, and memory state with zero leaked vars; `node .kite/sanitizer/audit-references.mjs --check`.

- **S4 — Structural Workspace Layout Tree & Safe `KiteModManifest` Contract (Demoting Micro-Skinning)**:
  - Verbatim:
    > "El problema bueno, es que se llevó por un lado tal vez un poco equivocado. Modificando cosas, la verdad, bastante, bastante pequeñas. Eh, no lo sé, la forma de un botón, por ejemplo. O de varios botones. Cosa irrelevante, o sea, apoya un poco, pero se queda muy atrás aún"
    > "Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así."
  - Behavior:
    1. Extend `KiteTemplateManifest` (`schemaVersion: 1`, backward-compatible) in both TS (`templateTypes.ts` / `templateSchema.ts`) and Rust (`template_catalog/schema.rs`) with first-class **structural layout fields** inside `layout`:
       - `stagePreset`: `'default' | 'command-center' | 'plans-board'` (lets a Layout drive the real main canvas experience instead of only flipping CSS radii).
       - `dockVisibility`: `'visible' | 'collapsed' | 'hidden'` and `sidebarVisibility`: `'visible' | 'collapsed' | 'hidden'`.
       - `proportions`: bounded region sizing (`sidebarWidthPx`: `180..360`, `dockRatioPct`: `22..52`, `bottomDockHeightPx`: `200..420`).
       - `statusBar`: `'hidden' | 'visible'` (mounts the bottom `WorkspaceStatusBar` region when `'visible'` or when any status-bar mod is enabled; stays 100% absent on `default`).
       - `recommendedMods`: optional array of region mod IDs (`string[]`, max 8) that pair naturally with the layout.
       - `regions`: optional declarative layout-tree region descriptor (`direction: 'row' | 'col'`, ordered region `roles` with bounded `weight` percentages) used both for runtime sizing and accurate architectural Gallery wireframes.
    2. Treat cosmetic `shapes` / `themeDefaults` as secondary optional polish (`shapes` remains valid and backward-compatible, never the primary identity of a layout).
    3. Define strict data-only `KiteModManifest` (`schemaVersion: 1`) in TS (`src/lib/mods/modSchema.ts`) and Rust (`src-tauri/src/template_catalog/mod_schema.rs`) supporting:
       - `id`, `name`, `version`, `description`, `author`, `minKiteVersion`, `tags`, `category` (`'telemetry' | 'workflow' | 'navigation' | 'extension'`)
       - `runtimeKind`: `'declarative' | 'sandboxed-sidecar' | 'sandboxed-mcp'` (ZERO arbitrary JS evaluation in the main WebView!)
       - `allowedRegions`: non-empty subset of `('right-dock' | 'sidebar' | 'status-bar')[]`, plus `defaultRegion`
       - `dataSources`: explicit read-only typed state bindings allowlist (`'agents' | 'subagents' | 'threads' | 'quotas' | 'tasks' | 'diffs' | 'workspace' | 'skills'`)
       - `widgets`: bounded declarative widget tree (`metric-row`, `status-pill`, `progress-meter`, `item-list`, `action-bar`, `callout`) referencing only allowlisted read-only data keys and safe allowlisted commands (`panel.open`, `workspace.stage`, `settings.open`, `refresh`)
       - `sandboxRef`: optional reference to an installed `sidecarId` or `mcpApp` for isolated `iframe` mods
       - Same security envelope: `<= 64 KiB`, `additionalProperties: false`, zero CSS/HTML/script injection, zero path traversal.
    4. **No quick-switch layout hotkeys**: DO NOT bind `Ctrl+Shift+L` or add rapid layout-switching shortcut commands. All layout selection, preview, and reset controls live inside `Settings -> Personalización`.
  - Checks: Positive and negative security tests in `src/lib/templates/templateSchema.test.ts`, `src/lib/mods/modSchema.test.ts`, and Rust `template_catalog::schema` + `template_catalog::mod_schema` unit tests.

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (strict manifest sanitization & security allowlist)` + `item 3 (new shared template schema contract)`, route: `delegated (ODD2 Template Engine Worker)`): Implement `src/lib/templates/templateTypes.ts` and `src/lib/templates/templateSchema.ts` (`KiteTemplateManifest` v1, sanitizer, bounds clamping, security rejection rules) and `DEFAULT_KITE_TEMPLATE` matching Kite's exact current baseline, with comprehensive positive/negative unit tests.
- [x] **T2** (`S2`, Risk: `item 1 (app_state activeTemplateId persistence)` + `item 3 (shared visual-language.css, main.tsx boot preseed, App.tsx shell hooks, session.rs/persist.rs)`, route: `delegated + inline seam wiring`): Implement `templateRuntime.ts`, `useAppTemplate.ts`, single-active-template hydration/unload lifecycle, `main.tsx` zero-FOUC boot preseed, SQLite `app_state` persistence with `default` fallback in `session.rs`, and structural CSS hooks in `src/visual-language.css` preserving `default` appearance and protected `TitleBar` geometry.
- [x] **T3** (`S3`, Risk: `none`, route: `delegated (ODD2 Template Engine Worker)`): Add ephemeral `previewTemplate` / `revertTemplate` lifecycle with rollback tests and author clean-room internal contract doc `docs/TEMPLATE_ARCHITECTURE.md`.
- [x] **T4** (`S1`–`S3`, Risk: `item 2 (template manifest trust boundary)` + `item 3 (shared theme/CSS/bootstrap contracts)`, route: `inline + independent reviewer`): Run full Tier 3 verification (`tsc`, `vitest`, `cargo test`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `verify:gate --tier large`) proving zero visual drift on `default`, and close ODD 2.
- [x] **T5** (`S4`, Risk: `item 2 (strict structural layout & data-only mod manifest validation)` + `item 3 (extends shared KiteTemplateManifest TS & Rust contracts)`, route: `delegated (parallel Rust + TS workers)`): Extend `KiteTemplateManifest` with structural layout tree (`stagePreset`, `proportions`, `statusBar`, `recommendedMods`, `regions`, visibility) and implement `KiteModManifest` v1 + strict validators/tests in TS & Rust, updating `docs/TEMPLATE_ARCHITECTURE.md`.

## Log

- **L1 (2026-12-03 — User words, sanitized)**:
  > "Correcto, la idea sería poder evolucionar componentes, formas y bueno, todo ese tipo de cosas, también íconos. Eh y eso. Son muchas cosas realmente, pero, por supuesto que vale la pena. Llegar hasta esa arquitectura. Porque es muy evolucionable, pero claro. Tenemos que armar una buena planificación. No romper lo que se tiene actualmente en la aplicación, con eso me refiero a por ejemplo. Todo lo que hemos estado trabajando. Sino que hacerlo bastante bien. Bueno, teniendo esos procesos en cuenta, me gustaría que pasemos a crear los ODDs respectivos. Por supuesto que por ahora mantendremos esta. Visualización, quiero decir. Este será como nuestra visualización por defecto, lo que se tiene ahora mismo. Por ende, no quiero que se comience a modificar como. Todo. Sino que primero tenemos que crear la arquitectura moldeable. En un futuro ya crearemos varios templates o, como previews, por así decirlo. De todas estas modificaciones implementadas para llegar a escoger uno bastante bueno. O, bueno, tener un stack de opciones. Por supuesto que... hacer esto es costoso, quiero decir, tener muchos templates descargados. Tiene su peso, por ende también tiene que ser bastante modular. Quiero decir. No es como lo óptimo que vengan todos los templates descargados por defecto. Tiene que haber como cierta lógica de, si yo quiero tener como cuatro templates en local, puedo hacerlo, pero eso conlleva costos de memoria. Es decir, van a quedar en memoria. Pero si yo, tengo el por defecto, no debería implicar que yo tenga todos los templates descargados obligatoriamente."
  - Scope decision: ODD 2 of 3 (`malleable-design-template-architecture.md`, depends on ODD 1 `modular-panel-registry-and-shell-primitives.md`, enables ODD 3 `visual-template-marketplace-and-lazy-packs.md`). Planning/spec creation only; implementation has not started yet.
- **L2 (2026-12-03 — Implementation & Tier 3 Verification Closeout)**:
  - Implemented `S1`–`S3`: `src/lib/templates/templateTypes.ts`, `src/lib/templates/templateSchema.ts`, `src/lib/templates/templateRuntime.ts`, `src/components/app/useAppTemplate.ts`, `docs/TEMPLATE_ARCHITECTURE.md`, `src/main.tsx` zero-FOUC `preseedTemplateOnBoot()`, non-default CSS template hooks in `src/visual-language.css`, `App.tsx` root `useAppTemplate` hydration, and `activeTemplateId` bootstrap resolution in `src-tauri/src/session.rs`.
  - Observed verification: `verify:gate --tier large` (`2026-12-03T21-34-12-794Z`) `VERDICT: PASS` (all 9 stages including `tsc`, `design` 0 errors, `sanitizer`, `vitest`, `e2e` 5/5); targeted template Vitest (`templateSchema.test.ts` 11/11, `templateRuntime.test.ts` 6/6, `useAppTemplate.test.tsx` 4/4, `visual-language.test.ts` 5/5) + Rust `session::tests` passed; Independent Read-Only Visual Verifier -> `VERDICT: APPROVE` confirming zero visual drift on `default`.
  - Risk: `item 1 (app_state activeTemplateId persistence)` + `item 2 (strict manifest security allowlist & sanitization)` + `item 3 (shared visual-language.css, main.tsx boot preseed, App.tsx, and session.rs contracts)`.
- **L3 (2026-12-04 — Pivot from Cosmetic Skinning to Structural Layout Tree & Declarative Mods, sanitized)**:
  > "El problema bueno, es que se llevó por un lado tal vez un poco equivocado. Modificando cosas, la verdad, bastante, bastante pequeñas. Eh, no lo sé, la forma de un botón, por ejemplo. O de varios botones. Cosa irrelevante, o sea, apoya un poco, pero se queda muy atrás aún [...] Como base nos basamos en [referencia externa] Y bueno, ellos implementan o tienen en su página web una parte de gallery. Donde tienen una parte de layouts, que sería como la vista. Un marketplace de vistas que ofrecen. Y además tienen otra cosa. Tienen mods. [...] Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así. Bueno, quiero continuar con la, con lo recomendado, entonces quiero que modifiques todos los ODD y que comiences a implementar como tal. Debes terminar todo."
  - Decision: Pivot engine from micro-skinning to real structural Workspace Layouts (`stagePreset`, `proportions`, `regions`, `statusBar`, `recommendedMods`) + strict data-only `KiteModManifest` v1 (declarative + sandboxed `sidecar`/`mcp-app` bridge). Zero quick layout-switcher hotkeys.
- **L4 (2026-12-04 — S4 Verified Closeout)**:
  - Implemented backward-compatible structural `layout` extensions in `src/lib/templates/{templateTypes,templateSchema,templateSanitizer,templateRuntime,surfaceSlotRegistry,surfaceSlotTypes,useSurfaceSlot}.ts`, `src-tauri/src/template_catalog/schema.rs`, and `src-tauri/src/template_catalog/mod_schema.rs`, plus updated `docs/TEMPLATE_ARCHITECTURE.md`.
  - Observed verification: `cargo test --manifest-path src-tauri/Cargo.toml template_catalog` `11/11 passed`; Vitest template/mod schema & runtime suites `51/51 passed`; `tsc --noEmit` PASS; `verify:design` 0 errors; `audit-references.mjs --check` `[AUDIT CLEAN]`; Tier 3 Gate (`2026-12-04T11-58-36-503Z`) `VERDICT: PASS`; Visual Verifier Round 2 `VERDICT: APPROVE`.
  - Risk: `item 2 (strict structural layout & data-only mod manifest validation)` + `item 3 (extends shared KiteTemplateManifest TS & Rust contracts)`.
