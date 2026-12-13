# Remote Execution Host Targeting (Wave 2 — Host as a First-Class Dimension)

Objective: Make "where work runs" a first-class choice across Kite — `Local`, `Worktree`, or a paired `RemoteNode` — through one `ExecutionHost` seam built on the existing `dispatch::Port` trait. Subagents, the composer, roles, and the sidebar can then target a node, and threads can be handed off to a node or pulled back, without ever sending local filesystem paths across hosts.
Status: proposed. Branch: to be cut after `remote-nodes-hardening-and-parity` lands. Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code chat::subagents::`, `npx vitest run <touched files>`, `npm run verify:ipc`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: yes — `kite_subagent_run` (`dispatch/mcp.rs`) gains an optional `host` parameter, and role files/agent profiles gain `default_node_id`. Requires an `AGENT_CONTRACT_VERSION` bump in `agent_reconcile.rs`, a Doctor rule for unknown/unpaired node ids, bundled skill and dispatch-doc updates (`kite-dispatch` rules block), frontend catalog parity, and `npm run verify:agent-contracts`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Source: architecture audit of 2026-12-12 (`## Log` L1–L2). Behavior details are proposals; **Assumption** items need confirmation.

- **S1 — `ExecutionHost` seam (`dispatch/port.rs`, `dispatch_wire/protocol.rs`)**:
  - Finding: `Port` (`dispatch/port.rs:61-107`, implemented by `LivePort` and `FakePort`) is already the single seam for start/submit/read/stop. No subsystem is remote-aware today.
  - Behavior: Introduce `ExecutionTarget { Local, Worktree, RemoteNode { node_id, workspace_id } }` and an `ExecutionHost` implementation per target. `LocalHost` wraps `LivePort` + `kite_exec`; `WorktreeHost` adds provision/merge; `RemoteNodeHost` wraps `RemoteNodeStore::call_node_rpc` and the event subscription. `kite-exec` stays strictly local (no network code). Remote calls never hold sync locks across network RTT and always have bounded timeouts.
  - Checks: `dispatch::` tests driving all three hosts through `FakePort`/fake node sessions; a test that fails if a lock guard is held across a remote await (structural assertion or timeout test).

- **S2 — Remote subagents (`dispatch/mcp.rs`, `dispatch/cli_wire.rs`, `remote/rpc.rs`, `remote/client.rs`)**:
  - Finding: the server exposes `subagent.{list,send,stop}` but no `run`/`wait`.
  - Behavior: Add `subagent.run` and `subagent.wait` RPCs. `kite_subagent_run` and `kite dispatch run` accept optional `host: "<node-id>"` (`--host` on CLI). Omitting `host` keeps today's behavior exactly. Remote children appear in the parent's subagent dock with a node badge and stream through the same events.
  - Checks: RED test for `host` routing to a fake node; regression test that a call without `host` is byte-identical to the previous behavior; differential check on `kite dispatch run` without `--host`.

- **S3 — Workspace resolution across hosts (`remote/rpc.rs` `workspace.list`, new resolver)**:
  - Behavior: Local paths (`C:\...`) are never sent to a node. A local workspace maps to a node workspace by normalized git remote URL (+ branch). If the node lacks the repo, the user gets a "Clone on node" action instead of a failure (**Assumption**: clone uses the node's own git credentials and never local ones).
  - Checks: resolver unit tests (match by remote URL, mismatch error, no path leakage in serialized requests).

- **S4 — Host selector & role binding (`ChatComposer`, subagent/agent composers, `dispatch/role.rs`, `agents.rs`)**:
  - Behavior: Composers show a compact Host selector (`Local` + connected nodes, standard 28 px compact control). Role files and agent profiles accept `default_node_id` so roles like `linux-tester` or `heavy-builder` route to a node by default. Falls back to `Local` with a visible notice when the node is offline (**Assumption**: fallback rather than queueing).
  - Checks: Vitest for selector state; `dispatch::role` tests for `default_node_id` parsing; Doctor rule test for unknown node ids.

- **S5 — Remote threads in the main sidebar (`sidebar/`, `AppMainStage.tsx`)**:
  - Finding: `RemoteNodeWorkspaceView` lives in an isolated mode layer (`AppMainStage.tsx:810-827`); remote threads never appear in the sidebar tree or Command Center.
  - Behavior: Remote workspaces and threads appear in the main sidebar with a node badge (`vps-1 · repo`). Opening one uses the standard thread surface; `RemoteNodeWorkspaceView` remains as the node detail and admin view.
  - Checks: Vitest for sidebar grouping; Tier 3 visual check.

- **S6 — Handoff to node / Pull back**:
  - Behavior: "Continue on node" pushes the current branch (gated by existing push rules), creates a node thread seeded with a context summary (thread summary + linked ODD + project memory pointer), and links both threads. "Pull back" fetches the node branch into a local worktree and opens the diff for review; merging stays a user action. Hosts are crossed only through git (push/fetch or patch bundle), never through the filesystem.
  - Checks: integration test with a local bare repo acting as the shared remote; handoff record persisted on both threads.

- **S7 — Cost & receipts across hosts**:
  - Behavior: Remote RPC responses for runs include token/cost receipts, which merge into the local ledger and budgets with a `nodeId` attribution.
  - Checks: ledger merge unit test.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (dispatch Port contract), item 4 (async boundary/locks)`, route: `delegated`): `ExecutionTarget`/`ExecutionHost` + Local/Worktree/Remote hosts + tests.
- [x] **T2** (`S2`, Risk: `item 3 (MCP schema + CLI flag)`, route: `delegated`): `subagent.run`/`wait` RPCs, `host` param on MCP + CLI, lock-free `dispatch_wire` routing, contract bump (note: UI dock badge follows with T4/T5).
- [ ] **T3** (`S3`, Risk: `item 2 (credential boundary)`, route: `delegated`): Cross-host workspace resolver + "Clone on node".
- [ ] **T4** (`S4`, Risk: `item 3 (role file schema)`, route: `delegated`): Host selector + `default_node_id` + Doctor rule.
- [ ] **T5** (`S5`, Risk: `none`, route: `delegated`): Remote threads in the main sidebar.
- [ ] **T6** (`S6`, Risk: `item 2 (push gate), item 3 (thread link records)`, route: `delegated`): Handoff / Pull back.
- [ ] **T7** (`S7`, Risk: `none`, route: `delegated`): Cross-host receipts in the ledger.
- [ ] **T8** (`S1–S7`, Risk: `item 2, 3, 4`, route: `inline + independent verifier`): `verify:agent-contracts`, Tier 3 `verify:gate`, sanitizer, independent verifier, ODD update.

---

## Log

- **L1 (2026-12-12 — Verbatim request)**:
  > "Usando subagentes de Gemini 4 hidrogen. ¿Qué le analizas un poco la arquitectura? que tenemos actualmente. de... bueno toda la parte de la VPS, la arquitectura remota. Y bueno, quiero tener muchas ideas sobre cómo podemos integrarlo correctamente. Cómo podemos darle el mejor uso. Cuáles serían sus casos de uso. Em por ejemplo, para continuar proyectos, para desarrollar para tener subagentes, para todo básicamente, para toda la aplicación, ¿cuál sería los mejores casos de uso? Investiga esas cosas, en profundidad, y dame ideas"
- **L2 (2026-12-12 — Verbatim follow-up)**:
  > "Me gustaría dejar planteado las cosas que comentas, como ODDs o en bueno, básicamente actualización de la de las de los ODS que hicimos, para luego proceder con estos. Porque bueno, son cosas bastante lógicas las que me comentas."
- **L3 (2026-12-12 — Rationale)**: The integration-seams subagent found that no subsystem (subagents, swarm, routines, campaigns, terminal, browser discovery, background tasks) is remote-aware, and that `dispatch::Port` is the narrowest common seam. Doing this wave before the always-on wave avoids duplicating per-subsystem remote branches. Depends on `remote-nodes-hardening-and-parity` (S3 auth and S5 allowlist).
- **L4 (2026-12-13 — ExecutionHost VPS Dispatch Bridge S1–S3 backend landed)**:
  - Implemented `src-tauri/src/dispatch/execution_host.rs` (`ExecutionTarget`, `ExecutionHost`, `LocalHost`, `WorktreeHost`, lock-free `RemoteNodeHost`, credential-stripped Git remote URL workspace matching, and outbound local-path leak guard), `subagent.run`/`subagent.wait` + enriched `workspace.list` (`gitRemoteUrl`/`gitBranch`) in `src-tauri/src/remote/rpc.rs`, `call_node_rpc_with_timeout` in `src-tauri/src/remote/client.rs`, optional `host` / `--host` on `kite_subagent_run` (`dispatch/mcp.rs`, `dispatch/cli/parse_run.rs`, `dispatch/cli/docs.rs`), and pre-lock remote interception in `src-tauri/src/dispatch_wire/server.rs`. Keeping `T3` open for the interactive "Clone on node" UI action; `T4–T8` follow in Wave B.
