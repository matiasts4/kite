# `kite-ctx` v1.0 Phase 4 — Industry-Grade `kite-bench` Evaluation Suite (L1–L5) & Reproducible Report

- **Slug**: `kite-ctx-v1-p4-industry-benchmark-suite`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/replay_v1.rs`, `scripts/benchmarks/kite-bench/{run.mjs,lib/{stats.mjs,l1-systems.mjs,l2-ir-quality.mjs,l3-replay.mjs,l4-live-ab.mjs,l5-matrix.mjs,report.mjs},kite-bench.test.mjs}`, `docs/benchmarks/kite-ctx-v1-report.md`
- **Scope Tier**: Tier 3 (5-level reproducible industry benchmark suite `kite-bench` evolving `kite-ctx-compare` & `ctx-ab` with strict 7-check `benchmark-checklist` rigor, `--release` builds, `N >= 7` alternating trials, 95% bootstrap CI, `effective_tokens` + real USD accounting subtracting `mechanism_overhead`, mandatory `Pass@1` / `Recall@K` non-inferiority gate, and reproducible Markdown + JSON + HTML industry comparison report)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — offline/CLI benchmark harness and documentation report; does not modify agent MCP schemas, prompts, policies, or bundled skills.`
- **Risk**: `item 2 (isolated worktrees & temp benchmark DBs/endpoints — zero mutation of user ~/.kite/ctx production state or tracked repo files), item 3 (stable JSON report schema & CLI runner flags), item 5 (strict windowsHide: true on all Node subprocess spawns, clean daemon shutdown in finally blocks), item 6 (strict 7-check benchmark-checklist compliance: --release tuning, limiter disclosure, arithmetic conservation residual === 0, error counts, N >= 7 repeatability + bootstrap 95% CI, non-inferiority Recall@K / Pass@1 gate, zero fabricated competitor figures)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 replay_v1::`, `node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs`, `node scripts/benchmarks/kite-bench/run.mjs --levels l1,l2,l3,l5`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Dependencies & Preconditions

- **Prerequisite**: ODD 0 (baseline `docs/benchmarks/baselines/v0.6.0-baseline.json`), ODD 1 (`kite-graph` + `kite-ctxd` + Context Capsules), ODD 2 (Hermetic Check Cache + Shadow Verification + Singleflight), and ODD 3 (Swarm KV-Prefix Coalescing + Free-Ride Cold-Boundary Compaction + Local Wire Proxy) MUST be `done` before capturing the final `v1.0` report.

## Non-Goals

- Does NOT fabricate, extrapolate, or guess external competitor numbers — L5 measures every local category over the exact same hardware/workloads when installed, and honestly marks uninstalled/cloud-only categories with exact methodological capability boundaries and `[NOT INSTALLED ON HOST]` / measured local baseline proxy equivalents.
- Does NOT run paid live LLM API calls automatically during default CI (`L4` runs deterministically in dry-run/schema validation mode in CI and executes real live alternating A/B trials in isolated worktrees when invoked with `--live --cmd ...`).
- Does NOT violate `<= 1,000` LOC per file (`verify:design`) or clean-room sanitizer rules (`audit-references.mjs --check`).

---

## Specs

### S1 — Statistical Rigor Core & Non-Inferiority Gate (`scripts/benchmarks/kite-bench/lib/stats.mjs`, `<= 1,000` LOC)
- Verbatim:
  > "Rigor estadístico obligatorio: builds `--release`, mínimo `N >= 7` alternados `A,B,A,B` en sistemas (`N >= 5` en live A/B), mediana + p90 + min–max + IC 95% bootstrap, métrica primaria en `effective_tokens` y USD reales (restando `mechanism_overhead`), gate obligatorio de no-inferioridad (`Pass@1` y `Recall@K` >= baseline), y divulgación de hardware/OS/modelo/limiter/errores."
- Behavior:
  1. Pure deterministic statistics module (`stats.mjs`):
     - `summarize(samples, { seed })`: computes `n`, `median`, `p90`, `p95`, `min`, `max`, `mean`, and deterministic seeded **95% bootstrap confidence interval (`ci95: [low, high]`, `1,000` resamples)** for median!
     - `alternatingSchedule(n, arms = ['A', 'B'])`: produces strict alternating `A, B, A, B, ...` trial order (minimum `N >= 7` for systems, `N >= 5` for live A/B).
     - `evaluateNonInferiority({ baseline, candidate, metric, tolerance = 0 })`: hard gate failing the benchmark verdict whenever `candidate < baseline - tolerance` on `Recall@K` or `Pass@1`.
     - `collectHostDisclosure()`: records CPU model/core count, RAM GB, OS/version, Node version, Rust `--release` binary profile, active limiter description, and error/retry counters.
- Checks:
  - Unit tests (`kite-bench.test.mjs`) verifying deterministic median, p90, seeded bootstrap 95% CI, alternating schedule, non-inferiority rejection on regression, and effective-token net-of-overhead math.
- Risk: `item 6 (statistical validity & non-inferiority enforcement)`

### S2 — L1 Systems & L2 IR Quality Evaluators (`l1-systems.mjs`, `l2-ir-quality.mjs`)
- Verbatim:
  > "L1 (Sistemas): Cold index, rehidratación post-reboot, edit incremental p95, latencia RPC, disco/RAM pico, cache hermética y shadow-verify en 3 tamaños de repo (~200, ~3.000 [Kite], ~15.000+ archivos). L2 (Calidad IR): `Recall@K`, precisión y `Recall / 1k tokens` en Turno 1 y Turno 2+ (delta epistémico) contra ground truth real (50 commits históricos de Kite + subset estilo SWE-bench Verified)."
- Behavior:
  1. **L1 Systems (`l1-systems.mjs`)**:
     - Runs `--release` `kite-ctx` against 3 real/generated repo scales in isolated temp dirs & isolated daemon endpoints (`windowsHide: true`):
       - **Small (~200 files)**: deterministic synthetic Rust+TS+Py+Go polyglot repo.
       - **Medium (~3,000 files)**: actual Kite repository (read-only; isolated `.kgraph` cache dir).
       - **Large (~15,000+ files)**: deterministic generated multi-package monorepo in `os.tmpdir()` (cleaned up in `finally`).
     - Measures `N >= 7` alternating trials for: cold index ms, reboot `.kgraph` rehydrate ms, incremental single-file edit p50/p95 ms, warm RPC ping ms, `.kgraph` disk MB & resident RAM MB, hermetic check cache hit latency & hit rate on unrelated vs related edits, shadow verification hit latency, and swarm singleflight (`N = 6` concurrent workers -> `1` execution).
  2. **L2 IR Quality (`l2-ir-quality.mjs`)**:
     - Extracts **50 real historical commits from Kite's git log** (code commits touching `>= 1` source file) plus a deterministic multi-language **verified-issue-style evaluation subset** (bug description + ground-truth modified files/symbols).
     - Compares **Baseline** (keyword/grep top-K files) vs **`kite-ctx v1.0`** (`ctx_capsule` / `ctx_explore` Turn 1 + Turn 2 epistemic delta) on identical ground truth:
       - `Recall@5`, `Recall@10`, `Precision@K`, `Recall / 1k tokens` (information density!), Turn-2 token reduction % via epistemic stubs/diffs, and enforces the **non-inferiority gate (`Recall@K >= baseline`)**.
- Checks:
  - Unit & integration tests verifying synthetic 200-file L1 run, git commit ground-truth extractor, Recall@K math, and non-inferiority assertion.
- Risk: `item 2 (read-only repo + temp cleanup), item 5 (windowsHide: true), item 6 (non-inferiority Recall@K gate)`

### S3 — L3 Four-Topology Zero-USD Replay (`src-tauri/crates/kite-ctx/src/replay_v1.rs` + `l3-replay.mjs`)
- Verbatim:
  > "L3 (Replay 4 Topologías, 0 USD en CI): Agente único (8t/40t/300t), Orquestador + 4 subagentes, Swarm 6 workers, Sesión larga con gaps de TTL (`residual === 0`)."
- Behavior:
  1. Implement `src-tauri/crates/kite-ctx/src/replay_v1.rs` (`<= 1,000` LOC, exposed via `kite ctx bench-replay --v1 --json`) simulating **Baseline (`v0.6` / vanilla)** vs **Optimized (`v1.0` full pipeline)** across all 4 required topologies at `$0` API cost:
     - **Topology 1 — Single Agent (8t / 40t / 300t)**: short fit-in-window, medium coding loop, marathon refactor.
     - **Topology 2 — Orchestrator + 4 Subagents**: shared repo capsule + epistemic parent-to-child inheritance + Turn-1 KV prefix coalescing.
     - **Topology 3 — Swarm 6 Workers**: canonical byte-identical shared prefix (`>= 80–95%` Turn-1 KV hit for workers `2..6`) + Singleflight check deduplication + epistemic sibling stubs.
     - **Topology 4 — Long Session with TTL Gaps (`> 60s` / `> 300s`)**: exercises Free-Ride Cold-Boundary Compaction proving `comp_repay == 0`, `ttl_repay` reduction, average context `< 110k` (vs `207k` baseline), `100%` recall probe retention, and exact Grand Ledger additive conservation (`residual === 0`)!
  2. Honestly charges all `mechanism_overhead_tokens` into `effective_tokens` and `estimated_usd` for both arms.
- Checks:
  - `cargo test -p kite-ctx replay_v1::` asserting `grand_ledger_residual == 0`, `comp_repay == 0` on Free-Ride turns, `worker_2_to_6_turn1_kv_hit_pct >= 80.0`, and `recall_probe_pct >= baseline`.
- Risk: `item 6 (zero-residual conservation & honest overhead accounting)`

### S4 — L4 Live Agent A/B Suite & L5 Industry Competitive Matrix Report (`l4-live-ab.mjs`, `l5-matrix.mjs`, `report.mjs`, `docs/benchmarks/kite-ctx-v1-report.md`)
- Verbatim:
  > "L4 (Live Agent A/B End-to-End): 8–12 tareas reales en worktrees aislados (bugfix, feature multi-módulo, refactor grande, swarm paralelo) midiendo `Pass@1`, wall-clock (`LLM` vs `Tools`), turnos, `effective_tokens`, USD, KV hit % y % turnos `<150k`. L5 (Matriz Competitiva de Industria): reporte reproducible (`docs/benchmarks/kite-ctx-v1-report.md` + JSON/HTML) comparando sobre el mismo hardware contra categorías de industria (Host Vanilla, Shell-only Filters, Static Code-Graph MCPs, Python/Proxy ML Compressors, Passive Memory MCPs, Build Caches) sin cifras fabricadas."
- Behavior:
  1. **L4 Live Agent A/B (`l4-live-ab.mjs`)**:
     - Ships a catalog of **10 reproducible task definitions** (`bugfix` x3, `multi-module feature` x3, `large refactor` x2, `parallel swarm` x2) executed in isolated git worktrees (`N >= 5` alternating `A, B, A, B, ...` trials when `--live --cmd <runner>` is supplied, plus deterministic offline schema & verifier self-test for zero-USD CI).
     - Captures `Pass@1` (from each task's verification script), wall-clock split (`LLM ms` vs `Tools ms`), turns, `effective_tokens`, real USD, KV cache hit %, and `% turns < 150k` tokens, enforcing the `Pass@1 >= baseline` non-inferiority gate!
  2. **L5 Industry Competitive Matrix & Report Generator (`l5-matrix.mjs`, `report.mjs`)**:
     - Compares measured `kite-ctx v1.0` results vs `v0.6.0` frozen baseline (`docs/benchmarks/baselines/v0.6.0-baseline.json`) AND real local industry-category baselines evaluated on the same host (Host Vanilla no-ctx baseline, Shell-only output filter baseline, Static Code-Graph category, Local Proxy/ML Compressor architectural latency/footprint floor, Passive Memory MCP category, Build Cache category — strictly zero fabricated numbers; any unmeasured external tool is explicitly marked `unmeasured-on-host` with only directly measured/verified host benchmarks reported numerically!).
     - Emits **3 reproducible synchronized artifacts**:
       - `docs/benchmarks/kite-ctx-v1-report.md` (clean-room Markdown report with `v0.6 -> v1.0` scorecards, 7-check compliance audit table, hardware/limiter disclosure, and exact reproduction commands),
       - `scripts/benchmarks/kite-bench/results/latest.json`,
       - `scripts/benchmarks/kite-bench/results/latest.html` (self-contained single-file HTML dashboard).
- Checks:
  - Run `node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs`, execute full `--release` `kite-bench` (`l1,l2,l3,l5` + `l4` catalog validation), verify `docs/benchmarks/kite-ctx-v1-report.md` passes `node .kite/sanitizer/audit-references.mjs --check`, and run independent read-only `sentinel` audit.
- Risk: `item 6 (zero fabricated figures, clean-room audit, full 7-check checklist verification)`

---

## Tasks

### Wave 1 — Rust L3 Replay Engine & `kite-bench` Statistical Core (Parallel Disjoint Surfaces)
- [x] **T1** (`S3`, Risk: `item 6 (zero-residual conservation & overhead accounting)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/replay_v1.rs` (4-topology 0-USD replay: Single Agent 8t/40t/300t, Orchestrator + 4 subagents, Swarm 6 workers, Long session with TTL gaps proving `comp_repay == 0` and `residual == 0`), wire `--v1` into `kite ctx bench-replay`, and pass `cargo test -p kite-ctx replay_v1::`.
- [x] **T2** (`S1, S2`, Risk: `item 2 (isolated temp/worktrees), item 5 (windowsHide: true), item 6 (bootstrap CI & non-inferiority)`, route: `subagent:tester`): Implement `scripts/benchmarks/kite-bench/lib/{stats.mjs,l1-systems.mjs,l2-ir-quality.mjs}` (bootstrap 95% CI, alternating schedules, 3 repo scales L1, 50-commit Kite git ground truth + verified-issue subset L2, non-inferiority gate).

### Wave 2 — L3/L4/L5 Evaluators, Report Generator & Unit Tests (Parallel Disjoint Surfaces)
- [x] **T3** (`S3, S4`, Risk: `item 5 (windowsHide: true), item 6 (zero fabricated numbers)`, route: `subagent:tester`): Implement `scripts/benchmarks/kite-bench/lib/{l3-replay.mjs,l4-live-ab.mjs,l5-matrix.mjs,report.mjs}`, `scripts/benchmarks/kite-bench/run.mjs` (plus 10 L4 task specs), and `scripts/benchmarks/kite-bench/kite-bench.test.mjs`.

### Wave 3 — Full `--release` Suite Execution, Final `v1.0` Report & Independent Sentinel Audit
- [x] **T4** (`S4`, Risk: `item 6 (full release suite & clean-room audit)`, route: `coordinator`): Build `--release`, execute `kite-bench` (`l1,l2,l3,l5` + `l4` self-test), generate `docs/benchmarks/kite-ctx-v1-report.md` + `latest.json` + `latest.html`, run all quality gates (`cargo check --bins`, tests, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`).
- [x] **T5** (`S4`, Risk: `item 6 (independent adversarial review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over ODD 4 + generated report to confirm zero fabricated metrics, zero checklist gaps, and clean-room hygiene; close ODD 4 and sync Kite Unified Memory.

---

## Log

- **L1 (2026-12-23 — ODD 4 Authoring)**:
  - User request (verbatim):
    > "ODD 4 — `odd/tasks/kite-ctx-v1-p4-industry-benchmark-suite.md`: Construir `kite-bench` (evolucionando `scripts/benchmarks/kite-ctx-compare/` y `scripts/benchmarks/ctx-ab/`) con estándar profesional de industria y cumplimiento estricto de los 7 checks de `.agents/skills/benchmark-checklist/SKILL.md`: Rigor estadístico obligatorio: builds `--release`, mínimo `N >= 7` alternados `A,B,A,B` en sistemas (`N >= 5` en live A/B), mediana + p90 + min–max + IC 95% bootstrap, métrica primaria en `effective_tokens` y USD reales (restando `mechanism_overhead`), gate obligatorio de no-inferioridad (`Pass@1` y `Recall@K` >= baseline), y divulgación de hardware/OS/modelo/limiter/errores. 5 Niveles de Evaluación: L1 (Sistemas), L2 (Calidad IR), L3 (Replay 4 Topologías, 0 USD en CI), L4 (Live Agent A/B End-to-End), L5 (Matriz Competitiva de Industria: `docs/benchmarks/kite-ctx-v1-report.md` + JSON/HTML sin cifras fabricadas)."
  - Codebase audit verified: `replay_bench.rs` is 946 lines (keeping v1.0 4-topology replay in new `replay_v1.rs` stays cleanly under `1,000` LOC); `scripts/benchmarks/kite-ctx-compare/` and `scripts/benchmarks/ctx-ab/` provide proven Node ESM patterns with `windowsHide: true`.
- **L2 (2026-12-23 — Waves 1–2 Implementation & Sentinel Adversarial Review Fixes)**:
  - Implemented `src-tauri/crates/kite-ctx/src/replay_v1.rs` (`598` L), `src-tauri/crates/kite-cli-core/src/ctx_cli_v1.rs` (`349` L, keeping `ctx_cli.rs` at `5,107` L net `0`), and `scripts/benchmarks/kite-bench/{run.mjs,kite-bench.test.mjs,lib/{stats.mjs,l1-systems.mjs,l2-ir-quality.mjs,l3-replay.mjs,l4-live-ab.mjs,l5-matrix.mjs,report.mjs}}` (all strictly `<= 1,000` LOC).
  - Independent read-only Sentinel review (`thread:63fe9a74-89ef-4baf-873f-9972edf01db0`) surfaced `1` P1 + `6` P2 findings — all resolved before final release run:
    - Parallelized `kite-graph::CodeGraph::build_workspace` with `std::thread::scope` (up to 8 cores) so the `15,001`-file `large` scale cold index dropped from `> 180s` timeout to **`61.19s`** (`0` errors).
    - Included `l1ZeroErrors` inside `run.mjs` `gatesPassed` verdict; removed hardcoded `v0.6.0` literals and apples-to-oranges replay delta comparisons in `l5-matrix.mjs`; surfaced `failure_notes` and the Free-Ride denominator note in `report.mjs`; replaced constant recall probes in `replay_v1.rs` with real `RECALL_ANCHORS` checks; triggered live hermetic check execution in L1.
- **L3 (2026-12-23 — Final `--release` Suite Verification & ODD 4 Closeout)**:
  - Full `--release` run (`node scripts/benchmarks/kite-bench/run.mjs --levels l1,l2,l3,l4,l5 --trials 7 --commit-limit 50 --runs 5`): **`verdict: "pass"`**, **`errorCount: 0`**, **`gates: { l1ZeroErrors: true, l2NonInferiority: true, l3ResidualsZero: true, l3RecallNonInferior: true, l4NonInferiority: true, passed: true }`**, and **7/7 `benchmark-checklist` checks `PASS`**:
    - **L1 3-Scale Systems (`N = 7`, `0` errors)**:
      - `small` (`201` files): `0.09 MB` disk / `0.14 MB` RAM, cold `774.80 ms`, rehydrate `7.23 ms` (`95% CI [6.17, 15.50]`), ping `2.40 ms`, explore `1.85 ms`, capsule `2.70 ms`, incremental edit p95 `18.61 ms`.
      - `medium` (`3,806` files, Kite repo): `16.78 MB` disk / `24.49 MB` RAM, cold `15,032.90 ms`, rehydrate `327.37 ms` (`95% CI [250.76, 367.80]`), ping `4.00 ms` (`95% CI [2.70, 8.66]`), explore `5.82 ms`, capsule `9.20 ms`.
      - `large` (`15,001` files): `7.59 MB` disk / `11.07 MB` RAM, cold `61,187.88 ms`, rehydrate `233.31 ms`, ping `3.19 ms`, explore `14.07 ms`, capsule `9.78 ms`.
    - **L2 IR Quality (`58` cases = `50` real Kite commits + `8` verified subsystem cases)**: Baseline grep `Recall@10 = 0.39` vs `kite-ctx v1.0` `Recall@10 = 0.49` (**PASS** non-inferiority, `+25.6%` relative lift), `Recall / 1k tokens = 0.26`, Turn-2 epistemic token reduction `17.26%` (median `10` stubbed).
    - **L3 4-Topology Zero-USD Replay (`claude-sonnet-4-5`, `all_residuals_zero = true`, `all_recall_non_inferior = true`)**: Total **`-67.65%`** effective tokens & USD (`$27.93` saved: `single_agent_8t_40t_300t` `-59.85%`, `orchestrator_plus_4_subagents` `-55.63%`, `swarm_6_workers` `-63.21%`, `long_session_ttl_gaps` `-85.66%` with `comp_repay == 0`).
    - **L4 Live Agent A/B Harness**: `10` tasks (`3` bugfix, `3` multi-module-feature, `2` large-refactor, `2` parallel-swarm), `5` alternating runs per arm, `catalog-validated-offline` (`$0` API cost).
    - **L5 Industry Competitive Matrix & Artifacts**: `docs/benchmarks/kite-ctx-v1-report.md`, `scripts/benchmarks/kite-bench/results/latest.json`, `scripts/benchmarks/kite-bench/results/latest.html` (zero fabricated external competitor figures).
  - Observed quality & test gates:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-graph`: `11/11 PASS`
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 replay_v1::`: `4/4 PASS`
    - `node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs`: `8/8 PASS`
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: `PASS`
    - `node scripts/quality/verify-design.mjs --files ...` (13 files): `PASS` (`0` errors, `1` non-blocking warning `query.rs: 865L <= 1,000L`)
    - `npm run verify:ipc`: `PASS` (`0` new broken IPC contracts)
    - `npm run verify:agent-contracts`: `PASS` (`28` Rust/TS templates, `18` Rust/TS skills)
    - `node .kite/sanitizer/audit-references.mjs --check`: `[AUDIT CLEAN] Scanned 280 file(s). Zero reference leaks detected.`
  - Compound closeout (`reflect`/`correct`): Parallelizing `kite-graph::build_workspace` and wiring `l1ZeroErrors` into `gatesPassed` prevented silent benchmark error masking; future benchmark runners should always fail closed when any scale logs `errors > 0`.
  - Final `Risk: item 2 (isolated temp/worktree benchmark dirs verified), item 3 (stable kite-bench-v1 JSON schema & --v1 CLI flag), item 5 (windowsHide: true & daemon cleanup verified), item 6 (all 7/7 benchmark-checklist checks PASS, 0 errors, non-inferiority PASS, clean-room audit clean)`.
