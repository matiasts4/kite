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
    'Verify streamlined 2-card Kite Browser Settings (General + Agent permissions + collapsed Advanced, zero engine-switch clutter) and GlobalBrowserApprovalHost with BrowserView unmounted',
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
  <body style="background-color: rgb(250, 250, 250);">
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

    // Switch app locale to Spanish to verify clean localized 2-card Browser Settings.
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

    const browserTab = dialog.locator('[data-testid="settings-browser-tab"]');
    await browserTab.waitFor({ state: 'visible', timeout: 10_000 });

    // Verify clean 2-card layout with zero legacy engine switch / jargon clutter
    const generalCard = browserTab.locator('[data-testid="browser-general-card"]');
    const permissionsCard = browserTab.locator('[data-testid="browser-permissions-card"]');
    const advancedDetails = browserTab.locator('[data-testid="browser-advanced-settings"]');
    await generalCard.waitFor({ state: 'visible', timeout: 8_000 });
    await permissionsCard.waitFor({ state: 'visible', timeout: 8_000 });
    await advancedDetails.waitFor({ state: 'visible', timeout: 8_000 });

    if ((await browserTab.locator('[data-testid="browser-master-switch"]').count()) !== 0) {
      throw new Error('Retired browser-master-switch should be removed from Browser Settings.');
    }
    if ((await browserTab.locator('[data-testid="browser-setting-agent-media-switch"]').count()) !== 0) {
      throw new Error('Automatic agent media saving switch should not clutter Browser Settings.');
    }
    if ((await advancedDetails.getAttribute('open')) !== null) {
      throw new Error('Advanced options disclosure should start collapsed by default.');
    }

    const tabText = await browserTab.innerText();
    if (!tabText.includes('General') || !tabText.includes('Permisos de agentes')) {
      throw new Error(`Expected Spanish 2-card Browser Settings headings, got:\n${tabText}`);
    }
    if (/Activar navegador de Kite|DevToolsActivePort|Blood|Tu navegador|Live tabs:/i.test(tabText)) {
      throw new Error(`Found unexpected retired copy in Browser Settings:\n${tabText}`);
    }

    // Verify default-on ad/tracker blocking switch
    const trackersSwitch = generalCard.locator('[data-testid="browser-setting-block-trackers-switch"]');
    await assertVisibleAndClickableRect(trackersSwitch, 'Block ads & trackers switch');
    if ((await trackersSwitch.getAttribute('aria-checked')) !== 'true') {
      throw new Error('Expected block ads and trackers switch to default to ON.');
    }

    await assertNoHorizontalOverflow(page, 'Settings Clean Browser 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '01-settings-clean-browser-es-1366x840');

    // 2. Expand Advanced disclosure to verify secondary controls stay clean and accessible
    await advancedDetails.locator('summary').click();
    await page.waitForTimeout(140);
    if ((await advancedDetails.getAttribute('open')) === null) {
      throw new Error('Expected Advanced options disclosure to expand on click.');
    }
    await assertNoHorizontalOverflow(page, 'Settings Clean Browser Advanced 1366x840');
    await captureArtifactScreenshot(page, artifactsDir, '02-settings-clean-browser-advanced-1366x840');

    // Collapse back and test compact 960x680 layout
    await advancedDetails.locator('summary').click();
    await page.setViewportSize({ width: 960, height: 680 });
    await page.waitForTimeout(180);
    await assertNoHorizontalOverflow(page, 'Settings Clean Browser 960x680');
    await captureArtifactScreenshot(page, artifactsDir, '03-settings-clean-browser-compact-960x680');

    // 3. Close Settings dialog so BrowserView is COMPLETELY unmounted.
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 8_000 });

    const browserViewMounted = await page.locator('[data-testid="app-browser-pane"]').count();
    if (browserViewMounted !== 0) {
      throw new Error(`Expected BrowserView to be unmounted for global approval test, found ${browserViewMounted}`);
    }

    // 4. Test GlobalBrowserApprovalHost with BrowserView CLOSED + real unified shared-env open + AX snapshot!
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
