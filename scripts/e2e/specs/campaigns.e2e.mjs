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

    // 2. Verify S6 Sidebar Declutter: Group Rooms lives in the lower sidebar footer replacing fixed Gallery,
    //    and neither standalone Campaigns nor upper-band Group Rooms clutter the sidebar.
    const footerGroupRoomsBtn = sidebar.locator('[data-testid="sidebar-nav-group-rooms"]');
    await footerGroupRoomsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await assertVisibleAndClickableRect(footerGroupRoomsBtn, 'Sidebar footer Group Rooms button');

    const fixedGalleryCount = await sidebar.locator('[data-testid="sidebar-nav-marketplace"]').count();
    if (fixedGalleryCount !== 0) {
      throw new Error(`Expected fixed Gallery button removed from Sidebar, found ${fixedGalleryCount}`);
    }
    const sidebarCampaignsCount = await sidebar
      .locator('button[aria-label="Campaigns"], button[aria-label="Campañas"]')
      .count();
    if (sidebarCampaignsCount !== 0) {
      throw new Error(`Expected standalone Campaigns button removed from Sidebar, found ${sidebarCampaignsCount}`);
    }
    const upperRoomsCount = await sidebar
      .locator('[data-testid="sidebar-agents-band"] button')
      .filter({ hasText: /Group Rooms|Salas grupales/i })
      .count();
    if (upperRoomsCount !== 0) {
      throw new Error(`Expected Group Rooms removed from upper Agents band, found ${upperRoomsCount}`);
    }

    // 3. Verify Agent-Native Continuous Evolution inside an Agent (Orion -> Control Panel -> Enable -> Evolution tab).
    const orionSidebarBtn = sidebar
      .locator('[data-testid="sidebar-agents-band"] button')
      .filter({ hasText: /Orion/i })
      .first();
    await orionSidebarBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await assertVisibleAndClickableRect(orionSidebarBtn, 'Sidebar Orion agent entry');
    await orionSidebarBtn.click();
    await page.waitForTimeout(200);

    const controlPanel = page.locator('[data-testid="agent-control-panel"]');
    if (!(await controlPanel.isVisible().catch(() => false))) {
      const inboxBtn = page.locator('button.agent-pane__inspector-toggle').first();
      await assertVisibleAndClickableRect(inboxBtn, 'Agent Inbox / Control Panel toggle');
      await inboxBtn.click();
      await controlPanel.waitFor({ state: 'visible', timeout: 10_000 });
    }

    const evolutionTab = controlPanel.locator('[data-testid="control-panel-tab-evolution"]');
    if (!(await evolutionTab.isVisible().catch(() => false))) {
      const overviewTab = controlPanel
        .getByRole('tab', { name: /Overview|Resumen/i })
        .first();
      await assertVisibleAndClickableRect(overviewTab, 'Agent Control Panel Overview tab');
      await overviewTab.click();
      await page.waitForTimeout(140);
      const enableEvolutionBtn = controlPanel.locator('[data-testid="control-panel-enable-evolution"]');
      await enableEvolutionBtn.waitFor({ state: 'visible', timeout: 8_000 });
      await assertVisibleAndClickableRect(enableEvolutionBtn, 'Enable Continuous Evolution button');
      await enableEvolutionBtn.click();
    } else {
      await assertVisibleAndClickableRect(evolutionTab, 'Agent Control Panel Evolution tab');
      await evolutionTab.click();
    }

    await evolutionTab.waitFor({ state: 'visible', timeout: 8_000 });
    const evoGoalInput = controlPanel.locator('[data-testid="agent-evolution-goal-input"]');
    await evoGoalInput.waitFor({ state: 'visible', timeout: 8_000 });
    await evoGoalInput.fill('Iteratively refine multi-pass autonomous agent UX with Swarm.');
    await assertNoSiblingOverlap(
      controlPanel.locator('[role="tablist"] [role="tab"]'),
      'Agent Control Panel tabs with Evolution at 1366x840',
      { minCount: 4 },
    );
    await assertNoHorizontalOverflow(page, 'AgentEvolutionPanel (1366x840)', [
      '[data-testid="agent-control-panel"]',
      '.agent-evolution-panel',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, 'agent-evolution-panel-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(200);
    await assertNoHorizontalOverflow(page, 'AgentEvolutionPanel (960x680)', [
      '[data-testid="agent-control-panel"]',
      '.agent-evolution-panel',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, 'agent-evolution-panel-960x680');

    // 4. Open cross-agent CampaignsView directly from AgentEvolutionPanel ("All Agents Review").
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(160);
    const allReviewBtn = controlPanel.locator('[data-testid="agent-evolution-all-review"]');
    await assertVisibleAndClickableRect(allReviewBtn, 'AgentEvolutionPanel All Agents Review button');
    await allReviewBtn.click();

    const campaignsPane = page.locator('section.campaigns-pane');
    await campaignsPane.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(200);

    await auditCampaignsViewport(page, artifactsDir, 'campaigns-1366x840', 1366, 840);

    // 5. Open zero-config CampaignEditorDrawer, verify zero raw <select>, 1-step goal flow, and Advanced disclosure.
    const newCampaignBtn = campaignsPane
      .getByRole('button', { name: /New campaign|Create Campaign|Nueva campaña|Crear campaña/i })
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

    // Verify 1-step zero-config Goal input is visible immediately without expanding Advanced.
    const goalInput = editorDialog.locator('[data-testid="campaign-goal-input"]');
    await goalInput.waitFor({ state: 'visible', timeout: 5_000 });
    await goalInput.fill('Improve autonomous campaign continuity and reduce approval friction.');

    // Verify SelectMenu interaction (Campaign execution mode) and visible trigger labels.
    const execModeCombobox = editorDialog
      .locator('[role="combobox"][aria-label="Campaign execution mode"], [role="combobox"][aria-label="Modo de ejecución de la campaña"]')
      .first();
    await assertVisibleAndClickableRect(execModeCombobox, 'Campaign execution mode SelectMenu');
    await execModeCombobox.click();
    const proposeOption = page.locator('[role="listbox"] [role="option"]', {
      hasText: /Propose First|Proponer primero/i,
    });
    await proposeOption.waitFor({ state: 'visible', timeout: 5_000 });
    await proposeOption.click();
    await page.waitForTimeout(120);

    const nameInput = editorDialog.locator('input.campaigns-input[type="text"]').first();
    await nameInput.waitFor({ state: 'visible', timeout: 5_000 });
    await nameInput.fill('E2E Zero-Config Verification Campaign');

    await assertNoHorizontalOverflow(page, 'CampaignEditorDrawer Zero-Config (1366x840)', [
      '.campaigns-modal',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, 'campaigns-editor-1366x840');

    // Expand collapsed-by-default Advanced disclosure and verify Debate/Canary/Focus Charter controls.
    const advancedToggle = editorDialog.locator('[data-testid="campaign-advanced-toggle"]');
    await assertVisibleAndClickableRect(advancedToggle, 'Advanced options toggle');
    await advancedToggle.click();
    await page.waitForTimeout(140);

    // Every SelectMenu trigger inside the expanded editor must render non-empty visible text.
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

    const canaryBtn = editorDialog.getByRole('button', { name: /Canary/i }).first();
    if (await canaryBtn.isVisible().catch(() => false)) {
      await assertVisibleAndClickableRect(canaryBtn, 'Canary preset button');
      await canaryBtn.click();
      await page.waitForTimeout(120);
    }

    const focusTitleInput = editorDialog
      .locator('.campaigns-focus-card input.campaigns-input[type="text"]')
      .first();
    await focusTitleInput.waitFor({ state: 'visible', timeout: 5_000 });
    await focusTitleInput.fill('E2E Focus Charter Check');

    await assertNoHorizontalOverflow(page, 'CampaignEditorDrawer Advanced (1366x840)', [
      '.campaigns-modal',
      '.campaigns-focus-card',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, 'campaigns-editor-advanced-1366x840');

    // Close editor drawer cleanly.
    const closeEditorBtn = editorDialog
      .locator('button[aria-label="Close campaign editor"], button[aria-label="Cerrar editor de campaña"]')
      .first();
    await assertVisibleAndClickableRect(closeEditorBtn, 'Close campaign editor button');
    await closeEditorBtn.click();
    await editorDialog.waitFor({ state: 'detached', timeout: 10_000 });

    // 6. Verify narrow viewport layout (960x680) without overflow or overlap.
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
