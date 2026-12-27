import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchIsolatedDesktop } from '../e2e/launch-desktop.mjs';
import { assertNativeTauriShell, waitForBootCoverCleared } from '../e2e/assertions.mjs';
import {
  closeRightDockIfOpen,
  switchToSidebarThread,
  switchWorkModeViaCommandPalette,
} from '../e2e/helpers/thread-helpers.mjs';
import {
  REPO_ROOT,
  SEEDED_THREAD_ID,
  applyCaptureLocaleAndAnonymize,
  captureWebp,
  installQuotaMockAndSeedScratchpad,
  resolveNewestDesktopBinary,
  seedFocusTimerRunning,
  seedLiveModHostAndStores,
  seedShowCanvasViews,
  setupPreviewSandbox,
} from './capture-gallery-helpers.mjs';

import {
  BUILTIN_MOD_SPECS,
  CATALOG_MOD_IDS,
  CATALOG_MOD_SPECS,
  LAYOUT_PACK_IDS,
  installGitWorkbenchPrMock,
  installPreviewModMocks,
  seedBrowserAnnotatorPreviewPins,
} from './capture-gallery-specs.mjs';

const __filename = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  let outDir = path.join(REPO_ROOT, 'template-packs', 'previews');
  let binary = null;
  let only = null;
  let layoutsOnly = false;
  let modsOnly = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' && argv[i + 1]) outDir = path.resolve(REPO_ROOT, argv[++i]);
    else if (arg === '--binary' && argv[i + 1]) binary = argv[++i];
    else if (arg === '--only' && argv[i + 1]) {
      only = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg === '--layouts-only') layoutsOnly = true;
    else if (arg === '--mods-only') modsOnly = true;
  }
  return { outDir, binary, only, layoutsOnly, modsOnly };
}

function shouldRun(only, id) {
  return !only || only.has(id);
}

async function switchWorkMode(page, modeLabel) {
  const targetMode = modeLabel === 'Code' ? 'code' : 'chat';
  await switchWorkModeViaCommandPalette(page, targetMode);
  await page.waitForTimeout(320);
}

async function readRawPackThemeDefaults(layoutId) {
  if (layoutId === 'default') return null;
  try {
    const rawText = await fs.readFile(path.join(REPO_ROOT, 'template-packs', 'packs', layoutId, 'template.json'), 'utf8');
    const parsed = JSON.parse(rawText);
    const td = parsed?.themeDefaults;
    if (!td || typeof td !== 'object') return null;
    return {
      ...td,
      surfaceTranslucent: td.surfaceTranslucent ?? td.translucent,
      surfaceOpacity: td.surfaceOpacity ?? td.opacity,
      surfaceBlur: td.surfaceBlur ?? td.blur,
      surfaceContrast: td.surfaceContrast ?? td.contrast,
    };
  } catch {
    return null;
  }
}

async function resetThemeToDefault(page) {
  await page.evaluate(async () => {
    const {
      DEFAULT_THEME_CUSTOMIZATIONS,
      applyThemeCustomizationsToDocument,
      writeThemeCustomizations,
    } = await import('/src/lib/themeCustomizations.ts');
    const clean = {
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      backdrop: { ...DEFAULT_THEME_CUSTOMIZATIONS.backdrop },
      figure: { ...DEFAULT_THEME_CUSTOMIZATIONS.figure },
      surface: { ...DEFAULT_THEME_CUSTOMIZATIONS.surface },
      overrides: { ...DEFAULT_THEME_CUSTOMIZATIONS.overrides },
    };
    writeThemeCustomizations(clean);
    const applied = applyThemeCustomizationsToDocument(clean);
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: clean.appearanceMode,
          customizations: clean,
        },
      })
    );
  });
}

async function applyLayoutById(page, layoutId) {
  const rawThemeDefaults = await readRawPackThemeDefaults(layoutId);
  await resetThemeToDefault(page);
  await page.evaluate(async ({ id, rawDefaults }) => {
    const { DEFAULT_KITE_TEMPLATE } = await import('/src/lib/templates/templateSchema.ts');
    const {
      TEMPLATE_CHANGED_EVENT,
      applyTemplateToDocument,
      clearStoredActiveTemplate,
      writeStoredActiveTemplate,
    } = await import('/src/lib/templates/templateRuntime.ts');
    const { setScopedLayoutBinding } = await import('/src/lib/templates/layoutPreferences.ts');
    const { loadInstalledTemplateForRuntime } = await import('/src/lib/ipc/templateCatalog.ts');
    const { applyLayoutThemeDefaults } = await import('/src/components/views/settings/TemplateWireframePreview.tsx');

    const manifest = id === 'default' ? DEFAULT_KITE_TEMPLATE : await loadInstalledTemplateForRuntime(id);
    if (!manifest) throw new Error(`Failed loading installed template manifest for '${id}'.`);

    setScopedLayoutBinding('global', id);
    if (id === 'default') clearStoredActiveTemplate();
    else writeStoredActiveTemplate(manifest);
    applyTemplateToDocument(manifest);
    window.dispatchEvent(
      new CustomEvent(TEMPLATE_CHANGED_EVENT, {
        detail: { templateId: manifest.id, manifest, isPreview: false },
      })
    );
    window.dispatchEvent(
      new CustomEvent('kite:open-workspace-stage', {
        detail: { stageId: manifest.layout?.stagePreset || 'default' },
      })
    );
    await window.__TAURI_INTERNALS__.invoke('set_active_template_id', { id }).catch(() => {});

    if (id !== 'default') {
      const mergedDefaults = {
        ...(rawDefaults ?? {}),
        ...(manifest.themeDefaults ?? {}),
      };
      if (Object.keys(mergedDefaults).length > 0) {
        applyLayoutThemeDefaults(mergedDefaults);
      }
    }
  }, { id: layoutId, rawDefaults: rawThemeDefaults });
  await page.waitForTimeout(540);
}

async function resetModsAndEnable(page, modSpecs) {
  await page.evaluate(async (specs) => {
    const { enableMod, resetRegionModsState, setModRegions } = await import('/src/lib/mods/modRuntime.ts');
    resetRegionModsState();
    const byId = new Map();
    for (const item of specs) {
      const list = byId.get(item.id) || [];
      list.push(item.slot);
      byId.set(item.id, list);
    }
    for (const [id, slots] of byId.entries()) {
      enableMod(id, slots[0]);
      if (slots.length > 1) setModRegions(id, slots);
    }
  }, modSpecs);
  await page.waitForTimeout(240);
  await seedLiveModHostAndStores(page);
  await page.waitForTimeout(260);
}

async function closeClosableRightDockTabs(page) {
  for (let i = 0; i < 16; i += 1) {
    const closeBtn = page.locator('[data-testid="app-browser-sidebar"] button.side-panel-tab__close').first();
    if (!(await closeBtn.isVisible().catch(() => false))) break;
    await closeBtn.click().catch(() => {});
    await page.waitForTimeout(60);
  }
}

async function openBuiltinDockTab(page, kind, menuTitlePattern, keepOtherTabs = false) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]').first();
  if (!(await dock.isVisible().catch(() => false))) {
    await page.locator('[data-testid="side-panel-toggle"]:visible').first().click();
    await dock.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(240);
  }
  if (!keepOtherTabs) {
    await closeClosableRightDockTabs(page);
  }

  const tabSelect = page.locator(`.side-panel-tab[data-kind="${kind}"] button.side-panel-tab__select`).first();
  if (await tabSelect.isVisible().catch(() => false)) {
    await tabSelect.click();
    await page.waitForTimeout(240);
    return;
  }

  const newTabBtn = page.locator('[data-testid="app-browser-sidebar"] button[aria-label="New tab"]').first();
  await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await newTabBtn.click();
  const menu = page.locator('[role="menu"][aria-label="New tab"]');
  await menu.waitFor({ state: 'visible', timeout: 6_000 });
  const item = menu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: menuTitlePattern }) })
    .first();
  await item.click();
  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(260);
}

async function openBottomDrawerTabByKind(page, kind) {
  const tabBtn = page.locator(`.bottom-drawer__tab[data-kind="${kind}"] button.bottom-drawer__tab-select`).first();
  if (await tabBtn.isVisible().catch(() => false)) {
    await tabBtn.click();
    await page.waitForTimeout(260);
    return;
  }
  await page.evaluate(async (panelId) => {
    const { openPanelInRegion } = await import('/src/lib/panels/panelCommands.ts');
    openPanelInRegion(panelId, 'bottom-drawer', { source: 'preview-capture' });
  }, kind);
  await page.waitForTimeout(300);
}

const STATUS_BAR_PILL_FOCUS_SEL =
  '[data-testid="workspace-status-bar"] .kite-status-bar__mods .kite-mod-statusbar-chip, [data-testid="workspace-status-bar"] .kite-status-bar__mods button';

async function ensureActiveCodePaneTab(page) {
  const canvas = page.locator('.workspace-pane-canvas').first();
  if (!(await canvas.isVisible().catch(() => false))) {
    const termCard = page.locator('.workspace-empty__utility-card', { hasText: 'Terminal' }).first();
    if (await termCard.isVisible().catch(() => false)) {
      await termCard.click();
      await canvas.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      await page.waitForTimeout(700);
    }
  }
  const alreadyPopulated = await page.evaluate(() => Boolean(window.__kitePreviewCodeTerminalSeeded)).catch(() => false);
  if (!alreadyPopulated && (await canvas.isVisible().catch(() => false))) {
    await canvas.click().catch(() => {});
    await page.waitForTimeout(250);
    const cmd = [
      'function prompt { "quota-api [feat/quota-rollout]> " }',
      'cls',
      'Write-Host "Kite Code — quota-api (feat/quota-rollout)" -ForegroundColor Cyan',
      'Write-Host ""',
      'git log --oneline -n 4',
      'Write-Host ""',
      'git diff --stat',
      'Write-Host ""',
      'Write-Host "PASS  src/quota.test.ts (14 tests, 118 ms)" -ForegroundColor Green',
      'Write-Host "PASS  src/router.test.ts (9 tests, 64 ms)" -ForegroundColor Green',
    ].join('; ');
    await page.keyboard.type(cmd, { delay: 4 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1_400);
    await page.evaluate(() => {
      window.__kitePreviewCodeTerminalSeeded = true;
    }).catch(() => {});
  }
}

async function openInstalledModDock(page, modId) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]').first();
  if (!(await dock.isVisible().catch(() => false))) {
    const toggle = page.locator('[data-testid="side-panel-toggle"]:visible').first();
    await toggle.click().catch(() => {});
    const opened = await dock.waitFor({ state: 'visible', timeout: 4_000 }).then(() => true).catch(() => false);
    if (!opened) {
      await toggle.click().catch(() => {});
      await dock.waitFor({ state: 'visible', timeout: 12_000 });
    }
    await page.waitForTimeout(240);
  }
  await closeClosableRightDockTabs(page);
  await page.evaluate((id) => {
    window.dispatchEvent(new CustomEvent('kite:open-mod-tab', { detail: { modId: id } }));
  }, modId);
  await dock.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(320);
}

async function preinstallAllPacks(page, cleanCatalogUrl) {
  const modPaths = CATALOG_MOD_IDS.map((id) => ({
    id,
    folderPath: path.join(REPO_ROOT, 'template-packs', 'mods', id),
  }));

  await page.evaluate(
    async ({ layoutIds, catalogUrl, mods }) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      for (const id of layoutIds) {
        await invoke('install_template_pack', { id, catalogUrl });
      }
      for (const m of mods) {
        await invoke('sideload_local_mod_pack', { folderPath: m.folderPath });
      }
      const { hydrateInstalledModsIntoRegistry } = await import('/src/lib/ipc/modCatalog.ts');
      await hydrateInstalledModsIntoRegistry();
    },
    { layoutIds: LAYOUT_PACK_IDS, catalogUrl: cleanCatalogUrl, mods: modPaths }
  );
  await page.waitForTimeout(200);
}

async function closeExtraSplitPanes(page) {
  for (let i = 0; i < 6; i += 1) {
    const closeBtn = page.locator('[data-testid="thread-pane-close-btn"]').last();
    if (!(await closeBtn.isVisible().catch(() => false))) break;
    await closeBtn.click().catch(() => {});
    await page.waitForTimeout(140);
  }
}

async function setCaptureSidebarWidth(page, widthPx) {
  await page.evaluate(async (w) => {
    localStorage.setItem('kite:sidebar-width', String(w));
    const { setLayoutResizeOverride } = await import('/src/lib/templates/templateRuntime.ts');
    setLayoutResizeOverride('default', { sidebarWidthPx: w });
  }, widthPx);
  await page.waitForTimeout(260);
}

async function resetCapturePanelWidths(page) {
  await page.evaluate(async (threadId) => {
    localStorage.removeItem('kite:sidebar-width');
    const { resetLayoutResizeOverrides } = await import('/src/lib/templates/templateRuntime.ts');
    const { setDockScopeWidth } = await import('/src/components/dock/dockScopeStore.ts');
    resetLayoutResizeOverrides('default');
    setDockScopeWidth(`thread:${threadId}`, 420, window.innerWidth);
    setDockScopeWidth('thread:none', 420, window.innerWidth);
    setDockScopeWidth('code', 420, window.innerWidth);
  }, SEEDED_THREAD_ID);
  await page.waitForTimeout(240);
}

async function dragRightDockToWidth(page, targetWidthPx) {
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  const grip = dock.locator('.app-browser-sidebar__grip').first();
  const dockBox = await dock.boundingBox().catch(() => null);
  const gripBox = await grip.boundingBox().catch(() => null);
  if (!dockBox || !gripBox) return;
  const deltaX = Math.round(dockBox.width - targetWidthPx);
  if (Math.abs(deltaX) < 8) return;
  const startX = gripBox.x + gripBox.width / 2;
  const startY = gripBox.y + gripBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(260);
}

async function setRightDockWidth(page, targetWidthPx) {
  await page.evaluate(async ({ w, threadId }) => {
    const { setLayoutResizeOverride } = await import('/src/lib/templates/templateRuntime.ts');
    const { setDockScopeWidth } = await import('/src/components/dock/dockScopeStore.ts');
    setLayoutResizeOverride('default', { sideDockWidthPx: w });
    setDockScopeWidth(`thread:${threadId}`, w, window.innerWidth);
    setDockScopeWidth('thread:none', w, window.innerWidth);
    setDockScopeWidth('code', w, window.innerWidth);
  }, { w: targetWidthPx, threadId: SEEDED_THREAD_ID });
  await page.waitForTimeout(220);
  const dock = page.locator('[data-testid="app-browser-sidebar"]');
  const box = await dock.boundingBox().catch(() => null);
  if (box && Math.abs(box.width - targetWidthPx) >= 12) {
    await dragRightDockToWidth(page, targetWidthPx);
  }
}

async function captureAllLayouts(page, layoutsDir, only, results, workspaceDir) {
  await resetModsAndEnable(page, []);

  if (shouldRun(only, 'default')) {
    await applyLayoutById(page, 'default');
    await switchWorkMode(page, 'Thread');
    await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
    await openBuiltinDockTab(page, 'show', /^Show$/i);
    await page.locator('[data-testid="show-stats-block"]').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(260);
    results.push(await captureWebp(page, path.join(layoutsDir, 'default.webp'), { quality: 0.82 }));

    await switchWorkMode(page, 'Code');
    await ensureActiveCodePaneTab(page);
    await page.evaluate(() => {
      try {
        localStorage.setItem('kite.diffs.filetree.v1', 'false');
      } catch {}
    });
    await openBuiltinDockTab(page, 'diffs', /^Diffs$/i);
    await page.locator('[data-testid="app-browser-sidebar"]', { hasText: 'quota.ts' }).first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    await page.waitForTimeout(450);
    results.push(await captureWebp(page, path.join(layoutsDir, 'default--code.webp'), { quality: 0.82 }));
    await page.evaluate(() => {
      try {
        localStorage.removeItem('kite.diffs.filetree.v1');
      } catch {}
    });
    await switchWorkMode(page, 'Thread');
    await fs.rm(path.join(workspaceDir, 'Microsoft'), { recursive: true, force: true }).catch(() => {});
  }

  for (const layoutId of LAYOUT_PACK_IDS) {
    if (!shouldRun(only, layoutId)) continue;

    if (layoutId === 'workbench') {
      await switchWorkMode(page, 'Thread');
      await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
      await fs.rm(path.join(workspaceDir, 'Microsoft'), { recursive: true, force: true }).catch(() => {});
      await page.evaluate(() => {
        try {
          localStorage.setItem('kite.diffs.filetree.v1', 'false');
        } catch {}
      });
      await applyLayoutById(page, layoutId);
      await page
        .locator(`[data-testid="layout-shell-composer"][data-layout-composer-id="${layoutId}"]`)
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page.locator('[data-testid="layout-live-workspace-slot"]').waitFor({ state: 'visible', timeout: 8_000 });
      await seedLiveModHostAndStores(page, workspaceDir);
      await page.locator('[data-testid="sidebar-files-explorer-band"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="code-studio-header"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="side-files"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      // Wait for Changed list (already populated on load) or src/quota.ts, click to open live code + breadcrumb
      const changedQuotaBtn = page.locator('[data-testid="sidebar-files-explorer-band"] .sfe-change-row', { hasText: 'quota.ts' }).first();
      await changedQuotaBtn.waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      if (await changedQuotaBtn.isVisible().catch(() => false)) {
        await changedQuotaBtn.click().catch(() => {});
      } else {
        const quotaFileBtn = page.locator('[data-testid="sidebar-files-explorer-band"] button.sfe-row', { hasText: 'quota.ts' }).first();
        if (await quotaFileBtn.isVisible().catch(() => false)) {
          await quotaFileBtn.click().catch(() => {});
        }
      }
      await page.locator('[data-testid="code-studio-breadcrumb"]', { hasText: 'quota.ts' }).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.locator('[data-testid="side-files"]', { hasText: 'evaluateDailyQuota' }).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(450);
      results.push(await captureWebp(page, path.join(layoutsDir, `${layoutId}.webp`), { quality: 0.84 }));

      // Capture the Review tab state of Code Studio (wait for lazy DiffsView to finish loading)
      const reviewToggle = page.locator('[data-testid="code-studio-toggle-review"]').first();
      if (await reviewToggle.isVisible().catch(() => false)) {
        await reviewToggle.click().catch(() => {});
        await page.locator('[data-testid="surface-loading-fallback"]').first().waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {});
        await page.locator('[data-testid="layout-shell-composer"]', { hasText: 'quota.ts' }).first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
        await page.waitForTimeout(700);
      }
      results.push(await captureWebp(page, path.join(layoutsDir, `${layoutId}--code.webp`), { quality: 0.84 }));
      const codeToggle = page.locator('[data-testid="code-studio-toggle-code"]').first();
      if (await codeToggle.isVisible().catch(() => false)) {
        await codeToggle.click().catch(() => {});
      }
      await page.evaluate(() => {
        try {
          localStorage.removeItem('kite.diffs.filetree.v1');
        } catch {}
      });
      continue;
    }

    await switchWorkMode(page, 'Thread');
    await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
    await closeRightDockIfOpen(page).catch(() => {});
    await applyLayoutById(page, layoutId);
    await page
      .locator(`[data-testid="layout-shell-composer"][data-layout-composer-id="${layoutId}"]`)
      .waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="layout-live-workspace-slot"]').waitFor({ state: 'visible', timeout: 8_000 });
    await seedLiveModHostAndStores(page, workspaceDir);

    if (layoutId === 'board') {
      await page.locator('[data-testid="layout-band-orchestrator-deck"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="orchestrator-coordinator-grid"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.locator('[data-testid="layout-live-workspace-slot"] textarea, [data-testid="layout-live-workspace-slot"] [contenteditable="true"]').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      await page.waitForTimeout(550);
    } else if (layoutId === 'mission') {
      await page.locator('[data-testid="layout-band-mission-header"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-band-mission-array"][data-orientation="side"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.evaluate(async () => {
        try {
          const { subscriptionQuotaManager } = await import('/src/lib/quota/quotaManager.ts');
          await subscriptionQuotaManager.fetchAll(true);
        } catch {}
      });
      await page.locator('.lsc-mission-tile').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    } else if (layoutId === 'threads') {
      await page.locator('[data-testid="layout-band-calm-inbox"], [data-sidebar-mode="triage-inbox"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-band-threads-header"], [data-testid="calm-inbox-needs-you-cards"]').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    } else if (layoutId === 'zen') {
      await page.locator('[data-testid="layout-band-zen-bar"], [data-testid="layout-companion-zen-rail"]').first().waitFor({ state: 'visible', timeout: 8_000 });
    } else if (layoutId === 'review') {
      await page.locator('[data-testid="layout-companion-review-diff"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      const quotaBtn = page
        .locator('[data-testid="layout-companion-review-diff"] button', { hasText: 'quota.ts' })
        .first();
      if (await quotaBtn.isVisible().catch(() => false)) {
        await quotaBtn.click().catch(() => {});
        await page.waitForTimeout(260);
      }
      await page.locator('[data-testid="layout-companion-review-diff"] .lsc-diff-line, [data-testid="layout-companion-review-diff"] .lsc-diff-split__row').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    } else if (layoutId === 'plans') {
      await page.locator('[data-testid="plan-dag-surface"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="plan-dag-canvas"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(360);
    }

    await page.waitForTimeout(440);
    results.push(await captureWebp(page, path.join(layoutsDir, `${layoutId}.webp`), { quality: 0.82 }));
  }

  await applyLayoutById(page, 'default');
  await resetThemeToDefault(page);
  await switchWorkMode(page, 'Thread');
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('kite:open-workspace-stage', { detail: { stageId: 'default' } }));
  });
  await page.waitForTimeout(300);
  await closeExtraSplitPanes(page);
  await resetCapturePanelWidths(page);
  await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
}

async function captureBuiltinMods(page, modsDir, only, results) {
  await closeExtraSplitPanes(page);
  await resetCapturePanelWidths(page);
  await resetThemeToDefault(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});

  if (shouldRun(only, 'show')) {
    await resetModsAndEnable(page, [{ id: 'show', slot: 'right-dock' }]);
    await openBuiltinDockTab(page, 'show', /^Show$/i);
    await page.locator('[data-testid="show-stats-block"]').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(async () => {
      await seedShowCanvasViews(page);
      await page.locator('[data-testid="show-stats-block"]').first().waitFor({ state: 'visible', timeout: 8_000 });
    });
    await setRightDockWidth(page, 640);
    await page.waitForTimeout(260);
    results.push(
      await captureWebp(page, path.join(modsDir, 'show.webp'), {
        clipMode: 'right-dock',
        clipSelector: '[data-testid="app-browser-sidebar"] .app-browser-sidebar__page',
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, 'show--context.webp'), {
        clipMode: 'context',
        focusSelectors: ['[data-testid="app-browser-sidebar"]'],
        quality: 0.76,
      })
    );
    await resetCapturePanelWidths(page);

    await closeRightDockIfOpen(page).catch(() => {});
    await page.setViewportSize({ width: 1200, height: 750 });
    await setCaptureSidebarWidth(page, 304);
    await resetModsAndEnable(page, [{ id: 'show', slot: 'sidebar' }]);
    await page.locator('[data-testid="show-sidebar-widget"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    await page.waitForTimeout(240);
    results.push(
      await captureWebp(page, path.join(modsDir, 'show--sidebar.webp'), {
        clipMode: 'sidebar',
        clipSelector: '[data-testid="show-sidebar-widget"]',
        focusSelectors: ['[data-testid="show-sidebar-widget"]', '[data-testid="sidebar-mod-strip"]'],
        quality: 0.86,
      })
    );

    await page.setViewportSize({ width: 1120, height: 700 });
    await resetModsAndEnable(page, [{ id: 'show', slot: 'status-bar' }]);
    await page.locator('[data-testid="workspace-status-bar"]').waitFor({ state: 'visible', timeout: 6_000 });
    await page.waitForTimeout(240);
    results.push(
      await captureWebp(page, path.join(modsDir, 'show--status-bar.webp'), {
        clipMode: 'status-bar',
        clipSelector: STATUS_BAR_PILL_FOCUS_SEL,
        focusSelectors: [STATUS_BAR_PILL_FOCUS_SEL],
        quality: 0.86,
      })
    );
    await page.setViewportSize({ width: 1366, height: 840 });
    await resetCapturePanelWidths(page);
  }

  for (const mod of BUILTIN_MOD_SPECS) {
    if (!shouldRun(only, mod.id)) continue;
    if (mod.id === 'quotas') {
      await installQuotaMockAndSeedScratchpad(page);
    await installGitWorkbenchPrMock(page);
    await installPreviewModMocks(page, sandbox.workspaceDir);
    }
    await resetModsAndEnable(page, [{ id: mod.id, slot: 'right-dock' }]);
    await openBuiltinDockTab(page, mod.kind, mod.titleRe);
    await page.locator(mod.panelSel).first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    if (mod.id === 'project-roadmap') {
      await page.locator('[data-testid^="roadmap-module-card-"]').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    }
    await setRightDockWidth(page, 640);
    await page.waitForTimeout(260);
    results.push(
      await captureWebp(page, path.join(modsDir, `${mod.id}.webp`), {
        clipMode: 'right-dock',
        clipSelector: '[data-testid="app-browser-sidebar"] .app-browser-sidebar__page',
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, `${mod.id}--context.webp`), {
        clipMode: 'context',
        focusSelectors: ['[data-testid="app-browser-sidebar"]'],
        quality: 0.76,
      })
    );
    await resetCapturePanelWidths(page);

    await closeRightDockIfOpen(page).catch(() => {});
    await page.setViewportSize({ width: 1200, height: 750 });
    await setCaptureSidebarWidth(page, 304);
    await resetModsAndEnable(page, [{ id: mod.id, slot: 'sidebar' }]);
    await page.locator(mod.sideSel).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    if (mod.id === 'project-roadmap') {
      await page.locator('[data-testid="project-roadmap-sidebar-widget"] .prm-widget-row').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    }
    await page.waitForTimeout(240);
    results.push(
      await captureWebp(page, path.join(modsDir, `${mod.id}--sidebar.webp`), {
        clipMode: 'sidebar',
        clipSelector: mod.sideSel,
        focusSelectors: [mod.sideSel],
        quality: 0.86,
      })
    );

    if (mod.hasStatusBar) {
      await page.setViewportSize({ width: 1120, height: 700 });
      await resetModsAndEnable(page, [{ id: mod.id, slot: 'status-bar' }]);
      await page.locator('[data-testid="workspace-status-bar"]').waitFor({ state: 'visible', timeout: 6_000 });
      if (mod.id === 'project-roadmap') {
        await page.locator('[data-testid="project-roadmap-statusbar-pill"]').filter({ hasNotText: '0/0' }).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      }
      await page.waitForTimeout(240);
      const sbSel = mod.statusChipSel || STATUS_BAR_PILL_FOCUS_SEL;
      results.push(
        await captureWebp(page, path.join(modsDir, `${mod.id}--status-bar.webp`), {
          clipMode: 'status-bar',
          clipSelector: sbSel,
          focusSelectors: [sbSel],
          quality: 0.86,
        })
      );
    }

    if (mod.hasComposer) {
      await page.setViewportSize({ width: 1120, height: 700 });
      await resetModsAndEnable(page, [{ id: mod.id, slot: 'composer.toolbar' }]);
      await page.locator('[data-testid="composer-mod-toolbar"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(240);
      results.push(
        await captureWebp(page, path.join(modsDir, `${mod.id}--composer.webp`), {
          clipMode: 'composer',
          clipSelector: '[data-testid="composer-mod-toolbar"]',
          focusSelectors: ['[data-testid="composer-mod-toolbar"]'],
          quality: 0.86,
        })
      );
    }

    await page.setViewportSize({ width: 1366, height: 840 });
    await resetCapturePanelWidths(page);
  }
}

async function captureCatalogMods(page, modsDir, only, results, workspaceDir) {
  for (const spec of CATALOG_MOD_SPECS) {
    if (!shouldRun(only, spec.id)) continue;

    if (spec.hasRightDock !== false) {
      await page.setViewportSize({ width: 1366, height: 840 });
      await resetCapturePanelWidths(page);
      if (spec.id === 'focus-timer') {
        await seedFocusTimerRunning(page);
      }
      await resetModsAndEnable(page, [{ id: spec.id, slot: 'right-dock' }]);
      await openInstalledModDock(page, spec.id);
      await page.locator(`[data-testid="${spec.dockTestId}"]`).first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      if (spec.id === 'scratchpad') {
        const previewTab = page.locator('[data-testid="mod-scratchpad"] button', { hasText: /Preview|Vista previa/i }).first();
        if (await previewTab.isVisible().catch(() => false)) {
          await previewTab.click().catch(() => {});
          await page.waitForTimeout(160);
        }
      }
      if (spec.id === 'focus-timer') {
        await seedFocusTimerRunning(page);
      }
      await seedLiveModHostAndStores(page, workspaceDir);
      if (spec.id === 'git-timeline') {
        await page.locator('[data-testid="git-timeline-commits"] li').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      }
      if (spec.id === 'git-workbench') {
        await page.locator('[data-testid="gw-graph-svg"]').first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
        await page.locator('[data-testid^="gw-commit-row-"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
        await page.waitForTimeout(250);
      }
      if (spec.id === 'database-explorer') {
        const obsRow = page.locator('[data-testid="database-explorer-dock"] .dbe-table-row', { hasText: 'observations' }).first();
        await obsRow.waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
        if (await obsRow.isVisible().catch(() => false)) {
          await obsRow.click().catch(() => {});
          await page.waitForTimeout(260);
        }
        const runBtn = page.locator('[data-testid="dbe-run-btn"]').first();
        if (await runBtn.isVisible().catch(() => false)) {
          await runBtn.click().catch(() => {});
          await page.locator('[data-testid="dbe-results-grid"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
        }
        await page.waitForTimeout(220);
      }
      if (spec.id === 'browser-annotator') {
        await seedBrowserAnnotatorPreviewPins(page);
        await page.waitForTimeout(260);
      }
      if (spec.id === 'kite-verse') {
        await page.waitForFunction(() => {
          const root = document.querySelector('[data-testid="mod-kite-verse"]');
          if (!root) return false;
          const imgs = Array.from(root.querySelectorAll('img'));
          return imgs.some((img) => img.complete && img.naturalWidth > 0) || Boolean(root.querySelector('.px-sprite, canvas'));
        }, null, { timeout: 8_000 }).catch(() => {});
      }
      await setRightDockWidth(page, 640);
      await page.waitForTimeout(280);
      const dockFileName = spec.primaryRegion && spec.primaryRegion !== 'right-dock'
        ? `${spec.id}--right-dock.webp`
        : `${spec.id}.webp`;
      results.push(
        await captureWebp(page, path.join(modsDir, dockFileName), {
          clipMode: 'right-dock',
          clipSelector: '[data-testid="app-browser-sidebar"] .app-browser-sidebar__page',
          quality: 0.86,
        })
      );
      if (!spec.primaryRegion || spec.primaryRegion === 'right-dock') {
        if (spec.id === 'git-workbench') {
          const firstCommit = page.locator('[data-testid^="gw-commit-row-"]').first();
          if (await firstCommit.isVisible().catch(() => false)) {
            await firstCommit.click().catch(() => {});
            await page.locator('[data-testid="gw-commit-detail-pane"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
            await page.locator('[data-testid="gw-open-in-diffs-btn"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
            await page.waitForTimeout(260);
          }
        }
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}--context.webp`), {
            clipMode: 'context',
            focusSelectors: ['[data-testid="app-browser-sidebar"]'],
            quality: 0.76,
          })
        );
      }
      await resetCapturePanelWidths(page);
    }

    if (spec.titleBarSlot === 'titlebar.pill') {
      await closeRightDockIfOpen(page).catch(() => {});
      await page.setViewportSize({ width: 1366, height: 840 });
      await resetCapturePanelWidths(page);
      if (spec.id === 'focus-timer') {
        await seedFocusTimerRunning(page);
      }
      await resetModsAndEnable(page, [{ id: spec.id, slot: 'titlebar.pill' }]);
      const pillSel = `[data-testid="titlebar-mod-pill-${spec.id}"]`;
      const popoverSel = `[data-testid="titlebar-mod-popover-${spec.id}"]`;
      const pillBtn = page.locator(pillSel).first();
      await pillBtn.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      if (await pillBtn.isVisible().catch(() => false)) {
        await pillBtn.click().catch(() => {});
        await page.locator(popoverSel).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      }
      await page.waitForTimeout(260);
      const focusSels = [popoverSel, pillSel];
      results.push(
        await captureWebp(page, path.join(modsDir, `${spec.id}--titlebar.webp`), {
          clipMode: 'status-bar',
          clipSelector: focusSels.join(', '),
          focusSelectors: focusSels,
          quality: 0.86,
        })
      );
      if (spec.primaryRegion === 'titlebar') {
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}.webp`), {
            clipMode: 'status-bar',
            clipSelector: focusSels.join(', '),
            focusSelectors: focusSels,
            quality: 0.86,
          })
        );
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}--context.webp`), {
            clipMode: 'context',
            focusSelectors: focusSels,
            quality: 0.76,
          })
        );
      }
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(160);
    }

    if (spec.sidebarSlot) {
      await closeRightDockIfOpen(page).catch(() => {});
      await page.setViewportSize({ width: 1200, height: 750 });
      await setCaptureSidebarWidth(page, spec.sidebarWidth ?? 300);
      const sidebarSlots = [{ id: spec.id, slot: spec.sidebarSlot }];
      if (spec.id === 'git-timeline') sidebarSlots.push({ id: spec.id, slot: 'workspace-row.badge' });
      if (spec.id === 'agent-radar') sidebarSlots.push({ id: spec.id, slot: 'agent-row.badge' });
      await resetModsAndEnable(page, sidebarSlots);
      if (spec.id === 'focus-timer') {
        await seedFocusTimerRunning(page);
      }
      await page.locator(spec.sideSel).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(260);
      results.push(
        await captureWebp(page, path.join(modsDir, `${spec.id}--sidebar.webp`), {
          clipMode: 'sidebar',
          clipSelector: spec.sideSel,
          focusSelectors: [spec.sideSel],
          quality: 0.86,
        })
      );
      await page.setViewportSize({ width: 1366, height: 840 });
      await resetCapturePanelWidths(page);
    }

    if (spec.composerSlot === 'composer.toolbar') {
      await closeRightDockIfOpen(page).catch(() => {});
      await page.setViewportSize({ width: 1120, height: 700 });
      await resetModsAndEnable(page, [{ id: spec.id, slot: 'composer.toolbar' }]);
      await page.locator(spec.composerSel).first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(260);
      results.push(
        await captureWebp(page, path.join(modsDir, `${spec.id}--composer.webp`), {
          clipMode: 'composer',
          clipSelector: spec.composerSel,
          focusSelectors: [spec.composerSel],
          quality: 0.86,
        })
      );
      if (spec.primaryRegion === 'composer') {
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}.webp`), {
            clipMode: 'composer',
            clipSelector: spec.composerSel,
            focusSelectors: [spec.composerSel],
            quality: 0.86,
          })
        );
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}--context.webp`), {
            clipMode: 'context',
            focusSelectors: [spec.composerSel],
            quality: 0.76,
          })
        );
      }
      await page.setViewportSize({ width: 1366, height: 840 });
      await page.waitForTimeout(200);
    }

    if (spec.statusBarSlot === 'status-bar') {
      await closeRightDockIfOpen(page).catch(() => {});
      await page.setViewportSize({ width: 1120, height: 700 });
      await resetModsAndEnable(page, [{ id: spec.id, slot: 'status-bar' }]);
      if (spec.id === 'focus-timer') {
        await seedFocusTimerRunning(page);
      }
      await page.locator('[data-testid="workspace-status-bar"]').waitFor({ state: 'visible', timeout: 8_000 });
      await page.waitForTimeout(260);

      let focusSels = [spec.statusChipSel || STATUS_BAR_PILL_FOCUS_SEL];
      const popoverTrigger = page.locator(`[data-testid="status-bar-popover-trigger-${spec.id}"]`).first();
      if (await popoverTrigger.isVisible().catch(() => false)) {
        await popoverTrigger.click().catch(() => {});
        await page.locator('[data-testid="status-bar-mod-popover"]').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {});
        await page.waitForTimeout(180);
        focusSels = ['[data-testid="status-bar-mod-popover"]', `[data-testid="status-bar-popover-trigger-${spec.id}"]`];
      }
      results.push(
        await captureWebp(page, path.join(modsDir, `${spec.id}--status-bar.webp`), {
          clipMode: 'status-bar',
          clipSelector: focusSels.join(', '),
          focusSelectors: focusSels,
          quality: 0.86,
        })
      );
      if (spec.primaryRegion === 'status-bar') {
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}.webp`), {
            clipMode: 'status-bar',
            clipSelector: focusSels.join(', '),
            focusSelectors: focusSels,
            quality: 0.86,
          })
        );
        results.push(
          await captureWebp(page, path.join(modsDir, `${spec.id}--context.webp`), {
            clipMode: 'context',
            focusSelectors: focusSels,
            quality: 0.76,
          })
        );
      }
      await page.keyboard.press('Escape').catch(() => {});
      await page.setViewportSize({ width: 1366, height: 840 });
      await page.waitForTimeout(200);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const binaryPath = resolveNewestDesktopBinary(opts.binary);
  process.env.KITE_E2E_BIN = binaryPath;
  console.log(`[capture-previews] Using Kite binary: ${path.relative(REPO_ROOT, binaryPath).replace(/\\/g, '/')}`);

  const layoutsDir = path.join(opts.outDir, 'layouts');
  const modsDir = path.join(opts.outDir, 'mods');
  await fs.mkdir(layoutsDir, { recursive: true });
  await fs.mkdir(modsDir, { recursive: true });

  const results = [];
  let session = null;
  try {
    session = await launchIsolatedDesktop({
      runId: `gallery-previews-${Date.now()}`,
      bootTimeoutMs: 75_000,
      setupSandbox: setupPreviewSandbox,
    });
    const { page, sandbox } = session;
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await applyCaptureLocaleAndAnonymize(page);
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(300);

    await switchWorkMode(page, 'Thread');
    await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
    await installQuotaMockAndSeedScratchpad(page);
    await installGitWorkbenchPrMock(page);
    await installPreviewModMocks(page, sandbox.workspaceDir);
    await applyCaptureLocaleAndAnonymize(page);
    await seedShowCanvasViews(page);
    await preinstallAllPacks(page, sandbox.cleanCatalogFileUrl);
    await seedLiveModHostAndStores(page, sandbox.workspaceDir);

    if (!opts.modsOnly) {
      await captureAllLayouts(page, layoutsDir, opts.only, results, sandbox.workspaceDir);
    }
    if (!opts.layoutsOnly) {
      await captureBuiltinMods(page, modsDir, opts.only, results);
      await captureCatalogMods(page, modsDir, opts.only, results, sandbox.workspaceDir);
    }

    const totalKb = results.reduce((sum, r) => sum + r.bytes, 0) / 1024;
    console.log(`\n[capture-previews] Captured ${results.length} real WebP preview(s) (${totalKb.toFixed(1)} KB total).`);
  } finally {
    if (session) {
      await session.close().catch(() => {});
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
