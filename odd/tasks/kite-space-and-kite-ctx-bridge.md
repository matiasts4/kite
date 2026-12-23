# KiteSpace <-> `kite-ctx` v1.0 Integration Bridge

- **Slug**: `kite-space-and-kite-ctx-bridge`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/{hermetic.rs,graph_pool.rs,capsule.rs,epistemic.rs,swarm_kv.rs,tools/run_checks.rs}`, `src-tauri/crates/kite-graph/src/resolver.rs`, `src-tauri/src/workspace_backend/{mod.rs,kite_space.rs,native_git.rs,semantic_bridge.rs,ipc.rs}`, `src-tauri/src/chat/swarm/merge_and_peer.rs`, `src-tauri/src/plugin_runtime/commands.rs`, `src/lib/ipc/pluginRuntime.ts`, `src/components/views/subagents/SwarmPeerRadarPanel.tsx`
- **Scope Tier**: Tier 3 (Cross-crate soundness fixes and Layer-2 semantic enrichment connecting `kite-space` isolated workspace slots with `kite-ctx` v1.0 `kite-graph`, `EpistemicStore`, `HermeticCheckCache`, `Singleflight`, and `SwarmPrefixCompiler`)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — internal soundness fixes, GraphPool overlay storage, prompt-tail ordering invariant, and backend semantic enrichment without adding/renaming MCP tools, policies, or bundled skills.`
- **Risk**: `item 1 (shared epistemic_seen logical repo_key + hermetic_v1 closure hash keys), item 3 (GraphPool/HermeticCheckCache internal contracts and KiteSpaceWorkspaceBackend publicDeltas/symbolConflicts enrichment), item 4 (cross-slot lock granularity and GraphPool overlay concurrency), item 6 (multi-slot differential soundness tests and KV-prefix byte-identity proofs)`
- **Test runner**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-graph -- --test-threads=1`
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 hermetic:: graph_pool:: capsule:: epistemic:: singleflight:: swarm_kv::`
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 workspace_backend::`
  - `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Dependencies & Preconditions

- **Prerequisite**: Wait for active `kite-ctx` v1.0 phases `odd/tasks/kite-ctx-v1-p2-speculative-and-hermetic-exec.md` and `odd/tasks/kite-ctx-v1-p3-kv-plane-and-wire-proxy.md` to reach `done` (and commit cleanly) before modifying `src-tauri/crates/kite-ctx/` or `src-tauri/crates/kite-graph/`.
- **Companion ODDs**:
  - `odd/tasks/kite-space-workspace-backend.md`
  - `C:\Users\PC\Desktop\Proyectos\kite-space\odd\tasks\kite-space-v1-standard.md`

## Non-Goals

- Does NOT introduce any reverse dependency from `kite-space-core` onto `kite-ctx`, `kite-graph`, or `kite-code` (`kite-space-core` remains 100% standalone and open-standard).
- Does NOT modify protected Desktop UI shell chrome zones.

---

## Specs

### S1 — Hermetic Closure Soundness for Isolated Slots & Worktrees (`hermetic.rs`)
- Verbatim:
  > "Bueno, también estuvimos trabajando en, eh, mejoras para kitectx Para que estas mejoras se vean involucradas con algunas cosas que podríamos hacer. Eh, con lo que estuvimos desarrollando recientemente, así que bueno, quiero que averigües qué cosas deberíamos llegar a modificar de esta, eh, este compresor de contexto completamente. Porque bueno, es bastante grande el ODD que estamos haciendo. Tal vez incluso se requiera esperar a que termine para llegar a hacer estas modificaciones."
- Problem verified (`src-tauri/crates/kite-ctx/src/hermetic.rs:219-265`):
  - `compute_hermetic_closure` resolves `ws_root = canonical_git_workspace_root(cwd)` (the main repo root via `--git-common-dir`) and hashes closure file bytes via `&ws_root.join(rel)`. When a parallel worker modifies files inside an isolated `kite-space` slot (or classic git worktree) at `cwd`, hashing `ws_root` ignores slot edits and yields a false-positive hermetic cache hit.
- Behavior:
  - Separate `cache_scope_root` (`canonical_git_workspace_root(cwd)`, used as the shared cache namespace so identical unedited closures still share hits across slots) from `eval_root` (`git rev-parse --show-toplevel` for `cwd`, used to read real file bytes and local dependency closures).
- Checks:
  - Regression test creating a main repo + isolated `kite-space` slot/worktree, editing a file inside the slot only, and proving `compute_hermetic_closure` produces a distinct fingerprint from the untouched main repo (zero false-positive cache hits), while untouched packages across slots still produce identical fingerprints and share hits.

### S2 — Canonical Logical `repo_key` in `EpistemicStore` & Base+Overlay `GraphPool` (`capsule.rs`, `graph_pool.rs`, `kite-graph/src/resolver.rs`)
- Problem verified (`graph_pool.rs:17-118`, `capsule.rs:146,289`, `kite-graph/src/resolver.rs:12`):
  - `GraphPool` (`DEFAULT_GRAPH_POOL_CAP = 4`) keys graphs and `.kgraph` snapshots by physical `cwd.canonicalize()`, causing LRU thrashing, duplicate `.kgraph` files (~17 MB each), and redundant OS watchers across 4-6 parallel swarm slots.
  - `capsule.rs` stores `repo_key = repo_key_for(&canonical)` (physical slot path), breaking parent-to-child and sibling-to-sibling `EpistemicStore` inheritance (`[Seen, unchanged]` never matches across slots).
- Behavior:
  - Derive logical `repo_key` from `canonical_git_workspace_root(&canonical)` in `capsule.rs` / `epistemic.rs` (symbol `body_blake3` already differentiates locally edited symbols safely).
  - Evolve `GraphPool` to hold one warm Base `CodeGraph` per canonical common repo plus lightweight per-slot overlays for the small set of dirty/modified files in each slot.
  - Add `.kite-space` to `SKIP_DIRS` in `src-tauri/crates/kite-graph/src/resolver.rs`.
- Checks:
  - Multi-slot test proving parent session on main repo + 5 parallel slots share 1 Base `CodeGraph` (zero LRU eviction thrash) AND inherit `[Seen, unchanged]` stubs for untouched symbols while emitting symbol diffs for slot-edited symbols.

### S3 — Tool-Scoped Heavy Check Locking & Cross-Slot Singleflight (`tools/run_checks.rs`, `singleflight.rs`)
- Problem verified (`tools/run_checks.rs:547-569`):
  - `acquire_workspace_heavy_check_lock` locks by `canonical_git_workspace_root(cwd)` for all heavy tools. While required for `cargo`/`rustc` (shared `CARGO_TARGET_DIR`), it unnecessarily serializes isolated `vitest`, `tsc`, `pytest`, and `go test` executions across disjoint slots.
- Behavior:
  - Keep common-repo lock for `cargo`/`rustc`, and scope locks to `eval_root` (`--show-toplevel`) for isolated runners (`vitest`, `tsc`, `pytest`, `go test`) and `shadow_verify`.
  - Ensure `Singleflight` check keys combine `cache_scope_root` + slot-evaluated `closure_blake3`, coalescing identical unedited checks across slots while running modified slots independently.
- Checks:
  - Concurrency test verifying two isolated slots run `vitest`/`tsc` concurrently without lock contention while two `cargo` invocations still serialize cleanly.

### S4 — Swarm KV-Prefix Coalescing Invariant for Ambient Radar (`swarm_kv.rs`, `chat/swarm/workers.rs`)
- Behavior:
  - Enforce that dynamic `kite-space` Level 0 Ambient Peer Radar blocks (`tx_id`, sequence numbers, active claims) are ALWAYS injected strictly **after** the provider cache breakpoint (in the per-worker trailing tail of `SwarmPrefixCompiler`), never inside the shared pre-breakpoint prefix.
- Checks:
  - Byte-identity test verifying workers 1..6 with distinct `kite-space` radar blocks keep 100% identical pre-breakpoint prefix bytes (`>= 80-95%` Turn-1 KV hit preserved).

### S5 — Layer-2 Semantic Peer Awareness via `kite-graph` (`workspace_backend/kite_space.rs`)
- Behavior:
  - In `KiteSpaceWorkspaceBackend::sync_peer` and `check_overlap`, use `kite-graph` (`parse_source`, `sig_blake3`, `is_exported`, `impact`) to automatically compute exported signature `publicDeltas` (Level 0) and cross-file semantic `symbolConflicts` (Level 2) when Peer A changes an exported signature called by Peer B in a different file.
  - Upgrade Level 1 `inspect_peer` to support epistemic diffing against symbols already delivered to the requesting worker's session.
- Checks:
  - Integration test where Worker A alters an exported function signature in `file_a.rs` and Worker B edits a caller in `file_b.rs`, verifying `publicDeltas` populates automatically and `check_overlap` flags a semantic contract overlap without adding any dependency to `kite-space-core`.

### S6 — Caller-Scoped Epistemic Reuse & Desktop Peer Radar Semantic Surfacing (`semantic_bridge.rs`, `merge_and_peer.rs`, `ipc.rs`, `SwarmPeerRadarPanel.tsx`)
- Verbatim:
  > "Okey, acabo de realizar la actualización. Eh la verdad es que sí quiero que arranquemos con el puente. No había visto este... que me habías respondido, pero sí quiero que comencemos con el puente. Para... no lo sé, aplicar mejoras en cuanto a comprensión de contexto y, bueno, optimizaciones también con respecto a lo que hicimos de el space."
- Audit findings against `1d7020b`:
  1. `semantic_bridge.rs` previously formatted `repo_key` as `"repo:{norm}"`, mismatching `kite_ctx::epistemic::logical_repo_key_for` (no `"repo:"` prefix), preventing epistemic reuse between `kite-ctx` capsules and `inspect_peer`.
  2. `semantic_bridge.rs` previously keyed `EpistemicScope` by target `"peer-inspect:{tx_id}"` instead of the requesting caller's session/parent/swarm scope, causing cross-worker epistemic collision (Worker C receiving `[Seen, unchanged]` for symbols only Worker B viewed) and missing caller/parent inheritance.
  3. `workspace_backend/ipc.rs::get_workspace_peer_radar_core` queried `engine.check_overlap` directly without `semantic_bridge`, and `SwarmPeerRadarPanel.tsx` omitted rendering `symbolConflicts` and `publicDeltas`.
- Behavior:
  - Pass caller `PeerInspectViewerScope` (`session_id`, `parent_session_id`, `swarm_id`) through `WorkspaceBackend::inspect_peer` and `exec_inspect_peer`, reuse `kite_ctx::epistemic::logical_repo_key_for(engine.repo_root())`, and skip epistemic writes when no caller `session_id` is available.
  - Enrich `get_workspace_peer_radar_core` with `semantic_bridge::compute_public_deltas` and `detect_semantic_symbol_conflicts` (promoting severity to `conflict_likely` and setting `overlapWarning: true` when semantic conflicts exist).
  - Render `symbolConflicts` inside the Swarm Peer Radar overlap alert and `publicDeltas` chips on each peer row in `SwarmPeerRadarPanel.tsx`.
- Checks:
  - Rust tests proving: (a) two distinct callers inspecting the same peer never collide in `EpistemicStore`, while a caller who already read the file in its own/parent session inherits `[Seen, unchanged]` / `[Diff:]` via matching `logical_repo_key_for`; (b) `get_workspace_peer_radar_core` surfaces `publicDeltas` and cross-file `symbolConflicts` with `conflict_likely`.
  - Vitest test proving `SwarmPeerRadarPanel` renders `symbolConflicts` and `publicDeltas`.

### S7 — Surface KiteSpace in Kite Core (Built-in) Modules (`plugin_runtime/commands.rs`, `pluginRuntime.ts`, `PluginsView`)
- Verbatim:
  > "Y bueno, también me di cuenta de otras cositas que podríamos ir mejorando. p.ej.. ahora me doy cuenta que tenemos una parte de kit core, que dice como todas las herramientas que tiene kit en sí, p.ej. tiene kit dispatch, kit context engine. kit browser, kite android. Eh, podríamos agregar esto ahí. Este nuevo kite de space. Para que se entienda que, bueno, tenemos otras herramientas o cosas conectadas."
- Behavior:
  - Add `kite-space` (`KiteSpace`, category `workspaces` / `Workspaces`, `alwaysActive: true`) to `plugin_runtime_list_core_modules()` in `src-tauri/src/plugin_runtime/commands.rs` and `DEFAULT_KITE_CORE_MODULES` in `src/lib/ipc/pluginRuntime.ts`.
  - Keep `PluginsView` rendering all 5 built-in Kite Core modules cleanly across `1366x840` and `960x680` with zero overflow.
- Checks:
  - Updated `PluginsView.test.tsx` (`KiteSpace` + `0 installed · 5 core` / `0 instalados · 5 nativos`) and `scripts/e2e/specs/settings-tasks.e2e.mjs` (`>= 5` core cards + `KiteSpace` visible + visual PNG inspection).

---

## Tasks

- [x] **B1** (`S1`, Risk: `item 1, item 6 (closure hash soundness)`, route: `subagent:backend`): Separate `eval_root` (`--show-toplevel`) from `cache_scope_root` (`--git-common-dir`) in `src-tauri/crates/kite-ctx/src/hermetic.rs` and add multi-slot soundness tests.
- [x] **B2** (`S2`, Risk: `item 1, item 4 (epistemic repo_key & GraphPool overlay)`, route: `subagent:backend`): Switch `capsule.rs` / `epistemic.rs` to logical canonical `repo_key`, implement Base+Overlay per-slot support in `graph_pool.rs`, and add `.kite-space` to `kite-graph/src/resolver.rs::SKIP_DIRS`.
- [x] **B3** (`S3`, Risk: `item 4 (cross-slot lock & singleflight concurrency)`, route: `subagent:backend`): Scope `HeavyCheckLockGuard` by tool isolation class (`cargo`/`rustc` common-dir vs isolated slot runners) and verify cross-slot `Singleflight` key semantics.
- [x] **B4** (`S4`, Risk: `item 3, item 6 (KV-prefix byte identity)`, route: `subagent:backend`): Wire `kite-space` Ambient Peer Radar strictly into the post-breakpoint worker tail of `SwarmPrefixCompiler` (`P3`) with byte-identity regression tests.
- [x] **B5** (`S5`, Risk: `item 3, item 6 (semantic deltas & overlap detection)`, route: `subagent:backend`): Enrich `KiteSpaceWorkspaceBackend` (`sync_peer`, `check_overlap`, `inspect_peer`) using `kite-graph` + `EpistemicStore` while keeping `kite-space-core` 100% standalone.
- [x] **B6** (`S6`, Risk: `item 1, item 3, item 6 (epistemic scope isolation & live radar semantic surfacing)`): Fix `semantic_bridge.rs` to use caller `PeerInspectViewerScope` + `kite_ctx::epistemic::logical_repo_key_for`, enrich `get_workspace_peer_radar_core` with `semantic_bridge`, and render `symbolConflicts`/`publicDeltas` in `SwarmPeerRadarPanel.tsx` with Rust + Vitest coverage.
- [x] **B7** (`S7`, Risk: `item 3, item 6 (Kite Core module list parity & UI verification)`): Add `KiteSpace` (`kite-space`) to `plugin_runtime_list_core_modules` and `DEFAULT_KITE_CORE_MODULES`, update `PluginsView.test.tsx` + `settings-tasks.e2e.mjs`, and verify visually over Desktop CDP E2E.

---

## Log

- **L1 (2026-12-23 — Bridge Audit & Planning)**:
  - Audited `kite-ctx-v1-p1..p4` against `kite-space` (`hermetic.rs:219-265`, `graph_pool.rs:17-118`, `capsule.rs:146,289`, `tools/run_checks.rs:547-569`, `kite-graph/src/resolver.rs:12`, `workspace_backend/kite_space.rs:365-372`).
  - Deferred code edits in `crates/kite-ctx/` and `crates/kite-graph/` until active `P2`/`P3` workstreams close cleanly; proceeding immediately with disjoint Desktop UI/IPC slice `K5` in `odd/tasks/kite-space-workspace-backend.md`.
- **L2 (2026-12-23 — B1–B5 Implementation & Verification Closeout)**:
  - Implemented `B1` (`hermetic.rs`, `hermetic_slot_tests.rs`), `B2` (`kite-graph/src/resolver.rs`, `epistemic.rs`, `graph_pool.rs`, `capsule.rs`, `capsule_slot_tests.rs`), `B3` (`tools/run_checks.rs`, `run_checks_slot_tests.rs`, `singleflight.rs`, `shadow_verify.rs`), `B4` (`swarm_kv.rs`, `chat/swarm/actions.rs`, `replay_v1.rs`, `wire_proxy/tests.rs`), and `B5` (`workspace_backend/{mod.rs,kite_space.rs,semantic_bridge.rs,semantic_bridge_tests.rs}`), keeping `kite-space-core` 100% standalone.
  - Verified: `cargo test -p kite-graph -- --test-threads=1` (`11/11` passed), `cargo test -p kite-ctx -- --test-threads=1 hermetic:: graph_pool:: capsule:: epistemic:: singleflight:: shadow_verify:: swarm_kv:: tools::run_checks::` (`51/51` passed, `0` warnings), `cargo test --bin kite-code -- --test-threads=1 workspace_backend::` (`8/8` passed), `verify:ipc` PASS, `verify:design` `0` errors, `verify:agent-contracts` PASS, `audit-references.mjs --check` `[AUDIT CLEAN]`.
- **L3 (2026-12-23 — Post-Release Bridge Audit & Kite Core Built-in Request)**:
  - User requested proceeding with the bridge optimizations and adding KiteSpace to Kite Core (Built-in) alongside Kite Dispatch, Kite Context Engine, Kite Browser, and Kite Android.
  - Audited `1d7020b` and opened `B6` (epistemic caller scope isolation + `logical_repo_key_for` parity + live semantic conflict/delta surfacing in `ipc.rs` & `SwarmPeerRadarPanel.tsx`) and `B7` (`KiteSpace` built-in Kite Core module across Rust/TS/tests/E2E).
- **L4 (2026-12-23 — B6–B7 Verification & Closeout)**:
  - Landed `B6` (`90c67b8`) and `B7` (`66ac4ae`).
  - Verified: `npx tsc --noEmit` PASS, `npm run verify:ipc` PASS, `npm run verify:design` `0` errors, `npm run verify:agent-contracts` PASS, `npx vite build` PASS, `npx vitest run src/components/views/PluginsView.test.tsx src/components/views/subagents/SwarmPeerRadarPanel.test.tsx src/components/views/subagents/SwarmBoardInspector.test.tsx src/components/views/settings/WorkspaceBackendSection.test.tsx` (`4/4` files, `25/25` tests PASS), `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 workspace_backend::` (`10/10` tests PASS), `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code` PASS, live Desktop CDP verification of `Settings -> Plugins -> Kite Core` (`plugin_runtime_list_core_modules` returned 5 modules including `kite-space`/`KiteSpace`, `0` console/page errors, `0` horizontal overflow, visually inspected `1366x840` and `960x680` PNGs), and `node .kite/sanitizer/audit-references.mjs --check` `[AUDIT CLEAN]`.
