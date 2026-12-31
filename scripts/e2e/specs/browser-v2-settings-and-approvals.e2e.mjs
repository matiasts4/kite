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
  id: 'BROWSER-V2-SETTINGS-APPROVALS-01',
  title:
    'Verify simplified localized Browser Settings (3-mode selector, real 1-click external browser connect/agent-snapshot/disconnect) and GlobalBrowserApprovalHost with BrowserView unmounted',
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
    <title>Kite Browser v2 Live Target</title>
  </head>
  <body>
    <main>
      <h1>Kite Browser v2 Target</h1>
      <button id="ok-btn" type="button">Confirm Action</button>
    </main>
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
  throw new Error('Could not bind any candidate localhost dev port for browser-v2 E2E target.');
}

async function invokeTauri(page, cmd, request = {}) {
  return page.evaluate(
    async ({ command, req }) => {
      return window.__TAURI_INTERNALS__.invoke(command, {
        request: { supportedSchemaVersion: 1, ...req },
      });
    },
    { command: cmd, req: request }
  );
}

async function closeBrowserWsGracefully(wsUrl) {
  if (!wsUrl || typeof WebSocket !== 'function') return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    const timer = setTimeout(finish, 2500);
    try {
      const ws = new WebSocket(wsUrl);
      ws.addEventListener('open', () => {
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
        setTimeout(() => {
          try {
            ws.close();
          } catch {}
          clearTimeout(timer);
          finish();
        }, 300);
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        finish();
      });
      ws.addEventListener('close', () => {
        clearTimeout(timer);
        finish();
      });
    } catch {
      clearTimeout(timer);
      finish();
    }
  });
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
  let launchedBrowserWs = null;
  let createdSurfaceId = null;

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    // Switch app locale to Spanish so we visually verify zero hardcoded English jargon in ES Settings.
    await page.evaluate(() => {
      localStorage.setItem('kite.locale', 'es');
      window.dispatchEvent(new Event('storage'));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForBootCoverCleared(page);

    // 1. Open Settings -> Navegador
    const settingsBtn = page
      .locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]')
      .first();
    await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
    await settingsBtn.click();

    const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
    await dialog.waitFor({ state: 'visible', timeout: 20_000 });

    const browserNavBtn = dialog.locator('button[data-settings-nav="browser"]');
    await assertVisibleAndClickableRect(browserNavBtn, 'Settings nav tab "browser"');
    await browserNavBtn.click();

    const engineCard = dialog.locator('[data-testid="browser-engine-card"]');
    await engineCard.waitFor({ state: 'visible', timeout: 10_000 });

    // Verify clean 3-mode selector in Spanish with zero legacy Blood or jargon labels
    const builtInBtn = engineCard.locator('[data-testid="browser-mode-built_in"]');
    const externalBtn = engineCard.locator('[data-testid="browser-mode-external"]');
    const offBtn = engineCard.locator('[data-testid="browser-mode-off"]');
    await assertVisibleAndClickableRect(builtInBtn, 'Built-in mode button');
    await assertVisibleAndClickableRect(externalBtn, 'Your browser mode button');
    await assertVisibleAndClickableRect(offBtn, 'Off mode button');

    const cardTextBuiltin = await engineCard.innerText();
    if (!cardTextBuiltin.includes('Integrado') || !cardTextBuiltin.includes('Tu navegador') || !cardTextBuiltin.includes('Apagado')) {
      throw new Error(`Expected Spanish 3-mode labels in BrowserEngineCard, got:\n${cardTextBuiltin}`);
    }
    if (/DevToolsActivePort|Blood|loopback|Live tabs:/i.test(cardTextBuiltin)) {
      throw new Error(`Found unexpected technical jargon in simplified BrowserEngineCard:\n${cardTextBuiltin}`);
    }
    await assertNoHorizontalOverflow(page, 'Settings Browser Built-in 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '01-settings-browser-builtin-es-1366x840');

    // 2. Switch to "Tu navegador" — verify zero red error banner on switch and detected browsers shown
    await externalBtn.click();
    const profilesRow = engineCard.locator('[data-testid="browser-local-chrome-profiles"]');
    await profilesRow.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(200);

    const errorAlertsBeforeConnect = await engineCard.locator('.browser-settings__banner--error').count();
    if (errorAlertsBeforeConnect > 0) {
      const msg = await engineCard.locator('.browser-settings__banner--error').first().innerText();
      throw new Error(`Expected zero error banner when switching to Tu navegador, got: ${msg}`);
    }
    await assertNoHorizontalOverflow(page, 'Settings Browser External 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '02-settings-browser-external-es-1366x840');

    // 3. Real 1-click Connect test against an installed Chromium browser (Brave preferred, else Edge/Chrome)
    const braveBtn = engineCard.locator('[data-testid="browser-pick-brave"]');
    const edgeBtn = engineCard.locator('[data-testid="browser-pick-edge"]');
    const chromeBtn = engineCard.locator('[data-testid="browser-pick-chrome"]');
    if (await braveBtn.isVisible().catch(() => false)) {
      await braveBtn.click();
    } else if (await chromeBtn.isVisible().catch(() => false)) {
      await chromeBtn.click();
    } else if (await edgeBtn.isVisible().catch(() => false)) {
      await edgeBtn.click();
    }

    const connectBtn = engineCard.locator('[data-testid="browser-local-chrome-connect-btn"]');
    await assertVisibleAndClickableRect(connectBtn, '1-click Connect button');
    await connectBtn.click();

    const disconnectBtn = engineCard.locator('[data-testid="browser-local-chrome-disconnect-btn"]');
    await disconnectBtn.waitFor({ state: 'visible', timeout: 20_000 });

    const statusTextConnected = await engineCard.locator('[data-testid="browser-engine-live-status"]').innerText();
    if (!statusTextConnected.includes('Conectado a')) {
      throw new Error(`Expected Spanish Connected status, got: ${statusTextConnected}`);
    }
    await captureArtifactScreenshot(page, artifactsDir, '03-settings-browser-connected-es-1366x840');

    // Read browserWsUrl so we can shut down the sandboxed test browser cleanly in finally.
    const discRes = await invokeTauri(page, 'discover_local_chrome_profiles', {});
    launchedBrowserWs = discRes?.status?.browserWsUrl || null;

    // 4. Prove real agent open + AX snapshot works against the newly connected external browser!
    const extOpenRes = await invokeTauri(page, 'browser_agent_action', {
      action: 'open',
      url: target.url,
      waitUntil: 'load',
      includeSnapshot: true,
      mode: 'auto',
      threadId: 'e2e-ext-browser-thread',
      sessionId: 'e2e-ext-browser-sess',
    });
    if (!extOpenRes?.ok || extOpenRes?.engine !== 'local_chrome' || !extOpenRes?.surfaceId) {
      throw new Error(`Expected real external browser agent open ok=true engine=local_chrome, got: ${JSON.stringify(extOpenRes)}`);
    }
    if (!extOpenRes?.snapshot?.ok || !String(extOpenRes?.snapshot?.snapshot || '').includes('Confirm Action')) {
      throw new Error(`Expected real external browser AX snapshot to include "Confirm Action", got: ${JSON.stringify(extOpenRes?.snapshot)}`);
    }

    // 5. Disconnect cleanly, test Off (0 RAM), then return to Built-in ("Integrado")
    await disconnectBtn.click();
    await connectBtn.waitFor({ state: 'visible', timeout: 10_000 });

    // Shut down the sandboxed external browser process right away.
    await closeBrowserWsGracefully(launchedBrowserWs);
    launchedBrowserWs = null;

    await offBtn.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="browser-engine-live-status"]')
          ?.textContent?.includes('0 RAM'),
      null,
      { timeout: 8_000 }
    );

    await builtInBtn.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="browser-engine-live-status"]')
          ?.textContent?.includes('Integrado'),
      null,
      { timeout: 8_000 }
    );

    // Compact layout check at 960x680 inside Settings -> Navegador
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, 'Settings Browser 960x680');
    await captureArtifactScreenshot(page, artifactsDir, '04-settings-browser-compact-960x680');

    // Close Settings dialog so BrowserView is COMPLETELY unmounted.
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 8_000 });

    const browserViewMounted = await page.locator('[data-testid="app-browser-pane"]').count();
    if (browserViewMounted !== 0) {
      throw new Error(`Expected BrowserView to be unmounted for global approval test, found ${browserViewMounted}`);
    }

    // 6. Test GlobalBrowserApprovalHost with BrowserView CLOSED!
    //    Disable loopback auto-allow so navigating to 127.0.0.1:<port> requires user approval.
    await invokeTauri(page, 'update_browser_policy', { autoAllowDiscoveredLoopback: false });

    const pendingOpenPromise = invokeTauri(page, 'browser_agent_action', {
      action: 'open',
      url: target.url,
      background: true,
      waitUntil: 'load',
      includeSnapshot: false,
      waitForApproval: true,
      threadId: 'e2e-global-approval-thread',
      sessionId: 'e2e-global-approval-sess',
    });

    const globalApprovalHost = page.locator('[data-testid="global-browser-approval-host"]');
    await globalApprovalHost.waitFor({ state: 'visible', timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'GlobalBrowserApprovalHost visible 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '05-global-approval-browser-closed-1366x840');

    const allowDomainBtn = globalApprovalHost.locator('[data-testid="global-browser-approval-allow-domain"]');
    await assertVisibleAndClickableRect(allowDomainBtn, 'Global approval Allow Domain button');
    await allowDomainBtn.click();

    const approvedOpenRes = await pendingOpenPromise;
    if (!approvedOpenRes?.ok || !approvedOpenRes?.surfaceId) {
      throw new Error(`Expected approved open after Allow Domain to succeed, got: ${JSON.stringify(approvedOpenRes)}`);
    }
    createdSurfaceId = approvedOpenRes.surfaceId;
    await globalApprovalHost.waitFor({ state: 'hidden', timeout: 6_000 });

    // Immediate second navigation on the same host:port MUST succeed with zero second prompt!
    const secondOpenRes = await invokeTauri(page, 'browser_agent_action', {
      action: 'open',
      surfaceId: createdSurfaceId,
      url: `${target.url}second-hop`,
      background: true,
      waitUntil: 'load',
      includeSnapshot: false,
      waitForApproval: false,
      threadId: 'e2e-global-approval-thread',
      sessionId: 'e2e-global-approval-sess',
    });
    if (!secondOpenRes?.ok) {
      throw new Error(`Expected Allow Domain to persist immediately without re-prompting, got: ${JSON.stringify(secondOpenRes)}`);
    }

    if (pageErrors.length > 0) {
      throw new Error(`Unexpected uncaught page errors: ${pageErrors.join(' | ')}`);
    }
  } finally {
    if (createdSurfaceId) {
      await invokeTauri(page, 'browser_agent_action', {
        action: 'close',
        surfaceId: createdSurfaceId,
        sessionId: 'e2e-global-approval-sess',
      }).catch(() => undefined);
    }
    await invokeTauri(page, 'update_browser_policy', { autoAllowDiscoveredLoopback: true }).catch(() => undefined);
    await closeBrowserWsGracefully(launchedBrowserWs);
    await new Promise((resolve) => target.server.close(() => resolve()));
  }
}
