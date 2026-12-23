# `kite-ctx` v1.0 Phase 2 — Hermetic Dependency-Closure Check Cache, Speculative Shadow Verification & Swarm Singleflight

- **Slug**: `kite-ctx-v1-p2-speculative-and-hermetic-exec`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/{hermetic.rs,singleflight.rs,shadow_verify.rs,daemon/{server.rs,graph_ext.rs,speculative_ext.rs},tools/run_checks.rs,hooks.rs,store.rs,doctor.rs,lib.rs}`, `src-tauri/crates/kite-cli-core/src/ctx_cli_graph.rs`
- **Scope Tier**: Tier 3 (New dependency-closure hermetic check cache backed by `kite-graph` + `ctx.db`, background cancelable shadow verification under `HeavyCheckLockGuard` with compact `<= 3`-line failure injection at hook/tool boundaries, and in-flight swarm singleflight coalescing inside `kite-ctxd`)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — preserves existing kite_run_checks, kite_batch_search, and hook JSON schemas without adding or renaming MCP tools or changing agent autonomy/policy contracts; shadow failure diagnostics reuse the existing PostToolUse/PreToolUse additionalContext channel.`
- **Risk**: `item 1 (new hermetic_check_cache schema table / migration in ctx.db surviving sessions and reboots), item 2 (strict read-only check command allowlist for background shadow execution — never speculatively run mutating, networked, or arbitrary shell commands), item 3 (backwards-compatible RunChecksResponse + daemon RPC methods check_hermetic_lookup/run_checks_singleflight/shadow_notify_edit/shadow_drain_diagnostics), item 4 (in-flight singleflight broadcast races, watcher-triggered shadow cancellation vs HeavyCheckLockGuard serialization, cross-process lock hygiene without deadlock), item 5 (zero Windows console flashes via kite_ctx::hidden_command / kite_exec with hard cancellation on superseded edits), item 6 (release-mode benchmarks verifying <5 ms hermetic hits, 0 ms shadow hits, 1x execution across N concurrent swarm workers, and zero stale false-positive cache hits)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 hermetic:: singleflight:: shadow_verify:: run_checks:: daemon::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Dependencies & Preconditions

- **Prerequisite**: `odd/tasks/kite-ctx-v1-p1-daemon-and-semantic-graph.md` MUST be `done` with `kite-graph`, `GraphPool`, and resident `kite-ctxd` verified in `--release` mode before starting ODD 2 code edits.

## Non-Goals

- Does NOT implement Swarm KV-Prefix Coalescing, Free-Ride Cold-Boundary Compaction, or the opt-in localhost HTTP Wire Proxy (tracked in ODD 3).
- Does NOT speculatively execute arbitrary user shell commands, package installs, git writes, deploys, or networked scripts in shadow verification — ONLY strictly allowlisted read-only verification targets (`cargo check`, `cargo test --no-run` / scoped crate tests, `tsc --noEmit`, `vitest run <file>`, `pytest <file>`, `go test <pkg>`).
- Does NOT grow legacy megafiles (`tools/run_checks.rs` baseline `3,070` lines, `hooks.rs` baseline `3,761` lines, `store.rs` baseline `1,883` lines) past their `verify:design` baselines; all new engines live in fresh modular files strictly `<= 1,000` lines.

---

## Specs

### S1 — Hermetic Dependency-Closure Check Cache (`src-tauri/crates/kite-ctx/src/hermetic.rs`, `<= 1,000` LOC)
- Verbatim:
  > "Cache Hermética de Checks por Clausura de Dependencias: Usa `kite-graph` para resolver la clausura transitiva real de archivos de cada target (`cargo check/test`, `vitest`, `tsc`, `pytest`, `go test`) + configs/lockfiles -> hash `blake3` persistido en `ctx.db` (sobrevive sesiones, subagentes y reinicios). Editar archivos no relacionados no invalida checks: hit en `<5 ms` y `0%` CPU."
- Behavior:
  1. **Target Classification & Transitive Dependency Closure**:
     - Parse canonical check commands (`cargo check`, `cargo test`, `cargo clippy`, `vitest`, `npx vitest`, `tsc`, `npx tsc`, `pytest`, `go test`) into a structured `CheckTarget`:
       - **Rust (`cargo check/test/clippy`)**: resolve target crate directory from `-p <pkg>` or `--manifest-path` (or workspace root), include crate's own source files + local path-dependency crates parsed from `Cargo.toml` + `Cargo.toml` + workspace `Cargo.toml` + `Cargo.lock` + `.cargo/config.toml` + `rust-toolchain.toml` (when present) + compiler/toolchain version fingerprint.
       - **TypeScript / Vitest (`tsc`, `vitest`)**:
         - For scoped `vitest run <file>` / `npx vitest run <file>`: start from `<file>` in `kite-graph` and compute the forward transitive import/type/call closure (`Imports | Calls | Implements | Inherits | TypeRef`) plus `package.json`, lockfile (`package-lock.json` / `pnpm-lock.yaml`), `tsconfig*.json`, and `vitest.config.*`.
         - For `tsc --noEmit` (or `tsconfig` project): include all `.ts/.tsx/.d.ts` files covered by that project + `tsconfig*.json` + `package.json` + lockfile.
       - **Python (`pytest <target>`)**: start from `<target>` (file or package dir) in `kite-graph` forward import closure + `pyproject.toml` / `pytest.ini` / `requirements*.txt` / `uv.lock` / `poetry.lock`.
       - **Go (`go test <pkg>`)**: package directory `.go` files + transitive intra-module imports via `kite-graph` + `go.mod` + `go.sum`.
     - Compute deterministic **`blake3` closure fingerprint**: sort all relative paths in closure, hash `(rel_path, content_blake3_from_graph_or_disk)` plus canonical normalized command + env-relevant flags (`RUSTFLAGS`, `NODE_ENV`, `CARGO_FEATURES`).
     - Safety invariant: if a command is non-deterministic, has shell metacharacters, uses `--nocapture`/`--fresh`, or targets an unknown tool, fall back safely to legacy full-tree fingerprint or uncached execution (zero false-positive hits!).
  2. **Persistent Hermetic Cache Store (`ctx.db`)**:
     - Store hermetic entries in `tool_cache` (keyed by `"hermetic_v1:<closure_blake3>"` under `tool_name = "kite_hermetic_check"`, surviving sessions, subagents, and reboots with configurable TTL default `7 days`) PLUS fast in-daemon RAM LRU mirror inside `kite-ctxd` for `< 1–5 ms` lookup with `0%` CPU!
     - Wire into `tools/run_checks.rs::execute_run_checks` (and `kite ctx exec` for eligible check commands): try hermetic closure lookup FIRST before spawning subprocesses; on miss, execute normally and persist result under the exact hermetic closure hash (recording `cache_hit = true` and `overhead_ms` in `SavingsLedger`).
- Checks:
  - Unit tests for all 5 ecosystems (`cargo`, `vitest`, `tsc`, `pytest`, `go test`) proving:
    1. Editing an **unrelated** file (e.g. `README.md`, another crate, or unimported module) yields **identical** closure hash and `< 5 ms` cache hit (command NOT re-executed).
    2. Editing **any file inside the transitive closure** (direct file, 2-hop imported dependency, or `Cargo.toml`/`tsconfig.json`/`package.json`) changes the closure hash immediately and forces a fresh run (zero stale hits!).
    3. Persistence across separate `ContextEngine` instances (simulated reboot/new session) hits cleanly from `ctx.db`.
- Risk: `item 1 (ctx.db persistence), item 3 (RunChecks cache lookup contract), item 6 (zero false-positive soundness tests)`

### S2 — Speculative Shadow Verification in LLM Think Time (`src-tauri/crates/kite-ctx/src/shadow_verify.rs`, `<= 1,000` LOC)
- Verbatim:
  > "Shadow Verification en Think Time del LLM: Al detectar `edit_file` o mutación del watcher, mientras el LLM sigue razonando/streameando, `kite-ctxd` pre-ejecuta el check mínimo afectado en background bajo `HeavyCheckLockGuard` (cancelable si llega otra edición). Si el agente pide ese check segundos después -> resultado instantáneo (`0 ms`). Si falla compilación/tipos en shadow -> adjunta diagnóstico compacto (<=3 líneas) en la siguiente frontera de hook/tool, eliminando un round-trip completo de LLM."
- Behavior:
  1. **Minimal Affected Check Planner**:
     - Given `(workspace_root, changed_rel_path)` from either an edit notification (`PostToolUse` hook / MCP edit notification / RPC `shadow_notify_edit`) or OS watcher mutation inside `kite-ctxd`:
       - Consult `kite-graph` (`affected_tests` + crate/project ownership) to choose **at most 1 minimal fast read-only check** for that edit:
         - Rust file inside workspace crate `X` (e.g. `src-tauri/crates/kite-graph/...`) -> `cargo check --manifest-path <manifest> -p <X>` (never unfiltered workspace or monolith unless directly edited and allowed).
         - TypeScript/TSX file with linked test via `kite-graph` -> scoped `npx vitest run <test_file>` or `npx tsc --noEmit` when no unit test exists.
         - Python file -> `pytest -q <linked_test>` (if linked test exists).
         - Go file -> `go test ./<pkg>`.
     - Enforce strict read-only safety allowlist + opt-out gate (`KITE_CTX_NO_SHADOW=1`).
  2. **Cancelable Background Runner under `HeavyCheckLockGuard`**:
     - Debounce rapid bursts (`150 ms` default, configurable for tests) per `(workspace_root, target_key)`.
     - Maintain an `AtomicBool` cancellation token + generation counter per workspace target. When a newer edit arrives for the same closure, set `cancelled = true`, terminate the stale child process cleanly (zero leaked children, zero Windows console popup via `hidden_command`/`kite_exec`), and reschedule for the newest content hash.
     - Acquire `acquire_workspace_heavy_check_lock` with non-blocking/short wait so shadow verification NEVER starves foreground user/agent builds! If a foreground build already holds the heavy lock, defer/skip cleanly.
     - On completion:
       - Verify closure hash STILL matches disk (re-check against generation/hash — never cache stale results!).
       - Write the verified result directly into the **Hermetic Check Cache** (`S1`) under that closure hash -> when the agent runs that check seconds later, it gets an instant **`0 ms` shadow hit**!
       - If the shadow check **failed** (compile/type/test error), synthesize a compact **`<= 3`-line diagnostic** (`[shadow-verify FAIL] <cmd>\n<first error file:line: msg>\n<second line or hint>`) and enqueue it in the daemon's per-workspace/session diagnostic mailbox.
  3. **Hook/Tool Boundary Diagnostic Delivery**:
     - Expose RPC methods `shadow_notify_edit`, `shadow_status`, and `shadow_drain_diagnostics(cwd, session_id)` on `kite-ctxd`.
     - On the next `PostToolUse` / `PreToolUse` hook boundary (or `kite_run_checks` / `ctx_capsule` call), drain any matching pending `<= 3`-line shadow failure diagnostic (dropping stale diagnostics whose closure hash has since been fixed!) and emit it once via `additionalContext` — saving an entire LLM round-trip!
- Checks:
  - Unit & integration tests proving:
    1. Editing a file triggers background shadow check -> result lands in hermetic cache -> subsequent `execute_run_checks` hits at `~0 ms` without re-executing!
    2. Rapid second edit cancels the first in-flight shadow run cleanly and only caches the latest valid result.
    3. Failing shadow check produces a strictly `<= 3`-line diagnostic drained once at the next boundary, and is automatically invalidated if the file is fixed before drain.
    4. Active foreground `HeavyCheckLockGuard` prevents shadow starvation (shadow backs off cleanly).
- Risk: `item 2 (strict read-only command allowlist), item 4 (cancellation & HeavyCheckLockGuard contention), item 5 (zero Windows console flashes & child process cleanup)`

### S3 — Swarm Singleflight In-Flight Coalescing (`src-tauri/crates/kite-ctx/src/singleflight.rs`, `<= 1,000` LOC)
- Verbatim:
  > "Swarm Singleflight: Coalescing en vuelo para `N` workers paralelos: si varios subagentes solicitan el mismo check o búsqueda sobre la misma clausura de archivos, se ejecuta UNA vez y todos comparten el resultado."
- Behavior:
  1. **Generic Thread-Safe Singleflight Coordinator (`SingleflightGroup<K, V>`)**:
     - Keyed by `(operation_kind, workspace_root, closure_or_tree_hash, canonical_request_hash)`.
     - First caller becomes **leader**, inserts an in-flight slot `(Mutex<Option<Result<V, String>>>, Condvar)` into the group map, executes the work outside the map lock, broadcasts the completed result to all waiting **followers**, and removes the slot atomically (panic-safe RAII guard ensures followers NEVER hang even if leader panics or returns an error!).
     - Supports both:
       - **Checks** (`run_checks` individual commands keyed by hermetic closure hash + canonical command).
       - **Batched Searches & Graph Capsules** (`batch_search` / `graph_explore` keyed by `(cwd, watcher_mutation_seq, canonical_query)`).
     - Tracks telemetry counters: `executions`, `coalesced_followers`, `wait_ms_saved`.
  2. **Resident Daemon Integration (`kite-ctxd`)**:
     - Wire a shared `SingleflightCoordinator` inside `kite-ctxd` (`daemon/speculative_ext.rs` + `daemon/server.rs`) so `N` parallel subagents/swarm workers connecting over Named Pipe / UDS share ONE singleflight table!
     - Add `run_checks` daemon RPC routing in `kite_run_checks` (opt-in fail-open via `try_call_default_with_timeout`, falling back seamlessly to in-process singleflight + hermetic cache when `KITE_CTX_NO_DAEMON=1`).
- Checks:
  - Concurrency tests spawning `N = 8` parallel threads (and `N = 6` parallel `kite-ctxd` RPC clients) issuing the exact same slow check (`150 ms`) and the exact same search concurrently -> verify underlying work executes **EXACTLY ONCE** (`exec_count == 1`), all `N` callers receive identical successful results, and `coalesced_followers == N - 1`.
  - Panic/error safety test verifying followers wake up immediately with an error rather than deadlocking if the leader fails.
- Risk: `item 4 (concurrent leader/follower broadcast & panic safety), item 3 (daemon run_checks RPC parity)`

### S4 — Observability, Doctor Integration & Release Benchmark Gate
- Behavior:
  1. Surface hermetic cache hit rate, shadow verification status (`queued`, `completed`, `shadow_hits`, `diagnostics_delivered`), and singleflight coalescing stats (`coalesced_count`) in `kite ctx doctor` and `kite ctx daemon status --json`.
  2. Run `--release` benchmarks (`N >= 7`, per `.agents/skills/benchmark-checklist/SKILL.md`) verifying:
     - Hermetic cache hit after editing an unrelated file: **`< 5 ms`**, `0%` subprocess CPU, `>= 40–65%` cache hit rate on realistic mixed-edit check replay (vs `0.29%` in `v0.6.0`).
     - Shadow verification hit after edit + think-time pause: **`< 5 ms`** (target `~0 ms` check execution time).
     - Swarm Singleflight with `N = 6` concurrent workers on identical check: **`1` execution** (`5` coalesced), total wall-clock ~= 1x instead of 6x!
  3. Run full quality gates (`cargo check --bins`, scoped `cargo test`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`) + independent read-only `sentinel` audit.
- Risk: `item 6 (benchmark rigor and adversarial verification)`

---

## Tasks

### Wave 1 — Hermetic Closure Engine & Swarm Singleflight (Parallel Disjoint Surfaces)
- [x] **T1** (`S1`, Risk: `item 1 (ctx.db persistence), item 6 (closure soundness)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/hermetic.rs` (`CheckTarget` parser for `cargo`, `vitest`, `tsc`, `pytest`, `go test`, `kite-graph` transitive closure + config/lockfile `blake3` fingerprint, persistent `ctx.db` + RAM LRU cache) with unit tests across all 5 ecosystems proving unrelated edits hit `< 5 ms` and transitive/config edits invalidate immediately.
- [x] **T2** (`S3`, Risk: `item 4 (concurrent leader/follower broadcast & panic safety)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/singleflight.rs` (panic-safe `SingleflightGroup`, check & search key derivation, telemetry counters) with `N = 8` concurrency and leader-panic/error regression tests.

### Wave 2 — Shadow Verification Scheduler & Daemon / `run_checks` / Hook Integration (Parallel Disjoint Surfaces)
- [x] **T3** (`S2`, Risk: `item 2 (read-only allowlist), item 4 (cancellation & HeavyCheckLockGuard), item 5 (hidden exec)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/shadow_verify.rs` (minimal affected check planner via `kite-graph`, debounced cancelable background runner under `HeavyCheckLockGuard`, hermetic cache write-back, compact `<= 3`-line failure diagnostic mailbox with stale-invalidation) and unit/integration tests.
- [x] **T4** (`S1, S2, S3, S4`, Risk: `item 3 (daemon RPC & run_checks contract), item 4 (multi-client singleflight)`, route: `subagent:backend`): Wire `hermetic`, `singleflight`, and `shadow_verify` into `daemon/speculative_ext.rs` (or `daemon/graph_ext.rs`), `tools/run_checks.rs` (net-zero/minimal lines respecting baseline), `hooks.rs` (`PostToolUse` edit trigger + `<= 3`-line diagnostic drain), `doctor.rs`, and `kite-cli-core/src/ctx_cli_graph.rs` (`daemon shadow-status` / `check` routing).

### Wave 3 — Coordinator Verification, `--release` Benchmarks & Independent Sentinel Audit
- [x] **T5** (`S4`, Risk: `item 6 (monolith compile, benchmarks & quality gates)`, route: `coordinator`): Run batched `cargo check --bins`, scoped `cargo test`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, and `--release` `N >= 7` benchmarks proving `< 5 ms` hermetic hit, `0 ms` shadow hit, and `1x` execution across `N = 6` parallel swarm workers.
- [x] **T6** (`S4`, Risk: `item 6 (independent adversarial review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over full ODD 2 diff, fix any confirmed findings, close ODD 2, and sync Kite Unified Memory.

---

## Log

- **L1 (2026-12-23 — ODD 2 Authoring)**:
  - User request (verbatim):
    > "ODD 2 — `odd/tasks/kite-ctx-v1-p2-speculative-and-hermetic-exec.md`: 1. Cache Hermética de Checks por Clausura de Dependencias: Usa `kite-graph` para resolver la clausura transitiva real de archivos de cada target (`cargo check/test`, `vitest`, `tsc`, `pytest`, `go test`) + configs/lockfiles -> hash `blake3` persistido en `ctx.db` (sobrevive sesiones, subagentes y reinicios). Editar archivos no relacionados no invalida checks: hit en `<5 ms` y `0%` CPU. 2. Shadow Verification en Think Time del LLM: Al detectar `edit_file` o mutación del watcher, mientras el LLM sigue razonando/streameando, `kite-ctxd` pre-ejecuta el check mínimo afectado en background bajo `HeavyCheckLockGuard` (cancelable si llega otra edición). Si el agente pide ese check segundos después -> resultado instantáneo (`0 ms`). Si falla compilación/tipos en shadow -> adjunta diagnóstico compacto (<=3 líneas) en la siguiente frontera de hook/tool, eliminando un round-trip completo de LLM. 3. Swarm Singleflight: Coalescing en vuelo para `N` workers paralelos: si varios subagentes solicitan el mismo check o búsqueda sobre la misma clausura de archivos, se ejecuta UNA vez y todos comparten el resultado."
  - Codebase audit verified: `tools/run_checks.rs:1372` currently hashes the entire git working tree via `resolve_workspace_tree_fingerprint`, explaining the `0.29%` check cache hit rate in `v0.6.0`; `HeavyCheckLockGuard` already exists in `tools/run_checks.rs:517` and `tool_cache` already persists across sessions/reboots in `ctx.db` (`shared_ctx.rs:288`).
- **L2 (2026-12-23 — Waves 1–2 Implementation & Independent Sentinel Audit)**:
  - Implemented `hermetic.rs` (`925` L: 5-ecosystem parser + `kite-graph` transitive closure + config/lockfile `blake3` fingerprint + RAM LRU + `ctx.db` write-through + fast in-process `.git` walk), `singleflight.rs` (`500` L: panic-safe RAII `SlotGuard` leader/follower coalescer + `SingleflightHub`), `shadow_verify.rs` (`790` L: strict read-only minimal check planner, cancelable background runner under `HeavyCheckLockGuard` with process-tree cleanup, hermetic cache write-back, strictly `<= 3`-line failure diagnostics with stale auto-drop), and `daemon/speculative_ext.rs` (`503` L: composite RPC extension + single-RPC `shadow_post_tool` hook bridge) while shrinking legacy `tools/run_checks.rs` (`3,057` L <= `3,070`) and `hooks.rs` (`3,759` L <= `3,761`).
  - Independent read-only `sentinel` audit (`thread:0c021554-f83d-46ae-a466-40b0c7344d59`) uncovered 4 P1 & 4 P2 issues — all fixed: aligned `canonical_ws_root_str` with `canonical_workspace_root` (fixing Windows `\\?\` shadow->run_checks hit mismatch), fixed Cargo `[workspace.dependencies]` key lookup + non-`-p` path deps + strict TOML `path =` boundary in `hermetic.rs`, added Windows `taskkill /F /T` tree kill + non-blocking cancel return in `shadow_verify.rs`, isolated `fail_fast` from shared singleflight closures and removed raw fallback key in `run_checks.rs`, switched `batch_search` singleflight `mutation_seq` to `watcher_epoch_for`, combined `shadow_notify_edit` + `shadow_drain_diagnostics` into single RPC `shadow_post_tool`, and invoked shadow bridge before `loop_guard` early return in `hooks.rs`.
- **L3 (2026-12-23 — Final `--release` Benchmarks, Gates & Closeout)**:
  - **Verification Gates (all PASS, 0 failures)**:
    - `cargo test -p kite-ctx` (`hermetic:: singleflight:: shadow_verify:: daemon:: tools::run_checks:: doctor::`): **`50/50` PASS** (`17.23s`); `cargo test -p kite-cli-core`: **`38/38` PASS** (`7.24s`); `cargo check --bins`: **PASS** (`22.21s`).
    - `verify:design` (`0` errors), `verify:ipc` (PASS), `verify:agent-contracts` (PASS), `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (`351` files).
  - **Release-Mode Benchmark Evidence (`--release`, `bench_odd2_hermetic_shadow_singleflight`, `0` errors)**:
    - Hermetic check cache across 10 mixed workspace edits (`6` unrelated, `4` in-closure): **`60.0%` hit rate** (`6/6` unrelated hits, `4/4` in-closure invalidations, `0` stale hits; vs `0.29%` in `v0.6.0`), median lookup **`1.384 ms`** (`max 1.583 ms`, target `< 5 ms`; eliminated `70 ms` `git.exe` spawn via in-process `fast_workspace_root`).
    - Shadow verification: verified `0 ms` check execution hit via `source == "shadow_verify"` write-back into `HermeticCheckCache`, cancellation on rapid edits, `<= 3`-line failure diagnostic drain, and `HeavyCheckLockGuard` foreground backoff.
    - Swarm Singleflight over live Windows Named Pipe `kite-ctxd` (`N = 6` parallel workers): **`1` execution**, **`5` coalesced followers**, `1,736.6 ms` total wall-clock (`1x` instead of `6x`).
  - **Closeout**: `Risk: item 1 (ctx.db hermetic persistence), item 2 (strict read-only shadow allowlist), item 3 (daemon RPC & run_checks compatibility), item 4 (singleflight panic/fail-fast isolation + HeavyCheckLockGuard backoff), item 5 (hidden_command + taskkill /F /T), item 6 (verified via --release benchmarks & independent sentinel audit)` — all mitigations verified.
