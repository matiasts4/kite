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
    'Verify unified single-mode Kite Browser Settings (master switch, default-on tracker/media guards, zero jargon) and GlobalBrowserApprovalHost with BrowserView unmounted',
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
    <title>Kite Unified Browser Target</title>
  </head>
  <body>
    <main>
      <h1>Kite Unified Browser Target</h1>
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
  let createdSurfaceId = null;

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize({ width: 1366, height: 840 });

    // Switch app locale to Spanish to verify clean localized unified Browser Settings.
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

    // Verify single unified master switch and zero legacy 3-mode / Chrome attach / Blood jargon
    const masterSwitch = engineCard.locator('[data-testid="browser-master-switch"]');
    await assertVisibleAndClickableRect(masterSwitch, 'Unified Kite Browser master switch');
    if ((await masterSwitch.getAttribute('aria-checked')) !== 'true') {
      throw new Error('Expected unified Kite Browser master switch to be enabled by default.');
    }
    if ((await engineCard.locator('[data-testid="browser-mode-external"]').count()) !== 0) {
      throw new Error('Legacy external browser mode selector should not exist in unified Settings.');
    }

    const cardText = await engineCard.innerText();
    if (!cardText.includes('Activar navegador de Kite') || !cardText.includes('Listo')) {
      throw new Error(`Expected Spanish unified Kite Browser copy, got:\n${cardText}`);
    }
    if (/DevToolsActivePort|Blood|Tu navegador|loopback|Live tabs:/i.test(cardText)) {
      throw new Error(`Found unexpected legacy/jargon copy in unified BrowserEngineCard:\n${cardText}`);
    }

    // Verify default-on ad/tracker blocking and hidden agent media saving switches
    const trackersSwitch = dialog.locator('[data-testid="browser-setting-block-trackers-switch"]');
    const agentMediaSwitch = dialog.locator('[data-testid="browser-setting-agent-media-switch"]');
    await assertVisibleAndClickableRect(trackersSwitch, 'Block ads & trackers switch');
    await assertVisibleAndClickableRect(agentMediaSwitch, 'Hidden agent media switch');
    if ((await trackersSwitch.getAttribute('aria-checked')) !== 'true') {
      throw new Error('Expected block ads and trackers switch to default to ON.');
    }
    if ((await agentMediaSwitch.getAttribute('aria-checked')) !== 'true') {
      throw new Error('Expected hidden agent media switch to default to ON.');
    }

    await assertNoHorizontalOverflow(page, 'Settings Unified Browser 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '01-settings-unified-browser-es-1366x840');

    // 2. Toggle master switch OFF (0 RAM) and back ON cleanly
    await masterSwitch.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="browser-engine-live-status"]')
          ?.textContent?.includes('0 RAM'),
      null,
      { timeout: 8_000 }
    );
    await captureArtifactScreenshot(page, artifactsDir, '02-settings-unified-browser-off-1366x840');

    await masterSwitch.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="browser-engine-live-status"]')
          ?.textContent?.includes('Listo'),
      null,
      { timeout: 8_000 }
    );

    // 3. Compact layout check at 960x680 inside Settings -> Navegador
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, 'Settings Unified Browser 960x680');
    await captureArtifactScreenshot(page, artifactsDir, '03-settings-unified-browser-compact-960x680');

    // 4. Close Settings dialog so BrowserView is COMPLETELY unmounted.
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 8_000 });

    const browserViewMounted = await page.locator('[data-testid="app-browser-pane"]').count();
    if (browserViewMounted !== 0) {
      throw new Error(`Expected BrowserView to be unmounted for global approval test, found ${browserViewMounted}`);
    }

    // 5. Test GlobalBrowserApprovalHost with BrowserView CLOSED + real unified shared-env open + AX snapshot!
    await invokeTauri(page, 'update_browser_policy', { autoAllowDiscoveredLoopback: false });

    const pendingOpenPromise = invokeTauri(page, 'browser_agent_action', {
      action: 'open',
      url: target.url,
      background: true,
      waitUntil: 'load',
      includeSnapshot: true,
      waitForApproval: true,
      threadId: 'e2e-global-approval-thread',
      sessionId: 'e2e-global-approval-sess',
    });

    const globalApprovalHost = page.locator('[data-testid="global-browser-approval-host"]');
    await globalApprovalHost.waitFor({ state: 'visible', timeout: 10_000 });
    await assertNoHorizontalOverflow(page, 'GlobalBrowserApprovalHost visible 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '04-global-approval-browser-closed-1366x840');

    const allowDomainBtn = globalApprovalHost.locator('[data-testid="global-browser-approval-allow-domain"]');
    await assertVisibleAndClickableRect(allowDomainBtn, 'Global approval Allow Domain button');
    await allowDomainBtn.click();

    const approvedOpenRes = await pendingOpenPromise;
    if (!approvedOpenRes?.ok || !approvedOpenRes?.surfaceId) {
      throw new Error(`Expected approved open after Allow Domain to succeed, got: ${JSON.stringify(approvedOpenRes)}`);
    }
    if (!approvedOpenRes?.snapshot?.ok || !String(approvedOpenRes?.snapshot?.snapshot || '').includes('Confirm Action')) {
      throw new Error(`Expected unified browser AX snapshot to include "Confirm Action", got: ${JSON.stringify(approvedOpenRes?.snapshot)}`);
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
    await new Promise((resolve) => target.server.close(() => resolve()));
  }
}
