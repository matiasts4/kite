import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox, readDriverCallLog } from '../fake-driver/setup.mjs';
import {
  closeRightDockIfOpen,
  enterActiveThreadComposer,
  openNewThreadFromHeader,
  openSubagentsRightDockTab,
  selectThreadProvider,
  submitThreadPrompt,
  switchWorkModeViaCommandPalette,
  waitForThreadSurfaceSettled,
} from '../helpers/thread-helpers.mjs';
import { verifyWorkbenchAndCodeLayoutChecks } from '../helpers/ui-layout-workbench-checks.mjs';

export const meta = {
  id: 'UI-LAYOUT-01',
  title: 'Verify desktop geometry across standard/compact viewports, no overflow/overlap, and zero forced clicks',
};

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'UI layout check alpha',
      steps: [{ delayMs: 80, textDelta: 'LAYOUT_ALPHA_OK' }],
    },
    {
      driver: 'claude',
      promptIncludes: 'UI layout check beta',
      steps: [{ delayMs: 80, textDelta: 'LAYOUT_BETA_OK' }],
    },
    {
      driver: 'claude',
      promptIncludes: 'Workspace inline stream check',
      steps: [
        { delayMs: 250, textDelta: 'WS_STREAM_MID ' },
        { delayMs: 1800, textDelta: 'WS_STREAM_DONE' },
      ],
    },
    {
      driver: 'agy',
      promptIncludes: 'Orchestrator settings wire check',
      steps: [{ delayMs: 120, textDelta: 'ORCH_WIRE_VERIFIED' }],
    },
  ],
};

function buildSeededWorkspaceState(workspaceDir) {
  const baseTs = 1791770000000;
  const threads = [];
  for (let i = 1; i <= 8; i += 1) {
    const ts = baseTs + i * 10_000;
    const tag = String(i).padStart(2, '0');
    const title =
      i === 8
        ? 'Workspace Thread 08 with a very long title to verify hover action clearance'
        : `Workspace Thread ${tag}`;
    threads.push({
      schemaVersion: 1,
      id: `ws-thread-${tag}`,
      revision: 'rev-seed-1',
      title,
      workspaceId: 'ws-alpha',
      provider: 'claude',
      model: 'Automatic',
      effort: 'medium',
      mode: 'agent',
      plan: false,
      status: 'idle',
      isSettled: true,
      hasContent: true,
      createdAtUnixMs: ts,
      updatedAtUnixMs: ts,
      items: [
        { id: `ws-u-${tag}`, kind: 'user', text: `Workspace prompt ${tag}`, createdAtUnixMs: ts },
        { id: `ws-a-${tag}`, kind: 'assistant', text: `Workspace reply ${tag}`, createdAtUnixMs: ts + 50 },
      ],
    });
  }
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
    threads,
    lastProvider: 'claude',
    revision: 1,
  };
}

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
    const seededState = JSON.stringify(buildSeededWorkspaceState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
    }
  },
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const E2E_ROOT = path.resolve(__dirname, '..');

async function assertZeroForcedInteractions() {
  const forbiddenPattern = new RegExp(['force', ':', '\\s*true'].join(''));
  const offenders = [];

  for (const relDir of ['specs', 'helpers']) {
    const dirPath = path.join(E2E_ROOT, relDir);
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const filePath = path.join(dirPath, entry.name);
      const source = await fs.readFile(filePath, 'utf8');
      const codeOnly = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      if (forbiddenPattern.test(codeOnly)) {
        offenders.push(`${relDir}/${entry.name}`);
      }
    }
  }

  if (offenders.length > 0) {
    throw new Error(`Forced click option prohibited in E2E suite: ${offenders.join(', ')}`);
  }
}

async function runViewportGeometryAudit(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  // Wait for any transient startup routine toast at bottom-right to auto-dismiss cleanly
  await page.getByText('Orion finished').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.getByText('Daily Project Health Check').waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await page.waitForTimeout(180);

  await captureArtifactScreenshot(page, artifactsDir, `${tag}-${width}x${height}`);

  await assertFullHeightShellChrome(page, `${tag} (${width}x${height})`);
  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '[data-testid="workbench-tab-strip"]',
    '.chat-thread-header',
    '[data-testid="workspace-status-bar"]',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);

  const workbenchTabStrip = page.locator('[data-testid="workbench-tab-strip"]').first();
  if (await workbenchTabStrip.isVisible().catch(() => false)) {
    await assertNoSiblingOverlap(
      workbenchTabStrip.locator('.workbench-tab-strip__trailing button'),
      `WorkbenchTabStrip trailing controls at ${tag}`,
      { minCount: 1 },
    );
    const visibleTabs = await workbenchTabStrip.locator('[role="tab"]').count();
    if (visibleTabs >= 2) {
      await assertNoSiblingOverlap(
        workbenchTabStrip.locator('.workbench-tab'),
        `WorkbenchTabStrip tabs at ${tag}`,
        { minCount: 2 },
      );
    }
  }

  await assertVisibleAndClickableRect(
    page.locator('.chat-surface--thread textarea.kite-composer-textarea').first(),
    `Thread composer textarea at ${tag}`,
  );
  await assertVisibleAndClickableRect(
    page.locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]').first(),
    `Thread composer Model combobox at ${tag}`,
  );

  await assertNoSiblingOverlap(
    page.locator('.chat-thread-header .chat-thread-header__trailing button'),
    `SingleThreadHeader trailing controls at ${tag}`,
    { minCount: 2 },
  );
  await assertNoSiblingOverlap(
    page.locator('[data-testid="workspace-status-bar"] .kite-statusbar__right-cluster button'),
    `Bottom StatusBar right-cluster controls at ${tag}`,
    { minCount: 4 },
  );
  await assertNoSiblingOverlap(
    page.locator('[data-testid="workspace-status-bar"] .kite-statusbar-btn'),
    `Bottom StatusBar buttons at ${tag}`,
    { minCount: 2 },
  );
  await assertNoSiblingOverlap(
    page.locator('.chat-surface--thread .kite-composer-footer button'),
    `Thread composer footer controls at ${tag}`,
    { minCount: 3 },
  );
  await assertNoSiblingOverlap(
    page.locator('.chat-rail__band--settled .chat-thread-row'),
    `Sidebar settled thread rows at ${tag}`,
    { minCount: 2 },
  );
  const projectOptsBtn = page.locator('button[aria-label="Project options for Project Alpha"]');
  if ((await projectOptsBtn.count()) > 0) {
    await assertVisibleAndClickableRect(projectOptsBtn, `Project Alpha options button at ${tag}`);
    await assertNoSiblingOverlap(
      page.locator('[data-workspace-id="ws-alpha"] .workspace-item > *'),
      `Project Alpha header row at ${tag}`,
      { minCount: 2 },
    );
    await assertNoSiblingOverlap(
      page.locator('[data-workspace-id="ws-alpha"] .workspace-item__actions > *'),
      `Project Alpha action buttons at ${tag}`,
      { minCount: 2 },
    );
  }
}

async function assertThreadSplitHeaderGeometry(page, tag) {
  const issues = await page.evaluate(() => {
    const headers = Array.from(document.querySelectorAll('.chat-surface--thread .chat-thread-header'));
    const out = [];
    const isVisible = (el) => {
      if (!el) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    headers.forEach((header, index) => {
      const place = header.querySelector('.chat-thread-header__place');
      const trailing = header.querySelector('.chat-thread-header__trailing');
      const titleWrap = header.querySelector('.chat-thread-header__title-wrap');
      if (place && trailing && isVisible(place) && isVisible(trailing)) {
        const pRect = place.getBoundingClientRect();
        const tRect = trailing.getBoundingClientRect();
        if (pRect.right > tRect.left + 1) {
          out.push(`pane ${index}: place.right (${pRect.right.toFixed(1)}) > trailing.left (${tRect.left.toFixed(1)})`);
        }
      }
      if (titleWrap) {
        const titleRect = titleWrap.getBoundingClientRect();
        if (titleRect.width < 36) {
          out.push(`pane ${index}: title-wrap crushed to width=${titleRect.width.toFixed(1)}px`);
        }
      }
      for (const group of [place, trailing]) {
        if (!group) continue;
        const children = Array.from(group.children).filter(isVisible);
        for (let i = 0; i < children.length; i += 1) {
          const r1 = children[i].getBoundingClientRect();
          for (let j = i + 1; j < children.length; j += 1) {
            const r2 = children[j].getBoundingClientRect();
            const overlapX = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left);
            const overlapY = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
            if (overlapX > 1 && overlapY > 1) {
              out.push(`pane ${index}: sibling overlap inside ${group.className} (${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px)`);
            }
          }
        }
      }
    });
    return out;
  });
  if (issues.length > 0) {
    throw new Error(`Split header geometry violations at ${tag}: ${issues.join('; ')}`);
  }
}

async function assertComposerPermissionCompact(page, tag, expectedCompact) {
  const issues = await page.evaluate((compactExpected) => {
    const triggers = Array.from(document.querySelectorAll('[data-testid="composer-permission-trigger"]'));
    const out = [];
    if (triggers.length === 0) {
      out.push('no [data-testid="composer-permission-trigger"] found');
      return out;
    }
    triggers.forEach((trigger, index) => {
      const tRect = trigger.getBoundingClientRect();
      const label = trigger.querySelector('.kite-composer-permission-label');
      const chevron = trigger.querySelector('.kite-composer-permission-chevron');
      const labelDisplay = label ? window.getComputedStyle(label).display : 'missing';
      const chevronDisplay = chevron ? window.getComputedStyle(chevron).display : 'missing';
      if (compactExpected) {
        if (labelDisplay !== 'none' || chevronDisplay !== 'none') {
          out.push(
            `composer ${index}: expected compact icon-only permission trigger, got label=${labelDisplay}, chevron=${chevronDisplay}`,
          );
        }
        if (tRect.width > 36 || tRect.height < 24) {
          out.push(
            `composer ${index}: expected compact square trigger <=36px wide, got ${tRect.width.toFixed(1)}x${tRect.height.toFixed(1)}px`,
          );
        }
      } else if (labelDisplay === 'none' || tRect.width < 40) {
        out.push(
          `composer ${index}: expected expanded permission trigger on wide container, got label=${labelDisplay}, width=${tRect.width.toFixed(1)}px`,
        );
      }
      const footer = trigger.closest('.kite-composer-footer');
      const main = trigger.closest('.kite-composer-main');
      if (footer && main) {
        const mainRect = main.getBoundingClientRect();
        const fRect = footer.getBoundingClientRect();
        if (fRect.height > 48) out.push(`composer ${index}: footer wrapped/tall (${fRect.height.toFixed(1)}px at main=${mainRect.width.toFixed(1)}px)`);
        const btns = Array.from(footer.querySelectorAll('button')).filter((el) => {
          const cs = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0.5 && r.height > 0.5;
        });
        if (btns.length >= 2) {
          const cy0 = btns[0].getBoundingClientRect().top + btns[0].getBoundingClientRect().height / 2;
          btns.forEach((btn, bIdx) => {
            const br = btn.getBoundingClientRect();
            const cy = br.top + br.height / 2;
            if (Math.abs(cy - cy0) > 4) out.push(`composer ${index}: btn ${bIdx} wrapped off row (dy=${(cy - cy0).toFixed(1)}px, main=${mainRect.width.toFixed(1)}px)`);
            if (br.right > mainRect.right + 1) out.push(`composer ${index}: btn ${bIdx} overflows right edge (${br.right.toFixed(1)} > ${mainRect.right.toFixed(1)})`);
          });
        }
      }
    });
    return out;
  }, expectedCompact);
  if (issues.length > 0) {
    throw new Error(`Permission trigger layout violations at ${tag}: ${issues.join('; ')}`);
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
  const { page, sandbox, artifactsDir, pageErrors } = ctx;

  await assertZeroForcedInteractions();
  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  await page.setViewportSize({ width: 1366, height: 840 });
  await enterActiveThreadComposer(page);
  const sidebarNewThreadBtn = page.locator('aside.sidebar button.sidebar__add[aria-label="New thread"]');
  await assertVisibleAndClickableRect(sidebarNewThreadBtn, 'Sidebar New unfoldered thread button (alpha)');
  await sidebarNewThreadBtn.click();
  await waitForThreadSurfaceSettled(page, { expectDraft: true });
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'UI layout check alpha');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('LAYOUT_ALPHA_OK'),
      ),
    null,
    { timeout: 15_000 },
  );

  await assertVisibleAndClickableRect(sidebarNewThreadBtn, 'Sidebar New unfoldered thread button (beta)');
  await sidebarNewThreadBtn.click();
  await waitForThreadSurfaceSettled(page, { expectDraft: true });
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'UI layout check beta');

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('LAYOUT_BETA_OK'),
      ) &&
      document.querySelectorAll('.chat-thread-row--selected .chat-thread-row__dot--unread').length === 1,
    null,
    { timeout: 15_000 },
  );

  // Explicit click on each settled active thread marks it read so both enter the Settled band cleanly.
  const alphaRowBtn = page
    .locator('.chat-thread-row__select')
    .filter({ has: page.locator('.chat-thread-row__title', { hasText: 'alpha' }) })
    .first();
  await assertVisibleAndClickableRect(alphaRowBtn, 'Alpha thread row explicit click');
  await alphaRowBtn.click();

  const betaRowBtn = page
    .locator('.chat-thread-row__select')
    .filter({ has: page.locator('.chat-thread-row__title', { hasText: 'beta' }) })
    .first();
  await assertVisibleAndClickableRect(betaRowBtn, 'Beta thread row explicit click');
  await betaRowBtn.click();

  await page.waitForFunction(
    () => Boolean(document.querySelector('.chat-rail__band--settled .chat-rail__settled-toggle')),
    null,
    { timeout: 10_000 },
  );

  // Verify Settled band starts collapsed by default before explicitly expanding it.
  const settledToggle = page.locator('.chat-rail__band--settled .chat-rail__settled-toggle').first();
  const initialSettledExpanded = await settledToggle.getAttribute('aria-expanded');
  if (initialSettledExpanded !== 'false') {
    throw new Error(
      `Expected Settled band to start collapsed (aria-expanded="false"), got "${initialSettledExpanded}"`,
    );
  }
  const collapsedSettledRows = await page.locator('.chat-rail__band--settled .chat-thread-row').count();
  if (collapsedSettledRows !== 0) {
    throw new Error(
      `Expected 0 visible rows inside collapsed Settled band, got ${collapsedSettledRows}`,
    );
  }

  await settledToggle.click();
  await page.waitForFunction(
    () => document.querySelectorAll('.chat-rail__band--settled .chat-thread-row').length >= 2,
    null,
    { timeout: 5_000 },
  );

  // Immediately inspect Settled band after expanding, then allow motion settle for full audit.
  await captureArtifactScreenshot(page, artifactsDir, '00-settled-immediate');
  await assertNoSiblingOverlap(
    page.locator('.chat-rail__band--settled .chat-thread-row'),
    'Sidebar settled rows immediately after transition',
    { minCount: 2 },
  );

  // Verify no separate Working shelf exists and newest thread ("beta") sorts above older ("alpha").
  const settledTitles = await page
    .locator('.chat-rail__band--settled .chat-thread-row .chat-thread-row__title')
    .allInnerTexts();
  const betaIdx = settledTitles.findIndex((t) => t.toLowerCase().includes('beta'));
  const alphaIdx = settledTitles.findIndex((t) => t.toLowerCase().includes('alpha'));
  if (betaIdx === -1 || alphaIdx === -1 || betaIdx >= alphaIdx) {
    throw new Error(
      `Expected newest thread ("beta") above older ("alpha") in Settled list, got: ${JSON.stringify(settledTitles)}`,
    );
  }
  const hasWorkingShelf = await page.locator('[aria-label="Working threads"]').count();
  if (hasWorkingShelf > 0) {
    throw new Error('Expected no separate Working threads shelf in ThreadRoster.');
  }

  await page.waitForTimeout(500);
  await closeRightDockIfOpen(page);
  await runViewportGeometryAudit(page, artifactsDir, '01-standard-closed-dock', 1366, 840);

  await openSubagentsRightDockTab(page);
  await runViewportGeometryAudit(page, artifactsDir, '02-standard-open-dock', 1366, 840);

  await closeRightDockIfOpen(page);
  await runViewportGeometryAudit(page, artifactsDir, '03-compact-closed-dock', 960, 680);

  await openSubagentsRightDockTab(page);
  await runViewportGeometryAudit(page, artifactsDir, '04-compact-open-dock', 960, 680);

  // Part 2 — Workspace folder >=7 threads collapse/expand, hover clearance, auto-reveal, and inline running state.
  await closeRightDockIfOpen(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);

  const projectList = page.locator('[aria-label="Project Alpha threads"]');
  await projectList.waitFor({ state: 'visible', timeout: 10_000 });
  const collapsedCount = await projectList.locator('.chat-thread-row').count();
  if (collapsedCount !== 6) {
    throw new Error(`Expected 6 collapsed workspace rows, got ${collapsedCount}`);
  }
  const collapsedTitles = await projectList.locator('.chat-thread-row__title').allInnerTexts();
  if (
    !collapsedTitles[0]?.includes('Workspace Thread 08') ||
    !collapsedTitles[5]?.includes('Workspace Thread 03')
  ) {
    throw new Error(`Expected newest-first 08..03 when collapsed, got ${JSON.stringify(collapsedTitles)}`);
  }

  const moreBtn = projectList.locator('.chat-thread-workspace__more');
  await assertVisibleAndClickableRect(moreBtn, 'Project Alpha +2 more toggle');
  const moreText = (await moreBtn.innerText()).trim();
  if (moreText !== '+2 more' || (await moreBtn.getAttribute('aria-expanded')) !== 'false') {
    throw new Error(`Expected "+2 more" collapsed toggle, got ${JSON.stringify(moreText)}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '05-workspace-collapsed-1366x840');

  // Expand all 8 threads and check hover clearance on long row title.
  await moreBtn.click();
  const expandedCount = await projectList.locator('.chat-thread-row').count();
  if (expandedCount !== 8) {
    throw new Error(`Expected 8 expanded workspace rows, got ${expandedCount}`);
  }
  if (
    (await moreBtn.innerText()).trim() !== 'Show less' ||
    (await moreBtn.getAttribute('aria-expanded')) !== 'true'
  ) {
    throw new Error('Expected toggle to read "Show less" with aria-expanded="true" when expanded.');
  }
  const expandedTitles = await projectList.locator('.chat-thread-row__title').allInnerTexts();
  if (!expandedTitles[0]?.includes('08') || !expandedTitles[7]?.includes('01')) {
    throw new Error(`Expected newest-first 08..01 when expanded, got ${JSON.stringify(expandedTitles)}`);
  }

  const longRow = projectList
    .locator('.chat-thread-row', { hasText: 'Workspace Thread 08' })
    .first();
  await longRow.hover();
  await page.waitForTimeout(120);
  const hoverGeometry = await longRow.evaluate((row) => {
    const title = row.querySelector('.chat-thread-row__title');
    const actions = row.querySelector('.chat-thread-row__actions');
    if (!title || !actions) return null;
    const tRect = title.getBoundingClientRect();
    const aRect = actions.getBoundingClientRect();
    return {
      titleRight: tRect.right,
      actionsLeft: aRect.left,
      actionsOpacity: window.getComputedStyle(actions).opacity,
    };
  });
  if (
    !hoverGeometry ||
    hoverGeometry.actionsOpacity !== '1' ||
    hoverGeometry.titleRight > hoverGeometry.actionsLeft + 1
  ) {
    throw new Error(
      `Expected thread row title to clear hover action pills, got ${JSON.stringify(hoverGeometry)}`,
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '06-workspace-expanded-hover-1366x840');

  // Collapse back to 6, then auto-reveal hidden 8th thread via search + selection.
  await moreBtn.click();
  if ((await projectList.locator('.chat-thread-row').count()) !== 6) {
    throw new Error('Expected workspace list to collapse back to 6 rows after clicking Show less.');
  }
  const searchInput = page.locator('input[aria-label="Search threads"]');
  await assertVisibleAndClickableRect(searchInput, 'Sidebar thread search input');
  await searchInput.fill('Workspace Thread 01');
  const thread01Row = projectList.locator('.chat-thread-row__select', {
    hasText: 'Workspace Thread 01',
  });
  await assertVisibleAndClickableRect(thread01Row, 'Hidden Workspace Thread 01 filtered via search');
  await thread01Row.click();
  const clearSearchBtn = page.locator('button[aria-label="Clear search"]');
  await assertVisibleAndClickableRect(clearSearchBtn, 'Sidebar clear search button');
  await clearSearchBtn.click();
  if ((await projectList.locator('.chat-thread-row').count()) !== 8) {
    throw new Error('Expected selecting hidden thread to keep Project Alpha auto-expanded after clearing search.');
  }

  // Launch a workspace turn and confirm it stays inline inside Project Alpha without a Working shelf.
  const newWsBtn = page.locator('button[aria-label="New thread in Project Alpha"]');
  await assertVisibleAndClickableRect(newWsBtn, 'Project Alpha New thread button');
  await newWsBtn.click();
  await waitForThreadSurfaceSettled(page, { expectDraft: true });
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'Workspace inline stream check');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('WS_STREAM_MID'),
      ),
    null,
    { timeout: 15_000 },
  );
  if ((await page.locator('[aria-label="Working threads"]').count()) > 0) {
    throw new Error('Expected no separate Working threads shelf while workspace thread runs.');
  }
  const wsRunningCount = await projectList
    .locator('[data-testid="agent-status-indicator"][data-status="running"]')
    .count();
  if (wsRunningCount < 1) {
    throw new Error('Expected inline running indicator inside Project Alpha thread list.');
  }
  await captureArtifactScreenshot(page, artifactsDir, '07-workspace-running-inline-1366x840');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('WS_STREAM_DONE'),
      ) && Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]')),
    null,
    { timeout: 15_000 },
  );

  // Verify Project options menu + inline rename in Thread sidebar.
  const alphaOptsBtn = page.locator('button[aria-label="Project options for Project Alpha"]');
  await assertVisibleAndClickableRect(alphaOptsBtn, 'Project Alpha options button');
  await alphaOptsBtn.click();
  const projectMenu = page.locator('.ui-menu[role="menu"]');
  await projectMenu.waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(220);
  const renameMenuItem = projectMenu.locator('[role="menuitem"]', { hasText: 'Rename…' });
  const removeMenuItem = projectMenu.locator('[role="menuitem"]', { hasText: 'Remove from List…' });
  await assertVisibleAndClickableRect(renameMenuItem, 'Project options Rename item');
  await assertVisibleAndClickableRect(removeMenuItem, 'Project options Remove from List item');
  await captureArtifactScreenshot(page, artifactsDir, '07-workspace-project-menu-1366x840');

  await renameMenuItem.click();
  const wsRenameInput = page.getByRole('textbox', { name: 'Project name', exact: true });
  await wsRenameInput.waitFor({ state: 'visible', timeout: 5_000 });
  await wsRenameInput.fill('Project Alpha Renamed');
  await wsRenameInput.press('Enter');
  await page.locator('button[aria-label="Project options for Project Alpha Renamed"]').waitFor({
    state: 'visible',
    timeout: 5_000,
  });

  await page.locator('button[aria-label="Project options for Project Alpha Renamed"]').click();
  await projectMenu.waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(220);
  await projectMenu.locator('[role="menuitem"]', { hasText: 'Rename…' }).click();
  await wsRenameInput.waitFor({ state: 'visible', timeout: 5_000 });
  await wsRenameInput.fill('Project Alpha');
  await wsRenameInput.press('Enter');
  await alphaOptsBtn.waitFor({ state: 'visible', timeout: 5_000 });

  // Part 2b — Unified Model & Thinking Popover (Antigravity Orchestrator Planner/Executor) & removed Build/Plan chrome.
  await assertVisibleAndClickableRect(sidebarNewThreadBtn, 'Sidebar New thread for Orchestrator check');
  await sidebarNewThreadBtn.click();
  await waitForThreadSurfaceSettled(page, { expectDraft: true });
  await page.waitForTimeout(250);
  if (!(await page.locator('section.chat-surface--thread .chat-draft-hero').isVisible().catch(() => false))) {
    const newChatRow = page.locator('.chat-rail__band--settled .chat-thread-row__select', { hasText: 'New Chat' }).first();
    if (await newChatRow.isVisible().catch(() => false)) {
      await newChatRow.click();
      await waitForThreadSurfaceSettled(page, { expectDraft: true });
    }
  }

  if ((await page.locator('.chat-surface--thread button[role="combobox"][aria-label="Work mode and agent"]').count()) !== 0) {
    throw new Error('Expected Work mode (Build/Plan) control to be removed from the composer footer.');
  }

  const modelCombo = page.locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]').first();
  await assertVisibleAndClickableRect(modelCombo, 'Orchestrator check Model picker');
  await modelCombo.click();
  const modelDialog = page.locator('div[role="dialog"][aria-label="Select model and provider"]');
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const agyBtn = modelDialog.locator('button[aria-label="Antigravity"]');
  await assertVisibleAndClickableRect(agyBtn, 'Antigravity provider tab');
  await agyBtn.click();

  const geminiNeonOption = modelDialog.locator('[role="option"]', { hasText: 'Gemini 4 Neon' }).first();
  await geminiNeonOption.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await geminiNeonOption.innerText()).includes('Fast')) {
    throw new Error('Expected Gemini 4 Neon row not to carry a bogus "Fast" badge.');
  }
  await assertVisibleAndClickableRect(geminiNeonOption, 'Gemini 4 Neon model option');
  await geminiNeonOption.click();
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForFunction(
    () => (document.querySelector('.chat-surface--thread button[role="combobox"][aria-label="Model"]')?.textContent || '').includes('Gemini 4 Neon'),
    null,
    { timeout: 5_000 },
  );

  await modelCombo.click();
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const effortSection = modelDialog.locator('[data-testid="model-picker-effort-section"]');
  await effortSection.waitFor({ state: 'visible', timeout: 10_000 });
  const xhighRadio = effortSection.getByRole('radio', { name: 'Very High' });
  await assertVisibleAndClickableRect(xhighRadio, 'Gemini 4 Neon Very High thinking tier');
  await xhighRadio.click();
  await page.waitForTimeout(140);

  // Verify real pointer-drag scrubbing on the rounded thinking rail (Very High -> Low -> Very High).
  const effortRail = effortSection.locator('.kite-thinking-rail');
  const railBox = await assertVisibleAndClickableRect(effortRail, 'Gemini 4 Neon rounded thinking rail');
  const railCenterY = railBox.y + railBox.height / 2;
  await page.mouse.move(railBox.x + railBox.width - 18, railCenterY);
  await page.mouse.down();
  await page.mouse.move(railBox.x + 18, railCenterY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(140);
  const lowChecked = await effortSection
    .locator('[role="radio"][aria-label="Low"]')
    .getAttribute('aria-checked');
  if (lowChecked !== 'true') {
    throw new Error(`Expected dragging thinking rail left to select Low, got aria-checked=${lowChecked}`);
  }
  await page.mouse.move(railBox.x + 18, railCenterY);
  await page.mouse.down();
  await page.mouse.move(railBox.x + railBox.width - 18, railCenterY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(140);

  const hoverRow = modelDialog.locator('[role="option"]', { hasText: 'Gemini 4 Carbon' }).first();
  if (await hoverRow.isVisible().catch(() => false)) {
    await hoverRow.hover();
  }
  await page.waitForTimeout(120);
  const captionCount = await effortSection.locator('.kite-thinking-caption-row').count();
  if (captionCount !== 0) {
    throw new Error(`Expected compact thinking panel with zero caption row, got ${captionCount}`);
  }
  const veryHighChecked = await effortSection
    .locator('[role="radio"][aria-label="Very High"]')
    .getAttribute('aria-checked');
  if (veryHighChecked !== 'true') {
    throw new Error(`Expected dragging thinking rail right to select Very High, got aria-checked=${veryHighChecked}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '07a0-standard-model-thinking-picker-1366x840');

  await page.keyboard.press('Escape');
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });
  const standardComboText = await modelCombo.innerText();
  if (!standardComboText.includes('Gemini 4 Neon') || !standardComboText.includes('Very High')) {
    throw new Error(
      `Expected minimized Model pill to show Gemini 4 Neon + Very High, got: ${standardComboText}`,
    );
  }
  const stdTriggerOverflow = await modelCombo.evaluate((btn) =>
    ['.kite-composer-model-label', '.kite-composer-model-effort-text'].map((sel) => {
      const el = btn.querySelector(sel);
      return el ? { sel, scrollW: el.scrollWidth, clientW: el.clientWidth } : null;
    }),
  );
  for (const metric of stdTriggerOverflow) {
    if (metric && metric.scrollW > metric.clientW + 1) {
      throw new Error(`Standard minimized trigger truncated ${metric.sel}: ${JSON.stringify(metric)}`);
    }
  }
  await captureArtifactScreenshot(page, artifactsDir, '07a1-standard-model-composer-1366x840');

  await modelCombo.click();
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const orchOption = modelDialog.locator('[role="option"]', { hasText: 'Orchestrator (Neon)' }).first();
  await orchOption.waitFor({ state: 'visible', timeout: 10_000 });
  await orchOption.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(60);
  await assertVisibleAndClickableRect(orchOption, 'Orchestrator (Neon) model option');
  await orchOption.click();

  // Selecting an Orchestrator reveals Planner & Executor tabs directly inside the unified Model popover.
  const plannerTab = modelDialog.locator('[data-testid="orchestrator-planner-tab"]');
  const executorTab = modelDialog.locator('[data-testid="orchestrator-executor-tab"]');
  await plannerTab.waitFor({ state: 'visible', timeout: 10_000 });
  await executorTab.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await page.locator('.chat-surface--thread button[role="combobox"][aria-label="Reasoning effort"]').count()) !== 0) {
    throw new Error('Expected no separate Reasoning effort pill in the composer footer.');
  }
  if ((await page.locator('[data-testid="orchestrator-planner-control"]').count()) !== 0) {
    throw new Error('Expected no separate Planner pill in the composer footer.');
  }

  const plannerListbox = modelDialog.locator('[role="listbox"][aria-label="Planner models"]');
  const opusChoice = plannerListbox.locator('[role="option"]', { hasText: 'Claude Opus 5.5' }).first();
  await assertVisibleAndClickableRect(opusChoice, 'Planner Claude Opus 5.5 option');
  await opusChoice.click();
  await page.waitForTimeout(120);
  const dlgBox = await modelDialog.boundingBox();
  if (!dlgBox || dlgBox.y < 44) {
    throw new Error(`Orchestrator unified popover overlapped TitleBar (y=${dlgBox?.y ?? 'null'}).`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '07a-orchestrator-unified-picker-1366x840');

  const plannerTabText = await plannerTab.innerText();
  if (!plannerTabText.includes('Opus 5.5') || !plannerTabText.includes('High')) {
    throw new Error(`Expected Planner tab to reflect Opus 5.5 · High, got: ${plannerTabText}`);
  }

  await page.keyboard.press('Escape');
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  const modelComboText = await modelCombo.innerText();
  if (!modelComboText.includes('Orchestrator (Neon)') || !modelComboText.includes('Opus 5.5')) {
    throw new Error(`Expected unified Model pill to reflect Orchestrator (Neon) + Opus 5.5 summary, got: ${modelComboText}`);
  }
  const orchTriggerOverflow = await modelCombo.evaluate((btn) =>
    ['.kite-composer-model-label', '.kite-composer-model-effort-text'].map((sel) => {
      const el = btn.querySelector(sel);
      return el ? { sel, scrollW: el.scrollWidth, clientW: el.clientWidth } : null;
    }),
  );
  for (const metric of orchTriggerOverflow) {
    if (metric && metric.scrollW > metric.clientW + 1) {
      throw new Error(`Orchestrator minimized trigger truncated ${metric.sel}: ${JSON.stringify(metric)}`);
    }
  }

  await runViewportGeometryAudit(page, artifactsDir, '07b-orchestrator-composer', 1366, 840);
  await assertComposerPermissionCompact(page, '07b-orchestrator-composer-1366x840', false);
  await runViewportGeometryAudit(page, artifactsDir, '07c-orchestrator-composer', 960, 680);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);

  await submitThreadPrompt(page, 'Orchestrator settings wire check');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('ORCH_WIRE_VERIFIED'),
      ),
    null,
    { timeout: 15_000 },
  );

  const driverCalls = await readDriverCallLog(sandbox);
  const agyTurnCall = driverCalls.find(
    (entry) =>
      entry.driver === 'agy' &&
      entry.kind === 'stream-json-turn' &&
      String(entry.prompt || '').includes('Orchestrator settings wire check'),
  );
  if (!agyTurnCall) {
    throw new Error(`Expected agy stream-json-turn in driver call log, got: ${JSON.stringify(driverCalls)}`);
  }
  if (Array.isArray(agyTurnCall.args) && agyTurnCall.args.includes('--effort')) {
    throw new Error(`Expected no --effort flag on agy orchestrator turn: ${JSON.stringify(agyTurnCall.args)}`);
  }
  const settingsObj = JSON.parse(agyTurnCall.settings || '{}');
  if (
    settingsObj?.orchestrator?.planner !== 'Claude Opus 5.5 (High)' ||
    settingsObj?.orchestrator?.executor !== 'Gemini 4 Hydrogen (XHigh)'
  ) {
    throw new Error(`Unexpected --settings payload on agy orchestrator turn: ${JSON.stringify(settingsObj)}`);
  }

  // Verify Thread Split View: Split Right -> inline picker -> sidebar focus-swap preservation -> RightDock clearance -> 960x680 responsive split -> Split Down 3-pane & close back to 1 pane.
  await closeRightDockIfOpen(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(120);

  const splitRightBtn = page.locator('[data-testid="thread-split-right-btn"]').first();
  await assertVisibleAndClickableRect(splitRightBtn, 'Thread header Split Right button');
  await splitRightBtn.click();

  const splitPicker = page.locator('[data-testid="thread-split-picker"]');
  await splitPicker.waitFor({ state: 'visible', timeout: 10_000 });
  const splitDivider = page.locator('[data-testid="thread-split-divider"]').first();
  await splitDivider.waitFor({ state: 'visible', timeout: 10_000 });

  const pickerRow = splitPicker
    .locator('.thread-split-picker__row', { hasText: 'Workspace Thread 07' })
    .first();
  await assertVisibleAndClickableRect(pickerRow, 'Split picker Workspace Thread 07 row');
  await pickerRow.click();

  await page.waitForFunction(
    () => {
      const grid = document.querySelector('.thread-grid');
      return (
        grid?.getAttribute('data-thread-count') === '2' &&
        grid?.getAttribute('data-pane-count') === '2' &&
        document.querySelectorAll('section.chat-surface--thread').length === 2
      );
    },
    null,
    { timeout: 10_000 },
  );

  // Clicking another sidebar thread swaps ONLY the focused pane without collapsing the 2-pane split.
  const sidebarThread06Btn = page
    .locator('[aria-label="Project Alpha threads"] .chat-thread-row__select', {
      hasText: 'Workspace Thread 06',
    })
    .first();
  await assertVisibleAndClickableRect(sidebarThread06Btn, 'Sidebar Workspace Thread 06 row');
  await sidebarThread06Btn.click();
  await page.waitForTimeout(160);
  const paneCountAfterSelect = await page.locator('.thread-grid').getAttribute('data-thread-count');
  if (paneCountAfterSelect !== '2') {
    throw new Error(
      `Expected 2-pane thread split to stay open on sidebar click, got data-thread-count=${paneCountAfterSelect}`,
    );
  }

  await assertNoHorizontalOverflow(page, 'thread-split-1366x840', [
    '[data-testid="workbench-tab-strip"]',
    '.chat-thread-header',
    '[data-testid="workspace-status-bar"]',
    '.thread-split-tree',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);
  await assertThreadSplitHeaderGeometry(page, 'thread-split-1366x840');
  await assertComposerPermissionCompact(page, 'thread-split-1366x840', true);
  await captureArtifactScreenshot(page, artifactsDir, '07d-thread-split-1366x840');

  await openSubagentsRightDockTab(page);
  await page.waitForTimeout(160);
  await assertFullHeightShellChrome(page, 'thread-split-rightdock-1366x840');
  await assertNoHorizontalOverflow(page, 'thread-split-rightdock-1366x840', [
    '[data-testid="workbench-tab-strip"]',
    '.chat-thread-header',
    '[data-testid="workspace-status-bar"]',
    '.thread-split-tree',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);
  await assertThreadSplitHeaderGeometry(page, 'thread-split-rightdock-1366x840');
  await assertComposerPermissionCompact(page, 'thread-split-rightdock-1366x840', true);
  await captureArtifactScreenshot(page, artifactsDir, '07e-thread-split-rightdock-1366x840');
  await closeRightDockIfOpen(page);

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertFullHeightShellChrome(page, 'thread-split-960x680');
  await assertNoHorizontalOverflow(page, 'thread-split-960x680', [
    '[data-testid="workbench-tab-strip"]',
    '.chat-thread-header',
    '[data-testid="workspace-status-bar"]',
    '.thread-split-tree',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);
  await assertThreadSplitHeaderGeometry(page, 'thread-split-960x680');
  await assertComposerPermissionCompact(page, 'thread-split-960x680', true);
  await captureArtifactScreenshot(page, artifactsDir, '07f-thread-split-960x680');

  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);

  // Open Split Down menu from first pane -> 3 panes -> dismiss picker -> close split back to 1 pane.
  const splitMenuBtn = page.locator('[data-testid="thread-split-menu-btn"]').first();
  await assertVisibleAndClickableRect(splitMenuBtn, 'Thread header Split layout menu button');
  await splitMenuBtn.click();
  const splitDownMenuItem = page.locator('[role="menuitem"]', { hasText: 'Split Down' }).first();
  await splitDownMenuItem.waitFor({ state: 'visible', timeout: 5_000 });
  await assertVisibleAndClickableRect(splitDownMenuItem, 'Split Down menu item');
  await splitDownMenuItem.click();

  await page.waitForFunction(
    () => document.querySelector('.thread-grid')?.getAttribute('data-pane-count') === '3',
    null,
    { timeout: 10_000 },
  );
  const pickerCloseBtn = page.locator('[data-testid="thread-split-picker-close"]').first();
  await assertVisibleAndClickableRect(pickerCloseBtn, 'Split picker close button');
  await pickerCloseBtn.click();
  await page.waitForFunction(
    () => document.querySelector('.thread-grid')?.getAttribute('data-pane-count') === '2',
    null,
    { timeout: 10_000 },
  );

  const paneCloseBtn = page.locator('[data-testid="thread-pane-close-btn"]').first();
  await assertVisibleAndClickableRect(paneCloseBtn, 'Thread split Close Pane button');
  await paneCloseBtn.click();
  await page.waitForFunction(
    () => {
      const grid = document.querySelector('.thread-grid');
      return (
        grid?.getAttribute('data-pane-count') === '1' &&
        grid?.getAttribute('data-thread-count') === '1'
      );
    },
    null,
    { timeout: 10_000 },
  );

  await verifyWorkbenchAndCodeLayoutChecks(page, artifactsDir);

  if (pageErrors.length > 0) {
    throw new Error(`Unexpected uncaught page errors during UI-LAYOUT-01: ${pageErrors.join(' | ')}`);
  }
}
