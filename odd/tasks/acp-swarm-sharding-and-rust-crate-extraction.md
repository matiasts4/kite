# ACP Swarm Sharding, Rust Peak RAM Tuning & Pure-Rust Workspace Crate Extraction

Objective: Fix Swarm ACP daemon shard splitting so Swarm workers multiplex onto shared `agy.exe` tiers (~880 MB RAM savings), cap `rustc.exe` dev/test peak memory (`codegen-units = 32`) with strict agent guardrails against monolith `cargo test --workspace`, and extract four pure-Rust subsystems (`kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`) into standalone workspace crates to cut Rust compile/test time and eliminate `bin/kite.rs` `#[path = ...]` duplication. Keep frontend `MAX_HYDRATED_THREADS_IN_MEMORY = 8` untouched.
Branch: `feat/agents-platform-v4`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec -p kite-acp -p kite-show -p kite-tickets`, targeted `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code ...`, `cargo check --manifest-path src-tauri/Cargo.toml --bin kite`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`TitleBar.tsx` mode switcher) and does not lower `MAX_HYDRATED_THREADS_IN_MEMORY` (`8`).

## Specs

- **S1 — ACP Swarm Sharding Environment Scrubbing (`antigravity_acp.rs`)**:
  - Verbatim:
    > "Por lo que vi, mira, hay un proceso de rust que llegó a consumir. Unos cinco gigabytes. Durante un momento. Bastante, la verdad. Eh bueno, como sabes, también estamos intentando mejorar y corregir el uso excesivo de los test. Al momento de, no lo sé, compilar o crear nuevas funcionalidades. Entonces, también es un punto que abordar."
    > "Okey, no, no creo que sea lo mejor bajar de 8 a 4 ya que, aproximadamente lo más que yo uso son 6. Pero si es que lo bajamos más, estaría chocando. Con lo que yo hago, así que esa parte de bajar de 8 a 4, no lo hagamos, sino que continuamos con los demás. Con las demás cosas que me comentabas. Con todo lo demás."
  - Behavior:
    - Add `"KITE_SUBAGENT_ROLE"`, `"KITE_SWARM_MEMBER"`, and `"KITE_ROLE"` to both `AGY_PER_THREAD_ENV_KEYS` and `AGY_EXTRA_STRIP_ENV_KEYS` in `src-tauri/src/chat/persistent/antigravity_acp.rs` (updating the `shared_daemon_env` doc comment).
    - Because per-session role/member identity is already forwarded via HTTP MCP headers (`X-Kite-Role`, `X-Kite-Swarm-Member`) in `antigravity_acp.rs`, excluding these keys from `compute_env_fingerprint()` and scrubbing them in `shared_daemon_env()` allows distinct Swarm workers in the same tier to share one pooled `agy.exe` shard (up to `DEFAULT_AGY_MAX_SESSIONS_PER_SHARD = 5`) instead of spawning `1` `agy.exe` (~220 MB) per worker, while preventing Worker #1's role/member env from leaking into sibling sessions.
    - Preserve `MAX_HYDRATED_THREADS_IN_MEMORY = 8` in `src/components/views/chat/useChatSession.ts` without modification.
  - Checks:
    - Unit tests in `src-tauri/src/chat/persistent/antigravity_acp.rs` proving (a) 5 Swarm workers with distinct `KITE_SWARM_MEMBER`, `KITE_SUBAGENT_ROLE`, `KITE_ROLE`, and `KITE_THREAD_ID` compute identical `compute_env_fingerprint` and `pool_key_for_tier` values per tier, and (b) `shared_daemon_env` strips all three keys while preserving `KITE_THREAD_MODE=1` and `KITE_MULTIPLEXED_DAEMON=1`.

- **S2 — Cargo Dev/Test Peak RAM Tuning, Agent Guardrails & Quality Gate Crate Routing**:
  - Verbatim:
    > "Por lo que vi, mira, hay un proceso de rust que llegó a consumir. Unos cinco gigabytes. Durante un momento. Bastante, la verdad. Eh bueno, como sabes, también estamos intentando mejorar y corregir el uso excesivo de los test."
  - Behavior:
    - Configure `codegen-units = 32` under `[profile.dev]` in `src-tauri/Cargo.toml` (inherited by `[profile.test]`), reducing concurrent LLVM codegen units inside a single `rustc.exe` process from default `256` to `32`.
    - Reinforce `AGENTS.md`, `src-tauri/src/dispatch/role.rs` (all writable & sentinel roles), and `.agents/skills/kite-delivery-loop/SKILL.md` to explicitly forbid agents (including review, Sentinel, and commit agents) from running `cargo test --workspace` or unfiltered `cargo test` on the `kite-code` monolith; mandate `cargo check --manifest-path src-tauri/Cargo.toml --bins` for compile checks, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` for workspace crates, and `--bin kite-code <module>::` only for touched monolith modules.
    - Update `scripts/quality/verify-gate.mjs` and `scripts/quality/gate.config.json` so changed `src-tauri/crates/<crate>/**` paths auto-route to `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>`, `show-canvas` and `tasks-and-tickets` areas cover `kite-show` and `kite-tickets`, and the nonexistent `--lib` fallback in `verify-gate.mjs` becomes `cargo check --manifest-path src-tauri/Cargo.toml --bins`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::role::`
    - `node --test scripts/quality/quality.test.mjs`
    - Measured `rustc.exe` peak Private/WorkingSet RAM during targeted `cargo test` vs prior `5.79 GB` baseline.

- **S3 — Extract Pure-Rust Crates `kite-exec` and `kite-acp`**:
  - Verbatim:
    > "continuamos con los demás. Con las demás cosas que me comentabas. Con todo lo demás. Eh, puedes utilizar varios subagentes para implementar. Utilizando Gemini cuatro hidrogen. Y para revisar, utiliza el neón, Gemini cuatro neón. Si hay que corregir, luego ya utilizas el neón. Pero para implementar, utiliza cuatro hidrógeno."
  - Behavior:
    - Extract `src-tauri/src/hidden_exec.rs` (`std`-only, zero external crate dependencies, Win32 `SW_HIDE` + Job Object console-free execution) into `src-tauri/crates/kite-exec/src/lib.rs`, re-exporting `pub use kite_exec as hidden_exec;` in `src-tauri/src/main.rs` and `src-tauri/src/bin/kite.rs` (eliminating `#[path = "../hidden_exec.rs"]` duplication).
    - Extract pure-Rust ACP protocol modules (`src-tauri/src/acp/types/*`, `src-tauri/src/acp/stream.rs`, `src-tauri/src/acp/tests.rs`) and the pure `std`-only `<SYSTEM_MESSAGE>` sanitizer (`SanitizedChatText`, `sanitize_chat_text_with_state`, `sanitize_chat_text` from `src-tauri/src/chat/threads.rs`) into `src-tauri/crates/kite-acp/` (`serde` + `serde_json` only).
    - Keep `src-tauri/src/acp/accounts.rs` and `#[tauri::command] pub fn list_provider_mcp_servers` in `kite-code`, re-exporting `kite_acp::{sanitize, stream, types}` and `kite_acp::stream::*` / `kite_acp::types::*` from `src-tauri/src/acp.rs` and re-exporting `SanitizedChatText` / `sanitize_chat_text_with_state` / `sanitize_chat_text` in `src-tauri/src/chat/threads.rs` for zero caller churn.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec`
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-acp`
    - `npm run verify:design` (`0` `no-unhidden-rust-command` errors across `src-tauri/` and `src-tauri/crates/`).

- **S4 — Extract Pure-Rust Crates `kite-show` and `kite-tickets` & Eliminate `bin/kite.rs` `#[path]` Duplication**:
  - Verbatim:
    > "continuamos con los demás. Con las demás cosas que me comentabas. Con todo lo demás."
  - Behavior:
    - Extract `src-tauri/src/show_canvas/{types,validation,page_export,store}.rs` and pure store/validation/export tests into `src-tauri/crates/kite-show/` (depending on `serde`, `serde_json`, `uuid`, and `kite-exec` for `SW_HIDE` `run_in_dir`), keeping thin Tauri `commands.rs` (+ `read_local_image_data_url` command test) and a test-isolated `store` shim delegating default-root calls to `kite_show::store::*_in(&crate::persist::roaming_app_dir().join("show"), ...)` in `src-tauri/src/show_canvas/`.
    - Extract `src-tauri/src/tickets/{document,storage,mcp}.rs` and pure document/storage/mcp tests into `src-tauri/crates/kite-tickets/` (depending on `serde`, `serde_json`, `uuid`), providing both `*_in(base_dir: &Path, ...)` APIs and `#[cfg(test)]`-isolated default roaming paths, while keeping thin Tauri `commands.rs` (and any command-specific tests) plus a test-isolated `storage` shim delegating to `kite_tickets::storage::*_in(&crate::persist::roaming_app_dir(), ...)` in `src-tauri/src/tickets.rs`.
    - Replace all 7 `#[path = "../../tickets/..."]` and `#[path = "../../show_canvas/..."]` duplicate module compilations in `src-tauri/src/bin/kite.rs` with `pub use kite_tickets as tickets;` and `pub use kite_show as show_canvas;`.
    - Wire `crates/kite-exec`, `crates/kite-acp`, `crates/kite-show`, and `crates/kite-tickets` into `[workspace] members` and `[dependencies]` of `src-tauri/Cargo.toml`.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-show -p kite-tickets`
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code show_canvas:: tickets::`
    - `cargo check --manifest-path src-tauri/Cargo.toml --bin kite`
    - `npm run verify:ipc` and `npm run verify:design`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 3 (shared ACP daemon env scrubbing & role prompts)`, route: `subagent:gemini-4-hydrogen`): Scrub `KITE_SUBAGENT_ROLE`, `KITE_SWARM_MEMBER`, and `KITE_ROLE` in `antigravity_acp.rs` with sharding/scrubbing unit tests, and reinforce monolith `cargo test --workspace` guardrails in `src-tauri/src/dispatch/role.rs`, `AGENTS.md`, and `.agents/skills/kite-delivery-loop/SKILL.md`.
- [x] **T2** (`S3`, Risk: `item 3 (re-exported crate::hidden_exec, crate::acp, sanitize_chat_text contracts)`, route: `subagent:gemini-4-hydrogen`): Extract `src-tauri/crates/kite-exec/` and `src-tauri/crates/kite-acp/` and update `src-tauri/src/main.rs`, `src-tauri/src/acp.rs`, and `src-tauri/src/chat/threads.rs` re-exports without breaking callers.
- [x] **T3** (`S4`, Risk: `item 1 (tickets/show roaming storage isolation in tests), item 3 (crate::show_canvas, crate::tickets, bin/kite.rs contracts)`, route: `subagent:gemini-4-hydrogen`): Extract `src-tauri/crates/kite-show/` and `src-tauri/crates/kite-tickets/`, wire test-isolated shims in `kite-code`, and replace `bin/kite.rs` `#[path = ...]` duplications with workspace crate imports.
- [x] **T4** (`S2`, `S3`, `S4`, Risk: `item 5 (Cargo.toml workspace/profile & quality gate routing)`, route: `inline`): Wire all 4 crates + `[profile.dev] codegen-units = 32` in `src-tauri/Cargo.toml` and update `scripts/quality/verify-gate.mjs` and `scripts/quality/gate.config.json`.
- [x] **T5** (`S1`–`S4`, Risk: `none`, route: `inline`): Run isolated fast crate tests (`kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`), targeted `kite-code` tests with measured `rustc.exe` peak RAM & elapsed time, `cargo check --bin kite`, `node --test scripts/quality/quality.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check`.
- [x] **T6** (`S1`–`S4`, Risk: `none`, route: `subagent:gemini-4-neon`): Independent read-only Sentinel review via `antigravity/gemini-4-neon` (plus Neon-executed fixes & re-verification if any finding arises) and ODD closeout.

## Log

- **L1 (2026-12-06)**:
  > "Por lo que vi, mira, hay un proceso de rust que llegó a consumir. Unos cinco gigabytes. Durante un momento. Bastante, la verdad. Eh bueno, como sabes, también estamos intentando mejorar y corregir el uso excesivo de los test. Al momento de, no lo sé, compilar o crear nuevas funcionalidades. Entonces, también es un punto que abordar."
  > "Okey, no, no creo que sea lo mejor bajar de 8 a 4 ya que, aproximadamente lo más que yo uso son 6. Pero si es que lo bajamos más, estaría chocando. Con lo que yo hago, así que esa parte de bajar de 8 a 4, no lo hagamos, sino que continuamos con los demás. Con las demás cosas que me comentabas. Con todo lo demás. Eh, puedes utilizar varios subagentes para implementar. Utilizando Gemini cuatro hidrogen. Y para revisar, utiliza el neón, Gemini cuatro neón. Si hay que corregir, luego ya utilizas el neón. Pero para implementar, utiliza cuatro hidrógeno."
- **L2 (2026-12-06 — Verification & Neon Sentinel Closeout)**:
  - Implemented `T1`–`T3` via 3 parallel `antigravity/gemini-4-hydrogen` workers (`antigravity_acp.rs` + `role.rs`/docs, `kite-exec` + `kite-acp`, `kite-show` + `kite-tickets` + `bin/kite.rs`) and wired `T4` (`src-tauri/Cargo.toml` + `scripts/quality/`).
  - Sentinel Round 1 (`antigravity/gemini-4-neon`): `REJECT` with 2 blocking findings:
    1. `S4`: `crate::tickets::mcp::*` bypassed `crate::persist::roaming_app_dir()` under `kite-code` tests because `kite-tickets` compiles with `cfg(test) == false` as a dependency.
    2. `S2`: `verify-gate.mjs` skipped `-p <crate>` for unmapped workspace crates on mixed Rust diffs where `cargoFilters.size > 0` (plus advisories for `bin/kite.rs` emitting `bin::` and `--all` `scanDirs` missing `src-tauri/crates`).
  - Post-review fixes executed via `antigravity/gemini-4-neon` (`kite-tickets/src/mcp.rs` `*_in`, `src-tauri/src/tickets.rs` thin `pub mod mcp` shim + isolation test, `verify-gate.mjs` unconditional crate scan + `bin` skip + `scanDirs`, `quality.test.mjs` mixed-diff & `bin/kite.rs` tests).
  - Observed passing checks after final edits:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec -p kite-acp -p kite-show -p kite-tickets`: **42 passed, 0 failed** (`kite-acp` 19, `kite-exec` 9, `kite-show` 6, `kite-tickets` 8; warm uncontended 4-crate run: `6.43s` total, `0` warnings).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`cargo check --bin kite` warm: `7.6s`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::persistent::antigravity_acp:: dispatch::role:: show_canvas:: tickets:: chat::threads::`: **49 passed, 0 failed** (`2.88s` runtime) + post-fix `tickets::`: **3 passed, 0 failed** (`0.06s`, including `handle_mcp_tool_call_persists_into_isolated_roaming_app_dir`).
    - Measured `rustc.exe` peak RAM during monolith `kite-code --test` compilation with `codegen-units = 32`: `4.32 GB` Priv (`3.60 GB` WS) on cold rebuild and `5.39 GB` (`5,515 MB`) Priv (`4.53 GB` WS) on full incremental `--test` rebuild vs `5.79 GB` Priv baseline — confirming `codegen-units = 32` helps modestly while real multi-GB relief comes from keeping edits/tests in extracted workspace crates (`6.4s`) and enforcing agent guardrails against monolith `--workspace` test runs.
    - `node --test scripts/quality/quality.test.mjs`: **26/26 PASS** (`349 ms`).
    - `npm run verify:ipc`: **PASS** (`1405 ms`, zero broken IPC contracts).
    - `npm run verify:design`: **PASS** (`113` files, `0` errors, `0` warnings).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`729 ms`).
    - Confirmed `MAX_HYDRATED_THREADS_IN_MEMORY = 8` preserved in `src/components/views/chat/useChatSession.ts:86`.
  - Sentinel Round 2 (`antigravity/gemini-4-neon`): **PASS** (`0` blocking findings). Closed `T1`–`T6 [x]`.
