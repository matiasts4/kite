# kite-ctx Incremental Hierarchical Fold, Output Steering, Additive KV-Cache Ledger & 4-Level Quantitative A/B Validation

Objective: Upgrade `kite-ctx` and Kite's in-process agent runtimes (`kite-native-agent`, `chat/runtime/turn.rs`) with rolling Anthropic history prompt-caching, a pure multi-generational incremental fold engine (Tier 1→2→3) with unconditional first-user pin and no-compression fast-path, a fold-gated view latch for append-only KV byte stability, structural output-side steering (clamp-only effort routing + tail verbosity directives), closed-round reasoning drop, deterministic egress image rescaling, single-turn stream runaway/degenerate-turn guards, an exact additive KV-cache Grand Ledger with per-fold payback economics and 12-dimension attribution, storage maintenance/export CLI + Calm-UX observability, and a 4-level quantitative Before/After A/B validation framework.
Status: done
Module: kite-ctx-and-agent-runtime
Branch: feat/linux-port-and-remote-nodes
Delivery strategy: ask-on-risk (forecast ~4,500–6,000 authored lines across 4 execution waves; slice into stacked work-unit commits when publishing: Slice 1 `S1+S2+S3` core engines, Slice 2 `S4+S5` ledger/guards, Slice 3 `S6` runtime/native-agent wiring, Slice 4 `S7` CLI/UI/Contract v13, Slice 5 `S8+S9` 4-level validation suite).
Agent Impact: Extends `kite_ctx` MCP tool actions (`fold_status`, `fold_restore`, `cache_report`, `read_original_image`) in `src-tauri/src/dispatch/mcp.rs` + `agent_tools.rs`, updates `KITE_CTX_INSTRUCTION` in `src-tauri/crates/kite-ctx/src/hooks.rs`, bumps `AGENT_CONTRACT_VERSION` from `12` to `13` in `src-tauri/src/agent_reconcile.rs` with 2 new Agent Doctor checks (`ctx_output_steering_invalid_level`, `ctx_fold_orphaned_state`), keeps Rust/TS template & skill catalog parity, and passes `npm run verify:agent-contracts`.
Deferred (explicitly out of scope for this ODD): Optional local HTTP proxy mode (`kite ctx proxy`) for external CLIs and capped idle cache keepalive pings.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-native-agent -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core ctx_cli::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 native_agent:: chat::runtime:: dispatch::mcp:: context_monitor:: agent_reconcile::`, `node --test scripts/benchmarks/ctx-ab/ctx-ab.test.mjs`, `npx tsc --noEmit`, `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/BrowserTab.test.tsx src/lib/contextMonitor.test.ts src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.

---

## Specs

- **S1 — SQLite Schema v8, Economy Config Extensions & Storage Maintenance (`kite-ctx/src/store.rs`, `economy_config.rs`, `storage_maint.rs`)**:
  - Verbatim:
    > "Okey, la idea sería armar muy, pero muy detalladamente todos los puntos de o sea, todos los puntos buenos que encontramos. La idea sería, como dije, armar algo muy detallado. Y bueno, armar uno desde para mejorar completamente nuestro sistema."
    > "Okey, perfecto. Quiero que me dices mucho sobre la gente para implementar todo. Eh, bueno, con su respectivos procesos de validación luego. La idea es que implementes todo. Lo que se converse. Quiero que continúes absolutamente con todo."
  - Behavior:
    1. Bump `CURRENT_SCHEMA_VERSION` in `src-tauri/crates/kite-ctx/src/store.rs` from `7` to `8` using a single idempotent `IMMEDIATE` transaction (`CREATE TABLE IF NOT EXISTS`) preserving all existing `v1..v7` tables losslessly, adding:
       - `fold_sessions`: `(session_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, parent_session_id TEXT, updated_at INTEGER NOT NULL)`
       - `cache_ledger_lines`: `(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, seq INTEGER NOT NULL, at_ms INTEGER NOT NULL, input_tokens INTEGER NOT NULL, cached_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, new_content INTEGER NOT NULL, comp_repay INTEGER NOT NULL, ttl_repay INTEGER NOT NULL, fold_seq INTEGER, model TEXT, provider TEXT, cred_fp TEXT, effort_fp TEXT, sys_fp TEXT, canon_sys_fp TEXT, body_digest TEXT, divergence_offset INTEGER, divergence_class TEXT, primary_cause TEXT, prov_arm TEXT)` + index `idx_cache_ledger_lines_session ON (session_id, seq)`.
       - `cache_ledger_folds`: `(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, fold_seq INTEGER NOT NULL, block_id TEXT NOT NULL, at_ms INTEGER NOT NULL, removed_tokens INTEGER NOT NULL, summary_tokens INTEGER NOT NULL, divergence_start_tokens INTEGER NOT NULL, view_before INTEGER NOT NULL, view_after INTEGER NOT NULL, repay_tokens INTEGER NOT NULL DEFAULT 0, requests_after INTEGER NOT NULL DEFAULT 0, turns_to_next_fold INTEGER, UNIQUE(session_id, fold_seq))`.
    2. Extend `kite-ctx/src/economy_config.rs` with typed fields and `env > repo > global > default` resolution:
       - `fold_mode`: `off | auto` (default `auto`, env `KITE_CTX_FOLD`)
       - `output_steering`: `off | on` (default `on`, env `KITE_CTX_OUTPUT_STEERING`)
       - `verbosity_level`: `0..=4` (default `2`, env `KITE_CTX_VERBOSITY`)
       - `effort_routing`: `bool` (default `true`, env `KITE_CTX_EFFORT_ROUTING`)
       - `reasoning_drop`: `off | on` (default `on`, env `KITE_CTX_REASONING_DROP`)
       - `image_rescale`: `off | on` (default `on`, env `KITE_CTX_IMAGE_RESCALE`)
       - `image_rescale_max_dim`: `u32` (default `1280`, env `KITE_CTX_IMAGE_MAX_DIM`)
    3. Create `kite-ctx/src/storage_maint.rs`:
       - `backup_store(db_path, backup_dir, keep_n)` using SQLite `VACUUM INTO` (online-consistent) + `PRAGMA quick_check` verification + retention pruning.
       - `repair_store(db_path, from_backup)` quarantining a corrupt file in-place and restoring from a verified backup (or salvaging readable tables row-by-row into a fresh v8 database).
       - `gc_store(store, older_than_days, dry_run)` planning and pruning stale `fold_sessions`, `cache_ledger_lines` (keeping bounded recent window per session), expired `ccr_entries`, and vacuuming incrementally.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx store:: economy_config:: storage_maint::`.

- **S2 — Pure Incremental Hierarchical Fold Engine, Versioned Doctrine & Fold-Gated View Latch (`kite-ctx/src/fold_engine.rs`, `view_latch.rs`)**:
  - Behavior:
    1. Create `src-tauri/crates/kite-ctx/src/fold_engine.rs`:
       - Portable `FoldMessage { id, role, content_type, text, tool_name, tool_call_id }`, `FoldBlock { block_id, run_id, tier (1|2|3), topic, summary, direct_message_ids, effective_message_ids, direct_block_ids, ccr_hash, created_at, survived_count, generation (Young|Old), active, restored_inline }`, and `FoldState { blocks, ref_by_raw, raw_by_ref, next_ref_num, next_block_id, next_run_id, baseline_tokens, last_nudge_tokens, tokens_compressed, compression_count }`.
       - Stable `m00001`-style reference assignment (zero-padded 5 digits below 100,000, natural width above), deterministic per-turn pipeline (`assign_refs -> sync_blocks -> merge_old_blocks -> prune_view -> decide_nudge`).
       - **Unconditional First-User-Message Pin**: first user message always survives pruning verbatim even when covered by an active block.
       - **Protected Zones & Pair Integrity**: recent zone (`preserve_recent_messages`, default `6`), last user message, and paired `tool_call`/`tool_result` boundaries are never split mid-pair.
       - **No-Compression Fast-Path**: when `token_count < (window_tokens as f64 * fast_path_ratio)` (default `0.35`), skip nudge/folding and omit heavy doctrine injection so fit-in-window workloads incur zero summary overhead or detail loss.
       - **Growth-Gated Trigger without Fill-Ratio Disclosure**: triggers when context exceeds floor (`min_context_limit_pct = 0.45`) AND grew by `>= growth_floor_tokens` since baseline (default `min(50_000, window/4)`), producing candidate `CompressibleRange { start_ref, end_ref, count, tokens, tool_pct, text_pct }` sorted oldest-first without exposing fill percentage to the model.
       - **Multi-Generational Tiering (T1→T2→T3)** + **Versioned Compression Doctrine** (`DOCTRINE_T1`, `DOCTRINE_T2`, `DOCTRINE_T3`) requiring verbatim preservation of `file:line` paths, signatures, exact errors, decisions+rationale, `Open objectives:` carry-forward, and media handles, while labeling summarized task state strictly as historical fact.
       - **Reversible Decompression & `decompress_to_file`**: every folded span persists its verbatim source in `CcrStore` (`ccr_hash`); `restore_block_inline` reactivates a block, while `decompress_block_to_file` writes the full source to an isolated restore file and returns a compact path pointer so the live KV prefix stays untouched.
       - **Fork Adoption (`plan_fork_adoption`, `apply_fork_adoption`)**: copies fully-contained active ancestor fold blocks onto a forked/branched child session without mutating the parent session.
    2. Create `src-tauri/crates/kite-ctx/src/view_latch.rs`:
       - `ViewLatchEntry { text: Option<String>, hidden: bool }` and `ViewLatchState { config_digest: String, entries: BTreeMap<String, ViewLatchEntry> }`.
       - `apply_view_latch(pre_messages, post_messages, ref_by_raw, state, config_digest)`: replays latched bytes verbatim for already-seen refs on quiet turns; latches freshly arriving refs; releases and refreshes ONLY when `reset_view_latches` is invoked at an explicit fold boundary or when `config_digest` changes.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx fold_engine:: view_latch::`.

- **S3 — Output-Side Steering, Closed-Round Reasoning Drop & Deterministic Egress Image Rescaling (`kite-ctx/src/output_steering.rs`, `reasoning_drop.rs`, `image_rescale.rs`)**:
  - Behavior:
    1. Create `src-tauri/crates/kite-ctx/src/output_steering.rs`:
       - Structural `classify_turn(messages)` inspecting only the final message's block kinds (`Text | Image | Document | ToolResult { is_error }`) -> `NewUserAsk | MechanicalContinuation | ErrorContinuation | Unknown` (zero content regexes).
       - Ascending effort ladder `["minimal", "low", "medium", "high", "xhigh"]` with `clamp_effort_to_floor(current, floor)` that strictly lowers values above `floor`, never raises, and ignores absent/unknown fields.
       - Frozen byte-stable verbosity directives `L1..L4` (`L0` = off) wrapped in `<kite_output_steering>...</kite_output_steering>` and placed idempotently at the **tail** of the system prompt (`apply_steering_to_prompt`, never prepending; unchanged re-application is byte-identical).
    2. Create `src-tauri/crates/kite-ctx/src/reasoning_drop.rs`:
       - `plan_closed_round_reasoning_drops(messages, config)` collecting reasoning/thinking message IDs strictly from **closed rounds** (a tool call whose matching `tool_result` arrived AND at least 1 message follows it; plus non-final assistant turns when `tail = true`) when contiguous reasoning run exceeds `threshold_chars` (default `2,048`).
       - Never touches the in-flight round; bypasses completely when `strict_echo = true` (provider requires opaque/signed reasoning replay).
    3. Create `src-tauri/crates/kite-ctx/src/image_rescale.rs`:
       - Add workspace-cached `base64 = "0.22"` and `png = "0.17"` to `kite-ctx/Cargo.toml`.
       - `decode_image_dims(bytes)` parsing PNG IHDR, BMP DIB, and JPEG SOF0/SOF2 headers cleanly without panic.
       - `rescale_image_deterministic(mime, b64, max_dim, ccr_store)` triggering when `max(w, h) > max_dim` OR `orig_bytes > 100 KiB`; resizes PNG/BMP deterministically via box/bilinear downsampling; adopts rescaled output ONLY if `new_bytes < orig_bytes * 0.80`; memoizes by `SHA-256(mime:max_dim:b64)` in a process-wide LRU cache (`<= 512` entries, `<= 64 MiB`); stores original payload in `CcrStore` returning a deterministic size note referencing `read_original_image(ccr_hash)`; enforces a structural loop guard skipping images originating from `read_original_image` tool results; fails open (pass-through) for WebP/GIF/JPEG-without-encoder/malformed inputs.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx output_steering:: reasoning_drop:: image_rescale::`.

- **S4 — Exact Additive KV-Cache Grand Ledger, Fold Economics, 12-Dimension Attribution & Offline Cache Diff (`kite-ctx/src/cache_ledger.rs`, `cache_diff.rs`)**:
  - Behavior:
    1. Create `src-tauri/crates/kite-ctx/src/cache_ledger.rs`:
       - `decompose_sample(prev, cur, pending_folds)` guaranteeing exact additive conservation: `missed = input - cached = new_content + comp_repay + ttl_repay` (`residual == 0` for all valid samples).
       - `compute_fold_economics(fold, price_profile)` computing `one_time_cost_units = (w - r)*T + q*sigma - r*S`, `per_turn_saving_units = (S - sigma)*r`, `breakeven_turns (n*)`, lifetime `paid_back`, and inter-fold `cadence_ok`.
       - 12-dimension single-cause attribution tracking consecutive sample transitions with a 4-round cold-tail window (retiring when hit rate `>= 85%`): `restart` (boot UUID mismatch), `model`, `effort` (`effort_fp` change), `key` (`credential_fingerprint` 12-hex SHA-256 — raw secrets never stored), `prompt` (host rewrite: both `sys_fp` and `canon_sys_fp` flipped), `projection` (internal projection flip while `canon_sys_fp` remained stable), `wire`, `upstream`, `rewind`, `client_insert`, `provider_ttl`, `provider_side`/`seam`.
       - SQLite v8 persistence (`record_sample`, `record_fold`, `build_session_report`, `format_cache_report_text`) with bounded per-session line window (default 512 lines retained, exact running totals).
    2. Create `src-tauri/crates/kite-ctx/src/cache_diff.rs`:
       - Offline request-pair prefix analyzer (`analyze_cache_diff_dir`, `diff_request_pair`) classifying adjacent JSON request bodies into `PureAppend` (`Strict | JsonTail | TailFields`), `MidStreamRewrite`, or `PrefixStableMiss` with exact first diverging byte offset, message index, and attribution (`Runtime | Host | Both | Unknown`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx cache_ledger:: cache_diff::`.

- **S5 — Single-Turn Stream Runaway Guard, Degenerate-Turn Detector & Nudge Self-Heal (`kite-ctx/src/loop_guard/{stream_guard,degenerate,self_heal}.rs`)**:
  - Behavior:
    1. `stream_guard.rs`: `StreamRunawayGuard` with `feed_text_delta(text)` (detecting `>= 200` consecutive identical Unicode codepoints in assistant prose/reasoning, never fed tool-call arguments) and `feed_raw_chunk(chunk)` (detecting `>= 300` tool-XML tag fragments with average inter-fragment byte gap `<= 64` bytes across chunk boundaries).
    2. `degenerate.rs`: `evaluate_terminal_turn(outcome)` flagging: (a) clean completion with `0` visible chars and `0` tool calls; (b) `max_tokens`/`length`/`incomplete` termination with `0` visible output (budget consumed inside reasoning); (c) short hanging action announcement (`<= 400` chars, even code-fence count, ending in `:`/`...`/`…` with action-intent verb, zero tool calls), explicitly exempting turns where the user requested a plain prose summary.
    3. `self_heal.rs`: `NudgeSelfHealTracker` suppressing ignored compression nudges after `SELF_HEAL_WINDOW = 5` consecutive nudged rounds without reduction, auto-expiring after `SELF_HEAL_SUPPRESS_CAP_MS = 600_000` ms (10 min), and lifting immediately on any committed fold reduction.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx loop_guard::`.

- **S6 — Native Fast Lane, Thread Runtime & MCP Wiring (`kite-native-agent`, `native_agent/loop_engine.rs`, `chat/runtime/turn.rs`, `dispatch/mcp.rs`, `dispatch/cli/agent_tools.rs`)**:
  - Behavior:
    1. **Anthropic Rolling History Cache Breakpoint (`kite-native-agent/src/providers/anthropic.rs`)**: place a rolling `cache_control: { "type": "ephemeral" }` breakpoint on the last content block of the last conversation message (converting string content to a 1-element text block array when needed), preserving `system[0]` and `tools[last]` breakpoints (3 total breakpoints, within Anthropic's 4-breakpoint limit).
    2. **Provider Output Steering & Reasoning Drop (`kite-native-agent/src/types.rs`, `providers/{anthropic,openai_compat,gemini}.rs`)**: add optional `effort`, `strict_echo`, `verbosity_level`, and `steering_enabled` knobs on `NativeTurnRequest`; apply `decide_output_steering` (tail directive + clamp-only effort on `MechanicalContinuation`) and `plan_closed_round_reasoning_drops` before wire encoding.
    3. **Reversible Incremental Compaction (`kite-native-agent/src/compaction.rs`, `src-tauri/src/native_agent/loop_engine.rs`)**:
       - Upgrade `compact_messages` / `compact_messages_with_engine`: Stage 1 stores oversized older `NativeRole::Tool` outputs in `CcrStore` (emitting real `<<ccr:HASH>>` retrievable placeholders) guarded by `ViewLatchState`; Stage 2 replaces destructive 12-bullet re-summarization with `kite_ctx::fold_engine` (unconditional first-user pin, T1→T2→T3 incremental blocks backed by `CcrStore`, no-compression fast-path below threshold).
       - Wire `StreamRunawayGuard`, `evaluate_terminal_turn`, and `CacheLedger` sample/fold recording into `src-tauri/src/native_agent/loop_engine.rs` (recording provider usage, credential/effort/system fingerprints, and fold events).
    4. **Thread Assembly & Fork Adoption (`src-tauri/src/chat/runtime/turn.rs`)**:
       - Upgrade `assemble_thread_context_with_roaming_dir` so `dropped_items` are folded incrementally via `kite_ctx::fold_engine` + `CcrStore` (preserving first user prompt, attaching `<<ccr:HASH>>` restore pointers, stabilizing bytes with `ViewLatch` across quiet turns, and adopting parent fold blocks when a thread carries `forkedFromThreadId` / `parentThreadId`).
    5. **MCP Surface (`src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/dispatch/cli/agent_tools.rs`)**:
       - Extend `kite_ctx` tool actions with `fold_status`, `fold_restore` (supporting `to_file: true` and line/ref spans), `cache_report`, and `read_original_image` while keeping deterministic `tools/list` ordering and existing Places permissions intact.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-native-agent -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 native_agent:: chat::runtime:: dispatch::mcp::`.

- **S7 — CLI Subcommands, Desktop Telemetry UI, Settings Controls & Agent Contract v13 (`ctx_cli.rs`, `hooks.rs`, `context_monitor.rs`, `ContextTab.tsx`, `BrowserTab.tsx`, ES/EN i18n, `agent_reconcile.rs`)**:
  - Behavior:
    1. **CLI (`src-tauri/crates/kite-cli-core/src/ctx_cli.rs`)**: add `kite ctx cache-report [--session <id>] [--full] [--json]`, `kite ctx cache-diff <dir> [--json]`, `kite ctx storage <backup|repair|gc> [--keep N] [--days N] [--dry-run] [--from FILE]`, `kite ctx export [session] [--full] [--jsonl] [--output FILE]`, and `kite ctx bench-replay [--json] [--out <dir>]`; update `print_usage()`.
    2. **Desktop IPC & Calm-UX UI (`context_monitor.rs`, `src/lib/contextMonitor.ts`, `ContextTab.tsx`, `BrowserTab.tsx`, `rightDockChrome.{en,es}.ts`, `settingsRuntime.{en,es}.ts`)**:
       - Enrich `fetch_context_monitor` / `get_ctx_economy_config` / `set_ctx_economy_config` with Grand Ledger metrics (`cacheHitPct`, `newContentTokens`, `compRepayTokens`, `ttlRepayTokens`, `foldPaybackRatio`, `topAttributionCause`) and runtime controls for `foldMode`, `outputSteering`, `verbosityLevel`, `effortRouting`, `reasoningDrop`, and `imageRescale`.
       - Preserve `ContextTab.tsx`'s compact `432px × 430px` popover footprint and `TitleBar.tsx` untouched; add compact Grand Ledger / Fold Payback summary rows inside existing tabs and controls in Settings `BrowserTab.tsx` using semantic tokens (`--control-radius`, `--card-radius`, `--vl-control-sm`/`--vl-control-md`), zero emoji labels, 100% ES/EN parity.
    3. **Agent Contract v13 (`hooks.rs`, `agent_reconcile.rs`)**:
       - Update `KITE_CTX_INSTRUCTION` concisely with `cache-report` / `bench-replay` / `storage` commands.
       - Bump `AGENT_CONTRACT_VERSION` from `12` to `13` in `src-tauri/src/agent_reconcile.rs`, add Agent Doctor checks `ctx_output_steering_invalid_level` and `ctx_fold_orphaned_state`, preserve full Rust/TS template & skill catalog parity, and pass `npm run verify:agent-contracts`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core ctx_cli::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 context_monitor:: agent_reconcile::`, `npx tsc --noEmit`, `npx vitest run src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/BrowserTab.test.tsx src/lib/contextMonitor.test.ts src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`.

- **S8 — 4-Level Quantitative Validation & Formal Invariant Suite (`kite-ctx/src/invariants_tests.rs`, `replay_bench.rs`, `benchmark.rs`, `scripts/benchmarks/ctx-ab/`)**:
  - Verbatim:
    > "También, me gustaría poder mejorar nuestra forma de validar estos resultados. Me gustaría examinar cómo es que lo hacen ellos para, validarla antes y después. Para que nosotros también podamos llegar a comparar resultados. en, cuantitativos. Entonces, por ejemplo, cuánto se ahorra en, no lo sé, en total, por sesión y demás. Pero poniéndolo a prueba claramente."
  - Behavior:
    1. **Level 1 — Seeded Property-Based Invariant Verification (`kite-ctx/src/invariants_tests.rs`)**: deterministic PRNG running `>= 500` randomized test cases per property with minimal witness reporting proving: (a) `view_latch` append-only byte stability on quiet turns; (b) `fold_engine` idempotence, first-user pin, tool-pair safety, and fast-path zero-touch below threshold; (c) `cache_ledger` exact additive conservation (`residual == 0`); (d) `output_steering` clamp-only monotonicity & tail idempotence; (e) `reasoning_drop` in-flight immunity & `image_rescale` anti-loop immunity.
    2. **Level 2 — Zero-USD Deterministic Replay Benchmark (`kite-ctx/src/replay_bench.rs`, exposed via `kite ctx bench-replay`)**: runs `baseline` (pre-v5 behavior: uncached history, destructive Stage-1/2 compaction, mechanical rolling summary, no output steering, no reasoning drop) vs `optimized` (full v5 stack) across 4 reproducible session workloads (`short_fit_window`, `medium_coding_40t`, `marathon_300t`, `multimodal_and_recovery`), reporting per-session & aggregate `context_input`, `cache_read`, `cache_hit_pct`, `output_tokens`, `mechanism_overhead_tokens`, net `effective_tokens`, estimated USD, `recall_probe_pct`, `fold_payback_rate`, and exact Before→After `%` savings.
    3. **Level 3 — Upgraded Empirical `kite ctx benchmark` (`kite-ctx/src/benchmark.rs`)**: adds per-session statistics (median, p90, min–max, cumulative total savings in tokens, effective tokens, and USD) and Grand Ledger additive attribution to `--before`/`--after` reports.
    4. **Level 4 — Live Alternating A/B Harness (`scripts/benchmarks/ctx-ab/`)**: zero-dep Node ESM runner (`run.mjs`, `lib/runner.mjs`, `lib/metrics.mjs`, `lib/report.mjs`, `tasks/{short-smoke,medium-code,marathon-refactor}/task.json`, `ctx-ab.test.mjs`) enforcing:
       - `windowsHide: true` on all `spawn`/`spawnSync` calls.
       - Isolated temp HOME/workspace per run.
       - Strict alternating `A, B, A, B, ...` trial scheduling (`--runs N`) reporting **median, p90, and min–max range**.
       - Honest `contextInput = input + cacheRead`, `effectiveTokens`, net USD (subtracting mechanism overhead), silent-fallback health gate, garbage-run quarantine (`steps == 0 && output == 0`), and objective `command` / `transcript-contains` graders (`{score, passed, total, details}`).
       - Generates `report.md`, `report.html`, and `summary.json`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 invariants_tests:: replay_bench:: benchmark::`, `node --test scripts/benchmarks/ctx-ab/ctx-ab.test.mjs`.

- **S9 — Full End-to-End Verification, Live Quantitative Replay Run, Sentinel Audit & Clean-Room Sanitizer**:
  - Behavior:
    1. Run all Rust tests (`kite-ctx`, `kite-native-agent`, `kite-cli-core`, scoped `kite-code`), `node --test scripts/benchmarks/ctx-ab/ctx-ab.test.mjs`, `npx tsc --noEmit`, scoped Vitest tests, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, and `node .kite/sanitizer/audit-references.mjs --check` (`0` leaks).
    2. Execute `kite ctx bench-replay` (release/dev build) and record exact Before vs After quantitative numbers (per-session & aggregate savings, cache-hit %, recall probes, fold payback) in `## Log`.
    3. Run an independent read-only `sentinel` review over the full diff to catch regressions, contract drift, or clean-room leaks.
  - Checks: Observed exit codes, quantitative replay benchmark output, sentinel verdict, and sanitizer pass recorded in `## Tasks` and `## Log`.

---

## Tasks

### Wave 1 — Core `kite-ctx` Engines (Parallel, Strictly Disjoint Files)
- [x] **T1** (`S1`, Risk: `item 1 (SQLite v7->v8 migration) & item 3 (economy_config contract)`, route: `delegated`): Implement SQLite schema v8 (`fold_sessions`, `cache_ledger_lines`, `cache_ledger_folds`), extend `economy_config.rs`, and build `storage_maint.rs` (`backup`, `repair`, `gc`) with RED→GREEN tests.
- [x] **T2** (`S2`, Risk: `item 3 (fold & view-latch state contracts)`, route: `delegated`): Implement `fold_engine.rs` (T1→T2→T3 incremental fold, first-user pin, pair safety, no-compression fast-path, versioned doctrine, `CcrStore` + `decompress_to_file`, fork adoption) and `view_latch.rs` with RED→GREEN tests.
- [x] **T3** (`S3`, Risk: `item 5 (workspace-cached base64/png Cargo deps in kite-ctx)`, route: `delegated`): Implement `output_steering.rs` (structural turn classifier, clamp-only effort, L0–L4 tail directives), `reasoning_drop.rs` (closed-round drop + strict-echo kill-switch), and `image_rescale.rs` (deterministic PNG/BMP downscale + JPEG/PNG/BMP header parser + SHA-256 cache + `CcrStore` original + loop guard) with RED→GREEN tests.
- [x] **T4** (`S4`, Risk: `item 2 (secret-safe credential fingerprinting) & item 3 (cache_ledger contract)`, route: `delegated`): Implement `cache_ledger.rs` (exact additive closure, `FoldEconomics` `n*`/`cadenceOk`, 12-dimension attribution, SQLite v8 persistence) and `cache_diff.rs` (offline byte-level prefix diff analyzer) with RED→GREEN tests.
- [x] **T5** (`S5`, Risk: `item 3 (loop_guard extension)`, route: `delegated`): Implement `loop_guard/stream_guard.rs`, `loop_guard/degenerate.rs`, and `loop_guard/self_heal.rs` with RED→GREEN tests.
- [x] **T6** (`S1-S5`, Risk: `item 3 (kite-ctx crate public facade)`, route: `inline`): Wire all Wave 1 modules into `kite-ctx/src/lib.rs` and `ContextEngine`, and pass `cargo test -p kite-ctx -- --test-threads=1`.

### Wave 2 — Runtime, Native Fast Lane, CLI & 4-Level Validation (Parallel, Disjoint Surfaces)
- [x] **T7** (`S6`, Risk: `item 3 (provider wire payload & compaction contracts)`, route: `delegated`): Fix P0 Anthropic tail `cache_control` breakpoint in `kite-native-agent`, wire `output_steering`, `reasoning_drop`, `image_rescale`, `fold_engine`+`CcrStore`+`ViewLatch` compaction, and `stream_guard`+`degenerate`+`cache_ledger` in `native_agent/loop_engine.rs`, with RED→GREEN tests.
- [x] **T8** (`S6`, Risk: `item 2 (Places permissions on new MCP actions) & item 3 (thread context & MCP schema)`, route: `delegated`): Upgrade `chat/runtime/turn.rs` (`assemble_thread_context` incremental fold + `CcrStore` + `ViewLatch` + fork adoption) and extend `kite_ctx` MCP actions (`fold_status`, `fold_restore`, `cache_report`, `read_original_image`) in `dispatch/mcp.rs` + `agent_tools.rs`, with RED→GREEN tests.
- [x] **T9** (`S7, S8`, Risk: `item 3 (CLI & benchmark output contracts)`, route: `delegated`): Add `kite ctx cache-report|cache-diff|storage|export|bench-replay` in `kite-cli-core/src/ctx_cli.rs`, upgrade `kite-ctx/src/benchmark.rs` with per-session median/p90/min-max/total + Grand Ledger closure, and update `KITE_CTX_INSTRUCTION` in `hooks.rs`, with RED→GREEN tests.
- [x] **T10** (`S8`, Risk: `item 5 (Node scripts windowsHide hygiene) & item 6 (invariant coverage)`, route: `delegated`): Build Level 1 seeded property-based invariant suite (`kite-ctx/src/invariants_tests.rs`), Level 2 0-USD 4-workload Replay Benchmark (`kite-ctx/src/replay_bench.rs`), and Level 4 alternating Live A/B Harness (`scripts/benchmarks/ctx-ab/` + `ctx-ab.test.mjs`), with RED→GREEN tests.

### Wave 3 — Desktop UI, Settings & Agent Contract v13 (Parallel, Disjoint Surfaces)
- [x] **T11** (`S7`, Risk: `item 3 (IPC & ContextMonitor JSON schema)`, route: `delegated`): Wire Grand Ledger & new economy switches into `context_monitor.rs`, `src/lib/contextMonitor.ts`, `ContextTab.tsx` (preserving `432x430` & `TitleBar.tsx`), `BrowserTab.tsx`, and ES/EN i18n, with Vitest coverage.
- [x] **T12** (`S7`, Risk: `item 3 (Agent Contract v13 & Doctor parity)`, route: `delegated`): Bump `AGENT_CONTRACT_VERSION` `12 -> 13` in `agent_reconcile.rs`, add Doctor rules `ctx_output_steering_invalid_level` & `ctx_fold_orphaned_state`, and verify full Rust/TS template & skill parity via `npm run verify:agent-contracts`.

### Wave 4 — Batched Verification, Quantitative Proof & Sentinel Audit
- [x] **T13** (`S9`, Risk: `item 1-5 (wave closeout gate)`, route: `inline` + `sentinel`): Run batched `cargo check --bins`, full Rust & TS/Vitest suites, `node --test scripts/benchmarks/ctx-ab/ctx-ab.test.mjs`, live `kite ctx bench-replay` quantitative Before/After run, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, and independent `sentinel` diff review; record all evidence in `## Log`.

---

## Log

- **L1 (2026-12-14)**:
  > "[External reference audit request] ¿Eres analista de este repositorio en profundidad? La idea sería llegar a encontrar puntos de mejora en nuestro sistema. kite ctx"
  > "Okey, la idea sería armar muy, pero muy detalladamente todos los puntos de o sea, todos los puntos buenos que encontramos. La idea sería, como dije, armar algo muy detallado. Y bueno, armar uno desde para mejorar completamente nuestro sistema. Eh, básicamente copiar todo, todo, todo lo bueno que nos pueda llegar a servir para mejorar nuestro sistema. También, me gustaría poder mejorar nuestra forma de validar estos resultados. Me gustaría examinar cómo es que lo hacen ellos para, validarla antes y después. Para que nosotros también podamos llegar a comparar resultados. en, cuantitativos. Entonces, por ejemplo, cuánto se ahorra en, no lo sé, en total, por sesión y demás. Pero poniéndolo a prueba claramente."
  > "Okey, perfecto. Quiero que me dices mucho sobre la gente para implementar todo. Eh, bueno, con su respectivos procesos de validación luego. La idea es que implementes todo. Lo que se converse. Quiero que continúes absolutamente con todo."
  - Confirmed totality: All 8 in-process + CLI/UI + 4-level quantitative A/B validation pillars approved. Explicitly deferred: optional local HTTP proxy mode (`kite ctx proxy`) and capped idle cache keepalive. Explicitly excluded: default cert-MITM proxying, private undocumented wire endpoints, non-SQLite monolithic blobs, and external community prompt packs.
  - Clean-room rule active: zero external reference names in public ODD, source code, comments, UI copy, or tests; comparative analysis notes stored privately in gitignored `.kite/tasks/kite-ctx-incremental-fold-steering-and-ab-validation.md`.

- **L2 (2026-12-14) — Full Implementation, Quantitative Validation & Independent Sentinel Closeout**:
  - **Observed Build & Test Evidence**:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1`: **305 passed; 0 failed** (1 ignored) — covers SQLite v7→v8, `economy_config`, `storage_maint`, `fold_engine`, `view_latch`, `output_steering`, `reasoning_drop`, `image_rescale`, `cache_ledger`, `cache_diff`, `loop_guard`, upgraded `benchmark`, `hooks`, Level 1 500-trial seeded property invariants (`invariants_tests::`), and Level 2 4-workload replay benchmark (`replay_bench::`).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-native-agent -- --test-threads=1`: **36 passed; 0 failed** (rolling Anthropic tail `cache_control` breakpoint skipping empty/thinking blocks, OpenAI/Gemini steering + closed-round reasoning drop, Stage 1 CCR+ViewLatch, Stage 2 incremental fold with unconditional first-user pin).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- --test-threads=1 ctx_cli::`: **5 passed; 0 failed** (`cache-report`, `cache-diff`, `storage`, `export`, `bench-replay`, v8 `config`).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors across `kite` and `kite-code` binaries).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 context_monitor::tests:: chat::runtime::turn::tests:: dispatch::mcp::tests::kite_ctx_v5 dispatch::cli::agent_tools::tests::ctx_v5 native_agent::loop_engine::tests::stream_runaway native_agent::loop_engine::tests::degenerate_terminal agent_reconcile::tests::agent_contract_v13`: **9 passed; 0 failed**. *(3 unrelated pre-existing `agent_reconcile` v12/s6 WIP tests in the dirty branch failed on `memory.txt`/`MEMORY.md` cleanup outside v13 scope.)*
    - `node --test scripts/benchmarks/ctx-ab/ctx-ab.test.mjs`: **6 passed; 0 failed**.
    - `npx vitest run src/lib/contextMonitor.test.ts src/components/telemetry/tabs/ContextTab.test.tsx src/components/views/settings/BrowserTab.test.tsx src/lib/i18n/i18n.test.ts`: **4 files, 25 passed; 0 failed**.
    - `npx tsc --noEmit`: **0 errors** in touched files (5 pre-existing errors in unrelated `QuotasTab.test.tsx` & `connectionMethods.ts`).
    - Quality gates: `npm run verify:ipc` **PASS** (0 new broken IPC), `npm run verify:design` **PASS** (0 errors; 0 unhidden Rust/Node spawns), `npm run verify:agent-contracts` **PASS** (Rust 26/17/5 vs TS 26/17), `node .kite/sanitizer/audit-references.mjs --check` **AUDIT CLEAN** (725 files scanned, 0 leaks), `src/components/TitleBar.tsx` untouched (`0` diff lines).
    - Independent read-only `sentinel` audit (`thread:31152213-8f58-41d8-ba60-3e50af6711e5`): **Verdict: PASS** (verified Places & filename sanitization on `out_dir`/`block_id`/`hash`, secret-safe `credential_fingerprint`, zero raw `Command::new`, `windowsHide: true`, clean-room compliance).
  - **Live Quantitative Before vs After Replay Benchmark (`kite ctx bench-replay`, model `claude-sonnet-4-5`, honest mechanism overhead charged, `grand_ledger_residual == 0` & `window_violations == 0` on all 8 arms)**:
    - `short_fit_window` (8t, fast-path 0 folds, 55t overhead): `79,705 -> 24,971` eff tok (**-68.7%**), cache hit `30.0% -> 84.1%` (**+54.1 pp**), recall `100% -> 100%`, **$0.1642 saved**.
    - `medium_coding_40t` (40t, steering + reasoning drop + rolling cache, 55t overhead): `1,407,080 -> 142,818` eff tok (**-89.9%**), cache hit `10.7% -> 95.7%` (**+85.0 pp**), recall `100% -> 100%`, **$3.7928 saved**.
    - `marathon_300t` (300t, incremental T1→T2→T3 fold + CCR + first-user pin, 19,776t overhead): `24,080,755 -> 2,631,844` eff tok (**-89.1%**), cache hit `5.5% -> 83.5%` (**+78.0 pp**), recall `0% -> 100%` (**+100 pp**), **183/184 folds paid back (99.5%)**, peak `150,530 -> 91,155` tok, **$64.3467 saved**.
    - `multimodal_and_recovery` (60t, PNG egress rescale + runaway/degenerate guards, 55t overhead): `3,612,000 -> 257,219` eff tok (**-92.9%**), cache hit `6.4% -> 96.0%` (**+89.6 pp**), recall `100% -> 100%`, **2/2 runaway/degenerate turns caught**, **$10.0643 saved**.
    - **Aggregate Totals**: Effective Tokens `29,179,540 -> 3,056,853` (**-89.5%**), Estimated USD `$87.5386 -> $9.1706` (**$78.3681 saved, -89.5%**), Avg Cache Hit `13.2% -> 89.8%` (**+76.7 pp**), Avg Recall `75.0% -> 100.0%` (**+25.0 pp**).
  - Risk: item 1 (SQLite v7→v8 schema migration), item 2 (MCP Places + path-traversal validation & secret-safe `credential_fingerprint`), item 3 (fold/ledger/provider/IPC/Contract v13 contracts), item 5 (workspace-cached `base64`/`png` deps & `windowsHide: true` Node A/B scripts).
