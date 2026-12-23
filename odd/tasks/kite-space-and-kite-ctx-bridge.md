# KiteSpace <-> `kite-ctx` v1.0 Integration Bridge

- **Slug**: `kite-space-and-kite-ctx-bridge`
- **Status**: `done`
- **Module**: `src-tauri/crates/kite-ctx/src/{hermetic.rs,graph_pool.rs,capsule.rs,epistemic.rs,swarm_kv.rs,tools/run_checks.rs}`, `src-tauri/crates/kite-graph/src/resolver.rs`, `src-tauri/src/workspace_backend/kite_space.rs`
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

---

## Tasks

- [x] **B1** (`S1`, Risk: `item 1, item 6 (closure hash soundness)`, route: `subagent:backend`): Separate `eval_root` (`--show-toplevel`) from `cache_scope_root` (`--git-common-dir`) in `src-tauri/crates/kite-ctx/src/hermetic.rs` and add multi-slot soundness tests.
- [x] **B2** (`S2`, Risk: `item 1, item 4 (epistemic repo_key & GraphPool overlay)`, route: `subagent:backend`): Switch `capsule.rs` / `epistemic.rs` to logical canonical `repo_key`, implement Base+Overlay per-slot support in `graph_pool.rs`, and add `.kite-space` to `kite-graph/src/resolver.rs::SKIP_DIRS`.
- [x] **B3** (`S3`, Risk: `item 4 (cross-slot lock & singleflight concurrency)`, route: `subagent:backend`): Scope `HeavyCheckLockGuard` by tool isolation class (`cargo`/`rustc` common-dir vs isolated slot runners) and verify cross-slot `Singleflight` key semantics.
- [x] **B4** (`S4`, Risk: `item 3, item 6 (KV-prefix byte identity)`, route: `subagent:backend`): Wire `kite-space` Ambient Peer Radar strictly into the post-breakpoint worker tail of `SwarmPrefixCompiler` (`P3`) with byte-identity regression tests.
- [x] **B5** (`S5`, Risk: `item 3, item 6 (semantic deltas & overlap detection)`, route: `subagent:backend`): Enrich `KiteSpaceWorkspaceBackend` (`sync_peer`, `check_overlap`, `inspect_peer`) using `kite-graph` + `EpistemicStore` while keeping `kite-space-core` 100% standalone.

---

## Log

- **L1 (2026-12-23 — Bridge Audit & Planning)**:
  - Audited `kite-ctx-v1-p1..p4` against `kite-space` (`hermetic.rs:219-265`, `graph_pool.rs:17-118`, `capsule.rs:146,289`, `tools/run_checks.rs:547-569`, `kite-graph/src/resolver.rs:12`, `workspace_backend/kite_space.rs:365-372`).
  - Deferred code edits in `crates/kite-ctx/` and `crates/kite-graph/` until active `P2`/`P3` workstreams close cleanly; proceeding immediately with disjoint Desktop UI/IPC slice `K5` in `odd/tasks/kite-space-workspace-backend.md`.
- **L2 (2026-12-23 — B1–B5 Implementation & Verification Closeout)**:
  - Implemented `B1` (`hermetic.rs`, `hermetic_slot_tests.rs`), `B2` (`kite-graph/src/resolver.rs`, `epistemic.rs`, `graph_pool.rs`, `capsule.rs`, `capsule_slot_tests.rs`), `B3` (`tools/run_checks.rs`, `run_checks_slot_tests.rs`, `singleflight.rs`, `shadow_verify.rs`), `B4` (`swarm_kv.rs`, `chat/swarm/actions.rs`, `replay_v1.rs`, `wire_proxy/tests.rs`), and `B5` (`workspace_backend/{mod.rs,kite_space.rs,semantic_bridge.rs,semantic_bridge_tests.rs}`), keeping `kite-space-core` 100% standalone.
  - Verified: `cargo test -p kite-graph -- --test-threads=1` (`11/11` passed), `cargo test -p kite-ctx -- --test-threads=1 hermetic:: graph_pool:: capsule:: epistemic:: singleflight:: shadow_verify:: swarm_kv:: tools::run_checks::` (`51/51` passed, `0` warnings), `cargo test --bin kite-code -- --test-threads=1 workspace_backend::` (`8/8` passed), `verify:ipc` PASS, `verify:design` `0` errors, `verify:agent-contracts` PASS, `audit-references.mjs --check` `[AUDIT CLEAN]`.
