import type * as THREE_NS from 'three';
import { buildFaceAndAccessories } from './studioFaceAndAccessories';
import { disposeCachedStudioEnvMap, getOrCreateStudioEnvMap } from './studioMaterials';
import { isStudio3DEnabled, subscribeStudio3DPrefs } from './studio3dPrefs';
import { isWebGLSupported } from './studio3dRenderer';
import {
  assembleBotRig,
  configureStudioRenderer,
  createStudioCamera,
  createStudioLighting,
  loadThreeModule,
  type ThreeModule,
} from './studio3dSceneBuilder';
import {
  buildPedestalSnapshotCacheKey,
  buildStudio3DPedestalRig,
  createPedestalCamera,
  resolvePedestalHeightForWidth,
  resolvePedestalWidthBucket,
  STUDIO3D_PEDESTAL_ASPECT,
  type Studio3DPedestalSpec,
} from './studio3dPedestalBuilder';
import {
  clearPersistedStudio3DSnapshots,
  loadPersistedStudio3DSnapshots,
  persistStudio3DSnapshot,
} from './studio3dSnapshotCache';
import {
  hasActiveLiveStudio3DCanvas,
  recordStudio3DContextCreated,
  recordStudio3DContextDisposed,
  recordStudio3DSnapshotCacheState,
} from './studio3dTelemetry';
import {
  STUDIO3D_MATERIALS,
  serializeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotEmotion,
  type StudioBotMaterial,
} from './types';

export const STUDIO3D_SNAPSHOT_MAX_ENTRIES = 160;
export const STUDIO3D_POOL_IDLE_DISPOSE_MS = 45_000;

interface CacheEntry {
  dataUrl: string;
  bytes: number;
}

const snapshotCache = new Map<string, CacheEntry>();
let totalCacheBytes = 0;
let hydrationPromise: Promise<void> | null = null;
let prewarmScheduled = false;

function touchAndSetCache(key: string, dataUrl: string, persist = true): void {
  const existing = snapshotCache.get(key);
  if (existing) {
    totalCacheBytes -= existing.bytes;
    snapshotCache.delete(key);
  }
  const bytes = dataUrl.length * 2;
  snapshotCache.set(key, { dataUrl, bytes });
  totalCacheBytes += bytes;

  while (snapshotCache.size > STUDIO3D_SNAPSHOT_MAX_ENTRIES) {
    const oldestKey = snapshotCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = snapshotCache.get(oldestKey);
    if (evicted) totalCacheBytes = Math.max(0, totalCacheBytes - evicted.bytes);
    snapshotCache.delete(oldestKey);
  }
  recordStudio3DSnapshotCacheState(snapshotCache.size, totalCacheBytes, false);
  if (persist) {
    persistStudio3DSnapshot(key, dataUrl);
  }
}

export function ensureStudio3DSnapshotCacheHydrated(): Promise<void> {
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = loadPersistedStudio3DSnapshots()
    .then((entries) => {
      for (const { key, dataUrl } of entries) {
        if (!snapshotCache.has(key)) {
          touchAndSetCache(key, dataUrl, false);
        }
      }
    })
    .catch(() => {
      // Never block rendering if persisted storage is unavailable
    });
  return hydrationPromise;
}

/**
 * Gently prewarms Three.js module parsing and persisted snapshot hydration during idle time
 * so opening Bot Studio or Appearance renders 3D previews immediately with zero cold stall.
 */
export function prewarmStudio3DEngine(): void {
  if (prewarmScheduled || !isStudio3DEnabled() || !isWebGLSupported()) return;
  prewarmScheduled = true;
  const run = () => {
    void ensureStudio3DSnapshotCacheHydrated();
    void loadThreeModule();
  };
  const win =
    typeof window !== 'undefined'
      ? (window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        })
      : null;
  if (win && typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(run, { timeout: 240 });
  } else if (win) {
    win.setTimeout(run, 30);
  } else {
    run();
  }
}

export function getCachedStudio3DSnapshot(key: string): string | null {
  const entry = snapshotCache.get(key);
  if (!entry) return null;
  // Promote to MRU
  snapshotCache.delete(key);
  snapshotCache.set(key, entry);
  recordStudio3DSnapshotCacheState(snapshotCache.size, totalCacheBytes, true);
  return entry.dataUrl;
}

export function buildSnapshotCacheKey(
  config: StudioBot3DConfig,
  sizeBucket: number,
  emotion: StudioBotEmotion = 'neutral'
): string {
  return `${serializeStudioBot3DConfig(config)}@${sizeBucket}:${emotion}`;
}

export function resolveSnapshotBucket(size: number): number {
  if (size <= 64) return 96;
  if (size <= 96) return 144;
  return 192;
}

function resolveSupersampleFactor(sizeBucket: number): number {
  return sizeBucket <= 96 ? 1.25 : 2;
}

let poolRenderer: THREE_NS.WebGLRenderer | null = null;
let poolScene: THREE_NS.Scene | null = null;
let poolCamera: THREE_NS.PerspectiveCamera | null = null;
let poolPedestalCamera: THREE_NS.PerspectiveCamera | null = null;
let poolCanvas: HTMLCanvasElement | null = null;
let downsampleCanvas: HTMLCanvasElement | null = null;
let poolIdleTimer: number | null = null;
let renderQueue: Promise<void> = Promise.resolve();
const inFlightRequests = new Map<string, Promise<string | null>>();
let preferredSnapshotMime: 'image/webp' | 'image/png' | null = null;

function encodeSnapshotCanvas(canvas: HTMLCanvasElement): string {
  if (preferredSnapshotMime === null) {
    try {
      const probe = canvas.toDataURL('image/webp', 0.9);
      if (probe.startsWith('data:image/webp')) {
        preferredSnapshotMime = 'image/webp';
        return probe;
      }
    } catch {
      // Fall back to PNG below
    }
    preferredSnapshotMime = 'image/png';
  }
  return preferredSnapshotMime === 'image/webp'
    ? canvas.toDataURL('image/webp', 0.9)
    : canvas.toDataURL('image/png');
}

function yieldSnapshotFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (
      typeof window !== 'undefined' &&
      typeof document !== 'undefined' &&
      !document.hidden &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      if (hasActiveLiveStudio3DCanvas()) {
        // Yield exactly one animation frame so live 60fps canvas never drops a beat (no 20ms artificial stall)
        window.requestAnimationFrame(() => resolve());
      } else {
        window.setTimeout(resolve, 0);
      }
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function schedulePoolIdleDispose(): void {
  if (typeof window === 'undefined') return;
  if (poolIdleTimer !== null) {
    window.clearTimeout(poolIdleTimer);
  }
  poolIdleTimer = window.setTimeout(() => {
    poolIdleTimer = null;
    disposeSnapshotPool();
  }, STUDIO3D_POOL_IDLE_DISPOSE_MS);
}

export function disposeSnapshotPool(): void {
  if (poolIdleTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(poolIdleTimer);
    poolIdleTimer = null;
  }
  if (poolRenderer) {
    disposeCachedStudioEnvMap(poolRenderer);
    poolRenderer.dispose();
    try {
      poolRenderer.forceContextLoss();
    } catch {
      // Safe ignore when context already released
    }
    poolRenderer = null;
    recordStudio3DContextDisposed('pool');
  }
  poolScene = null;
  poolCamera = null;
  poolPedestalCamera = null;
  poolCanvas = null;
  downsampleCanvas = null;
}

let poolPrefsUnsubscribed = false;
if (typeof window !== 'undefined' && !poolPrefsUnsubscribed) {
  poolPrefsUnsubscribed = true;
  subscribeStudio3DPrefs(() => {
    if (!isStudio3DEnabled()) {
      disposeSnapshotPool();
    }
  });
}

function ensurePool(THREE: ThreeModule): {
  renderer: THREE_NS.WebGLRenderer;
  scene: THREE_NS.Scene;
  camera: THREE_NS.PerspectiveCamera;
  canvas: HTMLCanvasElement;
} | null {
  if (poolRenderer && poolScene && poolCamera && poolCanvas) {
    return {
      renderer: poolRenderer,
      scene: poolScene,
      camera: poolCamera,
      canvas: poolCanvas,
    };
  }
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = 168;
  canvas.height = 168;

  let renderer: THREE_NS.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'low-power',
    });
  } catch {
    return null;
  }

  configureStudioRenderer(THREE, renderer);
  recordStudio3DContextCreated('pool');

  const scene = new THREE.Scene();
  createStudioLighting(THREE, scene);
  const camera = createStudioCamera(THREE, 1);

  poolRenderer = renderer;
  poolScene = scene;
  poolCamera = camera;
  poolPedestalCamera = createPedestalCamera(THREE, STUDIO3D_PEDESTAL_ASPECT);
  poolCanvas = canvas;
  return { renderer, scene, camera, canvas };
}

function renderOnePedestalInternal(
  THREE: ThreeModule,
  spec: Studio3DPedestalSpec,
  widthBucket: number,
): string | null {
  const pool = ensurePool(THREE);
  if (!pool) return null;

  const { renderer, scene, canvas } = pool;
  const pedestalCamera = poolPedestalCamera ?? createPedestalCamera(THREE, STUDIO3D_PEDESTAL_ASPECT);
  poolPedestalCamera = pedestalCamera;

  const heightBucket = resolvePedestalHeightForWidth(widthBucket);
  const supersample = 1.5;
  const renderW = Math.round(widthBucket * supersample);
  const renderH = Math.round(heightBucket * supersample);

  const prevShadows = renderer.shadowMap.enabled;
  renderer.shadowMap.enabled = false;
  renderer.setPixelRatio(1);
  renderer.setSize(renderW, renderH, false);
  pedestalCamera.aspect = renderW / renderH;
  pedestalCamera.updateProjectionMatrix();

  const rig = buildStudio3DPedestalRig(THREE, renderer, spec);
  scene.add(rig.root);

  renderer.clear();
  renderer.render(scene, pedestalCamera);

  let dataUrl: string | null = null;
  try {
    if (!downsampleCanvas && typeof document !== 'undefined') {
      downsampleCanvas = document.createElement('canvas');
    }
    const dst = downsampleCanvas;
    const ctx2d = dst ? dst.getContext('2d') : null;
    if (dst && ctx2d) {
      dst.width = widthBucket;
      dst.height = heightBucket;
      ctx2d.clearRect(0, 0, widthBucket, heightBucket);
      ctx2d.imageSmoothingEnabled = true;
      ctx2d.imageSmoothingQuality = 'high';
      ctx2d.drawImage(canvas, 0, 0, renderW, renderH, 0, 0, widthBucket, heightBucket);
      dataUrl = encodeSnapshotCanvas(dst);
    } else {
      dataUrl = encodeSnapshotCanvas(canvas);
    }
  } catch {
    dataUrl = null;
  } finally {
    scene.remove(rig.root);
    rig.dispose();
    renderer.shadowMap.enabled = prevShadows;
  }

  schedulePoolIdleDispose();
  return dataUrl;
}

export function getCachedStudio3DPedestalSnapshot(
  spec: Studio3DPedestalSpec,
  width: number,
): string | null {
  const bucket = resolvePedestalWidthBucket(width);
  return getCachedStudio3DSnapshot(buildPedestalSnapshotCacheKey(spec, bucket));
}

export function requestStudio3DPedestalSnapshot(
  spec: Studio3DPedestalSpec,
  width: number,
  options?: SnapshotRequestOptions,
): Promise<string | null> {
  if (options?.signal?.aborted) {
    return Promise.resolve(null);
  }
  const bucket = resolvePedestalWidthBucket(width);
  const key = buildPedestalSnapshotCacheKey(spec, bucket);
  const cached = getCachedStudio3DSnapshot(key);
  if (cached) {
    return Promise.resolve(cached);
  }
  if (!isWebGLSupported()) {
    return Promise.resolve(null);
  }

  let sharedPromise = inFlightRequests.get(key);
  if (!sharedPromise) {
    const waiters = new Set<AbortSignal>();
    if (options?.signal) waiters.add(options.signal);

    sharedPromise = new Promise<string | null>((resolve) => {
      renderQueue = renderQueue
        .then(async () => {
          const allAborted =
            waiters.size > 0 && Array.from(waiters).every((sig) => sig.aborted);
          if (allAborted) {
            resolve(null);
            return;
          }
          await ensureStudio3DSnapshotCacheHydrated();
          const hitAgain = getCachedStudio3DSnapshot(key);
          if (hitAgain) {
            resolve(hitAgain);
            return;
          }
          const THREE = await loadThreeModule();
          const allAbortedAfterLoad =
            waiters.size > 0 && Array.from(waiters).every((sig) => sig.aborted);
          if (allAbortedAfterLoad) {
            resolve(null);
            return;
          }
          const url = renderOnePedestalInternal(THREE, spec, bucket);
          if (url) {
            touchAndSetCache(key, url);
          }
          resolve(url);
          await yieldSnapshotFrame();
        })
        .catch(() => {
          resolve(null);
        })
        .finally(() => {
          inFlightRequests.delete(key);
        });
    });

    (sharedPromise as Promise<string | null> & { _waiters?: Set<AbortSignal> })._waiters = waiters;
    inFlightRequests.set(key, sharedPromise);
  } else if (options?.signal) {
    const waiters = (sharedPromise as Promise<string | null> & { _waiters?: Set<AbortSignal> })
      ._waiters;
    waiters?.add(options.signal);
  }

  const signal = options?.signal;
  if (!signal) {
    return sharedPromise;
  }
  return new Promise<string | null>((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    void sharedPromise!.then((url) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? null : url);
    });
  });
}

function renderOneInternal(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  sizeBucket: number,
  emotion: StudioBotEmotion,
  sharedFaceAndAccessories?: ReturnType<typeof buildFaceAndAccessories>
): string | null {
  const pool = ensurePool(THREE);
  if (!pool) return null;

  const { renderer, scene, camera, canvas } = pool;
  const isTinyThumb = sizeBucket <= 96;
  const prevShadows = renderer.shadowMap.enabled;
  renderer.shadowMap.enabled = !isTinyThumb;

  const renderPx = Math.round(sizeBucket * resolveSupersampleFactor(sizeBucket));
  renderer.setPixelRatio(1);
  renderer.setSize(renderPx, renderPx, false);
  camera.aspect = 1;
  camera.updateProjectionMatrix();

  const rig = assembleBotRig(THREE, renderer, config, emotion, {
    thumbnailMode: isTinyThumb,
    sharedFaceAndAccessories,
  });
  rig.bodyGroup.rotation.set(0.05, 0.24, 0);
  scene.add(rig.root);

  renderer.clear();
  renderer.render(scene, camera);

  let dataUrl: string | null = null;
  try {
    if (!downsampleCanvas && typeof document !== 'undefined') {
      downsampleCanvas = document.createElement('canvas');
    }
    const dst = downsampleCanvas;
    const ctx2d = dst ? dst.getContext('2d') : null;
    if (dst && ctx2d) {
      dst.width = sizeBucket;
      dst.height = sizeBucket;
      ctx2d.clearRect(0, 0, sizeBucket, sizeBucket);
      ctx2d.imageSmoothingEnabled = true;
      ctx2d.imageSmoothingQuality = 'high';
      ctx2d.drawImage(canvas, 0, 0, renderPx, renderPx, 0, 0, sizeBucket, sizeBucket);
      dataUrl = encodeSnapshotCanvas(dst);
    } else {
      dataUrl = encodeSnapshotCanvas(canvas);
    }
  } catch {
    dataUrl = null;
  } finally {
    scene.remove(rig.root);
    rig.dispose();
    renderer.shadowMap.enabled = prevShadows;
  }

  schedulePoolIdleDispose();
  return dataUrl;
}

export interface SnapshotRequestOptions {
  signal?: AbortSignal;
}

export function requestStudio3DSnapshot(
  config: StudioBot3DConfig,
  size: number,
  emotion: StudioBotEmotion = 'neutral',
  options?: SnapshotRequestOptions
): Promise<string | null> {
  if (!isStudio3DEnabled() || options?.signal?.aborted) {
    return Promise.resolve(null);
  }
  const bucket = resolveSnapshotBucket(size);
  const key = buildSnapshotCacheKey(config, bucket, emotion);
  const cached = getCachedStudio3DSnapshot(key);
  if (cached) {
    return Promise.resolve(cached);
  }
  if (!isWebGLSupported()) {
    return Promise.resolve(null);
  }

  let sharedPromise = inFlightRequests.get(key);
  if (!sharedPromise) {
    const waiters = new Set<AbortSignal>();
    if (options?.signal) waiters.add(options.signal);

    sharedPromise = new Promise<string | null>((resolve) => {
      renderQueue = renderQueue
        .then(async () => {
          const allAborted =
            waiters.size > 0 && Array.from(waiters).every((sig) => sig.aborted);
          if (allAborted) {
            resolve(null);
            return;
          }
          await ensureStudio3DSnapshotCacheHydrated();
          const hitAgain = getCachedStudio3DSnapshot(key);
          if (hitAgain) {
            resolve(hitAgain);
            return;
          }
          const THREE = await loadThreeModule();
          const allAbortedAfterLoad =
            waiters.size > 0 && Array.from(waiters).every((sig) => sig.aborted);
          if (allAbortedAfterLoad) {
            resolve(null);
            return;
          }
          const url = renderOneInternal(THREE, config, bucket, emotion);
          if (url) {
            touchAndSetCache(key, url);
          }
          resolve(url);
          await yieldSnapshotFrame();
        })
        .catch(() => {
          resolve(null);
        })
        .finally(() => {
          inFlightRequests.delete(key);
        });
    });

    (sharedPromise as Promise<string | null> & { _waiters?: Set<AbortSignal> })._waiters = waiters;
    inFlightRequests.set(key, sharedPromise);
  } else if (options?.signal) {
    const waiters = (sharedPromise as Promise<string | null> & { _waiters?: Set<AbortSignal> })
      ._waiters;
    waiters?.add(options.signal);
  }

  const signal = options?.signal;
  if (!signal) {
    return sharedPromise;
  }
  return new Promise<string | null>((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    void sharedPromise!.then((url) => {
      signal.removeEventListener('abort', onAbort);
      resolve(signal.aborted ? null : url);
    });
  });
}

export interface MaterialPreviewRenderOptions {
  signal?: AbortSignal;
  onProgress?: (material: StudioBotMaterial, url: string) => void;
}

export const MATERIAL_PREVIEW_THUMB_SIZE = 64;

/**
 * Renders all 8 material finish thumbnails in a single shared-rig offscreen batch (reusing
 * face/accessories geometry and disabling invisible 512px shadow maps on tiny thumbnails)
 * with at most one animation-frame yield in the middle so all 8 commit together cleanly.
 */
export async function renderMaterialPreviewSnapshots(
  baseConfig: StudioBot3DConfig,
  emotion: StudioBotEmotion = 'neutral',
  options?: MaterialPreviewRenderOptions
): Promise<Partial<Record<StudioBotMaterial, string>>> {
  const result: Partial<Record<StudioBotMaterial, string>> = {};
  if (!isWebGLSupported() || options?.signal?.aborted) return result;

  await ensureStudio3DSnapshotCacheHydrated();
  if (options?.signal?.aborted) return result;

  const bucket = resolveSnapshotBucket(MATERIAL_PREVIEW_THUMB_SIZE);
  const missing: StudioBotMaterial[] = [];

  for (const material of STUDIO3D_MATERIALS) {
    const variant: StudioBot3DConfig = { ...baseConfig, material };
    const cached = getCachedStudio3DSnapshot(buildSnapshotCacheKey(variant, bucket, emotion));
    if (cached) {
      result[material] = cached;
      options?.onProgress?.(material, cached);
    } else {
      missing.push(material);
    }
  }

  if (missing.length === 0) {
    return result;
  }

  return new Promise<Partial<Record<StudioBotMaterial, string>>>((resolve) => {
    renderQueue = renderQueue
      .then(async () => {
        if (options?.signal?.aborted) {
          resolve(result);
          return;
        }
        const THREE = await loadThreeModule();
        if (options?.signal?.aborted) {
          resolve(result);
          return;
        }
        const pool = ensurePool(THREE);
        if (!pool) {
          resolve(result);
          return;
        }

        const envMap = getOrCreateStudioEnvMap(THREE, pool.renderer);
        const sharedFaceAcc = buildFaceAndAccessories(
          THREE,
          pool.renderer,
          baseConfig,
          emotion,
          envMap
        );

        try {
          for (let i = 0; i < missing.length; i += 1) {
            if (options?.signal?.aborted) break;
            const material = missing[i];
            const variant: StudioBot3DConfig = { ...baseConfig, material };
            const key = buildSnapshotCacheKey(variant, bucket, emotion);
            let url = getCachedStudio3DSnapshot(key);
            if (!url) {
              url = renderOneInternal(THREE, variant, bucket, emotion, sharedFaceAcc);
              if (url) {
                touchAndSetCache(key, url);
              }
            }
            if (url) {
              result[material] = url;
              options?.onProgress?.(material, url);
            }
            // Yield once halfway through an 8-item cold batch so live 60fps canvas stays silk-smooth
            if (i === 3 && missing.length > 4) {
              await yieldSnapshotFrame();
            }
          }
        } finally {
          sharedFaceAcc.dispose();
        }
        resolve(result);
      })
      .catch(() => {
        resolve(result);
      });
  });
}

// Test utilities
export function clearStudio3DSnapshotCacheForTests(): void {
  snapshotCache.clear();
  inFlightRequests.clear();
  totalCacheBytes = 0;
  hydrationPromise = null;
  prewarmScheduled = false;
  clearPersistedStudio3DSnapshots();
  disposeSnapshotPool();
  recordStudio3DSnapshotCacheState(0, 0);
}

export function setStudio3DSnapshotEntryForTests(key: string, dataUrl: string): void {
  touchAndSetCache(key, dataUrl, false);
}

export function getStudio3DSnapshotCacheSize(): number {
  return snapshotCache.size;
}
