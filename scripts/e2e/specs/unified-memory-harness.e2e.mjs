import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const id = 'UNIFIED-MEMORY-HARNESS-01';
export const title =
  'Verify Unified Memory v2 (scopes, timeline, conflicts, preview consolidation, Git export) and Harness & External Hosts settings (8-host matrix, rule budgets, plan preview, backups drawer) at 1366x840 and 960x680';
export const meta = { id, title };

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    const targetOddDir = path.join(sandbox.workspaceDir, 'odd');
    const targetTasksDir = path.join(targetOddDir, 'tasks');
    await fs.mkdir(targetTasksDir, { recursive: true });

    const roadmapSrc = path.join(REPO_ROOT, 'odd', 'ROADMAP.md');
    await fs.copyFile(roadmapSrc, path.join(targetOddDir, 'ROADMAP.md'));

    await fs.writeFile(
      path.join(targetTasksDir, 'e2e-memory-alpha.md'),
      [
        '# Unified Memory Alpha Fixture',
        '',
        'Status: active',
        'Module: kite-ctx-and-agent-runtime',
        'Objective: Verify SQLite v9 FTS5 indexing, timeline drawer, and consolidation preview.',
        '',
        '## Tasks',
        '',
        '- [x] **T1** (`S1`, Risk: `none`) — Seed alpha observation.',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(targetTasksDir, 'e2e-memory-beta.md'),
      [
        '# Unified Memory Beta Fixture',
        '',
        'Status: active',
        'Module: kite-ctx-and-agent-runtime',
        'Objective: Verify multi-select consolidation preview fingerprint and git chunk export.',
        '',
        '## Tasks',
        '',
        '- [x] **T1** (`S1`, Risk: `none`) — Seed beta observation.',
        '',
      ].join('\n'),
      'utf8',
    );
  },
};

async function openSettingsModal(page) {
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();
  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  return { backdrop, dialog };
}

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

    const threadModeBtn = page.locator(
      'fieldset[aria-label="Work mode"] button[data-label="Thread"]',
    );
    await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
    if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
      await threadModeBtn.click();
    }
    await page.locator('[data-testid="sidebar"]').waitFor({ state: 'visible', timeout: 15_000 });

    // Flow A: Settings -> Agents & Subagents -> Harness & External Hosts section
    const { backdrop, dialog } = await openSettingsModal(page);
    const subagentsNavBtn = dialog.locator('button[data-settings-nav="subagents"]');
    await assertVisibleAndClickableRect(subagentsNavBtn, 'Settings Agents & Subagents nav tab');
    await subagentsNavBtn.click();

    const harnessSection = dialog.locator('[data-testid="harness-settings-section"]');
    await harnessSection.scrollIntoViewIfNeeded();
    await harnessSection.waitFor({ state: 'visible', timeout: 10_000 });
    await dialog.locator('[data-testid="harness-host-matrix"]').waitFor({ state: 'visible', timeout: 10_000 });

    const previewPlanBtn = dialog.locator('[data-testid="harness-preview-plan-btn"]');
    await previewPlanBtn.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(previewPlanBtn, 'Harness Preview Plan button');
    await previewPlanBtn.click();
    await dialog.locator('[data-testid="harness-plan-preview"]').waitFor({ state: 'visible', timeout: 10_000 });

    await assertNoHorizontalOverflow(page, 'Settings Harness section (1366x840)', [
      '.application-settings-pane',
      '[data-testid="harness-settings-section"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01-settings-harness-plan-1366x840');

    // Open Backups & Rollback drawer (read-only list)
    const backupsBtn = dialog.locator('[data-testid="harness-backups-btn"]');
    await backupsBtn.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(backupsBtn, 'Harness Backups drawer button');
    await backupsBtn.click();
    await page.locator('[data-testid="harness-backup-drawer"]').waitFor({ state: 'visible', timeout: 8_000 });
    await captureArtifactScreenshot(page, artifactsDir, '02-settings-harness-backups-1366x840');

    // Close drawer and Settings via Escape, then enable Project Roadmap mod in Gallery -> Mods -> Installed
    await page.keyboard.press('Escape');
    await page.waitForTimeout(160);
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 8_000 });
    await page.waitForTimeout(160);

    const mktSidebarBtn = page.locator('[data-testid="sidebar-nav-marketplace"]').first();
    await assertVisibleAndClickableRect(mktSidebarBtn, 'Sidebar Customizations button');
    await mktSidebarBtn.click();
    const marketplaceView = page.locator('[data-testid="marketplace-view"]');
    await marketplaceView.waitFor({ state: 'visible', timeout: 10_000 });
    const modsPillarBtn = marketplaceView.locator('[data-testid="marketplace-pillar-mods"]');
    await modsPillarBtn.scrollIntoViewIfNeeded();
    await modsPillarBtn.click();
    const installedBtn = marketplaceView.locator('[data-testid="marketplace-subtab-installed"]');
    await installedBtn.click();
    const roadmapModCard = marketplaceView.locator('[data-testid="mod-card-project-roadmap"]');
    await roadmapModCard.scrollIntoViewIfNeeded();
    await roadmapModCard.waitFor({ state: 'visible', timeout: 8_000 });
    if ((await roadmapModCard.getAttribute('data-active')) !== 'true') {
      await roadmapModCard.locator('button[data-action="toggle"]').click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="mod-card-project-roadmap"]')?.getAttribute('data-active') === 'true',
        null,
        { timeout: 8_000 },
      );
    }

    await marketplaceView.locator('[data-testid="marketplace-back-btn"]').click();
    await marketplaceView.waitFor({ state: 'hidden', timeout: 8_000 });
    await page.waitForTimeout(160);

    // Flow B: RightDock -> Project Roadmap -> Memoria Base v2 (scopes, timeline, conflicts, consolidate preview, git export)
    await openRightDockTabByKind(page, 'project-roadmap', /^(Roadmap|Project Roadmap)$/, 'Project Roadmap');
    const roadmapPanel = page.locator('[data-testid="project-roadmap-panel"]');
    await roadmapPanel.waitFor({ state: 'visible', timeout: 10_000 });

    const memoryTab = roadmapPanel.getByRole('tab', { name: /Memoria Base|Base Memory/i });
    await assertVisibleAndClickableRect(memoryTab, 'Project Roadmap Memoria Base tab');
    await memoryTab.click();

    const syncOddsBtn = roadmapPanel.locator('[data-testid="pm-sync-odds-btn"]');
    await syncOddsBtn.waitFor({ state: 'visible', timeout: 8_000 });
    await assertVisibleAndClickableRect(syncOddsBtn, 'Memoria Base Sync ODDs button');
    await syncOddsBtn.click();
    await roadmapPanel.locator('[data-testid^="pm-obs-card-"]').first().waitFor({ state: 'visible', timeout: 15_000 });

    // Scope switcher (Project -> Personal -> All -> Project)
    const personalScopeBtn = roadmapPanel.locator('[data-testid="pm-scope-personal"]');
    await assertVisibleAndClickableRect(personalScopeBtn, 'Memoria Base Personal scope tab');
    await personalScopeBtn.click();
    await page.waitForTimeout(180);

    const allScopeBtn = roadmapPanel.locator('[data-testid="pm-scope-all"]');
    await assertVisibleAndClickableRect(allScopeBtn, 'Memoria Base All scope tab');
    await allScopeBtn.click();
    await roadmapPanel.locator('[data-testid^="pm-obs-card-"]').first().waitFor({ state: 'visible', timeout: 10_000 });

    // Conflicts filter check
    const conflictsFilterBtn = roadmapPanel.locator('[data-testid="pm-filter-conflicts"]');
    await assertVisibleAndClickableRect(conflictsFilterBtn, 'Memoria Base Conflicts filter');
    await conflictsFilterBtn.click();
    await page.waitForTimeout(180);

    const allCategoryBtn = roadmapPanel.locator('[data-testid="pm-scope-project"]');
    await allCategoryBtn.click();
    const firstAllPill = roadmapPanel.locator('.pm-filter-pill').first();
    await firstAllPill.click();
    await roadmapPanel.locator('[data-testid^="pm-obs-card-"]').first().waitFor({ state: 'visible', timeout: 10_000 });

    // Open chronological Timeline drawer on first observation
    const timelineBtn = roadmapPanel.locator('[data-testid^="pm-timeline-btn-"]').first();
    await assertVisibleAndClickableRect(timelineBtn, 'Observation Timeline button');
    await timelineBtn.click();
    const timelineDrawer = page.locator('[data-testid="pm-timeline-drawer"]');
    await timelineDrawer.waitFor({ state: 'visible', timeout: 10_000 });
    await captureArtifactScreenshot(page, artifactsDir, '03-memory-timeline-drawer-1366x840');
    await page.locator('[data-testid="pm-timeline-close-btn"]').click();
    await timelineDrawer.waitFor({ state: 'hidden', timeout: 5_000 });

    // Multi-select 2 observations -> Preview Consolidation (fingerprint) without destructive confirm
    const checkboxes = roadmapPanel.locator('[data-testid^="pm-select-obs-"]');
    const boxCount = await checkboxes.count();
    if (boxCount >= 2) {
      await checkboxes.nth(0).click();
      await checkboxes.nth(1).click();
      const openConsolidateBtn = roadmapPanel.locator('[data-testid="pm-consolidate-open-btn"]');
      await openConsolidateBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await openConsolidateBtn.click();
      const consolidateModal = page.locator('[data-testid="pm-consolidate-modal"]');
      await consolidateModal.waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="pm-consolidate-preview-btn"]').click();
      await page.locator('[data-testid="pm-consolidate-preview"]').waitFor({ state: 'visible', timeout: 8_000 });
      await captureArtifactScreenshot(page, artifactsDir, '04-memory-consolidate-preview-1366x840');
      await page.keyboard.press('Escape');
      await consolidateModal.waitFor({ state: 'hidden', timeout: 5_000 });
    }

    // Git Chunk Export in sandbox workspace
    const gitExportBtn = roadmapPanel.locator('[data-testid="pm-git-export-btn"]');
    await assertVisibleAndClickableRect(gitExportBtn, 'Memoria Base Git Export button');
    await gitExportBtn.click();
    await roadmapPanel.locator('[data-testid="pm-notice"]').waitFor({ state: 'visible', timeout: 10_000 });

    await assertNoHorizontalOverflow(page, 'Memoria Base v2 (1366x840)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="project-memory-tab"]',
    ]);

    // Compact 960x680 viewport check
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(260);
    await assertNoHorizontalOverflow(page, 'Memoria Base v2 (960x680)', [
      '[data-testid="app-browser-sidebar"]',
      '[data-testid="project-memory-tab"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '05-memory-v2-compact-960x680');

    // Compact 960x680 Settings Harness check
    const { dialog: compactDialog } = await openSettingsModal(page);
    await compactDialog.locator('button[data-settings-nav="subagents"]').click();
    const compactHarness = compactDialog.locator('[data-testid="harness-settings-section"]');
    await compactHarness.scrollIntoViewIfNeeded();
    await compactHarness.waitFor({ state: 'visible', timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'Settings Harness section (960x680)', [
      '.application-settings-pane',
      '[data-testid="harness-settings-section"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '06-settings-harness-compact-960x680');

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Unexpected runtime errors: consoleErrors=${JSON.stringify(consoleErrors)} pageErrors=${JSON.stringify(pageErrors)}`,
      );
    }
  } finally {
    page.off('console', onConsole);
  }
}
