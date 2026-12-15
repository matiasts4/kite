# ODD: Unified Remote Threads, Reactive Cache & VPS On-Demand Mode

- **Slug**: `unified-remote-threads-and-vps-ondemand`
- **Status**: `In Progress`
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Scope Tier**: `Tier 3 (Structural UI + Remote Store/Cache + Headless Automation Gate)`
- **Agent Impact**: Enforces per-node `allowAutomations` policy and remote `automationsEnabled` capability gate inside `routines.rs`, `agent_campaigns`, `dispatch/mcp.rs` (`kite_routine`/`kite_campaign`), and `dispatch_wire`; on-demand `kite_thread` and `kite_subagent_run --host` remain unchanged. No bundled template/skill schema changes required; verify with `npm run verify:agent-contracts`.
- **Risk**: `item 1 (shared headless daemon & RPC policy gates), item 3 (shared sidebar/navigation state and remote thread cache coherence)`

---

## Specs

### S1 — VPS On-Demand Only (Automations Kill-Switch)
- Headless server (`kite-code --server`) MUST support `--no-automations` / `--disable-automations` and env var `KITE_DISABLE_AUTOMATIONS=1|true|yes`.
- When automations are disabled on a host:
  - `run_headless_server_main()` MUST NOT start `crate::routines::start_routine_scheduler()`.
  - `HostProfile` returned in `system.bootstrap` MUST include `automationsEnabled: false`.
  - Unattended execution entrypoints (`remote/rpc.rs` `campaign.start`, `campaign.resume`, `playbook.run`, `routines.rs` `run_routine_now` / scheduler tick, and `agent_campaigns` `start_agent_campaign`) MUST fail closed with a clear `automations_disabled` error instead of executing.
  - On-demand interactive chat, thread transfer/pull-back, terminal, file diff, and subagent runs MUST remain fully operational.

### S2 — Per-Node Desktop Automation Policy (Local-Only Routines Default)
- `RemoteNodeRecord` and `RemoteNodeInfo` MUST persist `allowAutomations: bool` defaulting to `false`.
- Expose registered Tauri IPC `remote_node_set_policy(nodeId, allowAutomations)` persisting `remote-nodes.json` and emitting `remote:nodes-changed`.
- Desktop routine/campaign execution and agent MCP dispatch (`kite_routine`, `kite_campaign`) targeting a remote `nodeId` MUST reject execution when `node.allowAutomations === false` OR `node.hostProfile?.automationsEnabled === false`, while keeping local agent routines unaffected.
- Settings (`RemoteTab`) MUST expose a clear per-node toggle (`Allow background automations`, default OFF) plus an "On-demand only" badge when OFF or blocked by the remote host.
- `RoutineEditorDrawer` / `RoutinesView` MUST hide/block non-automation-eligible remote nodes from routine targeting so routines default strictly to local agents.

### S3 — Singleton Reactive Remote Cache (`RemoteNodeStore`) & Repo Matcher
- Replace ephemeral component-local `useState` in `useRemoteNodeSession` and `RemoteThreadsSection` with a singleton `RemoteNodeStore` (`useSyncExternalStore`) keyed by `nodeId`.
- `RemoteNodeStore` MUST maintain:
  - One global subscription to `onRemoteNodeEvent` and `onRemoteNodesChanged` (zero duplicate listeners or duplicate `bootstrap`/`thread.list` calls).
  - Per-node `workspaces`, `threads`, `hostProfile`, `liveRuns`, `pendingApprovals`, `pendingOutboxCount`, `lastEventSeq`, and `syncState` (`idle | syncing | replaying | offline | error`).
  - An in-memory LRU cache (`MAX = 24` threads per node) of `RemoteThreadDetail` plus a bounded `localStorage` snapshot (`kite.remoteNodeCache.v1`, capped <= 512 KB, debounced writes) hydrating summaries + recent thread tails immediately on mount.
  - Stale-while-revalidate thread loading: selecting a cached thread renders immediately with zero blank loading state while revalidating silently in background (`subscribe: true`), plus optional hover prefetch (`prefetchThread`).
  - Incremental event patching across cached thread details and summaries (`thread.item`, `thread.delta`, `thread.updated`, `thread.status`, `thread.renamed`, `thread.created`) and automatic `events.replay(afterSeq)` on reconnect.
  - Automatic background hydration of connected nodes so the sidebar has fresh remote workspaces/threads without opening the remote workspace view first.
- Provide `workspaceMatcher.ts` matching remote workspaces (`gitRemote` from `system.bootstrap` normalized, fallback to folder basename) to local `Workspace` entries, with virtual project buckets for VPS-only repos.
- Backend `system.bootstrap` workspace entries SHOULD expose sanitized `gitRemote` (credentials stripped) so cross-OS project matching works even when directory names differ.

### S4 — Unified Project Roster (`ThreadRoster` & `WorkspaceRoster`)
- `ThreadRoster` MUST merge remote threads directly inside their matched local project alongside local threads, sorted by recency and participating in search/status filters.
- Remote thread rows MUST match local thread density and styling while showing a subtle host badge (e.g. `VPS · Linux`), live running/approval indicator, and hover prefetch.
- When >= 1 remote node is connected/cached, `ThreadRoster` MUST offer a compact optional host filter (`All | Local | Remote`) without adding clutter when no remote nodes exist.
- Unmatched VPS-only repositories MUST appear cleanly in the project list with a `VPS` badge and their nested remote threads (plus a quick `+` new remote thread action).
- `RemoteThreadsSection` in `WorkspaceRoster` MUST consume `RemoteNodeStore` directly (zero duplicate RPCs).

### S5 — Unified Inline Remote Thread Stage & Dedicated Node Ops View
- Extend `OpenRemoteWorkspaceDetail` in `remoteNodeNav.ts` with `mode?: 'inline-thread' | 'node-ops'` plus helper `openRemoteThread(...)`.
- Clicking a remote thread from `ThreadRoster`, `PortThreadPopover`, or launching via `HostSelectorPill` MUST open `InlineRemoteThreadView` directly inside the main chat stage (`AppMainStage`) while keeping `ThreadRoster` active and highlighting the selected remote thread — NO second nested sidebar rail and NO forced jump to a separate control panel.
- `InlineRemoteThreadView` MUST present a native-feeling header matching Kite's visual language (`32px` controls, `--control-radius`), inline thread rename, subtle host & sync pill (`VPS · Linux · branch · synced/syncing/offline`), compact inline view switch (`Chat | Diffs | Terminal`), direct `Pull Back` button, and a compact `Node Ops` button to open `RemoteNodeWorkspaceView` in `'node-ops'` mode when machine-level administration is desired.
- Preserve zero edits to dirty sibling-thread files (`ChatView.tsx`, `SingleThreadPane.tsx`, `ThreadGrid.tsx`, `useChatSession.ts`, `AgentChatShell.tsx`, `SettingsView.tsx`).

---

## Tasks

- [x] **T1 (Backend — S1 & S2)**: Add `--no-automations` / `KITE_DISABLE_AUTOMATIONS`, `HostProfile.automationsEnabled`, `RemoteNodeRecord.allowAutomations` (default `false`), `remote_node_set_policy` IPC, sanitized `gitRemote` on `system.bootstrap` workspaces, and automation policy gates in `headless_server.rs`, `rpc.rs`, `routines.rs`, `agent_campaigns`, `dispatch/mcp.rs`, and `dispatch_wire` + unit tests.
- [x] **T2 (Frontend — S3)**: Build singleton `RemoteNodeStore` (RAM LRU + bounded `localStorage` snapshot + single event subscription + stale-while-revalidate + `prefetchThread`), `workspaceMatcher.ts`, and refactor `useRemoteNodeSession.ts` onto `RemoteNodeStore` + Vitest tests.
- [x] **T3 (Frontend — S2)**: Wire `allowAutomations` & `automationsEnabled` in `src/lib/ipc/remote.ts`, `useRemoteNodes.ts`, `RemoteTab.tsx` (per-node toggle + On-demand badge), and `RoutineEditorDrawer.tsx` / `RoutinesView.tsx` (hide/block ineligible remote nodes) + EN/ES i18n + Vitest tests.
- [x] **T4 (Frontend — S4)**: Unify remote threads inside `ThreadRoster.tsx` (matched local projects + VPS-only projects + subtle host pill + optional `All | Local | Remote` filter + hover prefetch + active remote highlight) and migrate `RemoteThreadsSection.tsx` onto `RemoteNodeStore` + EN/ES i18n + Vitest tests.
- [x] **T5 (Frontend — S5)**: Build `InlineRemoteThreadView.tsx`, extend `remoteNodeNav.ts`, wire `App.tsx`, `Sidebar.tsx`, `AppMainStage.tsx`, `PortThreadPopover.tsx`, and `ChatComposer.tsx` so remote threads open seamlessly inline in the Thread stage while `RemoteNodeWorkspaceView` serves `node-ops` mode + EN/ES i18n + Vitest tests.
- [x] **T6 (Verify & Ship)**: Run Rust checks/tests, `tsc --noEmit`, `vite build`, Vitest, `verify:ipc`, `verify:agent-contracts`, `verify:design`, `audit-references --check`, commit cleanly, publish signed Desktop `v0.1.134`, push branch, update Ubuntu VPS with `KITE_DISABLE_AUTOMATIONS=1` in `kite-server.service`, and verify live health + `automationsEnabled: false`.
- [ ] **T7 (Tier 3 Visual Gate)**: Post-merge Desktop CDP visual inspection (`1366x840` & `960x680`) of unified `ThreadRoster` + `InlineRemoteThreadView`.

---

## Log

- **2026-12-13**: User request — eliminate UI friction between local and VPS threads by displaying VPS threads natively inside their respective projects with subtle host indicators (matching Claude/Codex/Antigravity/Hermes), fix on-demand reload lag by caching remote threads in memory/disk, and disable background routines/automations on the VPS so only local agents run routines for now.
- **2026-12-13 (T1–T5 Verified)**: Implemented across Waves 1 & 2 (`cargo test --bin kite-code` 20/20 PASS + `cargo check --bin kite` PASS; combined Vitest 10/10 files 146/146 PASS + post-edit re-verify 3/3 files 60/60 PASS; `tsc --noEmit` 0 errors in all owned files; `verify:ipc` PASS 660 registered; `verify:agent-contracts` PASS; `verify:design` 0 blocking errors; `audit-references --check` clean).
- **2026-12-13 (T6 Shipped & Live-Verified v0.1.134)**: Committed `98fbb06`, `9f70109` (`v0.1.134`), `320fb6d`; pushed `feat/linux-port-and-remote-nodes`; published signed Desktop `v0.1.134` to local feed (`HTTP 200`, 49.96 MB); rebuilt Ubuntu VPS `v0.1.134` with systemd drop-in `Environment=KITE_DISABLE_AUTOMATIONS=1`; verified live over WSS (`appVersion: "0.1.134"`, `hostProfile.automationsEnabled: false`, sanitized `gitRemote` on `ws-remote-kite`, `campaign.start` & `playbook.run` rejected with `automations_disabled`, `events.replay` `ok: true`).
