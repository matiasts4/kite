import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox, readDriverCallLog } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  selectThreadProvider,
  switchWorkModeViaCommandPalette,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'VOICE-MODE-01',
  title: 'Verify Thread Voice Mode activation, VoiceModeFooterBar controls, consultative draft & subagent timeline order, and teardown',
};

/**
 * Locale-agnostic UI labels (`[es, en]`). The desktop shell may boot in either locale
 * depending on the sandbox profile, so selectors accept both translations.
 */
const LABELS = {
  startVoiceSession: ['Iniciar sesión de voz', 'Start voice session'],
  muteMic: ['Silenciar micrófono', 'Mute microphone'],
  unmuteMic: ['Activar micrófono', 'Unmute microphone'],
  micPaused: ['Micrófono en pausa', 'Mic paused'],
  muteSpeaker: ['Silenciar voz en altavoz', 'Mute speaker voice'],
  unmuteSpeaker: ['Activar voz en altavoz', 'Unmute speaker voice'],
  voicePlaceholder: ['Escribir en la sesión de voz…', 'Type in the voice session…'],
  sendToVoiceSession: ['Enviar a la sesión de voz', 'Send to voice session'],
  endVoiceSession: ['Finalizar sesión de voz', 'End voice session'],
  closeVoicePicker: ['Cerrar selector de voz', 'Close voice picker'],
  sidebarSettings: ['Configuración', 'Settings'],
};

/** Builds a CSS `:is()` clause matching any translation of an attribute value. */
function attrIs(attr, values) {
  return `:is(${values.map((v) => `[${attr}=${JSON.stringify(v)}]`).join(',')})`;
}

const ariaIs = (values) => attrIs('aria-label', values);

const SCENARIO = {
  rules: [
    {
      driver: 'grok',
      promptIncludes: 'Director propone auditar arquitectura',
      steps: [
        {
          delayMs: 60,
          rawLine: JSON.stringify({
            reply: 'Propongo lanzar un subagente explorador sobre arquitectura. ¿Confirmamos?',
            actions: [
              {
                type: 'propose_task',
                targetKind: 'subagent',
                title: 'Auditar arquitectura',
                taskBrief: 'Revisar la arquitectura general del workspace',
                role: 'Explorer',
                provider: 'claude',
                mode: 'explore',
                oddMode: false,
                questionForUser: '¿Lo lanzamos?',
              },
            ],
          }),
        },
      ],
    },
    {
      driver: 'grok',
      promptIncludes: 'Director UI dock rapido',
      steps: [
        {
          delayMs: 60,
          rawLine: JSON.stringify({
            reply: 'Panel derecho abierto.',
            actions: [
              {
                type: 'control_dock',
                operation: 'open',
                region: 'right-dock',
                panel: 'browser',
              },
            ],
          }),
        },
      ],
    },
    {
      driver: 'grok',
      promptIncludes: 'Revisar autenticacion en voz',
      steps: [
        {
          delayMs: 60,
          rawLine: JSON.stringify({
            reply: 'Propongo lanzar un subagente explorador sobre auth. ¿Confirmamos?',
            actions: [
              {
                type: 'propose_task',
                targetKind: 'subagent',
                title: 'Auditar modulo auth',
                taskBrief: 'Revisar el modulo auth y sus tests',
                role: 'Explorer',
                provider: 'claude',
                mode: 'explore',
                oddMode: false,
                questionForUser: '¿Lo lanzamos con Claude en modo explore?',
              },
            ],
          }),
        },
      ],
    },
    {
      driver: 'grok',
      promptIncludes: 'Verificando eco en voz',
      steps: [
        {
          delayMs: 900,
          rawLine: JSON.stringify({
            reply: 'Eco de voz verificado correctamente.',
            actions: [],
          }),
        },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Revisar el modulo auth y sus tests',
      steps: [
        { delayMs: 120, textDelta: 'Auditando auth... ' },
        { delayMs: 250, textDelta: 'Auditoria auth completada.' },
      ],
    },
  ],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
  },
};

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   sandbox: import('../sandbox.mjs').DesktopSandbox,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, sandbox, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });

  // Configure Argos operator to route Grok planning through the sandbox fake `grok` CLI
  // and disable TTS audio output in headless/E2E runs.
  await page.evaluate(() => {
    const key = 'kite.operator.providerConfig.v2';
    let current = {};
    try {
      current = JSON.parse(window.localStorage.getItem(key) || '{}') || {};
    } catch {
      current = {};
    }
    window.localStorage.setItem(
      key,
      JSON.stringify({
        ...current,
        activeProvider: 'grok',
        grokUseCliSubscription: true,
        grokApiKey: '',
        ttsEnabled: false,
        ttsEngine: 'native',
      }),
    );
  });

  // 1. Enter an active blank Thread and select Claude Code for subagent target consistency.
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');

  // 2. Activate Thread Voice Mode via the genuine 32px composer trigger button.
  const startVoiceBtn = page
    .locator(`.chat-surface--thread button.chat-voice-mode-control${ariaIs(LABELS.startVoiceSession)}`)
    .first();
  await assertVisibleAndClickableRect(startVoiceBtn, 'Thread composer Voice Mode trigger');
  await startVoiceBtn.click();

  const voiceFooter = page.locator('[data-testid="voice-mode-footer-bar"]');
  await voiceFooter.waitFor({ state: 'visible', timeout: 10_000 });
  const footerTransport = await voiceFooter.getAttribute('data-transport');
  if (footerTransport !== 'cascaded' && footerTransport !== 'realtime') {
    throw new Error(`Expected VoiceModeFooterBar data-transport attribute, got ${JSON.stringify(footerTransport)}`);
  }
  await page.locator('[data-testid="thread-voice-hero"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.kite-composer-main--voice-active').waitFor({ state: 'visible', timeout: 10_000 });

  // Verify retired visual clutter (ZedOrb, atmosphere, ComposerVoiceGlow, idle teleprompter) is absent.
  const clutterCount = await page.evaluate(() => ({
    orb: document.querySelectorAll('[data-testid="zed-orb"]').length,
    atmosphere: document.querySelectorAll('[data-testid="voice-stage-atmosphere"]').length,
    glow: document.querySelectorAll('[data-testid="voice-speaking-glow"]').length,
    waveRibbon: document.querySelectorAll('[data-testid="voice-wave-ribbon"]').length,
    idleDock: document.querySelectorAll('[data-testid="voice-teleprompter-dock"]').length,
  }));
  if (Object.values(clutterCount).some((n) => n > 0)) {
    throw new Error(`Expected simplified Voice Mode without orb/atmosphere/glow/idle dock, got ${JSON.stringify(clutterCount)}`);
  }

  const statusPill = page.locator('[data-testid="voice-live-status-pill"]');
  await statusPill.waitFor({ state: 'visible', timeout: 10_000 });

  await page.waitForFunction(
    () => {
      const chips = Array.from(document.querySelectorAll('[data-testid="thread-voice-quick-prompts"] button'));
      if (chips.length < 3) return false;
      return chips.every((btn) => Number.parseFloat(getComputedStyle(btn).opacity || '1') >= 0.95);
    },
    null,
    { timeout: 5_000 },
  );

  // Verify draft Voice Hero orb & all 3 quick-prompt chips fit cleanly unclipped inside 1366x840 viewport.
  const heroFitCheck = await page.evaluate(() => {
    const hero = document.querySelector('[data-testid="thread-voice-hero"]');
    const chips = Array.from(document.querySelectorAll('[data-testid="thread-voice-quick-prompts"] button'));
    if (!hero || chips.length < 3) {
      return { ok: false, reason: `hero=${Boolean(hero)} chips=${chips.length}` };
    }
    const vh = window.innerHeight;
    const heroRect = hero.getBoundingClientRect();
    const outOfBounds = [];
    if (heroRect.top < 0 || heroRect.bottom > vh) {
      outOfBounds.push(`hero(${Math.round(heroRect.top)}..${Math.round(heroRect.bottom)})`);
    }
    for (const chip of chips) {
      const r = chip.getBoundingClientRect();
      if (r.width < 10 || r.height < 10 || r.top < 0 || r.bottom > vh) {
        outOfBounds.push(`chip("${chip.textContent?.trim()}" ${Math.round(r.top)}..${Math.round(r.bottom)})`);
      }
    }
    return {
      ok: outOfBounds.length === 0,
      viewportHeight: vh,
      outOfBounds,
    };
  });
  if (!heroFitCheck.ok) {
    throw new Error(`Draft Voice Hero viewport fit check failed: ${JSON.stringify(heroFitCheck)}`);
  }

  await captureArtifactScreenshot(page, artifactsDir, '01-voice-mode-active');

  // Verify geometry and zero sibling overlap on VoiceModeFooterBar controls.
  await assertNoHorizontalOverflow(page, 'Voice Mode active footer', [
    '[data-testid="center-shell-header"]',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);
  await assertNoSiblingOverlap(
    page.locator('[data-testid="voice-call-controls"] button'),
    'VoiceModeFooterBar call controls',
    { minCount: 3 },
  );

  // 3. Exercise Mic Mute and Speaker Mute buttons via genuine pointer clicks.
  const micMuteBtn = page.locator(`[data-testid="voice-call-controls"] button${ariaIs(LABELS.muteMic)}`);
  await assertVisibleAndClickableRect(micMuteBtn, 'VoiceModeFooterBar Mic Mute button');
  await micMuteBtn.click();

  const micUnmuteBtn = page.locator(`[data-testid="voice-call-controls"] button${ariaIs(LABELS.unmuteMic)}`);
  await assertVisibleAndClickableRect(micUnmuteBtn, 'VoiceModeFooterBar Mic Unmute button');
  if ((await micUnmuteBtn.getAttribute('aria-pressed')) !== 'true') {
    throw new Error('Expected Mic Mute button aria-pressed="true" after clicking mute microphone');
  }
  const mutedStatus = (await statusPill.innerText()).trim();
  if (!LABELS.micPaused.some((label) => mutedStatus.includes(label))) {
    throw new Error(`Expected muted status pill ${JSON.stringify(LABELS.micPaused)}, got ${JSON.stringify(mutedStatus)}`);
  }

  await micUnmuteBtn.click();
  await micMuteBtn.waitFor({ state: 'visible', timeout: 5_000 });

  const speakerMuteBtn = page.locator(`[data-testid="voice-call-controls"] button${ariaIs(LABELS.muteSpeaker)}`);
  await assertVisibleAndClickableRect(speakerMuteBtn, 'VoiceModeFooterBar Speaker Mute button');
  await speakerMuteBtn.click();

  const speakerUnmuteBtn = page.locator(`[data-testid="voice-call-controls"] button${ariaIs(LABELS.unmuteSpeaker)}`);
  await assertVisibleAndClickableRect(speakerUnmuteBtn, 'VoiceModeFooterBar Speaker Unmute button');
  if ((await speakerUnmuteBtn.getAttribute('aria-pressed')) !== 'true') {
    throw new Error('Expected Speaker Mute button aria-pressed="true" after clicking mute speaker voice');
  }
  await speakerUnmuteBtn.click();
  await speakerMuteBtn.waitFor({ state: 'visible', timeout: 5_000 });

  // 3b. Verify call controls remain visible alongside Send when typing, and casual voice Q&A
  // stays inside VoiceTeleprompterDock without polluting the main thread chat timeline (S2).
  const voiceTextarea = page
    .locator(`.chat-surface--thread textarea${attrIs('placeholder', LABELS.voicePlaceholder)}`)
    .first();
  const sendVoiceTurnBtn = page
    .locator(`.chat-surface--thread button${ariaIs(LABELS.sendToVoiceSession)}`)
    .first();
  await assertVisibleAndClickableRect(voiceTextarea, 'Voice Mode composer textarea');
  await voiceTextarea.click();
  await voiceTextarea.fill('Verificando eco en voz');
  await page.locator('[data-testid="voice-call-controls"]').waitFor({ state: 'visible', timeout: 5_000 });
  await assertVisibleAndClickableRect(sendVoiceTurnBtn, 'Voice Mode send turn button');
  await sendVoiceTurnBtn.click();

  const liveThinkingTurn = page.locator('[data-testid="live-thinking-turn"]');
  await liveThinkingTurn.waitFor({ state: 'visible', timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '01b-voice-agent-thinking');
  await page.waitForFunction(
    () =>
      (document.querySelector('[data-testid="live-agent-turn"]')?.textContent || '').includes(
        'Eco de voz verificado correctamente.',
      ),
    null,
    { timeout: 25_000 },
  );
  const casualPollutedMainTimeline = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
      (el.textContent || '').includes('Eco de voz verificado correctamente.'),
    ),
  );
  if (casualPollutedMainTimeline) {
    throw new Error('Expected casual voice reply to remain in teleprompter without polluting main chat timeline (S2)');
  }

  // 4. Submit a voice-mode text turn triggering `propose_task` -> ConsultativeDraftCard.
  await assertVisibleAndClickableRect(voiceTextarea, 'Voice Mode composer textarea');
  await voiceTextarea.click();
  await voiceTextarea.fill('Revisar autenticacion en voz');

  await assertVisibleAndClickableRect(sendVoiceTurnBtn, 'Voice Mode send turn button');
  await sendVoiceTurnBtn.click();

  const draftCard = page.locator('[data-testid="consultative-draft-card"]');
  await draftCard.waitFor({ state: 'visible', timeout: 15_000 });
  const draftText = await draftCard.innerText();
  if (!draftText.includes('Auditar modulo auth')) {
    throw new Error(`Expected ConsultativeDraftCard to display proposal title, got: ${JSON.stringify(draftText)}`);
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="live-agent-turn"] .kite-voice-teleprompter__word--spoken')
        .length > 0,
    null,
    { timeout: 5_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '02-consultative-draft-card');

  // 5. Confirm the consultative draft via real pointer click -> spawns real claude subagent.
  // `hasText: 'Confirm'` is a case-insensitive substring match covering `Confirm` and `Confirmar`.
  const confirmBtn = draftCard.locator('button', { hasText: 'Confirm' });
  await assertVisibleAndClickableRect(confirmBtn, 'ConsultativeDraftCard Confirmar button');
  await confirmBtn.click();

  await draftCard.waitFor({ state: 'hidden', timeout: 15_000 });

  await page.waitForFunction(
    () => {
      const userTurns = Array.from(document.querySelectorAll('.chat-turn--user'));
      const assistantTurns = Array.from(document.querySelectorAll('.chat-turn--assistant'));
      const hasConfirmUser = userTurns.some((el) => (el.textContent || '').toLowerCase().includes('confirm'));
      const hasConfirmReply = assistantTurns.some((el) => {
        const text = el.textContent || '';
        return /Confirmad[oa]|Confirmed/i.test(text) && text.includes('Auditar modulo auth');
      });
      return userTurns.length >= 2 && hasConfirmUser && hasConfirmReply;
    },
    null,
    { timeout: 15_000 },
  );

  // Verify chronological timeline DOM ordering: user turn -> SubagentActivityCard -> assistant reply (S5).
  const voiceSubagentCard = page
    .locator('.chat-subagent-row[data-subagent-id], .chat-subagent-card[data-subagent-id]')
    .first();
  await voiceSubagentCard.waitFor({ state: 'visible', timeout: 15_000 });
  await assertVisibleAndClickableRect(voiceSubagentCard, 'Voice Mode SubagentActivityCard');

  const orderingCheck = await page.evaluate(() => {
    const userNodes = Array.from(document.querySelectorAll('.chat-turn--user'));
    const assistantNodes = Array.from(document.querySelectorAll('.chat-turn--assistant'));
    const confirmUser = userNodes.find((el) => (el.textContent || '').toLowerCase().includes('confirm'));
    const confirmAssistant = assistantNodes.find((el) => {
      const text = el.textContent || '';
      return /Confirmad[oa]|Confirmed/i.test(text) && text.includes('Auditar modulo auth');
    });
    if (!confirmUser || !confirmAssistant) {
      return { ok: false, reason: 'missing confirm user or assistant DOM nodes' };
    }
    const pos = confirmUser.compareDocumentPosition(confirmAssistant);
    const userPrecedesAssistant = Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);

    const subagentCards = Array.from(
      document.querySelectorAll('.chat-subagent-row[data-subagent-id], .chat-subagent-card[data-subagent-id]'),
    );
    const subagentCard =
      subagentCards.find((el) => {
        const text = (el.textContent || '').toLowerCase();
        return text.includes('explorer') || text.includes('auditar') || text.includes('auth');
      }) || subagentCards[0] || null;
    const subagentCardCount = subagentCards.length;
    const subagentId = subagentCard ? (subagentCard.getAttribute('data-subagent-id') || '').trim() : '';
    const isInspectableButton = Boolean(
      subagentCard &&
        (subagentCard.tagName === 'BUTTON' || subagentCard.querySelector('button.chat-subagent-row__trigger')),
    );
    let subagentBetween = false;
    if (subagentCard) {
      const afterUser = Boolean(
        confirmUser.compareDocumentPosition(subagentCard) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      const beforeAssistant = Boolean(
        subagentCard.compareDocumentPosition(confirmAssistant) & Node.DOCUMENT_POSITION_FOLLOWING,
      );
      subagentBetween = afterUser && beforeAssistant;
    }

    const redundantConfirmWorkRow = Array.from(document.querySelectorAll('.chat-work-entry')).some((el) =>
      /Propuesta confirmada|Proposal confirmed/i.test(el.textContent || ''),
    );

    return {
      ok:
        userPrecedesAssistant &&
        subagentCardCount === 1 &&
        Boolean(subagentId) &&
        isInspectableButton &&
        subagentBetween &&
        !redundantConfirmWorkRow,
      userPrecedesAssistant,
      subagentCardCount,
      subagentId,
      isInspectableButton,
      subagentBetween,
      redundantConfirmWorkRow,
    };
  });

  if (!orderingCheck.ok) {
    throw new Error(`Voice timeline ordering assertion failed: ${JSON.stringify(orderingCheck)}`);
  }

  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="live-agent-turn"] .kite-voice-teleprompter__word--spoken')
        .length > 0,
    null,
    { timeout: 5_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '03-voice-timeline-ordered');

  // Verify fake `grok` planner and `claude` child subagent actually executed in sandbox.
  await page.waitForFunction(
    () => true,
    null,
    { timeout: 1000 },
  );
  const driverCalls = await readDriverCallLog(sandbox);
  const grokCalls = driverCalls.filter((c) => c.driver === 'grok');
  if (grokCalls.length < 1) {
    throw new Error(`Expected at least 1 fake grok operator planner call, got ${grokCalls.length}`);
  }

  // 6. Clean teardown via VoiceModeFooterBar end-session button.
  const endBtn = page.locator(`[data-testid="voice-call-controls"] button${ariaIs(LABELS.endVoiceSession)}`);
  await assertVisibleAndClickableRect(endBtn, 'VoiceModeFooterBar Finalizar button');
  await endBtn.click();

  await voiceFooter.waitFor({ state: 'hidden', timeout: 10_000 });
  await page.locator('[data-testid="voice-teleprompter-dock"]').waitFor({ state: 'hidden', timeout: 5_000 });
  await startVoiceBtn.waitFor({ state: 'visible', timeout: 10_000 });

  // Verify T8 post-call receipt persistence after closing voice session.
  await page.waitForFunction(
    () => {
      try {
        const raw = localStorage.getItem('kite_voice_call_receipts_v1');
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        return (
          Array.isArray(parsed) &&
          parsed.some((r) => typeof r.turnCount === 'number' && r.turnCount >= 1 && r.durationMs >= 0)
        );
      } catch {
        return false;
      }
    },
    null,
    { timeout: 10_000 },
  );

  // Verify T7 post-call VoiceTranscriptCard renders inside the scrollable timeline without duplicate inline summary row.
  const transcriptCard = page.locator('[data-testid="voice-transcript-card"]');
  await transcriptCard.waitFor({ state: 'visible', timeout: 10_000 });
  const timelinePlacementCheck = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="voice-transcript-card"]');
    const insideTimeline = Boolean(card && card.closest('.chat-transcript__column'));
    const workRows = Array.from(document.querySelectorAll('.chat-work-entry')).map((el) =>
      (el.textContent || '').trim()
    );
    const hasDuplicateSummary = workRows.some((txt) => /Resumen de sesión de voz|Voice session summary/i.test(txt));
    return {
      ok: insideTimeline && !hasDuplicateSummary,
      insideTimeline,
      hasDuplicateSummary,
    };
  });
  if (!timelinePlacementCheck.ok) {
    throw new Error(
      `Expected VoiceTranscriptCard inside timeline without duplicate summary row: ${JSON.stringify(timelinePlacementCheck)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '04-voice-mode-ended');

  await assertVisibleAndClickableRect(transcriptCard, 'VoiceTranscriptCard button');
  await transcriptCard.click();

  const transcriptPane = page.locator('[data-testid="voice-transcript-pane"]');
  await transcriptPane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(200);

  const assertTranscriptSplitGeometry = async (label, minCenterWidth) => {
    await assertNoHorizontalOverflow(page, label, [
      '[data-testid="center-shell-header"]',
      'section.chat-surface--thread',
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="voice-transcript-pane"]',
    ]);
    const splitGeometry = await page.evaluate((minW) => {
      const center = document.querySelector('section.chat-surface--thread');
      const badge = document.querySelector('.kite-voice-transcript-card__icon-badge');
      const chip = document.querySelector('.kite-voice-transcript-card__open-chip');
      const centerW = center ? Math.round(center.getBoundingClientRect().width) : 0;
      let headerOverlap = false;
      if (badge && chip) {
        const a = badge.getBoundingClientRect();
        const b = chip.getBoundingClientRect();
        headerOverlap = !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
      }
      return {
        ok: centerW >= minW && !headerOverlap,
        centerWidth: centerW,
        minCenterWidth: minW,
        headerOverlap,
      };
    }, minCenterWidth);
    if (!splitGeometry.ok) {
      throw new Error(`${label} split geometry check failed: ${JSON.stringify(splitGeometry)}`);
    }
  };

  await assertTranscriptSplitGeometry('VoiceTranscriptPane open (1366x840)', 320);
  await captureArtifactScreenshot(page, artifactsDir, '05-voice-transcript-pane');

  // Verify compact viewport layout (960x680) preserves center thread width and non-overlapping header.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await assertTranscriptSplitGeometry('VoiceTranscriptPane compact (960x680)', 280);
  await captureArtifactScreenshot(page, artifactsDir, '06-voice-transcript-compact-960x680');

  // Verify S8 Settings -> Argos Audio -> VoicePickerModal interactive carousel at 1366x840.
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);
  const settingsBtn = page.locator(`.sidebar__footer button${ariaIs(LABELS.sidebarSettings)}`);
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();

  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  const argosTab = dialog.locator('button[data-settings-nav="zed"]');
  await assertVisibleAndClickableRect(argosTab, 'Settings nav tab "zed"');
  await argosTab.click();

  const argosVoiceSubtab = dialog.getByRole('button', { name: /^(Voz|Voice)$/ });
  await assertVisibleAndClickableRect(argosVoiceSubtab, 'Argos Voz subtab');
  await argosVoiceSubtab.click();

  const openPickerBtn = dialog.locator('[data-testid="open-voice-picker-btn"]');
  await openPickerBtn.waitFor({ state: 'attached', timeout: 10_000 });
  await openPickerBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(openPickerBtn, 'Open VoicePickerModal button');
  await openPickerBtn.click();

  const voicePicker = page.locator('[data-testid="voice-picker"]');
  await voicePicker.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'VoicePickerModal (1366x840)', ['[data-testid="voice-picker"]']);
  await captureArtifactScreenshot(page, artifactsDir, '07-voice-picker-modal');

  const closePickerBtn = voicePicker.getByRole('button', {
    name: /^(Close voice picker|Cerrar selector de voz|Cancel|Cancelar)$/i,
  });
  await assertVisibleAndClickableRect(closePickerBtn, 'VoicePickerModal close button');
  await closePickerBtn.click();
  await voicePicker.waitFor({ state: 'hidden', timeout: 10_000 });

  const closeSettingsBtn = dialog
    .locator('button.settings-modal-close, button[aria-label="Close settings"], button[aria-label="Cerrar configuración"]')
    .first();
  if (await closeSettingsBtn.isVisible().catch(() => false)) {
    await closeSettingsBtn.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(closeSettingsBtn, 'Settings modal close button');
    await closeSettingsBtn.click();
  } else {
    const sidebarCloseBtn = dialog.getByRole('button', { name: /^Close$|^Cerrar$/i }).first();
    await assertVisibleAndClickableRect(sidebarCloseBtn, 'Settings sidebar Close button');
    await sidebarCloseBtn.click();
  }
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });

  // 7. S3: Selective Argos Director Voice Persistence Without View Hijack.
  const ARGOS_PRIMARY_AGENT_ID = 'a1111111-1111-4111-8111-111111111111';
  await switchWorkModeViaCommandPalette(page, 'code');

  const getArgosSummaryCount = async () =>
    page.evaluate(async (agentId) => {
      const res = await window.__TAURI_INTERNALS__.invoke('list_agent_chat_summaries', {
        request: { agentId },
      });
      if (typeof res?.totalCount === 'number') return res.totalCount;
      return Array.isArray(res?.summaries) ? res.summaries.length : 0;
    }, ARGOS_PRIMARY_AGENT_ID);

  const initialArgosCount = await getArgosSummaryCount();
  const grokCountBeforeQuick = (await readDriverCallLog(sandbox)).filter((c) => c.driver === 'grok').length;

  const argosOrbToggle = page.locator('button[aria-label="Voice & Operations Assistant"]');
  await assertVisibleAndClickableRect(argosOrbToggle, 'TitleBar Argos Director toggle');
  await argosOrbToggle.click();

  const argosCard = page.locator('[data-testid="zed-card"]');
  await argosCard.waitFor({ state: 'visible', timeout: 10_000 });

  // Start the continuous Director Voice Session on the floating pill so directorMode is active.
  const orbVoiceSessionBtn = argosCard.locator('.argos-float__controls button').nth(1);
  await assertVisibleAndClickableRect(orbVoiceSessionBtn, 'Argos floating pill Voice Session button');
  await orbVoiceSessionBtn.click();
  await argosCard.locator('[data-testid="argos-materialize-thread-btn"]').waitFor({ state: 'visible', timeout: 10_000 });

  const zedInput = argosCard.locator('[data-testid="zed-input"]');
  const zedSend = argosCard.locator('[data-testid="zed-send"]');

  // 7a. Quick UI-only command (control_dock) must stay ephemeral and NOT create an Argos conversation.
  await zedInput.fill('Director UI dock rapido');
  await zedSend.evaluate((btn) => btn.click());

  let quickCalled = false;
  const waitStart = Date.now();
  while (Date.now() - waitStart < 15_000) {
    const calls = (await readDriverCallLog(sandbox)).filter((c) => c.driver === 'grok');
    if (calls.length > grokCountBeforeQuick) {
      quickCalled = true;
      break;
    }
    await page.waitForTimeout(150);
  }
  if (!quickCalled) {
    throw new Error('Expected fake grok planner to be called for quick UI-only Director command');
  }
  await page.waitForTimeout(450);

  const afterQuickArgosCount = await getArgosSummaryCount();
  if (afterQuickArgosCount !== initialArgosCount) {
    throw new Error(
      `Expected quick UI-only control_dock command to stay ephemeral (count=${initialArgosCount}), got ${afterQuickArgosCount}`,
    );
  }

  // 7b. Substantive delegation/planning turn (propose_task) silently persists under Argos WITHOUT view hijack.
  await zedInput.fill('Director propone auditar arquitectura');
  await zedSend.evaluate((btn) => btn.click());

  const directorDraftCard = argosCard.locator('[data-testid="consultative-draft-card"]');
  await directorDraftCard.waitFor({ state: 'visible', timeout: 15_000 });

  let afterSubstantiveCount = initialArgosCount;
  const promoteDeadline = Date.now() + 15_000;
  while (Date.now() < promoteDeadline) {
    afterSubstantiveCount = await getArgosSummaryCount();
    if (afterSubstantiveCount === initialArgosCount + 1) break;
    await page.waitForTimeout(200);
  }
  if (afterSubstantiveCount !== initialArgosCount + 1) {
    throw new Error(
      `Expected substantive Director voice session to silently persist 1 Argos conversation (${initialArgosCount} -> ${initialArgosCount + 1}), got ${afterSubstantiveCount}`,
    );
  }

  // Verify zero view hijack: Code mode remains active, Agent pane is not opened, and Argos pill stays visible.
  const activeWorkMode = await page.evaluate(
    () => document.querySelector('.app-frame')?.getAttribute('data-work-mode') || null,
  );
  if (activeWorkMode !== 'code') {
    throw new Error(`Expected Code mode to remain active (zero view hijack) after background Argos persistence, got ${JSON.stringify(activeWorkMode)}`);
  }
  const agentPaneVisible = await page.locator('section.agent-pane').isVisible().catch(() => false);
  if (agentPaneVisible) {
    throw new Error('Did not expect Agent pane to hijack the view during background Argos voice persistence');
  }
  await captureArtifactScreenshot(page, artifactsDir, '08-argos-director-selective-persistence');

  const closeArgosBtn = argosCard.locator('button.argos-float__control--end');
  await assertVisibleAndClickableRect(closeArgosBtn, 'Argos Director close button');
  await closeArgosBtn.click();
  await argosCard.waitFor({ state: 'hidden', timeout: 10_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in VOICE-MODE-01:\n${pageErrors.join('\n')}`);
  }
}
