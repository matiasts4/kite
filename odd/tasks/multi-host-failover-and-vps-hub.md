# Multi-Host Failover & Always-On VPS Hub Presence

Objective: Eliminate Kite Mobile's hard dependency on the primary Desktop PC being powered on by combining (A) client-side resilient multi-host failover, live reachability probing, silent VPS auto-provisioning, and never-hidden host switching in `kite-mobile` with (B) always-on Linux VPS Hub peer check-in (`hub.peer_checkin` / `hub.peer_offline`, `--hub` / `KITE_HUB_MODE=1`, persisted peer last-seen digests, and automatic Desktop-to-Hub presence reporting) in `kite`.
Status: completed. Branch: `feat/linux-port-and-remote-nodes` (`kite`), `feat/desktop-visual-parity` (`kite-mobile`). Scope Tier: `Tier 3 (Cross-Repo Remote Hub Protocol + Mobile Multi-Host Failover & Offline UX)`. Delivery: `ask-on-risk`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub remote::tests headless_server::`, `npx tsc --noEmit`, `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm --prefix ../kite-mobile run typecheck`, `npm --prefix ../kite-mobile test`, `npm --prefix ../kite-mobile run export:android`.
Agent Impact: none — extends remote gateway Hub RPCs, headless `--hub` bootstrap flag, Desktop peer check-in heartbeat, and `kite-mobile` transport/UI without modifying agent MCP tool schemas, `agent_mind/`, autonomy policies, routines, ESTOP contracts, or bundled skills.
Does not change protected zones (`TitleBar.tsx`, `WindowCaptionOverlay.tsx`, `StatusBar.tsx`).

## Specs

- **S1 — Always-On VPS Hub Peer Check-In, Persisted Last-Seen Digests & `--hub` Auto-Promote (`src-tauri/src/remote/hub.rs`, `client.rs`, `rpc.rs`, `server.rs`, `headless_server.rs`)**:
  - Verbatim:
    > "Quiero que validemos un problema de arquitectura que creo que encontré. Últimamente. Y bueno, básicamente intentaré hablarles desde el celular y no se conectó. ¿Por qué? Bueno, básicamente porque no tenía el equipo. principal encendido. Iniciada la aplicación. Ahora, mi pregunta es no tenemos dos opciones, tanto el equipo principal como la VPS. Eh, la idea sería que se pudiera acceder si es que uno de los dos está encendido, no s no dejando fijos la necesidad de tener encendido solamente el equipo principal, sino que si la VPS está encendida. También poder conectar."
    > "Quiero A+B"
- **L2 (2026-12-22 — Observed Verification & Closeout)**:
  - `kite` backend (`12d7d70`):
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub_tests:: remote::tests:: remote::client::tests:: headless_server::tests::`: **108 passed, 0 failed**.
    - `npx tsc --noEmit`: **PASS** (0 errors).
    - `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`: **1/1 file, 5/5 passed**.
    - `npm run verify:ipc`: **PASS** (0 new broken IPC contracts); `npm run verify:design`: **PASS** (0 blocking errors); `npm run verify:agent-contracts`: **PASS**; `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (351 files, 0 leaks).
  - `kite-mobile`:
    - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
    - `npm test` (Vitest): **52/52 files, 405/405 tests passed** (`hostFailover.test.ts` 4/4, `hostFailover.store.test.ts` 2/2).
    - `npm run export:android`: **PASS** (3,779 modules bundled into `.expo-verify-dist`).
  - Inline 4-angle `simplify-code` pass: clean reuse (`hostFailover.ts`, `sanitize_peer_urls`), zero silent actionable errors, parallel non-blocking host probing, and full root-cause coverage across both mobile and VPS Hub layers.
  - Risk: item 1 (additive `hub-state.json` `checkedInPeers` & backwards-compatible `PairedHost` metadata), item 2 (sanitized peer URLs + `"self"`/`"local"` spoof rejection + silent VPS pairing via authenticated `pair_handoff`), item 3 (additive `hub.peer_checkin`, `hub.peer_offline`, `/api/v1/health` `isHub`/`hostOs`, `system.bootstrap.hubStatus`), item 4 (parallel cross-host failover & 120s peer TTL staleness), item 6 (cross-repo Rust/Vitest/Android bundle verification; live VPS `--hub` deploy & phone APK install pending user release step).
  - Behavior:
    - Add additive Hub RPCs `hub.peer_checkin` (`Steer` scope, `DesktopAllowed`) and `hub.peer_offline` (`Steer` scope, `DesktopAllowed`) in `src-tauri/src/remote/hub.rs`:
      - Accept bounded peer presence payloads (`nodeId`, `name`, `baseUrl`, `candidateUrls` capped at 8 sanitized URLs, `hostOs`, `liveRunCount`, `pendingApprovalCount`, `errorCount`, `workspaceCount`, `threads` capped at 20, `approvals` capped at 20) with zero raw secrets/tokens.
      - Persist checked-in peer summaries atomically inside `hub-state.json` so Hub restarts preserve offline `lastSeenUnixMs` and frozen peer thread summaries.
      - Mark peers stale/unreachable automatically when `now_ms - last_seen_unix_ms > PEER_STALE_AFTER_MS` (`120_000` ms) or after explicit `hub.peer_offline`, normalizing offline peers via `normalize_digest` (`reachable: false`, `liveRunCount: 0`, running threads frozen to `"offline"` with `lastSeenUnixMs`).
    - Upgrade `hub.snapshot` to combine local digest + checked-in peer digests + outbound `remote_node_list()` peers (deduped by `node_id` / normalized `base_url`, preserving richer checked-in peer threads/approvals/candidateUrls).
    - Expose `isHub` and `hostOs` additively on `GET /api/v1/health` (`server.rs`) and `hubStatus` + `"hub"` capability on `system.bootstrap` (`rpc.rs`).
    - Add `--hub` CLI flag and `KITE_HUB_MODE=1|true|yes` env var to `src-tauri/src/headless_server.rs` so non-Windows headless servers auto-promote to Hub on boot (Windows rejects cleanly with `windows_cannot_host_hub`).
    - Wire automatic Desktop -> Hub check-in inside `src-tauri/src/remote/client.rs`: when Desktop connects to a remote node whose `system.bootstrap` reports `hubStatus.isHub == true` (or `hub.status` indicates Hub), immediately send `hub.peer_checkin` with Desktop's local digest + candidate URLs, refresh periodically (`HUB_CHECKIN_INTERVAL = 30s`) while connected, and send best-effort `hub.peer_offline` on clean disconnect/shutdown.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub headless_server::`

- **S2 — Desktop Hub Banner Peer & Check-In Visibility (`src/lib/ipc/remoteHub.ts`, `src/components/views/remote/RemoteHubBanner.tsx`)**:
  - Behavior:
    - Extend `HubNodeDigest` with optional `candidateUrls?: string[]`.
    - Display online/offline peer node names clearly in `RemoteHubBanner.tsx` when Hub snapshot includes checked-in peers (while preserving graceful degradation on older hosts).
  - Checks: `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`

- **S3 — Mobile Cross-Host Failover, Parallel Reachability Probing & Silent VPS Auto-Provisioning (`kite-mobile/src/{storage/hostStore,wire/protocol,state/hostFailover,state/kiteStore}.ts`)**:
  - Verbatim:
    > "la idea sería que se pudiera acceder si es que uno de los dos está encendido, no s no dejando fijos la necesidad de tener encendido solamente el equipo principal, sino que si la VPS está encendida. También poder conectar."
    > "Quiero A+B"
- **L2 (2026-12-22 — Observed Verification & Closeout)**:
  - `kite` backend (`12d7d70`):
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub_tests:: remote::tests:: remote::client::tests:: headless_server::tests::`: **108 passed, 0 failed**.
    - `npx tsc --noEmit`: **PASS** (0 errors).
    - `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`: **1/1 file, 5/5 passed**.
    - `npm run verify:ipc`: **PASS** (0 new broken IPC contracts); `npm run verify:design`: **PASS** (0 blocking errors); `npm run verify:agent-contracts`: **PASS**; `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (351 files, 0 leaks).
  - `kite-mobile`:
    - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
    - `npm test` (Vitest): **52/52 files, 405/405 tests passed** (`hostFailover.test.ts` 4/4, `hostFailover.store.test.ts` 2/2).
    - `npm run export:android`: **PASS** (3,779 modules bundled into `.expo-verify-dist`).
  - Inline 4-angle `simplify-code` pass: clean reuse (`hostFailover.ts`, `sanitize_peer_urls`), zero silent actionable errors, parallel non-blocking host probing, and full root-cause coverage across both mobile and VPS Hub layers.
  - Risk: item 1 (additive `hub-state.json` `checkedInPeers` & backwards-compatible `PairedHost` metadata), item 2 (sanitized peer URLs + `"self"`/`"local"` spoof rejection + silent VPS pairing via authenticated `pair_handoff`), item 3 (additive `hub.peer_checkin`, `hub.peer_offline`, `/api/v1/health` `isHub`/`hostOs`, `system.bootstrap.hubStatus`), item 4 (parallel cross-host failover & 120s peer TTL staleness), item 6 (cross-repo Rust/Vitest/Android bundle verification; live VPS `--hub` deploy & phone APK install pending user release step).
  - Behavior:
    - Extend `PairedHost` additively in `hostStore.ts` with optional `isHub?: boolean`, `hostOs?: string`, `role?: 'desktop' | 'vps' | 'hub'`, and `autoPairedFromHostId?: string` (100% backwards-compatible with existing AsyncStorage payloads).
    - Extend `HealthResponseSchema` (`isHub?`, `hostOs?`), `BootstrapPayloadSchema` (`hubStatus?`), and `HubNodeDigestSchema` (`candidateUrls?`) in `src/wire/protocol.ts`.
    - Add `src/state/hostFailover.ts` with:
      - `probeHostReachability(host, opts)`: parallel `/api/v1/health` probe across a host's candidate URLs (2.5s timeout, fast-resolving on first healthy URL).
      - `probeAllHosts(hosts, opts)`: probes all paired hosts concurrently.
      - `selectBestReachableHost({ hosts, preferredHostId, probes })`: keeps `preferredHostId` when reachable; otherwise picks the best reachable fallback host (prioritizing `isHub: true`, then VPS/Linux always-on role, then lowest latency).
    - Wire into `kiteStore.ts`:
      - Store `hostReachabilityById`, `failoverNotice`, `autoFailoverInProgress`, `probeAllHosts()`, `dismissFailoverNotice()`.
      - On `init()` and `connectActiveHost()`: if `activeHost` fails to connect (unreachable/timeout) and `hosts.length > 1`, probe all paired hosts in parallel and seamlessly fail over to the best reachable host, hydrating its cache, connecting WS, and setting `failoverNotice` (with no-thrash guard so it never loops).
      - Persist `isHub`/`hostOs`/`role` onto the active `PairedHost` on `refreshBootstrap()`.
      - Silent background VPS auto-provisioning (`autoProvisionDesktopRemoteNodes()`): when connected to a host with `remoteNodes` capability, discover connected remote nodes (`remote_nodes.list`) not yet present in `hosts` and silently pair them via `remote_nodes.pair_handoff` into `hostStore` **without switching `activeHost`** (with per-session dedupe guard so failures never spam).
  - Checks: `npm --prefix ../kite-mobile test`

- **S4 — Mobile Never-Trapped Offline UI, Persistent Host Switcher & Hub Peer Navigation (`kite-mobile/app/(tabs)/{index,voice}.tsx`, `src/components/{ConnectionBanner,SettingsCards,vps/HostSwitcherPill,vps/HostMissionDeckSheet}.tsx`, `docs/remote-protocol-v1.md`)**:
  - Verbatim:
    > "actualmente creo que solamente funciona con el equipo principal encendido, porque no me apareció ninguna opción. Eh, ni bueno, no puedes seleccionar nada, básicamente."
    > "Quiero A+B"
- **L2 (2026-12-22 — Observed Verification & Closeout)**:
  - `kite` backend (`12d7d70`):
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub_tests:: remote::tests:: remote::client::tests:: headless_server::tests::`: **108 passed, 0 failed**.
    - `npx tsc --noEmit`: **PASS** (0 errors).
    - `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`: **1/1 file, 5/5 passed**.
    - `npm run verify:ipc`: **PASS** (0 new broken IPC contracts); `npm run verify:design`: **PASS** (0 blocking errors); `npm run verify:agent-contracts`: **PASS**; `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (351 files, 0 leaks).
  - `kite-mobile`:
    - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
    - `npm test` (Vitest): **52/52 files, 405/405 tests passed** (`hostFailover.test.ts` 4/4, `hostFailover.store.test.ts` 2/2).
    - `npm run export:android`: **PASS** (3,779 modules bundled into `.expo-verify-dist`).
  - Inline 4-angle `simplify-code` pass: clean reuse (`hostFailover.ts`, `sanitize_peer_urls`), zero silent actionable errors, parallel non-blocking host probing, and full root-cause coverage across both mobile and VPS Hub layers.
  - Risk: item 1 (additive `hub-state.json` `checkedInPeers` & backwards-compatible `PairedHost` metadata), item 2 (sanitized peer URLs + `"self"`/`"local"` spoof rejection + silent VPS pairing via authenticated `pair_handoff`), item 3 (additive `hub.peer_checkin`, `hub.peer_offline`, `/api/v1/health` `isHub`/`hostOs`, `system.bootstrap.hubStatus`), item 4 (parallel cross-host failover & 120s peer TTL staleness), item 6 (cross-repo Rust/Vitest/Android bundle verification; live VPS `--hub` deploy & phone APK install pending user release step).
  - Behavior:
    - Always show `<HostSwitcherPill>` in `app/(tabs)/index.tsx` whenever `hosts.length > 0` (even when `connectionState !== 'connected'`); keep QR pairing accessible inside `HostMissionDeckSheet` and Settings rather than hiding the host switcher offline.
    - Add a calm dismissible `FailoverNoticeBanner` in `app/(tabs)/index.tsx` when `failoverNotice` is active, showing which fallback host connected and letting the user switch hosts in 1 tap.
    - Upgrade `ConnectionBanner.tsx` with an optional `onSwitchHost` + `switchHostLabel` action so offline states offer 1-tap switching to another paired host (or opening Mission Deck) right alongside Retry.
    - In `app/(tabs)/voice.tsx`: when disconnected and `hosts.length > 0`, tapping the orb or offline chip opens `HostMissionDeckSheet` instead of forcing `/pair` (keeping `/pair` only when `hosts.length === 0`).
    - Upgrade `HostMissionDeckSheet.tsx`, `HostSwitcherPill.tsx`, and `SavedHostsCard` in `SettingsCards.tsx`:
      - Probe all paired hosts on sheet open (`probeAllHosts()`), showing live online/offline status dots, measured latency, and `HUB` badges on every paired host.
      - Always allow switching to any paired host regardless of current connection state.
    - Wire `handleOpenHubThread` and `onSwitchNode` on `HubUrgencyInboxBanner` in `app/(tabs)/index.tsx` so tapping a peer node thread either switches to that paired reachable host and opens the thread, or surfaces a clear offline message (*"<Host> sin conexión · visto hace X"*) instead of opening an invalid thread on the Hub.
    - Document additive `hub.peer_checkin`, `hub.peer_offline`, `/api/v1/health` (`isHub`, `hostOs`), and `system.bootstrap.hubStatus` in `docs/remote-protocol-v1.md`.
  - Checks: `npm --prefix ../kite-mobile run typecheck`, `npm --prefix ../kite-mobile test`, `npm --prefix ../kite-mobile run export:android`

## Tasks

- [x] **T1** (`S1`, Risk: `item 1 (persisted hub-state peer summaries), item 2 (sanitized peer check-in & URL validation), item 3 (additive hub.peer_checkin/peer_offline, health & bootstrap fields), item 4 (periodic Desktop-to-Hub check-in & TTL staleness)`): Implement Hub peer check-in/offline RPCs + persisted peer digests in `src-tauri/src/remote/hub.rs`, `--hub`/`KITE_HUB_MODE` in `headless_server.rs`, `/api/v1/health` + `system.bootstrap.hubStatus` in `server.rs`/`rpc.rs`, Desktop automatic check-in in `client.rs`, and unit tests.
- [x] **T2** (`S2`, Risk: `item 3 (additive HubNodeDigest.candidateUrls)`): Update `src/lib/ipc/remoteHub.ts`, `src/components/views/remote/RemoteHubBanner.tsx`, and `RemoteHubBanner.test.tsx`.
- [x] **T3** (`S3`, Risk: `item 1 (backwards-compatible PairedHost metadata), item 2 (secure silent VPS token provisioning without leaking secrets), item 3 (additive mobile protocol schemas), item 4 (cross-host failover race & anti-thrash guard)`): Implement `hostStore.ts`, `protocol.ts`, `src/state/hostFailover.ts` (+ tests), and `kiteStore.ts` multi-host failover + silent VPS auto-provisioning (+ tests).
- [x] **T4** (`S4`, Risk: `item 3 (protocol docs parity), item 6 (mobile UI & export verification)`): Keep `<HostSwitcherPill>` always visible offline, add `FailoverNoticeBanner`, upgrade `ConnectionBanner`, `voice.tsx`, `HostMissionDeckSheet`, `HostSwitcherPill`, `SavedHostsCard`, Hub peer thread navigation, and update `docs/remote-protocol-v1.md`.
- [x] **T5** (`S1-S4`, Risk: `item 6 (full cross-repo verification)`): Run Rust check/tests, Desktop TS/Vitest/`verify:ipc`/`verify:design`/`verify:agent-contracts`/`audit-references`, `kite-mobile` typecheck/Vitest/`export:android`, `simplify-code` review pass, and close ODD.

## Log

- **L1 (2026-12-22 — Verbatim request)**:
  > "Quiero que validemos un problema de arquitectura que creo que encontré. Últimamente. Y bueno, básicamente intentaré hablarles desde el celular y no se conectó. ¿Por qué? Bueno, básicamente porque no tenía el equipo. principal encendido. Iniciada la aplicación. Ahora, mi pregunta es no tenemos dos opciones, tanto el equipo principal como la VPS. Eh, la idea sería que se pudiera acceder si es que uno de los dos está encendido, no s no dejando fijos la necesidad de tener encendido solamente el equipo principal, sino que si la VPS está encendida. También poder conectar. Que bueno, actualmente creo que solamente funciona con el equipo principal encendido, porque no me apareció ninguna opción. Eh, ni bueno, no puedes seleccionar nada, básicamente."
  > "Quiero A+B"
- **L2 (2026-12-22 — Observed Verification & Closeout)**:
  - `kite` backend (`12d7d70`):
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (0 errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::hub_tests:: remote::tests:: remote::client::tests:: headless_server::tests::`: **108 passed, 0 failed**.
    - `npx tsc --noEmit`: **PASS** (0 errors).
    - `npx vitest run src/components/views/remote/RemoteHubBanner.test.tsx`: **1/1 file, 5/5 passed**.
    - `npm run verify:ipc`: **PASS** (0 new broken IPC contracts); `npm run verify:design`: **PASS** (0 blocking errors); `npm run verify:agent-contracts`: **PASS**; `node .kite/sanitizer/audit-references.mjs --check`: **`[AUDIT CLEAN]`** (351 files, 0 leaks).
  - `kite-mobile`:
    - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors).
    - `npm test` (Vitest): **52/52 files, 405/405 tests passed** (`hostFailover.test.ts` 4/4, `hostFailover.store.test.ts` 2/2).
    - `npm run export:android`: **PASS** (3,779 modules bundled into `.expo-verify-dist`).
  - Inline 4-angle `simplify-code` pass: clean reuse (`hostFailover.ts`, `sanitize_peer_urls`), zero silent actionable errors, parallel non-blocking host probing, and full root-cause coverage across both mobile and VPS Hub layers.
  - Risk: item 1 (additive `hub-state.json` `checkedInPeers` & backwards-compatible `PairedHost` metadata), item 2 (sanitized peer URLs + `"self"`/`"local"` spoof rejection + silent VPS pairing via authenticated `pair_handoff`), item 3 (additive `hub.peer_checkin`, `hub.peer_offline`, `/api/v1/health` `isHub`/`hostOs`, `system.bootstrap.hubStatus`), item 4 (parallel cross-host failover & 120s peer TTL staleness), item 6 (cross-repo Rust/Vitest/Android bundle verification; live VPS `--hub` deploy & phone APK install pending user release step).
