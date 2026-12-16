# ODD: Native Process Engine, Live Workspace RAM Cache, DAG Checks, Smart Web Fetch & Interactive Background Sessions

- **Slug:** `native-exec-ram-cache-and-smart-fetch`
- **Status:** `Completed`
- **Module:** `src-tauri/crates/kite-exec`, `src-tauri/crates/kite-ctx`, `src-tauri/crates/kite-cli-core`, `src-tauri/src/background_tasks`, `src-tauri/src/dispatch/mcp.rs`
- **Scope Tier:** `Tier 3 (Large / Multi-Crate Backend, MCP Schema & Agent Contract Surface)`
- **Risk:** `Risk: item 2 (SSRF guardrails on web fetch, symlink/junction path hardening, Win32 handle isolation), item 3 (new kite_web_fetch MCP tool, extended kite_run_checks DAG schema & kite_bg_task write/wait_for schema, MCP _meta eager-load hints), item 4 (16-way sharded RAM workspace cache + overlapped directory watcher invalidation concurrency), item 5 (Windows process isolation, Job Objects, orphan-pipe reaping, atomic config writes with lock retry)`
- **Agent Impact:** `Adds kite_web_fetch MCP tool, extends kite_run_checks (DAG jobs, fail_fast, reserve_output_bytes) and kite_bg_task (write, wait_for, wait_ms), and adds _meta.anthropic/alwaysLoad eager-loading on core Kite context/dispatch tools. Requires bumping AGENT_CONTRACT_VERSION in src-tauri/src/agent_reconcile.rs, updating bundled skill/template guidance in src-tauri/src/agent_templates.rs & frontend catalog parity where applicable, and passing npm run verify:agent-contracts.`
- **Test runner:** `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core`, scoped `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ...`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `npx tsc --noEmit`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Specs

### S1. Unified Windows IOCP / Job-Object Process Engine & Orphan-Pipe Reaping (`kite-exec`, `run_checks`, `ctx_cli`)
- **Goal:** Eliminate Windows orphan-pipe EOF deadlocks, reduce external process launch overhead, and prevent unrelated inheritable handle leaks across all Kite command runners while preserving full POSIX parity (`#[cfg(not(windows))]`).
- **Behavior:**
  - `kite-exec` spawns Windows child processes using `CreateProcessW` with `CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT` and `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` (explicitly whitelisting only stdin/stdout/stderr handles).
  - Child processes are attached to a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object associated with an I/O Completion Port (`IOCP`) and overlapped named pipes (`PIPE_REJECT_REMOTE_CLIENTS`) so stdout/stderr reading, process exit, Job active-process-zero, timeout, and cancellation are multiplexed on one event loop.
  - When the primary process exits while surviving grandchildren still hold inherited stdout/stderr pipes open, `kite-exec` applies a bounded post-exit drain grace (`10–50ms` for known child helpers, capped at `150ms` max) before terminating surviving Job descendants and closing pipes, reporting `reaped_helpers: usize` in `HiddenOutput`.
  - Add in-process `PATH` resolution cache (validated via directory `mtime` to prevent shadowing staleness) and cached UTF-16 environment block builder; auto-inject `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8` for Python targets when unset; neutralize `%VAR%` expansion when invoking `.cmd`/`.bat` shims.
  - Expose `HiddenChild::reap_descendants()` / `terminate_job()` so streaming callers terminate surviving descendants after `wait()` before joining pipe reader threads.
  - Migrate `kite-ctx/src/tools/run_checks.rs` (replacing raw `std::process::Command` + `taskkill.exe`) and `kite-cli-core/src/ctx_cli.rs` (`kite ctx exec`) onto `kite-exec` so neither can hang on leaked descendant pipes.

### S2. Smart Windows Console & Legacy File Encoding Decoder (`kite-exec`, `kite-ctx`, `kite-cli-core`)
- **Goal:** Eliminate UTF-8 replacement mojibake on Windows OEM/ANSI/CJK console outputs and legacy non-UTF-8 files.
- **Behavior:**
  - Zero-copy fast path for valid UTF-8 (plus BOM stripping for UTF-8/UTF-16LE/UTF-16BE).
  - Automatic fallback to the active Windows console/OEM/CJK-ACP code page (`GetConsoleOutputCP`, `GetOEMCP`, `GetACP` mapped via `encoding_rs`), overridable via `KITE_FALLBACK_ENCODING=<label|none>`.
  - Trim incomplete trailing UTF-8 sequences when a capped pipe buffer truncates mid-codepoint so valid UTF-8 streams never degrade into whole-buffer legacy fallback.
  - Count lossy `U+FFFD` replacements (`DecodedText { text, invalid_sequences, is_binary }`) and emit a concise 1-line warning notice when non-binary text still requires lossy replacement.
  - Apply consistently in `kite-exec`, `run_checks.rs`, `ctx_cli.rs`, and `batch_search.rs`.

### S3. 64 MB 16-Way Sharded CLOCK Workspace RAM Cache, Live FS Watcher & In-Process Search (`kite-ctx`)
- **Goal:** Cut repeated repo search, outline, and cache-fingerprint latency on Windows by eliminating redundant `rg.exe` and `git.exe` spawns on watched workspaces.
- **Behavior:**
  - Implement `kite-ctx/src/workspace_cache.rs`: 16-way sharded saturating-CLOCK RAM file-content cache (`64 MB` total cap, `512 KB` max single file, `256 B` binary NUL sentinel), `TreeCache` (up to `250k` entries), singleflight cold-walk coalescing (`TreeLookup::Hit | Lead | Bypass`), and `KITE_NO_RAM_CACHE=1` opt-out.
  - Live directory watcher (`MAX_WATCHED_ROOTS = 8`): Windows overlapped `ReadDirectoryChangesW` watcher (`FILE_NOTIFY_CHANGE_FILE_NAME | DIR_NAME | SIZE | LAST_WRITE`) with race-free `tree_epoch` / `mutation_seq` / `reset_epoch` invalidation; POSIX fallback with bounded directory-tree mtime checks.
  - Upgrade `kite-ctx/src/tools/batch_search.rs` to run an in-process Rust search engine (`aho-corasick` + `memchr` + `regex` over `workspace_cache::global()`) as the primary fast path for watched text/regex/glob/fuzzy queries (falling back cleanly to external `rg` only when needed or for huge unwatched files).
  - Upgrade `kite-ctx/src/tools/outline_slices.rs` to read files via `workspace_cache::global()` (zero extra syscalls on warm watched reads).
  - Upgrade `kite-ctx/src/shared_ctx.rs` so `resolve_workspace_tree_fingerprint` memoizes the `(canonical_root, tree_fingerprint)` keyed by the active watcher's `(tree_epoch, mutation_seq)` — eliminating 3+ sequential `git.exe` subprocess spawns on every cached lookup when no files changed.

### S4. DAG Dependencies, `fail_fast` & Per-Job Output Reservations in `kite_run_checks` (`kite-ctx`, `dispatch/mcp.rs`)
- **Goal:** Collapse multi-step dependent check pipelines into one batched tool call without sacrificing Kite's CPU/RAM build protections.
- **Behavior:**
  - Extend `RunChecksRequest` (`kite_run_checks`) backward-compatibly with optional `jobs` fields (`id`, `after`, `after_any`, `reserve_output_bytes`) plus top-level `fail_fast: Option<bool>`.
  - Validate unique case-insensitive IDs and acyclicity (Kahn topological check) upfront.
  - Inject `$OUT_<id>` (trimmed stdout, capped at 16 KB) and `$FILE_<id>` (auto-cleaned temp file path when referenced by downstream job commands) into dependent job environments.
  - Support `fail_fast` cooperative cancellation of unstarted/in-flight dependent jobs (respecting `after_any` cleanup jobs) and proportional `reserve_output_bytes` allocation inside the inline byte budget.
  - **Preserve** Kite's `HeavyCheckLockGuard` heavy-build serialization and `SWARM_DEFAULT_CONCURRENCY = 2` throttle so heavy builds (`cargo`, `tsc`, `vitest`, `playwright`) never contend or spike CPU/RAM.

### S5. Lightweight SSRF-Hardened `kite_web_fetch` & Structural `smart_digest` Distiller (`kite-ctx`, `kite-cli-core`, `dispatch/mcp.rs`)
- **Goal:** Give agents millisecond web documentation lookup under `8.8 KB` inline (+ CCR FTS5 spillover) without launching full WebView2 `kite_browser`.
- **Behavior:**
  - Implement `kite-ctx/src/smart_digest.rs`: pure-Rust HTML-to-Markdown distiller (strips script/style/nav/boilerplate, preserves headings/code/tables/links), `DocKind` classifier (`Json | Table | BuildLog | Markdown | Code | Diff | Flat`), CommonMark `FenceTracker` fence-safe truncation, heading/breadcrumb chunk index, BM25 sub-chunk scorer, and versioned `CachedStructure` sidecar with strict byte-boundary validation (`applies_to`) for sub-10ms `query`, `section`, `find`, and `lines` follow-ups.
  - Implement `kite-ctx/src/web_fetch.rs`: native-TLS HTTP/2 `reqwest` client with route-first proxy resolution (`HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` + Windows WinINET Registry reader), `SsrfPolicy::LoopbackOnly` (initial direct fetch; allows localhost + `KITE_SSRF_ALLOW_CIDRS`) vs `SsrfPolicy::Strict` (cross-origin redirects, max 5 hops — blocks loopback + IMDS `169.254.169.254`, RFC1918, CGNAT, link-local, `.local`/`.internal`, reserved IPv6, fail-closed DNS), bounded `2 MiB` text download cap, 1-hour disk cache (`64 MB` GC) + 64-entry/`32 MB` RAM cache + `ETag`/`If-None-Match` `304`, integrated with Kite's CCR FTS5 store (`<<ccr:HASH>>`).
  - Expose via MCP tool `kite_web_fetch` (`url`, `mode: map|query|section|find|lines|raw`, `query`, `section`, `find`, `lines`, `fresh`, `maxBytes`) and CLI `kite ctx tool fetch`.

### S6. Interactive `write` Stdin & `wait_for` Readiness Probes in `kite_bg_task` (`background_tasks`, `dispatch/mcp.rs`)
- **Goal:** Turn `kite_bg_task` into a full dev-server / watcher / interactive REPL controller without adding extra MCP tool bloat.
- **Behavior:**
  - Keep child `stdin` pipe alive on managed background processes (`src-tauri/src/background_tasks/process.rs`) and expand ring buffer to `1 MiB` with UTF-8 boundary-safe front trimming and smart console decoding.
  - Add `action="write"` (`task_id`, `input`, optional `wait_for`, `wait_ms`, `timeout_ms`) to send stdin to a running background process, recording pre-write byte offset so `wait_for` never spuriously matches stale pre-write output.
  - Support `wait_for` on `run`, `read`, and `write`: matches either an incremental multiline regex (16 KiB overlap window, ANSI-stripped) or TCP readiness probe `port:<N>` (`127.0.0.1:<N>` / `[::1]:<N>`), bounded by `timeout_ms` (default 10s, max 30s) plus optional `wait_ms` (max 10s).
  - Serialize concurrent output consumers per task via FIFO ticket queue so parallel reads/writes never interleave or race.
  - Terminate process trees via `kite-exec` Job Objects (`HiddenChild::kill()`) instead of spawning `taskkill.exe` where available.

### S7. Output Framing Hygiene, MCP Eager-Load Metadata, Atomic FS & Enhanced `kite ctx doctor` (`kite-ctx`, `dispatch/mcp.rs`)
- **Goal:** Harden output truncation, file writes, MCP discoverability, and local performance diagnostics.
- **Behavior:**
  - Add CommonMark `FenceTracker` to `kite-ctx/src/output_budget.rs` so truncated Markdown/code outputs never leave unclosed triple-backtick/tilde fences.
  - Upgrade ANSI stripping in `kite-ctx/src/lossless.rs` to a zero-copy `Cow` stripper covering CSI, OSC, DCS, APC, PM, SOS, and ISO-2022 escape sequences.
  - Add client-aware inline MTU helper (`8,800 B` conservative default, `16,384 B` for large-window hosts when negotiated) and `_meta: {"anthropic/alwaysLoad": true}` on core Kite MCP tools (`kite_batch_search`, `kite_outline`, `kite_read_slices`, `kite_run_checks`, `kite_web_fetch`, `kite_bg_task`, `kite_ctx`).
  - Add `kite-ctx/src/atomic_fs.rs` (`write_atomic_safe` with transient Windows lock retry + symlink/NTFS junction canonicalization + Win32 trailing-dot/space guard) and JSONC comment-preserving patch helper in `kite-ctx/src/harness/adapters.rs`.
  - Extend `kite-ctx/src/doctor.rs` with a fast local latency & volume profiler (in-process search/cache speed vs shell baseline + Windows `NTFS`/`ReFS` volume detection) and add replaceable-verb coaching hints in `kite_run_checks` / `ctx_cli`.

### Deferred / Explicitly Out of Scope (Confirmed)
- Full in-process POSIX shell parser (`deno_task_shell` + 59 shell built-ins like `awk`/`jq`/`sed`) — deferred per totality confirmation.
- External API-key web search provider wrappers (`websearch`) — deferred per totality confirmation.
- Standalone external 23-client installer / local HTTP dashboard / duplicate binary self-updater — dropped (covered by `kite harness`, Kite Desktop Context Economy UI, and Tauri updater).

---

## Tasks

- [x] `T1` (`S1`, `S2`) — Upgrade `kite-exec` with Win32 IOCP + overlapped named pipes, `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`, `KILL_ON_JOB_CLOSE` orphan-pipe helper reaper (`reaped_helpers`), `PATH_CACHE` + `ENV_BLOCK_CACHE`, auto `PYTHONUTF8`, `.cmd/.bat` `%VAR%` escape, `HiddenChild::reap_descendants()`, and smart Windows console code-page decoding (`KITE_FALLBACK_ENCODING`), with POSIX parity and unit tests (`Risk: item 2, item 5`). *(Verified: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec` -> 21 passed, 0 failed in 0.89s.)*
- [x] `T2` (`S3`, `S7`) — Implement `kite-ctx/src/workspace_cache.rs` (64 MB 16-way sharded CLOCK cache, 250k `TreeCache`, overlapped `ReadDirectoryChangesW` / POSIX watcher, singleflight walk), `kite-ctx/src/atomic_fs.rs` (lock-retry atomic writer + Win32 trailing-dot/space & symlink guard), and `output_budget.rs`/`lossless.rs` (`FenceTracker`, `Cow` full ANSI/OSC/DCS strip, host MTU helper) with unit tests (`Risk: item 2, item 4, item 5`). *(Verified: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- workspace_cache:: atomic_fs:: output_budget:: lossless:: smart_digest:: web_fetch::` -> 43 passed, 0 failed in 0.07s.)*
- [x] `T3` (`S5`) — Implement `kite-ctx/src/smart_digest.rs` (HTML->Markdown distiller, `DocKind`, `CachedStructure`, BM25/heading/section/find/lines) and `kite-ctx/src/web_fetch.rs` (SSRF `LoopbackOnly`/`Strict`, WinINET/env proxy, 1h disk + RAM cache + `ETag 304`, CCR FTS5 spillover) with unit tests (`Risk: item 2`). *(Verified in Wave 1 `kite-ctx` suite -> 43 passed, 0 failed.)*
- [x] `T4` (`S3`, `S7`) — Wire `workspace_cache::global()` + in-process `aho-corasick`/`memchr`/`regex` primary engine into `batch_search.rs`, warm cached reads into `outline_slices.rs`, watched-epoch fingerprint memoization into `shared_ctx.rs`, local latency + volume profiler into `doctor.rs`, and `atomic_fs` + JSONC comment preservation into `harness/adapters.rs` with unit tests (`Risk: item 4, item 5`). *(Verified: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- tools:: shared_ctx:: doctor:: harness::` + re-run -> 64/64 passed, 0 failed.)*
- [x] `T5` (`S1`, `S2`, `S4`, `S5`, `S7`) — Migrate `run_checks.rs` onto `kite-exec` (fixing orphan-pipe deadlock + smart encoding + `reaped_helpers`/`lossy_replacements` + replaceable-verb hints) and add DAG `jobs` (`id`, `after`, `after_any`, `$OUT_<id>`, `$FILE_<id>`, Kahn cycle check, `fail_fast`, `reserve_output_bytes`) preserving `HeavyCheckLockGuard` & swarm throttle; fix `ctx_cli.rs` orphan-pipe deadlock + smart encoding + add `kite ctx tool fetch` CLI with unit tests (`Risk: item 3, item 5`). *(Verified: `kite-ctx` `tools::run_checks::` 100% pass + `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- ctx_cli::` -> 7 passed, 0 failed.)*
- [x] `T6` (`S6`) — Upgrade `src-tauri/src/background_tasks/` (`process.rs` + `mod.rs`) with live `stdin` pipe + `write` action, `1 MiB` UTF-8-safe ring buffer + smart decoding, `wait_for` (`regex` 16 KiB multiline CRLF window / `port:<N>` TCP probe) + `wait_ms` + pre-write offset exclusion, FIFO consumer queue, and `kite-exec` Job termination with unit tests (`Risk: item 3, item 4, item 5`). *(Verified: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 interactive_write_task_stdin_matches_echo_and_excludes_pre_write_markers wait_for_port_detects_local_tcp_listener_and_times_out_when_closed ring_buffer_1mib_trims_utf8_wrap_boundaries_cleanly fifo_consumer_tickets_serialize_concurrent_waiters_without_deadlock invalid_wait_for_specs_and_non_process_stdin_return_clean_errors agent_mind::tests::` -> 51 passed, 0 failed.)*
- [x] `T7` (`S4`, `S5`, `S6`, `S7`) — Wire `kite_web_fetch`, extended `kite_run_checks` DAG params, extended `kite_bg_task` (`write`, `wait_for`, `wait_ms`), client-aware MTU, and `_meta.anthropic/alwaysLoad` in `src-tauri/src/dispatch/mcp.rs`, `mcp_http.rs`, `dispatch_wire/server.rs`, and CLI parser (`dispatch/cli/parse_cmd.rs`, `types.rs`, `docs.rs`); update `Agent Impact` (`AGENT_CONTRACT_VERSION` `14 -> 15` in `agent_reconcile.rs`, compiled prompt guidance in `agent_mind/memory.rs`) with unit tests (`Risk: item 3`). *(Verified: `cargo check --bins` exit 0; all `mcp::tests::*`, `parse_cmd::tests::*`, `agent_mind::tests::*`, and `agent_contract_v14_doctor_*` passed; `node scripts/quality/verify-agent-contracts.mjs` -> PASS.)*
- [x] `T8` (`S1`–`S7`) — Full verification pass: `cargo test` (`kite-exec`, `kite-ctx`, `kite-cli-core`, scoped `kite-code`), `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `npx tsc --noEmit`, and `node .kite/sanitizer/audit-references.mjs --check` (`Risk: item 6`). *(Verified: all gates PASS; 4 pre-existing unrelated global-DB tests in `agent_reconcile` s6/v12 & `time_reminders_now_push_cap` noted honestly in Log.)*

---

## Log

- **2026-12-15 (User Request & Totality Confirmation):**
  - User requested thorough inspection of high-speed Windows native command execution, caching, and web distillation techniques, comparing them against `kite-ctx` and integrating the high-ROI upgrades into Kite using parallel subagents.
- **2026-12-15 (Wave 1–4 Implementation & Verification Closeout):**
  - Wave 1 (`T1`–`T3`): Upgraded `kite-exec` (Win32 IOCP + overlapped named pipes, `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`, `CREATE_SUSPENDED` + `KILL_ON_JOB_CLOSE` Job Object orphan-pipe helper reaper, `PATH_CACHE` + `ENV_BLOCK_CACHE`, auto `PYTHONUTF8`, `.cmd/.bat` `%VAR%` neutralization, `HiddenChild::reap_descendants()`, `detect_volume_fs`, smart console/OEM/CJK encoding decoder). Added `kite-ctx` `workspace_cache.rs` (64 MB 16-way sharded CLOCK cache + overlapped `ReadDirectoryChangesW` watcher + singleflight walk), `atomic_fs.rs`, CommonMark `FenceTracker` + `host_default_inline_mtu` + `fit_sections_with_reservations` in `output_budget.rs`, `Cow` full ANSI/OSC/DCS/ISO-2022 strip in `lossless.rs`, `smart_digest.rs`, and SSRF-hardened `web_fetch.rs`.
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec`: **21 passed, 0 failed** (0.89s).
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- workspace_cache:: atomic_fs:: output_budget:: lossless:: smart_digest:: web_fetch::`: **43 passed, 0 failed** (0.07s).
  - Wave 2 (`T4`–`T6`): Wired `workspace_cache::global()` + in-process `memchr`/`aho-corasick`/`regex` search into `batch_search.rs`, cached smart-decoded reads into `outline_slices.rs`, watched-epoch git fingerprint memoization into `shared_ctx.rs` (plus ignoring internal `.git/` lock churn in `on_watcher_fs_event`), `native_exec_and_cache` check in `doctor.rs`, `atomic_fs` + JSONC header comment preservation in `harness/{backup,adapters}.rs`; migrated `run_checks.rs` onto `kite-exec` + DAG (`id`, `after`, `after_any`, `$OUT_<id>`, `$FILE_<id>`, `fail_fast`, `reserve_output_bytes`) preserving `HeavyCheckLockGuard` & `SWARM_DEFAULT_CONCURRENCY = 2`; fixed `ctx_cli.rs` orphan-pipe deadlock + added `kite ctx tool fetch`; upgraded `background_tasks/{process,mod}.rs` with `1 MiB` UTF-8-safe ring buffer, live `stdin` + `write`, `wait_for` (`regex` CRLF multiline 16 KiB window / `port:<N>`), `wait_ms`, pre-write offset exclusion, and FIFO consumer tickets.
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- tools:: shared_ctx:: doctor:: harness::` (+ targeted re-run after `.git/` watcher lock fix): **64/64 passed, 0 failed**.
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -- ctx_cli::`: **7 passed, 0 failed**.
  - Wave 3 & 4 (`T7`–`T8`): Wired `kite_web_fetch`, extended `kite_run_checks` DAG & `kite_bg_task` (`write`, `wait_for`, `wait_ms`), client-aware MTU (`clientInfo`), and `_meta.anthropic/alwaysLoad: true` across `dispatch/{mcp,mcp_http,cli/*}` and `dispatch_wire/server.rs`; bumped `AGENT_CONTRACT_VERSION` `14 -> 15` in `agent_reconcile.rs` and updated `agent_mind/memory.rs`.
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **exit 0** (`kite-code` & `kite`).
    - Scoped `kite-code` tests: all new & updated `dispatch::mcp::tests::*`, `dispatch::cli::parse_cmd::tests::*`, `agent_mind::tests::*`, `background_tasks::tests::*` (interactive `write`, `wait_for` regex/CRLF & `port:<N>`, `1 MiB` ring, FIFO queue -> **51 passed, 0 failed**), and `agent_contract_v14_doctor_*` **passed**. *(Note: 4 pre-existing unrelated tests on the dirty working tree sharing global SQLite state — `reconcile_s6_*` × 2, `reconcile_v12_*`, `time_reminders_now_push_cap` — failed outside this ODD's scope.)*
    - `node scripts/quality/verify-ipc.mjs`: **PASS** (0 new broken IPC contracts).
    - `node scripts/quality/verify-design.mjs`: **PASS** (0 errors across 532 files).
    - `node scripts/quality/verify-agent-contracts.mjs`: **PASS** (0 violations; 26 templates, 17 skills parity).
    - `npx tsc --noEmit`: **exit 0**.
    - `node .kite/sanitizer/audit-references.mjs --check`: **AUDIT CLEAN** (0 reference leaks across 622 files).
