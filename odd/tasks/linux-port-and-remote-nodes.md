# Linux Compatibility Port, Headless Remote Daemon (`kite-server`), and BYO Remote Nodes

Objective: Make Kite Code cleanly compatible with Linux (both headless Linux servers via `kite-code --server` and Linux Desktop Tauri/WebKitGTK + Chromium CDP) without breaking Windows WebView2 behavior, and add open Bring-Your-Own (BYO) Remote Node client connectivity in Kite Desktop (`kite-remote/v1`) so users can connect their own Linux VPS, Tailscale node, or remote workstation alongside local execution.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core -p kite-show -p kite-templates -p kite-tickets`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code core_daemon::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code terminal::launcher::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code terminal::spawn::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser_cdp::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code browser::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code host_events::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code headless_server::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `cargo check --manifest-path src-tauri/Cargo.toml --bins` (on Linux VPS), `npx vitest run src/lib/ipc/remote.test.ts src/components/views/settings/RemoteTab.remoteNodes.test.tsx src/components/views/settings/RemoteTab.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — does not alter agent MCP tool schemas, `agent_mind/` prompt compilation, autonomy/tool policies, routines, ESTOP contracts, or core bundled skills; remote node client is strictly additive host/client transport and Settings UI.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Linux Core Compilation, Unix Shell Resolution & XDG App Data Paths**:
  - Verbatim:
    > "tareas que tendríamos que realizar serían, por ejemplo, el port a Linux que sea totalmente compatible. El tema del browser, algunas vistas webview. Habría que adaptarlas para utilizar, pero claro, no deberíamos romper la aplicación de Windows, sino que adaptar para Linux."
  - Behavior:
    - Eliminate the Linux compile failure in `src-tauri/src/core_daemon/pipe.rs` (`libc::getuid()` without a declared `libc` dependency) cleanly via Unix `libc` dependency under `[target.'cfg(unix)'.dependencies]` or pure-std Unix UID lookup (`/proc/self/status` / `UID` env fallback) so `core_daemon` compiles cleanly on `x86_64-unknown-linux-gnu` and `x86_64-pc-windows-msvc`.
    - Replace unconditional `powershell.exe` spawning in `src-tauri/src/terminal/spawn.rs` and `src-tauri/src/terminal/launcher.rs` with `#[cfg(windows)]` (`powershell.exe`) and `#[cfg(not(windows))]` (`$SHELL` -> `/bin/bash` -> `/bin/sh`) without changing any Windows behavior.
    - Centralize `roaming_app_dir()` resolution via `kite-cli-core` (or shared helper) so Windows preserves `%APPDATA%\Kite Code` (and `Kite Code Dev` in debug) identically while Linux resolves `$XDG_DATA_HOME/kite-code` (defaulting to `$HOME/.local/share/kite-code`, with `-dev` suffix in debug) instead of `$HOME/AppData/Roaming/Kite Code`.
  - Checks: Rust unit tests covering Unix/Windows default shell selection, Unix socket path resolution without panics, and XDG vs Windows data-dir resolution; `cargo check` on both Windows and Linux.

- **S2 — Cross-Platform Browser Surface (`browser.rs` WebKitGTK) & Pluggable `CdpTransport` (`browser_cdp.rs`)**:
  - Verbatim:
    > "El tema del browser, algunas vistas webview. Habría que adaptarlas para utilizar, pero claro, no deberíamos romper la aplicación de Windows, sino que adaptar para Linux."
  - Behavior:
    - Preserve 100% of existing Windows WebView2 behavior (`ICoreWebView2`, Win32 `SetWindowRgn` cutouts, in-process COM CDP) behind `#[cfg(windows)]`.
    - In `src-tauri/src/browser.rs`, implement `#[cfg(target_os = "linux")]` arms for zoom factor (`set_zoom_level`), inspector/devtools (`inspector().show()`), profile data clear (`WebContext` / `WebsiteDataManager`), and GTK visibility fallback when overlays cover the dock (since WebKitGTK does not support Win32 `SetWindowRgn`).
    - In `src-tauri/src/browser_cdp.rs`, introduce a clean `CdpTransport` abstraction with:
      1. `WebView2CdpTransport` (`#[cfg(windows)]`) wrapping the existing in-process COM CDP path untouched.
      2. `ExternalWsCdpTransport` (cross-platform, using existing `tokio-tungstenite` + `reqwest`) able to connect to an external/headless Chromium `--remote-debugging-port` endpoint (`KITE_BROWSER_CDP_URL` or managed local headless Chromium process) so agentic browser automation (`kite_browser`, screenshots, AX/DOM inspection) works on both Linux Desktop and headless Linux VPS.
  - Checks: Rust unit tests in `browser_cdp::` covering CDP JSON-RPC framing, target discovery URL parsing, and mock WebSocket transport round-trip; `cargo check` on Windows and Linux.

- **S3 — Headless Linux Server Binary (`kite-server`) via Clean Event Sink & Feature-Gated GUI/Audio**:
  - Verbatim:
    > "quiero que comencemos a pensar en una arquitectura remota. Nosotros actualmente dependemos de tener el equipo prendido todo el rato para continuar desarrollando y teniendo, bueno, todo levantado, tanto para acceder del móvil y otras cosas."
  - Behavior:
    - Introduce an internal host event dispatch abstraction (`crate::host_events` or equivalent) so core modules (`remote/`, `chat/`, `agent_campaigns/`, `notifications.rs`) publish events without requiring a live Tauri GUI window (`AppHandle` stays optional and forwards when GUI is active; `RemoteEventBus` always receives remote-relevant events).
    - Provide a lightweight headless server entry mode (`kite-code --server` / dedicated `[[bin]] name = "kite-server"` with optional feature gating for `gui` / `audio-capture` where cleanly separable without breaking default Windows Tauri build) that boots `persist`, `core_daemon`, `dispatch_wire`, `routines`, `agent_campaigns`, and the `kite-remote/v1` HTTP+WS gateway on Linux VPS (supporting `KITE_REMOTE_PORT`, `KITE_REMOTE_BIND`, `KITE_REMOTE_PUBLIC_URL`, and `kite-server --pair` CLI pairing output for connecting mobile or Desktop clients over Tailscale/LAN).
    - Keep `src-tauri/Cargo.toml` default build 100% compatible with existing Windows `cargo check --bins`, `npm run app`, and `npm run release --features custom-protocol`.
  - Checks: Linux VPS real compilation + boot smoke test (`GET /api/v1/health`, pairing creation, WS auth handshake); Windows `cargo check --bins` and existing `remote::` tests 100% green.

- **S4 — Open BYO Remote Nodes Client in Kite Desktop (`src-tauri/src/remote/client.rs` + `RemoteTab.tsx`)**:
  - Verbatim:
    > "La idea es que también lleguemos a modificar o generar ciertas partes en la aplicación que nos sirvan para esto. Aunque claro, hay ciertas consideraciones importantes. Y es el tema de cómo realmente queremos ofrecer esto a los usuarios. Que ellos puedan conectar su propia VPN o algo así, o si lo dejaremos como, por ejemplo, un mod aparte."
  - Behavior:
    - Implement an open, zero-hardcoded-server **BYO Remote Nodes** client in Core Rust (`src-tauri/src/remote/client.rs`) persisted to `<roaming_app_dir>/remote-nodes.json` (with restricted file permissions):
      - `RemoteNodeProfile`: `{ id, name, baseUrl, deviceId, deviceToken (redacted in list DTOs), hostName, protocol, status, latencyMs, lastConnectedAtMs, lastError }`.
      - Supports connecting to any user-supplied `kite-remote/v1` host (`http://`, `https://`, Tailscale MagicDNS `https://<node>.<tailnet>.ts.net`, or LAN IP) via either **Pairing URI / 6-digit code + secret** (`POST /api/v1/pair`) or **existing device token** (`GET /api/v1/session` + `GET /api/v1/health` + WS `/ws` ping/bootstrap probe).
    - Register additive Tauri IPC commands in `src-tauri/src/main.rs`:
      - `remote_node_list`
      - `remote_node_add`
      - `remote_node_pair`
      - `remote_node_connect`
      - `remote_node_disconnect`
      - `remote_node_remove`
      - `remote_node_bootstrap` (fetches live remote `system.bootstrap` summary: workspaces, agents, liveRuns, pendingApprovals, hostName, latency)
    - Add typed IPC wrappers in `src/lib/ipc/remote.ts` and a clean **"Remote Nodes"** section inside `src/components/views/settings/RemoteTab.tsx` (bilingual ES/EN via `src/lib/i18n/`, strictly adhering to `AGENTS.md` §1–§2: `8px` controls, `12px` cards, `32px`/`28px` heights, zero hardcoded private URLs or secrets) allowing users to add/pair a remote VPS/Tailscale host, test/connect, inspect remote node status/latency/active runs, disconnect, or remove it.
  - Checks: Rust `remote::` unit tests covering profile persistence, token redaction, pairing handshake against local loopback test server, connect/bootstrap/disconnect lifecycle, and invalid URL rejection; Vitest tests for `src/lib/ipc/remote.ts` and `RemoteTab.tsx` Remote Nodes UI; `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`.

- **S5 — Private Gitignored VPS Operations Runbook & Security Hardening (`.kite/vps/`)**:
  - Verbatim:
    > "La idea es poder tener ciertas instrucciones con respecto al, a la VPS, que claramente no hay que subir, hay que agregar al git ignore esas configuraciones o esas claves."
  - Behavior:
    - Maintain all personal VPS connection details, SSH keypair (`id_ed25519`), systemd templates, and operational runbook strictly under `.kite/vps/` (verified ignored by `.gitignore` line 46).
    - Never commit credentials, IP addresses, or private tokens into git, public `odd/tasks/`, docs, or Engram memory.
    - Harden the target Linux VPS: non-root `kite` user with sudo, Ed25519 key-only SSH auth, UFW firewall, Rust/Node/`agy`/Chromium/Tailscale toolchain readiness, and real compilation verification of Kite on Linux.
  - Checks: `git status --porcelain` shows zero `.kite/` files; `node .kite/sanitizer/audit-references.mjs --check` PASS; verified key-based SSH login to hardened VPS and real Linux `cargo check` / `kite-server` health check.

## Tasks

- [x] **T1** (`S5`, Risk: `item 2 (Security — VPS SSH key bootstrap, non-root user, UFW hardening, zero committed secrets)`): Bootstrapped and hardened Ubuntu 24.04.5 LTS VPS via dedicated gitignored SSH key `.kite/vps/id_ed25519` + `.kite/vps/bootstrap-vps.sh` + `.kite/vps/README.md` (non-root `kite` user with sudo, `PermitRootLogin no`, `PasswordAuthentication no`, active UFW allowing OpenSSH + `tailscale0` only, 4 GB swap, Rust `1.100.1`, Node `v22.24.0`, `agy 1.5.29`, Tailscale `1.106.4`, Chromium, WebKitGTK 4.1 dev headers, and `kite-server.service` systemd unit).
- [x] **T2** (`S1`, Risk: `item 3 (Shared Contracts — centralized XDG/Windows roaming_app_dir helper and Unix default shell fallback)`): Fix `core_daemon/pipe.rs` Linux `getuid` compile blocker via pure-std `/proc/self/status` + `UID` fallback, add Unix `$SHELL`/`/bin/bash` fallback in `terminal/spawn.rs` & `terminal/launcher.rs`, and centralize cross-platform XDG/Windows `roaming_app_dir()` with unit tests (`kite-cli-core` 20/20, `kite-show` 7/7, `kite-templates` 24/24, `kite-tickets` 11/11, `core_daemon::` 20/20, `terminal::launcher::` 11/11, `terminal::spawn::` 1/1).
- [x] **T3** (`S2`, Risk: `item 3 (Shared Contracts — CdpTransport trait abstraction over browser_cdp.rs preserving WebView2 on Windows)`): Implement Linux WebKitGTK arms in `src-tauri/src/browser.rs`, `CdpTransport` trait (`WebView2CdpTransport` + `ExternalWsCdpTransport` over `tokio-tungstenite`) and `shutdown_managed_headless_chromium()` in `src-tauri/src/browser_cdp.rs` (`browser_cdp::` 20/20, `browser::` 23/23).
- [x] **T4** (`S3`, Risk: `item 5 (Delivery & Environment — headless --server entrypoint & host_events sink without breaking Windows Tauri defaults)`): Add `src-tauri/src/host_events.rs`, `src-tauri/src/headless_server.rs`, and `--server` / `server` / `kite-server` CLI dispatch in `src-tauri/src/main.rs` (`host_events::` 4/4, `headless_server::` 4/4).
- [x] **T5** (`S4`, Risk: `item 2 (Security — remote device token persistence, Bearer-only WS auth & redaction) & item 3 (Shared Contracts — 7 new remote_node_* Tauri IPC commands)`): Implement `src-tauri/src/remote/client.rs` (`RemoteNodeStore`, pairing URI + manual pair, `Authorization: Bearer` WS handshake with zero `?token=` query leak, secret redaction in stored and returned errors) and register all 7 `remote::client::remote_node_*` commands in `src-tauri/src/main.rs` (`remote::` 54/54, including `remote::client::` 4/4).
- [x] **T6** (`S4`, Risk: `item 3 (Shared Contracts — typed remote_node_* frontend IPC & Settings RemoteTab Remote Nodes UI)`): Add typed IPC wrappers in `src/lib/ipc/remote.ts`, ES/EN copy in `settingsRuntime.{en,es}.ts`, and the "Remote Nodes" client section in `src/components/views/settings/RemoteTab.tsx` with Vitest coverage (`4/4` test files, `28/28` tests, `verify:ipc` PASS, `verify:design` PASS 0/0).
- [ ] **T7** (`S1-S5`, Risk: `none`): Windows verification + independent Gemini 4 Neon Sentinel audit (`VERDICT: APPROVE`) + real Ubuntu 24.04.5 LTS native Linux build, unit suites (`180/180` tests across 4 crates + 8 `kite-code` modules), and live `kite-code --server` HTTP `/api/v1/health` + `--pair` + `SIGTERM` smoke test ALL PASS; remaining step before closing T7: run Windows Desktop Tier 3 CDP visual verification (`1366x840` & `960x680`) after merging `feat/linux-port-and-remote-nodes` cleanly with sibling agent work.

## Log

- **L1 (2026-12-11)**:
  > "Okey, en efecto, tareas que tendríamos que realizar serían, por ejemplo, el port a Linux que sea totalmente compatible. El tema del browser, algunas vistas webview. Habría que adaptarlas para utilizar, pero claro, no deberíamos romper la aplicación de Windows, sino que adaptar para Linux. O, bueno, modificar ciertas cosas. ¿Sería que podríamos avanzar absolutamente todos los frentes con tal de llegar a un resultado bastante, bastante sólido y bueno? Ese sería un buen objetivo que podríamos llegar a hacer. Entonces, bueno, me gustaría que continuaras con todo. Yo en unos segundos te daré la clave de acceso para el server. O bueno, para la VPS. Habría que continuar con el desarrollo de todo. La idea es poder tener ciertas instrucciones con respecto al, a la VPS, que claramente no hay que subir, hay que agregar al git ignore esas configuraciones o esas claves. Pero claro, tenemos que continuar con absolutamente todo."
  > "La idea es que también lleguemos a modificar o generar ciertas partes en la aplicación que nos sirvan para esto. Aunque claro, hay ciertas consideraciones importantes. Y es el tema de cómo realmente queremos ofrecer esto a los usuarios. Que ellos puedan conectar su propia VPN o algo así, o si lo dejaremos como, por ejemplo, un mod aparte. No sé exactamente cómo deberíamos hacerlo, pero claro. Tal vez deberíamos mantener una versión nosotras propias que sea con esta VPS o hacerlo abierto, no lo sé. Ojalá me puedas orientar sobre eso."
- **L2 (2026-12-11)**:
  > "Okey, en efecto. Tienes bastante razón en sobre, en todo. No conviene seguir haciendo las cosas en este, en esta rama. Habría que hacer commit de todo y push de todo. Em, aunque hay una gente que está trabajando ahora mismo. Bueno, de hecho son dos. Uno que está haciendo nuevos logos y efectos pixel que no tienen nada que ver con esto. Y otro que está arreglando un bug que se tiene en la aplicación. No sé si esperamos a que terminen o no, pero bueno. Yo quiero continuar con lo que sería la conexión con eh... las VPS. Quisiera saber si con esa clave ya voy a conectarte o hay que generar la clave SSH. Coméntame sobre eso. En cuanto al plan me parece bastante sólido y bastante bien. Como dije, la idea inicial es hacerlo con muchísimos subagentes a la vez. Eh, con varias olas tal vez. Pero bueno, con varios subagentes. Cinco, seis, no lo sé, pero bastantes. Se puede utilizar hidrógeno 4 en su nivel más alto de pensamiento. Pero las verificaciones finales tienen que ser con el modelo de Neon."
- **L3 (2026-12-11 — Wave 1–2 Delivery, Neon Sentinel Audit & Post-Polish Evidence)**:
  - Isolated clean worktree branch `feat/linux-port-and-remote-nodes` off `HEAD` (`935a887`) leaving the main checkout untouched while sibling agents finish.
  - 5 parallel Hydrogen-4 (`effort: xhigh`) builders delivered T2–T6 with disjoint file ownership, followed by coordinator `main.rs` integration, Neon WS Bearer-header security upgrade (eliminating `?token=` WS query string), and independent blind **Gemini 4 Neon Sentinel** audit (`thread:3d61f94b-7e49-41fb-b481-3f574fafbaed`): **`VERDICT: APPROVE`** (0 blocking findings; all 6 minor polish notes applied and re-verified).
  - Observed Windows verification evidence:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors).
    - Workspace crates: `kite-cli-core` 20/20, `kite-show` 7/7, `kite-templates` 24/24, `kite-tickets` 11/11 (62/62 PASS).
    - Targeted `kite-code` modules: `host_events::` 4/4, `headless_server::` 4/4, `core_daemon::` 20/20, `terminal::launcher::` 11/11, `terminal::spawn::` 1/1, `browser_cdp::` 20/20, `browser::` 23/23, `remote::` 54/54 (`remote::client::` 4/4) — all PASS.
    - Frontend & Static Gates: Vitest `4/4` files (`28/28` tests PASS), `verify:ipc` PASS (0 new broken IPC contracts across 585 registered commands), `verify:design` PASS (0 errors, 0 warnings), `audit-references.mjs --check` CLEAN (0 reference leaks across 187 files).
  - Remaining `[NEEDS LINUX VPS ACCESS]`: SSH port 22 on Ubuntu 24.04 VPS rejected password authentication (`root` and `ubuntu` — standard `PermitRootLogin prohibit-password`); private key `.kite/vps/id_ed25519`, bootstrap script `.kite/vps/bootstrap-vps.sh`, and runbook `.kite/vps/README.md` are prepared (100% gitignored under `.kite/`) ready to execute immediately once `.kite/vps/id_ed25519.pub` is authorized in the VPS panel or VNC console.
  - Risk: `Risk: item 2 (Security — remote node device token storage, Bearer WS auth & secret redaction), item 3 (Shared Contracts — centralized XDG/Windows paths, CdpTransport trait, 7 additive remote_node_* Tauri IPC commands), item 5 (Delivery & Environment — headless --server mode & Linux compatibility)`.
- **L4 (2026-12-11 — Real Ubuntu 24.04.5 LTS VPS Verification & Linux Compile Fixes)**:
  - Fixed 2 real Linux compile errors discovered by native Ubuntu `rustc 1.100.1` (`src-tauri/src/browser_cdp.rs:1128` unused lifetime `'a` on `CdpBackend<'a>` resolved cleanly with `std::marker::PhantomData<&'a ()>`; pre-existing `src-tauri/src/plugin_runtime/sidecar.rs:177` `&self.eof_count` -> `&*self.eof_count`) plus 1 Linux path-delimiter test assumption in `src-tauri/src/terminal/launcher.rs:1065` (`;` vs `:`).
  - Re-verified Windows: `cargo check --bins` PASS (0 errors), `terminal::launcher::` 11/11 PASS.
  - Observed real Ubuntu 24.04.5 LTS (`x86_64-unknown-linux-gnu`) verification:
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: PASS (0 errors).
    - `cargo build --manifest-path src-tauri/Cargo.toml --bin kite-code`: PASS (1m 42s).
    - Linux workspace crates: `kite-cli-core` 19/19, `kite-show` 7/7, `kite-templates` 24/24, `kite-tickets` 11/11 (61/61 PASS).
    - Linux `kite-code` modules: `host_events::` 4/4, `headless_server::` 4/4, `core_daemon::pipe::` 2/2, `terminal::launcher::` 11/11, `terminal::spawn::` 1/1, `browser_cdp::` 20/20, `browser::` 23/23, `remote::` 54/54 (`remote::client::` 4/4) — 119/119 PASS (`180/180` total Linux unit tests PASS).
    - Live `kite-code --server --bind loopback --port 17429 --pair` smoke test on Ubuntu 24.04: `GET /api/v1/health` returned `200 OK` (`{"ok":true,"protocol":"kite-remote/v1","pairingActive":true}`), pairing banner printed cleanly, `SIGTERM` exited cleanly (`CLEAN_SHUTDOWN_OK`).
