# Kite Remote v2 Mobile Parity (Additive Extensions over `kite-remote/v1`)

Objective: Deliver 100% additive, backwards-compatible extensions over `kite-remote/v1` covering bilingual locale sync (`es`/`en`), lightweight `kite-ctx` context summaries without host scans, read-only Roadmap & Project Memory RPCs, fast thread loading / read-state / aggregated `changedFilesSummary` + `thread.summary_updated` push events, and Argos / Voice Mode v2 Realtime & proactive parity.
Status: completed
Module: core-daemon-and-runtime-architecture
Branch: `kite/subagent-59216c27`
Test runner: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code voice_realtime::`, `npx vitest run src/lib/remote src/lib/i18n/i18n.test.ts`, `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

## Specs

- **S1 — Bilingual Locale Synchronization (`es` / `en`)**:
  - Verbatim:
    > "Sincronización bilingüe (`es`/`en`): espejar locale activo de Desktop hacia Rust + exponer `locale` en `system.bootstrap`, nuevo RPC `system.set_locale` y evento `system.locale_changed`."
  - Behavior:
    - Maintain the active app locale (`"es"` | `"en"`) in Rust remote runtime state (`src-tauri/src/remote/mod.rs`), exposed via minimal Tauri command `remote_set_app_locale(locale: String)` (registered in `src-tauri/src/main.rs`) and typed IPC wrapper `setRemoteAppLocale` (`src/lib/ipc/remote.ts`).
    - Mirror Desktop locale changes and boot preseed in `src/lib/i18n/core.ts` (fire-and-forget safe Tauri mirror with no-op outside Tauri and loop prevention when applying a remote-origin locale change).
    - Expose `"locale": "es" | "en"` in `system.bootstrap`, add RPC `system.set_locale` `{ "locale": "es" | "en" }` validating supported locales, emitting Desktop Tauri event `remote:locale-changed` (handled in `src/lib/remote/argosRemoteBridge.ts`) and publishing WebSocket event `system.locale_changed` `{ "locale": "es" | "en", "source": "desktop" | "remote" }`.
  - Checks: Rust `remote::` tests for `system.bootstrap.locale`, `system.set_locale` validation & event publication; Vitest tests for `src/lib/i18n/core.ts` mirror & `src/lib/remote/argosRemoteBridge.ts`.

- **S2 — Lightweight `kite-ctx` Context Summary & Throttled Updates**:
  - Verbatim:
    > "Contexto liviano (`kite-ctx`): nuevo RPC `context.summary` reutilizando `ctx_bridge::project_pulse_in_root` + totales livianos de `SavingsLedger` (**PROHIBIDO** ejecutar `discover_from_host`/`audit_host_prompts`/`analyze_local_transcripts` en el gateway remoto) + evento throttled `context.updated`."
  - Behavior:
    - Add RPC `context.summary` `{ "workspaceId"?: string, "maxTokens"?: number }` in `src-tauri/src/remote/rpc.rs` running in `spawn_blocking` using `crate::context_monitor::shared_context_engine()` + `crate::ctx_bridge::project_pulse_in_root` + lightweight SQLite totals from `engine.ledger().snapshot()` (`totalRequests`, `totalTokensSaved`, `savingsPercent`, `activeCcrCount`, `activeToolCacheCount`, `savedTokens30d`, etc.). Never call `discover_from_host`, `audit_host_prompts`, or `analyze_local_transcripts` anywhere in `src-tauri/src/remote/**`.
    - Add throttled `context.updated` push event publisher in `src-tauri/src/remote/events.rs` (minimum cooldown interval so bursty thread/workspace events coalesce into bounded lightweight updates).
  - Checks: Rust `remote::` unit tests covering `context.summary` payload shape, absence of host-scan invocations, and `context.updated` throttling behavior.

- **S3 — Read-Only Roadmap & Project Memory RPCs**:
  - Verbatim:
    > "Roadmap & Project Memory (read-only): nuevos RPCs `roadmap.snapshot` (`includeOdds` false por defecto), `project_memory.context` (`maxChars` default `2000`, cap `16000`) y `project_memory.search`."
  - Behavior:
    - Add RPC `roadmap.snapshot` `{ "workspaceId"?: string, "cwd"?: string, "includeOdds"?: boolean }`: resolves workspace root safely, invokes `crate::roadmap::scan_project_roadmap_at(&root)` in `spawn_blocking`, and when `includeOdds` is omitted or `false`, strips heavy per-module ODD arrays (`linkedOdds` / `odds`) while keeping all aggregate counts and progress metadata.
    - Add RPC `project_memory.context` `{ "workspaceId"?: string, "cwd"?: string, "projectKey"?: string, "maxChars"?: number }`: enforces `maxChars` default `2000` and hard cap `16000` (`clamp(1, 16_000)`), delegating to `ctx_bridge::project_memory_context_with_engine` in `spawn_blocking`.
    - Add RPC `project_memory.search` `{ "workspaceId"?: string, "cwd"?: string, "projectKey"?: string, "query"?: string, "obsType"?: string, "status"?: string, "includeSuperseded"?: boolean, "limit"?: number }`: read-only search delegating to `ctx_bridge::project_memory_search_with_engine` in `spawn_blocking`.
  - Checks: Rust `remote::` tests verifying `roadmap.snapshot` (`includeOdds: false` default vs `true`), `project_memory.context` default/capped `maxChars`, and `project_memory.search`.

- **S4 — Fast Thread Loading, Read State & Approvals V3 Summaries**:
  - Verbatim:
    > "Conversaciones, carga rápida y Aprobaciones V3:
    > - Nuevo RPC `thread.mark_read` `{ threadId }`.
    > - Extender `thread.load` con `tailItems?: number` + `includeSubagentFiles?: boolean` devolviendo `truncated` y `totalItems` sin romper `v1`.
    > - Incluir `changedFilesSummary` agregado en `summary_of` (`thread.list`) y emitir evento liviano `thread.summary_updated`."
  - Behavior:
    - Add RPC `thread.mark_read` `{ "threadId": string }` delegating to `crate::chat_commands::mark_chat_thread_read`, emitting lightweight `thread.summary_updated`, and returning `{ "ok": true, "threadId": ..., "unread": false, "summary"?: ... }`.
    - Extend `thread.load` additively with optional `tailItems?: number` and `includeSubagentFiles?: boolean`:
      - When `tailItems` is specified (`> 0`), slice projected `items` to the last `tailItems` entries and attach `totalItems` (pre-slice item count) and `truncated: totalItems > tailItems` (and attach `totalItems` + `truncated: false` when not truncated, preserving full `v1` payload when omitted).
      - When `includeSubagentFiles` is `Some(false)`, strip per-file lists inside `subagentRuns[*].changedFilesSummary` while retaining counts (and keep full `changedFilesSummary` when `true` or omitted).
    - Update `crate::chat::threads::summary_of` (`src-tauri/src/chat/threads.rs`, reusing `crate::chat::subagents::summarize_changed_files_from_items_and_runs`) to include aggregated `changedFilesSummary` across thread `items` and `subagentRuns` (returned automatically by `thread.list`).
    - Emit lightweight `thread.summary_updated` push events in `src-tauri/src/remote/events.rs` (and on thread state/read/approval updates) with `{ "threadId": ..., "summary": ... }`.
  - Checks: Rust `remote::` tests for `thread.mark_read`, `thread.load` (`tailItems`, `includeSubagentFiles`, `truncated`, `totalItems`, v1 backwards compat), `thread.list` aggregated `changedFilesSummary`, and `thread.summary_updated` events.

- **S5 — Argos / Voice Mode v2 Parity & Protocol Documentation**:
  - Verbatim:
    > "Paridad Argos / Voice Mode v2:
    > - En `system.bootstrap.voiceCapabilities`: añadir `sttStreaming`, `voiceModeV2`, `proactiveRadar`.
    > - En `voice.realtime.start`: aceptar `tools`, `language`, `turnDetection` y pasarlos a `voice_realtime_connect`.
    > - Nuevos RPCs `voice.realtime.tool_result`, `voice.realtime.send_text`, `voice.proactive.resolve`, reenviar `mode` en `voice.argos.turn` y puentear eventos proactivos como `voice.proactive_event`."
  - Behavior:
    - Extend `system.bootstrap.voiceCapabilities` additively with `"sttStreaming": true`, `"voiceModeV2": true`, `"proactiveRadar": true`.
    - Extend `voice.realtime.start` to accept optional `tools`, `language`, and `turnDetection` (`prefixPaddingMs`, `silenceDurationMs`, etc.) and pass them through to `crate::voice_realtime::voice_realtime_connect` (adding optional `language: Option<String>` parameter to `voice_realtime_connect` defaulting to `"es"` for full backwards compatibility).
    - Add RPCs `voice.realtime.tool_result`, `voice.realtime.send_text`, and `voice.proactive.resolve` in `src-tauri/src/remote/voice.rs` (preserving desktop voice exclusivity guards and never exposing `accept_campaign_slice`).
    - Forward optional `mode` in `voice.argos.turn` (`src-tauri/src/remote/voice.rs` -> `remote:argos-turn-request` -> `src/lib/remote/argosRemoteBridge.ts`).
    - Bridge proactive events as `voice.proactive_event` (`src-tauri/src/remote/mod.rs` listener/command `remote_publish_proactive_event` + `src/lib/remote/argosRemoteBridge.ts` forwarding proactive voice reports and handling `remote:proactive-resolve-request` / `remote:locale-changed`).
    - Update `docs/remote-protocol-v1.md` cleanly documenting every additive RPC, parameter, capability flag, and push event.
  - Checks: Rust `remote::` and `voice_realtime::` tests, Vitest `src/lib/remote/argosRemoteBridge.test.ts`, `verify:ipc`, `verify:design`, and docs check.

## Tasks

- [x] **T1** (`S1`, Risk: `item 3 (Shared Contracts — system.bootstrap.locale, system.set_locale RPC, remote_set_app_locale Tauri command, and i18n mirror)`): Implement Rust mirrored locale state, `system.bootstrap.locale`, `system.set_locale`, `system.locale_changed`, `remote_set_app_locale` Tauri command, `src/lib/ipc/remote.ts` wrapper, and non-blocking `src/lib/i18n/core.ts` mirror + tests.
- [x] **T2** (`S2`, `S3`, Risk: `item 3 (Shared Contracts — new read-only RPCs context.summary, roadmap.snapshot, project_memory.context, project_memory.search)`): Implement lightweight `context.summary` (zero host scans), throttled `context.updated` push event, `roadmap.snapshot` (`includeOdds` false default), `project_memory.context` (`maxChars` default `2000`, cap `16000`), and `project_memory.search` + Rust tests.
- [x] **T3** (`S4`, Risk: `item 3 (Shared Contracts — summary_of changedFilesSummary, thread.load additive tailItems/includeSubagentFiles, thread.mark_read, thread.summary_updated)`): Implement `changedFilesSummary` aggregation in `summary_of`, `thread.mark_read`, additive `thread.load` options (`tailItems`, `includeSubagentFiles`, `truncated`, `totalItems`), and `thread.summary_updated` push events + Rust tests.
- [x] **T4** (`S5`, Risk: `item 3 (Shared Contracts — voice_realtime_connect optional language param, voice.realtime.* & voice.proactive.resolve RPCs, voice.proactive_event bridge)`): Implement `voiceCapabilities` v2 flags, `voice.realtime.start` (`tools`, `language`, `turnDetection`), `voice.realtime.tool_result`, `voice.realtime.send_text`, `voice.proactive.resolve`, `voice.argos.turn` `mode` forwarding, `voice.proactive_event` bridge (`remote/mod.rs` + `argosRemoteBridge.ts`), and `docs/remote-protocol-v1.md` updates + Rust/Vitest tests.
- [x] **T5** (`S1-S5`, Risk: `none`): Register new Tauri commands in `src-tauri/src/main.rs`, run `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code remote::`, Vitest (`src/lib/remote`, `src/lib/i18n/i18n.test.ts`), `npx tsc --noEmit`, `npm run verify:ipc`, `npm run verify:design`, `audit-references.mjs --check`, and independent `sentinel` review.

## Log

- **L1 (2026-12-08)**:
  > "ODD 2 — `odd/tasks/kite-remote-v2-mobile-parity.md` (crear antes de editar código)
  > Implementar extensiones **100% aditivas y retrocompatibles** sobre `kite-remote/v1` en `src-tauri/src/remote/{rpc,events,voice,mod,tests}.rs`, `src/lib/remote/argosRemoteBridge.ts`, `src/lib/i18n/core.ts` (solo mirror de locale) y `docs/remote-protocol-v1.md`:
  > 1. Sincronización bilingüe (`es`/`en`): espejar locale activo de Desktop hacia Rust + exponer `locale` en `system.bootstrap`, nuevo RPC `system.set_locale` y evento `system.locale_changed`.
  > 2. Contexto liviano (`kite-ctx`): nuevo RPC `context.summary` reutilizando `ctx_bridge::project_pulse_in_root` + totales livianos de `SavingsLedger` (**PROHIBIDO** ejecutar `discover_from_host`/`audit_host_prompts`/`analyze_local_transcripts` en el gateway remoto) + evento throttled `context.updated`.
  > 3. Roadmap & Project Memory (read-only): nuevos RPCs `roadmap.snapshot` (`includeOdds` false por defecto), `project_memory.context` (`maxChars` default `2000`, cap `16000`) y `project_memory.search`.
  > 4. Conversaciones, carga rápida y Aprobaciones V3: Nuevo RPC `thread.mark_read` `{ threadId }`. Extender `thread.load` con `tailItems?: number` + `includeSubagentFiles?: boolean` devolviendo `truncated` y `totalItems` sin romper `v1`. Incluir `changedFilesSummary` agregado en `summary_of` (`thread.list`) y emitir evento liviano `thread.summary_updated`.
  > 5. Paridad Argos / Voice Mode v2: En `system.bootstrap.voiceCapabilities`: añadir `sttStreaming`, `voiceModeV2`, `proactiveRadar`. En `voice.realtime.start`: aceptar `tools`, `language`, `turnDetection` y pasarlos a `voice_realtime_connect`. Nuevos RPCs `voice.realtime.tool_result`, `voice.realtime.send_text`, `voice.proactive.resolve`, reenviar `mode` en `voice.argos.turn` y puentear eventos proactivos como `voice.proactive_event`."
- **L2 (2026-12-08 — Verification & Closeout Evidence)**:
  - Rust unit suites (`--bin kite-code`): `remote::` 48/48 passed (including Sentinel defense-in-depth hardening: registered-workspace confinement for `cwd`-only RPCs + upfront `confirmed: true` validation on `approve_campaign_proposal`); `voice_realtime::` 14/14 passed (1 ignored live canary).
  - Vitest (`src/lib/remote`, `src/lib/i18n/i18n.test.ts`): 3 test files, 20 tests passed (all included in 62-file / 655-test green run).
  - Static gates: `npx tsc --noEmit` PASS; `npm run verify:ipc` PASS (0 broken IPC contracts); `npm run verify:design` PASS (0 errors, 0 warnings); `audit-references.mjs --check` PASS (0 reference leaks).
  - Independent read-only Sentinel review (`thread:5763505e-ac2e-4cfb-a564-f8f5e956b3cf`): `VERDICT: APPROVE` (both `[MINOR]` defense-in-depth findings also applied and re-verified).
  - Risk: item 3 (Shared Contracts — 100% additive extensions over `kite-remote/v1`, optional `language` param on `voice_realtime_connect`, `summary_of.changedFilesSummary`, and 3 new Tauri commands; backwards compatibility verified by 48 `remote::` tests, 14 `voice_realtime::` tests, and `verify:ipc`).
