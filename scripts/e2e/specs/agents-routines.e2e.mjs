import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'AGENTS-ROUTINES-01',
  title: 'Verify unified Thread + Agents team band, Agent control panel, Routines surface, and 2-mode TitleBar compact/standard layout',
};

async function auditAgentViewport(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '.titlebar',
    '[data-testid="sidebar"]',
    '[data-testid="sidebar-agents-band"]',
    'section.agent-pane',
    'section.agent-editor',
    'section.agents-hub',
    'section.empty-roster-surface',
    'section.routine-pane',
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

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Confirm top TitleBar shows 2 modes (Code | Thread) with Agent removed, then switch to Thread mode.
  const removedAgentModeCount = await page
    .locator('fieldset[aria-label="Work mode"] button[data-label="Agent"]')
    .count();
  if (removedAgentModeCount !== 0) {
    throw new Error(`Expected top-bar Agent mode button to be removed, found ${removedAgentModeCount}`);
  }

  const threadModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
  await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
  if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
    await threadModeBtn.click();
  }

  const pressed = await threadModeBtn.getAttribute('aria-pressed');
  if (pressed !== 'true') {
    throw new Error(`Expected Thread mode button aria-pressed="true", got ${JSON.stringify(pressed)}`);
  }

  // 2. Wait for Sidebar and fixed Agents team band, then select an agent inside unified Thread mode.
  const sidebar = page.locator('[data-testid="sidebar"]');
  await sidebar.waitFor({ state: 'visible', timeout: 15_000 });
  const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
  await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

  const firstAgentRow = agentsBand.locator('.sidebar-agent-row__select').first();
  if (await firstAgentRow.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(firstAgentRow, 'First agent row in unified Thread sidebar');
    await firstAgentRow.click();
  } else {
    const newAgentBtn = agentsBand.locator('button[aria-label="New agent"]');
    await assertVisibleAndClickableRect(newAgentBtn, 'New agent button in unified Thread sidebar');
    await newAgentBtn.click();
  }

  await page.waitForFunction(
    () => {
      const isVisible = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      return (
        isVisible('section.agent-pane header.agent-pane__header') ||
        isVisible('section.agent-pane .agent-chat-shell') ||
        isVisible('section.agent-editor') ||
        isVisible('section.empty-roster-surface')
      );
    },
    null,
    { timeout: 15_000 },
  );

  await auditAgentViewport(page, artifactsDir, '01-unified-agent-1366x840', 1366, 840);

  // 2b. Verify Agent Control Panel tabs (Suggestions & Overview) + Edit mode tabs cleanly at 1366x840.
  const controlTablist = page.locator('[role="tablist"][aria-label="Control panel sections"]');
  if (await controlTablist.isVisible().catch(() => false)) {
    const suggestionsTab = controlTablist.getByRole('tab', { name: /Suggestions/i });
    await assertVisibleAndClickableRect(suggestionsTab, 'Control Panel Suggestions tab');
    await suggestionsTab.click();
    await page.waitForTimeout(160);
    await assertNoHorizontalOverflow(page, 'Agent ControlPanel Suggestions (1366x840)', [
      '.agent-control-panel',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01b-agent-control-suggestions-1366x840');

    const overviewTab = controlTablist.getByRole('tab', { name: /Overview/i });
    await assertVisibleAndClickableRect(overviewTab, 'Control Panel Overview tab');
    await overviewTab.click();
    await page.locator('section[aria-label="Identity and engine"]').waitFor({ state: 'visible', timeout: 5_000 });
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent ControlPanel Overview (1366x840)', [
      '.agent-control-panel',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01c-agent-control-overview-1366x840');
  }

  const editAgentBtn = page.locator('section.agent-pane button[aria-label="Edit agent"]');
  if (await editAgentBtn.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(editAgentBtn, 'Agent Edit toggle button');
    await editAgentBtn.click();
    await page.locator('.agent-face-tabs').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('.agent-settings').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent Edit tabs (1366x840)', [
      '.agent-face-tabs',
      '.agent-settings',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d-agent-edit-tabs-1366x840');
    const backToChatBtn = page.locator('section.agent-pane button[aria-label="Back to chat"]');
    await assertVisibleAndClickableRect(backToChatBtn, 'Agent Back to chat button');
    await backToChatBtn.click();
    await page.waitForTimeout(140);
  }

  // 2c. Open Agents Workspace Hub from sidebar Manage button -> My Agents / Templates / Environment (1366x840 & 960x680).
  const manageAgentsBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
  await manageAgentsBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await assertVisibleAndClickableRect(manageAgentsBtn, 'Sidebar Manage agents & templates button');
  await manageAgentsBtn.click();

  const agentsHub = page.locator('section.agents-hub');
  await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub My Agents (1366x840)', [
    '.titlebar',
    '[data-testid="sidebar"]',
    'section.agents-hub',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01e-agents-hub-roster-1366x840');

  const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
  const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
  await assertVisibleAndClickableRect(templatesTab, 'Agents Hub Templates tab');
  await templatesTab.click();
  await agentsHub.locator('.agent-templates-gallery').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(140);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Templates (1366x840)', [
    '.titlebar',
    'section.agents-hub',
    '.agent-templates-gallery',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01f-agents-hub-templates-1366x840');

  const environmentTab = hubTabs.getByRole('tab', { name: /Environment/i });
  await assertVisibleAndClickableRect(environmentTab, 'Agents Hub Environment tab');
  await environmentTab.click();
  await agentsHub.locator('.agents-hub__engine-grid').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(240);

  // Verify all 29 engines probed (zero "Unknown" cards) and unavailable engines hide Install
  const envCardIntegrity = await agentsHub.evaluate((root) => {
    const cards = Array.from(root.querySelectorAll('.agents-hub__engine-item'));
    const unknownCards = cards
      .filter((card) => /\bUnknown\b/.test(card.textContent || ''))
      .map((card) => card.querySelector('strong')?.textContent?.trim() || 'unknown');
    const badInstallButtons = cards
      .filter((card) => {
        const name = card.querySelector('strong')?.textContent?.trim() || '';
        return name === 'DeepSeek Harness' || name === 'Muse Code';
      })
      .filter((card) => Boolean(card.querySelector('button')))
      .map((card) => card.querySelector('strong')?.textContent?.trim() || '');
    return { total: cards.length, unknownCards, badInstallButtons };
  });
  if (envCardIntegrity.total < 29) {
    throw new Error(`Expected >= 29 engine cards in Environment tab, got ${envCardIntegrity.total}`);
  }
  if (envCardIntegrity.unknownCards.length > 0) {
    throw new Error(`Found unprobed "Unknown" engine cards: ${envCardIntegrity.unknownCards.join(', ')}`);
  }
  if (envCardIntegrity.badInstallButtons.length > 0) {
    throw new Error(`Unavailable engines unexpectedly showed action buttons: ${envCardIntegrity.badInstallButtons.join(', ')}`);
  }

  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Environment (1366x840)', [
    '.titlebar',
    'section.agents-hub',
    '.agents-hub__engine-grid',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01g-agents-hub-environment-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Environment Compact (960x680)', [
    '.titlebar',
    '[data-testid="sidebar"]',
    'section.agents-hub',
    '.agents-hub__engine-grid',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04c-agents-hub-environment-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  const myAgentsTab = hubTabs.getByRole('tab', { name: /My Agents/i });
  await myAgentsTab.click();
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Compact (960x680)', [
    '.titlebar',
    '[data-testid="sidebar"]',
    'section.agents-hub',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04b-agents-hub-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  const backFromHubBtn = agentsHub.locator('button[aria-label="Back to agent workspace"]');
  if (await backFromHubBtn.isVisible().catch(() => false)) {
    await backFromHubBtn.click();
    await agentsHub.waitFor({ state: 'detached', timeout: 10_000 });
  }

  // 3. Navigate to Routines via genuine Sidebar "Routines" trigger.
  const sidebarRoutinesBtn = page.locator('[data-testid="sidebar"] button[aria-label="Routines"]');
  await sidebarRoutinesBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(sidebarRoutinesBtn, 'Sidebar Routines button');
  await sidebarRoutinesBtn.click();

  const routinePane = page.locator('section.routine-pane');
  await routinePane.waitFor({ state: 'visible', timeout: 10_000 });

  // Verify clean "+ New routine" -> single icon + "New routine" text, no duplicate '+'.
  const newRoutineBtn = routinePane.getByRole('button', { name: /New routine/i });
  await assertVisibleAndClickableRect(newRoutineBtn, 'New routine button');
  const newRoutineText = ((await newRoutineBtn.textContent()) || '').trim();
  if (newRoutineText !== 'New routine') {
    throw new Error(`Expected button label "New routine", got ${JSON.stringify(newRoutineText)}`);
  }

  // Verify filter & triage layout has zero overlap at 1366x840.
  await assertNoHorizontalOverflow(page, 'Routines surface (1366x840)', [
    '.titlebar',
    'section.routine-pane',
  ]);
  await assertNoSiblingOverlap(
    routinePane.locator('.routine-triage-bar > *'),
    'Routines triage bar controls at 1366x840',
    { minCount: 2 },
  );

  // Toggle seeded routine switch off and back on cleanly without error alerts.
  const seededSwitch = routinePane.getByRole('switch', { name: /Daily Project Health Check/i });
  await seededSwitch.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(seededSwitch, 'Seeded routine toggle switch');
  const initialChecked = await seededSwitch.getAttribute('aria-checked');
  await seededSwitch.click();
  await page.waitForFunction(
    (expected) => {
      const sw = document.querySelector('section.routine-pane [role="switch"]');
      const err = document.querySelector('section.routine-pane .routine-feedback--error');
      return err || (sw && sw.getAttribute('aria-checked') === expected);
    },
    initialChecked === 'true' ? 'false' : 'true',
    { timeout: 10_000 },
  );
  const toggleError = await routinePane.locator('.routine-feedback--error').textContent().catch(() => null);
  if (toggleError) {
    throw new Error(`Routine toggle threw unexpected error alert: ${toggleError}`);
  }
  // Toggle back to restore initial state.
  await seededSwitch.click();
  await page.waitForFunction(
    (expected) => {
      const sw = document.querySelector('section.routine-pane [role="switch"]');
      return sw && sw.getAttribute('aria-checked') === expected;
    },
    initialChecked,
    { timeout: 10_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '02-routines-1366x840');

  // Verify compact viewport layout inside Routines (960x680) without overlap or overflow.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Routines surface (960x680)', [
    '.titlebar',
    'section.routine-pane',
  ]);
  await assertNoSiblingOverlap(
    routinePane.locator('.routine-triage-bar > *'),
    'Routines triage bar controls at 960x680',
    { minCount: 2 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '03-routines-compact-960x680');

  // Verify TitleBar mode switch exits Routines immediately.
  const codeModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Code"]');
  await codeModeBtn.click();
  await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

  // Return to Thread -> open Routines -> verify Back button returns to Threads.
  await threadModeBtn.click();
  await sidebarRoutinesBtn.click();
  await routinePane.waitFor({ state: 'visible', timeout: 10_000 });
  const backBtn = routinePane.getByRole('button', { name: /Back to Threads/i });
  await assertVisibleAndClickableRect(backBtn, 'Routines Back button');
  await backBtn.click();
  await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

  // 4. Verify compact viewport layout in unified Thread + Agent surface (960x680).
  await auditAgentViewport(page, artifactsDir, '04-unified-agents-compact-960x680', 960, 680);

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during AGENTS-ROUTINES-01:\n${pageErrors.join('\n')}`);
  }
}
