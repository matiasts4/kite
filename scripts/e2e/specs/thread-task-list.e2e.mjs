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
  id: 'THREAD-TASKS-01',
  title:
    'Verify unified collapsed ChatWorkGroup, single burst-anchored living task component, and responsive zero-overlap Thread HUD across wide, compact, and split panes',
};

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'E2E live task list HUD',
      steps: [
        {
          delayMs: 100,
          rawLine: JSON.stringify({
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'tu_read_1',
                  name: 'Read',
                  input: { file_path: 'src/protocol.ts' },
                },
              ],
            },
          }),
        },
        {
          delayMs: 60,
          rawLine: JSON.stringify({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tu_read_1',
                  content: 'export const protocol = 1;',
                },
              ],
            },
          }),
        },
        {
          delayMs: 120,
          rawLine: JSON.stringify({
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'tu_tasks_1',
                  name: 'TodoWrite',
                  input: {
                    todos: [
                      {
                        content: 'Inspect protocol frames',
                        status: 'in_progress',
                        activeForm: 'Inspecting protocol frames',
                      },
                      { content: 'Build responsive Thread HUD', status: 'pending' },
                      { content: 'Skip legacy fallback', status: 'pending' },
                      { content: 'Verify split pane geometry', status: 'pending' },
                    ],
                  },
                },
              ],
            },
          }),
        },
        {
          delayMs: 80,
          rawLine: JSON.stringify({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tu_tasks_1',
                  content: 'Task list updated',
                },
              ],
            },
          }),
        },
        {
          delayMs: 100,
          rawLine: JSON.stringify({
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'tu_cmd_1',
                  name: 'Bash',
                  input: { command: 'npx vitest run src/tasks.test.ts' },
                },
              ],
            },
          }),
        },
        {
          delayMs: 80,
          rawLine: JSON.stringify({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tu_cmd_1',
                  content: '1 passed',
                },
              ],
            },
          }),
        },
        {
          delayMs: 180,
          rawLine: JSON.stringify({
            type: 'assistant',
            message: {
              content: [
                {
                  type: 'tool_use',
                  id: 'tu_tasks_2',
                  name: 'TodoWrite',
                  input: {
                    todos: [
                      { content: 'Inspect protocol frames', status: 'completed' },
                      {
                        content: 'Build responsive Thread HUD',
                        status: 'in_progress',
                        activeForm: 'Building responsive Thread HUD',
                      },
                      { content: 'Skip legacy fallback', status: 'skipped' },
                      { content: 'Verify split pane geometry', status: 'pending' },
                    ],
                  },
                },
              ],
            },
          }),
        },
        {
          delayMs: 80,
          rawLine: JSON.stringify({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'tu_tasks_2',
                  content: 'Task list updated',
                },
              ],
            },
          }),
        },
        {
          delayMs: 120,
          textDelta:
            'TASKS_E2E_READY — Normalized live checklist and verified responsive top-right HUD behavior.',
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

async function assertHudZeroMessageOverlap(page, label) {
  const overlap = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="thread-hud-tasks"]');
    if (!card) return { missing: true };
    const cr = card.getBoundingClientRect();
    const msgEls = document.querySelectorAll(
      '.chat-user-row, .chat-assistant-row, .chat-task-row, .chat-work-entry, .chat-turn-rail__dots, .kite-composer-main, .changed-files-card',
    );
    const hits = [];
    for (const el of msgEls) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const horizOverlap = cr.left < r.right - 1 && cr.right > r.left + 1;
      const vertOverlap = cr.top < r.bottom - 1 && cr.bottom > r.top + 1;
      if (horizOverlap && vertOverlap) {
        hits.push({
          cls: String(el.className),
          card: { l: Math.round(cr.left), r: Math.round(cr.right), t: Math.round(cr.top), b: Math.round(cr.bottom) },
          target: { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) },
        });
      }
    }
    return { missing: false, hits };
  });
  if (overlap.missing) {
    throw new Error(`Thread HUD card missing during "${label}"`);
  }
  if (overlap.hits.length > 0) {
    throw new Error(
      `Thread HUD overlapped messages/rows/rail during "${label}": ${JSON.stringify(overlap.hits)}`,
    );
  }
}

async function assertDockedScrollbarAndComposerAlignment(page, label) {
  const check = await page.evaluate(() => {
    const body = document.querySelector('.chat-thread-layout__body');
    const transcript = document.querySelector('.chat-transcript');
    const column = document.querySelector('.chat-transcript__column');
    const composer = document.querySelector('.kite-composer-main');
    const card = document.querySelector('[data-testid="thread-hud-tasks"]');
    if (!body || !transcript || !column || !composer || !card) {
      return { ok: false, reason: 'missing layout elements' };
    }
    const br = body.getBoundingClientRect();
    const tr = transcript.getBoundingClientRect();
    const colR = column.getBoundingClientRect();
    const compR = composer.getBoundingClientRect();
    const cardR = card.getBoundingClientRect();

    const scrollbarRightDelta = Math.abs(tr.right - br.right);
    const cardRightClearance = br.right - cardR.right;
    const colCenterX = (colR.left + colR.right) / 2;
    const compCenterX = (compR.left + compR.right) / 2;
    const centerDelta = Math.abs(compCenterX - colCenterX);
    const composerClearsCard = compR.right <= cardR.left - 4;
    const columnClearsCard = colR.right <= cardR.left - 4;

    return {
      ok:
        scrollbarRightDelta <= 2 &&
        cardRightClearance >= 10 &&
        centerDelta <= 18 &&
        composerClearsCard &&
        columnClearsCard,
      scrollbarRightDelta: Math.round(scrollbarRightDelta),
      cardRightClearance: Math.round(cardRightClearance),
      centerDelta: Math.round(centerDelta),
      composerClearsCard,
      columnClearsCard,
      body: { l: Math.round(br.left), r: Math.round(br.right) },
      transcript: { l: Math.round(tr.left), r: Math.round(tr.right) },
      column: { l: Math.round(colR.left), r: Math.round(colR.right) },
      composer: { l: Math.round(compR.left), r: Math.round(compR.right) },
      card: { l: Math.round(cardR.left), r: Math.round(cardR.right) },
    };
  });
  if (!check.ok) {
    throw new Error(`Docked scrollbar/composer alignment failed for "${label}": ${JSON.stringify(check)}`);
  }
}

async function assertPopoverContainedInPane(page, label) {
  const check = await page.evaluate(() => {
    const popover = document.querySelector('[data-testid="thread-hud-tasks-popover"]');
    if (!popover) return { ok: false, reason: 'popover missing' };
    const pane = popover.closest('.chat-thread-layout__body');
    if (!pane) return { ok: false, reason: 'pane body missing' };
    const pr = popover.getBoundingClientRect();
    const br = pane.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fitsPane =
      pr.left >= br.left - 2 &&
      pr.right <= br.right + 2 &&
      pr.top >= br.top - 2 &&
      pr.bottom <= br.bottom + 2;
    const fitsViewport =
      pr.left >= -1 && pr.right <= vw + 1 && pr.top >= -1 && pr.bottom <= vh + 1;
    return {
      ok: fitsPane && fitsViewport && pr.width > 120 && pr.height > 60,
      fitsPane,
      fitsViewport,
      popover: { l: Math.round(pr.left), r: Math.round(pr.right), t: Math.round(pr.top), b: Math.round(pr.bottom) },
      pane: { l: Math.round(br.left), r: Math.round(br.right), t: Math.round(br.top), b: Math.round(br.bottom) },
      viewport: { vw, vh },
    };
  });
  if (!check.ok) {
    throw new Error(`Thread HUD popover containment failed for "${label}": ${JSON.stringify(check)}`);
  }
}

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

  await page.setViewportSize({ width: 1366, height: 840 });
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'E2E live task list HUD');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('TASKS_E2E_READY'),
      ),
    null,
    { timeout: 20_000 },
  );

  // 1. Verify unified collapsed ChatWorkGroup (no burst split from mid-burst task updates or commands)
  //    and single relocated living 1-line task component with inline full-list toggle.
  const workGroups = page.locator('.chat-work-group');
  await workGroups.first().waitFor({ state: 'visible', timeout: 10_000 });
  const workGroupCount = await workGroups.count();
  if (workGroupCount !== 1) {
    throw new Error(`Expected 1 unified collapsed ChatWorkGroup, got ${workGroupCount}`);
  }
  const standaloneCount = await page.locator('.chat-work-entry[data-standalone="true"]').count();
  if (standaloneCount !== 0) {
    throw new Error(`Expected 0 standalone work entries outside ChatWorkGroup, got ${standaloneCount}`);
  }

  const timelineRows = page.locator('[data-testid="chat-task-timeline-row"]');
  await timelineRows.first().waitFor({ state: 'visible', timeout: 10_000 });
  const rowCount = await timelineRows.count();
  if (rowCount !== 1) {
    throw new Error(`Expected 1 surviving relocated living task row (superseded row hidden), got ${rowCount}`);
  }
  const latestRow = timelineRows.first();
  const diffClutterCount = await latestRow.locator('[data-testid="chat-task-row-diffs"]').count();
  if (diffClutterCount !== 0) {
    throw new Error(`Expected strictly 1-line collapsed living task row with zero diff list clutter, got ${diffClutterCount}`);
  }
  const latestText = (await latestRow.textContent()) || '';
  if (!latestText.includes('2/4') || !latestText.includes('Building responsive Thread HUD')) {
    throw new Error(`Unexpected latest living task row text: ${latestText}`);
  }
  // Confirm living task row is anchored below the unified ChatWorkGroup
  const orderOk = await page.evaluate(() => {
    const wg = document.querySelector('.chat-work-group');
    const tr = document.querySelector('[data-testid="chat-task-timeline-row"]');
    if (!wg || !tr) return false;
    return Boolean(wg.compareDocumentPosition(tr) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  if (!orderOk) {
    throw new Error('Expected living task component to anchor immediately below the unified ChatWorkGroup');
  }

  const latestTrigger = latestRow.locator('button.chat-task-row__trigger');
  await assertVisibleAndClickableRect(latestTrigger, 'Latest living task-list toggle');
  await captureArtifactScreenshot(page, artifactsDir, 'thread-task-living-collapsed-wide');
  await latestTrigger.click();
  await latestRow.locator('[data-testid="chat-task-row-full"]').waitFor({ state: 'visible', timeout: 5_000 });

  // 2. Verify wide viewport (1366x840) docked Thread HUD: open by default with ZERO overlap, and collapses cleanly.
  const hudTrigger = page.locator('[data-testid="thread-hud-tasks-trigger"]').first();
  await assertVisibleAndClickableRect(hudTrigger, 'Thread HUD tasks trigger (1366x840)');
  const hudCount = await page.locator('[data-testid="thread-hud-tasks-count"]').first().textContent();
  if (hudCount?.trim() !== '2/4') {
    throw new Error(`Expected HUD count "2/4", got ${JSON.stringify(hudCount)}`);
  }
  await page.locator('[data-testid="thread-hud-tasks-popover"]').waitFor({ state: 'visible', timeout: 5_000 });
  await assertHudZeroMessageOverlap(page, 'wide 1366x840 docked open');
  await assertDockedScrollbarAndComposerAlignment(page, 'wide 1366x840 docked open');
  await assertPopoverContainedInPane(page, 'wide 1366x840 docked open');
  await assertNoHorizontalOverflow(page, 'wide 1366x840 docked open');
  await captureArtifactScreenshot(page, artifactsDir, 'thread-task-hud-wide-open');

  // Collapse docked card cleanly -> calm header card with zero overlap & aligned composer/scrollbar.
  await hudTrigger.click();
  await page.locator('[data-testid="thread-hud-tasks-popover"]').waitFor({ state: 'hidden', timeout: 5_000 });
  await assertHudZeroMessageOverlap(page, 'wide 1366x840 docked collapsed');
  await assertDockedScrollbarAndComposerAlignment(page, 'wide 1366x840 docked collapsed');
  await assertNoHorizontalOverflow(page, 'wide 1366x840 docked collapsed');
  await captureArtifactScreenshot(page, artifactsDir, 'thread-task-hud-wide-collapsed');

  // 3. Verify compact viewport (960x680): in-flow zero-overlap strip + contained popover.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(250);
  await assertVisibleAndClickableRect(hudTrigger, 'Thread HUD tasks trigger (960x680)');
  await assertHudZeroMessageOverlap(page, 'compact 960x680 collapsed');
  await assertNoHorizontalOverflow(page, 'compact 960x680 collapsed');

  await hudTrigger.click();
  await page.locator('[data-testid="thread-hud-tasks-popover"]').waitFor({ state: 'visible', timeout: 5_000 });
  await assertPopoverContainedInPane(page, 'compact 960x680 open');
  await captureArtifactScreenshot(page, artifactsDir, 'thread-task-hud-compact-960x680');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="thread-hud-tasks-popover"]').waitFor({ state: 'hidden', timeout: 5_000 });

  // 4. Verify split-pane narrow mode (vertical split at 960x680 -> ~360px pane): compact chip + zero overlap + edge-to-edge popover.
  const splitMenuBtn = page.locator('[data-testid="thread-split-menu-btn"]').first();
  if (await splitMenuBtn.isVisible().catch(() => false)) {
    await splitMenuBtn.click();
    const splitRightItem = page.locator('[role="menuitem"]', { hasText: /Split right/i }).first();
    await assertVisibleAndClickableRect(splitRightItem, 'Split right menu item');
    await splitRightItem.click();
    await page.waitForTimeout(300);

    await assertVisibleAndClickableRect(hudTrigger, 'Thread HUD tasks trigger (split pane)');
    await assertHudZeroMessageOverlap(page, 'split pane collapsed');
    await assertNoHorizontalOverflow(page, 'split pane collapsed');

    await hudTrigger.click();
    await page.locator('[data-testid="thread-hud-tasks-popover"]').waitFor({ state: 'visible', timeout: 5_000 });
    await assertPopoverContainedInPane(page, 'split pane open');
    await captureArtifactScreenshot(page, artifactsDir, 'thread-task-hud-split-pane');
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during THREAD-TASKS-01: ${pageErrors.join(' | ')}`);
  }
}
