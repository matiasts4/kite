import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  selectThreadProvider,
  submitThreadPrompt,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'DIFFS-REVIEW-01',
  title: 'Verify unified collapsed ChatWorkGroup, expanded inline diffs/terminal output, and review-first RightDock Open diff flow',
};

const VITE_DIFF = [
  '--- a/vite.config.ts',
  '+++ b/vite.config.ts',
  '@@ -5,4 +5,5 @@',
  ' export default defineConfig({',
  '   plugins: [react()],',
  '-  server: { port: 1420, strictPort: true },',
  '+  server: { port: 1420, strictPort: true, host: "127.0.0.1" },',
  '+  build: { sourcemap: false },',
  ' });',
].join('\n');

const GUIDE_DIFF = [
  '--- a/docs/guide.md',
  '+++ b/docs/guide.md',
  '@@ -1,3 +1,5 @@',
  ' # Workspace Guide',
  ' ',
  '+Updated guide notes for live diff review.',
  '+',
  ' Intro paragraph.',
].join('\n');

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'E2E diffs review flow',
      steps: [
        {
          delayMs: 120,
          stepIndex: 1,
          toolCall: {
            id: 'read-1',
            name: 'Read',
            state: 'COMPLETED',
            parameters: { file_path: 'vite.config.ts' },
            output: 'export default defineConfig({});',
          },
        },
        {
          delayMs: 80,
          stepIndex: 2,
          toolCall: {
            id: 'read-2',
            name: 'Grep',
            state: 'COMPLETED',
            parameters: { pattern: 'strictPort', path: 'vite.config.ts' },
            output: 'vite.config.ts:7:  server: { port: 1420, strictPort: true },',
          },
        },
        {
          delayMs: 120,
          stepIndex: 3,
          toolCall: {
            id: 'edit-vite',
            name: 'Edit',
            state: 'COMPLETED',
            parameters: { file_path: 'vite.config.ts' },
            output: VITE_DIFF,
          },
        },
        {
          delayMs: 120,
          stepIndex: 4,
          toolCall: {
            id: 'edit-guide',
            name: 'Edit',
            state: 'COMPLETED',
            parameters: { file_path: 'docs/guide.md' },
            output: GUIDE_DIFF,
          },
        },
        {
          delayMs: 120,
          stepIndex: 5,
          toolCall: {
            id: 'cmd-test',
            name: 'Bash',
            state: 'COMPLETED',
            parameters: { command: 'npx vitest run src/diffs.test.ts' },
            output: '✓ src/diffs.test.ts (12 tests) 140ms\nTest Files  1 passed (1)',
          },
        },
        {
          delayMs: 120,
          stepIndex: 6,
          textDelta: 'Updated vite.config.ts and docs/guide.md, and verified tests pass.',
        },
      ],
    },
  ],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    const wsId = 'e2e-diffs-review-ws-01';
    const now = Date.now();
    await fs.mkdir(path.join(sandbox.workspaceDir, 'docs'), { recursive: true });

    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'vite.config.ts'),
      [
        '/// <reference types="vitest" />',
        "import { defineConfig } from 'vite';",
        "import react from '@vitejs/plugin-react';",
        '',
        'export default defineConfig({',
        '  plugins: [react()],',
        '  server: { port: 1420, strictPort: true },',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'docs', 'guide.md'),
      ['# Workspace Guide', '', 'Intro paragraph.', ''].join('\n'),
      'utf8',
    );

    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Kite E2E',
      GIT_AUTHOR_EMAIL: 'e2e@kite.local',
      GIT_COMMITTER_NAME: 'Kite E2E',
      GIT_COMMITTER_EMAIL: 'e2e@kite.local',
    };
    execFileSync('git', ['init', '-b', 'main'], {
      cwd: sandbox.workspaceDir,
      stdio: 'ignore',
      env: gitEnv,
      windowsHide: true,
    });
    execFileSync('git', ['add', '.'], {
      cwd: sandbox.workspaceDir,
      stdio: 'ignore',
      env: gitEnv,
      windowsHide: true,
    });
    execFileSync('git', ['commit', '-m', 'chore: initial diffs review fixture'], {
      cwd: sandbox.workspaceDir,
      stdio: 'ignore',
      env: gitEnv,
      windowsHide: true,
    });

    // Leave real uncommitted edits matching the turn's Edit actions so RightDock Diffs loads live git diffs.
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'vite.config.ts'),
      [
        '/// <reference types="vitest" />',
        "import { defineConfig } from 'vite';",
        "import react from '@vitejs/plugin-react';",
        '',
        'export default defineConfig({',
        '  plugins: [react()],',
        '  server: { port: 1420, strictPort: true, host: "127.0.0.1" },',
        '  build: { sourcemap: false },',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'docs', 'guide.md'),
      [
        '# Workspace Guide',
        '',
        'Updated guide notes for live diff review.',
        '',
        'Intro paragraph.',
        '',
      ].join('\n'),
      'utf8',
    );

    const statePayload = JSON.stringify(
      {
        workspaces: [
          {
            id: wsId,
            displayName: 'kite-diffs-sandbox',
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
            pinned: false,
            available: true,
          },
        ],
        paths: {
          [wsId]: sandbox.workspaceDir,
        },
        revision: 1,
      },
      null,
      2,
    );
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), statePayload, 'utf8');
    }

    await prepareFakeDriverSandbox(sandbox, SCENARIO);
  },
};

async function assertDiffToolbarClean(page, label) {
  const geom = await page.evaluate(() => {
    const left = document.querySelector('.diffs-toolbar-left');
    const right = document.querySelector('.diffs-toolbar-right');
    const leftRect = left?.getBoundingClientRect();
    const rightRect = right?.getBoundingClientRect();
    const pills = Array.from(document.querySelectorAll('.diffs-toolbar-left .diffs-filter-pill'));
    const clippedPills = pills
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return leftRect ? r.right > leftRect.right + 1 : false;
      })
      .map((el) => (el.textContent || '').trim());
    return {
      ok: Boolean(leftRect && rightRect && leftRect.right <= rightRect.left + 1 && clippedPills.length === 0),
      leftRight: leftRect ? Math.round(leftRect.right) : null,
      rightLeft: rightRect ? Math.round(rightRect.left) : null,
      clippedPills,
    };
  });
  if (!geom.ok) {
    throw new Error(`Diffs toolbar geometry violation (${label}): ${JSON.stringify(geom)}`);
  }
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
  await assertFullHeightShellChrome(page, 'DIFFS-REVIEW-01 initial shell');

  // 1. Run a real turn producing read/search steps, file edits (ts + md), and a terminal command.
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'E2E diffs review flow');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('Updated vite.config.ts and docs/guide.md'),
      ),
    null,
    { timeout: 20_000 },
  );

  // 2. Verify unified collapsed ChatWorkGroup (S4):
  //    - Reads, searches, file edits, and terminal commands fold into a single collapsed ChatWorkGroup.
  //    - Expanding the group exposes per-action edit (+N -M, inline diff, Open diff) & terminal output rows.
  const workGroups = page.locator('.chat-work-group');
  await workGroups.first().waitFor({ state: 'visible', timeout: 8_000 });
  const groupCount = await workGroups.count();
  if (groupCount !== 1) {
    throw new Error(`Expected all turn tools/edits/commands folded into 1 unified ChatWorkGroup, got ${groupCount}`);
  }
  const standaloneCount = await page.locator('.chat-work-entry[data-standalone="true"]').count();
  if (standaloneCount !== 0) {
    throw new Error(`Expected 0 standalone action rows outside ChatWorkGroup, got ${standaloneCount}`);
  }

  const groupToggle = workGroups.first().locator('.chat-work-group__toggle');
  await assertVisibleAndClickableRect(groupToggle, 'Unified ChatWorkGroup toggle');
  await groupToggle.click();

  const groupEdits = workGroups.first().locator('.chat-work-entry[data-action-kind="edit"]');
  const groupCommands = workGroups.first().locator('.chat-work-entry[data-action-kind="command"]');
  await groupEdits.first().waitFor({ state: 'visible', timeout: 8_000 });
  await groupCommands.first().waitFor({ state: 'visible', timeout: 8_000 });

  const editCount = await groupEdits.count();
  const cmdCount = await groupCommands.count();
  if (editCount < 2) {
    throw new Error(`Expected >= 2 file edit rows inside expanded ChatWorkGroup (vite.config.ts + docs/guide.md), got ${editCount}`);
  }
  if (cmdCount < 1) {
    throw new Error(`Expected >= 1 terminal execution row inside expanded ChatWorkGroup, got ${cmdCount}`);
  }

  // Verify DiffStatBadge CSS is loaded eagerly on edit rows (before DiffsView ever mounts)
  const statStyle = await page.evaluate(() => {
    const badge = document.querySelector('.chat-work-entry[data-action-kind="edit"] .diffs-stat-badge');
    const add = badge?.querySelector('.diffs-stat-add');
    if (!badge || !add) return null;
    const badgeCs = window.getComputedStyle(badge);
    const addCs = window.getComputedStyle(add);
    return {
      display: badgeCs.display,
      gap: badgeCs.gap,
      addWeight: Number(addCs.fontWeight || '400'),
    };
  });
  if (
    !statStyle ||
    (statStyle.display !== 'inline-flex' && statStyle.display !== 'flex') ||
    statStyle.addWeight < 600
  ) {
    throw new Error(`Expected DiffStatBadge to be eagerly styled before DiffsView mounts, got: ${JSON.stringify(statStyle)}`);
  }

  // Expand the Markdown edit row inline (must expand unified diff inline, not hijack to Files sidebar)
  const guideEditRow = groupEdits.filter({ hasText: 'guide.md' }).first();
  const guideTrigger = guideEditRow.locator('.chat-work-entry__trigger');
  await assertVisibleAndClickableRect(guideTrigger, 'Expanded ChatWorkGroup guide.md edit trigger');
  await guideTrigger.click();
  await guideEditRow.locator('.chat-work-entry__diff').waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForFunction(
    () => {
      const host = document.querySelector('.chat-work-entry[data-action-kind="edit"] .chat-work-entry__diff diffs-container');
      const text = Array.from(host?.shadowRoot?.querySelectorAll('[data-code]') ?? [])
        .map((n) => n.textContent || '')
        .join('\n');
      return text.includes('Updated guide notes');
    },
    null,
    { timeout: 10_000 },
  );

  // Expand the terminal command row inline and verify bounded command + output
  const cmdRow = groupCommands.first();
  const cmdTrigger = cmdRow.locator('.chat-work-entry__trigger');
  await assertVisibleAndClickableRect(cmdTrigger, 'Expanded ChatWorkGroup terminal command trigger');
  await cmdTrigger.click();
  await cmdRow.locator('.chat-work-entry__terminal').waitFor({ state: 'visible', timeout: 8_000 });
  const terminalText = (await cmdRow.locator('.chat-work-entry__terminal').innerText()) || '';
  if (!terminalText.includes('vitest') || !terminalText.includes('1 passed')) {
    throw new Error(`Expected expanded terminal row to show command and output, got: ${JSON.stringify(terminalText)}`);
  }

  await assertNoHorizontalOverflow(page, 'Unified ChatWorkGroup expanded (1366x840)', [
    'section.chat-surface--thread',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01-thread-per-action-expanded-1366x840');

  // 3. Click the REAL "Open diff" button on the vite.config.ts edit row inside ChatWorkGroup -> RightDock opens focused & expanded!
  const viteEditRow = groupEdits.filter({ hasText: 'vite.config.ts' }).first();
  const openDiffBtn = viteEditRow.locator('[data-testid="chat-action-open-diff"]');
  await assertVisibleAndClickableRect(openDiffBtn, 'Expanded ChatWorkGroup vite.config.ts Open diff button');
  await openDiffBtn.click();

  const diffsContainer = page.locator('.diffs-container').first();
  await diffsContainer.waitFor({ state: 'visible', timeout: 15_000 });

  // Review-first contract: commit drawer collapsed by default, file tree collapsed on narrow dock
  const commitToggle = diffsContainer.locator('[data-testid="diffs-commit-drawer-toggle"]');
  await commitToggle.waitFor({ state: 'visible', timeout: 10_000 });
  const commitExpanded = await commitToggle.getAttribute('aria-expanded');
  if (commitExpanded !== 'false') {
    throw new Error(`Expected review-first commit drawer collapsed by default, got aria-expanded=${commitExpanded}`);
  }
  const treeVisibleByDefault = await diffsContainer.locator('.diffs-file-tree').isVisible().catch(() => false);
  if (treeVisibleByDefault) {
    throw new Error('Expected DiffFileTree auto-collapsed by default in narrow RightDock (<640px).');
  }

  // Focused file card must auto-expand with live Shadow DOM diff rendered
  const focusedCard = diffsContainer.locator('article.diff-file-card[data-path="vite.config.ts"]');
  await focusedCard.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(
    () => {
      const card = document.querySelector('article.diff-file-card[data-path="vite.config.ts"]');
      if (!card || card.getAttribute('data-collapsed') !== 'false') return false;
      const host = card.querySelector('diffs-container');
      const text = Array.from(host?.shadowRoot?.querySelectorAll('[data-code]') ?? [])
        .map((n) => n.textContent || '')
        .join('\n');
      return text.includes('sourcemap');
    },
    null,
    { timeout: 15_000 },
  );

  await assertDiffToolbarClean(page, '1366x840 focused');
  const shadowScrollCheck = await page.evaluate(() => {
    const hosts = Array.from(document.querySelectorAll('diffs-container'));
    const offenders = [];
    for (const host of hosts) {
      const code = host.shadowRoot?.querySelector('[data-code]');
      if (!code) continue;
      const cs = window.getComputedStyle(code);
      if (cs.overflowX === 'scroll') {
        offenders.push({ overflowX: cs.overflowX, scrollWidth: code.scrollWidth, clientWidth: code.clientWidth });
      }
    }
    return { count: hosts.length, offenders };
  });
  if (shadowScrollCheck.count < 1 || shadowScrollCheck.offenders.length > 0) {
    throw new Error(`Expected zero forced horizontal scrollbars inside diff Shadow DOM, got: ${JSON.stringify(shadowScrollCheck)}`);
  }
  await assertNoHorizontalOverflow(page, 'Thread + RightDock Diffs review-first (1366x840)', [
    'section.chat-surface--thread',
    '[data-testid="app-browser-sidebar"]',
    '.diffs-container',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-rightdock-open-diff-focused-1366x840');

  // 4. Toggle expandable commit drawer open and closed cleanly
  await assertVisibleAndClickableRect(commitToggle, 'Diffs commit drawer toggle');
  await commitToggle.click();
  await diffsContainer.locator('.diffs-commit-textarea').waitFor({ state: 'visible', timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '03-rightdock-commit-drawer-open-1366x840');
  await commitToggle.click();
  await diffsContainer.locator('.diffs-commit-textarea').waitFor({ state: 'hidden', timeout: 5_000 });

  // 5. Clear focus ("Show all") and verify compact 960x680 layout (zero overlap, zero clipped filter pills!)
  const showAllBtn = diffsContainer.locator('.diffs-turn-focus-bar__clear');
  if (await showAllBtn.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(showAllBtn, 'Diffs Show all button');
    await showAllBtn.click();
  }
  await diffsContainer.locator('article.diff-file-card[data-path="docs/guide.md"]').waitFor({
    state: 'visible',
    timeout: 10_000,
  });

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await assertFullHeightShellChrome(page, 'DIFFS-REVIEW-01 compact 960x680');
  await assertDiffToolbarClean(page, '960x680 compact');
  const changedFilesTitleCheck = await page.evaluate(() => {
    const title = document.querySelector('.kite-composer-top-strip .changed-files-card__title');
    if (!title) return null;
    return {
      text: (title.textContent || '').trim(),
      scrollWidth: Math.round(title.scrollWidth),
      clientWidth: Math.round(title.clientWidth),
    };
  });
  if (
    !changedFilesTitleCheck ||
    changedFilesTitleCheck.scrollWidth > changedFilesTitleCheck.clientWidth + 1
  ) {
    throw new Error(
      `Expected ChangedFilesCard summary label to remain unclipped at 960x680, got: ${JSON.stringify(changedFilesTitleCheck)}`,
    );
  }
  await assertNoHorizontalOverflow(page, 'Thread + RightDock Diffs compact (960x680)', [
    'section.chat-surface--thread',
    '[data-testid="app-browser-sidebar"]',
    '.diffs-container',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-thread-and-diffs-compact-960x680');

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during DIFFS-REVIEW-01:\n${pageErrors.join('\n')}`);
  }
}
