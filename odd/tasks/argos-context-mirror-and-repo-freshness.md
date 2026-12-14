# ODD: Argos Context Mirror & Repository Freshness (Model A)

- **Slug**: `argos-context-mirror-and-repo-freshness`
- **Status**: `In Progress` (T1–T6 verified; T7 release/deploy/CDP visual gate pending)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Scope Tier**: `Tier 3 (Cross-Host Context Mirror, Prompt Injection, Repo Freshness & Return Channel)`
- **Agent Impact**: Adds read-only primary context mirror loading in `agent_mind/` and `<primary_host_context>` injection in `chat/runtime/turn.rs` (only when a mirror snapshot exists on a receiving node, plus bounded remote-activity digest for local Argos). No bundled template or skill schema changes required; verify with `npm run verify:agent-contracts`.
- **Risk**: `item 1 (shared agent_mind prompt compilation & remote RPC surface), item 3 (cross-host memory sanitization, secret scrubbing, and non-destructive git freshness)`

---

## Specs

### S1 — Portable Argos Context Mirror Schema & Sanitization
- Create `src-tauri/src/remote/context_mirror.rs` defining versioned `ArgosContextMirrorPayload` (`schemaVersion: 1`, `exportedAtUnixMs`, `sourceHostName`, `sourceOs`, `checksum` SHA-256 over canonical content excluding volatile timestamps):
  - `sharedUserMd`: `<agents_root>/USER.md` (sanitized, capped `<= 4 KiB`).
  - `argosMemoryMd`: `<agents_root>/a1111111-1111-4111-8111-111111111111/MEMORY.md` (sanitized, capped `<= 8 KiB`).
  - `argosLearned`: approved/active preferences & guardrails from Argos `learned.json` (and approved `_workspace_learning/learned.json` entries), stripped of secrets & local absolute paths, capped `<= 24 KiB`.
  - `projectMemoryDigest`: bounded snapshot of pinned & recent high-signal `kite-ctx` `project_memory` records (decisions, architecture, ODD summaries; max `60` entries, capped `<= 64 KiB`, sanitized of local paths and secrets).
  - `activeWorkstreams`: bounded digest of up to `15` most recent local non-subagent threads (`title`, `workspaceName`, sanitized `gitRemote`, `branch`, `status`, `updatedAtUnixMs`, `lastSummary <= 240 chars` — zero full transcripts).
  - `repoStates`: per-workspace read-only `PrimaryRepoStateEntry` (`workspaceName`, sanitized `gitRemote`, `branch`, `headShaShort`, `aheadCount`, `behindCount`, `dirtyFileCount`, `capturedAtUnixMs`), collected exclusively via `crate::git::run_git(...)` (zero raw `Command::new`).
- Security & Model A boundaries:
  - Total serialized payload hard cap: `<= 256 KiB`.
  - NEVER export `items.json` (`Needs You` stays strictly single-master on Desktop), `pending-writes.json`, auth tokens, API keys, credentials, or local user home paths (`C:\Users\...`, `/Users/...`, `/home/...`).

### S2 — Receiving Node Mirror Store & RPC Contract (`Model A`)
- Register `DesktopAllowed` RPCs in `src-tauri/src/remote/rpc.rs` and advertise `"contextMirror"` in `system.bootstrap` `capabilities`:
  - `context_mirror.push` (`Steer` scope): validates schema and `<= 256 KiB` cap; short-circuits as no-op when incoming `checksum` matches existing mirror; atomically persists `<roaming_app_dir>/primary-context-mirror.json`; writes dedicated mirror overlays (`mirror-user.md`, `mirror-memory.md`, `mirror-learned.json`) without destructively overwriting pending VPS local state; upserts `projectMemoryDigest` entries into receiving host's `project_memory` tagged `source: "primary_mirror"`; emits `context_mirror.updated` on `RemoteEventBus`.
  - `context_mirror.status` (`Observe` scope): returns `{ synced, checksum, syncedAtUnixMs, sourceHostName, sourceOs, workstreamCount, repoCount, projectMemoryCount, pendingRemoteProposalsCount }`.
  - `context_mirror.drain_proposals` (`Steer` scope): drains bounded remote-side `RemoteContextProposal` records (remote thread completions, discoveries, proposed learnings; max `50` items) so Desktop Argos can review/consolidate them without VPS mutating Desktop memory directly.

### S3 — Automatic Primary-to-VPS Sync, Repo Freshness & Return Channel
- In `src-tauri/src/remote/client.rs`, `src-tauri/src/remote/mod.rs`, and `src-tauri/src/main.rs`:
  - Automatically push the Argos Context Mirror in background after a remote node connects/bootstraps (only when the node advertises `"contextMirror"` capability; checksum-deduped; non-blocking) and drain remote proposals into `<roaming_app_dir>/remote-context-inbox.json` (bounded ring of latest 50 proposals).
  - Trigger debounced (`5s`) background re-sync when local Argos memory or learnings change.
  - Expose and register Tauri IPCs in `main.rs` (`generate_handler![]`):
    - `remote_node_push_context_mirror(node_id: String, force: Option<bool>) -> Result<ContextMirrorSyncStatus, String>`
    - `remote_node_context_mirror_status(node_id: String) -> Result<ContextMirrorSyncStatus, String>`
    - `remote_node_repo_freshness(node_id: String, workspace_id: String) -> Result<RemoteRepoFreshness, String>` (compares matched local workspace `branch`/`headShaShort`/`dirtyFileCount` against remote workspace git status via `workspace.changes` / `workspace.branches`).
    - `remote_node_fast_forward_workspace(node_id: String, workspace_id: String) -> Result<Value, String>` (runs non-destructive `workspace.git_fetch` + `workspace.git_pull` fast-forward ONLY when remote working tree is clean; refuses cleanly with explanation when dirty or diverged — NEVER runs `git reset --hard` or force operations).

### S4 — Context Injection on VPS Threads & Argos Return Digest
- In `src-tauri/src/remote/context_mirror.rs`, `src-tauri/src/agent_mind/`, and `src-tauri/src/chat/runtime/turn.rs`:
  - On a receiving host with `<roaming_app_dir>/primary-context-mirror.json`:
    - **Argos sessions**: inject bounded mirrored `USER.md`, `MEMORY.md`, active guardrails from `learned.json`, active local workstreams digest, and matched primary repo states (`<= 4,500` chars, deduped via `<primary_host_context>` tag).
    - **Project / coding threads**: when the thread's workspace matches a `repoStates` entry (normalized `gitRemote` or folder basename), inject a compact `<primary_host_context>` block (`<= 1,600` chars) with primary branch, `HEAD` SHA, ahead/behind/dirty summary, mismatch warning if remote `HEAD` differs from primary, and up to 5 recent workstreams on that repo.
    - **Zero impact on local Desktop**: when no `primary-context-mirror.json` exists, `assemble_thread_context` output MUST remain byte-for-byte unchanged.
  - On **Local Desktop Argos**: surface a compact `## Recent Remote Node Activity` digest (`<= 1,200` chars) from `remote-context-inbox.json` when non-empty.
  - On VPS thread completion (`finish_run` or remote turn finish), record a compact bounded `RemoteContextProposal` (`threadId`, `workspaceName`, `branch`, `title`, `summary <= 240 chars`, `finishedAtUnixMs`) into the VPS proposal queue for Desktop drain.

### S5 — Desktop UI: Context Mirror Status & Non-Destructive Repo Freshness
- Add typed IPC wrappers in `src/lib/ipc/remote.ts` (`pushRemoteContextMirror`, `getRemoteContextMirrorStatus`, `getRemoteRepoFreshness`, `fastForwardRemoteWorkspace`) and cache status in `remoteNodeStore`.
- In `src/components/views/settings/RemoteTab.tsx` (per-node card): show **Argos Context Mirror** sync status (`Synced · <relative>` / `Not synced`) + 1-click **Sync Context** button.
- In `src/components/views/remote/InlineRemoteThreadView.tsx` & `RemoteWorkspaceHeader.tsx`:
  - Show subtle non-intrusive repo freshness indicator when the VPS checkout differs in branch or lags behind primary's pushed `HEAD`, with a 1-click safe **Fast-Forward** action (disabled with clear tooltip if remote working tree has uncommitted changes).
- Adhere strictly to Kite visual language tokens (`--control-radius`, `--vl-radius-sm`, `28px`/`32px` controls, zero arbitrary pixel radii) and EN/ES i18n parity.

### S6 — Isolation & Verification Guardrails
- Stay on `feat/linux-port-and-remote-nodes`; DO NOT touch dirty sibling-thread files (`ChatView.tsx`, `SingleThreadPane.tsx`, `ThreadGrid.tsx`, `useChatSession.ts`, `AgentChatShell.tsx`, `SettingsView.tsx`, `src/components/mods/*`, `src-tauri/src/chat/threads.rs`, `src-tauri/src/chat_commands/*`, `dispatch_wire/server.rs` sibling hunks).
- Zero raw `Command::new(...)` in Rust; zero private VPS IPs/keys/tokens in code, logs, or ODDs.

---

## Tasks

- [x] **T1 (Backend — S1)**: Create `src-tauri/src/remote/context_mirror.rs` implementing `ArgosContextMirrorPayload`, export/sanitization (secrets + local path stripping + `<= 256 KiB` cap), checksum canonicalization, mirror store persistence, proposal queue + inbox store, and `<primary_host_context>` formatter + unit tests.
- [x] **T2 (Backend — S2)**: Wire `context_mirror.push`, `context_mirror.status`, `context_mirror.drain_proposals` RPCs and `"contextMirror"` capability in `src-tauri/src/remote/rpc.rs` + `docs/remote-protocol-v1.md` + `src-tauri/src/remote/tests.rs`.
- [x] **T3 (Backend — S3)**: Wire automatic connect/debounced push, remote proposal drain, `remote_node_push_context_mirror`, `remote_node_context_mirror_status`, `remote_node_repo_freshness`, and safe `remote_node_fast_forward_workspace` IPCs in `src-tauri/src/remote/client.rs`, `src-tauri/src/remote/mod.rs`, and `src-tauri/src/main.rs` + unit tests.
- [x] **T4 (Backend — S4)**: Integrate `<primary_host_context>` injection in `src-tauri/src/chat/runtime/turn.rs` and `src-tauri/src/agent_mind/` (mirrored Argos context on VPS + remote activity digest on local Argos + bounded proposal recording on remote thread completion) + unit tests.
- [x] **T5 (Frontend — S5)**: Add IPC wrappers in `src/lib/ipc/remote.ts`, mirror/freshness state in `remoteNodeStore`, **Sync Context** status/button in `RemoteTab.tsx`, and non-destructive **Repo Freshness / Fast-Forward** pill in `InlineRemoteThreadView.tsx` & `RemoteWorkspaceHeader.tsx` + EN/ES i18n + Vitest tests.
- [x] **T6 (Verify)**: Run batched Rust `cargo test --bin kite-code`, `cargo check --bin kite`, Vitest on all touched suites, `tsc --noEmit` (0 errors in owned files), `npm run build:vite`, `verify:ipc`, `verify:agent-contracts`, `verify:design`, and `audit-references.mjs --check`, then update ODD checkboxes and log.
- [ ] **T7 (Tier 3 Visual Gate & Deploy)**: Post-review commit, Desktop release + VPS deploy, and Desktop CDP visual verification (`1366x840` & `960x680`).

---

## Log

- **2026-12-14**: Builder requested synchronizing Argos context and repository state visibility from local Desktop to the Ubuntu VPS so threads opened on the VPS have up-to-date context. Confirmed **Model A (Single Primary Brain on local Desktop + Context Mirror toward VPS)** to avoid active-active split-brain while feeding remote outcomes back to local Argos.
- **2026-12-14 (T1–T6 Implemented & Verified)**:
  - **Backend (T1–T4)**: Implemented `src-tauri/src/remote/context_mirror.rs` (954 lines), `context_mirror.{push,status,drain_proposals}` RPCs + `"contextMirror"` capability in `src-tauri/src/remote/rpc.rs`, connect/debounced sync + proposal drain + `remote_node_{push_context_mirror,context_mirror_status,repo_freshness,fast_forward_workspace}` IPCs in `src-tauri/src/remote/{client.rs,mod.rs}` & `src-tauri/src/main.rs`, and `<primary_host_context>` injection + `## Recent Remote Node Activity` digest + bounded proposal recording across `src-tauri/src/agent_mind/{memory.rs,learning.rs}` and `src-tauri/src/chat/runtime/{turn.rs,settle.rs}`.
  - **Frontend (T5)**: Added `remoteNodePushContextMirror`, `remoteNodeContextMirrorStatus`, `remoteNodeRepoFreshness`, `remoteNodeFastForwardWorkspace`, and `onRemoteContextMirrorUpdated` in `src/lib/ipc/remote.ts`; mirror & freshness state (`useRemoteMirrorAndFreshnessState`, `useRemoteMirrorStateIsolated`, `useRemoteContextMirror`, `useRemoteRepoFreshness`) in `src/lib/remote/remoteNodeStore.ts` + `useRemoteNodes.ts` / `useRemoteNodeSession.ts`; Context Mirror strip in `src/components/views/settings/RemoteTab.tsx`; and non-destructive Repo Freshness pill + Fast-Forward control in `InlineRemoteThreadView.tsx` & `RemoteWorkspaceHeader.tsx` with full EN/ES i18n parity.
  - **Verification (T6)**:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins` & `cargo check --manifest-path src-tauri/Cargo.toml --bin kite`: PASS (0 errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::context_mirror:: remote::tests::context_mirror remote::tests::system_bootstrap remote::client::tests:: agent_mind::memory:: agent_mind::learning:: chat::runtime::turn:: chat::runtime::settle::`: PASS (`50 passed; 0 failed; 2028 filtered out`).
    - `npx vitest run` (all 8 touched/related suites): PASS (`Test Files 8 passed (8)`, `Tests 74 passed (74)`).
    - `npx tsc --noEmit`: PASS (0 errors); `npm run build:vite`: PASS (`built in 38.44s`).
    - `npm run verify:ipc`: PASS (Registered: 664 | Rust commands: 665 | 0 new broken contracts).
    - `npm run verify:agent-contracts`: PASS (`26 templates, 17 skills, 5 starters | 0 violations`).
    - `npm run verify:design`: PASS (0 errors; 0 warnings in owned files).
    - `node .kite/sanitizer/audit-references.mjs --check`: PASS (`418 file(s)`, zero leaks).
- **2026-12-14 (v0.1.135 Commit, Push & Live Ubuntu VPS Rollout)**:
  - Committed Model A slice (`2a0a36b`) and `v0.1.135` release bump (`d9f4d5c`) on `feat/linux-port-and-remote-nodes` and pushed to `origin` (keeping unrelated sibling-thread unstaged edits isolated).
  - Rebuilt Ubuntu VPS `--release` binaries (`kite-code v0.1.135` + `kite`), installed atomically, and restarted `kite-server` (`active`, `--no-automations` preserved).
  - Live Tailscale WSS probe (`POST /api/v1/ws-ticket` -> `wss://.../ws?ticket=...`) verified `appVersion: "0.1.135"`, `"contextMirror"` advertised in `system.bootstrap.capabilities`, `hostProfile.automationsEnabled: false`, `context_mirror.status` returning `ok: true`, and `campaign.start` / `playbook.run` still rejecting with `automations_disabled`.
  - `T7` remains open pending post-merge Desktop CDP visual verification (`1366x840` & `960x680`).
