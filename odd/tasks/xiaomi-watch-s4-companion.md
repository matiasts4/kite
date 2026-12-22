# Xiaomi Watch S4 Companion App & Wrist Agent Control

Objective: Build a standalone Xiaomi Vela QuickApp (`packages/kite-watch-vela/`, `.rpk` for Xiaomi Watch S4 `M2425W1`, `466x466`) paired with `../kite-mobile` (Android) and Kite's `kite-remote/v1` gateway so a curated roster of agents and their live Pack figures sync to the wrist, users can talk or place continuous voice calls to synced agents via Android Bluetooth HFP/SCO, and pending approvals or ESTOP can be handled fail-closed from the smartwatch.
Slug: xiaomi-watch-s4-companion
Status: in_progress (kite backend, kite-mobile v0.7.0 b29 APK + local update, and Watch S4 v0.2.0 b4 RPK built & verified; awaiting physical M2425W1 + Android live test)
Module: remote-wearable-companion
Scope Tier: Tier 3 (New Wearable Client Package + Compact Remote Protocol + Android Bridge)
Branch: feat/linux-port-and-remote-nodes
Agent Impact: none — adds read-only watch digest projections, additive optional `agentId`/`threadId` targeting on remote voice turns, and a separate wearable client package without altering agent MCP schemas, `agent_mind/` prompt compilation, autonomy policies, routines, ESTOP contracts, or bundled skills.
Risk: item 2 (shared-keystore interconnect auth & fail-closed wrist approvals), item 3 (additive `kite-remote/v1` watch digest & voice targeting contracts), item 4 (flaky Bluetooth disconnect ordering & dual-resolution approval sync), item 5 (new `packages/kite-watch-vela` build toolchain & native Android HFP/SCO/interconnect modules in `../kite-mobile`), item 6 (physical `M2425W1` Global firmware gate required before full UI buildout)
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::`, `npm --prefix packages/kite-watch-vela test`, `npm --prefix ../kite-mobile test`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`
Does not change protected zones (full-height 3-column shell chrome, `WindowCaptionOverlay.tsx`, bottom `StatusBar.tsx`).

### Non-Goals & Hard Boundaries

- **No OS/firmware replacement:** Target stock HyperOS 2 / Xiaomi Vela (`M2425W1`, 47mm Global Bluetooth-only, no Wi-Fi, power-only 2-pin dock).
- **No on-watch `@system.record` capture:** Xiaomi Vela disables `@system.record` on Watch S4 despite the physical microphone; all voice input routes via Android Bluetooth HFP/SCO (16 kHz mono PCM16).
- **No full thread/diff explorer on wrist:** Keep the watch surface scoped to a curated roster (max 6 agents), short reply snippets, voice dictation/call, and fail-closed approvals.
- **No reliance on stock Global notification action buttons:** Global Watch S4 notifications are read-only; approvals live inside `KiteWatch.rpk`.
- **Clean licensing:** Zero GPL/AGPL code copied into Kite, `packages/kite-watch-vela/`, or `../kite-mobile`.

## Specs

- **S1 — Hardware Smoke Probe & Watch Packaging Gate (`M2425W1` + Android)**:
  - Verbatim:
    > "Es M2425w1, el telefono es android"
    > "Vamos con la opcion 1"
  - Behavior:
    - Scaffold `packages/kite-watch-vela/` targeting Xiaomi Watch S4 (`466x466`, `designWidth: 233`, circular bezel safe inset `>= 53px`, `.rpk` bundle `< 500 KB`) with deterministic manifest validation, sprite asset packing from `public/assets/pixelfx/chars/`, and a minimal smoke-test screen displaying one Pack figure and a `Ping` button over `@system.interconnect`.
    - Add a matching minimal `@system.interconnect` echo receiver in `../kite-mobile` (Android, shared package/keystore).
    - **Premise Verification Gate:** Install the minimal `.rpk` onto the physical `M2425W1` and confirm bidirectional `Ping`/`Pong` over Mi Fitness `@system.interconnect` BEFORE implementing `T4`–`T6`. If Global `M2425W1` firmware blocks `@system.interconnect` while allowing `.rpk` sideloading, pivot the transport adapter to direct Bluetooth RFCOMM SPP V2 + `AuthKey`; if `.rpk` sideloading itself is blocked by firmware, pivot to zero-sideload Favorite-Contact `CallRedirectionService` + HFP/SCO voice mode.
  - Checks: `npm --prefix packages/kite-watch-vela test` (manifest schema, `designWidth === 233`, bundle budget `< 500 KB`, interconnect framing unit tests); physical `M2425W1` sideload + `Ping`/`Pong` check (`[MANUAL HARDWARE GATE]`).

- **S2 — Compact Watch Digest & Curated Agent Roster (`kite-remote/v1`)**:
  - Verbatim:
    > "que algunos agentes y sus figuras se sincronicen y que se les pueda hblar"
    > "Opcion 1"
  - Behavior:
    - Add read-only `watch.digest` RPC (`observe` scope) and `GET /api/v1/watch/digest` HTTP endpoint in `src-tauri/src/remote/` returning a compact payload (`<= 4 KB` serialized JSON) containing:
      - `roster[]` (max 6 items: Argos + pinned agents from `AgentProfile.pinned`, sorted by urgency then `order`), each with `{ agentId, name, figureId, liveState, activeThreadId, machine, lastSnippet, recentMessages, unreadCount }`.
      - `recentMessages[]` carries up to 4 chronological multi-line assistant/user messages (`<= 240` chars each) so the wrist conversation screen displays full readable agent replies instead of single-line clips, trimming gracefully to preserve the `<= 4 KB` ceiling.
      - Canonical `figureId` mapped to bundled Pack assets (`argos | alpha | tracker | hunter | sentinel | scout | watcher | coordinator`) and `liveState` (`working | waiting | needs_you | done | issue | retired`), eliminating Bluetooth image transfers.
      - `pendingApprovals[]` (max 8 items) with `{ approvalId, threadId, agentId, riskTier, summary, machine, createdAtUnixMs }` where `summary` is truncated to `<= 40` chars and `riskTier` is `low | high | critical`.
      - `estopActive`, `runningCount`, `latestSeq`, and `generatedAtMs`.
    - Populate live local node counts (`live_run_count`, `pending_approval_count`, `error_count`, `workspace_count`, `threads`, `approvals`) in `src-tauri/src/remote/hub.rs` (`hub.snapshot`) instead of zeroed placeholders.
    - Extend `dispatch_oob_push_for_event` (`src-tauri/src/remote/push_quota_rpc.rs`) to also notify on `needs_you` and `estop_changed` while preserving the zero-content privacy contract.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::` covering roster cap (`<= 6`), Pack figure/state mapping, 4 KB payload bound, non-zero local `hub.snapshot` counts, and OOB push triggers.

- **S3 — Watch S4 Native Roster UI, Live Pack Figures & Flaky-BT Sync (`packages/kite-watch-vela/` + `../kite-mobile`)**:
  - Verbatim:
    > "La idea seria crear un entorno con tal de que sea manipulable y manejable desde el smartwatch, que algunos agentes y sus figuras se sincronicen"
  - Behavior:
    - Bundle the `public/assets/pixelfx/chars/*.png` Pack state sprites (`~140 KB` total) and a compact resized Argos emblem inside `KiteWatch.rpk` (`< 500 KB` total).
    - Render a calm obsidian (`#000000`) Watch S4 UI inside the `>= 53px` circular safe zone:
      - **Agent Home (`pages/index`)**: top arc pagination dots + quiet pending indicator, borderless Pack pixel sprite matching `liveState`, agent name + 6px status dot + readable 2-line preview, swipe/crown agent switching, and a 3-icon circular bottom dock (`Chat`, off-white `Mic`, graphite `Call`).
      - **Live Conversation Feed (`pages/chat`)**: compact `[sprite] Agent` top pill, scrollable multi-line agent replies + quiet right-aligned user bubbles + right scroll cue, and floating bottom `Mic` + `Call` circular controls.
      - **Voice (`pages/voice`)** & **Approvals (`pages/approvals`)**: tabular timer + restrained monochrome voice meter + multi-line live transcript; centered `Critical · N of M` top arc (zero bezel clipping), monospace command card, equal `Deny` / `Confirm` pills, and discreet `Hold for ESTOP` control.
    - Enforce RTOS & flaky-BT resilience:
      - Watch generates an idempotent `reqId` per outbound action.
      - `onShow()` throttles refresh (`>= 2000ms` cooldown) so wrist-raises never storm Bluetooth.
      - Slow turns (`> 12s`) transition cleanly to an async job-poll / `/last` state fetch upon reconnect or next wake without duplicating prompts.
    - Implement a watch bridge controller in `../kite-mobile` syncing `watch.digest` deltas to `KiteWatch.rpk` over the selected transport adapter (`@system.interconnect` primary, clean adapter seam for SPP V2 fallback).
  - Checks: `npm --prefix packages/kite-watch-vela test` (reducer, `onShow` throttle, `reqId` idempotency, `/last` recovery, bundle size `< 500 KB`); `npm --prefix ../kite-mobile test` (watch bridge framing & delta sync).

- **S4 — Agent-Targeted Voice Dictation & Continuous Call via BT HFP/SCO (`kite-mobile` + `remote/voice.rs`)**:
  - Verbatim:
    > "apretar un botón para que me escuche. Y se le manda un mensaje automáticamente a la conversación."
    > "realizar llamadas o mandarle mensajes"
    > "contestar desde el smartwatch... sesiones del computador, que bueno, pasaría también por el móvil"
  - Behavior:
    - Extend `src-tauri/src/remote/voice.rs` (`voice.argos.turn`) additively to accept optional `agentId` and `threadId`, and add a native headless fallback when the Desktop GUI WebView is not attached (`voice.transcribe` -> `thread.send` targeting that `threadId`/agent's active thread) so daemon/VPS sessions respond reliably from the wrist.
    - On `KiteWatch.rpk`:
      - Tapping **`Hablar`** on an agent card sends `{ type: "voice.dictate", agentId, threadId, reqId }` to `../kite-mobile`. Android acquires `AudioManager.MODE_IN_COMMUNICATION` + `AudioDeviceInfo.TYPE_BLUETOOTH_SCO`, captures 16 kHz mono PCM16 from the Watch S4 microphone until VAD end-of-speech (or tap Stop), streams audio to Kite `remote/voice.rs`, auto-posts the prompt to that agent's session, plays a short confirmation chime, and pushes the concise reply snippet back to the watch card.
      - Tapping **`Llamar`** sends `{ type: "voice.call.start", agentId, threadId, reqId }`. Android starts an `androidx.core:core-telecom` session routed to `TYPE_BLUETOOTH_SCO` bridged to Kite `voice.realtime.start` / Argos Voice Mode with bidirectional watch mic + speaker audio until Hangup.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::voice` (optional `agentId`/`threadId`, headless fallback routing, backwards compat when omitted); `npm --prefix ../kite-mobile test` (dictate/call state machine & SCO routing controller tests).

- **S5 — Fail-Closed Approvals, Dual-Resolution Sync & Wrist ESTOP**:
  - Verbatim:
    > "Opcion 1"
  - Behavior:
    - Render a high-priority Urgency/Approval overlay on `KiteWatch.rpk` whenever `pendingApprovals[]` is non-empty, displaying `LOW | HIGH | CRITICAL` badge, 40-char action summary, and large round `Approve` and `Deny` buttons, plus an accessible `ESTOP` control with two-tap confirmation (`system.estop.activate`, `Any` scope).
    - Enforce safety invariants:
      - **Fail-closed:** Bluetooth disconnect, timeout, or app exit NEVER sends an approval decision.
      - **Critical guard:** `CRITICAL` approvals require explicit per-item tap confirmation (zero auto-allow/batch shortcuts).
      - **Dual-resolution sync:** Decisions made on Desktop or `kite-mobile` immediately clear the watch card via digest sync; decisions tapped on Watch S4 call authenticated `POST /api/v1/approvals/:id/decide` via `kite-mobile` using the watch's idempotent `reqId`.
  - Checks: `npm --prefix packages/kite-watch-vela test` (fail-closed state transitions, `CRITICAL` guard, dual-resolution clear); `npm --prefix ../kite-mobile test` (approval relay idempotency & ESTOP dispatch).

- **S6 — Protocol Documentation & Verification Gate**:
  - Behavior:
    - Document `watch.digest`, `GET /api/v1/watch/digest`, and additive `voice.argos.turn` `agentId`/`threadId`/headless behavior in `docs/remote-protocol-v1.md`.
    - Run full verification across Kite Rust, TypeScript, IPC, design, agent-contracts, clean-room sanitizer, `packages/kite-watch-vela`, and `../kite-mobile`, plus complete the physical `M2425W1` + Android QA checklist.
  - Checks: All commands listed in `Test runner` pass with zero errors and zero sanitizer findings.

- **S7 — Continuous Background Conversation Sync & Background Voice Playback (`../kite-mobile`)**:
  - Verbatim:
    > "las conversaciones deben seguir sincronizándose en segundo plano porque ahora mismo. Es como si se detuviera todo. Y cargara todo simplemente cuando estoy dentro y en ese trial. Es decir, es como síncrono. Y no continúa cargando si es que está en segundo plano."
    > "Tampoco, bueno, no escucho nada. En el smartwatch... Puede ser, por ejemplo, algo como una conversación que escuche, porque tiene un parlante el smartwatch. O si no, todo por pantalla, bastante resumido... los textos tienen que ser bastante pequeños, los que se muestran al menos, una o dos líneas."
  - Behavior:
    - Leaving a thread screen in `../kite-mobile` MUST NOT unconditionally tear down WS subscriptions (`thread.unsubscribe`) for running (`liveRuns`) or recently active/watched threads; instead maintain a bounded background subscription pool (`<= 8` threads) that prioritizes `liveRuns`, focused thread, and watch-roster active threads, evicting only oldest idle threads beyond cap.
    - When `thread.started`, `thread.finished`, or `thread.summary_updated` arrives with a newer revision/timestamp while a thread is not open on screen (or the app is backgrounded), trigger a debounced silent background `thread.load` updating both `activeThreadById` (when loaded/watched) and local disk cache so opening any thread is immediate and up-to-date.
    - Enable background audio playback (`enableBackgroundPlayback: true` in `app.json`, `shouldPlayInBackground: true` in `src/voice/player.ts`) and route watch voice TTS audio over Android Bluetooth HFP/SCO (`USAGE_VOICE_COMMUNICATION` + `TYPE_BLUETOOTH_SCO`) so replies are audible on the Watch S4 speaker even when the phone is locked or backgrounded.
  - Checks: `npm --prefix ../kite-mobile test` covering bounded background subscription retention, background `thread.finished`/`thread.summary_updated` silent sync into cache+RAM, and background audio mode config.

- **S8 — Dual-Host Watch Interconnect (Notify for Xiaomi + Mi Fitness), Argos Sprite & Signing Parity**:
  - Verbatim:
    > "al menos también para Argos, su icono no corresponde. Se ve mal."
    > "La idea sería realmente tener conectividad para ambas, pero usaremos Notify por ahora."
  - Behavior:
    - Implement a clean-room Android Binder client in `../kite-mobile` targeting `com.xiaomi.wearable.XMS_WEARABLE_SERVICE` (`com.xiaomi.xms.wearable.IWearableInterface`, `Permission("data_manager")`) that declares `<queries>` for and supports BOTH **Notify for Xiaomi** (`com.mc.xiaomi1`, `com.mc.xiaomi1.huawei`) and **Mi Fitness** (`com.mi.health`, `com.xiaomi.wearable`) with selectable host mode (`auto | notify | mifitness`, defaulting to `auto` preferring Notify when available) in Settings.
    - Align `packages/kite-watch-vela/src/manifest.json` `package` to `"dev.kite.mobile"` (`versionCode: 4`) and sign the `.rpk` with PEM keys extracted from `../kite-mobile/android/app/debug.keystore` so APK and RPK certificates match bit-for-bit.
    - Map Argos figure to `coordinator` (`coordinator-*.png`, crowned blue/gold wolf) across `pack-sprites.mjs` and all `.ux` defaults; send structured object payloads (`conn.send({ data: { f: frame } })`) per Xiaomi Vela docs; keep all 5 watch screens strictly inside the `R = 233px` round bezel safe circle with compact 1–2 line summary copy and honest disconnected feedback.
  - Checks: APK vs RPK X.509 certificate SHA-256 fingerprint parity check; `npm --prefix packages/kite-watch-vela test`; `npm --prefix ../kite-mobile test`; `npm --prefix ../kite-mobile run build:apk` + `release:local`.

## Tasks

- [ ] **T1** (`S1`, Risk: `item 2 (shared keystore interconnect), item 5 (new Vela package toolchain), item 6 (physical M2425W1 firmware gate)`, route: `subagent:frontend`): Scaffold `packages/kite-watch-vela/` (466x466 manifest, Pack sprite packer, minimal Pack figure + `@system.interconnect` Ping/Pong `.rpk`, unit tests) and minimal Android `@system.interconnect` echo receiver in `../kite-mobile`. **Status:** `packages/kite-watch-vela/` + `dist/kite-watch-s4-smoke.rpk` (`16,228` B) + drop-in Kotlin/Expo kit complete & tested; `[NEEDS ../kite-mobile WIRE & PHYSICAL M2425W1 STOP GATE]`.
- [x] **T2** (`S2`, Risk: `item 3 (additive watch.digest RPC & GET /api/v1/watch/digest), item 4 (hub.snapshot local counts & OOB push concurrency)`, route: `subagent:backend`): Implement `watch.digest` RPC + HTTP endpoint (`src-tauri/src/remote/watch_digest.rs`), canonical Pack `figureId`/`liveState` projection, real local node counts in `src-tauri/src/remote/hub.rs`, and `needs_you`/`estop_changed` OOB push triggers in `push_quota_rpc.rs` + Rust unit tests (`RED -> GREEN`).
- [x] **T3** (`S4`, `S6`, Risk: `item 3 (additive voice.argos.turn agentId/threadId & headless fallback)`, route: `subagent:backend`): Extend `src-tauri/src/remote/voice.rs` + `voice_watch_routing.rs` for optional `agentId`/`threadId` targeting and explicit fail-closed headless STT -> `thread.send` routing when Desktop GUI is detached; forward targeting in `src/lib/remote/argosRemoteBridge.ts`; document additive contracts in `docs/remote-protocol-v1.md` + Rust/Vitest unit tests.
- [ ] **T4** (`S3`, Risk: `item 4 (flaky-BT idempotent reqId, onShow throttle, /last recovery), item 5 (< 500 KB .rpk asset budget)`, route: `subagent:frontend`): Build full `KiteWatch.rpk` curated roster UI (Argos + up to 6 pinned agents, bundled Pack sprites, `>= 53px` safe zone, flaky-BT state recovery) and `../kite-mobile` watch-bridge delta sync controller + unit tests. **Status:** `packages/kite-watch-vela/` (`dist/kite-watch-s4.rpk`, `178,056` B, 49 Pack sprites + Argos badge) & `android-companion/src/watchBridgeController.mjs` complete & tested (29/29); `[NEEDS ../kite-mobile WIRE]`.
- [ ] **T5** (`S4`, Risk: `item 2 (Android BLUETOOTH_CONNECT/RECORD_AUDIO permissions), item 4 (SCO audio lifecycle & disconnect cleanup), item 5 (native Android telecom/audio plugin in ../kite-mobile)`, route: `subagent:frontend`): Implement Android BT HFP/SCO 16 kHz capture (`Hablar` 1-turn auto-send dictation) and `androidx.core:core-telecom` continuous `Llamar` mode bridged to Kite `remote/voice.rs`, wired to `KiteWatch.rpk` buttons + unit tests. **Status:** Watch `pages/voice/index.ux`, `voiceScoStateMachine.mjs`, `KiteWatchVoiceAudioModule.kt`, `KiteWatchCallRedirectionService.kt`, and `withKiteWatchBridge.js` complete & tested; `[NEEDS ../kite-mobile WIRE & PHYSICAL M2425W1 AUDIO TEST]`.
- [ ] **T6** (`S5`, `S6`, Risk: `item 2 (fail-closed wrist approvals & ESTOP), item 4 (dual-resolution sync), item 6 (end-to-end verification)`, route: `inline`): Implement Watch S4 `LOW/HIGH/CRITICAL` approval overlay + 2-tap `ESTOP` + dual-resolution clearing, run full Rust/TS/Vela/Mobile/IPC/design/agent-contracts/sanitizer gates, and record physical `M2425W1` verification evidence. **Status:** Watch `pages/approvals/index.ux` + fail-closed state machine + Kite backend/TS/Vela/IPC/agent-contracts/sanitizer gates all verified; `[NEEDS ../kite-mobile TEST & PHYSICAL M2425W1 QA]`.
- [x] **T7** (`S2`, `S3`, `S5`, Risk: `item 3 (additive recentMessages[] on watch.digest within 4 KB ceiling), item 5 (< 500 KB .rpk budget)`, route: `subagent:frontend`): Upgrade Watch S4 app & `watch.digest` to v2 Calm Obsidian AMOLED design + scrollable multi-line conversation feed (`pages/chat/index.ux`, borderless Pack sprites, 3-icon circular bottom dock, centered non-clipping approval arc, `recentMessages[]` chronological tail + live optimistic append).
- [x] **T8** (`S7`, Risk: `item 4 (background WS subscription lifecycle & debounced silent sync race safety)`, route: `inline`): Implement continuous background conversation sync in `../kite-mobile` (`src/state/backgroundThreadSync.ts`, `kiteStore.ts`, `app/thread/[id].tsx`, `app.json` + `src/voice/player.ts` background audio) + Vitest unit tests (`RED -> GREEN`).
- [x] **T9** (`S8`, `S3`, `S4`, `S5`, Risk: `item 2 (Android BLUETOOTH_CONNECT/RECORD_AUDIO & fail-closed watch approvals), item 5 (native Kotlin Binder AIDL & HFP/SCO modules + Expo plugin in ../kite-mobile)`, route: `inline`): Wire dual-host Notify/Mi Fitness `KiteWatchInterconnectModule.kt`, BT HFP/SCO mic+speaker `KiteWatchVoiceAudioModule.kt`, `withKiteWatchBridge.js`, `src/watch/watchBridgeController.ts`, root hook, and Settings `WatchBridgeCard.tsx` in `../kite-mobile` + Vitest tests.
- [ ] **T10** (`S8`, `S6`, Risk: `item 2 (APK/RPK keystore parity), item 5 (466x466 circular safe-zone layout & Vela interconnect framing), item 6 (signed APK + RPK release verification)`, route: `inline`): Fix Watch S4 `.rpk` v4 (`argos -> coordinator` sprite, `dev.kite.mobile` package + `debug.keystore` PEM signing, object-wrapped Vela `conn.send`, safe-circle dock & compact 1–2 line UI), build signed `kite-mobile` v0.7.0 (`versionCode: 29`) APK + `release:local`, verify cert parity and all test/audit gates. **Status:** All automated builds, tests, cert SHA-256 parity (`fac61745...`), and local APK feed publication (`v0.7.0` b29) verified GREEN; `[NEEDS PHYSICAL M2425W1 + ANDROID LIVE TEST]`.

## Log

- **L1 (2026-12-21)**:
  > "quiero lanzar lo mismo para nuestra aplicación. Para poder controlar, o conectarse, básicamente a la aplicación mobile. Y poder utilizar también el, la versión como en un smartwatch. Pero enfocado en el modelo que yo tengo específicamente para ir probando y demás, que es un Xiaomi S4... la idea también podría ser algo como realizar llamadas o mandarle mensajes, apretar un botón para que me escuche. Y se le manda un mensaje automáticamente a la conversación... contestar desde el smartwatch... sesiones del computador, que bueno, pasaría también por el móvil"
  > "Es M2425w1, el telefono es android"
  > "La idea seria crear un entorno con tal de que sea manipulable y manejable desde el smartwatch, que algunos agentes y sus figuras se sincronicen y que se les pueda hblar, por ende creo debemos considerar crear la app para el smartwatch"
  > "Vamos con la opcion 1" (Mi Fitness + `@system.interconnect` with hardware smoke probe first, fallback to BT RFCOMM SPP V2 if blocked)
  > "Opcion 1" (Curated roster: Argos + pinned agents max 6 + live Pack figures + Hablar/Llamar via BT HFP/SCO + fail-closed `Approve/Deny/ESTOP`)
- **L2 (2026-12-21 — Kite Backend, Watch Vela Package & Drop-In Android Bridge Kit Delivery)**:
  - Verbatim user authorization: `"Si completa todo"`.
  - Delivered inside active workspace (`kite`):
    - **Backend (`T2`, `T3`)**: Added `src-tauri/src/remote/watch_digest.rs` (621L), `voice_watch_routing.rs` (186L), and `watch_digest_tests.rs`; wired `watch.digest` RPC (`observe`), `GET /api/v1/watch/digest`, real local counts in `hub.rs`, `needs_you`/`estop_changed` OOB notices in `push_quota_rpc.rs`/`push.rs`, fail-closed targeted headless fallback in `voice.rs` (3081L <= 3083 ratchet), `agentId`/`threadId` forwarding in `src/lib/remote/argosRemoteBridge.ts`, and `docs/remote-protocol-v1.md` §7.
    - **Watch S4 Vela Package (`packages/kite-watch-vela/`)**: Built full 4-page Xiaomi Vela QuickApp (`index`, `approvals`, `voice`, `smoke`) with `designWidth: 233`, `>= 53px` physical circular safe inset, `KWC1` chunked framing, `onShow` 2000ms throttle, slow-turn `/last` recovery, fail-closed `LOW/HIGH/CRITICAL` approvals + 2-tap `ESTOP`, packed 49 Pack sprites + 96x96 Argos badge (`152,143` B), built `dist/kite-watch-s4.rpk` (`178,056` B, `sha256:590a9d1e1293`) and `dist/kite-watch-s4-smoke.rpk` (`16,228` B, `sha256:f7eb61a3584d`), plus complete drop-in Android/Kotlin/Expo companion kit under `packages/kite-watch-vela/android-companion/` (since `../kite-mobile` sits outside this session's writable workspace boundary).
  - Real bugs caught & fixed during verification:
    1. `resolve_pack_figure_id`: switched to two-pass precedence so explicit Pack archetype names (`tracker`, `sentinel`, etc.) always override generic purpose keywords (`code` in `"Explore codebase"`).
    2. `voice_watch_routing`: gated headless fallback on explicit `agentId`/`threadId` or `allowHeadlessFallback: true` so untargeted `voice.argos.turn` without Desktop GUI preserves fail-closed `argos_unavailable` (`ws_rpc_end_to_end_revocation_and_clean_shutdown`).
    3. `KiteWatchVoiceAudioModule.kt`: set `recorder.preferredDevice = activeScoDevice` (API 23+) to guarantee Android `AudioRecord` captures from Watch S4's BT SCO mic instead of the phone mic.
  - Observed verification results:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::watch_digest_tests:: remote::hub_tests:: remote::push_tests:: remote::tests::`: **PASS — 97 passed, 0 failed**.
    - `npx tsc --noEmit`: **PASS (0 errors)**.
    - `npx vitest run src/lib/remote/`: **PASS — 5/5 files, 31/31 tests passed**.
    - `npm --prefix packages/kite-watch-vela run build:rpk && npm --prefix packages/kite-watch-vela test`: **PASS — 29/29 tests passed** (`kite-watch-s4.rpk`: 178,056 B; `kite-watch-s4-smoke.rpk`: 16,228 B).
    - `npm run verify:ipc`: **PASS (0 new broken contracts)**.
    - `npm run verify:agent-contracts`: **PASS**.
    - `npm run verify:design`: **0 errors/warnings** in any files created or edited by this ODD (8 pre-existing `max-file-lines` errors belong exclusively to unrelated dirty working-tree files).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS — `[AUDIT CLEAN]` (1112 files, 0 leaks)**.
  - Remaining external steps (`[NEEDS ../kite-mobile WIRE & PHYSICAL M2425W1 QA]`): copy/wire `packages/kite-watch-vela/android-companion/` into `../kite-mobile`, build Android APK with matching package/keystore, and sideload `dist/kite-watch-s4-smoke.rpk` -> `dist/kite-watch-s4.rpk` onto physical `M2425W1`.
- **L3 (2026-12-21 — v2 Visual & Conversational Upgrade)**:
  > "el concepto esta bien pero se puede hacer mucho mejor, mejor diseño, ubicaciones y otras cosas como [proactive wearable agent], donde básicamente vas teniendo la conversación en pantalla aunque no sea como de una linea las respuestas del agente"
  > "Si eso se ve mas bien haz la actualicacion"
  - Updated `S2`/`S3` and added `T7` to ship `recentMessages[]` multi-line conversation tail in `watch.digest` (`<= 4096 B`) and overhaul `packages/kite-watch-vela/` to the approved v2 calm obsidian AMOLED UI + `pages/chat/index.ux`.
  - Observed v2 verification results:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::watch_digest_tests:: remote::hub_tests:: remote::push_tests:: remote::tests::`: **PASS — 98 passed, 0 failed**.
    - `npm --prefix packages/kite-watch-vela run build:rpk && npm --prefix packages/kite-watch-vela test`: **PASS — 33 passed, 0 failed (8 suites)**; `dist/kite-watch-s4.rpk` **183,411 B** (61 entries, `sha256:f59489d5571b`), `dist/kite-watch-s4-smoke.rpk` **17,472 B** (`sha256:06b18f3e7625`).
    - `npm run verify:ipc`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`: **PASS (0 leaks)**.
- **L4 (2026-12-21 — Physical Watch S4 v3 Feedback, Notify/Mi Fitness Dual-Host Discovery & `kite-mobile` Background Sync Scope)**:
  > "Se ve un poco mejor, se corrigieron algunas cositas, pero el funcionamiento no es el correcto. Al menos también para Argos, su icono no corresponde. Se ve mal. Cuando aprieto las partes del chat, el micro, básicamente muchas partes no funcionan... Tampoco escucho nada en el smartwatch... Puede ser algo como una conversación que escuche, porque tiene un parlante el smartwatch, o todo por pantalla, bastante resumido... los textos tienen que ser bastante pequeños, al menos una o dos líneas."
  > "Me refiero a una actualización de la aplicación mobile. Puede que por ahí esté el problema."
  > "las conversaciones deben seguir sincronizándose en segundo plano porque ahora mismo es como si se detuviera todo y cargara todo simplemente cuando estoy dentro... La idea sería realmente tener conectividad para ambas, pero usaremos Notify por ahora."
  - Forensics verified from Notify for Xiaomi's `xms-wearable-lib_1.4_release.aar` bytecode (`d.a()`, `b$a$a`, `Permission.<clinit>`) and `IWearableInterface.aidl`: BOTH Notify for Xiaomi (`com.mc.xiaomi1` / `com.mc.xiaomi1.huawei`) and Mi Fitness (`com.mi.health` / `com.xiaomi.wearable`) expose the exact same Binder service (`com.xiaomi.wearable.XMS_WEARABLE_SERVICE`, descriptor `com.xiaomi.xms.wearable.IWearableInterface`, `Permission("data_manager")`), enabling a single clean-room dual-host Kotlin client in `../kite-mobile`.
  - Added `S7`, `S8`, `T8`, `T9`, `T10` before editing `../kite-mobile` and `packages/kite-watch-vela/`.
- **L5 (2026-12-21 — `kite-mobile` v0.7.0 b29 & Watch S4 `dev.kite.mobile` v0.2.0 b4 Build & Verification)**:
  - **Delivered in `../kite-mobile` (`T8`, `T9`)**:
    - Continuous background conversation sync: `src/state/backgroundThreadSync.ts` + `kiteStore.ts` (`releaseThreadFocus`, `setWatchRosterThreads`, bounded 8-thread MRU/liveRun/watch subscription pool, host-switch isolation reset, debounced silent background `thread.load` on `thread.summary_updated`/`thread.finished`/`thread.approval_required`) + `app/thread/[id].tsx` + `src/voice/player.ts` (`shouldPlayInBackground: true`) + `app.json` (`enableBackgroundPlayback: true`).
    - Dual-host Watch S4 bridge + BT HFP/SCO mic & speaker audio: `android/app/src/main/java/dev/kite/mobile/watch/{KiteWatchInterconnectModule.kt,KiteWatchVoiceAudioModule.kt,KiteWatchBridgePackage.kt}`, `plugins/withKiteWatchBridge.js`, `<queries>` for `com.mc.xiaomi1`, `com.mc.xiaomi1.huawei`, `com.mi.health`, `com.xiaomi.wearable` + `XMS_WEARABLE_SERVICE`, `src/watch/{protocol.ts,native.ts,watchBridgeController.ts,index.ts}`, `src/components/WatchBridgeCard.tsx` in Settings, `useWatchBridgeRoot()` in `app/_layout.tsx`.
    - Published `KiteRemote-v0.7.0-b29.apk` (`41,836,983` B, `sha256:db121cee1965...`) to `AppData/Roaming/Kite Code/mobile-updates/manifest.json`.
  - **Delivered in `packages/kite-watch-vela/` (`T10`)**:
    - Mapped `argos` -> `coordinator` crowned blue/gold sprite across `scripts/pack-sprites.mjs`, `scripts/build-rpk.mjs`, and all 5 `.ux` pages.
    - Aligned `src/manifest.json` `package` to `"dev.kite.mobile"` (`versionName: "0.2.0"`, `versionCode: 4`), signed with PEM keys extracted from `../kite-mobile/android/app/debug.keystore`, verified `META-INF/CERT` embeds exact X.509 DER bytes (`sha256:fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`).
    - Fixed Xiaomi Vela `conn.send({ data: { f: frame } })` object payload contract, added `conn.diagnosis()` reporting on Probe, tightened circular safe-zone layout (`r <= 205px << 233px`) with compact 1–2 line summary copy and honest disconnected voice feedback.
    - Built signed `dist/dev.kite.mobile.release.0.2.0.rpk` (`105,660` B).
  - **Observed verification**:
    - `../kite-mobile`: `npx tsc --noEmit` **PASS (0 errors)**; `npm test` **PASS — 50/50 files, 399/399 tests**; `npm run build:apk` **BUILD SUCCESSFUL**; `publish-local-update.mjs` **OK (v0.7.0 b29)**.
    - `packages/kite-watch-vela`: `pack:sprites` + `build:rpk` + `release:vela` **PASS**; `npm test` **PASS — 36/36 tests (9 suites)**.
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS — `[AUDIT CLEAN]` (1130 files, 0 leaks)**.
