# On-Demand Wallpaper Marketplace Pillar & Zero-Bloat Base Bundle

Objective: Move all 14 bundled full-resolution wallpapers (`2.8 MB`) out of `public/wallpapers/` into Kite's lazy feed-driven Marketplace (`Wallpapers` 4th pillar alongside `Layouts`, `Mods`, and `Characters`) with lightweight preview thumbnails, SHA-256 Stored-ZIP installation, local sideloading, a jailed `kite-wallpaper://` Tauri URI scheme protocol, and seamless atmospheric gradient fallback when a wallpaper has not been downloaded yet.
Branch: feat/linux-port-and-remote-nodes. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npx tsc --noEmit`, `npx vitest run src/lib/themeCustomizations.test.ts src/components/theme/ThemeVisuals.test.tsx src/components/views/settings/CustomizationsTab.test.tsx src/components/views/marketplace/MarketplaceView.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run build:vite`.
Agent Impact: none — pure visual backdrop/marketplace storage architecture with zero MCP, prompt compilation, autonomy/policy, routine, ESTOP, or core skill changes.
Does not change protected zones (`src/components/TitleBar.tsx`, `public/assets/kite-symbol.*`, `src-tauri/icons/*`).

## Specs

- **S1 — Zero-Bloat Base Bundle & Open `wallpaper.json` v1 Pack Standard**:
  - Verbatim:
    > "Okey, mira, ahora que lo pienso, también hay una parte que deberíamos agregar a esto. A esto que comento, que sería la parte de los "wallpapers". Bueno, los "wallpapers" actualmente creo que se empaquetan absolutamente todos dentro, de la aplicación, y bueno, deberí, deberían ser a demanda. Es decir no agregar todos por defecto, sino que bueno que se pudieran descargar desde este marketplace. En lugar de hacerlo por defecto siempre."
  - Behavior:
    - Remove all 14 full-resolution `.jpg` wallpapers (`2.8 MB`) from `public/wallpapers/`.
    - Package all 14 wallpapers under `template-packs/wallpapers/<id>/` following the open `wallpaper.json` v1 schema (`schemaVersion: 1`, `id`, `name`, `version`, `description`, `author`, `minKiteVersion`, `category`, `tone`, `tags`, `image`, `previewImage`, `width`, `height`, `previewGradient`, `swatches`) with lightweight `384×216` preview thumbnails (`preview.jpg`), deterministic Stored-ZIP archives in `template-packs/dist/wallpapers/<id>.zip`, and `template-packs/dist/wallpapers-catalog.json`.
    - Only tiny preview thumbnails (`template-packs/previews/wallpapers/*.jpg`) are included in `tauri.conf.json` resources so Marketplace cards preview cleanly before install with zero full-res binary bloat.
  - Checks: `public/wallpapers/` removed, `node scripts/templates/build-wallpaper-catalog.mjs`, verified catalog + 14 `.zip`s + lightweight previews `< 250 KB` total.

- **S2 — Rust `kite-templates` Wallpaper Store, Catalog, Preview Resolver & `kite-wallpaper://` Protocol**:
  - Behavior:
    - Add `wallpaper_schema.rs`, `wallpaper_store.rs`, `wallpaper_catalog.rs`, and `wallpaper_tests.rs` inside `src-tauri/crates/kite-templates/`, plus `"wallpaper"` kind and JPEG magic-byte verification in `preview_images.rs`.
    - Enforce SHA-256 verification, strict allowlist (`wallpaper.json`, `wallpaper.{jpg,jpeg,png,webp}`, `preview.{jpg,jpeg,png,webp}`), zip-slip/symlink rejection, magic-byte validation, atomic install into `%APPDATA%/Kite Code/wallpapers/<id>/`, local folder sideloading, and canonical path containment in `resolve_wallpaper_asset_path_at`.
    - Register 5 Tauri IPC commands (`list_wallpaper_catalog`, `list_installed_wallpapers`, `install_wallpaper_pack`, `uninstall_wallpaper_pack`, `sideload_local_wallpaper_pack`) and async URI scheme protocol `kite-wallpaper://` in `src-tauri/src/main.rs`.
  - Checks: `cargo test -p kite-templates`, `cargo check --bins`, `npm run verify:ipc`.

- **S3 — Marketplace 4th Pillar (`Wallpapers` / `Fondos`), Reactive Registry & Settings Integration**:
  - Behavior:
    - Add dynamic `src/lib/ipc/wallpaperCatalog.ts` and `src/lib/theme/wallpaperRegistry.ts` (`useSyncExternalStore`) hydrating installed wallpapers on boot and serving `kite-wallpaper://` URLs with cache-busting `?v=<version>`.
    - Extend `MarketplaceView.tsx` with a 4th pillar **`Wallpapers` / `Fondos`** (`Layouts | Mods | Characters | Wallpapers`) with category filters (`All`, `Atmospheric`, `Cosmos`, `Nature`, `The Pack`, `Light`), lightweight preview thumbnails, exact KB badges, `Install & Use` / `Use` / `Active` / `Uninstall` actions, live disk footprint, and local folder sideload on the `Installed` sub-tab.
    - Update `StageBackdrop.tsx` to resolve installed wallpapers from `wallpaperRegistry` and fall back gracefully to each preset's CSS atmospheric gradient when not installed (zero 404 requests or broken images).
    - Update `CustomizationsTab.tsx` to show built-in controls (`Theme Default`, `Clean Canvas`, `Custom Image`) + installed wallpapers + a `Browse Marketplace` deep-link (`openMarketplace({ pillar: 'wallpapers', subTab: 'gallery' })`).
  - Checks: Vitest (`themeCustomizations.test.ts`, `ThemeVisuals.test.tsx`, `CustomizationsTab.test.tsx`, `MarketplaceView.test.tsx`), `npx tsc --noEmit`, `npm run build:vite`, live WebView2 end-to-end Marketplace install/apply/render verification + Independent Sentinel audit.

## Tasks

- [x] **T1** (`S2`, Risk: `item 2 (Rust ZIP unpack + JPEG magic-byte validation + protocol jail)`, route: `parallel backend agent (gemini-4-neon)` + `inline wire`): Implement `wallpaper_schema`, `wallpaper_store`, `wallpaper_catalog`, `"wallpaper"` + JPEG support in `preview_images` inside `kite-templates`, plus Tauri IPC commands (`list/install/uninstall/sideload`) and `kite-wallpaper://` URI scheme in `src-tauri/src/`.
- [x] **T2** (`S1`, Risk: `none`, route: `parallel frontend agent (gemini-4-neon)`): Migrate all 14 wallpapers out of `public/wallpapers/` into `template-packs/wallpapers/<id>/` with `wallpaper.json` v1 manifests, resized `384×216` preview thumbnails, and `scripts/templates/build-wallpaper-catalog.mjs`; build `template-packs/dist/wallpapers-catalog.json` + `.zip`s and delete `public/wallpapers/`.
- [x] **T3** (`S3`, Risk: `item 3 (Marketplace 4th pillar + StageBackdrop + CustomizationsTab across theme surfaces)`, route: `inline`): Build `wallpaperCatalog.ts`, `wallpaperRegistry.ts`, `MarketplaceWallpaperTile.tsx`, wire 4th Marketplace pillar `wallpapers`, update `StageBackdrop.tsx`, `CustomizationsTab.tsx`, `themeCustomizations.ts`, and EN/ES i18n.
- [x] **T4** (`S1..S3`, Risk: `none`, route: `inline`): Update/add Rust (`kite-templates`) and frontend Vitest suites (`themeCustomizations.test.ts`, `ThemeVisuals.test.tsx`, `CustomizationsTab.test.tsx`, `MarketplaceView.test.tsx`).
- [x] **T5** (`S1..S3`, Risk: `item 3 (Tier 3 quality gate & live desktop visual verification)`, route: `inline` + `delegated verifier`): Run Rust tests/check, Vitest, `tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`, `build:vite`, live WebView2 capture of Marketplace Wallpapers pillar + Install/Apply + StageBackdrop render, and Independent Sentinel Verifier audit.

## Log

- **L1 (2026-12-12)**:
  > "Okey, mira, ahora que lo pienso, también hay una parte que deberíamos agregar a esto. A esto que comento, que sería la parte de los "wallpapers". Bueno, los "wallpapers" actualmente creo que se empaquetan absolutamente todos dentro, de la aplicación, y bueno, deberí, deberían ser a demanda. Es decir no agregar todos por defecto, sino que bueno que se pudieran descargar desde este marketplace. En lugar de hacerlo por defecto siempre."
  - Audited `public/wallpapers/`: confirmed 14 bundled JPGs weighing `2.8 MB` total. Initiated parallel build of the 4th Marketplace pillar (`Wallpapers`) extending `kite-templates` and `MarketplaceView`.
- **L2 (2026-12-13)**:
  - Completed `T1..T5`: removed `public/wallpapers/` (`2,868.6 KB` saved; `dist/wallpapers/` absent), packaged 14 wallpapers under `template-packs/wallpapers/<id>/` with `172.3 KB` total `384×216` preview thumbnails (94% / `2.63 MB` net reduction), implemented Rust `kite-templates` wallpaper engine + 5 Tauri IPC commands + jailed `kite-wallpaper://` protocol, built the 4th Marketplace pillar (`Wallpapers` / `Fondos`) + `wallpaperRegistry.ts` cold-boot cache + `StageBackdrop` CSS gradient fallback + lean `CustomizationsTab` deep-link, fixed `build-template-catalog.mjs` so rebuilding layouts/mods no longer wipes sibling `characters/` and `wallpapers/` dist pillars, and extended `verify-template-bundle.mjs` to forbid `wallpapers` in `public/`/`dist/`.
  - Verification: `cargo test -p kite-templates` (36/36 pass), `cargo check --bins` (pass), `npx tsc --noEmit` (0 errors), Vitest (45/45 pass), `npm run build:vite` (pass, `0 B` wallpapers in `dist/`), `verify:ipc` (pass), `verify:design` (0 errors), `verify-template-bundle --require-dist` (pass), `node --test scripts/quality/quality.test.mjs` (41/41 pass), `audit-references --check` (0 leaks), live WebView2 end-to-end verification (`tokyo-rain` SHA-256 ZIP install -> `612.8 KB on disk` -> `http://kite-wallpaper.localhost/tokyo-rain%2Fwallpaper.jpg?v=1.0.0` decoded `1920×1072` -> Settings tile active -> clean uninstall to `0 B extra`, 0 console/page errors, 0 failed URLs), and Independent Tier 3 Sentinel audit (`gemini-4-neon`, zero blocking issues across all 4 pillars).
