import http from 'node:http';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';

export const meta = {
  id: 'BROWSER-AGENT-01',
  title:
    'Verify native WebView2 CDP snapshots, kite-ctx reuse, multi-tab agent takeover/resume, local server discovery, and compact layout',
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, { rules: [] });
  },
};

const TEST_PAGE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Kite E2E Browser Target</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 24px; background: #101218; color: #f4f6fb; }
      header, nav, main { padding: 12px; margin-bottom: 12px; border: 1px solid #2a3140; border-radius: 8px; }
      button { padding: 8px 14px; border-radius: 8px; border: 1px solid #5c8fff; background: #1f2b44; color: #fff; cursor: pointer; }
    </style>
  </head>
  <body>
    <header role="banner"><strong>Kite Target Header</strong></header>
    <nav role="navigation"><a href="#overview">Overview</a> | <a href="#settings">Settings</a></nav>
    <main role="main">
      <h1>Kite E2E Browser Target</h1>
      <p>Counter value: <span id="count">0</span></p>
      <label for="note-input">Note</label>
      <input id="note-input" aria-label="Note" placeholder="Type a note" />
      <div id="inc-wrap" style="cursor: pointer; display: inline-block;">
        <button id="inc-btn" type="button">Increment Counter</button>
      </div>
    </main>
    <script>
      let count = 0;
      document.getElementById('inc-btn').addEventListener('click', () => {
        count += 1;
        document.getElementById('count').textContent = String(count);
      });
    </script>
  </body>
</html>`;

const CANDIDATE_DEV_PORTS = [4173, 4321, 5174, 5175, 5500, 8081, 8888, 3001];

async function startLocalTargetServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(TEST_PAGE_HTML);
  });

  for (const port of CANDIDATE_DEV_PORTS) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(port, '127.0.0.1');
      });
      return { server, port, url: `http://127.0.0.1:${port}/` };
    } catch {
      // Try next common dev port.
    }
  }

  throw new Error('Could not bind any candidate localhost dev port for browser-agent E2E target.');
}

async function openBrowserRightDockTab(page) {
  const browserTabSelect = page.locator('.side-panel-tab[data-kind="browser"] button.side-panel-tab__select');
  if (await browserTabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
    return;
  }

  const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
  await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
  const dockAside = page.locator('[data-testid="app-browser-sidebar"]');
  const toggleSelected = await toggleBtn.evaluate((el) =>
    el.classList.contains('chrome-button--selected') || el.getAttribute('aria-pressed') === 'true'
  );
  if (!toggleSelected && !(await dockAside.isVisible().catch(() => false))) {
    await toggleBtn.click();
  }
  await dockAside.waitFor({ state: 'visible', timeout: 25_000 });

  if (await browserTabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
    return;
  }

  const newTabBtn = dockAside.locator('button[aria-label="New tab"]').first();
  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const browserItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Browser$/ }) })
    .first();
  await assertVisibleAndClickableRect(browserItem, 'RightDock New tab -> Browser menu item');
  await browserItem.click();

  await browserTabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await browserTabSelect.getAttribute('aria-selected')) !== 'true') {
    await assertVisibleAndClickableRect(browserTabSelect, 'RightDock Browser tab');
    await browserTabSelect.click();
  }
}

async function invokeBrowserAgent(page, payload) {
  return page.evaluate(async (req) => {
    const internals = window.__TAURI_INTERNALS__;
    return internals.invoke('browser_agent_action', {
      request: { supportedSchemaVersion: 1, ...req },
    });
  }, payload);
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
  const target = await startLocalTargetServer();
  let openedSurfaceId = null;

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    // 1. Open RightDock -> Browser tab and verify clean start surface + zero overflow.
    await openBrowserRightDockTab(page);
    const browserPane = page.locator('[data-testid="app-browser-pane"]');
    await browserPane.waitFor({ state: 'visible', timeout: 15_000 });
    await assertNoHorizontalOverflow(page, 'BrowserView start screen 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '01-browser-start-1366x840');

    // 2. Verify Local Dev Servers discovery popover detects our live loopback server.
    const serversBtn = page.locator('[data-testid="browser-local-servers-btn"]');
    await assertVisibleAndClickableRect(serversBtn, 'Browser Local Servers toolbar button');
    await serversBtn.click();

    const serversPopover = page.locator('[data-testid="browser-servers-popover"]');
    await serversPopover.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForFunction(
      (port) => {
        const pop = document.querySelector('[data-testid="browser-servers-popover"]');
        return Boolean(pop && pop.textContent && pop.textContent.includes(`:${port}`));
      },
      target.port,
      { timeout: 12_000, polling: 150 },
    );
    await captureArtifactScreenshot(page, artifactsDir, '02-browser-local-servers-1366x840');
    await serversBtn.click();
    await serversPopover.waitFor({ state: 'hidden', timeout: 5_000 });

    // 3. Drive real in-process WebView2 COM CDP via browser_agent_action:
    //    Default background=false auto-reveals live inside RightDock; 1-turn open waits for load + snapshot + availableRecipes + hostFacts.
    const openRes = await invokeBrowserAgent(page, {
      action: 'open',
      url: target.url,
      waitUntil: 'load',
      includeSnapshot: true,
      mode: 'auto',
      threadId: 'e2e-browser-thread',
      sessionId: 'e2e-browser-sess',
    });
    if (!openRes?.ok || !openRes?.surfaceId) {
      throw new Error(`Expected browser_agent_action open ok=true, got: ${JSON.stringify(openRes)}`);
    }
    if (!Array.isArray(openRes?.availableRecipes)) {
      throw new Error(`Expected openRes.availableRecipes array, got: ${JSON.stringify(openRes)}`);
    }
    if (!openRes?.hostFacts?.visitedOrigins?.some((o) => String(o).includes(String(target.port)))) {
      throw new Error(`Expected openRes.hostFacts.visitedOrigins to include localhost:${target.port}, got: ${JSON.stringify(openRes?.hostFacts)}`);
    }
    if (!openRes?.snapshot?.ok || typeof openRes?.snapshot?.snapshot !== 'string' || !openRes.snapshot.snapshot.includes('Increment Counter')) {
      throw new Error(`Expected 1-turn open snapshot to contain "Increment Counter", got: ${JSON.stringify(openRes?.snapshot)}`);
    }
    if (openRes.snapshot.snapshot.includes('clickable "Increment Counter"')) {
      throw new Error(`Expected zero duplicate clickable ghost nodes for Increment Counter, got:\n${openRes.snapshot.snapshot}`);
    }
    openedSurfaceId = openRes.surfaceId;

    // Second identical snapshot must return an unchanged_stub via kite-ctx BrowserReadCache!
    const snap2 = await invokeBrowserAgent(page, {
      action: 'snapshot',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      mode: 'auto',
    });
    if (!snap2?.ok || snap2?.outcome !== 'unchanged_stub') {
      throw new Error(`Expected unchanged_stub on identical re-snapshot, got: ${JSON.stringify(snap2)}`);
    }

    // Passing snake_case `surface_id` must reuse the exact same tab without cloning a duplicate surface.
    const reuseRes = await invokeBrowserAgent(page, {
      action: 'open',
      surface_id: openedSurfaceId,
      url: `${target.url}?reuse=1`,
      waitUntil: 'load',
      includeSnapshot: false,
      threadId: 'e2e-browser-thread',
      sessionId: 'e2e-browser-sess',
    });
    if (!reuseRes?.ok || reuseRes?.surfaceId !== openedSurfaceId) {
      throw new Error(`Expected snake_case surface_id reuse of ${openedSurfaceId}, got: ${JSON.stringify(reuseRes)}`);
    }

    // 4. Verify reveal auto-attached inside RightDock (never fullscreen), zero extra top/bottom chrome rows,
    //    edge-glow class applied, and Cost Strip collapsed by default (toggled open/closed via `$`).
    const takeoverBtnEarly = page.locator('[data-testid="browser-takeover-btn"]');
    await takeoverBtnEarly.waitFor({ state: 'visible', timeout: 10_000 });
    if ((await page.locator('[data-testid="browser-agent-banner"]').count()) !== 0) {
      throw new Error('Expected top browser-agent-banner row to be removed');
    }
    if ((await page.locator('[data-testid="browser-agent-control-dock"]').count()) !== 0) {
      throw new Error('Expected no external bottom browser-agent-control-dock bar outside browser');
    }
    const anchorBox = await page.locator('.browser-runtime__anchor').boundingBox();
    if (!anchorBox || anchorBox.x < 350 || anchorBox.width >= 1100) {
      throw new Error(`Expected RightDock-bounded browser anchor, got: ${JSON.stringify(anchorBox)}`);
    }
    await assertVisibleAndClickableRect(
      page.locator('fieldset[aria-label="Work mode"]'),
      'Main Work mode toggle while browser is active'
    );

    const agentTabBtn = page.locator(`[data-testid="browser-tab-${openedSurfaceId}"]`);
    await assertVisibleAndClickableRect(agentTabBtn, 'Multi-tab bar agent tab');
    await agentTabBtn.click();

    const costStrip = page.locator('[data-testid="browser-cost-strip"]');
    if (await costStrip.isVisible().catch(() => false)) {
      throw new Error('Expected BrowserCostStrip to start collapsed by default');
    }
    await assertNoHorizontalOverflow(page, 'BrowserView agent active 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '03-browser-agent-active-1366x840');

    const costToggleBtn = page.locator('[data-testid="browser-cost-toggle-btn"]');
    await assertVisibleAndClickableRect(costToggleBtn, 'Cost telemetry toggle button');
    await costToggleBtn.click();
    await costStrip.waitFor({ state: 'visible', timeout: 10_000 });
    await costToggleBtn.click();
    await costStrip.waitFor({ state: 'hidden', timeout: 5_000 });

    // 5. Execute a real batched interaction with autoSaveIntent, then replay at 0 LLM tokens, then test interactive eval approval.
    const batchRes = await invokeBrowserAgent(page, {
      action: 'batch',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      autoSaveIntent: 'increment_counter',
      steps: [
        { op: 'fill', selector: '#note-input', value: 'Smoke Note' },
        { op: 'click', selector: '#inc-btn' },
        { op: 'assert_text', text: 'Kite E2E Browser Target' },
      ],
      includeSnapshot: true,
    });
    if (!batchRes?.ok || !batchRes?.savedRecipeKey) {
      throw new Error(`Expected batched CDP flow + autoSaveIntent savedRecipeKey, got: ${JSON.stringify(batchRes)}`);
    }

    const replayRes = await invokeBrowserAgent(page, {
      action: 'replay',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      intent: 'increment_counter',
    });
    if (!replayRes?.ok) {
      throw new Error(`Expected recipe replay to pass, got: ${JSON.stringify(replayRes)}`);
    }

    const verifyCountAct = await invokeBrowserAgent(page, {
      action: 'act',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      step: { op: 'assert_text', text: 'Counter value: 2' },
    });
    if (!verifyCountAct?.ok) {
      throw new Error(`Expected counter value to be 2 after batch+replay, got: ${JSON.stringify(verifyCountAct)}`);
    }

    // 5b. Test interactive js_eval approval workflow in BrowserApprovalBanner (Allow Once).
    const evalPromise = invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: 'document.title',
      waitForApproval: true,
    });
    const approvalBanner = page.locator('[data-testid="browser-approval-banner"]');
    await approvalBanner.waitFor({ state: 'visible', timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'BrowserView approval banner 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '04-browser-approval-banner-1366x840');
    const allowOnceBtn = page.locator('[data-testid="browser-approval-allow-once"]');
    await assertVisibleAndClickableRect(allowOnceBtn, 'Approval Allow Once button');
    await allowOnceBtn.click();
    const evalRes = await evalPromise;
    if (!evalRes?.ok || evalRes?.value !== 'Kite E2E Browser Target') {
      throw new Error(`Expected approved eval to return document.title, got: ${JSON.stringify(evalRes)}`);
    }
    await approvalBanner.waitFor({ state: 'hidden', timeout: 5_000 });

    // 5c. Inspect Shadow-DOM soft aura, input shield, bottom-center floating Stop pill, and cursor via eval,
    //     prove user input on #inc-btn is intercepted while agent act passes through transparently,
    //     and confirm agent screenshot hides & restores overlay cleanly.
    const overlayEvalRes = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: `(() => {
        const h = document.getElementById("kite-agent-activity-overlay");
        const sr = h && h.shadowRoot ? h.shadowRoot : null;
        const aura = sr ? sr.getElementById("kite-edge-aura") : null;
        const shield = sr ? sr.getElementById("kite-input-shield") : null;
        const stopPill = sr ? sr.getElementById("kite-stop-pill") : null;
        const stopBtn = sr ? sr.getElementById("kite-stop-btn") : null;
        const cursor = sr ? sr.getElementById("kite-cursor") : null;
        const cursorTag = sr ? sr.getElementById("kite-cursor-tag") : null;
        const hint = sr ? sr.getElementById("kite-lock-hint") : null;
        const inc = document.getElementById("inc-btn");
        const r = inc ? inc.getBoundingClientRect() : null;
        const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        if (shield) {
          shield.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
        }
        return JSON.stringify({
          hasOverlay: Boolean(h),
          hasAura: Boolean(aura),
          hasShield: Boolean(shield),
          shieldPe: shield ? shield.style.pointerEvents : "",
          hasStopPill: Boolean(stopPill),
          hasStopBtn: Boolean(stopBtn),
          hasShadowCursor: Boolean(cursor),
          hasCursorTag: Boolean(cursorTag),
          hitElementId: hit ? hit.id : "",
          hintOpacity: hint ? hint.style.opacity : "",
          counterAfterBlockedClick: document.getElementById("count")?.textContent || ""
        });
      })()`,
    });
    const overlayMeta = typeof overlayEvalRes?.value === 'string' ? JSON.parse(overlayEvalRes.value) : null;
    if (
      !overlayEvalRes?.ok ||
      !overlayMeta?.hasOverlay ||
      !overlayMeta?.hasAura ||
      !overlayMeta?.hasShield ||
      overlayMeta?.shieldPe !== 'auto' ||
      !overlayMeta?.hasStopPill ||
      !overlayMeta?.hasStopBtn ||
      !overlayMeta?.hasShadowCursor ||
      overlayMeta?.hasCursorTag !== false ||
      overlayMeta?.hitElementId !== 'kite-agent-activity-overlay' ||
      overlayMeta?.hintOpacity !== '1' ||
      overlayMeta?.counterAfterBlockedClick !== '2'
    ) {
      throw new Error(`Expected Shadow-DOM aura, lock shield, floating Stop pill & tag-free cursor, got: ${JSON.stringify(overlayMeta || overlayEvalRes)}`);
    }

    // Agent CDP click still passes through shield & immediately re-locks afterward;
    // target highlight rectangle must fade cleanly to opacity=0 / display=none rather than linger.
    const actThroughShield = await invokeBrowserAgent(page, {
      action: 'act',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      step: { op: 'click', selector: '#inc-btn' },
    });
    if (!actThroughShield?.ok) {
      throw new Error(`Expected agent click to pass through shield, got: ${JSON.stringify(actThroughShield)}`);
    }
    await page.waitForTimeout(950);
    const postActState = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: '(() => { const h = document.getElementById("kite-agent-activity-overlay"); const s = h?.shadowRoot?.getElementById("kite-input-shield"); const p = h?.shadowRoot?.getElementById("kite-stop-pill"); const b = h?.shadowRoot?.querySelector("[data-kite=\\"box\\"]"); return JSON.stringify({ text: document.getElementById("count")?.textContent || "", shieldPe: s?.style?.pointerEvents || "", stopPe: p?.style?.pointerEvents || "", boxDisplay: b ? b.style.display : "", boxOpacity: b ? b.style.opacity : "" }); })()',
    });
    const postActMeta = typeof postActState?.value === 'string' ? JSON.parse(postActState.value) : null;
    if (
      !postActState?.ok ||
      postActMeta?.text !== '3' ||
      postActMeta?.shieldPe !== 'auto' ||
      postActMeta?.stopPe !== 'auto' ||
      (postActMeta?.boxDisplay !== 'none' && postActMeta?.boxOpacity !== '0')
    ) {
      throw new Error(`Expected counter=3, shield/stopPill re-locked, and highlight faded out, got: ${JSON.stringify(postActMeta || postActState)}`);
    }

    const agentShot = await invokeBrowserAgent(page, {
      action: 'screenshot',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      format: 'jpeg',
      dedup: false,
    });
    if (!agentShot?.ok || !agentShot?.dataBase64) {
      throw new Error(`Expected agent screenshot ok=true, got: ${JSON.stringify(agentShot)}`);
    }
    const afterShotOverlay = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: '(() => { const h = document.getElementById("kite-agent-activity-overlay"); return h ? (h.style.visibility || "visible") : "missing"; })()',
    });
    if (!afterShotOverlay?.ok || afterShotOverlay?.value !== 'visible') {
      throw new Error(`Expected live cursor overlay to restore visibility after screenshot, got: ${JSON.stringify(afterShotOverlay)}`);
    }

    // 5d. Verify hostFacts receipt action and refreshed BrowserCostStrip metrics.
    const receiptRes = await invokeBrowserAgent(page, {
      action: 'receipt',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
    });
    if (!receiptRes?.ok || !receiptRes?.hostFacts?.visitedOrigins?.some((o) => String(o).includes(String(target.port)))) {
      throw new Error(`Expected receipt hostFacts to include target origin, got: ${JSON.stringify(receiptRes)}`);
    }
    const costRefreshBtn = page.locator('[data-testid="browser-cost-refresh-btn"]');
    if (await costRefreshBtn.isVisible().catch(() => false)) {
      await costRefreshBtn.click();
    }

    // 5e. Verify global TitleBar popover occlusion + freeze-frame backdrop over embedded WebView2.
    await page.waitForFunction(
      () => Boolean(document.querySelector('[data-testid="system-resource-ram-value"]')?.textContent?.trim()),
      null,
      { timeout: 10_000, polling: 150 },
    );
    await page.waitForTimeout(600);
    const resourceBadge = page.locator('[data-testid="system-resource-badge"]');
    await assertVisibleAndClickableRect(resourceBadge, 'TitleBar System Resource Monitor badge');
    await resourceBadge.click();

    const resourceDialog = page.getByRole('dialog', { name: /system and application resource monitor/i });
    await resourceDialog.waitFor({ state: 'visible', timeout: 8_000 });
    await assertVisibleAndClickableRect(
      page.getByRole('tab', { name: 'RAM' }),
      'Resource Monitor RAM tab on top of occluded browser'
    );
    const freezeBackdrop = page.locator('[data-testid="browser-freeze-backdrop"] img');
    await freezeBackdrop.waitFor({ state: 'visible', timeout: 8_000 });
    const freezeFit = await freezeBackdrop.evaluate((el) => getComputedStyle(el).objectFit);
    if (freezeFit === 'cover') {
      throw new Error(`Expected freeze backdrop img to avoid zoom/crop object-fit: cover, got: ${freezeFit}`);
    }
    await captureArtifactScreenshot(page, artifactsDir, '04b-browser-resource-popover-1366x840');

    await resourceBadge.click();
    await resourceDialog.waitFor({ state: 'hidden', timeout: 5_000 });
    await page.locator('[data-testid="browser-freeze-backdrop"]').waitFor({ state: 'detached', timeout: 5_000 });

    // 6. Test clicking the in-page bottom-center floating Stop pill (#kite-stop-btn via CDP Runtime.bindingCalled -> takeover),
    //    verify page unlock, test toolbar Resume re-locks, then test toolbar fallback Stop.
    const takeoverBtn = page.locator('[data-testid="browser-takeover-btn"]');
    const resumeBtn = page.locator('[data-testid="browser-resume-btn"]');
    await assertVisibleAndClickableRect(takeoverBtn, 'Toolbar fallback Stop button');

    const floatingStopClick = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: '(() => { const btn = document.getElementById("kite-agent-activity-overlay")?.shadowRoot?.getElementById("kite-stop-btn"); if (!btn) return false; btn.click(); return true; })()',
    });
    if (!floatingStopClick?.ok || floatingStopClick?.value !== true) {
      throw new Error(`Expected in-page floating #kite-stop-btn click to succeed, got: ${JSON.stringify(floatingStopClick)}`);
    }

    await resumeBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(300);
    const unlockedMetaRes = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: '(() => { const inc = document.getElementById("inc-btn"); const r = inc.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return JSON.stringify({ hasOverlay: Boolean(document.getElementById("kite-agent-activity-overlay")), hitId: hit ? hit.id : "" }); })()',
    });
    const unlockedMeta = typeof unlockedMetaRes?.value === 'string' ? JSON.parse(unlockedMetaRes.value) : null;
    if (!unlockedMetaRes?.ok || unlockedMeta?.hasOverlay !== false || unlockedMeta?.hitId !== 'inc-btn') {
      throw new Error(`Expected floating Stop to unlock page & remove overlay, got: ${JSON.stringify(unlockedMeta || unlockedMetaRes)}`);
    }

    // Resume via toolbar restores aura + lock + floating Stop pill
    await assertVisibleAndClickableRect(resumeBtn, 'Toolbar Resume button');
    await resumeBtn.click();
    await takeoverBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(300);
    const relockedRes = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: 'Boolean(document.getElementById("kite-agent-activity-overlay")?.shadowRoot?.getElementById("kite-stop-btn"))',
    });
    if (!relockedRes?.ok || relockedRes?.value !== true) {
      throw new Error(`Expected Resume to restore floating Stop & lock overlay, got: ${JSON.stringify(relockedRes)}`);
    }

    // Fallback toolbar Stop also clears overlay cleanly
    await takeoverBtn.click();
    await resumeBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(250);
    const afterTakeoverOverlay = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: 'Boolean(document.getElementById("kite-agent-activity-overlay"))',
    });
    if (!afterTakeoverOverlay?.ok || afterTakeoverOverlay?.value !== false) {
      throw new Error(`Expected takeover to clear live cursor overlay, got: ${JSON.stringify(afterTakeoverOverlay)}`);
    }
    await captureArtifactScreenshot(page, artifactsDir, '05-browser-takeover-1366x840');

    // 7. Capture screenshot via toolbar button (invokes native capture_browser_surface_screenshot).
    const captureBtn = page.locator('[data-testid="browser-capture-screenshot-btn"]');
    await assertVisibleAndClickableRect(captureBtn, 'Capture screenshot to thread button');
    await captureBtn.click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="browser-action-notice"]');
        return Boolean(el && el.textContent && el.textContent.includes('Screenshot attached'));
      },
      null,
      { timeout: 10_000, polling: 150 },
    );
    await captureArtifactScreenshot(page, artifactsDir, '06-browser-screenshot-captured-1366x840');

    // 7b. Verify new CDP agent tools: emulate (dark mode + reset), storage (redacted), and metrics.
    const emulateRes = await invokeBrowserAgent(page, {
      action: 'emulate',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      colorScheme: 'dark',
      reducedMotion: 'reduce',
    });
    if (!emulateRes?.ok || !Array.isArray(emulateRes.applied) || !emulateRes.applied.includes('media')) {
      throw new Error(`Expected emulate media to succeed, got: ${JSON.stringify(emulateRes)}`);
    }
    const darkCheck = await invokeBrowserAgent(page, {
      action: 'eval',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      script: '(() => { localStorage.setItem("theme", "dark"); localStorage.setItem("auth_token", "secret-val"); return window.matchMedia("(prefers-color-scheme: dark)").matches; })()',
    });
    if (!darkCheck?.ok || darkCheck?.value !== true) {
      throw new Error(`Expected prefers-color-scheme: dark match=true after emulate, got: ${JSON.stringify(darkCheck)}`);
    }
    const storageRes = await invokeBrowserAgent(page, {
      action: 'storage',
      op: 'get',
      kind: 'local',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
    });
    const authEntry = Array.isArray(storageRes?.localStorage)
      ? storageRes.localStorage.find((e) => e.key === 'auth_token')
      : null;
    if (!storageRes?.ok || !authEntry || authEntry.value !== '[REDACTED]') {
      throw new Error(`Expected storage auth_token to be [REDACTED], got: ${JSON.stringify(storageRes)}`);
    }
    const metricsRes = await invokeBrowserAgent(page, {
      action: 'metrics',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
    });
    if (!metricsRes?.ok || !(metricsRes?.metrics?.domNodes > 0)) {
      throw new Error(`Expected metrics.domNodes > 0, got: ${JSON.stringify(metricsRes)}`);
    }
    await invokeBrowserAgent(page, {
      action: 'emulate',
      surfaceId: openedSurfaceId,
      sessionId: 'e2e-browser-sess',
      reset: true,
    });

    // 7c. Verify custom Kite navigation error screen renders on unreachable localhost port (no Edge error page).
    const unreachableOpenPromise = invokeBrowserAgent(page, {
      action: 'open',
      surfaceId: openedSurfaceId,
      url: 'http://127.0.0.1:59999/',
      waitUntil: 'none',
      includeSnapshot: false,
      waitForApproval: true,
      threadId: 'e2e-browser-thread',
      sessionId: 'e2e-browser-sess',
    });
    const navApprovalBanner = page.locator('[data-testid="browser-approval-banner"]');
    await navApprovalBanner.waitFor({ state: 'visible', timeout: 10_000 });
    const navAllowOnceBtn = page.locator('[data-testid="browser-approval-allow-once"]');
    await assertVisibleAndClickableRect(navAllowOnceBtn, 'Domain approval Allow Once for closed port');
    await navAllowOnceBtn.click();
    await unreachableOpenPromise;

    const navErrCard = page.locator('[data-testid="browser-navigation-error"]');
    await navErrCard.waitFor({ state: 'visible', timeout: 15_000 });
    const navErrText = (await navErrCard.textContent()) || '';
    if (!navErrText.includes('ERR_CONNECTION_REFUSED') && !navErrText.includes('ERR_')) {
      throw new Error(`Expected structured ERR_* code in Kite navigation error card, got: ${navErrText}`);
    }
    await assertNoHorizontalOverflow(page, 'BrowserView navigation error 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '08-browser-nav-error-1366x840');

    // Recover cleanly back to target page before compact viewport check.
    await invokeBrowserAgent(page, {
      action: 'open',
      surfaceId: openedSurfaceId,
      url: target.url,
      waitUntil: 'load',
      includeSnapshot: false,
      threadId: 'e2e-browser-thread',
      sessionId: 'e2e-browser-sess',
    });
    await navErrCard.waitFor({ state: 'hidden', timeout: 10_000 });

    // 7d. Verify Settings -> Navegador tab renders cleanly with zero overflow.
    const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
    await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
    await settingsBtn.click();
    const settingsDialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
    await settingsDialog.waitFor({ state: 'visible', timeout: 8_000 });
    const browserSettingsNav = settingsDialog.locator('button[data-settings-nav="browser"]');
    await assertVisibleAndClickableRect(browserSettingsNav, 'Settings Navegador nav button');
    await browserSettingsNav.click();
    const browserSettingsTab = settingsDialog.locator('[data-testid="settings-browser-tab"]');
    await browserSettingsTab.waitFor({ state: 'visible', timeout: 8_000 });
    const denyBtnGeometry = await browserSettingsTab.evaluate((root) => {
      const btn = root.querySelector('[data-testid="browser-domain-deny-btn"]');
      const card = btn ? btn.closest('.ui-card') : null;
      if (!btn || !card) return null;
      const b = btn.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      return { btnWidth: b.width, btnRight: b.right, cardRight: c.right };
    });
    if (
      !denyBtnGeometry ||
      denyBtnGeometry.btnWidth < 60 ||
      denyBtnGeometry.btnRight > denyBtnGeometry.cardRight + 1
    ) {
      throw new Error(`Expected Bloquear button inside .ui-card without overflow, got: ${JSON.stringify(denyBtnGeometry)}`);
    }
    await assertNoHorizontalOverflow(page, 'Settings Browser tab 1366x840', ['.application-settings-pane']);
    await captureArtifactScreenshot(page, artifactsDir, '09-settings-browser-1366x840');
    const closeSettingsBtn = settingsDialog.locator('button.settings-modal-close');
    await assertVisibleAndClickableRect(closeSettingsBtn, 'Close Settings button');
    await closeSettingsBtn.click();
    await settingsDialog.waitFor({ state: 'hidden', timeout: 5_000 });

    // 8. Verify compact 960x680 geometry with zero overflow or clipped controls.
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(250);
    await assertNoHorizontalOverflow(page, 'BrowserView compact 960x680');
    await captureArtifactScreenshot(page, artifactsDir, '07-browser-compact-960x680');

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught page errors during browser-agent E2E:\n${pageErrors.join('\n')}`);
    }
  } finally {
    if (openedSurfaceId) {
      await invokeBrowserAgent(page, {
        action: 'close',
        surfaceId: openedSurfaceId,
        sessionId: 'e2e-browser-sess',
      }).catch(() => undefined);
    }
    await new Promise((resolve) => target.server.close(() => resolve()));
  }
}
