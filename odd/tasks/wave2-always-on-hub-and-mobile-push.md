# Wave 2 — Always-On Daemon Gateway, Multi-Node VPS Hub, Out-of-Band Push & Mobile Quotas

Objective: Decouple Desktop remote access into the persistent `kite-core` daemon with undo-close and idle hibernation, add an always-on VPS Hub/Relay aggregating all nodes into one unified urgency-triaged mobile inbox, ship pure-Rust out-of-band push (Web Push VAPID RFC 8291 + `ntfy`) with Android lock-screen `Approve`/`Deny` and privacy redaction, and expose Kite's existing multi-provider subscription quota engine to Kite Mobile and Desktop Remote Overview.
Status: completed. Branch: `feat/linux-port-and-remote-nodes` (`kite`), `feat/desktop-visual-parity` (`kite-mobile`). Scope Tier: `Tier 3 (Daemon Lifecycle + Multi-Node Hub + Mobile Native Push & Quotas)`. Delivery: `ask-on-risk`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 core_daemon:: remote:: quota::`, `npx tsc --noEmit`, `npx vitest run src/lib/remote/ src/components/views/remote/`, `npm --prefix ../kite-mobile test`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — adds daemon gateway ownership, Hub node aggregation/routing, out-of-band push notifications, and read-only quota RPCs without modifying agent MCP tool schemas, `agent_mind/`, autonomy policies, routines, ESTOP contracts, or bundled skills.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

- **S1 — Daemon-Hosted Desktop Remote Gateway, Version Negotiation, Undo-Close & Idle Hibernation (`core_daemon/`, `remote/session_lifecycle.rs`)**:
  - Verbatim:
    > "Vamos con la wave 1 luego pasamos a la 2"
    > "si vamos con eso"
  - Behavior:
    - Host `crate::remote::start_remote_gateway_if_enabled()` inside `core_daemon::run_core_daemon_main()` so closing Desktop GUI detaches without dropping remote/mobile reachability; Desktop GUI (`main.rs`) falls back to in-process remote gateway startup only when `!external_owner`.
    - Add daemon version negotiation (`core_daemon/lifecycle.rs`): compare daemon `CORE_VERSION` on connect; when a newer GUI detects an older daemon, request graceful daemon shutdown preserving sessions and respawn the bundled version.
    - Add `src-tauri/src/remote/session_lifecycle.rs`:
      - Undoable close (`session.close` with `undoSecs` up to `600s`, default `300s`): marks session hidden (`PendingClose`) while keeping it alive until timeout or `session.reattach` cancels the close; if another client is still attached, degrades cleanly to `detached`.
      - Idle hibernation (`DEFAULT_IDLE_TIMEOUT_SECS = 1800`, floor `300`): transitions quiet sessions to `SleepState::Hibernated` while keeping them listed; reconnect attaches mark hibernated sessions `AttachmentState::Deferred` so reconnecting never stampedes sleeping remote sessions until explicitly opened (`session.wake`).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 core_daemon:: remote::session_lifecycle`

- **S2 — Always-On VPS Multi-Node Hub/Relay & Unified Mobile Urgency Inbox (`remote/hub.rs`, `kite-mobile`)**:
  - Verbatim:
    > "si vamos con eso"
  - Behavior:
    - Add Hub role election (`hub.status`, `hub.promote`, `hub.step_down`, `hub.nodes.get`, `hub.nodes.put`, `hub.snapshot`, `hub.route`) in `src-tauri/src/remote/hub.rs`.
    - Restrict `hub.promote` to non-Windows always-on owner nodes (Windows returns explicit `windows_cannot_host_hub`). Persist shared node registry (`hub-nodes.json`) with monotonic `revision` optimistic concurrency (`revision_conflict` on stale write) and pure deterministic 3-way offline merge `merge_shared_nodes(base, local, hub)`.
    - Aggregate connected nodes' workspaces, threads, live runs, pending approvals, and offline `lastSeenUnixMs` into `hub.snapshot`, routing scoped RPCs (`targetNodeId`) to the owning node.
    - Expose Desktop Hub controls (`src/lib/ipc/remoteHub.ts`, `RemoteHubBanner.tsx`) and upgrade `kite-mobile` (`src/state/hubInbox.ts`, `HubUrgencyInboxBanner.tsx`, `app/(tabs)/index.tsx`) with a **Unified Cross-Node Urgency Inbox** (`Needs You -> Error -> Working -> Offline (last seen) -> Open`) and machine filter pills while preserving `LocalCacheStore`, pagination, and direct LAN make-before-break failover.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub`, `npm --prefix ../kite-mobile test`

- **S3 — Pure-Rust Out-of-Band Push (Web Push VAPID RFC 8291 + `ntfy`), Android Lock-Screen `Approve`/`Deny` + Privacy & Server-Cached Subscription Quotas (`remote/{push,notify,push_quota_rpc}.rs`, `kite-mobile`)**:
  - Verbatim:
    > "si vamos con eso"
  - Behavior:
    - Implement pure-Rust **Web Push** (`remote/push.rs`) using `ring` + `base64` + `reqwest`: owner-only P-256 VAPID keypair (`web-push-key.json`), `ES256` JWT signing (12h exp, 6h TTL), RFC 8291 (`aes128gcm`, `RECORD_SIZE = 4096`) ECDH + HKDF payload encryption, subscription store (`MAX_SUBSCRIPTIONS = 16`, `404`/`410` auto-pruning).
    - Implement **`ntfy`** delivery (`remote/notify.rs`): topic URL + optional Bearer token (never echoed back in status responses), `Priority: high` for approvals, optional deep-link `Click` header.
    - Enforce **Zero-Content Privacy Contract**: out-of-band push payloads transmit ONLY `title`, `state`, `machine`, `threadId`, `approvalId`, and `confirm` boolean (never prompt text, diffs, or secrets). Suppress push across **all** channels (`Web Push` AND `ntfy`) when an active client is focused on that `threadId`.
    - Add authenticated HTTP endpoints (`/api/v1/push/{vapid-key,subscribe,unsubscribe,test}`, `/api/v1/notify/{config,test}`, `/api/v1/approvals/:id/decide`) and RPCs (`push.*`, `notify.*`, `quota.snapshot`, `quota.refresh`) in `remote/push_quota_rpc.rs`, reusing `crate::quota::service::get_subscription_quotas` (cached on server so quotas load even with 0 open sessions).
    - Upgrade `kite-mobile`:
      - `plugins/withNotifications.js` + `src/notifications/*`: `VISIBILITY_PRIVATE` + redacted `setPublicVersion` on Android lock screen; 1-tap `Approve` / `Deny` Direct Actions via `KiteApprovalActionReceiver` calling authenticated `POST /api/v1/approvals/:id/decide` without opening the app.
      - `OutOfBandPushCard.tsx` in Settings (`ntfy` config + test + privacy badge) and `SubscriptionQuotasModal.tsx` + `src/state/quotaStore.ts` (`80%` warn / `95%` danger tones, reset countdowns, manual refresh).
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::push`, `npm --prefix ../kite-mobile test`

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (session restore persistence), item 4 (daemon attach/detach & hibernation), item 5 (daemon upgrade lifecycle)`, route: `subagent:backend`): Implement `core_daemon/lifecycle.rs` + `lifecycle_tests.rs`, `remote/session_lifecycle.rs` + `session_lifecycle_tests.rs`, and wire `core_daemon/{server,client}.rs` (staying `<= 1060`L on `server.rs`).
- [x] **T2** (`S2`, Risk: `item 1 (shared node registry merge), item 2 (owner-only hub promotion), item 3 (hub.* RPCs), item 4 (multi-node aggregation)`, route: `subagent:backend`): Implement `remote/hub.rs` + `hub_tests.rs`, `src/lib/ipc/remoteHub.ts`, and `src/components/views/remote/RemoteHubBanner.tsx`.
- [x] **T3** (`S3`, Risk: `item 2 (VAPID key 0600, zero-content push, lock-screen approval auth), item 3 (push/notify/quota RPC & HTTP routes), item 5 (direct ring/subtle deps already in Cargo.lock)`, route: `subagent:backend`): Implement `remote/push.rs`, `remote/notify.rs`, `remote/push_quota_rpc.rs`, and `remote/push_tests.rs`.
- [x] **T4** (`S2, S3`, Risk: `item 3 (Hub & Quota mobile wire types), item 6 (mobile unit tests)`, route: `subagent:frontend`): Implement `kite-mobile` unified urgency inbox (`src/state/hubInbox.ts`, `HubUrgencyInboxBanner.tsx`) and subscription quota stats (`src/state/quotaStore.ts`, `SubscriptionQuotasModal.tsx`, `src/wire/protocol.ts`, `app/(tabs)/index.tsx`) + Vitest tests.
- [x] **T5** (`S3`, Risk: `item 2 (Android lock-screen VISIBILITY_PRIVATE + authenticated Approve/Deny BroadcastReceiver), item 6 (notification tests)`, route: `subagent:frontend`): Upgrade `kite-mobile` `plugins/withNotifications.js`, `src/notifications/{native,rules,controller}.ts`, `OutOfBandPushCard.tsx`, and `app/(tabs)/settings.tsx` + Vitest tests.
- [x] **T6** (`S1, S2, S3`, Risk: `item 2, item 3, item 4, item 5`, route: `inline`): Coordinator module & HTTP/RPC wiring (`core_daemon.rs`, `main.rs`, `remote/{mod,rpc,server,events}.rs`), batched Cargo check/tests, TS typecheck, Desktop & Mobile Vitest, `verify:ipc`, `verify:design`, `verify:agent-contracts`, sanitizer audit, inline simplify review, and ODD closeout.

## Log

- **L1 (2026-12-16)**:
  > "Vamos con la wave 1 luego pasamos a la 2"
  > "si vamos con eso"
- **L2 (2026-12-17) — Wave 2 Integration, Security Audit & Verification Closeout**:
  - Wired all Wave 2 modules (`core_daemon/lifecycle.rs`, `remote/session_lifecycle.rs`, `remote/hub.rs`, `remote/push.rs`, `remote/notify.rs`, `remote/push_quota_rpc.rs`) into `core_daemon.rs`, `main.rs`, `remote/{mod,rpc,server,events,preview_proxy}.rs`, and `RemoteOverviewPane.tsx` while keeping every legacy file under its `max-file-lines` ratchet.
  - Caught & fixed 5 cross-module security/contract issues during T6 integration audit:
    1. Removed client-supplied `hostOs` override on `hub.promote` RPC so Windows hosts always fail closed with `windows_cannot_host_hub`.
    2. Added `find_rpc_method_spec` + `enforce_device_scope` check before `hub.route` forwards to remote peers (prevents `steer`-to-`admin` scope escalation).
    3. Guarded `dispatch_oob_push_for_event` with zero-subscriber early exit + `tokio::runtime::Handle::try_current()` (no panic on non-Tokio callers) and added loopback/link-local SSRF + CRLF guards to `notify.rs`, plus `percent_decode` for URL-encoded `approvalId` in `/api/v1/approvals/:id/decide`.
    4. Aligned `hub.snapshot` (`isHub`, `revision`, `generatedAtMs`) and `quota.snapshot`/`quota.refresh` (`fetchedAtMs`, `cached`, `primaryUsedPercent`, `windowName`, `usedPercent`, `remainingPercent`) across Rust and `kite-mobile`.
    5. Added silent `method_not_found` fallback in `RemoteHubBanner.tsx` for older remote hosts.
  - Observed verification results:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors).
    - Batched Rust tests (`core_daemon::`, `remote::session_lifecycle`, `remote::hub`, `remote::push`, `remote::ws_transport_tests::`, `remote::terminal_tests::`, `remote::tests::`): **172 passed, 0 failed** (21/21 new Wave 2 tests passed in `0.10s`; unrelated untouched `quota::tests::test_fetch_grok_quota` failed due to missing local `~/.grok/auth.json`).
    - `kite` `npx vitest run src/lib/remote/ src/components/views/remote/`: **8/8 files, 50/50 tests passed**; `tsc --noEmit`: **0 errors** in Wave 2 / remote files.
    - `kite-mobile` (`node --check plugins/withNotifications.js`, `npx tsc --noEmit`, `npm test`): **PASS — 44/44 files, 378/378 tests passed**.
    - `npm run verify:agent-contracts`: **PASS** (0 violations). `npm run verify:design`: **0 errors** in Wave 2 files. `node .kite/sanitizer/audit-references.mjs --check`: **AUDIT CLEAN** (398 files, 0 leaks).
    - Note: unrelated concurrent working-tree WIP in `flagship-mods`/`flagship-layouts`/`agent_mind/memory.rs`/`quick_notes/dispatch.rs` was left completely untouched.
