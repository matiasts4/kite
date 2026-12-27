import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const id = 'SETTINGS-CONTROLS-PARITY-01';
export const title =
  'Verify unified Settings control grammar across Chat (SelectMenu + ui-segmented), Mobile Emulator (.ui-card/.ui-switch/SegmentedIndicator), Quotas display format (ui-segmented), and Argos Grok CLI toggle (.ui-switch) at 1366x840 and 960x680';
export const meta = { id, title };

async function assertSwitchesHaveVisibleKnobs(page, rootSelector, minCount, label) {
  const result = await page.evaluate(
    ({ sel }) => {
      const root = document.querySelector(sel);
      if (!root) return { found: false, switches: 0, checkboxes: -1, missingKnobs: [] };
      const switches = Array.from(root.querySelectorAll('button[role="switch"].ui-switch'));
      const checkboxes = root.querySelectorAll('input[type="checkbox"]').length;
      const missingKnobs = [];
      for (const sw of switches) {
        const knob = sw.querySelector('.ui-switch__knob');
        if (!knob) {
          missingKnobs.push(sw.getAttribute('data-testid') || sw.getAttribute('aria-label') || 'switch');
          continue;
        }
        const rect = knob.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          missingKnobs.push(`${sw.getAttribute('data-testid') || 'switch'}(0x0)`);
        }
      }
      return { found: true, switches: switches.length, checkboxes, missingKnobs };
    },
    { sel: rootSelector }
  );

  if (!result.found) {
    throw new Error(`[${label}] Root selector not found: ${rootSelector}`);
  }
  if (result.checkboxes > 0) {
    throw new Error(`[${label}] Found ${result.checkboxes} raw <input type="checkbox"> controls`);
  }
  if (result.switches < minCount) {
    throw new Error(`[${label}] Expected >= ${minCount} .ui-switch controls, got ${result.switches}`);
  }
  if (result.missingKnobs.length > 0) {
    throw new Error(`[${label}] Switches missing visible .ui-switch__knob: ${result.missingKnobs.join(', ')}`);
  }
}

async function assertSegmentedIndicatorsVisible(page, rootSelector, expectedGroups, label) {
  const result = await page.evaluate(
    ({ sel }) => {
      const root = document.querySelector(sel);
      if (!root) return { found: false, groups: 0, visibleIndicators: 0, legacyActive: 0 };
      const groups = Array.from(root.querySelectorAll('fieldset.ui-segmented'));
      const indicators = Array.from(root.querySelectorAll('fieldset.ui-segmented .ui-segmented__indicator'));
      const visibleIndicators = indicators.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 12 && r.height > 12;
      }).length;
      const legacyActive = root.querySelectorAll('.ui-segmented__item--active').length;
      return { found: true, groups: groups.length, visibleIndicators, legacyActive };
    },
    { sel: rootSelector }
  );

  if (!result.found) {
    throw new Error(`[${label}] Root selector not found: ${rootSelector}`);
  }
  if (result.legacyActive > 0) {
    throw new Error(`[${label}] Found legacy .ui-segmented__item--active classes (${result.legacyActive})`);
  }
  if (result.groups < expectedGroups || result.visibleIndicators < expectedGroups) {
    throw new Error(
      `[${label}] Expected >= ${expectedGroups} .ui-segmented groups with visible .ui-segmented__indicator, got ${JSON.stringify(result)}`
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

  // 1. Open Settings via Sidebar Footer button.
  const settingsBtn = page
    .locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]')
    .first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();

  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 25_000 });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });

  // 2. S1 — Settings -> Chat unified single-row behavior card.
  const chatNavBtn = dialog.locator('button[data-settings-nav="chat"]');
  await assertVisibleAndClickableRect(chatNavBtn, 'Settings nav tab "chat"');
  await chatNavBtn.click();

  const chatPane = dialog.locator('section.application-settings-pane[data-settings-tab="chat"]');
  await chatPane.waitFor({ state: 'visible', timeout: 10_000 });
  await chatPane.locator('[data-testid="chat-tool-visibility-row"]').waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForTimeout(180);

  const chatAudit = await page.evaluate(() => {
    const root = document.querySelector('section.application-settings-pane[data-settings-tab="chat"]');
    if (!root) return null;
    const visRow = root.querySelector('[data-testid="chat-tool-visibility-row"]');
    const followRow = root.querySelector('[data-testid="chat-followup-row"]');
    const agentRow = root.querySelector('[data-testid="chat-agent-ui-row"]');
    return {
      legacyChoiceRows: root.querySelectorAll('.settings-choice-row').length,
      legacyRadioDots: root.querySelectorAll('.settings-radio-dot').length,
      sameCard:
        Boolean(visRow) &&
        visRow.closest('.ui-card') === followRow?.closest('.ui-card') &&
        followRow?.closest('.ui-card') === agentRow?.closest('.ui-card'),
      hasVisibilitySelect: Boolean(visRow?.querySelector('button.select-menu-trigger')),
    };
  });
  if (
    !chatAudit ||
    chatAudit.legacyChoiceRows !== 0 ||
    chatAudit.legacyRadioDots !== 0 ||
    !chatAudit.sameCard ||
    !chatAudit.hasVisibilitySelect
  ) {
    throw new Error(`ChatSettingsTab parity check failed: ${JSON.stringify(chatAudit)}`);
  }

  await assertSegmentedIndicatorsVisible(
    page,
    'section.application-settings-pane[data-settings-tab="chat"]',
    2,
    'ChatSettingsTab segmented controls (1366x840)'
  );
  await assertNoSiblingOverlap(
    chatPane.locator('[data-testid="chat-followup-row"] .ui-segmented__item'),
    'Chat follow-up segmented items (1366x840)',
    { minCount: 2 }
  );
  await assertNoSiblingOverlap(
    chatPane.locator('[data-testid="chat-agent-ui-row"] .ui-segmented__item'),
    'Chat Agent UI segmented items (1366x840)',
    { minCount: 3 }
  );
  await assertNoHorizontalOverflow(page, 'Settings Chat (1366x840)', ['.application-settings-pane']);

  // Interactive verification: switch follow-up to Steer and restore Queue.
  await chatPane.locator('[data-testid="chat-followup-steer"]').click();
  await page.waitForTimeout(120);
  if ((await chatPane.locator('[data-testid="chat-followup-steer"]').getAttribute('aria-pressed')) !== 'true') {
    throw new Error('Expected chat-followup-steer to become aria-pressed="true"');
  }
  await chatPane.locator('[data-testid="chat-followup-queue"]').click();
  await page.waitForTimeout(120);
  await captureArtifactScreenshot(page, artifactsDir, '01-settings-chat-1366x840');

  // 3. S2 — Settings -> Mobile Emulator canonical cards, segmented indicators, and ui-switches.
  const mobileNavBtn = dialog.locator('button[data-settings-nav="mobile-emulator"]');
  await assertVisibleAndClickableRect(mobileNavBtn, 'Settings nav tab "mobile-emulator"');
  await mobileNavBtn.click();

  const mobilePane = dialog.locator('section.application-settings-pane[data-settings-tab="mobile-emulator"]');
  await mobilePane.waitFor({ state: 'visible', timeout: 10_000 });
  await mobilePane.locator('[data-testid="settings-mobile-emulator-tab"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(220);

  const mobileAudit = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="settings-mobile-emulator-tab"]');
    if (!root) return null;
    return {
      legacyCards: root.querySelectorAll('.settings-card').length,
      legacyMeta: root.querySelectorAll('.settings-row__meta').length,
      uiCards: root.querySelectorAll('.ui-card').length,
      uiRows: root.querySelectorAll('.ui-card__row.settings-row').length,
    };
  });
  if (
    !mobileAudit ||
    mobileAudit.legacyCards !== 0 ||
    mobileAudit.legacyMeta !== 0 ||
    mobileAudit.uiCards < 3 ||
    mobileAudit.uiRows < 6
  ) {
    throw new Error(`MobileEmulatorTab structure check failed: ${JSON.stringify(mobileAudit)}`);
  }

  await assertSegmentedIndicatorsVisible(
    page,
    '[data-testid="settings-mobile-emulator-tab"]',
    3,
    'MobileEmulatorTab segmented controls (1366x840)'
  );
  await assertSwitchesHaveVisibleKnobs(
    page,
    '[data-testid="settings-mobile-emulator-tab"]',
    3,
    'MobileEmulatorTab switches (1366x840)'
  );
  await assertNoSiblingOverlap(
    mobilePane.locator('[data-testid^="mobile-opening-"]'),
    'Mobile opening segmented items (1366x840)',
    { minCount: 3 }
  );
  await assertNoSiblingOverlap(
    mobilePane.locator('[data-testid^="mobile-frame-"]'),
    'Mobile frame segmented items (1366x840)',
    { minCount: 2 }
  );
  await assertNoSiblingOverlap(
    mobilePane.locator('[data-testid^="mobile-preset-"]'),
    'Mobile preset segmented items (1366x840)',
    { minCount: 3 }
  );
  await assertNoHorizontalOverflow(page, 'Settings Mobile Emulator (1366x840)', [
    '.application-settings-pane',
    '[data-testid="settings-mobile-emulator-tab"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-settings-mobile-emulator-1366x840');

  // 4. S3a — Settings -> Providers & Accounts (`quotas`): standard ui-segmented for Display format.
  const quotasNavBtn = dialog.locator('button[data-settings-nav="quotas"]');
  await assertVisibleAndClickableRect(quotasNavBtn, 'Settings nav tab "quotas"');
  await quotasNavBtn.click();
  const quotasPane = dialog.locator('section.application-settings-pane[data-settings-tab="quotas"]');
  await quotasPane.waitFor({ state: 'visible', timeout: 10_000 });

  const quotasCompactBtn = quotasPane.locator('[data-testid="quotas-display-mode-compact"]');
  await quotasCompactBtn.scrollIntoViewIfNeeded();
  await quotasCompactBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);

  const quotasFormatCheck = await page.evaluate(() => {
    const pane = document.querySelector('section.application-settings-pane[data-settings-tab="quotas"]');
    const btn = pane?.querySelector('[data-testid="quotas-display-mode-compact"]');
    const fieldset = btn?.closest('fieldset.ui-segmented');
    const indicator = fieldset?.querySelector('.ui-segmented__indicator');
    const indRect = indicator?.getBoundingClientRect();
    return {
      hasFieldset: Boolean(fieldset),
      indicatorVisible: Boolean(indRect && indRect.width > 12 && indRect.height > 12),
      legacyCompactCount: pane?.querySelectorAll('.qt-segment--compact').length ?? -1,
    };
  });
  if (
    !quotasFormatCheck.hasFieldset ||
    !quotasFormatCheck.indicatorVisible ||
    quotasFormatCheck.legacyCompactCount !== 0
  ) {
    throw new Error(`QuotasTab display format parity failed: ${JSON.stringify(quotasFormatCheck)}`);
  }
  await assertNoHorizontalOverflow(page, 'Settings Quotas display format (1366x840)', [
    '.application-settings-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03-settings-quotas-display-format-1366x840');

  // 5. S3b — Settings -> Argos (`zed`) -> Providers -> Grok: canonical .ui-switch instead of native checkbox.
  const zedNavBtn = dialog.locator('button[data-settings-nav="zed"]');
  await assertVisibleAndClickableRect(zedNavBtn, 'Settings nav tab "zed"');
  await zedNavBtn.click();
  const zedPane = dialog.locator('section.application-settings-pane[data-settings-tab="zed"]');
  await zedPane.waitFor({ state: 'visible', timeout: 10_000 });

  const grokProviderBtn = zedPane
    .locator('.qt-providers-sidebar__item')
    .filter({ hasText: /Grok/i })
    .first();
  await grokProviderBtn.scrollIntoViewIfNeeded();
  await grokProviderBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await grokProviderBtn.click();
  await page.waitForTimeout(180);

  const grokSwitch = zedPane.locator('[data-testid="argos-grok-cli-switch"]');
  await grokSwitch.scrollIntoViewIfNeeded();
  await grokSwitch.waitFor({ state: 'visible', timeout: 10_000 });
  await assertSwitchesHaveVisibleKnobs(
    page,
    'section.application-settings-pane[data-settings-tab="zed"] .qt-providers-detail',
    1,
    'ArgosProvidersSection Grok CLI switch (1366x840)'
  );
  await captureArtifactScreenshot(page, artifactsDir, '04-settings-argos-grok-switch-1366x840');

  // 6. Compact 960x680 layout verification for Chat & Mobile Emulator.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(260);

  await chatNavBtn.click();
  await chatPane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Settings Chat (960x680)', ['.application-settings-pane']);
  await assertNoSiblingOverlap(
    chatPane.locator('[data-testid="chat-agent-ui-row"] .ui-segmented__item'),
    'Chat Agent UI segmented items (960x680)',
    { minCount: 3 }
  );
  await captureArtifactScreenshot(page, artifactsDir, '05-settings-chat-960x680');

  await mobileNavBtn.click();
  await mobilePane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Settings Mobile Emulator (960x680)', [
    '.application-settings-pane',
    '[data-testid="settings-mobile-emulator-tab"]',
  ]);
  await assertNoSiblingOverlap(
    mobilePane.locator('[data-testid^="mobile-opening-"]'),
    'Mobile opening segmented items (960x680)',
    { minCount: 3 }
  );
  await assertNoSiblingOverlap(
    mobilePane.locator('[data-testid^="mobile-preset-"]'),
    'Mobile preset segmented items (960x680)',
    { minCount: 3 }
  );
  await captureArtifactScreenshot(page, artifactsDir, '06-settings-mobile-emulator-960x680');

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected pageErrors during ${id}: ${pageErrors.join(' | ')}`);
  }
}
