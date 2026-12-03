import fs from 'node:fs';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { enterActiveThreadComposer } from '../helpers/thread-helpers.mjs';
import { startVoiceMockServer } from '../voice-mocks/server.mjs';
import { generateVoiceFixtures } from '../../argos-lab/wav-fixtures.mjs';

export const meta = {
  id: 'VOICE-PIPELINE-01',
  title:
    'Verify Virtual Mic WAV injection -> Streaming STT -> Planner -> ElevenLabs proxy + 422 flash retry + Shadow Ducking (zero OS ducking)',
};

async function configureSilentMockVoiceRuntime(page, mock) {
  await page.addInitScript(
    ({ elevenBaseUrl }) => {
      window.__KITE_E2E_ELEVENLABS_BASE_URL__ = elevenBaseUrl;
      window.__KITE_TEST_SILENT_AUDIO__ = true;
    },
    { elevenBaseUrl: mock.baseUrl }
  );

  await page.evaluate(
    async ({ v1BaseUrl, elevenBaseUrl }) => {
      window.__KITE_E2E_ELEVENLABS_BASE_URL__ = elevenBaseUrl;
      window.__KITE_TEST_SILENT_AUDIO__ = true;
      delete window.__KITE_LAST_TTS_PROBE__;

      const key = 'kite.operator.providerConfig.v2';
      let current = {};
      try {
        current = JSON.parse(window.localStorage.getItem(key) || '{}') || {};
      } catch {}

      const nextCfg = {
        ...current,
        activeProvider: 'grok',
        grokBaseUrl: v1BaseUrl,
        grokModel: 'grok-4.1-fast-non-reasoning',
        grokApiKey: 'xai-e2e-mock',
        grokTranscriptionBaseUrl: v1BaseUrl,
        grokTranscriptionModel: 'grok-voice-transcribe-2.0',
        grokTranscriptionApiKey: 'xai-e2e-mock',
        voiceTransportMode: 'cascaded',
        ttsEnabled: true,
        ttsEngine: 'elevenlabs',
        elevenlabsApiKey: 'xi-e2e-mock',
        elevenlabsModel: 'eleven_v4_turbo',
        elevenlabsVoiceId: '21m00Tcm4TlvDq8ikWAM',
        audioDuckingEnabled: true,
        updatedAtMs: Date.now() + 1000,
      };
      window.localStorage.setItem(key, JSON.stringify(nextCfg));
      window.dispatchEvent(new CustomEvent('kite:operator-config-updated', { detail: nextCfg }));
      window.dispatchEvent(new CustomEvent('kite:operator-config-changed', { detail: nextCfg }));

      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (typeof invoke === 'function') {
        await invoke('save_provider_credential', {
          request: { provider: 'operator_settings_json', key: JSON.stringify(nextCfg) },
        }).catch(() => {});
        await invoke('save_provider_credential', {
          request: { provider: 'elevenlabs', key: 'xi-e2e-mock' },
        }).catch(() => {});
        await invoke('save_provider_credential', {
          request: { provider: 'grok_transcription', key: 'xai-e2e-mock' },
        }).catch(() => {});
        await invoke('save_provider_credential', {
          request: { provider: 'grok', key: 'xai-e2e-mock' },
        }).catch(() => {});
      }
    },
    { v1BaseUrl: mock.v1BaseUrl, elevenBaseUrl: mock.baseUrl }
  );
}

async function injectWavUntilCaptureActive(page, wavBase64) {
  let lastRes = null;
  for (let i = 0; i < 20; i++) {
    lastRes = await page.evaluate(async (b64) => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      return invoke('voice_audio_inject_wav', {
        wavBase64: b64,
        chunkMs: 40,
        realtimePacing: true,
      });
    }, wavBase64);
    if (lastRes?.ok) return lastRes;
    await page.waitForTimeout(200);
  }
  throw new Error(`Virtual mic WAV injection failed after retries: ${JSON.stringify(lastRes)}`);
}

async function waitForCondition(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;
  const fixtures = generateVoiceFixtures(path.join(artifactsDir, 'wav-fixtures'));
  const mock = await startVoiceMockServer({
    initialTranscript: 'resumí el estado del repositorio actual',
    initialPlannerPlan: {
      reply: 'El repositorio está listo y la síntesis de ElevenLabs funcionó sin interrupciones.',
      actions: [],
    },
  });

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    await configureSilentMockVoiceRuntime(page, mock);

    // Verify Shadow Ducking env guards are active before starting session
    const initialDuck = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (!initialDuck?.dryRun || initialDuck?.isDucked || !initialDuck?.enabled) {
      throw new Error(`Expected silent dryRun Shadow Ducking state, got: ${JSON.stringify(initialDuck)}`);
    }

    await enterActiveThreadComposer(page);

    const startVoiceBtn = page
      .locator('.chat-surface--thread button.chat-voice-mode-control[aria-label="Iniciar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(startVoiceBtn, 'Thread Voice Mode trigger');
    await startVoiceBtn.click();

    await page.locator('[data-testid="voice-mode-footer-bar"]').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(450);

    // Turn 1: Virtual Mic WAV -> Streaming STT -> Grok mock -> ElevenLabs proxy playback
    const wavB64 = fs.readFileSync(fixtures.files.shortCommand.path).toString('base64');
    const injectRes = await injectWavUntilCaptureActive(page, wavB64);
    if (!injectRes.injectedSamples || injectRes.injectedSamples < 16000) {
      throw new Error(`Unexpected injectedSamples count: ${JSON.stringify(injectRes)}`);
    }

    await waitForCondition(
      () =>
        (mock.requests.sttWsConnections > 0 || mock.requests.sttHttp.length > 0) &&
        mock.requests.planner.length >= 1 &&
        mock.requests.elevenlabs.length >= 1,
      20_000,
      'Turn 1 STT + Planner + ElevenLabs mock calls'
    );

    await page.waitForFunction(
      () => Boolean(window.__KITE_LAST_TTS_PROBE__?.engine),
      null,
      { timeout: 15_000 }
    );

    const probe1 = await page.evaluate(() => window.__KITE_LAST_TTS_PROBE__);
    if (!probe1 || probe1.engine !== 'elevenlabs_proxy' || !(probe1.byteLength > 0)) {
      throw new Error(`Expected elevenlabs_proxy probe with audio bytes, got: ${JSON.stringify(probe1)}`);
    }
    const elReq1 = mock.requests.elevenlabs[0];
    if (elReq1.hasLegacyLatencyParam) {
      throw new Error('ElevenLabs request unexpectedly included optimize_streaming_latency');
    }

    await page.locator('[data-testid="voice-teleprompter-dock"]').waitFor({ state: 'visible', timeout: 10_000 });
    const modelBadgeCount = await page.locator('[data-testid="voice-model-badge"]').count();
    const engineBadgeCount = await page.locator('[data-testid="voice-tts-engine-badge"]').count();
    if (modelBadgeCount !== 0 || engineBadgeCount !== 0) {
      throw new Error(
        `Expected voice-model-badge and voice-tts-engine-badge to be hidden, got counts (${modelBadgeCount}, ${engineBadgeCount})`
      );
    }
    await captureArtifactScreenshot(page, artifactsDir, '01-voice-pipeline-turn1');

    // Verify Shadow Ducking recorded hold transitions cleanly under dryRun=true
    const midDuck = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (midDuck.dryRun !== true || !(midDuck.transitionCount > 0)) {
      throw new Error(`Expected Shadow Ducking dryRun=true with transitions > 0, got: ${JSON.stringify(midDuck)}`);
    }

    // Turn 2: Simulate HTTP 422 on eleven_v4_turbo -> automatic retry with eleven_flash_v2_5
    mock.setElevenLabsBehavior('422-then-flash');
    mock.setNextTranscript('decime si anda el respaldo de modelo');
    mock.setNextPlannerPlan({
      reply: 'El reintento hacia Flash v2.5 funcionó sin caer en voz local.',
      actions: [],
    });
    const elCountBeforeTurn2 = mock.requests.elevenlabs.length;
    await page.evaluate(() => {
      delete window.__KITE_LAST_TTS_PROBE__;
    });
    await waitForCondition(
      async () => {
        const pillText = (await page.locator('[data-testid="voice-live-status-pill"]').first().textContent()) || '';
        return /Escuchando/i.test(pillText);
      },
      12_000,
      'Turn 1 post-TTS mic re-arm ("Escuchando") before Turn 2'
    );
    await page.waitForTimeout(250);

    await injectWavUntilCaptureActive(page, wavB64);
    await waitForCondition(
      () => mock.requests.elevenlabs.length >= elCountBeforeTurn2 + 2,
      20_000,
      'Turn 2 ElevenLabs 422 -> flash retry calls'
    );
    await page.waitForFunction(
      () => window.__KITE_LAST_TTS_PROBE__?.model === 'eleven_flash_v2_5',
      null,
      { timeout: 15_000 }
    );

    const probe2 = await page.evaluate(() => window.__KITE_LAST_TTS_PROBE__);
    if (probe2.engine === 'browser' || probe2.model !== 'eleven_flash_v2_5') {
      throw new Error(`Expected eleven_flash_v2_5 retry probe (never browser), got: ${JSON.stringify(probe2)}`);
    }

    const endBtn = page
      .locator('[data-testid="voice-call-controls"] button[aria-label="Finalizar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(endBtn, 'End Voice Call button');
    await endBtn.click();

    await page.locator('[data-testid="voice-mode-footer-bar"]').waitFor({ state: 'hidden', timeout: 10_000 });

    await page.waitForTimeout(250);
    const finalDuck = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (finalDuck.dryRun !== true || finalDuck.isDucked !== false || (finalDuck.activeHolds?.length ?? 0) > 0) {
      throw new Error(`Expected dryRun=true and all holds released on exit, got: ${JSON.stringify(finalDuck)}`);
    }

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors in VOICE-PIPELINE-01:\n${pageErrors.join('\n')}`);
    }
  } finally {
    await mock.close();
  }
}
