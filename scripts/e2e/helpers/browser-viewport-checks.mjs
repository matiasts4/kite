// Kite Code Desktop E2E — Viewport Fidelity, Device Zoom & Resize Sync Checks

/**
 * Opens the Browser tab inside RightDock for RightDock-specific E2E flows.
 * Supports both the legacy RightDock "New tab -> Browser" item and the modern
 * main-stage default where RightDock Browser is opened via explicit right-dock placement.
 */
export async function openBrowserRightDockTab(page, assertVisibleAndClickableRect) {
  const browserTabSelect = page.locator(
    '.side-panel-tab[data-kind="browser"] button.side-panel-tab__select',
  );
  if (await browserTabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
    return;
  }

  const toggleBtn = page.locator('[data-testid="side-panel-toggle"]:visible').first();
  await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
  const dockAside = page.locator('[data-testid="app-browser-sidebar"]');
  const toggleSelected = await toggleBtn.evaluate(
    (el) =>
      el.classList.contains('chrome-button--selected') ||
      el.getAttribute('aria-pressed') === 'true',
  );
  if (!toggleSelected && !(await dockAside.isVisible().catch(() => false))) {
    await toggleBtn.click();
  }
  await dockAside.waitFor({ state: 'visible', timeout: 25_000 });

  if (await browserTabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
    return;
  }

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-browser', {
        detail: { placement: 'right-dock' },
      }),
    );
  });

  await browserTabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await browserTabSelect.getAttribute('aria-selected')) !== 'true') {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
  }
}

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

  // 1. Desktop 1:1 responsive resolution (no orphaned 1280x800 squishing after agent open + resize)
  //    and native WebView2 rasterizationScale synced with monitor DPI scaleFactor.
  const anchorDesktop = await page.locator('.browser-runtime__anchor').boundingBox();
  const [vpDesktop, geomDesktop] = await Promise.all([
    readPageViewport(),
    readNativeGeometry(page, surfaceId),
  ]);
  if (!anchorDesktop || Math.abs(vpDesktop.iw - anchorDesktop.width) > 12) {
    throw new Error(
      `Expected Desktop window.innerWidth (~${Math.round(anchorDesktop?.width ?? 0)}) without orphaned 1280x800 override, got ${JSON.stringify({ vpDesktop, anchorDesktop })}`,
    );
  }
  if (
    geomDesktop &&
    typeof geomDesktop.scaleFactor === 'number' &&
    typeof geomDesktop.rasterizationScale === 'number' &&
    Math.abs(geomDesktop.rasterizationScale - geomDesktop.scaleFactor) > 0.05
  ) {
    throw new Error(
      `Expected WebView2 rasterizationScale (${geomDesktop.rasterizationScale}) to match host DPI scaleFactor (${geomDesktop.scaleFactor})`,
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

/**
 * Verifies the Center Workbench split-beside-thread Browser flow:
 * 1. Opening a browser URL in Thread mode splits beside the active thread without popping RightDock.
 * 2. Dragging WorkbenchSplitResizer left/right resizes the live WebView2 smoothly with zero stranded drag state
 *    and pixel-locked Win32 HWND alignment.
 */
export async function verifyCenterWorkbenchBrowserSplitResize({
  page,
  targetUrl,
  extraSurfaceIds,
  assertNoHorizontalOverflow,
  assertNativeHwndMatchesAnchor,
  captureArtifactScreenshot,
  artifactsDir,
}) {
  // Close RightDock if visible so we prove Center Workbench browser split works cleanly with RightDock closed.
  const closeDockBtn = page
    .locator('[data-testid="app-browser-sidebar"] [data-testid="side-panel-toggle"], [data-testid="side-dock-close-toggle"]')
    .first();
  if (await closeDockBtn.isVisible().catch(() => false)) {
    await closeDockBtn.click();
    await page.locator('[data-testid="app-browser-sidebar"]').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  }

  await page.evaluate((url) => {
    window.dispatchEvent(
      new CustomEvent('kite:workbench:open-browser', {
        cancelable: true,
        detail: { url },
      }),
    );
  }, targetUrl);

  const wbStage = page.locator('[data-testid="unified-workbench-stage-layer"]');
  const resizer = wbStage.locator('[data-testid="workbench-resizer-horizontal"]').first();
  await resizer.waitFor({ state: 'visible', timeout: 10_000 });
  const wbAnchor = wbStage.locator('.browser-runtime__anchor').first();
  await wbAnchor.waitFor({ state: 'visible', timeout: 10_000 });

  if (await page.locator('[data-testid="app-browser-sidebar"]').isVisible().catch(() => false)) {
    throw new Error('Expected Center Workbench browser split not to open RightDock');
  }

  let wbSurfaceId = null;
  const surfaceDeadline = Date.now() + 12_000;
  while (Date.now() < surfaceDeadline) {
    const surfaces = await page.evaluate(async () => {
      const res = await window.__TAURI_INTERNALS__.invoke('list_browser_surfaces', {
        request: { supportedSchemaVersion: 1 },
      });
      return Array.isArray(res?.surfaces) ? res.surfaces : [];
    });
    const visibleSurf = surfaces.find(
      (s) => s.visible === true && String(s.displayUrl || '').includes('127.0.0.1'),
    );
    if (visibleSurf?.surfaceId) {
      wbSurfaceId = visibleSurf.surfaceId;
      extraSurfaceIds?.add(wbSurfaceId);
      break;
    }
    await page.waitForTimeout(150);
  }
  if (!wbSurfaceId) {
    throw new Error('Expected Center Workbench BrowserView to attach and show live surface for targetUrl');
  }

  await assertNativeHwndMatchesAnchor(page, wbSurfaceId, 'Center Workbench split browser initial', 4);
  const beforeBox = await wbAnchor.boundingBox();
  const resizerBox = await resizer.boundingBox();
  if (!beforeBox || !resizerBox) {
    throw new Error('Expected valid bounding boxes for Center Workbench resizer and browser anchor');
  }

  // Drag split resizer left (widens right browser pane).
  await page.mouse.move(resizerBox.x + resizerBox.width / 2, resizerBox.y + 160);
  await page.mouse.down();
  await page.mouse.move(resizerBox.x - 90, resizerBox.y + 160, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(180);

  if ((await resizer.getAttribute('data-dragging')) !== 'false') {
    throw new Error('Expected workbench-resizer-horizontal data-dragging="false" after pointerup');
  }
  if ((await page.locator('.workbench-resizer__drag-overlay').count()) !== 0) {
    throw new Error('Expected workbench-resizer__drag-overlay to unmount after pointerup');
  }
  const afterExpand = await wbAnchor.boundingBox();
  if (!afterExpand || afterExpand.width <= beforeBox.width + 20) {
    throw new Error(
      `Expected WorkbenchSplitResizer left drag to widen browser pane (>20px), before=${JSON.stringify(beforeBox)} after=${JSON.stringify(afterExpand)}`,
    );
  }
  await assertNativeHwndMatchesAnchor(page, wbSurfaceId, 'Center Workbench split browser after expand', 2);

  // Drag split resizer right (narrows right browser pane).
  const resizerBox2 = await resizer.boundingBox();
  if (resizerBox2) {
    await page.mouse.move(resizerBox2.x + resizerBox2.width / 2, resizerBox2.y + 160);
    await page.mouse.down();
    await page.mouse.move(resizerBox2.x + 70, resizerBox2.y + 160, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(180);
  }
  const afterShrink = await wbAnchor.boundingBox();
  if (!afterShrink || afterShrink.width >= afterExpand.width - 20) {
    throw new Error(
      `Expected WorkbenchSplitResizer right drag to narrow browser pane (>20px), expand=${JSON.stringify(afterExpand)} shrink=${JSON.stringify(afterShrink)}`,
    );
  }
  await assertNativeHwndMatchesAnchor(page, wbSurfaceId, 'Center Workbench split browser after shrink', 2);

  // Opening and closing RightDock while Center Workbench owns a BrowserView must NEVER wipe or hide the Workbench browser.
  const openDockToggle = page.locator('[data-testid="side-panel-toggle"]:visible').first();
  if (await openDockToggle.isVisible().catch(() => false)) {
    await openDockToggle.click();
    await page.locator('[data-testid="app-browser-sidebar"]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
    const closeAgainBtn = page
      .locator('[data-testid="app-browser-sidebar"] [data-testid="side-panel-toggle"], [data-testid="side-dock-close-toggle"]')
      .first();
    if (await closeAgainBtn.isVisible().catch(() => false)) {
      await closeAgainBtn.click();
      await page.locator('[data-testid="app-browser-sidebar"]').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
    }
    await page.waitForTimeout(160);
    await assertNativeHwndMatchesAnchor(
      page,
      wbSurfaceId,
      'Center Workbench split browser survives RightDock open/close',
      3,
    );
  }

  await assertNoHorizontalOverflow(page, 'Center Workbench split browser 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '11-workbench-browser-split-1366x840');
}

/**
 * Verifies automatic per-thread tab reuse, explicit `newTab: true`, non-empty `displayUrl` /
 * `ownerThreadId` in `tabs`, and the single-BrowserView invariant (never splitting a second
 * BrowserView or popping RightDock when Workbench already owns the active browser pane).
 */
export async function verifyAgentTabAutoReuseAndSingleView({
  page,
  targetUrl,
  invokeBrowserAgent,
  extraSurfaceIds,
}) {
  const reuseThreadId = 'e2e-reuse-thread';
  const reuseSessionId = 'e2e-reuse-sess';

  const base = targetUrl.endsWith('/') ? targetUrl : `${targetUrl}/`;

  const first = await invokeBrowserAgent(page, {
    action: 'open',
    url: `${base}reuse-1`,
    threadId: reuseThreadId,
    sessionId: reuseSessionId,
    waitUntil: 'load',
    includeSnapshot: false,
  });
  if (!first?.ok || !first?.surfaceId || first.reused !== false) {
    throw new Error(`Expected first thread open to create a new surface (reused=false), got: ${JSON.stringify(first)}`);
  }
  extraSurfaceIds?.add(first.surfaceId);

  const tabsRes = await invokeBrowserAgent(page, {
    action: 'tabs',
    threadId: reuseThreadId,
    sessionId: reuseSessionId,
  });
  const matchedTab = Array.isArray(tabsRes?.tabs)
    ? tabsRes.tabs.find((t) => t.surfaceId === first.surfaceId)
    : null;
  if (
    !matchedTab ||
    !String(matchedTab.displayUrl || '').includes('/reuse-1') ||
    matchedTab.ownerThreadId !== reuseThreadId
  ) {
    throw new Error(
      `Expected tabs listing to expose displayUrl + ownerThreadId for ${first.surfaceId}, got: ${JSON.stringify(matchedTab || tabsRes)}`,
    );
  }

  // Second open on same thread WITHOUT surfaceId must reuse the exact same tab, keep RightDock closed,
  // and keep a single Workbench BrowserView (zero dual left+right browser split).
  const second = await invokeBrowserAgent(page, {
    action: 'open',
    url: `${base}reuse-2`,
    threadId: reuseThreadId,
    sessionId: reuseSessionId,
    waitUntil: 'load',
    includeSnapshot: false,
  });
  if (
    !second?.ok ||
    second.surfaceId !== first.surfaceId ||
    second.reused !== true ||
    !String(second.surface?.displayUrl || '').includes('/reuse-2')
  ) {
    throw new Error(
      `Expected second open without surfaceId on same thread to auto-reuse ${first.surfaceId} with reused=true, got: ${JSON.stringify(second)}`,
    );
  }

  // Explicitly dispatching a split browser event while Workbench already hosts a browser must reuse it in place.
  await page.evaluate((url) => {
    window.dispatchEvent(
      new CustomEvent('kite:workbench:open-browser', {
        cancelable: true,
        detail: { url, split: 'horizontal' },
      }),
    );
  }, `${base}split-dup`);
  await page.waitForTimeout(150);

  const wbStage = page.locator('[data-testid="unified-workbench-stage-layer"]');
  const wbBrowserCount = await wbStage.locator('.browser-runtime__anchor').count();
  if (wbBrowserCount !== 1) {
    throw new Error(`Expected single Workbench BrowserView (count=1) after auto-reuse + split event, got ${wbBrowserCount}`);
  }
  if (await page.locator('[data-testid="app-browser-sidebar"]').isVisible().catch(() => false)) {
    throw new Error('Expected RightDock to remain closed when Workbench already hosts the active BrowserView');
  }

  // Explicit newTab: true opens a distinct background surface on the same thread.
  const third = await invokeBrowserAgent(page, {
    action: 'open',
    url: `${base}newtab-1`,
    threadId: reuseThreadId,
    sessionId: reuseSessionId,
    background: true,
    newTab: true,
    waitUntil: 'none',
    includeSnapshot: false,
  });
  if (!third?.ok || !third?.surfaceId || third.surfaceId === first.surfaceId || third.reused !== false) {
    throw new Error(`Expected newTab=true to mint a distinct surface with reused=false, got: ${JSON.stringify(third)}`);
  }
  extraSurfaceIds?.add(third.surfaceId);
}
