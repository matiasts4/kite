import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'AGENTS-ROUTINES-01',
  title: 'Verify unified Thread + Agents team band, Agent control panel, Routines surface, and 2-mode TitleBar compact/standard layout',
};

async function auditAgentViewport(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '.titlebar',
    '[data-testid="sidebar"]',
    '[data-testid="sidebar-agents-band"]',
    'section.agent-pane',
    'section.agent-editor',
    'section.agents-hub',
    'section.empty-roster-surface',
    'section.routine-pane',
  ]);

  await assertNoSiblingOverlap(
    page.locator('fieldset[aria-label="Work mode"] button'),
    `TitleBar Work mode buttons at ${tag}`,
    { minCount: 2 },
  );
  await assertNoSiblingOverlap(
    page.locator('.titlebar__trailing button'),
    `TitleBar trailing controls at ${tag}`,
    { minCount: 3 },
  );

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

  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Confirm top TitleBar shows 2 modes (Code | Thread) with Agent removed, then switch to Thread mode.
  const removedAgentModeCount = await page
    .locator('fieldset[aria-label="Work mode"] button[data-label="Agent"]')
    .count();
  if (removedAgentModeCount !== 0) {
    throw new Error(`Expected top-bar Agent mode button to be removed, found ${removedAgentModeCount}`);
  }

  const threadModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
  await assertVisibleAndClickableRect(threadModeBtn, 'TitleBar Thread mode toggle');
  if ((await threadModeBtn.getAttribute('aria-pressed')) !== 'true') {
    await threadModeBtn.click();
  }

  const pressed = await threadModeBtn.getAttribute('aria-pressed');
  if (pressed !== 'true') {
    throw new Error(`Expected Thread mode button aria-pressed="true", got ${JSON.stringify(pressed)}`);
  }

  // 2. Wait for Sidebar and fixed Agents team band, then select an agent inside unified Thread mode.
  const sidebar = page.locator('[data-testid="sidebar"]');
  await sidebar.waitFor({ state: 'visible', timeout: 15_000 });
  const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
  await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

  const firstAgentRow = agentsBand.locator('.sidebar-agent-row__select').first();
  if (await firstAgentRow.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(firstAgentRow, 'First agent row in unified Thread sidebar');
    await firstAgentRow.click();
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

  // 2a. Seed real populated approvals (Needs You work item + live thread approval mirror) in the isolated E2E profile
  // to verify layout, zero overflow, and visual polish across lateral AgentControlPanel & AgentProactiveBriefing.
  const seeded = await page.evaluate(async () => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals?.invoke) return null;
    try {
      const profiles = await internals.invoke('list_agent_profiles', {});
      const first = Array.isArray(profiles) ? profiles[0] : null;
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
              label: 'Approve plan',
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
          title: 'Add regression guard for ACP turn cancellation',
          why: 'Cancellation races when a turn settles mid-tool approval lacked an explicit end-to-end assertion.',
          ask: 'Add a focused test ensuring canceled turns clear pending live approvals cleanly.',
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
              title: 'Run targeted Cargo test suite',
              detail: 'cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code agent_items::',
              risk: 'command',
              impact: 'Verifies agent work item persistence and approval resolution.',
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
  });

  if (seeded?.itemId) {
    try {
      // Verify Teammate Inbox strip is completely removed from Agents (S6)
      const inboxCount = await page.locator('.agent-inbox-strip').count();
      if (inboxCount > 0) {
        throw new Error(`Expected Teammate inbox strip to be removed from Agents, found ${inboxCount}`);
      }

      await page.locator('[data-testid="control-panel-live-approval"]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
      await page.locator(`[data-testid="agent-work-item-${seeded.itemId}"]`).waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(240);

      // Ensure briefing bar starts collapsed for minimized capsule capture (draft chats auto-expand)
      const briefingToggle = page.locator('[data-testid="agent-proactive-briefing-toggle"]');
      const wasExpanded = (await briefingToggle.getAttribute('aria-expanded').catch(() => null)) === 'true';
      if (wasExpanded) {
        await briefingToggle.click();
        await page.waitForTimeout(140);
      }

      await assertNoHorizontalOverflow(page, 'Agent Populated Approvals & Minimized Capsule (1366x840)', [
        '.agent-control-panel',
        'section.agent-pane',
      ]);
      await captureArtifactScreenshot(page, artifactsDir, '01a-agent-approvals-populated-1366x840');

      // Expand center proactive briefing to inspect editorial Proposal & Needs You spotlight cards
      if (await briefingToggle.isVisible().catch(() => false)) {
        await briefingToggle.click();
        await page.waitForTimeout(180);
        await assertNoHorizontalOverflow(page, 'Agent Expanded Center Proposals (1366x840)', [
          '.agent-control-panel',
          '[data-testid="agent-proactive-briefing"]',
          'section.agent-pane',
        ]);
        await captureArtifactScreenshot(page, artifactsDir, '01a1-agent-briefing-expanded-1366x840');
        await briefingToggle.click();
        await page.waitForTimeout(120);
      }

      // Inspect approval item in AgentProposalDetailView inside the lateral panel
      const seededCard = page.locator(`[data-testid="agent-work-item-${seeded.itemId}"]`);
      if (await seededCard.isVisible().catch(() => false)) {
        await seededCard.click();
        await page.locator('[data-testid="agent-proposal-detail-item"]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(160);
        await assertNoHorizontalOverflow(page, 'Agent Approval Detail View (1366x840)', [
          '.agent-control-panel',
          '[data-testid="agent-proposal-detail"]',
          'section.agent-pane',
        ]);
        await captureArtifactScreenshot(page, artifactsDir, '01a2-agent-approval-detail-1366x840');
        const backBtn = page.locator('[data-testid="agent-proposal-detail"] button[aria-label="Back to list"]');
        if (await backBtn.isVisible().catch(() => false)) {
          await backBtn.click();
          await page.waitForTimeout(100);
        }
      }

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
      const custNav = settingsDialog.locator('button[data-settings-nav="customizations"]');
      await custNav.click();
      const custPane = settingsDialog.locator('section.application-settings-pane[data-settings-tab="customizations"]');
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
      await settingsDialog.locator('button[data-settings-nav="customizations"]').click();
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
    await page.locator('.agent-face-tabs').waitFor({ state: 'visible', timeout: 5_000 });
    await page.locator('.agent-settings').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(140);
    await assertNoHorizontalOverflow(page, 'Agent Edit tabs (1366x840)', [
      '.agent-face-tabs',
      '.agent-settings',
      'section.agent-pane',
    ]);
    await captureArtifactScreenshot(page, artifactsDir, '01d-agent-edit-tabs-1366x840');
    const backToChatBtn = page.locator('section.agent-pane button[aria-label="Back to chat"]');
    await assertVisibleAndClickableRect(backToChatBtn, 'Agent Back to chat button');
    await backToChatBtn.click();
    await page.waitForTimeout(140);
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
    '.titlebar',
    '[data-testid="sidebar"]',
    'section.agents-hub',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01e-agents-hub-roster-1366x840');

  const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
  const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
  await assertVisibleAndClickableRect(templatesTab, 'Agents Hub Templates tab');
  await templatesTab.click();
  await agentsHub.locator('.agent-templates-gallery').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(140);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Templates (1366x840)', [
    '.titlebar',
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
    '.titlebar',
    'section.agents-hub',
    '.agents-hub__engine-grid',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '01g-agents-hub-environment-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Agents Workspace Hub Environment Compact (960x680)', [
    '.titlebar',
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
    '.titlebar',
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
    '.titlebar',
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
  await assertVisibleAndClickableRect(seededSwitch, 'Seeded routine toggle switch');
  const initialChecked = await seededSwitch.getAttribute('aria-checked');
  await seededSwitch.click();
  await page.waitForFunction(
    (expected) => {
      const sw = document.querySelector('section.routine-pane [role="switch"]');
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
      const sw = document.querySelector('section.routine-pane [role="switch"]');
      return sw && sw.getAttribute('aria-checked') === expected;
    },
    initialChecked,
    { timeout: 10_000 },
  );

  await captureArtifactScreenshot(page, artifactsDir, '02-routines-1366x840');

  // Verify compact viewport layout inside Routines (960x680) without overlap or overflow.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Routines surface (960x680)', [
    '.titlebar',
    'section.routine-pane',
  ]);
  await assertNoSiblingOverlap(
    routinePane.locator('.routine-triage-bar > *'),
    'Routines triage bar controls at 960x680',
    { minCount: 2 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '03-routines-compact-960x680');

  // Verify TitleBar mode switch exits Routines immediately.
  const codeModeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Code"]');
  await codeModeBtn.click();
  await routinePane.waitFor({ state: 'detached', timeout: 10_000 });

  // Return to Thread -> open Routines -> verify Back button returns to Threads.
  await threadModeBtn.click();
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
