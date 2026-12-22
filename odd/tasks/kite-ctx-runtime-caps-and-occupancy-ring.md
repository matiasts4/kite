# Kite-Ctx Runtime Output Caps, Middleware Hooks & Occupancy Ring

- **Slug**: `kite-ctx-runtime-caps-and-occupancy-ring`
- **Status**: `in_progress`
- **Module**: `kite-ctx` (`dom_grab.rs`, `terminal_context.rs`, fingerprint invalidation, tab eviction), `native_agent` (`loop_engine.rs`, `mcp_client.rs`), `plugin_runtime` (`hooks.rs`, `mcp_bridge.rs`), Bottom StatusBar (`ContextRadarMiniMod.tsx`)
- **Scope Tier**: Tier 3 (Runtime Context Engine Contract, Hook Composition & Cross-Surface StatusBar Telemetry)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `Updates universal tool-output truncation contract (16 KB inline + auto-CCR spill marker) across native agent and Plugin Platform v2 MCP tools and composes kite-ctx Pre/PostToolUse hooks with Plugin v2 hooks. Requires updating agent guidance/docs where tool spill markers are described and running npm run verify:agent-contracts.`
- **Risk**: `item 1 (persists redacted DOM/terminal/tool overflow payloads in CCR SQLite store), item 3 (adds shared kite-ctx normalizer APIs, ctx_compress_terminal_context IPC, and ContextUsageBreakdown payload), item 4 (shared workspace fingerprint invalidation and hook middleware ordering across concurrent agent turns), item 6 (StatusBar occupancy ring verification across 1366x840 and 960x680 viewports)`
- **Test runner**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx dom_grab`, `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx terminal_context`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `npx vitest run src/components/mods/widgets/MiniModsV4.test.tsx`, `npm run verify:ipc`, `npm run verify:design`, `npm run verify:agent-contracts`, `node .kite/sanitizer/audit-references.mjs --check`, `npm run verify:gate -- --tier large`.

---

## Non-Goals

- Does NOT rewrite core `kite-ctx` compression algorithms (`lossless`, `crusher`, `ccr_store`, `cmd_filters`, `kv_aligner`, `fold_engine`, `ledger`, `project_memory`) or break the standalone `packages/kite-ctx` distribution.
- Does NOT append new logic to existing oversized files (`ctx_bridge.rs`, `read_cache.rs`, `browser_cache.rs`, `shared_ctx.rs`). All new Rust helpers live in cohesive `<= 400`-line submodules.
- Does NOT implement Plugin Platform v2 manifest tiers, capability consent, or authoring CLI (tracked in ODD-10 `plugin-platform-v2-declarative-sdk-and-dx`).
- Does NOT build the full browser Design Mode picker UI or terminal quick-command UI (tracked in separate workspace ODDs).

---

## Specs

### S1 — Universal `16 KB` + Auto-CCR Tool Output Cap Across Native Agent & Plugin v2 MCP Tools
- **Behavior**:
  1. Define a single shared inline ceiling (`16_384` UTF-8 bytes) backed by `kite-ctx` head+tail truncation and `CcrStore` spill with deterministic `<<ccr:HASH>>` markers.
  2. Enforce this cap on every tool response flowing through `src-tauri/src/native_agent/loop_engine.rs` (`2,622` lines — delegate via a new helper submodule) and Plugin v2 MCP tool calls (`src-tauri/src/native_agent/mcp_client.rs`, `src-tauri/src/plugin_runtime/mcp_bridge.rs`) so oversized payloads never bypass context budgeting.
  3. Record raw vs delivered tokens in `SavingsLedger` without double-counting CCR retrieval calls (`tokens_saved = 0`, `cache_hit = false` on retrieval).
- **Checks**: Targeted Cargo unit tests verifying oversized tool output is capped at `<= 16_384` bytes, contains a retrievable `<<ccr:HASH>>` marker, and leaves outputs `<= 16_384` bytes unmodified.

### S2 — Clean Hook Middleware Composition (`kite-ctx` + Plugin Platform v2)
- **Behavior**:
  1. Compose `kite-ctx` Pre/PostToolUse middleware with Plugin Platform v2 lifecycle hooks (`src-tauri/src/plugin_runtime/hooks.rs`) in a deterministic, fail-safe pipeline:
     - **PreToolUse**: policy/safety gates run first -> Plugin v2 interceptors -> `kite-ctx` guardrails (build-cache/loop guards).
     - **PostToolUse**: Plugin v2 observers/transformers -> `kite-ctx` compression, redaction, and `16 KB` auto-CCR cap (ensuring plugin post-hooks cannot re-inflate tool outputs past the cap).
  2. Timeout, panic, or malformed output from a plugin hook degrades gracefully with explicit diagnostic logging and never drops the safety or cap stage.
- **Checks**: Unit tests proving ordering invariants, plugin post-hook inflation still gets capped at `16 KB`, and a failing plugin hook does not disable `kite-ctx` protections.

### S3 — Structured `ContextUsageBreakdown` & Bottom StatusBar Occupancy Ring
- **Behavior**:
  1. Expose a structured `ContextUsageBreakdown` projection containing per-category token estimates (`messages`, `tools`, `memory`, `files`), `totalUsedTokens`, `windowTokens`, `autoCompactAtTokens`, `sessionSavedTokens`, `savedRatio`, and `foldCount`.
  2. Upgrade `src/components/mods/widgets/ContextRadarMiniMod.tsx` inside the `26px` bottom `<StatusBar />` into a compact occupancy ring + savings pill that opens an upward popover (`placement="top"`) showing the category bar breakdown, auto-compact threshold, and active `kite-ctx` fold/CCR statistics.
  3. Preserve compact responsive geometry with zero clipping or wrapping at `1366x840` and `960x680`.
- **Checks**: `npx vitest run src/components/mods/widgets/MiniModsV4.test.tsx`, `npm run verify:design`, and Desktop CDP verification of upward popover bounds.

### S4 — Standalone `dom_grab.rs` Normalizer & Browser Tab Eviction
- **Behavior**:
  1. Create `src-tauri/crates/kite-ctx/src/dom_grab.rs` (`<= 400` lines) as a pure-Rust DOM grab normalizer:
     - Allowlists 16 key computed CSS properties (`display`, `position`, `width`, `height`, `margin`, `padding`, `gap`, `flex-direction`, `align-items`, `justify-content`, `grid-template-columns`, `font-family`, `font-size`, `font-weight`, `color`, `background-color`), normalizing camelCase keys to kebab-case.
     - Elides noisy `<script>`, `<svg>`, `<style>`, oversized inline `style`/`d` attributes, and base64 blobs.
     - Redacts bearer tokens, JWTs, API keys, password input values, sensitive attributes, and optional email addresses before both inline output and CCR storage.
     - Caps inline `outer_html` at `1_536` bytes with head+tail preservation and optional `CcrStore` spill returning structured `DomGrabSpill` metadata.
  2. Add a thin `evict_tab(tab_id)` cleanup helper so closing a browser tab removes cached snapshots across sessions without modifying `browser_cache.rs` internals unnecessarily.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx dom_grab`.

### S5 — Standalone `terminal_context.rs` Normalizer & IPC Hook
- **Behavior**:
  1. Create `src-tauri/crates/kite-ctx/src/terminal_context.rs` (`<= 350` lines) as a pure-Rust terminal context normalizer:
     - Strips ANSI CSI/OSC/DCS/ISO-2022 escape sequences and BEL bytes cleanly.
     - Collapses `\r`-overwritten progress frames and consecutive spinner/percentage lines down to their final state, plus collapses redundant blank runs.
     - Caps inline output at `6_144` bytes with tail-biased head+tail preservation (`0.35` head ratio) and optional `CcrStore` spill with `<<ccr:HASH>>` marker.
  2. Expose a thin `ctx_compress_terminal_context` Tauri IPC wrapper calling `normalize_terminal_context_default` for right-click `Copy Context` / quick-command handoffs to chat.
- **Checks**: `cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx terminal_context`, `npm run verify:ipc`.

### S6 — Workspace Fingerprint Invalidation on In-App Edits
- **Behavior**:
  1. Export a focused `invalidate_workspace_fingerprint(cwd)` helper in a small `kite-ctx` submodule (without appending to `shared_ctx.rs`, `1,716` lines) that evicts the memoized entry governed by `GIT_FINGERPRINT_MEMO_TTL` (`30s`) and bumps workspace mutation sequence.
  2. Wire in-app editor file saves and diff apply operations to invoke `invalidate_workspace_fingerprint(cwd)` so subsequent tool caches never serve stale pre-edit results.
- **Checks**: Unit test confirming immediate invalidation after save before the 30-second TTL expires.

---

## Tasks

- [x] **T1** (`S4`, Risk: `item 1 (stores redacted DOM overflow in CCR SQLite), item 3 (new kite-ctx::dom_grab public API)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/dom_grab.rs` (`<= 400` lines) and export `pub mod dom_grab;` in `src-tauri/crates/kite-ctx/src/lib.rs` with unit tests.
- [x] **T2** (`S5`, Risk: `item 1 (stores terminal overflow in CCR SQLite), item 3 (new kite-ctx::terminal_context public API)`, route: `subagent:backend`): Implement `src-tauri/crates/kite-ctx/src/terminal_context.rs` (`<= 350` lines) and export `pub mod terminal_context;` in `src-tauri/crates/kite-ctx/src/lib.rs` with unit tests.
- [ ] **T3** (`S6, S4`, Risk: `item 4 (concurrent cache invalidation)`, route: `subagent:backend`): Add `invalidate_workspace_fingerprint(cwd)` and cross-session `evict_tab(tab_id)` helpers in focused submodules and wire them to editor save, diff apply, and browser tab close.
- [ ] **T4** (`S1`, Risk: `item 3 (universal 16 KB tool output cap contract)`, route: `subagent:backend`): Enforce the `16_384`-byte + auto-CCR spill cap across `native_agent` and Plugin v2 MCP tool responses via a cohesive helper module and add regression tests.
  - [x] **T4a** (`S1`, Risk: `item 1 (redacted spill storage), item 3 (kite-ctx::tool_output_cap public API)`, route: `subagent:backend`): Implemented standalone `src-tauri/crates/kite-ctx/src/tool_output_cap.rs` (`DEFAULT_TOOL_OUTPUT_CAP_BYTES = 16_384`, `ToolOutputCapConfig`, `ToolOutputCapResult`, `cap_tool_output`, `cap_tool_output_default`) and exported `pub mod tool_output_cap;` in `src-tauri/crates/kite-ctx/src/lib.rs` (unit tests included; pending coordinator batched `cargo check --bins` + `cargo test -p kite-ctx tool_output_cap`).
  - [ ] **T4b** (`S1`, Risk: `item 3 (native_agent & Plugin v2 MCP cap wiring)`, route: `subagent:backend`): Wire `kite_ctx::tool_output_cap::cap_tool_output` into `native_agent/loop_engine.rs`, `native_agent/mcp_client.rs`, and `plugin_runtime/mcp_bridge.rs`.
- [ ] **T5** (`S2`, Risk: `item 2 (preserves safety/redaction stages under failing plugin hooks), item 4 (hook pipeline ordering)`, route: `subagent:backend`): Compose `kite-ctx` Pre/PostToolUse middleware with `plugin_runtime/hooks.rs` in strict fail-safe order with inflation-cap tests.
- [ ] **T6** (`S3, S5`, Risk: `item 3 (new ContextUsageBreakdown & ctx_compress_terminal_context IPC), item 6 (StatusBar visual matrix)`, route: `subagent:frontend`): Expose `ctx_compress_terminal_context` and `ContextUsageBreakdown`, upgrade `ContextRadarMiniMod.tsx` into the bottom StatusBar occupancy ring + savings pill with upward popover, and run Tier 3 verification (`verify:ipc`, `verify:design`, `verify:agent-contracts`, `verify:gate -- --tier large`).
  - [x] **T6a** (`S3`, Risk: `item 6 (StatusBar visibility toggle & Zone 3 layout)`, route: `subagent:frontend`): Wired `StatusBarContextRing` (rendered when `prefs.showContextRing && contextUsage`) and floating terminal trigger (`statusbar-floating-terminal-btn`, dispatching `kite:toggle-floating-terminal` by default) into `src/components/status-bar/StatusBar.tsx`, added backward-compatible `showContextRing`/`showFloatingTerminal` toggles to `statusBarPrefs.ts` and `StatusBarVisibilityMenu.tsx`, and added Vitest coverage in `StatusBar.test.tsx` (pending coordinator batched `vitest`/`tsc` verification).
  - [ ] **T6b** (`S3, S5`, Risk: `item 3 (IPC & live thread contextUsage wiring), item 6 (Tier 3 CDP gate)`, route: `subagent:frontend`): Expose `ctx_compress_terminal_context`, pass live `contextUsage` into `<StatusBar />`, upgrade `ContextRadarMiniMod.tsx` if needed, and run Tier 3 verification (`verify:ipc`, `verify:design`, `verify:agent-contracts`, `verify:gate -- --tier large`).

---

## Log

- **L1 (2026-12-18 — Initial ODD-9 Spec & Pure-Rust Foundation)**:
  - Authored clean-room ODD-9 (`odd/tasks/kite-ctx-runtime-caps-and-occupancy-ring.md`, `S1–S6`, `T1–T6`).
  - Landed standalone pure-Rust modules `dom_grab.rs` (`T1`) and `terminal_context.rs` (`T2`) reusing existing `kite-ctx` helpers (`elide_svg_and_style_noise`, `redact_sensitive_browser_text`, `strip_ansi`, `truncate_utf8_head_tail`, `CcrStore`).
- **L2 (2026-12-18 — Wave B Backend Integration: `tool_output_cap.rs` & ODD-3 Seeded Agent Cleanup)**:
  - Added `src-tauri/crates/kite-ctx/src/tool_output_cap.rs` (`T4a`) enforcing the universal `16_384`-byte cap + auto-CCR spill + optional pre-spill secret redaction (`ToolOutputCapConfig`, `ToolOutputCapResult`, `cap_tool_output`, `cap_tool_output_default`), and exported `pub mod tool_output_cap;` in `src-tauri/crates/kite-ctx/src/lib.rs`. Deferred `cargo check`/`cargo test` to the coordinator's batched Wave B closeout.
  - Companion `persist.rs` cleanup (Argos-only `seed_agents()`, repointed `SEEDED_HEALTH_CHECK_ROUTINE_ID` to `ARGOS_PRIMARY_AGENT_ID`, added safe non-destructive `purge_untouched_legacy_seeded_agents_in_conn`) completed in parallel.
- **L3 (2026-12-18 — Wave C Frontend Wiring: StatusBar Context Ring & Floating Terminal Trigger)**:
  - Completed `T6a`: added backward-compatible `showContextRing` and `showFloatingTerminal` booleans (default `true`) to `statusBarPrefs.ts` and `StatusBarVisibilityMenu.tsx`, mounted `<StatusBarContextRing />` in Zone 3 (left of Hosts/Resources when `prefs.showContextRing && contextUsage`) and the compact floating terminal button (`statusbar-floating-terminal-btn`, dispatching `kite:toggle-floating-terminal` by default) in `StatusBar.tsx`, and added unit tests in `StatusBar.test.tsx`. Deferred `vitest`/`tsc` to coordinator batched Wave C closeout.
- **L4 (2026-12-19 — Primary Ring Placement Redirected to `ChatComposer`)**:
  - Per user alignment, the primary context occupancy ring and compaction popover moved into `ChatComposer` (reusing `StatusBarContextRing` as the shared primitive without duplicating it in `<StatusBar />` by default). See `odd/tasks/composer-context-ring-and-compaction.md`.
