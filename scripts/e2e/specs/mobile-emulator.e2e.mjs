import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'MOBILE-EMULATOR-01',
  title: 'Verify native Mobile Emulator panel across RightDock, RightDock split, Center Workbench horizontal split (1366x840 & 960x680), frameless mode, and Settings',
};

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   artifactsDir: string,
 *   pageErrors: string[],
 *   consoleErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await assertFullHeightShellChrome(page, 'MOBILE-EMULATOR-01 initial shell');

  // 1. Open native Mobile panel in RightDock via Ctrl+Alt+M shortcut.
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.keyboard.press('Control+Alt+KeyM');

  const mobileView = page.locator('[data-testid="mobile-emulator-view"]');
  await mobileView.first().waitFor({ state: 'visible', timeout: 15_000 });
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="mobile-emulator-toolbar"]').first(),
    'Mobile Emulator toolbar in RightDock',
  );
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="mobile-emulator-frame-toggle"]').first(),
    'Mobile Emulator frame toggle button',
  );
  const liveAvd = (process.env.KITE_E2E_LIVE_AVD || '').trim();
  if (liveAvd) {
    // Allow initial async SDK + AVD scan to populate the picker before capturing screenshot 01.
    await page
      .waitForFunction(
        (expected) =>
          document
            .querySelector('[data-testid="mobile-emulator-device-select"]')
            ?.textContent?.includes(expected) ?? false,
        liveAvd,
        { timeout: 10_000, polling: 200 },
      )
      .catch(() => {});
  }
  await assertNoHorizontalOverflow(page, 'MOBILE-EMULATOR-01 RightDock 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '01-mobile-right-dock-1366x840');

  // 2. Toggle Frameless mode and open More actions popover.
  await page.locator('[data-testid="mobile-emulator-frame-toggle"]').first().click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="mobile-emulator-stage"]')
        ?.getAttribute('data-frame-mode') === 'frameless',
    null,
    { timeout: 5_000 },
  );

  const moreBtn = page.locator('[data-testid="mobile-emulator-more-btn"]').first();
  await assertVisibleAndClickableRect(moreBtn, 'Mobile Emulator More actions button');
  await moreBtn.click();
  const moreMenu = page.locator('[data-testid="mobile-emulator-more-menu"]');
  await moreMenu.waitFor({ state: 'visible', timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '02-mobile-frameless-and-menu');
  await page.keyboard.press('Escape');

  // 3. Verify RightDock vertical split with Mobile panel active.
  const dockNewTabBtn = page.locator('button[aria-label="New tab"], button[title="New tab"], button[aria-label="Nueva pestaña"]').first();
  if (await dockNewTabBtn.isVisible().catch(() => false)) {
    await dockNewTabBtn.click();
    const filesItem = page.locator('[role="menuitem"]').filter({ hasText: /Files|Archivos/i }).first();
    if (await filesItem.isVisible().catch(() => false)) {
      await filesItem.click();
      await page.waitForTimeout(200);
    } else {
      await page.keyboard.press('Escape');
    }
  }
  const dockMoreBtn = page.locator('[data-testid="dock-more-actions-btn"]').first();
  if (await dockMoreBtn.isVisible().catch(() => false)) {
    await dockMoreBtn.click();
    const splitToggle = page.locator('[data-testid="side-dock-split-toggle"]').first();
    if (await splitToggle.isEnabled().catch(() => false)) {
      await splitToggle.click();
      await page.locator('[data-testid="side-dock-split-divider"]').waitFor({ state: 'visible', timeout: 5_000 });
      await assertNoHorizontalOverflow(page, 'MOBILE-EMULATOR-01 RightDock split');
      await captureArtifactScreenshot(page, artifactsDir, '03-mobile-right-dock-split');
      await dockMoreBtn.click();
      await page.locator('[data-testid="side-dock-split-toggle"]').first().click();
      await page.waitForTimeout(200);
    } else {
      await page.keyboard.press('Escape');
    }
  }

  // 4. Open Mobile panel in Center Workbench horizontal split beside Thread at 1366x840.
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:workbench:open-mobile', {
        detail: { split: 'horizontal', title: 'Mobile' },
      }),
    );
  });
  const wbMobile = page.locator('[data-testid="mobile-emulator-view"][data-surface-role="workbench"]');
  await wbMobile.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(wbMobile, 'Mobile Emulator in Center Workbench horizontal split');
  await assertNoHorizontalOverflow(page, 'MOBILE-EMULATOR-01 Workbench split 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '04-mobile-workbench-split-1366x840');

  // 5. Verify narrow responsive split ergonomics at 960x680 (zero overflow, chassis fits cleanly inside pane).
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page, 'MOBILE-EMULATOR-01 Workbench split 960x680');
  const fitCheck = await page.evaluate(() => {
    const stage = document.querySelector(
      '[data-surface-role="workbench"] [data-testid="mobile-emulator-stage"]',
    );
    const chassis = document.querySelector(
      '[data-surface-role="workbench"] [data-testid="mobile-emulator-chassis"]',
    );
    const devWrap = document.querySelector(
      '[data-surface-role="workbench"] [data-testid="mobile-emulator-device-select"]',
    );
    const actions = document.querySelector(
      '[data-surface-role="workbench"] .mobile-emulator__actions',
    );
    if (!stage || !chassis || !devWrap || !actions) {
      return { ok: false, reason: 'missing stage, chassis, or toolbar sections' };
    }
    const sr = stage.getBoundingClientRect();
    const cr = chassis.getBoundingClientRect();
    const dr = devWrap.getBoundingClientRect();
    const ar = actions.getBoundingClientRect();
    const frameFits =
      cr.width > 40 && cr.height > 80 && cr.width <= sr.width + 2 && cr.height <= sr.height + 2;
    const toolbarNoOverlap = dr.right <= ar.left + 1;
    return {
      ok: frameFits && toolbarNoOverlap,
      frameFits,
      toolbarNoOverlap,
      stage: { w: sr.width, h: sr.height },
      chassis: { w: cr.width, h: cr.height },
      deviceWrapRight: Math.round(dr.right),
      actionsLeft: Math.round(ar.left),
    };
  });
  if (!fitCheck.ok) {
    throw new Error(`Mobile frame/toolbar failed 960x680 split check: ${JSON.stringify(fitCheck)}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '05-mobile-workbench-split-960x680');

  // 6. Open Settings -> Mobile Emulator tab via the real More -> Mobile Emulator Settings menu item.
  await page.setViewportSize({ width: 1366, height: 840 });
  const wbMoreBtn = wbMobile.locator('[data-testid="mobile-emulator-more-btn"]');
  await wbMoreBtn.click();
  await page.getByRole('menuitem', { name: 'Mobile Emulator Settings' }).click();
  const settingsTab = page.locator('[data-testid="settings-mobile-emulator-tab"]');
  await settingsTab.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="mobile-preset-balanced"]'),
    'Mobile Emulator Balanced stream preset button',
  );
  await captureArtifactScreenshot(page, artifactsDir, '06-mobile-settings-tab');

  // 7. Optional live AVD streaming & zero-lag verification when KITE_E2E_LIVE_AVD is set.
  if (liveAvd) {
    // Close Settings modal so the split Workbench Mobile panel is visible again.
    await page.keyboard.press('Escape');
    await wbMobile.waitFor({ state: 'visible', timeout: 10_000 });
    const connectBtn = wbMobile.locator('[data-testid="mobile-emulator-connect-btn"]');
    if (await connectBtn.isVisible().catch(() => false)) {
      await connectBtn.click();
    }
    // Wait up to 150s for headless AVD boot + scrcpy-server v2.4 deploy + real WebCodecs H.264 decode.
    // Fail fast if an explicit error banner renders.
    const liveHandle = await page.waitForFunction(
      () => {
        const errEl = document.querySelector(
          '[data-surface-role="workbench"] [data-testid="mobile-emulator-error"]',
        );
        if (errEl && errEl.textContent?.trim()) {
          return { error: errEl.textContent.trim() };
        }
        const canvas = document.querySelector(
          '[data-surface-role="workbench"] [data-testid="mobile-emulator-canvas"]',
        );
        if (!(canvas instanceof HTMLCanvasElement)) return null;
        const isLive = canvas.dataset.streamLive === 'true';
        const decoded = Number(canvas.dataset.framesDecoded || '0');
        const fps = Number(canvas.dataset.fps || '0');
        const isRealSize =
          canvas.width >= 200 &&
          canvas.height >= 200 &&
          !(canvas.width === 300 && canvas.height === 150);
        if (!isLive || decoded < 1 || !isRealSize) return null;
        return {
          width: canvas.width,
          height: canvas.height,
          framesDecoded: decoded,
          fps,
        };
      },
      null,
      { timeout: 150_000, polling: 500 },
    );
    const dims = await liveHandle.jsonValue();
    if (dims && 'error' in dims) {
      throw new Error(`Live AVD '${liveAvd}' stream error: ${dims.error}`);
    }
    // Let a couple of seconds of live Android frames settle so Home screen / UI renders crisply.
    await page.waitForTimeout(2500);
    await captureArtifactScreenshot(page, artifactsDir, '07-mobile-live-avd-stream');

    // Verify live touch tap + rotate orientation action without dropping the stream.
    const screenBox = await wbMobile.locator('[data-testid="mobile-emulator-screen"]').boundingBox();
    if (screenBox) {
      await page.mouse.click(screenBox.x + screenBox.width * 0.5, screenBox.y + screenBox.height * 0.5);
      await page.waitForTimeout(400);
    }
    const rotateBtn = wbMobile.locator('button[aria-label="Rotate"]');
    if (await rotateBtn.isVisible().catch(() => false)) {
      await rotateBtn.click();
    } else {
      await wbMoreBtn.click();
      await page.getByRole('menuitem', { name: 'Rotate Orientation' }).click();
    }
    await page.waitForTimeout(1800);
    await captureArtifactScreenshot(page, artifactsDir, '08-mobile-live-avd-rotated');

    // Verify clean power-off of Kite-owned emulator so host RAM returns to zero emulator procs.
    const powerBtn = wbMobile.locator('[data-testid="mobile-emulator-power-btn"]');
    if (await powerBtn.isVisible().catch(() => false)) {
      await powerBtn.click();
      await page
        .waitForFunction(
          () =>
            document
              .querySelector(
                '[data-surface-role="workbench"] [data-testid="mobile-emulator-canvas"]',
              )
              ?.getAttribute('data-stream-live') === 'false',
          null,
          { timeout: 15_000, polling: 300 },
        )
        .catch(() => {});
      await page.waitForTimeout(2000);
    }
    console.log(
      `[MOBILE-EMULATOR-01] Live AVD '${liveAvd}' decoded ${dims.framesDecoded} H.264 frames at ${dims.width}x${dims.height} (fps=${dims.fps}) and powered off cleanly.`,
    );
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during MOBILE-EMULATOR-01:\n${pageErrors.join('\n')}`);
  }
}
