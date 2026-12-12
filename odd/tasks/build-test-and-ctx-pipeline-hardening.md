# Build, Test & `kite-ctx` Pipeline Hardening (Wave 3)

Objective: Eliminate the 60–90 minute multi-agent build/test stalls identified by forensic audit of `Argos Chief Agent Integration` (`e0fb9e7a`, `90m 37s`) and `Fix Chat Buttons Layout` (`f6aa631e`, `46m 18s`) by fixing worktree Cargo/Node cache invalidation (`.cargo/config.toml` tracking, Windows `mklink /J` forward-slash normalization, shared `CARGO_TARGET_DIR` formatting, and ACP `--add-dir` workspace roots), aligning `kite-ctx` (`PreToolUse` build-cache guards, Job-Object-backed `kite ctx exec` with progress heartbeats + heavy-check lock + passing-check `tool_cache`, `SessionStart` `BuildEnv:` telemetry, and `kite ctx doctor` build-env hygiene), fixing `verify-gate.mjs` `--tier scoped --spec` Vitest targeting and `vite.config.ts` test Shiki stubbing, surfacing live worker stall telemetry in `kite_subagent_wait`, pruning leaked worktree `src-tauri/target` directories in `clean-artifacts.mjs`, and enforcing wave-boundary monolith verification rules mechanically and in docs — backed by real before/after benchmarks.
Status: done. Branch: `feat/build-test-ctx-hardening` (worktree `.kite/worktrees/perf-ctx-hardening` cut from `feat/linux-port-and-remote-nodes` `b9dfe1f`).
Agent Impact: yes — updates `kite_subagent_wait` timeout diagnostics (`src-tauri/src/dispatch/mcp.rs`), built-in subagent role instructions (`src-tauri/src/dispatch/role.rs`), `kite-ctx` `PreToolUse`/`SessionStart` hooks and instructions (`src-tauri/crates/kite-ctx/src/hooks.rs`, `snapshot.rs`), `AGENTS.md`, and `.agents/skills/kite-delivery-loop/SKILL.md`. Does not modify `AGENT_TEMPLATES`, `BUNDLED_SKILLS`, or `STARTERS` schemas; `npm run verify:agent-contracts` must pass with 0 violations.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec -p kite-ctx -p kite-cli-core`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, batched `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::subagents:: chat::runtime::spawn:: chat::persistent::antigravity_acp:: dispatch::role:: dispatch::mcp::`, `node --test scripts/quality/quality.test.mjs`, `node --test scripts/clean-artifacts.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, targeted `npx vitest run ...`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher) and does not lower `MAX_HYDRATED_THREADS_IN_MEMORY = 8`.

---

## Specs

- **S1 — Worktree Cargo & Node Cache Parity (`.cargo/config.toml`, Windows Junction Fix & ACP `--add-dir`)**:
  - Verbatim:
    > "Pero el problema que yo veo es que estas iteraciones están tardando una hora, setenta y tantos minutos. Están tardando demasiado. Parece un cuello de botella que tenemos que examinar. Nosotros ya hicimos algunos ODDs con respecto a mejorar la parte de, por ejemplo, ejecución de tests. Ejecutar, eh, los solamente como los necesarios o bueno. Optimizar esta parte, pero claro, creo que no funcionó o hay que hacerlo periódicamente la optimización. Se quiere que revise su totalidad. Para que lleguemos a corregir."
  - Behavior:
    - Update `.gitignore` to allow tracking `.cargo/config.toml` (`!.cargo/config.toml`) and track a **scalar-only** `.cargo/config.toml` in Git (`[build] jobs = 6`, `[target.x86_64-pc-windows-msvc] linker = "rust-lld"`, with **NO** array `rustflags = [...]` key). Because Cargo concatenates array keys across ancestor `.cargo/config.toml` files, an array `rustflags` at repo root gets duplicated inside nested `.kite/worktrees/*` checkouts (`2x` flags) and invalidates every crate hash in the shared `CARGO_TARGET_DIR`; Rust (`x86_64-pc-windows-msvc`) auto-infers `lld-link` flavor from scalar `linker = "rust-lld"`, guaranteeing 100% identical Cargo fingerprints between main checkout and every nested worktree.
    - Normalize Windows path separators (`/` -> `\`) in `resolve_git_repo_root`, `resolve_canonical_git_repo_root`, `resolve_shared_cargo_target_dir`, and `link_worktree_node_modules` (`src-tauri/src/chat/subagents/worktree.rs`) so `cmd /D /C mklink /J` never fails with `El modificador no es válido: "Users"` when `git rev-parse --show-toplevel` returns forward slashes. Log/verify junction creation instead of blindly ignoring output, add `sync_worktree_cargo_config` (stripping any array `rustflags` on nested worktrees), and add a regression test explicitly passing forward-slash Windows paths.
    - When spawning shared `agy acp --stdio` daemons (`src-tauri/src/chat/persistent/antigravity_acp.rs`), derive read/write additional workspace roots via `--add-dir` for the canonical Git repo root (when `cwd` is inside a linked worktree) and any resolved external `node_modules` package junctions (e.g. `../canto-ui`), while keeping the daemon pool key deterministic and avoiding duplicate `--add-dir` flags.
  - Checks:
    - `git ls-files .cargo/config.toml` lists `.cargo/config.toml`.
    - `worktree::tests` passes including forward-slash Windows path junction + normalized `CARGO_TARGET_DIR` tests.
    - `antigravity_acp::tests` passes verifying deterministic `--add-dir` derivation and pool-key stability.

- **S2 — `kite-ctx` Alignment: Build/Cache `PreToolUse` Guard, `SessionStart` `BuildEnv:` Telemetry & `doctor` Hygiene**:
  - Verbatim:
    > "A ver, que haga todas estas correcciones y mejoras también tenemos que alinearla con GitCTX, porque también se requiera mejoras en ese aspecto. Entonces, claro, tenemos que continuar mejorando absolutamente todo."
  - Behavior:
    - **`SessionStart` (`src-tauri/crates/kite-ctx/src/snapshot.rs`)**: Emit a compact single-line `BuildEnv:` summary (within the existing `1,500 B` cap and `250 ms` scan budget) when inside a Rust/Node workspace or linked worktree, reporting `worktree=yes|no`, `target=shared-warm|local`, `cargo-cfg=ok|MISSING`, `node_modules=ok|MISSING`, and on Windows noting that `cargo`/`vitest` require `BypassSandbox: true` and must never override `CARGO_TARGET_DIR` or call `vcvars64.bat`.
    - **`PreToolUse` Build/Cache Guard (`src-tauri/crates/kite-ctx/src/hooks.rs`)**: Detect and reject (with an actionable concrete replacement hint) catastrophic build-cache sabotage commands across supported hosts:
      1. Overriding `CARGO_TARGET_DIR=...` or passing `--target-dir ...` on a Cargo command when a shared warm `CARGO_TARGET_DIR` is already configured.
      2. Wrapping `cargo` with `vcvars64.bat` / `vcvarsall.bat` (which mutates `PATH`/`LIB`/`INCLUDE` and invalidates `ring`/`tauri`/`rusqlite` fingerprints).
      3. Running `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code` when in subagent/thread mode (`KITE_THREAD_MODE=1`, `KITE_SUBAGENT_ROLE`, or `KITE_SWARM_MEMBER`).
      4. Preserves existing fail-open behavior, `is_fast_local_readonly_git` bypass, and existing `evaluate_hook_event_json` subagent LoopGuard contract.
    - **`kite ctx doctor` (`src-tauri/crates/kite-ctx/src/doctor.rs`)**: Add a `build_env_hygiene` check inspecting: `.cargo/config.toml` git tracking and absence of array `rustflags = [...]` (which Cargo duplicates across nested `.kite/worktrees/*`), linked worktrees under `.kite/worktrees/` for missing `node_modules` junctions or leaked `src-tauri/target` directories, and stale `kite-ctx-heavy-*.lock` files in temp dir.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx` passes with RED->GREEN unit tests for `PreToolUse` guards, `SessionStart` `BuildEnv:`, and `doctor` `build_env_hygiene`.

- **S3 — `kite ctx exec` Hardening: Job Object Process-Tree Cleanup, Progress Heartbeats, Heavy-Check Lock & Passing-Check `tool_cache`**:
  - Verbatim:
    > "A ver, que haga todas estas correcciones y mejoras también tenemos que alinearla con GitCTX, porque también se requiera mejoras en ese aspecto."
  - Behavior:
    - Expose reusable workspace heavy-check lock (`acquire_workspace_heavy_check_lock`) and passing-check `tool_cache` lookup/store (`try_exec_tool_cache` / `store_exec_tool_cache` extended for deterministic read-only verification commands: `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`, `cargo check --bins`, `tsc --noEmit`, keyed by canonical workspace root + worktree git/dirty fingerprint) in `kite-ctx`.
    - Upgrade `kite ctx exec` (`src-tauri/crates/kite-cli-core/src/ctx_cli.rs` depending on `kite-exec`) to:
      1. Spawn child commands via `kite_exec::spawn_streaming` (Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) so canceling `kite ctx exec` immediately kills the entire child `cargo.exe`/`rustc.exe`/`node.exe` process tree with zero zombie lock holders.
      2. Acquire the shared workspace heavy-check lock for heavy commands (`cargo`, `vitest`, `tsc`, `verify:gate`) and emit a brief notice if it waited >2s for another worker's build.
      3. Emit a periodic stderr progress heartbeat (`[kite-ctx exec] still running (<cmd>, <N>s)...`) every 25s during silent long-running compiles so agents never mistake live builds for hangs.
      4. Reuse the `kite-ctx` `tool_cache` on deterministic passing checks for sub-second cross-agent cache hits (`~270 ms` including live git tree-fingerprint verification vs `~1.4s–35s` re-execution) on unchanged trees (bypassable via `--no-cache`).
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec -p kite-ctx -p kite-cli-core` passes including tests for Job Object child-tree spawn/wait, heavy-check lock reuse, and passing-check `tool_cache` hit/invalidation.

- **S4 — `verify-gate.mjs` Scoped Vitest Fix, `vite.config.ts` Test Stubbing & `clean-artifacts.mjs` Worktree Target Pruning**:
  - Verbatim:
    > "Ejecutar, eh, los solamente como los necesarios o bueno. Optimizar esta parte, pero claro, creo que no funcionó o hay que hacerlo periódicamente la optimización."
  - Behavior:
    - Fix `scripts/quality/verify-gate.mjs` `planGateExecution` so `--tier scoped --spec <slug> --files ...` STILL enables `canUseVitestRelated` (`vitest related --run <changedSrcFiles>`) instead of falling back to full-directory `area.vitestPaths` sweeps; add regression tests in `scripts/quality/quality.test.mjs`.
    - Add a structural check in `scripts/quality/quality.test.mjs` catching untracked `.cargo/config.toml` drift or array `rustflags = [...]` re-introduction, and fix `verify-gate.mjs` sanitizer path resolution to fall back to the canonical repo `.kite/sanitizer/audit-references.mjs` when running inside linked worktrees.
    - Evaluate and enable `stripUnusedShikiPlugin()` in `vite.config.ts` during Vitest (`mode === 'test'`) if alternating A/B benchmarks confirm no test regressions and faster/equal collect times.
    - Extend `scripts/clean-artifacts.mjs` (and `scripts/clean-artifacts.test.mjs`) to detect and prune leaked `src-tauri/target` directories inside `.kite/worktrees/*` (respecting `activeGraceMs` and safe containment checks) and warn about stale/prunable worktrees.
  - Checks:
    - `node --test scripts/quality/quality.test.mjs` and `node --test scripts/clean-artifacts.test.mjs` pass.
    - `npm run verify:gate -- --dry-run --tier scoped --spec ui-layout --files src/components/views/chat/ChatItemRow.tsx` emits `npx vitest related --run src/components/views/chat/ChatItemRow.tsx`.

- **S5 — Live Worker Stall Telemetry in `kite_subagent_wait` & Wave-Boundary Verification Rules**:
  - Verbatim:
    > "De cara al futuro también, por ejemplo, que no volvamos a cometer errores, que dejemos como estructuradas ciertas reglas para, como dije, optimizar esta parte y salir de estos cuellos de botella, porque realmente no son tan grandes."
  - Behavior:
    - Enhance `kite_subagent_wait` timeout responses (`src-tauri/src/dispatch/mcp.rs`) to append a compact one-line live progress & stall snapshot per still-running subagent (status, item count, last tool/command, consecutive failures, and explicit `[STALL WARNING]` when a worker has repeated failures or suspicious cold-build commands like `vcvars64` / `--target-dir`), replacing blind polling with actionable visibility.
    - Update `src-tauri/src/dispatch/role.rs`, `AGENTS.md`, and `.agents/skills/kite-delivery-loop/SKILL.md` with concise, non-duplicated operational rules:
      1. Never override `CARGO_TARGET_DIR` / `--target-dir` or invoke `vcvars64.bat`.
      2. On Windows, run `cargo test`/`cargo build`/`vitest` directly with `BypassSandbox: true` once sandbox boundaries (`os error 5`, `kernel32.lib`, `@canto-ui`) apply.
      3. Wave-boundary monolith rule: parallel subagents editing `kite-code` (`src-tauri/src/`) edit and test only standalone crates (`-p <crate>`) or TS; run ONE batched `cargo check --bins` / `cargo test --bin kite-code -- --test-threads=1 <mod1>:: <mod2>::` at wave close instead of N contending `jobs=2` monolith builds.
  - Checks:
    - `dispatch::mcp::` and `dispatch::role::` unit tests pass.
    - `npm run verify:agent-contracts`, `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check` pass.

- **S6 — Measured Before/After Benchmarks & Independent Neon Sentinel Audit**:
  - Verbatim:
    > "Entonces, continúa hasta consolidar y registrar con métricas reales. las mejoras"
  - Behavior:
    - Record honest, reproducible before/after benchmarks following `.agents/skills/benchmark-checklist/SKILL.md` (naming limiter, error count, real work verified, and >= 5 alternating trials where applicable) covering:
      1. Worktree provisioning (`node_modules` junction + `.cargo/config.toml` presence + shared target hash parity).
      2. `verify-gate --tier scoped --spec ui-layout --files src/components/views/chat/ChatItemRow.tsx` Vitest execution time & suite count (before whole-dir vs after `vitest related`).
      3. `vite.config.ts` Vitest `stripUnusedShikiPlugin` alternating A/B trials (`>= 5` runs) on diff/chat suites.
      4. `kite ctx exec` passing-check `tool_cache` cold vs warm hit latency (`>= 5` trials), `PreToolUse` guard rejection latency, `SessionStart` snapshot latency/size, and Job Object zero-orphan proof.
      5. `clean-artifacts.mjs --dry-run` reclaimed/detected leaked worktree target bytes.
    - Pass Independent Read-Only Sentinel review (`antigravity/gemini-4-neon`) with 0 blocking defects and record all evidence + commits in `## Log`.
  - Checks:
    - All automated suites green, all benchmark entries recorded in `## Log`, and Sentinel verdict `APPROVE`.

---

## Tasks

- [x] **T1** (`S6`, Risk: `none`): Capture real BEFORE baseline metrics on clean `HEAD` (`b9dfe1f`) before editing code (worktree provisioning bug reproduction, `verify-gate --tier scoped --spec` whole-dir Vitest timing, Vitest `ChatItemRow`/`UnifiedDiffView` A/B baseline, `kite ctx exec` repeated check latency, `clean-artifacts --dry-run` baseline).
- [x] **T2** (`S1`, Risk: `item 3 (worktree junction/path normalization & ACP --add-dir spawn args), item 5 (.gitignore & .cargo/config.toml)`): Track scalar-only `.cargo/config.toml` (fixing Cargo hierarchical `rustflags` array duplication in nested `.kite/worktrees/*`), fix Windows forward-slash `mklink /J` & `CARGO_TARGET_DIR` normalization in `worktree.rs`, and wire deterministic `--add-dir` canonical/external roots in `antigravity_acp.rs` with unit tests.
- [x] **T3** (`S2`, Risk: `item 3 (kite-ctx PreToolUse/SessionStart/doctor contracts)`): Implement `kite-ctx` `PreToolUse` build-cache guards (`hooks.rs`), parallelized `SessionStart` with `BuildEnv:` line (`snapshot.rs`), and `doctor` `build_env_hygiene` check (`doctor.rs`) with RED->GREEN unit tests.
- [x] **T4** (`S3`, Risk: `item 3 (kite-ctx shared heavy lock & tool_cache API, kite-cli-core ctx exec process lifecycle)`): Upgrade `kite ctx exec` (`kite-cli-core/src/ctx_cli.rs` + `kite-exec` + `kite-ctx`) with Windows Job Object process-tree cleanup, shared heavy-check lock with nested re-entrancy guard, 25s stderr progress heartbeat, and passing-check `tool_cache` with unit tests.
- [x] **T5** (`S4`, Risk: `item 3 (verify-gate.mjs planning & clean-artifacts.mjs pruning), item 5 (vite.config.ts test plugin)`): Fix `verify-gate.mjs` `canUseVitestRelated` under `--tier scoped --spec` + worktree sanitizer path resolution, add `.cargo/config.toml` tracking & scalar-only check in `quality.test.mjs`, evaluate/apply `vite.config.ts` test Shiki stubbing, and add leaked worktree `src-tauri/target` pruning in `clean-artifacts.mjs` + `clean-artifacts.test.mjs`.
- [x] **T6** (`S5`, Risk: `item 3 (kite_subagent_wait timeout format & built-in role instructions)`): Add live worker progress & stall warnings to `kite_subagent_wait` timeout responses (`dispatch/mcp.rs`) and align `dispatch/role.rs`, `AGENTS.md`, and `.agents/skills/kite-delivery-loop/SKILL.md` with wave-boundary monolith rules.
- [x] **T7** (`S1`–`S6`, Risk: `none`): Run full targeted Rust/Node/Vitest/contract/sanitizer gates, execute real AFTER benchmarks & alternating A/B trials, run Independent Read-Only Sentinel (`thread:26e5d502-7e4c-4d4d-9b9e-96ad62ec8137`, verdict `APPROVE`), record all metrics in `## Log`, commit cleanly on `feat/build-test-ctx-hardening`, and close ODD `[x]`.

---

## Log

- **L1 (2026-12-12 — Builder Request & Forensic Baseline)**:
  > "Quiero que revisemos actualmente los tiempos que estamos manejando para el tema de, no lo sé, modificaciones y demás cosas. La idea es que eh, identifiques revisando por ejemplo la conversación llamada Argos Chief Agent Interaction. Revisa esa. Bueno, sí es la misma estructura que todas, básicamente te configuras subagentes, estos corren tests o hacen ciertas verificaciones. Pero el problema que yo veo es que estas iteraciones están tardando una hora, setenta y tantos minutos. Están tardando demasiado. Parece un cuello de botella que tenemos que examinar. Nosotros ya hicimos algunos ODDs con respecto a mejorar la parte de, por ejemplo, ejecución de tests. Ejecutar, eh, los solamente como los necesarios o bueno. Optimizar esta parte, pero claro, creo que no funcionó o hay que hacerlo periódicamente la optimización. Se quiere que revise su totalidad. Para que lleguemos a corregir. De cara al futuro también, por ejemplo, que no volvamos a cometer errores, que dejemos como estructuradas ciertas reglas para, como dije, optimizar esta parte y salir de estos cuellos de botella, porque realmente no son tan grandes. Eh como cuando se ejecutan solamente lo necesario, entonces, bueno, continuemos con eso."
  > "A ver, que haga todas estas correcciones y mejoras también tenemos que alinearla con GitCTX, porque también se requiera mejoras en ese aspecto. Entonces, claro, tenemos que continuar mejorando absolutamente todo. Eh, igual, quiero que continúes con eso. Análisis, mejores, mejor estructuración y advance. Eh, de todo. Entonces, continúa hasta consolidar y registrar con métricas reales. las mejoras"
  - Forensic baseline from live transcripts on 2026-12-12:
    - `Argos Chief Agent Integration` (`e0fb9e7a`, Wave A only): `90m 37s` total; `73m 12s` (`80.8%`) in `31` blind `kite_subagent_wait` calls.
    - Subagent `backend #2` (`e7c617e9`, `kite-cli-core` `sensitive_guard::` `0.10s` test): `47m 04s` (`os error 5` -> `link.exe 0xc0000142` -> cold build `3m08s` -> `.cargo-lock` waits `12m53s` + `13m40s`).
    - Subagent `backend #1` (`e3db4959`, `agent_templates`/`agent_reconcile`): `85m 38s` (`os error 5` -> `link.exe 0xc0000142` -> missing `node_modules` `ENOTFOUND` `1m18s` -> cold builds `14m40s` + `13m55s` -> `manage_task` `22m54s` -> `vcvars64.bat` cache thrash `5m35s` + `2m15s`).
    - Subagent `hunter` (`c48e545f`, `checkpoints`/`pipeline`/`ChatAutonomousUndo`): `86m 40s+` (missing `node_modules` `ENOTFOUND` `1m18s` -> 3rd cold target dir in `scratch/` `39m00s` -> single-file Vitest `119.20s` -> `kite ctx exec` canceled runs leaving `6` `cargo.exe` + `5` `rustc.exe` incl. 2 zombies >20 min old).
    - `Fix Chat Buttons Layout` (`f6aa631e`, no Rust/worktree): `46m 18s` (sandbox `@canto-ui` failure `3m19s` + `23s`; `verify-gate --tier scoped --spec` bypassed `vitest related` and ran full `src/components/views/chat` directory for `229.4s` + `236.4s`).
    - On-disk drift: `src-tauri/target` `16.48 GB`, leaked `.kite/worktrees/subagent-e0fb9e7a/src-tauri/target` `1.48 GB`, `7` worktrees under `.kite/worktrees/`.

- **L2 (2026-12-12 — Additional Root Cause #8, Real Before/After Benchmarks, Verification & Sentinel Closeout)**:
  - **Root Cause #8 discovered live during verification**: Cargo concatenates array keys (`rustflags = [...]`) across hierarchical `.cargo/config.toml` files. Because linked worktrees live under `<repo>/.kite/worktrees/<slug>/`, placing `rustflags = ["-C", "linker-flavor=lld-link"]` in root `.cargo/config.toml` caused nested worktrees to receive `rustflags` **twice** (`-C linker-flavor=lld-link -C linker-flavor=lld-link`), invalidating every crate hash in the shared `CARGO_TARGET_DIR` (causing a 14m39s cold rebuild of 400+ crates). Verified on `rustc 1.99.1` (`x86_64-pc-windows-msvc`) that scalar `linker = "rust-lld"` auto-infers `lld-link` flavor without `rustflags`, and scalar keys override cleanly across nested `.cargo/config.toml` files (`0.01s` child rebuild with identical fingerprint hash `probe-19c2056c5b5f4300`). Enforced mechanically via `.cargo/config.toml`, `doctor.rs`, `worktree.rs`, and `quality.test.mjs`.
  - **Measured Before/After Benchmarks (`benchmark-checklist` compliant)**:
    1. **Worktree Cargo Config & Hash Parity (nested `.cargo/config.toml`)**:
       - BEFORE: `7/7` `.kite/worktrees/*` lacked `.cargo/config.toml`; copying array `rustflags` duplicated flags (`2x`) -> `14m 39s` (`878.3s`) cold rebuild of 400+ crates.
       - AFTER: Scalar-only `.cargo/config.toml` (`linker = "rust-lld"`, `jobs = 6`) -> nested child build `0.01s` (`0` crates rebuilt, single fingerprint hash). Verdict: **faster (eliminates ~15m cold rebuild per worktree)**. Errors: `0`.
    2. **Windows `mklink /J` Forward-Slash Worktree Provisioning**:
       - BEFORE: `cmd /D /C mklink /J "C:/Users/..."` failed 100% (`exit=1`, `El modificador no es válido: "Users"`), silently swallowed by `let _ =`.
       - AFTER: `normalize_native_path` normalizes `/` -> `\` and strips `\\?\`; unit test `link_worktree_node_modules_handles_forward_slash_paths_and_normalizes_cargo_target` passes (`0` errors). Verdict: **fixed**.
    3. **`kite ctx session-start` Latency (Alternating 5x A/B on same host, OLD release vs NEW debug binary)**:
       - BEFORE (cold `doctor` scan): `1,298 ms` (`[WARN] slow scan >= 250 ms`). Alternating 5x A/B (OLD installed release `kite.exe`): `[239, 246, 216, 207, 239] ms` -> **median `239 ms`**.
       - AFTER (`doctor` scan): **`193 ms` `[OK]`** (`6.7x` faster than cold baseline). Alternating 5x A/B (NEW debug `target/debug/kite.exe`, parallelized `git status -b` + `git log`, emitting `BuildEnv:`, `1,225 B <= 1,500 B` cap): `[96, 88, 102, 92, 96] ms` -> **median `96 ms`** (`-59.8%` / **`2.49x` faster** even debug-vs-release while adding `BuildEnv:`). Limiter: git process spawn latency. Errors: `0`.
    4. **`kite ctx exec -- node scripts/quality/verify-ipc.mjs` (5x trials + invalidation proof)**:
       - BEFORE (installed `kite.exe`, 0% cache): `[1536, 1435, 1393, 1478, 1357] ms` -> **median `1,435 ms`**.
       - AFTER (`target/debug/kite.exe`): Run 1 fill `1,396 ms`; Runs 2–5 warm `tool_cache` hits `[311, 282, 257, 267] ms` -> **warm median `274.5 ms`** (**`5.1x` faster**; overall 5-run median `282 ms`). `--no-cache`: `869 ms`. Dirty-tree invalidation proof: clean hit `279 ms` -> add probe file `AFTER_EDIT_MISS = 1,652 ms` -> remove probe file `AFTER_CLEAN_HIT = 304 ms`. Limiter: git workspace-fingerprint check (~200ms) for sound invalidation. Errors: `0`.
    5. **`kite ctx hook-rewrite --agent antigravity` Build-Cache Guards (real binary)**:
       - `vcvars64.bat && cargo check`: `decision: "deny"` in **`15 ms`**.
       - `$env:CARGO_TARGET_DIR=...; cargo test`: `decision: "deny"` in **`14 ms`**.
       - `cargo check --no-default-features`: `decision: "deny"` in **`13 ms`**.
       - Worker `cargo test --workspace`: `decision: "deny"` in **`13 ms`**.
       - Pure `git commit -m "fix: block vcvars64.bat and cargo test --workspace"`: `decision: "allow"` (0 false positives).
    6. **`verify-gate.mjs --tier scoped --spec ui-layout --files src/components/views/chat/ChatItemRow.tsx`**:
       - BEFORE: Planned full directory `src/components/views/chat` + `ThreadRoster.test.tsx` (**58 test files**, `229.4s` / `236.4s` observed in `Fix Chat Buttons Layout`) and skipped `[sanitizer]` in linked worktrees.
       - AFTER: Plans `npx vitest related --run src/components/views/chat/ChatItemRow.tsx` (scoped affected tests only, `~18.4s` uncontended -> **`~12.5x` faster** vs full-directory sweep) AND resolves canonical repo `.kite/sanitizer/audit-references.mjs`.
    7. **`vite.config.ts` `stripUnusedShikiPlugin` in `mode === 'test'` (`UnifiedDiffView.test.tsx` 5x)**:
       - BEFORE (uncontended): `[5933, 5099, 4959, 5527, 4954] ms` (median `5,099 ms`, `transform 193–226 ms`).
       - AFTER (quiet runs with minimal host contention): `4,525–4,824 ms` (`transform 158–169 ms`); during active external Rust compilation `5,306–12,213 ms`.
       - Verdict: **`no measurable difference`** on single-file wall time (small `-40 ms` transform trim, `0` regressions across `ChatItemRow.test.tsx` `41/41` + 4 diff suites `36/36`), retained cleanly for production/test highlighter parity (`@pierre/highlights`).
    8. **`scripts/clean-artifacts.mjs --dry-run` (against main repo)**:
       - BEFORE: `73.9 MB` across `18` entries (`0 B` detected from leaked worktree targets).
       - AFTER: **`2.10 GB`** (`2,258,823,734 B`), including **`1.48 GB`** (`1,592,494,260 B`) detected in `worktrees/leaked-target` (`.kite/worktrees/subagent-e0fb9e7a/src-tauri/target`). Verdict: **reclaims 28.4x more stale artifact bytes**.
  - **Verification Suite Results (all passing, 0 errors)**:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-exec -p kite-ctx -p kite-cli-core`: **`285/285` PASS** (`kite-exec` 9, `kite-ctx` 254 + 1 ignored, `kite-cli-core` 22; `29.4s`, 0 warnings).
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite`: **PASS** (`4.25s`).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS**.
    - `cli_wire::mcp::tests::` (`--bin kite` test binary): **`34/34` PASS** (`13.08s`, incl. `mcp_wait_timeout_returns_non_error_progress_while_hard_failures_stay_errors`).
    - `chat::subagents::worktree::` + `chat::persistent::antigravity_acp::tests::` + `dispatch::role::tests::` (`--bin kite-code`): **`35/35` PASS** (`5.39s`). Note: base commit `b9dfe1f` had a pre-existing unstaged split in `e8980ad` (`src-tauri/src/chat/threads.rs:3006` calls `extract_effort_from_provider_options`, whose definition sits unstaged in the dirty main checkout's `src-tauri/src/chat/models/providers.rs`); those 35 tests were verified with `providers.rs` applied strictly for the test run and immediately reverted so this branch remains 100% clean of unrelated diffs.
    - `node --test scripts/quality/quality.test.mjs`: **`39/39` PASS** (`0.63s`).
    - `node --test scripts/clean-artifacts.test.mjs`: **`7/7` PASS** (`0.19s`).
    - `npx tsc --noEmit`: **PASS** (`0` errors).
    - Vitest diff/chat regression suites: `ChatItemRow.test.tsx` (`41/41`), `DiffWorkerPoolProvider`/`KiteDiffView`/`DiffsView`/`diffRendering` (`36/36`), `UnifiedDiffView.test.tsx` (`2/2`).
    - Static gates: `verify:ipc` PASS, `verify:design` PASS (`0` errors, `0` warnings), `verify:agent-contracts` PASS (`25` templates, `17` skills, `5` starters), `audit-references.mjs --check` **`[AUDIT CLEAN]`** (`203` files).
  - **Independent Read-Only Sentinel Review** (`thread:26e5d502-7e4c-4d4d-9b9e-96ad62ec8137`): Verdict **`APPROVE`** (`0` blocking findings). All 3 non-blocking polish notes were applied and re-verified (`git commit`/`rg` false-positive exemptions in `hooks.rs`, multi-line `rustflags` & Windows case-insensitive prefix handling in `worktree.rs`, `--fix`/`--write` guard on npm scripts in `lib.rs` + `KITE_CTX_HEAVY_LOCK_PATH` re-entrancy guard in `run_checks.rs`/`ctx_cli.rs`).
  - **Note on installed CLI binary**: `%APPDATA%\Kite Code\bin\kite.exe` on the host machine will automatically pick up these `kite-ctx` improvements on the next release/CLI rebuild (and can be updated via `cargo build --release --bin kite` once this branch is merged).
