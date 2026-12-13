import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchIsolatedDesktop } from '../e2e/launch-desktop.mjs';
import { assertNativeTauriShell, waitForBootCoverCleared } from '../e2e/assertions.mjs';
import {
  closeRightDockIfOpen,
  enterActiveThreadComposer,
  switchToSidebarThread,
} from '../e2e/helpers/thread-helpers.mjs';
import {
  REPO_ROOT,
  applyCaptureLocaleAndAnonymize,
  captureWebp,
  installQuotaMockAndSeedScratchpad,
  resolveNewestDesktopBinary,
  seedFocusTimerRunning,
  seedLiveModHostAndStores,
  seedShowCanvasViews,
  setupPreviewSandbox,
} from './capture-gallery-helpers.mjs';

const __filename = fileURLToPath(import.meta.url);

const LAYOUT_PACK_IDS = [
  'board',
  'mission',
  'threads',
  'zen',
  'workbench',
  'review',
  'plans',
];

const CATALOG_MOD_IDS = [
  'approvals-triage',
  'git-worktree-pulse',
  'swarm-mini-tree',
  'quality-gate-pulse',
  'context-cost-meter',
  'local-ports-watcher',
  'focus-timer',
  'scratchpad',
  'agent-pulse',
  'kite-verse',
  'scripts-runner',
  'git-timeline',
  'prompt-deck',
  'agent-trail',
  'session-radar',
];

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
  const btn = page.locator(`fieldset[aria-label="Work mode"] button[data-label="${modeLabel}"]`);
  await btn.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await btn.getAttribute('aria-pressed')) !== 'true') {
    await btn.click();
    await page.waitForTimeout(320);
  }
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
    const { loadInstalledTemplateForRuntime } = await import('/src/lib/ipc/templateCatalog.ts');
    const { applyLayoutThemeDefaults } = await import('/src/components/views/settings/TemplateWireframePreview.tsx');

    const manifest = id === 'default' ? DEFAULT_KITE_TEMPLATE : await loadInstalledTemplateForRuntime(id);
    if (!manifest) throw new Error(`Failed loading installed template manifest for '${id}'.`);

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
    await page.locator('[data-testid="side-panel-toggle"]:visible').first().click();
    await dock.waitFor({ state: 'visible', timeout: 10_000 });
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
  await page.evaluate(async () => {
    localStorage.removeItem('kite:sidebar-width');
    const { resetLayoutResizeOverrides } = await import('/src/lib/templates/templateRuntime.ts');
    const { setDockScopeWidth } = await import('/src/components/dock/dockScopeStore.ts');
    resetLayoutResizeOverrides('default');
    setDockScopeWidth('thread', 420, window.innerWidth);
  });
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
  await page.evaluate(async (w) => {
    const { setLayoutResizeOverride } = await import('/src/lib/templates/templateRuntime.ts');
    const { setDockScopeWidth } = await import('/src/components/dock/dockScopeStore.ts');
    setLayoutResizeOverride('default', { sideDockWidthPx: w });
    setDockScopeWidth('thread', w, window.innerWidth);
  }, targetWidthPx);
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
      await fs.rm(path.join(workspaceDir, 'Microsoft'), { recursive: true, force: true }).catch(() => {});
      await applyLayoutById(page, layoutId);
      await page
        .locator(`[data-testid="layout-shell-composer"][data-layout-composer-id="${layoutId}"]`)
        .waitFor({ state: 'visible', timeout: 10_000 });
      await page.locator('[data-testid="layout-live-workspace-slot"]').waitFor({ state: 'visible', timeout: 8_000 });
      await seedLiveModHostAndStores(page, workspaceDir);
      await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});
      await page.locator('[data-testid="sidebar-files-explorer-band"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-companion-workbench-editor"][data-orientation="side"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-band-ide-status"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      const refreshBtn = page
        .locator(
          '[data-testid="sidebar-files-explorer-band"] button[aria-label*="Refresh"], [data-testid="sidebar-files-explorer-band"] button[title*="Refresh"], [data-testid="sidebar-files-explorer-band"] button[aria-label*="Actualizar"], [data-testid="sidebar-files-explorer-band"] button[title*="Actualizar"]'
        )
        .first();
      if (await refreshBtn.isVisible().catch(() => false)) {
        await refreshBtn.click().catch(() => {});
        await page.waitForTimeout(260);
      }
      const srcDirBtn = page.locator('[data-testid="sidebar-files-explorer-band"] button.sfe-row', { hasText: 'src' }).first();
      if (await srcDirBtn.isVisible().catch(() => false)) {
        await srcDirBtn.click().catch(() => {});
        await page.waitForTimeout(260);
      }
      await page.locator('[data-testid="layout-companion-workbench-editor"] .lsc-code-line').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(420);
      results.push(await captureWebp(page, path.join(layoutsDir, `${layoutId}.webp`), { quality: 0.82 }));

      await switchWorkMode(page, 'Code');
      await ensureActiveCodePaneTab(page);
      await page.locator('[data-testid="layout-companion-workbench-editor"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.waitForTimeout(480);
      results.push(await captureWebp(page, path.join(layoutsDir, `${layoutId}--code.webp`), { quality: 0.82 }));
      await switchWorkMode(page, 'Thread');
      continue;
    }

    await switchWorkMode(page, 'Thread');
    await closeRightDockIfOpen(page).catch(() => {});
    await applyLayoutById(page, layoutId);
    await page
      .locator(`[data-testid="layout-shell-composer"][data-layout-composer-id="${layoutId}"]`)
      .waitFor({ state: 'visible', timeout: 10_000 });
    await page.locator('[data-testid="layout-live-workspace-slot"]').waitFor({ state: 'visible', timeout: 8_000 });
    await seedLiveModHostAndStores(page, workspaceDir);
    await switchToSidebarThread(page, 'Daily quotas rollout analysis').catch(() => {});

    if (layoutId === 'board') {
      await page.locator('[data-testid="layout-band-agent-board"][data-orientation="side"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-board-col-needs-you"] .lsc-board__card').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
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
      await page.locator('[data-sidebar-mode="triage-inbox"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-band-threads-header"]').first().waitFor({ state: 'visible', timeout: 8_000 });
    } else if (layoutId === 'zen') {
      await page.locator('[data-testid="layout-companion-zen-rail"]').first().waitFor({ state: 'visible', timeout: 8_000 });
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
      await page.locator('[data-testid="layout-band-plans-strip"][data-orientation="side"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('[data-testid="layout-companion-spec-preview"]').first().waitFor({ state: 'visible', timeout: 8_000 });
      const firstSpecCard = page
        .locator('[data-testid="layout-band-plans-strip"] .lsc-plans__card[data-plan-source="spec"]')
        .first();
      const targetCard = (await firstSpecCard.isVisible().catch(() => false))
        ? firstSpecCard
        : page.locator('[data-testid="layout-band-plans-strip"] .lsc-plans__card').first();
      await targetCard.waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
      if (await targetCard.isVisible().catch(() => false)) {
        await targetCard.click().catch(() => {});
        await page.waitForTimeout(360);
      }
      await page.locator('[data-testid="layout-companion-spec-preview"] .lsc-spec__md, [data-testid="layout-spec-task-summary"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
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
        clipSelector: '[data-testid="app-browser-sidebar"]',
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

  const otherBuiltins = [
    { id: 'odd-tracker', kind: 'odd-tracker', titleRe: /^ODD Tracker$/i, panelSel: '[data-testid="odd-tracker-summary"]', sideSel: '[data-testid="odd-tracker-sidebar-widget"]', hasStatusBar: true, hasComposer: false },
    { id: 'quotas', kind: 'quotas', titleRe: /Quotas|Cuotas/i, panelSel: '[data-testid="quotas-mode-bars"]', sideSel: '[data-testid="sidebar-mod-strip"]', hasStatusBar: true, hasComposer: false },
    { id: 'skills', kind: 'skills', titleRe: /^Skills$/i, panelSel: '[data-testid="skills-launcher-panel"]', sideSel: '[data-testid="sidebar-mod-strip"]', hasStatusBar: false, hasComposer: true },
    { id: 'project-roadmap', kind: 'project-roadmap', titleRe: /Project Roadmap|Roadmap/i, panelSel: '[data-testid="project-roadmap-panel"], .prm-panel', sideSel: '[data-testid="project-roadmap-sidebar-widget"]', statusChipSel: '[data-testid="project-roadmap-statusbar-pill"]', hasStatusBar: true, hasComposer: false },
  ];

  for (const mod of otherBuiltins) {
    if (!shouldRun(only, mod.id)) continue;
    if (mod.id === 'quotas') {
      await installQuotaMockAndSeedScratchpad(page);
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
        clipSelector: '[data-testid="app-browser-sidebar"]',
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
  const dockAndSidebarMods = [
    { id: 'approvals-triage', sidebarSlot: 'sidebar.top-bar', statusBarSlot: 'status-bar', dockTestId: 'approvals-triage-dock', sideSel: '[data-testid="sidebar-top-bar-strip-approvals-triage"], [data-testid="sidebar-top-bar-slot"]' },
    { id: 'git-worktree-pulse', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: 'status-bar', dockTestId: 'declarative-mod-git-worktree-pulse', sideSel: '[data-testid="sidebar-mod-strip"]' },
    { id: 'swarm-mini-tree', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: 'status-bar', dockTestId: 'swarm-mini-tree-dock', sideSel: '[data-testid="sidebar-mod-strip"]' },
    { id: 'local-ports-watcher', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: null, dockTestId: 'local-ports-watcher-dock', sideSel: '[data-testid="sidebar-mod-strip"]' },
    { id: 'focus-timer', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: 'status-bar', dockTestId: 'mod-focus-timer', sideSel: '[data-testid="sidebar-mod-strip"]', statusChipSel: '[data-testid="mod-focus-timer-statusbar"]' },
    { id: 'scratchpad', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: null, composerSlot: 'composer.toolbar', dockTestId: 'mod-scratchpad', sideSel: '[data-testid="sidebar-mod-strip"]', composerSel: '[data-testid="composer-mod-toolbar"]' },
    { id: 'agent-pulse', sidebarSlot: 'sidebar.top-bar', statusBarSlot: 'status-bar', dockTestId: 'declarative-mod-agent-pulse', sideSel: '[data-testid="sidebar-top-bar-strip-agent-pulse"], [data-testid="sidebar-top-bar-slot"]', primaryRegion: 'status-bar' },
    { id: 'kite-verse', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: 'status-bar', dockTestId: 'mod-kite-verse', sideSel: '[data-testid="sidebar-mod-strip"]', statusChipSel: '[data-testid="mod-kite-verse-statusbar"]' },
    { id: 'scripts-runner', sidebarSlot: 'sidebar.mod-dock', composerSlot: 'composer.toolbar', statusBarSlot: null, dockTestId: 'scripts-runner-dock', sideSel: '[data-testid="sidebar-mod-strip"]', composerSel: '[data-testid="composer-mod-toolbar"]' },
    { id: 'git-timeline', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: null, dockTestId: 'git-timeline-dock', sideSel: '[data-testid="sidebar-mod-strip"]' },
    { id: 'prompt-deck', sidebarSlot: 'sidebar.mod-dock', composerSlot: 'composer.toolbar', statusBarSlot: null, dockTestId: 'prompt-deck-dock', sideSel: '[data-testid="sidebar-mod-strip"]', composerSel: '[data-testid="composer-mod-toolbar"]', primaryRegion: 'composer' },
    { id: 'agent-trail', sidebarSlot: 'sidebar.mod-dock', statusBarSlot: 'status-bar', dockTestId: 'agent-trail-dock', sideSel: '[data-testid="sidebar-mod-strip"]', statusChipSel: '[data-testid="agent-trail-statusbar"]' },
    { id: 'session-radar', sidebarSlot: 'sidebar.footer-slot', statusBarSlot: 'status-bar', dockTestId: 'session-radar-dock', sideSel: '[data-testid="sidebar-footer-slot"]', statusChipSel: '[data-testid="session-radar-statusbar"]', sidebarWidth: 312 },
  ];

  for (const spec of dockAndSidebarMods) {
    if (!shouldRun(only, spec.id)) continue;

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
      await page.locator('[data-testid="git-timeline-dock"] .imv3-timeline li').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    }
    await setRightDockWidth(page, 640);
    await page.waitForTimeout(280);
    const dockFileName = spec.primaryRegion && spec.primaryRegion !== 'right-dock'
      ? `${spec.id}--right-dock.webp`
      : `${spec.id}.webp`;
    results.push(
      await captureWebp(page, path.join(modsDir, dockFileName), {
        clipMode: 'right-dock',
        clipSelector: '[data-testid="app-browser-sidebar"]',
        quality: 0.86,
      })
    );
    if (!spec.primaryRegion || spec.primaryRegion === 'right-dock') {
      results.push(
        await captureWebp(page, path.join(modsDir, `${spec.id}--context.webp`), {
          clipMode: 'context',
          focusSelectors: ['[data-testid="app-browser-sidebar"]'],
          quality: 0.76,
        })
      );
    }
    await resetCapturePanelWidths(page);

    if (spec.sidebarSlot) {
      await closeRightDockIfOpen(page).catch(() => {});
      await page.setViewportSize({ width: 1200, height: 750 });
      await setCaptureSidebarWidth(page, spec.sidebarWidth ?? 300);
      const sidebarSlots = [{ id: spec.id, slot: spec.sidebarSlot }];
      if (spec.id === 'git-timeline') sidebarSlots.push({ id: spec.id, slot: 'workspace-row.badge' });
      if (spec.id === 'session-radar') sidebarSlots.push({ id: spec.id, slot: 'thread-row.badge' });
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

  if (shouldRun(only, 'quality-gate-pulse')) {
    await closeRightDockIfOpen(page).catch(() => {});
    await page.setViewportSize({ width: 1200, height: 750 });
    await setCaptureSidebarWidth(page, 308);
    await resetModsAndEnable(page, [
      { id: 'quality-gate-pulse', slot: 'sidebar.mod-dock' },
      { id: 'quality-gate-pulse', slot: 'composer.toolbar' },
    ]);
    await page.locator('[data-testid="sidebar-mod-strip"]').first().waitFor({ state: 'visible', timeout: 6_000 });
    await page.evaluate(() => {
      const strip = document.querySelector('[data-testid="sidebar-mod-strip"]');
      if (strip instanceof HTMLElement) {
        strip.style.maxHeight = 'none';
        strip.style.overflow = 'visible';
        strip.style.overflowY = 'visible';
        strip.style.flexShrink = '0';
        for (const scroller of strip.querySelectorAll('*')) {
          if (scroller instanceof HTMLElement) {
            const st = window.getComputedStyle(scroller);
            if (st.overflowY === 'auto' || st.overflowY === 'scroll' || (st.maxHeight && st.maxHeight !== 'none')) {
              scroller.style.maxHeight = 'none';
              scroller.style.overflow = 'visible';
            }
          }
        }
      }
    });
    await page.waitForTimeout(260);
    results.push(
      await captureWebp(page, path.join(modsDir, 'quality-gate-pulse.webp'), {
        clipMode: 'sidebar',
        clipSelector: '[data-testid="sidebar-mod-strip"]',
        focusSelectors: ['[data-testid="sidebar-mod-strip"]'],
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, 'quality-gate-pulse--sidebar.webp'), {
        clipMode: 'sidebar',
        clipSelector: '[data-testid="sidebar-mod-strip"]',
        focusSelectors: ['[data-testid="sidebar-mod-strip"]'],
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, 'quality-gate-pulse--context.webp'), {
        clipMode: 'context',
        focusSelectors: ['[data-testid="sidebar-mod-strip"]'],
        quality: 0.76,
      })
    );

    await page.setViewportSize({ width: 1120, height: 700 });
    await page.locator('[data-testid="composer-mod-toolbar"]').first().waitFor({ state: 'visible', timeout: 6_000 }).catch(() => {});
    await page.waitForTimeout(240);
    results.push(
      await captureWebp(page, path.join(modsDir, 'quality-gate-pulse--composer.webp'), {
        clipMode: 'composer',
        clipSelector: '[data-testid="composer-mod-toolbar"]',
        focusSelectors: ['[data-testid="composer-mod-toolbar"]'],
        quality: 0.86,
      })
    );

    await resetModsAndEnable(page, [{ id: 'quality-gate-pulse', slot: 'status-bar' }]);
    await page.locator('[data-testid="workspace-status-bar"]').waitFor({ state: 'visible', timeout: 6_000 });
    await page.waitForTimeout(240);
    results.push(
      await captureWebp(page, path.join(modsDir, 'quality-gate-pulse--status-bar.webp'), {
        clipMode: 'status-bar',
        clipSelector: STATUS_BAR_PILL_FOCUS_SEL,
        focusSelectors: [STATUS_BAR_PILL_FOCUS_SEL],
        quality: 0.86,
      })
    );
    await page.setViewportSize({ width: 1366, height: 840 });
    await resetCapturePanelWidths(page);
    await page.waitForTimeout(200);
  }

  if (shouldRun(only, 'context-cost-meter')) {
    await closeRightDockIfOpen(page).catch(() => {});
    await page.setViewportSize({ width: 1200, height: 750 });
    await setCaptureSidebarWidth(page, 316);
    await resetModsAndEnable(page, [
      { id: 'context-cost-meter', slot: 'status-bar' },
      { id: 'context-cost-meter', slot: 'sidebar.footer-slot' },
      { id: 'context-cost-meter', slot: 'thread-row.badge' },
    ]);
    await page.locator('[data-testid="workspace-status-bar"]').waitFor({ state: 'visible', timeout: 6_000 });
    await page.waitForTimeout(280);

    let focusSels = [STATUS_BAR_PILL_FOCUS_SEL];
    const statusPopoverTrigger = page.locator('[data-testid="status-bar-popover-trigger-context-cost-meter"]').first();
    if (await statusPopoverTrigger.isVisible().catch(() => false)) {
      await statusPopoverTrigger.click().catch(() => {});
      await page.locator('[data-testid="status-bar-mod-popover"]').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {});
      await page.waitForTimeout(180);
      focusSels = ['[data-testid="status-bar-mod-popover"]', '[data-testid="status-bar-popover-trigger-context-cost-meter"]'];
    }
    results.push(
      await captureWebp(page, path.join(modsDir, 'context-cost-meter.webp'), {
        clipMode: 'status-bar',
        clipSelector: focusSels.join(', '),
        focusSelectors: focusSels,
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, 'context-cost-meter--status-bar.webp'), {
        clipMode: 'status-bar',
        clipSelector: focusSels.join(', '),
        focusSelectors: focusSels,
        quality: 0.86,
      })
    );
    results.push(
      await captureWebp(page, path.join(modsDir, 'context-cost-meter--context.webp'), {
        clipMode: 'context',
        focusSelectors: focusSels,
        quality: 0.76,
      })
    );

    await page.keyboard.press('Escape').catch(() => {});
    await resetModsAndEnable(page, [
      { id: 'context-cost-meter', slot: 'sidebar.footer-slot' },
      { id: 'context-cost-meter', slot: 'thread-row.badge' },
    ]);
    await page.setViewportSize({ width: 1200, height: 750 });
    await setCaptureSidebarWidth(page, 316);
    await page.waitForTimeout(280);
    results.push(
      await captureWebp(page, path.join(modsDir, 'context-cost-meter--sidebar.webp'), {
        clipMode: 'sidebar',
        clipSelector: '[data-testid="sidebar-footer-slot"]',
        focusSelectors: ['[data-testid="sidebar-footer-slot"]'],
        quality: 0.86,
      })
    );

    await page.setViewportSize({ width: 1366, height: 840 });
    await resetCapturePanelWidths(page);
    await page.waitForTimeout(200);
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
    await page.setViewportSize({ width: 1366, height: 840 });
    await page.waitForTimeout(300);

    await enterActiveThreadComposer(page);
    await switchToSidebarThread(page, 'Daily quotas rollout analysis');
    await installQuotaMockAndSeedScratchpad(page);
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
