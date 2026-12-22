import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { switchWorkModeViaCommandPalette } from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'LIGHT-MODE-THEMES-01',
  title:
    'Verify dark-to-light switching over dark backdrops, all 5 light themes, TitleBar contrast, Command Palette light logos, and Settings dark previews across 1366x840 and 960x680',
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    const wsId = 'e2e-light-themes-ws-01';
    const now = Date.now();
    await fs.mkdir(path.join(sandbox.workspaceDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'README.md'),
      '# Kite Light Mode Parity\n\n```ts\nexport const daylight = true;\n```\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'src', 'theme.ts'),
      'export const LIGHT_THEMES = ["kite-light", "warm-atelier", "catppuccin-latte", "solarized-light", "github-light"] as const;\n',
      'utf8',
    );
    const statePayload = JSON.stringify(
      {
        workspaces: [
          {
            id: wsId,
            displayName: 'kite-sandbox',
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
            pinned: false,
            available: true,
          },
        ],
        paths: { [wsId]: sandbox.workspaceDir },
        revision: 1,
      },
      null,
      2,
    );
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), statePayload, 'utf8');
    }
  },
};

async function readTitleBarAndShellLightMetrics(page) {
  return page.evaluate(() => {
    const parseRgba = (raw) => {
      const mRgb = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(
        raw || '',
      );
      if (mRgb) {
        return {
          r: Number(mRgb[1]),
          g: Number(mRgb[2]),
          b: Number(mRgb[3]),
          a: mRgb[4] !== undefined ? Number(mRgb[4]) : 1,
        };
      }
      const mSrgb =
        /color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+))?\s*\)/i.exec(
          raw || '',
        );
      if (mSrgb) {
        return {
          r: Math.max(0, Math.min(255, Number(mSrgb[1]) * 255)),
          g: Math.max(0, Math.min(255, Number(mSrgb[2]) * 255)),
          b: Math.max(0, Math.min(255, Number(mSrgb[3]) * 255)),
          a: mSrgb[4] !== undefined ? Number(mSrgb[4]) : 1,
        };
      }
      return null;
    };
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (rgb) => 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
    const contrast = (fg, bg) => {
      const l1 = lum(fg);
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const compositeOver = (fg, bg) => {
      const a = Math.max(0, Math.min(1, fg.a));
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
        a: 1,
      };
    };

    const root = document.documentElement;
    const titlebar =
      document.querySelector('[data-testid="sidebar-top-chrome"]') ||
      document.querySelector('[data-testid="center-shell-header"]');
    const brand =
      document.querySelector('.sidebar-top-chrome__brand') ||
      document.querySelector('[data-testid="center-shell-breadcrumb"]');
    const pane =
      document.querySelector('.main-pane .chat-surface') ||
      document.querySelector('.main-pane .pane') ||
      document.querySelector('.main-pane .code-pane-panel');
    const sidebarEl = document.querySelector('[data-testid="sidebar"]');

    const rootStyle = window.getComputedStyle(root);
    const tbStyle = titlebar ? window.getComputedStyle(titlebar) : null;
    const sidebarStyle = sidebarEl ? window.getComputedStyle(sidebarEl) : null;
    const brandStyle = brand ? window.getComputedStyle(brand) : null;
    const paneStyle = pane ? window.getComputedStyle(pane) : null;

    const rawTbBg = parseRgba(tbStyle?.backgroundColor);
    const tbBg = rawTbBg && rawTbBg.a > 0.05 ? rawTbBg : parseRgba(sidebarStyle?.backgroundColor);
    const brandFg = parseRgba(brandStyle?.color);
    const paneBg = parseRgba(paneStyle?.backgroundColor);

    // Worst-case dark backdrop composite (simulates dark wallpaper underneath)
    const darkUnderlying = { r: 20, g: 28, b: 44, a: 1 };
    const tbComposited = tbBg ? compositeOver(tbBg, darkUnderlying) : null;
    const tbLum = tbComposited ? lum(tbComposited) : 0;
    const brandContrast = tbComposited && brandFg ? contrast(brandFg, tbComposited) : 0;
    const paneComposited = paneBg ? compositeOver(paneBg, darkUnderlying) : null;
    const paneLum = paneComposited ? lum(paneComposited) : 0;

    return {
      dataTheme: root.getAttribute('data-theme'),
      dataPalette: root.getAttribute('data-palette'),
      dataBackdrop: root.getAttribute('data-backdrop'),
      dataSurfaceGlass: root.getAttribute('data-surface-glass'),
      colorScheme: rootStyle.colorScheme,
      titlebarBg: tbStyle?.backgroundColor || sidebarStyle?.backgroundColor || null,
      titlebarAlpha: tbBg?.a ?? 0,
      titlebarLuminanceOverDark: Number(tbLum.toFixed(3)),
      brandColor: brandStyle?.color || null,
      brandContrastOverTitlebar: Number(brandContrast.toFixed(2)),
      paneBg: paneStyle?.backgroundColor || null,
      paneLuminanceOverDark: Number(paneLum.toFixed(3)),
      chromeBandHeight: titlebar ? Math.round(titlebar.getBoundingClientRect().height) : 0,
    };
  });
}

async function applyThemeInApp(page, state) {
  await page.evaluate((nextState) => {
    localStorage.setItem('kite.themeCustomizations', JSON.stringify(nextState));
    localStorage.setItem('kite.theme', nextState.appearanceMode === 'light' ? 'light' : 'dark');
    localStorage.setItem(
      'kite.palette',
      nextState.appearanceMode === 'light' ? nextState.lightThemeId : nextState.darkThemeId,
    );
  }, state);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForBootCoverCleared(page);
  await page.waitForTimeout(350);
}

function assertLightMetrics(metrics, label) {
  if (metrics.dataTheme !== 'light') {
    throw new Error(`[${label}] Expected data-theme="light", got "${metrics.dataTheme}"`);
  }
  if (!String(metrics.colorScheme || '').includes('light')) {
    throw new Error(`[${label}] Expected color-scheme light, got "${metrics.colorScheme}"`);
  }
  if (metrics.titlebarAlpha < 0.75) {
    throw new Error(
      `[${label}] TitleBar background alpha too low (${metrics.titlebarAlpha}, bg=${metrics.titlebarBg}); top chrome would bleed dark backdrops`,
    );
  }
  if (metrics.titlebarLuminanceOverDark < 0.55) {
    throw new Error(
      `[${label}] TitleBar luminance over dark backdrop too low (${metrics.titlebarLuminanceOverDark}, bg=${metrics.titlebarBg})`,
    );
  }
  if (metrics.brandContrastOverTitlebar < 4.5) {
    throw new Error(
      `[${label}] TitleBar brand contrast too low (${metrics.brandContrastOverTitlebar}:1, fg=${metrics.brandColor}, bg=${metrics.titlebarBg})`,
    );
  }
  if (metrics.chromeBandHeight < 34 || metrics.chromeBandHeight > 38) {
    throw new Error(
      `[${label}] Full-height top chrome band height changed: expected 36px, got ${metrics.chromeBandHeight}px`,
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

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(350);

  // Sabotage-sensitive clickable check on primary top shell chrome before theme transitions
  await assertVisibleAndClickableRect(
    page.locator('[data-testid="sidebar-top-chrome"] [data-rail-toggle]'),
    'SidebarTopChrome collapse toggle',
  );

  // 1. Dark Mode with dark `aurora-mesh` backdrop + dark custom surface/ink overrides -> Live click to Light Mode
  await applyThemeInApp(page, {
    schemaVersion: 1,
    appearanceMode: 'dark',
    darkThemeId: 'aurora-studio',
    lightThemeId: 'kite-light',
    backdrop: { preset: 'aurora-mesh', customImageUrl: '', dimming: 14, blur: 0, grain: false },
    figure: { character: 'argos-hound-profile', style: 'theme-default', color: null, showWatermark: false },
    surface: { translucent: true, opacity: 56, blur: 20, contrast: 50 },
    overrides: {
      accent: null,
      surface: '#11131a',
      ink: '#f4f6fb',
      diffAdded: null,
      diffRemoved: null,
      daltonizedDiffs: false,
      uiFont: null,
      codeFont: null,
    },
  });

  await switchWorkModeViaCommandPalette(page, 'chat');
  await page.waitForTimeout(300);

  const toggleLightBtn = page
    .locator(
      '.sidebar__footer button[aria-label*="light" i], .sidebar__footer button[title*="light" i], .sidebar__footer button[aria-label*="claro" i]',
    )
    .first();
  await assertVisibleAndClickableRect(toggleLightBtn, 'Sidebar Light Mode toggle');
  await toggleLightBtn.click();
  await page.waitForTimeout(450);

  const auroraToLightMetrics = await readTitleBarAndShellLightMetrics(page);
  assertLightMetrics(auroraToLightMetrics, 'Dark Aurora -> Light Switch (Thread)');
  await assertNoHorizontalOverflow(page, 'Dark Aurora -> Light Switch (Thread 1366x840)');
  await captureArtifactScreenshot(page, artifactsDir, '01-dark-aurora-to-light-thread-1366x840');

  await switchWorkModeViaCommandPalette(page, 'code');
  await page.waitForTimeout(400);
  await captureArtifactScreenshot(page, artifactsDir, '02-dark-aurora-to-light-code-1366x840');

  // 2. All 5 built-in light themes with `theme-default` backdrop
  const lightThemes = [
    { id: 'kite-light', view: 'thread', shot: '03-kite-light-thread-1366x840' },
    { id: 'warm-atelier', view: 'thread', shot: '04-warm-atelier-thread-1366x840' },
    { id: 'catppuccin-latte', view: 'thread', shot: '05-catppuccin-latte-thread-1366x840' },
    { id: 'solarized-light', view: 'thread', shot: '06-solarized-light-thread-1366x840' },
    { id: 'github-light', view: 'code', shot: '07-github-light-code-1366x840' },
  ];

  for (const theme of lightThemes) {
    await applyThemeInApp(page, {
      schemaVersion: 1,
      appearanceMode: 'light',
      darkThemeId: 'kite-dark',
      lightThemeId: theme.id,
      backdrop: { preset: 'theme-default', customImageUrl: '', dimming: 14, blur: 0, grain: false },
      figure: { character: 'argos-hound-profile', style: 'theme-default', color: null, showWatermark: false },
      surface: { translucent: theme.id !== 'kite-light', opacity: 56, blur: 20, contrast: 50 },
      overrides: {
        accent: null,
        surface: null,
        ink: null,
        diffAdded: null,
        diffRemoved: null,
        daltonizedDiffs: false,
        uiFont: null,
        codeFont: null,
      },
    });

    await switchWorkModeViaCommandPalette(page, theme.view === 'thread' ? 'chat' : 'code');
    await page.waitForTimeout(350);

    const metrics = await readTitleBarAndShellLightMetrics(page);
    if (metrics.dataPalette !== theme.id) {
      throw new Error(`Expected active palette "${theme.id}", got "${metrics.dataPalette}"`);
    }
    if (theme.id === 'catppuccin-latte' && metrics.dataBackdrop !== 'none') {
      throw new Error(
        `Expected catppuccin-latte default backdrop to be "none", got "${metrics.dataBackdrop}"`,
      );
    }
    assertLightMetrics(metrics, `Light theme ${theme.id}`);
    await assertNoHorizontalOverflow(page, `Light theme ${theme.id} (1366x840)`);
    await captureArtifactScreenshot(page, artifactsDir, theme.shot);
  }

  // 3. Command Palette in clean `kite-light` — verify visible `-onLight.png` provider logos
  await applyThemeInApp(page, {
    schemaVersion: 1,
    appearanceMode: 'light',
    darkThemeId: 'kite-dark',
    lightThemeId: 'kite-light',
    backdrop: { preset: 'none', customImageUrl: '', dimming: 14, blur: 0, grain: false },
    figure: { character: 'argos-hound-profile', style: 'theme-default', color: null, showWatermark: false },
    surface: { translucent: false, opacity: 56, blur: 20, contrast: 50 },
    overrides: {
      accent: null,
      surface: null,
      ink: null,
      diffAdded: null,
      diffRemoved: null,
      daltonizedDiffs: false,
      uiFont: null,
      codeFont: null,
    },
  });

  await page.keyboard.press('Control+k');
  const paletteInput = page.locator('.command-palette-input, input[placeholder*="command" i], input[placeholder*="comando" i]').first();
  await paletteInput.waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(300);

  const logoReport = await page.evaluate(() => {
    const dialog =
      document.querySelector('.command-palette-modal') ||
      document.querySelector('[role="dialog"]');
    if (!dialog) return { lightVisible: 0, darkVisible: 0, brokenLight: 0 };
    const lightImgs = Array.from(dialog.querySelectorAll('img.brand-logo--light'));
    const darkImgs = Array.from(dialog.querySelectorAll('img.brand-logo--dark'));
    let lightVisible = 0;
    let brokenLight = 0;
    for (const img of lightImgs) {
      const cs = window.getComputedStyle(img);
      if (cs.display !== 'none') {
        lightVisible += 1;
        if (!img.complete || img.naturalWidth === 0 || !img.src.includes('-onLight.png')) {
          brokenLight += 1;
        }
      }
    }
    let darkVisible = 0;
    for (const img of darkImgs) {
      if (window.getComputedStyle(img).display !== 'none') darkVisible += 1;
    }
    return { lightVisible, darkVisible, brokenLight };
  });

  if (logoReport.lightVisible < 3 || logoReport.darkVisible > 0 || logoReport.brokenLight > 0) {
    throw new Error(
      `Command Palette Light Mode brand logo check failed: ${JSON.stringify(logoReport)}`,
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '08-kite-light-command-palette-1366x840');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(220);

  // 4. Settings -> Customizations in Light Mode — verify dark theme preview cards stay genuinely dark
  const settingsBtn = page
    .locator(
      '.sidebar__footer button[aria-label*="Settings" i], .sidebar__footer button[title*="Settings" i], .sidebar__footer button[aria-label*="Configuraci" i]',
    )
    .first();
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Settings button');
  await settingsBtn.click();
  await page.waitForTimeout(400);

  const customTab = page
    .locator('.settings-rail__row', { hasText: /Customizations|Personalizaci/i })
    .first();
  await assertVisibleAndClickableRect(customTab, 'Settings Customizations tab');
  await customTab.click();
  await page.waitForTimeout(400);

  const previewAudit = await page.evaluate(() => {
    const parseRgba = (raw) => {
      const mRgb = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(
        raw || '',
      );
      if (mRgb) {
        return {
          r: Number(mRgb[1]),
          g: Number(mRgb[2]),
          b: Number(mRgb[3]),
          a: mRgb[4] !== undefined ? Number(mRgb[4]) : 1,
        };
      }
      const mSrgb =
        /color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+))?\s*\)/i.exec(
          raw || '',
        );
      if (mSrgb) {
        return {
          r: Math.max(0, Math.min(255, Number(mSrgb[1]) * 255)),
          g: Math.max(0, Math.min(255, Number(mSrgb[2]) * 255)),
          b: Math.max(0, Math.min(255, Number(mSrgb[3]) * 255)),
          a: mSrgb[4] !== undefined ? Number(mSrgb[4]) : 1,
        };
      }
      return null;
    };
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (rgb) => 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
    const cards = Array.from(
      document.querySelectorAll(
        '.theme-preview--rich[data-palette="aurora-studio"], .theme-preview--rich[data-palette="tokyo-night"], .theme-preview--rich[data-palette="kite-dark"]',
      ),
    );
    return cards.map((card) => {
      const pane = card.querySelector('.theme-preview__pane');
      const rail = card.querySelector('.theme-preview__rail');
      const paneBg = pane ? parseRgba(window.getComputedStyle(pane).backgroundColor) : null;
      const railBg = rail ? parseRgba(window.getComputedStyle(rail).backgroundColor) : null;
      return {
        palette: card.getAttribute('data-palette'),
        paneLum: paneBg ? Number(lum(paneBg).toFixed(3)) : null,
        railLum: railBg ? Number(lum(railBg).toFixed(3)) : null,
      };
    });
  });

  if (previewAudit.length === 0) {
    throw new Error('Expected dark theme preview cards inside Settings -> Customizations');
  }
  for (const item of previewAudit) {
    if (item.paneLum === null || item.paneLum > 0.25 || item.railLum === null || item.railLum > 0.25) {
      throw new Error(
        `Dark theme preview card "${item.palette}" washed out in Light Mode: ${JSON.stringify(item)}`,
      );
    }
  }
  await captureArtifactScreenshot(
    page,
    artifactsDir,
    '09-kite-light-settings-customizations-1366x840',
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 5. Topbar System Resource popover in Light Mode + Compact 960x680 layout
  const resourceBadge = page.locator('[data-testid="system-resource-badge"]');
  await assertVisibleAndClickableRect(resourceBadge, 'System Resource Badge (Light)');
  await resourceBadge.click();
  await page.locator('.system-resource-popover[role="dialog"]').waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForTimeout(250);
  await captureArtifactScreenshot(page, artifactsDir, '10-kite-light-resource-popover-1366x840');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(350);
  await threadModeBtn.click();
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page, 'Light Mode Thread (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '11-kite-light-thread-960x680');

  await codeModeBtn.click();
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page, 'Light Mode Code (960x680)');
  await captureArtifactScreenshot(page, artifactsDir, '12-kite-light-code-960x680');

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during Light Mode E2E:\n${pageErrors.join('\n')}`);
  }
}
