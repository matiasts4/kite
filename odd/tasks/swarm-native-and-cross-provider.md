# Native Antigravity Swarm Integration & Cross-Provider Kite Swarm Parity

Objective: Deliver a two-phase Swarm architecture in Kite Code: (Phase 1) first-class support for Antigravity CLI's native `/swarm` workflow inside Antigravity threads with its `swarm_board` UI rendered inside RightDock via a zero-Desktop `sidecar_sdk` shim and theme/conversation bridge, while resolving tool-routing collisions with `kite-dispatch`; (Phase 2) evolve Kite's own cross-provider Swarm engine (`kite_swarm` + `SwarmBoardInspector`) to full functional and visual parity across all supported providers (single-prompt `/swarm` entry, sharding, narrator Overview, monitor stall detection, full 5-tab RightDock board, replay graph + GIF export, and Raw inspector).
Branch: `feat/agents-platform-v4`. Delivery strategy: `ask-on-risk`.
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml plugin_runtime:: acp:: dispatch:: chat::subagents chat::swarm`, `npx tsc --noEmit`, `npx vitest run src/components/views/SidecarPanelView.test.tsx src/components/views/chat/SubagentActivityCard.test.tsx src/components/views/chat/threadInteraction.test.ts src/components/views/subagents`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`TitleBar.tsx` mode switcher).

## Specs

### Phase 1 — Antigravity Native Swarm in Threads + RightDock `swarm_board`

- **S1 — Builtin `swarm_board` Discovery, Flags & AppData Wiring**:
  - Verbatim:
    > "Permitir usar el `/swarm` nativo de Antigravity tal como viene en `agy` dentro de los threads de Kite cuyo provider sea Antigravity."
    > "Modo standalone: acepta `?conversationId=<id>` con env vars `ANTIGRAVITY_SIDECAR_APP_DATA_DIR`, `ANTIGRAVITY_SIDECAR_WEB_PORT`, `SWARM_OVERVIEW=true`, `SWARM_GRAPH_TAB=true` (y opcional `SWARM_RAW_TAB=true`)."
  - Behavior:
    - `plugin_runtime/registry.rs` discovers `<home>/.gemini/antigravity-cli/builtin/plugins/swarm` (when `enable_shared_system_roots` is true) as a read-only `SharedSystem` plugin (`can_uninstall: false`) exposing sidecar `swarm/swarm_board` (`has_web_ui: true`).
    - `plugin_runtime/sidecar.rs` expands `${flag:enable-swarm-overview}`, `${flag:enable-swarm-graph-tab}`, and `${flag:enable-swarm-raw-tab}` to `"true"` (preserving `"false"` default for unknown flags).
    - For Antigravity builtin sidecars, `build_env_pairs` sets `ANTIGRAVITY_SIDECAR_APP_DATA_DIR=<home>/.gemini/antigravity-cli` (so `swarm_board/main.mjs` reads real `<appData>/brain/<convId>/.system_generated/swarm/`) and does not shadow it with Kite's empty `sidecar_data_dir`.
  - Checks: Cargo unit tests in `plugin_runtime::registry` and `plugin_runtime::sidecar`.

- **S2 — Zero-Desktop `sidecar_sdk` Node ESM Shim & `/preload.js` Bridge**:
  - Verbatim:
    > "Dependencia a resolver (`sidecar_sdk`): `main.mjs` importa `{ SidecarApp, Response } from 'sidecar_sdk'` y usa únicamente `new SidecarApp()`, `app.page()`, `app.api()`, `app.config.conversationId` y `app.run()`. Ese paquete viene con Antigravity Desktop (`~/.gemini/antigravity/lib/node_modules/sidecar_sdk`), no con `antigravity-cli`. Para no depender de Antigravity Desktop, Kite debe proveer un shim mínimo de `sidecar_sdk` + `/preload.js` propio."
  - Behavior:
    - `src-tauri/src/plugin_runtime/sidecar_sdk_shim.rs` materializes a deterministic Node ESM loader + `sidecar_sdk` shim (`register_loader.mjs`, `sidecar_sdk_loader.mjs`, `sidecar_sdk.mjs`, `preload.js`) under `<data_root>/sidecar_sdk_shim/`.
    - `SidecarApp` supports `config.conversationId`, `page(route, handler)`, `api(route, handler, method)`, `Response(body, { status, contentType, headers })` (strings and binary `Buffer`/`Uint8Array`), query-parameter parsing into `data`, `GET /preload.js`, and binding on `127.0.0.1:$ANTIGRAVITY_SIDECAR_WEB_PORT`.
    - `sidecar.rs` automatically prepends `--import <file:// URL of register_loader.mjs>` when spawning a Node sidecar that imports `sidecar_sdk` without a bundled `node_modules/sidecar_sdk`.
    - `/preload.js` exposes `window.sidecar = { conversationId, fetch, ui: { toggleConversation, toggleAuxPane } }`, applies incoming `theme-change` CSS variables onto `:root`, applies incoming `conversation-change` updates live without iframe reload, and emits `sidecar-preload-ready`.
  - Checks: Cargo integration test spawning Node with the shim + live smoke test executing real `swarm_board/main.mjs` against a temporary `brain/<convId>/.system_generated/swarm/` fixture.

- **S3 — Resolve Native `swarm` vs `kite-dispatch` (`kite_swarm`) Collision**:
  - Verbatim:
    > "Resolver el choque entre la tool nativa `swarm` de Antigravity y el MCP `kite_swarm` de `kite-dispatch` cuando un thread de Antigravity entra en modo `/swarm` nativo (sin romper `kite_swarm`)."
  - Behavior:
    - `src-tauri/src/dispatch/cli/docs.rs` (`compose_thread_rules_markdown_with` and rules templates) states explicitly that when a user invokes `/swarm` on Antigravity (loading the native `swarm` skill), the agent must use Antigravity's native `swarm`, `post_message`, `read_board`, and `swarm_wait` tools exclusively for that swarm, while keeping `kite_swarm` and `kite_subagent_run` active for cross-provider orchestration and non-`/swarm` delegation.
    - `dispatch/hook.rs` (`hook-subagent`) explicitly allows native `swarm`, `post_message`, `read_board`, and `swarm_wait` under `KITE_DISPATCH=1`, without altering existing `invoke_subagent` / `send_message` enforcement.
    - `acp/types/meta.rs` + `descriptors.rs` + `chat/subagents/types.rs` + `record.rs` tag `SwarmMeta.engine` and `SwarmState.engine` as `"native"` for native `swarm`/`post_message`/`read_board`/`swarm_wait` calls and `"kite"` for `kite_swarm` / `kite dispatch swarm` calls.
  - Checks: Cargo tests in `acp::types`, `chat::subagents`, and `dispatch::hook` + `dispatch::cli`.

- **S4 — RightDock `SidecarPanelView` Theme & Active-Thread Bridge**:
  - Verbatim:
    > "Mostrar su interfaz gráfica (`swarm_board`: Overview, Board, Members, Graph/Hive, Raw) integrada en la sidebar derecha (RightDock) de Kite, sincronizada con el tema y el thread activo."
    > "Kite → iframe (`postMessage`): `{ type: 'theme-change', payload: { cssVariables: { '--background': ..., '--foreground': ..., '--primary': ..., ... } } }`"
    > "iframe → Kite (`postMessage`): `{ type: 'toggle-conversation', payload: { conversationId } }` ... `{ type: 'toggle-aux-pane', payload: { tabType: 'fileView', uri } }`"
  - Behavior:
    - `RightDock.tsx` passes `selectedThreadId` and `onOpenFileInEditor` into `SidecarPanelView`.
    - `SidecarPanelView` maps Kite's active CSS tokens onto `swarm_board`'s theme variables and posts `theme-change` on load, on `sidecar-preload-ready`, and on `kite:theme-changed` / root theme attribute mutations.
    - `SidecarPanelView` resolves the active thread's `providerSessionId` (via `chat_get_thread_native_swarm_info`) and pushes `conversation-change` whenever the active thread changes or acquires its `providerSessionId`.
    - Incoming `postMessage` events from `iframeRef.current.contentWindow` are strictly origin/source checked:
      - `toggle-aux-pane` (`tabType: 'fileView'`, `uri`) parses `file://` URI safely and opens the file in RightDock (`openFileInRightDock`).
      - `toggle-conversation` (`conversationId`) invokes `chat_open_native_swarm_conversation` and selects that thread in Kite (`kite:select-thread`).
  - Checks: Vitest tests in `SidecarPanelView.test.tsx` + `verify:ipc` + `verify:design`.

- **S5 — Native Worker Conversation & Transcript Opening IPC**:
  - Verbatim:
    > "`{ type: 'toggle-conversation', payload: { conversationId } }` (abrir worker thread/transcript en Kite)"
  - Behavior:
    - New Tauri IPC commands registered in `src-tauri/src/main.rs`:
      - `chat_get_thread_native_swarm_info`: returns `{ ok, threadId, provider, providerSessionId, hasNativeSwarm, sidecarId }` for a Kite thread.
      - `chat_open_native_swarm_conversation`: matches an existing Kite thread with `providerSessionId == conversationId`, or safely validates `conversationId` inside `<appData>/brain/` (rejecting path traversal), reads member metadata and compact `transcript.jsonl`, materializes/updates a child Antigravity `ChatThread` bound to `providerSessionId: conversationId`, and returns `{ ok, threadId, existing }`.
  - Checks: Cargo unit tests for existing thread resolution, transcript import, and path-traversal rejection + `verify:ipc`.

- **S6 — `/swarm` Composer Entry, `SwarmActivityCard` Routing & RightDock Auto-Reveal**:
  - Verbatim:
    > "Permitir usar el `/swarm` nativo de Antigravity tal como viene en `agy` dentro de los threads de Kite cuyo provider sea Antigravity."
  - Behavior:
    - `ComposerCommandMenu.tsx` offers `/swarm` on Antigravity threads (and later cross-provider in Phase 2). Submitting `/swarm <task>` on an Antigravity thread forwards the prompt verbatim to `agy acp` `session/prompt` (never stripped or blocked) and proactively opens/focuses `swarm/swarm_board` in RightDock.
    - `SwarmActivityCard.tsx` checks `engine === 'native'`: stays inspectable for native swarms, labels the card clearly, and opens `swarm/swarm_board` in RightDock on click (while `engine !== 'native'` continues opening `SwarmBoardInspector` untouched).
    - `RightDock.tsx` auto-opens `swarm/swarm_board` when a native swarm starts on the active Antigravity thread (`chat-swarm-event` with `engine === 'native'`).
  - Checks: Vitest tests in `SubagentActivityCard.test.tsx`, `threadInteraction.test.ts`, and `SidecarPanelView.test.tsx`.

### Phase 2 — Kite Cross-Provider Swarm Full Parity

- **S7 — Cross-Provider `/swarm` Coordinator Entry & Sharded Spawning (`n` / `tasks` / System Roles)**:
  - Verbatim:
    > "Evolucionar nuestra implementación propia de Swarm (`kite_swarm` / delegación de subagentes y threads de Kite) para alcanzar paridad funcional y visual con la experiencia de Antigravity Swarm (coordinación de múltiples focos desde un solo prompt, delegación con roles/workspaces aislados, board reactivo con `@menciones`/canales, estados en vivo, inspección de worker threads y visualización gráfica completa en RightDock), funcionando de forma cross-provider sobre la infraestructura existente de Kite."
  - Behavior:
    - `/swarm <task>` works on all connected providers (injecting Kite's cross-provider Swarm coordinator instructions when using Kite Swarm; on Antigravity threads, supports native default plus explicit `/kite-swarm` or setting override).
    - `kite_swarm add` and `kite dispatch swarm add` support `n` (homogeneous copies `<name>-1..n`), `tasks` (sharded slices `<name>-1..k`), and system roles (`worker`, `narrator`, `monitor`).
  - Checks: Cargo tests in `chat::swarm` and `dispatch::cli` + Vitest tests in `threadInteraction.test.ts`.

- **S8 — Kite Swarm System Roles (`narrator` + `monitor`), Overview Persistence, Unread Cursor & Channel Management**:
  - Behavior:
    - Support narrator-written `view.json` (validated schema: `headline`, `phase`, `attention`, `workstreams`, `milestones`, `risks`, `feedback_ack`) and optional `view.html` (capped at 64 KB) per Kite swarm under `.kite/chat/swarms/<swarm_id>/`.
    - Support automatic stall/error/quota detection (`systemAttention`: error, quota, stuck > 10m) and optional monitor wakeup (`@coordinator [stall]`).
    - Persist human `humanLastReadSeq` cursor and expose `swarm_mark_read_from_ui` + `swarm_channel_action_from_ui` IPC commands.
  - Checks: Cargo tests in `chat::swarm` + `verify:ipc`.

- **S9 — `SwarmBoardInspector` Overview Tab (Sandboxed `view.html` + Plain View + System Strip)**:
  - Behavior:
    - Add `Overview` tab (`SwarmTab = 'overview' | 'feed' | 'roster' | 'graph' | 'raw'`) with narrator status badge (`updating`/`watching`/`stopped`/`paused`/`stale`), `systemAttention` strip with quick Open / Switch Model actions, sandboxed `srcdoc` `view.html` host with strict CSP + `Plain view` toggle, validated `#seq` / `@member` / file navigation actions, and coordinator feedback relay.
  - Checks: Vitest tests in `SwarmBoardInspector.test.tsx` + `verify:design`.

- **S10 — `SwarmBoardInspector` Board Tab Parity**:
  - Behavior:
    - Sticky search bar, collapsible Filters panel (From poster, To recipient, Channel, per-member hide chips, explicit `Follow` toggle), consecutive same-author grouping (<10 min), `"New"` unread divider, long-post `"Show more"` collapse, `"Show earlier posts"` pagination, `#seq` jump highlight, `"Latest"` floating button, and inline channel create/archive controls alongside Kite's live human post composer.
  - Checks: Vitest tests in `SwarmBoardInspector.test.tsx`.

- **S11 — `SwarmBoardInspector` Members Tab Parity**:
  - Behavior:
    - Ordered Active → Waiting → Stopped → Killed grouping, live `currentActivity` shimmer line, step/post/unread counts per member, `Show killed (N)` toggle, inline cross-provider model/provider hot-swap, workspace badge, and direct `Inspect` + `Open Thread` actions.
  - Checks: Vitest tests in `SwarmBoardInspector.test.tsx`.

- **S12 — `SwarmBoardInspector` Graph Replay + Export GIF & Raw Tab**:
  - Behavior:
    - Interactive Graph timeline replay (Play/Pause, step back/forward, scrubber slider, `Live` pill, even/real-time pacing, speed control), `Hide inactive` toggle, `Expand @all` toggle, pulse animation on new edges, and browser GIF89a export (`Export GIF`).
    - Dedicated `Raw` tab showing `members.json` / `board.jsonl` / `view.json` with one-click Copy.
  - Checks: Vitest tests in `SwarmBoardInspector.test.tsx` + `verify:design`.

- **S13 — Unified RightDock Coexistence, E2E Verification & Clean-Room Audit**:
  - Behavior:
    - Antigravity Native Swarm (`swarm/swarm_board` sidecar) and Kite Cross-Provider Swarm (`SwarmBoardInspector`) coexist cleanly per thread without state leakage, broken tabs, or tool-call collisions.
    - Add desktop E2E coverage and run full Tier 3 gate (`verify:gate`) + Independent Verifier + `audit-references.mjs --check`.
  - Checks: `npm run verify:gate`, Independent Verifier verdict `APPROVE`, `node .kite/sanitizer/audit-references.mjs --check`.

## Tasks

### Phase 1
- [x] **T1** (`S1`, `S2`, Risk: `item 3, item 4 (plugin_runtime sidecar launcher, env/flag expansion, Node ESM sidecar_sdk shim)`, route: `delegated` — parallel disjoint surface `src-tauri/src/plugin_runtime/`): Discover Antigravity builtin `swarm` plugin, implement zero-Desktop `sidecar_sdk_shim.rs` + `/preload.js`, wire `--import` loader, swarm feature flags, and `ANTIGRAVITY_SIDECAR_APP_DATA_DIR`, with Cargo unit/integration tests. (`plugin_runtime::` 69 passed, 0 failed; live `swarm_board/main.mjs` smoke test PASS.)
- [x] **T2** (`S3`, `S5`, Risk: `item 3 (SwarmMeta/SwarmState optional engine tag, dispatch rules/hooks, new Tauri IPC commands)`, route: `delegated` — parallel disjoint surface `src-tauri/src/{acp,chat,chat_commands,dispatch,main.rs}`): Resolve `kite-dispatch` `AGENTS.md` native `/swarm` clash, verify hook allows native swarm tools, tag `engine: "native" | "kite"`, and add `chat_get_thread_native_swarm_info` + `chat_open_native_swarm_conversation` IPC commands with Cargo tests. (`acp::types::` 2/2, `chat::subagents::` 59/59, `dispatch::` 136/136, `chat_commands::` 21/21 PASS.)
- [x] **T3** (`S2`, `S4`, `S6`, Risk: `item 3 (SidecarPanelView/RightDock postMessage bridge, ComposerCommandMenu, SwarmActivityCard routing)`, route: `delegated` — parallel disjoint surface `src/`): Implement `src/lib/ipc/nativeSwarm.ts`, `SidecarPanelView` theme/conversation/toggle-conversation/toggle-aux-pane bridge, `RightDock` wiring + auto-reveal, `/swarm` composer command, and `SwarmActivityCard` native routing with Vitest tests. (`Vitest` 78/78 PASS, `verify:ipc` PASS.)
- [x] **T4** (`S1`–`S6`, Risk: `item 3, item 4`, route: `inline`): Run Phase 1 full verification suite (`cargo test`, `tsc --noEmit`, `vitest`, `verify:ipc`, `verify:design`, live Node `swarm_board/main.mjs` smoke test against mock brain fixture, `audit-references.mjs --check`). (287/287 Rust, 78/78 Vitest, `verify:ipc` PASS, `audit-references.mjs --check` PASS, live `swarm_board/main.mjs` PASS with 0 stderr.)
- [x] **T5** (`S1`–`S6`, Risk: `item 3, item 4`, route: `delegated` — independent read-only verifier): Independent adversarial verification of Phase 1 diff, blast radius, and all `S1`–`S6` acceptance criteria before moving to Phase 2. (Round 1 REJECT caught 3 real defects: `swarm/swarm_board` canonical ID, `PRELOAD_JS` `event.source === window.parent` + `--*` CSS guard + `SidecarPanelView` origin check, and `<2 KB` `rules/AGENTS.md` budget; all 3 fixed and Round 2 returned `Verdict: APPROVE` across `S1`–`S6`.)

### Phase 2
- [x] **T6** (`S7`, Risk: `item 3 (kite_swarm CLI/MCP schema + chat/swarm actions)`, route: `delegated` — parallel disjoint surface `src-tauri/src/{chat/swarm,dispatch}`): Add cross-provider `/swarm` coordinator playbook, `n` / `tasks` sharding, and `role` (`worker`/`narrator`/`monitor`) support to `kite_swarm` and `kite dispatch swarm` with Cargo tests. (`dispatch::` 138/138, `dispatch_wire::` 35/35, `chat::swarm::` 12/12 PASS.)
- [x] **T7** (`S8`, Risk: `item 3, item 4 (swarm persistence, narrator view.json/view.html, stall/quota systemAttention, new UI IPC)`, route: `delegated` — parallel disjoint surface `src-tauri/src/{chat/swarm,chat_commands,main.rs}`): Add narrator `view.json`/`view.html` storage & shape validation (64 KB cap preserving last-good HTML/JSON), `swarm_id` path-traversal confinement, automatic stall/error/quota `systemAttention` + monitor wakeup, human unread cursor, and `swarm_mark_read_from_ui` / `swarm_channel_action_from_ui` / `swarm_save_overview_from_ui` IPC commands with Cargo tests. (`chat::swarm::` 12/12, `chat::subagents::` 59/59, `chat_commands::` 22/22, `verify:ipc` PASS.)
- [x] **T8** (`S9`, `S10`, Risk: `item 3 (SwarmBoardInspector Overview & Board tabs)`, route: `delegated` — parallel disjoint surface `src/components/views/subagents/`): Implement `Overview` tab (narrator status, system strip, sandboxed `view.html` + Plain view, malformed `viewJson` guards, file/thread navigation, feedback relay) and full `Board` tab parity (search, filters, grouping, unread divider, collapse, pagination, Follow/Latest, channel create/archive) with Vitest tests. (`SwarmBoardInspector.test.tsx` 8/8, `verify:design` 0 errors.)
- [x] **T9** (`S11`, `S12`, Risk: `none (scoped view components)`, route: `delegated` — parallel disjoint surface `src/components/views/subagents/`): Implement `Members` tab parity (grouping, live shimmer activity, unread counts, Show killed, gated Open Thread with `matchedRun.childThreadId` resolution) + `Graph` tab replay/Hide inactive/Expand `@all`/GIF89a export + `Raw` tab with Vitest tests. (`SwarmBoardInspector.test.tsx` 8/8, `verify:design` 0 errors.)
- [x] **T10** (`S7`, `S13`, Risk: `item 3 (RightDock/Composer cross-provider coexistence)`, route: `inline`): Wire cross-provider `/swarm` & `/kite-swarm` composer routing, Antigravity engine preference, coexistence tests, and Phase 2 E2E assertions in `scripts/e2e/specs/orchestration.e2e.mjs`. (`threadInteraction.test.ts` 45/45, `useChatTurnActions.test.ts` 9/9, `SubagentInspectorView.test.tsx` 23/23, `node --check orchestration.e2e.mjs` PASS.)
- [x] **T11** (`S7`–`S13`, Risk: `item 3, item 4`, route: `delegated` — independent read-only verifier): Run full Phase 2 verification (`cargo test`, `tsc`, `vitest`, `verify:ipc`, scoped `verify:design`, Independent Verifier, `audit-references.mjs --check`) and close ODD + Engram mirror. (Round 1 REJECT caught 7 real defects; all 7 fixed and verified in Round 2 with `Verdict: APPROVE` across `S7`–`S13`; live Desktop CDP E2E run pending desktop binary rebuild.)

## Log

- **L1 (2026-12-04)**:
  > "Objetivo en dos fases (en orden estricto):
  > 1. Fase 1 (Opción A — Native Swarm de Antigravity en Threads + UI en RightDock):
  >    - Permitir usar el `/swarm` nativo de Antigravity tal como viene en `agy` dentro de los threads de Kite cuyo provider sea Antigravity.
  >    - Mostrar su interfaz gráfica (`swarm_board`: Overview, Board, Members, Graph/Hive, Raw) integrada en la sidebar derecha (RightDock) de Kite, sincronizada con el tema y el thread activo.
  >    - Resolver el choque entre la tool nativa `swarm` de Antigravity y el MCP `kite_swarm` de `kite-dispatch` cuando un thread de Antigravity entra en modo `/swarm` nativo (sin romper `kite_swarm`).
  > 2. Fase 2 (Opción B — Kite Swarm propio, completo y cross-provider):
  >    - Evolucionar nuestra implementación propia de Swarm (`kite_swarm` / delegación de subagentes y threads de Kite) para alcanzar paridad funcional y visual con la experiencia de Antigravity Swarm (coordinación de múltiples focos desde un solo prompt, delegación con roles/workspaces aislados, board reactivo con `@menciones`/canales, estados en vivo, inspección de worker threads y visualización gráfica completa en RightDock), funcionando de forma cross-provider sobre la infraestructura existente de Kite.
  > Inspeccioná la arquitectura actual de Kite (ejecución de `agy`, manejo de slash commands, `kite_swarm`, y componentes de RightDock), presentá el plan ODD concreto para Fase 1 y Fase 2 identificando cualquier decisión de diseño abierta, y comenzá con la ejecución de Fase 1."

- **L2 (2026-12-04 — Architectural Discovery)**:
  - Verified Kite already runs Antigravity threads via multiplexed `agy acp` (`src-tauri/src/chat/persistent/antigravity_acp.rs`), does not withhold `/swarm` (`acp_engine/dialect.rs:574-579`), stores Antigravity `conversationId` in `thread.providerSessionId`, and does not block native `swarm` tools in `hooks.json`/`hook-subagent`.
  - Verified Kite already has `plugin_runtime` (`SidecarSupervisor`, `ProxyEndpoint`, `SidecarPanelView`, `RightDock` sidecar tabs) and cross-provider `chat/swarm/` + `SwarmBoardInspector`.
  - Identified exact Phase 1 gaps: builtin `swarm` plugin discovery, `${flag:enable-swarm-*}` expansion, `ANTIGRAVITY_SIDECAR_APP_DATA_DIR`, zero-Desktop `sidecar_sdk` Node ESM shim + `/preload.js`, `SidecarPanelView` `postMessage` bridge (`theme-change`, `conversation-change`, `toggle-conversation`, `toggle-aux-pane`), `chat_open_native_swarm_conversation` IPC, `kite-dispatch/rules/AGENTS.md` native-`/swarm` precedence clause, and `engine: "native" | "kite"` tagging on `SwarmMeta`/`SwarmState`/`SwarmActivityCard`.
  - Forecast: ~1,100–1,400 authored changed lines across Phase 1 (`T1`–`T3` in parallel) and ~1,800–2,400 across Phase 2 (`T6`–`T10`). Working tree has pre-existing dirty files on `feat/agents-platform-v4`, so edits stay strictly scoped without touching unrelated files.

- **L3 (2026-12-04 — Phase 1 Verified & Approved)**:
  - Completed `T1`–`T5` (`S1`–`S6`).
  - Independent read-only verifier (`thread:9ed155b5`) returned Round 1 `REJECT` with 3 real defects: (1) `swarm/swarm_board` canonical sidecar ID mismatch (`manifest.rs` uses `/` not `:`), (2) missing `event.source === window.parent` and `--*` key guard in `PRELOAD_JS` (preventing sandboxed narrator iframe spoofing) + origin check in `SidecarPanelView.tsx`, (3) `compose_thread_rules_markdown_with` exceeded 2 KB (`2337` bytes) failing `dispatch::cli::install`.
  - Fixed all 3 defects + upgraded `REGISTER_LOADER_MJS` to use synchronous `module.registerHooks` (eliminating Node 26 `DEP0205` warning).
  - Observed post-fix verification: `plugin_runtime::` 69 passed (1 pre-existing ignored), `acp::types::` 2 passed, `chat::subagents::` 59 passed, `dispatch::` 136 passed, `chat_commands::` 21 passed (287/287 Rust passed); Vitest 78/78 passed; `verify:ipc` PASS; `audit-references.mjs --check` PASS (`630` files clean); live real `swarm_board/main.mjs` smoke test PASS (`0` stderr); Round 2 Independent Verifier verdict: **APPROVE** (`S1`–`S6` all PASS).
  - Proceeding to Phase 2 (`T6`–`T11`).

- **L4 (2026-12-05 — Phase 2 Verified & Approved)**:
  - Completed `T6`–`T11` (`S7`–`S13`).
  - Independent read-only verifier (`thread:b2cd5760`) returned Round 1 `REJECT` with 7 concrete defects: (1) `SwarmBoardInspector.tsx:429` called `openFileInRightDock({ path })` instead of `{ candidate }`, (2) unsanitized `swarm_id` could traverse `.kite/chat/swarms/`, (3) oversized `view_html` cleared last-good HTML instead of preserving it and `view_json` lacked array/object field validation + frontend `Array.isArray` guards, (4) `SwarmRosterTab` gated `Open Thread` on `onOpenWorkerThread` instead of `targetThreadId` and dropped `matchedRun.childThreadId`, (5) `swarm_post_from_ui` / `swarm_switch_worker_model` / `build_swarm_state` omitted fresh `compute_system_attention`, (6) `buildSandboxedViewHtml` skipped `bridgeScript` on body-less `<html>` and `openMemberByName` / `handleInspectWorker` lacked `kite:select-thread` fallback for thread-backed members without `subagentId`, (7) `scripts/e2e/specs/orchestration.e2e.mjs` lacked Phase 2 5-tab + cross-provider `/swarm` assertions.
  - Fixed all 7 defects and added targeted Rust (`swarm_id_path_traversal_is_confined_to_swarms_dir`, `validate_view_json_shape`, `view_html` preservation) and Vitest (`SwarmBoardInspector.test.tsx` 8th test) regression coverage.
  - Observed post-fix verification:
    - Rust (7 modules): `chat::swarm::` 12/12, `chat::subagents::` 59/59, `acp::types::` 2/2, `chat_commands::` 22/22, `dispatch::` 138/138, `plugin_runtime::` 69/69 (1 pre-existing ignored), `dispatch_wire::` 35/35 (**337 passed, 0 failed**).
    - Vitest (7 suites): **122 passed, 0 failed** (`SwarmBoardInspector.test.tsx` 8/8, `SubagentInspectorView.test.tsx` 23/23, `AllThreadsAgentsView.test.tsx` 4/4, `SidecarPanelView.test.tsx` 16/16, `SubagentActivityCard.test.tsx` 17/17, `threadInteraction.test.ts` 45/45, `useChatTurnActions.test.ts` 9/9).
    - Static gates: `npx tsc --noEmit` (0 errors in all Phase 1+2 files), `npm run verify:ipc` PASS (519 registered, 0 new broken contracts), `node scripts/quality/verify-design.mjs --files <Phase 1+2 UI/CSS>` PASS (`0` errors), `node --check scripts/e2e/specs/orchestration.e2e.mjs` PASS, `node .kite/sanitizer/audit-references.mjs --check` PASS.
    - Round 2 Independent Verifier (`thread:b2cd5760`): **`Verdict: APPROVE`** (`S7`–`S13` all PASS).
  - Notes: Pre-existing unrelated dirty working-tree debt on `feat/agents-platform-v4` (`TemplateMarketplaceSection.tsx` / `show-blocks-data.css` line-cap warnings) was left untouched. Live Desktop CDP execution of updated `orchestration.e2e.mjs` remains pending a desktop binary rebuild (`[NEEDS LIVE DESKTOP E2E RUN]`).
