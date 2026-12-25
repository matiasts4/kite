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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const LOCAL_TEMPLATE_DIST = path.join(REPO_ROOT, 'template-packs', 'dist');

export const meta = {
  id: 'SETTINGS-TASKS-01',
  title: 'Verify Settings modal tabs, clean close, and Kite Tasks (TicketsView) at standard/compact viewports',
};

export const launchOptions = {
  extraEnv: {
    KITE_TEMPLATE_CATALOG_URL: path.join(LOCAL_TEMPLATE_DIST, 'catalog.json'),
    KITE_MOD_CATALOG_URL: path.join(LOCAL_TEMPLATE_DIST, 'mods-catalog.json'),
    KITE_PLUGIN_CATALOG_URL: path.join(LOCAL_TEMPLATE_DIST, 'plugins-catalog.json'),
  },
  setupSandbox: async (sandbox) => {
  const oddDir = path.join(sandbox.workspaceDir, 'odd', 'tasks');
  await fs.mkdir(oddDir, { recursive: true });

  await fs.writeFile(
    path.join(oddDir, 'auth-session-refresh.md'),
    [
      '# Auth Session Refresh & Token Rotation',
      '',
      'Objective: Keep desktop sessions authenticated smoothly across wake/sleep cycles with safe token rotation.',
      '',
      '## Specs',
      '',
      '- **S1 — Silent Refresh Scheduler**: Refresh expiring tokens before expiry.',
      '- **S2 — Secure Rotation Guard**: Invalidate stale refresh tokens atomically.',
      '- **S3 — Offline Recovery Notice**: Surface explicit retry notice when offline.',
      '',
      '## Tasks',
      '',
      '- [x] **T1** (`S1`, Risk: `none`): Add token expiry inspection helper and unit tests.',
      '- [x] **T2** (`S1`, Risk: `none`): Wire background refresh timer into auth bootstrap.',
      '- [ ] **T3** (`S2`, Risk: `item 2 (token rotation security)`): Implement atomic rotation lock and replay guard.',
      '- [ ] **T4** (`S3`, Risk: `none`): Add non-blocking offline retry banner in session store.',
      '',
      '## Log',
      '',
      '- **L1 (2026-12-04)**: Initial seeded spec for Desktop E2E ODD Tracker visual verification.',
      '',
    ].join('\n'),
    'utf8'
  );

  await fs.writeFile(
    path.join(oddDir, 'workspace-telemetry-hud.md'),
    [
      '# Workspace Telemetry HUD Polish',
      '',
      'Objective: Surface compact workspace branch, dirty counter, and agent latency pills.',
      '',
      '## Specs',
      '',
      '- **S1 — Compact Telemetry Strip**: Show live workspace counters in compact layout.',
      '- **S2 — Theme Token Alignment**: Keep 4-tier semantic tokens across dark/light themes.',
      '',
      '## Tasks',
      '',
      '- [ ] **T1** (`S1`, Risk: `none`): Add workspace telemetry selector hook.',
      '- [ ] **T2** (`S1`, `S2`, Risk: `none`): Render compact telemetry pills with tabular numerals.',
      '- [ ] **T3** (`S2`, Risk: `none`): Add unit tests and compact viewport verification.',
      '',
    ].join('\n'),
    'utf8'
  );

  await fs.writeFile(
    path.join(oddDir, 'icon-system-baseline.md'),
    [
      '# Icon Stroke Rhythm Baseline',
      '',
      'Objective: Align Lucide stroke widths across toolbar and panel headers.',
      '',
      '## Specs',
      '',
      '- **S1 — Unified Stroke Tokens**: Apply resting 1.75 and active 2.0 strokes.',
      '',
      '## Tasks',
      '',
      '- [x] **T1** (`S1`, Risk: `none`): Normalize Icon primitive default stroke.',
      '- [x] **T2** (`S1`, Risk: `none`): Verify toolbar icon alignment at 1366x840 and 960x680.',
      '',
    ].join('\n'),
    'utf8'
  );
  },
};

async function openRightDockTabByKind(page, kind, menuTitlePattern, label) {
  const tabSelect = page.locator(`.side-panel-tab[data-kind="${kind}"] button.side-panel-tab__select`);
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
    return;
  }

  const newTabBtn = page.locator('button[aria-label="New tab"], button[aria-label="Nueva pestaña"]').first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(260);
  }

  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
    return;
  }

  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"], [role="menu"][aria-label="Nueva pestaña"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const menuItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: menuTitlePattern }) })
    .first();
  if (await menuItem.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(menuItem, `RightDock New tab -> ${label} menu item`);
    await menuItem.click();
  } else {
    // Secondary built-in panels default to showInNewTabMenu: false; open via canonical dispatchPanelCommand.
    await page.keyboard.press('Escape');
    await newTabMenu.waitFor({ state: 'hidden', timeout: 4_000 }).catch(() => {});
    await page.evaluate(async (panelId) => {
      const mod = await import('/src/lib/panels/panelCommands.ts');
      mod.dispatchPanelCommand({ type: 'panel.open', panelId, region: 'right-dock' });
    }, kind);
  }

  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await tabSelect.getAttribute('aria-selected')) !== 'true') {
    await assertVisibleAndClickableRect(tabSelect, `RightDock ${label} tab`);
    await tabSelect.click();
  }
}

async function openTasksRightDockTab(page) {
  return openRightDockTabByKind(page, 'tasks', /^(Tasks|Tareas)$/, 'Tasks');
}

async function assertLoadedRealPreviewImages(page, scopeSelector, imgSelector, label, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = null;
  while (Date.now() < deadline) {
    lastSnapshot = await page.evaluate(
      ({ scopeSel, imgSel }) => {
        const root = scopeSel ? document.querySelector(scopeSel) : document;
        if (!root) return { foundRoot: false, total: 0, loaded: 0, samples: [] };
        const imgs = Array.from(root.querySelectorAll(imgSel));
        const samples = imgs.map((img) => {
          const rect = img.getBoundingClientRect();
          const style = window.getComputedStyle(img);
          const visible = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          return {
            testId: img.getAttribute('data-testid') || '',
            complete: img.complete,
            naturalWidth: img.naturalWidth,
            naturalHeight: img.naturalHeight,
            visible,
          };
        });
        const loaded = samples.filter((s) => s.visible && s.complete && s.naturalWidth > 0).length;
        return { foundRoot: true, total: samples.length, loaded, samples: samples.slice(0, 8) };
      },
      { scopeSel: scopeSelector, imgSel: imgSelector }
    );
    if (lastSnapshot.loaded > 0) {
      return lastSnapshot;
    }
    await page.waitForTimeout(150);
  }
  throw new Error(
    `${label}: expected at least one visible "${imgSelector}" with naturalWidth > 0 inside "${scopeSelector || 'document'}", got ${JSON.stringify(lastSnapshot)}`
  );
}

async function assertAllVisiblePreviewImagesHealthy(page, scopeSelector, imgSelector, label) {
  const result = await page.evaluate(
    ({ scopeSel, imgSel }) => {
      const root = scopeSel ? document.querySelector(scopeSel) : document;
      if (!root) return { foundRoot: false, count: 0, broken: [], clipped: [] };
      const imgs = Array.from(root.querySelectorAll(imgSel));
      const broken = [];
      const clipped = [];
      for (const img of imgs) {
        const rect = img.getBoundingClientRect();
        const style = window.getComputedStyle(img);
        const visible =
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none';
        if (!visible) continue;
        if (!img.complete || img.naturalWidth <= 0) {
          broken.push({
            testId: img.getAttribute('data-testid') || '',
            src: (img.getAttribute('src') || '').slice(0, 80),
            naturalWidth: img.naturalWidth,
          });
        }
        const viewport = img.closest('.gqp-real-frame__viewport');
        if (viewport && !viewport.classList.contains('gqp-real-frame__viewport--zoomed')) {
          const vpRect = viewport.getBoundingClientRect();
          if (
            rect.left < vpRect.left - 2 ||
            rect.right > vpRect.right + 2 ||
            rect.top < vpRect.top - 2 ||
            rect.bottom > vpRect.bottom + 2
          ) {
            clipped.push({
              testId: img.getAttribute('data-testid') || '',
              imgRect: { w: Math.round(rect.width), h: Math.round(rect.height) },
              vpRect: { w: Math.round(vpRect.width), h: Math.round(vpRect.height) },
            });
          }
        }
      }
      return { foundRoot: true, count: imgs.length, broken, clipped };
    },
    { scopeSel: scopeSelector, imgSel: imgSelector }
  );
  if (!result.foundRoot || result.count === 0) {
    throw new Error(`${label}: no matching "${imgSelector}" found inside "${scopeSelector || 'document'}"`);
  }
  if (result.broken.length > 0) {
    throw new Error(`${label}: broken preview image(s): ${JSON.stringify(result.broken)}`);
  }
  if (result.clipped.length > 0) {
    throw new Error(`${label}: clipped preview image(s): ${JSON.stringify(result.clipped)}`);
  }
  return result;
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

  // 1. Open Settings via genuine click on the Sidebar Footer Settings button.
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"], .sidebar__footer button[aria-label="Configuración"]').first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Footer Settings button');
  await settingsBtn.click();

  const backdrop = page.locator('[data-testid="settings-modal-backdrop"]');
  const dialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await backdrop.waitFor({ state: 'visible', timeout: 25_000 });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });

  // 2. Verify Settings tabs switch cleanly via genuine clicks with zero overlap/overflow,
  //    and confirm duplicated Gallery/Routines tabs are absent from Settings.
  for (const retiredTab of ['layouts-mods', 'plugins', 'routines']) {
    const retiredCount = await dialog.locator(`button[data-settings-nav="${retiredTab}"]`).count();
    if (retiredCount !== 0) {
      throw new Error(`Expected "${retiredTab}" to be removed from Settings nav, found ${retiredCount}`);
    }
  }

  const tabsToVerify = [
    { id: 'general', screenshot: '01-settings-general-1366x840' },
    { id: 'quotas', screenshot: '01b-settings-quotas-1366x840' },
    { id: 'appearance', screenshot: '02-settings-customizations-1366x840' },
    { id: 'notifications', screenshot: '03-settings-notifications-1366x840' },
    { id: 'remote', screenshot: '03b-settings-remote-1366x840' },
    { id: 'zed', screenshot: null },
    { id: 'subagents', screenshot: null },
    { id: 'changelog', screenshot: '04d-settings-changelog-1366x840' },
  ];

  for (const tab of tabsToVerify) {
    const navBtn = dialog.locator(`button[data-settings-nav="${tab.id}"]`);
    await assertVisibleAndClickableRect(navBtn, `Settings nav tab "${tab.id}"`);
    await navBtn.click();

    const pane = dialog.locator(`section.application-settings-pane[data-settings-tab="${tab.id}"]`);
    await pane.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(180);

    await assertNoHorizontalOverflow(page, `Settings tab ${tab.id} (1366x840)`, [
      '.application-settings-pane',
      '.application-settings__column',
    ]);
    await assertNoSiblingOverlap(
      dialog.locator('.settings-rail .settings-rail__row'),
      `Settings rail rows (${tab.id})`,
      { minCount: 4 },
    );

    if (tab.id === 'quotas') {
      const connPanel = pane.locator('.qt-conn-panel').first();
      await connPanel.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => {});
      const openAddProviderPicker = async () => {
        const addBtn = pane.getByRole('button', { name: /\+?\s*(Add provider|Agregar proveedor)/i }).first();
        if (!(await addBtn.isVisible().catch(() => false))) return null;
        await addBtn.click();
        const picker = page
          .locator('[data-testid="add-provider-inline-view"], div[role="dialog"]:has-text("Add AI providers"), div[role="dialog"]:has-text("Agregar proveedores de IA")')
          .first();
        await picker.waitFor({ state: 'visible', timeout: 5_000 });
        return picker;
      };
      if (!(await connPanel.isVisible().catch(() => false))) {
        const addPicker = await openAddProviderPicker();
        if (addPicker) {
          const agyCard = addPicker.locator('.qt-provider-pick-card', { hasText: 'Antigravity' }).first();
          const pickCard = (await agyCard.isVisible().catch(() => false))
            ? agyCard
            : addPicker.locator('.qt-provider-pick-card').first();
          if (await pickCard.isVisible().catch(() => false)) {
            await pickCard.click();
            const confirmBtn = addPicker.getByRole('button', { name: /(Add 1 provider|Agregar 1 proveedor)/i });
            await confirmBtn.click();
          } else {
            await page.keyboard.press('Escape');
          }
          await addPicker.waitFor({ state: 'hidden', timeout: 5_000 });
        }
      }
      if (await connPanel.isVisible().catch(() => false)) {
        await connPanel.scrollIntoViewIfNeeded();
        await page.waitForTimeout(160);
        await assertNoHorizontalOverflow(page, 'Settings Quotas ProviderConnectionPanel (1366x840)', [
          '.qt-conn-panel',
        ]);
        const nestedCount = await connPanel.locator('.qt-cli-row .qt-lifecycle').count();
        if (nestedCount > 0) {
          throw new Error('ProviderConnectionPanel .qt-lifecycle must not be nested inside .qt-cli-row');
        }
        const updateTrackSwitch = connPanel.locator('[data-testid^="provider-update-tracking-"]').first();
        if (await updateTrackSwitch.isVisible().catch(() => false)) {
          await assertVisibleAndClickableRect(updateTrackSwitch, 'Provider update detection switch');
          const before = await updateTrackSwitch.getAttribute('aria-checked');
          await updateTrackSwitch.click();
          await page.waitForTimeout(100);
          const after = await updateTrackSwitch.getAttribute('aria-checked');
          if (before === after) {
            throw new Error(`Provider update detection switch did not toggle (remained "${before}")`);
          }
          await updateTrackSwitch.click();
          await page.waitForTimeout(100);
        }
      }
      // Verify duplicate legacy OpenCode API key form is retired
      const legacyOpencodeInput = await pane.getByLabel(/OpenCode Go API key/i).count();
      if (legacyOpencodeInput > 0) {
        throw new Error('Duplicate legacy OpenCode Go API key form must not render in QuotasTab');
      }
      // Verify registry-driven Add Provider view surfaces newly added infra providers (Vercel AI, Cloudflare AI)
      const inspectPicker = await openAddProviderPicker();
      if (inspectPicker) {
        const vercelCard = inspectPicker.locator('.qt-provider-pick-card', { hasText: /Vercel AI/i }).first();
        const cloudflareCard = inspectPicker.locator('.qt-provider-pick-card', { hasText: /Cloudflare AI/i }).first();
        if ((await vercelCard.count()) === 0 && (await pane.locator('.qt-providers-sidebar__item', { hasText: /Vercel AI/i }).count()) === 0) {
          throw new Error('Expected Vercel AI to be present in Add Provider picker or sidebar');
        }
        if ((await cloudflareCard.count()) === 0 && (await pane.locator('.qt-providers-sidebar__item', { hasText: /Cloudflare AI/i }).count()) === 0) {
          throw new Error('Expected Cloudflare AI to be present in Add Provider picker or sidebar');
        }
        await assertNoHorizontalOverflow(page, 'Settings Add Provider picker (1366x840)', [
          '.application-settings-pane',
        ]);
        await captureArtifactScreenshot(page, artifactsDir, '01b2-settings-quotas-add-provider-1366x840');
        if ((await vercelCard.count()) > 0) {
          await vercelCard.scrollIntoViewIfNeeded();
          await page.waitForTimeout(140);
          await vercelCard.waitFor({ state: 'visible', timeout: 5_000 });
        }
        if ((await cloudflareCard.count()) > 0) {
          await cloudflareCard.scrollIntoViewIfNeeded();
          await page.waitForTimeout(140);
          await cloudflareCard.waitFor({ state: 'visible', timeout: 5_000 });
        }
        await captureArtifactScreenshot(page, artifactsDir, '01b3-settings-quotas-add-provider-infra-1366x840');
        const cancelBtn = inspectPicker.getByRole('button', { name: /^(Cancel|Cancelar)$/i }).first();
        if (await cancelBtn.isVisible().catch(() => false)) {
          await cancelBtn.click();
        } else {
          await page.keyboard.press('Escape');
        }
        await inspectPicker.waitFor({ state: 'hidden', timeout: 5_000 });
        await page.waitForTimeout(140);
      }
      await page.evaluate(() => {
        const scrollEl = document.querySelector('section.application-settings-pane[data-settings-tab="quotas"] .application-settings');
        if (scrollEl) scrollEl.scrollTop = 0;
      });
      await page.waitForTimeout(120);
      // Verify QuotasTab compact layout (960x680) then restore 1366x840 before default tab screenshot
      await page.setViewportSize({ width: 960, height: 680 });
      await page.waitForTimeout(180);
      await assertNoHorizontalOverflow(page, 'Settings tab quotas compact (960x680)', [
        '.application-settings-pane',
        '.application-settings__column',
      ]);
      await captureArtifactScreenshot(page, artifactsDir, '01c-settings-quotas-960x680');
      await page.setViewportSize({ width: 1366, height: 840 });
      await page.waitForTimeout(180);
    }

    if (tab.id === 'appearance') {
      // Exercise agent activity indicator color swatches + custom in-app ColorPickerPopover
      const cyanBtn = pane.locator(
        'button.customizations-indicator-swatch[aria-label="Cyan"], button.customizations-indicator-swatch[aria-label="Cian"]'
      ).first();
      await assertVisibleAndClickableRect(cyanBtn, 'Indicator Cyan swatch');
      await cyanBtn.click();
      await page.waitForTimeout(100);
      const previewIndicator = pane.locator('[data-testid="agent-indicator-live-preview"] [data-testid="agent-status-indicator"]').first();
      const colorMode = await previewIndicator.getAttribute('data-color-mode');
      if (colorMode !== 'cyan') {
        throw new Error(`Expected indicator color mode "cyan" after clicking Cyan swatch, got "${colorMode}"`);
      }

      const customTrigger = pane.locator(
        'button[aria-label="Custom indicator color"], button[aria-label="Color personalizado del indicador"]'
      ).first();
      await assertVisibleAndClickableRect(customTrigger, 'Indicator custom color popover trigger');
      await customTrigger.click();
      const popover = page.locator('[data-testid="color-picker-popover"]');
      await popover.waitFor({ state: 'visible', timeout: 5_000 });
      await captureArtifactScreenshot(page, artifactsDir, '02b-settings-color-picker-1366x840');
      const hexInput = popover.locator(
        'input[aria-label="Hex code"], input[aria-label="Código hexadecimal"]'
      ).first();
      await hexInput.fill('#22d3ee');
      await hexInput.press('Enter');
      await popover.waitFor({ state: 'hidden', timeout: 5_000 });
      const customMode = await previewIndicator.getAttribute('data-color-mode');
      if (customMode !== '#22d3ee') {
        throw new Error(`Expected indicator color mode "#22d3ee" after hex input, got "${customMode}"`);
      }

      // Scroll down to verify new backdrops and animated hero figures render cleanly
      const backdropHeading = pane.locator('h2', {
        hasText: /Stage Backdrop & Atmosphere|Fondo de Escenario y Atmósfera/i,
      });
      await backdropHeading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(220);
      await captureArtifactScreenshot(page, artifactsDir, '02c-settings-backdrops-figures-1366x840');

      const figureHeading = pane.locator('h2', {
        hasText: /Argos & watermark|Argos y marca de agua|Figuras de portada y marca de agua/i,
      });
      await figureHeading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(220);
      await captureArtifactScreenshot(page, artifactsDir, '02d-settings-hero-figures-1366x840');
    }

    if (tab.id === 'subagents') {
      const orchHeading = pane.locator('h3', {
        hasText: /Default orchestrator model \(Large threads\)|Modelo predeterminado de orquestador \(Threads grandes\)/i,
      });
      await orchHeading.waitFor({ state: 'visible', timeout: 10_000 });
      await orchHeading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(120);

      const orchProviderCombo = pane.getByRole('combobox', {
        name: /^(Orchestrator provider|Proveedor de orquestador)$/i,
      });
      await assertVisibleAndClickableRect(orchProviderCombo, 'Orchestrator provider combobox');

      const ctxResult = await page.evaluate(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const pulse = await invoke('ctx_project_pulse', { maxTokens: 200 });
        const search = await invoke('ctx_search', {
          query: 'ctx_project_pulse',
          kind: 'symbol',
          limit: 5,
        });
        let traversalRejected = false;
        try {
          await invoke('ctx_search', { query: 'x', path: '..' });
        } catch {
          traversalRejected = true;
        }
        return { pulse, search, traversalRejected };
      });
      if (
        typeof ctxResult.pulse?.summary !== 'string' ||
        typeof ctxResult.pulse?.tokenCount !== 'number' ||
        ctxResult.pulse.tokenCount > 200 ||
        !Array.isArray(ctxResult.pulse?.oddSpecs)
      ) {
        throw new Error(`Invalid ctx_project_pulse response: ${JSON.stringify(ctxResult.pulse)}`);
      }
      if (
        !Array.isArray(ctxResult.search?.matches) ||
        typeof ctxResult.search?.totalMatches !== 'number'
      ) {
        throw new Error(`Invalid ctx_search response: ${JSON.stringify(ctxResult.search)}`);
      }
      if (!ctxResult.traversalRejected) {
        throw new Error('Expected ctx_search with path ".." to be rejected by workspace jail.');
      }

      await captureArtifactScreenshot(page, artifactsDir, '04-settings-subagents-1366x840');

      // Exercise active interactive orchestrator state (Proveedor -> Modelo de orquestador -> restore Automático)
      await orchProviderCombo.click();
      const openMenu = page.locator('[data-select-menu="true"]');
      await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
      const agyOption = openMenu.locator('[role="option"]', { hasText: /Antigravity/i }).first();
      if (await agyOption.isVisible().catch(() => false)) {
        await agyOption.click();
      } else {
        await openMenu.locator('[role="option"]').nth(1).click();
      }
      await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});

      const orchModelCombo = pane.getByRole('combobox', {
        name: /^(Orchestrator model|Modelo de orquestador)$/i,
      });
      await assertVisibleAndClickableRect(orchModelCombo, 'Orchestrator model combobox');
      await page
        .waitForFunction(
          () => {
            const btn = document.querySelector(
              'button[aria-label="Orchestrator model"], button[aria-label="Modelo de orquestador"]'
            );
            return Boolean(
              btn &&
                !btn.textContent?.includes('Loading models...') &&
                !btn.textContent?.includes('Cargando modelos...')
            );
          },
          null,
          { timeout: 4_000 }
        )
        .catch(() => {});
      await page.waitForTimeout(150);

      await orchModelCombo.click();
      await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
      const modelOptions = openMenu.locator('[role="option"]');
      if ((await modelOptions.count()) > 0) {
        await modelOptions.first().click();
      } else {
        await page.keyboard.press('Escape');
      }
      await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
      await page.waitForTimeout(180);

      await assertNoHorizontalOverflow(
        page,
        'Settings tab subagents active orchestrator (1366x840)',
        ['.application-settings-pane', '.application-settings__column']
      );
      await captureArtifactScreenshot(page, artifactsDir, '04c-settings-subagents-active-1366x840');

      // Restore Automatic / Automático cleanly
      await assertVisibleAndClickableRect(orchProviderCombo, 'Orchestrator provider combobox (restore)');
      await orchProviderCombo.click();
      await openMenu.waitFor({ state: 'visible', timeout: 5_000 });
      await openMenu.locator('[role="option"]', { hasText: /^(Automatic|Automático)/i }).first().click();
      await openMenu.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
      await orchModelCombo.waitFor({ state: 'hidden', timeout: 5_000 });
      await page.waitForTimeout(150);

      await page.setViewportSize({ width: 960, height: 680 });
      await page.waitForTimeout(180);
      await assertNoHorizontalOverflow(page, 'Settings tab subagents compact (960x680)', [
        '.application-settings-pane',
        '.application-settings__column',
      ]);
      await captureArtifactScreenshot(page, artifactsDir, '04b-settings-subagents-960x680');

      await page.setViewportSize({ width: 1366, height: 840 });
      await page.waitForTimeout(180);
    }

    if (tab.id === 'changelog') {
      const releaseCards = pane.locator('section.settings-changelog__release');
      await releaseCards.first().waitFor({ state: 'visible', timeout: 8_000 });
      const initialCount = await releaseCards.count();
      if (initialCount !== 2) {
        throw new Error(`Expected ChangelogTab to render 2 releases initially, got ${initialCount}`);
      }
      const showEarlierBtn = pane.getByRole('button', {
        name: /Show earlier versions|Mostrar versiones anteriores/i,
      });
      await showEarlierBtn.scrollIntoViewIfNeeded();
      await assertVisibleAndClickableRect(showEarlierBtn, 'Changelog Show earlier versions button');
      await showEarlierBtn.click();
      await page.waitForTimeout(160);
      const expandedCount = await releaseCards.count();
      if (expandedCount <= initialCount) {
        throw new Error(`Expected ChangelogTab to expand beyond ${initialCount} releases, got ${expandedCount}`);
      }
      const collapseBtn = pane.getByRole('button', {
        name: /Collapse history|Contraer historial/i,
      });
      await collapseBtn.scrollIntoViewIfNeeded();
      await assertVisibleAndClickableRect(collapseBtn, 'Changelog Collapse history button');
      await collapseBtn.click();
      await page.waitForTimeout(160);
      const collapsedCount = await releaseCards.count();
      if (collapsedCount !== 2) {
        throw new Error(`Expected ChangelogTab to collapse back to 2 releases, got ${collapsedCount}`);
      }
      await page.evaluate(() => {
        const scrollEl = document.querySelector(
          'section.application-settings-pane[data-settings-tab="changelog"] .application-settings'
        );
        if (scrollEl) scrollEl.scrollTop = 0;
      });
      await page.waitForTimeout(120);
    }

    if (tab.screenshot) {
      await captureArtifactScreenshot(page, artifactsDir, tab.screenshot);
    }
  }

  // 3. Close Settings cleanly via the modal close button.
  await page.evaluate(() => {
    const scrollEl = document.querySelector('.application-settings-pane .application-settings');
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(120);
  const closeBtn = dialog.locator('button.settings-modal-close');
  await assertVisibleAndClickableRect(closeBtn, 'Settings modal close button');
  await closeBtn.click();
  await backdrop.waitFor({ state: 'hidden', timeout: 10_000 });

  // 4. Open Kite Tasks (TicketsView) via RightDock tab navigation.
  await openTasksRightDockTab(page);
  const ticketsPane = page.locator('section.tickets-pane[aria-label="Tasks"], section.tickets-pane[aria-label="Tareas"]');
  await ticketsPane.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, 'Tasks view (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="app-browser-sidebar"]',
    'section.tickets-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03-tasks-view-1366x840');

  // 5. Verify compact viewport (960x680) on Tasks view.
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);

  await assertNoHorizontalOverflow(page, 'Tasks view compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="app-browser-sidebar"]',
    'section.tickets-pane',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '04-tasks-compact-960x680');

  // 6. Exercise ODD 6 composable RightDock panels (Quotas & Cost + Skills) at 1366x840 via real New tab menu
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(150);

  // Confirm legacy built-in Apps section and all 4 mini-apps are absent from New tab by default
  const cleanNewTabBtn = page.locator('button[aria-label="New tab"], button[aria-label="Nueva pestaña"]').first();
  if (!(await cleanNewTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await cleanNewTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }
  await cleanNewTabBtn.click();
  const cleanMenu = page.locator('[role="menu"][aria-label="New tab"], [role="menu"][aria-label="Nueva pestaña"]');
  await cleanMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const legacyAppMatches = await cleanMenu
    .locator('.ui-menu__heading, .ui-menu__row-title')
    .evaluateAll((els) =>
      els
        .map((el) => (el.textContent || '').trim())
        .filter((txt) =>
          /^(Apps|Focus timer|Focus Timer|Focus Timer & Sprints|Focus Timer y Sprints|Scratchpad|Workspace Scratchpad|Workspace Pinboard|Tablero del Workspace|Bomb Sprint|KiteVerse|KiteVerse \(Showcase\))$/i.test(
            txt
          )
        )
    );
  if (legacyAppMatches.length > 0) {
    throw new Error(`Legacy built-in apps still present in default New tab menu: ${legacyAppMatches.join(', ')}`);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);

  await openRightDockTabByKind(page, 'quotas', /^(Quotas & Cost|Cuotas y costo|Cuotas y Costo)$/i, 'Quotas & Cost');
  await page.locator('[data-testid="quotas-mode-bars"], [data-testid="quotas-empty-state"], .quotas-panel').first().waitFor({
    state: 'visible',
    timeout: 8_000,
  });
  const radialTab = page.getByRole('tab', { name: 'Radial' });
  if (await radialTab.isVisible().catch(() => false)) {
    await radialTab.click();
    await page.waitForTimeout(150);
  }
  const quotasPanel = page.locator('[data-testid="quotas-telemetry-panel"]').first();
  if (await quotasPanel.isVisible().catch(() => false)) {
    const quotaBox = await page.evaluate(() => {
      const dockPage = document.querySelector('.app-browser-sidebar__page');
      const panel = document.querySelector('[data-testid="quotas-telemetry-panel"]');
      if (!dockPage || !panel) return null;
      const p = dockPage.getBoundingClientRect();
      const el = panel.getBoundingClientRect();
      return { pageW: p.width, elW: el.width, ratio: p.width > 0 ? el.width / p.width : 0 };
    });
    if (!quotaBox || quotaBox.ratio < 0.95) {
      throw new Error(`Quotas panel did not fill RightDock width: ${JSON.stringify(quotaBox)}`);
    }
  }
  await assertNoHorizontalOverflow(page, 'Quotas Dock panel (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '05-dock-quotas-radial-1366x840');

  await openRightDockTabByKind(page, 'skills', /^(Skills|Habilidades)$/, 'Skills');
  await page.locator('[data-testid="skills-launcher-panel"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(150);
  await assertNoHorizontalOverflow(page, 'Skills Dock panel (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="skills-launcher-panel"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06-dock-skills-1366x840');

  // Verify unified Prompts panel renders canonical PromptDeckMod (S5)
  await openRightDockTabByKind(page, 'prompts', /^(Prompts|Biblioteca de Prompts)$/i, 'Prompts');
  await page.locator('[data-testid="prompt-deck-dock"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="prompt-deck-search"]').first().waitFor({ state: 'visible', timeout: 5_000 });
  await assertNoHorizontalOverflow(page, 'Unified Prompts Dock panel (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="prompt-deck-dock"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06a-dock-prompts-unified-1366x840');
  const promptsCloseBtn = page.locator('.side-panel-tab[data-kind="prompts"] button.side-panel-tab__close').first();
  if (await promptsCloseBtn.isVisible().catch(() => false)) {
    await promptsCloseBtn.click();
    await page.waitForTimeout(100);
  }

  await openRightDockTabByKind(page, 'odd-tracker', /^(ODD Tracker|Seguimiento ODD)$/, 'ODD Tracker');
  await page.locator('[data-testid="odd-tracker-summary"]').first().waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="odd-card-auth-session-refresh"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="odd-card-strip-auth-session-refresh"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('[data-testid="odd-card-workspace-telemetry-hud"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'ODD Tracker Dock panel (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="odd-tracker-summary"]',
    '[data-testid="odd-card-auth-session-refresh"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06b-dock-odd-tracker-1366x840');

  const assertOddTrackerFillsDock = async (label, childSelector = null) => {
    const metrics = await page.evaluate((sel) => {
      const dockPage = document.querySelector('.app-browser-sidebar__page');
      const panel = document.querySelector('[data-testid="odd-tracker-panel"]');
      const child = sel ? document.querySelector(sel) : null;
      if (!dockPage || !panel) return null;
      const pageRect = dockPage.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const childRect = child ? child.getBoundingClientRect() : null;
      return {
        pageW: Math.round(pageRect.width),
        panelW: Math.round(panelRect.width),
        panelRatio: pageRect.width > 0 ? panelRect.width / pageRect.width : 0,
        childW: childRect ? Math.round(childRect.width) : null,
        childRatio: childRect && panelRect.width > 0 ? childRect.width / panelRect.width : null,
      };
    }, childSelector);
    if (!metrics || metrics.panelRatio < 0.95) {
      throw new Error(`${label}: ODD Tracker shrank horizontally (${JSON.stringify(metrics)})`);
    }
    if (childSelector && (metrics.childRatio === null || metrics.childRatio < 0.88)) {
      throw new Error(`${label}: ${childSelector} did not utilize panel width (${JSON.stringify(metrics)})`);
    }
  };

  await assertOddTrackerFillsDock('ODD Tracker Abiertos (1366x840)');

  const oddPanelRoot = page.locator('[data-testid="odd-tracker-panel"]');
  await oddPanelRoot.getByRole('tab', { name: /^(Completed|Completados)/i }).click();
  await page.locator('[data-testid="odd-card-icon-system-baseline"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(140);
  await assertOddTrackerFillsDock('ODD Tracker Completados wide (1366x840)', '[data-testid="odd-card-icon-system-baseline"]');

  await oddPanelRoot.getByRole('tab', { name: /^(Open|Abiertos)/i }).click();
  await page.locator('[data-testid="odd-card-auth-session-refresh"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(140);
  await assertOddTrackerFillsDock('ODD Tracker Completados->Abiertos wide (1366x840)', '[data-testid="odd-tracker-summary"]');

  const oddSearch = oddPanelRoot.getByRole('searchbox', {
    name: /^(Search ODDs or tasks|Buscar ODDs o tareas)$/i,
  });
  await oddSearch.fill('zzz-no-match-odd');
  await page.locator('[data-testid="odd-tracker-empty"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForTimeout(160);
  await assertOddTrackerFillsDock('ODD Tracker wide empty Abiertos (1366x840)', '[data-testid="odd-tracker-empty"]');
  await assertNoHorizontalOverflow(page, 'ODD Tracker wide empty Abiertos (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="odd-tracker-panel"]',
    '[data-testid="odd-tracker-empty"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06d-dock-odd-tracker-wide-empty-1366x840');

  await oddSearch.fill('');
  await page.locator('[data-testid="odd-card-auth-session-refresh"]').waitFor({ state: 'visible', timeout: 5_000 });
  const exitFullscreenBtn = page.locator(
    '[data-testid="app-browser-sidebar"] button[title="Exit full screen"], [data-testid="app-browser-sidebar"] button[title="Salir de pantalla completa"]'
  ).first();
  if (await exitFullscreenBtn.isVisible().catch(() => false)) {
    await exitFullscreenBtn.click();
    await page.waitForTimeout(200);
  }

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'ODD Tracker Dock panel (960x680)', [
    '[data-testid="app-browser-sidebar"]',
    '[data-testid="odd-tracker-summary"]',
    '[data-testid="odd-card-auth-session-refresh"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '06c-dock-odd-tracker-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(150);

  // 6b. Install 4 optional v2 interactive Mods from Sidebar Customizations (Gallery) -> Mods and verify live in RightDock
  const sidebarCustomizationsBtn = page.locator('[data-testid="sidebar-nav-marketplace"]').first();
  await assertVisibleAndClickableRect(sidebarCustomizationsBtn, 'Sidebar Customizations button (open for Mod install)');
  await sidebarCustomizationsBtn.click();
  const galleryForMods = page.locator('[data-testid="marketplace-view"]');
  await galleryForMods.waitFor({ state: 'visible', timeout: 10_000 });
  const modsPillarReopen = galleryForMods.locator('[data-testid="marketplace-pillar-mods"]');
  await modsPillarReopen.scrollIntoViewIfNeeded();
  await modsPillarReopen.click();
  await page.waitForTimeout(140);
  const mktModsGridReopen = galleryForMods.locator('[data-testid="marketplace-mods-grid"]');
  await mktModsGridReopen.waitFor({ state: 'visible', timeout: 18_000 });

  const interactiveModsToVerify = [
    {
      id: 'kite-verse',
      label: /^KiteVerse/i,
      testId: 'mod-kite-verse',
      shot: '06h-dock-mod-kite-verse-1366x840',
    },
  ];

  for (const modSpec of interactiveModsToVerify) {
    const tileTrigger = mktModsGridReopen
      .locator(`[data-testid="marketplace-mod-tile-${modSpec.id}"] .mkt-tile__trigger`)
      .first();
    await tileTrigger.scrollIntoViewIfNeeded();
    await tileTrigger.click();
    const modModal = page.locator('[data-testid="gallery-quick-preview-modal"]');
    await modModal.waitFor({ state: 'visible', timeout: 8_000 });
    const installBtn = modModal.locator('[data-testid="gallery-preview-action-install-enable"]');
    if (await installBtn.isVisible().catch(() => false)) {
      await installBtn.click();
      await modModal.locator('[data-testid="gallery-preview-action-toggle"]').waitFor({ state: 'visible', timeout: 12_000 });
    }
    await page.keyboard.press('Escape');
    await modModal.waitFor({ state: 'hidden', timeout: 5_000 });
  }

  // Close Gallery cleanly
  await galleryForMods.locator('[data-testid="marketplace-back-btn"]').click();
  await galleryForMods.waitFor({ state: 'hidden', timeout: 8_000 });
  await page.waitForTimeout(160);

  for (const modSpec of interactiveModsToVerify) {
    const addBtn = page.locator('button[aria-label="New tab"], button[aria-label="Nueva pestaña"]').first();
    await assertVisibleAndClickableRect(addBtn, `New tab for Mod ${modSpec.id}`);
    await addBtn.click();
    const menu = page.locator('[role="menu"][aria-label="New tab"], [role="menu"][aria-label="Nueva pestaña"]');
    await menu.waitFor({ state: 'visible', timeout: 5_000 });
    const row = menu.locator('[role="menuitem"]', { hasText: modSpec.label }).first();
    await row.waitFor({ state: 'visible', timeout: 5_000 });
    await row.click();
    const panel = page.locator(`[data-testid="${modSpec.testId}"]`).first();
    await panel.waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(160);
    const modBox = await page.evaluate((tid) => {
      const dockPage = document.querySelector('.app-browser-sidebar__page');
      const el = document.querySelector(`[data-testid="${tid}"]`);
      if (!dockPage || !el) return null;
      const p = dockPage.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { pageW: Math.round(p.width), elW: Math.round(r.width), ratio: p.width > 0 ? r.width / p.width : 0 };
    }, modSpec.testId);
    if (!modBox || modBox.ratio < 0.95) {
      throw new Error(`Interactive Mod "${modSpec.id}" did not fill RightDock width: ${JSON.stringify(modBox)}`);
    }
    const activeTabVisible = await page.evaluate(() => {
      const strip = document.querySelector('.side-panel-header__tabs');
      const selected = document.querySelector('.side-panel-tab.side-panel-tab--selected');
      if (!strip || !selected) return null;
      const sr = strip.getBoundingClientRect();
      const tr = selected.getBoundingClientRect();
      return {
        visible: tr.left >= sr.left - 2 && tr.right <= sr.right + 2 && tr.width >= 48,
        tabLeft: Math.round(tr.left),
        tabRight: Math.round(tr.right),
        stripLeft: Math.round(sr.left),
        stripRight: Math.round(sr.right),
      };
    });
    if (!activeTabVisible || !activeTabVisible.visible) {
      throw new Error(`Active Mod tab "${modSpec.id}" was clipped outside tab strip: ${JSON.stringify(activeTabVisible)}`);
    }
    await assertNoHorizontalOverflow(page, `Interactive Mod ${modSpec.id} (1366x840)`, [
      '[data-testid="app-browser-sidebar"]',
      `[data-testid="${modSpec.testId}"]`,
    ]);
    await captureArtifactScreenshot(page, artifactsDir, modSpec.shot);
  }

  // 7. Exercise ODD 7 Workspace Stages (Command Center + Plans Board) at 1366x840 and 960x680
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-workspace-stage', { detail: { stageId: 'command-center' } })
    );
  });
  await page.locator('[data-testid="workspace-stage-layer"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="cc-kpi-active-runs"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Command Center Stage (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-stage-layer"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '07-stage-command-center-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  const compactActiveTabVisible = await page.evaluate(() => {
    const strip = document.querySelector('.side-panel-header__tabs');
    const selected = document.querySelector('.side-panel-tab.side-panel-tab--selected');
    if (!strip || !selected) return null;
    const sr = strip.getBoundingClientRect();
    const tr = selected.getBoundingClientRect();
    return {
      visible: tr.left >= sr.left - 2 && tr.right <= sr.right + 2,
      tabLeft: Math.round(tr.left),
      tabRight: Math.round(tr.right),
      stripLeft: Math.round(sr.left),
      stripRight: Math.round(sr.right),
    };
  });
  if (compactActiveTabVisible && !compactActiveTabVisible.visible) {
    throw new Error(
      `Active RightDock tab scrolled out of view at 960x680: ${JSON.stringify(compactActiveTabVisible)}`
    );
  }
  await assertNoHorizontalOverflow(page, 'Command Center Stage compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-stage-layer"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '07b-stage-command-center-960x680');

  await page.setViewportSize({ width: 1366, height: 840 });
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-workspace-stage', { detail: { stageId: 'plans-board' } })
    );
  });
  await page.locator('[data-testid="plans-board-total-badge"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Plans Board Stage (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-stage-layer"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '08-stage-plans-board-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Plans Board Stage compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-stage-layer"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '08b-stage-plans-board-960x680');

  // Return cleanly to default workspace stage
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-workspace-stage', { detail: { stageId: 'default' } })
    );
  });
  await page.locator('[data-testid="workspace-stage-layer"]').waitFor({ state: 'hidden', timeout: 5_000 });

  // 8. Exercise standalone visual-first MarketplaceView via Left Sidebar Customizations button,
  //    migrated Plugins Installed runtime controls, Split Detail Modal, Live LayoutPreviewHud,
  //    new structural layout Agent Board, and interactive mods.
  const openGallerySidebarBtn = page.locator('[data-testid="sidebar-nav-marketplace"]').first();
  await openGallerySidebarBtn.waitFor({ state: 'visible', timeout: 8_000 });
  await assertVisibleAndClickableRect(openGallerySidebarBtn, 'Sidebar Customizations button');
  await openGallerySidebarBtn.click();

  const marketplaceView = page.locator('[data-testid="marketplace-view"]');
  await marketplaceView.waitFor({ state: 'visible', timeout: 10_000 });

  // 8a-plugins. Unified 5-pillar Marketplace defaults to Plugins & MCPs (19 curated verified plugins + brand logos + guided setup)
  const mktPluginsPillarBtn = marketplaceView.locator('[data-testid="marketplace-pillar-plugins"]');
  await mktPluginsPillarBtn.waitFor({ state: 'visible', timeout: 8_000 });
  await mktPluginsPillarBtn.click();
  await marketplaceView.locator('[data-testid="marketplace-subtab-gallery"]').click();

  // Verify migrated Plugins -> Installed controls (Kite Core modules + Shared System Roots opt-in OFF)
  await marketplaceView.locator('[data-testid="marketplace-subtab-installed"]').click();
  const mktCoreSection = marketplaceView.locator('[data-testid="kite-core-modules-section"]');
  await mktCoreSection.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await mktCoreSection.locator('.plugin-core-card').count()) < 5) {
    throw new Error('Expected >= 5 built-in Kite Core module cards inside Gallery -> Plugins -> Installed');
  }
  const mktSharedRootsSwitch = marketplaceView.locator('[data-testid="shared-roots-optin-card"] button[role="switch"]');
  await mktSharedRootsSwitch.waitFor({ state: 'visible', timeout: 8_000 });
  if ((await mktSharedRootsSwitch.getAttribute('aria-checked')) !== 'false') {
    throw new Error('Expected Shared System Roots switch to default to false');
  }
  await assertNoHorizontalOverflow(page, 'MarketplaceView Plugins Installed (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '[data-testid="marketplace-installed-plugins"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09a0-marketplace-plugins-installed-1366x840');
  const mktSharedRootsCard = marketplaceView.locator('[data-testid="shared-roots-optin-card"]');
  await mktSharedRootsCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  await captureArtifactScreenshot(page, artifactsDir, '09a1-marketplace-shared-roots-card-1366x840');

  // Verify SidecarUnavailableState renders calm actionable UI (not red Crashed) and closes cleanly
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-sidecar', {
        detail: { sidecarId: 'uninstalled-ext/demo-panel', title: 'Demo Panel' },
      })
    );
  });
  const unavailableSidecar = page.locator('[data-testid="sidecar-unavailable-state"]');
  await unavailableSidecar.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await unavailableSidecar.getAttribute('data-availability-status')) !== 'notInstalled') {
    throw new Error('Expected SidecarUnavailableState to diagnose missing sidecar as notInstalled');
  }
  await captureArtifactScreenshot(page, artifactsDir, '09a2-sidecar-unavailable-state-1366x840');
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await captureArtifactScreenshot(page, artifactsDir, '09a3-sidecar-unavailable-state-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);
  const closeUnavailableBtn = unavailableSidecar.locator('[data-testid="sidecar-close-tab-btn"]');
  await assertVisibleAndClickableRect(closeUnavailableBtn, 'Sidecar unavailable Close tab button');
  await closeUnavailableBtn.click();
  await unavailableSidecar.waitFor({ state: 'hidden', timeout: 8_000 });
  await page.evaluate(() => {
    const scroller = document.querySelector('.mkt-view__scroll');
    if (scroller) scroller.scrollTop = 0;
  });
  await marketplaceView.locator('[data-testid="marketplace-subtab-gallery"]').click();
  await page.waitForTimeout(320);
  const mktStitchCard = marketplaceView
    .locator('article.plugin-catalog__card', { hasText: /Google Stitch/i })
    .first();
  await mktStitchCard.waitFor({ state: 'visible', timeout: 15_000 });
  const mktPluginCardsCount = await marketplaceView.locator('article.plugin-catalog__card').count();
  if (mktPluginCardsCount < 19) {
    throw new Error(`Expected >= 19 verified curated plugins in Marketplace Plugins & MCPs, got ${mktPluginCardsCount}`);
  }
  await assertVisibleAndClickableRect(
    marketplaceView.locator('[data-testid="catalog-add-custom-mcp-btn"]'),
    'Marketplace + Add Custom MCP button'
  );
  await assertNoHorizontalOverflow(page, 'MarketplaceView Plugins & MCPs (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '.plugin-catalog',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09-marketplace-plugins-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'MarketplaceView Plugins & MCPs compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '.plugin-catalog',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09-marketplace-plugins-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);

  // Install Google Stitch from Marketplace -> verify guided setup modal auto-opens for missing STITCH_API_KEY
  await mktStitchCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  const mktStitchInstallBtn = mktStitchCard.getByRole('button', { name: /^(Install|Instalar)$/i });
  await assertVisibleAndClickableRect(mktStitchInstallBtn, 'Marketplace Google Stitch Install button');
  await mktStitchInstallBtn.click();
  const guidedSetupModal = page.locator('[data-testid="plugin-setup-modal"]');
  await guidedSetupModal.waitFor({ state: 'visible', timeout: 12_000 });
  await captureArtifactScreenshot(page, artifactsDir, '09-marketplace-plugin-guided-setup-1366x840');
  await page.keyboard.press('Escape');
  await guidedSetupModal.waitFor({ state: 'hidden', timeout: 6_000 });
  await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke('plugin_runtime_uninstall', { request: { dirId: 'google-stitch' } }).catch(() => {});
    window.dispatchEvent(new CustomEvent('kite:plugins-updated'));
  });
  await page.waitForTimeout(160);

  // Switch to Layouts pillar
  const mktLayoutsTabInitial = marketplaceView.locator('[data-testid="marketplace-pillar-layouts"]');
  await mktLayoutsTabInitial.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await assertVisibleAndClickableRect(mktLayoutsTabInitial, 'Marketplace Layouts pillar tab');
  await mktLayoutsTabInitial.click();

  const mktLayoutsGrid = marketplaceView.locator('[data-testid="marketplace-layouts-grid"]');
  await mktLayoutsGrid.waitFor({ state: 'visible', timeout: 18_000 });

  for (const newLayoutId of ['board', 'threads', 'zen', 'workbench', 'plans']) {
    const tile = mktLayoutsGrid.locator(`[data-testid="marketplace-layout-tile-${newLayoutId}"]`);
    await tile.waitFor({ state: 'visible', timeout: 12_000 });
    await tile.scrollIntoViewIfNeeded();
    await assertLoadedRealPreviewImages(
      page,
      `[data-testid="marketplace-layout-tile-${newLayoutId}"]`,
      'img.mkt-tile__img',
      `Marketplace Layout "${newLayoutId}" real WebP thumbnail`
    );
  }
  await page.evaluate(() => {
    const scrollEl = document.querySelector('.mkt-view__scroll');
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(180);
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="marketplace-layouts-grid"]',
    'img.mkt-tile__img',
    'Marketplace Layouts grid real WebP thumbnails (09a)'
  );
  await assertNoHorizontalOverflow(page, 'MarketplaceView Layouts (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '[data-testid="marketplace-layouts-grid"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09a-marketplace-layouts-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, 'MarketplaceView Layouts compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '[data-testid="marketplace-layouts-grid"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09b-marketplace-layouts-960x680');

  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);

  // 8a-default. Clicking Default tile in MarketplaceView Explorar opens detail modal specifically on Default with loaded <img>
  const defaultTileTrigger = mktLayoutsGrid
    .locator('[data-testid="marketplace-layout-tile-default"] .mkt-tile__trigger')
    .first();
  await defaultTileTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await assertVisibleAndClickableRect(defaultTileTrigger, 'Marketplace Default layout tile');
  await defaultTileTrigger.click();

  const mktDetailModal = page.locator('[data-testid="gallery-quick-preview-modal"]');
  await mktDetailModal.waitFor({ state: 'visible', timeout: 8_000 });
  const defaultModalTitle = (await mktDetailModal.locator('.gqp-header__title').textContent())?.trim() ?? '';
  if (!/default/i.test(defaultModalTitle)) {
    throw new Error(
      `Expected Marketplace Default tile to open Default detail modal, got title: "${defaultModalTitle}"`
    );
  }
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="gallery-quick-preview-modal"]',
    'img[data-testid="layout-real-preview-img"]',
    'Marketplace Detail Modal Default layout real image (09g)'
  );
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Marketplace Detail Modal Default layout (1366x840)', [
    '[data-testid="gallery-quick-preview-modal"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09g-marketplace-detail-default-1366x840');
  await page.keyboard.press('Escape');
  await mktDetailModal.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(120);

  // 8a-refresh. Clicking Actualizar refreshes catalog & clears preview cache cleanly with loaded thumbnails
  const mktRefreshBtn = marketplaceView.locator('[data-testid="marketplace-refresh-btn"]');
  await assertVisibleAndClickableRect(mktRefreshBtn, 'Marketplace Actualizar button');
  await mktRefreshBtn.click();
  await page.waitForTimeout(260);
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="marketplace-layouts-grid"]',
    'img.mkt-tile__img',
    'Marketplace Layouts grid real WebP thumbnails after Actualizar'
  );

  // 8b. Split Marketplace Detail Modal (S3) on Layout (board)
  const agentBoardTrigger = mktLayoutsGrid
    .locator('[data-testid="marketplace-layout-tile-board"] .mkt-tile__trigger')
    .first();
  await agentBoardTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  await assertVisibleAndClickableRect(agentBoardTrigger, 'Marketplace board tile');
  await agentBoardTrigger.click();

  await mktDetailModal.waitFor({ state: 'visible', timeout: 8_000 });
  await mktDetailModal.locator('[data-testid="gallery-detail-inspector-layout"]').waitFor({
    state: 'visible',
    timeout: 8_000,
  });
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="gallery-quick-preview-modal"]',
    'img[data-testid="layout-real-preview-img"]',
    'Marketplace Detail Modal Layout (board) real image (09c)'
  );
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Marketplace Detail Modal Layout (1366x840)', [
    '[data-testid="gallery-quick-preview-modal"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09c-marketplace-detail-layout-1366x840');
  await page.keyboard.press('Escape');
  await mktDetailModal.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(140);

  // 8c. Marketplace Mods Pillar & Split Detail Modal (S3 + S5)
  const mktModsPillarBtn = marketplaceView.locator('[data-testid="marketplace-pillar-mods"]');
  await mktModsPillarBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(mktModsPillarBtn, 'Marketplace Mods pillar tab');
  await mktModsPillarBtn.click();

  const mktModsGrid = marketplaceView.locator('[data-testid="marketplace-mods-grid"]');
  await mktModsGrid.waitFor({ state: 'visible', timeout: 18_000 });

  for (const newModId of ['mcp-hub', 'kite-verse', 'quick-notes', 'decisions-inbox', 'git-workbench', 'usage-insights']) {
    const modTile = mktModsGrid.locator(`[data-testid="marketplace-mod-tile-${newModId}"]`);
    await modTile.waitFor({ state: 'visible', timeout: 12_000 });
    await modTile.scrollIntoViewIfNeeded();
    await assertLoadedRealPreviewImages(
      page,
      `[data-testid="marketplace-mod-tile-${newModId}"]`,
      'img.mkt-tile__img',
      `Marketplace Mod "${newModId}" real WebP thumbnail`
    );
  }
  await page.evaluate(() => {
    const scrollEl = document.querySelector('.mkt-view__scroll');
    if (scrollEl) scrollEl.scrollTop = 0;
  });
  await page.waitForTimeout(180);
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="marketplace-mods-grid"]',
    'img.mkt-tile__img',
    'Marketplace Mods grid real WebP thumbnails (09d)'
  );
  await assertAllVisiblePreviewImagesHealthy(
    page,
    '[data-testid="marketplace-mods-grid"]',
    'img.mkt-tile__img',
    'Marketplace Mods grid zero broken images (1366x840)'
  );
  await assertNoHorizontalOverflow(page, 'MarketplaceView Mods (1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '[data-testid="marketplace-mods-grid"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09d-marketplace-mods-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertAllVisiblePreviewImagesHealthy(
    page,
    '[data-testid="marketplace-mods-grid"]',
    'img.mkt-tile__img',
    'Marketplace Mods grid zero broken images (960x680)'
  );
  await assertNoHorizontalOverflow(page, 'MarketplaceView Mods compact (960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="marketplace-view"]',
    '[data-testid="marketplace-mods-grid"]',
  ]);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);

  const quickNotesTrigger = mktModsGrid
    .locator('[data-testid="marketplace-mod-tile-quick-notes"] .mkt-tile__trigger')
    .first();
  await quickNotesTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  await assertVisibleAndClickableRect(quickNotesTrigger, 'Marketplace quick-notes tile');
  await quickNotesTrigger.click();

  await mktDetailModal.waitFor({ state: 'visible', timeout: 8_000 });
  await mktDetailModal.locator('[data-testid="gallery-detail-inspector-mod"]').waitFor({
    state: 'visible',
    timeout: 8_000,
  });
  await assertLoadedRealPreviewImages(
    page,
    '[data-testid="gallery-quick-preview-modal"]',
    'img[data-testid="mod-real-preview-img"]',
    'Marketplace Detail Modal Mod (quick-notes) real image (09e)'
  );
  await page.waitForTimeout(160);
  await assertNoHorizontalOverflow(page, 'Marketplace Detail Modal Mod (1366x840)', [
    '[data-testid="gallery-quick-preview-modal"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09e-marketplace-detail-mod-1366x840');
  await page.keyboard.press('Escape');
  await mktDetailModal.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(140);

  // 8c-minimods. Install & enable mcp-hub Mini-Mod in titlebar.pill -> verify TitleBar pill + compact popover at 1366x840 & 960x680
  const mcpHubTrigger = mktModsGrid
    .locator('[data-testid="marketplace-mod-tile-mcp-hub"] .mkt-tile__trigger')
    .first();
  await mcpHubTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  await assertVisibleAndClickableRect(mcpHubTrigger, 'Marketplace mcp-hub tile');
  await mcpHubTrigger.click();
  await mktDetailModal.waitFor({ state: 'visible', timeout: 8_000 });
  const mcpHubActionBtn = mktDetailModal
    .locator('[data-testid="gallery-preview-action-install-enable"], [data-testid="gallery-preview-action-toggle"]')
    .first();
  await assertVisibleAndClickableRect(mcpHubActionBtn, 'Marketplace mcp-hub install/enable button');
  await mcpHubActionBtn.click();
  await page.keyboard.press('Escape');
  await mktDetailModal.waitFor({ state: 'hidden', timeout: 6_000 });

  const mcpHubPill = page.locator('[data-testid="titlebar-mod-pill-mcp-hub"]');
  await mcpHubPill.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(mcpHubPill, 'TitleBar mcp-hub mini-mod pill');
  await mcpHubPill.click();
  const mcpHubPopover = page.locator('[data-testid="titlebar-mod-popover-mcp-hub"]');
  await mcpHubPopover.waitFor({ state: 'visible', timeout: 8_000 });
  await assertNoHorizontalOverflow(page, 'StatusBar mcp-hub Mini-Mod popover (1366x840)', [
    '[data-testid="workspace-status-bar"]',
    '[data-testid="titlebar-mod-popover-mcp-hub"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09j-titlebar-minimod-mcp-hub-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'StatusBar mcp-hub Mini-Mod popover compact (960x680)', [
    '[data-testid="workspace-status-bar"]',
    '[data-testid="titlebar-mod-popover-mcp-hub"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09k-titlebar-minimod-mcp-hub-960x680');
  await page.keyboard.press('Escape');
  await mcpHubPopover.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(140);
  await page.evaluate(async () => {
    localStorage.removeItem('kite.regionModsState.v1');
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke('uninstall_mod_pack', { id: 'mcp-hub' }).catch(() => {});
    window.dispatchEvent(new CustomEvent('kite:region-mods-changed'));
  });
  await page.waitForTimeout(140);

  // 8d. Install & apply live rebuilt layout (board) -> verify AgentBoardBand + live workspace -> restore default cleanly
  const mktLayoutsPillarBtn = marketplaceView.locator('[data-testid="marketplace-pillar-layouts"]');
  await mktLayoutsPillarBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(mktLayoutsPillarBtn, 'Marketplace Layouts pillar tab (reopen)');
  await mktLayoutsPillarBtn.click();
  await mktLayoutsGrid.waitFor({ state: 'visible', timeout: 12_000 });

  await agentBoardTrigger.scrollIntoViewIfNeeded();
  await page.waitForTimeout(120);
  await assertVisibleAndClickableRect(agentBoardTrigger, 'Marketplace board tile (install & apply)');
  await agentBoardTrigger.click();
  await mktDetailModal.waitFor({ state: 'visible', timeout: 8_000 });

  const applyBoardBtn = mktDetailModal.locator('[data-testid="gallery-preview-action-apply"]');
  if (!(await applyBoardBtn.isVisible().catch(() => false))) {
    const downloadBoardBtn = mktDetailModal.locator('[data-testid="gallery-preview-action-download"]');
    await assertVisibleAndClickableRect(
      downloadBoardBtn,
      'Marketplace detail modal Descargar button (board)'
    );
    await downloadBoardBtn.click();
    await applyBoardBtn.waitFor({ state: 'visible', timeout: 15_000 });
  }
  await assertVisibleAndClickableRect(
    applyBoardBtn,
    'Marketplace detail modal Aplicar button (board)'
  );
  await applyBoardBtn.click();
  await page.waitForTimeout(220);

  await page.keyboard.press('Escape');
  await mktDetailModal.waitFor({ state: 'hidden', timeout: 5_000 });
  await page.waitForTimeout(120);

  const mktBackBtn = marketplaceView.locator('[data-testid="marketplace-back-btn"]');
  await assertVisibleAndClickableRect(mktBackBtn, 'Marketplace back button');
  await mktBackBtn.click();
  await marketplaceView.waitFor({ state: 'hidden', timeout: 8_000 });

  const boardComposer = page.locator('[data-testid="layout-shell-composer"][data-layout-composer-id="board"]');
  await boardComposer.waitFor({ state: 'visible', timeout: 10_000 });
  await page.locator('[data-testid="layout-band-agent-board"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="layout-board-columns"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.locator('[data-testid="layout-live-workspace-slot"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(200);

  await assertFullHeightShellChrome(page, 'Agent Board Live Workspace (board 1366x840)');
  await assertNoHorizontalOverflow(page, 'Agent Board Live Workspace (board 1366x840)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '[data-testid="layout-shell-composer"]',
    '[data-testid="layout-band-agent-board"]',
    '[data-testid="layout-live-workspace-slot"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09f-agent-board-stage-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, 'Agent Board Live Workspace compact (board 960x680)', [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    '[data-testid="layout-shell-composer"]',
    '[data-testid="layout-band-agent-board"]',
    '[data-testid="layout-live-workspace-slot"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '09h-agent-board-stage-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(160);

  // Cleanly restore default layout via AgentBoardBand Layouts button -> Gallery -> Layouts -> Installed -> Reset to Default
  const restoreLayoutsBtn = page.locator('[data-testid="layout-open-settings-btn"]').first();
  await assertVisibleAndClickableRect(restoreLayoutsBtn, 'Agent Board Layouts button (restore default)');
  await restoreLayoutsBtn.click();
  await marketplaceView.waitFor({ state: 'visible', timeout: 8_000 });
  const installedLayoutsTab = marketplaceView.locator('[data-testid="marketplace-subtab-installed"]');
  await assertVisibleAndClickableRect(installedLayoutsTab, 'Gallery Layouts Installed tab (teardown)');
  await installedLayoutsTab.click();
  const installedLayoutsGrid = marketplaceView.locator('[data-testid="marketplace-installed-layouts-grid"]');
  await installedLayoutsGrid.waitFor({ state: 'visible', timeout: 8_000 });

  // Verify shell-level LayoutPreviewHud works directly from Gallery without Settings open
  const boardInstalledCard = installedLayoutsGrid.locator('[data-testid="template-installed-card-board"]');
  if (await boardInstalledCard.isVisible().catch(() => false)) {
    const previewBtn = boardInstalledCard.locator('button[data-action="preview"]').first();
    if (await previewBtn.isVisible().catch(() => false)) {
      await previewBtn.click();
      const previewHud = page.locator('[data-testid="layout-preview-hud"]');
      await previewHud.waitFor({ state: 'visible', timeout: 8_000 });
      await captureArtifactScreenshot(page, artifactsDir, '09l-gallery-layout-preview-hud-1366x840');
      await previewHud.locator('[data-testid="preview-hud-revert"]').click();
      await previewHud.waitFor({ state: 'hidden', timeout: 8_000 });
      await marketplaceView.waitFor({ state: 'visible', timeout: 8_000 });
    }
  }

  const restoreDefaultBtn = marketplaceView.getByRole('button', {
    name: /^(Reset to Default|Restablecer a Default)$/i,
  }).first();
  await restoreDefaultBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(restoreDefaultBtn, 'Reset to Default button (teardown)');
  await restoreDefaultBtn.click();
  await page.locator('[data-testid="layout-shell-composer"]').waitFor({ state: 'hidden', timeout: 8_000 });
  await page.waitForTimeout(120);
  const restoreCloseBtn = marketplaceView.locator('[data-testid="marketplace-back-btn"]');
  await restoreCloseBtn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);
  await assertVisibleAndClickableRect(restoreCloseBtn, 'Gallery back button (teardown)');
  await restoreCloseBtn.click();
  await marketplaceView.waitFor({ state: 'hidden', timeout: 8_000 });
  await backdrop.waitFor({ state: 'hidden', timeout: 5_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during SETTINGS-TASKS-01:\n${pageErrors.join('\n')}`);
  }
}
