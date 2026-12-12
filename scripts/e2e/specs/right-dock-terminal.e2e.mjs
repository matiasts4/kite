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
    'Verify multi-instance Terminal tabs in RightDock (+ New tab, live output & keep-alive across tab/thread switches, pointer grip resize continuity, close teardown, 1366x840 & 960x680)',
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

async function waitForTerminalRunning(page, sessionId, timeoutMs = 12_000) {
  await page.waitForFunction(
    (sid) => {
      const view = document.querySelector(`[data-testid="dock-terminal-view"][data-session-id="${sid}"]`);
      if (!view) return false;
      const dot = view.querySelector('.dock-terminal__dot');
      return dot && dot.getAttribute('data-status') === 'running';
    },
    sessionId,
    { timeout: timeoutMs }
  );
}

async function waitForTerminalCanvasPainted(page, sessionId, timeoutMs = 10_000) {
  await page.waitForFunction(
    (sid) => {
      const view = document.querySelector(`[data-testid="dock-terminal-view"][data-session-id="${sid}"]`);
      if (!view) return false;
      if (view.closest('[aria-hidden="true"]')) return false;
      const canvas = view.querySelector('canvas.terminal-canvas-surface');
      if (!(canvas instanceof HTMLCanvasElement)) return false;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 60 || canvas.width < 100 || canvas.height < 60) {
        return false;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      const sampleW = Math.min(canvas.width, 320);
      const sampleH = Math.min(canvas.height, 200);
      const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
      const baseR = data[0];
      const baseG = data[1];
      const baseB = data[2];
      const baseA = data[3];
      for (let i = 4; i < data.length; i += 16) {
        if (
          Math.abs(data[i] - baseR) > 8 ||
          Math.abs(data[i + 1] - baseG) > 8 ||
          Math.abs(data[i + 2] - baseB) > 8 ||
          Math.abs(data[i + 3] - baseA) > 8
        ) {
          return true;
        }
      }
      return false;
    },
    sessionId,
    { timeout: timeoutMs }
  );
}

async function waitForTerminalText(page, sessionId, needle, timeoutMs = 12_000) {
  await page.waitForFunction(
    ({ sid, expected }) => {
      const view = document.querySelector(`[data-testid="dock-terminal-view"][data-session-id="${sid}"]`);
      if (!view) return false;
      if (view.closest('[aria-hidden="true"]')) return false;
      const live = view.querySelector('.terminal-canvas-live');
      const text = live?.textContent || '';
      return text.includes(expected);
    },
    { sid: sessionId, expected: needle },
    { timeout: timeoutMs }
  );
}

async function runTerminalEchoMarker(page, sessionId, marker) {
  const canvas = page
    .locator(`[data-testid="dock-terminal-view"][data-session-id="${sessionId}"] canvas.terminal-canvas-surface`)
    .first();
  await assertVisibleAndClickableRect(canvas, `Terminal canvas (${sessionId})`);
  await canvas.click();
  await page.waitForTimeout(150);
  await page.keyboard.type(`echo ${marker}`, { delay: 12 });
  await page.keyboard.press('Enter');
  await waitForTerminalText(page, sessionId, marker, 12_000);
  await waitForTerminalCanvasPainted(page, sessionId, 8_000);
}

export async function run(ctx) {
  const { page, artifactsDir } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(300);

  await enterActiveThreadComposer(page);

  const activeTermView = page.locator(
    '.right-dock-terminal-keepalive[data-terminal-active="true"] [data-testid="dock-terminal-view"]'
  );

  // 1. Select Thread Alpha and open RightDock -> + New tab -> Terminal
  await switchToSidebarThread(page, 'Dock Terminal Alpha');
  await openRightDock(page);
  await clickNewTerminalInDockMenu(page);

  await activeTermView.waitFor({ state: 'visible', timeout: 10_000 });
  const firstSessionId = await activeTermView.getAttribute('data-session-id');
  if (!firstSessionId) {
    throw new Error('Expected first DockTerminalView to have a non-empty data-session-id');
  }

  await waitForTerminalRunning(page, firstSessionId);
  await waitForTerminalCanvasPainted(page, firstSessionId, 12_000);
  await runTerminalEchoMarker(page, firstSessionId, 'KITE_TERM1_ALIVE');

  await assertNoHorizontalOverflow(page, 'Dock Terminal single tab 1366x840', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-dock-terminal-first-1366x840');

  // 2. Open second Terminal via + New tab -> Terminal -> expect Terminal 2 with new sessionId
  await clickNewTerminalInDockMenu(page);
  await page.waitForFunction(
    (prevSid) => {
      const el = document.querySelector(
        '.right-dock-terminal-keepalive[data-terminal-active="true"] [data-testid="dock-terminal-view"]'
      );
      const sid = el?.getAttribute('data-session-id');
      return Boolean(sid && sid !== prevSid);
    },
    firstSessionId,
    { timeout: 8_000 }
  );
  const secondSessionId = await activeTermView.getAttribute('data-session-id');
  if (!secondSessionId || secondSessionId === firstSessionId) {
    throw new Error(`Expected distinct second terminal sessionId, got ${secondSessionId}`);
  }
  const terminalTabLabels = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.side-panel-tab[data-kind="terminal"] .side-panel-tab__label')).map(
      (el) => (el.textContent || '').trim()
    )
  );
  if (terminalTabLabels.length !== 2 || terminalTabLabels[0] !== 'Terminal' || terminalTabLabels[1] !== 'Terminal 2') {
    throw new Error(`Expected ['Terminal', 'Terminal 2'] dock tabs, got: ${JSON.stringify(terminalTabLabels)}`);
  }

  await waitForTerminalRunning(page, secondSessionId);
  await waitForTerminalCanvasPainted(page, secondSessionId, 12_000);
  await runTerminalEchoMarker(page, secondSessionId, 'KITE_TERM2_ALIVE');

  // 3. Open Code-mode parity actions menu inside active DockTerminalView and verify items
  const actionsBtn = activeTermView.locator('button[aria-label="Terminal actions"]').first();
  await assertVisibleAndClickableRect(actionsBtn, 'DockTerminalView actions button');
  await actionsBtn.click();

  const actionsMenu = page.locator('[role="menu"][aria-label="Terminal actions menu"]');
  await actionsMenu.waitFor({ state: 'visible', timeout: 5_000 });
  for (const label of ['Bigger Text', 'Smaller Text', 'Rename…', 'Clear Screen', 'Interrupt', 'Restart']) {
    const row = actionsMenu.locator('[role="menuitem"]', { hasText: label }).first();
    await assertVisibleAndClickableRect(row, `DockTerminal actions item: ${label}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '02-dock-terminal-menu-1366x840');

  await page.keyboard.press('Escape');
  await actionsMenu.waitFor({ state: 'hidden', timeout: 3_000 });

  // 4. Switch to Agents tab and back to Terminal 2 -> must stay live, painted, and interactive
  const agentsTab = page.locator('.side-panel-tab[data-kind="agents"] button.side-panel-tab__select').first();
  await assertVisibleAndClickableRect(agentsTab, 'RightDock Agents tab');
  await agentsTab.click();
  await activeTermView.waitFor({ state: 'hidden', timeout: 5_000 });

  const term2Select = page
    .locator('.side-panel-tab[data-kind="terminal"] button.side-panel-tab__select', { hasText: 'Terminal 2' })
    .first();
  await assertVisibleAndClickableRect(term2Select, 'RightDock Terminal 2 tab after Agents');
  await term2Select.click();
  await activeTermView.waitFor({ state: 'visible', timeout: 5_000 });
  await waitForTerminalText(page, secondSessionId, 'KITE_TERM2_ALIVE', 8_000);
  await waitForTerminalCanvasPainted(page, secondSessionId, 8_000);
  await runTerminalEchoMarker(page, secondSessionId, 'KITE_AFTER_TAB_SWITCH');

  // 5. Switch to Thread Beta and back to Thread Alpha -> confirm isolation and full reattach recovery
  await switchToSidebarThread(page, 'Dock Terminal Beta');
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  await dock.waitFor({ state: 'hidden', timeout: 8_000 });

  await switchToSidebarThread(page, 'Dock Terminal Alpha');
  await dock.waitFor({ state: 'visible', timeout: 8_000 });
  await waitForDockSettled(page);
  await activeTermView.waitFor({ state: 'visible', timeout: 8_000 });
  const restoredSid = await activeTermView.getAttribute('data-session-id');
  if (restoredSid !== secondSessionId) {
    throw new Error(`Expected restored Terminal 2 sessionId ${secondSessionId}, got ${restoredSid}`);
  }
  await waitForTerminalRunning(page, secondSessionId);
  await waitForTerminalText(page, secondSessionId, 'KITE_AFTER_TAB_SWITCH', 10_000);
  await waitForTerminalCanvasPainted(page, secondSessionId, 10_000);
  await runTerminalEchoMarker(page, secondSessionId, 'KITE_AFTER_THREAD_SWITCH');
  await captureArtifactScreenshot(page, artifactsDir, '03-dock-terminal-multi-1366x840');

  // 6. Drag RightDock resize grip wider -> canvas stays visible and interactive after resize
  const grip = page.locator('.app-browser-sidebar__grip').first();
  const gripBox = await grip.boundingBox();
  if (!gripBox) {
    throw new Error('Expected RightDock resize grip bounding box');
  }
  const widthBeforeResize = await dock.evaluate((el) => el.getBoundingClientRect().width);
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(gripBox.x - 110, gripBox.y + gripBox.height / 2, { steps: 8 });
  await waitForTerminalCanvasPainted(page, secondSessionId, 5_000);
  await page.mouse.up();
  await page.waitForTimeout(250);
  const widthAfterResize = await dock.evaluate((el) => el.getBoundingClientRect().width);
  if (widthAfterResize < widthBeforeResize + 60) {
    throw new Error(
      `Expected RightDock width to grow after grip drag (${widthBeforeResize} -> ${widthAfterResize})`
    );
  }
  await waitForTerminalText(page, secondSessionId, 'KITE_AFTER_THREAD_SWITCH', 8_000);
  await waitForTerminalCanvasPainted(page, secondSessionId, 8_000);
  await runTerminalEchoMarker(page, secondSessionId, 'KITE_AFTER_RESIZE');
  await captureArtifactScreenshot(page, artifactsDir, '04-dock-terminal-resized-1366x840');

  // 7. Close Terminal 2 -> falls back cleanly to Terminal 1 with its live output preserved
  const closeTerm2Btn = page.locator('button[aria-label="Close Terminal 2"]').first();
  await assertVisibleAndClickableRect(closeTerm2Btn, 'Close Terminal 2 button');
  await closeTerm2Btn.click();
  await page.waitForFunction(
    (expectedSid) => {
      const tabs = document.querySelectorAll('.side-panel-tab[data-kind="terminal"]');
      const active = document.querySelector(
        '.right-dock-terminal-keepalive[data-terminal-active="true"] [data-testid="dock-terminal-view"]'
      );
      return tabs.length === 1 && active?.getAttribute('data-session-id') === expectedSid;
    },
    firstSessionId,
    { timeout: 8_000 }
  );
  await waitForTerminalRunning(page, firstSessionId);
  await waitForTerminalText(page, firstSessionId, 'KITE_TERM1_ALIVE', 10_000);
  await waitForTerminalCanvasPainted(page, firstSessionId, 10_000);

  // 8. Verify compact 960x680 viewport geometry with live painted Terminal tab
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(450);
  await waitForTerminalCanvasPainted(page, firstSessionId, 8_000);
  await assertNoHorizontalOverflow(page, 'Dock Terminal compact 960x680', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '05-dock-terminal-compact-960x680');
}
