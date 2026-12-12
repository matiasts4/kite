import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const id = 'ROADMAP-PRODUCT-OWNER-01';
export const title =
  'Verify Product Owner proactive template, Project Roadmap built-in mod toggle & RightDock live odd/ROADMAP.md + Memoria Base SQLite FTS5 sync at 1366x840 and 960x680';
export const meta = { id, title };

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    const targetOddDir = path.join(sandbox.workspaceDir, 'odd');
    const targetTasksDir = path.join(targetOddDir, 'tasks');
    await fs.mkdir(targetTasksDir, { recursive: true });

    const roadmapSrc = path.join(REPO_ROOT, 'odd', 'ROADMAP.md');
    await fs.copyFile(roadmapSrc, path.join(targetOddDir, 'ROADMAP.md'));

    const srcTasksDir = path.join(REPO_ROOT, 'odd', 'tasks');
    const entries = await fs.readdir(srcTasksDir, { withFileTypes: true });
    let hasArchivedFixture = false;
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        const srcPath = path.join(srcTasksDir, entry.name);
        const destPath = path.join(targetTasksDir, entry.name);
        await fs.copyFile(srcPath, destPath);
        if (!hasArchivedFixture) {
          const text = await fs.readFile(srcPath, 'utf8');
          if (/^Status:\s*(superseded|parked)\b/im.test(text)) {
            hasArchivedFixture = true;
          }
        }
      }
    }
    if (!hasArchivedFixture) {
      await fs.writeFile(
        path.join(targetTasksDir, 'e2e-archived-fixture.md'),
        [
          '# Archived Lifecycle Fixture',
          '',
          'Status: superseded',
          'Module: voice-and-argos-assistant',
          'Objective: Verify ODD Tracker Archivados tab and lifecycle pill rendering in E2E.',
          '',
          '## Tasks',
          '',
          '- [ ] **T1** (`S1`, Risk: `none`) — Superseded fixture task.',
          '',
        ].join('\n'),
        'utf8',
      );
    }
  },
};

async function openRightDockTabByKind(page, kind, menuTitlePattern, label) {
  const tabSelect = page.locator(
    `.side-panel-tab[data-kind="${kind}"] button.side-panel-tab__select`,
  );
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
    return;
  }

  const newTabBtn = page
    .locator('button[aria-label="New tab"], button[aria-label="Nueva pestaña"]')
    .first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 25_000 });
    await page.waitForTimeout(260);
  }

  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
    return;
  }

  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const newTabMenu = page.locator(
    '[role="menu"][aria-label="New tab"], [role="menu"][aria-label="Nueva pestaña"]',
  );
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const menuItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: menuTitlePattern }) })
    .first();
  await assertVisibleAndClickableRect(menuItem, `RightDock New tab -> ${label} menu item`);
  await menuItem.click();

  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await tabSelect.getAttribute('aria-selected')) !== 'true') {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
  }
}

async function assertRoadmapPanelFillsDock(page, label, childSelector = null) {
  const metrics = await page.evaluate((sel) => {
    const dockPage = document.querySelector('.app-browser-sidebar__page');
    const panel = document.querySelector('[data-testid="project-roadmap-panel"]');
    const child = sel ? document.querySelector(sel) : null;
    if (!dockPage || !panel) return null;
    const pageRect = dockPage.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const childRect = child ? child.getBoundingClientRect() : null;
    return {
      pageW: Math.round(pageRect.width),
      panelW: Math.round(panelRect.width),
      panelRatio: pageRect.width > 0 ? panelRect.width / pageRect.width : 0,
      childW: childRect ? Math.round(childRect.width) : null,
      childRatio: childRect && panelRect.width > 0 ? childRect.width / panelRect.width : null,
    };
  }, childSelector);

  if (!metrics || metrics.panelRatio < 0.95) {
    throw new Error(`${label}: Project Roadmap panel shrank horizontally (${JSON.stringify(metrics)})`);
  }
  if (childSelector && (metrics.childRatio === null || metrics.childRatio < 0.85)) {
    throw new Error(`${label}: ${childSelector} did not utilize panel width (${JSON.stringify(metrics)})`);
  }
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

    // Ensure Thread mode is active
    const threadModeBtn = page.locator(
      'fieldset[aria-label="Work mode"] button[data-label="Thread"]',
    );
    await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
    if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
      await threadModeBtn.click();
    }
    await page.locator('[data-testid="sidebar"]').waitFor({ state: 'visible', timeout: 15_000 });

    // Flow A: Agents Hub -> Templates -> Proactive -> Product Owner
    const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
    await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });
    const manageAgentsBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
    await assertVisibleAndClickableRect(manageAgentsBtn, 'Sidebar Manage agents & templates button');
    await manageAgentsBtn.click();

    const agentsHub = page.locator('section.agents-hub');
    await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });

    const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
    const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
    await assertVisibleAndClickableRect(templatesTab, 'Agents Hub Templates tab');
    await templatesTab.click();

    const gallery = agentsHub.locator('[data-testid="agent-templates-gallery"]');
    await gallery.waitFor({ state: 'visible', timeout: 10_000 });

    const categoryGroup = gallery.locator('[role="group"][aria-label="Template categories"]');
    const proactiveChip = categoryGroup.getByRole('button', { name: 'Proactive', exact: true });
    await assertVisibleAndClickableRect(proactiveChip, 'Proactive category chip');
    await proactiveChip.click();
    await page.waitForTimeout(140);

    const poCard = gallery.locator('.agent-template-card', { hasText: 'Product Owner' }).first();
    await poCard.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(poCard, 'Product Owner template card');
    await poCard.click();
    await page.waitForTimeout(140);

    const posturePill = poCard.locator('[data-testid="template-card-posture-product-owner"]');
    await posturePill.waitFor({ state: 'visible', timeout: 5_000 });
    const postureText = (await posturePill.textContent())?.trim() || '';
    if (!postureText.includes('Proactive')) {
      throw new Error(`Expected Product Owner card posture pill to contain "Proactive", got "${postureText}"`);
    }
    const cardText = (await poCard.textContent()) || '';
    if (!cardText.includes('2 routines')) {
      throw new Error(`Expected Product Owner card to show "2 routines", got "${cardText}"`);
    }

    const activateCheckbox = gallery.locator('[data-testid="activate-routines-on-install-checkbox"]');
    await activateCheckbox.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(activateCheckbox, 'Activate selected routines on install checkbox');
    if (!(await activateCheckbox.isChecked())) {
      throw new Error('Expected "Activate selected routines on install" checkbox to be checked for Product Owner');
    }

    await assertNoSiblingOverlap(categoryGroup.locator('button'), 'Templates gallery chips at 1366x840', { minCount: 2 });
    await assertNoHorizontalOverflow(page, 'Product Owner Template Gallery (1366x840)', [
      '.titlebar',
      'section.agents-hub',
      '[data-testid="agent-templates-gallery"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01-product-owner-template-1366x840');

    // Return to Thread workspace home cleanly before Settings & RightDock checks
    const sidebarHomeHeading = page.locator('button.sidebar__heading-button').first();
    if (await sidebarHomeHeading.isVisible().catch(() => false)) {
      await sidebarHomeHeading.click();
      await page.waitForTimeout(140);
    }

    // Flow B: Settings -> Layouts y Mods -> Mods (Instalados) -> project-roadmap card
    const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
    await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
    await settingsBtn.click();

    const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
    const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
    await backdrop.waitFor({ state: 'visible', timeout: 10_000 });
    await dialog.waitFor({ state: 'visible', timeout: 10_000 });

    const modsNavBtn = dialog.locator('button[data-settings-nav="layouts-mods"]');
    await assertVisibleAndClickableRect(modsNavBtn, 'Settings Layouts y Mods nav item');
    await modsNavBtn.click();

    const custPane = dialog.locator('section.application-settings-pane[data-settings-tab="layouts-mods"]');
    await custPane.waitFor({ state: 'visible', timeout: 10_000 });

    const modsPillarBtn = custPane.locator('[data-testid="gallery-pillar-mods"]');
    await modsPillarBtn.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(modsPillarBtn, 'Settings Mods pillar button');
    await modsPillarBtn.click();
    await page.waitForTimeout(140);

    const installedBtn = custPane.locator('button.ui-segmented__item', { hasText: /Instalados|Installed/i });
    await installedBtn.scrollIntoViewIfNeeded();
    await installedBtn.click();

    const installedGrid = custPane.locator('[data-testid="mods-installed-grid"]');
    await installedGrid.waitFor({ state: 'visible', timeout: 8_000 });
    const roadmapModCard = installedGrid.locator('[data-testid="mod-card-project-roadmap"]');
    await roadmapModCard.scrollIntoViewIfNeeded();
    await roadmapModCard.waitFor({ state: 'visible', timeout: 8_000 });

    if ((await roadmapModCard.getAttribute('data-active')) !== 'true') {
      const toggleBtn = roadmapModCard.locator('button[data-action="toggle"]');
      await assertVisibleAndClickableRect(toggleBtn, 'Enable Project Roadmap mod button');
      await toggleBtn.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="mod-card-project-roadmap"]')?.getAttribute('data-active') === 'true',
        null,
        { timeout: 8_000 },
      );
    }

    await page.waitForTimeout(160);
    await assertNoHorizontalOverflow(page, 'Settings Mod Project Roadmap (1366x840)', [
      '.application-settings-pane',
      '.tpl-marketplace',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '02-settings-mod-project-roadmap-1366x840');

    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 8_000 });
    await page.waitForTimeout(160);

    // Flow C: RightDock -> project-roadmap panel -> real odd/ROADMAP.md + Memoria Base SQLite sync
    await openRightDockTabByKind(page, 'project-roadmap', /^(Roadmap|Project Roadmap)$/, 'Project Roadmap');

    const roadmapPanel = page.locator('[data-testid="project-roadmap-panel"]');
    await roadmapPanel.waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="project-roadmap-summary"]').waitFor({ state: 'visible', timeout: 10_000 });
    const focusModuleCard = page.locator('[data-testid="roadmap-module-card-context-engine-and-agentic-qa"]');
    await focusModuleCard.waitFor({ state: 'visible', timeout: 10_000 });
    const createCampaignBtn = focusModuleCard.locator(
      '[data-testid="roadmap-create-campaign-context-engine-and-agentic-qa"]',
    );
    await assertVisibleAndClickableRect(createCampaignBtn, 'Roadmap 1-click Create campaign button');
    await page.waitForTimeout(180);

    await assertRoadmapPanelFillsDock(page, 'Project Roadmap Dock panel (1366x840)', '[data-testid="project-roadmap-summary"]');
    await assertNoHorizontalOverflow(page, 'Project Roadmap Dock panel (1366x840)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="project-roadmap-summary"]',
      '[data-testid="roadmap-module-card-context-engine-and-agentic-qa"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '03-dock-project-roadmap-1366x840');

    // Switch to Base Memory / Memoria Base tab and exercise real ODD sync into SQLite FTS5
    const memoryTab = roadmapPanel.getByRole('tab', { name: /Memoria Base|Base Memory/i });
    await assertVisibleAndClickableRect(memoryTab, 'Project Roadmap Memoria Base tab');
    await memoryTab.click();

    const syncOddsBtn = roadmapPanel.locator('[data-testid="pm-sync-odds-btn"]');
    await syncOddsBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await assertVisibleAndClickableRect(syncOddsBtn, 'Memoria Base Sincronizar ODDs button');
    await syncOddsBtn.click();

    await roadmapPanel.locator('[data-testid="pm-notice"]').waitFor({ state: 'visible', timeout: 15_000 });
    await roadmapPanel.locator('[data-testid^="pm-obs-card-"]').first().waitFor({ state: 'visible', timeout: 10_000 });
    const initialObsCount = await roadmapPanel.locator('[data-testid^="pm-obs-card-"]').count();

    // FTS5 search + clear button + re-sync up-to-date check
    const memorySearch = roadmapPanel.getByRole('searchbox', {
      name: /Buscar en memoria del proyecto|Search project memory/i,
    });
    await assertVisibleAndClickableRect(memorySearch, 'Memoria Base FTS5 search input');
    await memorySearch.fill('argos');
    await page.waitForFunction(
      (prevCount) => {
        const cards = Array.from(
          document.querySelectorAll('[data-testid="project-memory-tab"] [data-testid^="pm-obs-card-"]'),
        );
        return (
          cards.length > 0 &&
          cards.length <= prevCount &&
          cards.some((el) => /argos/i.test(el.textContent || ''))
        );
      },
      initialObsCount,
      { timeout: 10_000 },
    );

    const clearSearchBtn = roadmapPanel.getByRole('button', {
      name: /Limpiar búsqueda|Clear search/i,
    });
    await assertVisibleAndClickableRect(clearSearchBtn, 'Memoria Base Limpiar búsqueda button');
    await clearSearchBtn.click();
    await page.waitForFunction(
      (expectedMin) => {
        const input = document.querySelector(
          '[data-testid="project-memory-tab"] input[type="search"]',
        );
        const cards = document.querySelectorAll(
          '[data-testid="project-memory-tab"] [data-testid^="pm-obs-card-"]',
        );
        return Boolean(input && input.value === '' && cards.length >= expectedMin);
      },
      initialObsCount,
      { timeout: 10_000 },
    );

    // Re-sync immediately when already up to date -> expects "al día" / "up to date" notice
    await syncOddsBtn.click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="pm-notice"]');
        return Boolean(el && /al d[ií]a|up to date/i.test(el.textContent || ''));
      },
      null,
      { timeout: 15_000 },
    );

    const pmErrorCount = await roadmapPanel.locator('[data-testid="pm-error"]').count();
    if (pmErrorCount !== 0) {
      throw new Error(`Expected zero Memoria Base errors after sync, found ${pmErrorCount}`);
    }
    await page.waitForTimeout(160);
    await assertNoHorizontalOverflow(page, 'Memoria Base Dock tab (1366x840)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="project-roadmap-panel"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '04-dock-project-memory-1366x840');

    // Switch back to Roadmap tab and verify compact 960x680 geometry + 2-column summary wrap & zero truncation
    const roadmapTab = roadmapPanel.getByRole('tab', { name: /^Roadmap\b/i });
    await assertVisibleAndClickableRect(roadmapTab, 'Project Roadmap tab');
    await roadmapTab.click();
    await focusModuleCard.waitFor({ state: 'visible', timeout: 8_000 });

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(200);
    await assertRoadmapPanelFillsDock(page, 'Project Roadmap Dock panel (960x680)', '[data-testid="project-roadmap-summary"]');
    const summaryMetrics = await page.evaluate(() => {
      const summary = document.querySelector('[data-testid="project-roadmap-summary"]');
      if (!summary) return null;
      const stats = Array.from(summary.querySelectorAll('.prm-summary__stat')).map((el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left) };
      });
      const labels = Array.from(summary.querySelectorAll('.prm-summary__label')).map((el) => ({
        text: el.textContent?.trim() || '',
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      return { stats, labels };
    });
    if (
      !summaryMetrics ||
      summaryMetrics.stats.length !== 4 ||
      Math.abs(summaryMetrics.stats[0].top - summaryMetrics.stats[1].top) > 2 ||
      summaryMetrics.stats[2].top <= summaryMetrics.stats[0].top + 4 ||
      Math.abs(summaryMetrics.stats[2].top - summaryMetrics.stats[3].top) > 2
    ) {
      throw new Error(`Expected 2-column wrap in .prm-summary__grid at 960x680, got ${JSON.stringify(summaryMetrics)}`);
    }
    const truncatedLabels = summaryMetrics.labels.filter((l) => l.scrollWidth > l.clientWidth);
    if (truncatedLabels.length > 0) {
      throw new Error(`Truncated .prm-summary__label at 960x680: ${JSON.stringify(truncatedLabels)}`);
    }
    await assertNoHorizontalOverflow(page, 'Project Roadmap Dock panel (960x680)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="project-roadmap-summary"]',
      '[data-testid="roadmap-module-card-context-engine-and-agentic-qa"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '05-dock-project-roadmap-960x680');

    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(160);

    // Flow D: Open ODD Tracker tab, verify Archivados filter tab & lifecycle pill
    await openRightDockTabByKind(page, 'odd-tracker', /^ODD Tracker$/i, 'ODD Tracker');
    const oddPanel = page.locator('[data-testid="odd-tracker-panel"]');
    await oddPanel.waitFor({ state: 'visible', timeout: 10_000 });
    const archivedTab = oddPanel.getByRole('tab', { name: /Archivados|Archived/i });
    await assertVisibleAndClickableRect(archivedTab, 'ODD Tracker Archivados tab');
    await archivedTab.click();
    await oddPanel.locator('.odd-lifecycle-pill').first().waitFor({ state: 'visible', timeout: 8_000 });
    await assertNoSiblingOverlap(oddPanel.locator('[role="tab"]'), 'ODD Tracker filter tabs at 1366x840', { minCount: 2 });
    await assertNoHorizontalOverflow(page, 'ODD Tracker Archivados (1366x840)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="odd-tracker-panel"]',
      '[data-testid="odd-tracker-summary"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '06-dock-odd-tracker-archivados-1366x840');

    if (consoleErrors.length > 0) {
      throw new Error(`Console errors detected during ROADMAP-PRODUCT-OWNER-01: ${consoleErrors.join(' | ')}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Page errors detected during ROADMAP-PRODUCT-OWNER-01: ${pageErrors.join(' | ')}`);
    }
  } finally {
    page.off('console', onConsole);
  }
}
