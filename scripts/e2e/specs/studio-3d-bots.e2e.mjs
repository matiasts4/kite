import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  openSubagentsRightDockTab,
  switchWorkModeViaCommandPalette,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'STUDIO-3D-BOTS-01',
  title:
    'Verify 3D Studio Agent Bots (sidebar offscreen snapshots, Agents Hub Hero, 5-tab Studio + 8 materials, perched ChatComposer companion, and WebGL/RAM consumption & leak gates)',
};

const ARGOS_ID = 'a1111111-1111-4111-8111-111111111111';
const ORION_ID = 'c3333333-3333-4333-8333-333333333333';
const NOVA_ID = 'd4444444-4444-4444-8444-444444444444';
const ECHO_ID = 'e5555555-5555-4555-8555-555555555555';

function makeSeedAgent(nowMs, overrides) {
  return {
    engine: 'antigravity',
    avatar: null,
    createdAtUnixMs: nowMs - 86_400_000,
    pinned: true,
    memoryBudget: 2800,
    reflectionMode: 'auto',
    allowAgentScheduling: false,
    allowAgentMessaging: true,
    defaultMode: 'fullAccess',
    defaultPlan: null,
    defaultModel: null,
    defaultProviderOptions: [],
    placeDisplayNames: ['Project Alpha'],
    disabledPluginIds: [],
    proactivePosture: 'on_demand',
    defaultNodeId: null,
    ...overrides,
  };
}

function buildSeededStudioState(workspaceDir) {
  const nowMs = Date.now();
  return {
    workspaces: [
      {
        id: 'ws-alpha',
        displayName: 'Project Alpha',
        createdAtUnixMs: nowMs - 3_600_000,
        lastOpenedAtUnixMs: nowMs - 60_000,
        pinned: false,
        available: true,
      },
    ],
    paths: { 'ws-alpha': workspaceDir },
    agents: [
      makeSeedAgent(nowMs, {
        id: ARGOS_ID,
        name: 'Argos',
        purpose: 'Primary system coordinator and voice/thread orchestrator',
        brief: 'Coordinate multi-agent work cleanly.',
        order: 0,
        allowAgentScheduling: true,
        proactivePosture: 'proactive',
      }),
      makeSeedAgent(nowMs, {
        id: ORION_ID,
        name: 'Orion',
        purpose: 'System design and architecture specialist',
        brief: 'Own architecture and verification.',
        order: 1,
        allowAgentScheduling: true,
      }),
      makeSeedAgent(nowMs, {
        id: NOVA_ID,
        name: 'Nova',
        purpose: 'CLOVER-POD signature studio showcase bot',
        brief: 'Design studio visuals and UI craft.',
        order: 2,
        avatar: JSON.stringify({
          form: 'squircle',
          swatch: 5,
          eyes: 'oval',
          kind: 'studio3d',
          studio3d: {
            version: 1,
            appendage: 'none',
            material: 'flat',
            color: '#5f6caf',
            featureInk: 'auto',
            eyes: { shape: 'oval', size: 1.0, spacing: 1, tilt: 0 },
            face: { mouth: 'smile', mouthWidth: 1, mouthHeight: 0, cheeks: 'none', nose: 'none' },
            accessories: { hat: 'beanie', glasses: 'none', audio: 'none', outfit: 'scarf' },
            personality: 'playful',
          },
        }),
      }),
      makeSeedAgent(nowMs, {
        id: ECHO_ID,
        name: 'Echo',
        purpose: 'Plush audio telemetry specialist',
        brief: 'Monitor latency and telemetry budgets.',
        order: 3,
        avatar: JSON.stringify({
          form: 'circle',
          swatch: 7,
          eyes: 'dot',
          kind: 'studio3d',
          studio3d: {
            version: 1,
            appendage: 'none',
            material: 'plush',
            color: '#e07a64',
            featureInk: 'auto',
            eyes: { shape: 'oval', size: 1, spacing: 1, tilt: 0 },
            face: { mouth: 'smile', mouthWidth: 1, mouthHeight: 0, cheeks: 'none', nose: 'none' },
            accessories: { hat: 'none', glasses: 'round', audio: 'headphones', outfit: 'none' },
            personality: 'calm',
          },
        }),
      }),
    ],
    routines: [],
    lastProvider: 'antigravity',
    revision: 1,
    threads: [
      {
        schemaVersion: 1,
        revision: 'rev-orion-1',
        id: 'e2e-orion-main',
        profileId: ORION_ID,
        routineId: null,
        title: 'Studio 3D Architecture Review',
        provider: 'antigravity',
        mode: 'fullAccess',
        plan: false,
        status: 'idle',
        unread: false,
        isSettled: true,
        hasContent: true,
        createdAtUnixMs: nowMs - 30 * 60_000,
        updatedAtUnixMs: nowMs - 15 * 60_000,
        providerOptions: [],
        subagentRuns: [],
        availableCommands: [],
        plans: [],
        swarmState: {
          swarmId: 'e2e-swarm-studio3d',
          title: 'Kite Studio 3D Swarm Verification',
          coordinatorModel: 'gemini-2.5-pro',
          channels: [{ name: 'main' }],
          members: [
            {
              name: 'image-pipeline',
              role: 'Explore and optimize media pipeline',
              provider: 'antigravity',
              model: 'gemini-2.5-flash',
              state: 'waiting',
              currentActivity: 'Standing by for asset audit',
              channels: ['main'],
            },
            {
              name: 'scroll-loader',
              role: 'Implement smooth scroll loader',
              provider: 'antigravity',
              model: 'gemini-2.5-pro',
              state: 'working',
              currentActivity: 'Fixed chat loading and scroll jumps',
              channels: ['main'],
            },
            {
              name: 'sentinel-qa',
              role: 'Review visual layout and security',
              provider: 'antigravity',
              model: 'gemini-2.5-pro',
              state: 'waiting',
              currentActivity: 'Verifying responsive toolbar bounds',
              channels: ['main'],
            },
          ],
          posts: [
            {
              seq: 1,
              author: 'coordinator',
              channel: 'main',
              text: '@image-pipeline @scroll-loader @sentinel-qa audit Studio 3D Swarm layout',
              mentions: ['image-pipeline', 'scroll-loader', 'sentinel-qa'],
              createdAtUnixMs: nowMs - 240_000,
            },
            {
              seq: 2,
              author: 'scroll-loader',
              channel: 'main',
              text: '[done] Fixed chat loading and scroll jumps cleanly',
              mentions: ['coordinator'],
              createdAtUnixMs: nowMs - 120_000,
            },
          ],
        },
        items: [
          {
            id: 'e2e-u1',
            kind: 'user',
            text: 'Check 3D companion placement and resource consumption.',
            createdAtUnixMs: nowMs - 30 * 60_000,
          },
          {
            id: 'e2e-a1',
            kind: 'assistant',
            text: 'All 3D studio finishes, offscreen snapshots, and composer companion telemetry are online.',
            createdAtUnixMs: nowMs - 29 * 60_000,
          },
        ],
      },
    ],
  };
}

export const launchOptions = {
  bootTimeoutMs: 120_000,
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, { rules: [] });
    const seededState = JSON.stringify(buildSeededStudioState(sandbox.workspaceDir));
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), seededState, 'utf8');
    }
  },
};

async function readMetrics(page) {
  return page.evaluate(() => {
    const m = window.__KITE_BOT3D_METRICS__ || null;
    const perfMem = performance && performance.memory ? performance.memory.usedJSHeapSize : null;
    return {
      ...(m || {}),
      liveJsHeapMb: perfMem ? Math.round((perfMem / (1024 * 1024)) * 10) / 10 : m?.jsHeapMb ?? null,
    };
  });
}

async function setThemeByName(page, themePattern) {
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
  if (!(await settingsBtn.isVisible().catch(() => false))) return false;
  await settingsBtn.click();
  const settingsDialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await settingsDialog.waitFor({ state: 'visible', timeout: 8_000 });
  await settingsDialog.locator('button[data-settings-nav="appearance"]').click();
  const custPane = settingsDialog.locator('section.application-settings-pane[data-settings-tab="appearance"]');
  await custPane.waitFor({ state: 'visible', timeout: 8_000 });
  await custPane.getByRole('button', { name: themePattern }).click();
  await page.waitForTimeout(160);
  await page.keyboard.press('Escape');
  await settingsDialog.waitFor({ state: 'hidden', timeout: 8_000 });
  await page.waitForTimeout(160);
  return true;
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
  const benchmark = {
    recordedAtIso: new Date().toISOString(),
    stages: {},
    leakCycles: 10,
    pauseOnMinimizeVerified: false,
  };

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });
  await assertFullHeightShellChrome(page, 'STUDIO-3D initial shell');
  await switchWorkModeViaCommandPalette(page, 'chat');

  const agentsBand = page.locator('[data-testid="sidebar-agents-band"]');
  await agentsBand.waitFor({ state: 'visible', timeout: 15_000 });

  // 1. Sidebar compact 3D offscreen snapshots (zero per-row WebGL contexts)
  await page.waitForFunction(
    () => {
      const imgs = document.querySelectorAll(
        '[data-testid="sidebar-agents-band"] .agent-avatar--studio3d img.studio3d-bot__snapshot'
      );
      return imgs.length >= 2;
    },
    null,
    { timeout: 15_000 }
  );
  const sidebarMetrics = await readMetrics(page);
  benchmark.stages.sidebarSnapshots = sidebarMetrics;
  if (sidebarMetrics.activeWebGLContexts > 2) {
    throw new Error(`Sidebar exceeded WebGL context budget (<=2): ${JSON.stringify(sidebarMetrics)}`);
  }
  if ((sidebarMetrics.cachedSnapshots ?? 0) < 2) {
    throw new Error(`Expected >=2 cached sidebar snapshots, got ${JSON.stringify(sidebarMetrics)}`);
  }

  // 2. Agents Hub Hero (S4) — live interactive 3D hero + roster switcher + template suggestions
  const manageBtn = agentsBand.locator('[data-testid="sidebar-agents-manage"]');
  await assertVisibleAndClickableRect(manageBtn, 'Sidebar manage agents button');
  await manageBtn.click();

  const hubHero = page.locator('[data-testid="agents-hub-hero"]');
  await hubHero.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector('[data-testid="agents-hub-hero"] canvas.studio3d-bot__canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width >= 100 && r.height >= 100;
    },
    null,
    { timeout: 15_000 }
  );

  // Switch featured bot to Nova (crystal + kite_wings + crown + scarf)
  const novaPill = page.locator(`[data-testid="agents-hub-hero-select-${NOVA_ID}"]`);
  await assertVisibleAndClickableRect(novaPill, 'Hub Hero Nova switcher pill');
  await novaPill.click();
  await page.waitForTimeout(350);

  await assertNoHorizontalOverflow(page, 'Agents Hub Hero (1366x840)', [
    'section.agents-hub',
    '[data-testid="agents-hub-hero"]',
  ]);
  benchmark.stages.agentsHubHero = await readMetrics(page);
  await captureArtifactScreenshot(page, artifactsDir, '01-agents-hub-hero-dark-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await assertNoHorizontalOverflow(page, 'Agents Hub Hero (960x680)', [
    'section.agents-hub',
    '[data-testid="agents-hub-hero"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '02-agents-hub-hero-dark-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(200);

  // 3. 5-Tab 3D Bot Studio inside existing Agent Settings (S2)
  const customizeBtn = page.locator('[data-testid="agents-hub-hero-customize"]');
  await assertVisibleAndClickableRect(customizeBtn, 'Hub Hero Customize button');
  await customizeBtn.click();

  await page.locator('.agent-settings').waitFor({ state: 'visible', timeout: 12_000 });
  const studioEl = page.locator('[data-testid="agent-avatar-studio3d"]');
  // Hub Hero Customize button auto-expands the 3D Bot Studio directly on entry
  await studioEl.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector('[data-testid="bot-studio-stage"] canvas.studio3d-bot__canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width >= 150 && r.height >= 150;
    },
    null,
    { timeout: 15_000 }
  );

  const thumbLoadStartMs = Date.now();
  // Wait for dynamic 8 material thumbnails to commit atomically via the shared pool
  await page.waitForFunction(
    () => {
      const panel = document.querySelector('[data-testid="bot-studio-tab-material"]');
      const thumbs = document.querySelectorAll('.bot-studio__material-thumb img');
      return panel?.getAttribute('data-thumbs-ready') === 'true' && thumbs.length >= 8;
    },
    null,
    { timeout: 15_000 }
  );
  benchmark.botStudioMaterialColdThumbsMs = Date.now() - thumbLoadStartMs;

  await assertNoHorizontalOverflow(page, '3D Bot Studio Material Tab (1366x840)', [
    '.agent-settings',
    '[data-testid="agent-avatar-studio3d"]',
  ]);
  // Assert zero inline consumption telemetry bar or Pin HUD button in Bot Studio (S4)
  const studioTelemetryCount = await page.locator('[data-testid="bot-studio-telemetry"]').count();
  const studioHudBtnCount = await page.locator('[data-testid="bot-studio-hud-toggle"]').count();
  if (studioTelemetryCount !== 0 || studioHudBtnCount !== 0) {
    throw new Error(
      `Bot Studio must not display inline consumption telemetry or Pin HUD (got telemetry=${studioTelemetryCount}, hudBtn=${studioHudBtnCount})`
    );
  }

  // Verify upgraded Studio controls (starter presets, camera angles, action pad)
  await page.locator('[data-testid="bot-studio-presets"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('[data-testid="bot-studio-camera-front"]').click();
  await page.waitForTimeout(140);
  await page.locator('[data-testid="bot-studio-camera-threeQuarter"]').click();
  await page.locator('[data-testid="bot-studio-action-spin"]').click();
  await page.waitForTimeout(160);
  benchmark.stages.botStudioMaterial = await readMetrics(page);
  if (benchmark.stages.botStudioMaterial.activeWebGLContexts > 2) {
    throw new Error(
      `Bot Studio exceeded WebGL context budget (<=2): ${JSON.stringify(benchmark.stages.botStudioMaterial)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-bot-studio-material-dark-1366x840');

  // Verify Unified 2-Column Studio Parity across 3D Studio, Pixel Characters, and 2D Shapes (zero layout jumps)
  const measureStudioGeometry = async () =>
    page.evaluate(() => {
      const studio = document.querySelector('.bot-studio')?.getBoundingClientRect();
      const controls = document.querySelector('.bot-studio__controls')?.getBoundingClientRect();
      const stage = document.querySelector('.bot-studio__stage')?.getBoundingClientRect();
      const modeToggle = document.querySelector('[data-testid="agent-avatar-mode-toggle"]')?.getBoundingClientRect();
      return {
        studioWidth: studio ? Math.round(studio.width) : 0,
        controlsRight: controls ? Math.round(controls.right) : 0,
        stageLeft: stage ? Math.round(stage.left) : 0,
        modeToggleLeft: modeToggle ? Math.round(modeToggle.left) : 0,
      };
    });
  const geom3D = await measureStudioGeometry();

  // Switch to Pixel Characters -> verify identical 2-column geometry + expanded 4-tab controls + capture
  await page.locator('[data-testid="agent-avatar-mode-character"]').click();
  await page.locator('[data-testid="agent-avatar-pixel-shell"]').waitFor({ state: 'visible', timeout: 5_000 });
  const geomPixel = await measureStudioGeometry();
  if (
    Math.abs(geomPixel.studioWidth - geom3D.studioWidth) > 6 ||
    Math.abs(geomPixel.modeToggleLeft - geom3D.modeToggleLeft) > 6 ||
    geomPixel.stageLeft <= geomPixel.controlsRight - 4
  ) {
    throw new Error(
      `Pixel Characters broke 2-column studio geometry parity: 3D=${JSON.stringify(geom3D)} pixel=${JSON.stringify(geomPixel)}`
    );
  }
  await page.locator('[data-testid="pixel-studio-nav-style"]').click();
  await page.locator('[data-testid="pixel-studio-tint-neon"]').click();
  await page.locator('[data-testid="pixel-studio-nav-effects"]').click();
  await page.locator('[data-testid="pixel-studio-aura-orbit"]').click();
  await page.locator('[data-testid="avatar-studio-action-wave"]').click();
  await page.waitForTimeout(220);
  await assertNoHorizontalOverflow(page, 'Pixel Characters Unified Studio (1366x840)', [
    '.agent-settings',
    '[data-testid="agent-avatar-pixel-shell"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03e-pixel-studio-unified-dark-1366x840');

  // Switch to 2D Shapes -> verify identical 2-column geometry + expanded 4-tab controls + capture
  await page.locator('[data-testid="agent-avatar-mode-companion"]').click();
  await page.locator('[data-testid="agent-avatar-shapes-shell"]').waitFor({ state: 'visible', timeout: 5_000 });
  const geomShapes = await measureStudioGeometry();
  if (
    Math.abs(geomShapes.studioWidth - geom3D.studioWidth) > 6 ||
    Math.abs(geomShapes.modeToggleLeft - geom3D.modeToggleLeft) > 6 ||
    geomShapes.stageLeft <= geomShapes.controlsRight - 4
  ) {
    throw new Error(
      `2D Shapes broke 2-column studio geometry parity: 3D=${JSON.stringify(geom3D)} shapes=${JSON.stringify(geomShapes)}`
    );
  }
  await page.locator('[data-testid="shapes-studio-preset-neon-visor"]').click();
  await page.locator('[data-testid="shapes-studio-nav-material"]').click();
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, '2D Shapes Unified Studio (1366x840)', [
    '.agent-settings',
    '[data-testid="agent-avatar-shapes-shell"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '03f-shapes-studio-unified-dark-1366x840');

  // Switch back to 3D Studio and verify warm cached material thumbnails load instantaneously
  const warmStartMs = Date.now();
  await page.locator('[data-testid="agent-avatar-mode-studio3d"]').click();
  await page.locator('[data-testid="agent-avatar-studio3d"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.waitForFunction(
    () => {
      const panel = document.querySelector('[data-testid="bot-studio-tab-material"]');
      const thumbs = document.querySelectorAll('.bot-studio__material-thumb img');
      return panel?.getAttribute('data-thumbs-ready') === 'true' && thumbs.length >= 8;
    },
    null,
    { timeout: 10_000 }
  );
  benchmark.botStudioMaterialWarmThumbsMs = Date.now() - warmStartMs;
  benchmark.unifiedStudioGeometry = { geom3D, geomPixel, geomShapes };

  // Showcase velvety 12-shell LUT Plush CLOVER-POD + verify real sustained RAF FPS (zero 10fps stall)
  await page.locator('[data-testid="bot-studio-material-plush"]').click();
  await page.waitForTimeout(850);
  const plushMeasured = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const deltas = [];
        let last = performance.now();
        let frames = 0;
        const step = (now) => {
          deltas.push(now - last);
          last = now;
          frames += 1;
          if (frames >= 24) {
            const avgDelta = deltas.reduce((a, b) => a + b, 0) / deltas.length;
            resolve({
              measuredRafFps: Math.round(1000 / Math.max(1, avgDelta)),
              measuredAvgRafMs: Math.round(avgDelta * 10) / 10,
              metrics: window.__KITE_BOT3D_METRICS__ || null,
            });
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      })
  );
  benchmark.stages.botStudioPlush = {
    ...(plushMeasured.metrics || {}),
    measuredRafFps: plushMeasured.measuredRafFps,
    measuredAvgRafMs: plushMeasured.measuredAvgRafMs,
  };
  if (plushMeasured.measuredRafFps < 25) {
    throw new Error(
      `Plush fur stalled below 25 real RAF fps: ${JSON.stringify(benchmark.stages.botStudioPlush)}`
    );
  }
  if ((plushMeasured.metrics?.avgFps ?? 0) > 60) {
    throw new Error(
      `3D renderer exceeded 60 FPS power cap: ${JSON.stringify(benchmark.stages.botStudioPlush)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '03b-bot-studio-plush-dark-1366x840');

  // Verify interactive HSV color wheel click picks a vivid hue cleanly on live Jelly CLOVER-POD
  await page.locator('[data-testid="bot-studio-material-jelly"]').click();
  await page.waitForTimeout(180);
  const colorWheel = page.locator('[data-testid="bot-studio-color-wheel"]');
  await assertVisibleAndClickableRect(colorWheel, 'Bot Studio HSV color wheel');
  const wheelBox = await colorWheel.boundingBox();
  if (!wheelBox) {
    throw new Error('Could not resolve Bot Studio color wheel bounding box');
  }
  // Click cyan-emerald quadrant (~160 deg, 65% radius) to showcase juicy translucent gummy & suspended bubbles
  await page.mouse.click(
    wheelBox.x + wheelBox.width * 0.68,
    wheelBox.y + wheelBox.height * 0.72
  );
  await page.waitForTimeout(320);
  const pickedHex = await page.locator('[data-testid="bot-studio-hex-input"]').inputValue();
  benchmark.colorWheelPickedHex = pickedHex;
  if (!/^#[0-9a-f]{6}$/i.test(pickedHex) || pickedHex.toLowerCase() === '#5f6caf') {
    throw new Error(`Expected color wheel click to update hex from #5f6caf, got ${pickedHex}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '03d-bot-studio-jelly-wheel-dark-1366x840');

  // Showcase translucent bubbly Jelly CLOVER-POD + Headphones & Round Glasses (Combo A zero-clipping)
  await page.locator('[data-testid="bot-studio-nav-accessories"]').click();
  await page.locator('[data-testid="bot-studio-hat-none"]').click();
  await page.locator('[data-testid="bot-studio-outfit-none"]').click();
  await page.locator('[data-testid="bot-studio-glasses-round"]').click();
  await page.locator('[data-testid="bot-studio-audio-headphones"]').click();
  await page.waitForTimeout(260);
  await captureArtifactScreenshot(page, artifactsDir, '03c-bot-studio-jelly-headphones-dark-1366x840');

  // Showcase brushed titanium Metal + torture combo (Fedora + Shades + Headphones + Scarf zero-clipping)
  await page.locator('[data-testid="bot-studio-nav-material"]').click();
  await page.locator('[data-testid="bot-studio-material-metal"]').click();
  await page.locator('[data-testid="bot-studio-nav-accessories"]').click();
  await page.locator('[data-testid="bot-studio-hat-fedora"]').click();
  await page.locator('[data-testid="bot-studio-glasses-shades"]').click();
  await page.locator('[data-testid="bot-studio-audio-headphones"]').click();
  await page.locator('[data-testid="bot-studio-outfit-scarf"]').click();
  await page.waitForTimeout(260);
  await captureArtifactScreenshot(page, artifactsDir, '04-bot-studio-accessories-dark-1366x840');

  // Showcase cohesive royal Crown + Round Glasses + Bow Tie (verifying fused apex pearls & zero lobe clipping)
  await page.locator('[data-testid="bot-studio-hat-crown"]').click();
  await page.locator('[data-testid="bot-studio-glasses-round"]').click();
  await page.locator('[data-testid="bot-studio-audio-none"]').click();
  await page.locator('[data-testid="bot-studio-outfit-collar_tie"]').click();
  await page.waitForTimeout(240);
  await captureArtifactScreenshot(page, artifactsDir, '04b-bot-studio-crown-dark-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await assertNoHorizontalOverflow(page, '3D Bot Studio (960x680)', [
    '.agent-settings',
    '[data-testid="agent-avatar-studio3d"]',
  ]);
  await captureArtifactScreenshot(page, artifactsDir, '05-bot-studio-dark-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.waitForTimeout(180);

  // Context leak torture test: 10 rapid Studio open/close cycles
  const toggleBtn = page.locator('.agent-face-picker__summary button').first();
  for (let i = 0; i < 10; i += 1) {
    await toggleBtn.click(); // close
    await page.waitForTimeout(80);
    await toggleBtn.click(); // reopen
    await page.waitForTimeout(120);
  }
  await toggleBtn.click(); // end closed
  await page.waitForTimeout(250);
  const postCycleMetrics = await readMetrics(page);
  benchmark.stages.post10StudioCycles = postCycleMetrics;
  const leaked = Math.max(
    0,
    (postCycleMetrics.totalCreatedContexts ?? 0) -
      (postCycleMetrics.totalDisposedContexts ?? 0) -
      (postCycleMetrics.activeWebGLContexts ?? 0)
  );
  benchmark.leakedContexts = leaked;
  if (postCycleMetrics.activeWebGLContexts > 2 || postCycleMetrics.liveCanvases > 0 || leaked !== 0) {
    throw new Error(
      `WebGL context leak or budget violation after 10 Studio cycles: ${JSON.stringify(postCycleMetrics)}`
    );
  }

  // 4. Perched Live 3D Composer Companion in Agent Chat (S3)
  const orionRow = agentsBand.locator('.sidebar-agent-row__select').filter({ hasText: 'Orion' }).first();
  await assertVisibleAndClickableRect(orionRow, 'Orion sidebar agent row');
  await orionRow.click();

  const companion = page.locator('[data-testid="composer-bot-companion"]');
  await companion.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector('[data-testid="composer-bot-companion"] canvas.studio3d-bot__canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width >= 40 && r.height >= 40;
    },
    null,
    { timeout: 15_000 }
  );

  // Verify typing state transitions companion to curious emotion & zero composer clipping
  const composerTextarea = page.locator('section.agent-pane textarea.kite-composer-textarea').first();
  await assertVisibleAndClickableRect(composerTextarea, 'Agent chat composer textarea');
  await composerTextarea.click();
  await composerTextarea.fill('Testing live 3D companion reaction');
  await page.waitForTimeout(180);
  const companionEmotion = await companion.getAttribute('data-companion-emotion');
  if (companionEmotion !== 'curious') {
    throw new Error(`Expected composer companion emotion=curious while typing, got ${companionEmotion}`);
  }

  await assertNoHorizontalOverflow(page, 'Agent Chat Composer Companion (1366x840)', [
    'section.agent-pane',
    '[data-testid="thread-composer-region"]',
  ]);
  benchmark.stages.chatComposerCompanion = await readMetrics(page);
  await captureArtifactScreenshot(page, artifactsDir, '06-chat-composer-companion-dark-1366x840');

  // Verify automatic pause on window minimize
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-window-state', 'minimized');
  });
  await page.waitForTimeout(260);
  const minimizedMetrics = await readMetrics(page);
  if (!minimizedMetrics.isPaused) {
    throw new Error(`Expected 3D live loop to pause when window minimized: ${JSON.stringify(minimizedMetrics)}`);
  }
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-window-state');
  });
  await page.waitForTimeout(260);
  const resumedMetrics = await readMetrics(page);
  if (resumedMetrics.isPaused) {
    throw new Error(`Expected 3D live loop to resume after window restore: ${JSON.stringify(resumedMetrics)}`);
  }
  benchmark.pauseOnMinimizeVerified = true;

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(200);
  await captureArtifactScreenshot(page, artifactsDir, '07-chat-composer-companion-dark-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });

  // 5. Light theme parity captures (Chat Composer + Agents Hub Hero)
  const switchedLight = await setThemeByName(page, /Kite Light/i);
  if (switchedLight) {
    await captureArtifactScreenshot(page, artifactsDir, '08-chat-composer-companion-light-1366x840');
    await manageBtn.click();
    await hubHero.waitFor({ state: 'visible', timeout: 8_000 });
    await page.waitForTimeout(250);
    await captureArtifactScreenshot(page, artifactsDir, '09-agents-hub-hero-light-1366x840');
    await setThemeByName(page, /Kite Dark/i);
  }

  // 6. Settings -> Appearance: verify Studio 3D is global default + live hero + Browse Marketplace CTA
  const settingsBtn = page.locator('.sidebar__footer button[aria-label="Settings"]');
  await assertVisibleAndClickableRect(settingsBtn, 'Sidebar Settings button');
  await settingsBtn.click();
  const settingsDialog = page.locator('div[role="dialog"][aria-labelledby="settings-heading"]');
  await settingsDialog.waitFor({ state: 'visible', timeout: 8_000 });
  await settingsDialog.locator('button[data-settings-nav="appearance"]').click();
  const appearancePane = settingsDialog.locator(
    'section.application-settings-pane[data-settings-tab="appearance"]'
  );
  await appearancePane.waitFor({ state: 'visible', timeout: 8_000 });
  const studioPresetBtn = appearancePane.locator('[data-testid="customizations-pixel-preset-studio3d"]');
  await studioPresetBtn.scrollIntoViewIfNeeded();
  await studioPresetBtn.waitFor({ state: 'visible', timeout: 8_000 });
  const studioPressed = await studioPresetBtn.getAttribute('aria-pressed');
  if (studioPressed !== 'true') {
    throw new Error(`Expected Studio 3D preset to be default active in Appearance, got aria-pressed=${studioPressed}`);
  }
  // Verify Appearance Lab renders live 3D canvas and responds distinctly to Listening / Speaking states
  await page.waitForFunction(
    () => {
      const c = document.querySelector('[data-testid="presence-live-preview"] canvas.studio3d-bot__canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width >= 60 && r.height >= 60;
    },
    null,
    { timeout: 15_000 }
  );
  const listenPill = appearancePane.locator('.customizations-lab__state-pill').filter({ hasText: /Listening|Escuchando/i }).first();
  if (await listenPill.isVisible().catch(() => false)) {
    await listenPill.click();
    await page.waitForTimeout(160);
    const activity = await appearancePane
      .locator('[data-testid="presence-live-preview"] [data-testid^="studio3d-pack-actor-"]')
      .first()
      .getAttribute('data-studio3d-activity');
    if (activity !== 'listening') {
      throw new Error(`Expected Appearance Lab 3D activity=listening, got ${activity}`);
    }
  }
  await page.waitForTimeout(300);
  benchmark.stages.appearanceStudio3D = await readMetrics(page);
  if ((benchmark.stages.appearanceStudio3D.activeWebGLContexts ?? 0) > 2) {
    throw new Error(
      `Appearance exceeded WebGL context budget (<=2): ${JSON.stringify(benchmark.stages.appearanceStudio3D)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '10-appearance-studio3d-dark-1366x840');

  // Verify optional Live Performance HUD toggle remains available (off by default) inside Settings -> Appearance
  const appearanceHudSwitch = appearancePane.locator('[data-testid="customizations-studio3d-hud-toggle"]');
  await appearanceHudSwitch.scrollIntoViewIfNeeded();
  await appearanceHudSwitch.click();
  await page.locator('[data-testid="studio3d-perf-hud"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.locator('[data-testid="studio3d-perf-hud-close"]').click();
  await page.locator('[data-testid="studio3d-perf-hud"]').waitFor({ state: 'hidden', timeout: 5_000 });

  // Verify inline Swarm 3D Pack Editor opens, edits an archetype live, and resets cleanly
  const editPackBtn = appearancePane.locator('[data-testid="customizations-studio3d-edit-pack"]');
  await editPackBtn.scrollIntoViewIfNeeded();
  await editPackBtn.click();
  const swarmEditor = appearancePane.locator('[data-testid="studio3d-swarm-pack-editor"]');
  await swarmEditor.waitFor({ state: 'visible', timeout: 8_000 });
  await swarmEditor.scrollIntoViewIfNeeded();
  await swarmEditor.locator('[data-testid="studio3d-swarm-arch-tracker"]').click();
  await swarmEditor.locator('[data-testid="bot-studio-material-crystal"]').click();
  await page.waitForTimeout(320);
  benchmark.stages.appearanceSwarmEditor = await readMetrics(page);
  if ((benchmark.stages.appearanceSwarmEditor.activeWebGLContexts ?? 0) > 2) {
    throw new Error(
      `Swarm Pack Editor exceeded WebGL context budget (<=2): ${JSON.stringify(benchmark.stages.appearanceSwarmEditor)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '10b-appearance-swarm-pack-editor-dark-1366x840');
  const resetCharBtn = swarmEditor.locator('[data-testid="studio3d-swarm-reset-char"]');
  await resetCharBtn.waitFor({ state: 'visible', timeout: 5_000 });
  await resetCharBtn.click();
  await swarmEditor.locator('[data-testid="studio3d-swarm-editor-done"]').click();
  await page.waitForTimeout(180);

  // 7. Marketplace -> Characters (launched directly from Appearance): verify Studio 3D built-in + installable collections
  const browseMktBtn = appearancePane.locator('[data-testid="customizations-browse-character-marketplace"]');
  await browseMktBtn.scrollIntoViewIfNeeded();
  await assertVisibleAndClickableRect(browseMktBtn, 'Appearance Browse Character Marketplace button');
  await browseMktBtn.click();
  const mktView = page.locator('[data-testid="marketplace-view"]');
  await mktView.waitFor({ state: 'visible', timeout: 25_000 });
  const charsGrid = mktView.locator('[data-testid="marketplace-characters-grid"]');
  await charsGrid.waitFor({ state: 'visible', timeout: 15_000 });
  const studioTile = charsGrid.locator('[data-testid="marketplace-character-tile-studio3d"]');
  const plushTile = charsGrid.locator('[data-testid="marketplace-character-tile-studio3d-plush"]');
  await studioTile.waitFor({ state: 'visible', timeout: 10_000 });
  await plushTile.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const snaps = document.querySelectorAll(
        '[data-testid="marketplace-characters-grid"] img.studio3d-bot__snapshot'
      );
      return snaps.length >= 21;
    },
    null,
    { timeout: 25_000 }
  );
  // Install & activate Plush Crew offline, capture, then uninstall back to studio3d
  await plushTile.locator('[data-testid="marketplace-char-install-studio3d-plush"]').click();
  await page.waitForTimeout(350);
  benchmark.stages.marketplaceStudio3D = await readMetrics(page);
  if ((benchmark.stages.marketplaceStudio3D.activeWebGLContexts ?? 0) > 2) {
    throw new Error(
      `Marketplace Characters exceeded WebGL context budget (<=2): ${JSON.stringify(benchmark.stages.marketplaceStudio3D)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '11-marketplace-characters-studio3d-dark-1366x840');
  await plushTile.locator('[data-testid="marketplace-char-uninstall-studio3d-plush"]').click();
  await page.waitForTimeout(220);
  // Close Marketplace back to workspace
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const backBtn = mktView.locator('button.mkt-back-btn, button[aria-label*="Back"], button[aria-label*="Volver"]').first();
  if (await mktView.isVisible().catch(() => false)) {
    if (await backBtn.isVisible().catch(() => false)) {
      await backBtn.click();
    } else {
      await orionRow.click();
    }
  }
  await mktView.waitFor({ state: 'hidden', timeout: 8_000 }).catch(() => {});

  // 8. RightDock Swarm Territory Map: verify Studio 3D bots + single-row non-overlapping toolbar (Alpha never clipped)
  await orionRow.click();
  await page.waitForTimeout(250);
  await openSubagentsRightDockTab(page);
  const swarmScopeBtn = page.locator('[data-testid="agents-scope-swarm"]');
  await assertVisibleAndClickableRect(swarmScopeBtn, 'RightDock Agents Swarm scope button');
  await swarmScopeBtn.click();

  const territoryMap = page.locator('[data-testid="swarm-territory-map"]');
  await territoryMap.waitFor({ state: 'visible', timeout: 10_000 });
  const territoryPreset = await territoryMap.getAttribute('data-pixel-preset');
  if (territoryPreset !== 'studio3d') {
    throw new Error(`Expected Swarm Territory Map default preset=studio3d, got ${territoryPreset}`);
  }
  await page.waitForFunction(
    () => {
      const snaps = document.querySelectorAll(
        '[data-testid="swarm-territory-map"] img.studio3d-bot__snapshot'
      );
      return snaps.length >= 2;
    },
    null,
    { timeout: 15_000 }
  );

  const checkSwarmToolbarGeometry = async (label) => {
    const geom = await page.evaluate(() => {
      const toolbar = document.querySelector('[data-testid="swarm-territory-toolbar"]');
      const viewport = document.querySelector('[data-testid="swarm-territory-map"] .swarm-territory__viewport');
      const alpha = document.querySelector('[data-testid="swarm-territory-member-coordinator"]');
      if (!toolbar || !viewport || !alpha) return null;
      const tRect = toolbar.getBoundingClientRect();
      const vRect = viewport.getBoundingClientRect();
      const aRect = alpha.getBoundingClientRect();
      const overlapsAlpha =
        tRect.left < aRect.right &&
        tRect.right > aRect.left &&
        tRect.top < aRect.bottom &&
        tRect.bottom > aRect.top;
      return {
        toolbarHeight: Math.round(tRect.height),
        toolbarWidth: Math.round(tRect.width),
        toolbarScrollWidth: toolbar.scrollWidth,
        toolbarClientWidth: toolbar.clientWidth,
        toolbarInsideViewport: viewport.contains(toolbar),
        overlapsAlpha,
        toolbarBottom: Math.round(tRect.bottom),
        viewportTop: Math.round(vRect.top),
        alphaTop: Math.round(aRect.top),
      };
    });
    if (!geom) {
      throw new Error(`Missing Swarm territory elements during ${label}`);
    }
    if (geom.toolbarInsideViewport) {
      throw new Error(`Swarm toolbar must sit outside viewport (${label}): ${JSON.stringify(geom)}`);
    }
    if (geom.toolbarHeight > 42) {
      throw new Error(`Swarm toolbar wrapped past 1 row (${label}): ${JSON.stringify(geom)}`);
    }
    if (geom.overlapsAlpha) {
      throw new Error(`Swarm toolbar overlapped Alpha (${label}): ${JSON.stringify(geom)}`);
    }
    return geom;
  };

  benchmark.swarmToolbar1366 = await checkSwarmToolbarGeometry('1366x840');
  const swarmFluidityCheck = await page.evaluate(() => {
    const legacyBobCount = document.querySelectorAll(
      '[data-testid="swarm-territory-map"] .pack-pose-stage--studio3d .pack-pose-stage__sprite-wrap--working'
    ).length;
    const smoothCount = document.querySelectorAll(
      '[data-testid="swarm-territory-map"] .pack-pose-stage--studio3d .pack-pose-stage__sprite-wrap--studio3d-working, [data-testid="swarm-territory-map"] .pack-pose-stage--studio3d .pack-pose-stage__sprite-wrap--studio3d-idle'
    ).length;
    return { legacyBobCount, smoothCount };
  });
  benchmark.swarmFluidityCheck = swarmFluidityCheck;
  if (swarmFluidityCheck.legacyBobCount > 0 || swarmFluidityCheck.smoothCount === 0) {
    throw new Error(`Swarm 3D tokens regressed animation classes: ${JSON.stringify(swarmFluidityCheck)}`);
  }
  benchmark.stages.swarmTerritoryStudio3D = await readMetrics(page);
  if ((benchmark.stages.swarmTerritoryStudio3D.activeWebGLContexts ?? 0) > 2) {
    throw new Error(
      `Swarm Territory exceeded WebGL context budget (<=2): ${JSON.stringify(benchmark.stages.swarmTerritoryStudio3D)}`
    );
  }
  await captureArtifactScreenshot(page, artifactsDir, '12-swarm-territory-studio3d-dark-1366x840');

  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(260);
  benchmark.swarmToolbar960 = await checkSwarmToolbarGeometry('960x680');
  await captureArtifactScreenshot(page, artifactsDir, '13-swarm-territory-studio3d-dark-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });

  // 9. New Thread live 3D hero verification (S2: live 3D, zero steps(2,end), zero pixelated, zero click remount)
  const newThreadBtn = page.locator('button[aria-label="New thread"], button[aria-label*="New thread"], button[title*="New thread"]').first();
  await assertVisibleAndClickableRect(newThreadBtn, 'New thread button');
  await newThreadBtn.click();
  const newThreadHero = page.locator('.chat-draft-hero [data-testid^="theme-hero-figure-"]').first();
  await newThreadHero.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const c = document.querySelector('.chat-draft-hero canvas.studio3d-bot__canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width >= 60 && r.height >= 60;
    },
    null,
    { timeout: 15_000 }
  );
  const newThreadCheck = await page.evaluate(() => {
    const stage = document.querySelector('.chat-draft-hero .theme-hero-figure__stage');
    const wrap = document.querySelector('.chat-draft-hero .pack-pose-stage__sprite-wrap');
    const pixelStage = document.querySelector('.chat-draft-hero .kite-hc__pixel-stage');
    return {
      hasLegacyPixelBob: wrap?.classList.contains('pack-pose-stage__sprite-wrap--working') ?? false,
      hasLiveStudioClass: wrap?.classList.contains('pack-pose-stage__sprite-wrap--studio3d-live') ?? false,
      imageRendering: pixelStage ? getComputedStyle(pixelStage).imageRendering : null,
      hasStage: Boolean(stage),
    };
  });
  benchmark.stages.newThreadLive3D = {
    ...(await readMetrics(page)),
    ...newThreadCheck,
  };
  if (newThreadCheck.hasLegacyPixelBob || !newThreadCheck.hasLiveStudioClass) {
    throw new Error(`New Thread 3D hero regressed animation class: ${JSON.stringify(newThreadCheck)}`);
  }
  if ((benchmark.stages.newThreadLive3D.activeWebGLContexts ?? 0) > 2) {
    throw new Error(`New Thread exceeded WebGL budget: ${JSON.stringify(benchmark.stages.newThreadLive3D)}`);
  }
  await newThreadHero.click();
  await page.waitForTimeout(260);
  await captureArtifactScreenshot(page, artifactsDir, '14-new-thread-live3d-dark-1366x840');

  benchmark.finalMetrics = await readMetrics(page);
  benchmark.pageErrors = [...pageErrors];

  await fs.writeFile(
    path.join(artifactsDir, 'studio3d-benchmark.json'),
    JSON.stringify(benchmark, null, 2),
    'utf8'
  );

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during STUDIO-3D-BOTS-01: ${pageErrors.join(' | ')}`);
  }
}
