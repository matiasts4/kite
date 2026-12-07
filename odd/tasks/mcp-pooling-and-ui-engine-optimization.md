# External MCP Pooling, Dev Isolation & UI Engine Runtime Optimization

Objective: Close live multi-agent RAM/CPU regressions observed on v0.1.107 by pooling external stdio MCP servers (`~/.gemini/config/mcp_config.json`, `~/.gemini/settings.json`, plugin configs) through a single `SharedStdioMcpHub` + transparent `kite mcp-proxy` stdio-to-HTTP bridge, deduplicating GUI vs daemon upstreams and ACP `session/new` registrations, isolating Debug builds from global Release configs, fixing ACP/MCP process telemetry, tightening idle Rust thread hydration, eliminating non-compositor infinite CSS regressions with a mechanical `verify:design` lint, pre-blurring `StageBackdrop` wallpapers to cut GPU texture/pass churn, and throttling background thread polling.
Branch: `feat/agents-platform-v4` (follows `odd/tasks/antigravity-acp-scaling-and-ctx-expansion.md` and `odd/tasks/ui-runtime-performance-optimization.md`).
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code dispatch:: plugin_runtime:: system_metrics:: persist:: chat::persistent:: -- --test-threads=1`, `cargo check --manifest-path src-tauri/Cargo.toml --bin kite-code --bin kite`, `npx tsc --noEmit`, `npx vitest run`, `node scripts/quality/quality.test.mjs`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Protected zones: Do NOT modify `src/components/TitleBar.tsx` mode switcher (`mode-toggle--stadium`, `layoutId="titlebar-mode-toggle-indicator"`), and preserve the 4-tier corner radius and 3-tier control height contracts in `AGENTS.md`.

---

## Specs

- **S1 — Default-On Multi-Path External MCP Hub Discovery & Single-Owner Daemon Routing**:
  - Verbatim:
    > "verificar el consumo actual, ¿qué está consumiendo tanto? ¿Me gustaría que verificara esas cosas, a ver si también podemos llegar a mejorar otros puntos?"
    > "Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Behavior:
    - Enable external Antigravity/Gemini stdio MCP pooling by default whenever `RuntimeResourceSettings.mcp_http_hub_enabled` is `true` unless opted out via `KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP=0|false|no|off` in `src-tauri/src/plugin_runtime/mcp_bridge.rs`.
    - Discover external stdio MCP server definitions read-only across all 4 standard Gemini/Antigravity config paths in priority order (deduplicating by server name): `~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/mcp_config.json`, `~/.gemini/antigravity/mcp_config.json`, and `~/.gemini/settings.json`.
    - Expose `active_detached_mcp_http_hub_endpoint()` in `src-tauri/src/dispatch/mcp_http.rs` returning `Some((port, token))` only when the in-process HTTP Hub is not running and a live detached `kite-core --daemon` `mcp-hub.json` endpoint is reachable.
    - Route stdio plugin MCP operations in `src-tauri/src/plugin_runtime/mcp_apps.rs` (`list_server_tools_async`, `read_server_resource_async`, `call_server_tool_async`) through the detached daemon HTTP Hub (`POST http://127.0.0.1:<port>/mcp/pool/<hub_key>`) when available (falling back cleanly to in-process `global_stdio_mcp_hub()` when unavailable or on explicit test hub injection) so `kite-code.exe` GUI never spawns duplicate `engram.exe` / stdio MCP upstreams alongside `kite-code.exe --daemon`.
  - Checks:
    - Unit tests in `plugin_runtime/mcp_bridge.rs`, `dispatch/mcp_http.rs`, and `plugin_runtime/mcp_apps.rs` proving default-on pooling, opt-out via `KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP=0`, 4-path config discovery with priority deduplication, and detached-daemon HTTP routing vs in-process fallback.

- **S2 — Transparent `kite mcp-proxy` Stdio-to-HTTP Bridge, Reversible External Config Wrapping & ACP Deduplication**:
  - Verbatim:
    > "verificar el consumo actual, ¿qué está consumiendo tanto? ... Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Behavior:
    - Add `kite mcp-proxy --name <server> -- <fallback-cmd> [fallback-args...]` (`src-tauri/src/dispatch/mcp_proxy_stdio.rs`, wired into `src-tauri/src/bin/kite.rs`):
      - When `KITE_DAEMON_TIER == "slim"` and `<server>` is not in `KITE_SLIM_ALLOW_MCP`, answer JSON-RPC `initialize` and `tools/list` (`{"tools":[]}`) locally with zero upstream process spawns.
      - When live `mcp-hub.json` is reachable on loopback, forward newline-delimited JSON-RPC stdio messages to `POST http://127.0.0.1:<port>/mcp/pool/<server>` with `Authorization: Bearer <token>`, `Mcp-Session-Id`, and `X-Kite-Workspace-Path` headers.
      - When Kite's HTTP Hub is unavailable or unreachable on startup (e.g. standalone CLI outside Kite), transparently spawn `<fallback-cmd> <fallback-args...>` via `hidden_command` and bridge stdin/stdout/stderr with zero loss of standalone functionality.
    - Set `KITE_DAEMON_TIER=slim` (and `KITE_DAEMON_TIER=full` for `Full`) in `RealAgyAcpSpawner::spawn_with_tier` (`src-tauri/src/chat/persistent/antigravity_acp.rs`).
    - Deduplicate ACP `session/new` / `session/load` `mcpServers` injection in `build_agy_acp_session_mcp_servers` (`antigravity_acp.rs`): skip injecting `/mcp/pool/<name>` entries that are already present in on-disk Antigravity configs/plugins so agents never receive duplicate tool sets (e.g. `engram` + `engram_<hash>`).
    - Add lossless, reversible external stdio proxy wrapping (`sync_external_mcp_proxy_configs_at`) in `src-tauri/src/dispatch/cli/install.rs`: wraps heavy external stdio entries in `~/.gemini/config/mcp_config.json`, `~/.gemini/settings.json`, and enabled non-`kite-dispatch` plugin `mcp_config.json` files to invoke `kite.exe mcp-proxy --name <hub_name> -- <orig_cmd> <orig_args...>` when pooling is enabled, and cleanly unwraps them back to exact original `command`/`args` when pooling is disabled (`KITE_POOL_EXTERNAL_ANTIGRAVITY_MCP=0` or `mcp_http_hub_enabled=false`). Never wraps HTTP servers or `kite` self-commands (`kite mcp tasks`, `kite dispatch`, `kite mcp-proxy`).
  - Checks:
    - Unit tests in `dispatch/mcp_proxy_stdio.rs`, `dispatch/cli/install.rs`, and `chat/persistent/antigravity_acp.rs` verifying HTTP forwarding, `KITE_DAEMON_TIER=slim` zero-spawn behavior, standalone fallback bridge, idempotent wrap/unwrap round-trip, and ACP `mcpServers` deduplication.

- **S3 — Debug vs Release Global Config Isolation, Accurate ACP/MCP Telemetry & Idle Rust Thread Dehydration**:
  - Verbatim:
    > "verificar el consumo actual, ¿qué está consumiendo tanto? ... Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Behavior:
    - Guard production-global `~/.gemini/` config writes in `src-tauri/src/dispatch/cli/install.rs` (`sync_antigravity_mcp_http_hub_config`, `install_dispatch_skill`) under `cfg!(debug_assertions)` unless `KITE_DEV_SYNC_GLOBAL_MCP=1` is explicitly set (while keeping `*_at(home, ...)` functions directly callable for unit tests) so Debug/dev instances (`dev.kite.code.dev`) never overwrite Release HTTP Hub ports/tokens.
    - Upgrade process classification in `src-tauri/src/system_metrics/win_process.rs` and `win_metrics.rs`: detect descendants of ACP agent cores (`agy`, `claude`, `opencode`, `grok`, `gemini`) or `core_daemon` when `matched_terminal.is_none()` and classify their `node`/`python`/`kite`/`cmd` MCP children as `role = "mcp"` (adding to `mcps_bytes`) instead of mislabeling them as PTY terminals.
    - Add idle thread dehydration pass (`dehydrate_excess_idle_threads`, default cap `MAX_IDLE_HYDRATED_THREADS = 4`, preserving `MAX_HYDRATED_THREADS = 8` for active bursts) in `src-tauri/src/persist.rs` and invoke it from the 60s background reaper (`src-tauri/src/chat/persistent/opencode.rs::start_idle_reaper`) so settled multi-MB thread `serde_json::Value` trees do not remain resident in GUI Rust RAM indefinitely.
  - Checks:
    - Unit tests in `dispatch/cli/install.rs`, `system_metrics/tests.rs`, and `persist_tests.rs` verifying dev-build guard + `KITE_DEV_SYNC_GLOBAL_MCP=1` override, ACP child `node.exe` -> `mcp` classification, and idle thread dehydration keeping running threads + newest `4` idle threads hydrated without losing SQLite rows.

- **S4 — Eradicate Non-Compositor Infinite CSS Regressions, Enforce Minimized Pause & Add `verify:design` Guard**:
  - Verbatim:
    > "ahora mismo noto que, está consumiendo bastante lo que sería el UI Engine, está consumiendo casi dos gigabytes, ¿eso es? Alto. Me gustaría saber a qué se debe. ¿Qué cosas podemos hacer con respecto a eso para optimizar?"
    > "Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Behavior:
    - Replace infinite `background-clip: text` + `background-position` animations in `src/components/views/subagents/swarm-members-graph-raw.css` (`swarm-activity-shimmer`) and `src/components/ui/pack-characters.css` (`pack-shimmer`) with compositor-only `opacity` pulsing.
    - Replace infinite `stroke-dashoffset` repaint in `src/components/views/subagents/swarm-board.css` (`swarm-edge-flow`) with compositor-only `opacity` pulsing.
    - Remove `backdrop-filter: blur(...)` from animated Swarm territory surfaces (`src/components/views/subagents/swarm-pack-territory.css`) and replace expensive `filter: drop-shadow(...)` on animated Pack/Constellation elements (`pack-characters.css`, `swarm-constellation.css`) with zero-repaint borders/shadows.
    - Add `html[data-window-state='minimized']` `animation-play-state: paused !important` rules across `src/components/agent-presence/agent-presence.css`, `src/components/ui/pack-characters.css`, `src/components/views/subagents/swarm-board.css`, `swarm-members-graph-raw.css`, `swarm-pack-territory.css`, and `swarm-overview-board.css`.
    - Add mechanical rule `no-noncompositor-infinite-animation` to `scripts/quality/gate.config.json` and `scripts/quality/verify-design.mjs` (plus tests in `scripts/quality/quality.test.mjs`) flagging `@keyframes` that animate `background-position`, `box-shadow`, `stroke-dashoffset`, `filter`, `backdrop-filter`, `width`, or `height` when referenced by `infinite` animations, or `background-clip: text` paired with an `infinite` animation.
  - Checks:
    - `node scripts/quality/quality.test.mjs` and `npm run verify:design` pass with `0` errors across all modified and existing CSS files; affected Swarm/Pack Vitest suites pass.

- **S5 — GPU-Friendly `StageBackdrop` Pre-Blur Caching & Static Layer Isolation**:
  - Verbatim:
    > "está consumiendo bastante lo que sería el UI Engine, está consumiendo casi dos gigabytes ... ¿Qué cosas podemos hacer con respecto a eso para optimizar?"
  - Behavior:
    - In `src/components/theme/StageBackdrop.tsx`, when `customizations.backdrop.blur > 0` and a wallpaper or custom image URL is active, pre-render a downscaled (`<= 960px` wide) Gaussian-blurred static image ONCE via offscreen `<canvas>` (cached in a bounded LRU cache of max 3 `(url, blur)` entries with proper `URL.revokeObjectURL` cleanup) and render it with zero live CSS `filter: blur(...)` on `.stage-backdrop__canvas`.
    - Retain immediate CSS `filter: blur(...)` fallback while loading or in headless/jsdom environments where Canvas 2D image decode is unavailable, preserving all existing `data-testid` attributes and visual contracts.
    - Isolate `.stage-backdrop` (`isolation: isolate; contain: strict;`) and `.stage-backdrop__canvas` (`transform: translateZ(0);`) in `src/components/theme/theme-visuals.css` so foreground indicator animations never trigger full-viewport wallpaper re-blurring in the GPU process.
  - Checks:
    - Vitest tests in `src/components/theme/ThemeVisuals.test.tsx` verifying offscreen pre-blur rasterization removes live `filter: blur(...)` once ready, LRU cache eviction revokes old object URLs, and fallback behavior stays intact when `blur === 0` or decode fails.

- **S6 — Visibility-Aware Background Thread Polling & Minimized Canvas Loop Pause**:
  - Verbatim:
    > "Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Behavior:
    - Update `pollTurnUpdates` (`src/components/views/chat/turnPolling.ts`) and its caller (`src/components/views/chat/hooks/useChatTurnActions.ts` / `useChatSession.ts`) to accept `isThreadVisible?: (threadId: string) => boolean`:
      - Visible focused thread keeps `16ms` polling gap (`waitMs: 350`).
      - Non-visible background running threads use coalesced `350ms` polling gap (`waitMs: 1000`).
      - Hidden/minimized window (`document.hidden` or `data-window-state="minimized"`) uses `1000ms` gap (`waitMs: 1200`).
    - Update `src/components/pack/PackRigCanvas.tsx` to also pause its `requestAnimationFrame` loop when `html[data-window-state='minimized']` is set (watching via `MutationObserver`), resuming cleanly when restored.
  - Checks:
    - Vitest tests in `src/components/views/chat/turnPolling.test.ts` and `src/components/pack/PackRigCanvas.test.tsx` proving `16ms` visible vs `350ms` background vs `1000ms` hidden polling intervals and `0` rAF scheduling when `data-window-state="minimized"`.

- **S7 — Antigravity MCP Cache Pruning, Canonical Multi-Source Deduplication & Real `disabledPluginIds` Enforcement (`acp/accounts.rs`, `plugins.rs`, `plugin_runtime/mcp_bridge.rs`, `chat/persistent/antigravity_acp.rs`, `dispatch/cli/install.rs`, `AgentMcpSection.tsx`)**:
  - Verbatim:
    > "Noté que cada uno de los agentes de los agents tiene conectado, mm, muchísimos, muchísimos MCPs. Muchos repetidos, muchísimos. Revisa, en profundidad, todo eso. Realmente es algo muy grave si es que tenemos esa conexión, tan, grande, de los MCPs."
    > "A ver, tenemos que corregir básicamente todos estos errores ya que es bastante malo. lo que estamos haciendo entonces. Claro, quiero que procedas a corregir absolutamente todo."
  - Behavior:
    - Eliminate global `kite-dispatch` + `kite-dispatch_kite-dispatch` double-registration in Antigravity ACP sessions by writing `{ "mcpServers": {} }` into `~/.gemini/config/plugins/kite-dispatch/mcp_config.json` by default (opt-in via `KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP=1`), while keeping `rules/AGENTS.md`, `hooks.json`, and `skills/` intact and letting ACP `session/new` / `session/load` inject the single session-scoped `kite-dispatch` server with per-thread headers.
    - Add `prune_stale_antigravity_mcp_cache_dirs_at(home)` in `antigravity_acp.rs` to automatically remove orphaned hashed session schema cache directories (`_[0-9a-f]{8}$`, e.g. `kite-dispatch_<8hex>`, `gentle-ai-engram_engram_<8hex>`) and stale `kite-dispatch_kite-dispatch` cache directories under `~/.gemini/antigravity-cli/mcp/` on daemon acquisition and session close without touching valid server directories.
    - Refactor `list_provider_mcp_servers_with_home_and_plugins` (`src-tauri/src/acp/accounts.rs`) to discover Antigravity MCPs from real configured files (`~/.gemini/config/mcp_config.json`, `~/.gemini/antigravity-cli/mcp_config.json`, `~/.gemini/antigravity/mcp_config.json`, `~/.gemini/settings.json`, `~/.gemini/config/plugins/*/mcp_config.json`), enrich `tools`/`toolCount` from `~/.gemini/antigravity-cli/mcp/<name>/`, strictly exclude `_[0-9a-f]{8}$` hashed session ghosts, collapse doubled `<x>_<x>` and bare plugin-suffix duplicates (e.g. `engram` when `gentle-ai-engram_engram` is configured), and canonically deduplicate `plugin_servers` from `mcp_bridge.rs` (skipping self-registered `kite-dispatch` HTTP extension duplicates).
    - Normalize `mcp:<provider>:` prefixes and `<x>_<x>` aliases inside `plugins::is_plugin_disabled` and enforce `KITE_DISABLED_PLUGINS` in `build_agy_acp_session_mcp_servers_excluding` (omitting `kite-dispatch` and disabled `pooled_servers` per agent).
    - Upgrade `AgentMcpSection.tsx` with canonical deduplication across `list_provider_mcp_servers` and `usePluginConnections()`, canonical `isEnabled` toggle matching, and token-compliant control sizing (`AGENTS.md` §1–§2).
  - Checks:
    - Cargo unit tests across `acp::accounts::tests`, `plugins::tests`, `plugin_runtime::mcp_bridge::tests`, `chat::persistent::antigravity_acp::tests`, and `dispatch::cli::install::tests`; Vitest `AgentSettingsTab.test.tsx`; `npx tsc --noEmit`; `npm run verify:ipc`; `npm run verify:design`; `node .kite/sanitizer/audit-references.mjs --check`.

---

## Tasks

- [x] **T1** (`S1`, `S2` core/CLI, Risk: `item 2, item 3, item 4 — default-on external MCP hub discovery, detached daemon routing, stdio-to-HTTP proxy CLI & ACP deduplication`, route: `delegated (bounded-writer Unit 1) + parent seam`, commit: `working-tree`): Implemented multi-path default-on external MCP discovery (`mcp_bridge.rs` + `unwrap_kite_mcp_proxy_command` seam guard in `PluginMcpBridge` and `mcp_apps.rs`), detached daemon HTTP routing (`mcp_http.rs`, `mcp_apps.rs`), `kite mcp-proxy` stdio-to-HTTP bridge with `KITE_DAEMON_TIER=slim` zero-spawn, HTTP forwarding & Windows `.cmd`/`.bat`/PATH shim fallback (`dispatch/mcp_proxy_stdio.rs`, `dispatch/mod.rs`, `bin/kite.rs`), and ACP `KITE_DAEMON_TIER` propagation + `mcpServers` deduplication (`antigravity_acp.rs`).
- [x] **T2** (`S2` install wrapping, `S3`, Risk: `item 1, item 2, item 3 — reversible global MCP proxy wrapping, dev/release config isolation, ACP telemetry & idle thread dehydration`, route: `delegated (bounded-writer Unit 2) + parent seam`, commit: `working-tree`): Implemented reversible external stdio MCP proxy wrapping/unwrapping and `cfg!(debug_assertions)` global-write guard (`dispatch/cli/install.rs`), ACP/daemon MCP process attribution (`system_metrics/{win_process.rs, win_metrics.rs, tests.rs}`), and periodic idle thread dehydration (`persist.rs`, `persist_tests.rs`, `chat/persistent/opencode.rs`).
- [x] **T3** (`S4`, Risk: `item 3 — Swarm/Pack/Presence CSS animations & mechanical verify:design lint rule`, route: `delegated (bounded-writer Unit 3) + parent repo-wide CSS cleanup`, commit: `working-tree`): Eliminated non-compositor infinite CSS animations across Swarm/Pack/Presence (`swarm-members-graph-raw.css`, `pack-characters.css`, `swarm-board.css`, `swarm-pack-territory.css`, `swarm-constellation.css`) plus the 4 pre-existing CSS files flagged repo-wide (`argosFloat.css`, `VoiceTranscriptCard.css`, `VoiceTeleprompterDock.css`, `quotas-telemetry-panel.css`), added `data-window-state='minimized'` pauses, and implemented + tested `no-noncompositor-infinite-animation` in `scripts/quality/{gate.config.json, verify-design.mjs, quality.test.mjs}`.
- [x] **T4** (`S5`, `S6`, Risk: `item 3, item 4 — StageBackdrop offscreen pre-blur cache, visibility-aware turnPolling & PackRigCanvas minimized pause`, route: `delegated (bounded-writer Unit 4)`, commit: `working-tree`): Implemented offscreen downscaled pre-blur caching and static layer isolation in `StageBackdrop.tsx` + `theme-visuals.css` (`ThemeVisuals.test.tsx`), visibility-aware polling cadence in `turnPolling.ts` + `useChatTurnActions.ts` + `useChatSession.ts` (`turnPolling.test.ts`), and `data-window-state='minimized'` pause in `PackRigCanvas.tsx` (`PackRigCanvas.test.tsx`).
- [x] **T5** (`S1`–`S6`, Risk: `item 1, item 2, item 3, item 4 — cross-unit seam hardening, full Rust/TS/quality verification, blast-radius proof & independent readonly verification`, route: `Parent + Independent Verifier`, commit: `working-tree`): Closed `PluginMcpBridge` / `mcp_apps.rs` proxy self-recursion seam, hardened Windows `.cmd`/`.bat`/PATH shim fallback quoting in `mcp_proxy_stdio.rs`, verified Rust suites (`155 passed; 0 failed; 1 ignored` on `kite-code` + `5 passed; 0 failed` on `kite`), Vitest (`7` files, `99/99` passed), `quality.test.mjs` (`23/23`), `tsc --noEmit`, `verify:ipc`, `verify:design` (`0` errors; `0` `no-noncompositor-infinite-animation` across all `1,919` repo files), sanitizer (`0` leaks in ODD files), and Round-2 Independent Read-Only Verifier (`PASS` across `S1`–`S6`).
- [x] **T6** (`S7`, Risk: `item 2, item 3 — Antigravity MCP discovery/dedup, disabledPluginIds enforcement, hashed schema cache pruning, and kite-dispatch plugin MCP deduplication`, route: `delegated (parallel backend + frontend) + disk cleanup`, commit: `working-tree`): Implemented `S7` across `src-tauri/src/plugins.rs`, `src-tauri/src/plugin_runtime/mcp_bridge.rs`, `src-tauri/src/acp/accounts.rs`, `src-tauri/src/chat/persistent/antigravity_acp.rs`, `src-tauri/src/dispatch/cli/install.rs`, `src/components/views/agents/sections/AgentMcpSection.tsx`, and `src/components/views/agents/AgentSettingsTab.test.tsx`; cleaned `91` stale hashed `*_8hex` dirs + `1` `kite-dispatch_kite-dispatch` dir from `~/.gemini/antigravity-cli/mcp/` (`7` clean dirs left) and cleared global `~/.gemini/config/plugins/kite-dispatch/mcp_config.json`; verified Cargo (`56/56`), Vitest (`13/13`), `tsc`, `verify:ipc`, `verify:design`, and sanitizer (`[AUDIT CLEAN]`).

---

## Log

- **L1 (2026-12-06 — Live Audit & Baseline Telemetry on `v0.1.107`):**
  > "Recientemente hicimos uno de D, intentando optimizar bastante lo que sería la ejecución de multiagentes, eh, por la conexión ACP de anti-gravity y bueno. Me gustaría que revisaras eso, me gustaría verificar. ¿Qué tal mejoró? O sea, ¿sí mejoró? Si es que. Eh, verificar el consumo actual, ¿qué está consumiendo tanto? ¿Me gustaría que verificara esas cosas, a ver si también podemos llegar a mejorar otros puntos? Por ejemplo, ahora mismo noto que, está consumiendo bastante lo que sería el UI Engine, está consumiendo casi dos gigabytes, ¿eso es? Alto. Me gustaría saber a qué se debe. ¿Qué cosas podemos hacer con respecto a eso para optimizar? Eh, y demás. El ODD lo hicimos ayer en la noche como tal. Entonces, deberías poder verificarlo."
  - Observed live on Windows (`Kite Code v0.1.107`, PID `14868`, `Win32_Process` + `kite.sqlite` `213.5 MB` / `420` threads / `5` concurrent running threads):
    - Total Release tree: `3,250.7 MB` Priv across `40` processes (`3` `agy.exe` shards = `869 MB` Priv; `codegraph` unpooled stdio across all 3 `agy` shards = `740–1,038 MB` Priv across `14` processes with `PID 28292` at `571–764 MB` Priv + `64%` CPU; `3` `engram.exe` processes = `168 MB` Priv across GUI `14868`, daemon `18308`, and Slim `agy` `24212`; Release WebView2 = `763 MB` steady / `1.18 GB` peak with renderer `27412` at `62%–116%` CPU / `503–620 MB` Priv and GPU `27784` at `21%–47%` CPU / `192–529 MB` peak; Rust Host = `290 MB` Priv).
    - Concurrent Debug instance (`PID 6896` + Vite `28708`): Debug WebView2 `509 MB` steady / `1.10 GB` peak (`102%–119%` renderer CPU + `31%–67%` GPU CPU), and overwrote global `~/.gemini/settings.json` + `~/.gemini/config/plugins/kite-dispatch/mcp_config.json` with port `:60670` (clobbering Release `mcp-hub.json` `:49674`).
    - Active `themeCustomizations`: `backdrop.preset="lunar-eclipse"` (`2752x1536`, `16.1 MB` RGBA), `backdrop.blur=5`, `surface.translucent=true`, `surface.blur=20`.
- **L2 (2026-12-06 — Full Implementation Authorization):**
  > "Sí, claro, quiero que ataques todo, básicamente, la idea sería mejorar bastante todo."
  - Created `odd/tasks/mcp-pooling-and-ui-engine-optimization.md` (`S1`–`S6`, `T1`–`T5`) and Engram mirror `odd/mcp-pooling-and-ui-engine-optimization/tasks`.
- **L3 (2026-12-06 — Parallel Execution, Seam Hardening, Independent Verification & Full Gates PASS):**
  - Executed 4 disjoint parallel workers (`T1`–`T4`), then completed parent blast-radius seam hardening:
    - Added `unwrap_kite_mcp_proxy_command` to `PluginMcpBridge::sync_with_ops` (`mcp_bridge.rs`) and `ensure_stdio_registered_on_global_hub` (`mcp_apps.rs`) + unit test `plugin_bridge_unwraps_kite_mcp_proxy_wrapper_to_prevent_hub_self_recursion` preventing infinite hub self-recursion after `install.rs` wraps plugin `mcp_config.json` files.
    - Hardened `mcp_proxy_stdio.rs::build_fallback_command` on Windows with `resolve_windows_cmd_shim` + `quote_windows_cmd_token` (`cmd /D /S /C "<inner>"`) so standalone `.cmd`/`.bat`/`npx`/`npm`/bare `PATH` shims (e.g. `codegraph` -> `codegraph.cmd`) work transparently when Kite is closed; added `fallback_child_executes_windows_cmd_shim_scripts_cleanly`.
    - Cleaned the 4 pre-existing CSS files flagged by `--all` under `no-noncompositor-infinite-animation` (`argosFloat.css`, `VoiceTranscriptCard.css`, `VoiceTeleprompterDock.css`, `quotas-telemetry-panel.css`) so the entire 1,919-file repo has `0` non-compositor infinite animation violations.
    - Fixed test-only issues surfaced during live suite runs (`install.rs` inactive hook test missing `.env_remove("KITE_THREAD_MODE")`, `mcp_apps.rs` mock result field check, `mcp_proxy_stdio.rs` mock TCP probe EOF loop, `persist_tests.rs` fresh-DB seed initialization order, and `persist.rs` untracked idle thread sort tier).
  - **Observed Verification Results:**
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugin_runtime:: dispatch::cli::install dispatch::mcp_http dispatch::mcp_proxy_stdio system_metrics:: persist::tests chat::persistent::antigravity_acp`: **PASS** (`155 passed; 0 failed; 1 ignored` in `24.38s`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite -- --test-threads=1 mcp_proxy_stdio`: **PASS** (`5 passed; 0 failed` in `0.77s`).
    - `npx vitest run src/components/theme/ThemeVisuals.test.tsx src/components/views/chat/turnPolling.test.ts src/components/views/chat/useChatSession.test.tsx src/components/pack/PackRigCanvas.test.tsx src/components/views/subagents/SwarmBoardInspector.test.tsx src/components/views/subagents/SwarmPackTerritoryMap.test.tsx src/components/views/subagents/SubagentInspectorView.test.tsx`: **PASS** (`7` files, `99/99` tests passed).
    - `node scripts/quality/quality.test.mjs`: **PASS** (`23/23` passed).
    - `npx tsc --noEmit`: **PASS** (exit `0`).
    - `npm run verify:ipc`: **PASS** (`Zero new broken IPC contracts detected`).
    - `npm run verify:design`: **PASS** (`0` errors on working tree; `0` `no-noncompositor-infinite-animation` across all `1,919` workspace files).
    - `node .kite/sanitizer/audit-references.mjs --check`: `0` leaks in all files touched by this ODD (exited `1` solely on pre-existing unrelated `odd/tasks/gallery-quick-preview-and-show-polish.md:111`).
    - Independent read-only verifier (`thread:b2ed50fe-b297-4c41-bef5-4905f881bc3b` Round 2): **Overall Verdict: PASS** across `S1`–`S6`.
  - **Note on Commits & Live Release Verification:** Kept changes cleanly staged/uncommitted in working tree because shared files (`install.rs`, `swarm-*.css`, `scripts/quality/*`) hold concurrent uncommitted edits from sibling active threads on `feat/agents-platform-v4`. Live desktop RAM/CPU delta on the installed Release binary requires building/installing an updated release (`npm run release:fast` / `update`).
  - **Risk:** `Risk: item 1, item 2, item 3, item 4 (idle thread dehydration in persist.rs, reversible external MCP proxy wrapping & dev/release global config guard in install.rs, SharedStdioMcpHub/detached routing & kite mcp-proxy CLI, StageBackdrop pre-blur cache, visibility-aware turnPolling, and new verify:design lint rule)`.
- **L4 (2026-12-06 — Signed Local Release `v0.1.108` Built & Published):**
  > "Eh, sí, quiero que pases a generar la actualización de esta versión. Para luego poder medir y reflejar los cambios."
  - Wired `mcp-proxy` fallback entrypoint into `src-tauri/src/main.rs:329-332`, built release `kite.exe` (`8.22 MB`, `1m 15s`) and synced it to `%LOCALAPPDATA%\Kite Code\kite.exe` and `%APPDATA%\Kite Code\bin\kite.exe` (`kite mcp-proxy` smoke-tested).
  - Ran `node scripts/release.mjs patch --skip-tests` (`7m 29s`, exit `0`): bumped `0.1.107 -> 0.1.108` (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `CHANGELOG.md`, `src/lib/changelogData.ts`), built signed NSIS installer `Kite-Code_0.1.108_x64-setup.exe` (`82.51 MiB` + `.sig`), pruned `8.53 GB` obsolete build artifacts, and verified local updater feed `http://127.0.0.1:9101/studio/latest.json` (`✔ studio: feed OK (0.1.108)`).
- **L5 (2026-12-07 — S7 / T6 Antigravity MCP Deduplication, Cache Pruning & Real `disabledPluginIds` Enforcement Verified):**
  > "Noté que cada uno de los agentes de los agents tiene conectado, mm, muchísimos, muchísimos MCPs. Muchos repetidos, muchísimos. Revisa, en profundidad, todo eso. Realmente es algo muy grave si es que tenemos esa conexión, tan, grande, de los MCPs."
  > "A ver, tenemos que corregir básicamente todos estos errores ya que es bastante malo. lo que estamos haciendo entonces. Claro, quiero que procedas a corregir absolutamente todo."
  - **Root Causes Closed:**
    1. Stopped `install.rs` from registering a duplicate global `kite-dispatch` HTTP MCP server inside `~/.gemini/config/plugins/kite-dispatch/mcp_config.json` by default (`{ "mcpServers": {} }`, opt-in via `KITE_GLOBAL_AGY_DISPATCH_PLUGIN_MCP=1`) while preserving `rules/AGENTS.md`, `hooks.json`, and `skills/`; ACP `session/new` / `session/load` now injects the sole per-thread `kite-dispatch` server.
    2. Added `prune_stale_antigravity_mcp_cache_dirs_at` in `src-tauri/src/chat/persistent/antigravity_acp.rs` (invoked on daemon acquisition and session close) to remove orphaned `_[0-9a-f]{8}$` session schema caches and stale `kite-dispatch_kite-dispatch` directories without touching valid base servers.
    3. Refactored `src-tauri/src/acp/accounts.rs` to discover Antigravity MCPs from real config files (`mcp_config.json`, `settings.json`, enabled plugin configs), enrich `tools`/`toolCount` from non-hashed `~/.gemini/antigravity-cli/mcp/<name>/` directories (retaining built-in servers like `context7`), suppress bare plugin-suffix duplicates (`engram` / `mcp`) when plugin-namespaced entries exist, and canonically deduplicate `plugin_servers`.
    4. Added `canonical_mcp_server_key` + canonical `is_plugin_disabled` in `src-tauri/src/plugins.rs`, skipped self-referential `kite-dispatch` HTTP extension duplicates and enabled canonical disable checks in `src-tauri/src/plugin_runtime/mcp_bridge.rs`, and enforced `KITE_DISABLED_PLUGINS` in `antigravity_acp.rs::build_agy_acp_session_mcp_servers_excluding`.
    5. Upgraded `src/components/views/agents/sections/AgentMcpSection.tsx` with hashed-name filtering, canonical deduplication across provider + plugin connections, canonical toggle matching (`findMatchingDisabledId` / `isMcpServerDisabled`), visible IPC warning logs, and token-compliant control sizing (`AGENTS.md` §1–§2).
  - **Disk Cleanup Executed:**
    - Cleared `C:/Users/PC/.gemini/config/plugins/kite-dispatch/mcp_config.json` to `{ "mcpServers": {} }`.
    - Removed `91` hashed `*_8hex` directories and `1` `kite-dispatch_kite-dispatch` directory (`92` total) from `C:/Users/PC/.gemini/antigravity-cli/mcp/`; `7` clean directories remain (`codegraph`, `context7`, `engram`, `gentle-ai-engram_engram`, `kite-dispatch`, `supabase_mcp`, `vercel-plugin_vercel`).
  - **Observed Verification Results:**
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (exit `0`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 plugins::tests acp::accounts::tests plugin_runtime::mcp_bridge::tests chat::persistent::antigravity_acp::tests dispatch::cli::install::`: **PASS** (`56 passed; 0 failed`).
    - `npx vitest run src/components/views/agents/AgentSettingsTab.test.tsx`: **PASS** (`13 passed; 0 failed`).
    - `npx tsc --noEmit`: **PASS** (exit `0`).
    - `npm run verify:ipc`: **PASS** (`Zero new broken IPC contracts detected`).
    - `npm run verify:design`: **PASS** (`0` blocking errors).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`[AUDIT CLEAN]`).
  - **Risk:** `Risk: item 2, item 3 (Antigravity MCP config discovery & canonical deduplication, per-agent KITE_DISABLED_PLUGINS enforcement in ACP/bridge, automatic pruning of hashed schema cache directories, and default-empty global kite-dispatch plugin mcp_config.json)`.
