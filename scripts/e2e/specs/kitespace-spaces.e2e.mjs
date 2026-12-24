import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'KITESPACE-SPACES-01',
  title:
    'Verify unified actionable Spaces mod (kitespace-spaces) end-to-end via real Tauri IPC across 1366x840 and 960x680',
};

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

async function assertPopoverClean(page, popoverLocator, label) {
  await popoverLocator.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(240);

  const metrics = await popoverLocator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollW: el.scrollWidth,
      clientW: el.clientWidth,
      text: el.innerText || '',
    };
  });

  if (
    metrics.left < -1 ||
    metrics.top < -1 ||
    metrics.right > metrics.vw + 2 ||
    metrics.bottom > metrics.vh + 2
  ) {
    throw new Error(
      `[${label}] Popover clips outside viewport: rect=(${metrics.left.toFixed(1)},${metrics.top.toFixed(1)}..${metrics.right.toFixed(1)},${metrics.bottom.toFixed(1)}) viewport=${metrics.vw}x${metrics.vh}`,
    );
  }
  if (metrics.scrollW > metrics.clientW + 2) {
    throw new Error(
      `[${label}] Popover overflows horizontally: scrollWidth=${metrics.scrollW} > clientWidth=${metrics.clientW}`,
    );
  }
  if (EMOJI_RE.test(metrics.text)) {
    throw new Error(`[${label}] Unexpected emoji glyph detected inside Spaces popover`);
  }
}

export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(250);
  await assertFullHeightShellChrome(page, 'KITESPACE-SPACES-01 initial 1366x840');

  // Enable `kitespace-spaces` via legacy ID migration check (`kitespace-slots` -> `kitespace-spaces`)
  // in localStorage and trigger runtime reload so real migration + pill mounting are verified live.
  await page.evaluate(() => {
    localStorage.setItem(
      'kite.regionModsState.v1',
      JSON.stringify({
        enabledById: {
          'kitespace-slots': {
            enabled: true,
            region: 'status-bar',
            regions: ['titlebar.pill'],
            order: 0,
          },
        },
      }),
    );
    window.dispatchEvent(new CustomEvent('kite:region-mods-changed'));
  });

  const pill = page.locator('[data-testid="titlebar-mod-pill-kitespace-spaces"]');
  await pill.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(pill, 'Spaces StatusBar pill (migrated from kitespace-slots)');
  await assertNoHorizontalOverflow(page, 'KITESPACE-SPACES-01 1366x840 with pill');

  // Open Spaces popover at 1366x840
  await pill.click();
  const popover = page.locator('[data-testid="titlebar-mod-popover-kitespace-spaces"]');
  await assertPopoverClean(page, popover, 'Spaces popover 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '01-spaces-popover-1366x840');

  // Test live Rust IPC: Warm +2 -> Create isolated solo Space -> Inspect Diff -> Discard & Recycle
  const warmBtn = popover.locator('[data-testid="kitespace-spaces-warm-btn"]');
  await assertVisibleAndClickableRect(warmBtn, 'Warm +2 button');
  await warmBtn.click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="kitespace-spaces-counts"]');
      return Boolean(el && /[1-9]\d*w/.test(el.textContent || ''));
    },
    null,
    { timeout: 15_000 },
  );

  const intentInput = popover.locator('[data-testid="kitespace-spaces-intent-input"]');
  await intentInput.fill('E2E Solo Space Check');
  const newChatBtn = popover.locator('[data-testid="kitespace-spaces-new-chat-btn"]');
  await assertVisibleAndClickableRect(newChatBtn, 'New Space Chat button');
  await newChatBtn.click();

  const firstRow = popover.locator('[data-testid^="kitespace-space-row-"]').first();
  await firstRow.waitFor({ state: 'visible', timeout: 15_000 });
  const rowTestId = await firstRow.getAttribute('data-testid');
  const txId = (rowTestId || '').replace('kitespace-space-row-', '');
  if (!txId) {
    throw new Error(`Expected space row txId, got ${JSON.stringify(rowTestId)}`);
  }

  // Open inline Diff drawer and capture active Space state at 1366x840
  const diffBtn = popover.locator(`[data-testid="kitespace-space-diff-${txId}"]`);
  await diffBtn.click();
  await popover
    .locator(`[data-testid="kitespace-space-diff-drawer-${txId}"]`)
    .waitFor({ state: 'visible', timeout: 10_000 });
  await captureArtifactScreenshot(page, artifactsDir, '02-spaces-active-diff-1366x840');

  // Verify compact 960x680 viewport with popover open
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(300);
  await assertPopoverClean(page, popover, 'Spaces popover 960x680');
  await assertNoHorizontalOverflow(page, 'KITESPACE-SPACES-01 960x680');
  await captureArtifactScreenshot(page, artifactsDir, '03-spaces-popover-960x680');

  // Cleanly discard & recycle the Space back to warm pool
  const discardBtn = popover.locator(`[data-testid="kitespace-space-discard-${txId}"]`);
  await discardBtn.click();
  await firstRow.waitFor({ state: 'detached', timeout: 10_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected page errors during KITESPACE-SPACES-01: ${pageErrors.join('; ')}`);
  }
}
