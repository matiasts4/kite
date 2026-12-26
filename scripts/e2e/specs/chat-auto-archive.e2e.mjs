import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const id = 'CHAT-AUTO-ARCHIVE-01';
export const title =
  'Verify Settings -> Chat Auto-Archive controls, custom inactivity days persistence, live preview, Archived Chats modal, and layout parity at 1366x840 and 960x680';
export const meta = { id, title };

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

  // 1. Open Settings via Sidebar Footer button and switch to Chat tab.
  const settingsBtn = page
    .locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]')
    .first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await page.waitForTimeout(250);
  await settingsBtn.click();

  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 25_000 });
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });

  const chatNavBtn = dialog.locator('button[data-settings-nav="chat"]');
  await assertVisibleAndClickableRect(chatNavBtn, 'Settings nav tab "chat"');
  await chatNavBtn.click();

  const chatPane = dialog.locator('section.application-settings-pane[data-settings-tab="chat"]');
  await chatPane.waitFor({ state: 'visible', timeout: 10_000 });

  // 2. Verify Auto-Archive defaults to OFF, then enable and set Custom = 10 days.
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
  await page.locator('.select-menu__row[role="option"]').filter({ hasText: /^Custom|^Personalizado/i }).first().click();

  const customDaysInput = chatPane.locator('[data-testid="auto-archive-custom-days-input"]');
  await customDaysInput.waitFor({ state: 'visible', timeout: 8_000 });
  await customDaysInput.fill('10');
  await customDaysInput.blur();
  await page.waitForTimeout(350);

  // Verify real Rust IPC persistence.
  const persistedOn = await page.evaluate(async () => {
    return window.__TAURI_INTERNALS__.invoke('get_chat_auto_archive_settings', {});
  });
  if (!persistedOn?.enabled || persistedOn?.inactiveDays !== 10) {
    throw new Error(`Expected persisted {enabled:true, inactiveDays:10}, got ${JSON.stringify(persistedOn)}`);
  }

  const actionsRow = chatPane.locator('[data-testid="auto-archive-actions-row"]');
  await actionsRow.scrollIntoViewIfNeeded();
  await assertNoSiblingOverlap(
    actionsRow.locator('.settings-row__control--actions > button'),
    'Auto-Archive action buttons (1366x840)',
    { minCount: 2 }
  );
  await assertNoHorizontalOverflow(page, 'Settings Chat Auto-Archive (1366x840)', [
    '.application-settings-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-chat-auto-archive-1366x840');

  // 3. Open Archived chats modal directly from Settings -> Chat and close cleanly.
  const openArchivedBtn = chatPane.locator('[data-testid="auto-archive-open-modal-btn"]');
  await assertVisibleAndClickableRect(openArchivedBtn, 'Settings Archived chats button');
  await openArchivedBtn.click();
  const archivedSearchInput = page.locator('.archived-chats__search-input');
  await archivedSearchInput.waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(150);
  await captureArtifactScreenshot(page, artifactsDir, '02-archived-chats-modal-1366x840');
  await page.keyboard.press('Escape');
  await archivedSearchInput.waitFor({ state: 'hidden', timeout: 8_000 });

  // 4. Compact 960x680 layout audit.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(250);
  await actionsRow.scrollIntoViewIfNeeded();
  await assertNoSiblingOverlap(
    actionsRow.locator('.settings-row__control--actions > button'),
    'Auto-Archive action buttons (960x680)',
    { minCount: 2 }
  );
  await assertNoHorizontalOverflow(page, 'Settings Chat Auto-Archive (960x680)', [
    '.application-settings-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03-chat-auto-archive-960x680');

  // 5. Toggle OFF and verify clean disable persistence while preserving custom days.
  await autoArchiveSwitch.scrollIntoViewIfNeeded();
  await autoArchiveSwitch.click();
  await autoArchiveDaysRow.waitFor({ state: 'hidden', timeout: 8_000 });
  await page.waitForTimeout(200);
  const persistedOff = await page.evaluate(async () => {
    return window.__TAURI_INTERNALS__.invoke('get_chat_auto_archive_settings', {});
  });
  if (persistedOff?.enabled !== false || persistedOff?.inactiveDays !== 10) {
    throw new Error(`Expected persisted {enabled:false, inactiveDays:10}, got ${JSON.stringify(persistedOff)}`);
  }

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected pageErrors during ${id}: ${pageErrors.join(' | ')}`);
  }
}
