import {
  assertFullHeightShellChrome,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
} from '../assertions.mjs';
import {
  closeRightDockIfOpen,
  switchWorkModeViaCommandPalette,
} from './thread-helpers.mjs';

export async function verifyWorkbenchAndCodeLayoutChecks(page, artifactsDir) {
  // Verify live Unified Center Tab Strip `+` menu (launch Terminal alongside Thread) and RightDock `+` menu close regression guard.
  const workbenchCreateTrigger = page.locator('[data-testid="workbench-create-menu-trigger"]').first();
  if (await workbenchCreateTrigger.isVisible().catch(() => false)) {
    const tabStrip = page.locator('[data-testid="workbench-tab-strip"]').first();
    await assertVisibleAndClickableRect(workbenchCreateTrigger, 'WorkbenchTabStrip create menu (+) trigger');
    await workbenchCreateTrigger.click();

    const createMenu = page.locator('[data-testid="workbench-create-menu"]').first();
    await createMenu.waitFor({ state: 'visible', timeout: 5_000 });

    const terminalMenuItem = createMenu.locator('[data-testid="create-menu-item-create:terminal"]').first();
    await assertVisibleAndClickableRect(terminalMenuItem, 'Center Tab Strip create menu Terminal item');
    await terminalMenuItem.click();

    const shellSubmenu = page.locator('[data-testid="workbench-create-menu"][data-submenu="shell"]').first();
    await shellSubmenu.waitFor({ state: 'visible', timeout: 5_000 });
    const firstShellOption = shellSubmenu.locator('[data-testid^="create-menu-item-shell:"]').first();
    await assertVisibleAndClickableRect(firstShellOption, 'Center Tab Strip shell profile option');
    await firstShellOption.click();

    await createMenu.waitFor({ state: 'hidden', timeout: 5_000 });

    const terminalTab = tabStrip.locator('[data-tab-kind="terminal"]').first();
    await terminalTab.waitFor({ state: 'visible', timeout: 10_000 });
    const threadTabCount = await tabStrip.locator('[data-tab-kind="thread"]').count();
    if (threadTabCount < 1) {
      throw new Error('Expected Thread tab to remain open alongside newly launched Terminal tab in WorkbenchTabStrip.');
    }

    await assertFullHeightShellChrome(page, 'Center Tab Strip Terminal alongside Thread (1366x840)');
    await assertNoHorizontalOverflow(page, 'Center Tab Strip Terminal alongside Thread (1366x840)', [
      '[data-testid="workbench-tab-strip"]',
      '[data-testid="workspace-status-bar"]',
    ]);
    await assertNoSiblingOverlap(
      tabStrip.locator('.workbench-tab'),
      'WorkbenchTabStrip Thread + Terminal tabs at 1366x840',
      { minCount: 2 },
    );
    await captureArtifactScreenshot(page, artifactsDir, '07g-center-tabs-terminal-1366x840');

    const closeTerminalTabBtn = terminalTab.locator('button[aria-label^="Close "]').first();
    if (await closeTerminalTabBtn.isVisible().catch(() => false)) {
      await closeTerminalTabBtn.click();
      await terminalTab.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
    }
  }

  // RightDock `+` New Tab menu regression guard (ensures clicking an option closes the menu instead of sticking under Win32 drag region).
  const dockNewTabBtn = page.locator('button[aria-label="New tab"], button[title="New tab"]').first();
  if (!(await dockNewTabBtn.isVisible().catch(() => false))) {
    const dockToggleBtn = page.locator('[data-testid="side-panel-toggle"]:visible').first();
    await assertVisibleAndClickableRect(dockToggleBtn, 'RightDock toggle button for + menu check');
    await dockToggleBtn.click();
    await dockNewTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }
  await assertVisibleAndClickableRect(dockNewTabBtn, 'RightDock New tab (+) button');
  await dockNewTabBtn.click();

  const dockAddMenu = page.locator('.side-panel-add-menu').first();
  await dockAddMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const firstDockMenuItem = dockAddMenu.locator('[role="menuitem"]').first();
  await assertVisibleAndClickableRect(firstDockMenuItem, 'RightDock New tab menu first option');
  await firstDockMenuItem.click();
  await dockAddMenu.waitFor({ state: 'hidden', timeout: 5_000 });
  await closeRightDockIfOpen(page);

  // Verify live seeded Code Workbench states (WorkspaceEmptyLauncher + 36px CodeWorkbenchTabBar + 32px CodePaneHeader) at 1366x840 & 960x680.
  await switchWorkModeViaCommandPalette(page, 'code');

  const workspaceEmpty = page.locator('section.code-empty .workspace-empty');
  await workspaceEmpty.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);
  await assertFullHeightShellChrome(page, 'Code Workbench Empty Launcher (1366x840)');
  await assertNoHorizontalOverflow(page, 'Code Workbench Empty Launcher (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '.sidebar__footer',
    'section.code-empty',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '08-code-workbench-launcher-1366x840');

  const launchTermBtn = page.locator('section.code-empty button.workspace-empty__utility-card', {
    hasText: /^Terminal/,
  });
  await assertVisibleAndClickableRect(launchTermBtn, 'WorkspaceEmptyLauncher Terminal card');
  await launchTermBtn.click();

  await page.locator('.code-workbench-tabbar').waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('.code-pane-header').first().waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(220);
  await assertFullHeightShellChrome(page, 'Code Workbench TabBar (1366x840)');
  await assertNoHorizontalOverflow(page, 'Code Workbench TabBar (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '.code-workbench-tabbar',
    'section.workspace-pane-canvas',
    '.sidebar__footer',
  ]);
  await assertNoSiblingOverlap(
    page.locator('.code-workbench-tabbar__actions button'),
    'Code Workbench TabBar actions at 1366x840',
    { minCount: 2 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '09-code-workbench-tabbar-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await assertFullHeightShellChrome(page, 'Code Workbench TabBar Compact (960x680)');
  await assertNoHorizontalOverflow(page, 'Code Workbench TabBar Compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '.code-workbench-tabbar',
    'section.workspace-pane-canvas',
    '.sidebar__footer',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '10-code-workbench-compact-960x680');
}
