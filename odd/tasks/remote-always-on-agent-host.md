# Remote Always-On Agent Host (Wave 3–4)

Objective: Turn a paired Remote Node into the always-on home for long-running work — routines, campaigns, terminals, and previews running on the node — with native config/skill sync, hard budgets and circuit breakers, robust multi-hour event delivery, and an offline outbox. Wave 4 (multi-host swarms, lightweight server binary, shared team nodes) is captured as deferred specs.
Status: in-progress. Branch: `feat/linux-port-and-remote-nodes` (in-place per builder instruction to avoid disturbing parallel threads). Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code routines::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_campaigns::`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core`, `npx vitest run <touched files>`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: yes — routine and campaign records gain `nodeId` (routine cadences/modes are unchanged), and budget/circuit-breaker policy becomes part of the autonomy contract. Requires an `AGENT_CONTRACT_VERSION` bump, reconciliation for existing routines (`nodeId: null` = local), Doctor rules for orphaned node ids, and `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Source: architecture audit of 2026-12-12 (`## Log` L1–L2). Behavior details are proposals; **Assumption** items need confirmation.

- **S1 — Routines on a node (`routines.rs`, `RoutineEditorDrawer.tsx`)**:
  - Finding: `routine.{list,run,toggle}` already exist server-side; `routines.rs:5166` only needs a remote branch before `create_thread`.
  - Behavior: A routine can target `nodeId`. The schedule is owned by the node (so it fires while the laptop sleeps), and the desktop mirrors status and results. Zero-token prechecks run on the node.
  - Checks: `routines::` tests for remote dispatch and `nodeId: null` back-compat.

- **S2 — Campaigns on a node (`agent_campaigns/`)**:
  - Behavior: A campaign can target `nodeId`, and slices run in node worktrees. Accept/reject flows pull results back through git (per `remote-execution-host-targeting` S6). Digests and `Needs You` items surface on desktop and mobile.
  - Checks: `agent_campaigns::` tests with a fake node.

- **S3 — Remote terminal (`remote/rpc.rs`, new `terminal.*` family, `RemoteNodeWorkspaceView`)**:
  - Finding: there is no `terminal.*` RPC; any shell access needs SSH.
  - Behavior: `terminal.{start,write,resize,kill}` + an output stream over the existing WS. A Terminal tab appears in the node view. Requires the `steer` scope or higher (see hardening S4), and node ESTOP kills all remote PTYs.
  - Checks: `remote::` PTY round-trip test (echo), scope test, ESTOP kill test.

- **S4 — Node previews in the RightDock browser (`remote/preview_proxy.rs`, `kite-browser-core/src/discovery.rs`)**:
  - Finding: discovery only probes loopback (`discovery.rs:235-316`).
  - Behavior: Dev servers detected on the node appear in RightDock browser discovery through the authenticated preview proxy, labelled with the node badge. Multiple branches can run side by side on named routes.
  - Checks: `kite-browser-core` test for host-parameterized discovery; proxy route test.

- **S5 — Native config sync v2 (`remote/config_sync.rs`)**:
  - Findings: merge has no timestamps or conflict detection and no `replace` mode; skills, rules, and MCP configs are synced out of band by a gitignored script.
  - Behavior: Sync covers agents, routines, skills, rules, and MCP server definitions, with per-item content checksums. Drift is detected and shown per node ("3 skills differ"). Conflicts present both versions for an explicit choice. Secrets are never synced; nodes hold their own credentials. Replaces the out-of-band dotfiles script.
  - Checks: `config_sync::` tests for checksum drift, conflict surfacing, and secret exclusion.

- **S6 — Budgets & circuit breakers for unattended runs (`routines.rs`, `agent_campaigns/`, ledger)**:
  - Behavior: Per-node and per-routine/campaign budgets (tokens, wall time, runs per day). Reaching a budget pauses the run and creates one `Needs You` item. N identical consecutive failures trip a circuit breaker (**Assumption**: N = 3). Defaults are conservative and editable.
  - Checks: unit tests for budget pause and breaker trip; shared with `agents-v5-intent-and-learning-loop` S9 (one implementation, two consumers).

- **S7 — Multi-hour event robustness (`remote/events.rs`, `remote/server.rs`)**:
  - Findings: `run_thread_watcher` polls `live_turns` every 120 ms (`events.rs:627-930`); the broadcast bus holds 512 slots (`events.rs:9`) and slow consumers get `gateway.resync_required`.
  - Behavior: Turn updates are event-driven. Each subscriber gets a cursor over a bounded persistent event log, so a phone that sleeps through a swarm run resumes from its cursor instead of a full resync.
  - Checks: `remote::` tests for cursor resume after simulated sleep and for zero idle CPU wakeups (no polling with zero subscribers).

- **S8 — Client offline outbox (`remote/client.rs`)**:
  - Finding: RPCs fail immediately while reconnecting (`client.rs:1372-1379`).
  - Behavior: Idempotent user intents (`thread.send` with `clientMessageId`, `thread.queue`, approvals) are queued in a bounded outbox and replayed on reconnect. Non-idempotent calls still fail fast. Queued items are visible in the UI.
  - Checks: unit test for replay dedupe via `clientMessageId`.

- **S9 — Remote Node Version Awareness, Safe `git pull` & Audited Node Self-Update (`remote/rpc.rs`, `remote/client.rs`, `RemoteWorkspaceHeader.tsx`, `RemoteOverviewPane.tsx`)**:
  - Verbatim:
    > "puedes verificar contra VPS, las versiones, hacer los push necesarios, luego en la VPS, claramente hay que hacer como. El pull, o. No sé cuál es el flujo que tenemos para eso, pero deberíamos tener algo. Si no, también hay que agregarlo como desarrollo."
  - Behavior:
    - Compare Desktop `appVersion` against each paired node's live `appVersion` (`system.bootstrap` / `/api/v1/health`) and show a quiet version-drift badge (`v0.1.123 → v0.1.129`) in `RemoteWorkspaceHeader` and `RemoteOverviewPane`.
    - Add allowlisted `workspace.git_fetch` and `workspace.git_pull` (`--ff-only`, rejecting dirty trees cleanly with actionable status) RPCs so Desktop and Argos can pull newly pushed branches onto any remote workspace without manual SSH.
    - Add an `admin`-scoped `system.node_update` flow (check remote git ref/build status, run safe pull + release build or verified binary swap, verify `/api/v1/health`, trigger graceful `systemd` restart, and auto-reconnect Desktop WS) behind an explicit confirmation action in `RemoteOverviewPane`.
  - Checks: `remote::` tests for `workspace.git_fetch`/`git_pull` (clean fast-forward, dirty-tree rejection, scope enforcement) and `system.node_update` authorization + status lifecycle; Vitest for version-drift badge and pull/update controls in `RemoteNodeWorkspaceView.test.tsx`.

- **S10 — Deferred (Wave 4)**: multi-host swarm workers (`node_id` per worker in `SwarmCommand::Add`, board stays on the coordinator, merges through git); a lightweight headless server artifact without GUI/WebKitGTK (`linux-port-and-remote-nodes` S3 promised a `kite-server` binary that does not exist; today it is `kite-code --server`); shared team nodes with per-user workspaces (depends on hardening S4 scopes); a private inference node on the tailnet for cheap background tasks. Each needs its own go-ahead before tasks are opened.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (routine record field), item 3 (routine contract)`, route: `delegated`): Routines with `nodeId` & `budgetPolicy` (`routines.rs` + SQLite `routine_runs.node_id` migration + `kite_routine` `node_id` + `RoutineEditorDrawer`/`RoutineCard`/`RoutinesView` UI).
- [x] **T2** (`S2`, Risk: `item 3 (campaign contract)`, route: `delegated`): Campaigns with `nodeId` & `budgetPolicy` (`agent_campaigns/mod.rs` + remote dispatch seam + `kite_campaign`/`parse_cmd`/`main.rs` CLI wiring + tests).
- [x] **T3** (`S3`, Risk: `item 2 (remote shell access), item 4 (PTY lifecycle)`, route: `delegated`): `terminal.{start,write,resize,kill}` RPCs + WS `terminal.output`/`terminal.exit` streaming + ESTOP kill (`a98cd5f`) + Desktop `RemoteTerminalPane` tab wired into `RemoteNodeWorkspaceView` & `RemoteWorkspaceHeader` + Vitest verified.
- [x] **T4** (`S4`, Risk: `item 2 (proxy auth)`, route: `delegated`): Host-parameterized discovery & authenticated preview-proxy URL merging in `kite-browser-core/src/discovery.rs` (`33/33` tests) + `remote_node_list_previews` IPC + RightDock `BrowserView`/`BrowserServersPopover` node & branch badges (`24/24` Vitest).
- [x] **T5** (`S5`, Risk: `item 1 (config overwrite), item 2 (secret exclusion)`, route: `delegated`): Config sync v2 engine (`5d02b01`) + live filesystem store wiring for `skills` (`skills/<slug>/SKILL.md` + per-agent skills), `rules` (`rules/*.md` with traversal guard), and `mcp_servers` (`mcp-servers.json` preserving local secrets/headers/commands) verified with live round-trip Rust tests.
- [x] **T6** (`S6`, Risk: `item 3 (shared budget policy)`, route: `delegated`): Shared `BudgetGuardStore` & `UnattendedBudgetPolicy` (`remote/budgets.rs`: daily tokens/runs/wall-time caps, UTC rollover, N=3 normalized circuit breaker, deduplicated `Needs You` item with `gateKind: "budget_or_breaker_paused"`) wired into both `routines.rs` and `agent_campaigns/mod.rs` + `budgets.status` RPC.
- [x] **T7** (`S7`, Risk: `item 4 (event ordering/cursors)`, route: `delegated`): Bounded cursored event ring (`EVENT_LOG_CAPACITY = 4096`) + `events.replay` RPC + event-driven `tokio::sync::Notify` watchers with zero idle CPU wakeups when 0 subscribers are connected (`remote/events.rs`) + `useRemoteNodeSession` cursor replay on reconnect.
- [x] **T8** (`S8`, Risk: `item 4 (replay ordering)`, route: `delegated`): Bounded per-node offline outbox (`MAX_OUTBOX_PER_NODE = 64`) in `remote/client.rs` queuing idempotent RPCs (`thread.send`/`queue`/`approve`/`respond_input`) with `clientMessageId` dedupe + FIFO replay on reconnect + fast-fail for non-idempotent RPCs + header outbox badge.
- [x] **T9** (`S9`, Risk: `item 2 (admin-scoped node update & git pull), item 3 (additive workspace.git_pull & system.node_update RPCs), item 5 (remote service restart)`, route: `inline`, commit: `79197e7`): Version-drift indicator, safe `workspace.git_fetch`/`git_pull`, and audited `system.node_update` flow with Desktop Tauri IPC + UI confirmation controls + EN/ES i18n + Vitest & Rust tests verified on Windows (`remote::`, `RemoteNodeWorkspaceView.test.tsx`, `remote.test.ts`, `tsc`, `verify:ipc`, `verify:design --strict`, `audit-references`).
- [ ] **T10** (`S1–S9`, Risk: `item 2, 3, 4, 5`, route: `inline + independent verifier`): Post-merge Tier 3 Desktop CDP visual gate, live Ubuntu VPS verification, independent verifier, and final ODD closure.

---

## Log

- **L1 (2026-12-12 — Verbatim request)**:
  > "Usando subagentes de Gemini 4 hidrogen. ¿Qué le analizas un poco la arquitectura? que tenemos actualmente. de... bueno toda la parte de la VPS, la arquitectura remota. Y bueno, quiero tener muchas ideas sobre cómo podemos integrarlo correctamente. Cómo podemos darle el mejor uso. Cuáles serían sus casos de uso. Em por ejemplo, para continuar proyectos, para desarrollar para tener subagentes, para todo básicamente, para toda la aplicación, ¿cuál sería los mejores casos de uso? Investiga esas cosas, en profundidad, y dame ideas"
- **L2 (2026-12-12 — Verbatim follow-up)**:
  > "Me gustaría dejar planteado las cosas que comentas, como ODDs o en bueno, básicamente actualización de la de las de los ODS que hicimos, para luego proceder con estos. Porque bueno, son cosas bastante lógicas las que me comentas."
- **L3 (2026-12-12 — Rationale)**: Budgets (S6) must land before or with S1/S2, because unattended loops without hard caps are the main cost risk the industry survey flagged. Depends on `remote-execution-host-targeting` (S1, S6).
- **L4 (2026-12-13 — Remote Node Pull / Version / Self-Update Flow added as S9 / T9)**:
  > "La parte de la wave tres me parece bastante, bastante acorde y muy coherente. Es algo que sí tenemos que trabajar sí o sí."
  > "puedes verificar contra VPS, las versiones, hacer los push necesarios, luego en la VPS, claramente hay que hacer como. El pull, o. No sé cuál es el flujo que tenemos para eso, pero deberíamos tener algo. Si no, también hay que agregarlo como desarrollo."
  - Audited `src-tauri/src/remote/rpc.rs` and `client.rs`: confirmed `appVersion` is reported by `system.bootstrap`, but no `workspace.git_pull`, version-drift comparison UI, or `system.node_update` RPC exists yet. Added `S9`/`T9` to close this operational gap alongside Wave 3 Always-On capabilities.
- **L5 (2026-12-13 — S9 backend RPCs landed & hardened)**:
  - Implemented allowlisted `workspace.git_fetch`, `workspace.git_pull` (`--ff-only`, rejecting dirty trees, unregistered paths, and git flag/argument injection via configured-remote + branch allowlist + `--`), and `admin`-scoped `system.node_update` (`status` / `pull_and_check`), verified by `s9_workspace_git_fetch_pull_and_system_node_update`. Keeping `T9` open until Desktop version-drift badge and pull/update UI controls land in Wave B.
- **L6 (2026-12-13 — Wave B on Ubuntu 24.04 VPS, branch `feat/macro-wave-b-vps-always-on`)**:
  - **T3 (`a98cd5f`)**: Added `terminal.{start,write,resize,kill}` (`Steer` scope, `DesktopAllowed`) in `src-tauri/src/remote/rpc.rs` + `src-tauri/src/remote/terminal.rs`, event-driven WS `terminal.output`/`terminal.exit` hooks in `src-tauri/src/terminal/lifecycle.rs`, and `kill_all_remote_terminals` in `src-tauri/src/estop.rs`. Added 3 Rust tests (`s3_remote_terminal_pty_echo_resize_and_kill_round_trip`, `s3_remote_terminal_enforces_steer_scope`, `s3_remote_terminal_estop_kills_all_remote_ptys_and_blocks_new_ones`).
  - **T5 (`5d02b01`)**: Upgraded `src-tauri/src/remote/config_sync.rs` (and optional `resolutions` param in `config.apply`) with canonical per-item SHA-256 checksums, `compute_config_drift` (`"N items differ"` + per-category summary), explicit `ConfigSyncConflict` surfacing with `KeepLocal`/`UseRemote` resolution, and secret exclusion across agents, routines, skills, rules, and MCP server definitions. Verified with 6 `config_sync::tests`.
  - **T9 (`79197e7`)**: Added Desktop Tauri commands (`remote_node_git_fetch`, `remote_node_git_pull`, `remote_node_update`) registered in `src-tauri/src/main.rs`, typed wrappers in `src/lib/ipc/remote.ts`, session actions in `src/hooks/useRemoteNodeSession.ts`, quiet version-drift badge (`vX → vY`) in `RemoteWorkspaceHeader.tsx` and `RemoteOverviewPane.tsx`, explicit inline confirmation controls for git pull / node update, EN/ES i18n parity, and Vitest coverage in `RemoteNodeWorkspaceView.test.tsx` + `src/lib/ipc/remote.test.ts`. Also fixed `git init --bare -b main` portability in `s9_workspace_git_fetch_pull_and_system_node_update`.
  - **Observed verification**: `CARGO_BUILD_JOBS=4 cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::` -> **90 passed, 0 failed**; `node scripts/quality/verify-ipc.mjs` -> PASS (0 new broken IPC contracts); `node scripts/quality/verify-design.mjs` -> PASS (0 errors, 0 warnings); EN/ES i18n parity check -> PASS (188/188 keys). `[NEEDS LOCAL VERIFICATION]`: `npx vitest run src/components/views/remote/RemoteNodeWorkspaceView.test.tsx src/lib/ipc/remote.test.ts`, `npx tsc --noEmit`, and `node .kite/sanitizer/audit-references.mjs --check` (`node_modules` and gitignored `.kite/sanitizer` are not present on the VPS).
- **L7 (2026-12-13 — Full Wave 3 implementation kick-off in-place on `feat/linux-port-and-remote-nodes`)**:
  > "Sí, claro, creo que utilizamos los ODDs, creo que pasemos a implementar en su totalidad todo esto. A ver, el cambio de rama, no sé exactamente, diría que no, porque bueno, hay agentes trabajando actualmente. Y si es que cambiamos la rama, se perdería algunos cambios. Entonces, mantente la estamos actual y desarrolla en su totalidad. Puedes utilizar muchos subagentes en paralelo, con tal de que sea un poco más rápido. Eh, utiliza Gemini 4 hydrogen para estos subagentes."
  - Executing remaining Wave 3 tasks (`T1` routines `nodeId`, `T2` campaigns `nodeId`, `T3` Desktop Terminal tab UI, `T4` RightDock remote previews, `T5` live `config_sync` store wiring, `T6` shared budgets & circuit breakers, `T7` event-driven cursored event log, `T8` client offline outbox) in parallel disjoint waves alongside `remote-execution-host-targeting` (`T3–T8`).
- **L8 (2026-12-13 — Observed verification for T1–T8 on `feat/linux-port-and-remote-nodes`)**:
  - `cargo test --manifest-path src-tauri/Cargo.toml -p kite-browser-core`: **33 passed, 0 failed**.
  - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ...`: **149/149 passed, 0 failed** across `remote::{host_profile,thread_transfer,budgets,receipts,events,config_sync,tests,client::tests}`, `routines::`, `agent_campaigns::`, `agent_reconcile::`, `dispatch::`, `dispatch_wire::`, and `chat::runtime::turn::`.
  - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (exit 0).
  - `npx tsc --noEmit` (**0 errors**) + `npm run build:vite` (**7,336 modules**).
  - `npx vitest run` (12 files): **12/12 files, 110/110 tests passed**.
  - `verify:ipc` (**PASS**), `verify:agent-contracts` (**PASS**), `verify:design` (**0 blocking errors**), `audit-references.mjs --check` (**[AUDIT CLEAN]**).
  - Keeping **T10** open for post-merge live VPS + Tier 3 Desktop CDP visual gate & Independent Verifier.
