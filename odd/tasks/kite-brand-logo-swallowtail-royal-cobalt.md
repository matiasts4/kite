# Kite Brand Identity Rollout — Swallowtail (Royal Cobalt)

- **Slug:** `kite-brand-logo-swallowtail-royal-cobalt`
- **Status:** `done`
- **Module:** `public/assets`, `src-tauri/icons`, `docs/brand`, `video/public/brand`, `../kite-mobile`, `../kite-web`
- **Scope Tier:** `Tier 2 (Scoped Visual / Cross-Surface Brand Assets)`
- **Risk:** `none` (Pure vector/raster visual brand assets, favicon/manifest metadata, and Android adaptive/notification icon drawables; zero schema, IPC, security, concurrency, or host-config mutation.)
- **Agent Impact:** `none` — Visual brand identity replacement only; no MCP tools, prompt compilation, autonomy policies, routines, ESTOP, or agent skills changed.
- **Test runner:** `node .kite/brand/tools/build-production-kit.mjs` + `npx tauri icon` + `npx tsc --noEmit` (`kite`, `kite-web`, `kite-mobile`) + visual PNG verification.

## Specs

- **S1 — Decoupled Pure-Vector Master Mark:** Replace the legacy base64-PNG-wrapped hound logo with the approved **Swallowtail** 2-plane folded aerodynamic kite mark (`viewBox="0 0 256 256"`, pure `<path>`, zero `<image>`, zero `<text>`, zero filters, zero baked background, `100/100` SVG audit).
- **S2 — Locked Royal Cobalt Color System (`#05`):**
  - On dark (`#0B0F14` Obsidian): Upper wing `#3B82F6` (Royal Cobalt) · Lower fold `#1D4ED8` (Deep Sapphire) (`5.2:1` WCAG).
  - On light (`#FAFAFA` Alabaster): Upper wing `#1D4ED8` (Deep Sapphire) · Lower fold `#1E3A8A` (Midnight Navy) (`6.4:1` WCAG).
  - Brand tile fill: `#1D4ED8` with pure `#FAFAFA` flat single-path mark (`6.4:1`).
  - Monochrome flat masters: `#111317` (black), `#FAFAFA` (white), `currentColor` (UI).
- **S3 — Portable Production Brand Kit:** Export full vector + raster + web favicon kit and one-page brand guidelines under `docs/brand/` (`docs/brand/kite-brand-kit/` and `docs/brand/BRAND_GUIDELINES.md`).
- **S4 — Desktop (`kite`) & Video Rollout:** Replace `public/assets/kite-symbol.svg` & `.png`, web favicons (`index.html`, `public/favicon.ico`, `public/apple-touch-icon.png`, `public/site.webmanifest`), regenerate all `src-tauri/icons/*` (including `icon.ico`, `icon.icns`, Windows Store tiles, Android/iOS icons), and sync `video/public/brand/kite-icon-512.png`.
- **S5 — Mobile (`../kite-mobile`) Rollout:** Replace `assets/{icon,kite-symbol,splash-icon,favicon,android-icon-foreground,android-icon-background,android-icon-monochrome}.png`, Android adaptive `mipmap-*/ic_launcher*.webp` (5 densities), `drawable-*/splashscreen_logo.png` (5 densities), `drawable/ic_stat_kite.xml` (pure white Swallowtail vector), `values/colors.xml` (`iconBackground` -> `#0B0F14`), `app.json` (`adaptiveIcon.backgroundColor` -> `#0B0F14`), and `src/components/KiteCrest.tsx` padding/doc update.
- **S6 — Web (`../kite-web`) Rollout:** Sync `public/brand/kite-symbol.{svg,png}`, `src/app/favicon.ico`, add Next.js App Router `src/app/icon.svg` and `src/app/apple-icon.png`, and verify `Navbar`/`Footer`/`KiteWorkbenchPreview` + TypeScript/build checks.
- **S7 — Windows Icon Cache & Rebuild Parity:** Ensure `src-tauri/build.rs` emits `cargo:rerun-if-changed` for `icons/*`, `scripts/launch-desktop-app.ps1` rebuilds `target\debug\kite-code.exe` when `src-tauri/icons` changes, and `update-and-launch.ps1` refreshes pinned Taskbar & Start Menu `.lnk` `IconLocation` plus invokes `SHChangeNotify(0x08000000)` and `ie4uinit.exe -show` after silent NSIS updates so Windows Explorer evicts stale cached taskbar thumbnails.

## Tasks

- [x] T1 — Audit all desktop, mobile, web, and video icon/logo surfaces (`Risk: none`)
- [x] T2 — Generate complete Royal Cobalt production brand kit under `docs/brand/` and audit all master SVGs at `100/100` (`Risk: none`)
- [x] T3 — Replace Kite Desktop (`public/`, `index.html`, `src-tauri/icons/` via `tauri icon`, `video/public/brand/`) (`Risk: none`)
- [x] T4 — Replace Kite Mobile (`../kite-mobile/assets/`, Android mipmap WebPs, splash PNGs, `ic_stat_kite.xml`, `app.json`, `colors.xml`, `KiteCrest.tsx`) (`Risk: none`)
- [x] T5 — Sync Kite Web (`../kite-web/public/brand/`, `src/app/favicon.ico`, `src/app/icon.svg`, `src/app/apple-icon.png`) (`Risk: none`)
- [x] T6 — Visually inspect rendered icons across Desktop/Mobile/Web and run TypeScript & quality checks (`Risk: none`)
- [x] T7 — Fix stale Windows Taskbar icon refresh (`update-and-launch.ps1`) and icon rebuild tracking (`src-tauri/build.rs`, `scripts/launch-desktop-app.ps1`) (`Risk: none`)

## Log

- **2026-12-15:** User requested replacing the legacy pre-launch hound logo with a professional, decoupled, manipulable vector brand mark for Kite across desktop, mobile, and web. After 3 design rounds (ruling out standalone `K` due to Kimi Code collision, iterating non-K silhouettes, and testing deep jewel palettes against Signal Vermilion), user approved **Direction C (`Swallowtail`)** in **Option 05 (`Royal Cobalt`)** and requested full replacement across desktop, mobile, and web.
- **2026-12-15 (Closeout):** Generated full production brand kit (`docs/brand/kite-brand-kit/`, `docs/brand/BRAND_GUIDELINES.md`), replaced icons across Kite Desktop (`public/`, `index.html`, `src-tauri/icons/` via `npx tauri icon` + Apple HIG opaque iOS & transparent Android adaptive foregrounds), Remotion Video (`video/public/brand/kite-icon-512.png`), Kite Mobile (`../kite-mobile/assets/`, 5-density Android mipmap WebPs, splash PNGs, `ic_stat_kite.xml`, `app.json`, `colors.xml`, `KiteCrest.tsx`), and Kite Web (`../kite-web` 77/77 synced + `src/app/icon.svg`, `apple-icon.png`, vector SVG `Navbar`/`Footer`/`KiteWorkbenchPreview`). Verified visually via `.kite/brand/production-rollout-verify.png`, `npm run verify:design` (0 errors), `audit-references.mjs --check` (554 files clean), and `tsc --noEmit` exit 0 across `kite`, `kite-web`, and `kite-mobile`.
- **2026-12-15 (Windows Taskbar Follow-up):** User reported: *"Ok, literalmente ahora estoy viendo la actualización que se generó y bueno, el app icon o bueno, en la parte inferior de la barra de tareas, no estoy viendo la actualización del icono. Sigo viendo el anterior."* Forensic check extracted the embedded PE `.rsrc` icon from `%LOCALAPPDATA%\Kite Code\kite-code.exe` (`v0.1.137`) and confirmed the Royal Cobalt Swallowtail icon IS embedded in the binary. Root causes: (1) Windows Explorer cached the pinned Taskbar shortcut (`...\User Pinned\TaskBar\Kite Code.lnk`, untouched since `05/11/2026`) across in-place NSIS upgrades, and (2) an older debug build (`target\debug\kite-code.exe`, built `10:08` before the icon change) was still running because neither `src-tauri/build.rs` nor `scripts/launch-desktop-app.ps1` watched `src-tauri/icons/*`. Added `S7`/`T7`, applied permanent fixes in `src-tauri/build.rs`, `scripts/launch-desktop-app.ps1`, and `update-and-launch.ps1`, refreshed live user shortcuts + shell icon cache safely, and verified PowerShell AST parsing + `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code` (exit 0).
