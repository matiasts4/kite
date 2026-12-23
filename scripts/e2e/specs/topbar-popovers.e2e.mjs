import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';

export const meta = {
  id: 'TOPBAR-POPOVERS-01',
  title: 'Verify upward bottom-StatusBar popovers (Notifications, Quotas, Resources, Updates) & cluster layout across 1366x840 and 960x680',
};

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

async function assertDialogClean(page, dialogLocator, label) {
  await dialogLocator.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(220);

  const metrics = await dialogLocator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollW: el.scrollWidth,
      clientW: el.clientWidth,
      borderRadius: cs.borderRadius,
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
      `Popover "${label}" clips outside viewport: rect=(${metrics.left.toFixed(1)},${metrics.top.toFixed(1)}..${metrics.right.toFixed(1)},${metrics.bottom.toFixed(1)}) viewport=${metrics.vw}x${metrics.vh}`
    );
  }

  if (metrics.scrollW > metrics.clientW + 2) {
    throw new Error(
      `Popover "${label}" overflows horizontally: scrollWidth=${metrics.scrollW} > clientWidth=${metrics.clientW}`
    );
  }

  if (EMOJI_RE.test(metrics.text)) {
    throw new Error(`Unexpected emoji glyph detected inside "${label}"`);
  }
}

async function assertOpensUpwardAboveStatusBar(page, dialogLocator, label) {
  const dialogBox = await dialogLocator.boundingBox();
  const statusBarBox = await page.locator('[data-testid="workspace-status-bar"]').boundingBox();
  if (dialogBox && statusBarBox && dialogBox.y + dialogBox.height > statusBarBox.y + 4) {
    throw new Error(
      `Expected ${label} to open upward above StatusBar: popoverBottom=${(dialogBox.y + dialogBox.height).toFixed(1)} statusBarTop=${statusBarBox.y.toFixed(1)}`,
    );
  }
}

async function assertStatusBarClusterLayout(page, label) {
  const layout = await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="workspace-status-bar"]');
    if (!bar) return { error: 'Missing [data-testid="workspace-status-bar"]' };
    const leftCluster = bar.querySelector('.kite-statusbar__left-cluster');
    const rightCluster = bar.querySelector('.kite-statusbar__right-cluster');
    if (!leftCluster || !rightCluster) {
      return {
        error: `Missing StatusBar clusters: left=${Boolean(leftCluster)} right=${Boolean(rightCluster)}`,
      };
    }
    const bell = rightCluster.querySelector('button.notification-bell');
    const operatorOrb = rightCluster.querySelector('[data-testid="operator-toggle"]');
    const quotas = rightCluster.querySelector('[data-zone="quotas"]');
    const telemetry = rightCluster.querySelector('[data-zone="telemetry"]');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    return {
      vw: window.innerWidth,
      barScrollW: bar.scrollWidth,
      barClientW: bar.clientWidth,
      bar: rect(bar),
      leftCluster: rect(leftCluster),
      rightCluster: rect(rightCluster),
      bellInRight: Boolean(bell),
      operatorInRight: Boolean(operatorOrb),
      quotas: rect(quotas),
      telemetry: rect(telemetry),
    };
  });

  if (layout.error) {
    throw new Error(`[${label}] ${layout.error}`);
  }
  if (layout.barScrollW > layout.barClientW + 2) {
    throw new Error(
      `[${label}] StatusBar overflows horizontally: scrollWidth=${layout.barScrollW} > clientWidth=${layout.barClientW}`,
    );
  }
  if (!layout.bellInRight || !layout.operatorInRight) {
    throw new Error(
      `[${label}] Expected button.notification-bell and [data-testid="operator-toggle"] inside .kite-statusbar__right-cluster (bell=${layout.bellInRight}, operator=${layout.operatorInRight})`,
    );
  }
  if (!layout.quotas || layout.quotas.width < 2 || !layout.telemetry || layout.telemetry.width < 2) {
    throw new Error(
      `[${label}] Expected both [data-zone="quotas"] and [data-zone="telemetry"] visible inside .kite-statusbar__right-cluster, got quotas=${JSON.stringify(layout.quotas)} telemetry=${JSON.stringify(layout.telemetry)}`,
    );
  }
  if (layout.rightCluster.left < layout.leftCluster.right - 1) {
    throw new Error(
      `[${label}] StatusBar right cluster overlaps left cluster: left.right=${layout.leftCluster.right.toFixed(1)} right.left=${layout.rightCluster.left.toFixed(1)}`,
    );
  }
  if (layout.rightCluster.left <= layout.vw * 0.35) {
    throw new Error(
      `[${label}] Expected StatusBar right cluster on right half (>35% vw=${(layout.vw * 0.35).toFixed(1)}), got left=${layout.rightCluster.left.toFixed(1)}`,
    );
  }
}

async function assertContextSubPanelReachable(page, resourceDialog, panelTestId, label) {
  const scrollContainer = resourceDialog.locator('.system-resource-popover__scroll');
  const rail = resourceDialog.locator('[data-testid="ctx-subtab-rail"]');
  const panel = resourceDialog.locator(`[data-testid="${panelTestId}"]`);

  await rail.waitFor({ state: 'visible', timeout: 5_000 });
  await panel.waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(160);

  const check = await scrollContainer.evaluate(
    (sc, targetTestId) => {
      const scRect = sc.getBoundingClientRect();
      const railEl = sc.querySelector('[data-testid="ctx-subtab-rail"]');
      const panelEl = sc.querySelector(`[data-testid="${targetTestId}"]`);
      if (!railEl || !panelEl) {
        return { error: `Missing rail or panel (${targetTestId})` };
      }
      const railRect = railEl.getBoundingClientRect();
      const panelRect = panelEl.getBoundingClientRect();
      const visibleTop = Math.max(panelRect.top, scRect.top);
      const visibleBottom = Math.min(panelRect.bottom, scRect.bottom);
      const visibleHeight = Math.max(0, visibleBottom - visibleTop);

      // Guard against overflow: hidden flex-shrink clipping on ancestors inside scroll viewport
      let clippingAncestor = null;
      let cur = panelEl.parentElement;
      while (cur && cur !== sc) {
        const cs = window.getComputedStyle(cur);
        if (
          (cs.overflowY === 'hidden' || cs.overflow === 'hidden') &&
          cur.scrollHeight > cur.clientHeight + 2
        ) {
          clippingAncestor = {
            className: cur.className,
            scrollHeight: cur.scrollHeight,
            clientHeight: cur.clientHeight,
          };
          break;
        }
        cur = cur.parentElement;
      }

      const canScroll = sc.scrollHeight > sc.clientHeight + 4;
      let scrolledDelta = 0;
      let footerVisibleAfterScroll = true;
      const footerEl = sc.querySelector('[data-testid="ctx-footer-meta"]');
      if (canScroll) {
        sc.scrollTop = sc.scrollHeight;
        scrolledDelta = sc.scrollTop;
        if (footerEl) {
          const fRect = footerEl.getBoundingClientRect();
          footerVisibleAfterScroll = fRect.top < scRect.bottom + 2 && fRect.bottom > scRect.top - 2;
        }
        sc.scrollTop = 0;
      }

      return {
        railOffsetFromTop: railRect.top - scRect.top,
        panelHeight: panelRect.height,
        visibleHeight,
        scrollHeight: sc.scrollHeight,
        clientHeight: sc.clientHeight,
        canScroll,
        scrolledDelta,
        footerVisibleAfterScroll,
        clippingAncestor,
      };
    },
    panelTestId
  );

  if (check.error) {
    throw new Error(`[${label}] ${check.error}`);
  }
  if (check.clippingAncestor) {
    throw new Error(
      `[${label}] Ancestor clips panel vertically via overflow:hidden: ${JSON.stringify(check.clippingAncestor)}`
    );
  }
  if (check.railOffsetFromTop > 96) {
    throw new Error(
      `[${label}] Expected Context sub-tab rail near top of scroll viewport (<=96px), got ${check.railOffsetFromTop.toFixed(1)}px`
    );
  }
  const minVisible = Math.min(check.panelHeight, 120);
  if (check.visibleHeight < minVisible - 2) {
    throw new Error(
      `[${label}] Sub-panel "${panelTestId}" is clipped above the fold: visibleHeight=${check.visibleHeight.toFixed(1)}px panelHeight=${check.panelHeight.toFixed(1)}px`
    );
  }
  if (check.canScroll && check.scrolledDelta <= 0) {
    throw new Error(
      `[${label}] Scroll viewport overflows (${check.scrollHeight} > ${check.clientHeight}) but failed to scroll`
    );
  }
  if (!check.footerVisibleAfterScroll) {
    throw new Error(`[${label}] Footer metadata unreachable even after scrolling to bottom`);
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

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(350);
  await assertFullHeightShellChrome(page, 'TOPBAR-POPOVERS-01 (1366x840)');
  await assertStatusBarClusterLayout(page, 'StatusBar clusters (1366x840)');

  // Wait for SystemResourceBadge initial telemetry poll (2.5s deferred on startup)
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="system-resource-ram-value"]');
      return Boolean(el && el.textContent && !el.textContent.includes('--'));
    },
    null,
    { timeout: 15_000 }
  );

  // 1. System Resource Monitor — Overview, RAM, CPU tabs at 1366x840
  const resourceBadge = page.locator('[data-testid="system-resource-badge"]');
  await assertVisibleAndClickableRect(resourceBadge, 'System Resource Badge');
  await resourceBadge.click();

  const resourceDialog = page.locator('.system-resource-popover[role="dialog"]');
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Overview (1366x840)');
  await assertOpensUpwardAboveStatusBar(page, resourceDialog, 'SystemResourcePopover (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '01-resource-overview-1366x840');

  const ramTab = resourceDialog.getByRole('tab', { name: 'RAM' });
  await assertVisibleAndClickableRect(ramTab, 'Resource Monitor RAM tab');
  await ramTab.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover RAM (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '02-resource-ram-1366x840');

  const cpuTab = resourceDialog.getByRole('tab', { name: 'CPU' });
  await assertVisibleAndClickableRect(cpuTab, 'Resource Monitor CPU tab');
  await cpuTab.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover CPU (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '03-resource-cpu-1366x840');

  const diskTab = resourceDialog.getByRole('tab', { name: 'Disk' });
  await assertVisibleAndClickableRect(diskTab, 'Resource Monitor Disk tab');
  await diskTab.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Disk (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '03a-resource-disk-1366x840');

  const contextTab = resourceDialog.getByRole('tab', { name: 'Context' });
  await assertVisibleAndClickableRect(contextTab, 'Resource Monitor Context tab');
  await contextTab.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Context (1366x840)');
  const sessionSubTab = resourceDialog.getByRole('tab', { name: /^(Session|Sesión)$/i });
  if (await sessionSubTab.isVisible().catch(() => false)) {
    await assertContextSubPanelReachable(
      page,
      resourceDialog,
      'ctx-panel-session',
      'Context Session sub-tab (1366x840)'
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03b-resource-context-1366x840');

  const engineSubTab = resourceDialog.getByRole('tab', { name: /^(Engine|Motor)$/i });
  if (await engineSubTab.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(engineSubTab, 'Resource Monitor Context Engine sub-tab');
    await engineSubTab.click();
    await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Context Engine (1366x840)');
    await assertContextSubPanelReachable(
      page,
      resourceDialog,
      'ctx-panel-engine',
      'Context Engine sub-tab (1366x840)'
    );
    await captureArtifactScreenshot(page, artifactsDir, '03c-resource-context-engine-1366x840');
  }

  const modelsSubTab = resourceDialog.getByRole('tab', { name: /^(Models & Agents|Modelos y agentes)$/i });
  if (await modelsSubTab.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(modelsSubTab, 'Resource Monitor Context Models sub-tab');
    await modelsSubTab.click();
    await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Context Models (1366x840)');
    await assertContextSubPanelReachable(
      page,
      resourceDialog,
      'ctx-panel-models',
      'Context Models sub-tab (1366x840)'
    );
    await captureArtifactScreenshot(page, artifactsDir, '03d-resource-context-models-1366x840');
  }

  const auditsSubTab = resourceDialog.getByRole('tab', { name: /^(Audits & QA|Auditorías y QA)$/i });
  if (await auditsSubTab.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(auditsSubTab, 'Resource Monitor Context Audits sub-tab');
    await auditsSubTab.click();
    await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Context Audits (1366x840)');
    await assertContextSubPanelReachable(
      page,
      resourceDialog,
      'ctx-panel-audits',
      'Context Audits sub-tab (1366x840)'
    );
    await captureArtifactScreenshot(page, artifactsDir, '03e-resource-context-audits-1366x840');
  }

  await page.keyboard.press('Escape');
  await resourceDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  // 2. Subscription Quota Monitor at 1366x840 (opens upward from bottom StatusBar)
  const quotaBadge = page.locator('.subscription-quota-badge').first();
  await assertVisibleAndClickableRect(quotaBadge, 'Subscription Quota Badge');
  await quotaBadge.click();

  const quotaDialog = page.locator('.subscription-quota-popover[role="dialog"]');
  await assertDialogClean(page, quotaDialog, 'SubscriptionQuotaPopover (1366x840)');
  await assertOpensUpwardAboveStatusBar(page, quotaDialog, 'SubscriptionQuotaPopover (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '04-quota-popover-1366x840');

  // 2b. Quota Consumption & Agent Attribution Modal opened from popover footer (1366x840)
  const usageFooterBtn = quotaDialog.locator('[data-testid="quota-popover-usage-btn"]');
  await assertVisibleAndClickableRect(usageFooterBtn, 'Quota Popover Usage & Agents button');
  await usageFooterBtn.click();

  const usageModal = page.locator('[data-testid="usage-dashboard-modal"]');
  await assertDialogClean(page, usageModal, 'UsageDashboardModal Overview (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '04b-usage-overview-1366x840');

  const usageAgentsTab = usageModal.locator('[data-testid="usage-tab-btn-agents"]');
  await assertVisibleAndClickableRect(usageAgentsTab, 'UsageDashboardModal Agents tab');
  await usageAgentsTab.click();
  await assertDialogClean(page, usageModal, 'UsageDashboardModal Agents (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '04c-usage-agents-1366x840');

  const usageThreadsTab = usageModal.locator('[data-testid="usage-tab-btn-threads"]');
  await assertVisibleAndClickableRect(usageThreadsTab, 'UsageDashboardModal Conversations tab');
  await usageThreadsTab.click();
  await assertDialogClean(page, usageModal, 'UsageDashboardModal Conversations (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '04d-usage-threads-1366x840');

  await page.keyboard.press('Escape');
  await usageModal.waitFor({ state: 'hidden', timeout: 5_000 });

  // 3. Notifications Popover at 1366x840 (opens upward from bottom-right StatusBar)
  const notifBell = page.locator('[data-testid="workspace-status-bar"] .kite-statusbar__right-cluster button.notification-bell');
  await assertVisibleAndClickableRect(notifBell, 'Notification Bell');
  await notifBell.click();

  const notifDialog = page.locator('.notification-center--popover[role="dialog"]');
  await assertDialogClean(page, notifDialog, 'AppNotificationsPopover (1366x840)');
  await assertOpensUpwardAboveStatusBar(page, notifDialog, 'AppNotificationsPopover (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '05-notifications-popover-1366x840');

  await page.keyboard.press('Escape');
  await notifDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  // 3b. Hosts & SSH Popover at 1366x840 (opens upward from bottom-right StatusBar)
  const hostsBtn = page.locator('[data-testid="statusbar-host-segment"]');
  await assertVisibleAndClickableRect(hostsBtn, 'StatusBar Host Segment');
  await hostsBtn.click();

  const hostsDialog = page.locator('[data-testid="statusbar-hosts-popover"]');
  await assertDialogClean(page, hostsDialog, 'StatusBarHostsPopover (1366x840)');
  await assertOpensUpwardAboveStatusBar(page, hostsDialog, 'StatusBarHostsPopover (1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '05a-hosts-popover-1366x840');

  await page.keyboard.press('Escape');
  await hostsDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  // Confirm retired Floating Terminal button is not rendered in the StatusBar
  const floatTermCount = await page.locator('[data-testid="statusbar-floating-terminal-btn"]').count();
  if (floatTermCount !== 0) {
    throw new Error(`Expected Floating Terminal button to be removed from StatusBar, found ${floatTermCount}`);
  }

  // 4. Agent Updates Popover (when outdated engines exist on host)
  const updatesBadge = page.locator('[data-agent-updates-badge]');
  if (await updatesBadge.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(updatesBadge, 'Agent Updates Badge');
    await updatesBadge.click();
    const updatesDialog = page.locator('.agent-updates-popover[role="dialog"]');
    await assertDialogClean(page, updatesDialog, 'AgentUpdatesPopover (1366x840)');
    const autoUpdateSwitch = updatesDialog.locator('[data-testid="agent-updates-auto-switch"]');
    await assertVisibleAndClickableRect(autoUpdateSwitch, 'AgentUpdatesPopover Auto-update switch');
    await captureArtifactScreenshot(page, artifactsDir, '06-updates-popover-1366x840');
    await page.keyboard.press('Escape');
    await updatesDialog.waitFor({ state: 'hidden', timeout: 5_000 });
  }

  // 5. Compact 960x680 geometry checks
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await assertFullHeightShellChrome(page, 'TOPBAR-POPOVERS-01 (960x680)');
  await assertStatusBarClusterLayout(page, 'StatusBar clusters (960x680)');
  await assertNoHorizontalOverflow(page, 'Compact 960x680 Shell Chrome & StatusBar', [
    '[data-testid="workbench-tab-strip"], .chat-thread-header, [data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
  ]);

  await assertVisibleAndClickableRect(resourceBadge, 'System Resource Badge (960x680)');
  await resourceBadge.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover (960x680)');
  await assertOpensUpwardAboveStatusBar(page, resourceDialog, 'SystemResourcePopover (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '07-resource-compact-960x680');
  const contextTabCompact = resourceDialog.getByRole('tab', { name: 'Context' });
  await assertVisibleAndClickableRect(contextTabCompact, 'Resource Monitor Context tab (960x680)');
  await contextTabCompact.click();
  await assertDialogClean(page, resourceDialog, 'SystemResourcePopover Context (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '07b-resource-context-compact-960x680');
  await page.keyboard.press('Escape');
  await resourceDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  await assertVisibleAndClickableRect(quotaBadge, 'Subscription Quota Badge (960x680)');
  await quotaBadge.click();
  await assertDialogClean(page, quotaDialog, 'SubscriptionQuotaPopover (960x680)');
  await assertOpensUpwardAboveStatusBar(page, quotaDialog, 'SubscriptionQuotaPopover (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '08-quota-compact-960x680');

  await assertVisibleAndClickableRect(usageFooterBtn, 'Quota Popover Usage & Agents button (960x680)');
  await usageFooterBtn.click();
  await assertDialogClean(page, usageModal, 'UsageDashboardModal (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '08b-usage-compact-960x680');
  await page.keyboard.press('Escape');
  await usageModal.waitFor({ state: 'hidden', timeout: 5_000 });

  await assertVisibleAndClickableRect(notifBell, 'Notification Bell (960x680)');
  await notifBell.click();
  await assertDialogClean(page, notifDialog, 'AppNotificationsPopover (960x680)');
  await assertOpensUpwardAboveStatusBar(page, notifDialog, 'AppNotificationsPopover (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '09-notifications-compact-960x680');
  await page.keyboard.press('Escape');
  await notifDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  await assertVisibleAndClickableRect(hostsBtn, 'StatusBar Host Segment (960x680)');
  await hostsBtn.click();
  await assertDialogClean(page, hostsDialog, 'StatusBarHostsPopover (960x680)');
  await assertOpensUpwardAboveStatusBar(page, hostsDialog, 'StatusBarHostsPopover (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '09a-hosts-compact-960x680');
  await page.keyboard.press('Escape');
  await hostsDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during TOPBAR-POPOVERS-01:\n${pageErrors.join('\n')}`);
  }
}
