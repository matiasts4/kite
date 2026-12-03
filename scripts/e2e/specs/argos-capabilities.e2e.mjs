import fs from 'node:fs';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { enterActiveThreadComposer } from '../helpers/thread-helpers.mjs';
import { startVoiceMockServer } from '../voice-mocks/server.mjs';
import { generateVoiceFixtures } from '../../argos-lab/wav-fixtures.mjs';

export const meta = {
  id: 'ARGOS-CAPABILITIES-01',
  title:
    'Verify Argos workspace memory/capability execution in Voice Mode and audioDuckingEnabled toggle persistence in Settings -> Argos -> Voz',
};

export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;
  const fixtures = generateVoiceFixtures(path.join(artifactsDir, 'wav-cap'));
  const mock = await startVoiceMockServer({
    initialTranscript: 'recordá que este proyecto usa verificación por ODD',
    initialPlannerPlan: {
      reply: 'Listo, guardé esa regla en la memoria de Argos para este espacio de trabajo.',
      actions: [
        {
          type: 'manage_memory',
          operation: 'remember',
          text: 'Este proyecto verifica cada entrega con ODD',
        },
      ],
    },
  });

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    await page.addInitScript(({ elevenBaseUrl }) => {
      window.__KITE_E2E_ELEVENLABS_BASE_URL__ = elevenBaseUrl;
      window.__KITE_TEST_SILENT_AUDIO__ = true;
    }, { elevenBaseUrl: mock.baseUrl });

    await page.evaluate(
      async ({ v1BaseUrl, elevenBaseUrl }) => {
        window.__KITE_E2E_ELEVENLABS_BASE_URL__ = elevenBaseUrl;
        window.__KITE_TEST_SILENT_AUDIO__ = true;
        const key = 'kite.operator.providerConfig.v2';
        const nextCfg = {
          activeProvider: 'grok',
          grokBaseUrl: v1BaseUrl,
          grokModel: 'grok-4.1-fast-non-reasoning',
          grokApiKey: 'xai-cap-mock',
          grokTranscriptionBaseUrl: v1BaseUrl,
          grokTranscriptionModel: 'grok-voice-transcribe-2.0',
          grokTranscriptionApiKey: 'xai-cap-mock',
          voiceTransportMode: 'cascaded',
          ttsEnabled: true,
          ttsEngine: 'elevenlabs',
          elevenlabsApiKey: 'xi-cap-mock',
          elevenlabsModel: 'eleven_v4_turbo',
          audioDuckingEnabled: true,
          updatedAtMs: Date.now(),
        };
        window.localStorage.setItem(key, JSON.stringify(nextCfg));
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (typeof invoke === 'function') {
          await invoke('save_provider_credential', {
            request: { provider: 'operator_settings_json', key: JSON.stringify(nextCfg) },
          }).catch(() => {});
          await invoke('save_provider_credential', {
            request: { provider: 'elevenlabs', key: 'xi-cap-mock' },
          }).catch(() => {});
          await invoke('save_provider_credential', {
            request: { provider: 'grok_transcription', key: 'xai-cap-mock' },
          }).catch(() => {});
        }
      },
      { v1BaseUrl: mock.v1BaseUrl, elevenBaseUrl: mock.baseUrl }
    );

    await page.reload();
    await waitForBootCoverCleared(page);
    await page.evaluate(({ elevenBaseUrl }) => {
      window.__KITE_E2E_ELEVENLABS_BASE_URL__ = elevenBaseUrl;
      window.__KITE_TEST_SILENT_AUDIO__ = true;
    }, { elevenBaseUrl: mock.baseUrl });

    // 1. Open Settings -> Argos -> Voz and verify audioDuckingEnabled toggle round-trip
    const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
    await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings');
    await settingsBtn.click();

    const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });

    const argosTab = dialog.locator('button[data-settings-nav="zed"]');
    await assertVisibleAndClickableRect(argosTab, 'Settings Argos tab');
    await argosTab.click();

    const vozSubtab = dialog.getByRole('button', { name: /^Voz$/ });
    await assertVisibleAndClickableRect(vozSubtab, 'Argos Voz subtab');
    await vozSubtab.click();

    const duckRow = dialog.locator('[data-testid="audio-ducking-toggle"]');
    await duckRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);

    const disableBtn = duckRow.getByRole('button', { name: /^Desactivado$/ });
    await assertVisibleAndClickableRect(disableBtn, 'Audio ducking Desactivado button');
    await disableBtn.click();
    await page.waitForTimeout(200);

    const stateOff = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (stateOff.enabled !== false || stateOff.isDucked !== false) {
      throw new Error(`Expected enabled=false after toggle off, got: ${JSON.stringify(stateOff)}`);
    }

    const enableBtn = duckRow.getByRole('button', { name: /^Activado$/ });
    await assertVisibleAndClickableRect(enableBtn, 'Audio ducking Activado button');
    await enableBtn.click();
    await page.waitForTimeout(200);

    const stateOn = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('operator_get_ducking_state')
    );
    if (stateOn.enabled !== true || stateOn.isDucked !== false) {
      throw new Error(`Expected enabled=true after toggle on, got: ${JSON.stringify(stateOn)}`);
    }

    await assertNoHorizontalOverflow(page, 'Settings Argos Voz (1366x840)', ['.application-settings-pane']);

    const closeBtn = dialog.locator('button[aria-label*="Cerrar" i], button[aria-label*="Close" i]').first();
    await assertVisibleAndClickableRect(closeBtn, 'Close Settings dialog');
    await closeBtn.click();
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 });

    // 2. Execute Argos capability instruction (manage_memory) through Voice Mode
    await enterActiveThreadComposer(page);
    const startVoiceBtn = page
      .locator('.chat-surface--thread button.chat-voice-mode-control[aria-label="Iniciar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(startVoiceBtn, 'Start Voice Mode');
    await startVoiceBtn.click();
    await page.locator('[data-testid="voice-mode-footer-bar"]').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(400);

    const wavB64 = fs.readFileSync(fixtures.files.shortCommand.path).toString('base64');
    for (let i = 0; i < 20; i++) {
      const res = await page.evaluate(
        (b64) => window.__TAURI_INTERNALS__.invoke('voice_audio_inject_wav', { wavBase64: b64, chunkMs: 40, realtimePacing: true }),
        wavB64
      );
      if (res?.ok) break;
      await page.waitForTimeout(200);
    }

    await page.waitForFunction(
      () => {
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (k && k.includes('memory')) {
            const val = window.localStorage.getItem(k) || '';
            if (val.includes('ODD')) return true;
          }
        }
        return false;
      },
      null,
      { timeout: 20_000 }
    );

    await captureArtifactScreenshot(page, artifactsDir, '01-argos-capability-memory');

    const endBtn = page
      .locator('[data-testid="voice-call-controls"] button[aria-label="Finalizar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(endBtn, 'End Voice Call button');
    await endBtn.click();

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors in ARGOS-CAPABILITIES-01:\n${pageErrors.join('\n')}`);
    }
  } finally {
    await mock.close();
  }
}
