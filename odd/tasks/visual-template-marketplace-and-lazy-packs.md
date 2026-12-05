# On-Demand Visual Template Marketplace & Lazy Local Pack Manager

Objective: Deliver a secure, feed-driven first-party Visual Template Marketplace so optional visual templates are NEVER bundled into Kite release builds—instead displaying remote/wireframe previews on demand, downloading only user-chosen templates to disk with strict integrity and file-type gates, hydrating only the active template into memory, and providing 1-click install, preview, rollback, update, and uninstall inside Settings -> Customizations.
Branch: `feat/agents-platform-v4`. Test runner: `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `npm run build:vite`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` `.mode-toggle--stadium` and `layoutId="titlebar-mode-toggle-indicator"`).

## Specs

- **S1 — First-Party Feed-Driven Template Catalog & Zero-Bundle Build Contract**:
  - Verbatim:
    > "Por ende debe ser, poder ser descargable. Al momento de generar las builds, no deben venir incluidos todos. Sino que deben venir. Por ejemplo, sus links simbólicos o previews, imágenes básicamente. De cómo son. O inclusive no las imágenes, pero claro, tienen como un diseño. Las imágenes pueden venir aparte, en algún link. A lo que me refiero es que no tiene por qué venir todas las plantillas visuales almacenadas por defecto desde el primer momento, sino que eh se puede pensar en algo más. Como un marketplace. Donde se descarguen en lugar de que vengan incluidas obligatoriamente."
  - Behavior:
    1. Build a native Rust catalog module (`src-tauri/src/template_catalog/`) following Kite's existing feed-fetch safety patterns (`src-tauri/src/plugin_runtime/catalog.rs`: HTTP timeouts, max JSON/archive byte caps, local `file://` test feed support for deterministic CI/dev testing, version comparison `installed` / `updateAvailable`).
    2. Restrict catalog sources to **trusted first-party template feeds** (official Kite feed registry by default; no untrusted third-party executable repositories).
    3. Each catalog entry carries lightweight metadata (`id`, `name`, `version`, `description`, `downloadSizeBytes`, `sha256`, `minKiteVersion`, `tags`, `wireframe` procedural preview descriptor, and optional remote `previewImageUrl` fetched lazily only when browsing the Marketplace UI, falling back gracefully to a miniature wireframe/swatch card when offline).
    4. Guarantee **zero optional template packs and zero optional preview images** are bundled into `dist/` or Tauri installer resources; only the built-in `default` template ships inside the binary.
  - Checks: Rust unit tests in `src-tauri/src/template_catalog/` covering feed parsing, size/timeout limits, offline fallback metadata, and version parity.

- **S2 — Secure On-Demand Download, Atomic Disk Storage, Integrity Gate & Clean Uninstall**:
  - Verbatim:
    > "Por supuesto que tienes que ser bastante seguro. Eh. No lo sé, inclusive puede ser que no permitamos. La creación de ellos, si no es algo que nosotros creamos. ¿A qué me refiero? Que no sean como personalizarlos para el usuario, porque puede significar que vulnera un poco la seguridad de la aplicación, a eso me refiero."
    > "Tiene que haber como cierta lógica de, si yo quiero tener como cuatro templates en local, puedo hacerlo, pero eso conlleva costos de memoria. Es decir, van a quedar en memoria. Pero si yo, tengo el por defecto, no debería implicar que yo tenga todos los templates descargados obligatoriamente."
  - Behavior:
    1. Store downloaded templates on disk under `<roaming_app_dir>/templates/<template-id>/` using atomic staging + rename (temp directory cleaned on failure).
    2. Enforce a strict **data-only security gate** before accepting any downloaded pack:
       - Verify SHA-256 checksum against the trusted catalog entry before extraction.
       - Reject zip-slip / path traversal (`..`, absolute paths, symlinks) and enforce max unpacked size cap (`<= 15 MiB` per pack).
       - Allow **only** `template.json` (validated against `KiteTemplateManifest` v1 from ODD 2) plus static raster assets (`.webp`, `.png`, `.jpg`, `.jpeg`) — **explicitly reject** `.js`, `.mjs`, `.cjs`, `.ts`, `.html`, `.htm`, `.svg` (scriptable), `.css`, `.wasm`, `.exe`, `.dll`, `.bat`, `.ps1`, `.sh`.
    3. Register typed Tauri IPC commands in `src-tauri/src/main.rs` and TypeScript client wrappers in `src/lib/ipc/templateCatalog.ts`:
       - `list_template_catalog` (remote feed metadata + installed status, lazy—never auto-fetched on app startup)
       - `list_installed_templates` (local disk metadata + exact `diskSizeBytes` per pack, without hydrating inactive manifests into frontend CSS/DOM)
       - `install_template_pack` (download -> SHA-256 -> security gate -> atomic install)
       - `uninstall_template_pack` (if active, safely reverts to `default` first, then deletes `<roaming_app_dir>/templates/<id>/`)
       - `read_installed_template_manifest` (loads ONLY the requested single active template manifest + validated local asset descriptors on demand)
  - Checks: Rust security/unit tests (SHA-256 mismatch rejection, zip-slip rejection, disallowed `.js`/`.html`/`.css`/`.svg` rejection, oversized pack rejection, uninstall-active fallback to `default`), plus `npm run verify:ipc`.

- **S3 — Marketplace & Local Template Manager UI inside `Settings -> Customizations`**:
  - Verbatim:
    > "En un futuro ya crearemos varios templates o, como previews, por así decirlo. De todas estas modificaciones implementadas para llegar a escoger uno bastante bueno. O, bueno, tener un stack de opciones."
  - Behavior:
    1. Add a **Templates** section inside `CustomizationsTab.tsx` (strictly honoring `AGENTS.md` §1–§2 radii/heights and 4-tier glass tokens) with two clean views:
       - **Installed** (always includes `Default (Built-in)` with `0 B extra`, plus user-downloaded templates showing disk footprint, `Active` badge, `Apply`, `Update` when available, and `Remove`).
       - **Marketplace** (lazy-loaded on click/open only—never polling on startup—rendering lightweight wireframe/swatch previews + lazy remote thumbnails, download size badge, and 1-click `Download` / `Download & Preview`).
    2. Provide a non-blocking **Preview & Confirm / Revert to Default** banner when testing a newly downloaded template, plus a clear disk-and-memory indicator explaining that only the active template is loaded in memory while uninstalled packs stay remote.
    3. Never trigger network calls or spawn background processes when the user stays on `default` and does not open the Marketplace tab.
  - Checks: Component tests in `src/components/views/settings/CustomizationsTab.test.tsx` and dedicated `TemplateMarketplaceSection.test.tsx` verifying lazy fetch-on-open, offline wireframe fallback, install/apply/preview/revert/uninstall states, and zero startup fetch.

- **S4 — Build Exclusion Audit & Full Tier 3 Verification**:
  - Behavior:
    1. Add a deterministic check verifying Vite/release build artifacts contain **zero** optional marketplace layout or mod archives, manifests, or unbundled preview assets (only built-in `default`).
    2. Run full Tier 3 verification across Rust backend, IPC parity, design lint, clean-room sanitizer, TypeScript, Vitest, Cargo workspace tests, and Desktop CDP visual audit (`1366x840` & `960x680`).
  - Checks: `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:ipc`, `npm run verify:design`, `npx tsc --noEmit`, `npx vitest run`, `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `npm run build:vite`, `npm run verify:gate -- --tier large --rebuild-rust`.

- **S5 — Unified In-App Gallery (`Layouts` & `Mods`) with Lazy Mod Catalog, Store & IPC**:
  - Verbatim:
    > "tienen en su página web una parte de gallery. Donde tienen una parte de layouts, que sería como la vista. Un marketplace de vistas que ofrecen. Y además tienen otra cosa. Tienen mods. [...] mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así."
  - Behavior:
    1. Extend `src-tauri/src/template_catalog/` with a dedicated Mod store & feed client (`mod_schema.rs`, `mod_store.rs`, `mod_catalog.rs`, `mod_commands.rs`) reusing the exact same SHA-256 verification, zip-slip protection, trusted feed origin, atomic staging (`<roaming_app_dir>/mods/<mod-id>/`), debug-only local `template-packs/dist/mods-catalog.json` discovery, and strict data-only file-type allowlist (rejects `.js`/`.html`/`.css`/`.svg`).
    2. Register typed Mod IPC commands in `src-tauri/src/main.rs` (`list_mod_catalog`, `list_installed_mods`, `install_mod_pack`, `uninstall_mod_pack`, `read_installed_mod_manifest`) alongside the 7 existing Layout IPC commands (100% backward compatible), with typed frontend wrappers in `src/lib/ipc/modCatalog.ts`.
    3. Upgrade `TemplateMarketplaceSection.tsx` inside `Settings -> Personalización` into the unified **Galería de Layouts y Mods** featuring:
       - Top-level category switcher: **Layouts** (workspace structural views) vs **Mods** (injectable components for `right-dock`, `sidebar`, `status-bar`).
       - Sub-tabs **Instalados** and **Galería** (lazy-fetched on demand; zero startup network requests).
       - Structural architectural wireframe previews (showing actual multi-region layouts: sidebar, main stage/command center/board, right/bottom dock, status bar) instead of cosmetic radius swatches.
       - For Mods: enable/disable toggle, target region selector (among each mod's `allowedRegions`), built-in official mods (`quotas`, `skills`) + installed downloadable mods + Gallery discovery, 1-click install/uninstall, and capability/safety badges (`Declarativo` / `Sandboxed`).
       - Keep **all** layout switching strictly in Settings (ZERO quick layout-switcher hotkeys or shortcut commands).
  - Checks: Rust tests in `src-tauri/src/template_catalog/tests.rs`, `src/lib/ipc/modCatalog.test.ts`, `src/components/views/settings/TemplateMarketplaceSection.test.tsx`, `npm run verify:ipc`, `node scripts/quality/verify-template-bundle.mjs`, and Desktop CDP screenshots of both **Layouts** and **Mods** tabs at `1366x840` and `960x680`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 1 (disk pack storage)` + `item 2 (SHA-256 verification, zip-slip guard, strict file-type allowlist, trusted feed origin)` + `item 4 (atomic install/uninstall lifecycle)`, route: `delegated (ODD3 Rust Catalog Worker)`): Implement `src-tauri/src/template_catalog/` (feed client, SHA-256 verifier, strict data-only archive extractor, disk footprint reporting, atomic uninstall with active-revert safety) and comprehensive Rust security + lifecycle tests.
- [x] **T2** (`S2`, Risk: `item 3 (new Tauri IPC handlers in src-tauri/src/main.rs and src/lib/ipc/templateCatalog.ts)`, route: `inline`): Register all template catalog IPC commands in `src-tauri/src/main.rs`, add typed frontend wrappers in `src/lib/ipc/templateCatalog.ts`, connect to ODD 2 `templateRuntime.ts` single-active-template loader, and verify `npm run verify:ipc`.
- [x] **T3** (`S3`, Risk: `item 3 (CustomizationsTab.tsx layout extension)`, route: `delegated (ODD3 Marketplace UI Worker)`): Build `TemplateMarketplaceSection.tsx` + `TemplateMarketplaceCards.tsx` inside `Settings -> Customizations` (Installed vs Marketplace tabs, lazy fetch-on-open, wireframe + lazy remote preview cards, disk footprint display, download/apply/preview/revert/uninstall flows) with component tests.
- [x] **T4** (`S1`–`S4`, Risk: `item 2 (marketplace security gate)` + `item 3 (main.rs & CustomizationsTab contracts)` + `item 5 (release build bundle exclusion check)`, route: `inline + independent reviewer`): Verify release/Vite build excludes optional template packs (`scripts/quality/verify-template-bundle.mjs`), run full Tier 3 verification (`verify:gate --tier large`, sanitizer, CDP visual verification including `02e`/`02f`/`02g` `Plantillas visuales` screenshots at `1366x840` and `960x680`), and close ODD 3.
- [x] **T5** (`S5`, Risk: `item 1 (disk mod pack storage)` + `item 2 (SHA-256, zip-slip, data-only mod allowlist)` + `item 3 (new mod IPC commands in src-tauri/src/main.rs)`, route: `delegated (Rust Mod Catalog Worker)`): Implement `mod_schema.rs`, `mod_store.rs`, `mod_catalog.rs`, `mod_commands.rs`, register the 5 mod IPC commands in `src-tauri/src/main.rs`, and add Rust security & lifecycle tests.
- [x] **T6** (`S5`, Risk: `item 3 (Settings Gallery UI & IPC contract)`, route: `delegated (Unified Gallery UI Worker)`): Upgrade `TemplateMarketplaceSection.tsx` + `ModGalleryCards.tsx` + `GalleryWireframe.tsx` into the unified **Galería de Layouts y Mods** (`Layouts` | `Mods` tabs, architectural wireframes, mod region assignment & enable/disable, lazy fetch, zero quick-switch hotkeys) with Vitest tests.
- [x] **T7** (`S4`, `S5`, Risk: `item 5 (verify-template-bundle covers mods too)`, route: `inline + independent visual verifier`): Extend `verify-template-bundle.mjs` to guard optional mod packs as well, update Desktop CDP E2E (`settings-tasks.e2e.mjs`) to verify both `Layouts` and `Mods` tabs at `1366x840` & `960x680`, and close after Tier 3 gate + Visual Verifier approval.

## Log

- **L1 (2026-12-03 — User words, sanitized)**:
  > "Por supuesto que... hacer esto es costoso, quiero decir, tener muchos templates descargados. Tiene su peso, por ende también tiene que ser bastante modular. Quiero decir. No es como lo óptimo que vengan todos los templates descargados por defecto. Tiene que haber como cierta lógica de, si yo quiero tener como cuatro templates en local, puedo hacerlo, pero eso conlleva costos de memoria. Es decir, van a quedar en memoria. Pero si yo, tengo el por defecto, no debería implicar que yo tenga todos los templates descargados obligatoriamente. Por ende debe ser, poder ser descargable. Al momento de generar las builds, no deben venir incluidos todos. Sino que deben venir. Por ejemplo, sus links simbólicos o previews, imágenes básicamente. De cómo son. O inclusive no las imágenes, pero claro, tienen como un diseño. Las imágenes pueden venir aparte, en algún link. A lo que me refiero es que no tiene por qué venir todas las plantillas visuales almacenadas por defecto desde el primer momento, sino que eh se puede pensar en algo más. Como un marketplace. Donde se descarguen en lugar de que vengan incluidas obligatoriamente."
  - Scope decision: ODD 3 of 3 (`visual-template-marketplace-and-lazy-packs.md`, depends on ODD 1 `modular-panel-registry-and-shell-primitives.md` and ODD 2 `malleable-design-template-architecture.md`). Planning/spec creation only; implementation has not started yet.
- **L2 (2026-12-03 — Implementation & Tier 3 Verification Closeout)**:
  - Implemented `S1`–`S4`: `src-tauri/src/template_catalog/{mod,schema,store,catalog,commands,tests}.rs`, 7 flat Tauri IPC handlers registered in `src-tauri/src/main.rs`, typed `src/lib/ipc/templateCatalog.ts` + `templateCatalog.test.ts` (with defense-in-depth manifest normalization & validation), `src/components/views/settings/TemplateMarketplaceSection.tsx`, `TemplateMarketplaceCards.tsx`, `template-marketplace.css`, `TemplateMarketplaceSection.test.tsx`, `CustomizationsTab.tsx` integration, `scripts/quality/verify-template-bundle.mjs`, and dedicated `Plantillas visuales` CDP checks in `scripts/e2e/specs/settings-tasks.e2e.mjs`.
  - Observed verification: Rust `cargo test template_catalog::tests` `4/4 passed` (SHA-256 mismatch, zip-slip, symlinks, disallowed extensions, oversized packs, untrusted origins, `file://` feed lifecycle, active-uninstall revert to `default`); `vite build` + `node scripts/quality/verify-template-bundle.mjs` -> `[PASS]`; `verify:ipc` -> `[PASS]`; `verify:gate --tier large` (`2026-12-03T21-34-12-794Z`) -> `VERDICT: PASS` (9/9 stages including 5/5 Desktop CDP E2E specs); settled `SETTINGS-TASKS-01` re-run (`2026-12-03T21-40-43-038Z`) -> `[PASS]` (`02e`/`02f`/`02g` at `1366x840` & `960x680`, `consoleErrors=0, pageErrors=0`); Independent Read-Only Visual Verifier -> `VERDICT: APPROVE` (zero defects).
  - Risk: `item 1 (disk pack storage)` + `item 2 (SHA-256, zip-slip, file-type allowlist, trusted feeds)` + `item 3 (main.rs IPC & CustomizationsTab contracts)` + `item 4 (atomic install/uninstall lifecycle)` + `item 5 (build bundle exclusion check)`.
- **L3 (2026-12-04 — Upgrade to Unified Layouts & Mods Gallery inside Settings, sanitized)**:
  > "tienen en su página web una parte de gallery. Donde tienen una parte de layouts, que sería como la vista. Un marketplace de vistas que ofrecen. Y además tienen otra cosa. Tienen mods. [...] Eh, a ver, hay algunas cosas que no quiero que implementes, por ejemplo el [Layout Switcher]. Básicamente los comandos rápidos para cambiar de layout. No, no me interesa eso. Pero sí mantenerlos en alguna parte donde se puedan cambiar, en la configuración o algo así. Bueno, quiero continuar con la, con lo recomendado, entonces quiero que modifiques todos los ODD y que comiences a implementar como tal. Debes terminar todo."
  - Decision: Unify Settings marketplace into a two-pillar Gallery (**Layouts** + **Mods**) with dedicated Rust mod catalog/store/IPC under the same SHA-256 & data-only security model, and zero quick-switch layout shortcuts.
- **L4 (2026-12-04 — S5 Verified Closeout)**:
  - Implemented `src-tauri/src/template_catalog/{mod_schema,mod_store,mod_catalog,mod_commands}.rs`, registered 5 mod IPC commands in `src-tauri/src/main.rs`, added `src/lib/ipc/modCatalog.ts`, upgraded `TemplateMarketplaceSection.tsx` + `TemplateMarketplaceCards.tsx` + `ModGalleryCards.tsx` + `mod-gallery.css`, extended `verify-template-bundle.mjs`, and updated `scripts/e2e/specs/settings-tasks.e2e.mjs`.
  - Observed verification: `npm run verify:ipc` PASS; `cargo test template_catalog` `11/11 passed`; `vite build` + `node scripts/quality/verify-template-bundle.mjs --require-dist` PASS; Official Tier 3 Gate (`test-results/quality-gate/2026-12-04T11-58-36-503Z/report.json`) `VERDICT: PASS` (10/10 stages, 6/6 Desktop E2E specs); Round 2 `SETTINGS-TASKS-01` (`2026-12-04T12-08-45-998Z`) PASS (`consoleErrors=0, pageErrors=0`); Independent Read-Only Visual Verifier Round 2 `VERDICT: APPROVE` on `02f`, `02k`, `02i`, `02j` (plus Round 1 `02e`, `02g`, `02h`, `UI-LAYOUT-01/01..04`).
  - Risk: `item 1 (disk mod storage)` + `item 2 (SHA-256, zip-slip, data-only allowlist)` + `item 3 (5 new mod IPC handlers & Settings Gallery UI)` + `item 5 (bundle exclusion guard for layouts & mods)`.
