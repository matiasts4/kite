import path from 'node:path';
import fs from 'node:fs';
import {
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox, readDriverCallLog } from '../fake-driver/setup.mjs';
import { resolveDesktopBinary } from '../launch-desktop.mjs';
import {
  closeRightDockIfOpen,
  enterActiveThreadComposer,
  openNewThreadFromHeader,
  openSubagentsRightDockTab,
  selectThreadProvider,
  submitThreadPrompt,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'ORCH-E2E-01',
  title: 'Verify real parallel subagents, Swarm coordination, and non-zero child failure propagation',
};

const SCENARIO = {
  rules: [
    // ORCH-SUB-01 parent: spawns two parallel child threads via real `kite dispatch run --via thread`
    {
      driver: 'claude',
      promptIncludes: 'E2E parallel subagents',
      steps: [
        { delayMs: 120, textDelta: 'Delegating parallel tasks to two subagents... ' },
        {
          execParallel: [
            {
              args: [
                'dispatch',
                'run',
                '--via',
                'thread',
                '--provider',
                'claude',
                '--role',
                'Worker Alpha',
                '--workspace',
                'inherit',
                '--wait',
                'Subtask Alpha E2E',
              ],
            },
            {
              args: [
                'dispatch',
                'run',
                '--via',
                'thread',
                '--provider',
                'claude',
                '--role',
                'Worker Beta',
                '--workspace',
                'inherit',
                '--wait',
                'Subtask Beta E2E',
              ],
            },
          ],
        },
        { delayMs: 80, textDelta: 'Both parallel subagents completed cleanly.' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Subtask Alpha E2E',
      steps: [
        { delayMs: 200, textDelta: 'Alpha working... ' },
        { delayMs: 2200, textDelta: 'Alpha deliverable complete.' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Subtask Beta E2E',
      steps: [
        { delayMs: 250, textDelta: 'Beta working... ' },
        { delayMs: 2400, textDelta: 'Beta deliverable complete.' },
      ],
    },

    // ORCH-SWARM-01 parent: creates swarm board + workers via real `kite dispatch swarm`
    {
      driver: 'claude',
      promptIncludes: '[Swarm Coordinator Wakeup',
      steps: [
        { delayMs: 50, textDelta: 'Coordinator reviewed worker posts.' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'E2E swarm board test',
      steps: [
        { delayMs: 100, textDelta: 'Coordinating swarm board... ' },
        { exec: { args: ['dispatch', 'swarm', 'title', 'E2E Release Swarm'], emitTool: true } },
        {
          execParallel: [
            {
              emitTool: true,
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'scout',
                '--provider',
                'claude',
                '--role',
                'Scout',
                '--workspace',
                'inherit',
                '--brief',
                'Swarm Scout task',
              ],
            },
            {
              emitTool: true,
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'verifier',
                '--provider',
                'claude',
                '--role',
                'Verifier',
                '--workspace',
                'inherit',
                '--brief',
                'Swarm Verifier task',
              ],
            },
          ],
        },
        { delayMs: 1200 },
        {
          exec: {
            args: ['dispatch', 'swarm', 'channel', 'create', 'qa', '--topic', 'QA checks'],
            emitTool: true,
          },
        },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'view',
              '--json',
              '{"version":1,"as_of_seq":3,"headline":"E2E Release Swarm Ready","workstreams":[{"id":"ws-1","title":"Scout Audit","owners":["scout"],"state":"done"}]}',
              '--html',
              '<div><h3>E2E Custom Overview</h3></div>',
            ],
            emitTool: true,
          },
        },
        { exec: { args: ['dispatch', 'swarm', 'status'], emitTool: true } },
        { textDelta: 'Swarm board synchronized.' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Swarm Scout task',
      steps: [
        { delayMs: 250, textDelta: 'Scout audit ready.' },
        { exec: { args: ['dispatch', 'swarm', 'post', '@coordinator Scout audit complete'], allowNonZero: true } },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Swarm Verifier task',
      steps: [
        { delayMs: 350, textDelta: 'Verifier check ready.' },
        { exec: { args: ['dispatch', 'swarm', 'post', '@coordinator Verifier checks complete'], allowNonZero: true } },
      ],
    },

    // ORCH-FAIL-01 parent: spawns a crashing child subagent to assert non-hanging failure visibility
    {
      driver: 'claude',
      promptIncludes: 'E2E failing child check',
      steps: [
        { delayMs: 100, textDelta: 'Spawning failing child task... ' },
        {
          exec: {
            emitTool: true,
            args: [
              'dispatch',
              'run',
              '--via',
              'thread',
              '--provider',
              'claude',
              '--role',
              'Crasher Worker',
              '--workspace',
              'inherit',
              '--wait',
              'Crash child task',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 100, textDelta: 'Observed child crash exit cleanly.' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Crash child task',
      steps: [
        { delayMs: 350, stderr: 'E2E simulated fatal child crash\n', exitCode: 1 },
      ],
    },
  ],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
    const desktopBin = resolveDesktopBinary();
    const kiteCli = path.join(path.dirname(desktopBin), process.platform === 'win32' ? 'kite.exe' : 'kite');
    if (fs.existsSync(kiteCli)) {
      sandbox.env.KITE_DISPATCH_BIN = kiteCli;
    }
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

  // 1. ORCH-SUB-01: Parallel subagents visible in transcript & RightDock -> running -> completed.
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'E2E parallel subagents');

  // Open RightDock Subagents tab first so we reliably catch running -> settled state even if children finish fast.
  await page.waitForFunction(
    () => {
      const text = document.body.innerText || '';
      return (
        Boolean(document.querySelector('[data-testid="subagent-disclosure-group"]')) ||
        (text.includes('Worker Alpha') && text.includes('Worker Beta'))
      );
    },
    null,
    { timeout: 20_000 },
  );

  const disclosureToggle = page.locator('[data-testid="subagent-disclosure-group"] button.chat-subagent-group__toggle').first();
  if (await disclosureToggle.isVisible().catch(() => false)) {
    if ((await disclosureToggle.getAttribute('aria-expanded')) === 'false') {
      await disclosureToggle.click();
    }
  }

  await openSubagentsRightDockTab(page);
  const subagentsToggle = page.locator('[data-testid="all-threads-subagents-toggle"]').first();
  await subagentsToggle.waitFor({ state: 'visible', timeout: 10_000 });
  const initialExpanded = await subagentsToggle.getAttribute('aria-expanded');
  if (initialExpanded !== 'false') {
    throw new Error(`Expected All Threads subagents to start collapsed (aria-expanded="false"), got "${initialExpanded}"`);
  }
  const initialCardCount = await page.locator('[data-testid="subagent-run-card"]').count();
  if (initialCardCount !== 0) {
    throw new Error(`Expected 0 subagent-run-card elements while collapsed by default, got ${initialCardCount}`);
  }
  const topLevelCards = await page.locator('[data-testid="all-threads-agent-card"]').allTextContents();
  if (topLevelCards.some((t) => t.includes('Worker Alpha') || t.includes('Worker Beta'))) {
    throw new Error(`Running child subagent threads leaked as top-level cards in All Threads: ${JSON.stringify(topLevelCards)}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '01-subagents-running-or-settling');

  // Expand on demand to fetch only this thread's subagents and inspect live/completed cards.
  await assertVisibleAndClickableRect(subagentsToggle, 'All Threads subagents expand toggle');
  await subagentsToggle.click();
  await page.waitForSelector('[data-testid="subagent-run-card"]', { timeout: 10_000 });

  // Ensure both parallel cards settle to completed state with zero hung running state.
  await page.waitForFunction(
    () => {
      const parentDone = Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('Both parallel subagents completed cleanly.'),
      );
      const runCards = Array.from(document.querySelectorAll('[data-testid="subagent-run-card"]'));
      const bothVisible =
        runCards.some((el) => (el.textContent || '').includes('Worker Alpha')) &&
        runCards.some((el) => (el.textContent || '').includes('Worker Beta'));
      const anyStillRunning = runCards.some((el) =>
        Boolean(
          el.querySelector('[data-testid="agent-status-indicator"][data-status="running"], .subagent-dot--running'),
        ) ||
        Array.from(el.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === 'Stop'),
      );
      return parentDone && bothVisible && !anyStillRunning;
    },
    null,
    { timeout: 25_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '02-subagents-completed');

  // Drill into first subagent card and verify SubagentInspectorHeader lineage + readonly footer, plus 960x680 compact layout.
  const firstInspectBtn = page.locator('[data-testid="subagent-run-card"] button.subagent-run-card__trigger').first();
  await assertVisibleAndClickableRect(firstInspectBtn, 'First subagent run card trigger');
  await firstInspectBtn.click();
  await page.waitForSelector('[data-testid="subagent-readonly-footer"]', { timeout: 10_000 });
  await captureArtifactScreenshot(page, artifactsDir, '02b-subagent-detail-inspector');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForSelector('[data-testid="subagent-readonly-footer"]', { timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '02c-subagents-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });

  await closeRightDockIfOpen(page);

  // 2. ORCH-SWARM-01: Cross-provider /swarm slash command + 5-tab Swarm Board parity.
  await openNewThreadFromHeader(page);
  const composerTextarea = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
  await assertVisibleAndClickableRect(composerTextarea, 'Composer textarea before /swarm check');
  await composerTextarea.click();
  await composerTextarea.fill('/swarm');
  await page.waitForFunction(
    () => {
      const menu = document.querySelector('.composer-command-menu');
      return Boolean(menu && (menu.textContent || '').includes('/swarm'));
    },
    null,
    { timeout: 5_000 },
  );
  await composerTextarea.fill('');
  await submitThreadPrompt(page, 'E2E swarm board test');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('Swarm board synchronized.'),
      ) && Boolean(document.querySelector('button.chat-swarm-card')),
    null,
    { timeout: 25_000 },
  );

  const swarmInspectBtn = page.locator('button.chat-swarm-card').last();
  await swarmInspectBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(swarmInspectBtn, 'Swarm card Inspect Board button');
  await swarmInspectBtn.click();

  await page.waitForFunction(
    () => {
      const dock = document.querySelector('.app-browser-sidebar__page');
      if (!dock) return false;
      const dockText = dock.textContent || '';
      const idleHeader = Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]'));
      return (
        idleHeader &&
        dockText.includes('E2E Release Swarm') &&
        Boolean(dock.querySelector('[data-testid="swarm-board-inspector"]'))
      );
    },
    null,
    { timeout: 20_000 },
  );

  // Graph tab (default on Swarm open): verify Pack Territory map & replay controls.
  await page.waitForSelector('[data-testid="swarm-activity-graph"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="swarm-territory-map"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="swarm-graph-controls"]', { timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '03-swarm-graph-default');

  // Overview tab: verify sandboxed iframe & Plain view toggle.
  const overviewTab = page.locator('[data-testid="swarm-tab-overview"]');
  await assertVisibleAndClickableRect(overviewTab, 'Swarm Overview tab');
  await overviewTab.click();
  await page.waitForSelector('[data-testid="swarm-overview-tab"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="swarm-overview-iframe"]', { timeout: 10_000 });
  const overviewFrameHeading = page
    .frameLocator('[data-testid="swarm-overview-iframe"]')
    .getByText('E2E Custom Overview');
  await overviewFrameHeading.waitFor({ state: 'visible', timeout: 10_000 });
  const headingColor = await overviewFrameHeading.evaluate((el) => getComputedStyle(el).color);
  const rgbMatch = headingColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!rgbMatch || (Number(rgbMatch[1]) + Number(rgbMatch[2]) + Number(rgbMatch[3])) / 3 < 140) {
    throw new Error(`Expected light legible text inside Swarm Overview iframe, got color=${headingColor}`);
  }
  await page
    .waitForFunction(
      () => {
        const frame = document.querySelector('[data-testid="swarm-overview-iframe"]');
        return Boolean(frame && frame instanceof HTMLIFrameElement && frame.style.height);
      },
      null,
      { timeout: 5_000 },
    )
    .catch(() => {});
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await captureArtifactScreenshot(page, artifactsDir, '03-swarm-overview-live');

  const plainToggle = page.locator('[data-testid="swarm-overview-plain-toggle"]');
  await assertVisibleAndClickableRect(plainToggle, 'Swarm Overview Plain view toggle');
  await plainToggle.click();
  await page.waitForFunction(
    () => {
      const ov = document.querySelector('[data-testid="swarm-overview-tab"]');
      const text = ov?.textContent || '';
      return text.includes('E2E Release Swarm Ready') && text.includes('Scout Audit');
    },
    null,
    { timeout: 5_000 },
  );

  // Board Feed tab: verify #qa channel chip, real search filter, and posts from scout & verifier.
  const feedTab = page.locator('[data-testid="swarm-tab-feed"]');
  await assertVisibleAndClickableRect(feedTab, 'Swarm Board Feed tab');
  await feedTab.click();
  await page.waitForFunction(
    () => {
      const dock = document.querySelector('[data-testid="swarm-board-inspector"]');
      const text = dock?.textContent || '';
      return text.includes('#qa') && text.includes('scout') && text.includes('verifier');
    },
    null,
    { timeout: 10_000 },
  );
  const boardSearch = page.locator('[data-testid="swarm-board-search"]');
  await boardSearch.fill('Scout audit');
  await page.waitForFunction(
    () => {
      const feed = document.querySelector('[data-testid="swarm-board-inspector"]');
      return Boolean(feed && (feed.textContent || '').includes('Scout audit complete'));
    },
    null,
    { timeout: 5_000 },
  );
  await boardSearch.fill('');
  await captureArtifactScreenshot(page, artifactsDir, '03a-swarm-board-live');

  // Graph tab -> Mentions view: verify SVG topology, replay controls, and GIF export control.
  const graphTab = page.locator('[data-testid="swarm-tab-graph"]');
  await assertVisibleAndClickableRect(graphTab, 'Swarm Graph tab');
  await graphTab.click();
  const mentionsBtn = page.locator('[data-testid="swarm-graph-view-mentions"]');
  await assertVisibleAndClickableRect(mentionsBtn, 'Swarm Graph Mentions toggle');
  await mentionsBtn.click();
  await page.waitForSelector('[data-testid="swarm-topology-svg"]', { timeout: 10_000 });
  await page.waitForSelector('[data-testid="swarm-graph-controls"]', { timeout: 5_000 });
  await page.waitForSelector('[data-testid="swarm-graph-export-gif"]', { timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '03b-swarm-activity-graph');

  // Members tab: verify scout & verifier member cards and Open Thread action.
  const membersTab = page.locator('[data-testid="swarm-tab-members"]');
  await assertVisibleAndClickableRect(membersTab, 'Swarm Members tab');
  await membersTab.click();
  await page.waitForSelector('[data-testid="swarm-member-card-scout"]', { timeout: 5_000 });
  await page.waitForSelector('[data-testid="swarm-member-card-verifier"]', { timeout: 5_000 });
  await page.waitForSelector('[data-testid="swarm-member-open-thread-scout"]', { timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '03c-swarm-roster');

  // Raw tab: verify members.json & view.json raw payloads.
  const rawTab = page.locator('[data-testid="swarm-tab-raw"]');
  await assertVisibleAndClickableRect(rawTab, 'Swarm Raw tab');
  await rawTab.click();
  await page.waitForSelector('[data-testid="swarm-raw-tab"]', { timeout: 5_000 });
  const rawViewBtn = page.locator('[data-testid="swarm-raw-tab-view"]');
  await rawViewBtn.click();
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="swarm-raw-content"]')?.textContent || '').includes('E2E Release Swarm Ready'),
    null,
    { timeout: 5_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '03d-swarm-raw');

  await closeRightDockIfOpen(page);

  // 3. ORCH-FAIL-01: Failing child exits non-zero and collapses into a discreet non-red disclosure (never hung running).
  await openNewThreadFromHeader(page);
  await submitThreadPrompt(page, 'E2E failing child check');

  await page.waitForFunction(
    () => {
      const text = document.body.innerText || '';
      const hasRole = text.includes('Crasher Worker');
      const hasDisclosure = Boolean(document.querySelector('[data-testid="subagent-failed-disclosure"]'));
      const parentDone = Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('Observed child crash exit cleanly.'),
      );
      const idleHeader = Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]'));
      return hasRole && hasDisclosure && parentDone && idleHeader;
    },
    null,
    { timeout: 25_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '04-orchestration-child-failed');

  const failedDisclosureToggle = page.locator('[data-testid="subagent-failed-disclosure"] .chat-subagent-failed-disclosure__toggle').last();
  await assertVisibleAndClickableRect(failedDisclosureToggle, 'Failed subagent discreet disclosure toggle');
  await failedDisclosureToggle.click();

  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector(
          '.chat-subagent-row.chat-subagent-row--failed, .chat-subagent-card.chat-subagent-card--failed',
        ),
      ),
    null,
    { timeout: 10_000 },
  );

  // Verify zero red (--danger-ink) tinting on both the discreet disclosure and the expanded failed card.
  const redCheck = await page.evaluate(() => {
    const isReddish = (rgb) => {
      const m = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i.exec(rgb || '');
      if (!m) return false;
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      return r >= 180 && r - Math.max(g, b) >= 60;
    };
    const toggle = document.querySelector('[data-testid="subagent-failed-disclosure"] .chat-subagent-failed-disclosure__toggle');
    const card = document.querySelector(
      '.chat-subagent-row.chat-subagent-row--failed, .chat-subagent-card.chat-subagent-card--failed',
    );
    const state = document.querySelector(
      '.chat-subagent-row__state--failed, .chat-subagent-card__state--failed',
    );
    const samples = [
      toggle && ['toggle.color', getComputedStyle(toggle).color],
      toggle && ['toggle.border', getComputedStyle(toggle).borderColor],
      card && ['card.border', getComputedStyle(card).borderColor],
      card && ['card.bg', getComputedStyle(card).backgroundColor],
      state && ['state.color', getComputedStyle(state).color],
    ].filter(Boolean);
    return samples.filter(([, val]) => isReddish(val));
  });
  if (redCheck.length > 0) {
    throw new Error(`Expected non-red neutral styling on failed subagent disclosure/card, found reddish values: ${JSON.stringify(redCheck)}`);
  }

  await captureArtifactScreenshot(page, artifactsDir, '04b-orchestration-child-failed-expanded');

  // Cross-check real backend call logs from the sandboxed driver.
  const driverCalls = await readDriverCallLog(sandbox);
  const distinctThreadAddresses = new Set(
    driverCalls.map((c) => c.kiteThreadId || c.kiteAddress).filter(Boolean),
  );
  if (distinctThreadAddresses.size < 8) {
    throw new Error(
      `Expected >= 8 distinct parent+child thread dispatches (3 parents + 5 children), observed ${distinctThreadAddresses.size}`,
    );
  }
  const childPrompts = [
    'Subtask Alpha E2E',
    'Subtask Beta E2E',
    'Swarm Scout task',
    'Swarm Verifier task',
    'Crash child task',
  ];
  for (const needle of childPrompts) {
    const matched = driverCalls.some(
      (c) =>
        (typeof c.prompt === 'string' && c.prompt.includes(needle)) ||
        (Array.isArray(c.args) && c.args.some((arg) => String(arg).includes(needle))),
    );
    if (!matched) {
      throw new Error(`Expected driver invocation log for child prompt "${needle}"`);
    }
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in ORCH-E2E-01:\n${pageErrors.join('\n')}`);
  }
}
