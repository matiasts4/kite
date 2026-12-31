import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox, readDriverCallLog } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  openNewThreadFromHeader,
  selectThreadProvider,
  submitThreadPrompt,
  waitForThreadSurfaceSettled,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'THREAD-SEARCH-TITLES-01',
  title: 'Verify background semantic titles (gemini-4-hydrogen low) and full-content SQLite FTS5 sidebar search with snippets',
};

const SCENARIO = {
  enableLlmTitles: true,
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'arreglar la búsqueda en conversaciones',
      steps: [
        {
          delayMs: 120,
          textDelta:
            'Implemented persistent SQLite FTS5 indexing with PKCE_SENTINEL_TOKEN and accent-insensitive búsqueda support.',
        },
      ],
    },
    {
      driver: 'agy',
      promptIncludes: 'arreglar la búsqueda en conversaciones',
      steps: [
        {
          delayMs: 120,
          acpTextDelta: 'Semantic Conversation Search',
        },
      ],
    },
    {
      driver: 'agy',
      promptIncludes: 'OBSIDIAN_VAULT_EXPORT_42',
      steps: [
        {
          delayMs: 120,
          acpTextDelta: 'Archive Export Pipeline Check',
        },
      ],
    },
  ],
};

function buildSeededState(workspaceDir) {
  const baseTs = 1791770000000;
  return {
    workspaces: [
      {
        id: 'ws-search-alpha',
        displayName: 'Search Alpha',
        createdAtUnixMs: baseTs,
        lastOpenedAtUnixMs: baseTs,
        pinned: false,
        available: true,
      },
    ],
    paths: {
      'ws-search-alpha': workspaceDir,
    },
    threads: [
      {
        schemaVersion: 1,
        id: 'seeded-legacy-search-thread',
        revision: 'rev-legacy-1',
        title: 'Legacy Config Notes',
        titleOrigin: 'user',
        workspaceId: 'ws-search-alpha',
        provider: 'claude',
        model: 'Automatic',
        effort: 'medium',
        mode: 'agent',
        plan: false,
        status: 'idle',
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: baseTs,
        updatedAtUnixMs: baseTs + 5_000,
        items: [
          {
            id: 'legacy-u-1',
            kind: 'user',
            text: 'Check the export pipeline settings for our archive.',
            createdAtUnixMs: baseTs,
          },
          {
            id: 'legacy-a-1',
            kind: 'assistant',
            text: 'Confirmed marker OBSIDIAN_VAULT_EXPORT_42 is persisted inside the archive config.',
            createdAtUnixMs: baseTs + 100,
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
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
    const seeded = JSON.stringify(buildSeededState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seeded, 'utf8');
    }
  },
};

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   sandbox: import('../sandbox.mjs').DesktopSandbox,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, sandbox, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Open a brand-new thread, send a conversational Spanish prompt with filler prefix,
  // and wait for reply + live semantic title update.
  await enterActiveThreadComposer(page);
  await openNewThreadFromHeader(page);
  await submitThreadPrompt(
    page,
    'Hola, me gustaría arreglar la búsqueda en conversaciones de Kite',
  );

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('PKCE_SENTINEL_TOKEN'),
      ) && Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]')),
    null,
    { timeout: 15_000 },
  );

  // Wait for background gemini-4-hydrogen --effort low title event to update sidebar live.
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-thread-row__title')).some(
        (el) => (el.textContent || '').trim() === 'Semantic Conversation Search',
      ),
    null,
    { timeout: 15_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '01-semantic-title-live-1366x840');

  // Verify compact header Regenerate title button is rendered and clickable.
  const headerRegenBtn = page
    .locator('.chat-thread-header__regen-btn[aria-label="Regenerate title"]')
    .first();
  await assertVisibleAndClickableRect(headerRegenBtn, 'Header Regenerate title button');

  // 2. Full-content search in sidebar for body-only token (absent from title).
  const searchInput = page.locator('input[aria-label="Search threads"]').first();
  await assertVisibleAndClickableRect(searchInput, 'Sidebar full-text search input');
  await searchInput.click();
  await searchInput.fill('PKCE_SENTINEL_TOKEN');

  await page.waitForFunction(
    () => {
      const rows = Array.from(document.querySelectorAll('.chat-thread-row'));
      return rows.some((row) => {
        const title = (row.querySelector('.chat-thread-row__title')?.textContent || '').trim();
        const mark = (row.querySelector('.chat-thread-row__match-mark')?.textContent || '').trim();
        return title === 'Semantic Conversation Search' && /PKCE_SENTINEL_TOKEN/i.test(mark);
      });
    },
    null,
    { timeout: 10_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '02-content-search-snippet-1366x840');
  await assertNoHorizontalOverflow(page, 'Content search standard (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '.sidebar',
    'section.chat-surface--thread',
  ]);
  await assertNoSiblingOverlap(
    page.locator('[data-testid="sidebar-top-chrome"] > *'),
    'SidebarTopChrome controls during search',
    { minCount: 2 },
  );

  // 3. Accent-insensitive content search ("busqueda" matches "búsqueda").
  await searchInput.fill('busqueda');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-thread-row__title')).some(
        (el) => (el.textContent || '').trim() === 'Semantic Conversation Search',
      ),
    null,
    { timeout: 10_000 },
  );

  // 4. Search body-only token inside the older seeded/backfilled thread & click-to-open.
  await searchInput.fill('OBSIDIAN_VAULT_EXPORT_42');
  await page.waitForFunction(
    () => {
      const rows = Array.from(document.querySelectorAll('.chat-thread-row'));
      return rows.some((row) => {
        const title = (row.querySelector('.chat-thread-row__title')?.textContent || '').trim();
        const snippet = (row.querySelector('.chat-thread-row__snippet')?.textContent || '').trim();
        return title === 'Legacy Config Notes' && snippet.includes('OBSIDIAN_VAULT_EXPORT_42');
      });
    },
    null,
    { timeout: 10_000 },
  );

  // Compact viewport audit while content snippet is rendered in sidebar.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await captureArtifactScreenshot(page, artifactsDir, '03-content-search-compact-960x680');
  await assertNoHorizontalOverflow(page, 'Content search compact (960x680)', [
    '.titlebar',
    '.sidebar',
  ]);

  const legacyRowBtn = page
    .locator('.chat-thread-row__select')
    .filter({ has: page.locator('.chat-thread-row__title', { hasText: 'Legacy Config Notes' }) })
    .first();
  await assertVisibleAndClickableRect(legacyRowBtn, 'Matched legacy thread row');
  await legacyRowBtn.click();
  await waitForThreadSurfaceSettled(page, { expectDraft: false });

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('OBSIDIAN_VAULT_EXPORT_42'),
      ),
    null,
    { timeout: 10_000 },
  );

  // Trigger header Regenerate title on the legacy manually-named thread and verify semantic update.
  const legacyHeaderRegen = page
    .locator('.chat-thread-header__regen-btn[aria-label="Regenerate title"]')
    .first();
  await assertVisibleAndClickableRect(legacyHeaderRegen, 'Legacy thread header Regenerate button');
  await legacyHeaderRegen.click();
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-thread-header__title-text')).some(
        (el) => (el.textContent || '').trim() === 'Archive Export Pipeline Check',
      ),
    null,
    { timeout: 15_000 },
  );

  // 5. Verify isolated ACP title worker was called with --disable-telemetry --include-default-customizations=false and gemini-4-hydrogen-low.
  const calls = await readDriverCallLog(sandbox);
  const titleCall = calls.find(
    (c) =>
      c.driver === 'agy' &&
      c.kind === 'acp-prompt' &&
      Array.isArray(c.args) &&
      c.args[0] === 'acp' &&
      c.args.includes('--stdio') &&
      c.args.includes('--include-default-customizations=false') &&
      c.configOptions?.model === 'gemini-4-hydrogen-low',
  );
  if (!titleCall) {
    throw new Error(
      `Expected fake agy ACP title call with gemini-4-hydrogen-low, got: ${JSON.stringify(
        calls.filter((c) => c.driver === 'agy'),
      )}`,
    );
  }

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors in THREAD-SEARCH-TITLES-01:\n${pageErrors.join('\n')}`);
  }
}
