# Toggleable Forensic Telemetry Flight Recorder (`kite audit`)

- **Slug**: `forensic-telemetry-flight-recorder`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-cli-core/Cargo.toml`, `src-tauri/crates/kite-cli-core/src/{lib.rs,audit_telemetry/*}`, `src-tauri/src/bin/kite.rs`, `src-tauri/src/chat/runtime/{context_pipeline.rs,thread_compaction_ipc.rs,auto_compaction.rs}`, `src-tauri/src/workspace_backend/{kite_space.rs,native_git.rs,spaces_ipc.rs}`
- **Scope Tier**: Tier 3 (Cross-binary Rust telemetry recorder + read-only multi-DB forensic report CLI across `kite-code` and `kite` companion CLI)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — exposed strictly as a local CLI command (`kite audit`) with zero MCP tool schema additions (zero Turn-0 token overhead), zero prompt compilation (`agent_mind/`) changes, and zero policy, routine, ESTOP, or bundled skill changes.`
- **Risk**: `item 1 (new isolated disposable SQLite database ~/.kite/audit-telemetry.db and toggle config ~/.kite/audit-telemetry.json; zero mutations to kite.sqlite, ctx.db, or kite-space state.db), item 3 (new additive kite audit CLI subcommand and internal recorder hooks in compaction and workspace backend modules), item 4 (lock-free AtomicBool disabled fast-path, mtime-cached toggle reload across processes, and WAL SQLite concurrent event writes), item 5 (adds already-locked workspace rusqlite dependency to kite-cli-core/Cargo.toml), item 6 (deterministic Rust unit/integration tests covering zero-overhead OFF path, quota calibration math, compaction tracking, KiteSpace tracking, and CLI report output)`
- **Test runner**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1 audit_telemetry::`
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 context_pipeline:: thread_compaction_ipc:: workspace_backend::`
  - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Protected Zones & Non-Goals

- **Protected Zones**: Does NOT touch any Desktop UI views, shell chrome, `SystemResourcePopover`, `UsageDashboardModal`, `StatusBar`, or `WindowCaptionOverlay`.
- **Non-Goals**:
  - Does NOT add any visible UI dashboard, sidebar tab, popover, or mini-mod (explicitly hidden, diagnostic-only tool for user + agent review).
  - Does NOT add a new MCP tool (prevents permanent Turn-0 prompt token overhead).
  - Does NOT introduce any background polling timers or threads (strictly discrete event-driven writes).
  - Does NOT modify `kite-space-core` (`C:\Users\PC\Desktop\Proyectos\kite-space` stays 100% standalone with zero upward dependencies).
  - Does NOT mutate existing production databases (`kite.sqlite`, `ctx.db`, or `.git/kite-space/state.db`).

---

## Specs

### S1 — Zero-Overhead Toggleable Isolated Flight Recorder & CLI Controls (`kite audit on|off|status|clear`)
- Verbatim:
  > "Okey, realmente, eh para lo que lo quiero usar es para que tú puedas analizarlo un poco más a detalle. Todo, lo que sería como el rendimiento y demás. No es que yo quiera estarlo revisando cada vez como un monitor de banquetes o como un monitor de rendimiento. Eh, sino que algo distinto. Y bueno, no tiene por qué quedar habilitado para siempre. Quiero decir, tener esto. Supongo que consumirá un poco. El, estar monitoreando todo. Entonces, la idea es como, tenerlo para nosotros, para ir analizando. Qué tan bien va funcionando todo. Y bueno, cuando ya, no tengamos más, margen de mejora quizás, lo deshabilitamos. Pero la idea no es como que quede a la vista."
  > "si opcion 1"
- Behavior:
  - Store toggle state in `~/.kite/audit-telemetry.json` (`{ "enabled": bool, "updatedAtMs": i64 }`, overridable by `KITE_AUDIT_TELEMETRY=0|1` and `KITE_AUDIT_DB_PATH` / `KITE_AUDIT_CONFIG_PATH` for hermetic testing).
  - Store all diagnostic audit events in one isolated, disposable WAL SQLite database: `~/.kite/audit-telemetry.db` (`compaction_audit_events`, `space_audit_events`, `audit_meta`).
  - Gate every recorder call behind an in-process cached `AtomicBool` refreshed lazily (e.g., at most every 5s via cheap config file `mtime` check so toggling `kite audit off` takes effect in a running `kite-code` process without restarting). When disabled, recorder calls return immediately with **zero** SQLite opens, **zero** disk writes, and **zero** allocations.
  - Expose `kite audit on`, `kite audit off`, `kite audit status`, and `kite audit clear [--yes]` via `src-tauri/src/bin/kite.rs` -> `kite_cli_core::audit_telemetry::cli`. `clear` cleanly deletes `~/.kite/audit-telemetry.db` (`-wal`/`-shm`) without touching `kite.sqlite`, `ctx.db`, or `state.db`.
- Checks:
  - Unit tests in `kite-cli-core` verifying: (a) when disabled, recording compaction/space events never creates or opens `audit-telemetry.db`; (b) toggling `on -> record -> off -> record` persists only enabled-window events; (c) `clear` removes the isolated DB cleanly and leaves sibling files intact.

### S2 — Real Consumption vs Calibrated Real Quota Savings Correlator (`kite audit report`)
- Verbatim:
  > "De las autocompectaciones que se hacen de lo del compresor de contexto o nuestra herramienta de contexto básicamente. kitectx Y de todas las técnicas que utilizamos mira, lo que quiero prácticamente es dejar un poco en evidencia qué tan bien están funcionando nuestros sistemas. Cuánto es el ahorro real. Em p.ej., cuánto nos ahorramos en porcentaje de cuota, pero realmente. Y cuánto es lo que consumimos, también."
- Behavior:
  - Implement read-only multi-DB correlation in `kite-cli-core` reading:
    1. `kite.sqlite` (`turn_usage_ledger`, `quota_delta_ledger`) — auto-resolving active production/dev roaming path (preferring existing/most-recently-modified `kite.sqlite`, overridable via `--kite-db <path>` and disclosed verbatim in report header).
    2. `ctx.db` (`kite_ctx::store_split::resolved_ctx_db_path()`, overridable via `--ctx-db <path>`) — `ledger_events`, `cache_ledger_lines`, `cache_ledger_folds`, `browser_cost_runs`, `loop_guard_events`, `tool_prune_applied`, `repo_env_facts`.
    3. `~/.kite/audit-telemetry.db` (overridable via `--audit-db <path>`).
  - Report **Real Consumption** over the requested window (`--days N`, default `7`, or `--all`):
    - Per-provider and per-origin (`manual | subagent | swarm | routine | autonomous`) tokens (`input`, `cached`, `output`, `total`, `effective_tokens = input + 0.1*cached + 5.0*output`), cache-hit `%`, exact vs estimated turn counts, cost USD, duration, and observed real subscription quota burn (`SUM(delta_pct)` from `quota_delta_ledger`).
  - Report **Empirical Quota Calibration** per provider (zero hardcoded `5_000_000` constants):
    - From attributed turns overlapping positive `quota_delta_ledger` windows (`delta_pct >= 0.05`), compute `observed_effective_tokens_per_1pct = SUM(effective_tokens) / SUM(quota_delta_pct)` and classify calibration quality honestly: `CALIBRATED` (`>= 3` delta windows & `>= 1.0%` observed delta), `LOW_SAMPLE` (`> 0` deltas below threshold), or `UNCALIBRATED` (`0` deltas).
  - Report **Real `kite-ctx` Savings & Calibrated Quota Saved**:
    - Gross tokens saved, CCR retrieved tokens, mechanism overhead tokens, and **Net tokens saved**.
    - Per-technique/feature breakdown (`read_cache`, `batch_search`, `outline`, `read_slices`, `run_checks`, `hermetic`, `ccr`, `browser`, `epistemic`, etc.) and KV-cache grand ledger (`cacheHitPct`, `compRepayTokens`, `ttlRepayTokens`, `foldPaybackRatio`, top cache-miss cause).
    - True input reduction ratio: `net_saved / (actual_input + net_saved)`.
    - Calibrated conservative (`1x` input) real quota `%` saved per calibrated provider (`net_saved_for_provider / observed_effective_tokens_per_1pct`), counterfactual `would_have_consumed_pct = consumed_pct + saved_pct`, and `quota_reduction_pct = saved_pct / would_have_consumed_pct`; emit `N/A (uncalibrated)` when calibration data is absent.
- Checks:
  - Differential unit tests with synthetic SQLite fixtures verifying exact calibration math, `CALIBRATED` vs `LOW_SAMPLE` vs `UNCALIBRATED` labels, zero division-by-zero on empty DBs, CCR/overhead deduction, and missing-DB graceful degradation.

### S3 — Compaction Lifecycle Audit & Post-Compaction Effectiveness Tracking
- Verbatim:
  > "De las autocompectaciones que se hacen de lo del compresor de contexto o nuestra herramienta de contexto básicamente... Cuándo se ejecutó. Cuáles fueron las... el rendimiento."
- Behavior:
  - Record one append-only row in `compaction_audit_events` whenever any compaction settles, backfills, skips, or fails across:
    - `src-tauri/src/chat/runtime/context_pipeline.rs` (`finalize_active_native_boundary`, `on_turn_settled`, Claude `get_context_usage` backfill).
    - `src-tauri/src/chat/runtime/thread_compaction_ipc.rs` (`compact_thread_context_with_trigger` for both `compacted` and `skipped` no-ops).
    - `src-tauri/src/chat/runtime/auto_compaction.rs` (auto-compaction deterministic fallback and failure paths).
  - Persist: `event_id`, `thread_id`, `provider`, `model`, `trigger` (`manual | auto | idle`), `engine` (`native | kite_ctx | native_fallback_kite_ctx`), `outcome` (`compacted | skipped | failed`), `tokens_before`, `tokens_after`, `tokens_freed`, `reduction_pct`, `post_token_source`, `duration_ms`, `masked_tool_outputs`, `dropped_reasoning_blocks`, `error_reason`, `created_at_ms`.
  - In `kite audit report`, summarize total compactions by trigger/engine/outcome, median/p95 reduction `%` and duration, recent compaction events timeline, and **Post-Compaction Turn Impact** (comparing avg `input_tokens`, `effective_tokens`, and `cache_hit_pct` of up to 3 turns before vs 3 turns after each compaction in `turn_usage_ledger`).
- Checks:
  - Rust unit tests proving native compaction, deterministic `kite-ctx` compaction, skipped no-ops, and failed compactions each write exact rows when enabled (and zero rows when disabled), plus before-vs-after post-compaction correlation math in `report`.

### S4 — KiteSpace (and Native Git) Execution & Performance Tracking
- Verbatim:
  > "Lo mismo con eh, nuestro versión de Space. Básicamente también quiero poder trackearlo bien. Cuando se ejecutó. Cuáles fueron las... el rendimiento. Todo ese tipo de cosas."
- Behavior:
  - Instrument `src-tauri/src/workspace_backend/{kite_space.rs, native_git.rs, spaces_ipc.rs}` (keeping `kite-space-core` completely untouched and standalone) to record rows into `space_audit_events` for: `begin`, `land`, `abort`, `sync_peer`, `check_overlap`, `inspect_peer`, `pool_warm`.
  - Persist: `event_id`, `backend` (`kite_space | native_git`), `operation`, `origin` (`solo | subagent | swarm | campaign | routine | mandate`), `tx_id`, `repo_key`, `duration_ms`, `reused_warm_slot` (`Option<bool>`), `strategy`, `outcome` (`ok | conflict | dirty_preserved | noop | error`), `files_changed`, `dirty_files`, `path_overlaps`, `contract_overlaps`, `symbol_conflicts`, `public_deltas`, `slot_recycled`, `error_code`, `created_at_ms`.
  - In `kite audit report`, output:
    - Execution counts by operation and origin, warm-pool hit rate (`%` of `begin` calls reusing a warm slot), latency `p50` / `p95` / `max` (ms) broken down by operation and `warm` vs `cold`, plus side-by-side comparison vs `native_git` when recorded.
    - Landing success rate, conflict count, dirty-preserved count, slot recycling rate, early `path_overlaps` / `contract_overlaps` / `symbol_conflicts` / `public_deltas` caught, and recent Space execution timeline.
- Checks:
  - Rust unit tests in `workspace_backend::` verifying `KiteSpaceWorkspaceBackend` (`provision`, `sync_peer`, `check_overlap`, `land`, `release_clean`) and `NativeGitBackend` emit accurate timed `space_audit_events` when enabled and zero writes when disabled, plus report percentile & warm-hit aggregation tests.

### S5 — Forensic Report Formats (`md` / `json`) & Automated Improvement Signals
- Verbatim:
  > "Quiero trackearlo un poco de mejor manera, para po, luego poder revisar contigo. Y ver puntos de mejora claramente."
- Behavior:
  - Support `kite audit report [--days N | --all] [--format md|json] [--provider <p>] [--kite-db <path>] [--ctx-db <path>] [--audit-db <path>]`.
  - Markdown output (`--format md`, default) is compact, structured, and immediately consumable by an agent or human in chat, ending with a deterministic **Improvement Signals & Anomalies** section flagging real data-backed issues (e.g., low cache-hit providers `< 50%`, high autonomous burn share, high `kite-ctx` CCR/overhead drag, compactions with failure/skip spikes or post-compaction token regression, KiteSpace cold-spawn rate `> 30%` or slow `begin`/`land` p95 outliers, uncalibrated quota providers).
  - JSON output (`--format json`) returns the full typed forensic report object for scripted or multi-window diffing.
  - Enable `kite audit on` upon implementation closeout and run an initial live baseline report against local `kite.sqlite` and `ctx.db`.
- Checks:
  - Unit tests covering both `--format md` and `--format json` output structure and signal threshold triggers, plus live verification of `kite audit status`, `kite audit on`, and `kite audit report --days 7`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (new isolated audit-telemetry.db & config), item 3 (new kite audit CLI), item 4 (AtomicBool + mtime toggle & SQLite WAL), item 5 (rusqlite dep in kite-cli-core)`, route: `subagent:backend`): Add `rusqlite` to `kite-cli-core/Cargo.toml`, implement `audit_telemetry/{mod.rs, config.rs, store.rs, cli.rs}` with zero-overhead `OFF` fast-path and `on|off|status|clear` subcommands, wire `kite audit` in `src-tauri/src/bin/kite.rs`, and pass RED->GREEN unit tests in `kite-cli-core`.
- [x] **T2** (`S2`, `S5`, Risk: `item 3 (read-only cross-DB schema readers for kite.sqlite and ctx.db), item 6 (calibration math & multi-DB tests)`, route: `subagent:backend`): Implement `audit_telemetry/{report_types.rs, report_quota.rs, report_render.rs}` reading `kite.sqlite` + `ctx.db` read-only with real empirical quota calibration (`CALIBRATED|LOW_SAMPLE|UNCALIBRATED`), net `kite-ctx` savings by technique, KV-cache grand ledger summary, and `kite audit report [--days|--all] [--format md|json]` with RED->GREEN synthetic fixture tests.
- [x] **T3** (`S3`, Risk: `item 3 (compaction lifecycle recorder hooks), item 4 (thread-safe recording after lock release)`, route: `subagent:backend`): Instrument `context_pipeline.rs`, `thread_compaction_ipc.rs`, and `auto_compaction.rs` to record `compaction_audit_events` (native, deterministic `kite-ctx`, skipped, failed, fallback) without holding `threads()` locks, and add compaction summary + 3-turn before/after impact correlation to `kite audit report` with RED->GREEN Rust tests.
- [x] **T4** (`S4`, Risk: `item 3 (workspace_backend instrumentation preserving standalone kite-space-core), item 6 (KiteSpace + Native Git telemetry tests)`, route: `subagent:backend`): Instrument `workspace_backend/{kite_space.rs, native_git.rs, spaces_ipc.rs}` to record timed `space_audit_events` (latencies, warm/cold, overlaps, semantic symbol conflicts, outcomes) and add KiteSpace vs Native Git percentile/warm-hit/conflict analytics & timeline to `kite audit report` with RED->GREEN Rust tests.
- [x] **T5** (`S5`, Risk: `item 6 (full cross-binary verification, gates & initial baseline run)`, route: `inline`): Add deterministic Improvement Signals synthesis to `kite audit report`, run batched `cargo check --bins`, targeted `kite-cli-core` + `kite-code` tests, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, enable `kite audit on`, run a real baseline `kite audit report --days 7`, and close out ODD + memory.

---

## Log

- **L1 (2026-12-26 — Discovery & Grill Round 1)**:
  > "Mira, me fui corriendo un monitor de todas las herramientas que hemos estado haciendo básicamente. De las autocompectaciones que se hacen de lo del compresor de contexto o nuestra herramienta de contexto básicamente. kitectx Y de todas las técnicas que utilizamos mira, lo que quiero prácticamente es dejar un poco en evidencia qué tan bien están funcionando nuestros sistemas. Cuánto es el ahorro real. Em p.ej., cuánto nos ahorramos en porcentaje de cuota, pero realmente. Y cuánto es lo que consumimos, también. Ese tipo de cosas me gustaría irlas, como, monitoreando de mejor manera. Lo mismo con eh, nuestro versión de Space. Básicamente también quiero poder trackearlo bien. Cuando se ejecutó. Cuáles fueron las... el rendimiento. Todo ese tipo de cosas. Quiero trackearlo un poco de mejor manera, para po, luego poder revisar contigo. Y ver puntos de mejora claramente."
  - Audited existing telemetry: verified `usage_ledger.rs` (`turn_usage_ledger` + `quota_delta_ledger`), hardcoded `5_000_000` constant in `kite-ctx/src/ledger.rs:376`, absence of centralized compaction ledger across `auto_compaction.rs`/`context_pipeline.rs`/`thread_compaction_ipc.rs`, and absence of latency/warm-hit/conflict metrics in `kite-space` `events`.
- **L2 (2026-12-26 — Grill Round 2 & Option 1 Alignment)**:
  > "Okey, realmente, eh para lo que lo quiero usar es para que tú puedas analizarlo un poco más a detalle. Todo, lo que sería como el rendimiento y demás. No es que yo quiera estarlo revisando cada vez como un monitor de banquetes o como un monitor de rendimiento. Eh, sino que algo distinto. Y bueno, no tiene por qué quedar habilitado para siempre. Quiero decir, tener esto. Supongo que consumirá un poco. El, estar monitoreando todo. Entonces, la idea es como, tenerlo para nosotros, para ir analizando. Qué tan bien va funcionando todo. Y bueno, cuando ya, no tengamos más, margen de mejora quizás, lo deshabilitamos. Pero la idea no es como que quede a la vista."
  > "si opcion 1"
  - Locked Option 1: zero-UI, toggleable (`on|off|status|clear`), isolated disposable SQLite `~/.kite/audit-telemetry.db` + `kite audit report` CLI (`md|json`) shared via `kite-cli-core`, zero MCP tool overhead, and `kite-space-core` kept standalone.
- **L3 (2026-12-26 — Implementation, Accuracy Audit & Verification Closeout)**:
  - Implemented `src-tauri/crates/kite-cli-core/src/audit_telemetry/{mod,config,types,store,cli,report_types,report_quota,report_ctx,report_systems,report_signals,report_render,tests}.rs`, wired `kite audit` in `src-tauri/src/bin/kite.rs`, instrumented compactions (`src-tauri/src/chat/runtime/{compaction_audit,compaction_post_tokens,context_pipeline,thread_compaction_ipc}.rs`) and workspace backends (`src-tauri/src/workspace_backend/{space_audit,kite_space,native_git,spaces_ipc}.rs`) without modifying `kite-space-core`.
  - Arithmetic & hygiene audit on first live 7d baseline caught and fixed 4 issues before closeout:
    1. Switched empirical quota calibration denominator from step-crossing-only turns (`1.23M/1%`, 4x quantization bias) to full-window provider `effective_tokens / attributed_quota_pct` (`5.20M eff tok / 1%` on Antigravity).
    2. Normalized non-LLM `ctx.db` callers (`kite`, `powershell`, `pwsh`, `bash`, `cmd`, `shell`, `cli`, `runtime`, `mcp`) to unscoped (`unknown`) so LLM calibration tables stay pure and `ctx_attribution` accurately flags the `58.9%` untagged share.
    3. Fixed `cache_ledger_lines` hit-rate denominator (`cached / input_tokens`, since `input_tokens` already includes `cached_tokens`, correcting `48.8%` -> `95.4%`).
    4. Added `cfg!(test)` isolation guard (`ENV_AUDIT_DB_PATH.is_none()`) in `compaction_audit.rs` and `space_audit.rs` so running `cargo test --bin kite-code` while `kite audit on` is enabled never pollutes `~/.kite/audit-telemetry.db`.
  - Verification observed:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (`kite-code` + `kite`).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1 audit_telemetry::`: 5/5 PASS (`0.33s`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 compaction_audit:: context_pipeline:: thread_compaction_ipc:: space_audit:: workspace_backend::`: 24/24 PASS (`32.26s`); post-guard verification `4/4 PASS` (`8.00s`) leaving `~/.kite/audit-telemetry.db` uncreated (`0` test rows).
    - `npm run verify:ipc`: PASS (`0` new broken contracts).
    - `npm run verify:design`: PASS (`0` errors; all new modules `<= 575` lines).
    - `npm run verify:agent-contracts`: PASS (`0` violations).
    - `node .kite/sanitizer/audit-references.mjs --check`: `[AUDIT CLEAN]` (`327` files).
  - Live 7d baseline (`kite.exe audit report --days 7` against prod `kite.sqlite` + `ctx.db`, `kite audit on` active):
    - `728` turns (`725` exact), `2.27B` total tokens (`436.74M` effective), `94.1%` prompt cache hit, `84.00%` attributed Antigravity quota (`111.00%` raw polls), empirical rate `5.20M eff tok / 1% quota` (`79` delta windows).
    - `kite-ctx`: `16.86M` net saved (`11.2%` fresh-input reduction, `3.24%` conservative 1x calibrated quota saved / `3.70%` counterfactual quota reduction), `KV-Cache Grand Ledger` `95.4%` hit (`1.17B / 1.23B`, `26.47M` `ttl_repay`, top cause `seam`).
    - Top live improvement signals flagged: `subagent_churn` (`1.07` turns/thread across `187` subagent threads = `15.5%` of effective burn) and `ctx_attribution` (`58.9%` / `9.93M` net saved tokens lacking provider tag).
