# Build, Bundle & Test Pipeline Optimization (Wave 2B)

Objective: Optimize Kite Code's build, packaging, and test pipeline by removing ~28 MB of unreferenced art assets from `public/`, compressing wallpapers in place without breaking URLs, pruning ~132 unused syntax-theme JS chunks in `vite.config.ts`, moving empirically verified pure-Node `.test.ts` suites off `jsdom`, unifying Cargo's debug feature cache (`default = []`), tuning `[profile.release]` (`opt-level = 1` on `kite-code`, `opt-level = 2` on deps), batching Cargo filters in `verify:gate`, upgrading `clean-artifacts.mjs`, and hardening `scripts/release.mjs`.
Branch: `feat/agents-platform-v4`. Test runner: `node --test scripts/quality/quality.test.mjs`, `node --test scripts/clean-artifacts.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, `npx tsc --noEmit`, `npm run build:vite`, targeted `npx vitest run ...`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, targeted `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code ...`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher) and does not lower `MAX_HYDRATED_THREADS_IN_MEMORY = 8`.

## Specs

- **S1 — Dead Public Asset Archival & Compatible Wallpaper Optimization**:
  - Verbatim:
    > "Ok, continuando con ODDs anteriores que estuvimos trabajando y demás. Tenemos que encontrarnos un punto de equilibrio un po... un tanto mejor en cuanto a la compilación y builds. Básicamente porque se están demorando bastante y consumen mucho. Diré que podemos llegar a optimizar eso claramente. Eh, el tema de correr todos los tests, el tema de configurar completamente la aplicación. Todas esas cosas tenemos que irlas manejando mejor y optimizando. Ahora tenemos que abordar eso."
    > "si contua con eso completamente"
  - Behavior:
    - Move unreferenced untracked art/concept/preview artifacts out of `public/` into gitignored `.kite/art-archive/` (zero data loss, excluded from Vite/`tauri-codegen`): `public/assets/pack/animations/` (`18.32 MB`, 33 files), `public/assets/pack-concepts/` (`7.9 MB`, 18 files), and `public/assets/pack/_showcase-pack-set-{a,b}.png` (`1.55 MB`).
    - Preserve all active `public/` assets (`rig-lab-60fps.html`, `pack/rig/`, `pack/busts/`, `pack/fullbody/`, `argos/`, `logos/`, `tauri-web-ipc.js`).
    - Re-encode all 14 `public/wallpapers/*.jpg` files in place (preserving exact `.jpg` paths for `BACKDROP_WALLPAPER_URLS`, `ThemeVisuals.test.tsx`, and persisted user settings) capping max width to `1920px` (no upscaling) at JPEG quality `85`.
  - Checks:
    - `public/` drops from `65.5 MB` to `<= 22 MB`; all 14 `/wallpapers/*.jpg` files remain valid non-empty JPEGs.
    - `npx vitest run src/components/theme/ThemeVisuals.test.tsx src/components/pack/PackRigCanvas.test.tsx` passes.

- **S2 — Vite Unused Syntax-Theme Pruning & Pure-Node Vitest Expansion**:
  - Verbatim:
    > "Tenemos que encontrarnos un punto de equilibrio un po... un tanto mejor en cuanto a la compilación y builds. Básicamente porque se están demorando bastante y consumen mucho. ... Eh, el tema de correr todos los tests"
  - Behavior:
    - Extend the build-only plugin in `vite.config.ts` (main + worker builds) to replace `@pierre/highlights/themes/loader` with a focused manifest containing only the syntax themes used by Kite `VISUAL_THEME_PACKS` (`pierre-dark`, `pierre-light`, `tokyo-night`, `catppuccin-mocha`, `nord`, `dracula`, `solarized-light`, `catppuccin-latte`, `github-light`) plus `github-dark` fallback — eliminating ~132 unused JS theme chunks (`66 x 2`).
    - Expand `test.environmentMatchGlobs` in `vite.config.ts` to route all empirically verified pure-Node `*.test.ts` suites (verified passing under `--environment node`) to `node` instead of `jsdom`.
  - Checks:
    - `npm run build:vite` succeeds with ~132 fewer `dist/assets/*.js` chunks and measured elapsed-time reduction vs baseline.
    - `npx vitest run src/lib/diffs/diffRendering.test.ts src/components/diffs/DiffWorkerPoolProvider.test.tsx src/components/views/chat/UnifiedDiffView.test.tsx` and all newly mapped pure-Node suites pass.

- **S3 — Unified Cargo Debug Feature Cache, Balanced Release Profile & Artifact Pruner**:
  - Verbatim:
    > "Básicamente porque se están demorando bastante y consumen mucho. ... el tema de configurar completamente la aplicación."
  - Behavior:
    - Change `src-tauri/Cargo.toml` `[features]` from `default = ["custom-protocol"]` to `default = []` (keeping `custom-protocol = ["tauri/custom-protocol"]` opt-in for release/bundle builds). Debug `cargo check`, `cargo test --bin kite-code`, `scripts/launch-desktop-app.ps1`, and `scripts/quality/gate.config.json` `rustRebuildCommand` all share one Cargo debug feature graph with `cfg(dev)` enabled and zero `dist/` asset embedding.
    - Remove `--no-default-features` from `scripts/launch-desktop-app.ps1`, `scripts/quality/gate.config.json`, `scripts/e2e/launch-desktop.mjs` (error hint), and `.agents/skills/argos-qa-loop/SKILL.md`.
    - Pass `--features custom-protocol` explicitly in `package.json` (`build:installer`, `build:installer:nsis`, `build:installer:msi`) and `scripts/release.mjs`.
    - Set `[profile.release] opt-level = 1` for the root `kite-code` crate while pinning `[profile.release.package."*"] opt-level = 2` so dependencies and workspace crates (`kite-ctx`, `kite-acp`, `vt100`, `rusqlite`, etc.) keep full optimization.
    - Update `scripts/clean-artifacts.mjs` (and `scripts/clean-artifacts.test.mjs`) to include the 4 extracted workspace crates (`kite_exec`, `kite_acp`, `kite_show`, `kite_tickets` / `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`) and prune stale `src-tauri/target/e2e-build` and `.kite/cache/verify-check` caches safely under retention policy.
  - Checks:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` succeeds and emits `cargo:rustc-cfg=dev` in `target/debug/build/kite-code-*/output`.
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::role::` passes reusing the same debug feature hash.
    - `node --test scripts/clean-artifacts.test.mjs` passes with coverage for the 4 workspace crates, `src-tauri/target/e2e-build`, and `.kite/cache/verify-check`.

- **S4 — Batched `--bin kite-code` Cargo Gate Filters & Smarter Release Pipeline**:
  - Verbatim:
    > "Eh, el tema de correr todos los tests, el tema de configurar completamente la aplicación. Todas esas cosas tenemos que irlas manejando mejor y optimizando."
  - Behavior:
    - Ensure every monolith `cargoFilters` entry in `scripts/quality/gate.config.json` explicitly targets `--bin kite-code <filter>` (preventing accidental compilation of `bin/kite` test harnesses across 7 areas).
    - Update `scripts/quality/verify-gate.mjs` with a pure `buildCargoStageCommands(plan)` helper that batches all `--bin kite-code <filter>` filters into **one** `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- <f1> <f2> ...` command and all `-p <crate>` filters into **one** `cargo test --manifest-path src-tauri/Cargo.toml -p <c1> -p <c2>` command instead of spawning sequential per-filter Cargo processes.
    - Update `scripts/release.mjs` and `docs/RELEASING.md`: always run fast `verify:ipc` (~1s) unless `--skip-tests`; make `--fast` run `verify:ipc` + incremental `npx tsc --noEmit` + scoped `vitest related --run` over changed `src/` files (avoiding 373-file explosions on dirty working trees); pass `--features custom-protocol` to `tauri build`; and on local publish (unless `--dry-run`, `--github`, or `--no-kite-cli`) build release `kite.exe` and atomically sync it to `%LOCALAPPDATA%\Kite Code\kite.exe` and `%APPDATA%\Kite Code\kite.exe` (skipping gracefully if locked).
  - Checks:
    - `node --test scripts/quality/quality.test.mjs` passes with new tests for batched Cargo commands and explicit `--bin kite-code` filters.
    - `npm run verify:gate -- --dry-run --tier micro --files ...` outputs batched Cargo commands.
    - `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check` pass cleanly.

- **S5 — Measured Before/After Verification & Independent Neon Review**:
  - Verbatim:
    > "si contua con eso completamente"
  - Behavior:
    - Record observed before/after measurements (assets MB, `dist/` MB & chunk count, `vite build` duration, migrated pure-Node Vitest duration vs `jsdom`, `clean-artifacts` reclaimed GB, Cargo single-hash debug check/test).
    - Pass Independent Read-Only Sentinel audit (`antigravity/gemini-4-neon`) with 0 blocking defects before closing ODD `[x]`.
  - Checks:
    - All automated suites green + Sentinel `APPROVE` / `PASS`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 5 (removes dead assets from public/ and re-encodes wallpapers)`): Archived `public/assets/pack/animations/` (`18.32 MB`), `public/assets/pack-concepts/` (`7.9 MB`), and `_showcase-pack-set-{a,b}.png` (`1.55 MB`) into `.kite/art-archive/public/`; re-encoded all 14 `public/wallpapers/*.jpg` in place (`21.52 MB -> 2.80 MB`, `<=1920px` Q85); `public/` shrank `65.5 MB (317 files) -> 19.08 MB (265 files)`; `ThemeVisuals.test.tsx` + `PackRigCanvas.test.tsx` passed (`23/23`).
- [x] **T2** (`S2`, Risk: `item 5 (build bundler plugin and Vitest test environments)`): Replaced `@pierre/highlights/themes/loader` in `vite.config.ts` (main + worker) with the 10 active syntax themes (`dist/assets/*.js`: `367 -> 237`, `-130` chunks; all 10 retained themes verified `2` chunks each, unused themes `0`), and added `46` empirically verified pure-Node `*.test.ts` suites to `environmentMatchGlobs` (verified `3–14ms` per file in `node`, diff/theme suites `39/39` passed).
- [x] **T3** (`S3`, Risk: `item 5 (Cargo default features, release opt-level, dev/e2e scripts, artifact pruner)`): Set `default = []` and split `[profile.release]` (`opt-level = 1` root `kite-code`, `opt-level = 2` on `"*"` and all workspace crates `kite-ctx`/`kite-acp`/`kite-exec`/`kite-show`/`kite-tickets`) in `src-tauri/Cargo.toml`; removed `--no-default-features` from `scripts/launch-desktop-app.ps1`, `scripts/quality/gate.config.json`, `scripts/e2e/launch-desktop.mjs`, and `.agents/skills/argos-qa-loop/SKILL.md`; added explicit `--features custom-protocol` to `package.json` `build:installer*` and `scripts/release.mjs`; upgraded `scripts/clean-artifacts.mjs` + `scripts/clean-artifacts.test.mjs` (`5/5` passed) and reclaimed `18.40 GB` while keeping warm `cargo check --bins` at `0.72s`.
- [x] **T4** (`S4`, Risk: `item 3 (verify-gate.mjs Cargo command batching), item 5 (release.mjs pipeline)`): Scoped all `areaMapping` `cargoFilters` in `scripts/quality/gate.config.json` to explicit `--bin kite-code` / `-p <crate>`, added pure `buildCargoStageCommands(plan)` batching in `scripts/quality/verify-gate.mjs` + `scripts/quality/quality.test.mjs` (`27/27` passed), and hardened `scripts/release.mjs` + `docs/RELEASING.md` (`verify:ipc` guard, scoped `--fast` checks, `--features custom-protocol`, and automatic atomic `kite.exe` sync on local publish).
- [x] **T5** (`S1`–`S5`, Risk: `none`): Verified all automated gates (`quality.test.mjs`, `clean-artifacts.test.mjs`, `verify:ipc`, `verify:design` 0 errors/0 warnings, `tsc --noEmit` 2.4s, `build:vite` 42.36s, `audit-references.mjs --check`, `cargo check --bins` with `cfg(dev)` + `dispatch::role::` `3/3` sharing identical build hash `kite-code-cd7b81f8111e025e`), passed Independent Read-Only Sentinel audit (`antigravity/gemini-4-neon`, `thread:12754bb9-56fc-4ef7-9494-67a8986b589d`, Verdict: **APPROVE**, 0 blocking defects), applied all 3 non-blocking advisories, and re-verified green.

## Log

- **L1 (2026-12-07)**:
  > "Ok, continuando con ODDs anteriores que estuvimos trabajando y demás. Tenemos que encontrarnos un punto de equilibrio un po... un tanto mejor en cuanto a la compilación y builds. Básicamente porque se están demorando bastante y consumen mucho. Diré que podemos llegar a optimizar eso claramente. Eh, el tema de correr todos los tests, el tema de configurar completamente la aplicación. Todas esas cosas tenemos que irlas manejando mejor y optimizando. Ahora tenemos que abordar eso."
  > "si contua con eso completamente"
  - Initial forensic baseline measured on disk: `public/` `65.5 MB` (`assets/pack/animations` `18.32 MB` + `assets/pack-concepts` `7.9 MB` + `_showcase-*.png` `1.55 MB` unreferenced; `wallpapers/` `21.52 MB`), `dist/` `79.3 MB` (`367` JS chunks, `11.82 MB`), `kite-code.exe` release `119.41 MB`, `src-tauri/target` `28.74 GB` (`e2e-build` `13.18 GB`, `debug` `10.46 GB`, `release` `4.56 GB`) + `.kite/cache/verify-check` `5.46 GB`.
- **L2 (2026-12-07 — Verification, Metrics & Neon Sentinel Closeout)**:
  - Observed before -> after measurements:
    - `public/`: `65.5 MB (317 files)` -> **`19.08 MB (265 files)`** (`-70.9%`); `public/wallpapers/`: `21.52 MB` -> **`2.80 MB`** (`-87.0%`, exact `.jpg` URLs preserved).
    - `dist/`: `79.29 MB (743 files, 367 JS chunks)` -> **`32.39 MB (560 files, 237 JS chunks)`** (`-59.2%` size, `-183` files, `-130` unused theme JS chunks).
    - `npm run build:vite` (single-run ballpark, uncontended after): `42.36s` (`44.29s` wall vs `81s` prior uncontended v0.1.109 baseline / `2m 5s` contended baseline).
    - Pure-Node Vitest migration: `46` empirically verified `*.test.ts` suites moved from `jsdom` (`>180s` across 56 candidates) to `node` (`39.1s` total across 56; `3–14ms` per pure-Node file in targeted runs); `10` DOM/React-hook candidates kept on `jsdom`.
    - Cargo debug cache unification: `cargo check --manifest-path src-tauri/Cargo.toml --bins` (`HAS_RUSTC_CFG_DEV=True`, build hash `kite-code-cd7b81f8111e025e`) and `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- dispatch::role::` (`3/3` passed in `0.25s`, `SAME_BUILD_HASH=True`); warm `cargo check --bins` post-cleanup **`0.72s`**.
    - Disk cleanup (`node scripts/clean-artifacts.mjs`): reclaimed **`18.40 GB`** (`10.23 GB` stale `incremental`, `5.46 GB` `.kite/cache/verify-check`, `2.30 GB` stale `deps`, `419.5 MB` stale `build`).
  - Independent Read-Only Sentinel (`antigravity/gemini-4-neon`, `thread:12754bb9-56fc-4ef7-9494-67a8986b589d`): **APPROVE** (`0` blocking defects). Applied all 3 non-blocking advisories (`opt-level = 2` on `kite-acp`/`kite-exec`/`kite-show`/`kite-tickets`, `customFilters` dedup + empty-fallback in `buildCargoStageCommands`, `feed/studio/` path fix in `docs/RELEASING.md`) and re-verified `quality.test.mjs`, `verify:ipc`, `verify:design` (`0` errors/`0` warnings), `audit-references.mjs --check`, and warm `cargo check --bins` (`0.72s`).
  - Closed `T1`–`T5 [x]`. `Risk: item 3 (verify-gate.mjs Cargo command batching), item 5 (public/ assets, vite.config.ts, Cargo.toml features/profiles, release.mjs, clean-artifacts.mjs)`.
