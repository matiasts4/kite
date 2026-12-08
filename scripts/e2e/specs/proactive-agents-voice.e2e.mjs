import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const id = 'PROACTIVE-AGENTS-VOICE-01';
export const title =
  'Verify Proactive templates live routine activation, 3-level Proactive Posture persistence, Safe Background presets, and Agent Voice Mode parity + idempotent sync_voice_turn_to_thread';
export const meta = { id, title };

const INSTALLED_AGENT_NAME = 'Proactive Chief E2E';
const STARTER_ROUTINE_NAME = 'Workspace Pulse & Blocker Scout';
const VOICE_TURN_ID = 'e2e-voice-turn-idempotent-1';
const VOICE_USER_PROMPT = 'Proactive E2E voice check-in';
const VOICE_ASSISTANT_REPLY = 'All workspace checks and starter routines are active.';

async function ensureThreadMode(page) {
  const threadModeBtn = page.locator(
    'fieldset[aria-label="Work mode"] button[data-label="Thread"]',
  );
  await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
  if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
    await threadModeBtn.click();
  }
  await page.locator('[data-testid="sidebar"]').waitFor({ state: 'visible', timeout: 15_000 });
}

async function openAgentByNameOrId(page, agentId, agentName) {
  await ensureThreadMode(page);
  const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
  await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

  const directRow = agentsBand
    .locator('.sidebar-agent-row__select', { hasText: agentName })
    .first();
  if (await directRow.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(directRow, `Sidebar agent row "${agentName}"`);
    await directRow.click();
  } else {
    const manageBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
    await assertVisibleAndClickableRect(manageBtn, 'Sidebar Manage agents & templates button');
    await manageBtn.click();

    const hub = page.locator('section.agents-hub');
    await hub.waitFor({ state: 'visible', timeout: 10_000 });
    const chatBtn = hub.locator(
      `[data-testid="hub-agent-card-${agentId}"] button[aria-label="Chat with ${agentName}"]`,
    );
    await assertVisibleAndClickableRect(chatBtn, `Hub Chat button for "${agentName}"`);
    await chatBtn.click();
  }

  await page.locator('.agent-chat-surface').waitFor({ state: 'visible', timeout: 15_000 });
}

async function ensureControlPanelOverview(page) {
  const controlPanel = page.locator('[data-testid="agent-control-panel"]');
  if (!(await controlPanel.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('section.agent-pane button[aria-label="Toggle agent inspector"]');
    await assertVisibleAndClickableRect(toggleBtn, 'Toggle agent inspector button');
    await toggleBtn.click();
    await controlPanel.waitFor({ state: 'visible', timeout: 10_000 });
  }

  const tablist = controlPanel.locator('[role="tablist"][aria-label="Control panel sections"]');
  const overviewTab = tablist.getByRole('tab', { name: /Overview/i });
  await assertVisibleAndClickableRect(overviewTab, 'Control Panel Overview tab');
  await overviewTab.click();

  await controlPanel
    .locator('[data-testid="control-panel-proactive-posture"]')
    .waitFor({ state: 'visible', timeout: 10_000 });
  return controlPanel;
}

async function waitForPostureSettled(controlPanel, expectedPosture) {
  const targetRadio = controlPanel.locator(
    `[data-testid="proactive-posture-${expectedPosture}"]`,
  );
  await controlPanel.page().waitForFunction(
    (posture) => {
      const radio = document.querySelector(`[data-testid="proactive-posture-${posture}"]`);
      return (
        radio instanceof HTMLButtonElement &&
        radio.getAttribute('aria-checked') === 'true' &&
        !radio.disabled
      );
    },
    expectedPosture,
    { timeout: 10_000 },
  );
  return targetRadio;
}

async function configureSilentVoiceRuntime(page) {
  await page.evaluate(() => {
    window.__KITE_TEST_SILENT_AUDIO__ = true;
    const key = 'kite.operator.providerConfig.v2';
    let current = {};
    try {
      current = JSON.parse(window.localStorage.getItem(key) || '{}') || {};
    } catch {
      current = {};
    }
    const nextCfg = {
      ...current,
      activeProvider: 'grok',
      grokUseCliSubscription: true,
      grokApiKey: '',
      voiceTransportMode: 'cascaded',
      ttsEnabled: false,
      ttsEngine: 'native',
      updatedAtMs: Date.now(),
    };
    window.localStorage.setItem(key, JSON.stringify(nextCfg));
    window.dispatchEvent(new CustomEvent('kite:operator-config-updated', { detail: nextCfg }));
  });
}

async function assertShellDataset(page, expectedView, expectedAgentId = null) {
  const attrs = await page.evaluate(() => {
    const shell = document.querySelector('.app-frame.app-frame--scaled');
    return {
      found: Boolean(shell),
      activeView: shell?.getAttribute('data-active-view') || null,
      activeAgentId: shell?.getAttribute('data-active-agent-id') || null,
    };
  });
  if (!attrs.found) {
    throw new Error('Expected .app-frame.app-frame--scaled workspace shell container');
  }
  if (attrs.activeView !== expectedView) {
    throw new Error(
      `Expected shell data-active-view=${JSON.stringify(expectedView)}, got ${JSON.stringify(attrs.activeView)}`,
    );
  }
  if (expectedAgentId && attrs.activeAgentId !== expectedAgentId) {
    throw new Error(
      `Expected shell data-active-agent-id=${JSON.stringify(expectedAgentId)}, got ${JSON.stringify(attrs.activeAgentId)}`,
    );
  }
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
  const consoleErrors = [];
  const onConsole = (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  };
  page.on('console', onConsole);

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    // (a) Navigate to Agents -> Templates gallery, assert Proactive category is first,
    // verify "Activate selected routines on install" is checked by default, install, and verify routines.
    await ensureThreadMode(page);
    const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
    await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

    const manageAgentsBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
    await assertVisibleAndClickableRect(manageAgentsBtn, 'Sidebar Manage agents & templates button');
    await manageAgentsBtn.click();

    const agentsHub = page.locator('section.agents-hub');
    await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });

    const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
    const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
    await assertVisibleAndClickableRect(templatesTab, 'Agents Hub Templates tab');
    await templatesTab.click();

    const gallery = agentsHub.locator('[data-testid="agent-templates-gallery"]');
    await gallery.waitFor({ state: 'visible', timeout: 10_000 });

    const categoryGroup = gallery.locator('[role="group"][aria-label="Template categories"]');
    const categoryButtons = categoryGroup.locator('button');
    const categoryLabels = await categoryButtons.allTextContents();
    const trimmedLabels = categoryLabels.map((s) => s.trim());
    if (trimmedLabels[0] !== 'All' || trimmedLabels[1] !== 'Proactive') {
      throw new Error(
        `Expected "Proactive" to be the first template category after "All", got: ${JSON.stringify(trimmedLabels)}`,
      );
    }

    const proactiveCategoryBtn = categoryGroup.getByRole('button', {
      name: 'Proactive',
      exact: true,
    });
    await assertVisibleAndClickableRect(proactiveCategoryBtn, 'Proactive template category tab');
    await proactiveCategoryBtn.click();
    await page.waitForTimeout(140);

    const firstProactiveCard = gallery.locator('.agent-template-card').first();
    await assertVisibleAndClickableRect(firstProactiveCard, 'First Proactive template card');
    await firstProactiveCard.click();
    await page.waitForTimeout(140);

    const activateCheckbox = gallery.locator(
      '[data-testid="activate-routines-on-install-checkbox"]',
    );
    await activateCheckbox.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(
      activateCheckbox,
      'Activate selected routines on install checkbox',
    );
    if (!(await activateCheckbox.isChecked())) {
      throw new Error(
        'Expected "Activate selected routines on install" checkbox to be checked by default for Proactive template',
      );
    }

    await assertNoSiblingOverlap(
      categoryButtons,
      'Templates gallery category chips at 1366x840',
      { minCount: 2 },
    );
    await assertNoHorizontalOverflow(page, 'Proactive Templates Gallery (1366x840)', [
      '.titlebar',
      'section.agents-hub',
      '[data-testid="agent-templates-gallery"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01-templates-proactive-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoSiblingOverlap(
      categoryButtons,
      'Templates gallery category chips at 960x680',
      { minCount: 2 },
    );
    await assertNoHorizontalOverflow(page, 'Proactive Templates Gallery (960x680)', [
      '.titlebar',
      'section.agents-hub',
      '[data-testid="agent-templates-gallery"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '02-templates-proactive-960x680');

    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(140);

    const customNameInput = gallery.locator('input[aria-label="Custom agent name (optional)"]');
    await customNameInput.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(customNameInput, 'Custom agent name input');
    await customNameInput.fill(INSTALLED_AGENT_NAME);

    const beforeAgentIds = await page.evaluate(async () => {
      const list = await window.__TAURI_INTERNALS__.invoke('list_agent_profiles', {});
      return Array.isArray(list) ? list.map((a) => a.id) : [];
    });

    const installBtn = gallery.getByRole('button', { name: 'Create from Template', exact: true });
    await installBtn.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(installBtn, 'Create from Template button');
    await installBtn.click();

    await agentsHub.waitFor({ state: 'detached', timeout: 15_000 });
    await page.locator('.agent-chat-surface').waitFor({ state: 'visible', timeout: 15_000 });

    const installedAgent = await page.evaluate(
      async ({ expectedName, prevIds }) => {
        const list = await window.__TAURI_INTERNALS__.invoke('list_agent_profiles', {});
        if (!Array.isArray(list)) return null;
        return (
          list.find((a) => !prevIds.includes(a.id) && a.name === expectedName) ||
          list.find((a) => a.name === expectedName) ||
          null
        );
      },
      { expectedName: INSTALLED_AGENT_NAME, prevIds: beforeAgentIds },
    );
    if (!installedAgent?.id) {
      throw new Error(`Installed Proactive template agent "${INSTALLED_AGENT_NAME}" not found via list_agent_profiles`);
    }
    const installedAgentId = installedAgent.id;

    const routinesSnapshot = await page.evaluate(async () => {
      return window.__TAURI_INTERNALS__.invoke('list_routines', {
        request: { supportedSchemaVersion: 1 },
      });
    });
    const agentRoutines = (routinesSnapshot?.routines || []).filter(
      (r) => r.agentId === installedAgentId,
    );
    const activeStarterRoutine = agentRoutines.find((r) => r.enabled === true);
    if (!activeStarterRoutine) {
      throw new Error(
        `Expected at least one enabled starter routine for agent ${installedAgentId}, found: ${JSON.stringify(agentRoutines)}`,
      );
    }

    // (b) Switch 3-segment Proactive Posture (On Demand -> Proactive -> Autonomous)
    // via real clicks & keyboard, navigate away/back + reload via IPC, and assert persistence.
    const controlPanel = await ensureControlPanelOverview(page);
    const onDemandRadio = controlPanel.locator('[data-testid="proactive-posture-on_demand"]');
    const proactiveRadio = controlPanel.locator('[data-testid="proactive-posture-proactive"]');
    const autonomousRadio = controlPanel.locator('[data-testid="proactive-posture-autonomous"]');

    await assertVisibleAndClickableRect(onDemandRadio, 'Proactive Posture On Demand radio');
    await assertVisibleAndClickableRect(proactiveRadio, 'Proactive Posture Proactive radio');
    await assertVisibleAndClickableRect(autonomousRadio, 'Proactive Posture Autonomous radio');

    await onDemandRadio.click();
    await waitForPostureSettled(controlPanel, 'on_demand');

    await proactiveRadio.click();
    await waitForPostureSettled(controlPanel, 'proactive');

    await proactiveRadio.focus();
    await page.keyboard.press('ArrowRight');
    await waitForPostureSettled(controlPanel, 'autonomous');

    await assertNoSiblingOverlap(
      controlPanel.locator('[data-testid="control-panel-proactive-posture"] [role="radio"]'),
      'Proactive Posture radio buttons at 1366x840',
      { minCount: 3 },
    );
    await assertNoHorizontalOverflow(page, 'Agent ControlPanel Proactive Posture (1366x840)', [
      '.titlebar',
      '.agent-control-panel',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '03-agent-posture-autonomous-1366x840');

    // Verify compact agent view geometry at 960x680 (control panel auto-collapses cleanly)
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, 'Agent View Compact (960x680)', [
      '.titlebar',
      'section.agent-pane',
      '.agent-chat-surface',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '04-agent-view-960x680');

    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(140);

    // Navigate away to Code mode and verify persisted proactivePosture via IPC + UI return
    const codeModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Code"]');
    await assertVisibleAndClickableRect(codeModeBtn, 'TitleBar Code mode toggle');
    await codeModeBtn.click();
    await page.waitForTimeout(160);

    const reloadedAgent = await page.evaluate(async (targetId) => {
      const list = await window.__TAURI_INTERNALS__.invoke('list_agent_profiles', {});
      return Array.isArray(list) ? list.find((a) => a.id === targetId) || null : null;
    }, installedAgentId);
    if (reloadedAgent?.proactivePosture !== 'autonomous') {
      throw new Error(
        `Expected persisted proactivePosture="autonomous" from list_agent_profiles, got ${JSON.stringify(reloadedAgent?.proactivePosture)}`,
      );
    }

    await openAgentByNameOrId(page, installedAgentId, INSTALLED_AGENT_NAME);
    const controlPanelAfterReturn = await ensureControlPanelOverview(page);
    await waitForPostureSettled(controlPanelAfterReturn, 'autonomous');

    // (c) Open Routines view, verify installed starter routine, and inspect Safe Background presets
    // (commit_safety, reference_cleanup, daily_commits) without horizontal overflow at 1366x840 & 960x680.
    const sidebarRoutinesBtn = page.locator(
      '[data-testid="sidebar"] button[aria-label="Routines"]',
    );
    await assertVisibleAndClickableRect(sidebarRoutinesBtn, 'Sidebar Routines button');
    await sidebarRoutinesBtn.click();

    const routinePane = page.locator('section.routine-pane');
    await routinePane.waitFor({ state: 'visible', timeout: 10_000 });
    await assertShellDataset(page, 'routines');

    const starterRoutineSwitch = routinePane
      .getByRole('switch', { name: new RegExp(STARTER_ROUTINE_NAME, 'i') })
      .first();
    await starterRoutineSwitch.waitFor({ state: 'visible', timeout: 10_000 });
    if ((await starterRoutineSwitch.getAttribute('aria-checked')) !== 'true') {
      throw new Error(`Expected starter routine "${STARTER_ROUTINE_NAME}" to be active in RoutinesView`);
    }

    const safePresetsBtn = routinePane.getByRole('button', { name: /Safe presets/i });
    await assertVisibleAndClickableRect(safePresetsBtn, 'Routines Safe presets button');
    await safePresetsBtn.click();

    const presetsStrip = page.locator('[data-testid="safe-background-presets"]');
    await presetsStrip.waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="safe-background-config"]').waitFor({
      state: 'visible',
      timeout: 10_000,
    });

    const commitSafetyCard = presetsStrip.getByRole('button', { name: /Commit Security Audit/i });
    const referenceCleanupCard = presetsStrip.getByRole('button', {
      name: /Reference Cleanup/i,
    });
    const dailyCommitsCard = presetsStrip.getByRole('button', { name: /Daily Safe Commits/i });

    await commitSafetyCard.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(commitSafetyCard, 'Safe Background preset: commit_safety');
    await referenceCleanupCard.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(
      referenceCleanupCard,
      'Safe Background preset: reference_cleanup',
    );
    await dailyCommitsCard.scrollIntoViewIfNeeded();
    await assertVisibleAndClickableRect(dailyCommitsCard, 'Safe Background preset: daily_commits');

    await referenceCleanupCard.click();
    await page.waitForTimeout(100);
    const worktreeBtn = page
      .locator('[role="group"][aria-label="Isolation Mode"]')
      .getByRole('button', { name: /Isolated Worktree/i });
    if ((await worktreeBtn.getAttribute('aria-pressed')) !== 'true') {
      throw new Error('Expected reference_cleanup preset to select Isolated Worktree');
    }

    await dailyCommitsCard.click();
    await page.waitForTimeout(100);
    const workingTreeBtn = page
      .locator('[role="group"][aria-label="Isolation Mode"]')
      .getByRole('button', { name: /Working Tree/i });
    if ((await workingTreeBtn.getAttribute('aria-pressed')) !== 'true') {
      throw new Error('Expected daily_commits preset to select Working Tree (Guarded)');
    }
    const precheckVal = await page.locator('#routine-precheck-input').inputValue();
    if (precheckVal.trim() !== 'git status --porcelain') {
      throw new Error(
        `Expected daily_commits precheck command "git status --porcelain", got ${JSON.stringify(precheckVal)}`,
      );
    }

    await commitSafetyCard.click();
    await page.waitForTimeout(100);
    const readOnlyAuditBtn = page
      .locator('[role="group"][aria-label="Isolation Mode"]')
      .getByRole('button', { name: /Read-Only Audit/i });
    if ((await readOnlyAuditBtn.getAttribute('aria-pressed')) !== 'true') {
      throw new Error('Expected commit_safety preset to select Read-Only Audit');
    }

    await assertNoSiblingOverlap(
      presetsStrip.locator('button'),
      'Safe Background preset cards at 1366x840',
      { minCount: 3 },
    );
    await assertNoHorizontalOverflow(page, 'Routines Safe Background Presets (1366x840)', [
      '.titlebar',
      'section.routine-pane',
      '.notif-modal-dialog',
      '[data-testid="safe-background-presets"]',
      '[data-testid="safe-background-config"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '05-routines-safe-presets-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoSiblingOverlap(
      presetsStrip.locator('button'),
      'Safe Background preset cards at 960x680',
      { minCount: 3 },
    );
    await assertNoHorizontalOverflow(page, 'Routines Safe Background Presets (960x680)', [
      '.titlebar',
      'section.routine-pane',
      '.notif-modal-dialog',
      '[data-testid="safe-background-presets"]',
      '[data-testid="safe-background-config"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '06-routines-safe-presets-960x680');

    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(140);

    const closeDrawerBtn = page.locator('.notif-modal-dialog button[aria-label="Close"]');
    await assertVisibleAndClickableRect(closeDrawerBtn, 'Close Routine Editor drawer button');
    await closeDrawerBtn.click();
    await presetsStrip.waitFor({ state: 'hidden', timeout: 10_000 });

    const backFromRoutinesBtn = routinePane.getByRole('button', { name: /Back to Threads/i });
    await assertVisibleAndClickableRect(backFromRoutinesBtn, 'Routines Back to Threads button');
    await backFromRoutinesBtn.click();
    await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

    // (d) Open installed agent's chat thread, verify shell attributes, Voice Mode parity,
    // and idempotent sync_voice_turn_to_thread with zero duplicate message cards across reload.
    await openAgentByNameOrId(page, installedAgentId, INSTALLED_AGENT_NAME);
    await assertShellDataset(page, 'agents', installedAgentId);
    await configureSilentVoiceRuntime(page);

    const startVoiceBtn = page
      .locator('.agent-chat-surface button.chat-voice-mode-control[aria-label="Iniciar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(startVoiceBtn, 'AgentChatShell Voice Mode trigger');
    await startVoiceBtn.click();

    const voiceFooter = page.locator('[data-testid="voice-mode-footer-bar"]');
    await voiceFooter.waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="voice-live-status-pill"]').waitFor({
      state: 'visible',
      timeout: 10_000,
    });
    await page.locator('[data-testid="thread-voice-hero"]').waitFor({
      state: 'visible',
      timeout: 10_000,
    });

    await assertNoSiblingOverlap(
      page.locator('[data-testid="voice-call-controls"] button'),
      'Agent Voice Mode call controls at 1366x840',
      { minCount: 2 },
    );
    await assertNoHorizontalOverflow(page, 'Agent Voice Mode Active (1366x840)', [
      '.titlebar',
      'section.agent-pane',
      '.agent-chat-surface',
      '[data-testid="voice-mode-footer-bar"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '07-agent-voice-mode-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoSiblingOverlap(
      page.locator('[data-testid="voice-call-controls"] button'),
      'Agent Voice Mode call controls at 960x680',
      { minCount: 2 },
    );
    await assertNoHorizontalOverflow(page, 'Agent Voice Mode Active (960x680)', [
      '.titlebar',
      'section.agent-pane',
      '.agent-chat-surface',
      '[data-testid="voice-mode-footer-bar"]',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '08-agent-voice-mode-960x680');

    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(140);

    let boundThreadId = await voiceFooter.getAttribute('data-thread-id');
    const endVoiceBtn = page
      .locator('[data-testid="voice-call-controls"] button[aria-label="Finalizar sesión de voz"]')
      .first();
    await assertVisibleAndClickableRect(endVoiceBtn, 'Agent Voice Mode end session button');
    await endVoiceBtn.click();
    await voiceFooter.waitFor({ state: 'hidden', timeout: 10_000 });

    if (!boundThreadId || boundThreadId === 'draft' || boundThreadId.startsWith('draft-')) {
      const createdThread = await page.evaluate(async (targetAgentId) => {
        return window.__TAURI_INTERNALS__.invoke('create_agent_chat', {
          request: { agentId: targetAgentId },
        });
      }, installedAgentId);
      boundThreadId = createdThread?.id || null;
    }
    if (!boundThreadId) {
      throw new Error('Failed to obtain persisted agent threadId for sync_voice_turn_to_thread test');
    }

    const syncResults = await page.evaluate(
      async ({ threadId, voiceTurnId, userPrompt, assistantReply }) => {
        const now = Date.now();
        const payload = {
          request: {
            threadId,
            voiceTurnId,
            userPrompt,
            assistantReply,
            source: 'voice',
            createdAtUnixMs: now,
            completedAtUnixMs: now + 50,
          },
        };
        const first = await window.__TAURI_INTERNALS__.invoke('sync_voice_turn_to_thread', payload);
        const second = await window.__TAURI_INTERNALS__.invoke('sync_voice_turn_to_thread', payload);
        const thread = await window.__TAURI_INTERNALS__.invoke('load_chat_thread', {
          request: { supportedSchemaVersion: 1, threadId },
        });
        return { first, second, items: Array.isArray(thread?.items) ? thread.items : [] };
      },
      {
        threadId: boundThreadId,
        voiceTurnId: VOICE_TURN_ID,
        userPrompt: VOICE_USER_PROMPT,
        assistantReply: VOICE_ASSISTANT_REPLY,
      },
    );

    if (!syncResults.first?.ok || syncResults.first?.updated !== true) {
      throw new Error(
        `Expected first sync_voice_turn_to_thread call to persist (updated=true), got: ${JSON.stringify(syncResults.first)}`,
      );
    }
    if (!syncResults.second?.ok || syncResults.second?.updated !== false) {
      throw new Error(
        `Expected duplicate sync_voice_turn_to_thread call to be idempotent (updated=false), got: ${JSON.stringify(syncResults.second)}`,
      );
    }

    const persistedUserItems = syncResults.items.filter(
      (it) => it.kind === 'user' && it.voiceTurnId === VOICE_TURN_ID,
    );
    const persistedAssistantItems = syncResults.items.filter(
      (it) => it.kind === 'assistant' && it.voiceTurnId === VOICE_TURN_ID,
    );
    if (persistedUserItems.length !== 1 || persistedAssistantItems.length !== 1) {
      throw new Error(
        `Expected exactly 1 user and 1 assistant item for voiceTurnId=${VOICE_TURN_ID}, got user=${persistedUserItems.length} assistant=${persistedAssistantItems.length}`,
      );
    }

    // Reload UI and verify single non-duplicated message cards render inside AgentChatShell
    await page.reload({ waitUntil: 'domcontentloaded' });
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    await openAgentByNameOrId(page, installedAgentId, INSTALLED_AGENT_NAME);
    await assertShellDataset(page, 'agents', installedAgentId);

    const userMsgLocator = page.locator(
      `.agent-chat-surface .chat-turn[data-message-id="vu_${VOICE_TURN_ID}"]`,
    );
    if (!(await userMsgLocator.isVisible().catch(() => false))) {
      const railButtons = page.locator(
        `aside[aria-label="${INSTALLED_AGENT_NAME} chat history"] nav button`,
      );
      const railCount = await railButtons.count();
      for (let i = 0; i < railCount; i += 1) {
        const btn = railButtons.nth(i);
        await assertVisibleAndClickableRect(btn, `Agent chat rail tab #${i + 1}`);
        await btn.click();
        await page.waitForTimeout(200);
        if (await userMsgLocator.isVisible().catch(() => false)) {
          break;
        }
      }
    }

    await userMsgLocator.waitFor({ state: 'visible', timeout: 10_000 });
    const assistantMsgLocator = page.locator(
      `.agent-chat-surface .chat-turn[data-message-id="va_${VOICE_TURN_ID}"]`,
    );
    await assistantMsgLocator.waitFor({ state: 'visible', timeout: 10_000 });

    const userDomCount = await userMsgLocator.count();
    const assistantDomCount = await assistantMsgLocator.count();
    const userTextCount = await page
      .locator('.agent-chat-surface .chat-user-row', { hasText: VOICE_USER_PROMPT })
      .count();
    const assistantTextCount = await page
      .locator('.agent-chat-surface .chat-assistant-row', { hasText: VOICE_ASSISTANT_REPLY })
      .count();

    if (
      userDomCount !== 1 ||
      assistantDomCount !== 1 ||
      userTextCount !== 1 ||
      assistantTextCount !== 1
    ) {
      throw new Error(
        `Expected zero duplicate cards for voiceTurnId=${VOICE_TURN_ID}: userDom=${userDomCount}, assistantDom=${assistantDomCount}, userText=${userTextCount}, assistantText=${assistantTextCount}`,
      );
    }

    await assertNoHorizontalOverflow(page, 'Agent Voice Synced Thread (1366x840)', [
      '.titlebar',
      'section.agent-pane',
      '.agent-chat-surface',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '09-agent-voice-synced-thread-1366x840');

    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, 'Agent Voice Synced Thread (960x680)', [
      '.titlebar',
      'section.agent-pane',
      '.agent-chat-surface',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '10-agent-voice-synced-thread-960x680');

    if (consoleErrors.length > 0) {
      throw new Error(`Uncaught console errors during ${id}:\n${consoleErrors.join('\n')}`);
    }
    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors during ${id}:\n${pageErrors.join('\n')}`);
    }
  } finally {
    page.off('console', onConsole);
  }
}
