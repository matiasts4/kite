import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'CAMPAIGNS-01',
  title:
    'Verify Evolution Campaigns surface, CampaignEditorDrawer SelectMenu & Focus Charter inputs, and 1366x840 / 960x680 layout geometry',
};

async function auditCampaignsViewport(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '.titlebar',
    '[data-testid="sidebar"]',
    'section.campaigns-pane',
    '.campaigns-rail',
    '.campaigns-main',
    '.campaigns-hero-card',
    '.campaigns-pipeline',
  ]);

  await assertNoSiblingOverlap(
    page.locator('fieldset[aria-label="Work mode"] button'),
    `TitleBar Work mode buttons at ${tag}`,
    { minCount: 2 },
  );
  await assertNoSiblingOverlap(
    page.locator('.titlebar__trailing button'),
    `TitleBar trailing controls at ${tag}`,
    { minCount: 3 },
  );

  const toolbarButtons = page.locator('section.campaigns-pane .campaigns-toolbar > *');
  if ((await toolbarButtons.count()) >= 2) {
    await assertNoSiblingOverlap(
      toolbarButtons,
      `Campaigns toolbar controls at ${tag}`,
      { minCount: 2 },
    );
  }

  const subtabs = page.locator('section.campaigns-pane .campaigns-subtabs > *');
  if ((await subtabs.count()) >= 2) {
    await assertNoSiblingOverlap(
      subtabs,
      `Campaigns subtabs at ${tag}`,
      { minCount: 2 },
    );
  }

  await captureArtifactScreenshot(page, artifactsDir, tag);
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
  const consoleErrors = [];
  const onConsole = (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  };
  page.on('console', onConsole);

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);

    await page.setViewportSize({ width: 1366, height: 840 });

    // 1. Enter unified Thread/Agents mode via TitleBar toggle.
    const threadModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
    await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
    if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
      await threadModeBtn.click();
    }

    const sidebar = page.locator('[data-testid="sidebar"]');
    await sidebar.waitFor({ state: 'visible', timeout: 15_000 });

    // 2. Click Campaigns entry in SidebarQuickNav and verify CampaignsView mounts cleanly.
    const sidebarCampaignsBtn = sidebar.locator('button[aria-label="Campaigns"]');
    await sidebarCampaignsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await assertVisibleAndClickableRect(sidebarCampaignsBtn, 'Sidebar Campaigns button');
    await sidebarCampaignsBtn.click();

    const campaignsPane = page.locator('section.campaigns-pane');
    await campaignsPane.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(200);

    await auditCampaignsViewport(page, artifactsDir, 'campaigns-1366x840', 1366, 840);

    // 3. Open CampaignEditorDrawer, verify zero raw <select>, test SelectMenu + Canary/Focus Charter inputs.
    const newCampaignBtn = campaignsPane
      .getByRole('button', { name: /New campaign|Create Campaign/i })
      .first();
    await assertVisibleAndClickableRect(newCampaignBtn, 'New campaign button');
    await newCampaignBtn.click();

    const editorDialog = page.locator('.campaigns-modal-backdrop[role="dialog"]');
    await editorDialog.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(160);

    const rawSelectCount = await page
      .locator('section.campaigns-pane select, .campaigns-modal select')
      .count();
    if (rawSelectCount !== 0) {
      throw new Error(`Expected zero raw <select> elements in CampaignsView/Editor, found ${rawSelectCount}`);
    }

    // Verify SelectMenu interaction (Campaign execution mode) and visible trigger labels.
    const execModeCombobox = editorDialog.locator('[role="combobox"][aria-label="Campaign execution mode"]');
    await assertVisibleAndClickableRect(execModeCombobox, 'Campaign execution mode SelectMenu');
    await execModeCombobox.click();
    const proposeOption = page.locator('[role="listbox"] [role="option"]', {
      hasText: /Propose First/i,
    });
    await proposeOption.waitFor({ state: 'visible', timeout: 5_000 });
    await proposeOption.click();
    await page.waitForTimeout(120);

    // Every SelectMenu trigger inside the editor must render non-empty visible text.
    const comboboxes = editorDialog.locator('[role="combobox"]');
    const comboCount = await comboboxes.count();
    for (let i = 0; i < comboCount; i += 1) {
      const box = comboboxes.nth(i);
      const label = (await box.getAttribute('aria-label')) || `combobox#${i}`;
      const text = ((await box.innerText()) || '').trim();
      if (!text) {
        throw new Error(`SelectMenu trigger "${label}" rendered with empty label text`);
      }
    }

    // Test Canary preset button if present (optional T13 enhancement), and Focus Charter inputs.
    const canaryBtn = editorDialog.getByRole('button', { name: /Canary/i }).first();
    if (await canaryBtn.isVisible().catch(() => false)) {
      await assertVisibleAndClickableRect(canaryBtn, 'Canary preset button');
      await canaryBtn.click();
      await page.waitForTimeout(120);
    }

    const nameInput = editorDialog.locator('input.campaigns-input[type="text"]').first();
    await nameInput.waitFor({ state: 'visible', timeout: 5_000 });
    await nameInput.fill('E2E Canary Verification Campaign');

    const focusTitleInput = editorDialog
      .locator('.campaigns-focus-card input.campaigns-input[type="text"]')
      .first();
    await focusTitleInput.waitFor({ state: 'visible', timeout: 5_000 });
    await focusTitleInput.fill('E2E Focus Charter Check');

    await assertNoHorizontalOverflow(page, 'CampaignEditorDrawer (1366x840)', [
      '.campaigns-modal',
      '.campaigns-focus-card',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, 'campaigns-editor-1366x840');

    // Close editor drawer cleanly.
    const closeEditorBtn = editorDialog.locator('button[aria-label="Close campaign editor"]');
    await assertVisibleAndClickableRect(closeEditorBtn, 'Close campaign editor button');
    await closeEditorBtn.click();
    await editorDialog.waitFor({ state: 'detached', timeout: 10_000 });

    // 4. Verify narrow viewport layout (960x680) without overflow or overlap.
    await auditCampaignsViewport(page, artifactsDir, 'campaigns-960x680', 960, 680);

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors during CAMPAIGNS-01:\n${pageErrors.join('\n')}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Console errors during CAMPAIGNS-01:\n${consoleErrors.join('\n')}`);
    }
  } finally {
    page.off('console', onConsole);
  }
}
