import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const id = 'SUBAGENTS-SETTINGS-01';
export const title =
  'Verify fast Subagents Settings hydration, race-safe save/persistence, policy controls, orchestrator picker, and 1366x840 / 960x680 layout';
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

  // 1. Open Settings via genuine click on Sidebar Footer Settings button.
  const settingsBtn = page
    .locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]')
    .first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();

  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 25_000 });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });

  // 2. Navigate to Subagents tab via genuine click and verify fast hydration.
  const subagentsNavBtn = dialog.locator('button[data-settings-nav="subagents"]');
  await assertVisibleAndClickableRect(subagentsNavBtn, 'Settings nav tab "subagents"');
  const navStartMs = Date.now();
  await subagentsNavBtn.click();

  const pane = dialog.locator('section.application-settings-pane[data-settings-tab="subagents"]');
  await pane.waitFor({ state: 'visible', timeout: 10_000 });

  const orchProviderCombo = pane.getByRole('combobox', {
    name: /^(Orchestrator provider|Proveedor de orquestador)$/i,
  });
  await orchProviderCombo.waitFor({ state: 'visible', timeout: 10_000 });
  // Wait for Phase 1 cached settings hydration to finish enabling controls quickly.
  await page.waitForFunction(
    () => {
      const btn = document.querySelector(
        'button[aria-label="Orchestrator provider"], button[aria-label="Proveedor de orquestador"]'
      );
      return Boolean(btn && !btn.hasAttribute('disabled'));
    },
    null,
    { timeout: 6_000 }
  );
  const hydrateMs = Date.now() - navStartMs;
  if (hydrateMs > 6_000) {
    throw new Error(`Expected fast SubagentsTab hydration (<= 6000ms), took ${hydrateMs}ms`);
  }

  await page.evaluate(() => {
    const scrollEl = document.querySelector(
      'section.application-settings-pane[data-settings-tab="subagents"] .application-settings'
    );
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(160);

  await assertNoHorizontalOverflow(page, 'Settings tab subagents default (1366x840)', [
    '.application-settings-pane',
    '.application-settings__column',
  ]);
  await assertNoSiblingOverlap(
    dialog.locator('.settings-rail .settings-rail__row'),
    'Settings rail rows (subagents)',
    { minCount: 4 }
  );
  await captureArtifactScreenshot(page, artifactsDir, '01-settings-subagents-default-1366x840');

  // 3. Verify fast IPC contract directly (cachedOnly read + fast save without 23-CLI re-probe).
  const ipcMetrics = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const t0 = performance.now();
    const fastRead = await invoke('get_subagent_settings', { request: { cachedOnly: true } });
    const fastReadMs = Math.round(performance.now() - t0);

    const t1 = performance.now();
    const saved = await invoke('save_subagent_settings', {
      request: {
        settings: {
          stack: [
            { provider: 'antigravity', model: 'gemini-4-hydrogen', effort: 'low', enabled: true },
            { provider: 'antigravity', model: 'gemini-4-neon', effort: 'high', enabled: true },
          ],
          defaultDelegation: {
            provider: 'antigravity',
            model: 'gemini-4-hydrogen',
            effort: 'low',
          },
          defaultOrchestrator: null,
          browserDelegation: null,
          overridePolicy: 'allow',
          defaultAccessMode: 'fullAccess',
        },
      },
    });
    const saveMs = Math.round(performance.now() - t1);

    const t2 = performance.now();
    const verifyRead = await invoke('get_subagent_settings', { request: { cachedOnly: true } });
    const verifyReadMs = Math.round(performance.now() - t2);

    return { fastRead, fastReadMs, saved, saveMs, verifyRead, verifyReadMs };
  });

  if (!ipcMetrics.fastRead?.ok) {
    throw new Error(`get_subagent_settings(cachedOnly) failed: ${JSON.stringify(ipcMetrics.fastRead)}`);
  }
  if (!ipcMetrics.saved?.ok) {
    throw new Error(`save_subagent_settings failed: ${JSON.stringify(ipcMetrics.saved)}`);
  }
  if (ipcMetrics.fastReadMs > 2_500 || ipcMetrics.saveMs > 2_500 || ipcMetrics.verifyReadMs > 2_500) {
    throw new Error(
      `Expected fast Subagents IPC (<= 2500ms), got read=${ipcMetrics.fastReadMs}ms save=${ipcMetrics.saveMs}ms verify=${ipcMetrics.verifyReadMs}ms`
    );
  }
  const savedStack = ipcMetrics.verifyRead?.settings?.stack || [];
  if (
    savedStack.length !== 2 ||
    savedStack[0]?.model !== 'gemini-4-hydrogen' ||
    savedStack[1]?.model !== 'gemini-4-neon' ||
    ipcMetrics.verifyRead?.settings?.overridePolicy !== 'allow'
  ) {
    throw new Error(`Persisted subagent settings mismatch: ${JSON.stringify(ipcMetrics.verifyRead?.settings)}`);
  }

  // 4. Switch to General and back to Subagents via genuine clicks to verify UI re-hydrates configured stack cleanly.
  const generalNavBtn = dialog.locator('button[data-settings-nav="general"]');
  await assertVisibleAndClickableRect(generalNavBtn, 'Settings nav tab "general"');
  await generalNavBtn.click();
  await dialog.locator('section.application-settings-pane[data-settings-tab="general"]').waitFor({
    state: 'visible',
    timeout: 8_000,
  });

  await assertVisibleAndClickableRect(subagentsNavBtn, 'Settings nav tab "subagents" (return)');
  await subagentsNavBtn.click();
  await pane.waitFor({ state: 'visible', timeout: 8_000 });
  await pane.getByText('gemini-4-hydrogen').first().waitFor({ state: 'visible', timeout: 8_000 });
  await pane.getByText('gemini-4-neon').first().waitFor({ state: 'visible', timeout: 8_000 });

  await page.evaluate(() => {
    const scrollEl = document.querySelector(
      'section.application-settings-pane[data-settings-tab="subagents"] .application-settings'
    );
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, 'Settings tab subagents configured (1366x840)', [
    '.application-settings-pane',
    '.application-settings__column',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-settings-subagents-configured-1366x840');

  // 5. Exercise active interactive orchestrator state then restore Automatic.
  const orchHeading = pane.locator('h3', {
    hasText: /Default orchestrator model \(Large threads\)|Modelo predeterminado de orquestador \(Threads grandes\)/i,
  });
  await orchHeading.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  await assertVisibleAndClickableRect(orchProviderCombo, 'Orchestrator provider combobox');
  await orchProviderCombo.click();

  const openMenu = page.locator('[data-select-menu="true"]');
  await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const agyOption = openMenu.locator('[role="option"]', { hasText: /Antigravity/i }).first();
  if (await agyOption.isVisible().catch(() => false)) {
    await agyOption.click();
  } else {
    await openMenu.locator('[role="option"]').nth(1).click();
  }
  await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});

  const orchModelCombo = pane.getByRole('combobox', {
    name: /^(Orchestrator model|Modelo de orquestador)$/i,
  });
  await assertVisibleAndClickableRect(orchModelCombo, 'Orchestrator model combobox');
  await page
    .waitForFunction(
      () => {
        const btn = document.querySelector(
          'button[aria-label="Orchestrator model"], button[aria-label="Modelo de orquestador"]'
        );
        return Boolean(
          btn &&
            !btn.textContent?.includes('Loading models...') &&
            !btn.textContent?.includes('Cargando modelos...')
        );
      },
      null,
      { timeout: 4_000 }
    )
    .catch(() => {});
  await page.waitForTimeout(150);

  await orchModelCombo.click();
  await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const modelOptions = openMenu.locator('[role="option"]');
  if ((await modelOptions.count()) > 0) {
    await modelOptions.first().click();
  } else {
    await page.keyboard.press('Escape');
  }
  await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, 'Settings tab subagents active orchestrator (1366x840)', [
    '.application-settings-pane',
    '.application-settings__column',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03-settings-subagents-orchestrator-1366x840');

  // Restore Automatic cleanly.
  await assertVisibleAndClickableRect(orchProviderCombo, 'Orchestrator provider combobox (restore)');
  await orchProviderCombo.click();
  await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
  await openMenu.locator('[role="option"]', { hasText: /^(Automatic|Automático)/i }).first().click();
  await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
  await orchModelCombo.waitFor({ state: 'hidden', timeout: 5_000 });

  // 5b. Verify Workspace Isolation Engine card (Native Git <-> KiteSpace roundtrip) and probe rendering.
  const wsBackendSection = pane.locator('[data-testid="workspace-backend-section"]');
  await wsBackendSection.scrollIntoViewIfNeeded();
  await wsBackendSection.waitFor({ state: 'visible', timeout: 8_000 });
  const kiteSpaceBtn = pane.locator('[data-testid="workspace-backend-option-kite_space"]');
  const nativeGitBtn = pane.locator('[data-testid="workspace-backend-option-native_git"]');
  const activeBadge = pane.locator('[data-testid="workspace-backend-active-badge"]');
  await assertVisibleAndClickableRect(kiteSpaceBtn, 'Workspace backend KiteSpace toggle');
  await kiteSpaceBtn.click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="workspace-backend-active-badge"]');
      return Boolean(el && /KiteSpace/i.test(el.textContent || ''));
    },
    null,
    { timeout: 6_000 }
  );
  await page.waitForTimeout(220);
  await assertNoHorizontalOverflow(page, 'Settings tab workspace backend KiteSpace (1366x840)', [
    '.application-settings-pane',
    '.application-settings__column',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03b-settings-workspace-backend-1366x840');
  await assertVisibleAndClickableRect(nativeGitBtn, 'Workspace backend Native Git restore');
  await nativeGitBtn.click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="workspace-backend-active-badge"]');
      return Boolean(el && /Native Git/i.test(el.textContent || ''));
    },
    null,
    { timeout: 6_000 }
  );
  await activeBadge.waitFor({ state: 'visible', timeout: 5_000 });

  // 6. Verify compact 960x680 layout with configured stack & zero overflow.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.evaluate(() => {
    const scrollEl = document.querySelector(
      'section.application-settings-pane[data-settings-tab="subagents"] .application-settings'
    );
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, 'Settings tab subagents compact (960x680)', [
    '.application-settings-pane',
    '.application-settings__column',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-settings-subagents-compact-960x680');

  // 7. Restore viewport and close Settings cleanly.
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(120);
  const closeBtn = dialog.locator('button.settings-modal-close');
  await assertVisibleAndClickableRect(closeBtn, 'Settings close button');
  await closeBtn.click();
  await backdrop.waitFor({ state: 'hidden', timeout: 8_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected page errors during SUBAGENTS-SETTINGS-01: ${pageErrors.join(' | ')}`);
  }
}
