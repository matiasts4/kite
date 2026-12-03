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
  id: 'ELEVENLABS-REALTIME-01',
  title:
    'Verify ElevenLabs Realtime WS connect, session.update validation, Virtual Mic PCM roundtrip, peek_work_status tool call, teleprompter & Shadow Ducking (zero OS ducking)',
};

async function configureSilentElevenLabsRealtimeRuntime(page, mock) {
  await page.addInitScript(() => {
    window.__KITE_TEST_SILENT_AUDIO__ = true;
  });

  // CRITICAL: Do NOT call page.reload() after this evaluate so --sabotage=overlay keeps its blocker intact.
  await page.evaluate(
    async ({ wsElevenLabsRealtimeUrl }) => {
      window.__KITE_TEST_SILENT_AUDIO__ = true;
      delete window.__KITE_LAST_TTS_PROBE__;

      const key = 'kite.operator.providerConfig.v2';
      let current = {};
      try {
        current = JSON.parse(window.localStorage.getItem(key) || '{}') || {};
      } catch (err) {
        console.warn('[ELEVENLABS-REALTIME-01] Failed to parse existing operator config:', err);
      }

      const nextCfg = {
        ...current,
        voiceTransportMode: 'realtime',
        realtimeProvider: 'elevenlabs',
        elevenlabsRealtimeModel: 'eleven_realtime_v1_mini',
        realtimeEndpoint: wsElevenLabsRealtimeUrl,
        elevenlabsApiKey: 'sk_e2e_mock',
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
        }).catch((err) => {
          console.warn('[ELEVENLABS-REALTIME-01] Failed saving operator_settings_json:', err);
        });
        await invoke('save_provider_credential', {
          request: { provider: 'elevenlabs', key: 'sk_e2e_mock' },
        }).catch((err) => {
          console.warn('[ELEVENLABS-REALTIME-01] Failed saving elevenlabs credential:', err);
        });
      }
    },
    { wsElevenLabsRealtimeUrl: mock.wsElevenLabsRealtimeUrl }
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
    initialTranscript: 'decime el estado actual del trabajo en Kite',
    initialPlannerPlan: {
      reply: 'ElevenLabs Realtime ejecutó peek_work_status correctamente.',
      actions: [],
    },
  });

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    await configureSilentElevenLabsRealtimeRuntime(page, mock);

    const initialDuck = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (!initialDuck?.dryRun || initialDuck?.isDucked || !initialDuck?.enabled) {
      throw new Error(
        `Expected silent dryRun Shadow Ducking state, got: ${JSON.stringify(initialDuck)}`
      );
    }

    await enterActiveThreadComposer(page);

    const startVoiceBtn = page
      .locator(
        '.chat-surface--thread button.chat-voice-mode-control[aria-label="Iniciar sesión de voz"]'
      )
      .first();
    await assertVisibleAndClickableRect(startVoiceBtn, 'Thread Voice Mode trigger');
    await startVoiceBtn.click();

    await page
      .locator('[data-testid="voice-mode-footer-bar"][data-transport="realtime"]')
      .waitFor({ state: 'visible', timeout: 10_000 });

    const modelBadgeCount = await page.locator('[data-testid="voice-model-badge"]').count();
    const engineBadgeCount = await page.locator('[data-testid="voice-tts-engine-badge"]').count();
    if (modelBadgeCount !== 0 || engineBadgeCount !== 0) {
      throw new Error(
        `Expected voice-model-badge and voice-tts-engine-badge to be omitted in VoiceCallBar, got (${modelBadgeCount}, ${engineBadgeCount})`
      );
    }

    await waitForCondition(
      () =>
        mock.requests.realtime.connections >= 1 &&
        mock.requests.realtime.sessionUpdates.length >= 1,
      10_000,
      'ElevenLabs Realtime WS connect + session.update before Virtual Mic WAV injection'
    );
    await page.waitForTimeout(200);

    const wavB64 = fs.readFileSync(fixtures.files.shortCommand.path).toString('base64');
    const injectRes = await injectWavUntilCaptureActive(page, wavB64);
    if (!injectRes.injectedSamples || injectRes.injectedSamples < 16000) {
      const rtStatus = await page
        .evaluate(() => window.__TAURI_INTERNALS__?.invoke?.('voice_realtime_status'))
        .catch(() => null);
      throw new Error(
        `Unexpected injectedSamples count: ${JSON.stringify(injectRes)} | rtStatus=${JSON.stringify(rtStatus)} | realtimeMock=${JSON.stringify(mock.requests.realtime)}`
      );
    }

    await waitForCondition(
      () =>
        mock.requests.realtime.connections >= 1 &&
        mock.requests.realtime.sessionUpdates.length >= 1 &&
        mock.requests.realtime.audioChunks >= 4 &&
        mock.requests.realtime.toolOutputs.length >= 1,
      20_000,
      'ElevenLabs Realtime WS connect + session.update + audio chunks + peek_work_status tool output'
    );

    const rt = mock.requests.realtime;
    const firstHeader = rt.headers[0] || {};
    const firstSessionUpdate = rt.sessionUpdates[0] || {};
    const firstToolOutput = rt.toolOutputs[0] || {};

    if (!firstHeader.xiApiKey) {
      throw new Error(
        `Expected xi-api-key header on ElevenLabs Realtime upgrade, got: ${JSON.stringify(rt.headers)}`
      );
    }
    if (firstSessionUpdate.type !== 'realtime' || firstSessionUpdate.hasOutputRate !== false) {
      throw new Error(
        `Invalid ElevenLabs Realtime session.update payload: ${JSON.stringify(firstSessionUpdate)}`
      );
    }
    if (
      firstToolOutput.callId !== 'call_el_rt_1' ||
      typeof firstToolOutput.output !== 'string' ||
      firstToolOutput.output.length === 0
    ) {
      throw new Error(
        `Expected local peek_work_status tool output for call_el_rt_1, got: ${JSON.stringify(firstToolOutput)}`
      );
    }

    const teleprompterDock = page.locator('[data-testid="voice-teleprompter-dock"]');
    await teleprompterDock.waitFor({ state: 'visible', timeout: 10_000 });
    await waitForCondition(
      async () => ((await teleprompterDock.textContent()) || '').includes('ElevenLabs Realtime'),
      15_000,
      'voice-teleprompter-dock rendering ElevenLabs Realtime reply'
    );

    const midDuck = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (midDuck?.dryRun !== true) {
      throw new Error(`Expected Shadow Ducking dryRun=true, got: ${JSON.stringify(midDuck)}`);
    }

    await captureArtifactScreenshot(page, artifactsDir, '01-elevenlabs-realtime-live');

    const endBtn = page
      .locator('[data-testid="voice-call-controls"] button[aria-label="Finalizar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(endBtn, 'End Voice Call button');
    await endBtn.click();

    await page
      .locator('[data-testid="voice-mode-footer-bar"]')
      .waitFor({ state: 'hidden', timeout: 10_000 });

    let finalDuck = null;
    await waitForCondition(
      async () => {
        finalDuck = await page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
        );
        return (
          finalDuck?.dryRun === true &&
          finalDuck?.isDucked === false &&
          (finalDuck?.activeHolds?.length ?? 0) === 0
        );
      },
      4_000,
      'Shadow Ducking holds released on voice session end'
    ).catch((err) => {
      throw new Error(
        `${err.message}; last state: ${JSON.stringify(finalDuck)}`
      );
    });

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors in ELEVENLABS-REALTIME-01:\n${pageErrors.join('\n')}`);
    }
  } finally {
    await mock.close();
  }
}
