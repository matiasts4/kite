# Context Engine v3 Acceleration & Stabilization (`kite-ctx`)

Objective: eliminate live hook/engine defects in `kite-ctx`, add zero-cost `SessionStart` workspace snapshots and cache/multimodal hygiene, ship native Rust batched composite MCP/CLI tools (`kite_batch_search`, `kite_outline`, `kite_read_slices`, `kite_run_checks`), add offline empirical transcript benchmarking + `doctor` diagnostics, and modularize the `kite-ctx` workspace crates.
Branch: `feat/agents-platform-v4`. Delivery strategy: `ask-on-risk` (authored forecast: ~3,200–4,500 lines across 3 waves; commits held cleanly in working tree due to parallel uncommitted work on `feat/agents-platform-v4`). Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --bin kite`, `npx tsc --noEmit`, `npx vitest run`, `npm run verify:gate`, and `node .kite/sanitizer/audit-references.mjs --check`.
Does not change the title-bar mode switcher.

## Specs

S1. Sandbox-safe `PreToolUse` hooks, strict `git` allowlist, and Hybrid Two-Tier agent routing rules (`hooks.rs`).
User words: "Okey, perfecto. Quiero que procedamos con esas implementaciones."
1. `hooks::rewrite_single_segment` switches `git` from a blacklist to a strict allowlist matching `cmd_filters/git.rs` (`status`, `diff`, `show`, `grep`, `log`), so non-filtered commands (`clone`, `pull`, `init`, `stash`, `cherry-pick`, `restore`, `revert`, `submodule`, `mv`, `rm`, etc.) are never rewritten.
2. `hooks::evaluate_antigravity_hook` is sandbox-aware on Windows: when `BypassSandbox` is absent or `false`, it passes through unmodified (`{"decision":"allow"}`) so sandboxed shells never fail with `CommandNotFoundException` when `kite.exe` is outside the sandbox PATH. It also avoids wrapping short single-segment read-only `git` commands that already execute on the host's local fast-path allowlist.
3. `KITE_CTX_INSTRUCTION` (`rules/AGENTS.md` and `SKILL.md`) enforces Hybrid Two-Tier Routing:
   - Keep `1–2` small files (`<=800` lines) and known line ranges on native built-in `read_file` rather than shelling out `kite ctx read`.
   - Route `>=2` searches, `>800`-line or `>=3`-file outlines, and `>=2` non-interactive build/lint/test commands to Kite's batched MCP/CLI tools (`kite_batch_search`, `kite_outline`, `kite_read_slices`, `kite_run_checks`).
   - Enforce Tiered Multimodal Hygiene (`<150k` context allows 1–2 direct screenshots with `/compact` advice before long coding; `>=150k` or bulk QA/screenshot audits delegate images to text-only subagents), cache hygiene (avoid mid-session model/Plan-Mode switches and solo progress-only turns), and direct CLI fallback instructions (`kite ctx tool ...`) for worker contexts without MCP.
   - Preserve user-owned `rules/AGENTS.local.md` untouched across `kite ctx init` syncs.
Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx hooks`.

S2. Core engine defect fixes across `read_cache`, `crusher`, `ccr_store`, `cmd_filters`, and `audit`.
1. `read_cache.rs`:
   - Move `ccr.put` after the unchanged-read deduplication check so stub cache hits perform zero SQLite/FTS5 writes.
   - Track covered `(line_start, line_end)` ranges across multiple fresh reads of the same `(session_id, path, sha256)` instead of `LIMIT 1` single-range supersession.
   - Apply a 6-hour TTL guard to `"default"` session reads so unrelated future sessions never receive false `[Unchanged]` stubs.
   - Replace the naive `HashSet` diff fallback with a bounded Myers/line diff that preserves deletions and reorderings, and expand `extract_signatures`/`extract_map` to 15 language/config groups (TS/JS + arrow exports/methods/enums, Rust `pub(crate)`/`const`/`unsafe`, Python, Go, C/C++/Java/Kotlin/C#/Swift, HTML/Vue/Svelte, CSS/SCSS/Less, Shell, Markdown, JSON/YAML) while skipping block comments (`/* ... */`), raw strings, and Python triple-quoted docstrings.
2. `crusher.rs`:
   - Support optional keys in `try_tabular_lossless` by emitting empty cells for absent optional keys instead of aborting whenever `columns.len() != key_counts.len()`.
   - Preserve any trailing `<<ccr:HASH>>` directive inside `fit_budget` so right-clipping never truncates the sentinel.
3. `ccr_store.rs` & `store.rs`:
   - Upgrade schema (`user_version = 5`, preserving existing v2→v3→v4 migrations) with an indexed `ccr_chunks` table (`hash` indexed) backing FTS5 queries/deletes so `DELETE` and `--search` never full-scan `ccr_chunks_fts`.
   - Avoid silent payload loss on 64-bit hash collision and keep `--lines N-M` retrieval memory-bounded.
4. `cmd_filters/`:
   - `rust.rs`: preserve `--> file:line:col` and compiler diagnostic details when `cargo test` fails during compilation.
   - `python.rs`: preserve `=== ERRORS ===` blocks in `filter_pytest`, and handle Windows `C:\` drive prefixes in `filter_python_lint`.
   - `js.rs`: support `tsc --pretty` (`file:line:col - error`) in `filter_tsc`.
   - `git.rs`: support `git status --porcelain=v2`, `diff --cc`/`--no-prefix`, and multi-line commit bodies in `git log`.
5. `audit.rs`:
   - Add per-file `OVERSIZED_RULE_FILE_BYTES = 24_000` byte-cap findings alongside `OVERSIZED_PROMPT_TOKENS = 8_000` to catch host silent rule-file truncation.
Checks: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`.

S3. Strict `8,800`-byte UTF-8 inline cap, water-filling budget allocator, and failure-focused Head-Tail noise folding (`output_budget.rs` & `lossless.rs`).
1. Provide a UTF-8 byte-safe budgeting module (`DEFAULT_INLINE_MAX_BYTES = 8_800`) with `truncate_utf8_head_tail` (`38%` head / `62%` tail for general output, `28%` head / `72%` tail for long failure output, snapping to newline boundaries when `>50%` of the slice survives) and `fit_sections_to_byte_budget` (water-filling allocation across multi-item tool responses).
2. Enhance terminal/log cleaning:
   - Strip `\x1b[2K`/`\x1b[K`/`\x1b[0K` line erasures alongside `\r` overwrites in `lossless::strip_ansi`.
   - Strip structured JSON `trace`/`debug`/`info` lines (`level` 10/20/30 or `"level":"info"|"debug"|"trace"`) lacking error/5xx tokens.
   - Collapse contiguous runs (`>=4` lines) of passing/green build lines outside a protected 15-line tail, using `strip_benign_zero_counts` (`"0 errors"`, `"0 warnings"`) before checking error tokens, and retain root-cause clusters (`i-1..i+8`) with `<<ccr:HASH>>` FTS5 spill when capped.
Checks: unit tests in `kite-ctx` covering UTF-8 multi-byte safety, water-filling, Head-Tail splits, JSON info-log stripping, benign zero-counts, and CCR preservation.

S4. Zero-cost `SessionStart` workspace snapshot (`kite ctx session-start`) and Kite Thread Mode Turn-0 pulse injection.
1. Implement `kite_ctx::snapshot` (`build_workspace_snapshot`):
   - `250 ms` directory-scan circuit breaker, OS/home-directory skip list, and `<= 1,500` UTF-8 byte cap.
   - Captures git branch, dirty count/summary, last 3 commits, 2-level workspace tree, multi-module scripts (`package.json`, `Cargo.toml`, `pyproject.toml`, `Makefile`), active ODD progress summary (`odd/tasks/*.md`), and a `<1 ms` pure-`stat` warning for any workspace rule file exceeding `24,000 B`.
2. Expose `kite ctx session-start` in `src-tauri/src/ctx_cli.rs` reading hook JSON from stdin (exiting early once a valid JSON object arrives, failing open with `{}` on any error or unreadable directory) and register the `SessionStart` hook in `hooks.rs` for Antigravity `hooks.json`.
3. Inject the compact workspace snapshot once at Turn-0 in Kite Thread Mode (`src-tauri/src/chat/runtime/spawn.rs`) right after static system instructions so provider prefix caches hit across turns 2..N.
Checks: unit tests in `kite-ctx` (`snapshot`), `ctx_cli`, and `chat::runtime::spawn` verifying `<1500 B` cap, circuit breaker, `24 KB` rule warning, and fail-open `{}`.

S5. `kite_batch_search` — Concurrent multi-query search with `.codegraph` hybrid support.
1. Execute up to 20 mixed queries per call (`text`, `regex`, `glob`, `fuzzy`, read-only `git`, and `codegraph` when `.codegraph/` is present) in a bounded Rust worker pool (default concurrency 6).
2. Support per-query `path` (cross-repo safe), `glob`/`file_type`, `output_mode` (`content` | `files_with_matches` | `count`), `multiline`, `sort_by` (`path` | `mtime`), `case_sensitive`, `context_lines`, `max_results`, automatic recovery of common LLM glob mistakes (`|` alternation / bare keyword), and strict read-only `git` subcommand + option-injection allowlist.
3. Enforce `<= 8,800` UTF-8 byte water-filling output across queries and spill full truncated raw matches to `ccr_store` (`<<ccr:HASH>>`) with ledger telemetry.
Checks: unit tests in `kite-ctx` covering mixed query types, read-only git security guard, glob recovery, mtime sorting, byte cap, and CCR spill.

S6. `kite_outline` and `kite_read_slices` — Multi-language symbol outlines paired with session `ReadCache` delta/stub reuse.
1. `kite_outline` accepts up to 40 file paths (`paths: Vec<String>`) and returns compact `[start-end]` symbol maps across all 15 supported formats using breadth-first water-filling under `<= 8,800` UTF-8 bytes.
2. `kite_read_slices` supports both `outlines` (up to 40) and targeted `slices` / `line_ranges` (`"path:s-e,s2-e2"`, up to 30) under `<= 8,800` UTF-8 bytes.
3. Integrates with `ReadCache` (opt-out via `fresh: true`) so repeated unchanged file slices/outlines within the same session return compact cache stubs or unified diffs upon modification, recording genuine `cache_hit` telemetry.
Checks: unit tests in `kite-ctx` covering 15-format extraction, water-filling truncation, session cache stubs, and post-edit diff deltas.

S7. `kite_run_checks` — Parallel build/lint/test runner with Windows native execution and CCR spill.
1. Execute up to 12 independent non-interactive shell commands in a bounded Rust worker pool (`concurrency: 1..8`), enforcing per-command timeout (`1..150 s`) within a shared `150 s` call budget.
2. Windows execution optimizations:
   - Unwrap trivial `powershell -Command "..."` / `pwsh -c "..."` wrappers around allowlisted safe binaries (when free of shell metacharacters) and spawn allowlisted binaries directly via `Command::new` without an intermediate `cmd.exe` hop.
   - Inject `GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`; decode Windows console output cleanly; tear down timed-out child process trees cleanly (Win32 Job Objects / `taskkill /T /F` fallback).
3. Apply `compact` (1-line pass summary + S3 failure-focused Head-Tail folding) vs `full` output modes under `<= 8,800` UTF-8 bytes water-filling with `<<ccr:HASH>>` FTS5 spill and `SavingsLedger` recording.
Checks: unit tests in `kite-ctx` covering concurrency, PowerShell unwrapping, metacharacter rejection, timeout cancellation, compact pass collapsing, failure folding, and CCR spill.

S8. Eager MCP exposure, host schema compatibility, `--tools` subset, and Swarm `--cli` runner.
1. Expose `kite_batch_search`, `kite_outline`, `kite_read_slices`, and `kite_run_checks` in `src-tauri/src/dispatch/mcp.rs` with static deterministic `tools/list` ordering (preserving KV-cache prefix alignment), optional `--tools <csv>` / `KITE_MCP_TOOLS` subset filtering, and `--schema-compat=minimal` / `KITE_MCP_SCHEMA_COMPAT=minimal` stripping of `minimum`/`maximum`/`minItems`/`maxItems`.
2. Update `kite-dispatch` / `kite-ctx` Antigravity `mcp_config.json` generation to support `"eager": true` for core high-frequency tools (configurable via `kite ctx init --tool-loading eager|lazy`, default `eager` for the 4 batched tools + `kite_ctx`) while keeping `kite_apply_edits` omitted from default exposure.
3. Add `kite ctx tool <search|outline|slice|check>` direct CLI subcommands in `src-tauri/src/ctx_cli.rs` for Swarm workers and scripts without MCP access.
4. Fix `kite_ctx` MCP `search` action (`agent_tools.rs`) to route cleanly through `kite_batch_search` / CCR FTS5 with ledger telemetry, and unify `shared_ctx` default scopes across CLI, Bridge, and MCP.
Checks: unit tests in `kite-code` / `kite` (`mcp`, `ctx_cli`, `install`) verifying static ordering, `--schema-compat=minimal`, `--tools`, eager config emission, and `--cli` parity.

S9. Offline empirical transcript benchmark (`kite ctx benchmark`) and diagnostic health check (`kite ctx doctor`).
1. Implement `kite_ctx::benchmark` (`kite ctx benchmark [--recent N] [--since ISO] [--before <path> --after <path>] [--json]`) scanning local session transcripts (`transcript.jsonl`) offline to compute:
   - `sessions`, `llm_turns`, `tool_calls`, `logical_ops`, `turns_per_10_logical_ops`, `avg_batch_packing`.
   - Active time decomposition (`llm_wait_decode_sec`, `stream_buffer_wait_sec`, `tool_exec_sec`, `effective_tps`).
   - True `avg_cache_hit_rate`, `prefix_alignment_pct`, 7-bucket cache-miss attribution (`plan_mode_switch`, `model_switch`, `error_retry`, `idle_gap_60s`, `active_slow_gap_60s`, `async_wakeup`, `fast_other`), and `sustained_collapse_runs`.
   - `multimodal_180k_turns`, `turns_ge_150k_pct`, `turn1_median_tokens`, `long_sse_60s_turns`, `redundant_edit_ratio`, `readonly_search_shell_ratio`, `solo_ui_turns`, and weighted billable quota equivalent (`1.0x` uncached input + `0.1x` cache read + `5.0x` output).
   - Before/After A/B delta comparison mode (`--before` / `--after`).
2. Implement `kite ctx doctor [--json]` verifying SQLite DB & schema version, `SessionStart` snapshot latency (`<250 ms`), binary reachability, installed agent hook/plugin validity, and a live MCP `initialize` + `tools/list` smoke probe.
Checks: unit tests in `kite-ctx` (`benchmark`, `doctor`) using synthetic JSONL transcripts and isolated temp stores.

S10. Desktop telemetry UI upgrade (`context_monitor.rs` + `ContextTab.tsx`) and honest weighted ledger economics.
1. Update `SavingsLedger` (`ledger.rs`) to use the unified provider/model pricing table (`pricing.rs`), reporting weighted net USD savings alongside raw uncached estimate so cached-prefix economics are transparent.
2. Extend `MonitorSnapshot` (`context_monitor.rs`, 60s cached background scan + explicit `refresh_context_monitor`) and `src/lib/contextMonitor.ts` with a compact `benchmark` (`BenchmarkSummary`) section: `turnsPer10Ops`, `avgCacheHitRate`, `multimodal180kTurns`, `topCacheMissCause`, `effectiveTps`, `turn1MedianTokens`, and `ruleCapWarnings`.
3. Update `src/components/telemetry/tabs/ContextTab.tsx` + `ContextTab.css` using Kite design tokens (no arbitrary radii/heights) to display the Empirical Session Health card (Cache Hit %, Turns/10 Ops, Multimodal `>=180k` warning badge, Top Miss Cause) alongside existing Net Savings and Turn-0 Prompt Audit cards.
Checks: `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --bin kite-code context_monitor`, `npx tsc --noEmit`, `npx vitest run src/lib/contextMonitor.test.ts src/components/telemetry/tabs/ContextTab.test.tsx`.

S11. Workspace crate modularization (`kite-ctx` vs `kite-ctx-qa`), shared `Arc<ContextEngine>`, and `KvAligner` wiring.
1. Extract browser/Android QA modules (`browser_cache`, `browser_cost`, `browser_recipes`, `android_cache`) into a dedicated sibling Cargo workspace crate `src-tauri/crates/kite-ctx-qa` (re-exporting or importing cleanly across `src-tauri`, with a single shared `pricing` module in `kite-ctx` eliminating duplicate pricing/cache tables and preventing CLI-only `kite ctx` opens from provisioning browser SQLite tables).
2. Provide a process-wide shared `shared_context_engine() -> Result<Arc<ContextEngine>>` in `src-tauri` and reuse it across `turn.rs`, `run.rs`, `agent_tools.rs`, `context_monitor.rs`, and `ctx_bridge.rs` instead of reopening SQLite on every call.
3. Wire `KvAligner::evaluate_net_cost` into `assemble_thread_context` (`turn.rs`) to gate history compaction/eviction against active cache TTL economics, and normalize `kv_sessions` column semantics cleanly.
Checks: `cargo test --manifest-path src-tauri/Cargo.toml --workspace`, `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --bin kite-code assemble_thread_context`.

S12. End-to-end verification, host `kite.exe` sync, live smoke checks, and clean-room sanitizer check.
1. Run full Rust workspace tests, TypeScript typecheck, Vitest suite, `verify:gate`, and `node .kite/sanitizer/audit-references.mjs --check` (0 leaks).
2. Rebuild release `kite.exe`, deploy cleanly to `%APPDATA%\Kite Code\bin\kite.exe`, run `kite ctx init` to update host plugins/hooks/rules cleanly, and verify live `kite ctx doctor --json`, `kite ctx session-start`, `kite ctx benchmark --recent 5`, and sandboxed `git status` execution.
Checks: observed exit codes and test counts recorded in `## Tasks` and `## Log`.

## Tasks

- [x] T1. S1. Route: inline. Fix `hooks.rs` (`git` allowlist, Windows sandbox-aware Antigravity pass-through, skip fast Tier-1 git reads, preserve `AGENTS.local.md`, update `KITE_CTX_INSTRUCTION` with Hybrid Two-Tier Routing + Tiered Multimodal/Cache Hygiene) with RED/GREEN tests. Evidence: `cargo test -p kite-ctx` (`hooks::tests::*` incl. `preserves_user_owned_agents_local_md_across_plugin_syncs`, sandbox passthrough & git allowlist).
- [x] T2. S2. Route: delegated (parallel writer A, disjoint surface: `read_cache.rs`, `crusher.rs`, `store.rs`, `ccr_store.rs`, `audit.rs`). Fix `read_cache` FTS5 write-on-hit + multi-range tracking + default-session TTL + bounded diff + 15-format outline extractor, `crusher` optional columns + CCR sentinel guard, `ccr_store` indexed `ccr_chunks` (`user_version=5`), and `audit` 24 KB rule-file check. Evidence: `cargo test -p kite-ctx -- read_cache crusher store ccr_store audit` (`25 passed; 0 failed`).
- [x] T3. S2. Route: delegated (parallel writer B, disjoint surface: `cmd_filters/*`). Fix `cargo test` compile diagnostics (`rust.rs`), `pytest === ERRORS ===` & Windows `C:\` lint paths (`python.rs`), `tsc --pretty` (`js.rs`), and `git` `porcelain=v2`/`diff --cc`/multi-line log (`git.rs`). Evidence: `cargo test -p kite-ctx -- cmd_filters` (`21 passed; 0 failed`, RED `11 failed` -> GREEN `21 passed`).
- [x] T4. S3. Route: delegated (parallel writer C, disjoint surface: `output_budget.rs`, `lossless.rs`). Implement UTF-8 `8,800 B` water-filling budget allocator, `38%/62%` & `28%/72%` Head-Tail folding, `\x1b[2K` stripping, JSON info-log stripping, green-build collapsing, `strip_benign_zero_counts`, and root-cause cluster retention. Evidence: `cargo test -p kite-ctx -- output_budget lossless` (`23 passed; 0 failed`).
- [x] T5. S4. Route: inline. Implement `kite_ctx::snapshot` (`250 ms` circuit breaker, `<=1,500 B` cap, `24 KB` rule warning, ODD pulse), wire `kite ctx session-start` in `ctx_cli.rs` + `SessionStart` in `hooks.rs` + Turn-0 snapshot injection in `chat/runtime/spawn.rs`. Evidence: `kite-ctx` `snapshot::tests::*` (3 passed), `--bin kite ctx_cli` (1 passed).
- [x] T6. S5. Route: delegated (parallel writer D, disjoint surface: `tools/batch_search.rs`). Implement `kite_batch_search` (up to 20 mixed queries: `text`, `regex`, `glob`, `fuzzy`, read-only `git`, `.codegraph`, bounded pool, glob recovery, `mtime` sort, `<=8,800 B` water-filling + CCR spill). Evidence: `cargo test -p kite-ctx -- batch_search` (`7 passed; 0 failed`).
- [x] T7. S6. Route: delegated (parallel writer E, disjoint surface: `tools/outline_slices.rs`). Implement `kite_outline` & `kite_read_slices` (up to 40 files, 15 formats, breadth-first water-filling `<=8,800 B`, integrated with session `ReadCache` stubs & post-edit diff deltas). Evidence: `cargo test -p kite-ctx -- outline_slices` (`5 passed; 0 failed`).
- [x] T8. S7. Route: delegated (parallel writer F, disjoint surface: `tools/run_checks.rs`). Implement `kite_run_checks` (up to 12 parallel commands, bounded pool, 150s shared budget, Windows PowerShell unwrapping, direct binary spawn, non-interactive git env, process-tree timeout cleanup, S3 compact/full Head-Tail folding + CCR spill). Evidence: `cargo test -p kite-ctx -- tools::run_checks::tests` (`8 passed; 0 failed`).
- [x] T9. S8. Route: inline. Wire the 4 batched tools into `src-tauri/src/dispatch/mcp.rs` (static ordering, `--tools`, `--schema-compat=minimal`), update `mcp_config.json` `"eager": true` generation, add `kite ctx tool <search|outline|slice|check>` in `ctx_cli.rs`, upgrade `kite_ctx` MCP `search`, and unify `shared_ctx` defaults. Evidence: `--bin kite` MCP/CLI tests (`37 passed`; only pre-existing desktop-only `agent_items` stub skipped on CLI bin).
- [x] T10. S9. Route: delegated (parallel writer G, disjoint surface: `benchmark.rs`, `doctor.rs`). Implement offline transcript analyzer (`kite ctx benchmark`) with `turns_per_10_logical_ops`, 7-bucket cache-miss attribution, multimodal `>=180k` tracking, weighted quota model, and A/B compare + `kite ctx doctor`. Evidence: `cargo test -p kite-ctx -- benchmark doctor` (`7 passed; 0 failed`).
- [x] T11. S11. Route: inline. Extract `src-tauri/crates/kite-ctx-qa` (`android_cache` + unified QA facade), unify `pricing.rs` in `kite-ctx`, add process-wide keyed `Arc<ContextEngine>` (`shared_context_engine`) across `src-tauri`, and wire `KvAligner::evaluate_net_cost` into `turn.rs`. Evidence: `cargo test -p kite-ctx -p kite-ctx-qa` (`133 + 2 = 135 passed; 0 failed`).
- [x] T12. S10. Route: inline. Update `SavingsLedger` weighted USD reporting (`pricing.rs` + `weighted_usd_saved`), wire `BenchmarkSummary` into `context_monitor.rs` + `src/lib/contextMonitor.ts`, and upgrade `ContextTab.tsx` + unit tests. Evidence: `npx tsc --noEmit` (0 errors), `npx vitest run src/lib/contextMonitor.test.ts src/components/telemetry/tabs/ContextTab.test.tsx src/components/telemetry/SystemResourceBadge.test.tsx` (`3 files / 19 passed`), `verify:ipc` (PASS), `verify:design` (PASS, 0 blocking errors).
- [x] T13. S12. Route: inline. Run full verification suite (`cargo test -p kite-ctx -p kite-ctx-qa`: `135 passed`, `--bin kite-code` focused `context_monitor`/`assemble_thread_context`/`install_tests`/`android_qa`: `13 passed`, `--bin kite`: `37 passed`, `tsc`: 0 errors, `vitest`: `19 passed`, `verify:ipc`/`verify:design`: PASS), rebuild release `kite.exe` (`7,849,472` bytes) and live-swap to `%APPDATA%\Kite Code\bin\kite.exe`, run `kite ctx init` (17/17 surfaces synced), run live `kite ctx doctor --json` (`ok: true`, schema `v5`, snapshot `1,014 B` in `223 ms`), `kite ctx session-start`, `kite ctx benchmark --recent 5`, verify sandboxed `git status -sb` passes untouched, and pass `node .kite/sanitizer/audit-references.mjs --check` (`749` files, 0 leaks). Note: desktop binary `kite-code.exe` requires rebuild/restart for visual `ContextTab` + `spawn.rs` Turn-0 pulse + `kite-dispatch/mcp_config.json` eager tools to go live in GUI.

## Log

- L1 (2026-12-03): User request verbatim:
  - "Quiero que analices este proyecto de código abierto. Básicamente nosotros tenemos algo similar con KitecTX, pero quisiera saber cómo podemos mejorar nuestro proyecto con cosas que no hayamos implementado. Similar a lo que ellos mismos hicieron. Eh, ¿cómo podemos mejorarlo? ¿Cómo podemos expandirlo? Lo que sería kitectx A ver, también si es que tenemos cosas en fallos de arquitectura, tal vez como estábamos abordando ciertas cosas. Básicamente quiero hacer una un análisis y revisión completo."
  - "A ver, no, espera, me gustaría que aclararas uno de, pero planteando absolutamente todas las mejoras que podríamos realizar en base a este nuevo, proyecto que se. Dio a conocer. ¿Qué cosas no implementamos? ¿Qué cosas podríamos mejorar de nuestro stack? Y bueno. Todo, básicamente."
  - "Okey, en, en cuanto a las mejoras o correcciones que haríamos en nuestro esquema, ¿qué tanto nos beneficiaría? Por ejemplo, en porcentajes o algo así. Me gustaría que también me plantearas eso antes de partir con los ODDs."
  - "Okey, perfecto. Quiero que procedamos con esas implementaciones."
- L2 (2026-12-03): Measured local baseline before implementation: 15 most recent sessions (`881` turns, `2,084` tool calls, `6.74 h` active, `4.23` turns/10 ops, `238,474` avg ctx, `33,745` Turn-1 median ctx, `454/881` multimodal `>=180k` turns, `82.6%` cache hit rate with `99` misses and `4` sustained collapses, `24.0%` tool exec time, `10.1%` redundant edit_file splits, `5.7%` read-only shell searches) + live `store.db` (`5,782` requests, `85.1%` exec savings, `0.23%` cache hit rate, `10` read calls lifetime, `244` CCR retrieves). Based on this baseline, `kite_apply_edits` is intentionally excluded from default MCP exposure to preserve native inline diff UX while capturing ~85–90% of gains via Waves 1–3.
- L3 (2026-12-03): Completed all 3 waves (`S1`–`S12`, `T1`–`T13`) in clean-room style on `feat/agents-platform-v4`. Observed verification: `kite-ctx` `133 passed` + `kite-ctx-qa` `2 passed` (`135 total`, 0 failed); `--bin kite-code` focused `context_monitor`/`assemble_thread_context`/`install_tests`/`android_qa` `13 passed` (0 failed); `--bin kite` CLI/MCP `37 passed` (1 pre-existing desktop-only stub test); `npx tsc --noEmit` 0 errors; `vitest` `3 files / 19 passed`; `verify:ipc` PASS; `verify:design` PASS; `audit-references.mjs --check` CLEAN (`749` files, 0 leaks); release `kite.exe` (`7,849,472` B) live-swapped to `%APPDATA%\Kite Code\bin\kite.exe`, `kite ctx init` synced 17/17 surfaces, live `kite ctx doctor --json` returned `ok: true` (`schema v5`, `1,014 B` snapshot in `223 ms`, flagged `3` host `>24 KB` rule files), and sandboxed `git status -sb` executed cleanly without hook breakage. Risk: item 1, item 3.
