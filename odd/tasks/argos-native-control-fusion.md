# Argos Native Control Fusion (Internal App Control, Guide Overlay, Warm Local STT & On-Demand Sight)

Objective: Upgrade **Argos** for 100% internal Kite Code control and visual guidance without external OS automation or runtime migrations: modernize Rust Realtime S2S transport (Gemini Live compression/resumption/`NON_BLOCKING`/`SILENT` + OpenAI Realtime `gpt-realtime-2.1-mini` + bounded image injection + `Esc×2` abort), add an Argos-only In-App Semantic DOM/ARIA Resolver (`ui_dom` pack) and `<ArgosStageOverlay />` Guide Mode, add a warm local `whisper-server` daemon with pause-time speculative decode feeding L0 (`< 300 ms`, `$0`), and add strictly on-demand diff-gated visual sight for embedded Browser and stage debugging.
Branch: `feat/linux-port-and-remote-nodes`.
Delivery strategy: `ask-on-risk` (forecast: ~1,400–1,800 authored changed lines across 4 cohesive work units; local implementation authorized by Builder).
Test runner:
- `cargo check --manifest-path src-tauri/Cargo.toml --bins`
- `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 voice_realtime:: voice_audio::`
- `npx tsc --noEmit`
- `npx vitest run src/lib/operator src/components/ArgosStrip.test.tsx src/components/ArgosStageOverlay.test.tsx src/components/views/settings/argos/ArgosAudioSection.test.tsx`
- `npm run verify:ipc`
- `npm run verify:design`
- `node .kite/sanitizer/audit-references.mjs --check`
- `npm run verify:gate -- --tier scoped --spec voice-mode`
Agent Impact: none — all upgrades execute strictly inside the Argos Voice/Operator plane (`src-tauri/src/voice_realtime.rs`, `src-tauri/src/voice_audio/`, `src/lib/operator/`, `src/components/ArgosStageOverlay.tsx`, `src/components/ArgosStrip.tsx`, `src/App.tsx`) behind `isArgosDirectorAuthorized()`; zero changes to `src-tauri/src/dispatch/mcp.rs`, `src-tauri/src/agent_mind/`, autonomy policies, routines, ESTOP, or `.agents/skills/`.
Does not change protected zones (`src/components/TitleBar.tsx` mode switcher).

---

## Specs

- **S1 — Modernized Realtime S2S Transport, Session Continuity & `Esc×2` Emergency Abort**:
  - Verbatim:
    > "A ver. La, lo que quiero apuntar es al control interno de la aplicación, no externo, quiero decir, no quiero sumar. ¿Qué arcos pueda controlar aplicaciones externas por ahora? En... me parece bastante bien las cosas que tú aportaste. Y sí, creo que las, ah, que las abarques."
  - Behavior:
    1. Update `src-tauri/src/voice_realtime.rs` defaults to `DEFAULT_GEMINI_LIVE_MODEL = "models/gemini-4-live"` and `DEFAULT_OPENAI_REALTIME_ENDPOINT = "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"` (and mirror OpenAI default in `src/lib/operator/config/storage.ts`) while keeping full explicit `model`/`endpoint` override compatibility.
    2. Upgrade Gemini Live setup (`build_gemini_live_setup_event_with_options`, preserving the existing 6-arg `build_gemini_live_setup_event` helper) to enable `contextWindowCompression: { slidingWindow: {} }`, `sessionResumption` (with optional `handle`), `behavior: "NON_BLOCKING"` on tool `functionDeclarations`, and optional `mediaResolution: "MEDIA_RESOLUTION_LOW"`.
    3. Extend `parse_gemini_server_message` to parse `sessionResumptionUpdate` (`newHandle`, `resumable`), `goAway` (`timeLeft`), and `usageMetadata` (emitting `voice:realtime-usage`), and store the latest resumption handle on the active `RealtimeHandle` so `voice_realtime_connect` accepts an optional `resumption_handle: Option<String>` for seamless idle reconnection.
    4. Extend `voice_realtime_submit_tool_result` with optional `silent: Option<bool>` (emitting `scheduling: "SILENT"` on Gemini Live and omitting `response.create` on OpenAI/xAI/ElevenLabs when `silent == Some(true)`) and optional `image_jpeg_base64: Option<String>` (attaching inline JPEG parts on Gemini Live tool responses).
    5. Add Tauri command `voice_realtime_send_image(image_jpeg_base64: String, note: Option<String>, mime_type: Option<String>)` registered in `src-tauri/src/main.rs`: emits `realtimeInput.video` for Gemini Live, and `conversation.item.create` (`input_image` + optional `input_text`) with bounded `MAX_REALTIME_IMAGE_ITEMS = 2` eviction (`conversation.item.delete`) for OpenAI/xAI/ElevenLabs.
    6. Wire `RealtimeVoiceBridge` (`sendVisualFrame`, `silent` tool results, `goAway` idle reconnect with saved resumption handle, usage metrics) and add double-`Escape` (`<= 600 ms`) emergency abort in `ArgosStrip.tsx` that immediately clears visual overlays, stops active TTS, and cancels pending Argos voice/tool work without breaking single-`Escape` dialog dismissal.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 voice_realtime::`
    - `npx vitest run src/lib/operator/voice/realtimeBridge.test.ts src/components/ArgosStrip.test.tsx`

- **S2 — In-App Semantic DOM/ARIA Resolver (`ui_dom` Pack) & Guide Mode Visual Overlay**:
  - Verbatim:
    > "apuntar es al control interno de la aplicación, no externo"
    > "me parece bastante bien las cosas que tú aportaste. Y sí, creo que las, ah, que las abarques."
  - Behavior:
    1. Implement `src/lib/operator/dom/semanticResolver.ts` to inspect visible interactive elements inside Kite's live React DOM (`button`, `a[href]`, `input`, `textarea`, `select`, ARIA interactive roles, `[data-testid]`), generating a deterministic reading-order numbered table `#1..#N` (`<= 60` elements).
    2. **Privacy & Safety Invariant**: Strictly exclude `<input type="password">`, `autocomplete*="password"`, `[data-sensitive]`, `[data-argos-overlay]`, `[data-argos-ignore]`, hidden/offscreen/zero-rect elements; never read or write sensitive input values; flag destructive control labels (`delete`, `eliminar`, `borrar`, `remove`, `reset`, `revoke`, `kill`, `logout`, `cerrar sesión`) so `interact` requires explicit `confirmed: true`.
    3. Support fuzzy + role + ordinal Spanish/English matching (`"botón guardar"`, `"segundo tab"`, `"toggle de ducking"`, `"#4"`) and verified execution (`click`, `toggle`, `focus`, `fill` with React-compatible native value setter + `input`/`change` events), re-verifying element connectivity, visibility, role, and non-sensitivity immediately before acting.
    4. Implement reactive `src/lib/operator/context/stageOverlayStore.ts` + `<ArgosStageOverlay />` (`src/components/ArgosStageOverlay.tsx` & `argosStageOverlay.css`, mounted in `src/App.tsx`) using Kite semantic visual tokens (`--control-radius`, `--card-radius`, `--accent`, `--menu-plate`, `--pane`, zero arbitrary pixel radii): renders `highlight`, `arrow`, and `label` visual guides (`pointer-events: none`, auto-TTL dismissal, `Esc×2` instant clear) plus an optional anchored confirmation pill for destructive UI actions.
    5. Register the 8th progressive capability pack `ui_dom` (`src/lib/operator/capabilities/packs/uiDomPack.ts`: `inspect_elements`, `interact`, `guide`, `clear_guide`) in `src/lib/operator/capabilities/registry.ts` strictly behind `directorOnly: true` (`isArgosDirectorAuthorized(context)`).
  - Checks:
    - `npx vitest run src/lib/operator/dom/semanticResolver.test.ts src/lib/operator/capabilities/registry.test.ts src/components/ArgosStageOverlay.test.tsx`
    - `npm run verify:design`

- **S3 — Warm Local Whisper HTTP Daemon & Speculative Pause-Time Local STT -> L0**:
  - Verbatim:
    > "me parece bastante bien las cosas que tú aportaste. Y sí, creo que las, ah, que las abarques."
  - Behavior:
    1. Upgrade `src-tauri/src/voice_audio/offline_stt.rs` with a managed `WarmWhisperDaemon` that discovers `whisper-server` (or loopback-only `KITE_WHISPER_SERVER_URL`), spawns it hidden via `crate::hidden_exec::hidden_command(...)` bound strictly to `127.0.0.1` on a free loopback port, reuses the warm process across utterances via multipart HTTP `POST /inference`, falls back transparently to existing `whisper-cli` / `parakeet` CLI when unavailable, and shuts down cleanly via `shutdown_warm_whisper_server()` wired into `src-tauri/src/main.rs` (`ExitRequested` + `Exit`).
    2. Expose `voice_audio_transcribe_local_wav(wav_base64: String, language: Option<String>, preferred_engine: Option<String>, whisper_model_override: Option<String>)` and `voice_audio_local_stt_status(whisper_model_override: Option<String>, parakeet_model_override: Option<String>)` registered in `src-tauri/src/main.rs`.
    3. Implement `src/lib/operator/voice/speculativeLocalStt.ts` (`SpeculativeLocalSttController`) and wire it into `src/lib/operator/voice/zedVoice.ts`: when local STT is enabled (`offlineSttEngine !== 'disabled'`), short utterances (`<= 3000 ms`, max `2` attempts per utterance) trigger an abortable local transcription `120 ms` into the silence pause; resumed speech aborts and discards immediately; on end-of-speech, the pre-decoded transcript resolves with minimal wait and routes directly into `directorUiIntent.ts` L0.
  - Checks:
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 voice_audio::`
    - `npx vitest run src/lib/operator/voice/speculativeLocalStt.test.ts src/lib/operator/voice/zedVoice.test.ts`

- **S4 — Strictly On-Demand, Diff-Gated Visual Sight (Embedded Browser & Stage)**:
  - Verbatim:
    > "apuntar es al control interno de la aplicación, no externo"
    > "me parece bastante bien las cosas que tú aportaste. Y sí, creo que las, ah, que las abarques."
  - Behavior:
    1. Add `visualSightMode: 'off' | 'on_demand' | 'active'` (default `'on_demand'`, never continuous 1 fps streaming while idle) in `voiceSessionStore.ts`.
    2. Implement `src/lib/operator/voice/visualSight.ts`:
       - `isVisualSightCue(utterance)`: detects explicit Spanish/English visual/deictic queries (*"por qué se ve..."*, *"mira esto"*, *"qué error muestra el browser"*, *"se corta"*, *"se superpone"*, *"what's on screen"*) while rejecting non-visual commands.
       - `FrameDiffGate`: hashes frame payloads to skip identical frames and enforces activity-paced intervals (`>= 1000 ms` active, `>= 3000 ms` idle).
       - `captureInternalVisualSight(stage)`: prioritizes Kite's embedded `RightDock` Browser CDP JPEG capture (via `browser_cdp` when Browser is active/visible, adding a lightweight Tauri command `browser_capture_visual_sight` if needed or reusing existing screenshot capture) and pairs with structured DOM snapshot + interactive element digest (`< 250` tokens), strictly excluding password/sensitive fields.
    3. Add `stage.capture_visual_sight` operation to `stagePack.ts` (`directorOnly: true`) and wire on-demand visual frame delivery into `RealtimeVoiceBridge.sendVisualFrame()` so Realtime sessions receive fresh visual context ONLY when asked or explicitly toggled.
  - Checks:
    - `npx vitest run src/lib/operator/voice/visualSight.test.ts src/lib/operator/capabilities/registry.test.ts src/lib/operator/voice/realtimeBridge.test.ts`
    - `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`

---

## Tasks

- [x] **T0** (`S1`–`S4`, Risk: `none`, route: `inline`): Create `odd/tasks/argos-native-control-fusion.md` specification before source edits.
- [x] **T1** (`S1`, Risk: `item 3 (voice_realtime IPC & WS setup contracts), item 4 (WS lifecycle & resumption state)`, route: `inline`): Upgraded `src-tauri/src/voice_realtime.rs` (`gemini-4-live`, `gpt-realtime-2.1-mini`, `contextWindowCompression`, `sessionResumption`, `NON_BLOCKING`, `SILENT`, `voice_realtime_send_image` with 2-image eviction), registered in `main.rs`, updated `remote/voice.rs` + `remote/tests.rs` + `storage.ts` + `realtimeBridge.ts`, and wired `Esc×2` emergency abort in `ArgosStrip.tsx`.
- [x] **T2** (`S2`, Risk: `item 2 (Argos-only boundary & sensitive DOM exclusion), item 3 (App.tsx root overlay & capability registry)`, route: `inline`): Implemented `semanticResolver.ts`, `stageOverlayStore.ts`, `ArgosStageOverlay.tsx` + `argosStageOverlay.css`, `uiDomPack.ts` registered in `registry.ts`/`types.ts`/`contract.ts`, mounted `<ArgosStageOverlay />` in `App.tsx`, with unit & component tests.
- [x] **T3** (`S3`, Risk: `item 3 (new local STT IPC commands), item 4 (managed whisper-server lifecycle & speculative abort race)`, route: `inline`): Implemented `WarmWhisperDaemon` + `shutdown_warm_whisper_server()` in `offline_stt.rs`, added `voice_audio_local_stt_status` and `voice_audio_transcribe_local_wav` in `voice_audio/mod.rs` + `main.rs`, and wired `SpeculativeLocalSttController` into `zedVoice.ts` + `nativeAudioBridge.ts`.
- [x] **T4** (`S4`, Risk: `item 2 (no accidental screen leaks / password redaction), item 3 (stagePack + browser visual capture IPC)`, route: `inline`): Implemented `visualSight.ts` (`isVisualSightCue`, `FrameDiffGate`, `captureInternalVisualSight`), added `visualSightMode` (`'on_demand'` default) in `voiceSessionStore.ts`, added `browser_capture_visual_sight` in `browser_cdp.rs` + `main.rs`, added `stage.capture_visual_sight` in `stagePack.ts`, and wired on-demand visual frame delivery into `ArgosStrip.tsx` + `realtimeBridge.ts`.
- [ ] **T5** (`S1`–`S4`, Risk: `item 3/4/6 (full static + Rust + Vitest + design/IPC/sanitizer + Desktop CDP E2E gate)`, route: `inline`): Static checks, production Vite build, scoped Cargo suites (`43/43` + `2/2` + `23/23`), and full operator Vitest suite (`81/81` files, `794/794` tests) passed; Desktop CDP E2E (`verify:gate` / `voice-mode` spec + Tier 3 Independent Visual Verifier) pending execution.

---

## Log

- **L1 (2026-12-15)**:
  > "A ver. La, lo que quiero apuntar es al control interno de la aplicación, no externo, quiero decir, no quiero sumar. ¿Qué arcos pueda controlar aplicaciones externas por ahora? En... me parece bastante bien las cosas que tú aportaste. Y sí, creo que las, ah, que las abarques."
  - Authored `odd/tasks/argos-native-control-fusion.md` (`S1`–`S4`, `T0`–`T5`), strictly scoped to internal Kite Code control & guidance (zero external OS automation, zero external runtime dependencies). Proceeding with `T1`–`T5`.
- **L2 (2026-12-15 — Implementation of `T1`–`T4` & Observed Verification for `T5`)**:
  - **Implemented (`T1`–`T4`)**:
    - `T1`: Modernized `src-tauri/src/voice_realtime.rs` (`DEFAULT_GEMINI_LIVE_MODEL = "models/gemini-4-live"`, `DEFAULT_OPENAI_REALTIME_ENDPOINT = "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini"`, `contextWindowCompression`, `sessionResumption`, `NON_BLOCKING` function declarations, `MEDIA_RESOLUTION_LOW`, `sessionResumptionUpdate`/`goAway`/`usageMetadata` parsing, `SILENT` tool scheduling + inline JPEG response parts, `voice_realtime_send_image` with `MAX_REALTIME_IMAGE_ITEMS = 2` eviction), registered in `main.rs`, updated `remote/voice.rs` + `remote/tests.rs` + `storage.ts` + `realtimeBridge.ts`, and wired `Esc×2` (`<= 600 ms`) emergency abort in `ArgosStrip.tsx`.
    - `T2`: Implemented `src/lib/operator/dom/semanticResolver.ts` (reading-order `#N` interactive DOM table, strict exclusion of password/sensitive/overlay nodes, Spanish/English role+ordinal fuzzy matching, verified click/toggle/focus/React-compatible fill, code-enforced destructive confirmation gate), `stageOverlayStore.ts` (referentially stable snapshot for `useSyncExternalStore`), `<ArgosStageOverlay />` (`ArgosStageOverlay.tsx` + `argosStageOverlay.css` using Kite semantic tokens, mounted in `App.tsx`), and 8th progressive capability pack `ui_dom` (`uiDomPack.ts` registered in `registry.ts`/`types.ts`/`contract.ts`, strictly `directorOnly: true`, index `< 220` tokens).
    - `T3`: Implemented managed loopback-only `WarmWhisperDaemon` + `shutdown_warm_whisper_server()` (using `crate::hidden_exec::hidden_command`) in `src-tauri/src/voice_audio/offline_stt.rs`, exposed `voice_audio_local_stt_status` and `voice_audio_transcribe_local_wav` in `voice_audio/mod.rs` + `main.rs` (with `ExitRequested`/`Exit` cleanup), and wired `SpeculativeLocalSttController` (`120 ms` pause onset, `<= 3000 ms` clip cap, max `2` attempts, instant abort on resumed speech, fast L0 bypass) into `zedVoice.ts` + `nativeAudioBridge.ts`.
    - `T4`: Implemented `src/lib/operator/voice/visualSight.ts` (`isVisualSightCue`, `FrameDiffGate`, `captureInternalVisualSight`), added `visualSightMode` (`'on_demand'` default) in `voiceSessionStore.ts`, added `browser_capture_visual_sight` in `src-tauri/src/browser_cdp.rs` + `main.rs` (reusing in-process WebView2 CDP SHA-256 deduplicated JPEG capture), added `stage.capture_visual_sight` in `stagePack.ts`, and wired on-demand visual frame delivery into `ArgosStrip.tsx` + `realtimeBridge.ts`.
  - **Observed Verification Evidence**:
    - `npx tsc --noEmit`: **PASS** (`exit 0`, 0 errors).
    - `npx vite build`: **PASS** (`✓ built in 42.09s`, `exit 0`).
    - `npm run verify:ipc`: **PASS** (`Registered: 673 | Rust #[tauri::command]: 674 | 0 new broken IPC`, `exit 0`).
    - `node scripts/quality/verify-design.mjs --files <24 modified/created files>`: **PASS** (`Scanned: 24 file(s) | Errors: 0 | Warnings: 0`, `exit 0`).
    - `node .kite/sanitizer/audit-references.mjs --check`: **PASS** (`[AUDIT CLEAN] Scanned 337 file(s). Zero reference leaks detected.`, `exit 0`).
    - `cargo check --manifest-path src-tauri/Cargo.toml --bins`: **PASS** (`exit 0`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 voice_realtime:: voice_audio::`: **PASS** (`43 passed; 0 failed; 1 ignored`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ws_voice_realtime v2_voice_proactive_resolve_and_realtime_rpcs`: **PASS** (`2 passed; 0 failed`).
    - `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 browser_cdp::`: **PASS** (`23 passed; 0 failed`).
    - `npx vitest run --reporter=basic src/lib/operator src/components/ArgosStrip.test.tsx src/components/ArgosStageOverlay.test.tsx`: **PASS** (`81 passed (81)` test files, `794 passed (794)` tests, `exit 0`).
    - Desktop CDP E2E (`verify:gate` / `voice-mode` spec + Tier 3 Independent Visual Verifier) not yet executed; `T5` kept `[ ]` honestly until E2E/visual verification runs.
