# Remote Nodes Hardening & Desktop Parity (Wave 0–1)

Objective: Close the safety and parity gaps found in the 2026-12-12 remote architecture audit so a paired Remote Node is safe to leave always-on and the desktop can use every capability the node already serves — headless event delivery, ESTOP fan-out, gateway auth hygiene, device scopes, a drift-proof RPC allowlist, resilient reconnect UX, and rich remote thread rendering.
Status: proposed. Branch: to be cut from `main` after `feat/linux-port-and-remote-nodes` merges. Delivery: `ask-on-risk`. Test runner: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code estop::`, `npx vitest run src/lib/ipc/remote.test.ts src/hooks/useRemoteNodeSession.test.ts src/components/views/remote/RemoteNodeWorkspaceView.test.tsx src/components/sidebar/RemoteNodePill.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Agent Impact: none — gateway transport, auth, allowlist, and remote UI only; agent MCP schemas, `agent_mind/` prompt compilation, autonomy policies, and routine contracts are unchanged (ESTOP semantics are preserved and only propagated to nodes).
Does not change protected zones (`TitleBar.tsx` mode switcher).

---

## Specs

> Source for all specs below: architecture audit of 2026-12-12 (see `## Log` L1–L2). The user accepted the findings as a whole ("son cosas bastante lógicas las que me comentas"); per-spec behavior details are **proposals** and items tagged **Assumption** need confirmation before implementation.

- **S1 — Headless event bridge (`remote/mod.rs`, `remote/events.rs`, `headless_server.rs`)**:
  - Finding: `ensure_realtime_event_bridge` returns early when `crate::get_app_handle()` is `None` (`remote/mod.rs:125-131`), so on `kite-code --server` the events `campaign.updated`, `campaign.*`, `agent.suggestions_updated`, `agent.items_updated`, `voice.proactive_event`, and `voice.realtime_event` never reach `RemoteEventBus`.
  - Behavior: Every event family listed in `docs/remote-protocol-v1.md` is delivered to subscribed clients identically in GUI and headless mode. Subsystems publish to a host-agnostic event sink (`host_events`), and the Tauri listener becomes one adapter rather than the only path.
  - Checks: a `remote::` unit test boots the gateway runtime with no `AppHandle`, emits a campaign and an agent-items event, and asserts that a subscribed client receives both.

- **S2 — ESTOP fan-out to connected nodes (`estop.rs`, `remote/client.rs`, `RemoteNodePill.tsx`)**:
  - Finding: desktop ESTOP only flips local atomic state (`estop.rs:93-130`); paired nodes keep running.
  - Behavior: Activating ESTOP on the desktop sends `system.estop.activate` to every connected node. Nodes that are unreachable are marked `estopPending` and receive the activation on their next reconnect, before any other RPC. `RemoteNodePill` shows each node's ESTOP state. Resume never fans out automatically; it is an explicit per-node or "resume all" action.
  - Checks: unit test with two fake node sessions (one disconnected) asserting activation on the connected node and queued activation on reconnect; Vitest for the pill state.

- **S3 — Gateway auth hygiene (`remote/server.rs`, `remote/auth.rs`, `remote/client.rs`, `remote/tailscale.rs`)**:
  - Findings: `?token=` query auth is still accepted on WS (`server.rs:240-250`) and HTTP (`server.rs:1486-1497`) as a fallback; responses send `Access-Control-Allow-Origin: *` (`server.rs:981,1015,1038`); `POST /api/v1/pair` only sleeps 250 ms on failure with no per-IP throttling; `csprng_sha256_bytes` derives bytes from two `Uuid::new_v4()` values (`auth.rs:449-454`); the client token file is written with plain `std::fs::write` on Windows (`client.rs:2399-2419`); `tailscale.rs:382` calls `std::process::Command::new` directly.
  - Behavior:
    - Long-lived device tokens are accepted only via the `Authorization: Bearer` header. Clients that cannot set headers (browser WebSocket) exchange the Bearer token for a single-use WS ticket valid for ≤60 s (**Assumption**: ticket TTL 60 s).
    - CORS is limited to an allowlist of configured origins. The cookie-authenticated preview proxy keeps its own same-origin policy.
    - Failed pair and auth attempts are rate-limited per source IP with exponential lockout.
    - Token entropy comes from the OS CSPRNG.
    - On Windows the client token is stored with user-only protection (**Assumption**: DPAPI or a user-only ACL, whichever needs no new dependency).
    - `tailscale.rs` uses `crate::hidden_exec::hidden_command`.
  - Checks: `remote::` tests for query-token rejection, ticket single-use and expiry, CORS origin echo, and rate-limit lockout; `npm run verify:design` (`no-unhidden-rust-command`) passes.

- **S4 — Device scopes (`remote/auth.rs`, `remote/rpc.rs`, `RemoteTab.tsx`)**:
  - Finding: a single device token can call `config.apply`, `swarm.kill`, `system.estop.resume`, and `campaign.start`, so a lost phone means full control.
  - Behavior: Each paired device carries a scope set (`observe`, `steer`, `approve`, `admin`). The scope is chosen at pairing and editable in `Settings → Remote`. `system.estop.activate` is allowed for every scope (safety). `config.apply`, `system.estop.resume`, and device management require `admin`. Already-paired devices migrate to `admin` so existing behavior is preserved (**Assumption**).
  - Checks: `remote::` tests calling scoped methods with insufficient scope → structured `forbidden` error; Vitest for the scope picker.

- **S5 — Drift-proof desktop RPC allowlist (`remote/client.rs`, `remote/rpc.rs`)**:
  - Finding: `is_allowed_remote_rpc_method` (`client.rs:36-87`) omits methods the server implements: `routine.*`, `preview.*`, `system.estop.*`, `thread.queue`, `thread.steer`, `agent.skills.*`, `agent.pending_writes.*`, `campaign.{save,draft_from_roadmap,upsert_focus,request_launch,slice.accept_all}`.
  - Behavior: The desktop allowlist is derived from one shared method registry used by `rpc.rs` dispatch. A test fails whenever the server adds a method without classifying it as `desktop-allowed` or `desktop-excluded`. `voice.*` stays excluded on desktop (**Assumption**: voice remains mobile-only).
  - Checks: registry parity unit test; existing `remote::client::` tests stay green.

- **S6 — Reconnect resilience & incremental updates (`useRemoteNodeSession.ts`, `RemoteNodeWorkspaceView.tsx`)**:
  - Findings: the banner only covers `disconnected` and `error` (`RemoteNodeWorkspaceView.tsx:173-177`); the session does not refresh or resubscribe when a node returns from `reconnecting` to `connected`; every `thread.item`/`approval.*` event triggers a debounced `system.bootstrap` + `thread.list` + `thread.load` burst (`useRemoteNodeSession.ts:249-278`); latency is only sampled at connect time.
  - Behavior: A non-blocking amber "Reconnecting… (last seen Xs ago)" bar is shown for `connecting`/`reconnecting`, with live heartbeat RTT. Returning to `connected` auto-refreshes and resubscribes the active thread. Item, summary, and approval events patch state incrementally; a full reload happens only on `gateway.resync_required` or a revision gap.
  - Checks: Vitest covering the reconnect transition, resubscribe call, and incremental patch (no bootstrap call on a `thread.item` event).

- **S7 — Remote thread parity (`RemoteThreadPane.tsx`, `RemoteApprovalsPane.tsx`, `RemoteChangesPane.tsx`, `RemoteWorkspaceRail.tsx`, `RemoteWorkspaceHeader.tsx`)**:
  - Findings: items render as plain text via `getItemText`; `activeThread.truncated` is never surfaced; the approvals pane lacks `alwaysAllow`/`denyAndStop`; thread creation ignores `model` even though `bootstrap.providerModels` exists; changes render a raw `<pre>` instead of `@pierre/diffs`; chrome stacks three bordered bars instead of matching Kite's native Threads/Diffs/Sidebar visual craft.
  - Behavior: Remote threads reuse Kite's native `MarkdownMessage` + `ChatWorkGroup` + collapsible reasoning inside a centered 720px reading column and floating composer island. A "Load earlier messages" action appears when `activeThread.truncated` is true. Approvals reuse native `ChatApprovalCard` exposing all five decisions, diff preview, and "Why did it ask?". Changes reuse native `DiffFileTree` + `UnifiedDiffView` (`@pierre/diffs`). The rail groups threads by workspace like Kite's main sidebar and offers a model picker fed by `bootstrap.providerModels` (plus live `thread.configure` model switching in the composer). Header + tabs merge into one quiet bar following `AGENTS.md` semantic radius and control-height tokens.
  - Checks: Vitest for rich rendering, work-group collapsing, load-older, 5-decision `ChatApprovalCard`, `DiffFileTree` + `UnifiedDiffView`, model param/switch, and reconnect banner; Tier 2/3 visual check of `RemoteNodeWorkspaceView` at `1366x840` and `960x680`.

---

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (shared host event sink), item 4 (event ordering)`, route: `delegated`): Host-agnostic event sink + headless publishing + test.
- [x] **T2** (`S2`, Risk: `item 2 (safety contract propagation), item 4 (reconnect ordering)`, route: `delegated`): ESTOP fan-out with pending-on-reconnect + pill state.
- [x] **T3** (`S3`, Risk: `item 2 (auth/token handling)`, route: `delegated`): Bearer-only tokens + WS tickets, CORS allowlist, rate limiting, OS CSPRNG, Windows token protection, `hidden_command` in Tailscale.
- [ ] **T4** (`S4`, Risk: `item 1 (device record migration), item 2 (authorization)`, route: `delegated`): Device scopes + migration of existing devices to `admin` + Settings UI.
- [x] **T5** (`S5`, Risk: `item 3 (desktop RPC surface)`, route: `delegated`): Shared method registry + parity test + expanded allowlist.
- [x] **T6** (`S6`, Risk: `item 4 (session epoch/sequence guards)`, route: `delegated`): Reconnect bar, auto-resubscribe, incremental event patching (`useRemoteNodeSession.ts` + `events.replay` cursor recovery; verified 13/13 Vitest in `useRemoteNodeSession.test.ts`).
- [ ] **T7** (`S7`, Risk: `none`, route: `delegated`): Rich remote thread renderer, load-older, full approvals, model picker.
- [ ] **T8** (`S1–S7`, Risk: `item 2, 3, 4`, route: `inline + independent verifier`): Tier 3 `npm run verify:gate` (`1366x840` and `960x680`), sanitizer check, independent security verifier on T3/T4, update ODD.

---

## Log

- **L1 (2026-12-12 — Verbatim request)**:
  > "Usando subagentes de Gemini 4 hidrogen. ¿Qué le analizas un poco la arquitectura? que tenemos actualmente. de... bueno toda la parte de la VPS, la arquitectura remota. Y bueno, quiero tener muchas ideas sobre cómo podemos integrarlo correctamente. Cómo podemos darle el mejor uso. Cuáles serían sus casos de uso. Em por ejemplo, para continuar proyectos, para desarrollar para tener subagentes, para todo básicamente, para toda la aplicación, ¿cuál sería los mejores casos de uso? Investiga esas cosas, en profundidad, y dame ideas"
- **L2 (2026-12-12 — Verbatim follow-up)**:
  > "Me gustaría dejar planteado las cosas que comentas, como ODDs o en bueno, básicamente actualización de la de las de los ODS que hicimos, para luego proceder con estos. Porque bueno, son cosas bastante lógicas las que me comentas."
- **L3 (2026-12-12 — Audit evidence)**: Five parallel read-only Hydrogen-4 subagents mapped the remote core, sync/execution, frontend, integration seams, and industry patterns. The coordinator re-verified the key findings directly: the allowlist contents (`client.rs:36-87`), the headless bridge early return (`mod.rs:125-131`), `?token=` fallbacks (`server.rs:240-250`, `1486-1497`), wildcard CORS (`server.rs:981`), and `[[bin]]` targets (`kite-code`, `kite` only). Note: L3 of `linux-port-and-remote-nodes.md` states the `?token=` WS query string was eliminated. The desktop client does use Bearer, but the server still accepts the query fallback (S3 closes this). Sibling specs: `remote-execution-host-targeting.md` (Wave 2) and `remote-always-on-agent-host.md` (Wave 3–4). Next step: wait for `feat/linux-port-and-remote-nodes` to merge, then start T1–T3 in parallel.
- **L4 (2026-12-12 — S7 accelerated as Phase 1 UI redesign)**: User requested elevating the Remote Nodes desktop UI from generic cards to native Kite Threads/Diffs/Approvals/Sidebar craft first; S7 (plus the non-blocking reconnect banner and reconnect auto-refresh slice of S6) is being delivered immediately under `remote-node-desktop-execution-surface.md` **T8**.
- **L5 (2026-12-13 — Wave A hardening T1–T3, T5 + T4 backend verified)**:
  - Landed `05026ac` + security/contract audit fixes: real headless emitters in `agent_items.rs`, `agent_suggestions.rs`, `pending_writes.rs`, and `review_loop.rs` (`T1`); ESTOP fan-out with `resume_estop_inner` non-propagation fix (`T2`); `/api/v1/ws-ticket`, `?token=` rejection, CORS allowlist, `IpRateLimiter`, OS CSPRNG, `hidden_command` (`T3`); fail-closed revoked-device scope enforcement + `admin` migration + `src/lib/ipc/remote.ts` `scopes`/`estopActive`/`estopPending` types (`T4` backend — Settings UI scope editor still pending, keeping `T4` open); `RPC_METHOD_REGISTRY` single source of truth + parity check (`T5`). Verified 208/208 Rust tests PASS.
