import { beforeEach, describe, expect, it } from 'vitest';
import { deriveAvatarChoice } from '../types';
import {
  STUDIO3D_ACTIONS,
  STUDIO3D_APPENDAGES,
  STUDIO3D_AUDIO,
  STUDIO3D_CAMERA_PRESETS,
  STUDIO3D_CHEEKS,
  STUDIO3D_EYE_SHAPES,
  STUDIO3D_GLASSES,
  STUDIO3D_HATS,
  STUDIO3D_MATERIALS,
  STUDIO3D_MOUTHS,
  STUDIO3D_NOSES,
  STUDIO3D_OUTFITS,
  STUDIO3D_PERSONALITIES,
  STUDIO3D_SWATCHES,
  deriveStudioBot3DConfig,
  exportStudioBot3DJson,
  normalizeHexColor,
  parseStudioBot3DJson,
  randomizeStudioBot3DConfig,
  resolveFeatureInkColor,
  sanitizeStudioBot3DConfig,
  serializeStudioBot3DConfig,
} from './types';
import {
  getStudio3DPrefs,
  getStudio3DQualityProfile,
  resetStudio3DPrefsForTests,
  setStudio3DPerfHudVisible,
  setStudio3DQualityMode,
  toggleStudio3DPerfHud,
} from './studio3dPrefs';
import {
  MAX_CONCURRENT_LIVE_STUDIO3D,
  registerLiveStudio3DLease,
  resetLiveStudio3DBudgetForTests,
} from './studio3dLiveBudget';
import {
  getStudio3DMetrics,
  recordStudio3DContextCreated,
  recordStudio3DContextDisposed,
  recordStudio3DFrameTiming,
  recordStudio3DPauseChange,
  recordStudio3DSnapshotCacheState,
  resetStudio3DMetricsForTests,
  subscribeStudio3DMetrics,
} from './studio3dTelemetry';
import {
  clearStudio3DSnapshotCacheForTests,
  ensureStudio3DSnapshotCacheHydrated,
  setStudio3DSnapshotEntryForTests,
  getStudio3DSnapshotCacheSize,
  prewarmStudio3DEngine,
  requestStudio3DSnapshot,
  resolveSnapshotBucket,
  STUDIO3D_SNAPSHOT_MAX_ENTRIES,
  STUDIO3D_POOL_IDLE_DISPOSE_MS,
  MATERIAL_PREVIEW_THUMB_SIZE,
} from './studio3dSnapshotPool';
import { exportAvatarChoiceJson, parseAvatarChoiceJson } from '../types';
import {
  disposeCachedProceduralTextures,
  getOrCreateProceduralTextures,
  getProceduralTextureCpuBuildCountForTests,
  resetProceduralTextureCacheForTests,
} from './studioProceduralTextures';
import { STUDIO3D_TARGET_FPS } from './studio3dRenderer';
import { PLUSH_FUR_SHELL_COUNT } from './studioFur';
import { JELLY_BUBBLE_SPECS } from './studioJelly';
import { CLOVER_POD_PARAMS, evaluateCloverXYRadius } from './kitePodGeometry';

describe('studio3d schema, defaults, and serialization', () => {
  beforeEach(() => {
    resetStudio3DMetricsForTests();
    clearStudio3DSnapshotCacheForTests();
  });

  it('derives deterministic high-craft 3D studio configs per agent id', () => {
    const a = deriveStudioBot3DConfig('agent-argos');
    const b = deriveStudioBot3DConfig('agent-argos');
    const c = deriveStudioBot3DConfig('agent-sentinel');

    expect(a).toEqual(b);
    expect(a.version).toBe(1);
    expect(STUDIO3D_APPENDAGES).toContain(a.appendage);
    expect(STUDIO3D_MATERIALS).toContain(a.material);
    expect(STUDIO3D_EYE_SHAPES).toContain(a.eyes.shape);
    expect(STUDIO3D_MOUTHS).toContain(a.face.mouth);
    expect(STUDIO3D_CHEEKS).toContain(a.face.cheeks);
    expect(STUDIO3D_NOSES).toContain(a.face.nose);
    expect(STUDIO3D_HATS).toContain(a.accessories.hat);
    expect(STUDIO3D_GLASSES).toContain(a.accessories.glasses);
    expect(STUDIO3D_AUDIO).toContain(a.accessories.audio);
    expect(STUDIO3D_OUTFITS).toContain(a.accessories.outfit);
    expect(STUDIO3D_PERSONALITIES).toContain(a.personality);
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(serializeStudioBot3DConfig(a)).not.toBe(serializeStudioBot3DConfig(c));
  });

  it('migrates auto-generated null avatars to kind=studio3d while preserving explicit companion and character choices', () => {
    const auto = deriveAvatarChoice('agent-fresh', null);
    expect(auto.kind).toBe('studio3d');
    expect(auto.studio3d).toBeDefined();
    expect(auto.form).toBeTruthy();
    expect(auto.eyes).toBeTruthy();

    const legacyCompanion = deriveAvatarChoice('agent-legacy', {
      form: 'hex',
      swatch: 3,
      eyes: 'dot',
    });
    expect(legacyCompanion.kind).toBeUndefined();
    expect(legacyCompanion.studio3d).toBeUndefined();
    expect(legacyCompanion.form).toBe('hex');

    const explicitCharacter = deriveAvatarChoice('agent-char', {
      form: 'squircle',
      swatch: 1,
      eyes: 'oval',
      kind: 'character',
      character: { packId: 'pack', archetype: 'alpha' },
    });
    expect(explicitCharacter.kind).toBe('character');
    expect(explicitCharacter.character).toEqual({ packId: 'pack', archetype: 'alpha' });

    const explicit3d = deriveAvatarChoice(
      'agent-3d',
      JSON.stringify({
        form: 'squircle',
        swatch: 0,
        eyes: 'oval',
        kind: 'studio3d',
        studio3d: {
          material: 'crystal',
          appendage: 'kite_wings',
          color: '#38BDF8',
          accessories: { hat: 'crown', glasses: 'round' },
        },
      })
    );
    expect(explicit3d.kind).toBe('studio3d');
    expect(explicit3d.studio3d?.material).toBe('crystal');
    expect(explicit3d.studio3d?.appendage).toBe('kite_wings');
    expect(explicit3d.studio3d?.color).toBe('#38bdf8');
    expect(explicit3d.studio3d?.accessories.hat).toBe('crown');
    expect(explicit3d.studio3d?.accessories.glasses).toBe('round');
  });

  it('clamps numeric bounds, normalizes hex colors, and auto-contrasts feature ink', () => {
    expect(normalizeHexColor('38BDF8', '#272b36')).toBe('#38bdf8');
    expect(normalizeHexColor('#abc', '#272b36')).toBe('#aabbcc');
    expect(normalizeHexColor('not-a-color', '#272b36')).toBe('#272b36');

    const sanitized = sanitizeStudioBot3DConfig({
      material: 'unknown' as never,
      color: 'invalid',
      eyes: { shape: 'round', size: 99, spacing: -5, tilt: 180 },
      face: { mouth: 'cat', mouthWidth: 10, mouthHeight: -9, cheeks: 'blush', nose: 'button' },
    });
    expect(STUDIO3D_MATERIALS).toContain(sanitized.material);
    expect(sanitized.eyes.size).toBeLessThanOrEqual(1.35);
    expect(sanitized.eyes.spacing).toBeGreaterThanOrEqual(0.75);
    expect(sanitized.eyes.tilt).toBeLessThanOrEqual(20);
    expect(sanitized.face.mouthWidth).toBeLessThanOrEqual(1.35);
    expect(sanitized.face.mouthHeight).toBeGreaterThanOrEqual(-0.25);

    expect(resolveFeatureInkColor('#f8fafc', 'auto')).toBe('#161922');
    expect(resolveFeatureInkColor('#181c26', 'auto')).toBe('#f5f7fb');
    expect(resolveFeatureInkColor('#f8fafc', 'light')).toBe('#f5f7fb');
    expect(resolveFeatureInkColor('#181c26', 'dark')).toBe('#161922');
  });

  it('exports, imports, and randomizes bot configs safely', () => {
    const base = deriveStudioBot3DConfig('agent-export');
    const json = exportStudioBot3DJson(base);
    const parsed = parseStudioBot3DJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.config).toEqual(base);
    }

    const bad = parseStudioBot3DJson('{broken json');
    expect(bad.ok).toBe(false);

    const randomized = randomizeStudioBot3DConfig(base);
    expect(STUDIO3D_MATERIALS).toContain(randomized.material);
    expect(STUDIO3D_SWATCHES.length).toBeGreaterThanOrEqual(8);
    expect(serializeStudioBot3DConfig(randomized)).not.toBe(serializeStudioBot3DConfig(base));
  });

  it('tracks WebGL context lifecycle, pause state, and snapshot LRU bounds in telemetry', () => {
    recordStudio3DContextCreated('live');
    recordStudio3DContextCreated('pool');
    recordStudio3DFrameTiming(4.2);
    recordStudio3DPauseChange(true);
    recordStudio3DSnapshotCacheState(5, 42_000, true);

    let metrics = getStudio3DMetrics();
    expect(metrics.activeWebGLContexts).toBe(2);
    expect(metrics.liveCanvases).toBe(1);
    expect(metrics.poolActive).toBe(true);
    expect(metrics.cachedSnapshots).toBe(5);
    expect(metrics.cachedSnapshotBytes).toBe(42_000);
    expect(metrics.isPaused).toBe(true);
    expect((window as unknown as Record<string, unknown>).__KITE_BOT3D_METRICS__).toMatchObject({
      activeWebGLContexts: 2,
      cachedSnapshots: 5,
    });

    recordStudio3DContextDisposed('live');
    recordStudio3DContextDisposed('pool');
    metrics = getStudio3DMetrics();
    expect(metrics.activeWebGLContexts).toBe(0);
    expect(metrics.liveCanvases).toBe(0);
    expect(metrics.poolActive).toBe(false);

    // LRU cap enforcement
    for (let i = 0; i < STUDIO3D_SNAPSHOT_MAX_ENTRIES + 12; i += 1) {
      setStudio3DSnapshotEntryForTests(`key-${i}`, `data:image/png;base64,${'A'.repeat(64)}`);
    }
    expect(getStudio3DSnapshotCacheSize()).toBe(STUDIO3D_SNAPSHOT_MAX_ENTRIES);
  });

  it('enforces a 60 FPS power ceiling on high-refresh monitors while reporting GPU stalls truthfully and keeping getStudio3DMetrics referentially stable', () => {
    expect(STUDIO3D_TARGET_FPS).toBe(60);

    // High-refresh monitor (144Hz -> 6.9ms RAF ticks) must still cap telemetry ceiling cleanly at 60 FPS
    for (let i = 0; i < 6; i += 1) {
      recordStudio3DFrameTiming(0.8, 6.9);
    }
    expect(getStudio3DMetrics().avgFps).toBe(60);

    // One-off shader-compile spike (180ms) among smooth 16.7ms frames must not drag steady-state FPS down
    resetStudio3DMetricsForTests();
    recordStudio3DFrameTiming(1.0, 180);
    for (let i = 0; i < 7; i += 1) {
      recordStudio3DFrameTiming(0.6, 16.7);
    }
    expect(getStudio3DMetrics().avgFps).toBe(60);

    // Simulate fast 1.1ms CPU submit while GPU takes 100ms per presented RAF frame (~10 fps)
    resetStudio3DMetricsForTests();
    for (let i = 0; i < 6; i += 1) {
      (recordStudio3DFrameTiming as (frameMs: number, rafDeltaMs?: number) => void)(1.1, 100);
    }
    const stalled = getStudio3DMetrics();
    expect(stalled.lastFrameMs).toBeLessThan(2);
    expect(stalled.avgFps).toBeGreaterThanOrEqual(8);
    expect(stalled.avgFps).toBeLessThanOrEqual(12);

    // Referential stability check for React useSyncExternalStore even when heap fluctuates
    const perf = globalThis.performance as Performance & { memory?: { usedJSHeapSize?: number } };
    const origDesc = Object.getOwnPropertyDescriptor(perf, 'memory');
    try {
      let fakeHeap = 100 * 1024 * 1024;
      Object.defineProperty(perf, 'memory', {
        configurable: true,
        get: () => ({ usedJSHeapSize: fakeHeap }),
      });
      const snapA = getStudio3DMetrics();
      fakeHeap = 108 * 1024 * 1024;
      const snapB = getStudio3DMetrics();
      expect(Object.is(snapA, snapB)).toBe(true);
    } finally {
      if (origDesc) {
        Object.defineProperty(perf, 'memory', origDesc);
      } else {
        delete (perf as { memory?: unknown }).memory;
      }
    }
  });

  it('keeps Plush fur shells within lightweight GPU budget, uses sparse asymmetric Jelly bubbles inside CLOVER-POD, and supports cancellable right-sized material thumbnails', async () => {
    expect(PLUSH_FUR_SHELL_COUNT).toBeLessThanOrEqual(14);
    expect(JELLY_BUBBLE_SPECS.length).toBeGreaterThanOrEqual(10);
    expect(JELLY_BUBBLE_SPECS.length).toBeLessThanOrEqual(16);
    expect(resolveSnapshotBucket(MATERIAL_PREVIEW_THUMB_SIZE)).toBe(96);

    // Pre-aborted snapshot requests exit cleanly with null without queuing WebGL work
    const aborted = new AbortController();
    aborted.abort();
    const skipped = await requestStudio3DSnapshot(deriveStudioBot3DConfig('agent-abort'), 64, 'neutral', {
      signal: aborted.signal,
    });
    expect(skipped).toBeNull();

    // Ensure bubbles are NOT symmetrically duplicated across all 4 corners
    const largeBubbles = JELLY_BUBBLE_SPECS.filter((b) => b.radius >= 0.05);
    expect(largeBubbles.length).toBeLessThanOrEqual(3);

    const { rz, meridianP } = CLOVER_POD_PARAMS;
    for (const b of JELLY_BUBBLE_SPECS) {
      expect(b.radius).toBeGreaterThan(0.015);
      expect(b.radius).toBeLessThan(0.075);
      const rXY = evaluateCloverXYRadius(b.x, b.y);
      const radialNorm = Math.hypot(b.x, b.y) / rXY;
      const zNorm = Math.abs(b.z) / rz;
      const implicit = Math.pow(radialNorm, meridianP) + Math.pow(zNorm, meridianP);
      expect(implicit).toBeLessThan(0.88);
    }
  });

  it('caches immutable procedural texture CPU buffers globally and builds each slot lazily per renderer', () => {
    resetProceduralTextureCacheForTests();

    const disposedTextures: unknown[] = [];
    class FakeDataTexture {
      data: Uint8Array;
      width: number;
      height: number;
      wrapS = 0;
      wrapT = 0;
      magFilter = 0;
      minFilter = 0;
      generateMipmaps = true;
      needsUpdate = false;
      repeat = { set: () => {} };
      constructor(data: Uint8Array, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
      dispose() {
        disposedTextures.push(this);
      }
    }

    const fakeThree = {
      DataTexture: FakeDataTexture,
      RGBAFormat: 1,
      RepeatWrapping: 2,
      LinearFilter: 3,
    } as never;

    const rendererA = {} as never;
    const rendererB = {} as never;

    const packA = getOrCreateProceduralTextures(fakeThree, rendererA);
    // Merely creating the pack should not eagerly build any CPU texture buffers
    expect(getProceduralTextureCpuBuildCountForTests('microGrain')).toBe(0);
    expect(getProceduralTextureCpuBuildCountForTests('furStrand')).toBe(0);

    // Accessing microGrainBump builds only microGrain, leaving heavy Voronoi fur untouched
    const grainA = packA.microGrainBump as unknown as FakeDataTexture;
    expect(grainA.width).toBe(128);
    expect(getProceduralTextureCpuBuildCountForTests('microGrain')).toBe(1);
    expect(getProceduralTextureCpuBuildCountForTests('furStrand')).toBe(0);
    expect(getProceduralTextureCpuBuildCountForTests('knit')).toBe(0);

    // Second renderer reuses the cached immutable CPU buffer with zero recomputation
    const packB = getOrCreateProceduralTextures(fakeThree, rendererB);
    const grainB = packB.microGrainBump as unknown as FakeDataTexture;
    expect(grainB).not.toBe(grainA);
    expect(grainB.data).toBe(grainA.data);
    expect(getProceduralTextureCpuBuildCountForTests('microGrain')).toBe(1);

    // Disposing rendererA disposes only the textures actually materialized on rendererA
    disposeCachedProceduralTextures(rendererA);
    expect(disposedTextures).toEqual([grainA]);
    disposeCachedProceduralTextures(rendererB);
    expect(disposedTextures).toEqual([grainA, grainB]);

    // Tuned warm snapshot pool capacity & idle retention
    expect(STUDIO3D_SNAPSHOT_MAX_ENTRIES).toBeGreaterThanOrEqual(160);
    expect(STUDIO3D_POOL_IDLE_DISPOSE_MS).toBeGreaterThanOrEqual(45_000);
  });

  it('enforces priority-based live WebGL slot budget (<= 1 live slot so live + pool <= 2) with seamless preemption and recovery', () => {
    resetLiveStudio3DBudgetForTests();
    expect(MAX_CONCURRENT_LIVE_STUDIO3D).toBe(1);

    const grants: Record<string, boolean> = { hero: false, dialog: false, studio: false, hidden: false };
    const heroLease = registerLiveStudio3DLease('hero', (g) => {
      grants.hero = g;
    });
    const hiddenLease = registerLiveStudio3DLease('studio', (g) => {
      grants.hidden = g;
    });

    // Hidden studio canvas must NEVER acquire a WebGL slot
    heroLease.setVisible(true);
    expect(grants.hero).toBe(true);
    expect(grants.hidden).toBe(false);

    // Visible higher-priority Appearance dialog preempts background New Thread hero cleanly
    const dialogLease = registerLiveStudio3DLease('dialog', (g) => {
      grants.dialog = g;
    });
    dialogLease.setVisible(true);
    expect(grants.dialog).toBe(true);
    expect(grants.hero).toBe(false);
    expect(getStudio3DMetrics().preemptedCanvases).toBe(1);

    // Visible Bot Studio preempts dialog
    const studioLease = registerLiveStudio3DLease('studio', (g) => {
      grants.studio = g;
    });
    studioLease.setVisible(true);
    expect(grants.studio).toBe(true);
    expect(grants.dialog).toBe(false);
    expect(grants.hero).toBe(false);
    expect(getStudio3DMetrics().preemptedCanvases).toBe(2);

    // Disposing Studio + Dialog restores New Thread hero smoothly
    studioLease.dispose();
    expect(grants.dialog).toBe(true);
    dialogLease.dispose();
    expect(grants.hero).toBe(true);
    expect(getStudio3DMetrics().preemptedCanvases).toBe(0);

    heroLease.dispose();
    hiddenLease.dispose();
  });

  it('keeps snapshot buckets strictly monotonic, persists 3D quality & Perf HUD prefs, and tracks GPU drawCalls/triangles + action/camera enums', () => {
    resetStudio3DPrefsForTests();
    const bSmall = resolveSnapshotBucket(34);
    const bMed = resolveSnapshotBucket(64);
    const bStage = resolveSnapshotBucket(92);
    const bHero = resolveSnapshotBucket(132);
    expect(bSmall).toBeLessThanOrEqual(bMed);
    expect(bMed).toBeLessThanOrEqual(bStage);
    expect(bStage).toBeLessThanOrEqual(bHero);

    expect(STUDIO3D_ACTIONS).toEqual(
      expect.arrayContaining(['hop', 'wave', 'spin', 'celebrate', 'pulse', 'nudge'])
    );
    expect(STUDIO3D_CAMERA_PRESETS).toEqual(
      expect.arrayContaining(['front', 'threeQuarter', 'profile'])
    );

    expect(getStudio3DPrefs()).toEqual({ qualityMode: 'auto', perfHudVisible: false });
    expect(getStudio3DQualityProfile('auto').targetFps).toBe(60);
    expect(getStudio3DQualityProfile('balanced').targetFps).toBe(45);
    expect(getStudio3DQualityProfile('eco').targetFps).toBe(30);
    expect(getStudio3DQualityProfile('eco').allowLiveHero).toBe(false);

    setStudio3DQualityMode('balanced');
    toggleStudio3DPerfHud();
    expect(getStudio3DPrefs()).toEqual({ qualityMode: 'balanced', perfHudVisible: true });
    setStudio3DPerfHudVisible(false);
    expect(getStudio3DPrefs().perfHudVisible).toBe(false);

    // Cache-hit reads must never synchronously trigger React subscribers (prevents setState-in-render loops)
    let subscriberCalls = 0;
    const unsub = subscribeStudio3DMetrics(() => {
      subscriberCalls += 1;
    });
    recordStudio3DSnapshotCacheState(
      getStudio3DMetrics().cachedSnapshots,
      getStudio3DMetrics().cachedSnapshotBytes,
      true
    );
    expect(subscriberCalls).toBe(0);
    unsub();

    recordStudio3DFrameTiming(0.9, 16.6, { drawCalls: 14, triangles: 6420 });
    const metrics = getStudio3DMetrics();
    expect(metrics.drawCalls).toBe(14);
    expect(metrics.triangles).toBe(6420);
  });

  it('hydrates persisted snapshot cache safely in headless/JSDOM, prewarms cleanly, and round-trips Pixel & 2D Shape JSON exports', async () => {
    await expect(ensureStudio3DSnapshotCacheHydrated()).resolves.toBeUndefined();
    expect(() => prewarmStudio3DEngine()).not.toThrow();

    const pixelJson = exportAvatarChoiceJson({
      form: 'squircle',
      swatch: 0,
      eyes: 'oval',
      kind: 'character',
      character: { packId: 'pack', archetype: 'sentinel' },
      characterStyle: {
        tintMode: 'neon',
        tintColor: '#38bdf8',
        flipX: true,
        scale: 1.1,
        powerAccent: '#f472b6',
      },
      aura: 'orbit',
      auraColor: '#38bdf8',
      personality: 'energetic',
    });
    const parsedPixel = parseAvatarChoiceJson(pixelJson, 'agent-px', 'character');
    expect(parsedPixel.ok).toBe(true);
    if (parsedPixel.ok) {
      expect(parsedPixel.choice.kind).toBe('character');
      expect(parsedPixel.choice.character).toEqual({ packId: 'pack', archetype: 'sentinel' });
      expect(parsedPixel.choice.characterStyle?.tintMode).toBe('neon');
      expect(parsedPixel.choice.characterStyle?.flipX).toBe(true);
      expect(parsedPixel.choice.aura).toBe('orbit');
    }

    const shapeJson = exportAvatarChoiceJson({
      form: 'clover',
      swatch: 2,
      customColor: '#a78bfa',
      finish: 'glass',
      eyes: 'wink',
      mouth: 'smile',
      cheeks: 'blush',
      eyeSize: 1.15,
      eyeSpacing: 1.05,
      accessory: 'halo',
      aura: 'scan',
      auraColor: '#22d3ee',
      personality: 'playful',
    });
    const parsedShape = parseAvatarChoiceJson(shapeJson, 'agent-2d', 'companion');
    expect(parsedShape.ok).toBe(true);
    if (parsedShape.ok) {
      expect(parsedShape.choice.kind).toBeUndefined();
      expect(parsedShape.choice.form).toBe('clover');
      expect(parsedShape.choice.customColor).toBe('#a78bfa');
      expect(parsedShape.choice.finish).toBe('glass');
      expect(parsedShape.choice.mouth).toBe('smile');
      expect(parsedShape.choice.accessory).toBe('halo');
      expect(parsedShape.choice.aura).toBe('scan');
    }
  });
});
