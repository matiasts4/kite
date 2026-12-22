import path from 'node:path';
import fs from 'node:fs';
import {
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import { resolveDesktopBinary } from '../launch-desktop.mjs';
import {
  enterActiveThreadComposer,
  selectThreadProvider,
  submitThreadPrompt,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'BG-TASKS-E2E-01',
  title:
    'Verify subagents and finished tasks never appear in BackgroundTasksPill and live background processes support preview and stop over native Tauri IPC',
};

const DEV_SERVER_CMD =
  process.platform === 'win32'
    ? "Write-Output 'DEV_SERVER_READY_5173'; Start-Sleep -Seconds 45"
    : "echo 'DEV_SERVER_READY_5173'; sleep 45";

const QUICK_TASK_A_CMD =
  process.platform === 'win32' ? "Write-Output 'BUILD_A_OK'" : "echo 'BUILD_A_OK'";

const QUICK_TASK_B_CMD =
  process.platform === 'win32' ? "Write-Output 'BUILD_B_OK'" : "echo 'BUILD_B_OK'";

const SCENARIO = {
  rules: [
    // Order from latest turn -> earliest turn so `--- Previous Conversation History ---`
    // in multi-turn prompts never shadows the current request rule.

    // 3. Two fast background tasks that complete cleanly -> must NOT linger in live-only pill
    {
      driver: 'claude',
      promptIncludes: 'E2E run two finished tasks',
      steps: [
        { delayMs: 80, textDelta: 'Running two quick background tasks... ' },
        {
          exec: {
            args: [
              'dispatch',
              'agent',
              'bg-task',
              'run',
              '--command',
              QUICK_TASK_A_CMD,
              '--label',
              'Build Client',
              '--wake-policy',
              'none',
            ],
          },
        },
        {
          exec: {
            args: [
              'dispatch',
              'agent',
              'bg-task',
              'run',
              '--command',
              QUICK_TASK_B_CMD,
              '--label',
              'Build Worker',
              '--wake-policy',
              'none',
            ],
          },
        },
        { delayMs: 80, textDelta: 'QUICK_TASKS_LAUNCHED' },
      ],
    },

    // 2. Real hidden background process (dev server simulation)
    {
      driver: 'claude',
      promptIncludes: 'E2E start background dev server',
      steps: [
        { delayMs: 100, textDelta: 'Starting local web server in background... ' },
        {
          exec: {
            args: [
              'dispatch',
              'agent',
              'bg-task',
              'run',
              '--command',
              DEV_SERVER_CMD,
              '--label',
              'Local Web Server',
              '--wake-policy',
              'none',
            ],
          },
        },
        { delayMs: 80, textDelta: 'DEV_SERVER_LAUNCHED' },
      ],
    },

    // 1. Subagent spawn: must NEVER trigger BackgroundTasksPill (running or completed)
    {
      driver: 'claude',
      promptIncludes: 'E2E bg tasks exclude subagents',
      steps: [
        { delayMs: 100, textDelta: 'Delegating work to a subagent... ' },
        {
          exec: {
            args: [
              'dispatch',
              'run',
              '--via',
              'thread',
              '--provider',
              'claude',
              '--role',
              'BG Exclusion Worker',
              '--workspace',
              'inherit',
              '--wait',
              'Subagent exclusion child',
            ],
          },
        },
        { delayMs: 80, textDelta: 'SUBAGENT_EXCLUSION_DONE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Subagent exclusion child',
      steps: [
        { delayMs: 200, textDelta: 'Subagent working... ' },
        { delayMs: 900, textDelta: 'Subagent finished cleanly.' },
      ],
    },
  ],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
    const desktopBin = resolveDesktopBinary();
    const kiteCli = path.join(
      path.dirname(desktopBin),
      process.platform === 'win32' ? 'kite.exe' : 'kite',
    );
    if (fs.existsSync(kiteCli)) {
      sandbox.env.KITE_DISPATCH_BIN = kiteCli;
    }
  },
};

async function waitForTurnIdle(page, timeout = 20_000) {
  await page.waitForFunction(
    () => !document.querySelector('.chat-surface--thread button[aria-label="Interrupt"]'),
    null,
    { timeout },
  );
}

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   sandbox: import('../sandbox.mjs').DesktopSandbox,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });

  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');

  // --- Phase 1: Subagents MUST NOT appear in BackgroundTasksPill ---
  await submitThreadPrompt(page, 'E2E bg tasks exclude subagents');

  // Wait for subagent activity to appear, asserting pill remains absent during run
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('BG Exclusion Worker'),
    null,
    { timeout: 20_000 },
  );
  if ((await page.locator('[data-testid="background-tasks-pill"]').count()) !== 0) {
    throw new Error('BackgroundTasksPill appeared while a subagent was running!');
  }

  // Wait for parent turn to settle after subagent completes
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('SUBAGENT_EXCLUSION_DONE'),
    null,
    { timeout: 25_000 },
  );
  await waitForTurnIdle(page);
  await page.waitForTimeout(500);
  if ((await page.locator('[data-testid="background-tasks-pill"]').count()) !== 0) {
    throw new Error('BackgroundTasksPill appeared after a subagent finished!');
  }

  // --- Phase 2: Real background dev server -> live pill, preview output, compact check, Stop ---
  await submitThreadPrompt(page, 'E2E start background dev server');
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('DEV_SERVER_LAUNCHED'),
    null,
    { timeout: 20_000 },
  );
  await waitForTurnIdle(page);

  const pill = page.locator('[data-testid="background-tasks-pill"]');
  await pill.waitFor({ state: 'visible', timeout: 12_000 });
  const runningPillText = (await pill.textContent()) || '';
  if (!runningPillText.includes('1 background task')) {
    throw new Error(`Expected pill to read "1 background task", got: ${JSON.stringify(runningPillText)}`);
  }

  await assertVisibleAndClickableRect(pill, 'BackgroundTasksPill trigger');
  await pill.click();

  const popover = page.locator('[data-testid="background-tasks-popover"]');
  await popover.waitFor({ state: 'visible', timeout: 8_000 });
  const popoverText = (await popover.textContent()) || '';
  if (!popoverText.includes('Local Web Server')) {
    throw new Error(`Expected popover to list "Local Web Server", got: ${JSON.stringify(popoverText)}`);
  }

  // Running hidden process must expose Stop and Preview, NOT silent Unwatch
  const stopBtn = popover.locator('[data-testid^="background-task-stop-"]').first();
  const previewBtn = popover.locator('[data-testid^="background-task-preview-"]').first();
  await assertVisibleAndClickableRect(stopBtn, 'Stop running background process button');
  await assertVisibleAndClickableRect(previewBtn, 'Preview running process output button');
  if ((await popover.locator('[data-testid^="background-task-unwatch-"]').count()) !== 0) {
    throw new Error('Active hidden process must not expose unwatch X button before stopping.');
  }

  // Expand live output preview and verify stdout from real hidden PowerShell process
  await previewBtn.click();
  await page.waitForFunction(
    () => {
      const pre = document.querySelector('[data-testid^="background-task-output-"]');
      return Boolean(pre && (pre.textContent || '').includes('DEV_SERVER_READY_5173'));
    },
    null,
    { timeout: 12_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '01-bg-task-running-popover');

  // Compact viewport geometry check (960x680) while popover is live
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(250);
  await assertVisibleAndClickableRect(stopBtn, 'Stop button at 960x680');
  await captureArtifactScreenshot(page, artifactsDir, '02-bg-tasks-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(150);

  // Stop the real process and verify the live-only pill vanishes cleanly (no finished history)
  await stopBtn.click();
  await pill.waitFor({ state: 'hidden', timeout: 12_000 });
  await page.waitForTimeout(500);
  if ((await pill.count()) !== 0) {
    throw new Error('Stopped background task remained visible in live-only pill!');
  }

  // --- Phase 3: Fast tasks that complete cleanly must NEVER linger as history ---
  await submitThreadPrompt(page, 'E2E run two finished tasks');
  await page.waitForFunction(
    () => (document.body.innerText || '').includes('QUICK_TASKS_LAUNCHED'),
    null,
    { timeout: 20_000 },
  );
  await waitForTurnIdle(page);
  await page.waitForTimeout(1_500);

  if ((await pill.count()) !== 0) {
    throw new Error(
      `Finished background tasks must not appear in live-only pill, got: ${JSON.stringify(await pill.textContent())}`,
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-bg-tasks-finished-hidden');

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during BG-TASKS-E2E-01: ${pageErrors.join(' | ')}`);
  }
}
