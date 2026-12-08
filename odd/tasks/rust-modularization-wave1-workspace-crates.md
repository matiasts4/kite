# Rust Backend Modularization — Wave 1 Workspace Crates (`~26.7k LOC`)

Objective: Decompose the `kite-code` Rust binary monolith by extracting five clean, low-coupling subsystems (`kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core` — `~26.7k LOC` total) into standalone workspace library crates under `src-tauri/crates/`, preserving 100% of external IPC contracts, caller paths (via `pub use` re-exports), and test-isolated roaming storage shims, while eliminating the remaining `ctx_cli`/`user_path` `#[path]` duplications in `src-tauri/src/bin/kite.rs`.
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-vt -p kite-templates -p kite-native-agent -p kite-browser-core -p kite-cli-core`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, targeted `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- template_catalog:: native_agent::`, `node --test scripts/quality/quality.test.mjs`, `node --test scripts/clean-artifacts.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher) and does not lower `MAX_HYDRATED_THREADS_IN_MEMORY = 8`.

## Specs

- **S1 — Extract `kite-vt` (`vt_engine/*` + `vt_engine_tests.rs`, `~2.6k LOC`)**:
  - Verbatim:
    > "Ah, okey, en ese sentido, claro, sí me parece achicar el modalito. Más bien llamémosle descomponer o modularizar, ya que eso sería. eh, lo correcto. Y bueno, quiero que continúes con eso, si es que con eso conseguimos mejor rendimiento y demás, claramente tenemos que hacerlo. La idea sería proponer un buen plan ODD. para esto, claramente. Eh y hacerlo con varios subagentes en paralelo, si es que se puede. La idea sería, como te dije, hacerlo bastante, bastante bien, no romper nada, sino que quede todo mucho mejor, más rápido y demás."
    > "Eh, sí, correcto, creo que continuamos completamente."
  - Behavior:
    - Create `src-tauri/crates/kite-vt/` containing `parser.rs`, `screen.rs`, `snapshot.rs`, `types.rs`, `tests.rs`, and the integration tests from `src-tauri/src/vt_engine_tests.rs` (replacing the 1 `crate::terminal::to_base64` test call with `base64::engine::general_purpose::STANDARD.encode`).
    - Promote externally consumed `pub(crate)` items to `pub` so `kite-code` (`terminal/*`, `core_daemon/*`) compiles with zero caller changes via `pub use kite_vt as vt_engine;` in `src-tauri/src/main.rs`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-vt` passes with 0 failures.

- **S2 — Extract `kite-templates` (`template_catalog` domain/stores/catalogs/tests, `~9.9k LOC`)**:
  - Verbatim:
    > "Más bien llamémosle descomponer o modularizar, ya que eso sería. eh, lo correcto."
  - Behavior:
    - Create `src-tauri/crates/kite-templates/` containing `schema.rs`, `mod_schema.rs`, `catalog.rs`, `mod_catalog.rs`, `store.rs`, `mod_store.rs`, `mod_state.rs`, `preview_images.rs`, pure semver helper `is_newer_version`, and all pure domain/store/catalog unit tests.
    - Depend on `kite-exec` (replacing `crate::hidden_exec`) and expose `*_in(roaming_root: &Path, ...)` variants for every default-root store/catalog/preview operation plus `#[cfg(test)]`-isolated crate-local defaults.
    - Keep thin Tauri `commands.rs` (`151` LOC), `mod_commands.rs` (`115` LOC), and roaming-dir test-isolated shims delegating to `kite_templates::*::*_in(&crate::persist::roaming_app_dir(), ...)` in `src-tauri/src/template_catalog/` (plus any `app_state`/command tests) so `kite-code` tests never touch real `%APPDATA%`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-templates` and `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- template_catalog::` pass.
    - `npm run verify:ipc` reports 0 errors on all 18 template/mod commands.

- **S3 — Extract `kite-native-agent` (`native_agent/{types,compaction,providers/*,tools/*}`, `~5.0k LOC`)**:
  - Verbatim:
    > "La idea sería, como te dije, hacerlo bastante, bastante bien, no romper nada, sino que quede todo mucho mejor, más rápido y demás."
  - Behavior:
    - Create `src-tauri/crates/kite-native-agent/` containing `types.rs`, `compaction.rs`, `providers/{mod,anthropic,openai_compat,gemini}.rs`, and `tools/{mod,fs_tools,search_tools,shell_tools}.rs` depending on `kite-exec` and `kite-ctx` (zero `tauri::`, `chat`, or `dispatch` dependencies).
    - Re-export `pub use kite_native_agent::{compaction, providers, tools, types};` from `src-tauri/src/native_agent/mod.rs` while keeping `loop_engine.rs`, `mcp_client.rs`, `transport.rs`, and Tauri commands in `kite-code` with zero caller churn.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-native-agent` and `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- native_agent::` pass.

- **S4 — Extract `kite-browser-core` (`browser_{policy,cdp_dom,discovery}` + `android_policy`, `~4.7k LOC`)**:
  - Verbatim:
    > "hacerlo con varios subagentes en paralelo, si es que se puede."
  - Behavior:
    - Create `src-tauri/crates/kite-browser-core/` containing `policy.rs` (from `browser_policy.rs`), `cdp_dom.rs` (from `browser_cdp_dom.rs`), `discovery.rs` (from `browser_discovery.rs`), and `android_policy.rs` (from `android_policy.rs`).
    - Re-export `pub use kite_browser_core::policy as browser_policy;`, `pub use kite_browser_core::cdp_dom as browser_cdp_dom;`, `pub use kite_browser_core::discovery as browser_discovery;`, and `pub use kite_browser_core::android_policy;` in `src-tauri/src/main.rs` with zero caller churn.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core` passes with 0 failures.

- **S5 — Extract `kite-cli-core` (`ctx_cli`, `user_path`, `sensitive_guard`, `core_wire`, `~4.5k LOC`) & Workspace Integration**:
  - Verbatim:
    > "no romper nada, sino que quede todo mucho mejor, más rápido y demás."
  - Behavior:
    - Create `src-tauri/crates/kite-cli-core/` containing `ctx_cli.rs`, `user_path.rs`, `sensitive_guard.rs`, and `core_wire.rs`, exposing `run_ctx_cli_with_roaming_dir(args: &[String], roaming_dir: &Path) -> i32` alongside `run_ctx_cli(args: &[String]) -> i32`.
    - Replace `#[path = "../ctx_cli.rs"]` and `#[path = "../user_path.rs"]` in `src-tauri/src/bin/kite.rs` with `pub use kite_cli_core::{ctx_cli, user_path};`, and re-export `pub use kite_cli_core::{core_wire, sensitive_guard, user_path};` in `src-tauri/src/main.rs`.
    - Wire all 5 new crates into `src-tauri/Cargo.toml` (`[workspace] members`, `[dependencies]`, `[profile.release.package.<crate>] opt-level = 2`), update `scripts/quality/gate.config.json`, `scripts/clean-artifacts.mjs`, `AGENTS.md`, `src-tauri/src/dispatch/role.rs`, and `.agents/skills/kite-delivery-loop/SKILL.md`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-vt -p kite-templates -p kite-native-agent -p kite-browser-core -p kite-cli-core` passes.
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` passes (`kite-code` + `kite`).
    - `npm run verify:ipc`, `npm run verify:design`, `node --test scripts/quality/quality.test.mjs`, `node --test scripts/clean-artifacts.test.mjs`, and `node .kite/sanitizer/audit-references.mjs --check` pass.
    - Independent Read-Only Sentinel (`antigravity/gemini-4-neon`) returns `APPROVE`.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (re-exported crate::vt_engine contract)`, route: `subagent:gemini-4-hydrogen`): Created `src-tauri/crates/kite-vt/` (`~2.4k LOC`) from `src-tauri/src/vt_engine*` with clean `pub` exports, `base64` test dep, 0 compiler warnings, and `15/15` passing unit/integration tests (`0.01s`).
- [x] **T2** (`S2`, Risk: `item 1 (template/mod roaming storage test isolation), item 3 (crate::template_catalog contract)`, route: `subagent:gemini-4-hydrogen`): Created `src-tauri/crates/kite-templates/` (`~9.7k LOC`) from `src-tauri/src/template_catalog/` pure modules with `*_in(roaming_root: &Path, ...)` APIs, `kite-exec`, pure `is_newer_version`, `expected_sha256` preview cache validation, and `21/21` passing tests (`0.66s`).
- [x] **T3** (`S3`, Risk: `item 3 (re-exported crate::native_agent::{types,compaction,providers,tools} contracts)`, route: `subagent:gemini-4-hydrogen`): Created `src-tauri/crates/kite-native-agent/` (`~4.5k LOC`) from `src-tauri/src/native_agent/{types,compaction,providers,tools}` with `kite-exec`/`kite-ctx` deps and `28/28` passing tests (`2.55s`).
- [x] **T4** (`S4`, Risk: `item 3 (re-exported browser_policy/browser_cdp_dom/browser_discovery/android_policy contracts)`, route: `subagent:gemini-4-hydrogen`): Created `src-tauri/crates/kite-browser-core/` (`~4.4k LOC`) from `browser_policy.rs`, `browser_cdp_dom.rs`, `browser_discovery.rs`, and `android_policy.rs` with `26/26` passing tests (`0.19s`).
- [x] **T5** (`S5`, Risk: `item 3 (bin/kite.rs ctx_cli/user_path and main.rs core_wire/sensitive_guard/user_path contracts)`, route: `subagent:gemini-4-hydrogen`): Created `src-tauri/crates/kite-cli-core/` (`~4.3k LOC`) from `ctx_cli.rs`, `user_path.rs`, `sensitive_guard.rs`, and `core_wire.rs` with `run_ctx_cli_with_roaming_dir` and `16/16` passing tests (`1.25s`).
- [x] **T6** (`S1`–`S5`, Risk: `item 5 (workspace Cargo.toml, main.rs, bin/kite.rs, gate.config.json, clean-artifacts.mjs)`, route: `inline`): Wired all 5 crates in `src-tauri/Cargo.toml` (`[workspace]`, `[dependencies]`, `[profile.release.package.<crate>] opt-level = 2`), updated `main.rs`/`bin/kite.rs`/thin roaming-dir shims (including `gallery_previews_cache_dir()`), deleted all 23 moved monolith source files, updated `gate.config.json`, `quality.test.mjs`, `clean-artifacts.mjs`, `AGENTS.md`, `dispatch/role.rs`, and `kite-delivery-loop/SKILL.md`, and verified `106/106` isolated crate tests (`12s` wall), `30/30` targeted monolith shim tests (`template_catalog::`, `native_agent::`, `dispatch::role::`, `0.66s`), `cargo check --bins` PASS, `verify:ipc` PASS (`0` errors), `verify:design` PASS (`0` errors, `0` warnings), `quality.test.mjs` (`27/27`), `clean-artifacts.test.mjs` (`5/5`), and `audit-references.mjs --check` PASS.
- [x] **T7** (`S1`–`S5`, Risk: `none`, route: `subagent:gemini-4-neon`): Independent Read-Only Sentinel (`antigravity/gemini-4-neon`) returned `APPROVE` with `0` blocking defects; applied non-blocking `gallery_previews_cache_dir()` roaming-dir shim parity in `src-tauri/src/template_catalog/mod.rs` (+ regression assertion in `template_catalog/tests.rs`), removed 6 unused internal wrapper methods in `kite-vt/src/screen.rs` (0 warnings across all 5 crates), re-verified, and closed ODD.

## Log

- **L1 (2026-12-07)**:
  > "Ah, okey, en ese sentido, claro, sí me parece achicar el modalito. Más bien llamémosle descomponer o modularizar, ya que eso sería. eh, lo correcto. Y bueno, quiero que continúes con eso, si es que con eso conseguimos mejor rendimiento y demás, claramente tenemos que hacerlo. La idea sería proponer un buen plan ODD. para esto, claramente. Eh y hacerlo con varios subagentes en paralelo, si es que se puede. La idea sería, como te dije, hacerlo bastante, bastante bien, no romper nada, sino que quede todo mucho mejor, más rápido y demás."
  > "Eh, sí, correcto, creo que continuamos completamente."
  - Dependency-graph audit confirmed 5 completely disjoint, zero-Tauri/low-coupling crates totaling `~26,681 LOC` (`kite-vt` 2,594, `kite-templates` 9,886, `kite-native-agent` 4,963, `kite-browser-core` 4,714, `kite-cli-core` 4,524) suitable for 5 parallel `gemini-4-hydrogen` extraction workers + parent seam wiring + `gemini-4-neon` Sentinel verification.

- **L2 (2026-12-07 — Closed)**:
  - **Extraction results**: Extracted 5 standalone crates (`~25.3k LOC` across 39 `.rs` files) and deleted 23 moved files from `src-tauri/src/`; workspace now hosts `11` library crates (`~65.2k LOC`) and `kite-code` monolith dropped to `~296.8k LOC` (`324` files). Eliminated `#[path = "../ctx_cli.rs"]` and `#[path = "../user_path.rs"]` duplication in `src-tauri/src/bin/kite.rs`.
  - **Verification**:
    - `cargo test --offline --manifest-path src-tauri/Cargo.toml -p kite-vt -p kite-templates -p kite-native-agent -p kite-browser-core -p kite-cli-core`: **106 passed, 0 failed** (`12s` wall, 0 warnings across all 5 crates).
    - `cargo test --offline --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 template_catalog:: native_agent:: dispatch::role::`: **30 passed, 0 failed** (`0.66s` runtime).
    - `cargo check --offline --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`kite-code` + `kite`).
    - `verify:ipc`: **PASS** (`0` errors); `verify:design`: **PASS** (`0` errors, `0` warnings); `quality.test.mjs`: **27/27 PASS**; `clean-artifacts.test.mjs`: **5/5 PASS**; `audit-references.mjs --check`: **PASS**.
    - Independent Sentinel (`antigravity/gemini-4-neon`): **APPROVE** (`0` blocking defects).
  - Risk: item 1 (template/mod/preview roaming-dir test isolation via thin shims in `template_catalog/mod.rs` — verified by `30/30` monolith shim tests + `21/21` `kite-templates` tests), item 3 (re-exported module contracts across `main.rs`, `bin/kite.rs`, `native_agent/mod.rs` — verified by `cargo check --bins`, `verify:ipc`, and Sentinel audit), item 5 (workspace `Cargo.toml`, `gate.config.json`, `clean-artifacts.mjs` — verified by `quality.test.mjs` `27/27` and `clean-artifacts.test.mjs` `5/5`).
