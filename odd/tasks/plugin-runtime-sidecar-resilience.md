# Plugin Runtime Shared-Roots Migration & Sidecar Resilience

Objective: Prevent silent plugin loss across setting-default upgrades, eliminate misleading `Crashed` UI for unavailable/disabled sidecars with 1-click recovery, guard `kite_android` against revealing unavailable sidecars, surface detected external host plugins in Marketplace, and add mechanical quality-gate regression guards so plugin/sidecar regressions cannot recur.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime:: android_qa::`, `npx tsc --noEmit`, `npx vitest run src/components/views/SidecarPanelView.test.tsx src/components/views/marketplace/MarketplaceView.test.tsx src/components/views/plugins/`, `node --test scripts/quality/quality.test.mjs`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `npm run verify:design`, `npm run verify:gate -- --tier large --spec settings-tasks --rebuild-rust`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: Additive diagnostic fields (`deviceHubAvailability`, `composePreviewAvailability`) and actionable error messages in `android_qa.rs` (`kite_android`), plus read-only plugin runtime diagnostics; no MCP tool schema removals, prompt compilation changes, or template/skill reconciliation bump required — verify `npm run verify:agent-contracts` stays green.
Does not change protected zones (`TitleBar.tsx` mode switcher, 3-column shell chrome, bottom `StatusBar`).

## Specs

- **S1 — Legacy Shared-Roots Upgrade Migration (Zero Silent Plugin Loss)**:
  - Verbatim:
    > "Quiero que investigues por qué sucedió este error donde, bueno, básicamente falló eh, Android CLI, y también no lo estoy viendo instalado en ninguna parte. En los plugins, ni bueno, en ninguna parte."
    > "Okay, claramente tenemos que corregir este error. Y, la idea es que, nos rompamos. Nada, en el futuro. Con respecto a esto de los plugins y demas"
  - Behavior:
    - Fresh installs (no `plugin_runtime_settings.json` and no active shared-root plugin in `plugin_runtime_state.json`) MUST continue defaulting to `enable_shared_system_roots = false` (preserving S3 of `settings-providers-and-plugins-modularization.md`).
    - Explicit user preferences already written in `plugin_runtime_settings.json` (`true` or `false`) MUST always be respected and never overwritten.
    - Upgrading users who have NO `plugin_runtime_settings.json` on disk yet, AND have a legacy `plugin_runtime_state.json` with at least one `enabledOverrides` entry set to `true` for a plugin that exists in shared system roots (`~/.gemini/config/plugins`, `~/.agents/plugins`, or builtin `swarm`) and NOT in Kite global roots (`app_dir/plugins`, `~/.kite/plugins`), MUST auto-migrate once to `enable_shared_system_roots = true` and persist `plugin_runtime_settings.json` atomically.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::availability::`

- **S2 — Typed Sidecar Availability Diagnostics & Shared-Root Preview IPC**:
  - Behavior:
    - Add `SidecarAvailabilityStatus` (`active | pluginDisabled | sharedRootsDisabled | notInstalled`), `SidecarAvailabilityDto`, and `SharedRootPluginPreviewDto` in `src-tauri/src/plugin_runtime/types.rs`.
    - Implement `diagnose_sidecar_availability_at` and `preview_shared_root_plugins_at` in `src-tauri/src/plugin_runtime/availability.rs` (pure read-only preview that deduplicates against Kite global plugins and never mutates settings or supervisor state).
    - Expose `plugin_runtime_diagnose_sidecar` and `plugin_runtime_preview_shared_roots` Tauri IPC commands registered in `src-tauri/src/main.rs` and typed wrappers in `src/lib/ipc/pluginRuntime.ts`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime::availability::`
    - `npm run verify:ipc`

- **S3 — Safe `kite_android` Sidecar Availability Guard**:
  - Behavior:
    - Guard `reveal_sidecar_if_needed` in `src-tauri/src/android_qa.rs` via `plugin_runtime::availability::ensure_sidecar_started_if_available` so `kite_android` NEVER discards a `start_sidecar` error or emits `android:reveal-sidecar` / `android:reveal-device-hub` when the sidecar's plugin is unavailable or disabled.
    - Enrich `ensure_sidecar_http_base` errors with the exact availability diagnosis reason (`sharedRootsDisabled` / `pluginDisabled` / `notInstalled`).
    - Include additive `deviceHubAvailability` and `composePreviewAvailability` fields in `android_qa` `discover` responses.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 android_qa:: plugin_runtime::availability::`

- **S4 — Actionable `SidecarPanelView` Recovery UX & Marketplace Shared-Roots Visibility**:
  - Behavior:
    - Extract non-running panel state rendering into `src/components/views/SidecarUnavailableState.tsx` so `SidecarPanelView.tsx` stays well under 1,000 lines.
    - When opening a sidecar fails, `SidecarPanelView` queries `diagnoseSidecarAvailability` and renders a calm, actionable `unavailable` state (NOT red `Crashed`) for `sharedRootsDisabled` (1-click "Enable external host plugins" + "Open Plugins" + "Close tab"), `pluginDisabled` (1-click "Enable plugin" + "Open Plugins" + "Close tab"), and `notInstalled` ("Browse Plugins" + "Close tab"), while keeping red `Crashed` + `Retry` + `View Logs` strictly for real process crashes (`status === 'active'`).
    - Subscribe `SidecarPanelView` to `kite:plugins-updated` so open unavailable sidecar tabs recover automatically when the user enables the plugin or shared roots from Marketplace.
    - In `MarketplacePluginsPillar.tsx`, when `enableSharedSystemRoots` is `false` and external host plugins exist on disk, display a compact detected-plugins summary right inside the "Import external host plugins" card and an inline import button in the empty installed state.
    - Maintain full EN/ES i18n symmetry.
  - Checks:
    - `npx vitest run src/components/views/SidecarPanelView.test.tsx src/components/views/marketplace/MarketplaceView.test.tsx src/components/views/plugins/`

- **S5 — Mechanical Regression Guards & Gate Area Coverage**:
  - Behavior:
    - Add a dedicated `no-unchecked-sidecar-start` rule in `scripts/quality/sidecar-lint.mjs`, wired into `scripts/quality/verify-design.mjs` and `scripts/quality/gate.config.json`, forbidding `let _ = ...start_sidecar(` in production Rust code with an actionable `fixHint`.
    - Add a dedicated `plugin-runtime-and-sidecars` area mapping in `scripts/quality/gate.config.json` so future changes touching `plugin_runtime/`, `SidecarPanelView*`, `views/plugins/`, `lib/ipc/pluginRuntime.ts`, or `android_qa.rs` automatically run the full Rust + Vitest + E2E regression suite.
    - Add RED -> GREEN tests in `scripts/quality/quality.test.mjs` proving `no-unchecked-sidecar-start` catches unchecked starts and passes checked code.
  - Checks:
    - `node --test scripts/quality/quality.test.mjs`
    - `npm run verify:design`
    - `npm run verify:gate -- --tier large --spec settings-tasks --rebuild-rust`

## Tasks

- [x] **T1** (`S1`, `S2`, `S3`, Risk: `item 1 (one-time migration of plugin_runtime_settings.json from legacy plugin_runtime_state.json), item 3 (adds plugin_runtime_diagnose_sidecar and plugin_runtime_preview_shared_roots IPC commands and additive android_qa discover fields)`, route: `inline`): Implement `src-tauri/src/plugin_runtime/availability.rs` + `availability_tests.rs`, DTOs in `types.rs`, migration hook in `registry.rs` & `hooks.rs`, IPC commands in `commands.rs` + `main.rs`, and safe availability guards in `android_qa.rs` with RED -> GREEN Cargo unit tests.
- [x] **T2** (`S2`, `S4`, Risk: `item 3 (adds typed IPC wrappers in pluginRuntime.ts and updates SidecarPanelView / MarketplacePluginsPillar recovery UX)`, route: `inline`): Add TS IPC wrappers in `src/lib/ipc/pluginRuntime.ts`, extract `src/components/views/SidecarUnavailableState.tsx` & `src/components/views/useSidecarIframeBridge.ts`, wire availability diagnosis + 1-click recovery + `kite:plugins-updated` auto-recovery in `SidecarPanelView.tsx`, add shared-root candidate preview (singular/plural) in `MarketplacePluginsPillar.tsx`, update EN/ES i18n and CSS tokens, and add comprehensive Vitest coverage.
- [x] **T3** (`S5`, Risk: `item 3 (adds blocking verify:design lint rule and verify:gate area mapping)`, route: `inline`): Implement `scripts/quality/sidecar-lint.mjs`, wire `no-unchecked-sidecar-start` in `verify-design.mjs` and `gate.config.json`, add `plugin-runtime-and-sidecars` area mapping in `gate.config.json`, and add RED -> GREEN coverage in `scripts/quality/quality.test.mjs`.
- [x] **T4** (`S1`–`S5`, Risk: `item 3 (cross-cutting Tier 3 Rust + TS + IPC + Desktop CDP verification)`, route: `inline`): Run full verification matrix (Cargo check/tests 20/20 + live host `live_android_cli_device_hub_proxy_smoke` 1/1 + `cargo build --bin kite-code`, `tsc --noEmit`, `vite build`, slice Vitest 146/146, `quality.test.mjs` 47/47, `verify:ipc`, `verify:agent-contracts`, `verify:design`, `audit-references.mjs`, and Desktop CDP E2E `SETTINGS-TASKS-01` 1/1 with `consoleErrors=0, pageErrors=0`).
- [x] **T5** (`S4`, `S5`, Risk: `item 6 (Tier 3 Independent Visual Verifier sign-off across 1366x840 and 960x680 PNGs)`, route: `subagent:review`): Run Independent QA & Visual Verifier in fresh read-only subagents across Round 1 (`thread:f05c03e5-50bd-496b-b30c-b4c5934be37f`) and Round 2 (`thread:4ddc21f8-3ffe-41f8-9e2f-42ef5f629d55`, `APPROVE`), then close out ODD and memory summary.

## Log

- **L1 (2026-12-24)**:
  > "Quiero que investigues por qué sucedió este error donde, bueno, básicamente falló eh, Android CLI, y también no lo estoy viendo instalado en ninguna parte. En los plugins, ni bueno, en ninguna parte."
  > "Okay, claramente tenemos que corregir este error. Y, la idea es que, nos rompamos. Nada, en el futuro. Con respecto a esto de los plugins y demas"
  Root cause verified: commit `2e64885` changed `PluginRuntimeSettings.enable_shared_system_roots` default from `true` to `false` without migrating upgrading users whose `plugin_runtime_state.json` referenced enabled shared-root plugins (`"android-cli-plugin": true`) with no `plugin_runtime_settings.json` on disk; `android_qa.rs:514` swallowed `start_sidecar` errors and unconditionally emitted `android:reveal-device-hub`; `SidecarPanelView.tsx` presented missing/disabled sidecars as red `Crashed` with useless `Retry`; `MarketplacePluginsPillar` gave no preview of detected external host plugins; and `scripts/quality/gate.config.json` lacked both an unchecked-sidecar lint and a `plugin-runtime-and-sidecars` test area mapping.
- **L2 (2026-12-25 — Verification & Verifier Closeout)**:
  - Implemented S1–S5 across `src-tauri/src/plugin_runtime/{availability.rs,availability_tests.rs,types.rs,registry.rs,hooks.rs,commands.rs,mod.rs}`, `src-tauri/src/main.rs`, `src-tauri/src/android_qa.rs`, `src/lib/ipc/pluginRuntime.ts`, `src/components/views/{SidecarPanelView.tsx,SidecarUnavailableState.tsx,useSidecarIframeBridge.ts,sidecar-panel.css,SidecarPanelView.test.tsx}`, `src/components/views/marketplace/{MarketplacePluginsPillar.tsx,MarketplaceView.test.tsx}`, `src/components/views/plugins/plugins.css`, EN/ES i18n bundles, `scripts/quality/{sidecar-lint.mjs,verify-design.mjs,gate.config.json,quality.test.mjs}`, and `scripts/e2e/specs/settings-tasks.e2e.mjs`.
  - Observed passing verification: `verify:ipc` PASS (0 new broken), `verify:design` PASS (0 errors), `verify:agent-contracts` PASS, `quality.test.mjs` 47/47 PASS (including `no-unchecked-sidecar-start`), `audit-references.mjs` CLEAN (0 leaks), `tsc --noEmit` PASS, `vite build` PASS, slice & blast-radius Vitest 146/146 PASS (`SidecarPanelView.test.tsx` 19/19, `MarketplaceView.test.tsx` 12/12, `plugins/*` 49/49, `RightDock.test.tsx` 34/34, `useAppGlobalEvents.test.ts` 20/20, `ThemeVisuals.test.tsx` 12/12), Cargo tests 20/20 PASS (`plugin_runtime::availability::`, `plugin_runtime::registry::`, `plugin_runtime::tests::`, `android_qa::`), live host `live_android_cli_device_hub_proxy_smoke` 1/1 PASS, `cargo build --bin kite-code` PASS, and Desktop CDP E2E `SETTINGS-TASKS-01` 1/1 PASS (`test-results/e2e/2026-12-25T04-43-09-670Z/SETTINGS-TASKS-01`, `consoleErrors=0, pageErrors=0`).
  - Independent QA & Visual Verifier: Round 1 (`thread:f05c03e5-50bd-496b-b30c-b4c5934be37f`) caught singular/plural grammar on `Import 1 external host plugin`, `hooks.rs` migration parity, `android_qa.rs` `ensure_sidecar_http_base` hardening, and missing `shared-roots-optin-card` / `SidecarUnavailableState` captures; Round 2 (`thread:4ddc21f8-3ffe-41f8-9e2f-42ef5f629d55`) caught an E2E repaint occlusion on `09-marketplace-plugins-1366x840.png` and `data-testid="sidecar-close-tab-btn"` parity — after fixing both and re-capturing cleanly, Round 2 Verifier returned **`APPROVE`** with zero remaining slice defects.
  - Pre-existing unrelated branch note: full `verify:gate` (`test-results/quality-gate/2026-12-25T02-37-30-401Z/report.json`) passed `ipc`, `design`, `agent-contracts`, `sanitizer`, `quality-tests`, and `tsc`, but `vitest related` pulled in pre-existing branch-level test drift via `src/lib/ipc/index.ts` (including `src/components/views/chat/session/threadPrefetch.test.ts:85` `tailLimit: 50` vs `DEFAULT_TAIL_LIMIT = 140` from `af39185`), tracked separately outside this slice.
