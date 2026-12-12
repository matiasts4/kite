# Persistent Event-Driven Remote Nodes, Portable Config Sync (`kite-remote/v1`), and Shell Presence

Objective: Upgrade Kite Code's BYO Remote Nodes from one-shot probe calls into a balanced, event-driven persistent WebSocket runtime (`RemoteNodeSessionManager`) with zero idle polling, `autoConnect`, portable configuration synchronization (`config.snapshot` / `config.apply` over `kite-remote/v1` — Agents, SOULs, Playbooks, Campaigns/Focuses, and portable preferences with zero OS paths or secrets), and an ambient `SidebarFooter` presence pill + popover without modifying the protected `TitleBar.tsx` mode switcher.
Branch: `feat/linux-port-and-remote-nodes`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `npx vitest run src/lib/ipc/remote.test.ts src/hooks/useRemoteNodes.test.ts src/components/views/settings/RemoteTab.remoteNodes.test.tsx src/components/views/settings/RemoteTab.test.tsx src/components/sidebar/SidebarFooter.test.tsx src/components/sidebar/RemoteNodePill.test.tsx src/lib/i18n/i18n.test.ts`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — does not alter agent MCP tool schemas, `agent_mind/` prompt compilation contracts, autonomy/tool policies, routines, ESTOP contracts, or bundled skill definitions; `config.snapshot` / `config.apply` only exports/imports existing persisted portable records cleanly across paired nodes.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Portable Config Sync Protocol (`config.snapshot` & `config.apply` over `kite-remote/v1`)**:
  - Verbatim:
    > "no tenemos por qué tener cosas duplicadas, sino que todo tiene que ser persistente... no quiero tener que tener las cosas como versiones distintas. Ni con skills distintas, ni con configuraciones distintas, entonces... debemos llegar a un consenso sobre eso."
    > "Vamos con la opción A. Eh bueno, continuamos con eso."
  - Behavior:
    - Create `src-tauri/src/remote/config_sync.rs` implementing a strictly portable configuration snapshot (`PortableConfigSnapshot`, `schemaVersion: 1`, `exportedAtUnixMs`, `sourceHostName`, `agents`, `playbooks`, `campaigns`, `preferences`):
      - **Included (portable)**: custom/configured Agent profiles (scrubbing machine-specific local `authorized_roots` / absolute disk paths), Playbooks, Evolution Campaigns & Focus Charters (scrubbing local repo paths / runtime run tokens while preserving goals, criteria, forbidden zones, execution mode, quota caps, and clean-room focus references), and portable appearance/locale/subagent-stack preferences.
      - **Strictly Excluded (machine-local / sensitive)**: OAuth tokens, API keys, `remote-gateway.json`, `remote-nodes.json`, `core-session.token`, OS filesystem paths (`C:\...`, `/home/...`), PIDs, active PTY sessions, local git worktree paths, and transient chat attachments.
    - Deterministic `apply_portable_config_snapshot(snapshot, mode: "merge" | "replace", dry_run: bool)` returning `ConfigSyncApplyResult` (`applied`, `dryRun`, `counts: { agentsAdded, agentsUpdated, playbooksAdded, playbooksUpdated, campaignsAdded, campaignsUpdated, preferencesUpdated }`, `skippedSensitiveCount`, `warnings`) using last-write-wins / idempotent upsert by stable entity ID without deleting machine-local credentials or breaking existing SQLite integrity.
    - Expose additive `kite-remote/v1` RPC methods in `src-tauri/src/remote/rpc.rs`:
      - `config.snapshot` `{}` -> `PortableConfigSnapshot`
      - `config.apply` `{ "snapshot": PortableConfigSnapshot, "mode"?: "merge" | "replace", "dryRun"?: boolean }` -> `ConfigSyncApplyResult`
    - Document both additive RPCs cleanly in `docs/remote-protocol-v1.md`.
  - Checks: Rust unit tests in `remote::config_sync::tests` verifying sensitive/path scrubbing, idempotent merge upsert, dry-run non-mutation, and RPC dispatch round-trip in `remote::`.

- **S2 — Persistent Event-Driven `RemoteNodeSessionManager`, `autoConnect` & Config Sync Client (`src-tauri/src/remote/client.rs`)**:
  - Verbatim:
    > "tener como permanencia o algún estado de conexión con las VPS. Eh, y eso, bueno. Eso también tiene que ser algo bastante optimizado y pensado en que la sincronización no esté como consumiendo tanto, pero tampoco hacer todo asíncrono y con el hecho de que no consuma nada, o sea. La idea es encontrar un equilibrio."
  - Behavior:
    - Upgrade `src-tauri/src/remote/client.rs` so connecting a remote node spawns **1 persistent lightweight background WebSocket session task** per active node (`Authorization: Bearer <token>` header, zero `?token=` query leak):
      - **Zero idle polling**: listens passively to server-pushed `kite-remote/v1` events (`thread.summary_updated`, `campaign.updated`, `approval.requested`, `context.updated`, `system.locale_changed`) to update live node counters (`liveRunCount`, `pendingApprovalCount`, `workspaceCount`, `agentCount`, `lastEventAtUnixMs`).
      - **Balanced liveness**: sends 1 lightweight `system.ping` heartbeat every `45s` to refresh `latencyMs`; on transient drop transitions status to `"reconnecting"` and retries with bounded exponential backoff (`2s -> 4s -> 8s -> 30s -> 60s`) until reconnected or explicitly disconnected (`"disconnected"`). On HTTP `401 Unauthorized`, halts retry cleanly with `"error"` and redacted `lastError`.
      - **Throttled UI push**: emits `remote:nodes-changed` via `crate::host_events::emit_gui_event` when status, counters, or config sync state changes (no frontend polling timers).
    - Persist `autoConnect: bool` (default `false`) per `RemoteNodeRecord` and expose `start_auto_connect_remote_nodes()` (called on Desktop startup) and `shutdown_remote_node_sessions()` (called on app exit).
    - Add additive Tauri IPC commands registered in `src-tauri/src/main.rs`:
      - `remote_node_set_auto_connect(node_id: String, auto_connect: bool) -> Result<RemoteNodeInfo, String>`
      - `remote_node_sync_config(node_id: String, direction: String, dry_run: Option<bool>) -> Result<RemoteNodeConfigSyncResult, String>` (`direction`: `"push" | "pull" | "merge"`)
      - Extend `RemoteNodeInfo` additively with `autoConnect: bool`, `workspaceCount: Option<usize>`, `agentCount: Option<usize>`, `liveRunCount: Option<usize>`, `pendingApprovalCount: Option<usize>`, `lastSyncedAtUnixMs: Option<u64>`, and status `"disconnected" | "connecting" | "connected" | "reconnecting" | "error"`.
  - Checks: Rust unit tests in `remote::client::tests` covering persistent session spawn + live push event counter update + graceful disconnect cancellation, exponential backoff helper, `autoConnect` persistence, and end-to-end `push`/`pull`/`merge` config sync against a mock `kite-remote/v1` server.

- **S3 — Reactive Frontend Store (`useRemoteNodes`), `autoConnect` & Config Sync in `RemoteTab.tsx`**:
  - Verbatim:
    > "tener como permanencia o algún estado de conexión con las VPS... no quiero tener que tener las cosas como versiones distintas."
  - Behavior:
    - Extend `src/lib/ipc/remote.ts` with `autoConnect`, live counter fields, `RemoteNodeConfigSyncResult`, `setRemoteNodeAutoConnect`, `syncRemoteNodeConfig`, and `onRemoteNodesChanged` listener helper.
    - Create `src/hooks/useRemoteNodes.ts` managing shared remote node state across Settings and Shell via `listRemoteNodes()` on mount + reactive `remote:nodes-changed` subscription (zero `setInterval` polling).
    - Enhance the **Remote Nodes** section in `src/components/views/settings/RemoteTab.tsx` with:
      - Per-node **`Auto-connect`** toggle (`setRemoteNodeAutoConnect`)
      - **`Sync Config`** controls (`Merge`, `Push`, `Pull`) calling `syncRemoteNodeConfig` and rendering concise feedback of synced agents/playbooks/campaigns/preferences + timestamp
      - Live `"Reconnecting"` badge state and real-time counters from the persistent WS session.
    - Bilingual EN/ES copy in `src/lib/i18n/messages/settingsRuntime.{en,es}.ts`.
  - Checks: Vitest tests in `src/lib/ipc/remote.test.ts`, `src/hooks/useRemoteNodes.test.ts`, `src/components/views/settings/RemoteTab.remoteNodes.test.tsx`, `src/components/views/settings/RemoteTab.test.tsx`, and `src/lib/i18n/i18n.test.ts`; `verify:ipc`, `verify:design`.

- **S4 — Ambient Shell Presence Pill & Quick Popover (`SidebarFooter.tsx` / `RemoteNodePill.tsx`)**:
  - Verbatim:
    > "generar más modificaciones en la aplicación de escritorio. Eh, no lo sé, tener como permanencia o algún estado de conexión con las VPS."
  - Behavior:
    - Create `src/components/sidebar/RemoteNodePill.tsx` mounted cleanly inside `src/components/sidebar/SidebarFooter.tsx` (zero modifications to protected `TitleBar.tsx`):
      - Renders **only when at least 1 Remote Node is configured** (keeps clean zero-clutter sidebar for local-only users).
      - Displays compact status dot (`connected` green / `reconnecting` amber / `error` red / `disconnected` muted), active node name, latency badge (`e.g. 28ms`), and pending approvals / live runs indicator pill.
      - Clicking toggles a crisp popover card (`--card-radius` 12px, dedicated semantic CSS `src/components/sidebar/remote-node-pill.css` backed by `visual-language.css` tokens — never uncompiled Tailwind utility classes — `AGENTS.md` §1–§2 compliant) listing configured nodes with 1-click **Open Workspace**, **Connect / Disconnect**, **Sync Config (Merge)**, 2x2 live workspaces/agents/runs/approvals metric grid, and **Manage Nodes** (opens Settings -> Remote).
    - Bilingual EN/ES strings in `src/lib/i18n/messages/sidebarNavigation.{en,es}.ts` (or `sidebarNavigation.ts` matching existing structure).
  - Checks: Vitest tests in `src/components/sidebar/RemoteNodePill.test.tsx` and `src/components/sidebar/SidebarFooter.test.tsx`; `verify:design`, `verify:ipc`.

- **S5 — Portable Global Agent Dotfiles Sync & Live 24/7 VPS Deployment (`.kite/vps/`)**:
  - Verbatim:
    > "hay que ir actualizando las cosas en la VPS, como las versiones... no quiero tener que tener las cosas como versiones distintas. Ni con skills distintas, ni con configuraciones distintas."
  - Behavior:
    - Create gitignored `.kite/vps/sync-agent-dotfiles.ps1` syncing portable global agent `rules/` and `skills/` from local `~/.gemini` to the VPS without secrets, OAuth tokens, or Windows `C:\` paths.
    - Enable `unattended-upgrades`, `~/bin/kite-vps-update.sh`, `tailscale serve --https=443`, and `kite-server.service` (systemd) running the compiled Wave 2 `--release` binary 24/7 on Ubuntu 24.04 over private Tailscale HTTPS.
  - Checks: `curl -sf https://<vps-node>.<tailnet>.ts.net/api/v1/health` returns `200 OK` over Tailscale; `git status` shows zero `.kite/` files; `audit-references.mjs --check` PASS.

## Tasks

- [x] **T1** (`S5`, Risk: `item 2 (Security — portable dotfiles sync strictly excluding OAuth tokens/secrets)`): Sync portable global agent rules & skills to VPS via `.kite/vps/sync-agent-dotfiles.ps1` and verify live Tailscale HTTPS reachability of `kite-server.service`.
- [x] **T2** (`S1`, Risk: `item 2 (Security — secret/path scrubbing on config export) & item 3 (Shared Contracts — additive config.snapshot & config.apply kite-remote/v1 RPCs)`): Implement `src-tauri/src/remote/config_sync.rs`, wire `config.snapshot` & `config.apply` in `src-tauri/src/remote/rpc.rs`, update `docs/remote-protocol-v1.md`, and add Rust unit tests.
- [x] **T3** (`S2`, Risk: `item 3 (Shared Contracts — 2 additive remote_node_* IPC commands & extended RemoteNodeInfo) & item 4 (Concurrency — persistent WS lifecycle, heartbeat, backoff, clean shutdown)`): Upgrade `src-tauri/src/remote/client.rs` & `mod.rs` with `RemoteNodeSessionManager`, `autoConnect`, `remote_node_set_auto_connect`, `remote_node_sync_config`, `start_auto_connect_remote_nodes`, `shutdown_remote_node_sessions`, and Rust unit tests.
- [x] **T4** (`S3`, Risk: `item 3 (Shared Contracts — typed IPC wrappers & reactive useRemoteNodes hook)`): Update `src/lib/ipc/remote.ts`, create `src/hooks/useRemoteNodes.ts`, add `autoConnect` + `Sync Config` UI to `src/components/views/settings/RemoteTab.tsx` + ES/EN copy + Vitest tests.
- [x] **T5** (`S4`, Risk: `none`): Create `src/components/sidebar/RemoteNodePill.tsx`, mount in `src/components/sidebar/SidebarFooter.tsx` (zero changes to `TitleBar.tsx`), add ES/EN copy, and add Vitest tests.
- [x] **T6** (`S1-S5`, Risk: `none`): Wire new commands + startup/shutdown hooks in `src-tauri/src/main.rs`, verify on BOTH Windows (`cargo check --bins`, `63/63` `remote::` Rust tests, `46/46` Vitest across 7 files, `verify:ipc`, `verify:design`, `audit-references`) and Ubuntu 24.04 LTS (`63/63` `remote::` Rust tests, `--release` rebuild, `kite-server.service` active ~10.4 MB RAM), and pass independent **Gemini 4 Neon Sentinel** Round 2 audit (`VERDICT: APPROVE`).
- [ ] **T7** (`S3-S4`, Risk: `none`): Post-merge Tier 3 Windows Desktop CDP visual verification (`npm run verify:gate` inspecting `1366x840` and `960x680` screenshots of `Settings -> Remote` and `SidebarFooter` `RemoteNodePill`) once `feat/linux-port-and-remote-nodes` merges into main after active sibling threads complete.
- [x] **T8** (`S3-S4`, Risk: `none`): Replace uncompiled Tailwind utility classes in `RemoteNodePill.tsx` and `RemoteTab.tsx` Remote Nodes section with dedicated token-backed semantic CSS (`src/components/sidebar/remote-node-pill.css` and `src/components/views/settings/remote-tab.css`), portal the sidebar popover to `document.body`, fix responsive container-query cascade and light-mode contrast, pass `verify:design` (0/0), `tsc`, `build:vite`, 66/66 Vitest, and independent **Gemini 4 Neon Sentinel** Round 3 audit (`VERDICT: APPROVE`). (Full CDP PNG inspection stays tracked under **T7**.)

## Log

- **L1 (2026-12-11)**:
  > "Sí, perfecto. Recuerda que también, bueno, hay que ir actualizando las cosas en la VPS, como las versiones. O bueno, mantener el entorno bastante bien, porque de primeras nos viene como actualizado todo. Eh, la idea es que hagas eso, luego, bueno. Pasemos a todo este plan elaborado. De la arquitectura remota, eso implica generar más modificaciones en la aplicación de escritorio. Eh, no lo sé, tener como permanencia o algún estado de conexión con las VPS. Eh, y eso, bueno. Eso también tiene que ser algo bastante optimizado y pensado en que la sincronización no esté como consumiendo tanto, pero tampoco hacer todo asíncrono y con el hecho de que no consuma nada, o sea. La idea es encontrar un equilibrio. Eh, que nos permita sacarle el máximo, máximo provecho a la VPS."
- **L2 (2026-12-11)**:
  > "Perfecto, eh, hice la conexión, tengo, Antigravity autenticado, Tailscale también. Hay algunas cosas así que me gustaría que supieras. ¿Te ayudamos mantener absolutamente toda nuestra configuración persistente? Quiero decir, no tenemos por qué tener cosas duplicadas, sino que todo tiene que ser persistente, entonces. No sé cómo hacer este tema. Eh, ¿cómo podemos hacerlo? Porque bueno, no quiero tener que tener las cosas como versiones distintas. Ni con skills distintas, ni con configuraciones distintas, entonces... debemos llegar a un consenso sobre eso."
  > "Vamos con la opción A. Eh bueno, continuamos con eso."
- **L3 (2026-12-12)**:
  > "la parte de vps se ve mal" (screenshot showed unstyled `RemoteNodePill` popover because `src/index.css` does not load `@tailwind utilities`; all Remote Nodes UI migrated to dedicated semantic CSS backed by `visual-language.css` tokens, and VPS workspace registration corrected from `kite.db` to `kite.sqlite`).
- **L4 (2026-12-12 — Remote architecture audit follow-up)**:
  > "Me gustaría dejar planteado las cosas que comentas, como ODDs o en bueno, básicamente actualización de la de las de los ODS que hicimos, para luego proceder con estos."
  - Audit findings on this surface: `sync_node_config` has no timestamps, no conflict detection, and no exposed `replace` mode, and does not cover skills, rules, or MCP configs (still mirrored out of band by a gitignored script). The client fails RPCs immediately while reconnecting (`client.rs:1372-1379`), and the desktop allowlist (`client.rs:36-87`) omits server methods such as `routine.*`, `preview.*`, `system.estop.*`, `thread.queue`, and `thread.steer`.
  - Routed to follow-up specs: allowlist registry → `remote-nodes-hardening-and-parity.md` S5; config sync v2 and offline outbox → `remote-always-on-agent-host.md` S5 and S8. T7 (post-merge Tier 3 visual gate) remains open and unchanged.
