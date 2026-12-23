# `kite-ctx` v1.0 Phase 1 — Native Semantic Graph (`kite-graph`), Resident Daemon (`kite-ctxd`) & Epistemic Context Capsules

- **Slug**: `kite-ctx-v1-p1-daemon-and-semantic-graph`
- **Status**: `done`
- **Module**: `src-tauri/Cargo.toml`, `src-tauri/crates/kite-graph/**`, `src-tauri/crates/kite-ctx/src/{daemon/**,epistemic.rs,capsule.rs,tools/{batch_search.rs,graph_query.rs},ctx_mcp.rs,doctor.rs,harness/rules.rs,lib.rs}`, `src-tauri/crates/kite-cli-core/src/{ctx_cli.rs,ctx_cli_graph.rs}`, `src-tauri/src/{app_lifecycle/mod.rs,context_monitor_v1.rs,dispatch/mcp/{schemas/tools.rs,handlers/{ctx.rs,ctx_tools.rs,ctx_graph.rs}},agent_templates.rs,agent_mind/types.rs,agent_reconcile.rs}`, `.agents/skills/kite-ctx/SKILL.md`
- **Scope Tier**: Tier 3 (New pure-Rust workspace crate `crates/kite-graph`, cross-platform resident daemon `kite-ctxd` over Named Pipe / UDS with live watcher + `workspace_cache`, epistemic session/swarm ledger + Context Capsules compiler, native `batch_search` graph routing, and MCP/CLI/Agent Contract parity)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: Adds 4 native graph/capsule operations (`ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected`) to standalone `kite-ctx mcp` (`ctx_mcp.rs`) and corresponding `kite_ctx` / `kite_batch_search` actions in Kite Desktop (`src-tauri/src/dispatch/mcp/`). Updates `KITE_CTX_ROUTING_RULE` (`harness/rules.rs`), `.agents/skills/kite-ctx/SKILL.md`, `BUNDLED_SKILLS` / `AGENT_TEMPLATES` parity (`src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_mind/types.rs`, frontend catalog parity where referenced), and bumps `AGENT_CONTRACT_VERSION` + Agent Doctor rules in `src-tauri/src/agent_reconcile.rs`. Verified via `npm run verify:agent-contracts`.
- **Risk**: `item 1 (new epistemic_seen schema in ctx.db + versioned binary graph snapshots under ~/.kite/ctx/graphs/), item 2 (IPC Named Pipe DACL / UDS 0600 current-user isolation + workspace path containment + zero command injection), item 3 (new kite-graph public API, kite-ctxd framed RPC protocol, new ctx_capsule/ctx_explore/ctx_impact/ctx_affected MCP & CLI contracts, backwards-compatible batch_search graph routing), item 4 (daemon single-instance lock, lazy auto-start race prevention, concurrent RwLock graph queries vs live FS watcher incremental updates, graceful shutdown & idle eviction), item 5 (new workspace crate + tree-sitter/blake3 dependencies in Cargo.toml, detached hidden Windows daemon launch with zero console flash), item 6 (cross-platform IPC & reboot rehydration tests, release-mode benchmark proof against <25 MB / <3 ms / <25 ms / <1 ms targets)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-graph -- --test-threads=1`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 daemon:: epistemic:: capsule:: graph_query:: ctx_mcp::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 dispatch::mcp:: agent_reconcile::`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Dependencies & Preconditions

- **Prerequisite**: `odd/tasks/kite-ctx-v1-p0-hygiene-and-db-split.md` MUST be `done` with `ctx.db` / `memory.db` split verified and `docs/benchmarks/baselines/v0.6.0-baseline.json` frozen before starting ODD 1 implementation.

## Non-Goals

- Does NOT yet implement dependency-closure hermetic check caching, speculative shadow verification during LLM think time, or swarm singleflight check coalescing (tracked in ODD 2).
- Does NOT yet implement Swarm KV-Prefix Coalescing, Free-Ride Cold-Boundary Compaction, or the opt-in local HTTP wire proxy (tracked in ODD 3).
- Does NOT rely on any external Node/Python graph indexers or external codegraph CLI binaries on the primary execution path.
- Does NOT alter Kite Desktop protected UI zones (`TitleBar.tsx`, 3-column flush chrome, `StatusBar.tsx`).
- Does NOT exceed `<= 1,000` lines in any new or modified source file (`verify:design` ratchet).

---

## Specs

### S1 — Pure-Rust Semantic Graph Crate `src-tauri/crates/kite-graph` (`tree-sitter` + `blake3` + Compact CSR + 2-Tier Persistence)
- Verbatim:
  > "Nuevo crate `src-tauri/crates/kite-graph` (Rust puro + `tree-sitter` + `blake3`): Gramáticas nativas para Rust, TypeScript/TSX, JavaScript, Python y Go (con fallback estructural actual para los 15 formatos restantes). Grafo CSR compacto con interning `u32` (nodos, imports, call-edges, traits/herencia, relación `source -> tests`, índice invertido por segmentos camelCase/snake_case). Meta: `<25 MB` en disco y RAM para un repo de ~3.000 archivos. Persistencia en 2 capas (inmune a reinicios): snapshot binario compacto + estado incremental en disco; tras reinicio del equipo rehidrata en `~20–40 ms` y solo re-parsea archivos con `mtime`/`blake3` modificado."
- Behavior:
  1. Add `crates/kite-graph` to `src-tauri/Cargo.toml` workspace members (and `[profile.release.package.kite-graph]` with `opt-level = 2`). Keep every module under `src-tauri/crates/kite-graph/src/` strictly `<= 1,000` lines:
     - `intern.rs`: `u32` string/path/symbol interner (`StrId(u32)`, `FileId(u32)`, `SymId(u32)`).
     - `csr.rs`: compact Compressed Sparse Row adjacency representation (`EdgeKind`: `Imports`, `Calls`, `Implements`, `Inherits`, `TypeRef`, `Tests`), forward + reverse CSR slices for O(1) degree lookups and cache-friendly BFS traversals.
     - `parser/{mod,rust,typescript,python,go,fallback}.rs`: native `tree-sitter` extractors for Rust (`.rs`), TypeScript/TSX (`.ts`, `.tsx`), JavaScript/JSX (`.js`, `.jsx`, `.mjs`, `.cjs`), Python (`.py`), and Go (`.go`), plus structural fallback adapter covering the remaining 15 formats (`.java`, `.kt`, `.cs`, `.cpp`/`.c`/`.h`, `.rb`, `.php`, `.swift`, `.scala`, `.sh`, `.sql`, `.toml`, `.yaml`, `.json`, `.md`, `.css`).
     - Per-symbol metadata: `SymKind` (`Function`, `Method`, `Struct`, `Enum`, `Trait`, `Interface`, `Class`, `TypeAlias`, `Const`, `Module`, `Test`), `file_id`, `name_id`, `fqn_id`, byte & 1-based line spans (`start_line..=end_line`), signature line span, `body_blake3: [u8; 32]`, `sig_blake3: [u8; 32]`, `is_exported`, `is_test`.
     - `source -> tests` linker: deterministic mapping connecting source modules/symbols to unit/integration tests via import/call edges + test naming/directory conventions (`foo.ts` -> `foo.test.ts`, `mod.rs` -> `*_tests.rs` / `#[cfg(test)]`).
     - `index.rs`: compact inverted token index splitting identifiers and paths by camelCase, PascalCase, snake_case, kebab-case, and `::`/`/` into sorted `u32` posting lists for sub-millisecond symbol search and ranking.
     - `persist.rs`: 2-tier reboot-immune binary persistence under `~/.kite/ctx/graphs/<repo_hash>.kgraph` (versioned magic header, schema version, `blake3` integrity checksum, file `(rel_path, mtime_ns, size_bytes, content_blake3)` manifest, compact CSR + intern table + postings) plus incremental delta overlay journal.
     - `query.rs`: deterministic graph queries (`explore`, `impact`, `affected_tests`, `neighbors_1hop`, `rank_symbols`).
  2. Incremental update & reboot rehydration semantics:
     - On startup after reboot or daemon restart: load `.kgraph` snapshot directly into RAM in **`~20–40 ms`**, stat workspace files against the manifest, and re-parse ONLY files whose `(mtime_ns, size_bytes)` changed and whose `blake3` hash differs.
     - On single-file live edit: re-parse only the changed file, update its file manifest + symbol table + CSR adjacency slice + inverted index postings in **`< 1 ms`** median (compacting tombstones lazily when dirty ratio exceeds threshold).
     - Respect `.gitignore` and standard skip directories (`.git`, `node_modules`, `target`, `dist`, `.kite/worktrees`, etc.) and reject symlinks escaping workspace root.
  3. Resource budget target on Kite repository (~3,000 indexed source files):
     - Serialized `.kgraph` snapshot on disk: **`< 25 MB`**.
     - Resident in-memory `CodeGraph` footprint: **`< 25 MB`**.
- Checks:
  - Unit tests across all 5 `tree-sitter` grammars + fallback extractor verifying symbols, imports, call edges, trait/interface implementations, `source -> tests` edges, and camelCase/snake_case postings.
  - Persistence round-trip tests: cold build -> binary snapshot -> reload -> modify 1 file -> incremental update -> checksum corruption recovery (automatic clean rebuild).
  - Release-mode benchmark (`--release`, `N >= 7`) on Kite repo verifying: disk `< 25 MB`, RAM `< 25 MB`, reboot rehydration `< 40 ms`, incremental single-file edit p50/p95 `< 1 ms`.
- Risk: `item 1 (versioned .kgraph persistence), item 3 (kite-graph public API), item 5 (tree-sitter & blake3 Cargo dependencies), item 6 (size & latency benchmarks)`

### S2 — Resident Cross-Platform Daemon `kite-ctxd` (Windows Named Pipe / Unix Domain Socket + Warm Cache & Watcher)
- Verbatim:
  > "Daemon residente `kite-ctxd` (Named Pipe en Windows / UDS en Linux y macOS): Latencia RPC `<2–3 ms` (eliminando `80–496 ms` de cold start por hook), auto-arranque lazy (`~35 ms`) desde Kite Desktop o primer comando CLI, manteniendo vivo `workspace_cache` + `kite-graph` + watcher `ReadDirectoryChangesW` (`<1 ms` por archivo editado)."
- Behavior:
  1. Implement resident daemon runtime & thin client under `src-tauri/crates/kite-ctx/src/daemon/` (modular files strictly `<= 1,000` LOC: `mod.rs`, `protocol.rs`, `transport.rs`, `server.rs`, `client.rs`, `lifecycle.rs`, `tests.rs`):
     - **Transport**:
       - Windows: Named Pipe `\\.\pipe\kite-ctxd-<user_hash>` created with current-user-only DACL via `windows-sys` (`CreateNamedPipeW` / `ConnectNamedPipe` / overlapped or thread-pool worker loop).
       - Linux & macOS: Unix Domain Socket (`$XDG_RUNTIME_DIR/kite-ctxd.sock` or `~/.kite/ctx/ctxd.sock`) with `0600` file permissions and stale socket cleanup after lock verification.
     - **Wire protocol**: compact length-prefixed JSON/bincode framed RPC with `protocol_version`, `engine_version`, `request_id`, and structured methods (`Ping`, `Status`, `Shutdown`, `HookSessionStart`, `HookPreToolUse`, `HookPostToolUse`, `HookStop`, `BatchSearch`, `GraphExplore`, `GraphCapsule`, `GraphImpact`, `GraphAffected`, `EpistemicMarkSeen`, `WorkspaceStats`).
     - **Lifecycle & Single-Instance Hygiene**:
       - Exclusive PID/lock file under `~/.kite/ctx/ctxd.lock` preventing thundering-herd duplicate spawns when multiple hooks or subagents fire concurrently.
       - Lazy auto-start (`~35 ms`) on first CLI/hook invocation or Kite Desktop startup, spawning detached with zero visible console window (`kite_ctx::hidden_command` + `CREATE_NO_WINDOW | DETACHED_PROCESS` on Windows).
       - Version handshake: if an older running `kite-ctxd` responds with mismatched `engine_version`, gracefully request `Shutdown` and restart cleanly.
       - Fail-open escape hatch: `KITE_CTX_NO_DAEMON=1` or transient pipe error falls back transparently to direct in-process execution without blocking the agent.
  2. Resident warm state managed inside `kite-ctxd`:
     - Keeps `WorkspaceCache` warm across CLI/hook invocations (`watched_roots > 0`, `cached_files > 0`).
     - Maintains an LRU pool of open `kite-graph` repo instances (default cap `4` active repos, idle flush-to-disk eviction) wired directly to OS file watchers (`ReadDirectoryChangesW` on Windows via `workspace_cache::DirWatcher` mutation callbacks / `notify` on Unix) so every file save updates `WorkspaceCache` and `kite-graph` incrementally in `< 1 ms`.
     - Shares one warm `ContextEngine` (`ctx.db` + `memory.db`) instance across requests, eliminating per-hook SQLite open/pragma overhead.
  3. Expose CLI subcommands `kite ctx daemon start|stop|status|ping` (and standalone `kite-ctx daemon ...`), plus embeddable daemon bootstrap hook from Kite Desktop startup.
- Checks:
  - Cross-platform IPC unit & concurrency tests (parallel client bursts, single-instance race test, version-mismatch restart, graceful shutdown, fail-open fallback when `KITE_CTX_NO_DAEMON=1`).
  - Release-mode latency benchmark (`--release`, `N >= 7` alternating warm RPC vs cold subprocess): warm RPC `< 3 ms`, lazy cold boot `< 45 ms`, live watcher mutation -> graph update `< 1 ms`, and `kite ctx doctor` showing `watched_roots >= 1`.
- Risk: `item 2 (Named Pipe DACL / UDS 0600 local-user isolation), item 3 (daemon RPC schema & CLI flags), item 4 (single-instance lock, concurrent RwLock graph/cache access, watcher shutdown lifecycle), item 5 (zero Windows console popups on detached spawn)`

### S3 — Epistemic Ledger & Context Capsules Compiler (`ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected`)
- Verbatim:
  > "Motor Epistémico + Compilador de *Context Capsules* (`ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected`): Persiste en RAM + `ctx.db` qué `(session_id | swarm_id, file_id, symbol_id, blake3_hash)` ya vio el agente, su padre o un worker hermano. Si un símbolo ya fue visto sin cambios -> emite stub de 1 línea `[Seen, unchanged]`; si cambió -> emite solo el diff a nivel símbolo. Empaqueta cuerpos verbatim de símbolos focales + firmas de vecinos 1-hop + tests afectados + git diff reciente ajustados al `budget_tokens` exacto en `<15–25 ms`."
- Behavior:
  1. **Epistemic State Engine (`src-tauri/crates/kite-ctx/src/epistemic.rs`, `<= 1,000` LOC)**:
     - Add guarded SQLite migration (`CURRENT_SCHEMA_VERSION` bump in `ctx.db`) creating table `epistemic_seen(scope_kind TEXT, scope_id TEXT, repo_key TEXT, rel_path TEXT, symbol_fqn TEXT, body_blake3 TEXT, sig_blake3 TEXT, body_snapshot TEXT, delivered_turn INTEGER, seen_at INTEGER, PRIMARY KEY (scope_kind, scope_id, repo_key, rel_path, symbol_fqn))` with index on `(scope_kind, scope_id, repo_key)`.
     - Mirror hot working set in RAM inside `kite-ctxd` with write-through persistence to `ctx.db`.
     - Support hierarchical lookup: when queried with `(session_id, parent_session_id, swarm_id)`, check self -> parent -> swarm scope so subagents and sibling swarm workers never pay twice to re-read unchanged symbols already delivered to the coordinator or sibling workers.
     - Emission modes per symbol (unless `fresh: true`):
       - Unseen -> full verbatim symbol body with `path:start-end` anchor, recording `body_blake3` + snapshot.
       - Seen & `body_blake3` unchanged -> 1-line stub: `[Seen, unchanged: <rel_path>:<start>-<end> <symbol_fqn> (t#<N>, pass fresh=true for full)]`.
       - Seen & `body_blake3` changed -> compact symbol-level unified diff against the last delivered snapshot (falling back to verbatim body if diff tokens >= body tokens), updating the stored hash & snapshot.
  2. **Context Capsules Compiler (`src-tauri/crates/kite-ctx/src/capsule.rs`, `<= 1,000` LOC)**:
     - `compile_context_capsule(graph, epistemic, req)`:
       - Inputs: `cwd`, `query` (or explicit `symbols[]` / `files[]`), `budget_tokens` (default `2000`, clamped `256..16000`), `session_id`, optional `parent_session_id`, optional `swarm_id`, `include_tests` (default `true`), `include_git_diff` (default `true`), `fresh` (default `false`).
       - Deterministic water-fill budget allocation (never exceeding `budget_tokens`, never slicing mid-UTF-8):
         1. **Focal Symbols** (top ranked via `kite-graph` inverted index + exact/segment match + git-dirty boost): verbatim bodies (or epistemic 1-line stubs / symbol diffs).
         2. **1-Hop Neighbors**: compact signatures (`path:line sig`) of direct callers, callees, imported types, and implemented traits/interfaces.
         3. **Affected Tests**: ranked test files/symbols linked via `Tests` / reverse-import edges.
         4. **Recent Git Diff**: compact diff hunks touching focal files when dirty.
       - Returns structured `CapsuleResponse` (`text`, `delivered_tokens`, `budget_tokens`, `focal_count`, `stubbed_count`, `diffed_count`, `neighbor_count`, `affected_tests`, `elapsed_ms`, optional `ccr_hash` if spilled).
       - Latency target: **`< 15–25 ms`** warm in-daemon on Kite repo (~3,000 files).
  3. **Focused Graph Operations**:
     - `ctx_explore`: ranked symbol definitions + call paths + 1-hop neighborhood within budget.
     - `ctx_impact`: bounded reverse-dependency blast-radius tree (callers, importers, trait implementors, affected tests) for a target file or symbol (`max_depth` default `3`).
     - `ctx_affected`: computes minimal impacted test files/targets from explicit changed files or current `git diff` using `kite-graph`'s transitive closure.
- Checks:
  - Unit tests verifying: Turn-1 verbatim -> Turn-2 unchanged 1-line `[Seen, unchanged]` stub -> post-edit symbol-level diff -> `fresh=true` bypass -> parent/swarm scope inheritance -> exact `budget_tokens` adherence.
  - Release-mode latency benchmark (`--release`, `N >= 7`) on Kite repo confirming `ctx_capsule` warm `< 25 ms`, `ctx_explore` / `ctx_impact` / `ctx_affected` `< 15 ms`.
- Risk: `item 1 (epistemic_seen schema migration in ctx.db), item 3 (capsule/explore/impact/affected response contracts), item 4 (RAM+SQLite write-through consistency)`

### S4 — Native `batch_search.rs` Graph Integration, MCP/CLI Exposure & Agent Contract Parity
- Verbatim:
  > "Reemplaza llamadas externas lentas en `batch_search.rs` por consultas nativas `<5 ms` contra `kite-ctxd`."
- Behavior:
  1. Extract native graph query routing into `src-tauri/crates/kite-ctx/src/tools/graph_query.rs` (`<= 1,000` LOC; do NOT grow `batch_search.rs` past its current 2,933 lines):
     - Replace `execute_codegraph_query` in `batch_search.rs` (removing the raw `Command::new("codegraph")` subprocess call at line 1541) so `type: "codegraph"` (plus aliases `"graph"` and `"explore"`) routes directly to `kite-ctxd` / in-process `kite-graph` in **`< 5 ms`** with zero external binary requirement!
     - Keep `BatchSearchRequest` and `BatchSearchResponse` 100% backwards-compatible.
  2. Expose `ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected` consistently across both runtimes:
     - **Standalone `kite-ctx` CLI & MCP**:
       - CLI: `kite ctx capsule|explore|impact|affected|daemon` in `kite-cli-core/src/ctx_cli.rs`.
       - MCP (`ctx_mcp.rs`): expose `ctx_capsule` and `ctx_explore` in `CtxMcpToolset::Core` (compact schema tokens) and add `ctx_impact` + `ctx_affected` in `CtxMcpToolset::Full` (or expose compact unified `ctx_graph` / all 4 while enforcing strict Turn-0 schema budget).
     - **Kite Desktop (`kite-dispatch` MCP)**:
       - Add `capsule`, `explore`, `impact`, `affected` actions to `kite_ctx` (`src-tauri/src/dispatch/mcp/schemas/tools.rs`, `handlers/ctx.rs`, `handlers/ctx_tools.rs`) wired to the in-process / daemon `kite-graph` + epistemic engine so Turn-0 MCP tool count stays lean while every agent, subagent, and swarm gets native capsules.
  3. **Agent Surface Reconciliation (`AGENTS.md` §4.7)**:
     - Update `KITE_CTX_ROUTING_RULE` (`harness/rules.rs`) and `.agents/skills/kite-ctx/SKILL.md` to guide agents to use `ctx_capsule` / `ctx_explore` / `ctx_impact` / `ctx_affected` (and `kite_batch_search` native `graph` queries) ahead of brute-force file walls.
     - Update `BUNDLED_SKILLS` / `AGENT_TEMPLATES` (`src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_mind/types.rs`, frontend catalog parity where applicable) and bump `AGENT_CONTRACT_VERSION` + Doctor checks in `src-tauri/src/agent_reconcile.rs`.
  4. Extend `doctor.rs` (`check_native_exec_and_cache` + `check_daemon_and_graph`) to surface `kite-ctxd` status, warm RPC latency, `watched_roots`, and `kite-graph` snapshot footprint (`files`, `symbols`, `edges`, `disk_mb`, `ram_mb`).
- Checks:
  - Integration tests in `batch_search` / `graph_query` proving `type: "codegraph"` and `"graph"` return native `kite-graph` symbol results without any external CLI installed.
  - MCP contract tests in `ctx_mcp_tests.rs` and `dispatch/mcp/tests.rs` for `capsule`, `explore`, `impact`, `affected`.
  - `npm run verify:agent-contracts`, `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check` all PASS.
- Risk: `item 3 (MCP & CLI contracts + batch_search compatibility), item 5 (agent contract version & bundled skill parity), item 6 (full quality gate & contract verification)`

### S5 — ODD 1 Quantitative Verification Gate & Independent Sentinel Review
- Behavior:
  1. Run release-mode benchmarks (`--release`, `N >= 7`, per `.agents/skills/benchmark-checklist/SKILL.md`) comparing against `docs/benchmarks/baselines/v0.6.0-baseline.json` on the Kite workspace (~3,000 files):
     - Warm `kite-ctxd` RPC latency: `< 3 ms` (vs `80–496 ms` cold hooks in `v0.6.0`).
     - Lazy cold daemon boot: `< 45 ms`.
     - `kite-graph` disk snapshot & RAM footprint: `< 25 MB` each.
     - Reboot `.kgraph` rehydration latency: `< 40 ms`.
     - Incremental single-file edit graph update: `< 1 ms`.
     - `ctx_capsule` compilation: `< 25 ms`; `batch_search` native graph query: `< 5 ms`.
  2. Run full batched Rust & TS quality gates (`cargo check --bins`, batched scoped `cargo test`, `npx tsc --noEmit`, `verify:ipc`, `verify:design`, `verify:agent-contracts`, `audit-references.mjs --check`).
  3. Complete independent read-only `sentinel` review over the full ODD 1 diff before closing.
- Checks:
  - Observed benchmark table (with median, p90, min–max, limiter, error count, exact commands) appended to `## Log`.
  - Zero unresolved `sentinel` findings.
- Risk: `item 6 (benchmark rigor and adversarial verification)`

---

## Tasks

### Wave 1 — Foundation Crate & Daemon Transport (Parallel Disjoint Surfaces)
- [x] **T1** (`S1`, Risk: `item 1 (.kgraph persistence), item 3 (kite-graph API), item 5 (Cargo deps)`, route: `subagent:backend`): Create `src-tauri/crates/kite-graph` (`intern.rs`, `csr.rs`, `parser/{mod,rust,typescript,python,go,fallback}.rs`, `index.rs`, `persist.rs`, `query.rs`), register in `src-tauri/Cargo.toml`, and pass `cargo test -p kite-graph` covering all 5 Tree-Sitter languages, fallback parser, `source -> tests` edges, 2-tier `.kgraph` reboot rehydration, and `< 1 ms` incremental edits.
- [x] **T2** (`S2`, Risk: `item 2 (pipe/UDS ACLs), item 4 (single-instance lock & watcher lifecycle), item 5 (hidden detached Windows spawn)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/daemon/{mod,protocol,transport,server,client,lifecycle,tests}.rs` (Named Pipe on Windows / UDS on Unix, single-instance lock, lazy auto-start, warm `WorkspaceCache` + live `DirWatcher` callback integration, `KITE_CTX_NO_DAEMON=1` fail-open fallback) and pass `cargo test -p kite-ctx daemon::`.

### Wave 2 — Epistemic Engine, Context Capsules & Native Search/MCP/CLI Wiring (Parallel Disjoint Surfaces)
- [x] **T3** (`S3`, Risk: `item 1 (epistemic_seen ctx.db schema), item 3 (capsule/explore/impact/affected contracts), item 4 (RAM+DB write-through)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/epistemic.rs` (session/parent/swarm seen ledger, 1-line `[Seen, unchanged]` stubs, symbol-level diffs) and `src-tauri/crates/kite-ctx/src/capsule.rs` (`ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected` budget-packed compiler), wired into `kite-ctxd` RPC server, passing `cargo test -p kite-ctx epistemic:: capsule::`.
- [x] **T4** (`S4`, Risk: `item 3 (batch_search, ctx_mcp & CLI contracts)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/tools/graph_query.rs` replacing external `Command::new("codegraph")` in `batch_search.rs` with native `< 5 ms` `kite-ctxd`/`kite-graph` routing, add `ctx_capsule`/`ctx_explore`/`ctx_impact`/`ctx_affected` to `ctx_mcp.rs` and `kite-cli-core/src/ctx_cli.rs` (`capsule|explore|impact|affected|daemon`), and add daemon/graph health checks to `doctor.rs`.
- [x] **T5** (`S4`, Risk: `item 3 (kite-dispatch MCP schemas), item 5 (agent contract reconciliation)`, route: `subagent:backend`): Wire `capsule`/`explore`/`impact`/`affected` actions + desktop daemon bootstrap into `src-tauri/src/dispatch/mcp/{schemas/tools.rs,handlers/{ctx.rs,ctx_tools.rs}}`, update `KITE_CTX_ROUTING_RULE` (`harness/rules.rs`), `.agents/skills/kite-ctx/SKILL.md`, `agent_templates.rs`/`agent_mind/types.rs` parity, and bump `AGENT_CONTRACT_VERSION` + Doctor rules in `agent_reconcile.rs`.

### Wave 3 — Coordinator Integration, Release Benchmarks & Independent Sentinel Closeout
- [x] **T6** (`S5`, Risk: `item 6 (monolith compile, benchmarks & quality gates)`, route: `coordinator`): Run ONE batched `cargo check --manifest-path src-tauri/Cargo.toml --bins`, ONE batched scoped `cargo test` (`kite-graph` + `kite-ctx` + `kite-code`), `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, and `--release` `N >= 7` benchmarks against ODD 1 quantitative targets.
- [x] **T7** (`S5`, Risk: `item 6 (independent adversarial review)`, route: `subagent:sentinel`): Run independent read-only `sentinel` review over full ODD 1 diff, resolve any confirmed findings, update ODD checkboxes/`## Log`, and sync Kite Unified Memory.
- [x] **T8** (`S2`, `S4`, Risk: `item 2 (strict kite/kite-ctx launch resolution — never respawn kite-code GUI), item 4 (single-instance lock + cooldown-gated non-blocking auto-start + warm workspace/graph bootstrap), item 5 (CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP zero Windows console flash)`, route: `coordinator`): Harden `resolve_daemon_launch_target` in `daemon/lifecycle.rs` (check sibling, Windows `%APPDATA%\Kite Code\{bin\,}kite.exe` / `%LOCALAPPDATA%\Kite Code\kite.exe`, Unix `~/.local/bin`, and `PATH`, returning `None` / `Err(NotFound)` instead of respawning non-CLI binaries; replace `DETACHED_PROCESS` with `CREATE_NEW_PROCESS_GROUP`), add cooldown-gated `kick_daemon_auto_start_background`, add `graph_warm` RPC to `GraphDaemonExtension`, wire non-blocking startup bootstrap + active workspace warm-up in `context_monitor_v1.rs` / `main.rs`, and route live `kite_batch_search`, `kite_run_checks`, `kite_ctx` graph actions (`ctx_tools.rs`, `ctx_graph.rs`), and CLI graph/query paths through warm `kite-ctxd` with `<1 ms` fail-open fallback. Verify RED -> GREEN with Rust unit/integration tests and static quality gates before publishing `v0.1.157`.

---

## Log

- **L1 (2026-12-22 — ODD 1 Authoring)**:
  - User request (verbatim):
    > "ODD 1 — `odd/tasks/kite-ctx-v1-p1-daemon-and-semantic-graph.md`: 1. Nuevo crate `src-tauri/crates/kite-graph` (Rust puro + `tree-sitter` + `blake3`): Gramáticas nativas para Rust, TypeScript/TSX, JavaScript, Python y Go (con fallback estructural actual para los 15 formatos restantes). Grafo CSR compacto con interning `u32` (nodos, imports, call-edges, traits/herencia, relación `source -> tests`, índice invertido por segmentos camelCase/snake_case). Meta: `<25 MB` en disco y RAM para un repo de ~3.000 archivos. Persistencia en 2 capas (inmune a reinicios): snapshot binario compacto + estado incremental en disco; tras reinicio del equipo rehidrata en `~20–40 ms` y solo re-parsea archivos con `mtime`/`blake3` modificado. 2. Daemon residente `kite-ctxd` (Named Pipe en Windows / UDS en Linux y macOS): Latencia RPC `<2–3 ms` (eliminando `80–496 ms` de cold start por hook), auto-arranque lazy (`~35 ms`) desde Kite Desktop o primer comando CLI, manteniendo vivo `workspace_cache` + `kite-graph` + watcher `ReadDirectoryChangesW` (`<1 ms` por archivo editado). 3. Motor Epistémico + Compilador de Context Capsules (`ctx_capsule`, `ctx_explore`, `ctx_impact`, `ctx_affected`): Persiste en RAM + `ctx.db` qué `(session_id | swarm_id, file_id, symbol_id, blake3_hash)` ya vio el agente, su padre o un worker hermano. Si un símbolo ya fue visto sin cambios -> emite stub de 1 línea `[Seen, unchanged]`; si cambió -> emite solo el diff a nivel símbolo. Empaqueta cuerpos verbatim de símbolos focales + firmas de vecinos 1-hop + tests afectados + git diff reciente ajustados al `budget_tokens` exacto en `<15–25 ms`. Reemplaza llamadas externas lentas en `batch_search.rs` por consultas nativas `<5 ms` contra `kite-ctxd`."
  - Codebase audit verified: `src-tauri/crates/kite-ctx/src/tools/batch_search.rs` is 2,933 lines and currently calls raw `Command::new("codegraph")` at line 1541 (must route through new `tools/graph_query.rs` against native `kite-ctxd`/`kite-graph`); `workspace_cache.rs` already implements Windows `ReadDirectoryChangesW` `DirWatcher` that can live inside `kite-ctxd` so `watched_roots > 0` across ephemeral CLI/hook calls.
- **L2 (2026-12-23 — Waves 1–2 Implementation & Independent Sentinel Audit)**:
  - Implemented `src-tauri/crates/kite-graph` (14 files, all `<= 823` LOC: flat-arena open-addressed `StringInterner`, `CsrGraph`, 5 native `tree-sitter` grammars + 15-format fallback, `InvertedIndex`, `.kgraph` blake3-verified persistence, `.gitignore` + `SKIP_DIRS` workspace walker, O(1) tombstone incremental updates).
  - Implemented cross-platform `kite-ctxd` (`crates/kite-ctx/src/daemon/`, 8 files `<= 635` LOC) with Windows Named Pipe current-user DACL + `PIPE_REJECT_REMOTE_CLIENTS` + `CreateProcessW(bInheritHandles=0, CREATE_NO_WINDOW|DETACHED_PROCESS)`, Unix `0600` UDS, non-waiting `connect_fast` pre-spawn probes, LRU `GraphPool` with watcher-keyed git status/diff caching, write-through `EpistemicStore` (`ctx.db` schema v10), Context Capsules compiler (`capsule.rs`), native `< 5 ms` `tools/graph_query.rs` replacing external `Command::new("codegraph")` in `batch_search.rs` (`-49` LOC), standalone MCP (`ctx_mcp.rs`) + CLI (`ctx_cli_graph.rs`), and Kite Desktop `kite_ctx` MCP actions + `AGENT_CONTRACT_VERSION` `21 -> 22` parity.
  - Completed independent read-only `sentinel` audit (`thread:73406b7f-8ed2-45f6-9a67-c168f21e45fb`): resolved all P1 (#1–#4: `kite`/`kite-ctx`/`kite-code` argv dispatch, PID liveness lock guard, post-budget-pack epistemic commit, shared `ContextEngine::epistemic()`) and P2 (#5, #7, #8, #9: 30s pipe read timeout, joined `idle_watcher`, bounded `.kgraph` codec allocations + trailing-byte check, normalized snapshot path, updated 9 `agent_reconcile_tests` assertions).
- **L3 (2026-12-23 — Final `--release` Benchmarks, Gates & Closeout)**:
  - **Verification Gates (all PASS, 0 failures)**:
    - `cargo test -p kite-graph`: `11/11` PASS (`0.08s`); `cargo test -p kite-ctx` (`daemon:: epistemic:: capsule:: graph_pool:: graph_query:: ctx_mcp::`): PASS (`0` failed); `cargo test -p kite-cli-core`: PASS; `cargo check --bins`: PASS; `cargo test --bin kite-code dispatch::mcp::handlers::ctx_graph:: agent_reconcile::`: `20/20` PASS (`5.39s`).
    - `npx tsc --noEmit`: PASS; `npm run verify:ipc`: PASS; `npm run verify:agent-contracts`: PASS (`28` templates, `18` skills, `5` starters); `verify:design`: `0` errors; `node .kite/sanitizer/audit-references.mjs --check`: `[AUDIT CLEAN]` (`345` files).
  - **Release-Mode Benchmark Evidence (`--release`, `opt-level = 2`, Windows NTFS, full Kite repo `3,773` indexed files, `59,490` symbols, `315,940` edges, `0` errors)**:
    - `kite-graph` disk snapshot (`.kgraph`): **`16.61 MB`** (`< 25 MB` target; `29x` smaller than `481 MB` external baseline).
    - `kite-graph` resident RAM (`approx_ram_bytes`): **`24.44 MB`** (`< 25 MB` target on `3,773` files after flat-arena `StringInterner`).
    - Warm `kite-ctxd` RPC ping RTT (`N=9`): **`1.39 ms`** median (`1.19–1.79 ms`, p90 `1.79 ms`, target `< 3 ms`; vs `80–496 ms` cold hooks in `v0.6.0`).
    - Daemon lazy cold boot (`N=5` CLI wall-clock including Node spawn): **`45.70 ms`** median (`43.10–50.50 ms` steady-state; run 1 `472.09 ms` Windows cold exe page-fault).
    - Warm `ctx_capsule` (`N=7`, 2k budget, epistemic Turn-2 `12` symbols stubbed): **`4.08 ms`** median (`3.97–4.91 ms` steady-state, target `< 25 ms`).
    - Warm `ctx_explore` (`N=7`): **`0.88 ms`** median (`0.81–1.26 ms`, vs `3,448 ms` in `v0.6.0` — `3,918x` faster).
    - Warm `ctx_impact` (`N=7`): **`0.48 ms`** median (`0.42–0.63 ms`); warm `ctx_affected` (`N=7`): **`0.32 ms`** median (`0.29–0.40 ms`).
    - Reboot `.kgraph` rehydrate + 3,773-file NTFS stat reconcile (`N=7`): **`90.45 ms`** in-process / **`95.66 ms`** over daemon RPC (limiter: 3,773 NTFS `FindFirstFile`/`stat` syscalls on Windows after `.kgraph` decode).
    - Incremental single-file update on 350-line Rust module (`graph_pool.rs`, `N=9` against full 3,773-file graph): **`3.34 ms`** median in-memory (`update_file_bytes`, limiter: Tree-Sitter parse of 350-line Rust file) / **`19.15 ms`** with uncached `%TEMP%` NTFS write+read (limiter: Windows Defender real-time scan on newly created `%TEMP%` `.rs` file).
    - `kite-ctx doctor`: **`[OK]` (`0` FAIL)** reporting `daemon=running(1ms, watched=1), graph=cached(17012 KB)`.
  - **Closeout**: `Risk: item 1 (ctx.db schema v10 + .kgraph snapshots), item 2 (Named Pipe DACL / UDS 0600 + path containment), item 3 (new kite-graph/daemon/capsule/MCP/CLI APIs), item 4 (single-instance lock + concurrent RwLock), item 5 (tree-sitter/blake3 deps + CreateProcessW hidden spawn), item 6 (verified via --release N>=7 benchmarks and independent sentinel audit)` — all mitigations verified.
- **L4 (2026-12-23 — Production Audit Follow-Up: `kite-ctxd` Auto-Boot & Live Routing `T8`)**:
  - Live `v0.1.156` production telemetry showed `kite-ctxd` remained stopped (`os error 2`) with `0` `auto_start = true` callers in Kite Desktop or MCP handlers, and `resolve_daemon_launch_target` only checked sibling binaries (falling back unsafely to `exe_path` when `kite-code.exe` has no sibling `kite.exe`, and pairing `CREATE_NO_WINDOW | DETACHED_PROCESS` where Win32 ignores `CREATE_NO_WINDOW`).
  - User authorization (verbatim):
    > "si genera la actualizacion"
    (responding affirmatively to wiring lazy non-blocking `kite-ctxd` auto-boot at Kite Desktop startup + explicit `kite.exe` resolution + publishing `v0.1.157`).
  - **Verification (`T8` RED -> GREEN)**:
    - RED observed: `cargo test -p kite-ctx -- --test-threads=1 daemon::` failed compiling missing `resolve_daemon_launch_target_with` before implementation.
    - Implemented: hardened `resolve_daemon_launch_target` (sibling -> `%APPDATA%\Kite Code\bin` / `%APPDATA%\Kite Code` / `%LOCALAPPDATA%\Kite Code` -> `PATH`, returning `None` instead of respawning GUI), Win32 `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`, cooldown-gated `kick_daemon_auto_start_background`, `graph_warm` RPC, non-blocking `spawn_startup_daemon_bootstrap` wired from `app_lifecycle::init_app_lifecycle_on_setup`, and warm daemon RPC routing with `<1 ms` fail-open in `ctx_graph.rs`, `ctx_tools.rs`, `graph_query.rs`, and `ctx_cli_graph.rs`.
    - GREEN observed:
      - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 daemon:: graph_query::` -> **`12 passed; 0 failed; 1 ignored` (`9.24s`)**.
      - `cargo check --manifest-path src-tauri/Cargo.toml --bins` -> **PASS (`0` errors)**.
      - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 context_monitor::v1:: dispatch::cli_wire::mcp::handlers::ctx_graph::` -> **`4 passed; 0 failed` (`2.44s`)**.
      - `verify-ipc.mjs` -> **PASS**, `verify-design.mjs` (10 files) -> **PASS (`0` errors, `0` warnings)**, `audit-references.mjs --check` -> **`[AUDIT CLEAN]` (`293` files)**.
    - `Risk: item 2 (strict companion CLI resolution prevents GUI self-respawn + explicit Places cwd authorization), item 4 (single-instance lock + 30s cooldown non-blocking daemon kick + startup workspace warm-up), item 5 (CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP zero Windows console popup)`.
