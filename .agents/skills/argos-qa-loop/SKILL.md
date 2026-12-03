---
name: argos-qa-loop
description: Trigger: argos qa loop, test argos, test voice mode, voice pipeline, elevenlabs fallback, canary. Execute the silent iterative QA loop for Argos listening, planning/instructions, ElevenLabs TTS, and Voice Mode visuals.
---

# Argos & Voice Mode Iterative QA Loop

Use this skill to diagnose, reproduce, fix, and visually verify **Argos** and **Voice Mode** without interrupting host Windows audio or touching physical microphones.

## Safety & Isolation Rules

1. **Silent Test Audio Always**: Automated verification MUST run under `KITE_AUDIO_TEST_MODE=virtual`, `KITE_DISABLE_AUDIO_DUCKING=1`, `KITE_VIRTUAL_MIC=1`, and Chromium `--mute-audio` (`scripts/e2e/sandbox.mjs` configures these automatically).
2. **Real Behavior in Production**: Do NOT remove WASAPI per-app ducking or native mic capture from the installed app; Shadow Ducking and Virtual Mic activate only on test env flags or the user toggle (`audioDuckingEnabled: false`).
3. **NeverLeak Secrets**: `harvest-traces.mjs` and `canary.mjs` must never print API keys or tokens in plaintext.

## 5-Step Iterative Loop

1. **Harvest & Measure Baseline**
   - `node scripts/argos-lab/harvest-traces.mjs --days 7` -> summarizes `%APPDATA%\Kite Code\operator-traces\*.jsonl` and `voice-calls\*.json` into `test-results/argos-lab/trace-report.json`.
   - `npm run verify:argos:canary` -> runs silent live smoke checks against configured ElevenLabs voice synthesis and active Argos planner (no speaker output, no OS ducking).

2. **Reproduce in Deterministic Unit Corpus**
   - Run `npx vitest run src/lib/operator/ttsNarrator.test.ts src/lib/operator/operator.test.ts src/lib/operator/argosInstructions.test.ts src/lib/operator/voice/audioDucking.test.ts`.
   - Before fixing any newly observed planner, STT, or ElevenLabs regression, add a failing case to `src/lib/operator/fixtures/failures.json` (status `open` -> `encoded`) and `src/lib/operator/argosInstructions.test.ts` or `ttsNarrator.test.ts`.

3. **Run Full Virtual Audio Pipeline & Capabilities in Real Desktop WebView2**
   - If any file under `src-tauri/` changed, rebuild the debug binary first:
     `cargo build --manifest-path src-tauri/Cargo.toml --no-default-features --bin kite-code`
   - Run CDP specs against local `scripts/e2e/voice-mocks/server.mjs` + WAV fixtures:
     - `node scripts/e2e/run.mjs --spec voice-audio-pipeline`
     - `node scripts/e2e/run.mjs --spec argos-capabilities`

4. **Inspect Visual Matrix PNGs & Verify Design Tokens**
   - Run `node scripts/e2e/run.mjs --spec voice-visual-matrix` and `npm run verify:design`.
   - Open EVERY captured PNG across `1366x840` and `960x680` (Dark & Light) and inspect for overlapping docks/bars, contrast, control sizing (`AGENTS.md` §1–§2), and clipped badges.

5. **Sabotage & Tier-3 Gate Closeout**
   - Verify sabotage detection: `node scripts/e2e/run.mjs --spec voice-audio-pipeline --sabotage=overlay` must fail (`[SABOTAGE CAUGHT]`).
   - Finish with `npx tsc --noEmit`, Cargo unit tests, `npm run verify:ipc`, `npm run verify:design`, and `node .kite/sanitizer/audit-references.mjs --check`.
