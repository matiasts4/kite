import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'DESKTOP-SMOKE-01',
  title: 'Boot isolated desktop shell, verify full-height chrome + bottom StatusBar, real Tauri IPC, and open a Thread',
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

  // 1. Confirm real Tauri WebView2 runtime (not the Express browser mock shim).
  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  // 2. Verify full-height 3-column chrome at y=0, retired Code|Thread switcher, and 26px bottom StatusBar.
  await assertFullHeightShellChrome(page, 'DESKTOP-SMOKE-01 initial shell');
  const workMode = await page.evaluate(
    () => document.querySelector('.app-frame')?.getAttribute('data-work-mode') || null,
  );
  if (workMode !== 'chat') {
    throw new Error(`Expected default startup data-work-mode="chat", got ${JSON.stringify(workMode)}`);
  }
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="workspace-status-bar"]'),
    'Bottom telemetry StatusBar',
  );

  // 3. Either ChatView empty state ("New thread") or ChatHome (#chat-composer) renders immediately.
  const newThreadBtn = page.locator('section.chat-surface--empty button.secondary-button', {
    hasText: 'New thread',
  });
  const homeComposer = page.locator('section.chat-home #chat-composer');
  const activeTextarea = page.locator('.chat-surface--thread textarea.kite-composer-textarea');

  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector('section.chat-surface--empty button.secondary-button') ||
          document.querySelector('section.chat-home #chat-composer') ||
          document.querySelector('.chat-surface--thread textarea.kite-composer-textarea')
      ),
    null,
    { timeout: 15_000 }
  );

  await captureArtifactScreenshot(page, artifactsDir, '01-thread-mode-entered');

  if (await newThreadBtn.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(newThreadBtn, 'Thread empty state New thread button');
    await newThreadBtn.click();
  } else if (await homeComposer.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(homeComposer, 'ChatHome composer textarea');
  }

  // 4. Verify live SingleThreadPane composer is mounted and hit-testable (or ChatHome ready if thread not created from empty).
  await activeTextarea.first().waitFor({ state: 'visible', timeout: 15_000 });
  await assertVisibleAndClickableRect(activeTextarea.first(), 'Active Thread composer textarea');

  // Verify the composer accepts real typing without overlap or broken focus.
  await activeTextarea.first().click();
  await activeTextarea.first().fill('Smoke check draft');
  const typedValue = await activeTextarea.first().inputValue();
  if (typedValue !== 'Smoke check draft') {
    throw new Error(`Expected composer value "Smoke check draft", got ${JSON.stringify(typedValue)}`);
  }

  await captureArtifactScreenshot(page, artifactsDir, '02-active-thread-composer');

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during smoke run:\n${pageErrors.join('\n')}`);
  }
}
