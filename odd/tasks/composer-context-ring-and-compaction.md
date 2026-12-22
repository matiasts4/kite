# Composer Context Occupancy Ring, Hybrid Usage Sync & Compaction

- **Slug**: `composer-context-ring-and-compaction`
- **Status**: `completed`
- **Module**: `src-tauri/src/session_context_stats.rs`, `src-tauri/src/chat/persistent/pi_rpc.rs`, `src/lib/session/projection.ts`, `src/lib/ipc/sessionContext.ts`, `src/components/status-bar/StatusBarContextRing.tsx`, `src/components/views/chat/contextUsageModel.ts`, `src/components/views/chat/composer/ComposerContextRing.tsx`, `src/components/views/chat/sessionCommands.ts`, `src/components/views/chat/threadInteraction.ts`, `src/components/views/chat/ChatComposer.tsx`, `src/components/views/chat/SingleThreadPane.tsx`, `src/lib/i18n/messages/chatComposerTools.ts`
- **Scope Tier**: Tier 3 (New IPC command, provider compaction routing, chat composer UI surface, EN/ES localization)
- **Branch**: `feat/linux-port-and-remote-nodes`
- **Agent Impact**: `none — read-only telemetry display, usage field projection, and user-initiated compaction routing without changing agent MCP tools, prompt compilation, autonomy policies, routines, ESTOP, or bundled skills.`
- **Risk**: `item 3 (adds fetch_session_context_stats Tauri IPC command and optional cachedInputTokens/contextWindowTokens fields on SessionUsage/ChatThread.usage), item 6 (composer footer fit across 1366x840 and 960x680 viewports)`
- **Test runner**: `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 session_context_stats:: pi_rpc::`, `npx vitest run src/components/views/chat/contextUsageModel.test.ts src/components/status-bar/StatusBarContextRing.test.tsx src/components/views/chat/sessionCommands.test.ts`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Non-Goals

- Does NOT duplicate the context ring in the bottom `<StatusBar />` by default (the shared `StatusBarContextRing` component remains reusable and backward-compatible).
- Does NOT build a universal Kite-side LLM summarizer for providers without native compaction (tracked as a possible future slice if requested).
- Does NOT append new logic to oversized backend files (`ctx_bridge.rs`, `context_monitor.rs`); the per-session IPC lives in its own cohesive `src-tauri/src/session_context_stats.rs` submodule.
- Does NOT mix global lifetime `kite-ctx` totals into a single thread's popover.

---

## Specs

### S1 — Composer Placement & Shared Ring Component (Option 2)
- User intent (verbatim, translated for clean-room English spec): display a compact circular context-consumption ring inside the active chat composer footer (near attach/voice/send), opening an upward popover with session context breakdown and a localized `Compact` / `Compactar` action.
- Reuse `StatusBarContextRing` as the single visual primitive across surfaces without duplicating ring implementations.
- Must fit cleanly inside `.kite-composer-footer-right` at both `1366x840` and `960x680` with semantic radius/height tokens (`--control-radius`, `--card-radius`, `28px` compact control row).
- Risk: `item 6 (composer footer width and upward popover viewport clamping)`

### S2 — Hybrid Honest Context Telemetry (Option 1)
- Preserve `cachedInputTokens` and `contextWindowTokens` from provider usage payloads through `SessionUsage`, `ChatThread.usage`, and `normalizeSessionFrame`.
- Use last-turn `inputTokens` (never cumulative `input + output` sums) when provider telemetry is present.
- Fall back to a conservative per-model context-window table and/or local transcript estimation when a provider omits window size or live prompt tokens.
- Explicitly label measurement provenance in the popover: `Exact` / `Exacto` vs `Estimated` / `Estimado` (`~`), plus `windowSource` (`provider` vs `model-fallback`) and `cachedInputTokens` when available.
- Show category bars (`Messages`, `Tools`, `Memory`, `Files`, plus `System / overhead` when exact provider total exceeds visible transcript estimates) while marking local breakdown estimation honestly.
- Risk: `item 3 (optional SessionUsage and ChatThread.usage fields)`

### S3 — Strictly Session-Scoped `kite-ctx` Telemetry IPC
- Expose `fetch_session_context_stats(session_id: String)` in `src-tauri/src/session_context_stats.rs` and register it in `src-tauri/src/main.rs`.
- Return ONLY metrics belonging to the requested `session_id` from `SavingsLedger::snapshot(Some(&clean_id))` (never falling back to latest session or lifetime rows) and `CacheLedgerStore::build_session_report`.
- When no records exist for the session, return `hasSessionData: false` and render an honest empty state in the popover.
- Refresh lazily on thread change, turn completion (`running` true -> false), popover open, and debounced `kite:context-monitor-updated` events.
- Risk: `item 3 (new fetch_session_context_stats Tauri IPC contract)`

### S4 — Expanded Native Provider Compaction + Honest `Fresh context` Fallback (Option 1)
- Support real native compaction across all providers that expose it:
  - `codex`, `claude`, `omp`, `pi` -> `/compact`
  - `hermes` -> `/compress`
  - Any other provider (e.g., `grok`, ACP dialects) when `availableCommands` advertises `/compact` or `/compress`.
- Route `/compact` (and `/compact <instructions>`) inside `PiRpcSession::write_turn` to the native `PiRpcSession::compact` RPC method and emit clean `TransportEvent::Notice` + `TransportEvent::TurnEnded` (or `TurnFailed` on error).
- When a provider does not support native compaction, render the `Compact` button disabled with a clear localized reason tooltip and expose a secondary `Fresh context` / `Contexto fresco` button that arms the existing `freshContext` flag without deleting visible transcript history.
- Risk: `item 3 (PiRpcSession /compact command routing and shared compaction resolver contract)`

### S5 — Full EN/ES Localization
- Move all labels, pills, provenance badges, breakdown rows, `kite-ctx` stats, empty states, disabled tooltips, and CTA buttons (`Compact` / `Compactar`, `Fresh context` / `Contexto fresco`, `Exact` / `Exacto`, `Estimated` / `Estimado`) into `src/lib/i18n/messages/chatComposerTools.ts`.
- Risk: `none`

---

## Tasks

- [x] **T1** (`S3, S4`, Risk: `item 3 (new fetch_session_context_stats IPC & PiRpcSession /compact routing)`): Add `src-tauri/src/session_context_stats.rs` (registered in `src-tauri/src/main.rs`) with session-isolation unit tests, and intercept `/compact` in `src-tauri/src/chat/persistent/pi_rpc.rs` via `src-tauri/src/chat/persistent/pi_rpc_compact.rs` with unit tests.
- [x] **T2** (`S2, S3`, Risk: `item 3 (optional SessionUsage fields & IPC wrapper)`): Extend `SessionUsage`, `ChatThread.usage`, and `projection.ts` for `cachedInputTokens`/`contextWindowTokens`, and add `src/lib/ipc/sessionContext.ts` (using `invokeFlatCommand`).
- [x] **T3** (`S2, S4`, Risk: `item 3 (compaction capability resolver contract)`): Implement pure `src/components/views/chat/contextUsageModel.ts` with unit tests, and expand `sessionCommands.ts` + `threadInteraction.ts` (`resolveCompactionCapability`, `compactSendText(provider, availableCommands)`).
- [x] **T4** (`S1, S4, S5`, Risk: `item 6 (popover clamping & keyboard a11y)`): Localize and extend `StatusBarContextRing.tsx` (`chatComposerTools.ts` EN/ES keys, exact/estimated badge, cached tokens, system overhead row, session `kite-ctx` empty state, disabled compact tooltip + `Fresh context` button) with Vitest tests.
- [x] **T5** (`S1, S2, S3, S4`, Risk: `item 6 (composer footer fit)`): Create `src/components/views/chat/composer/ComposerContextRing.tsx`, mount it inside `ChatComposer.tsx` footer-right with semantic CSS in `status-bar.css`, and wire `threadUsage`, `contextWindowTokens`, `availableCommands`, and `onFreshContext` from `SingleThreadPane.tsx`.
- [x] **T6** (`S1-S5`, Risk: `item 6 (verification gates)`): Run Rust checks/tests, Vitest suite, `tsc --noEmit`, `verify:ipc`, `verify:design`, and sanitizer audit; record exact observed evidence in `## Log`.
- [x] **T7** (`S1, S4, S5`, Risk: `item 6 (popover width and visual hierarchy)`): Redesign the detailed context occupancy popover onto `.kite-floating-card` (`340px`, 16px padding, hero tabular percentage + free headroom, quiet tonal 6px segmented meter with anchored auto-compact tick, aligned 3-column breakdown table, 3-column `kite-ctx` telemetry strip, full-width 32px primary/secondary actions, no redundant close `X`).
- [x] **T8** (`S4`, Risk: `item 3 (compaction prompt delivery & provider capability resolver)`): Bypass instruction envelopes, workspace snapshots, mind deltas, rolling history, and active-subagent notices for standalone `/compact` and `/compress` commands (`turn.rs`, `spawn.rs`), and exclude `antigravity` from compaction capability/command autocomplete after live `agy 1.6.1` probing proved `session/prompt` never intercepts `/compact`.
- [x] **T9** (`S1, S4, S5`, Risk: `item 6 (composer notice strip visual consistency)`): Replace unstyled `.chat-note-row` notices (`New session [Dismiss]`, model switch, compact unsupported) inside `ComposerTopDock.tsx` with a cohesive `.kite-composer-notice` strip matching `ChangedFilesCard` / `.queued-runs`, and make `Fresh context armed` toggle cleanly off when clicked again.

---

## Log

- **L1 (2026-12-19 — Alignment & Decisions Locked)**:
  - User selected Option 2 for placement (`ChatComposer` footer-right, reusing `StatusBarContextRing` without duplicating it in the bottom `StatusBar`).
  - User selected Option 1 for telemetry (hybrid honest: last-turn provider tokens + fallback model context window/local estimate clearly labeled `Exact` vs `Estimated` + strictly session-scoped `kite-ctx` stats).
  - User selected Option 1 for compaction (unlock all real native providers including `codex`, `claude`, `omp`, `hermes`, `pi`, and command-advertising `grok`/ACP; disable `Compact` with explanation + offer `Fresh context` fallback on unsupported providers).
  - Verified prior state before coding: `StatusBarContextRing.tsx` already existed (unwired in `App.tsx:2457`), `UsageReport` in Rust already emitted `cachedInputTokens`/`contextWindowTokens` onto `thread.usage` (`pipeline.rs:2303`), `projection.ts` dropped them, `SavingsLedger::snapshot(Some(id))` and `CacheLedgerStore::build_session_report` already existed in `kite-ctx`, and `PiRpcSession::compact` already existed without a `write_turn` route.
- **L2 (2026-12-19 — Implementation & Verification Complete)**:
  - Landed `session_context_stats.rs` (flat IPC `fetch_session_context_stats`, strictly session-scoped via `SavingsLedger::snapshot(Some(clean_id))` + `CacheLedgerStore::build_session_report`, zero lifetime leakage) and `pi_rpc_compact.rs` (native `/compact` routing for `PiRpcSession::write_turn`, keeping `pi_rpc.rs` and `main.rs` within `max-file-lines` baselines).
  - Preserved `cachedInputTokens` & `contextWindowTokens` in `SessionUsage`, `ChatThread.usage`, and `projection.ts`, added `src/lib/ipc/sessionContext.ts` (`invokeFlatCommand`), `contextUsageModel.ts`, `ComposerContextRing.tsx`, expanded `resolveCompactionCapability` + `compactSendText`, localized `StatusBarContextRing.tsx` in EN/ES via `chatComposerTools.ts`, and fixed dynamic `/compact` / `/compress` pass-through in `ChatComposer.tsx` when `onCompact` is omitted.
  - Observed passing verification:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 session_context_stats:: pi_rpc_compact::` -> `test result: ok. 3 passed; 0 failed` (with `BypassSandbox: true` after sandbox `kernel32.lib` link denial).
    - `npx vitest run src/components/views/chat/contextUsageModel.test.ts src/components/views/chat/sessionCommands.test.ts src/components/status-bar/StatusBarContextRing.test.tsx src/components/views/chat/ChatComposer.test.tsx` -> `4 passed (4)`, `67 passed (67)`.
    - `npx tsc --noEmit` -> exit 0.
    - `npm run verify:ipc` -> `[PASS] Zero new broken IPC contracts detected.` (`742` registered, `644` unique frontend calls).
    - `npm run verify:design` -> `[PASS] Zero blocking design/hygiene violations in target scope.` (`Errors: 0`).
    - `node .kite/sanitizer/audit-references.mjs --check` -> `[AUDIT CLEAN] Scanned 716 file(s). Zero reference leaks detected.`
  - Pending manual/live visual sign-off: `[NEEDS LOCAL VERIFICATION]` Desktop CDP screenshot check of the composer footer ring and upward popover at `1366x840` and `960x680` (full `verify:gate` / E2E was not executed in this turn).
- **L3 (2026-12-19 — Detailed Popover Visual Redesign Requested)**:
  - User feedback (translated): the current detailed context summary view looks unattractive and needs a major visual upgrade.
  - Applied `T7` redesign after user approved the audit & direction: migrated popover shell from `kite-statusbar-mod-popover` to `.kite-floating-card`, replaced traffic-light category bar colors with a calm tonal ramp reserving `--warning`/`--danger` for real occupancy thresholds, added tabular hero `%` + free-token headroom + inline cached count, anchored auto-compact notch and caption, aligned 3-column breakdown grid, replaced cramped sidebar-like footer with a 3-column `kite-ctx` metric strip (or single calm empty line), removed the redundant `X` button, and upgraded actions to crisp full-width `32px` `--control-radius` buttons (showing only the quiet disabled note + `Fresh context` when native compaction is unavailable and a fallback exists).
  - Observed passing verification for `T7`:
    - `npx vitest run src/components/status-bar/StatusBarContextRing.test.tsx` -> `5 passed (5)`
    - `npx vitest run ... StatusBar.test.tsx ChatComposer.test.tsx` -> `14 passed (14)` and `54 passed (54)`
    - `npx tsc --noEmit` -> exit 0
    - `npm run verify:design` -> `[PASS]` (`Errors: 0`; `status-bar.css` at `883` lines, soft warning > 750, under 1,000 hard limit)
  - Visual live CDP screenshot verification (`1366x840` & `960x680` dark/light) remains `[NEEDS LOCAL VERIFICATION]`.
- **L4 (2026-12-19 — `/compact/compact` Forensics & Fix)**:
  - Verified in `Kite Code Dev/kite.sqlite` (`9d5bfd6c-aa4f-44d6-acdd-7d3d3ea21a7b`), `acp-server-20261219_180857-13900.log`, and `b72147c6-50c7-4be1-8732-28526edca6d1` transcript: Kite stored/sent a single `/compact`, wrapped it in `format_instruction_envelope` + `[kite-ctx SessionStart]` on `StartMode::Resumed` (`spawn.rs:1366-1373`), and `agy 1.6.1` logged `items=2` + `hydrate_slash_commands_latency_ms:18`, rewriting it to `...\n\n/compact/compact`.
  - Live `agy acp --stdio` probe (`d970d459-0983-4bd6-9828-ef9dbdd9bfc9`) proved bare `/compact` arrives intact (`<USER_REQUEST>\n/compact\n</USER_REQUEST>`) yet is still forwarded as plain prose to the LLM (`30,564` input tokens burned, zero compaction) despite `agy` advertising `compact` in `availableCommands`.
  - Applied `T8`: extracted `src-tauri/src/chat/runtime/compact_prompt.rs` (`is_bare_compaction_command`, `resolve_turn_prompt_deliveries`) to keep `spawn.rs` and `turn.rs` under their `max-file-lines` baselines, bypassed all prompt wrappers for standalone `/compact`/`/compress` in `turn.rs` and `spawn.rs`, added `UNINTERCEPTED_COMPACT_PROVIDERS` (`antigravity`) in `threadInteraction.ts`, reused `resolveCompactionCapability` inside `ChatComposer.tsx`, and filtered unintercepted `/compact`/`/compress` in `composerCommandModel.ts`.
  - Observed passing verification for `T8`:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 compact_prompt:: pi_rpc_compact:: session_context_stats::` -> `test result: ok. 6 passed; 0 failed`
    - `npx vitest run src/components/views/chat/sessionCommands.test.ts src/components/views/chat/threadInteraction.test.ts src/components/views/chat/ChatComposer.test.tsx src/components/status-bar/StatusBarContextRing.test.tsx` -> `4 passed (4)`, `108 passed (108)`
    - `npx tsc --noEmit` -> exit 0 (after removing unused `normalizeProviderSlashName` import in `ChatComposer.tsx`)
    - `npm run verify:design` -> `[PASS]` (`Errors: 0`)
    - `npm run verify:ipc` -> `[PASS]` (`742` registered, `644` unique calls)
- **L5 (2026-12-19 — `v0.1.147` Live Inspection & `New session` Notice Polish)**:
  - Published `v0.1.147` (`feed/studio/latest.json`, `2026-12-19T22:21:29.273Z`) and inspected user screenshots of the live redesigned popover (`shot-1.png`: clean floating-card layout, clear hero readout & grid) and the armed `New session` notice (`shot-2.png`: unstyled raw text + default grey `Dismiss` button caused by `.chat-note-row` having no composer-strip or button styles).
  - Applied `T9`: added `src/components/views/chat/composer/composer-notice.css`, updated `ComposerTopDock.tsx` to render `.kite-composer-notice` strips with icons, detail line, and `26px` ghost `Dismiss` action; made `Fresh context armed` toggle off on re-click in `ChatComposer.tsx` with active accent tint via `data-armed` in `StatusBarContextRing.tsx`.
  - Observed passing verification for `T9`:
    - `npx vitest run src/components/views/chat/ChatComposer.test.tsx src/components/status-bar/StatusBarContextRing.test.tsx` -> `2 passed (2)`, `59 passed (59)`
    - `npx tsc --noEmit` -> exit 0
    - `npm run verify:design` -> `[PASS]` (`Errors: 0`)
