# ElevenLabs Realtime Voice Agent (`eleven_realtime_v1_mini` / `v1_max`) & Fast `eleven_flash_v2_5` Default

Objective: Add **ElevenLabs Realtime** (`wss://api.elevenlabs.io/v1/convai/realtime`, supporting `eleven_realtime_v1_mini` and `eleven_realtime_v1_max`) as a 4th full-duplex Talker/Thinker provider in Kite alongside **`eleven_flash_v2_5`** as the low-latency Cascaded TTS default, and benchmark both end-to-end under silent test audio (`KITE_AUDIO_TEST_MODE=virtual`).
Branch: `feat/agents-platform-v4`.
Test runner: `npx tsc --noEmit`, targeted Vitest (`src/lib/operator`, `ArgosAudioSection.test.tsx`, `ArgosLatencySection.test.tsx`, `VoiceTranscriptPane.test.tsx`, `VoiceCallBar.test.tsx`, `VoiceTeleprompterDock.test.tsx`, `ThreadVoiceMode.test.tsx`, `ZedTab.test.tsx`), `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- voice_realtime audio_ducking voice_audio operator_runtime credentials remote::tests`, `npm run verify:ipc`, `npm run verify:design`, `node .kite/sanitizer/audit-references.mjs --check`, `node scripts/quality/verify-gate.mjs --tier large --spec voice-mode,voice-audio-pipeline,argos-capabilities,voice-visual-matrix,elevenlabs-realtime`, `npm run verify:argos:canary -- --realtime`.
Constraints: Protected `src/components/TitleBar.tsx` mode switcher untouched. Strict `AGENTS.md` §1–§3 semantic radii & heights. Never echo, persist, or commit raw API keys (`sk_...`, `ek_...`). Zero OS audio ducking or speaker playback during automated tests/canaries. Strictly scoped edits only.

---

## Specs

- **S1 — Rust Native ElevenLabs Realtime WebSocket Transport (`src-tauri/src/voice_realtime.rs`, `src-tauri/src/remote/rpc.rs`)**:
  - Verbatim:
    > "lo que quiero hacer es utilizar el Event Labs como modelo. Quiero decir, utilizar mi suscripción para eh, utilizar como agente. Algunos de sus modelos que me ofrezcan. ... Entonces, quiero que continuemos y intentar utilizar, quizás, o probar. Lo que serían los agentes que me ofrecen el Level Labs. A ver si es que nos sirven en cuanto a latencia, usabilidad, eh no lo sé."
    > "Okey, sí, quiero continuar con la opción dos que me mencionas, ya que me hace bastante ilusión. Creo que continuamos con eso."
  - Behavior:
    1. Extend `RealtimeProviderKind` with `ElevenLabs` (`"elevenlabs"`, `24000` Hz PCM16 input & output), `DEFAULT_ELEVENLABS_REALTIME_ENDPOINT` (`wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini`), `DEFAULT_ELEVENLABS_REALTIME_MODEL` (`eleven_realtime_v1_mini`), and `DEFAULT_ELEVENLABS_REALTIME_VOICE` (`21m00Tcm4TlvDq8ikWAM`).
    2. Resolve `"elevenlabs"` / `api.elevenlabs.io` / `/convai/realtime`, look up `credentials_vault` `"elevenlabs"`, authenticate WS with `xi-api-key` (or `Authorization: Bearer` when `ek_` ephemeral token), and redact `sk_`/`ek_` tokens in `redact_realtime_error`.
    3. Emit exact ElevenLabs Realtime `session.update` (`session.type = "realtime"`, `output_modalities: ["audio"]`, `audio.input.format = { type: "audio/pcm", rate: 24000 }`, `audio.input.transcription = { language: "es" }`, `audio.input.turn_detection = { type: "semantic_vad", eagerness: "medium", create_response: true, interrupt_response: true }`, `audio.output = { format: { type: "audio/pcm" }, voice }` — omitting `rate` from `audio.output.format`), and handle OpenAI GA events (`conversation.item.added`, `response.output_audio.delta`, `response.output_audio_transcript.delta`, `response.function_call_arguments.done`).
    4. Expose `elevenlabs` in `remote/rpc.rs` `realtimeProviders` & `realtime_ready`, add unit tests in `voice_realtime.rs`, and add `#[ignore] elevenlabs_realtime_live_canary_probe` printing `ARGOS_REALTIME_CANARY_JSON:{...}`.
  - Checks: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- voice_realtime remote::tests` and live silent `elevenlabs_realtime_live_canary_probe`.

- **S2 — Frontend Config, Fast `eleven_flash_v2_5` Default, Bridge Wiring, Settings UI & Voice Badges**:
  - Behavior:
    1. Extend `RealtimeProviderId` (`'xai' | 'gemini_live' | 'openai' | 'elevenlabs'`), add `elevenlabsRealtimeModel?: string` (default `'eleven_realtime_v1_mini'`), add `ELEVENLABS_REALTIME_MODELS` (`eleven_realtime_v1_mini`, `eleven_realtime_v1_max`), switch default Cascaded TTS model to `'eleven_flash_v2_5'` across `storage.ts`, `ttsNarrator.ts`, `modelCatalogs.ts`, and `ArgosPersonaSection.tsx`, and persist/vault-sync `elevenlabsRealtimeModel`.
    2. Wire `provider === 'elevenlabs'` in `ArgosStrip.tsx` (`apiKey`, `voice`, `model`, plus `ev.transcript` fallback in `onTranscript`).
    3. Add `'elevenlabs'` option (`ElevenLabs Realtime (24 kHz)`) + `SelectMenu` `[data-testid="elevenlabs-realtime-model-select"]` + credential status/input `[data-testid="elevenlabs-realtime-api-key-input"]` in `ArgosAudioSection.tsx`; format `'elevenlabs'` as `'Realtime · ElevenLabs'` in `ArgosLatencySection.tsx`, `VoiceTranscriptPane.tsx`, and `voiceCallReceipts.ts`; render `'ElevenLabs Realtime'` in `VoiceCallBar.tsx` when active transport is realtime + elevenlabs.
  - Checks: `npx tsc --noEmit` and all targeted frontend Vitest suites.

- **S3 — Loopback Mock, Reload-Free `ELEVENLABS-REALTIME-01` E2E & Live Benchmark Canary (`--realtime`)**:
  - Behavior:
    1. Enhance `scripts/e2e/voice-mocks/server.mjs` `/v1/convai/realtime` WS handler (exposing `wsElevenLabsRealtimeUrl`, validating `xi-api-key`, `session.type === 'realtime'`, and zero `audio.output.format.rate`, triggering a `peek_work_status` tool call -> `function_call_output` -> 24 kHz PCM16 `response.output_audio.delta` + `response.output_audio_transcript.delta` + `response.done`).
    2. Add reload-free `scripts/e2e/specs/elevenlabs-realtime.e2e.mjs` (`ELEVENLABS-REALTIME-01`) capturing `01-elevenlabs-realtime-live.png` and catching `--sabotage=overlay`.
    3. Update `scripts/argos-lab/canary.mjs` (`findCachedTestBinary()` watching `voice_realtime.rs`, `--realtime` flag running `elevenlabs_realtime_live_canary_probe` alongside `eleven_flash_v2_5` HTTP canary).
  - Checks: `node --check`, `ELEVENLABS-REALTIME-01` pass + `--sabotage=overlay` `[SABOTAGE CAUGHT]`, and `npm run verify:argos:canary -- --realtime` benchmark output.

- **S4 — Tier-3 Verification, Benchmark Comparison & Independent Verifier Closeout**:
  - Checks: Full `npm run build`, isolated `cargo build --target-dir "$env:TEMP\kite-e2e-target"`, `verify:gate --tier large --spec voice-mode,voice-audio-pipeline,argos-capabilities,voice-visual-matrix,elevenlabs-realtime`, visual inspection of `01-elevenlabs-realtime-live.png`, live benchmark table, Independent Verifier `APPROVE`, and Engram + ODD closeout + 1 consolidated `qa-task-handoff` proposal.

---

## Tasks

- [x] **T0** (`S1`–`S4`, Risk: `none`, route: `inline`): Create `odd/tasks/elevenlabs-realtime-voice-agent.md` and Engram mirror `odd/elevenlabs-realtime-voice-agent/tasks` before any source edit, declaring disjoint parallel edit surfaces for `T1`–`T3`.
- [x] **T1** (`S1`, Risk: `item 3, item 4 (realtime WebSocket protocol, auth header selection & RPC capability exposure)`, route: `delegated parallel writer 1 (exclusive: src-tauri/src/voice_realtime.rs, src-tauri/src/remote/rpc.rs)`): Implement `RealtimeProviderKind::ElevenLabs`, OpenAI GA `session.update`, auth/redaction, tests, `#[ignore] elevenlabs_realtime_live_canary_probe`, and `remote/rpc.rs` registration.
- [x] **T2** (`S2`, Risk: `item 3 (operator config defaults/persistence, VoiceSessionStore union & Settings UI)`, route: `delegated parallel writer 2 (exclusive: src/lib/operator/*, src/components/ArgosStrip.tsx, src/components/views/settings/argos/*, src/components/views/voice/VoiceTranscriptPane*, src/components/views/chat/composer/VoiceCallBar*)`): Add `'elevenlabs'` Realtime config, `eleven_flash_v2_5` default Cascaded TTS, `elevenlabsRealtimeModel` UI selector & credential panel, `VoiceCallBar` badge, `ArgosStrip` wiring, and Vitest coverage.
- [x] **T3** (`S3`, Risk: `none`, route: `delegated parallel writer 3 (exclusive: scripts/e2e/voice-mocks/server.mjs, scripts/e2e/specs/elevenlabs-realtime.e2e.mjs, scripts/argos-lab/canary.mjs)`): Implement loopback ElevenLabs Realtime WS mock + tool roundtrip, reload-free `ELEVENLABS-REALTIME-01` E2E spec, and `canary.mjs --realtime` silent benchmark runner.
- [x] **T4** (`S4`, Risk: `item 3, item 4`, route: `inline seam integration + build + verify:gate + independent verifier`): Run `npm run build`, isolated Rust rebuild, `cargo test --no-run`, `--sabotage=overlay`, `verify:gate --tier large` across all 5 voice E2E specs, inspect `01-elevenlabs-realtime-live.png`, run live `verify:argos:canary -- --realtime` latency benchmark, obtain Independent Verifier `APPROVE`, and sync ODD/Engram.

---

## Log

- **L1 (2026-11-29 — Request & Live Protocol Verification)**:
  > "Mira, consideremos unas cuantas cosas para modificar en cuanto al texteo o implementación completa. Y básicamente lo que quiero hacer es utilizar el Event Labs como modelo. Quiero decir, utilizar mi suscripción para eh, utilizar como agente. Algunos de sus modelos que me ofrezcan. Tan si quiero que investigues actualmente cuáles ofrecen, todo un. Como para utilizarlos, para potenciar el agente Argon. Y bueno, eso básicamente. [REDACTED_API_KEY] El empleo está, I think, que está para utilizar de Level Labs, ¿tiene más créditos? Eh. O también, bueno. La puedes reemplazar para las que tengo localmente yo. Igualmente, la versión instalada dejaré tab key. Entonces, quiero que continuemos y intentar utilizar, quizás, o probar. Lo que serían los agentes que me ofrecen el Level Labs. A ver si es que nos sirven en cuanto a latencia, usabilidad, eh no lo sé."
  > "Okey, sí, quiero continuar con la opción dos que me mencionas, ya que me hace bastante ilusión. Creo que continuamos con eso."
  - Audited user's existing local vault + pasted key read-only (`Starter` active, `39,976 / 40,000` credits remaining, same key synced in both `Kite Code` and `Kite Code Dev`, `HTTP 200` on `/v1/convai/agents` and `/v1/convai/realtime/client_secrets`).
  - Live-verified `wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini` with `xi-api-key` (`101 Switching Protocols` in 181ms), OpenAI GA `session.update` (omitting `rate` on `audio.output.format`), native function calling (`peek_work_status` -> `function_call_output` -> `response.done`), and measured `eleven_flash_v2_5` (`327ms`) vs `eleven_v4_turbo` (`343–702ms`).
- **L2 (2026-11-29 — Verification, Live Canary & Independent Verifier Sign-Off)**:
  - Rebuilt `%TEMP%\kite-e2e-target\debug\kite-code.exe` (`custom-protocol`) with the updated frontend `dist/` containing the `ArgosStrip.tsx` Realtime continuous-listening guard.
  - `ELEVENLABS-REALTIME-01` passed (`7814ms`, `1/1`) and `--sabotage=overlay` caught `[SABOTAGE CAUGHT]` (`2227ms`).
  - Tier-3 `verify:gate --tier large` returned `VERDICT: PASS` (`test-results/quality-gate/2026-11-29T20-46-58-534Z/report.json`): `ipc` (595ms), `design` (121ms), `sanitizer` (1145ms), `quality-tests` (245ms), `tsc` (3017ms), `vitest` (61280ms), `cargo:chat::` (4886ms), `cargo:voice_audio` (734ms), `cargo:voice_realtime` (583ms), `cargo:dictation` (589ms), `cargo:audio_ducking` (575ms), `cargo:operator_runtime` (598ms), `cargo:remote::` (1743ms), and `e2e` `5/5` specs (`test-results/e2e/2026-11-29T20-48-14-923Z/`). Standalone `node .kite/sanitizer/audit-references.mjs --check` scanned 594 files with zero reference leaks.
  - Live silent benchmark (`npm run verify:argos:canary -- --realtime`): `eleven_v4_turbo` HTTP `392ms` (`31390` bytes), `antigravity` CLI (`1.5.20`, prewarmed) `13092ms` (`validJsonActions=true`), `xai_stt_ws` `502ms`, and `ElevenLabs Realtime` (`eleven_realtime_v1_mini`): `connect=265ms`, `sessionUpdated=968ms`, `firstAudio=557ms`, `chunks=6` (alongside L1 HTTP baseline `eleven_flash_v2_5` `327ms`).
  - Independent Read-Only Verifier (`research`) returned `VERDICT: APPROVE` across `S1`–`S4`, all 17 E2E PNGs, protected `TitleBar.tsx` switcher, design tokens, and secret scan.
  - Risk: `item 3, item 4 (realtime WebSocket protocol, provider config defaults/persistence, RPC capabilities, and native audio capture session lifecycle)`.
