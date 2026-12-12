import fs from 'node:fs';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { enterActiveThreadComposer } from '../helpers/thread-helpers.mjs';
import { startVoiceMockServer } from '../voice-mocks/server.mjs';
import { generateVoiceFixtures } from '../../argos-lab/wav-fixtures.mjs';

export const meta = {
  id: 'VOICE-VISUAL-MATRIX-01',
  title:
    'Capture Voice Mode visual matrix PNGs across Dark/Light themes and 1366x840 / 960x680 viewports with overlap & bounds checks',
};

async function switchAppearanceMode(page, labelRegex) {
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Settings button');
  await settingsBtn.click();

  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });

  const genTab = dialog.locator('button[data-settings-nav="general"]');
  await assertVisibleAndClickableRect(genTab, 'General Settings tab');
  await genTab.click();

  const modeBtn = dialog.locator('.ui-segmented button').filter({ hasText: labelRegex }).first();
  await assertVisibleAndClickableRect(modeBtn, `Theme mode button ${labelRegex}`);
  await modeBtn.click();
  await page.waitForTimeout(200);

  const closeBtn = dialog.locator('button[aria-label*="Cerrar" i], button[aria-label*="Close" i]').first();
  await assertVisibleAndClickableRect(closeBtn, 'Close Settings');
  await closeBtn.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
}

async function assertVoiceViewportBounds(page, label) {
  const check = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const issues = [];
    const checkEl = (sel, name) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
        issues.push(`${name} clipped outside ${vw}x${vh}: (${r.left.toFixed(1)},${r.top.toFixed(1)}..${r.right.toFixed(1)},${r.bottom.toFixed(1)})`);
      }
      return { name, r };
    };
    const dock = checkEl('[data-testid="voice-teleprompter-dock"]', 'TeleprompterDock');
    const footer = checkEl('[data-testid="voice-mode-footer-bar"]', 'VoiceModeFooterBar');
    checkEl('[data-testid="thread-voice-hero"]', 'ThreadVoiceHero');

    if (dock && footer) {
      const overlapH = Math.min(dock.r.bottom, footer.r.bottom) - Math.max(dock.r.top, footer.r.top);
      const overlapW = Math.min(dock.r.right, footer.r.right) - Math.max(dock.r.left, footer.r.left);
      if (overlapH > 2 && overlapW > 2) {
        issues.push(`TeleprompterDock overlaps VoiceModeFooterBar by ${overlapW.toFixed(1)}x${overlapH.toFixed(1)}px`);
      }
    }
    return issues;
  });

  if (check.length > 0) {
    throw new Error(`Voice visual bounds failed [${label}]: ${check.join('; ')}`);
  }
}

export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;
  const fixtures = generateVoiceFixtures(path.join(artifactsDir, 'wav-matrix'));
  const mock = await startVoiceMockServer({
    initialTranscript: '¿qué mejoras visuales necesita el modo voz?',
    initialPlannerPlan: {
      reply:
        'Necesitamos simplificar las barras inferiores, mejorar el contraste del teleprompter y mostrar claramente si ElevenLabs está activo.',
      actions: [],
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
          grokApiKey: 'xai-matrix-mock',
          grokTranscriptionBaseUrl: v1BaseUrl,
          grokTranscriptionModel: 'grok-voice-transcribe-2.0',
          grokTranscriptionApiKey: 'xai-matrix-mock',
          voiceTransportMode: 'cascaded',
          ttsEnabled: true,
          ttsEngine: 'elevenlabs',
          elevenlabsApiKey: 'xi-matrix-mock',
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
            request: { provider: 'elevenlabs', key: 'xi-matrix-mock' },
          }).catch(() => {});
          await invoke('save_provider_credential', {
            request: { provider: 'grok_transcription', key: 'xai-matrix-mock' },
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

    await enterActiveThreadComposer(page);

    const startVoiceBtn = page
      .locator(
        '.chat-surface--thread button.chat-voice-mode-control[aria-label="Start voice session"], .chat-surface--thread button.chat-voice-mode-control[aria-label="Iniciar sesión de voz"]'
      )
      .first();
    await assertVisibleAndClickableRect(startVoiceBtn, 'Start Voice Mode');
    await startVoiceBtn.click();
    await page.locator('[data-testid="voice-mode-footer-bar"]').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(300);

    // 01: Dark 1366x840 idle stage (no orb, no atmosphere, no glow, no idle teleprompter)
    const idleClutter = await page.evaluate(() => ({
      orb: document.querySelectorAll('[data-testid="zed-orb"]').length,
      atmosphere: document.querySelectorAll('[data-testid="voice-stage-atmosphere"]').length,
      glow: document.querySelectorAll('[data-testid="voice-speaking-glow"]').length,
      dock: document.querySelectorAll('[data-testid="voice-teleprompter-dock"]').length,
    }));
    if (Object.values(idleClutter).some((n) => n > 0)) {
      throw new Error(`Expected clean idle voice stage in VOICE-VISUAL-MATRIX-01, got ${JSON.stringify(idleClutter)}`);
    }
    await assertNoHorizontalOverflow(page, 'Dark 1366x840 Voice Idle', ['.kite-composer-shell']);
    await assertNoSiblingOverlap(page.locator('[data-testid="voice-call-controls"] button'), 'Footer call controls 1366', { minCount: 2 });
    await assertVoiceViewportBounds(page, 'dark-1366x840-idle');
    await captureArtifactScreenshot(page, artifactsDir, '01-dark-1366x840-voice-idle');

    // Inject mock utterance to populate teleprompter + call bar
    const wavB64 = fs.readFileSync(fixtures.files.shortCommand.path).toString('base64');
    for (let i = 0; i < 20; i++) {
      const res = await page.evaluate(
        (b64) => window.__TAURI_INTERNALS__.invoke('voice_audio_inject_wav', { wavBase64: b64, chunkMs: 40, realtimePacing: true }),
        wavB64
      );
      if (res?.ok) break;
      await page.waitForTimeout(200);
    }

    await page.locator('[data-testid="live-agent-turn"], [data-testid="live-user-turn"]').first().waitFor({
      state: 'visible',
      timeout: 20_000,
    });
    await page.waitForTimeout(250);

    // 02: Dark 1366x840 live teleprompter
    await assertVoiceViewportBounds(page, 'dark-1366x840-live');
    await captureArtifactScreenshot(page, artifactsDir, '02-dark-1366x840-voice-live');

    // 03: Dark 960x680 live teleprompter
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow(page, 'Dark 960x680 Voice Live', ['.kite-composer-shell']);
    await assertVoiceViewportBounds(page, 'dark-960x680-live');
    await captureArtifactScreenshot(page, artifactsDir, '03-dark-960x680-voice-live');

    // Switch to Light mode cleanly via Settings -> General
    await switchAppearanceMode(page, /^(Claro|Light)$/i);
    await page.waitForTimeout(250);

    // 04: Light 960x680 live
    await assertNoHorizontalOverflow(page, 'Light 960x680 Voice Live', ['.kite-composer-shell']);
    await assertVoiceViewportBounds(page, 'light-960x680-live');
    await captureArtifactScreenshot(page, artifactsDir, '04-light-960x680-voice-live');

    // 05: Light 1366x840 live
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow(page, 'Light 1366x840 Voice Live', ['.kite-composer-shell']);
    await assertVoiceViewportBounds(page, 'light-1366x840-live');
    await captureArtifactScreenshot(page, artifactsDir, '05-light-1366x840-voice-live');

    // Restore Dark mode for Settings Argos screenshot & end call
    await switchAppearanceMode(page, /^(Oscuro|Dark)$/i);
    const endBtn = page
      .locator(
        '[data-testid="voice-call-controls"] button[aria-label="End voice session"], [data-testid="voice-call-controls"] button[aria-label="Finalizar sesión de voz"]'
      )
      .first();
    await assertVisibleAndClickableRect(endBtn, 'End Voice Call');
    await endBtn.click();

    const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
    await settingsBtn.click();
    const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await dialog.locator('button[data-settings-nav="zed"]').click();
    await dialog.getByRole('button', { name: /^(Voz|Voice)$/i }).click();
    await dialog.locator('[data-testid="audio-ducking-toggle"]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await captureArtifactScreenshot(page, artifactsDir, '06-dark-1366x840-settings-argos-voz');

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors in VOICE-VISUAL-MATRIX-01:\n${pageErrors.join('\n')}`);
    }
  } finally {
    await mock.close();
  }
}
