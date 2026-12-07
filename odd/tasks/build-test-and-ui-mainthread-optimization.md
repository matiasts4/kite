# Build, Test & UI Main-Thread Performance Optimization (Wave 1)

Objective: Eliminate multi-agent test/build CPU and RAM storms across Swarm worktrees, Rust `cargo test`, Vitest, Vite/Tailwind, and `verify:gate`, and eliminate the sustained `96.1%` Blink Main Thread + `30.6%` GPU CPU burn observed on `Kite Code v0.1.108`.

Status: done
Owner: coordinator + Wave 1 Swarm (`worktree-rust-builder`, `kite-ctx-cache-builder`, `frontend-gate-builder`, `ui-mainthread-builder`)
Depends-On: `odd/tasks/mcp-pooling-and-ui-engine-optimization.md`

## Specs

### S1 — Shared `CARGO_TARGET_DIR`, `node_modules` Worktree Junctions & Multi-Agent Concurrency Caps
- Problem: Each `share`/`branch` worktree under `.kite/worktrees/subagent-*` lacks `node_modules` and compiles an isolated multi-GB `src-tauri/target/` from scratch with unbounded 16-core parallelism; agents also invalidate the warm `custom-protocol` Rust cache by passing `--no-default-features` and run broad suites per worker instead of deferring full gates to post-merge.
- Behavior:
  - `.cargo/config.toml` sets `[build] jobs = 6` while preserving `rust-lld` / `lld-link`.
  - `src-tauri/src/chat/subagents/worktree.rs` links `<repo_root>/node_modules` into provisioned worktrees (`provision_subagent_worktree` and `provision_campaign_worktree`) via a Windows directory junction (`crate::hidden_exec::hidden_command("cmd")` `mklink /J`) or Unix symlink when present, and unlinks ONLY the junction before `git worktree remove` in `try_remove_clean_worktree_path` (never deleting target `node_modules` contents).
  - `src-tauri/src/chat/runtime/spawn.rs` injects shared `CARGO_TARGET_DIR` (resolved from canonical main repo root) when unset, plus subagent/swarm resource caps (`CARGO_BUILD_JOBS=2`, `RAYON_NUM_THREADS=2`, `VITEST_MAX_WORKERS=1`, `NODE_OPTIONS=--max-old-space-size=2048`) when unset.
  - `src-tauri/src/dispatch/role.rs`, `AGENTS.md`, and `.agents/skills/kite-delivery-loop/SKILL.md` instruct Swarm workers to run targeted single-file/module tests only, avoid `--no-default-features` on `cargo test --bin kite-code`, and defer full `tsc --noEmit` / `verify:gate` to post-merge verification.
- Checks: Rust unit tests in `worktree.rs` (junction creation, safe cleanup preserving target, shared target dir) and `spawn.rs` (env injection & override preservation) pass; `verify:design` `no-unhidden-rust-command` passes with 0 errors.

### S2 — Worktree-Normalized `kite-ctx` Cache & Cross-Process Heavy-Check Serialization
- Problem: `kite-ctx` hashes the worktree path instead of canonical `git-common-dir` (`0%` tool_cache sharing across worktrees) and allows `N` workers × `4` concurrent checks to run overlapping `cargo`/`vitest`/`tsc` processes simultaneously.
- Behavior:
  - `src-tauri/crates/kite-ctx/src/shared_ctx.rs` resolves the canonical `workspace_root` via `git rev-parse --git-common-dir` so worktrees share the main repo's cache namespace while still hashing each worktree's real tree + dirty fingerprint.
  - `src-tauri/crates/kite-ctx/src/tools/run_checks.rs` normalizes `cwd` relative to canonical `workspace_root` in cache keys, lowers default concurrency to `2` when `KITE_SWARM_MEMBER` or `KITE_THREAD_MODE=1` is active, and acquires a cross-process lock file around heavy check commands (`cargo`, `vitest`, `tsc`, `npm run build`) so concurrent workers serialize heavy builds instead of thrashing CPU/RAM.
- Checks: `cargo test --manifest-path src-tauri/crates/kite-ctx/Cargo.toml` passes including new worktree cache-key normalization, swarm concurrency cap, and heavy-command serialization tests.

### S3 — Frontend Vitest Environment Split, Worker Cap & Vite/Tailwind/TSC Tuning
- Problem: `vite.config.ts` hardcodes `maxWorkers: 2` and runs `jsdom@29.1.1` + `@testing-library/jest-dom` + `motion-utils` on all 366 test files (62.7% pure boot tax, even for ~108 pure-Node `.test.ts` files); `tailwind.config.js` scans all 366 test files on every build; `tsconfig.json` lacks incremental cache.
- Behavior:
  - `vite.config.ts` honors `process.env.VITEST_MAX_WORKERS` (clamped `1..4`, default `2`) and routes verified pure-Node `.test.ts` suites to the `node` environment via `environmentMatchGlobs` while keeping `jsdom` safe for DOM/UI tests.
  - `src/test/setup.ts` guards `@testing-library/jest-dom` and `motion-utils` behind `typeof window !== 'undefined'` so pure-Node tests skip DOM setup completely.
  - `tailwind.config.js` excludes `*.test.{ts,tsx}` and `*.spec.{ts,tsx}` from `content`.
  - `tsconfig.json` enables `"incremental": true` and `"tsBuildInfoFile": ".kite/cache/tsconfig.tsbuildinfo"`.
- Checks: Matched pure-Node suites pass under `node`, DOM suites pass under `jsdom`, `npx tsc --noEmit` passes and creates `.kite/cache/tsconfig.tsbuildinfo`, and `npm run build:vite` succeeds.

### S4 — Targeted `verify-gate.mjs` Execution (`vitest related`, Conditional `tsc`/`quality.test` & Rust Filter)
- Problem: `scripts/quality/verify-gate.mjs` runs broad test directories (22+ `.test.tsx` files) instead of `vitest related --run`, runs `tsc --noEmit` even when `src/`/`contracts/` did not change, runs `quality.test.mjs` unconditionally, and falls back to full `cargo test --lib` on unmapped `.rs` paths.
- Behavior:
  - When changed source/test files are known (via `--files` or git diff) and no broad directory override is explicitly required, `verify-gate.mjs` invokes `npx vitest related --run <changedFiles>` (falling back safely to mapped paths when needed).
  - `tsc --noEmit` is skipped when `!plan.hasSrcChanges && !plan.hasContractChanges`.
  - `scripts/quality/quality.test.mjs` runs only when `scripts/quality/` files changed (or in explicit full audit).
  - Unmapped `src-tauri/src/<module>/...` changes derive a targeted `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code <module>::` filter without `--no-default-features`.
- Checks: `node scripts/quality/quality.test.mjs` passes with new unit tests covering each skip/targeting path.

### S5 — Eliminate `96.1%` WebView2 Blink Main Thread & `30.6%` GPU Burn
- Problem: Live v0.1.108 profiling showed `msedgewebview2.exe` Renderer Blink Main Thread (`TID 16820`) pinned at `96.1%` CPU (75% avg over 68.5 min) + Compositor `16.4%` + GPU `30.6%` while Rust backend was `2.6%` CPU, driven by uncapped per-member `PackRigCanvas` rAF loops (`idle` never paused, 60–144Hz vsync, 15x `imageSmoothingQuality = 'high'` `drawImage` per canvas), main-thread SMIL `<animateMotion>`, 60fps Markdown streaming re-parses, and no-op `liveChatRunsStore` listener broadcasts.
- Behavior:
  - `PackRigCanvas.tsx` pauses continuous rAF when `gait === 'idle'` (renders 1 static pose), uses `setTimeout(minFrameIntervalMs)` before `requestAnimationFrame` whenever `targetFps < 60`, and Swarm views (`SwarmOverviewTab`, `SwarmPackTerritoryMap`, `SwarmRosterTab`, `SwarmActivityGraph`) pass `animated={status === 'working'}`.
  - `packRigKinematics.ts` sets `ctx.imageSmoothingQuality = canvasSize <= 96 ? 'medium' : 'high'`.
  - Main-thread SMIL `<animateMotion repeatCount="indefinite">` in `SwarmPackTerritoryMap.tsx` and `SwarmOverviewTab.tsx` is replaced with compositor-only CSS (`transform`/`opacity`, paused on `html[data-window-state='minimized']` and `prefers-reduced-motion: reduce`), and active `.agent-activity-*` nodes in `agent-indicators.css` get `will-change: transform, opacity`.
  - `useSmoothStreamingText.ts` raises `SMOOTH_STREAM_MIN_FRAME_MS` to `33` (~30fps) and lowers `SMOOTH_STREAM_BYPASS_CHARS` to `2_500`.
  - `liveChatRunsStore.ts` notifies subscribers only `if (changed)`.
- Checks: Focused Vitest suites (`PackRigCanvas`, `SwarmPackTerritoryMap`, `SwarmBoardInspector`, `useSmoothStreamingText` / `liveChatRunsStore`) pass; `npm run verify:design` reports `0` `no-noncompositor-infinite-animation` errors.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared CARGO_TARGET_DIR, Windows node_modules junctions with safe unlink, subagent concurrency caps, and role/skill guidance)`): Implemented `[build] jobs = 6` in `.cargo/config.toml`, `node_modules` junction link + reparse-point-safe unlink in `worktree.rs`, shared `CARGO_TARGET_DIR` + child resource caps (`CARGO_BUILD_JOBS=2`, `RAYON_NUM_THREADS=2`, `VITEST_MAX_WORKERS=1`, `NODE_OPTIONS=--max-old-space-size=2048`) in `spawn.rs`, and targeted worker test discipline in `role.rs`, `AGENTS.md`, and `kite-delivery-loop/SKILL.md`.
- [x] **T2** (`S2`, Risk: `item 3 (git-common-dir cache normalization and cross-process heavy-check lock in kite-ctx)`): Normalized `canonical_git_workspace_root` via `--git-common-dir` while hashing actual worktree `HEAD` + dirty status in `shared_ctx.rs`, normalized relative `cwd` in `run_checks.rs`, lowered Swarm default concurrency to `2`, added panic-safe RAII cross-process lock `kite-ctx-heavy-*.lock`, and eliminated raw `Command::new`.
- [x] **T3** (`S3`, `S4`, Risk: `item 3 (Vitest node environment split, VITEST_MAX_WORKERS, Tailwind test exclusion, incremental tsc, and vitest related targeting in verify-gate.mjs)`): Wired `VITEST_MAX_WORKERS` clamping and verified pure-Node `environmentMatchGlobs` in `vite.config.ts`, guarded `src/test/setup.ts` DOM imports behind `typeof window !== 'undefined'`, excluded `*.test.*`/`*.spec.*` in `tailwind.config.js`, enabled `incremental` + `.kite/cache/tsconfig.tsbuildinfo` in `tsconfig.json`, and updated `verify-gate.mjs` + `quality.test.mjs` for `vitest related --run`, conditional `tsc`/`quality-tests`, and derived `--bin kite-code <mod>::` filters.
- [x] **T4** (`S5`, Risk: `item 3 (PackRigCanvas idle pause & timer-paced low-FPS loop, SMIL animateMotion removal, streaming throttle, and liveChatRunsStore no-op guard)`): Paused `PackRigCanvas` rAF on `idle`, added `setTimeout`-paced low-FPS scheduling, scoped Swarm `animated` props to active `'working'` states, lowered small-canvas `imageSmoothingQuality` to `'medium'` (`<=96px`), replaced SMIL `<animateMotion>` with compositor-only CSS animations paused on minimize/reduced-motion, tuned `useSmoothStreamingText` (`33ms` / `2_500` chars), and guarded `liveChatRunsStore` notifications with `if (changed)`.
- [x] **T5** (`S1`–`S5`, Risk: `none`): Serialized verification passed: `kite-ctx` `148/148` passed (149 total incl. ignored benchmark), `kite-code` Rust `worktree`+`spawn`+`role` `21/21` passed (`6.49s`), `quality.test.mjs` `25/25` passed (`241ms`), `npx tsc --noEmit` `2.10s` warm incremental (vs `6.68s` cold, `3.2x` faster), `verify:ipc` PASS (`1.09s`), `verify:design` `0` errors / `0` warnings across all 22 touched files (`212ms`), targeted Vitest `53/53` pure-Node+jsdom files (`380/380` tests) + UI/streaming suites (`61 + 10` tests) PASS (`treeUtils.test.ts` `11.18s -> 1.19s`, `9.4x` faster), `npm run build:vite` PASS (`1m 21s`), and `audit-references.mjs` `[AUDIT CLEAN]` (`492` files).
- [x] **T6** (`S1`–`S5`, Risk: `none`): Independent Read-Only Verifier (`sentinel`, `thread:ad89d9b6-e866-41ad-abcd-9d332081add7`) audited `S1`–`S5` with runnable checks -> **Overall Verdict: PASS** (0 blocking bugs).

## Log

- **L1 (2026-12-06):** Created Wave 1 ODD from 5-worker parallel performance audit (`ui-cpu-profiler`, `rust-build-perf`, `frontend-test-build-perf`, `swarm-worktree-orchestration`, `scripts-gate-auditor`) and user greenlight:
  > "Ah, bueno, ok, entonces quiero que procedas completamente con todo."
- **L2 (2026-12-06):** Completed `T1`–`T6` cleanly across all 4 disjoint implementation workers, coordinator verification, and Independent Read-Only Verifier (`thread:ad89d9b6-e866-41ad-abcd-9d332081add7`, **PASS** across `S1`–`S5`). Observed real-world discovery during Rust verification: while `build.jobs = 6` caps cross-crate parallelism and shared `CARGO_TARGET_DIR` prevents per-worktree rebuilds, a single `rustc.exe` compiling the 316k-line `kite_code` monolith still peaks at ~`4.7 GB` RAM due to 256 default CGUs on one binary crate — reinforcing Wave 2's crate extraction (`src-tauri/crates/*` + `src/lib.rs`) as the next structural Rust optimization.
- **L3 (2026-12-06):** Built, signed, and published **`Kite Code v0.1.109`** via `node scripts/release.mjs patch --skip-tests` (`12m 4s`, `Kite-Code_0.1.109_x64-setup.exe` `82.61 MiB` + `.sig`, local feed `http://127.0.0.1:9101/studio/latest.json` verified `✔ studio: feed OK (0.1.109)`), and atomically synced companion `kite.exe` (`v0.1.109`, `8.24 MB`) to `%LOCALAPPDATA%\Kite Code\kite.exe` and `%APPDATA%\Kite Code\bin\kite.exe`.
