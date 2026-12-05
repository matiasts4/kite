import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  switchToSidebarThread,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'RIGHT-DOCK-TERM-01',
  title:
    'Verify multi-instance Terminal tabs in RightDock (+ New tab, Code-mode header & menu, per-thread isolation, keep-alive, close teardown, 1366x840 & 960x680)',
};

function buildSeededState(workspaceDir) {
  const baseTs = 1791880000000;
  return {
    workspaces: [
      {
        id: 'ws-term-alpha',
        displayName: 'Project Alpha',
        createdAtUnixMs: baseTs,
        lastOpenedAtUnixMs: baseTs,
        pinned: false,
        available: true,
      },
    ],
    paths: {
      'ws-term-alpha': workspaceDir,
    },
    threads: [
      {
        schemaVersion: 1,
        id: 'term-thread-alpha',
        revision: 'rev-seed-1',
        title: 'Dock Terminal Alpha',
        workspaceId: 'ws-term-alpha',
        provider: 'claude',
        model: 'Automatic',
        effort: 'medium',
        mode: 'agent',
        plan: false,
        status: 'idle',
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: baseTs + 20_000,
        updatedAtUnixMs: baseTs + 20_000,
        items: [
          {
            id: 'u-term-alpha-1',
            kind: 'user',
            text: 'Run tests in the side terminal',
            createdAtUnixMs: baseTs + 20_000,
          },
          {
            id: 'a-term-alpha-1',
            kind: 'assistant',
            text: 'Ready — open a Terminal tab in RightDock alongside this thread.',
            createdAtUnixMs: baseTs + 20_100,
          },
        ],
      },
      {
        schemaVersion: 1,
        id: 'term-thread-beta',
        revision: 'rev-seed-1',
        title: 'Dock Terminal Beta',
        workspaceId: 'ws-term-alpha',
        provider: 'claude',
        model: 'Automatic',
        effort: 'medium',
        mode: 'agent',
        plan: false,
        status: 'idle',
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: baseTs + 10_000,
        updatedAtUnixMs: baseTs + 10_000,
        items: [
          {
            id: 'u-term-beta-1',
            kind: 'user',
            text: 'Isolated conversation without terminal tabs',
            createdAtUnixMs: baseTs + 10_000,
          },
          {
            id: 'a-term-beta-1',
            kind: 'assistant',
            text: 'This thread has its own independent RightDock.',
            createdAtUnixMs: baseTs + 10_100,
          },
        ],
      },
    ],
    lastProvider: 'claude',
    revision: 1,
  };
}

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, { rules: [] });
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'README.md'),
      '# Dock Terminal E2E Workspace\n',
      'utf8'
    );
    const seededState = JSON.stringify(buildSeededState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
    }
  },
};

async function waitForDockSettled(page, timeoutMs = 4_000) {
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="app-browser-sidebar"]');
      if (!el) return false;
      if (el.getAttribute('data-dock-motion') !== 'open') return false;
      const styleWidth = Number.parseFloat(getComputedStyle(el).width);
      const inlineWidth = Number.parseFloat(el.style.width || '');
      if (Number.isFinite(inlineWidth) && inlineWidth > 0) {
        return Math.abs(styleWidth - inlineWidth) <= 2;
      }
      return styleWidth > 100;
    },
    null,
    { timeout: timeoutMs }
  );
}

async function openRightDock(page) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  if (await dock.isVisible().catch(() => false)) {
    await waitForDockSettled(page);
    return dock;
  }
  const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
  await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
  await toggleBtn.click();
  await dock.waitFor({ state: 'visible', timeout: 10_000 });
  await waitForDockSettled(page);
  return dock;
}

async function clickNewTerminalInDockMenu(page) {
  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const menu = page.locator('[role="menu"][aria-label="New tab"]');
  await menu.waitFor({ state: 'visible', timeout: 5_000 });
  const item = menu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Terminal$/ }) })
    .first();
  await assertVisibleAndClickableRect(item, 'RightDock New tab -> Terminal item');
  await item.click();
}

export async function run(ctx) {
  const { page, artifactsDir } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(300);

  await enterActiveThreadComposer(page);

  // 1. Select Thread Alpha and open RightDock -> + New tab -> Terminal
  await switchToSidebarThread(page, 'Dock Terminal Alpha');
  await openRightDock(page);
  await clickNewTerminalInDockMenu(page);

  const termView = page.locator('[data-testid="dock-terminal-view"]');
  await termView.waitFor({ state: 'visible', timeout: 10_000 });
  const firstSessionId = await termView.getAttribute('data-session-id');
  if (!firstSessionId) {
    throw new Error('Expected first DockTerminalView to have a non-empty data-session-id');
  }

  // Wait for native ConPTY session to enter running state
  await page.waitForFunction(
    () => {
      const dot = document.querySelector('.dock-terminal__dot');
      return dot && dot.getAttribute('data-status') === 'running';
    },
    null,
    { timeout: 12_000 }
  );
  await page.waitForTimeout(400);

  await assertNoHorizontalOverflow(page, 'Dock Terminal single tab 1366x840', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-dock-terminal-first-1366x840');

  // 2. Open second Terminal via + New tab -> Terminal -> expect Terminal 2 with new sessionId
  await clickNewTerminalInDockMenu(page);
  await page.waitForFunction(
    (prevSid) => {
      const el = document.querySelector('[data-testid="dock-terminal-view"]');
      const sid = el?.getAttribute('data-session-id');
      return Boolean(sid && sid !== prevSid);
    },
    firstSessionId,
    { timeout: 8_000 }
  );
  const secondSessionId = await termView.getAttribute('data-session-id');
  const terminalTabLabels = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.side-panel-tab[data-kind="terminal"] .side-panel-tab__label')).map(
      (el) => (el.textContent || '').trim()
    )
  );
  if (terminalTabLabels.length !== 2 || terminalTabLabels[0] !== 'Terminal' || terminalTabLabels[1] !== 'Terminal 2') {
    throw new Error(`Expected ['Terminal', 'Terminal 2'] dock tabs, got: ${JSON.stringify(terminalTabLabels)}`);
  }

  // Wait for second ConPTY session to become running
  await page.waitForFunction(
    () => {
      const dot = document.querySelector('.dock-terminal__dot');
      return dot && dot.getAttribute('data-status') === 'running';
    },
    null,
    { timeout: 12_000 }
  );
  await page.waitForTimeout(300);

  // 3. Open Code-mode parity actions menu inside DockTerminalView and verify items
  const actionsBtn = page.locator('button[aria-label="Terminal actions"]').first();
  await assertVisibleAndClickableRect(actionsBtn, 'DockTerminalView actions button');
  await actionsBtn.click();

  const actionsMenu = page.locator('[role="menu"][aria-label="Terminal actions menu"]');
  await actionsMenu.waitFor({ state: 'visible', timeout: 5_000 });
  for (const label of ['Bigger Text', 'Smaller Text', 'Rename…', 'Clear Screen', 'Interrupt', 'Restart']) {
    const row = actionsMenu.locator('[role="menuitem"]', { hasText: label }).first();
    await assertVisibleAndClickableRect(row, `DockTerminal actions item: ${label}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '02-dock-terminal-menu-1366x840');

  // Dismiss menu with Escape
  await page.keyboard.press('Escape');
  await actionsMenu.waitFor({ state: 'hidden', timeout: 3_000 });

  // 4. Switch to Agents tab & to Thread Beta -> confirm isolation and keep-alive on return
  const agentsTab = page.locator('.side-panel-tab[data-kind="agents"] button.side-panel-tab__select').first();
  await assertVisibleAndClickableRect(agentsTab, 'RightDock Agents tab');
  await agentsTab.click();
  await termView.waitFor({ state: 'hidden', timeout: 5_000 });

  await switchToSidebarThread(page, 'Dock Terminal Beta');
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  await dock.waitFor({ state: 'hidden', timeout: 8_000 });

  // Return to Thread Alpha -> Terminal 2 and Terminal remain in tab bar; select Terminal 2
  await switchToSidebarThread(page, 'Dock Terminal Alpha');
  await dock.waitFor({ state: 'visible', timeout: 8_000 });
  await waitForDockSettled(page);
  const term2Select = page
    .locator('.side-panel-tab[data-kind="terminal"] button.side-panel-tab__select', { hasText: 'Terminal 2' })
    .first();
  await assertVisibleAndClickableRect(term2Select, 'RightDock Terminal 2 tab');
  await term2Select.click();
  await termView.waitFor({ state: 'visible', timeout: 8_000 });
  const restoredSid = await termView.getAttribute('data-session-id');
  if (restoredSid !== secondSessionId) {
    throw new Error(`Expected restored Terminal 2 sessionId ${secondSessionId}, got ${restoredSid}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-dock-terminal-multi-1366x840');

  // 5. Close Terminal 2 -> falls back cleanly to Terminal with firstSessionId
  const closeTerm2Btn = page.locator('button[aria-label="Close Terminal 2"]').first();
  await assertVisibleAndClickableRect(closeTerm2Btn, 'Close Terminal 2 button');
  await closeTerm2Btn.click();
  await page.waitForFunction(
    (expectedSid) => {
      const tabs = document.querySelectorAll('.side-panel-tab[data-kind="terminal"]');
      const active = document.querySelector('[data-testid="dock-terminal-view"]');
      return tabs.length === 1 && active?.getAttribute('data-session-id') === expectedSid;
    },
    firstSessionId,
    { timeout: 8_000 }
  );

  // 6. Verify compact 960x680 viewport geometry with live Terminal tab
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(450);
  await assertNoHorizontalOverflow(page, 'Dock Terminal compact 960x680', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-dock-terminal-compact-960x680');
}
