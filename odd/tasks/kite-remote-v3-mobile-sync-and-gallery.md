# Kite Remote v3 — Mobile Sync, Argos Undo, Remote Nodes & On-Demand Gallery

Objective: Deliver 100% additive, backwards-compatible extensions over `kite-remote/v1` enabling Kite Mobile `v0.6.0` to read and undo S9 autonomous action ledgers, inspect and sync Desktop's configured VPS/Remote Nodes, bidirectionally synchronize visual appearance preferences (theme, mode, wallpaper, character pack, PixelFX budget), and browse/install/stream on-demand Character Packs (`48×48`/`64×48` PixelFX strips) and Wallpapers from Desktop's Marketplace without bloating the mobile APK.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `npx vitest run src/lib/remote`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — purely additive remote gateway RPCs, authenticated read-only HTTP media endpoints, and renderer bridge listeners; does not alter agent MCP tools, `agent_mind/` prompt compilation, autonomy policies, routines, ESTOP, or bundled skills.
Does not change protected zones (`src/components/TitleBar.tsx`, `public/assets/kite-symbol.*`, `src-tauri/icons/*`).

## Specs

- **S1 — Thread Autonomous Action Ledger & One-Click Undo (`thread.action_ledger`, `thread.undo_action`)**:
  - Verbatim:
    > "Oye, mira, llevamos una gran cantidad de cambios. Tanto visuales como funcionales. Creamos nuevos agentes, creamos partes de galería, creamos cosas con la VPS. Modificamos ciertos comportamientos, pero no hemos pasado nada a lo que sería la aplicación. Em de móvil. Entonces, bueno, quiere generar una actualización bastante grande. Quiero que esto tenga como más sentido en mejorar visualmente todas las cosas. sincronización, y bueno, que tenga como también las funcionalidades nuevas. O soporte para estas."
  - Behavior:
    - Add RPC `thread.action_ledger` `{ "threadId": string }` returning `{ "threadId": string, "entries": [AutonomousActionLedgerEntry] }` via `crate::chat::checkpoints::list_thread_action_ledger_by_id`.
    - Add RPC `thread.undo_action` `{ "threadId": string, "entryId"?: string, "checkpointRef"?: string }` delegating to `crate::chat_commands::undo_autonomous_action` in `spawn_blocking`, and when `"restored": true`, publishing refreshed `thread.summary_updated` and `thread.snapshot` push events.
    - Expose `"actionLedger"` (non-empty or array from `list_thread_action_ledger(&thread)`) additively on `thread.load` projections so mobile receives recent reversible actions immediately without an extra round-trip.
  - Checks: Rust `remote::` unit tests covering `thread.action_ledger`, `thread.undo_action` validation, and `thread.load` `actionLedger` presence.

- **S2 — Redacted Remote Nodes Discovery & Config Sync Trigger (`remote_nodes.list`, `remote_nodes.sync_config`)**:
  - Behavior:
    - Add RPC `remote_nodes.list` `{}` returning `{ "nodes": [RemoteNodeInfo] }` from `crate::remote::client::remote_node_list()`. Device tokens are strictly redacted (`hasToken: bool` only; zero raw secrets over the wire).
    - Add RPC `remote_nodes.sync_config` `{ "nodeId": string, "direction"?: "push" | "pull" | "merge", "dryRun"?: boolean }` delegating to `crate::remote::client::remote_node_sync_config` so mobile can trigger Desktop <-> VPS portable config synchronization.
    - Extend `is_allowed_remote_rpc_method` in `src-tauri/src/remote/client.rs` to allow `mandates.*`, `argos.*`, `thread.action_ledger`, `thread.undo_action`, `system.appearance.get`, `system.appearance.set`, and `marketplace.*` across desktop-to-node links cleanly.
  - Checks: Rust `remote::` unit tests confirming `remote_nodes.list` redaction (no token leakage), `remote_nodes.sync_config` param validation, and allowlist coverage.

- **S3 — Bidirectional Appearance Synchronization (`system.bootstrap.appearance`, `system.appearance.get`, `system.appearance.set`, `system.appearance_changed`)**:
  - Behavior:
    - Maintain a normalized portable appearance snapshot persisted alongside Desktop's `themeCustomizations` (`app_state_get("themeCustomizations")` / `app_state_set`) covering `{ appearanceMode, darkThemeId, lightThemeId, wallpaperId, translucentGlass, pixelPreset, pixelFxBudget }`.
    - Include `"appearance"` additively in `system.bootstrap` and add `"capabilities": { "argosChief": true, "remoteNodes": true, "appearanceSync": true, "marketplace": true, "actionLedgerUndo": true }` so clients negotiate v3 cleanly while staying 100% compatible with v1/v2.
    - Add RPCs `system.appearance.get` `{}` and `system.appearance.set` `{ appearanceMode?, darkThemeId?, lightThemeId?, wallpaperId?, translucentGlass?, pixelPreset?, pixelFxBudget? }` (validated allowlists + safe IDs).
    - On `system.appearance.set`: persist merged preferences into `app_state`, emit Desktop Tauri event `remote:appearance-changed` (handled in `src/lib/remote/argosRemoteBridge.ts` with loop prevention), and broadcast WebSocket event `system.appearance_changed` `{ "appearance": ..., "source": "remote" }`.
    - On Desktop `save_theme_preferences` (`src-tauri/src/session.rs`): also publish WebSocket event `system.appearance_changed` `{ "appearance": ..., "source": "desktop" }` whenever Desktop updates appearance.
  - Checks: Rust `remote::` unit tests for `system.bootstrap.appearance`, `system.appearance.get`/`set` validation & round-trip, and event publication; Vitest in `src/lib/remote/argosRemoteBridge.test.ts`.

- **S4 — On-Demand Marketplace RPCs & Path-Jailed HTTP Asset Endpoints (`marketplace.*`, `/api/v1/marketplace/*`)**:
  - Behavior:
    - Add additive RPCs in `src-tauri/src/remote/rpc.rs`:
      - `marketplace.characters.catalog` `{ "catalogUrl"?: string }` -> `{ "builtIn": [...], "catalog": CharacterCatalogFetchResult, "installed": [InstalledCharacterPackDto] }` exposing built-in PixelFX packs (`pack` 48×48×8f, `prowl` 64×48×8f) plus Desktop's downloadable character pack catalog & installed packs.
      - `marketplace.characters.install` `{ "id": string, "catalogUrl"?: string }` and `marketplace.characters.uninstall` `{ "id": string }`.
      - `marketplace.wallpapers.catalog` `{ "catalogUrl"?: string }` -> `{ "catalog": WallpaperCatalogFetchResult, "installed": [InstalledWallpaperDto] }`.
      - `marketplace.wallpapers.install` `{ "id": string, "catalogUrl"?: string }` and `marketplace.wallpapers.uninstall` `{ "id": string }`.
    - Add authenticated (`Authorization: Bearer <token>` or `?token=`), path-jailed HTTP endpoints in `src-tauri/src/remote/server.rs` (with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, `Cache-Control: private, max-age=86400`, and magic-byte MIME validation):
      - `GET | HEAD /api/v1/marketplace/wallpapers/preview?id=<id>` -> lightweight `384×216` preview thumbnail via `kite-templates` preview/installed resolver.
      - `GET | HEAD /api/v1/marketplace/wallpapers/asset?id=<id>&file=<rel>` -> installed wallpaper asset via `resolve_wallpaper_asset_path` + `detect_wallpaper_image_mime`.
      - `GET | HEAD /api/v1/marketplace/characters/preview?id=<id>` -> lightweight character pack preview banner.
      - `GET | HEAD /api/v1/marketplace/characters/sprite?id=<id>&file=<rel>` -> serves either built-in `pack`/`prowl` PNG strips from `public/assets/pixelfx/{chars,prowl}/` (strict basename allowlist, zero traversal) OR installed character pack PNG/WebP strips via `resolve_character_pack_sprite_path`.
    - Add `"/api/v1/marketplace"` to reserved non-proxied control routes in `src-tauri/src/remote/preview_proxy.rs`.
  - Checks: Rust `remote::` tests verifying 401 auth enforcement, path-traversal rejection (`../`, absolute paths, invalid pack IDs), built-in & installed asset serving, and reserved preview-proxy guard.

- **S5 — Wire Protocol Documentation & Verification Gate**:
  - Behavior: Document Section 7 (`kite-remote/v3` additive extensions) in `docs/remote-protocol-v1.md` and pass Rust `remote::` tests, Vitest `src/lib/remote`, `tsc --noEmit`, `verify:ipc`, `verify:design`, and `audit-references.mjs --check`.
  - Checks: Observed command outputs logged in `## Log`.

## Tasks

- [x] **T1** (`S1`, `S2`, Risk: `item 2 (Security — remote_nodes.list token redaction & allowlist), item 3 (Shared Contracts — additive thread.action_ledger, thread.undo_action, remote_nodes.*)`): Implement `thread.action_ledger`, `thread.undo_action`, `thread.load` `actionLedger` projection, `remote_nodes.list`, `remote_nodes.sync_config`, and `is_allowed_remote_rpc_method` extensions.
- [x] **T2** (`S3`, Risk: `item 3 (Shared Contracts — system.bootstrap.appearance, system.appearance.get/set, system.appearance_changed, remote:appearance-changed)`): Implement portable appearance normalization & sync across `src-tauri/src/remote/{mod,rpc,gallery_sync}.rs`, `src-tauri/src/session.rs`, and `src/lib/remote/argosRemoteBridge.ts`.
- [x] **T3** (`S4`, Risk: `item 2 (Security — authenticated path-jailed HTTP asset streaming & magic-byte MIME validation), item 3 (Shared Contracts — marketplace.* RPCs & /api/v1/marketplace/*)`): Implement `marketplace.{characters,wallpapers}.{catalog,install,uninstall}` RPCs, `/api/v1/marketplace/*` HTTP endpoints in `server.rs`, and reserved proxy route guard in `preview_proxy.rs`.
- [x] **T4** (`S1-S5`, Risk: `none`): Update `docs/remote-protocol-v1.md`, add Rust unit tests in `src-tauri/src/remote/tests.rs` and Vitest tests in `src/lib/remote/argosRemoteBridge.test.ts`, and run full verification (`cargo test --bin kite-code remote::`, Vitest, `tsc --noEmit`, `verify:ipc`, `verify:design`, `audit-references.mjs --check`).

## Log

- **L1 (2026-12-13)**:
  > "Oye, mira, llevamos una gran cantidad de cambios. Tanto visuales como funcionales. Creamos nuevos agentes, creamos partes de galería, creamos cosas con la VPS. Modificamos ciertos comportamientos, pero no hemos pasado nada a lo que sería la aplicación. Em de móvil. Entonces, bueno, quiere generar una actualización bastante grande. Quiero que esto tenga como más sentido en mejorar visualmente todas las cosas. sincronización, y bueno, que tenga como también las funcionalidades nuevas. O soporte para estas."
  > "si claro"
  - Audited Desktop `src-tauri/src/remote/rpc.rs` (confirmed `argos.brief.*`, `argos.reminders.*`, and `mandates.*` already exist; missing `thread.action_ledger`/`undo_action`, `remote_nodes.*`, `system.appearance.*`, and `marketplace.*` + `/api/v1/marketplace/*` streaming) and `kite-mobile` `v0.5.2` before authoring this additive v3 gateway spec.
- **L2 (2026-12-13 — Verification & Closeout)**:
  - Implemented `src-tauri/src/remote/gallery_sync.rs` and wired additive `kite-remote/v3` RPCs (`thread.action_ledger`, `thread.undo_action`, `remote_nodes.{list,sync_config}`, `system.appearance.{get,set}`, `marketplace.{characters,wallpapers}.{catalog,install,uninstall}`), `system.bootstrap.{protocolVersion,capabilities,appearance}` (preserving string-array `capabilities` for 100% v0.5.x compatibility), authenticated path-jailed `/api/v1/marketplace/*` HTTP endpoints, `preview_proxy.rs` reserved prefix, `session.rs` desktop appearance broadcast, and `argosRemoteBridge.ts` `remote:appearance-changed` listener.
  - Observed verification: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 remote::` **75/75 PASS** (`5.02s`), `npx vitest run src/lib/remote/argosRemoteBridge.test.ts` **9/9 PASS**, `npx tsc --noEmit` **0 errors**, `npm run verify:ipc` **PASS** (0 new broken), `npm run verify:design` **PASS** (0 errors), `node .kite/sanitizer/audit-references.mjs --check` **`[AUDIT CLEAN]`**.
  - Risk: item 2 (Security — authenticated path-jailed HTTP asset streaming & redacted `remote_nodes.list`), item 3 (Shared Contracts — 100% additive v3 RPCs & string-array `capabilities`, verified by 75 `remote::` Rust tests, 9 Vitest tests, and `verify:ipc`).
