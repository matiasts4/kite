# KiteSpace Workspace Backend & Peer Awareness Integration

Objective: Integrate the standalone, Git-compatible `kite-space` open standard (`C:\Users\PC\Desktop\Proyectos\kite-space`) into Kite Code behind a pluggable `WorkspaceBackend` trait so `NativeGitBackend` (existing Git worktree flow) and `KiteSpaceWorkspaceBackend` (Zero-Copy / Warm Pool / Transactional Landing / Peer Awareness Levels 0-2) coexist cleanly with zero regressions.
Branch: `feat/linux-port-and-remote-nodes`.
Companion standalone repo & ODD: `C:\Users\PC\Desktop\Proyectos\kite-space` (`odd/tasks/kite-space-v1-standard.md`, `SPEC.md`).
Test runner:
- `cargo test --manifest-path C:\Users\PC\Desktop\Proyectos\kite-space\Cargo.toml`
- `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 workspace_backend::`
- `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::subagents::worktree::`
- `npm run verify:agent-contracts` (for K4)
- `npm run verify:gate -- --tier micro` / `npm run verify:gate`
Agent Impact:
- **K1-K3**: none — backend provisioning, env injection, and landing stay behind `WorkspaceBackend` without altering MCP tools, `agent_mind/`, autonomy policies, routines, ESTOP, or bundled skills.
- **K4**: applies — exposes Peer Awareness Levels 0-2 (Ambient Radar, compressed Peer Inspection via `kite-ctx`, Pre-Write/Pre-Land Overlap Guard) to subagents/swarms and requires updating bundled skills/templates (`src-tauri/src/agent_templates.rs`, `src-tauri/src/agent_mind/types.rs`), frontend catalog parity (`src/components/views/agents/agentTemplatesCatalog.ts`, `agentPresets.ts`), bumping `AGENT_CONTRACT_VERSION` in `src-tauri/src/agent_reconcile.rs`, and passing `npm run verify:agent-contracts`.
- **K5**: none — adds Desktop Tauri IPC and Settings/Swarm UI visibility only; does not alter MCP tools, `agent_mind/`, autonomy policies, routines, ESTOP, or bundled skills.
Does not change protected zones (full-height 3-column shell chrome, `WindowCaptionOverlay`, `StatusBar`).

## Specs

- **S1 — Standalone Decoupled Open Standard (`kite-space`)**:
  - Verbatim:
    > "Continuamos el diseño e implementación de un estándar abierto para workspaces agénticos, conciencia entre pares y aterrizaje transaccional sobre Git, 100% desligado de Kite pero con integración completa en Kite y coexistencia total con Git clásico."
    > "Nace desde el commit 1 como repo independiente hermano en `c:\Users\PC\Desktop\Proyectos\kite-<nombre>` (su propio `.git`, `SPEC.md`, JSON schemas, licencia abierta MIT/Apache-2.0, crate `core` + binario CLI + tests, con cero dependencias hacia `kite-code` o Tauri)."
    > "¿Qué tal algo, p.ej., como kiteSpace? ... Sería un repo independiente. Con ODDs, tal vez replicados. No lo sé, pueden quedar ODDs aquí y también en el otro repo, para que haya relación claramente. Eh, puedes continuar con todo."
  - Behavior: Independent sibling repository at `C:\Users\PC\Desktop\Proyectos\kite-space` delivering `SPEC.md`, JSON Schemas, dual MIT/Apache-2.0 license, `kite-space-core` library crate, `kite-space-cli` (`kite-space`) binary, harness docs, and full integration tests with zero dependencies on `kite-code` or Tauri.
  - Checks: `cargo test --manifest-path C:\Users\PC\Desktop\Proyectos\kite-space\Cargo.toml` passes and `Cargo.toml` contains zero references to `kite-code` or `tauri`.

- **S2 — Pluggable `WorkspaceBackend` Coexistence in Kite**:
  - Verbatim:
    > "Consumo dual: cualquier harness externo (Claude Code, Codex, Cursor, CI, terminal) lo consume vía CLI/JSON; Kite lo consume mediante un puerto/trait `WorkspaceBackend` donde coexisten `NativeGitBackend` (flujo Git actual intacto) y el nuevo backend estándar."
  - Behavior: `src-tauri/src/workspace_backend/` defines `WorkspaceBackend` with `NativeGitBackend` (default, 100% parity with `src-tauri/src/chat/subagents/worktree.rs`) and `KiteSpaceWorkspaceBackend` (selectable via config/env `KITE_WORKSPACE_BACKEND=kite_space`), routing subagents (`share|branch`), swarm workers/merge, campaigns, routines, and mandates cleanly while preserving `CARGO_TARGET_DIR` normalization and `git_passive_pool::mark_worktree_mutated`.
  - Checks: Unit + differential parity tests comparing `NativeGitBackend` and `KiteSpaceWorkspaceBackend` (dirty main checkout preserved, conflict keeps workspace intact, clean release/recycle).

- **S3 — Progressive Peer Awareness (Levels 0-2) in Swarms & Subagents**:
  - Verbatim:
    > "Política elegida: Advisory Radar + Claims blandos + Pull Progresivo en 3 niveles sobre el SQLite WAL compartido por `git commondir` (cero locks duros/deadlocks; arbitraje definitivo atómico en `land`): Nivel 0 — Ambient Radar (~150–300 tokens) ... Nivel 1 — Compressed Peer Inspection (pull bajo demanda) ... Nivel 2 — Pre-Write / Pre-Land Overlap Guard."
  - Behavior: When `KiteSpaceWorkspaceBackend` is active for parallel workers, expose Level 0 compact radar (<= 300 tokens), Level 1 read-only peer inspection (compressed with `kite-ctx` when large), and Level 2 overlap checks before write/land, wired cleanly into Kite's swarm/dispatch surface with full agent contract reconciliation.
  - Checks: Rust tests verifying <= 300-token radar budget, path-traversal guard, overlap detection, `npm run verify:agent-contracts`, and `npm run verify:gate`.

- **S4 — Desktop App Integration: Workspace Backend Settings, Probe Diagnostics & Live Swarm Peer Radar**:
  - Verbatim:
    > "Sí, bueno, la idea sería continuar integrando todas las partes que correspondan. Tanto la UI, interfaz, en el código."
    > "vamos completamente"
  - Behavior: Expose Tauri IPC (`get_workspace_backend_status`, `set_workspace_backend`, `get_workspace_peer_radar`, `prune_workspace_slots`) in `src-tauri/src/workspace_backend/ipc.rs`; add a modular Workspace Backend & Isolation card (`WorkspaceBackendSection.tsx`) inside **Settings -> Subagents** allowing users to toggle between `Native Git` and `KiteSpace`, inspect live `probe()` diagnostics (detected filesystem, physical strategy `cow-reflink|overlayfs|warm-pool|plain-worktree`, package managers, active transactions, warm pool slot counts, `KITE_WORKSPACE_BACKEND` env override banner, and one-click warm-slot prune/refresh); and surface a compact live **Peer Radar** panel (`SwarmPeerRadarPanel.tsx`) inside `SwarmBoardInspector` showing active backend, peer transactions (`tx_id`, agent, intent, touched files, soft claims), and real-time overlap warnings.
  - Checks: Rust IPC unit tests (`workspace_backend::ipc::tests`), Vitest unit tests (`WorkspaceBackendSection.test.tsx`, `SwarmPeerRadarPanel.test.tsx`, `SubagentsTab.test.tsx`, `SwarmBoardInspector.test.tsx`), `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, and `node .kite/sanitizer/audit-references.mjs --check`.

## Tasks

- [x] **K1** (`S2`, Risk: `item 3 (Shared Contracts — worktree.rs callers across subagents/swarms)`, route: `inline`): Introduce `src-tauri/src/workspace_backend/` defining `WorkspaceBackend` + `NativeGitBackend` wrapping `worktree.rs`, and route subagent + swarm provisioning/merge/cleanup through the trait with `NativeGitBackend` as default and zero behavior drift. *(Verified: `cargo test --bin kite-code -- --test-threads=1 workspace_backend:: chat::subagents::worktree:: chat::subagents::spawn::tests::` — 22/22 PASS)*
- [x] **K2** (`S2`, Risk: `item 3, item 4, item 5 (Shared Contracts, WAL Concurrency, Cargo.toml dep + Windows hidden exec)`, route: `inline`): Add `kite-space-core` path dependency to `src-tauri/Cargo.toml`, implement `KiteSpaceWorkspaceBackend` behind `KITE_WORKSPACE_BACKEND` / persisted `workspaceBackend` `app_state` key, propagate workspace env (`CARGO_TARGET_DIR`, `KITE_SPACE_TX_ID`) in `chat/runtime/spawn.rs`, trigger `git_passive_pool::mark_worktree_mutated` on working-tree landings, and prove parity with differential tests. *(Verified: `differential_parity_subagent_provision_land_and_conflict_preservation` PASS across both backends)*
- [x] **K3** (`S2`, Risk: `item 3, item 4 (Campaigns/Routines/Mandates integration concurrency)`, route: `inline`): Wire `KiteSpaceWorkspaceBackend` `ref-commit` atomic landing support for Campaigns (`auto/evolve-*` -> `kite/integration`), Routines (`auto/routine-*`), and Mandates (`mandate/*`) without mutating the main checkout, backed by concurrent integration tests. *(Verified: `kite_space_backend_integration_ref_commit_and_peer_awareness` PASS + `mandates.rs` helpers cleanly modularized below baseline)*
- [x] **K4** (`S3`, Risk: `item 2, item 3, item 6 (Path-traversal guard, MCP/agent contract surface, verification gates)`, route: `inline`): Wire Peer Awareness Levels 0-2 (Ambient Radar injection, `kite-ctx`-compressed Peer Inspection, Overlap Guard) into Kite's swarm/dispatch MCP & runtime, update bundled skills/templates (`workspace-hygiene` v3) + frontend catalog parity + `AGENT_CONTRACT_VERSION` (v21), and run `npm run verify:agent-contracts`, `verify:ipc`, `verify:design`, `audit-references.mjs`, `tsc --noEmit`, `AgentTemplatesGallery.test.tsx`, and `agent_templates::` tests. *(Verified: `verify:agent-contracts` PASS, `verify:ipc` PASS, `verify:design` 0 errors, `audit-references` CLEAN, `tsc` PASS, `AgentTemplatesGallery.test.tsx` 9/9 PASS, `agent_templates::` 11/11 PASS, `verify:quality:test` 46/46 PASS)*
- [ ] **K5** (`S4`, Risk: `item 3, item 6 (New Tauri IPC surface + Settings & Swarm UI integration + quality gates)`, route: `inline`): Add `src-tauri/src/workspace_backend/ipc.rs` (`get_workspace_backend_status`, `set_workspace_backend`, `get_workspace_peer_radar`, `prune_workspace_slots`), typed frontend IPC `src/lib/ipc/workspaceBackend.ts`, Settings -> Subagents `WorkspaceBackendSection.tsx` (toggle + live probe + pool prune), Swarm Inspector `SwarmPeerRadarPanel.tsx` (live peer transactions, soft claims, overlap alerts), unit tests, and full static/unit/visual verification.

## Log

- **L1 (2026-12-22)**:
  > "Continuamos el diseño e implementación de un estándar abierto para workspaces agénticos, conciencia entre pares y aterrizaje transaccional sobre Git, 100% desligado de Kite pero con integración completa en Kite y coexistencia total con Git clásico."
- **L2 (2026-12-22)**:
  > "Mm, ok, las, eh, propuestas no están mal, pero, a ver. La de Bey no me gusta mucho. ¿Qué tal algo, p.ej., como kiteSpace? Bueno, no sé, tiene que ser, que ser eso, pero. Algo similar. Lo de Workspace, eh, diría que sí es muy genérico y también se tiende a confundir, como p.ej. con una. Eh, virtual machine. Por WSL. Se confunde un poco. Eh, con respecto a lo demás, el planteamiento y demás, sí me parece correcto. Lo que tenemos que definir bien es el nombre. Eh, o sea, lo que tenemos que definir es el nombre, pero es lo de menos, de hecho. Eh, me parece que deberíamos continuar con todo realmente. Sería un repo independiente. Con ODDs, tal vez replicados. No lo sé, pueden quedar ODDs aquí y también en el otro repo, para que haya relación claramente. Eh, puedes continuar con todo."
- **L3 (2026-12-23)**: Completed Track A (`T1–T5` committed at `cb91b6e` in `C:\Users\PC\Desktop\Proyectos\kite-space`, 10/10 workspace tests PASS) and Track B (`K1–K4` in `kite`, 22/22 workspace/worktree/spawn/MCP tests, 11/11 `agent_templates` tests, 9/9 `AgentTemplatesGallery` tests, 46/46 `verify:quality:test`, `tsc --noEmit`, `verify:agent-contracts`, `verify:ipc`, `verify:design` 0 errors, and `audit-references` CLEAN). Kept `SubagentSettings` untouched by storing `workspaceBackend` in its own `app_state` key (`workspaceBackend`) + `KITE_WORKSPACE_BACKEND` env override, and extracted `chat/swarm/merge_and_peer.rs`, `dispatch/cli/parse_peer.rs`, `chat/subagents/spawn_tests.rs`, and `chat/runtime/spawn_tests.rs` (graduating `chat/subagents/spawn.rs` below 1,000 lines).
- **L4 (2026-12-23)**:
  > "Sí, bueno, la idea sería continuar integrando todas las partes que correspondan. Tanto la UI, interfaz, en el código. Bueno, también estuvimos trabajando en, eh, mejoras para kitectx Para que estas mejoras se vean involucradas con algunas cosas que podríamos hacer. Eh, con lo que estuvimos desarrollando recientemente, así que bueno, quiero que averigües qué cosas deberíamos llegar a modificar de esta, eh, este compresor de contexto completamente. Porque bueno, es bastante grande el ODD que estamos haciendo. Tal vez incluso se requiera esperar a que termine para llegar a hacer estas modificaciones."
  > "vamos completamente"
  - Opened companion planned bridge ODD `odd/tasks/kite-space-and-kite-ctx-bridge.md` (deferred until active `kite-ctx` P2/P3 close) and added `S4` + `K5` for full Desktop UI & IPC integration.
