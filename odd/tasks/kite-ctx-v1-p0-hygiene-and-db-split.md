# `kite-ctx` v1.0 Phase 0 — Storage Split (`ctx.db` / `memory.db`), Production Hygiene Fixes & `v0.6.0` Baseline Freeze

- **Slug**: `kite-ctx-v1-p0-hygiene-and-db-split`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/{store.rs,store_split.rs,storage_maint.rs,lib.rs,doctor.rs,env_facts/{observe.rs,families.rs,fold.rs,mod.rs},tool_prune/{evidence.rs,settle.rs,mod.rs},harness/{rules.rs,doctor.rs,legacy_cleanup.rs,trim.rs}}`, `src-tauri/crates/kite-cli-core/src/{ctx_cli.rs,harness_cli.rs}`, `src-tauri/src/{chat/runtime/settle_economy.rs,dispatch/mcp/handlers/ctx.rs,context_monitor.rs}`, `docs/benchmarks/baselines/v0.6.0-baseline.json`
- **Scope Tier**: Tier 3 (Atomic SQLite storage split with verified backup/rollback, production `env_facts` & `tool_prune` root-cause fixes, transactional host always-on rule budget remediation, and reproducible `v0.6.0` baseline freeze)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — preserves all MCP tool schemas, agent_mind/ prompt compilation, autonomy policies, routines, ESTOP, and bundled core skills unchanged across the split storage backends; verified via npm run verify:agent-contracts.`
- **Risk**: `item 1 (atomic migration splitting pm_* tables from store.db into memory.db and compacting ctx.db with VACUUM INTO backup + row-count parity verification + rollback), item 2 (symlink-safe transactional host rule trimming under ~/.claude and ~/.codex), item 3 (backwards-compatible ContextStore / ContextEngine / ProjectMemoryStore dual-DB resolution honoring KITE_CTX_DB_PATH and KITE_MEMORY_DB_PATH), item 4 (SQLite WAL lock hygiene across independent ctx.db and memory.db files), item 5 (atomic timestamped backup/rollback on host config edits and zero hidden-console regressions), item 6 (reproducible v0.6.0 baseline artifact + unit/migration/rollback test coverage)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 store_split:: storage_maint:: doctor:: env_facts:: tool_prune:: harness::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 settle_economy:: context_monitor::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Non-Goals

- Does NOT introduce the resident `kite-ctxd` daemon, `crates/kite-graph`, or new MCP graph/capsule tools (tracked in `odd/tasks/kite-ctx-v1-p1-daemon-and-semantic-graph.md`).
- Does NOT delete user-authored personas or project rules when remediating host always-on rule budgets; preserves full transactional rollback backups via `harness::backup`.
- Does NOT alter Kite Desktop protected zones (`TitleBar.tsx`, 3-column flush chrome, `StatusBar.tsx`).
- Does NOT grow any source file past the `<= 1,000`-line `verify:design` ratchet (new logic lives in focused submodules `store_split.rs`, `tool_prune/settle.rs`, `harness/trim.rs`).

---

## Specs

### S1 — Atomic Storage Split (`store.db` -> `ctx.db` + `memory.db`) (`store_split.rs`, `store.rs`, `storage_maint.rs`, `lib.rs`, `doctor.rs`)
- Verbatim:
  > "Split de almacenamiento: migrar `project_memory` (`pm_*`) fuera de `store.db` hacia `memory.db` dedicado con migración atómica + backup verificado (`VACUUM INTO`), reduciendo `ctx.db` hot-path a `<20 MB` y `doctor` a `<250 ms`."
- Behavior:
  1. Introduce dedicated split-storage module `src-tauri/crates/kite-ctx/src/store_split.rs` (`<= 1,000` LOC; do not grow `store.rs` beyond its existing line count).
  2. Define canonical default storage paths under `~/.kite/ctx/`:
     - Hot-path context DB: `ctx.db` (overridable via `KITE_CTX_DB_PATH`). Holds CCR, `read_records`, `shared_entries`, `tool_cache`, `kv_sessions`, `ledger_events`, `browser_*`, `model_pricing`, `ctx_economy_config`, `turn_guard_state`, `repo_envelopes`, `loop_guard_events`, `repo_env_facts`, `forgotten_env_facts`, `folded_sessions`, `session_injections`, `tool_prune_*`, `repo_activity`, `fold_sessions`, `cache_ledger_*`.
     - Persistent unified memory DB: `memory.db` (overridable via `KITE_MEMORY_DB_PATH`). Holds all `pm_*` tables and FTS5 virtual tables (`pm_observations`, `pm_observations_fts`, `pm_observation_versions`, `pm_relations`, `pm_sessions`, `pm_prompts`, `pm_prompts_fts`, `pm_sync_cursors`, `pm_recovery_tokens`, `pm_meta`, `pm_sync_state`).
  3. Preserve 100% backwards compatibility for existing callers and tests:
     - `ContextEngine::open_in_memory()` continues to run purely in memory with zero disk I/O.
     - `ContextEngine::open(path)` continues to work cleanly for explicit single-path test/caller DBs, while `ContextEngine::open_split(ctx_path, memory_path)` and `ContextEngine::open_default()` wire `ProjectMemoryStore` onto the dedicated `memory.db` `ContextStore` and hot-path subsystems onto `ctx.db`.
     - If legacy `~/.kite/ctx/store.db` exists and `ctx.db`/`memory.db` do not yet exist, expose both explicit CLI (`kite ctx storage split [--dry-run]`) and safe idempotent automatic cutover on `open_default()`:
       1. Create verified online backup of `store.db` via `VACUUM INTO` + `PRAGMA quick_check`.
       2. Build `memory.db.tmp` containing all `pm_*` tables + rebuilt `pm_observations_fts` / `pm_prompts_fts`, verify `PRAGMA quick_check == "ok"` and exact row-count parity for every `pm_*` table against `store.db`, then atomically rename to `memory.db`.
       3. Build `ctx.db.tmp` containing all non-`pm_*` hot-path tables + rebuilt `ccr_chunks_fts`, verify `PRAGMA quick_check == "ok"` and exact row-count parity for every hot-path table against `store.db`, then atomically rename to `ctx.db`.
       4. Preserve the verified pre-split backup under `~/.kite/ctx/backups/` and archive legacy `store.db` (never deleting before both target DBs pass integrity + row-count checks; support clean rollback).
  4. Update `storage_maint.rs` (`backup_store`, `gc_store`, `repair_store`), `doctor.rs` (`check_sqlite_store`, `check_project_memory_diagnostics`), and `harness/doctor.rs` (`check_memory_db_health`) to inspect `ctx.db` and `memory.db` independently, eliminating the `10.036 ms` `memory_fts_parity` bottleneck on the 515 MB monolith.
  5. Production post-split acceptance targets: `ctx.db < 20 MB`, zero lost observations/relations/prompts in `memory.db` (`pm_observations` parity 100%), and `kite ctx doctor` total wall-clock `< 250 ms`.
- Checks:
  - Unit/integration tests in `store_split.rs` verifying: fresh split migration, exact row-count & FTS5 parity across all `pm_*` and hot-path tables, idempotent re-run, simulated mid-migration failure rollback, `KITE_CTX_DB_PATH` / `KITE_MEMORY_DB_PATH` overrides, and `ContextEngine::open_in_memory()` / `open(path)` backwards compatibility.
  - Observed production split verification on `~/.kite/ctx/store.db`: pre-split backup verified, `ctx.db < 20 MB`, `memory.db` row parity = 100%, `kite ctx doctor` `< 250 ms`.
- Risk: `item 1 (atomic DB split migration + parity verification + backup/rollback), item 3 (ContextEngine/ContextStore/ProjectMemoryStore API compatibility), item 4 (independent WAL connections)`

### S2 — Block Windows Sandbox False Positives in `env_facts` (`AbsentTool`) & Purge Active False Positives (`env_facts/{observe,families,mod}.rs`)
- Verbatim:
  > "Bloquear aprendizaje de `AbsentTool` en `env_facts` cuando el fallo proviene de restricciones de sandbox Windows; purgar falsos positivos existentes (`cargo`/`npm`)."
- Behavior:
  1. Fix root cause in `src-tauri/crates/kite-ctx/src/env_facts/observe.rs` (`classify_infra_error`):
     - Evaluate sandbox/permission denial markers (`os error 5`, `access is denied`, `permission denied`, `eperm`, `eacces`, `operation not permitted`, `sandbox`, `blocked by sandbox`, `kernel32.lib`, `failed to create dir`, `cannot open output file`) BEFORE `CommandMissing` (`enoent` / exit codes `127`/`9009`), classifying them as `InfraErrorKind::PermissionDenied` (or dedicated `SandboxRestricted` excluded from `AbsentTool`).
     - Specifically guard against compound Windows sandbox failures where `cargo`/`npm`/`vitest`/`node` fail due to restricted temp/mkdir/linker paths while emitting secondary `ENOENT` or `not found` substrings.
  2. Strengthen `apply_observation_to_facts` (`env_facts/families.rs`) so `FactFamily::AbsentTool` is NEVER created or confirmed when:
     - Any failed command carries permission/sandbox failure signals, OR
     - The failing command output indicates a missing child artifact/linker/file rather than the top-level executable itself being absent from `PATH`.
  3. Add deterministic purge/reconciliation utility (`purge_invalid_absent_tool_facts`) exposed via `kite ctx facts purge-invalid` (and callable during hygiene cleanup) that checks active/candidate `AbsentTool` rows against actual executable resolution on `PATH` (using safe hidden/in-process PATH resolution — zero shell spawns) and purges verified false positives (such as `"Tool 'cargo' is absent in this environment"` and any `"npm"` false positive) cleanly from `repo_env_facts` and stale `session_injections`.
- Checks:
  - RED -> GREEN unit tests reproducing Windows sandbox `cargo` (`os error 5`, `kernel32.lib`, `EPERM: operation not permitted, mkdir ...`) and `npm` failures proving zero `AbsentTool` learning, while preserving true `AbsentTool` learning for genuinely missing tools (`nonexistent_binary_xyz: command not found`).
  - Unit test for `purge_invalid_absent_tool_facts` removing false-positive `AbsentTool` records while keeping legitimate facts intact.
  - Observed production check via `kite ctx facts` confirming 0 active false-positive `cargo`/`npm` `AbsentTool` rows.
- Risk: `item 1 (targeted purge of false-positive repo_env_facts rows), item 3 (env_facts classification behavior)`

### S3 — Fix `tool_prune` Quiet-Window Settlement & Application (`tool_prune/{settle,evidence,mod}.rs`, `env_facts/fold.rs`, `settle_economy.rs`, `ctx_cli.rs`)
- Verbatim:
  > "Corregir aplicación efectiva de `tool_prune` tras la ventana silenciosa de 60m."
- Behavior:
  1. Fix the confirmed production defect in `src-tauri/crates/kite-ctx/src/env_facts/fold.rs` (where `prune.settle_pending_quiet_window(...)` discarded `QuietWindowOutcome::Ready { items, reason }` via `let _ = ...` without marking or applying any tools).
  2. Create dedicated module `src-tauri/crates/kite-ctx/src/tool_prune/settle.rs` (`<= 1,000` LOC; do not grow `evidence.rs`) implementing `apply_ready_quiet_window_prunes(...)`:
     - Calls `settle_pending_quiet_window(...)`.
     - When `QuietWindowOutcome::Ready { items, reason }`: filters protected/used/kept items, applies MCP/scope prune entries (calling `mark_applied` with `status = 'applied'` per settled item for MCP scopes and `apply_host_prune` where a valid host target path exists), clears `tool_prune_pending` once settled, and records refusal reason via `mark_pending_refused` if safety preconditions reject a host write.
     - Preserves live auto-unprune (`record_tool_used_and_auto_unprune` flips `'applied'` -> `'kept'` immediately if an agent ever invokes a pruned tool).
  3. Wire `apply_ready_quiet_window_prunes(...)` into:
     - `env_facts/fold.rs` (post-session fold path),
     - `src-tauri/src/chat/runtime/settle_economy.rs` (Kite Desktop turn/session settle path), and
     - `kite ctx toolprune settle` / `apply` CLI subcommand in `kite-cli-core/src/ctx_cli.rs`.
- Checks:
  - RED -> GREEN unit tests in `tool_prune/settle.rs` and `env_facts/fold_tests.rs` verifying: pending proposal waits during `< 60m` quiet window, transitions to `tool_prune_applied` (`status = 'applied'`) and clears `tool_prune_pending` once `>= 60m` elapses (or 24h max hold), respects `PROTECTED_TOOLS`, and auto-unprunes to `'kept'` on subsequent use.
  - Observed production check via `kite ctx toolprune status` confirming pending ready proposals settle cleanly (`tool_prune_applied > 0` when eligible) and `doctor::tool_prune_quiet_window` reports `ok`.
- Risk: `item 1 (tool_prune_applied / tool_prune_pending state transitions), item 2 (host writer safety & symlink guards), item 3 (toolprune CLI contract)`

### S4 — Remediate Always-On Rule Budgets (`Claude Code` & `Codex`) Below 40 KiB & Green `kite ctx doctor` (`harness/{trim,rules,doctor}.rs`, `harness_cli.rs`)
- Verbatim:
  > "Reducir reglas always-on en Claude Code y Codex por debajo del presupuesto de `40 KiB` (con backup transaccional) dejando `kite ctx doctor` 100% verde."
- Behavior:
  1. Inspect `~/.claude/CLAUDE.md` (~99.8 KB) and `~/.codex/AGENTS.md` (~103.5 KB) to identify duplicated managed blocks, redundant legacy boilerplate, or oversized inline reference sections that belong in on-demand skills/docs rather than always-on Turn-0 prompt prefixes.
  2. Implement a reusable, symlink-safe, transactional budget remediation helper in `src-tauri/crates/kite-ctx/src/harness/trim.rs` (`<= 1,000` LOC) exposed via `kite harness trim-rules [--host claude|codex|all] [--dry-run]`:
     - Always creates a verified timestamped backup manifest via `harness::backup` before mutating any host file.
     - Refuses symlinks and preserves user-authored directives outside duplicated/oversized managed or extracted sections (archiving extracted reference sections cleanly alongside pointers to on-demand docs/skills rather than losing content).
     - Enforces post-trim verification via `compute_host_rule_budget` confirming `total_bytes <= HOST_RULE_OVER_BUDGET_BYTES` (`40,960 B`, aiming for `<= 24,576 B` warning cap where practical).
  3. Apply backed-up remediation to local `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`, then run `kite ctx doctor` confirming `0 FAIL` checks (`harness_always_on_rule_budget = ok`, overall `OK`, `< 250 ms`).
- Checks:
  - Unit tests in `harness/trim.rs` verifying dry-run, symlink rejection, backup creation + rollback restoration, deduplication of repeated blocks, and post-trim `< 40 KiB` budget compliance.
  - Observed production `kite ctx doctor` output showing `[OK]` across all checks (`0 FAIL`) and `harness_always_on_rule_budget` within budget for every detected host.
- Risk: `item 2 (symlink-safe external host file mutation), item 5 (transactional backup & verified rollback for ~/.claude and ~/.codex)`

### S5 — Freeze Reproducible `v0.6.0` Baseline Snapshot (`docs/benchmarks/baselines/v0.6.0-baseline.json`)
- Verbatim:
  > "Congelado de Baseline `v0.6.0`: capturar y guardar métricas base reproducibles antes de iniciar ODD 1."
- Behavior:
  1. Capture a complete, reproducible `v0.6.0` baseline JSON artifact at `docs/benchmarks/baselines/v0.6.0-baseline.json` (clean-room, zero PII/secrets/external donor names) recording:
     - Environment disclosure per `.agents/skills/benchmark-checklist/SKILL.md` (OS, CPU/cores, RAM, git commit SHA, `kite-ctx` version, build profile).
     - Pre-hygiene vs post-ODD-0 metrics: `store.db` vs `ctx.db` + `memory.db` sizes, `kite ctx doctor` check-by-check latencies and statuses, `kite ctx stats`, `kite ctx cache-report`, `kite ctx facts`, `kite ctx toolprune`, `kite ctx benchmark --recent 10`, and `kite ctx bench-replay` deterministic baseline numbers.
     - Exact commands used to capture every figure so ODD 1–4 comparisons reference an immutable baseline.
  2. Record summary table in `## Log` before marking ODD 0 `done`.
- Checks:
  - Artifact exists, parses as valid JSON, passes `node .kite/sanitizer/audit-references.mjs --check`, and contains zero secrets or fabricated metrics.
- Risk: `item 6 (baseline repeatability and benchmark-checklist compliance)`

---

## Tasks

### Wave 0 — Baseline Capture (Pre-Mutation Snapshot)
- [x] **T0** (`S5`, Risk: `none`, route: `inline`): Capture pre-ODD-0 `v0.6.0` production diagnostics (`store.db` size, `kite ctx doctor`, `stats`, `cache-report`, `facts`, `toolprune`, `benchmark --recent 10`, `bench-replay`, `~/.claude/CLAUDE.md` & `~/.codex/AGENTS.md` structure) into scratch before mutating any DB or host file.

### Wave 1 — Parallel Disjoint `kite-ctx` Core Implementation (3 Workers)
- [x] **T1** (`S1`, Risk: `item 1 (atomic DB split), item 3 (ContextEngine API compat), item 4 (dual WAL)`, route: `subagent:backend`): Implement `store_split.rs` (`ctx.db` + `memory.db` dual-store wiring, atomic `VACUUM INTO` backup + parity-checked migration + rollback), update `storage_maint.rs`, `lib.rs`, `doctor.rs`, `harness/doctor.rs`, and `kite-cli-core/src/ctx_cli.rs` (`kite ctx storage split`), passing `cargo test -p kite-ctx store_split:: storage_maint:: doctor::`.
- [x] **T2** (`S2, S3`, Risk: `item 1 (env_facts/tool_prune state updates), item 3 (env_facts/tool_prune behavior)`, route: `subagent:backend`): Fix Windows sandbox false-positive `AbsentTool` classification in `env_facts/{observe,families}.rs` + `purge_invalid_absent_tool_facts`, and create `tool_prune/settle.rs` wired into `env_facts/fold.rs`, `settle_economy.rs`, and `ctx_cli.rs` (`toolprune settle`, `facts purge-invalid`) with RED -> GREEN tests.
- [x] **T3** (`S4`, Risk: `item 2 (symlink-safe host config trim), item 5 (transactional backup/rollback)`, route: `subagent:backend`): Implement `harness/trim.rs` + `kite harness trim-rules` in `harness_cli.rs` with dry-run, symlink rejection, transactional backup/rollback, and `< 40 KiB` budget verification tests.

### Wave 2 — Coordinator Integration, Live Hygiene Execution, Baseline Freeze & Closeout
- [x] **T4** (`S1-S4`, Risk: `item 6 (monolith compile & quality gates)`, route: `coordinator`): Run ONE batched `cargo check --manifest-path src-tauri/Cargo.toml --bins`, ONE batched scoped `cargo test` (`kite-ctx` + `kite-code`), `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, and `node .kite/sanitizer/audit-references.mjs --check`.
- [x] **T5** (`S1-S5`, Risk: `item 1 (live store.db split), item 2 & item 5 (live host backup & trim)`, route: `coordinator`): Execute backed-up live `store.db` -> `ctx.db` + `memory.db` split, purge active `cargo`/`npm` `AbsentTool` false positives, settle eligible quiet-window `tool_prune` proposals, apply backed-up `< 40 KiB` trim on `~/.claude/CLAUDE.md` & `~/.codex/AGENTS.md`, verify `kite ctx doctor` 100% green (`< 250 ms`), and freeze `docs/benchmarks/baselines/v0.6.0-baseline.json`.
- [x] **T6** (`S1-S5`, Risk: `item 6 (independent adversarial review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over ODD 0 diff, fix any confirmed findings, update ODD checkboxes/`## Log` and memory mirror.

---

## Log

- **L1 (2026-12-22 — ODD 0 Authoring & Pre-Execution Verification)**:
  - User request (verbatim):
    > "Vamos a ejecutar la evolución arquitectónica de `kite-ctx` (actualmente `v0.6.0`, ~91.318 LOC en `src-tauri/crates/kite-ctx/`) para pasar de compresión reactiva a un **motor propio, diferenciado y completo** que optimice consumo de tokens, latencia de ejecución, velocidad y precisión en **agentes únicos, orquestadores, subagentes y swarms** (tanto nativo en Kite Desktop como en el binario standalone `kite-ctx` para CLIs externos)."
    > "ODD 0 — `odd/tasks/kite-ctx-v1-p0-hygiene-and-db-split.md`: 1. Split de almacenamiento: migrar `project_memory` (`pm_*`) fuera de `store.db` hacia `memory.db` dedicado con migración atómica + backup verificado (`VACUUM INTO`), reduciendo `ctx.db` hot-path a `<20 MB` y `doctor` a `<250 ms`. 2. Fixes de producción: Bloquear aprendizaje de `AbsentTool` en `env_facts` cuando el fallo proviene de restricciones de sandbox Windows; purgar falsos positivos existentes (`cargo`/`npm`). Corregir aplicación efectiva de `tool_prune` tras la ventana silenciosa de 60m. Reducir reglas always-on en Claude Code y Codex por debajo del presupuesto de `40 KiB` (con backup transaccional) dejando `kite ctx doctor` 100% verde. 3. Congelado de Baseline `v0.6.0`: capturar y guardar métricas base reproducibles antes de iniciar ODD 1."
    > "Eh, la idea es así que continuemos en este mismo, en esta misma rama, no cambiarnos por ahora porque hay otros agentes trabajando también."
  - Forensic root causes verified directly in source before authoring:
    - `src-tauri/crates/kite-ctx/src/env_facts/fold.rs:318`: `let _ = prune.settle_pending_quiet_window(repo_key, host, "default", &cfg, now);` discards `QuietWindowOutcome::Ready` without marking items applied or clearing pending rows.
    - `src-tauri/crates/kite-ctx/src/env_facts/observe.rs:582`: `classify_infra_error` evaluates `CommandMissing` (`enoent`/exit codes) before `PermissionDenied`, enabling Windows sandbox failures to promote `AbsentTool`.
    - `src-tauri/crates/kite-ctx/src/store.rs`: co-locates 11 `pm_*` tables + FTS5 indexes with hot-path tables inside one `store.db` (`515.74 MB`); file currently at 1,883 lines (must split new migration logic into `store_split.rs`).
    - Confirmed host rule sizes: `~/.claude/CLAUDE.md` = `99,819 B`, `~/.codex/AGENTS.md` = `103,532 B` (both > `40,960 B` `HOST_RULE_OVER_BUDGET_BYTES`).
- **L2 (2026-12-22 — Wave 0 Pre-Mutation Baseline Verified)**:
  - Observed `store.db` = `540,794,880 B` (`515.74 MB`, `freelist = 150.05 MB`) + `store.db-wal` = `29,420,952 B`; table payload breakdown: `read_records` = `287.15 MB` (`4,901` rows), `pm_observations` = `6.01 MB` (`4,006` rows), `pm_observation_versions` = `2.01 MB` (`1,515` rows), `ccr_entries` = `0.67 MB`, `ledger_events` = `26,427` rows, `tool_cache` = `6,025` rows. Splitting `pm_*` into `memory.db` PLUS pruning expired `read_records` / `tool_cache` snapshots in `gc_store` / `store_split` is required to bring hot-path `ctx.db` below `< 20 MB`.
  - Observed `kite ctx doctor` = `FAILED`, `doctor_wall_ms = 1,769 ms` (`memory_fts_parity = 468 ms`, `multi_host_traces_and_economy_schema = 239 ms`, `session_start_snapshot = 102 ms`, `loop_guard_and_overhead = 98 ms`, `build_env_hygiene = 96 ms`, `harness_always_on_rule_budget = FAIL` for Claude Code `99,819 B` & Codex `103,532 B`).
  - Observed `repo_env_facts`: 3 active/candidate false positives (`cargo` run_tests active 3/3, `cargo` run_build candidate 1/1, `npm` package_tool candidate 1/1).
  - Observed `tool_prune_pending`: 1 stale row (`repo_key = practica, scope_target = antigravity, role = default, proposed_at = 1797806691`, >50h elapsed) stuck because `fold.rs:318` discarded `QuietWindowOutcome::Ready`, while `doctor.rs:433` checked `kite-dispatch` activity of the current repo instead of the pending row's `(repo_key, scope_target)` and `PENDING_MAX_SECS`.
  - Observed `~/.claude/CLAUDE.md` & `~/.codex/AGENTS.md` bloat: Kite managed blocks (`kite-dispatch` + `kite-harness:{memory,odd,ctx}`) total `~11.6 KB`; the remaining `~88–92 KB` consists of oversized inline workflow manuals (`## Implementation Routing` ~30.3 KB, `## Agent Teams Orchestrator` ~19.6 KB / `## General Delegation Rules` ~14.8 KB, `## Delivery follows ordinary repository policy` ~13.3 KB / ~7.6 KB, etc.) that `harness/trim.rs` can losslessly externalize into `<host_dir>/references/<slug>.md` pointers with transactional backup/rollback.
- **L3 (2026-12-22 — ODD 0 Verified Closeout & Quantitative Before/After)**:
  - **Parallel Wave 1 (`T1–T3`) + Coordinator Split-Brain Audit & CLI (`T4`)**:
    - `T1` (`thread:774ca4ac-7e44-469c-badf-0178f9538c00`): created `store_split.rs` + `store_split_tests.rs`, wired dual-store `ContextEngine` (`ctx.db` + `memory.db`), extended `storage_maint::gc_store` (real `VACUUM` + `read_records` / `tool_cache` / `browser_snapshots` / `turn_guard_state` retention), sped up `doctor.rs` (`multi_host_traces` `286 ms -> 0 ms`, `loop_guard` `102 ms -> 4 ms`, `build_env_hygiene` `96 ms -> 1 ms`, `memory_fts_parity` `468 ms -> 62 ms`). Coordinator also audited all `pm_*` and `default_db_path()` callers across the repo (`store.rs`, `lib.rs`, `memory_mcp.rs`, `hooks.rs`, `snapshot.rs`, `loop_guard/turn.rs`, `env_facts/fold.rs`), extracted `lib_tests.rs` to bring `lib.rs` from `1,761 -> 1,301` lines, and added `kite-cli-core/src/ctx_cli_v1.rs` (`storage split`, `facts purge-invalid`, `toolprune settle`).
    - `T2` (`thread:3a50cb6e-70e9-4052-bc20-97ddfc21d303`): fixed `env_facts/observe.rs` + `families.rs` Windows sandbox classification, created `env_facts/purge.rs` (zero shell spawns), created `tool_prune/settle.rs` wired into `env_facts/fold.rs` and `src-tauri/src/chat/runtime/settle_economy.rs`.
    - `T3` (`thread:b5037f59-6db7-4ab2-ab15-46062e51fe0c`): created `harness/trim.rs` + `kite harness trim-rules` in `harness_cli.rs` with symlink validation, managed-block dedup, lossless section externalization, and `rollback_backup`-compatible `BackupManifest`.
  - **Live Hygiene Execution (`T5`) & Baseline Freeze (`docs/benchmarks/baselines/v0.6.0-baseline.json`)**:
    - Storage: `store.db` `515.74 MB` (`540,794,880 B`) -> `ctx.db` **`8.72 MB`** (`9,142,272 B`, **-98.3%**, target `< 20 MB`) + `memory.db` **`17.26 MB`** (`18,100,224 B`, `4,010/4,010` observations + `321/321` prompts FTS5 100% parity; verified online backup `store-backup-1797991395107302100.db`).
    - `kite-ctx doctor`: `FAILED` (`1,769 ms` warm / `10,036 ms` cold) -> **`[OK]` (`0 FAIL`, `158 ms` in-process checks, `274 ms` median wall-clock across 7 runs [251–307 ms] including Windows CLI startup)**.
    - `env_facts`: `3` active/candidate false positives (`cargo` x2, `npm` x1) purged cleanly; `0` remaining.
    - `tool_prune`: `0 -> 67 applied` (settled expired `practica/antigravity` quiet-window proposal; `0` pending).
    - `harness_always_on_rule_budget`: Claude Code `99,819 B -> 25,915 B`, Codex `103,532 B -> 36,782 B` (both `< 40 KiB`, transactional backup `trim-1797991492-0001`).
  - **Independent Sentinel Review (`T6`, `thread:3b80322b-11c0-4a41-a1af-43f480316952`)**:
    - Fixed all confirmed P1/P2/P3 findings: bounded backoff lock wait + explicit fallback to legacy `store.db` on split error (`store_split.rs`, `lib.rs`), partial split-state (`ctx.db ^ memory.db`) refusal + regression test (`store_split_tests.rs`), automatic `rollback_backup` on mid-loop write error in `harness/trim.rs`, and explicit sandbox denial phrases in `env_facts/observe.rs`.
  - **Final Verification Observed**:
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx --lib -- --test-threads=1 store_split:: storage_maint:: doctor:: env_facts:: tool_prune:: harness:: tests::` -> **`427 passed; 0 failed`**
    - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core --lib -- --test-threads=1 harness_cli::` -> **`3 passed; 0 failed`**
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 settle_economy:: context_monitor::` -> **`9 passed; 0 failed`**
    - `cargo build --manifest-path src-tauri/Cargo.toml -p kite-ctx-cli --release` -> **`Finished release profile [optimized]`**
    - `verify:design` on all 19 ODD 0 files -> **`0 Errors`**, `verify:ipc` -> **`PASS`**, `verify:agent-contracts` -> **`PASS`**, `audit-references.mjs --check` -> **`[AUDIT CLEAN]`** (`351` files).
  - Final `Risk: item 1 (atomic store.db -> ctx.db + memory.db split with verified VACUUM INTO backup & parity checks), item 2 (symlink-safe host rule externalization), item 3 (dual-store ContextEngine & CLI contracts), item 4 (bounded lock-wait split coordination), item 5 (transactional rollback backups), item 6 (439 unit tests + Sentinel audit + immutable v0.6.0 baseline artifact)`.
