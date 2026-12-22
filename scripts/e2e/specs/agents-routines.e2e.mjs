import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import { switchWorkModeViaCommandPalette } from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'AGENTS-ROUTINES-01',
  title: 'Verify unified Thread + Agents team band, Agent control panel, Routines surface, and 2-mode TitleBar compact/standard layout',
};

const ORION_ID = 'c3333333-3333-4333-8333-333333333333';

const SCENARIO = {
  rules: [
    {
      driver: 'agy',
      promptIncludes: 'Switcher live running check',
      steps: [
        { delayMs: 250, textDelta: 'SWEEP_MID ' },
        { delayMs: 4200, textDelta: 'SWEEP_DONE' },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'Switcher live running check',
      steps: [
        { delayMs: 250, textDelta: 'SWEEP_MID ' },
        { delayMs: 4200, textDelta: 'SWEEP_DONE' },
      ],
    },
  ],
};

function buildSeededSwitcherState(workspaceDir) {
  const nowMs = Date.now();
  return {
    workspaces: [
      {
        id: 'ws-alpha',
        displayName: 'Project Alpha',
        createdAtUnixMs: nowMs - 3_600_000,
        lastOpenedAtUnixMs: nowMs - 60_000,
        pinned: false,
        available: true,
      },
    ],
    paths: {
      'ws-alpha': workspaceDir,
    },
    agents: [
      {
        id: 'a1111111-1111-4111-8111-111111111111',
        name: 'Argos',
        engine: 'antigravity',
        purpose: 'Primary system coordinator, voice & thread assistant, and multi-agent orchestrator',
        brief: 'Act as Kite primary system agent and builder coordinator.',
        avatar: null,
        createdAtUnixMs: nowMs - 86_400_000,
        pinned: true,
        order: 0,
        memoryBudget: 2800,
        reflectionMode: 'auto',
        allowAgentScheduling: true,
        allowAgentMessaging: true,
        defaultMode: 'fullAccess',
        defaultPlan: null,
        defaultModel: null,
        defaultProviderOptions: [],
        placeDisplayNames: ['Project Alpha'],
        disabledPluginIds: [],
        proactivePosture: 'proactive',
        defaultNodeId: null,
      },
      {
        id: ORION_ID,
        name: 'Orion',
        engine: 'antigravity',
        purpose: 'System design and architecture specialist',
        brief: 'Own architecture, structural refactoring, and verification.',
        avatar: null,
        createdAtUnixMs: nowMs - 86_400_000,
        pinned: true,
        order: 1,
        memoryBudget: 2800,
        reflectionMode: 'auto',
        allowAgentScheduling: true,
        allowAgentMessaging: true,
        defaultMode: 'fullAccess',
        defaultPlan: null,
        defaultModel: null,
        defaultProviderOptions: [],
        placeDisplayNames: ['Project Alpha'],
        disabledPluginIds: [],
        proactivePosture: 'proactive',
        defaultNodeId: null,
      },
    ],
    routines: [
      {
        id: 'c1111111-1111-4111-8111-111111111111',
        agentId: 'a1111111-1111-4111-8111-111111111111',
        name: 'Daily Project Health Check',
        prompt: 'Inspect codebase health and verify repository status.',
        cadence: { kind: 'interval', seconds: 86400 },
        routineMode: 'look_around',
        outputActions: ['notify_desktop'],
        enabled: false,
        author: { kind: 'user' },
        workspaceId: 'ws-alpha',
        createdAtUnixMs: nowMs - 86_400_000,
        nextRunAtUnixMs: nowMs + 86_400_000,
        lastRunAtUnixMs: null,
        lastRunThreadId: null,
        lastError: null,
      },
    ],
    lastProvider: 'antigravity',
    revision: 1,
    threads: [
      {
        schemaVersion: 1,
        revision: 'rev-e2e-old',
        id: 'e2e-orion-old',
        profileId: ORION_ID,
        routineId: null,
        title: 'Memory Schema Review',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: false,
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: nowMs - 3 * 3_600_000,
        updatedAtUnixMs: nowMs - 3 * 3_600_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        items: [
          {
            id: 'e2e-old-u',
            kind: 'user',
            text: 'Review memory schema invariants',
            createdAtUnixMs: nowMs - 3 * 3_600_000,
          },
          {
            id: 'e2e-old-a',
            kind: 'assistant',
            text: 'Memory schema invariants verified.',
            createdAtUnixMs: nowMs - 3 * 3_600_000 + 5_000,
          },
        ],
      },
      {
        schemaVersion: 1,
        revision: 'rev-e2e-routine',
        id: 'e2e-orion-routine',
        profileId: ORION_ID,
        routineId: 'e2e-routine-daily',
        title: 'Routine: Daily Health Check',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: false,
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: nowMs - 25 * 60_000,
        updatedAtUnixMs: nowMs - 25 * 60_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        items: [
          {
            id: 'e2e-rt-u',
            kind: 'user',
            text: 'Run daily repository health check',
            createdAtUnixMs: nowMs - 25 * 60_000,
          },
          {
            id: 'e2e-rt-a',
            kind: 'assistant',
            text: 'All checks passed.',
            createdAtUnixMs: nowMs - 25 * 60_000 + 5_000,
          },
        ],
      },
      {
        schemaVersion: 1,
        revision: 'rev-e2e-unread',
        id: 'e2e-orion-unread',
        profileId: ORION_ID,
        routineId: null,
        title: 'Security Audit Findings',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: true,
        isSettled: false,
        hasContent: true,
        createdAtUnixMs: nowMs - 15 * 60_000,
        updatedAtUnixMs: nowMs - 15 * 60_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        items: [
          {
            id: 'e2e-unr-u',
            kind: 'user',
            text: 'Audit permission guards',
            createdAtUnixMs: nowMs - 15 * 60_000,
          },
          {
            id: 'e2e-unr-a',
            kind: 'assistant',
            text: 'Found zero guard regressions.',
            createdAtUnixMs: nowMs - 15 * 60_000 + 5_000,
          },
        ],
      },
      {
        schemaVersion: 1,
        revision: 'rev-e2e-cache',
        id: 'e2e-orion-cache',
        profileId: ORION_ID,
        routineId: null,
        title: 'Cache Invalidation Notes',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: false,
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: nowMs - 45 * 60_000,
        updatedAtUnixMs: nowMs - 45 * 60_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        items: [
          {
            id: 'e2e-cache-u',
            kind: 'user',
            text: 'Review cache invalidation rules',
            createdAtUnixMs: nowMs - 45 * 60_000,
          },
          {
            id: 'e2e-cache-a',
            kind: 'assistant',
            text: 'Cache invalidation rules documented.',
            createdAtUnixMs: nowMs - 45 * 60_000 + 5_000,
          },
        ],
      },
      {
        schemaVersion: 1,
        revision: 'rev-e2e-telemetry',
        id: 'e2e-orion-telemetry',
        profileId: ORION_ID,
        routineId: null,
        title: 'Telemetry Budget Audit',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: false,
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: nowMs - 90 * 60_000,
        updatedAtUnixMs: nowMs - 90 * 60_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        items: [
          {
            id: 'e2e-tel-u',
            kind: 'user',
            text: 'Audit telemetry token budget',
            createdAtUnixMs: nowMs - 90 * 60_000,
          },
          {
            id: 'e2e-tel-a',
            kind: 'assistant',
            text: 'Telemetry token budget within limits.',
            createdAtUnixMs: nowMs - 90 * 60_000 + 5_000,
          },
        ],
      },
    ],
  };
}

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
    const seededState = JSON.stringify(buildSeededSwitcherState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
    }
  },
};

async function auditAgentViewport(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(180);

  await assertFullHeightShellChrome(page, `${tag} (${width}x${height})`);
  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '[data-testid="sidebar"]',
    '[data-testid="sidebar-agents-band"]',
    'section.agent-pane',
    'section.agent-editor',
    'section.agents-hub',
    'section.empty-roster-surface',
    'section.routine-pane',
  ]);

  const centerHeaderVisible = await page
    .locator('[data-testid="center-shell-header"]')
    .isVisible()
    .catch(() => false);
  if (centerHeaderVisible) {
    await assertNoSiblingOverlap(
      page.locator('[data-testid="center-shell-header"] .center-shell-header__trailing button'),
      `CenterShellHeader trailing controls at ${tag}`,
      { minCount: 1 },
    );
  }

  await captureArtifactScreenshot(page, artifactsDir, tag);
}

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  // Instrument Tauri v2 IPC (window.fetch ipc.localhost + window.ipc.postMessage) to verify
  // strict zero-preload of list_agent_chat_summaries prior to clicking "Show more".
  await page.evaluate((orionId) => {
    if (window.__kiteE2eSummarySpyInstalled) return;
    window.__kiteE2eSummaryCalls = [];
    const recordSummaryCall = (cmd, payload) => {
      if (cmd !== 'list_agent_chat_summaries') return;
      const req = payload?.request ?? payload ?? {};
      const targetAgentId = req?.agentId ?? null;
      if (targetAgentId === orionId) {
        window.__kiteE2eSummaryCalls.push({
          cmd,
          agentId: targetAgentId,
          offset: req?.offset ?? null,
          limit: req?.limit ?? null,
        });
      }
    };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      try {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof Request
              ? input.url
              : String(input || '');
        const parsed = new URL(rawUrl, window.location.href);
        if (parsed.hostname === 'ipc.localhost' || parsed.protocol === 'ipc:') {
          const cmd = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
          if (cmd === 'list_agent_chat_summaries') {
            let bodyObj = {};
            try {
              if (typeof init?.body === 'string') bodyObj = JSON.parse(init.body);
            } catch {}
            recordSummaryCall(cmd, bodyObj);
          }
        }
      } catch {}
      return origFetch(input, init);
    };
    try {
      const ipcObj = window.ipc;
      if (ipcObj && typeof ipcObj.postMessage === 'function') {
        const origPost = ipcObj.postMessage.bind(ipcObj);
        ipcObj.postMessage = (raw) => {
          try {
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed?.cmd === 'list_agent_chat_summaries') {
              recordSummaryCall(parsed.cmd, parsed.payload || {});
            }
          } catch {}
          return origPost(raw);
        };
      }
    } catch {}
    window.__kiteE2eSummarySpyInstalled = true;
  }, ORION_ID);

  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Confirm full-height 3-column shell chrome (legacy Code|Thread toggle retired) and ensure Thread mode.
  await assertFullHeightShellChrome(page, 'AGENTS-ROUTINES-01 initial shell');
  await switchWorkModeViaCommandPalette(page, 'chat');

  // 2. Wait for Sidebar and fixed Agents team band, verify fixed ordering + removed inline Pin button + collapsed agent conversations toggle.
  const sidebar = page.locator('[data-testid="sidebar"]');
  await sidebar.waitFor({ state: 'visible', timeout: 15_000 });
  const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
  await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

  const inlinePinBtnCount = await agentsBand
    .locator(
      '.sidebar-agent-row__actions button[aria-label*="Pin"], .sidebar-agent-row__actions button[aria-label*="Unpin"], .sidebar-agent-row__actions button[aria-label*="Fijar"], .sidebar-agent-row__actions button[aria-label*="Desfijar"]',
    )
    .count();
  if (inlinePinBtnCount !== 0) {
    throw new Error(`Expected inline Pin/Unpin row button to be removed from SidebarAgentsBand, found ${inlinePinBtnCount}`);
  }

  const initialAgentNames = await agentsBand.locator('.sidebar-agent-row__name').allTextContents();
  const orionExpandBtn = agentsBand.getByRole('button', {
    name: /Expand conversations for Orion|Expandir conversaciones de Orion/i,
  });
  await orionExpandBtn.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await orionExpandBtn.getAttribute('aria-expanded')) !== 'false') {
    throw new Error('Expected Orion conversations toggle to start collapsed');
  }
  const orionBadgeCount = (await orionExpandBtn.locator('.sidebar-agent-row__children-count').textContent())?.trim();
  if (orionBadgeCount !== '5') {
    throw new Error(`Expected Orion conversations toggle badge to show 5, got ${JSON.stringify(orionBadgeCount)}`);
  }
  await assertVisibleAndClickableRect(orionExpandBtn, 'Orion sidebar conversations toggle');
  await orionExpandBtn.click();

  const orionChildrenGroup = agentsBand.getByRole('group', {
    name: /Active conversations for Orion|Conversaciones activas de Orion/i,
  });
  await orionChildrenGroup.waitFor({ state: 'visible', timeout: 5_000 });
  // S4: Top 3 conversations render immediately (including settled idle ones) with zero bulk preload.
  await orionChildrenGroup.getByText('Security Audit Findings').waitFor({ state: 'visible', timeout: 5_000 });
  await orionChildrenGroup.getByText('Routine: Daily Health Check').waitFor({ state: 'visible', timeout: 5_000 });
  await orionChildrenGroup.getByText('Cache Invalidation Notes').waitFor({ state: 'visible', timeout: 5_000 });
  if ((await orionChildrenGroup.getByText('Telemetry Budget Audit').count()) !== 0) {
    throw new Error('Did not expect 4th conversation Telemetry Budget Audit before clicking Show more');
  }
  if ((await orionChildrenGroup.getByText('Memory Schema Review').count()) !== 0) {
    throw new Error('Did not expect 5th conversation Memory Schema Review before clicking Show more');
  }

  // Verify zero unread-dot inflation on settled idle conversations.
  const idleRowCheck = await page.evaluate(() => {
    const group = document.querySelector('[data-testid="sidebar-agents-band"] .sidebar-agent-children');
    if (!group) return { ok: false, reason: 'missing-group' };
    const rows = Array.from(group.querySelectorAll('.sidebar-agent-child-row'));
    const cacheRow = rows.find((r) => (r.textContent || '').includes('Cache Invalidation Notes'));
    const hasIdleClass = Boolean(cacheRow?.classList.contains('sidebar-agent-child-row--idle'));
    const hasUnreadDot = Boolean(cacheRow?.querySelector('.sidebar-agent-child-row__dot--unread'));
    return {
      ok: rows.length === 3 && hasIdleClass && !hasUnreadDot,
      rowCount: rows.length,
      hasIdleClass,
      hasUnreadDot,
      preloadCount: (window.__kiteE2eSummaryCalls || []).length,
    };
  });
  if (!idleRowCheck.ok || idleRowCheck.preloadCount !== 0) {
    throw new Error(`S4 top-3 / zero-preload check failed: ${JSON.stringify(idleRowCheck)}`);
  }

  const showMoreBtn = orionChildrenGroup.getByRole('button', {
    name: /^(Show more \(2\)|Mostrar más \(2\))$/,
  });
  await showMoreBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(showMoreBtn, 'Orion Show more (2) button');
  await showMoreBtn.click();

  // Verify list_agent_chat_summaries was invoked strictly on demand and all 5 conversations appear.
  await page.waitForFunction(
    () => (window.__kiteE2eSummaryCalls || []).length >= 1,
    null,
    { timeout: 10_000 },
  );
  await orionChildrenGroup.getByText('Telemetry Budget Audit').waitFor({ state: 'visible', timeout: 5_000 });
  await orionChildrenGroup.getByText('Memory Schema Review').waitFor({ state: 'visible', timeout: 5_000 });
  const showLessBtn = orionChildrenGroup.getByRole('button', { name: /^(Show less|Mostrar menos)$/ });
  await showLessBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(showLessBtn, 'Orion Show less button');

  await assertNoHorizontalOverflow(page, 'Sidebar Orion expanded lazy conversations (1366x840)', [
    '[data-testid="sidebar-agents-band"]',
    '.sidebar-agent-children',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01a-sidebar-orion-lazy-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Sidebar Orion expanded lazy conversations (960x680)', [
    '[data-testid="sidebar-agents-band"]',
    '.sidebar-agent-children',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01b-sidebar-orion-lazy-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  // Collapse extra rows via Show less -> back to top 3.
  await showLessBtn.scrollIntoViewIfNeeded();
  await showLessBtn.click();
  await orionChildrenGroup.getByText('Memory Schema Review').waitFor({ state: 'hidden', timeout: 5_000 });
  await showMoreBtn.waitFor({ state: 'visible', timeout: 5_000 });

  // Re-expand on demand and click a lazily loaded conversation to verify it opens in the switcher.
  await showMoreBtn.scrollIntoViewIfNeeded();
  await showMoreBtn.click();
  const telemetryRow = orionChildrenGroup.getByRole('button', { name: /^Telemetry Budget Audit,/i });
  await telemetryRow.waitFor({ state: 'visible', timeout: 5_000 });
  await telemetryRow.scrollIntoViewIfNeeded();
  await telemetryRow.click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="agent-chat-switcher-trigger"]');
      return Boolean(el && (el.textContent || '').includes('Telemetry Budget Audit'));
    },
    null,
    { timeout: 10_000 },
  );

  const orionCollapseBtn = agentsBand.getByRole('button', {
    name: /Collapse conversations for Orion|Contraer conversaciones de Orion/i,
  });
  await orionCollapseBtn.scrollIntoViewIfNeeded();
  await orionCollapseBtn.click();
  await orionChildrenGroup.waitFor({ state: 'hidden', timeout: 5_000 });

  const orionAgentRow = agentsBand.locator('.sidebar-agent-row__select').filter({ hasText: 'Orion' }).first();
  const targetAgentRow = (await orionAgentRow.isVisible().catch(() => false))
    ? orionAgentRow
    : agentsBand.locator('.sidebar-agent-row__select').first();
  if (await targetAgentRow.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(targetAgentRow, 'Orion agent row in unified Thread sidebar');
    await targetAgentRow.click();
  } else {
    const newAgentBtn = agentsBand.locator('button[aria-label="New agent"]');
    await assertVisibleAndClickableRect(newAgentBtn, 'New agent button in unified Thread sidebar');
    await newAgentBtn.click();
  }

  await page.waitForFunction(
    () => {
      const isVisible = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      return (
        isVisible('section.agent-pane header.agent-pane__header') ||
        isVisible('section.agent-pane .agent-chat-shell') ||
        isVisible('section.agent-editor') ||
        isVisible('section.empty-roster-surface')
      );
    },
    null,
    { timeout: 15_000 },
  );

  await auditAgentViewport(page, artifactsDir, '01-unified-agent-1366x840', 1366, 840);

  // Verify Option A single header + switcher (no horizontal conversation tab rail, Inbox closed by default).
  const legacyRailCount = await page.locator('aside._rail_33zx5_27').count();
  if (legacyRailCount !== 0) {
    throw new Error(`Expected legacy horizontal agent chat rail to be removed, found ${legacyRailCount}`);
  }
  const initialPanelCount = await page.locator('[data-testid="agent-control-panel"]').count();
  if (initialPanelCount !== 0) {
    throw new Error(`Expected Agent Inbox panel closed by default, found ${initialPanelCount}`);
  }
  const switcherTrigger = page.locator('[data-testid="agent-chat-switcher-trigger"]');
  if (await switcherTrigger.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(switcherTrigger, 'Option A Chat Switcher trigger');

    // Start a real live turn via New chat + composer submit so Option A switcher verifies
    // authentic Rust summary_of() routineId separation, AgentStatusIndicator running state,
    // unselected green unread dot, and non-"now" relative timestamps inside WebView2.
    const newAgentChatBtn = page.locator('[data-testid="agent-new-chat-btn"]');
    await assertVisibleAndClickableRect(newAgentChatBtn, 'Agent header New chat button');
    await newAgentChatBtn.click();

    const agentTextarea = page.locator('section.agent-pane textarea.kite-composer-textarea').first();
    await assertVisibleAndClickableRect(agentTextarea, 'Agent composer textarea');
    await agentTextarea.click();
    await agentTextarea.fill('Switcher live running check');

    const agentSendBtn = page.locator('section.agent-pane button.kite-composer-action-btn--send').first();
    await assertVisibleAndClickableRect(agentSendBtn, 'Agent composer Send button');
    await agentSendBtn.click();

    const liveRunningTriggerDot = switcherTrigger.locator(
      '[data-testid="agent-status-indicator"][data-status="running"]',
    );
    await liveRunningTriggerDot.waitFor({ state: 'visible', timeout: 10_000 });

    const liveAgentNames = await agentsBand.locator('.sidebar-agent-row__name').allTextContents();
    if (JSON.stringify(liveAgentNames) !== JSON.stringify(initialAgentNames)) {
      throw new Error(
        `Expected SidebarAgentsBand agent order to stay fixed while running. Before=${JSON.stringify(initialAgentNames)}, After=${JSON.stringify(liveAgentNames)}`,
      );
    }

    await switcherTrigger.click();
    const switcherPopover = page.locator('[data-testid="agent-chat-switcher-popover"]');
    await switcherPopover.waitFor({ state: 'visible', timeout: 5_000 });
    await switcherPopover
      .getByText('Memory Schema Review')
      .waitFor({ state: 'visible', timeout: 5_000 });

    const routinesToggle = switcherPopover.getByTestId('agent-chat-switcher-routines-toggle');
    await assertVisibleAndClickableRect(routinesToggle, 'Routine runs toggle inside Switcher');
    await routinesToggle.click();
    await switcherPopover
      .getByText('Routine: Daily Health Check')
      .waitFor({ state: 'visible', timeout: 5_000 });
    await page.waitForTimeout(140);

    const switcherChecks = await page.evaluate((unreadId) => {
      const pop = document.querySelector('[data-testid="agent-chat-switcher-popover"]');
      if (!pop) return { ok: false, reason: 'missing-popover' };
      const runningInd = pop.querySelector('[data-testid="agent-status-indicator"][data-status="running"]');
      const unreadDot = pop.querySelector(`[data-testid="agent-tab-unread-dot-${unreadId}"]`);
      const text = pop.textContent || '';
      const slots = Array.from(pop.querySelectorAll('.agent-chat-switcher__status-slot, .agent-chat-switcher__dot-spacer'));
      const misalignedSlot = slots.some((el) => el.getBoundingClientRect().width < 11);
      const hasRoutineAge = /2[5-8]m ago/.test(text);
      return {
        ok: Boolean(runningInd && unreadDot && text.includes('3h ago') && hasRoutineAge && !misalignedSlot),
        hasRunningInd: Boolean(runningInd),
        hasUnreadDot: Boolean(unreadDot),
        has3h: text.includes('3h ago'),
        has25m: hasRoutineAge,
        misalignedSlot,
      };
    }, 'e2e-orion-unread');
    if (!switcherChecks.ok) {
      throw new Error(`Populated Switcher visual checks failed: ${JSON.stringify(switcherChecks)}`);
    }

    await assertNoHorizontalOverflow(page, 'Option A Chat Switcher Popover (1366x840)', [
      '[data-testid="agent-chat-switcher-popover"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01-unified-agent-switcher-popover-1366x840');
    await page.keyboard.press('Escape');
    await switcherPopover.waitFor({ state: 'hidden', timeout: 5_000 });

    await page.waitForFunction(
      () => {
        const pane = document.querySelector('section.agent-pane');
        const txt = pane?.textContent || '';
        return txt.includes('SWEEP_DONE');
      },
      null,
      { timeout: 15_000 },
    );

    // Pin an unread conversation in the collapsible Orion tree, read it, and verify it stays pinned.
    const expandAgainBtn = agentsBand.getByRole('button', { name: 'Expand conversations for Orion' });
    await expandAgainBtn.click();
    const orionGroup = agentsBand.getByRole('group', { name: 'Active conversations for Orion' });
    const unreadChildRow = orionGroup.getByRole('button', { name: /^Security Audit Findings,/i });
    await unreadChildRow.waitFor({ state: 'visible', timeout: 5_000 });

    const pinAuditBtn = orionGroup.getByRole('button', { name: 'Pin Security Audit Findings' });
    await unreadChildRow.hover();
    await assertVisibleAndClickableRect(pinAuditBtn, 'Orion sidebar Pin Security Audit Findings button');
    await pinAuditBtn.click();
    const unpinAuditBtn = orionGroup.getByRole('button', { name: 'Unpin Security Audit Findings' });
    await unpinAuditBtn.waitFor({ state: 'visible', timeout: 5_000 });

    await unreadChildRow.click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="agent-chat-switcher-trigger"]');
        return Boolean(el && (el.textContent || '').includes('Security Audit Findings'));
      },
      null,
      { timeout: 10_000 },
    );

    // Wait for mark_chat_thread_read + rail activity refresh: pinned conversation stays in top 3 with "Pinned" status.
    const pinnedAuditRow = orionGroup.getByRole('button', {
      name: /Security Audit Findings, (Pinned|Fijada)/i,
    });
    await pinnedAuditRow.waitFor({ state: 'visible', timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'Sidebar Orion pinned conversation after read (1366x840)', [
      '[data-testid="sidebar-agents-band"]',
      '.sidebar-agent-children',
    ]);

    // Also pin an older settled conversation from AgentChatSwitcher and verify Pin promotes it into Orion's top 3.
    await switcherTrigger.click();
    const pinPopover = page.locator('[data-testid="agent-chat-switcher-popover"]');
    await pinPopover.waitFor({ state: 'visible', timeout: 5_000 });
    const memoryRowText = pinPopover.getByText('Memory Schema Review');
    await memoryRowText.hover();
    const pinMemoryBtn = pinPopover.getByRole('button', {
      name: /Pin Memory Schema Review|Fijar Memory Schema Review/i,
    });
    await assertVisibleAndClickableRect(pinMemoryBtn, 'Switcher Pin Memory Schema Review button');
    await pinMemoryBtn.click();
    await pinPopover
      .getByRole('button', { name: /Unpin Memory Schema Review|Desfijar Memory Schema Review/i })
      .waitFor({ state: 'visible', timeout: 5_000 });
    await captureArtifactScreenshot(page, artifactsDir, '01-unified-agent-pinned-conversations-1366x840');
    await page.keyboard.press('Escape');
    await pinPopover.waitFor({ state: 'hidden', timeout: 5_000 });

    const pinnedMemoryRow = orionGroup.getByRole('button', {
      name: /Memory Schema Review, (Pinned|Fijada)/i,
    });
    await pinnedMemoryRow.waitFor({ state: 'visible', timeout: 10_000 });

    // S4 + S7: Unpinning demotes both settled read conversations back to idle (no longer "Pinned" status).
    await unpinAuditBtn.click();
    await pinnedAuditRow.waitFor({ state: 'hidden', timeout: 10_000 });
    const unpinMemoryBtn = orionGroup.getByRole('button', {
      name: /Unpin Memory Schema Review|Desfijar Memory Schema Review/i,
    });
    await unpinMemoryBtn.click();
    await pinnedMemoryRow.waitFor({ state: 'hidden', timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const rows = Array.from(
          document.querySelectorAll('[data-testid="sidebar-agents-band"] .sidebar-agent-child-row'),
        );
        const memRow = rows.find((r) => (r.textContent || '').includes('Memory Schema Review'));
        return !memRow || memRow.classList.contains('sidebar-agent-child-row--idle');
      },
      null,
      { timeout: 10_000 },
    );
  }

  // 2a. Seed real populated approvals (Needs You work item + live thread approval mirror) in the isolated E2E profile
  // to verify layout, zero overflow, and visual polish across lateral AgentControlPanel & AgentProactiveBriefing.
  const seeded = await page.evaluate(async (orionId) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals?.invoke) return null;
    try {
      const profiles = await internals.invoke('list_agent_profiles', {});
      const first = Array.isArray(profiles)
        ? profiles.find((p) => p?.id === orionId) ?? profiles[0]
        : null;
      if (!first?.id) return null;
      const created = await internals.invoke('create_agent_work_item', {
        request: {
          agentId: first.id,
          title: 'Refactor Swarm Coordinator State',
          description: 'Migrates turn coordination lock out of shared thread mutex for safer parallelism.',
          status: 'needs_you',
          question: 'Approve updating protected Swarm state module with full regression coverage?',
          options: [
            {
              id: 'approve_plan',
              label:
                'Approve updating feat/agents-platform-v4 with 38 verified commits and Swarm state refactor',
              description: 'Apply refactor and run targeted Cargo + Vitest suites.',
              recommended: true,
            },
            {
              id: 'defer',
              label: 'Defer',
              description: 'Keep current lock until next milestone.',
            },
          ],
          waitNote: null,
          linkedThreadId: null,
          linkedDispatchId: null,
          externalUrl: null,
        },
      });
      const createdSuggestion = await internals.invoke('create_agent_suggestion', {
        request: {
          agentId: first.id,
          title: 'Prevent stuck approvals when canceling an active turn',
          summary: 'Canceling a running turn clears pending approval banners cleanly so the chat stays responsive.',
          why: 'Cancellation races when a turn settles mid-tool approval lacked an explicit end-to-end assertion.',
          technicalDetails: 'Cancellation races in `AgentChatShell.tsx` when an ACP turn settles mid-tool approval lacked an explicit regression guard.',
          ask: 'Add a focused test ensuring canceled turns clear pending live approvals cleanly.',
          impact: 'high',
          link: 'src/components/views/agents/AgentChatShell.tsx',
          workspaceId: null,
          sourceRoutineId: null,
        },
      }).catch(() => null);
      window.dispatchEvent(new CustomEvent('kite:agent-items-changed', { detail: { agentId: first.id } }));
      window.dispatchEvent(new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: first.id } }));
      window.dispatchEvent(
        new CustomEvent('kite:agent-live-approval', {
          detail: {
            agentId: first.id,
            threadId: 'e2e-live-thread',
            approval: {
              id: 'e2e-live-apr-1',
              toolName: 'shell',
              title: 'Inspect remote .env configuration',
              detail: 'cat .env',
              risk: 'command',
              impact: 'Touches protected Sensitive Paths (.env*) in a full-access chat.',
              sensitiveGate: {
                matchedModules: ['Sensitive Paths'],
                matchedPaths: ['.env'],
                reason: 'Touches protected Sensitive Paths module (.env*)',
                severity: 'sensitive',
                allowRiskyCommandsForSession: true,
              },
            },
          },
        }),
      );
      return {
        agentId: first.id,
        itemId: created?.item?.id ?? null,
        suggestionId: createdSuggestion?.suggestion?.id ?? null,
      };
    } catch {
      return null;
    }
  }, ORION_ID);

  if (seeded?.itemId) {
    try {
      // Verify Teammate Inbox strip is completely removed from Agents (S6)
      const inboxCount = await page.locator('.agent-inbox-strip').count();
      if (inboxCount > 0) {
        throw new Error(`Expected Teammate inbox strip to be removed from Agents, found ${inboxCount}`);
      }

      // With Inbox closed by default, center proactive briefing bar renders inline cleanly
      const briefingToggle = page.locator('[data-testid="agent-proactive-briefing-toggle"]');
      const wasExpanded = (await briefingToggle.getAttribute('aria-expanded').catch(() => null)) === 'true';
      if (wasExpanded) {
        await briefingToggle.click();
        await page.waitForTimeout(140);
      }

      // Expand center proactive briefing to inspect editorial Proposal & Needs You spotlight cards
      if (await briefingToggle.isVisible().catch(() => false)) {
        await briefingToggle.click();
        await page.waitForTimeout(180);
        await assertNoHorizontalOverflow(page, 'Agent Expanded Center Proposals (1366x840)', [
          '[data-testid="agent-proactive-briefing"]',
          'section.agent-pane',
        ]);
        const briefingPillIssues = await page.evaluate(() => {
          const briefing = document.querySelector('[data-testid="agent-proactive-briefing"]');
          if (!briefing) return ['missing-briefing'];
          const bRect = briefing.getBoundingClientRect();
          const issues = [];
          briefing.querySelectorAll('.agent-proactive-card__pill').forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            if (rect.right > bRect.right + 1.5 || rect.left < bRect.left - 1.5) {
              issues.push(`horizontal:${Math.round(rect.left)}..${Math.round(rect.right)}`);
            }
            if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) {
              issues.push(
                `bleed:${el.clientWidth}x${el.clientHeight}<${el.scrollWidth}x${el.scrollHeight}`,
              );
            }
          });
          return issues;
        });
        if (briefingPillIssues.length > 0) {
          throw new Error(
            `Briefing option pill overflow detected: ${JSON.stringify(briefingPillIssues)}`,
          );
        }
        await captureArtifactScreenshot(page, artifactsDir, '01a1-agent-briefing-expanded-1366x840');
        await briefingToggle.click();
        await page.waitForTimeout(120);
      }

      // Open lateral Agent Inbox and verify briefing hides immediately (zero duplication)
      const inboxToggleBtn = page.locator('section.agent-pane button[aria-label="Toggle agent inspector"]');
      await assertVisibleAndClickableRect(inboxToggleBtn, 'Agent Inbox toggle button');
      await inboxToggleBtn.click();

      await page.locator('[data-testid="agent-control-panel"]').waitFor({ state: 'visible', timeout: 5_000 });
      await page.evaluate((agentId) => {
        window.dispatchEvent(new CustomEvent('kite:agent-items-changed', { detail: { agentId } }));
        window.dispatchEvent(
          new CustomEvent('kite:agent-live-approval', {
            detail: {
              agentId,
              threadId: 'e2e-live-thread',
              approval: {
                id: 'e2e-live-apr-1',
                toolName: 'shell',
                title: 'Inspect remote .env configuration',
                detail: 'cat .env',
                risk: 'command',
                impact: 'Touches protected Sensitive Paths (.env*) in a full-access chat.',
                sensitiveGate: {
                  matchedModules: ['Sensitive Paths'],
                  matchedPaths: ['.env'],
                  reason: 'Touches protected Sensitive Paths module (.env*)',
                  severity: 'sensitive',
                  allowRiskyCommandsForSession: true,
                },
              },
            },
          }),
        );
      }, seeded.agentId);

      // Verify Cockpit mode is the default, pins live approvals first, renders Snooze quick actions, and has zero overflow.
      const cockpitToggleBtn = page.locator('[data-testid="control-panel-cockpit-toggle"]');
      await cockpitToggleBtn.waitFor({ state: 'visible', timeout: 5_000 });
      if ((await cockpitToggleBtn.getAttribute('aria-pressed')) !== 'true') {
        throw new Error('Expected AgentControlPanel to default to Cockpit mode (aria-pressed="true")');
      }
      await page.locator('[data-testid="agent-control-panel"] [data-source="live_approval"]').waitFor({ state: 'visible', timeout: 5_000 });
      await page.locator('[data-testid="agent-control-panel"] [data-source="work_item"]').waitFor({ state: 'visible', timeout: 5_000 });
      await assertNoHorizontalOverflow(page, 'Agent Cockpit Default Populated (1366x840)', [
        '.agent-control-panel',
        'section.agent-pane',
      ]);
      await captureArtifactScreenshot(page, artifactsDir, '01a0-agent-cockpit-default-1366x840');

      // Switch to Classic tabbed view to verify full legacy detail/suggestions/overview/glass parity as well.
      await cockpitToggleBtn.click();
      await page.locator('[data-testid="control-panel-live-approval"]').waitFor({ state: 'visible', timeout: 5_000 });
      await page.locator('[data-testid="chat-approval-allow-all-commands"]').waitFor({ state: 'visible', timeout: 5_000 });
      await page.locator(`[data-testid="agent-work-item-${seeded.itemId}"]`).waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(240);

      const dupBriefingCount = await page.locator('[data-testid="agent-proactive-briefing"]').count();
      if (dupBriefingCount !== 0) {
        throw new Error(`Expected AgentProactiveBriefing to hide when lateral Inbox is open, found ${dupBriefingCount}`);
      }

      await assertNoHorizontalOverflow(page, 'Agent Populated Approvals & Inbox Open (1366x840)', [
        '.agent-control-panel',
        'section.agent-pane',
      ]);
      const inboxBounds = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="agent-control-panel"]');
        if (!panel) return { missingPanel: true, issues: [] };
        const panelRect = panel.getBoundingClientRect();
        const issues = [];
        panel
          .querySelectorAll('[role="tab"], .agent-items__filter, .agent-items__card, .agent-items__option-pill, .chat-approval-card__allow-all-btn')
          .forEach((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            if (rect.right > panelRect.right + 1.5 || rect.left < panelRect.left - 1.5) {
              issues.push(
                `horizontal-clip:${el.className}:el=[${Math.round(rect.left)}..${Math.round(rect.right)}],panel=[${Math.round(panelRect.left)}..${Math.round(panelRect.right)}]`,
              );
            }
            if (el.classList.contains('agent-items__option-pill')) {
              if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) {
                issues.push(
                  `pill-overflow:${el.clientWidth}x${el.clientHeight}<${el.scrollWidth}x${el.scrollHeight}`,
                );
              }
            }
          });
        panel.querySelectorAll('.agent-control-panel__tab-label').forEach((labelEl) => {
          if (labelEl.scrollWidth > labelEl.clientWidth + 1) {
            issues.push(
              `tab-ellipsis:${labelEl.textContent?.trim()}:${labelEl.clientWidth}<${labelEl.scrollWidth}`,
            );
          }
        });
        return { missingPanel: false, issues };
      });
      if (inboxBounds.missingPanel || inboxBounds.issues.length > 0) {
        throw new Error(
          `Agent Inbox bounding check failed: ${JSON.stringify(inboxBounds)}`,
        );
      }
      await captureArtifactScreenshot(page, artifactsDir, '01a-agent-approvals-populated-1366x840');

      // Clear live approval overlay after verifying & capturing it so the seeded work item sits cleanly above bottom toasts.
      await page.evaluate((agentId) => {
        window.dispatchEvent(
          new CustomEvent('kite:agent-live-approval', {
            detail: { agentId, threadId: 'e2e-live-thread', approval: null },
          }),
        );
      }, seeded.agentId);
      await page.waitForTimeout(120);

      // Inspect approval item in AgentProposalDetailView inside the lateral panel
      const seededCard = page.locator(`[data-testid="agent-work-item-${seeded.itemId}"]`);
      await seededCard.waitFor({ state: 'visible', timeout: 5_000 });
      const detailsBtn = seededCard.getByRole('button', { name: 'Details' });
      await assertVisibleAndClickableRect(detailsBtn, 'Agent Work Item Details button');
      await detailsBtn.click();
      const detailView = page.locator('[data-testid="agent-proposal-detail-item"]');
      await detailView.waitFor({ state: 'visible', timeout: 5_000 });
      await page.waitForTimeout(160);
      await assertNoHorizontalOverflow(page, 'Agent Approval Detail View (1366x840)', [
        '.agent-control-panel',
        '[data-testid="agent-proposal-detail"]',
        'section.agent-pane',
      ]);
      const detailIssues = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="agent-control-panel"]');
        const detail = document.querySelector('[data-testid="agent-proposal-detail-item"]');
        if (!panel || !detail) return ['missing-panel-or-detail'];
        const panelRect = panel.getBoundingClientRect();
        const issues = [];
        detail.querySelectorAll('.agent-proposal-detail__option').forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          if (rect.right > panelRect.right + 1.5 || rect.left < panelRect.left - 1.5) {
            issues.push(`detail-option-clip:${Math.round(rect.left)}..${Math.round(rect.right)}`);
          }
          if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) {
            issues.push(
              `detail-option-overflow:${el.clientWidth}x${el.clientHeight}<${el.scrollWidth}x${el.scrollHeight}`,
            );
          }
        });
        return issues;
      });
      if (detailIssues.length > 0) {
        throw new Error(`Agent Approval Detail View bounding check failed: ${JSON.stringify(detailIssues)}`);
      }
      await captureArtifactScreenshot(page, artifactsDir, '01a2-agent-approval-detail-1366x840');
      const backBtn = page.locator('[data-testid="agent-proposal-detail"] button[aria-label="Back to list"]');
      await assertVisibleAndClickableRect(backBtn, 'Back to list button');
      await backBtn.click();
      await seededCard.waitFor({ state: 'visible', timeout: 5_000 });

      // Capture populated Suggestions tab + Proposal detail view while seeded proposal is active
      const seededTablist = page.locator('[role="tablist"][aria-label="Control panel sections"]');
      if (seeded.suggestionId && (await seededTablist.isVisible().catch(() => false))) {
        const sugTab = seededTablist.getByRole('tab', { name: /Suggestions/i });
        await sugTab.click();
        await page.locator('.agent-suggestions__card').first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(160);
        await assertNoHorizontalOverflow(page, 'Agent Populated Suggestions Tab (1366x840)', [
          '.agent-control-panel',
          'section.agent-pane',
        ]);
        await captureArtifactScreenshot(page, artifactsDir, '01b1-agent-suggestions-populated-1366x840');

        const firstSug = page.locator('.agent-suggestions__card').first();
        if (await firstSug.isVisible().catch(() => false)) {
          await firstSug.click();
          await page.locator('[data-testid="agent-proposal-detail-suggestion"]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
          await page.waitForTimeout(150);
          await assertNoHorizontalOverflow(page, 'Agent Proposal Detail View (1366x840)', [
            '.agent-control-panel',
            '[data-testid="agent-proposal-detail"]',
            'section.agent-pane',
          ]);
          await captureArtifactScreenshot(page, artifactsDir, '01b2-agent-proposal-detail-1366x840');
          const backBtn = page.locator('[data-testid="agent-proposal-detail"] button[aria-label="Back to list"]');
          if (await backBtn.isVisible().catch(() => false)) {
            await backBtn.click();
            await page.waitForTimeout(100);
          }
        }
        const itemsTab = seededTablist.getByRole('tab', { name: /Items/i });
        await itemsTab.click();
        await page.waitForTimeout(100);
      }
    } finally {
      // Clean up seeded E2E preview state (work item, live approval, and proposal)
      await page.evaluate(async ({ agentId, itemId, suggestionId }) => {
        window.dispatchEvent(
          new CustomEvent('kite:agent-live-approval', {
            detail: { agentId, threadId: null, approval: null },
          }),
        );
        if (window.__TAURI_INTERNALS__?.invoke && itemId) {
          await window.__TAURI_INTERNALS__.invoke('delete_agent_work_item', {
            request: { agentId, itemId },
          }).catch(() => {});
        }
        if (window.__TAURI_INTERNALS__?.invoke && suggestionId) {
          await window.__TAURI_INTERNALS__.invoke('dismiss_agent_suggestion', {
            request: { agentId, suggestionId },
          }).catch(() => {});
          await window.__TAURI_INTERNALS__.invoke('clear_dismissed_suggestions', {
            request: { agentId },
          }).catch(() => {});
        }
        window.dispatchEvent(new CustomEvent('kite:agent-items-changed', { detail: { agentId } }));
        window.dispatchEvent(new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId } }));
      }, seeded);
      await page.waitForTimeout(150);
    }
  }

  // 2b. Verify Agent Control Panel tabs (Suggestions & Overview) + Edit mode tabs cleanly at 1366x840.
  const controlTablist = page.locator('[role="tablist"][aria-label="Control panel sections"]');
  if (await controlTablist.isVisible().catch(() => false)) {
    const suggestionsTab = controlTablist.getByRole('tab', { name: /Suggestions/i });
    await assertVisibleAndClickableRect(suggestionsTab, 'Control Panel Suggestions tab');
    await suggestionsTab.click();
    await page.waitForTimeout(160);

    // Verify AgentControlPanel drag/keyboard resize handle widens cleanly without horizontal overflow.
    const resizeHandle = page.locator('[role="separator"][aria-label="Resize control panel"]');
    if (await resizeHandle.isVisible().catch(() => false)) {
      const panelEl = page.locator('[data-testid="agent-control-panel"]');
      const beforeBox = await panelEl.boundingBox();
      await resizeHandle.focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(120);
      const afterBox = await panelEl.boundingBox();
      if (beforeBox && afterBox && afterBox.width <= beforeBox.width) {
        throw new Error(
          `Expected AgentControlPanel to widen on ArrowLeft resize (before=${beforeBox.width}, after=${afterBox.width})`,
        );
      }
      await resizeHandle.blur().catch(() => {});
      // If a suggestion card is present, verify clicking it opens AgentProposalDetailView cleanly.
      const firstSuggestionCard = page.locator('.agent-suggestions__card').first();
      if (await firstSuggestionCard.isVisible().catch(() => false)) {
        await firstSuggestionCard.click();
        await page.locator('[data-testid="agent-proposal-detail"]').waitFor({ state: 'visible', timeout: 5_000 });
        await page.waitForTimeout(120);
        await assertNoHorizontalOverflow(page, 'Agent Proposal Detail View (1366x840)', [
          '.agent-control-panel',
          '[data-testid="agent-proposal-detail"]',
          'section.agent-pane',
        ]);
        await captureArtifactScreenshot(page, artifactsDir, '01b2-agent-proposal-detail-1366x840');
        const backBtn = page.locator('[data-testid="agent-proposal-detail"] button[aria-label="Back to list"]');
        if (await backBtn.isVisible().catch(() => false)) {
          await backBtn.click();
          await page.waitForTimeout(100);
        }
      }
    }

    await assertNoHorizontalOverflow(page, 'Agent ControlPanel Suggestions (1366x840)', [
      '.agent-control-panel',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01b-agent-control-suggestions-1366x840');

    const overviewTab = controlTablist.getByRole('tab', { name: /Overview/i });
    await assertVisibleAndClickableRect(overviewTab, 'Control Panel Overview tab');
    await overviewTab.click();
    await page.locator('section[aria-label="Identity and engine"]').waitFor({ state: 'visible', timeout: 5_000 });

    const postureGroup = page.locator('[data-testid="control-panel-proactive-posture"]');
    await postureGroup.waitFor({ state: 'visible', timeout: 5_000 });
    const autonomousBtn = page.locator('[data-testid="proactive-posture-autonomous"]');
    await assertVisibleAndClickableRect(autonomousBtn, 'Proactive Posture Autonomous card');
    await autonomousBtn.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="proactive-posture-autonomous"]')
          ?.getAttribute('aria-checked') === 'true' &&
        document
          .querySelector('[data-testid="agent-posture-detail"]')
          ?.getAttribute('data-posture') === 'autonomous',
      null,
      { timeout: 5_000 },
    );

    const postureIssues = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="agent-control-panel"]');
      if (!panel) return ['missing-panel'];
      const panelRect = panel.getBoundingClientRect();
      const issues = [];
      panel.querySelectorAll('.agent-posture-card').forEach((card) => {
        const rect = card.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          issues.push(`zero-box:${card.getAttribute('data-posture')}`);
        }
        if (rect.right > panelRect.right + 1.5 || rect.left < panelRect.left - 1.5) {
          issues.push(`clip:${card.getAttribute('data-posture')}`);
        }
      });
      return issues;
    });
    if (postureIssues.length > 0) {
      throw new Error(`Overview Proactive Posture geometry failed: ${JSON.stringify(postureIssues)}`);
    }

    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent ControlPanel Overview (1366x840)', [
      '.agent-control-panel',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01c-agent-control-overview-1366x840');

    // Verify translucent glass harmony on AgentControlPanel with Aurora Studio backdrop active
    const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
    if (await settingsBtn.isVisible().catch(() => false)) {
      await settingsBtn.click();
      const settingsDialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
      await settingsDialog.waitFor({ state: 'visible', timeout: 8_000 });
      const custNav = settingsDialog.locator('button[data-settings-nav="appearance"]');
      await custNav.click();
      const custPane = settingsDialog.locator('section.application-settings-pane[data-settings-tab="appearance"]');
      await custPane.waitFor({ state: 'visible', timeout: 8_000 });
      const auroraBtn = custPane.getByRole('button', { name: /Aurora Studio/i });
      await auroraBtn.click();
      await page.waitForTimeout(160);
      await page.keyboard.press('Escape');
      await settingsDialog.waitFor({ state: 'hidden', timeout: 8_000 });
      await page.waitForTimeout(200);

      const glassCheck = await page.evaluate(() => {
        const rootGlass = document.documentElement.getAttribute('data-surface-glass');
        const panel = document.querySelector('[data-testid="agent-control-panel"]');
        const chatPane = document.querySelector('.agent-hub-layout__chat');
        const panelStyle = panel ? window.getComputedStyle(panel) : null;
        const chatStyle = chatPane ? window.getComputedStyle(chatPane) : null;
        const overviewCard = document.querySelector('.agent-overview-card');
        const cardStyle = overviewCard ? window.getComputedStyle(overviewCard) : null;
        return {
          rootGlass,
          panelBg: panelStyle?.backgroundColor ?? null,
          panelBgImage: panelStyle?.backgroundImage ?? null,
          chatBg: chatStyle?.backgroundColor ?? null,
          cardBg: cardStyle?.backgroundColor ?? null,
        };
      });
      if (
        glassCheck.rootGlass !== 'true' ||
        glassCheck.panelBg !== glassCheck.chatBg ||
        glassCheck.panelBgImage !== 'none'
      ) {
        throw new Error(
          `Expected translucent AgentControlPanel matching chat pane in glass mode, got ${JSON.stringify(glassCheck)}`,
        );
      }
      await captureArtifactScreenshot(page, artifactsDir, '01c2-agent-control-glass-1366x840');

      await settingsBtn.click();
      await settingsDialog.waitFor({ state: 'visible', timeout: 8_000 });
      await settingsDialog.locator('button[data-settings-nav="appearance"]').click();
      await custPane.waitFor({ state: 'visible', timeout: 8_000 });
      await custPane.getByRole('button', { name: /Kite Dark/i }).click();
      await page.waitForTimeout(140);
      await page.keyboard.press('Escape');
      await settingsDialog.waitFor({ state: 'hidden', timeout: 8_000 });
      await page.waitForTimeout(160);
    }
  }

  const editAgentBtn = page.locator('section.agent-pane button[aria-label="Edit agent"]');
  if (await editAgentBtn.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(editAgentBtn, 'Agent Edit toggle button');
    await editAgentBtn.click();

    // ODD-6 S2: Configure opens the in-place right-rail Settings Drill-In while keeping chat mounted on the left.
    const drillNav = page.locator('nav[aria-label="Settings breadcrumb"]');
    await drillNav.waitFor({ state: 'visible', timeout: 5_000 });
    const chatComposerStillMounted = page.locator('section.agent-pane textarea.kite-composer-textarea').first();
    await assertVisibleAndClickableRect(chatComposerStillMounted, 'Chat composer kept mounted during right-rail Settings Drill-In');
    await page.locator('.ck-settings-list').waitFor({ state: 'visible', timeout: 5_000 });
    await assertNoHorizontalOverflow(page, 'Cockpit Right-Rail Settings Drill-In (1366x840)', [
      '[data-testid="agent-control-panel"]',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d0-cockpit-settings-drillin-1366x840');

    // Drill into Identity & Avatar -> open full Settings module to verify consolidated 4 tabs, Places & Monthly Journal.
    await page.locator('.ck-settings-list').getByRole('button', { name: /Identity & Avatar/i }).click();
    const openFullSettingsBtn = page.locator('[data-settings-subpage="identity"]').getByRole('button', { name: /Identity & Character Pack/i });
    await openFullSettingsBtn.waitFor({ state: 'visible', timeout: 5_000 });
    await openFullSettingsBtn.click();

    await page.locator('.agent-face-tabs').waitFor({ state: 'visible', timeout: 5_000 });
    const editTabCount = await page.locator('.agent-face-tabs .ui-tab').count();
    if (editTabCount !== 4) {
      throw new Error(`Expected 4 consolidated Agent Edit tabs (General, Memory, Skills, Automation), found ${editTabCount}`);
    }
    await page.locator('.agent-settings').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent Edit tabs (1366x840)', [
      '.agent-face-tabs',
      '.agent-settings',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d-agent-edit-tabs-1366x840');

    // Scroll to Places, demonstrate Primary + Unresolved warning + Browse folder button, then save resolved Project Alpha.
    const placesSection = page.locator('section.agent-setting-group:has(ul[aria-label="Approved place names"])');
    const placesInput = placesSection.locator('input[aria-label="Add folder or place name"]');
    const placesAddBtn = placesSection.locator('.agent-settings__places-add').getByRole('button', { name: 'Add', exact: true });
    const browsePlaceBtn = placesSection.locator('button[aria-label="Browse folder for agent Places"]');
    await placesInput.scrollIntoViewIfNeeded();
    await placesInput.fill('Project Alpha');
    await placesAddBtn.click();
    await placesInput.fill('MissingRepo');
    await placesAddBtn.click();
    await page.locator('.agent-settings__place-badge--primary').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('.agent-settings__hint--warn[role="status"]').waitFor({ state: 'visible', timeout: 5_000 });
    await assertVisibleAndClickableRect(browsePlaceBtn, 'Browse folder for agent Places button');
    await placesSection.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent Settings Places (1366x840)', [
      '.agent-settings',
      '.agent-settings__places',
      '.agent-settings__places-add',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d2-agent-settings-places-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await placesSection.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(160);
    await assertNoHorizontalOverflow(page, 'Agent Settings Places Compact (960x680)', [
      '.agent-settings',
      '.agent-settings__places',
      '.agent-settings__places-add',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d3-agent-settings-places-compact-960x680');
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(140);

    // Keep resolved Primary Place ("Project Alpha") cleanly and save so routines inherit ws-alpha.
    await page.locator('ul[aria-label="Approved place names"] button[aria-label*="MissingRepo"]').click();
    const saveSettingsBtn = page.locator('footer.agent-settings__footer button.primary-button');
    if (await saveSettingsBtn.isEnabled().catch(() => false)) {
      await saveSettingsBtn.click();
      await page.waitForTimeout(300);
    }

    // Verify Memory tab mounts our v20 Monthly Work Journal section cleanly with zero overflow or sub-tab collision.
    const memoryTabBtn = page.locator('.agent-face-tabs .ui-tab').filter({ hasText: /Memory/i }).first();
    await assertVisibleAndClickableRect(memoryTabBtn, 'Agent Edit Memory tab');
    await memoryTabBtn.click();
    const journalSection = page.locator('[data-testid="agent-journal-section"]');
    await journalSection.waitFor({ state: 'visible', timeout: 8_000 });
    await journalSection.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(160);
    await assertNoSiblingOverlap(
      page.locator('.agent-mind-bar .ui-tabs__list > [role="tab"], .agent-mind-bar .ui-tabs__trailing'),
      'Agent Memory sub-tab bar and trailing budget meter (1366x840)',
      { minCount: 3 },
    );
    await assertNoHorizontalOverflow(page, 'Agent Memory Monthly Journal (1366x840)', [
      '[data-testid="agent-journal-section"]',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d4-agent-memory-journal-1366x840');

    const backToChatBtn = page.locator('section.agent-pane button[aria-label="Back to chat"]');
    await assertVisibleAndClickableRect(backToChatBtn, 'Agent Back to chat button');
    await backToChatBtn.click();
    await page.waitForTimeout(140);
  }

  // Close lateral Inbox panel before continuing to Hub / compact views so default calm state is restored
  const closeInboxBtn = page.locator('[data-testid="agent-control-panel"] button[aria-label="Close agent inbox"]');
  if (await closeInboxBtn.isVisible().catch(() => false)) {
    await closeInboxBtn.click();
    await page.locator('[data-testid="agent-control-panel"]').waitFor({ state: 'hidden', timeout: 5_000 });
  }

  // 2c. Open Agents Workspace Hub from sidebar Manage button -> My Agents / Templates / Environment (1366x840 & 960x680).
  const manageAgentsBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
  await manageAgentsBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await assertVisibleAndClickableRect(manageAgentsBtn, 'Sidebar Manage agents & templates button');
  await manageAgentsBtn.click();

  const agentsHub = page.locator('section.agents-hub');
  await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub My Agents (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="sidebar"]',
    'section.agents-hub',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01e-agents-hub-roster-1366x840');

  const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
  const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
  await assertVisibleAndClickableRect(templatesTab, 'Agents Hub Templates tab');
  await templatesTab.click();
  const templatesGallery = agentsHub.locator('.agent-templates-gallery');
  await templatesGallery.waitFor({ state: 'visible', timeout: 10_000 });
  const templateProjectSelect = templatesGallery.getByRole('combobox', { name: /Project/i });
  await templateProjectSelect.waitFor({ state: 'visible', timeout: 5_000 });
  await templateProjectSelect.scrollIntoViewIfNeeded();
  await page.waitForTimeout(140);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Templates (1366x840)', [
    '[data-testid="center-shell-header"]',
    'section.agents-hub',
    '.agent-templates-gallery',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01f-agents-hub-templates-1366x840');

  const environmentTab = hubTabs.getByRole('tab', { name: /Environment/i });
  await assertVisibleAndClickableRect(environmentTab, 'Agents Hub Environment tab');
  await environmentTab.click();
  await agentsHub.locator('.agents-hub__engine-grid').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(240);

  // Verify all 29 engines probed (zero "Unknown" cards) and unavailable engines hide Install
  const envCardIntegrity = await agentsHub.evaluate((root) => {
    const cards = Array.from(root.querySelectorAll('.agents-hub__engine-item'));
    const unknownCards = cards
      .filter((card) => /\bUnknown\b/.test(card.textContent || ''))
      .map((card) => card.querySelector('strong')?.textContent?.trim() || 'unknown');
    const badInstallButtons = cards
      .filter((card) => {
        const name = card.querySelector('strong')?.textContent?.trim() || '';
        return name === 'DeepSeek Harness' || name === 'Muse Code';
      })
      .filter((card) => Boolean(card.querySelector('button')))
      .map((card) => card.querySelector('strong')?.textContent?.trim() || '');
    return { total: cards.length, unknownCards, badInstallButtons };
  });
  if (envCardIntegrity.total < 29) {
    throw new Error(`Expected >= 29 engine cards in Environment tab, got ${envCardIntegrity.total}`);
  }
  if (envCardIntegrity.unknownCards.length > 0) {
    throw new Error(`Found unprobed "Unknown" engine cards: ${envCardIntegrity.unknownCards.join(', ')}`);
  }
  if (envCardIntegrity.badInstallButtons.length > 0) {
    throw new Error(`Unavailable engines unexpectedly showed action buttons: ${envCardIntegrity.badInstallButtons.join(', ')}`);
  }

  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Environment (1366x840)', [
    '[data-testid="center-shell-header"]',
    'section.agents-hub',
    '.agents-hub__engine-grid',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01g-agents-hub-environment-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Environment Compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="sidebar"]',
    'section.agents-hub',
    '.agents-hub__engine-grid',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04c-agents-hub-environment-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  const myAgentsTab = hubTabs.getByRole('tab', { name: /My Agents/i });
  await myAgentsTab.click();
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="sidebar"]',
    'section.agents-hub',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04b-agents-hub-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  const backFromHubBtn = agentsHub.locator('button[aria-label="Back to agent workspace"]');
  if (await backFromHubBtn.isVisible().catch(() => false)) {
    await backFromHubBtn.click();
    await agentsHub.waitFor({ state: 'detached', timeout: 10_000 });
  }

  // 3. Navigate to Routines via genuine Sidebar "Routines" trigger.
  const sidebarRoutinesBtn = page.locator('[data-testid="sidebar"] button[aria-label="Routines"]');
  await sidebarRoutinesBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(sidebarRoutinesBtn, 'Sidebar Routines button');
  await sidebarRoutinesBtn.click();

  const routinePane = page.locator('section.routine-pane');
  await routinePane.waitFor({ state: 'visible', timeout: 10_000 });

  // Verify clean "+ New routine" -> single icon + "New routine" text, no duplicate '+'.
  const newRoutineBtn = routinePane.getByRole('button', { name: /New routine/i });
  await assertVisibleAndClickableRect(newRoutineBtn, 'New routine button');
  const newRoutineText = ((await newRoutineBtn.textContent()) || '').trim();
  if (newRoutineText !== 'New routine') {
    throw new Error(`Expected button label "New routine", got ${JSON.stringify(newRoutineText)}`);
  }

  // Verify filter & triage layout has zero overlap at 1366x840.
  await assertNoHorizontalOverflow(page, 'Routines surface (1366x840)', [
    '[data-testid="center-shell-header"]',
    'section.routine-pane',
  ]);
  await assertNoSiblingOverlap(
    routinePane.locator('.routine-triage-bar > *'),
    'Routines triage bar controls at 1366x840',
    { minCount: 2 },
  );

  // Toggle seeded routine switch off and back on cleanly without error alerts.
  const seededSwitch = routinePane.getByRole('switch', { name: /Daily Project Health Check/i });
  await seededSwitch.waitFor({ state: 'visible', timeout: 10_000 });
  await seededSwitch.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(seededSwitch, 'Seeded routine toggle switch');
  const initialChecked = await seededSwitch.getAttribute('aria-checked');
  await seededSwitch.click();
  await page.waitForFunction(
    (expected) => {
      const sw = Array.from(document.querySelectorAll('section.routine-pane [role="switch"]')).find(
        (el) =>
          /Daily Project Health Check/i.test(el.getAttribute('aria-label') || '') ||
          /Daily Project Health Check/i.test(el.closest('article, li, div.routine-card')?.textContent || ''),
      );
      const err = document.querySelector('section.routine-pane .routine-feedback--error');
      return err || (sw && sw.getAttribute('aria-checked') === expected);
    },
    initialChecked === 'true' ? 'false' : 'true',
    { timeout: 10_000 },
  );
  const toggleError = await routinePane.locator('.routine-feedback--error').textContent().catch(() => null);
  if (toggleError) {
    throw new Error(`Routine toggle threw unexpected error alert: ${toggleError}`);
  }
  // Toggle back to restore initial state.
  await seededSwitch.click();
  await page.waitForFunction(
    (expected) => {
      const sw = Array.from(document.querySelectorAll('section.routine-pane [role="switch"]')).find(
        (el) =>
          /Daily Project Health Check/i.test(el.getAttribute('aria-label') || '') ||
          /Daily Project Health Check/i.test(el.closest('article, li, div.routine-card')?.textContent || ''),
      );
      return sw && sw.getAttribute('aria-checked') === expected;
    },
    initialChecked,
    { timeout: 10_000 },
  );

  await routinePane.getByText('Project Alpha').first().waitFor({ state: 'visible', timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '02-routines-1366x840');

  // Open RoutineEditorDrawer to verify & capture Project / Workspace binding dropdown at 1366x840 and 960x680.
  const editRoutineBtn = routinePane.getByRole('button', { name: 'Edit Daily Project Health Check' });
  await editRoutineBtn.scrollIntoViewIfNeeded();
  await editRoutineBtn.click();
  const routineWorkspaceSelect = page.getByRole('combobox', { name: 'Project / Workspace' });
  await routineWorkspaceSelect.waitFor({ state: 'visible', timeout: 5_000 });
  const onceWaitToggle = page.locator('[data-testid="routine-editor-once-toggle"]');
  await onceWaitToggle.waitFor({ state: 'visible', timeout: 5_000 });
  await routineWorkspaceSelect.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Routine Editor Drawer Workspace (1366x840)', [
    '[data-testid="center-shell-header"]',
    'section.routine-pane',
    '.notif-modal-dialog',
    '.notif-modal-dialog form > div',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02b-routine-editor-workspace-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await routineWorkspaceSelect.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Routine Editor Drawer Workspace Compact (960x680)', [
    '[data-testid="center-shell-header"]',
    'section.routine-pane',
    '.notif-modal-dialog',
    '.notif-modal-dialog form > div',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03b-routine-editor-compact-960x680');

  await page.getByRole('button', { name: 'Cancel' }).first().click();
  await routineWorkspaceSelect.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  // Verify compact viewport layout inside Routines (960x680) without overlap or overflow.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Routines surface (960x680)', [
    '[data-testid="center-shell-header"]',
    'section.routine-pane',
  ]);
  await assertNoSiblingOverlap(
    routinePane.locator('.routine-triage-bar > *'),
    'Routines triage bar controls at 960x680',
    { minCount: 2 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '03-routines-compact-960x680');

  // Verify Command Palette mode switch exits Routines immediately.
  await switchWorkModeViaCommandPalette(page, 'code');
  await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

  // Return to Thread -> open Routines -> verify Back button returns to Threads.
  await switchWorkModeViaCommandPalette(page, 'chat');
  await sidebarRoutinesBtn.click();
  await routinePane.waitFor({ state: 'visible', timeout: 10_000 });
  const backBtn = routinePane.getByRole('button', { name: /Back to Threads/i });
  await assertVisibleAndClickableRect(backBtn, 'Routines Back button');
  await backBtn.click();
  await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

  // 4. Verify compact viewport layout in unified Thread + Agent surface (960x680).
  await auditAgentViewport(page, artifactsDir, '04-unified-agents-compact-960x680', 960, 680);

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during AGENTS-ROUTINES-01:\n${pageErrors.join('\n')}`);
  }
}
