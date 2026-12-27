import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  selectThreadProvider,
  submitThreadPrompt,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'COMPACTION-FLOW-01',
  title:
    'Verify subtle compaction divider, duplicate Working suppression, protected queue during compaction, and backend auto-drain on settle',
};

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'E2E queued during compaction',
      steps: [
        {
          delayMs: 180,
          textDelta: 'AFTER_COMPACT_DRAINED_OK',
        },
        {
          delayMs: 100,
          result: { status: 'SUCCESS', inputTokens: 10200, outputTokens: 24, durationSeconds: 0.3 },
        },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E compaction baseline',
      steps: [
        {
          delayMs: 120,
          rawLine: JSON.stringify({
            type: 'assistant',
            message: {
              usage: {
                input_tokens: 152000,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                output_tokens: 48,
              },
              content: [{ type: 'text', text: 'BASELINE_COMPACT_READY' }],
            },
          }),
        },
        {
          delayMs: 80,
          result: { status: 'SUCCESS', inputTokens: 152000, outputTokens: 48, durationSeconds: 0.2 },
        },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: '/compact',
      steps: [
        {
          delayMs: 3600,
          rawLine: JSON.stringify({
            type: 'system',
            subtype: 'compact_boundary',
            compact_metadata: {
              trigger: 'manual',
              pre_tokens: 152000,
              post_tokens: 9800,
            },
          }),
        },
        {
          delayMs: 120,
          result: { status: 'SUCCESS', inputTokens: 9800, outputTokens: 64, durationSeconds: 3.7 },
        },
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
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');

  // 1. Establish a realistic assistant turn above the compaction divider.
  await submitThreadPrompt(page, 'E2E compaction baseline');
  await page.locator('.chat-transcript', { hasText: 'BASELINE_COMPACT_READY' }).first().waitFor({
    state: 'visible',
    timeout: 20_000,
  });
  await page.waitForFunction(
    () => !document.querySelector('.chat-turn-activity'),
    null,
    { timeout: 15_000 },
  );

  // Force default follow-up to 'steer' to verify compaction still protects against destructive steer.
  await page.evaluate(() => {
    window.localStorage.setItem('kite_default_follow_up', 'steer');
    window.dispatchEvent(new CustomEvent('kite:default-follow-up', { detail: 'steer' }));
  });

  // 2. Trigger /compact and assert subtle running divider + zero duplicate Working status.
  const textarea = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
  await assertVisibleAndClickableRect(textarea, 'Composer textarea before /compact');
  await textarea.click();
  await textarea.fill('/compact');
  await page.keyboard.press('Enter');

  const runningDivider = page.locator('.compaction-divider[data-compaction-state="running"]').first();
  await runningDivider.waitFor({ state: 'visible', timeout: 15_000 });

  const duplicateWorkingCount = await page.locator('.chat-turn-activity').count();
  if (duplicateWorkingCount !== 0) {
    throw new Error(`Expected duplicate Working row to be suppressed while compacting, found ${duplicateWorkingCount}`);
  }

  // 3. Submit a follow-up with Ctrl+Enter (steer flip) while compaction is actively running.
  await textarea.click();
  await textarea.fill('E2E queued during compaction');
  await page.keyboard.press('Control+Enter');

  const queuedCard = page.locator('[data-slot="queued-runs-card"][data-compacting="true"]').first();
  await queuedCard.waitFor({ state: 'visible', timeout: 10_000 });

  const subtitleText = (await queuedCard.locator('.queued-runs__subtitle').textContent()) || '';
  if (!subtitleText.includes('Waiting for compaction to finish')) {
    throw new Error(`Expected waiting-for-compaction subtitle, got: "${subtitleText}"`);
  }
  const sendNowCount = await queuedCard.locator('button[aria-label="Send now"]').count();
  if (sendNowCount !== 0) {
    throw new Error(`Expected destructive Send now button to be hidden during compaction, found ${sendNowCount}`);
  }
  await assertVisibleAndClickableRect(
    queuedCard.locator('button[aria-label="Edit"]').first(),
    'Queued row Edit button during compaction',
  );
  await assertVisibleAndClickableRect(
    queuedCard.locator('button[aria-label="Remove"]').first(),
    'Queued row Remove button during compaction',
  );

  // Compaction must still be running (never cancelled or marked failed).
  const failedDuringQueue = await page.locator('.compaction-divider[data-compaction-state="failed"]').count();
  if (failedDuringQueue !== 0) {
    throw new Error('Compaction failed when follow-up was submitted during compaction');
  }

  await assertNoHorizontalOverflow(page, '1366x840 compacting + queued');
  await captureArtifactScreenshot(page, artifactsDir, '01-compacting-queued-1366x840');

  // 4. Wait for compaction to settle cleanly and auto-dispatch the waiting message.
  const compactedDivider = page.locator('.compaction-divider[data-compaction-state="compacted"]').first();
  await compactedDivider.waitFor({ state: 'visible', timeout: 20_000 });

  await page.locator('.chat-transcript', { hasText: 'AFTER_COMPACT_DRAINED_OK' }).first().waitFor({
    state: 'visible',
    timeout: 20_000,
  });
  await page.waitForFunction(
    () => !document.querySelector('[data-slot="queued-runs-card"]'),
    null,
    { timeout: 15_000 },
  );

  // Verify the compacted editorial divider stays visually subtle (<= 30px rendered height).
  const dividerMetrics = await compactedDivider.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    return {
      height: Math.round(r.height),
      marginTop: cs.marginTop,
      marginBottom: cs.marginBottom,
    };
  });
  if (dividerMetrics.height > 30) {
    throw new Error(
      `Expected subtle compaction divider height <= 30px, got ${dividerMetrics.height}px (${JSON.stringify(dividerMetrics)})`,
    );
  }

  await assertNoHorizontalOverflow(page, '1366x840 compacted + drained');
  await captureArtifactScreenshot(page, artifactsDir, '02-compacted-and-drained-1366x840');

  // 5. Compact viewport (960x680) check.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(250);
  await assertNoHorizontalOverflow(page, '960x680 compacted + drained');
  await captureArtifactScreenshot(page, artifactsDir, '03-compacted-compact-960x680');

  // 6. Light theme visual check at 1366x840.
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.waitForTimeout(250);
  await assertNoHorizontalOverflow(page, '1366x840 light compacted + drained');
  await captureArtifactScreenshot(page, artifactsDir, '04-compacted-light-1366x840');

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected page errors during compaction E2E: ${pageErrors.join(' | ')}`);
  }
}
