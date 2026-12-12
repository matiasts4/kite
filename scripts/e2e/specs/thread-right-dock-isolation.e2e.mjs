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
  id: 'THREAD-DOCK-ISO-01',
  title:
    'Verify per-thread RightDock isolation (visibility, tabs, aspect ratio, Files/Browser) while preserving global Code mode',
};

function buildSeededState(workspaceDir) {
  const baseTs = 1791770000000;
  return {
    workspaces: [
      {
        id: 'ws-alpha',
        displayName: 'Project Alpha',
        createdAtUnixMs: baseTs,
        lastOpenedAtUnixMs: baseTs,
        pinned: false,
        available: true,
      },
    ],
    paths: {
      'ws-alpha': workspaceDir,
    },
    threads: [
      {
        schemaVersion: 1,
        id: 'iso-thread-alpha',
        revision: 'rev-seed-1',
        title: 'Dock Isolation Alpha',
        workspaceId: 'ws-alpha',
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
            id: 'u-alpha-1',
            kind: 'user',
            text: 'Alpha thread prompt',
            createdAtUnixMs: baseTs + 20_000,
          },
          {
            id: 'a-alpha-1',
            kind: 'assistant',
            text: 'Alpha thread reply',
            createdAtUnixMs: baseTs + 20_100,
          },
        ],
      },
      {
        schemaVersion: 1,
        id: 'iso-thread-beta',
        revision: 'rev-seed-1',
        title: 'Dock Isolation Beta',
        workspaceId: 'ws-alpha',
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
            id: 'u-beta-1',
            kind: 'user',
            text: 'Beta thread prompt',
            createdAtUnixMs: baseTs + 10_000,
          },
          {
            id: 'a-beta-1',
            kind: 'assistant',
            text: 'Beta thread reply',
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
      path.join(sandbox.workspaceDir, 'alpha.txt'),
      'alpha file content\n',
      'utf8'
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'beta.txt'),
      'beta file content\n',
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

async function openRightDock(page) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  if (await dock.isVisible().catch(() => false)) {
    await waitForDockSettled(page);
    return dock;
  }
  const toggleBtn = page.locator('[data-testid="side-panel-toggle"]:visible');
  await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
  await toggleBtn.click();
  await dock.waitFor({ state: 'visible', timeout: 10_000 });
  await waitForDockSettled(page);
  return dock;
}

async function openDockTabFromMenu(page, kind, menuTitleRegex) {
  const tabSelect = page.locator(`.side-panel-tab[data-kind="${kind}"] button.side-panel-tab__select`);
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${kind} tab`);
    await tabSelect.click();
    return;
  }
  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const menu = page.locator('[role="menu"][aria-label="New tab"]');
  await menu.waitFor({ state: 'visible', timeout: 5_000 });
  const item = menu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: menuTitleRegex }) })
    .first();
  await assertVisibleAndClickableRect(item, `RightDock New tab -> ${kind} item`);
  await item.click();
  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
}

async function dragDockToTargetWidth(page, targetWidth) {
  const grip = page.locator('.app-browser-sidebar__grip[aria-label="Resize side panel"]').first();
  await grip.waitFor({ state: 'visible', timeout: 5_000 });
  const box = await grip.boundingBox();
  if (!box) throw new Error('RightDock resize grip bounding box unavailable');
  const currentWidth = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="app-browser-sidebar"]');
    return el ? el.getBoundingClientRect().width : 440;
  });
  const deltaX = currentWidth - targetWidth; // negative delta moves left (wider), positive moves right (narrower)
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(200);
}

async function readDockWidth(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="app-browser-sidebar"]');
    return el ? Math.round(el.getBoundingClientRect().width) : 0;
  });
}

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

async function readDockTabKinds(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('.side-panel-tab')).map((el) =>
      el.getAttribute('data-kind') || ''
    )
  );
}

export async function run(ctx) {
  const { page, artifactsDir } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(300);

  await enterActiveThreadComposer(page);

  // 1. Select Thread Alpha -> RightDock starts closed on untouched thread
  await switchToSidebarThread(page, 'Dock Isolation Alpha');
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  if (await dock.isVisible().catch(() => false)) {
    throw new Error('Expected RightDock to start closed on untouched Thread Alpha');
  }

  // Open RightDock on Alpha, add Browser + Files tabs, widen to ~620px
  await openRightDock(page);
  await openDockTabFromMenu(page, 'browser', /^Browser$/);
  await openDockTabFromMenu(page, 'files', /^Files$/);
  await dragDockToTargetWidth(page, 620);

  const alphaWidth = await readDockWidth(page);
  const alphaTabs = await readDockTabKinds(page);
  if (!alphaTabs.includes('browser') || !alphaTabs.includes('files')) {
    throw new Error(`Expected Thread Alpha tabs to include browser and files, got: ${alphaTabs.join(',')}`);
  }
  if (alphaWidth < 540) {
    throw new Error(`Expected Thread Alpha dock width >= 540px after resize, got ${alphaWidth}px`);
  }
  await assertNoHorizontalOverflow(page, 'Thread Alpha wide RightDock 1366x840', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await page
    .locator('[data-testid="right-dock-panel-loading"]')
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch(() => {});
  await page.locator('[data-testid="side-files"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page
    .locator('[data-testid="side-files"] .files-tree-row[data-relative-path="alpha.txt"]')
    .waitFor({ state: 'visible', timeout: 10_000 });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await captureArtifactScreenshot(page, artifactsDir, '01-thread-alpha-wide-1366x840');

  // 2. Switch to Thread Beta -> RightDock must be CLOSED (isolated from Alpha!)
  await switchToSidebarThread(page, 'Dock Isolation Beta');
  await dock.waitFor({ state: 'hidden', timeout: 8_000 });

  // Open RightDock on Beta -> must NOT contain Alpha's Browser/Files tabs; open Diffs + narrow width (~350px)
  await openRightDock(page);
  const betaInitialTabs = await readDockTabKinds(page);
  if (betaInitialTabs.includes('browser') || betaInitialTabs.includes('files')) {
    throw new Error(
      `Thread Alpha tabs leaked into Thread Beta: [${betaInitialTabs.join(',')}]`
    );
  }
  await openDockTabFromMenu(page, 'diffs', /^Diffs$/);
  await dragDockToTargetWidth(page, 350);

  const betaWidth = await readDockWidth(page);
  const betaTabs = await readDockTabKinds(page);
  if (!betaTabs.includes('diffs') || betaTabs.includes('browser')) {
    throw new Error(`Unexpected Thread Beta tabs: [${betaTabs.join(',')}]`);
  }
  if (betaWidth > 410) {
    throw new Error(`Expected Thread Beta dock width <= 410px after narrow resize, got ${betaWidth}px`);
  }
  await assertNoHorizontalOverflow(page, 'Thread Beta narrow RightDock 1366x840', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await page
    .locator('[data-testid="right-dock-panel-loading"]')
    .waitFor({ state: 'hidden', timeout: 10_000 })
    .catch(() => {});
  await page.locator('.diffs-container').waitFor({ state: 'visible', timeout: 10_000 });
  // DiffsView mounts with gitChanges=null & gitLoading=false before its passive useEffect
  // sets gitLoading=true; wait for the async status transition before requiring settled UI.
  await page
    .waitForFunction(
      () => Boolean(document.querySelector('.diffs-container .diffs-empty-state')),
      null,
      { timeout: 2_000 },
    )
    .catch(() => {});
  await page
    .waitForFunction(
      () => {
        const container = document.querySelector('.diffs-container');
        if (!container) return false;
        const emptyState = container.querySelector('.diffs-empty-state');
        if (!emptyState) return Boolean(container.querySelector('.diffs-toolbar'));
        return Boolean(emptyState.querySelector('.diffs-empty-title'));
      },
      null,
      { timeout: 10_000 },
    )
    .catch(() => {});
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await captureArtifactScreenshot(page, artifactsDir, '02-thread-beta-narrow-1366x840');

  // 3. Switch back to Thread Alpha -> restores open state, Browser + Files (no Diffs), and wide aspect ratio!
  await switchToSidebarThread(page, 'Dock Isolation Alpha');
  await dock.waitFor({ state: 'visible', timeout: 8_000 });
  await waitForDockSettled(page);
  const alphaRestoredWidth = await readDockWidth(page);
  const alphaRestoredTabs = await readDockTabKinds(page);
  if (!alphaRestoredTabs.includes('browser') || !alphaRestoredTabs.includes('files') || alphaRestoredTabs.includes('diffs')) {
    throw new Error(`Thread Alpha restored tabs mismatch: [${alphaRestoredTabs.join(',')}]`);
  }
  if (alphaRestoredWidth - betaWidth < 120) {
    throw new Error(
      `Expected Thread Alpha (${alphaRestoredWidth}px) to remain distinctly wider than Thread Beta (${betaWidth}px)`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-thread-alpha-restored-1366x840');

  // 4. Switch to Code mode -> Code keeps its own independent RightDock state (not Alpha's tabs/visibility)
  const codeModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Code"]');
  await assertVisibleAndClickableRect(codeModeBtn, 'TitleBar Code mode toggle');
  await codeModeBtn.click();
  await page.waitForTimeout(300);

  const codeVisibleInitially = await dock.isVisible().catch(() => false);
  if (codeVisibleInitially) {
    throw new Error('Expected untouched Code mode RightDock to remain closed when switching from open Thread Alpha');
  }
  await openRightDock(page);
  const codeTabs = await readDockTabKinds(page);
  if (codeTabs.includes('browser') || codeTabs.includes('files') || codeTabs.includes('diffs')) {
    throw new Error(`Thread tabs leaked into Code mode: [${codeTabs.join(',')}]`);
  }
  await assertNoHorizontalOverflow(page, 'Code mode independent RightDock 1366x840', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-code-mode-independent-1366x840');

  // 5. Compact viewport (960x680) back on Thread Alpha -> responsive clamping & zero overflow
  const threadModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
  await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
  await threadModeBtn.click();
  await page.waitForTimeout(250);
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(350);

  await dock.waitFor({ state: 'visible', timeout: 8_000 });
  await waitForDockSettled(page);
  await assertNoHorizontalOverflow(page, 'Thread Alpha compact RightDock 960x680', [
    '.titlebar',
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '05-thread-alpha-compact-960x680');
}
