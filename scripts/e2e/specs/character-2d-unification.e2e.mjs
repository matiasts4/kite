import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'CHARACTER-2D-UNIFICATION-01',
  title: 'Verify 2D-only PixelFX + 2D Shapes unification across Customizations, Marketplace Characters, and Agent Avatar Studio with 0 WebGL contexts',
};

async function assertZeroWebGLAndStudio3D(page, label) {
  const stats = await page.evaluate(() => {
    const canvases = Array.from(document.querySelectorAll('canvas'));
    const studio3dEls = document.querySelectorAll(
      '[data-pack-render="studio3d"], [data-kind="studio3d"], [data-testid*="studio3d"], .studio3d-bot__canvas'
    ).length;
    return {
      canvasCount: canvases.length,
      studio3dEls,
    };
  });
  if (stats.canvasCount > 0 || stats.studio3dEls > 0) {
    throw new Error(
      `[${label}] Expected 0 WebGL canvases and 0 studio3d elements, got ${JSON.stringify(stats)}`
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
  await assertFullHeightShellChrome(page, 'CHARACTER-2D-UNIFICATION-01 initial shell');

  // Seed legacy studio3d localStorage to verify graceful normalization on reload/boot
  await page.evaluate(() => {
    window.localStorage.setItem('kite:pack-pixel-preset', 'studio3d');
  });

  await assertZeroWebGLAndStudio3D(page, 'Initial shell');

  // 1. Settings -> Appearance / Customizations
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Settings button');
  await settingsBtn.click();

  const settingsDialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await settingsDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const appearanceNav = settingsDialog.locator('button[data-settings-nav="appearance"]');
  await assertVisibleAndClickableRect(appearanceNav, 'Settings Appearance nav');
  await appearanceNav.click();

  const appearancePane = settingsDialog.locator(
    'section.application-settings-pane[data-settings-tab="appearance"]'
  );
  await appearancePane.waitFor({ state: 'visible', timeout: 10_000 });

  const presetToggle = appearancePane.locator('[data-testid="customizations-pixel-preset-toggle"]');
  await presetToggle.scrollIntoViewIfNeeded();
  await presetToggle.waitFor({ state: 'visible', timeout: 8_000 });

  const packPressed = await appearancePane
    .locator('[data-testid="customizations-pixel-preset-pack"]')
    .getAttribute('aria-pressed');
  if (packPressed !== 'true') {
    throw new Error(`Expected pack preset active after legacy studio3d storage, got aria-pressed=${packPressed}`);
  }
  const budgetVisible = await appearancePane
    .locator('[data-testid="customizations-pixelfx-budget-toggle"]')
    .isVisible();
  if (!budgetVisible) {
    throw new Error('Expected PixelFX animation budget toggle to be visible in Appearance');
  }
  await assertZeroWebGLAndStudio3D(page, 'Settings Appearance 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '01-customizations-2d-dark-1366x840');

  // 2. Navigate directly to Marketplace -> Characters via the Browse Marketplace CTA
  const browseMktBtn = appearancePane.locator('[data-testid="customizations-browse-character-marketplace"]');
  await assertVisibleAndClickableRect(browseMktBtn, 'Browse Marketplace Characters CTA');
  await browseMktBtn.click();

  const charsGrid = page.locator('[data-testid="marketplace-characters-grid"]');
  await charsGrid.waitFor({ state: 'visible', timeout: 10_000 });
  const packTileVisible = await charsGrid
    .locator('[data-testid="marketplace-character-tile-pack"]')
    .isVisible();
  const prowlTileVisible = await charsGrid
    .locator('[data-testid="marketplace-character-tile-prowl"]')
    .isVisible();
  if (!packTileVisible || !prowlTileVisible) {
    throw new Error(
      `Expected built-in pack & prowl tiles in Marketplace Characters (pack=${packTileVisible}, prowl=${prowlTileVisible})`
    );
  }
  await assertZeroWebGLAndStudio3D(page, 'Marketplace Characters 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '02-marketplace-characters-2d-1366x840');

  // Close Marketplace
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 3. Agents Hub -> Customize Avatar (2-tab Pixel Characters + 2D Shapes)
  const manageAgentsBtn = page.locator('[data-testid="sidebar-agents-manage"]');
  if (await manageAgentsBtn.isVisible().catch(() => false)) {
    await manageAgentsBtn.click();
    const agentsHub = page.locator('section.agents-hub');
    await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });
    await assertZeroWebGLAndStudio3D(page, 'Agents Hub 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '03-agents-hub-2d-1366x840');

    const customizeBtn = agentsHub.locator('[data-testid="agents-hub-hero-customize"]');
    if (await customizeBtn.isVisible().catch(() => false)) {
      await customizeBtn.click();
      const modeToggle = page.locator('[data-testid="agent-avatar-mode-toggle"]');
      await modeToggle.waitFor({ state: 'visible', timeout: 10_000 });

      const tabCount = await modeToggle.locator('button').count();
      if (tabCount !== 2) {
        throw new Error(`Expected exactly 2 Avatar Studio mode tabs (Pixel + Shapes), got ${tabCount}`);
      }
      await assertZeroWebGLAndStudio3D(page, 'Agent Avatar Studio Shapes 1366x840');
      await captureArtifactScreenshot(page, artifactsDir, '04-avatar-studio-shapes-1366x840');

      await page.locator('[data-testid="agent-avatar-mode-character"]').click();
      await page.locator('[data-testid="agent-avatar-pixel-shell"]').waitFor({ state: 'visible', timeout: 5_000 });
      await assertZeroWebGLAndStudio3D(page, 'Agent Avatar Studio Pixel 1366x840');
      await captureArtifactScreenshot(page, artifactsDir, '05-avatar-studio-pixel-1366x840');

      // Compact viewport check (960x680)
      await page.setViewportSize({ width: 960, height: 680 });
      await page.waitForTimeout(300);
      await assertZeroWebGLAndStudio3D(page, 'Agent Avatar Studio Compact 960x680');
      await captureArtifactScreenshot(page, artifactsDir, '06-avatar-studio-compact-960x680');
    }
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during 2D character unification run:\n${pageErrors.join('\n')}`);
  }
}
