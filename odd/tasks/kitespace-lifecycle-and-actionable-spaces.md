# KiteSpace Full Lifecycle, Warm Pool Recycling & Actionable Spaces Mod

- **Slug**: `kitespace-lifecycle-and-actionable-spaces`
- **Status**: `done`
- **Module**: `C:\Users\PC\Desktop\Proyectos\kite-space\crates\kite-space-core\src\transaction.rs`, `src-tauri/src/workspace_backend/`, `src-tauri/src/chat/swarm/`, `src-tauri/src/chat/subagents/`, `src-tauri/src/chat_commands/threads_cmd.rs`, `src-tauri/src/agent_campaigns/`, `src-tauri/src/routines/`, `src-tauri/src/dispatch/`, `src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_reconcile.rs`, `src/lib/ipc/workspaceBackend.ts`, `src/lib/mods/`, `src/components/mods/`, `src/components/app/useModHostDataPublisher.ts`, `vite.config.ts`
- **Scope Tier**: Tier 3 (Lifecycle closure across Rust workspace backend/swarm/subagents/campaigns/routines, new per-Space Tauri IPC, solo isolated Space chats, consolidated actionable `kitespace-spaces` mod replacing 3 passive mini-mods, and A/B benchmark proof)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: Applies — updates `kite_swarm` MCP schema (`merge` default `cleanup: true`, optional `sync` action), `dispatch/cli/docs.rs`, worker/coordinator prompts (`chat/swarm/state.rs`), and `workspace-hygiene` bundled skill (`src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_reconcile.rs` -> `AGENT_CONTRACT_VERSION = 23`, frontend catalog parity in `src/components/views/agents/agentTemplatesCatalog.ts`). Must pass `npm run verify:agent-contracts`.
- **Risk**: `item 1 (persisted campaign/routine tx metadata & safe slot recycling without losing dirty edits), item 2 (path validation in per-Space diff/land/abort IPC), item 3 (new Tauri IPC commands, kite_swarm merge cleanup default, legacyMods migration for 3 passive mods), item 4 (concurrent warm-pool leasing/recycling and auto-sync ordering), item 6 (multi-view Desktop CDP visual verification and controlled A/B benchmark)`
- **Test runner**:
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 workspace_backend:: chat::swarm:: chat::subagents:: agent_templates:: agent_reconcile`
  - `npx vitest run src/lib/mods/ src/components/mods/ src/components/views/settings/WorkspaceBackendSection.test.tsx src/components/views/subagents/SwarmPeerRadarPanel.test.tsx`
  - `npx tsc --noEmit`
  - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`
  - `node .kite/sanitizer/audit-references.mjs --check`
- **Protected Zones**: Does NOT alter the full-height 3-column shell chrome, `WindowCaptionOverlay`, or `StatusBar` structural layout.
- **Non-Goals**:
  - Does NOT add any reverse dependency from standalone `kite-space-core` onto `kite-code`, `kite-ctx`, or Tauri.
  - Does NOT install the standalone `kite-space` CLI binary into system `PATH` or add new top-level Sidebar header buttons (per aligned Option 1).
  - Does NOT silently discard dirty unmerged work on `kill` or `stop`.

---

## Specs

### S1 — Safe Warm-Pool Recycling & Swarm/Subagent Lifecycle Closure
- Verbatim:
  > "Mira, quiero comenzar a utilizar todo el sistema de espacios que hemos hecho en los últimos días. Para eso, quiero que me ayudes. Quiero quiero comenzar a probarlo. para evidenciar si es que hay una mejoría, si es que nos quedamos como estábamos antes y demás. Porque hasta el momento se siente exactamente igual que antes, que git."
  > "si la idea seria llegar a corregir completamente"
  > "opcion 1" *(Safe automatic recycling: `merge` defaults to `cleanup: true`, `kill`/`stop` recycles clean or already-landed slots while preserving dirty unmerged edits for explicit Land/Discard in the Spaces mod, auto-prune stale txs safely, and warm-pool target of 2 ready slots.)*
- Behavior:
  - Fix root-cause landing blocker in `C:\Users\PC\Desktop\Proyectos\kite-space\crates\kite-space-core\src\transaction.rs::capture_transaction_tree`: avoid failing `git add -A` when `node_modules`/`.venv`/`.kite-space-ro-deps` are matched by `.gitignore` (and ensure `vite.config.ts` Vitest excludes `.git/**` so slots are never picked up as duplicate test files).
  - `kite_swarm action="merge"` defaults `cleanup` to `true` (explicit `cleanup: false` still keeps the slot; on conflict, slot is ALWAYS preserved intact).
  - `kite_swarm action="kill"`, `kite_subagent_stop`, and clean subagent termination immediately recycle clean or already-landed KiteSpace slots back into `warm-pool`. If a slot has unmerged dirty files, it is NEVER deleted silently — it stays preserved and surfaced as actionable (`dirty` / `needs-action`) in the Spaces mod for 1-click **Land** or **Discard & Recycle**.
  - Expose `pool_warm(count)` on `WorkspaceBackend` / `KiteSpaceWorkspaceBackend` (default warm target = 2 slots) and run safe startup/idle stale transaction pruning without touching dirty unmerged slots.
- Checks:
  - `cargo test --manifest-path C:\Users\PC\Desktop\Proyectos\kite-space\Cargo.toml` passes including a regression test landing a slot in a repo whose `.gitignore` ignores `node_modules` with a junction/dir present.
  - Rust unit/integration tests in `kite-code` verifying: (a) `merge` without `cleanup` recycles clean KiteSpace slots to `warm` (`warm >= 1`, `leased == 0`) while preserving slots on conflict; (b) `kill` / `stop` recycles clean slots to `warm` and preserves dirty unmerged slots intact; (c) subsequent `provision` gets `reused_existing == true`.

### S2 — Automatic `sync_peer`, Live Peer Awareness & Agent Prompt Wiring
- Verbatim:
  > "si la idea seria llegar a corregir completamente"
  > "opcion 1"
- Behavior:
  - Call `KiteSpaceWorkspaceBackend::sync_peer` automatically when a KiteSpace-backed swarm worker or subagent posts to the board or finishes a turn, refreshing `touched_files_json`, `public_deltas_json`, and `heartbeat_at` in SQLite.
  - Refresh Level 0 Peer Radar on swarm worker wakeups (`build_worker_wakeup_prompt`) and inject Level 0 Peer Radar into parallel `kite_subagent_run(workspace="share"|"branch")` prompts when sibling live transactions exist (always in the post-breakpoint prompt tail to preserve KV-prefix byte identity).
  - Teach workers and coordinators the KiteSpace peer protocol (`radar`, `claim`, `check_overlap`, `inspect_peer`, default-recycling `merge`) in `chat/swarm/state.rs`, `dispatch/cli/docs.rs`, and `workspace-hygiene` skill (bumping `AGENT_CONTRACT_VERSION` to `23` with catalog parity).
- Checks:
  - Rust tests verifying `touched_files_json` and `public_deltas_json` populate automatically after worker settle/post, wakeup prompts include post-breakpoint radar when peers exist, and `npm run verify:agent-contracts` passes.

### S3 — Campaign & Routine `tx_id` / `WorkspaceBackend` Closure
- Verbatim:
  > "si la idea seria llegar a corregir completamente"
- Behavior:
  - Persist `workspace_tx_id`, `workspace_backend`, and `workspace_env` in `agent_campaigns` (`CampaignSlice` / `runner.rs` / `mod.rs`) and `routines` (`WorktreeRunContext` / `execution.rs` / `outcome.rs`).
  - Route Campaign accept/reject and Routine completion/failure cleanup through `WorkspaceBackend` (`land_into_integration` / `release_clean`) when `workspace_backend == kite_space`, eliminating orphaned `state.db` transactions and returning clean slots to `warm-pool`.
- Checks:
  - Rust regression tests for Campaign slice reject/accept and Routine cleanup under `KiteSpaceWorkspaceBackend` proving zero orphaned `active` transactions and warm-slot recycling.

### S4 — Actionable Per-Space Tauri IPC & Day-to-Day Solo Isolated Spaces
- Verbatim:
  > "Y bueno, la idea también sería revisar un poco el comportamiento que tienen en el día a día. Lo que sería el sistema. Además, aquí hay puntos de mejora para usabilidad donde no sea el swarm el objetivo"
  > "si vamos con lo recomendado"
- Behavior:
  - Add actionable Tauri IPC commands in `src-tauri/src/workspace_backend/ipc.rs` (registered in `main.rs` and typed in `src/lib/ipc/workspaceBackend.ts`):
    - `list_workspace_spaces`: returns backend status, probe, `poolStatus`, and full enriched list of active/orphaned Spaces (`txId`, `slotId`, `agentId`, `intent`, `role`, `state`, `workspacePath`, `linkedThreadId`, `dirtyCount`, `topPaths`, `publicDeltas`, `claims`, `overlapSeverity`, `symbolConflicts`, `needsAction`).
    - `begin_workspace_space`: leases a warm (or new) KiteSpace slot with user intent and optionally creates a bound solo Chat thread (`create_general_chat` / `create_agent_chat` accepting `worktreePath`, `workspaceTxId`, `workspaceBackend`, `workspaceEnv`) or returns the Space path for a bound Terminal.
    - `land_workspace_space`: executes transactional `apply-working-tree` or `ref-commit` landing with conflict reporting, `git_passive_pool::mark_worktree_mutated`, and clean warm-pool recycling.
    - `abort_workspace_space`: aborts/recycles a Space (`discardDirty` explicit boolean), returning the slot cleanly to `warm-pool`.
    - `warm_workspace_slots`: calls `engine.pool_warm(count)` to pre-warm slots (clamped safely `1..=4`).
    - `inspect_workspace_space_diff`: returns bounded diff/summary for a Space via `engine.inspect`.
  - Fix `src/components/app/useModHostDataPublisher.ts` (`git` slice) so the active workspace path/worktrees are populated instead of hardcoded `worktrees: []`.
- Checks:
  - Rust IPC tests covering `begin_workspace_space` -> edit -> `inspect_workspace_space_diff` -> `land_workspace_space` (clean recycle + conflict preservation) -> `abort_workspace_space` -> `warm_workspace_slots`, plus `npm run verify:ipc`.

### S5 — Consolidated Actionable "Spaces" Mod (`kitespace-spaces`)
- Verbatim:
  > "en la parte de los mods que se crearon a partir de este como espacio, la verdad es que no me gustaron. Ni tanto en diseño, ni en funcionalidad, ya que no ofrecen nada. Son reactivos, es decir, eh, simplemente muestran, no hacen nada realmente. Entonces, me gustaría mejorarlos junto con las otras cosas que se proponen."
  > "si vamos con lo recomendado"
- Behavior:
  - Replace the 3 passive mini-mods (`kitespace-slots`, `peer-radar-mini`, `kitespace-bridge`) with ONE unified, actionable mod `kitespace-spaces` (**Spaces**), migrating legacy IDs cleanly in `src/lib/mods/legacyMods.ts`, `modRegistry.ts`, `registerBuiltInModRenderers.ts`, `TitleBarModPills.tsx`, `galleryModCuratedSummaries.tsx`, and i18n messages.
  - Provide a focused, functional control-center UI across `status-bar`, `titlebar.pill`, `right-dock`, and `sidebar`:
    - **1-click `+ New Space`**: spin up a solo isolated Space from the warm pool and open a bound **Chat** or **Terminal** immediately (optional intent input).
    - **Compact Pool Bar**: `warm / leased / dirty` pills + 1-click **Warm (+2)**, **Prune**, and **KiteSpace / Native Git** backend toggle.
    - **Actionable Space List**: every active or unmerged Space (solo, subagent, swarm, routine) shows intent, dirty file count, and direct actions: **Open Chat / Terminal**, **Diff** (inline expandable bounded diff drawer), **Land**, and **Discard & Recycle** (with inline confirmation when dirty).
    - **Contextual Peer Conflict Banner**: shown inline ONLY when `>= 2` active spaces have path, contract, or semantic symbol overlaps (zero idle radar clutter when working solo).
- Checks:
  - Vitest tests for `KiteSpaceSpacesMod.tsx`, `legacyMods.test.ts`, `modRegistry.test.ts`, `TitleBarModPills.test.tsx`; Desktop CDP visual verification across `1366x840` and `960x680` with `0` console errors and `0` horizontal overflow.

### S6 — Controlled A/B Evidence Benchmark (Native Git vs KiteSpace)
- Verbatim:
  > "Quiero quiero comenzar a probarlo. para evidenciar si es que hay una mejoría, si es que nos quedamos como estábamos antes y demás."
- Behavior:
  - Prune/recycle the 5 legacy stuck slots in `.git/kite-space/state.db` cleanly.
  - Run a deterministic local A/B proof (on temporary realistic Git repos + current Windows NTFS machine) comparing **Native Git** vs **KiteSpace** across:
    1. Cold worktree spawn vs Warm-pool slot reuse latency (p50/mean ms across repeated runs).
    2. Cross-file exported signature conflict detection (`pub sig changed` -> `symbolConflicts` caught before compile/merge vs undetected in Native Git).
    3. Transactional landing into dirty main checkout + automatic warm-slot recycling.
  - Report raw observed timings, counts, and honest tradeoffs in `## Log`.
- Checks:
  - Runnable Rust/Node benchmark output observed directly in terminal and logged verbatim in `## Log`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1, item 3, item 4, item 6`, route: `subagent:backend`): Fix `kite-space-core` `capture_transaction_tree` `.gitignore` `node_modules` landing bug (+ Vitest `.git/**` exclude guard), and close swarm & subagent warm-pool recycling lifecycle (`merge` default `cleanup: true`, safe `kill`/`stop` recycle preserving dirty unmerged work, `pool_warm` trait method, safe stale prune helper) with `kite-space` + `kite-code` Rust regression tests.
- [x] **T2** (`S2`, Risk: `item 3, item 6`, route: `subagent:backend`): Wire automatic `sync_peer` on worker settle/post, wakeup & parallel-subagent post-breakpoint Level 0 radar injection, update worker/coordinator prompts + `dispatch/cli/docs.rs` + `workspace-hygiene` skill & `AGENT_CONTRACT_VERSION = 23` + frontend catalog parity; verify `npm run verify:agent-contracts` and Rust tests.
- [x] **T3** (`S3`, Risk: `item 1, item 3, item 4`, route: `subagent:backend`): Persist `workspace_tx_id`/`workspace_backend`/`workspace_env` in Campaigns (`agent_campaigns/`) and Routines (`routines/`) and route landing & cleanup through `WorkspaceBackend` with Rust tests.
- [x] **T4** (`S4`, Risk: `item 2, item 3, item 6`, route: `subagent:backend`): Implement per-Space actionable IPC (`list_workspace_spaces`, `begin_workspace_space`, `land_workspace_space`, `abort_workspace_space`, `warm_workspace_slots`, `inspect_workspace_space_diff`), bind solo `create_general_chat`/`create_agent_chat` to Space slots, fix `useModHostDataPublisher.ts` active repo/worktrees slice, and add typed frontend IPC + Rust/Vitest tests.
- [x] **T5** (`S5`, Risk: `item 3, item 6`, route: `subagent:frontend`): Build unified actionable `KiteSpaceSpacesMod.tsx` (`kitespace-spaces`) and migrate the 3 passive mini-mods (`kitespace-slots`, `peer-radar-mini`, `kitespace-bridge`) via `legacyMods.ts`, `modRegistry.ts`, `TitleBarModPills.tsx`, `registerBuiltInModRenderers.ts`, gallery previews, and i18n, with Vitest coverage.
- [x] **T6** (`S6`, Risk: `item 6`, route: `inline`): Run full Tier 3 verification gate (`tsc`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, Rust + Vitest suites, Desktop CDP visual inspection of `kitespace-spaces` at `1366x840` and `960x680`, `audit-references.mjs`), clean up the 5 legacy stuck slots in `.git/kite-space/state.db`, execute the controlled A/B benchmark (Native Git vs KiteSpace), and record observed evidence in `## Log`.

---

## Log

- **L1 (2026-12-24)**:
  > "Mira, quiero comenzar a utilizar todo el sistema de espacios que hemos hecho en los últimos días. Para eso, quiero que me ayudes. Quiero quiero comenzar a probarlo. para evidenciar si es que hay una mejoría, si es que nos quedamos como estábamos antes y demás. Porque hasta el momento se siente exactamente igual que antes, que git."
  - Audited `.git/kite-space/state.db` and codebase: found 5/5 slots stuck in `leased`/`active` (`warmSlots: 0`, 0 `land`/`abort`/`sync` events), `sync_peer` having 0 production callers, `merge` defaulting to `cleanup: false`, `kill` swallowing `DirtyTarget`, Campaigns/Routines discarding `tx_id`, prompts omitting Peer Awareness actions, `useModHostDataPublisher.ts` publishing `worktrees: []`, and 3 passive redundant mini-mods.
- **L2 (2026-12-24)**:
  > "si la idea seria llegar a corregir completamente Okey, es correcto, en la parte de los mods que se crearon a partir de este como espacio, la verdad es que no me gustaron. Ni tanto en diseño, ni en funcionalidad, ya que no ofrecen nada. Son reactivos, es decir, eh, simplemente muestran, no hacen nada realmente. Entonces, me gustaría mejorarlos junto con las otras cosas que se proponen. Y bueno, la idea también sería revisar un poco el comportamiento que tienen en el día a día. Lo que sería el sistema. Además, aquí hay puntos de mejora para usabilidad donde no sea el swarm el objetivo"
  > "si vamos con lo recomendado"
  > "opcion 1"
  - Locked Option 1 on both product forks (unified actionable `kitespace-spaces` mod replacing 3 passive mini-mods + 1-click solo isolated Space chats/terminals; safe automatic warm-pool recycling with dirty-edit protection, auto-`sync_peer`, and target 2 warm slots), confirmed an active root-cause landing bug in `kite-space-core/src/transaction.rs:674-693` (`git add -A -- . :(exclude)node_modules` failing on repos that `.gitignore` `node_modules`, linked to memory `#4075`), and drafted vertical slices `T1–T6`.
- **L3 (2026-12-24 — Verification, Legacy Cleanup & A/B Benchmark Evidence)**:
  - **Legacy `.git/kite-space/state.db` Cleanup**: Aborted and recycled all 5 legacy stuck slots (`tx-0eef3c5dc9ba`, `tx-ffe06115b69e`, `tx-7817f15f7775`, `tx-c926232b0b1e`, `tx-56a1f533bced`) using release `kite-space.exe`. Post-cleanup `pool status`: `warm: 5, leased: 0, dirty: 0, broken: 0`; `radar`: `(no active sibling transactions)`.
  - **Controlled A/B Benchmark (`benchmark-checklist` Checks 1–7, Windows NTFS, 16 vCPU, 300-file TS repo, 7 strictly alternating A/B trials, release `kite-space.exe` vs `git worktree`, `errors: 0`)**:
    - *Baseline discovery (before warm fast-path)*: `kite-space begin` (7/7 warm hits) measured median **757.06 ms** (`653.35–1001.78 ms`) vs Native Git **392.47 ms** (`351.29–586.64 ms`) — **0.52× slower**; full-cycle **2,675.57 ms** vs **2,359.35 ms** (**0.88× slower**). Profiling revealed the exact limiter: 7 redundant `git.exe` subprocess spawns per warm-hit `begin` (~105 ms each on Windows NTFS) plus 5 redundant `git.exe` spawns in `capture_transaction_tree` and `release_slot`.
    - *After zero-git-spawn warm-pool fast path (`kite-space-core/src/{exec,lib,physical,transaction}.rs`)*:
      - **Spawn latency**: Native Git median **346.90 ms** (`324.20–403.35 ms`) → KiteSpace warm-pool median **54.55 ms** (`42.97–74.38 ms`, `7/7` warm hits) — **6.36× faster (`-84.3%`)**, non-overlapping ranges.
      - **Full-cycle latency** (`spawn + edit + land/apply + recycle/remove`): Native Git median **2,109.96 ms** (`1,447.48–2,204.28 ms`) → KiteSpace median **1,291.08 ms** (`1,226.95–1,369.32 ms`) — **1.63× faster (`-38.8%`)**, non-overlapping ranges.
      - **Dirty-main parallel `ref-commit` proof**: 2 parallel spaces landed onto `refs/heads/kite-space/integration` with uncommitted dirty edits on main checkout (`elapsedMs: 5,091.93`, `landedBoth: true`, `recycledBoth: true`, `mainCheckoutUntouched: true`, `refHasBoth: true`, `poolAfter: { warm: 2, leased: 0, dirty: 0 }`, `errors: 0`).
      - **Cross-file semantic signature conflict detection**: verified in `kite-code` tests (`peer_radar_ipc_surfaces_semantic_signature_deltas_and_conflicts` and `sync_peer_populates_public_deltas_and_check_overlap_flags_semantic_conflict`).
      - **Active limiters**: Spawn bounded by Windows CLI startup + SQLite WAL lease (~55 ms; in-process `kite-code` avoids CLI spawn); full-cycle bounded by ~10 remaining `git.exe` spawns during `land` + slot reset/clean on NTFS.
  - **Desktop CDP Visual & Sabotage Verification (`KITESPACE-SPACES-01`)**:
    - `npm run verify:desktop:e2e -- --spec kitespace-spaces`: **PASS 1/1** (`37,717 ms`, `consoleErrors=0, pageErrors=0`), proving legacy migration (`kitespace-slots` → `kitespace-spaces`), `Warm +2`, `+ Chat` warm lease, live `workspacePath` edit, inline unified `Diff` drawer, guarded dirty `Discard` confirmation, and real `Land` onto sandbox checkout + slot recycle.
    - Inspected PNGs (`test-results/e2e/2026-12-24T23-29-56-748Z/KITESPACE-SPACES-01/01-spaces-popover-1366x840.png`, `2026-12-24T23-33-40-744Z/KITESPACE-SPACES-01/{02-spaces-active-diff-1366x840,03-spaces-popover-960x680}.png`): clean contrast, zero clipping, zero horizontal overflow, zero emojis.
    - `npm run verify:desktop:e2e -- --spec kitespace-spaces --sabotage=overlay`: **PASS 1/1 (`[SABOTAGE CAUGHT]` in `22,045 ms`, hit-test occluded on StatusBar)**. Registered in `docs/qa/catalog.md`.
  - **Unit & Static Gates**:
    - `cargo test --manifest-path C:\Users\PC\Desktop\Proyectos\kite-space\Cargo.toml`: **12/12 PASS** (including `.gitignore` `node_modules` landing, safe stale dirty-slot preservation, and fast-path warm reuse).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 workspace_backend::`: **13/13 PASS** (plus prior full targeted 46/46 run across `dispatch::cli::parse_cmd::tests::swarm`, `dispatch::mcp::tests::kite_swarm`, `agent_campaigns::tests::kitespace_campaign_slice`, `routines::outcome::kitespace_routine_cleanup_tests`, `agent_templates::`, `agent_reconcile::`).
    - Vitest (`KiteSpaceSpacesMod.test.tsx`, `legacyMods.test.ts`, `modRegistry.test.ts`, `TitleBarModPills.test.tsx`, `ModPreviewMini.test.tsx`, `useModHostDataPublisher.test.ts`, `WorkspaceBackendSection.test.tsx`, `SwarmPeerRadarPanel.test.tsx`): **41/41 PASS**.
    - `npx tsc --noEmit`: **0 errors** | `npm run verify:ipc`: **PASS** | `npm run verify:design`: **0 errors, 0 warnings** | `npm run verify:agent-contracts`: **PASS (28 templates, 18 skills)** | `node .kite/sanitizer/audit-references.mjs --check`: **AUDIT CLEAN**.
