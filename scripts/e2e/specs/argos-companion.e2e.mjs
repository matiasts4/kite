import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { enterActiveThreadComposer } from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'ARGOS-COMPANION-01',
  title:
    'Verify ArgosCompanionBar renders as fixed viewport overlay above StageBackdrop with zero .workspace-shell layout shift, auto-focus, snapshot handoff, and full dismissal/toggle paths',
};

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

  await enterActiveThreadComposer(page);

  const shellRectBefore = await page.evaluate(() => {
    const shell = document.querySelector('.workspace-shell');
    if (!shell) return null;
    const r = shell.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height };
  });
  if (!shellRectBefore || shellRectBefore.height < 100) {
    throw new Error(
      `Expected valid .workspace-shell bounding rect before Companion Bar, got: ${JSON.stringify(shellRectBefore)}`
    );
  }

  const dispatchAltSpace = () =>
    page.evaluate(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          altKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
    });

  await dispatchAltSpace();
  const companionBar = page.locator('[data-testid="argos-companion-bar"]');
  await companionBar.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(150);

  // Verify fixed positioning, z-index above StageBackdrop/workspace chrome, zero .workspace-shell shift, and input auto-focus.
  const companionGeom = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="argos-companion-bar"]');
    const shell = document.querySelector('.workspace-shell');
    if (!bar || !shell) return null;
    const style = window.getComputedStyle(bar);
    const barRect = bar.getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    return {
      position: style.position,
      zIndex: Number.parseInt(style.zIndex || '0', 10),
      activeTestId: document.activeElement?.getAttribute('data-testid') || null,
      barRect: {
        left: barRect.left,
        top: barRect.top,
        right: barRect.right,
        bottom: barRect.bottom,
        width: barRect.width,
        height: barRect.height,
      },
      shellRect: {
        top: shellRect.top,
        bottom: shellRect.bottom,
        height: shellRect.height,
      },
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
    };
  });
  if (!companionGeom) {
    throw new Error('Failed to measure ArgosCompanionBar or .workspace-shell geometry');
  }
  if (companionGeom.position !== 'fixed' || !(companionGeom.zIndex >= 9000)) {
    throw new Error(
      `Expected ArgosCompanionBar position=fixed and zIndex>=9000, got: ${JSON.stringify(companionGeom)}`
    );
  }
  if (companionGeom.activeTestId !== 'argos-companion-input') {
    throw new Error(
      `Expected ArgosCompanionBar input to receive auto-focus on open, got activeElement=${JSON.stringify(companionGeom.activeTestId)}`
    );
  }
  if (
    Math.abs(companionGeom.shellRect.top - shellRectBefore.top) > 0.5 ||
    Math.abs(companionGeom.shellRect.bottom - shellRectBefore.bottom) > 0.5 ||
    Math.abs(companionGeom.shellRect.height - shellRectBefore.height) > 0.5
  ) {
    throw new Error(
      `ArgosCompanionBar shifted .workspace-shell geometry! before=${JSON.stringify(shellRectBefore)} after=${JSON.stringify(companionGeom.shellRect)}`
    );
  }
  if (
    companionGeom.barRect.left < 0 ||
    companionGeom.barRect.top < 0 ||
    companionGeom.barRect.right > companionGeom.viewport.width + 0.5 ||
    companionGeom.barRect.bottom > companionGeom.viewport.height + 0.5
  ) {
    throw new Error(
      `ArgosCompanionBar escaped 1366x840 viewport bounds: ${JSON.stringify(companionGeom)}`
    );
  }

  for (const [testId, label] of [
    ['argos-companion-status-pill', 'Companion status pill'],
    ['argos-companion-attach-context-btn', 'Companion attach context button'],
    ['argos-companion-context-badge', 'Companion initial context badge'],
    ['argos-companion-close-btn', 'Companion close button'],
    ['argos-companion-input', 'Companion input'],
    ['argos-companion-send-btn', 'Companion send button'],
    ['argos-companion-mic-btn', 'Companion mic mute button'],
    ['argos-companion-speaker-btn', 'Companion speaker mute button'],
    ['argos-companion-transfer-btn', 'Companion transfer button'],
    ['argos-companion-end-btn', 'Companion end button'],
  ]) {
    await assertVisibleAndClickableRect(page.locator(`[data-testid="${testId}"]`), label);
  }

  await assertNoHorizontalOverflow(page, 'ArgosCompanionBar (1366x840)', [
    '[data-testid="argos-companion-bar"]',
    '.titlebar',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-argos-companion-bar-1366x840');

  // Compact viewport check (960x680)
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  const compactBarBox = await companionBar.boundingBox();
  if (
    !compactBarBox ||
    compactBarBox.x < 0 ||
    compactBarBox.y < 0 ||
    compactBarBox.x + compactBarBox.width > 960.5 ||
    compactBarBox.y + compactBarBox.height > 680.5
  ) {
    throw new Error(
      `ArgosCompanionBar out of bounds at 960x680: ${JSON.stringify(compactBarBox)}`
    );
  }
  await assertNoHorizontalOverflow(page, 'ArgosCompanionBar (960x680)', [
    '[data-testid="argos-companion-bar"]',
    '.titlebar',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-argos-companion-bar-960x680');

  // Restore standard viewport and verify Escape, Alt+Space toggle, global hotkey wasFocused flag, and Close button.
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);

  await page.keyboard.press('Escape');
  await companionBar.waitFor({ state: 'hidden', timeout: 10_000 });

  await dispatchAltSpace();
  await companionBar.waitFor({ state: 'visible', timeout: 10_000 });
  await dispatchAltSpace();
  await companionBar.waitFor({ state: 'hidden', timeout: 10_000 });

  // Simulate OS global hotkey when window was unfocused (wasFocused: false) -> always opens and stays open on repeat
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:companion-global-hotkey', {
        detail: { shortcut: 'Alt+Space', source: 'os-global-hotkey', wasFocused: false },
      })
    );
  });
  await companionBar.waitFor({ state: 'visible', timeout: 10_000 });
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:companion-global-hotkey', {
        detail: { shortcut: 'Alt+Space', source: 'os-global-hotkey', wasFocused: false },
      })
    );
  });
  await page.waitForTimeout(100);
  await companionBar.waitFor({ state: 'visible', timeout: 5_000 });

  // When window was already focused (wasFocused: true) -> single event toggles bar closed
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:companion-global-hotkey', {
        detail: { shortcut: 'Alt+Space', source: 'os-global-hotkey', wasFocused: true },
      })
    );
  });
  await companionBar.waitFor({ state: 'hidden', timeout: 10_000 });

  // Re-open via Alt+Space and verify non-destructive Close (x) button dismissal
  await dispatchAltSpace();
  await companionBar.waitFor({ state: 'visible', timeout: 10_000 });
  const barCloseBtn = page.locator('[data-testid="argos-companion-close-btn"]');
  await assertVisibleAndClickableRect(barCloseBtn, 'Companion close button before click');
  await barCloseBtn.click();
  await companionBar.waitFor({ state: 'hidden', timeout: 10_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in ARGOS-COMPANION-01:\n${pageErrors.join('\n')}`);
  }
}
