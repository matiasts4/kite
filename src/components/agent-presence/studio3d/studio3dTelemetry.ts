import type { Studio3DQualityMode } from './studio3dPrefs';

export interface Studio3DMetricsSnapshot {
  activeWebGLContexts: number;
  liveCanvases: number;
  preemptedCanvases: number;
  poolActive: boolean;
  peakWebGLContexts: number;
  totalCreatedContexts: number;
  totalDisposedContexts: number;
  cachedSnapshots: number;
  cachedSnapshotBytes: number;
  snapshotHits: number;
  snapshotMisses: number;
  lastFrameMs: number;
  avgRafMs: number;
  avgFps: number;
  drawCalls: number;
  triangles: number;
  pausedCanvases: number;
  isPaused: boolean;
  jsHeapMb: number | null;
  webglAvailable: boolean | null;
  qualityMode: Studio3DQualityMode;
}

type MetricsListener = () => void;

const listeners = new Set<MetricsListener>();

let state: Omit<Studio3DMetricsSnapshot, 'jsHeapMb'> = {
  activeWebGLContexts: 0,
  liveCanvases: 0,
  preemptedCanvases: 0,
  poolActive: false,
  peakWebGLContexts: 0,
  totalCreatedContexts: 0,
  totalDisposedContexts: 0,
  cachedSnapshots: 0,
  cachedSnapshotBytes: 0,
  snapshotHits: 0,
  snapshotMisses: 0,
  lastFrameMs: 0,
  avgRafMs: 0,
  avgFps: 0,
  drawCalls: 0,
  triangles: 0,
  pausedCanvases: 0,
  isPaused: false,
  webglAvailable: null,
  qualityMode: 'auto',
};

let cachedSnapshot: Studio3DMetricsSnapshot = buildSnapshot();
let frameSamples: number[] = [];
let rafDeltaSamples: number[] = [];
let frameTickCounter = 0;

function readJsHeapMb(): number | null {
  try {
    const perf = globalThis.performance as
      | (Performance & { memory?: { usedJSHeapSize?: number } })
      | undefined;
    const bytes = perf?.memory?.usedJSHeapSize;
    if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) {
      return Math.round((bytes / (1024 * 1024)) * 10) / 10;
    }
  } catch {
    // Performance memory API is optional across runtimes
  }
  return null;
}

function buildSnapshot(): Studio3DMetricsSnapshot {
  return {
    ...state,
    jsHeapMb: readJsHeapMb(),
  };
}

function publish(): void {
  cachedSnapshot = buildSnapshot();
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__KITE_BOT3D_METRICS__ = cachedSnapshot;
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Never let a telemetry subscriber break rendering
    }
  }
}

export function getStudio3DMetrics(): Studio3DMetricsSnapshot {
  // Strictly referentially stable between publish() calls so React useSyncExternalStore never warns
  return cachedSnapshot;
}

export function subscribeStudio3DMetrics(listener: MetricsListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setStudio3DWebGLAvailable(available: boolean): void {
  if (state.webglAvailable === available) return;
  state = { ...state, webglAvailable: available };
  publish();
}

export function recordStudio3DContextCreated(kind: 'live' | 'pool'): void {
  const activeWebGLContexts = state.activeWebGLContexts + 1;
  state = {
    ...state,
    activeWebGLContexts,
    liveCanvases: kind === 'live' ? state.liveCanvases + 1 : state.liveCanvases,
    poolActive: kind === 'pool' ? true : state.poolActive,
    peakWebGLContexts: Math.max(state.peakWebGLContexts, activeWebGLContexts),
    totalCreatedContexts: state.totalCreatedContexts + 1,
  };
  publish();
}

export function recordStudio3DContextDisposed(kind: 'live' | 'pool'): void {
  const activeWebGLContexts = Math.max(0, state.activeWebGLContexts - 1);
  const liveCanvases =
    kind === 'live' ? Math.max(0, state.liveCanvases - 1) : state.liveCanvases;
  const pausedCanvases = Math.min(state.pausedCanvases, liveCanvases);
  state = {
    ...state,
    activeWebGLContexts,
    liveCanvases,
    poolActive: kind === 'pool' ? false : state.poolActive,
    totalDisposedContexts: state.totalDisposedContexts + 1,
    pausedCanvases,
    isPaused: liveCanvases > 0 ? pausedCanvases >= liveCanvases : false,
  };
  publish();
}

export function resetStudio3DFrameCadence(): void {
  rafDeltaSamples = [];
  frameSamples = [];
  frameTickCounter = 0;
}

export function recordStudio3DPreemptedCount(preemptedCanvases: number): void {
  const safe = Math.max(0, Math.round(preemptedCanvases));
  if (state.preemptedCanvases === safe) return;
  state = { ...state, preemptedCanvases: safe };
  publish();
}

export function recordStudio3DQualityMode(qualityMode: Studio3DQualityMode): void {
  if (state.qualityMode === qualityMode) return;
  state = { ...state, qualityMode };
  publish();
}

export interface Studio3DRenderFrameStats {
  drawCalls?: number;
  triangles?: number;
  targetFps?: number;
}

export function recordStudio3DFrameTiming(
  frameMs: number,
  rafDeltaMs?: number,
  renderStats?: Studio3DRenderFrameStats
): void {
  if (!Number.isFinite(frameMs) || frameMs < 0) return;
  frameSamples.push(frameMs);
  if (frameSamples.length > 12) {
    frameSamples = frameSamples.slice(-12);
  }
  if (
    typeof rafDeltaMs === 'number' &&
    Number.isFinite(rafDeltaMs) &&
    rafDeltaMs >= 4 &&
    rafDeltaMs <= 500
  ) {
    rafDeltaSamples.push(rafDeltaMs);
    if (rafDeltaSamples.length > 12) {
      rafDeltaSamples = rafDeltaSamples.slice(-12);
    }
  }

  frameTickCounter += 1;
  const ceilingFps =
    typeof renderStats?.targetFps === 'number' && renderStats.targetFps > 0
      ? Math.min(60, Math.round(renderStats.targetFps))
      : 60;
  const minBudgetMs = 1000 / Math.max(15, ceilingFps);
  const avgCpuMs =
    frameSamples.reduce((acc, sample) => acc + sample, 0) / frameSamples.length;
  const hasRealRaf = rafDeltaSamples.length > 0;
  // Rolling median over recent RAF frames resists one-off shader-compile or capture spikes
  // while still truthfully reporting sustained GPU stalls (e.g., 10 FPS plush / 30 FPS slow GPU).
  let avgRafMs = Math.max(minBudgetMs, avgCpuMs);
  if (hasRealRaf) {
    const sorted = [...rafDeltaSamples].sort((a, b) => a - b);
    avgRafMs = sorted[Math.floor(sorted.length / 2)];
  }

  const avgFps = hasRealRaf
    ? Math.min(ceilingFps, Math.max(1, Math.round(1000 / Math.max(minBudgetMs, avgRafMs))))
    : avgCpuMs > 0.1
      ? Math.min(ceilingFps, Math.round(1000 / Math.max(minBudgetMs, avgCpuMs)))
      : ceilingFps;
  const roundedMs = Math.round(frameMs * 100) / 100;
  const roundedRafMs = Math.round(avgRafMs * 10) / 10;
  const nextDrawCalls =
    typeof renderStats?.drawCalls === 'number' && Number.isFinite(renderStats.drawCalls)
      ? Math.max(0, Math.round(renderStats.drawCalls))
      : state.drawCalls;
  const nextTriangles =
    typeof renderStats?.triangles === 'number' && Number.isFinite(renderStats.triangles)
      ? Math.max(0, Math.round(renderStats.triangles))
      : state.triangles;

  const statsChanged =
    nextDrawCalls !== state.drawCalls || nextTriangles !== state.triangles;

  // Publish immediately when FPS or draw complexity shifts meaningfully, otherwise cadence-throttle to avoid React churn
  if (
    !statsChanged &&
    Math.abs(avgFps - state.avgFps) < 2 &&
    Math.abs(roundedMs - state.lastFrameMs) < 0.25 &&
    frameTickCounter % 15 !== 0
  ) {
    return;
  }
  state = {
    ...state,
    lastFrameMs: roundedMs,
    avgRafMs: roundedRafMs,
    avgFps,
    drawCalls: nextDrawCalls,
    triangles: nextTriangles,
  };
  publish();
}

export function recordStudio3DPauseChange(paused: boolean): void {
  const nextPausedCount = paused
    ? Math.min(Math.max(1, state.liveCanvases), state.pausedCanvases + 1)
    : Math.max(0, state.pausedCanvases - 1);
  const isPaused = state.liveCanvases > 0 ? nextPausedCount >= state.liveCanvases : paused;
  if (nextPausedCount === state.pausedCanvases && isPaused === state.isPaused) {
    return;
  }
  state = {
    ...state,
    pausedCanvases: nextPausedCount,
    isPaused,
  };
  publish();
}

export function recordStudio3DSnapshotCacheState(
  cachedSnapshots: number,
  cachedSnapshotBytes: number,
  hit?: boolean
): void {
  const sizeChanged =
    cachedSnapshots !== state.cachedSnapshots ||
    cachedSnapshotBytes !== state.cachedSnapshotBytes;
  state = {
    ...state,
    cachedSnapshots,
    cachedSnapshotBytes,
    snapshotHits: hit === true ? state.snapshotHits + 1 : state.snapshotHits,
    snapshotMisses: hit === false ? state.snapshotMisses + 1 : state.snapshotMisses,
  };
  // Cache-hit reads may occur inside React render/state initializers (e.g. getCachedStudio3DSnapshot);
  // never synchronously notify useSyncExternalStore subscribers unless cache size actually mutated.
  if (!sizeChanged && hit === true) {
    cachedSnapshot = buildSnapshot();
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__KITE_BOT3D_METRICS__ = cachedSnapshot;
    }
    return;
  }
  publish();
}

export function resetStudio3DMetricsForTests(): void {
  frameSamples = [];
  rafDeltaSamples = [];
  frameTickCounter = 0;
  state = {
    activeWebGLContexts: 0,
    liveCanvases: 0,
    preemptedCanvases: 0,
    poolActive: false,
    peakWebGLContexts: 0,
    totalCreatedContexts: 0,
    totalDisposedContexts: 0,
    cachedSnapshots: 0,
    cachedSnapshotBytes: 0,
    snapshotHits: 0,
    snapshotMisses: 0,
    lastFrameMs: 0,
    avgRafMs: 0,
    avgFps: 0,
    drawCalls: 0,
    triangles: 0,
    pausedCanvases: 0,
    isPaused: false,
    webglAvailable: null,
    qualityMode: 'auto',
  };
  publish();
}

export function hasActiveLiveStudio3DCanvas(): boolean {
  return state.liveCanvases > state.pausedCanvases;
}

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__KITE_BOT3D_METRICS__ = cachedSnapshot;
}
