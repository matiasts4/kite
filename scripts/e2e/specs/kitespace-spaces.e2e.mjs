import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'KITESPACE-SPACES-01',
  title:
    'Verify unified actionable Spaces mod (kitespace-spaces) end-to-end via real Tauri IPC across 1366x840 and 960x680',
};

export const launchOptions = {
  async setupSandbox(sandbox) {
    const runGit = (args) =>
      execFileSync('git', args, {
        cwd: sandbox.workspaceDir,
        stdio: 'ignore',
        windowsHide: true,
      });

    await fs.mkdir(path.join(sandbox.workspaceDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'README.md'),
      '# E2E KiteSpace Sandbox Repo\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'src', 'app.ts'),
      'export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n',
      'utf8',
    );
    runGit(['init', '-b', 'main']);
    runGit(['config', 'user.email', 'e2e@kite.local']);
    runGit(['config', 'user.name', 'Kite E2E']);
    runGit(['add', '.']);
    runGit(['commit', '-m', 'chore: seed sandbox repo for Spaces E2E']);
  },
};

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

async function assertPopoverClean(page, popoverLocator, label) {
  await popoverLocator.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(240);

  const metrics = await popoverLocator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollW: el.scrollWidth,
      clientW: el.clientWidth,
      text: el.innerText || '',
    };
  });

  if (
    metrics.left < -1 ||
    metrics.top < -1 ||
    metrics.right > metrics.vw + 2 ||
    metrics.bottom > metrics.vh + 2
  ) {
    throw new Error(
      `[${label}] Popover clips outside viewport: rect=(${metrics.left.toFixed(1)},${metrics.top.toFixed(1)}..${metrics.right.toFixed(1)},${metrics.bottom.toFixed(1)}) viewport=${metrics.vw}x${metrics.vh}`,
    );
  }
  if (metrics.scrollW > metrics.clientW + 2) {
    throw new Error(
      `[${label}] Popover overflows horizontally: scrollWidth=${metrics.scrollW} > clientWidth=${metrics.clientW}`,
    );
  }
  if (EMOJI_RE.test(metrics.text)) {
    throw new Error(`[${label}] Unexpected emoji glyph detected inside Spaces popover`);
  }
}

export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(250);
  await assertFullHeightShellChrome(page, 'KITESPACE-SPACES-01 initial 1366x840');
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="workspace-status-bar"]'),
    'Bottom telemetry StatusBar before reload',
  );

  // Register the isolated sandbox Git repository as an active Kite workspace, then reload so
  // bootstrap() + useModHostDataPublisher select it and publish git.worktrees live.
  await page.evaluate(async (wsPath) => {
    await window.__TAURI_INTERNALS__.invoke('add_workspace_by_path', {
      request: { supportedSchemaVersion: 1, path: wsPath },
    });
    localStorage.setItem(
      'kite.regionModsState.v1',
      JSON.stringify({
        enabledById: {
          'kitespace-slots': {
            enabled: true,
            region: 'status-bar',
            regions: ['titlebar.pill'],
            order: 0,
          },
        },
      }),
    );
  }, ctx.sandbox.workspaceDir);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(400);

  const pill = page.locator('[data-testid="titlebar-mod-pill-kitespace-spaces"]');
  await pill.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(pill, 'Spaces StatusBar pill (migrated from kitespace-slots)');
  await assertNoHorizontalOverflow(page, 'KITESPACE-SPACES-01 1366x840 with pill');

  // Open Spaces popover at 1366x840 and wait for the lazy mod content to hydrate
  await pill.click();
  const popover = page.locator('[data-testid="titlebar-mod-popover-kitespace-spaces"]');
  await popover
    .locator('[data-testid="kitespace-spaces-content"]')
    .waitFor({ state: 'visible', timeout: 10_000 });
  await assertPopoverClean(page, popover, 'Spaces popover 1366x840');
  await captureArtifactScreenshot(page, artifactsDir, '01-spaces-popover-1366x840');

  // Test live Rust IPC: Warm +2 -> Create isolated solo Space -> Inspect Diff -> Discard & Recycle
  const warmBtn = popover.locator('[data-testid="kitespace-spaces-warm-btn"]');
  await assertVisibleAndClickableRect(warmBtn, 'Warm +2 button');
  await warmBtn.click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="kitespace-spaces-counts"]');
      return Boolean(el && /[1-9]\d*w/.test(el.textContent || ''));
    },
    null,
    { timeout: 15_000 },
  );

  const intentInput = popover.locator('[data-testid="kitespace-spaces-intent-input"]');
  await intentInput.fill('E2E Solo Space Check');
  const newChatBtn = popover.locator('[data-testid="kitespace-spaces-new-chat-btn"]');
  await assertVisibleAndClickableRect(newChatBtn, 'New Space Chat button');
  await newChatBtn.click();

  const firstRow = popover.locator('[data-testid^="kitespace-space-row-"]').first();
  await firstRow.waitFor({ state: 'visible', timeout: 15_000 });
  const rowTestId = await firstRow.getAttribute('data-testid');
  const txId = (rowTestId || '').replace('kitespace-space-row-', '');
  if (!txId) {
    throw new Error(`Expected space row txId, got ${JSON.stringify(rowTestId)}`);
  }

  // Resolve the exact leased slot path for `txId` via real Tauri IPC (deterministic with multiple warm slots).
  const editedSlotPath = await page.evaluate(
    async ({ wsPath, id }) => {
      const res = await window.__TAURI_INTERNALS__.invoke('list_workspace_spaces', {
        request: { workspacePath: wsPath },
      });
      const match = (res?.spaces || []).find((s) => s.txId === id);
      return match?.workspacePath || null;
    },
    { wsPath: ctx.sandbox.workspaceDir, id: txId },
  );
  if (!editedSlotPath) {
    throw new Error(`Expected list_workspace_spaces to return workspacePath for ${txId}`);
  }
  await fs.writeFile(
    path.join(editedSlotPath, 'src', 'app.ts'),
    'export function greet(name: string): string {\n  return `Hello from KiteSpace, ${name}!`;\n}\n',
    'utf8',
  );

  // Refresh popover so dirtyCount=1, topPaths, and Land button render live
  const refreshBtn = popover.locator('[data-testid="kitespace-spaces-refresh-btn"]');
  await refreshBtn.click();
  const landBtn = popover.locator(`[data-testid="kitespace-space-land-${txId}"]`);
  await landBtn.waitFor({ state: 'visible', timeout: 10_000 });

  // Open inline Diff drawer and capture active Space with real unified diff at 1366x840
  const diffBtn = popover.locator(`[data-testid="kitespace-space-diff-${txId}"]`);
  await diffBtn.click();
  const diffDrawer = popover.locator(`[data-testid="kitespace-space-diff-drawer-${txId}"]`);
  await diffDrawer.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    (id) => {
      const el = document.querySelector(`[data-testid="kitespace-space-diff-drawer-${id}"]`);
      return Boolean(el && (el.textContent || '').includes('Hello from KiteSpace'));
    },
    txId,
    { timeout: 10_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '02-spaces-active-diff-1366x840');

  // Verify compact 960x680 viewport with popover & diff open
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(300);
  await assertPopoverClean(page, popover, 'Spaces popover 960x680');
  await assertNoHorizontalOverflow(page, 'KITESPACE-SPACES-01 960x680');
  await captureArtifactScreenshot(page, artifactsDir, '03-spaces-popover-960x680');

  // Prove guarded Discard blocks accidental wipe of dirty edits (shows confirmation strip), then cancel
  const discardBtn = popover.locator(`[data-testid="kitespace-space-discard-${txId}"]`);
  await discardBtn.click();
  const confirmStrip = popover.locator(`[data-testid="kitespace-space-confirm-discard-${txId}"]`);
  await confirmStrip.waitFor({ state: 'visible', timeout: 5_000 });
  await confirmStrip.locator('button.hum-btn--ghost').click();
  await confirmStrip.waitFor({ state: 'detached', timeout: 5_000 });

  // Land the dirty Space onto the main sandbox checkout and verify real file landed + slot recycled
  await landBtn.click();
  await firstRow.waitFor({ state: 'detached', timeout: 15_000 });
  const landedText = await fs.readFile(path.join(ctx.sandbox.workspaceDir, 'src', 'app.ts'), 'utf8');
  if (!landedText.includes('Hello from KiteSpace')) {
    throw new Error(`Expected landed edit in main sandbox src/app.ts, got: ${landedText}`);
  }

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected page errors during KITESPACE-SPACES-01: ${pageErrors.join('; ')}`);
  }
}
