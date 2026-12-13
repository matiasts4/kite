import fs from 'node:fs/promises';
import path from 'node:path';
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
  switchToSidebarThread,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'SHOW-CANVAS-01',
  title:
    'Verify Interactive Show Canvas official Mod in RightDock, Sidebar projection, inline Chat card, live IPC upsert/answer round-trip, and 1366x840 / 960x680 visual layout',
};

const SEEDED_THREAD_ID = 'show-thread-alpha';

// Minimal valid 1x1 PNG (RGBA) for local prototype screenshot E2E verification.
const SAMPLE_PROTOTYPE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const SAMPLE_PROTOTYPE_HTML = [
  '<!doctype html><html><head><meta charset="utf-8"><style>',
  'body{margin:0;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;padding:32px;}',
  '.shell{max-width:1120px;margin:0 auto;display:grid;gap:20px;}',
  '.hero{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:24px;}',
  '.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;}',
  '.card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:18px;}',
  '.kpi{font-size:28px;font-weight:700;color:#38bdf8;margin-top:8px;}',
  '</style></head><body><div class="shell">',
  '<div class="hero"><h1 style="margin:0 0 8px">Quota Policy Console</h1><p style="margin:0;color:#94a3b8">Sandboxed interactive UI prototype rendered inside Kite Show.</p></div>',
  '<div class="grid"><div class="card"><div>Daily Cap</div><div class="kpi">100k req</div></div><div class="card"><div>P99 Latency</div><div class="kpi">42 ms</div></div><div class="card"><div>Error Rate</div><div class="kpi">0.08%</div></div></div>',
  '</div></body></html>',
].join('');

function buildSeededState(workspaceDir) {
  const baseTs = 1791770000000;
  return {
    workspaces: [
      {
        id: 'ws-show',
        displayName: 'Quota API',
        createdAtUnixMs: baseTs,
        lastOpenedAtUnixMs: baseTs,
        pinned: false,
        available: true,
      },
    ],
    paths: {
      'ws-show': workspaceDir,
    },
    threads: [
      {
        schemaVersion: 1,
        id: SEEDED_THREAD_ID,
        revision: 'rev-show-1',
        title: 'Daily quotas rollout analysis',
        workspaceId: 'ws-show',
        provider: 'claude',
        model: 'Automatic',
        effort: 'medium',
        mode: 'agent',
        plan: false,
        status: 'idle',
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: baseTs + 10_000,
        updatedAtUnixMs: baseTs + 20_000,
        items: [
          {
            id: 'u-show-1',
            kind: 'user',
            text: 'Analyze daily quota refusals and draw the rollout plan beside our chat.',
            createdAtUnixMs: baseTs + 10_000,
          },
          {
            id: 't-show-1',
            kind: 'tool',
            toolName: 'kite_show',
            title: 'kite_show',
            status: 'completed',
            streaming: false,
            detail: JSON.stringify({
              pane: 'quota-telemetry',
              title: 'Quota rollout telemetry',
              blocks: [
                { type: 'stats', title: 'Figures', items: [] },
                { type: 'chart', title: 'API calls per hour', kind: 'area' },
                { type: 'table', title: 'Top tenants' },
                { type: 'choice', title: 'Next rollout step', prompt: 'Pick policy', options: [] },
              ],
            }),
            text: 'Opened the quota-telemetry view in Show Canvas.',
            createdAtUnixMs: baseTs + 15_000,
          },
          {
            id: 'a-show-1',
            kind: 'assistant',
            text: 'I drew the refusal trend, tenant breakdown, and rollout decision card in Show beside this conversation.',
            createdAtUnixMs: baseTs + 20_000,
          },
        ],
      },
    ],
    lastProvider: 'claude',
    revision: 1,
  };
}

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, { rules: [] });
    const stitchDir = path.join(sandbox.workspaceDir, '.stitch');
    await fs.mkdir(stitchDir, { recursive: true });
    await fs.writeFile(path.join(stitchDir, 'quota-console.html'), SAMPLE_PROTOTYPE_HTML, 'utf8');
    await fs.writeFile(
      path.join(stitchDir, 'quota-console.png'),
      Buffer.from(SAMPLE_PROTOTYPE_PNG_BASE64, 'base64')
    );
    const seededState = JSON.stringify(buildSeededState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
      await fs.writeFile(path.join(dir, 'routines.json'), '[]', 'utf8');
    }
  },
};

async function waitForDockSettled(page, timeoutMs = 4_000) {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="app-browser-sidebar"]');
      if (!el) return false;
      return el.getAttribute('data-dock-motion') === 'open';
    },
    null,
    { timeout: timeoutMs }
  );
}

async function ensureRightDockOpen(page) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  if (await dock.isVisible().catch(() => false)) {
    await waitForDockSettled(page);
    return dock;
  }
  const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
  await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
  await toggleBtn.click();
  await dock.waitFor({ state: 'visible', timeout: 10_000 });
  await waitForDockSettled(page);
  return dock;
}

async function openShowTabViaNewTabMenu(page) {
  await ensureRightDockOpen(page);

  const tabSelect = page.locator('.side-panel-tab[data-kind="show"] button.side-panel-tab__select');
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Show tab');
    await tabSelect.click();
    await page.waitForTimeout(180);
    return;
  }

  const newTabBtn = page
    .locator('[data-testid="app-browser-sidebar"] button[aria-label="New tab"]')
    .first();
  await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const menu = page.locator('[role="menu"][aria-label="New tab"]');
  await menu.waitFor({ state: 'visible', timeout: 6_000 });
  const showItem = menu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Show$/ }) })
    .first();
  await assertVisibleAndClickableRect(showItem, 'New tab menu -> Show item');
  await showItem.click();
  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(180);
}

async function assertShowFillsRightDock(page, label) {
  const ratioInfo = await page.evaluate(() => {
    const dockPage = document.querySelector('.app-browser-sidebar__page');
    const panel = document.querySelector('[data-testid="show-panel"]');
    if (!dockPage || !panel) return null;
    const p = dockPage.getBoundingClientRect();
    const el = panel.getBoundingClientRect();
    return { pageW: p.width, elW: el.width, ratio: p.width > 0 ? el.width / p.width : 0 };
  });
  if (!ratioInfo || ratioInfo.ratio < 0.95) {
    throw new Error(`${label}: ShowPanel did not fill RightDock width: ${JSON.stringify(ratioInfo)}`);
  }
}

export async function run({ page, sandbox, artifactsDir }) {
  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(260);

  // Switch into Thread Mode and select our seeded thread with its real threadId & inline Show card
  await enterActiveThreadComposer(page);
  await switchToSidebarThread(page, 'Daily quotas rollout analysis');

  const inlineCard = page.locator('[data-testid="show-inline-card"]').first();
  await inlineCard.waitFor({ state: 'visible', timeout: 10_000 });

  // 1. Open Show via real New tab menu and assert clean empty state + full-width RightDock fill
  await openShowTabViaNewTabMenu(page);
  const showPanel = page.locator('[data-testid="show-panel"]').first();
  await showPanel.waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('[data-testid="show-panel-empty"]').first().waitFor({ state: 'visible', timeout: 6_000 });
  await assertShowFillsRightDock(page, 'Show empty state');
  await assertNoHorizontalOverflow(page, 'Show empty state (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-show-empty-1366x840');

  // 2. Populate rich Data & Interactive view via real Rust Tauri IPC show_upsert_view (raw MCP wire schema!)
  const dataUpsert = await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    return invoke('show_upsert_view', {
      input: {
        threadId: tid,
        pane: 'quota-telemetry',
        title: 'Quota rollout telemetry',
        placement: 'right',
        blocks: [
          {
            type: 'stats',
            title: 'Figures',
            items: [
              {
                label: 'Calls refused',
                value: '1.2k',
                delta: '-38%',
                good: true,
                spark: [82, 74, 71, 63, 58, 49, 44],
              },
              {
                label: 'Accounts over',
                value: 14,
                delta: '+3',
                good: false,
                spark: [6, 7, 8, 9, 10, 12, 14],
              },
              {
                label: 'p95 latency',
                value: '118 ms',
                delta: '-6%',
                good: true,
                spark: [142, 138, 134, 129, 125, 121, 118],
              },
            ],
          },
          {
            type: 'chart',
            title: 'API calls per hour',
            kind: 'area',
            columns: ['hour', 'allowed', 'refused'],
            rows: [
              ['08h', 1240, 140],
              ['10h', 1510, 110],
              ['12h', 1680, 92],
              ['14h', 1890, 74],
              ['16h', 1760, 61],
              ['18h', 1940, 48],
            ],
          },
          {
            type: 'table',
            title: 'Top tenants',
            columns: ['Org', 'Plan', 'Usage', 'Status'],
            rows: [
              ['Acme Corp', 'Enterprise', 9420, 'Healthy'],
              ['Northwind', 'Growth', 8110, 'Near limit'],
              ['Fabrikam', 'Starter', 4320, 'Healthy'],
            ],
          },
          {
            type: 'choice',
            title: 'Next rollout step',
            prompt: 'Which rate-limit policy should apply to Growth accounts?',
            options: [
              { label: 'Soft burst (10% headroom)', preview: 'Allows short spikes with Retry-After warning' },
              { label: 'Hard 429 cutoff', preview: 'Immediate 429 response once daily quota is reached' },
            ],
          },
        ],
      },
    });
  }, SEEDED_THREAD_ID);

  if (!dataUpsert?.view?.pane) {
    throw new Error(`show_upsert_view did not return view: ${JSON.stringify(dataUpsert)}`);
  }

  await page.locator('[data-testid="show-stats-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-chart-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-table-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-choice-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  // Wait for any startup routine toast ("Orion finished") at bottom-right to auto-dismiss cleanly
  await page.getByText('Orion finished').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.getByText('Daily Project Health Check').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(240);

  await assertShowFillsRightDock(page, 'Show data blocks view');
  await assertNoHorizontalOverflow(page, 'Show data blocks view (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-show-data-blocks-1366x840');

  // Click option 1 on Choice block and verify Rust round-trip locks the receipt
  const firstChoiceOption = page.locator('[data-testid="show-choice-block"] button.show-choice__option').first();
  await firstChoiceOption.scrollIntoViewIfNeeded();
  await page.getByText('Orion finished').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.getByText('Daily Project Health Check').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    if (body) body.scrollTop = body.scrollHeight;
  });
  await page.waitForTimeout(180);
  await assertVisibleAndClickableRect(firstChoiceOption, 'Show Choice option 1');
  await firstChoiceOption.click();
  const choiceReceipt = page.locator('[data-testid="show-choice-block"] .show-receipt').first();
  await choiceReceipt.waitFor({
    state: 'visible',
    timeout: 8_000,
  });
  await choiceReceipt.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    if (body) body.scrollTop = body.scrollHeight;
  });
  await page.waitForTimeout(180);
  await captureArtifactScreenshot(page, artifactsDir, '02b-show-table-choice-1366x840');

  // 2b. Switch chart mode on the fly (Área -> Barras) and upsert v2 on same pane to exercise Version History
  await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    if (body) body.scrollTop = 0;
  });
  await page.waitForTimeout(140);
  const barModeBtn = page.locator('[data-testid="show-chart-mode-bar"]').first();
  await barModeBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await barModeBtn.click();
  await page.waitForTimeout(140);

  await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    return invoke('show_upsert_view', {
      input: {
        threadId: tid,
        pane: 'quota-telemetry',
        title: 'Quota rollout telemetry (v2)',
        placement: 'right',
        blocks: [
          {
            type: 'stats',
            title: 'Rollout KPIs · Post-tuning',
            items: [
              { label: 'p99 latency', value: '128 ms', delta: '-44%', good: true, spark: [240, 210, 185, 160, 142, 128] },
              { label: '429 rate', value: '0.18%', delta: '-0.24%', good: true, spark: [0.42, 0.36, 0.29, 0.24, 0.2, 0.18] },
              { label: 'Active tenants', value: 49, delta: '+4', good: true, spark: [40, 42, 44, 46, 48, 49] },
              { label: 'Cache hit', value: '96.1%', delta: '+2.3%', good: true, spark: [91, 92, 93.5, 94.4, 95.3, 96.1] },
            ],
          },
          {
            type: 'chart',
            kind: 'bar',
            title: 'Requests vs Refused (v2)',
            unit: 'req',
            columns: ['day', 'allowed', 'refused'],
            rows: [
              ['Mon', 11200, 14],
              ['Tue', 12900, 11],
              ['Wed', 14100, 9],
              ['Thu', 15300, 7],
              ['Fri', 16400, 6],
            ],
          },
        ],
      },
    });
  }, SEEDED_THREAD_ID);

  await page.locator('[data-testid="show-version-switcher"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  const v1Pill = page.locator('[data-testid="show-version-pill-1"]').first();
  await v1Pill.waitFor({ state: 'visible', timeout: 5_000 });
  await v1Pill.click();
  await page.locator('[data-testid="show-historical-banner"]').first().waitFor({ state: 'visible', timeout: 6_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Show version history snapshot (1366x840)', [
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02c-show-version-history-1366x840');

  const returnLatestBtn = page.locator('[data-testid="show-version-return-latest"]').first();
  await returnLatestBtn.click();
  await page.locator('[data-testid="show-historical-banner"]').first().waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(140);

  // 3. Populate Blueprint + Diff + Log Approval Gate + Confirm view
  await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    return invoke('show_upsert_view', {
      input: {
        threadId: tid,
        pane: 'quota-plan',
        title: 'Daily quotas for the acme API',
        placement: 'right',
        blocks: [
          {
            type: 'blueprint',
            title: 'Daily quotas for the acme API',
            text: [
              '---',
              'title: Daily quotas for the acme API',
              '---',
              'flowchart TD',
              '  A[Read the plan limit] --> B[Count calls per org]',
              '  B --> C{Over the limit?}',
              '  C -->|no| D[Serve the call]',
              '  C -->|yes| E[Refuse with 429]',
              '  E --> F[Banner in the dashboard]',
              '  class A,B,C,D done',
              '  class E active',
            ].join('\n'),
          },
          {
            type: 'diff',
            title: 'Quota handler patch',
            patch: [
              'diff --git a/src/quota.ts b/src/quota.ts',
              '--- a/src/quota.ts',
              '+++ b/src/quota.ts',
              '@@ -10,4 +10,5 @@ export function checkQuota(used: number, limit: number) {',
              '   const remaining = Math.max(0, limit - used);',
              '-  return { ok: remaining > 0 };',
              '+  const retryAfterSec = remaining === 0 ? 3600 : 0;',
              '+  return { ok: remaining > 0, remaining, retryAfterSec };',
              ' }',
            ].join('\n'),
          },
          {
            type: 'log',
            title: 'Live worker tail',
            command: 'echo quota-worker-healthy',
            every: 30,
            lines: 20,
          },
          {
            type: 'confirm',
            title: 'Enable enforcement',
            summary: 'Roll out strict `429 Retry-After` enforcement to staging?',
            consequence: 'Clients exceeding daily limits will receive HTTP 429 with a 1h retry header.',
            confirm_label: 'Enable in staging',
          },
        ],
      },
    });
  }, SEEDED_THREAD_ID);

  await page.locator('[data-testid="show-blueprint-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-diff-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-log-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="show-confirm-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(240);

  // Verify Log block starts gated behind explicit user approval
  await page
    .locator('[data-testid="show-log-block"] button', { hasText: /Approve|Aprobar/i })
    .first()
    .waitFor({ state: 'visible', timeout: 5_000 });

  // Verify body auto-scrolled back to top on new pane focus so Blueprint header/legend/progress are in view
  const topScroll = await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    return body ? body.scrollTop : -1;
  });
  if (topScroll > 8) {
    throw new Error(`Expected ShowPanel body to reset scrollTop to top on view switch, got ${topScroll}`);
  }

  // Click a blueprint node button and assert the inline Change-Request Composer opens cleanly
  const blueprintNode = page.locator('[data-testid="show-blueprint-block"] .show-diagram__node-btn').first();
  await blueprintNode.waitFor({ state: 'visible', timeout: 5_000 });
  await blueprintNode.click();
  const blueprintComposer = page.locator('[data-testid="show-blueprint-composer"]').first();
  await blueprintComposer.waitFor({
    state: 'visible',
    timeout: 5_000,
  });
  await blueprintComposer.scrollIntoViewIfNeeded();
  await page.waitForTimeout(180);

  await assertShowFillsRightDock(page, 'Show blueprint & composer view');
  await assertNoHorizontalOverflow(page, 'Show blueprint & composer view (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03-show-blueprint-composer-1366x840');

  // Open Focus Stage fullscreen overlay ("Ampliar") and verify spacious framing + Esc dismissal
  const expandStageBtn = page.locator('[data-testid="show-expand-stage-btn"]').first();
  await expandStageBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await expandStageBtn.click();
  const stageOverlay = page.locator('[data-testid="show-stage-overlay"]');
  await stageOverlay.waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, 'Show Focus Stage overlay (1366x840)', [
    '[data-testid="show-stage-overlay"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03c-show-focus-stage-1366x840');
  await page.keyboard.press('Escape');
  await stageOverlay.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(140);

  // Scroll to frame Diff header/toolbar + Log Approval Gate + Confirm callout cleanly
  await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    const diff = document.querySelector('[data-testid="show-diff-block"]');
    if (body && diff) {
      const bodyRect = body.getBoundingClientRect();
      const diffRect = diff.getBoundingClientRect();
      body.scrollTop = Math.max(0, body.scrollTop + (diffRect.top - bodyRect.top) - 24);
    } else if (body) {
      body.scrollTop = body.scrollHeight;
    }
  });
  await page.waitForTimeout(180);
  await captureArtifactScreenshot(page, artifactsDir, '03b-show-diff-log-confirm-1366x840');

  // Reset scroll to top before compact 960x680 check so Blueprint fit & tab wrap are clearly verified
  await page.evaluate(() => {
    const body = document.querySelector('.show-panel__body');
    if (body) body.scrollTop = 0;
  });

  // 3c. Upsert a sandboxed `prototype` block (confined local HTML + PNG screenshot + choice) and verify
  //     strict iframe sandbox, Live/Screenshot/HTML mode toggles, Desktop/Tablet/Mobile viewport scaling,
  //     round-trip feedback submission, and zero overflow at 1366x840 & 960x680
  const prototypeHtmlPath = path.join(sandbox.workspaceDir, '.stitch', 'quota-console.html');
  const prototypePngPath = path.join(sandbox.workspaceDir, '.stitch', 'quota-console.png');
  await page.evaluate(
    async ({ tid, htmlPath, screenshotPath }) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      await invoke('show_upsert_view', {
        input: {
          threadId: tid,
          pane: 'ui-prototype',
          title: 'Quota Console Prototype',
          placement: 'right',
          blocks: [
            {
              type: 'prototype',
              title: 'Variant A — High Contrast Dashboard',
              htmlPath,
              screenshotPath,
              viewport: 'desktop',
              width: 1280,
              height: 760,
              caption: 'Interactive sandboxed HTML prototype preview',
              source: 'local',
              variantLabel: 'Variant A',
              screenId: 'screen-quota-v1',
              allowExternalAssets: false,
            },
            {
              type: 'choice',
              title: 'Approve prototype',
              prompt: 'Pick the direction to implement',
              options: [
                {
                  label: 'Variant A — High Contrast Dashboard',
                  preview: 'Keep KPI grid and dark header',
                },
                {
                  label: 'Request denser layout',
                  preview: 'Compact cards for narrow viewports',
                },
              ],
            },
          ],
        },
      });
    },
    { tid: SEEDED_THREAD_ID, htmlPath: prototypeHtmlPath, screenshotPath: prototypePngPath }
  );

  const prototypeBlock = page.locator('[data-testid="show-prototype-block"]').first();
  await prototypeBlock.waitFor({ state: 'visible', timeout: 8_000 });
  const protoIframe = page.locator('[data-testid="show-prototype-iframe"]').first();
  await protoIframe.waitFor({ state: 'visible', timeout: 8_000 });
  const sandboxAttr = await protoIframe.getAttribute('sandbox');
  if (sandboxAttr !== 'allow-scripts') {
    throw new Error(`Expected prototype iframe sandbox="allow-scripts", got "${sandboxAttr}"`);
  }
  const referrerAttr = await protoIframe.getAttribute('referrerpolicy');
  if (referrerAttr !== 'no-referrer') {
    throw new Error(`Expected prototype iframe referrerpolicy="no-referrer", got "${referrerAttr}"`);
  }

  // Toggle Mobile, Tablet, and Desktop viewport presets with zero overflow
  for (const vp of ['mobile', 'tablet', 'desktop']) {
    await page.locator(`[data-testid="show-prototype-vp-${vp}"]`).first().click();
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, `Show prototype viewport ${vp} (1366x840)`, [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="show-panel"]',
      '[data-testid="show-prototype-block"]',
    ]);
  }

  // Exercise Screenshot and HTML modes, then restore Live mode
  await page.locator('[data-testid="show-prototype-mode-screenshot"]').first().click();
  const protoScreenshot = page.locator('[data-testid="show-prototype-screenshot"]').first();
  await protoScreenshot.waitFor({ state: 'visible', timeout: 6_000 });
  const screenshotLoaded = await protoScreenshot.evaluate(
    (img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0
  );
  if (!screenshotLoaded) {
    throw new Error('Expected prototype screenshot image to load with naturalWidth > 0');
  }

  await page.locator('[data-testid="show-prototype-mode-html"]').first().click();
  const protoHtmlView = page.locator('[data-testid="show-prototype-html-view"]').first();
  await protoHtmlView.waitFor({ state: 'visible', timeout: 4_000 });
  const htmlCodeText = (await protoHtmlView.textContent()) ?? '';
  if (!htmlCodeText.includes('Quota Policy Console')) {
    throw new Error('Expected prototype HTML code view to contain local prototype markup');
  }

  await page.locator('[data-testid="show-prototype-mode-live"]').first().click();
  await protoIframe.waitFor({ state: 'visible', timeout: 4_000 });

  // Open inline feedback composer, capture screenshot, then submit round-trip feedback
  await page.locator('[data-testid="show-prototype-feedback-toggle"]').first().click();
  const protoFeedbackInput = page.locator('[data-testid="show-prototype-feedback-input"]').first();
  await protoFeedbackInput.waitFor({ state: 'visible', timeout: 4_000 });
  await protoFeedbackInput.fill('Tighten top hero padding and widen KPI spacing');

  await assertShowFillsRightDock(page, 'Show prototype block view');
  await assertNoHorizontalOverflow(page, 'Show prototype view (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="show-panel"]',
    '[data-testid="show-prototype-block"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03d-show-prototype-1366x840');

  await page.locator('[data-testid="show-prototype-feedback-send"]').first().click();
  await protoFeedbackInput.waitFor({ state: 'hidden', timeout: 6_000 });

  // Verify optional Official Plugin Catalog exposes google-stitch as uninstalled by default (decoupled)
  const stitchCatalogCheck = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const res = await invoke('plugin_catalog_fetch', { request: {} });
    const entries = Array.isArray(res?.entries) ? res.entries : [];
    const stitch = entries.find((e) => e.id === 'google-stitch' || e.name === 'google-stitch');
    return {
      sourceIds: (res?.sources ?? []).map((s) => s.id),
      hasStitch: Boolean(stitch),
      installed: stitch?.installed ?? null,
    };
  });
  if (!stitchCatalogCheck.hasStitch || stitchCatalogCheck.installed !== false) {
    throw new Error(
      `Expected optional google-stitch entry (installed=false) in official catalog, got: ${JSON.stringify(stitchCatalogCheck)}`
    );
  }

  // 4. Compact viewport check (960x680)
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await assertNoHorizontalOverflow(page, 'Show panel compact (960x680)', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-show-compact-960x680');

  // 5. Enable Show Mod in sidebar region and verify compact ShowSidebarWidget renders at 1366x840
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.evaluate(() => {
    const state = {
      enabledById: {
        show: { enabled: true, region: 'sidebar' },
      },
    };
    localStorage.setItem('kite.regionModsState.v1', JSON.stringify(state));
    window.dispatchEvent(new CustomEvent('kite:region-mods-changed', { detail: { state } }));
  });
  await page.locator('[data-testid="show-sidebar-widget"]').first().waitFor({
    state: 'visible',
    timeout: 8_000,
  });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, 'Show sidebar widget (1366x840)', [
    '[data-testid="sidebar-mod-strip"]',
    '[data-testid="show-sidebar-widget"]',
    '[data-testid="show-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '05-show-sidebar-projection-1366x840');

  // Clean up test views & reset sidebar mod state
  await page.evaluate(async (tid) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke('show_delete_view', { threadId: tid, pane: 'quota-telemetry' }).catch(() => {});
    await invoke('show_delete_view', { threadId: tid, pane: 'quota-plan' }).catch(() => {});
    await invoke('show_delete_view', { threadId: tid, pane: 'ui-prototype' }).catch(() => {});
    localStorage.removeItem('kite.regionModsState.v1');
    window.dispatchEvent(
      new CustomEvent('kite:region-mods-changed', { detail: { state: { enabledById: {} } } })
    );
  }, SEEDED_THREAD_ID);
}
