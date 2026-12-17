# Wave 2.5 — Background Tray Persistence, Fast View Recovery, Master Remote/Sync Controls & Mobile Conversation Fluidity

Objective: Keep Kite Desktop instant-wake via native OS System Tray close-to-tray with zero-CPU visibility/battery throttling, smart quit confirmation, `Ctrl/Cmd+Shift+T` undo-close reattach, deferred cold-start view recovery, OS daemon auto-start, single-instance argument forwarding, and `running.json` unclean-exit crash recovery; add a unified Master Remote Control switch (propagated through `kite-core --daemon`) plus granular Context/Memory sync switches preserving always-on setups; and eliminate all 6 verified conversation-loading and rendering bottlenecks in `kite-mobile` alongside server-side lazy media detachment.
Status: completed. Branch: `feat/linux-port-and-remote-nodes` (`kite`), `feat/desktop-visual-parity` (`kite-mobile`). Scope Tier: `Tier 3 (Desktop Lifecycle + System Tray + Remote Sync Controls + Mobile Performance)`. Delivery: `ask-on-risk`.
Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 app_lifecycle:: remote::sync_controls remote::media_detach core_daemon::`, `npx tsc --noEmit`, `npx vitest run src/lib/lifecycle/ src/components/views/settings/RemoteSyncControlsCard.test.tsx src/components/views/settings/BackgroundLifecycleCard.test.tsx`, `npm --prefix ../kite-mobile test`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — adds Desktop window/tray lifecycle, remote sync switches, and thread media detachment RPC without altering agent MCP schemas, `agent_mind/`, autonomy policies, routines, ESTOP contracts, or bundled skills.
Does not change protected zones (`TitleBar.tsx` mode switcher). Explicitly deferred: title-bar preview instance tray (covered by `RightDock`).

## Specs

- **S1 — System Tray, Close-to-Tray, Visibility/Battery Throttling, Smart Quit Guard, OS Auto-Start, Single-Instance Forwarding & Crash Recovery (`app_lifecycle/*`, `src/lib/lifecycle/*`, `src/components/lifecycle/*`)**:
  - Verbatim:
    > "en lugar, por ejemplo, que cuando yo cierre la aplicación, podríamos dejarla minimizada en segundo plano... para consolidar un mejor comportamiento y experiencia de usuario. Al mismo tiempo para recuperar más rápido y demás."
    > "vamos con eso completamente"
    > "vamos con todo, incluye todo"
  - Behavior:
    - Enable Tauri `tray-icon` and build native System Tray menu (`Open Kite`, `Remote Control: On/Off`, live status line, `Quit Kite`).
    - Persist `AppLifecycleSettings` (`closeBehavior: "tray" | "quit" | "ask"`, default `"tray"`; `launchDaemonOnLogin: bool`; `pauseOnBattery: bool` default `true`; `throttleWhenHidden: bool` default `true`).
    - Intercept `CloseRequested` when `closeBehavior == "tray"` (unless explicit quit requested): prevent close, hide main window, emit `kite:window-state` `{ hidden: true, minimized: false, focused: false }`. Reopening from tray, global hotkey, or single-instance hook restores window immediately (`<50ms` warm wake) and emits `kite:window-resumed`.
    - Probe OS power state (`plugged | battery | saving`) and apply `data-window-throttled="true"` on `<html>` when hidden or on battery saver so ambient/backdrop/PixelFX animations and passive background polling pause cleanly.
    - Explicit Quit (`Ctrl+Q` / Tray `Quit Kite` / `closeBehavior == "quit"`) evaluates live work (`QuitSummary`: `continuesInDaemon` vs `stopsLocally`) and presents a Smart Quit Guard dialog offering **Hide to Tray**, **Quit (keep daemon)**, or **Cancel** when active work would be affected.
    - Cross-OS `kite-core --daemon` login auto-start toggle (`HKCU\...\Run` via `hidden_command("reg")` on Windows, LaunchAgent plist on macOS, `systemd --user` unit on Linux).
    - Forward `tauri_plugin_single_instance` `_args` and `_cwd` (`folder`, `--thread`, `kite://`) as `LaunchIntent` (`kite:launch-intent`) to wake the tray window directly into the requested target.
    - Write `running.json` sentinel at startup and remove on every planned exit (clean `Exit`/`ExitRequested`, Windows shutdown handler, explicit quit, and auto-updater install/restart hooks); on genuine unclean next boot, surface a dismissible fixed-position crash recovery banner (`position: fixed; z-index: 9400`) above `<StageBackdrop />` with redacted `crash.log` details, while keeping `UndoCloseToast` (`position: fixed; z-index: 9400`) and `QuitGuardDialog` (`position: fixed; z-index: 9500`) self-contained in `app-lifecycle.css` so none of them ever enter `.app-frame` flex flow or shrink `.workspace-shell`.
    - Add 20-entry Desktop Undo-Close stack (`Ctrl/Cmd+Shift+T` + Undo toast) wired to Wave 2's `session.reattach` (`300s` undo window) and lightweight view recovery snapshot (`StartupClock`, deferred inactive tabs, draft/scroll survival) for fast cold starts.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 app_lifecycle::`, `npx vitest run src/lib/lifecycle/ src/components/views/settings/BackgroundLifecycleCard.test.tsx`

- **S2 — Master Remote Control Switch, Daemon Gateway Propagation & Granular Sync Controls (`remote/sync_controls.rs`, `core_daemon/lifecycle.rs`, `RemoteSyncControlsCard.tsx`)**:
  - Verbatim:
    > "El tema de la transmisión y sincronización. Que está siempre activa... poder apagar o prender el remote control, claramente. En mi caso me gusta tenerlo siempre prendido... para los usuarios como tal, debería poder ser configurable."
    > "vamos con todo, incluye todo"
  - Behavior:
    - Persist `RemoteSyncPolicy` (`remote-sync-policy.json`) with `remoteControlEnabled`, `autoConnectRemoteNodes`, `backgroundContextSync`, and `backgroundMemorySync` backed by lock-free `AtomicBool` fast-path checks.
    - Auto-migrate existing installations seamlessly: if `remote-sync-policy.json` is absent and the user already has `gateway.enabled == true` or paired remote nodes, initialize `remoteControlEnabled = true` so existing always-on setups remain active; new installs default to `false`.
    - Gate `start_remote_gateway_if_enabled()` (honoring `remoteControlEnabled && (enabled || auto_start)` and skipping event bridge setup when OFF), `start_auto_connect_remote_nodes()`, `schedule_context_mirror_sync_debounced()`, `schedule_memory_sync_debounced()`, and periodic `memory_sync_interval` behind `sync_controls`.
    - Propagate Remote Control toggles across `core_daemon` RPC (`remote.gateway.sync`) so toggling OFF from GUI or System Tray immediately stops the daemon-hosted listener and disconnects auto-connected outbound remote node sessions; toggling ON resumes cleanly.
    - Expose Master Remote Control + granular sync switches in `RemoteSyncControlsCard.tsx` (mounted in `RemoteTab.tsx`) and quick toggle in the System Tray menu.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::sync_controls`, `npx vitest run src/components/views/settings/RemoteSyncControlsCard.test.tsx`

- **S3 — Mobile Conversation Fluidity & Server-Side Lazy Media Detachment (`remote/media_detach.rs`, `kite-mobile`)**:
  - Verbatim:
    > "la parte de la aplicación móvil... a veces le cuesta mucho cargar las conversaciones. ¿Deberíamos poder optimizar esa parte?"
    > "vamos con todo, incluye todo"
  - Behavior:
    - Backend (`remote/media_detach.rs`): detach inline base64 images (`> 16 KiB`) and oversized tool outputs (`> 32 KiB`) during `thread.load` (when `detachMedia` is requested or `tailItems` is set) into a bounded `64 MiB` cache keyed by SHA-256 `mediaRef`, replacing inline payloads with lightweight descriptors and exposing `thread.media.get` (`Observe` scope) for on-demand hydration.
    - Mobile (`kite-mobile`):
      - Eliminate the full-screen `awaitingInitialLoad` skeleton block whenever RAM (`activeThreadById`) or disk cache has items — paint immediately on frame 0 with a quiet non-blocking header sync indicator.
      - Collapse `thread.load` + 2x sequential `subscribeThread` into a single RTT via `thread.load({ subscribe: true, detachMedia: true })` and run disk cache hydration in parallel with network fetch.
      - Split `cacheStore.ts` reads from `runHostSerialized` (writes-only lock + in-memory manifest cache) so background writes never block foreground thread opens.
      - Replace synchronous recursive `ExtendedChatThreadSchema.parse` on hot paths with a linear O(N) structural validator (`fastThreadParse.ts`, keeping Zod fallback on malformed payloads).
      - Hydrate detached `mediaRef` images/outputs lazily via `mediaCache.ts` (`thread.media.get`).
      - Optimize transcript rendering: `WeakMap`-cached `ThreadItemRow` styles, Android `removeClippedSubviews`, tuned `FlatList` windowing, and throttled/coalesced streaming updates.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::media_detach`, `npm --prefix ../kite-mobile test`

## Tasks

- [x] **T1** (`S1`, Risk: `item 2 (redacted crash logs, sanitized autostart paths), item 3 (app_lifecycle_* IPCs), item 5 (Windows hidden_command reg + tray lifecycle)`, route: `subagent:backend`): Implement `src-tauri/src/app_lifecycle/{mod.rs, tray.rs, autostart.rs, crash_and_launch.rs, tests.rs}`.
- [x] **T2** (`S2, S3`, Risk: `item 1 (remote-sync-policy.json migration preserving always-on), item 2 (bounded 64 MiB media cache), item 3 (remote.sync_policy.* & thread.media.get RPCs)`, route: `subagent:backend`): Implement `src-tauri/src/remote/{sync_controls.rs, sync_controls_tests.rs, media_detach.rs, media_detach_tests.rs}`.
- [x] **T3** (`S1, S2`, Risk: `item 3 (app_lifecycle & remote_sync_policy IPC wrappers), item 6 (Vitest coverage for stores & cards)`, route: `subagent:frontend`): Implement Desktop IPC wrappers, visibility/undo-close/recovery stores, `AppLifecycleBridge` + `QuitGuardDialog` + `CrashRecoveryBanner` + `UndoCloseToast`, `RemoteSyncControlsCard`, and `BackgroundLifecycleCard` + Vitest tests.
- [x] **T4** (`S3`, Risk: `item 1 (concurrent disk cache reads vs serialized writes), item 3 (thread.load subscribe+detachMedia & thread.media.get), item 6 (mobile unit tests)`, route: `subagent:frontend`): Implement `kite-mobile` `fastThreadParse.ts`, lock-free `cacheStore.ts` reads, single-RTT parallel `kiteStore.ts` `loadThread`, and `mediaCache.ts` + Vitest tests.
- [x] **T5** (`S3`, Risk: `item 6 (mobile render & fluidity tests)`, route: `subagent:frontend`): Optimize `kite-mobile` `app/thread/[id].tsx` (instant cache-first render, remove duplicate `subscribeThread`, FlatList tuning, streaming coalescing) and `src/components/ThreadItemRow.tsx` (`WeakMap` styles, lazy detached media hydration) + Vitest tests.
- [x] **T6** (`S1, S2, S3`, Risk: `item 2, item 3, item 4, item 5, item 6`, route: `inline`): Coordinator wiring (`main.rs <=1526`, `window.rs`, `core_daemon/{server.rs <=1060, lifecycle.rs}`, `remote/{mod.rs, rpc.rs <=3978, client.rs <=6677}`, `App.tsx`, `RemoteTab.tsx <=2260`, `GeneralTab.tsx`, throttled CSS), security/ratchet audit, batched verification gates, and ODD closeout.
- [x] **T7** (`S1`, Risk: `item 5 (planned exit & updater sentinel cleanup), item 6 (fixed overlay geometry above StageBackdrop + Desktop CDP visual check)`, route: `inline`): Wire `.kite-lifecycle-crash-banner`, `.kite-lifecycle-toast`, and `.kite-lifecycle-overlay`/`.kite-lifecycle-dialog` self-contained fixed overlay styles (`z-index: 9400/9500`) onto `CrashRecoveryBanner`, `UndoCloseToast`, and `QuitGuardDialog` so they never reserve in-flow bottom height in `.app-frame` or paint behind `<StageBackdrop />`; clear `running.json` across `updater.rs`, `main.rs` (`ExitRequested` + Windows ctrl handler), `app_lifecycle/mod.rs`, and `app_lifecycle/tray.rs` so updates and clean restarts never trigger false crash reports; add RED->GREEN Rust & Vitest regressions and verify visually via Desktop CDP. *(Verified: RED->GREEN Vitest `lifecycle.test.ts` 10/10 + `BackgroundLifecycleCard.test.tsx` 2/2; `cargo check --bins` + `cargo test --bin kite-code app_lifecycle::` 6/6; `tsc --noEmit` + `npm run build:vite` PASS; `verify:ipc` PASS; `verify:design` 0 errors / 0 warnings; `audit-references` AUDIT CLEAN; live Desktop CDP WebView2 check verified `CrashRecoveryBanner` `position: fixed; z-index: 9400`, hit-testable Dismiss, and `bottomGapPx: 0` at `1366x840` & `960x680`.)*

## Log

- **L1 (2026-12-16)**:
  > "en lugar, por ejemplo, que cuando yo cierre la aplicación, podríamos dejarla minimizada en segundo plano... para consolidar un mejor comportamiento y experiencia de usuario. Al mismo tiempo para recuperar más rápido y demás."
  > "vamos con eso completamente"
  > "la parte de la aplicación móvil... a veces le cuesta mucho cargar las conversaciones. ¿Deberíamos poder optimizar esa parte? ... El tema de la transmisión y sincronización... poder apagar o prender el remote control, claramente. En mi caso me gusta tenerlo siempre prendido... para los usuarios como tal, debería poder ser configurable."
  > "vamos con todo, incluye todo"
- **L2 (2026-12-17) — Wave 2.5 Integration, Audit Fixes & Verification Closeout**:
  - Wired all Wave 2.5 subsystems into `main.rs` (`<=1526`L), `window.rs`, `core_daemon/{server.rs <=1060, lifecycle.rs}`, `remote/{mod.rs, rpc.rs <=3978, client.rs <=6677}`, `App.tsx` (`<=2696`L), `RemoteTab.tsx` (`<=2260`L), `GeneralTab.tsx`, and `app-lifecycle.css`.
  - Caught & fixed 4 subtle architectural issues during T6 integration:
    1. Removed premature `on_client_window_close()` from `window.rs::app_window_close` so Close-to-Tray keeps live daemon terminal channels attached and warm (detaching only on real close/exit).
    2. Propagated `remote_control_enabled` toggles via `core_daemon` RPC (`remote.gateway.sync`) with `persist_gateway_enabled_only` fallback so GUI never double-binds port 17420 when `kite-core --daemon` owns the gateway, and decoupled WS `remote.sync_policy.set` side effects onto a background thread (breaking the `E0391` async `Send` cycle and letting WS clients receive confirmation before shutdown).
    3. Emitted `kite:remote-control-changed` on both Settings and System Tray toggles so UI state stays synchronized live; suppressed non-Tauri browser-mode alert noise in jsdom tests without hiding real IPC errors.
    4. Replaced silent `.catch(() => {})` in `AppLifecycleBridge.tsx` with `console.warn` and replaced `tempfile` in `sync_controls_tests.rs` with a zero-dep RAII `TestDir`.
  - Observed verification results:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`0` errors).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 app_lifecycle:: remote::sync_controls remote::media_detach core_daemon::lifecycle remote::session_lifecycle remote::hub remote::push`: **37 passed, 0 failed** (`0.34s`).
    - `kite` Vitest (`src/lib/lifecycle/`, `RemoteTab.test.tsx`, `RemoteSyncControlsCard.test.tsx`, `BackgroundLifecycleCard.test.tsx`, `src/lib/remote/`, `src/components/views/remote/`): **12/12 files, 73/73 tests PASS**.
    - `kite-mobile` (`node --check plugins/withNotifications.js`, `npx tsc --noEmit`, `npm test`): **PASS — 48/48 files, 391/391 tests PASS**.
    - `npm run verify:ipc`: **PASS** (0 new broken contracts); `npm run verify:design`: **PASS** (0 blocking errors across 259 scanned files); `npm run verify:agent-contracts`: **PASS** (0 violations); `node .kite/sanitizer/audit-references.mjs --check`: **AUDIT CLEAN** (0 leaks).
- **L3 (2026-12-17) — Post-Release User Report: Invisible ~70px Empty Bottom Space (`CrashRecoveryBanner` In-Flow Under `StageBackdrop` + Updater Sentinel Leak)**:
  > "en la parte inferior se ve este gran espacio"
  > "A ver, ahora mismo logréis quitarlo, pero creo que tiene que ver con alguna funcionalidad o opción que aparece abajo. Realmente no sé. a qué se debía, pero aparecieron unos botones, le coloqué dismiss y se quitó, y bueno, ahora puedo utilizarlo con normalidad. Pero es raro."
  - Root cause:
    1. `CrashRecoveryBanner.tsx` (`className="remote-ws__alert ui-card"`), `UndoCloseToast.tsx` (`className="ui-card"`), and `QuitGuardDialog.tsx` (`className="legal-notice"`, dependent on lazy-loaded `settings.css`) never applied the `position: fixed` lifecycle overlay classes defined in `app-lifecycle.css`. Mounted inside `.app-frame` (`display: flex; flex-direction: column`) right below `.workspace-shell`, they participated in normal flex flow (~70px bottom band shrinking both Sidebar and Chat) while painting **behind** `<StageBackdrop />` (`position: absolute; z-index: 0`) per CSS stacking order, appearing as a giant empty wallpaper strip until Dismiss was clicked.
    2. `updater.rs` (`on_before_exit`, `updater_install` download-finish hook, `updater_restart`, `updater_update_and_restart`), `main.rs` (`ExitRequested`, Windows shutdown ctrl handler), `app_lifecycle/mod.rs`, and `app_lifecycle/tray.rs` exited/restarted without calling `clear_running_sentinel()`, so every NSIS update left `running.json` on disk and triggered a false-positive `CrashRecoveryReport` on next boot.
