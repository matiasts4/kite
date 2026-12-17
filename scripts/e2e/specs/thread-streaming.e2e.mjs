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
  openNewThreadFromHeader,
  selectThreadProvider,
  submitThreadPrompt,
  switchToSidebarThread,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'THREAD-STREAM-01',
  title: 'Verify live mid-turn token streaming, completion transition, and multi-thread switching without state loss',
};

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'E2E queued strip run',
      steps: [
        { delayMs: 250, textDelta: 'QUEUE_HOST_STREAMING ' },
        { delayMs: 12000, textDelta: 'QUEUE_HOST_DONE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E active followup check',
      steps: [
        { delayMs: 250, textDelta: 'FOLLOWUP_DONE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E stream delta check',
      steps: [
        { delayMs: 250, textDelta: 'STREAM_ALPHA_PART ' },
        { delayMs: 2200, textDelta: 'STREAM_OMEGA_DONE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E slow switch stream',
      steps: [
        { delayMs: 250, textDelta: 'SWITCH_A_MID ' },
        { delayMs: 4500, textDelta: 'SWITCH_A_COMPLETE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E fast switch B',
      steps: [
        { delayMs: 100, textDelta: 'SWITCH_B_OK' },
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

  // Part 1 — THREAD-STREAM-01: Observe mid-turn streaming delta -> automatic completion without reload.
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'E2E stream delta check');

  const assistantMsg = page.locator('.chat-turn--assistant');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('STREAM_ALPHA_PART'),
      ),
    null,
    { timeout: 15_000 },
  );

  // Mid-turn check: Turn must still show live streaming state before final chunk arrives.
  const interruptVisible = await page
    .locator('.chat-surface--thread button[aria-label="Interrupt"]')
    .isVisible()
    .catch(() => false);
  const runningHeaderVisible = await page
    .locator('.chat-thread-header__status--running')
    .isVisible()
    .catch(() => false);
  if (!interruptVisible && !runningHeaderVisible) {
    throw new Error('Expected active streaming indicator while mid-turn delta was emitted.');
  }
  const hasWorkingShelf = await page.locator('[aria-label="Working threads"]').count();
  if (hasWorkingShelf > 0) {
    throw new Error('Expected no separate Working threads shelf while streaming.');
  }
  const railRunningIndicators = await page
    .locator('.chat-rail [data-testid="agent-status-indicator"][data-status="running"]')
    .count();
  if (railRunningIndicators < 1) {
    throw new Error('Expected inline AgentStatusIndicator on running thread row in .chat-rail.');
  }
  // Wait for TurnActivityStatus entrance (110ms delay + 180ms fade) to settle visibly at opacity=1,
  // then verify both normal & throttled modes keep "Working" visible and AgentStatusIndicator animated.
  await page.waitForFunction(
    () => {
      const activity = document.querySelector('.chat-turn-activity');
      if (!activity) return false;
      const opacity = Number(window.getComputedStyle(activity).opacity);
      return opacity >= 0.99 && (activity.textContent || '').trim().length > 0;
    },
    null,
    { timeout: 5_000 },
  );
  const midTurnHealth = await page.evaluate(() => {
    const prev = document.documentElement.dataset.windowThrottled;
    document.documentElement.dataset.windowThrottled = 'true';
    try {
      const activity = document.querySelector('.chat-turn-activity');
      const activityStyle = activity ? window.getComputedStyle(activity) : null;
      const railIndicator = document.querySelector(
        '.chat-rail [data-testid="agent-status-indicator"][data-status="running"]',
      );
      const animatedChild = railIndicator
        ? Array.from(railIndicator.querySelectorAll('*')).find((el) => {
            const name = window.getComputedStyle(el).animationName;
            return name && name !== 'none';
          }) ?? railIndicator.querySelector('.agent-activity-glyph')
        : null;
      const animatedPlayState = animatedChild
        ? window.getComputedStyle(animatedChild).animationPlayState
        : null;
      return {
        hasActivity: Boolean(activity),
        activityText: (activity?.textContent || '').trim(),
        activityOpacity: activityStyle ? Number(activityStyle.opacity) : 0,
        animatedPlayState,
      };
    } finally {
      document.documentElement.dataset.windowThrottled = prev ?? 'false';
    }
  });
  if (
    !midTurnHealth.hasActivity ||
    midTurnHealth.activityOpacity < 0.99 ||
    !midTurnHealth.activityText ||
    midTurnHealth.animatedPlayState !== 'running'
  ) {
    throw new Error(
      `Mid-turn Working status or running spinner broke under throttling: ${JSON.stringify(midTurnHealth)}`,
    );
  }
  await assertVisibleAndClickableRect(
    page.locator('[data-rail-toggle]'),
    'TitleBar sidebar toggle during live stream',
  );
  await assertNoSiblingOverlap(
    page.locator('.titlebar__leading > *'),
    'TitleBar leading controls during live stream',
    { minCount: 2 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '01-thread-streaming-midturn');

  await page.waitForFunction(
    () => {
      const doneText = Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('STREAM_OMEGA_DONE'),
      );
      const idleHeader = Boolean(document.querySelector('.chat-thread-header__status--idle'));
      const sendRestored = Boolean(
        document.querySelector('.chat-surface--thread button.kite-composer-action-btn--send'),
      );
      return doneText && idleHeader && sendRestored;
    },
    null,
    { timeout: 15_000 },
  );

  const settledText = await assistantMsg.last().innerText();
  if (!settledText.includes('STREAM_ALPHA_PART') || !settledText.includes('STREAM_OMEGA_DONE')) {
    throw new Error(`Expected complete streamed text, got: ${JSON.stringify(settledText)}`);
  }

  await captureArtifactScreenshot(page, artifactsDir, '02-thread-streaming-settled');

  // Part 1b — Active-conversation follow-up prompt continuity (zero blank gap, upward launch, zero scroll bounce).
  await page.evaluate((promptText) => {
    const pane = document.querySelector('section.chat-surface--thread');
    const state = {
      sawPromptInComposer: false,
      sawUserBubble: false,
      blankGaps: [],
      minBubbleTop: null,
      maxBubbleTop: null,
      pinnedScrollTop: null,
      scrollBouncePx: 0,
      done: false,
    };
    window.__kiteFollowupTransitionProbe = state;

    const getEffectiveOpacity = (node, root) => {
      let opacity = 1;
      let cur = node;
      while (cur && cur !== root) {
        opacity *= Number.parseFloat(window.getComputedStyle(cur).opacity || '1');
        cur = cur.parentElement;
      }
      return opacity;
    };

    const sample = (phase) => {
      const activePane = document.querySelector('section.chat-surface--thread');
      if (!activePane) return;
      const ta = activePane.querySelector('textarea.kite-composer-textarea');
      const inComposer = Boolean(ta && typeof ta.value === 'string' && ta.value.includes(promptText));
      if (inComposer) {
        state.sawPromptInComposer = true;
      }
      if (!state.sawPromptInComposer) return;

      const scroller = activePane.querySelector('.chat-transcript');
      const scrollerRect = scroller ? scroller.getBoundingClientRect() : null;
      const bubbles = Array.from(activePane.querySelectorAll('.chat-user-row--bubble'));
      const visibleBubble = bubbles.find((el) => {
        if (!(el.textContent || '').includes(promptText)) return false;
        const opacity = getEffectiveOpacity(el, activePane);
        const rect = el.getBoundingClientRect();
        const inView =
          !scrollerRect || (rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom);
        return opacity >= 0.9 && rect.height > 4 && inView;
      });
      if (visibleBubble) {
        state.sawUserBubble = true;
        const top = visibleBubble.getBoundingClientRect().top;
        state.minBubbleTop = state.minBubbleTop === null ? top : Math.min(state.minBubbleTop, top);
        state.maxBubbleTop = state.maxBubbleTop === null ? top : Math.max(state.maxBubbleTop, top);
        if (scroller) {
          if (state.pinnedScrollTop === null) {
            state.pinnedScrollTop = scroller.scrollTop;
          } else {
            state.scrollBouncePx = Math.max(
              state.scrollBouncePx,
              Math.abs(scroller.scrollTop - state.pinnedScrollTop),
            );
          }
        }
      }

      if (!inComposer && !visibleBubble) {
        state.blankGaps.push({ phase, bubbleCount: bubbles.length });
      }
    };

    const observer = new MutationObserver(() => {
      queueMicrotask(() => sample('mutation'));
    });
    if (pane) {
      observer.observe(pane, { childList: true, subtree: true, attributes: true });
    }

    const start = performance.now();
    const tick = () => {
      sample('raf');
      if (performance.now() - start < 750) {
        requestAnimationFrame(tick);
      } else {
        observer.disconnect();
        state.done = true;
      }
    };
    requestAnimationFrame(tick);
  }, 'E2E active followup check');

  await submitThreadPrompt(page, 'E2E active followup check');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('FOLLOWUP_DONE'),
      ) && Boolean(document.querySelector('.chat-thread-header__status--idle')),
    null,
    { timeout: 15_000 },
  );

  const followupProbe = await page.evaluate(() => window.__kiteFollowupTransitionProbe || null);
  if (
    !followupProbe ||
    !followupProbe.sawPromptInComposer ||
    !followupProbe.sawUserBubble ||
    followupProbe.blankGaps.length > 0 ||
    followupProbe.scrollBouncePx > 4 ||
    followupProbe.minBubbleTop === null ||
    followupProbe.maxBubbleTop === null ||
    followupProbe.maxBubbleTop - followupProbe.minBubbleTop < 10
  ) {
    throw new Error(
      `Active-conversation follow-up prompt failed continuity checks: ${JSON.stringify(followupProbe)}`,
    );
  }

  // Part 2 — THREAD-SWITCH-01: Switch away during active stream and return to settled Thread A.
  await openNewThreadFromHeader(page);
  await page.evaluate((promptMarker) => {
    const pane = document.querySelector('section.chat-surface--thread');
    const state = {
      sawPromptInComposer: false,
      sawUserBubble: false,
      baselineFooterTop: null,
      minBubbleTop: null,
      maxBubbleTop: null,
      blankGaps: [],
      upwardJumps: [],
      interactiveExitingHeroes: 0,
      done: false,
    };
    window.__kiteDraftTransitionProbe = state;

    const sample = (phase) => {
      const activePane = document.querySelector('section.chat-surface--thread');
      if (!activePane) return;
      const ta = activePane.querySelector('textarea.kite-composer-textarea');
      const footer = activePane.querySelector('.kite-composer-footer');
      const inComposer = Boolean(ta && typeof ta.value === 'string' && ta.value.includes(promptMarker));
      if (inComposer) {
        state.sawPromptInComposer = true;
        if (footer) {
          state.baselineFooterTop = footer.getBoundingClientRect().top;
        }
      }
      if (!state.sawPromptInComposer) return;

      const getEffectiveOpacity = (node) => {
        let opacity = 1;
        let cur = node;
        while (cur && cur !== activePane) {
          opacity *= Number.parseFloat(window.getComputedStyle(cur).opacity || '1');
          cur = cur.parentElement;
        }
        return opacity;
      };
      const bubbles = Array.from(activePane.querySelectorAll('.chat-user-row--bubble'));
      const visibleBubble = bubbles.find((el) => {
        if (!(el.textContent || '').includes(promptMarker)) return false;
        const opacity = getEffectiveOpacity(el);
        const rect = el.getBoundingClientRect();
        return opacity >= 0.9 && rect.height > 4;
      });
      if (visibleBubble) {
        state.sawUserBubble = true;
        const top = visibleBubble.getBoundingClientRect().top;
        state.minBubbleTop = state.minBubbleTop === null ? top : Math.min(state.minBubbleTop, top);
        state.maxBubbleTop = state.maxBubbleTop === null ? top : Math.max(state.maxBubbleTop, top);
      }

      if (!inComposer && !visibleBubble) {
        const bubbleOpacities = bubbles.map((el) => getEffectiveOpacity(el).toFixed(2));
        state.blankGaps.push({ phase, bubbleCount: bubbles.length, bubbleOpacities });
      }

      const exitingHero = activePane.querySelector('.chat-draft-hero[data-motion-present="false"]');
      if (exitingHero && window.getComputedStyle(exitingHero).pointerEvents !== 'none') {
        state.interactiveExitingHeroes += 1;
      }

      if (state.sawUserBubble && state.baselineFooterTop !== null && footer) {
        const top = footer.getBoundingClientRect().top;
        if (top < state.baselineFooterTop - 2) {
          state.upwardJumps.push({ phase, top, baselineFooterTop: state.baselineFooterTop });
        }
      }
    };

    const observer = new MutationObserver(() => {
      queueMicrotask(() => sample('mutation'));
    });
    if (pane) {
      observer.observe(pane, { childList: true, subtree: true, attributes: true });
    }

    const start = performance.now();
    const tick = () => {
      sample('raf');
      if (performance.now() - start < 900) {
        requestAnimationFrame(tick);
      } else {
        observer.disconnect();
        state.done = true;
      }
    };
    requestAnimationFrame(tick);
  }, 'E2E slow switch stream');

  await submitThreadPrompt(
    page,
    'E2E slow switch stream\nLine 2 multiline check\nLine 3 multiline check\nLine 4 multiline check',
  );

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('SWITCH_A_MID'),
      ),
    null,
    { timeout: 15_000 },
  );

  const transitionProbe = await page.evaluate(() => window.__kiteDraftTransitionProbe || null);
  if (
    !transitionProbe ||
    !transitionProbe.sawPromptInComposer ||
    !transitionProbe.sawUserBubble ||
    transitionProbe.blankGaps.length > 0 ||
    transitionProbe.upwardJumps.length > 0 ||
    transitionProbe.interactiveExitingHeroes > 0 ||
    transitionProbe.minBubbleTop === null ||
    transitionProbe.maxBubbleTop === null ||
    transitionProbe.maxBubbleTop - transitionProbe.minBubbleTop < 10
  ) {
    throw new Error(
      `Draft-to-conversation transition failed frame-0 continuity checks: ${JSON.stringify(transitionProbe)}`,
    );
  }

  const threadATitle = (
    await page.locator('.chat-thread-row--selected .chat-thread-row__title').first().innerText()
  ).trim();
  if (!threadATitle) {
    throw new Error('Could not resolve active Thread A sidebar title before switching threads.');
  }

  await captureArtifactScreenshot(page, artifactsDir, '03-thread-a-midstream-before-switch');

  // Switch away to a brand-new Thread B while Thread A continues streaming in the background.
  await openNewThreadFromHeader(page);
  await submitThreadPrompt(page, 'E2E fast switch B');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('SWITCH_B_OK'),
      ) && Boolean(document.querySelector('.chat-thread-header__status--idle')),
    null,
    { timeout: 15_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '04-thread-b-settled');

  const threadBTitle = (
    await page.locator('.chat-thread-row--selected .chat-thread-row__title').first().innerText()
  ).trim();

  // Switch back to Thread A in Sidebar and confirm delayed chunk + completion arrived cleanly.
  await switchToSidebarThread(page, threadATitle);

  await page.waitForFunction(
    () => {
      const text = Array.from(document.querySelectorAll('.chat-turn--assistant')).some(
        (el) =>
          (el.textContent || '').includes('SWITCH_A_MID') &&
          (el.textContent || '').includes('SWITCH_A_COMPLETE'),
      );
      const idleHeader = Boolean(document.querySelector('.chat-thread-header__status--idle'));
      return text && idleHeader;
    },
    null,
    { timeout: 15_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '05-thread-a-settled-after-switch');

  // Settling while viewing Thread A / B preserves each active thread's unread dot until an explicit user click.
  await page.waitForFunction(
    () => document.querySelectorAll('.chat-thread-row__dot--unread').length >= 2,
    null,
    { timeout: 10_000 },
  );

  // Explicitly select Thread B, then Thread A, to mark both read so they move into the Settled shelf.
  await switchToSidebarThread(page, threadBTitle);
  await switchToSidebarThread(page, threadATitle);

  const settledToggle = page.locator('.chat-rail__band--settled .chat-rail__settled-toggle').first();
  await settledToggle.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await settledToggle.getAttribute('aria-expanded')) === 'false') {
    await settledToggle.click();
  }

  // Finished threads in Settled sort newest-completed first (`resolveThreadCompletedTimestamp`):
  // Thread A ("E2E slow switch stream", 4500ms tail) finishes after Thread B ("E2E fast switch B", 100ms),
  // so Thread A must sit above Thread B in the expanded Settled shelf.
  const settledTitles = await page
    .locator('.chat-rail__band--settled .chat-thread-row .chat-thread-row__title')
    .allInnerTexts();
  const idxB = settledTitles.indexOf(threadBTitle);
  const idxA = settledTitles.indexOf(threadATitle);
  if (idxA === -1 || idxB === -1 || idxA >= idxB) {
    throw new Error(
      `Expected newest-completed Thread A (${JSON.stringify(threadATitle)}) above earlier-completed Thread B (${JSON.stringify(threadBTitle)}) after both settled, got: ${JSON.stringify(settledTitles)}`,
    );
  }

  // Measure live warm thread-switch click-to-DOM-paint latency between Thread B and Thread A.
  const warmSwitchSamplesMs = [];
  for (const [targetTitle, expectedSnippet] of [
    [threadBTitle, 'SWITCH_B_OK'],
    [threadATitle, 'SWITCH_A_COMPLETE'],
    [threadBTitle, 'SWITCH_B_OK'],
    [threadATitle, 'SWITCH_A_COMPLETE'],
  ]) {
    const t0 = Date.now();
    await switchToSidebarThread(page, targetTitle);
    await page.waitForFunction(
      (snippet) =>
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes(snippet),
        ),
      expectedSnippet,
      { timeout: 10_000 },
    );
    warmSwitchSamplesMs.push(Date.now() - t0);
  }
  const sortedWarm = [...warmSwitchSamplesMs].sort((a, b) => a - b);
  const warmMedianMs = sortedWarm[Math.floor(sortedWarm.length / 2)];
  console.log(`[THREAD-STREAM-01] Live warm thread-switch latency samples (ms): ${JSON.stringify(warmSwitchSamplesMs)}, median=${warmMedianMs}ms`);
  if (warmMedianMs > 1500) {
    throw new Error(`Warm thread switch latency regression: median ${warmMedianMs}ms > 1500ms (${JSON.stringify(warmSwitchSamplesMs)})`);
  }

  // Verify composer footer popovers (Model Picker + Permission Picker) open visibly at opacity=1
  // and remain interactive even when :root[data-window-throttled="true"] is active.
  await page.evaluate(() => {
    document.documentElement.dataset.windowThrottled = 'true';
  });
  try {
    const modelTrigger = page.locator('.chat-surface--thread .kite-composer-model-trigger').first();
    await modelTrigger.click();
    const modelCard = page.locator('.kite-model-picker-card').first();
    await modelCard.waitFor({ state: 'visible', timeout: 5_000 });
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.kite-model-picker-card');
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return Number(window.getComputedStyle(el).opacity) >= 0.99 && rect.width >= 200 && rect.height >= 120;
      },
      null,
      { timeout: 1_500 },
    );
    await page.keyboard.press('Escape');
    await modelCard.waitFor({ state: 'detached', timeout: 3_000 });

    const permTrigger = page.locator('.chat-surface--thread [data-testid="composer-permission-trigger"]').first();
    await permTrigger.click();
    const permMenu = page.locator('.kite-floating-card.kite-context-menu').first();
    await permMenu.waitFor({ state: 'visible', timeout: 5_000 });
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.kite-floating-card.kite-context-menu');
        return Boolean(el && Number(window.getComputedStyle(el).opacity) >= 0.99);
      },
      null,
      { timeout: 1_500 },
    );
    await page.keyboard.press('Escape');
    await permMenu.waitFor({ state: 'detached', timeout: 3_000 });
  } finally {
    await page.evaluate(() => {
      document.documentElement.dataset.windowThrottled = 'false';
    });
  }

  const driverCalls = await readDriverCallLog(sandbox);
  const claudeTurns = driverCalls.filter((c) => c.driver === 'claude' && !c.args.includes('--version'));
  if (claudeTurns.length < 3) {
    throw new Error(
      `Expected at least 3 fake claude CLI invocations (stream, switch-A, switch-B), got ${claudeTurns.length}`,
    );
  }

  for (const [tag, width, height] of [
    ['06-settled-1366x840', 1366, 840],
    ['07-settled-960x680', 960, 680],
  ]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
      '.titlebar',
      'section.chat-surface--thread',
      '.kite-composer-shell',
    ]);
    await assertNoSiblingOverlap(
      page.locator('.chat-surface--thread .kite-composer-footer button'),
      `Composer footer controls at ${tag}`,
      { minCount: 3 },
    );
    await captureArtifactScreenshot(page, artifactsDir, tag);
  }

  // Verify redesigned QueuedRunsControl recessed TopStrip live while a turn is running
  // (flush-docked inside .kite-composer-shell, solid hairline border, rest-hidden ghost actions,
  // hover reveal, edit/cancel flow, and 1366x840 + 960x680 captures).
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);
  await submitThreadPrompt(page, 'E2E queued strip run');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('QUEUE_HOST_STREAMING'),
      ),
    null,
    { timeout: 15_000 },
  );

  const composerTextarea = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
  for (const queuedText of [
    'Refactor queued tray into recessed top strip',
    'Verify light mode border contrast and hover icons',
  ]) {
    await composerTextarea.click();
    await composerTextarea.fill(queuedText);
    const queueBtn = page.locator('.chat-surface--thread button[aria-label="Queue"]').first();
    await assertVisibleAndClickableRect(queueBtn, `Queue button for "${queuedText}"`);
    await queueBtn.click();
  }

  const queueRegion = page
    .locator('.chat-surface--thread .kite-composer-shell section.queued-runs[data-slot="composer-top-strip"]')
    .first();
  await queueRegion.waitFor({ state: 'visible', timeout: 8_000 });
  await page.mouse.move(40, 40);
  await page.waitForTimeout(220);

  const restMetrics = await queueRegion.evaluate((stripEl) => {
    const shell = stripEl.closest('.kite-composer-shell');
    const main = shell?.querySelector('[data-slot="composer-main"]');
    const title = stripEl.querySelector('.queued-runs__title');
    const firstRow = stripEl.querySelector('.queued-runs__row');
    const firstActions = firstRow?.querySelector('.queued-runs__actions');
    const stripRect = stripEl.getBoundingClientRect();
    const mainRect = main?.getBoundingClientRect();
    const stripStyle = window.getComputedStyle(stripEl);
    const titleStyle = title ? window.getComputedStyle(title) : null;
    const actionsStyle = firstActions ? window.getComputedStyle(firstActions) : null;
    return {
      insideShell: Boolean(shell?.contains(stripEl)),
      seamGapPx: mainRect ? Math.abs(mainRect.top - stripRect.bottom) : 999,
      borderTopStyle: stripStyle.borderTopStyle,
      titleTransform: titleStyle?.textTransform ?? null,
      restActionsOpacity: actionsStyle ? Number(actionsStyle.opacity) : -1,
      rowCount: stripEl.querySelectorAll('.queued-runs__row').length,
    };
  });
  if (
    !restMetrics.insideShell ||
    restMetrics.seamGapPx > 2 ||
    restMetrics.borderTopStyle !== 'solid' ||
    restMetrics.titleTransform === 'uppercase' ||
    restMetrics.restActionsOpacity !== 0 ||
    restMetrics.rowCount !== 2
  ) {
    throw new Error(`QueuedRunsControl TopStrip rest contract failed: ${JSON.stringify(restMetrics)}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '08-queued-strip-rest-1366x840');

  const firstQueuedRow = queueRegion.locator('.queued-runs__row').first();
  await firstQueuedRow.hover();
  await page.waitForTimeout(180);
  const hoverActionsOpacity = await firstQueuedRow
    .locator('.queued-runs__actions')
    .evaluate((el) => Number(window.getComputedStyle(el).opacity));
  if (hoverActionsOpacity < 0.99) {
    throw new Error(`Expected ghost actions opacity=1 on row hover, got ${hoverActionsOpacity}`);
  }
  const sendNowBtn = firstQueuedRow.locator('button[aria-label="Send now"]');
  const editQueuedBtn = firstQueuedRow.locator('button[aria-label="Edit"]');
  const removeQueuedBtn = firstQueuedRow.locator('button[aria-label="Remove"]');
  await assertVisibleAndClickableRect(sendNowBtn, 'Queued row Send now ghost button');
  await assertVisibleAndClickableRect(editQueuedBtn, 'Queued row Edit ghost button');
  await assertVisibleAndClickableRect(removeQueuedBtn, 'Queued row Remove ghost button');
  await captureArtifactScreenshot(page, artifactsDir, '09-queued-strip-hover-1366x840');

  await editQueuedBtn.click();
  await page.waitForFunction(
    () => {
      const editingRow = document.querySelector('.queued-runs__row[data-editing="true"]');
      const ta = document.querySelector('.chat-surface--thread textarea.kite-composer-textarea');
      return Boolean(editingRow && ta && ta.value === 'Refactor queued tray into recessed top strip');
    },
    null,
    { timeout: 5_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '10-queued-strip-editing-1366x840');

  const cancelEditBtn = queueRegion.locator('.queued-runs__row[data-editing="true"] button', { hasText: 'Cancel' });
  await assertVisibleAndClickableRect(cancelEditBtn, 'Queued row Cancel edit button');
  await cancelEditBtn.click();
  await page.waitForFunction(
    () => !document.querySelector('.queued-runs__row[data-editing="true"]'),
    null,
    { timeout: 5_000 },
  );

  await page.setViewportSize({ width: 960, height: 680 });
  await page.mouse.move(40, 40);
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, '11-queued-strip-960x680', [
    '.kite-composer-shell',
    'section.queued-runs',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '11-queued-strip-960x680');

  // Clean up queued rows and stop the slow host turn cleanly
  for (let i = 0; i < 2; i += 1) {
    const row = queueRegion.locator('.queued-runs__row').first();
    await row.hover();
    await page.waitForTimeout(140);
    const removeBtn = row.locator('button[aria-label="Remove"]');
    await assertVisibleAndClickableRect(removeBtn, `Remove queued row ${i + 1}`);
    await removeBtn.click();
  }
  await queueRegion.waitFor({ state: 'detached', timeout: 5_000 });
  const stopBtn = page.locator('.chat-surface--thread button[aria-label="Interrupt"]').first();
  if (await stopBtn.isVisible().catch(() => false)) {
    await stopBtn.click();
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in THREAD-STREAM-01:\n${pageErrors.join('\n')}`);
  }
}
