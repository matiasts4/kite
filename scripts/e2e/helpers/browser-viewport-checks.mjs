// Kite Code Desktop E2E — Viewport Fidelity, Device Zoom & Resize Sync Checks

/**
 * Verifies inside a live WebView2 child surface that:
 * 1. Desktop mode has zero orphaned 1280x800 CDP override (window.innerWidth matches anchor width).
 * 2. Selecting Laptop (Fit) 1280x800 applies real native SetZoomFactor (< 1.0) so CSS innerWidth ~ 1280px.
 * 3. Returning to Desktop resets native zoomFactor back to 1.0 and restores 1:1 responsive innerWidth.
 */
export async function verifyViewportFidelityAndDeviceZoom({
  page,
  surfaceId,
  invokeBrowserAgent,
  readNativeGeometry,
  assertVisibleAndClickableRect,
  assertNativeHwndMatchesAnchor,
}) {
  const readPageViewport = async () => {
    const res = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId,
      sessionId: 'e2e-browser-sess',
      script: 'JSON.stringify({ iw: window.innerWidth, ih: window.innerHeight, dpr: window.devicePixelRatio })',
    });
    if (!res?.ok || typeof res.value !== 'string') {
      throw new Error(`Expected viewport eval ok=true, got: ${JSON.stringify(res)}`);
    }
    return JSON.parse(res.value);
  };

  // 1. Desktop 1:1 responsive resolution (no orphaned 1280x800 squishing after agent open + resize).
  const anchorDesktop = await page.locator('.browser-runtime__anchor').boundingBox();
  const vpDesktop = await readPageViewport();
  if (!anchorDesktop || Math.abs(vpDesktop.iw - anchorDesktop.width) > 12) {
    throw new Error(
      `Expected Desktop window.innerWidth (~${Math.round(anchorDesktop?.width ?? 0)}) without orphaned 1280x800 override, got ${JSON.stringify({ vpDesktop, anchorDesktop })}`,
    );
  }

  // 2. Select Laptop (Fit) 1280x800 from the existing Viewport menu and verify real native SetZoomFactor.
  const vpBtn = page.locator('[data-testid="browser-viewport-menu-btn"]');
  await assertVisibleAndClickableRect(vpBtn, 'Browser Viewport menu trigger');
  await vpBtn.click();
  const vpPopover = page.locator('[data-testid="browser-viewport-popover"]');
  await vpPopover.waitFor({ state: 'visible', timeout: 5_000 });
  const laptopBtn = vpPopover.locator('button.browser-popover-menu__item').filter({ hasText: '1280×800' }).first();
  await assertVisibleAndClickableRect(laptopBtn, 'Laptop (Fit) 1280x800 preset');
  await laptopBtn.click();
  await vpPopover.waitFor({ state: 'hidden', timeout: 5_000 });

  const deadline = Date.now() + 6_000;
  let lastScaled = null;
  while (Date.now() < deadline) {
    const [geom, vp] = await Promise.all([readNativeGeometry(page, surfaceId), readPageViewport()]);
    lastScaled = { geom, vp };
    const zoomOk = !geom || (typeof geom.zoomFactor === 'number' && geom.zoomFactor > 0.24 && geom.zoomFactor < 0.95);
    if (zoomOk && Math.abs(vp.iw - 1280) <= 36) {
      break;
    }
    await page.waitForTimeout(120);
  }
  if (!lastScaled || Math.abs(lastScaled.vp.iw - 1280) > 36) {
    throw new Error(
      `Expected Laptop (Fit) 1280x800 preset to scale native WebView2 zoom so innerWidth≈1280, got ${JSON.stringify(lastScaled)}`,
    );
  }

  // 3. Switch back to Desktop and verify zoom resets to 1.0 and 1:1 anchor alignment restores.
  await vpBtn.click();
  await vpPopover.waitFor({ state: 'visible', timeout: 5_000 });
  await vpPopover.locator('button.browser-popover-menu__item').first().click();
  await vpPopover.waitFor({ state: 'hidden', timeout: 5_000 });

  const resetDeadline = Date.now() + 6_000;
  let lastReset = null;
  while (Date.now() < resetDeadline) {
    const [anchorNow, geom, vp] = await Promise.all([
      page.locator('.browser-runtime__anchor').boundingBox(),
      readNativeGeometry(page, surfaceId),
      readPageViewport(),
    ]);
    lastReset = { anchorNow, geom, vp };
    const zoomResetOk = !geom || (typeof geom.zoomFactor === 'number' && Math.abs(geom.zoomFactor - 1.0) <= 0.05);
    if (anchorNow && zoomResetOk && Math.abs(vp.iw - anchorNow.width) <= 12) {
      break;
    }
    await page.waitForTimeout(120);
  }
  if (!lastReset?.anchorNow || Math.abs(lastReset.vp.iw - lastReset.anchorNow.width) > 12) {
    throw new Error(
      `Expected Desktop reset to restore zoom=1.0 and 1:1 innerWidth, got ${JSON.stringify(lastReset)}`,
    );
  }
  await assertNativeHwndMatchesAnchor(page, surfaceId, 'after Desktop reset from Laptop Fit', 2);
}
