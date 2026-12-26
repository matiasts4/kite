import http from 'node:http';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const id = 'REMOTE-VPS-SETTINGS-POLISH-01';
export const title =
  'Verify Remote VPS header zero-overlap & glass parity, Providers Pricing & Context Economy semantic layouts, Browser/Economy switch knobs, Chat neutral selection, Kite Harness zero vertical voids, and instant Settings tab hydration at 1366x840 and 960x680';
export const meta = { id, title };

async function assertSwitchKnobsVisible(page, rootSelector, minSwitches, label) {
  const result = await page.evaluate(
    ({ sel }) => {
      const root = document.querySelector(sel);
      if (!root) return { found: false, switches: 0, missingKnobs: [] };
      const switches = Array.from(root.querySelectorAll('button.ui-switch'));
      const missingKnobs = [];
      for (const btn of switches) {
        const knob = btn.querySelector('.ui-switch__knob');
        if (!knob) {
          missingKnobs.push(btn.getAttribute('data-testid') || btn.getAttribute('aria-label') || 'unnamed-switch');
          continue;
        }
        const rect = knob.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          missingKnobs.push(`${btn.getAttribute('data-testid') || 'switch'}(0x0)`);
        }
      }
      return { found: true, switches: switches.length, missingKnobs };
    },
    { sel: rootSelector }
  );

  if (!result.found) {
    throw new Error(`[${label}] Root selector not found: ${rootSelector}`);
  }
  if (result.switches < minSwitches) {
    throw new Error(`[${label}] Expected at least ${minSwitches} switches, found ${result.switches}`);
  }
  if (result.missingKnobs.length > 0) {
    throw new Error(`[${label}] Switches missing visible .ui-switch__knob: ${result.missingKnobs.join(', ')}`);
  }
}

async function assertNoRectOverlapBetween(page, selectorA, selectorB, label) {
  const overlap = await page.evaluate(
    ({ aSel, bSel }) => {
      const a = document.querySelector(aSel);
      const b = document.querySelector(bSel);
      if (!a || !b) return { missing: !a ? aSel : bSel };
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const xOverlap = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const yOverlap = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      return {
        missing: null,
        overlaps: xOverlap > 2 && yOverlap > 2,
        xOverlap: Math.round(xOverlap),
        yOverlap: Math.round(yOverlap),
        ra: { l: Math.round(ra.left), t: Math.round(ra.top), r: Math.round(ra.right), b: Math.round(ra.bottom) },
        rb: { l: Math.round(rb.left), t: Math.round(rb.top), r: Math.round(rb.right), b: Math.round(rb.bottom) },
      };
    },
    { aSel: selectorA, bSel: selectorB }
  );

  if (overlap.missing) {
    throw new Error(`[${label}] Missing element for overlap check: ${overlap.missing}`);
  }
  if (overlap.overlaps) {
    throw new Error(
      `[${label}] Bounding boxes overlap (dx=${overlap.xOverlap}px, dy=${overlap.yOverlap}px): ${JSON.stringify(overlap)}`
    );
  }
}

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Open Settings via genuine Sidebar Footer click.
  const settingsBtn = page
    .locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]')
    .first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();

  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 25_000 });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });

  // Allow eager background prewarm a brief moment to settle so warm switches are verifiable.
  await page.waitForTimeout(350);

  // 2. S2 — Providers & Accounts: ModelPricingSection + ContextEconomySection.
  const quotasNavBtn = dialog.locator('button[data-settings-nav="quotas"]');
  await assertVisibleAndClickableRect(quotasNavBtn, 'Settings nav tab "quotas"');
  await quotasNavBtn.click();

  const quotasPane = dialog.locator('section.application-settings-pane[data-settings-tab="quotas"]');
  await quotasPane.waitFor({ state: 'visible', timeout: 10_000 });

  const pricingSection = quotasPane.locator('[data-testid="settings-model-pricing"]');
  await pricingSection.scrollIntoViewIfNeeded();
  await pricingSection.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(150);

  await assertNoHorizontalOverflow(page, 'Settings Providers ModelPricing (1366x840)', [
    '.application-settings-pane',
    '[data-testid="settings-model-pricing"]',
  ]);
  await assertNoSiblingOverlap(
    pricingSection.locator('[data-testid^="settings-pricing-preset-"]'),
    'ModelPricing preset buttons',
    { minCount: 6 }
  );
  await assertNoSiblingOverlap(
    pricingSection.locator('.pricing-field'),
    'ModelPricing form fields',
    { minCount: 5 }
  );
  await captureArtifactScreenshot(page, artifactsDir, '01-settings-providers-pricing-1366x840');

  const economySection = quotasPane.locator('[data-testid="settings-context-economy"]');
  await economySection.scrollIntoViewIfNeeded();
  await economySection.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(150);

  await assertNoHorizontalOverflow(page, 'Settings Providers ContextEconomy (1366x840)', [
    '.application-settings-pane',
    '[data-testid="settings-context-economy"]',
  ]);
  await assertSwitchKnobsVisible(page, '[data-testid="settings-context-economy"]', 6, 'ContextEconomySection switches');
  await assertNoSiblingOverlap(
    economySection.locator('.ui-card__row.settings-row'),
    'ContextEconomy stacked rows',
    { minCount: 6 }
  );
  await assertNoSiblingOverlap(
    economySection.locator('[data-testid^="ctx-economy-env-facts-"]'),
    'ContextEconomy EnvFacts segmented options',
    { minCount: 3 }
  );
  await assertNoSiblingOverlap(
    economySection.locator('[data-testid^="ctx-economy-tool-prune-"]'),
    'ContextEconomy ToolPrune segmented options',
    { minCount: 3 }
  );
  await captureArtifactScreenshot(page, artifactsDir, '02-settings-providers-economy-1366x840');

  // 3. S2 bonus — BrowserTab switch knobs.
  const browserNavBtn = dialog.locator('button[data-settings-nav="browser"]');
  await assertVisibleAndClickableRect(browserNavBtn, 'Settings nav tab "browser"');
  await browserNavBtn.click();
  const browserPane = dialog.locator('section.application-settings-pane[data-settings-tab="browser"]');
  await browserPane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(150);
  await assertSwitchKnobsVisible(page, 'section.application-settings-pane[data-settings-tab="browser"]', 3, 'BrowserTab switches');

  // 4. S3 — Chat Settings neutral selection (no full-row blue wash).
  const chatNavBtn = dialog.locator('button[data-settings-nav="chat"]');
  await assertVisibleAndClickableRect(chatNavBtn, 'Settings nav tab "chat"');
  await chatNavBtn.click();
  const chatPane = dialog.locator('section.application-settings-pane[data-settings-tab="chat"]');
  await chatPane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(150);

  const chatSelectionStyle = await page.evaluate(() => {
    const selectedRow = document.querySelector(
      'section.application-settings-pane[data-settings-tab="chat"] .settings-choice-row.is-selected'
    );
    if (!selectedRow) return null;
    const bg = getComputedStyle(selectedRow).backgroundColor;
    const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    const r = match ? Number(match[1]) : 0;
    const g = match ? Number(match[2]) : 0;
    const b = match ? Number(match[3]) : 0;
    return { bg, r, g, b, blueDelta: b - r };
  });
  if (!chatSelectionStyle) {
    throw new Error('Expected a selected .settings-choice-row in ChatSettingsTab');
  }
  if (chatSelectionStyle.blueDelta > 25) {
    throw new Error(
      `Expected neutral selection surface on Chat .settings-choice-row.is-selected without blue wash, got ${JSON.stringify(chatSelectionStyle)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-settings-chat-neutral-1366x840');

  // 4b. Auto-archive inactive chats controls (toggle ON -> Custom 10 days -> preview -> Archived chats modal -> toggle OFF).
  const autoArchiveSwitch = chatPane.locator('[data-testid="auto-archive-enabled-switch"]');
  await autoArchiveSwitch.scrollIntoViewIfNeeded();
  await autoArchiveSwitch.waitFor({ state: 'visible', timeout: 8_000 });
  if ((await autoArchiveSwitch.getAttribute('aria-checked')) !== 'false') {
    throw new Error('Expected chat auto-archive to default to disabled (aria-checked="false")');
  }
  await autoArchiveSwitch.click();
  const autoArchiveDaysRow = chatPane.locator('[data-testid="auto-archive-days-row"]');
  await autoArchiveDaysRow.waitFor({ state: 'visible', timeout: 8_000 });
  await autoArchiveDaysRow.locator('button').first().click();
  await page.locator('.select-menu__row[role="option"]').filter({ hasText: /^Custom/i }).first().click();
  const customDaysInput = chatPane.locator('[data-testid="auto-archive-custom-days-input"]');
  await customDaysInput.waitFor({ state: 'visible', timeout: 8_000 });
  await customDaysInput.fill('10');
  await customDaysInput.blur();
  await page.waitForTimeout(250);
  await chatPane.locator('[data-testid="auto-archive-actions-row"]').scrollIntoViewIfNeeded();
  await assertNoSiblingOverlap(
    chatPane.locator('[data-testid="auto-archive-actions-row"] .settings-row__control--actions > button'),
    'Auto-Archive action buttons (1366x840)',
    { minCount: 2 }
  );
  await assertNoHorizontalOverflow(page, 'Settings Chat Auto-Archive (1366x840)', [
    '.application-settings-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03b-settings-chat-auto-archive-1366x840');

  const openArchivedBtn = chatPane.locator('[data-testid="auto-archive-open-modal-btn"]');
  await openArchivedBtn.click();
  const archivedSearchInput = page.locator('.archived-chats__search-input');
  await archivedSearchInput.waitFor({ state: 'visible', timeout: 8_000 });
  await page.keyboard.press('Escape');
  await archivedSearchInput.waitFor({ state: 'hidden', timeout: 8_000 });
  await autoArchiveSwitch.click();
  await autoArchiveDaysRow.waitFor({ state: 'hidden', timeout: 8_000 });

  // 5. S4 — Kite Harness & External Hosts: verify ZERO dead ~150px vertical voids.
  const subagentsNavBtn = dialog.locator('button[data-settings-nav="subagents"]');
  await assertVisibleAndClickableRect(subagentsNavBtn, 'Settings nav tab "subagents"');
  await subagentsNavBtn.click();
  const subagentsPane = dialog.locator('section.application-settings-pane[data-settings-tab="subagents"]');
  await subagentsPane.waitFor({ state: 'visible', timeout: 10_000 });

  const harnessSection = subagentsPane.locator('[data-testid="harness-settings-section"]');
  await harnessSection.scrollIntoViewIfNeeded();
  await harnessSection.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(200);

  const harnessGaps = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="harness-settings-section"]');
    if (!root) return null;
    const subsections = Array.from(root.querySelectorAll('.harness-subsection'));
    return subsections
      .map((sub, idx) => {
        const copy = sub.querySelector(':scope > .settings-row__copy');
        if (!copy) return null;
        const next = copy.nextElementSibling;
        if (!next) return null;
        const cr = copy.getBoundingClientRect();
        const nr = next.getBoundingClientRect();
        return {
          idx,
          copyHeight: Math.round(cr.height),
          gapPx: Math.round(nr.top - cr.bottom),
        };
      })
      .filter(Boolean);
  });

  if (!harnessGaps || harnessGaps.length < 3) {
    throw new Error(`Expected >= 3 .harness-subsection copy blocks, got ${JSON.stringify(harnessGaps)}`);
  }
  for (const item of harnessGaps) {
    if (item.copyHeight > 110 || item.gapPx > 40) {
      throw new Error(
        `Dead vertical void detected in HarnessSection subsection #${item.idx}: ${JSON.stringify(item)}`
      );
    }
  }
  await captureArtifactScreenshot(page, artifactsDir, '04-settings-harness-compact-1366x840');

  // 6. S5 — Instant zero-flash tab round-trip (no SettingsTabFallback shimmer on warm switches).
  const fallbackCount = await page.evaluate(async () => {
    let seenFallback = 0;
    const observer = new MutationObserver(() => {
      if (document.querySelector('.settings-tab-fallback')) {
        seenFallback += 1;
      }
    });
    const dialogEl = document.querySelector('div[role="dialog"][aria-labelledby="settings-heading"]');
    if (dialogEl) observer.observe(dialogEl, { childList: true, subtree: true });

    const tabs = ['general', 'quotas', 'chat', 'browser', 'subagents', 'remote'];
    for (const tabId of tabs) {
      const btn = document.querySelector(`button[data-settings-nav="${tabId}"]`);
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 80));
    }
    observer.disconnect();
    return seenFallback;
  });
  if (fallbackCount > 0) {
    throw new Error(`Expected 0 SettingsTabFallback flashes during warm tab switches, saw ${fallbackCount}`);
  }

  // Close Settings modal cleanly.
  const closeBtn = dialog.locator('.settings-modal-close').first();
  await assertVisibleAndClickableRect(closeBtn, 'Settings modal close button');
  await closeBtn.click();
  await backdrop.waitFor({ state: 'hidden', timeout: 8_000 });

  // 7. S1 — Remote VPS Workspace header zero-overlap & frosted glass island parity (1366x840 + 960x680).
  const mockRemoteServer = http.createServer((req, res) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath === '/api/v1/health') {
      const payload = JSON.stringify({
        ok: true,
        protocol: 'kite-remote/v1',
        appVersion: '0.1.135',
        hostName: 'ubuntu-vps',
        pairingActive: false,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
      res.end(payload);
      return;
    }
    if (urlPath === '/api/v1/session') {
      const payload = JSON.stringify({ ok: true, deviceId: 'dev-e2e-1' });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
      res.end(payload);
      return;
    }
    const notFound = JSON.stringify({ error: 'not found' });
    res.writeHead(404, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(notFound) });
    res.end(notFound);
  });

  await new Promise((resolve) => mockRemoteServer.listen(0, '127.0.0.1', resolve));
  const addr = mockRemoteServer.address();
  const mockPort = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const addedNode = await page.evaluate(async (port) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      return invoke('remote_node_add', {
        name: 'Ubuntu VPS',
        baseUrl: `http://127.0.0.1:${port}`,
        deviceToken: 'e2e-test-token',
      });
    }, mockPort);
    if (!addedNode?.id) {
      throw new Error(`remote_node_add failed: ${JSON.stringify(addedNode)}`);
    }

    // Enable frosted glass surface mode so we verify Tier-1 glass island parity directly.
    await page.evaluate((nodeId) => {
      document.documentElement.setAttribute('data-backdrop', 'alpine');
      document.documentElement.setAttribute('data-surface-glass', 'true');
      window.dispatchEvent(
        new CustomEvent('kite:open-remote-workspace', {
          detail: { nodeId, tab: 'thread', mode: 'node-ops' },
        })
      );
    }, addedNode.id);

    const remoteWs = page.locator('[data-testid="remote-node-workspace-view"]');
    await remoteWs.waitFor({ state: 'visible', timeout: 12_000 });
    await page.waitForTimeout(300);

    const remoteGlassBg = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="remote-node-workspace-view"]');
      return el ? getComputedStyle(el).backgroundColor : null;
    });
    if (!remoteGlassBg || remoteGlassBg === 'rgba(0, 0, 0, 0)' || remoteGlassBg === 'transparent') {
      throw new Error(
        `Expected .remote-ws to receive frosted --glass-island-bg surface, got backgroundColor=${remoteGlassBg}`
      );
    }

    await assertNoHorizontalOverflow(page, 'Remote VPS Workspace (1366x840)', [
      '.remote-ws',
      '.remote-ws__header',
    ]);
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__header-lead',
      '.remote-ws__segmented-tabs',
      'Remote header lead vs tabs (1366x840)'
    );
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__header-lead',
      '.remote-ws__header-actions',
      'Remote header lead vs actions (1366x840)'
    );
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__segmented-tabs',
      '.remote-ws__header-actions',
      'Remote header tabs vs actions (1366x840)'
    );
    await assertNoSiblingOverlap(
      remoteWs.locator('.remote-ws__segmented-tabs .remote-ws__seg-tab'),
      'Remote header segmented tabs (1366x840)',
      { minCount: 5 }
    );
    await captureArtifactScreenshot(page, artifactsDir, '05-remote-vps-workspace-1366x840');

    // 8. Compact 960x680 audit: Remote VPS Workspace + Settings Providers.
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(260);

    await assertNoHorizontalOverflow(page, 'Remote VPS Workspace (960x680)', [
      '.remote-ws',
      '.remote-ws__header',
    ]);
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__header-lead',
      '.remote-ws__segmented-tabs',
      'Remote header lead vs tabs (960x680)'
    );
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__header-lead',
      '.remote-ws__header-actions',
      'Remote header lead vs actions (960x680)'
    );
    await assertNoRectOverlapBetween(
      page,
      '.remote-ws__segmented-tabs',
      '.remote-ws__header-actions',
      'Remote header tabs vs actions (960x680)'
    );
    await captureArtifactScreenshot(page, artifactsDir, '06-remote-vps-workspace-960x680');

    // Re-open Settings at 960x680 to visually verify compact Providers layout.
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('kite:close-remote-workspace'));
    });
    await remoteWs.waitFor({ state: 'hidden', timeout: 8_000 });

    await settingsBtn.click();
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });
    await quotasNavBtn.click();
    await quotasPane.waitFor({ state: 'visible', timeout: 10_000 });
    await pricingSection.scrollIntoViewIfNeeded();
    await page.waitForTimeout(160);
    await assertNoHorizontalOverflow(page, 'Settings Providers ModelPricing (960x680)', [
      '.application-settings-pane',
      '[data-testid="settings-model-pricing"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '07-settings-providers-960x680');

    // Compact 960x680 audit for Settings -> Chat Auto-Archive section.
    await chatNavBtn.click();
    await chatPane.waitFor({ state: 'visible', timeout: 10_000 });
    await autoArchiveSwitch.scrollIntoViewIfNeeded();
    await autoArchiveSwitch.click();
    await autoArchiveDaysRow.waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(160);
    await chatPane.locator('[data-testid="auto-archive-actions-row"]').scrollIntoViewIfNeeded();
    await assertNoSiblingOverlap(
      chatPane.locator('[data-testid="auto-archive-actions-row"] .settings-row__control--actions > button'),
      'Auto-Archive action buttons (960x680)',
      { minCount: 2 }
    );
    await assertNoHorizontalOverflow(page, 'Settings Chat Auto-Archive (960x680)', [
      '.application-settings-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '08-settings-chat-auto-archive-960x680');
    await autoArchiveSwitch.click();
    await autoArchiveDaysRow.waitFor({ state: 'hidden', timeout: 8_000 });
  } finally {
    await new Promise((resolve) => mockRemoteServer.close(resolve));
  }

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected pageErrors during ${id}: ${pageErrors.join(' | ')}`);
  }
}
