# Remote Node Desktop Execution Surface (`kite-remote/v1` Live Workspace)

Objective: Allow Kite Code Desktop users to interactively operate any paired BYO Remote Node (`kite-remote/v1`) directly inside the desktop main stage — browsing remote workspaces, agents, and threads, streaming live agent runs, creating/sending prompts, resolving HITL approvals, and inspecting remote git diffs — multiplexed over the existing persistent WebSocket session with zero hardcoded hosts, zero idle polling, and zero modifications to the protected `TitleBar.tsx` mode switcher.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `npx vitest run src/lib/ipc/remote.test.ts src/hooks/useRemoteNodes.test.ts src/hooks/useRemoteNodeSession.test.ts src/components/views/remote/RemoteNodeWorkspaceView.test.tsx src/components/views/settings/RemoteTab.remoteNodes.test.tsx src/components/sidebar/RemoteNodePill.test.tsx src/components/sidebar/SidebarFooter.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — reuses existing `kite-remote/v1` RPC methods and persistent WebSocket transport without altering agent MCP tool schemas, `agent_mind/` prompt compilation contracts, autonomy/tool policies, routines, ESTOP contracts, or bundled skill definitions.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Multiplexed `remote_node_rpc` Proxy & Live Event Forwarding (`src-tauri/src/remote/client.rs`, `mod.rs`, `main.rs`)**:
  - Verbatim:
    > "si claro comencemos a definir y a realizar, para nuesto caso tu configurarias con nuestra vps pero no dbee que dar harcodeado"
  - Behavior:
    - Extend `RemoteNodeStore` in `src-tauri/src/remote/client.rs` to register an RPC command channel (`mpsc::UnboundedSender<PendingRpcCommand>`) per active persistent WebSocket session (`run_persistent_session`):
      - Multiplex concurrent client RPC requests over the already-open persistent WebSocket session (`Authorization: Bearer <token>`), matching responses by unique `"rpc-<seq>"` request IDs with a bounded `30s` timeout and failing in-flight callers cleanly if the socket drops or disconnects.
      - When no live persistent session is currently open for the target node, fall back cleanly to a single authenticated WebSocket RPC round-trip (returning a redacted error if the node has no token or rejects auth with `401`).
    - Enforce an explicit Rust allowlist `is_allowed_remote_rpc_method(method: &str)` covering operational `kite-remote/v1` methods (`system.ping`, `system.bootstrap`, `workspace.{list,branches,changes,file_diff,file_preview}`, `thread.{list,load,create,send,cancel,configure,approve,respond_input,mark_read,subscribe,unsubscribe}`, `agent.{list,playbooks.list,playbooks.run,suggestions.list,suggestions.accept,suggestions.dismiss,items.list,items.answer}`, `subagent.{list,send,stop}`, `swarm.{state,post,kill}`, `campaign.{list,digest,start,pause,resume,proposal.approve,slice.accept,slice.reject}`, `context.summary`, `roadmap.snapshot`, `project_memory.{context,search}`, `provider.models`, `config.{snapshot,apply}`) and rejecting unknown/disallowed methods before hitting the network.
    - Forward server-pushed `kite-remote/v1` `"event"` frames from `run_persistent_session` to the Desktop frontend via `crate::host_events::emit_gui_event("remote:node-event", &RemoteNodeEventEnvelope { node_id, event, seq, ts, payload })` with zero frontend polling.
    - Register additive Tauri IPC command `remote_node_rpc(node_id: String, method: String, params: Option<Value>) -> Result<Value, String>` in `src-tauri/src/remote/client.rs`, re-export in `src-tauri/src/remote/mod.rs`, and wire in `src-tauri/src/main.rs` (`generate_handler![]`).
  - Checks: Rust unit tests in `remote::client::tests` verifying allowlist rejection, secret redaction, multiplexed RPC over a live persistent WS session without opening extra WS connections, live `"event"` forwarding, and clean in-flight cancellation on `disconnect_node`.

- **S2 — Typed Remote Execution Client, Event Bus Navigation & Reactive Session Hook (`src/lib/ipc/remote.ts`, `src/lib/remoteNodeNav.ts`, `src/hooks/useRemoteNodeSession.ts`)**:
  - Behavior:
    - Add `callRemoteNodeRpc`, `onRemoteNodeEvent`, `RemoteNodeEventEnvelope`, and typed operational helpers (`remoteNodeBootstrap`, `remoteNodeListThreads`, `remoteNodeLoadThread`, `remoteNodeCreateThread`, `remoteNodeSendMessage`, `remoteNodeCancelThread`, `remoteNodeApprove`, `remoteNodeWorkspaceBranches`, `remoteNodeWorkspaceChanges`, `remoteNodeFileDiff`) in `src/lib/ipc/remote.ts`.
    - Create `src/lib/remoteNodeNav.ts` exposing `OPEN_REMOTE_WORKSPACE_EVENT`, `CLOSE_REMOTE_WORKSPACE_EVENT`, `openRemoteWorkspace`, and `closeRemoteWorkspace` (matching `marketplaceNav.ts` / `settingsNav.ts` zero-prop-drilling navigation pattern).
    - Create `src/hooks/useRemoteNodeSession.ts` managing live state for any selected `nodeId` (100% generic — zero hardcoded node IDs/URLs): loads `system.bootstrap` + `thread.list`, subscribes to selected thread via `thread.load({ subscribe: true, tailItems: 120 })`, reacts to `onRemoteNodeEvent` push frames (`thread.delta`, `thread.item`, `thread.summary_updated`, `thread.finished`, `thread.approval_required`, `approval.requested`, `approval.resolved`) in real time, and exposes workspace/thread/approval/diff actions.
  - Checks: Vitest tests in `src/lib/ipc/remote.test.ts` and `src/hooks/useRemoteNodeSession.test.ts` verifying typed RPC invocation, streaming event updates, approval resolution, and cleanup on unmount.

- **S3 — Full-Stage Remote Node Workspace View & Entry Points (`RemoteNodeWorkspaceView`, `RemoteNodePill`, `RemoteTab`, `AppMainStage`, `App.tsx`)**:
  - Behavior:
    - Create `src/components/views/remote/RemoteNodeWorkspaceView.tsx` (with clean subcomponents and dedicated semantic stylesheet `src/components/views/remote/remote-workspace.css` backed by `visual-language.css` tokens — never uncompiled Tailwind utility classes — adhering strictly to `AGENTS.md` §1–§2: `--control-radius` 8px, `--card-radius` 12px, `--vl-control-md` 32px / `--vl-control-sm` 26px / `--control-row` 28px heights, zero arbitrary pixel radii/heights, zero raw `<select>`):
      - **Header Bar**: Generic node switcher across all configured nodes from `useRemoteNodes()`, live status dot + latency badge, remote Git branch chip + 1-click copy `git fetch && git checkout <branch>` helper, **Sync Config (Merge)** button, **Manage Nodes** button (`openSettingsTab('remote')`), and **Back to Local** button.
      - **Left Rail**: Remote workspace filter pills (`All` + remote workspaces from bootstrap), **New Thread** inline creator (workspace + provider/agent pills), and remote thread list showing live run indicator, pending approval dot, and changed files badge.
      - **3 Sub-Tabs**:
        1. **Thread**: Live message transcript (user/assistant/tool/error items + live streaming delta preview), inline HITL approval bar (`Allow Once`, `Allow Session`, `Deny`) when awaiting approval, and prompt composer (`Send` / `Stop`).
        2. **Approvals**: Consolidated inbox of all pending approvals on the remote node with 1-click decision actions and jump-to-thread.
        3. **Changes**: Remote workspace changed/untracked files (`workspace.changes`) + monospace unified diff viewer (`workspace.file_diff`) + copyable local Git pull hint.
    - Add 1-click **Open Workspace** action on each node card in `src/components/sidebar/RemoteNodePill.tsx` and `src/components/views/settings/RemoteTab.tsx` (and route `RemoteNodePill` "Manage Remote Nodes" straight to `openSettingsTab('remote')`).
    - Wire `OPEN_REMOTE_WORKSPACE_EVENT` / `CLOSE_REMOTE_WORKSPACE_EVENT` cleanly into `src/App.tsx` and `src/components/app/AppMainStage.tsx` (lazy-loaded `mode-layer`, keeping local `CodeWorkspace` and `ChatView` mounted hidden so switching `Local <-> Remote` never kills local terminals; zero changes to `TitleBar.tsx`).
    - Bilingual EN/ES strings in `src/lib/i18n/messages/remoteWorkspace.ts` (and additive labels in `sidebarNavigation.ts` / `settingsRuntime.{en,es}.ts`), passing `i18n.test.ts` 100% parity check.
  - Checks: Vitest tests in `src/components/views/remote/RemoteNodeWorkspaceView.test.tsx`, `src/components/sidebar/RemoteNodePill.test.tsx`, `src/components/views/settings/RemoteTab.remoteNodes.test.tsx`, `src/components/sidebar/SidebarFooter.test.tsx`, and `src/lib/i18n/i18n.test.ts`; `verify:ipc`, `verify:design`, `audit-references.mjs --check`.

- **S4 — Non-Hardcoded Local Runtime Pairing Helper (`.kite/vps/` gitignored)**:
  - Behavior:
    - Provide a gitignored operator script under `.kite/vps/` that pairs a user's local Kite Desktop runtime AppData (`%APPDATA%\Kite Code\remote-nodes.json`) with their own live VPS via standard `POST /api/v1/pair` (`autoConnect: true`) and ensures the remote repository is registered in the VPS's workspace list — with **zero** hostnames, IPs, URLs, or tokens anywhere in tracked git files.
  - Checks: `audit-references.mjs --check` CLEAN, `git grep --untracked` zero private host/IP/secret leaks, and live `kite-server.service` healthy over Tailscale HTTPS.

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (Security — RPC method allowlist & token redaction), item 3 (Shared Contracts — additive remote_node_rpc IPC + remote:node-event), item 4 (Concurrency — multiplexed WS request/response + clean cancel)`): Implement multiplexed `call_node_rpc`, `is_allowed_remote_rpc_method`, `remote:node-event` forwarding, and `remote_node_rpc` IPC command in `src-tauri/src/remote/client.rs`, `mod.rs`, and `main.rs` with Rust unit tests.
- [x] **T2** (`S2`, Risk: `item 3 (Shared Contracts — typed IPC wrappers & remoteNodeNav event bus)`): Add `callRemoteNodeRpc`, `onRemoteNodeEvent`, and typed operational helpers in `src/lib/ipc/remote.ts`, create `src/lib/remoteNodeNav.ts` and `src/hooks/useRemoteNodeSession.ts` (plus `remoteNodeSessionUtils.ts`), plus Vitest tests.
- [x] **T3** (`S3`, Risk: `none`): Build `src/components/views/remote/RemoteNodeWorkspaceView.tsx` (modular panes for Header, Rail, Thread, Approvals, Changes/Diff, generic node switcher, EN/ES i18n in `src/lib/i18n/messages/remoteWorkspace.ts`) and Vitest tests.
- [x] **T4** (`S3`, Risk: `none`): Wire **Open Workspace** entry points in `RemoteNodePill.tsx` and `RemoteTab.tsx`, mount lazy `RemoteNodeWorkspaceView` inside `AppMainStage.tsx` & `App.tsx` (zero changes to `TitleBar.tsx`), and update unit tests.
- [x] **T5** (`S1-S4`, Risk: `none`): Verify on BOTH Windows (`65/65` `remote::` Rust tests, `65/65` Vitest across 9 files, `tsc --noEmit` 0 errors in changed/new files, `verify:ipc` PASS, `verify:design` 0 blocking errors, `audit-references` CLEAN) and Ubuntu 24.04 VPS (`65/65` `remote::` Rust tests, `--release` rebuild, `kite-server.service` active ~9.9 MB RAM), pass independent **Gemini 4 Neon Sentinel** Round 2 audit (`VERDICT: APPROVE`), and configure local OS runtime AppData pairing via gitignored `.kite/vps/pair-local-desktop.ps1` (zero hardcoded secrets/hosts in git).
- [ ] **T6** (`S3`, Risk: `none`): Post-merge Tier 3 Windows Desktop CDP visual verification (`npm run verify:gate` inspecting `1366x840` and `960x680` screenshots of `RemoteNodeWorkspaceView` and `RemoteNodePill`) once `feat/linux-port-and-remote-nodes` merges into main after active sibling threads complete.
- [x] **T7** (`S3`, Risk: `none`): Migrate `src/components/views/remote/*` from uncompiled Tailwind utility classes to dedicated token-backed semantic CSS (`src/components/views/remote/remote-workspace.css`), fix WCAG AA contrast (`--accent-fill`/`--accent-on-fill` + light-mode green badges) and `960x680` responsive header/diff layout, pass `verify:design` (0/0), `tsc`, `build:vite`, 66/66 Vitest, and independent **Gemini 4 Neon Sentinel** Round 3 audit (`VERDICT: APPROVE`). (Full CDP PNG inspection stays tracked under **T6**.)

## Log

- **L1 (2026-12-11)**:
  > "perfecto, me interesa ahora todo lo que tienen que ver con el como se conectaria en la app o como se veria"
  > "si claro comencemos a definir y a realizar, para nuesto caso tu configurarias con nuestra vps pero no dbee que dar harcodeado,"
- **L2 (2026-12-12)**:
  > "la parte de vps se ve mal" (screenshot showed uncompiled Tailwind utility classes rendered unstyled because `src/index.css` loads semantic CSS rather than `@tailwind utilities`; migrated all `src/components/views/remote/*` components to `remote-workspace.css`).
