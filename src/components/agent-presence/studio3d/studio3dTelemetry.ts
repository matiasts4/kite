export interface Studio3DMetricsSnapshot {
  activeWebGLContexts: number;
  liveCanvases: number;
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
  pausedCanvases: number;
  isPaused: boolean;
  jsHeapMb: number | null;
  webglAvailable: boolean | null;
}

type MetricsListener = () => void;

const listeners = new Set<MetricsListener>();

let state: Omit<Studio3DMetricsSnapshot, 'jsHeapMb'> = {
  activeWebGLContexts: 0,
  liveCanvases: 0,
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
  pausedCanvases: 0,
  isPaused: false,
  webglAvailable: null,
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

export function recordStudio3DFrameTiming(frameMs: number, rafDeltaMs?: number): void {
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
  const avgCpuMs =
    frameSamples.reduce((acc, sample) => acc + sample, 0) / frameSamples.length;
  const hasRealRaf = rafDeltaSamples.length > 0;
  // Rolling median over recent RAF frames resists one-off shader-compile or capture spikes
  // while still truthfully reporting sustained GPU stalls (e.g., 10 FPS plush / 30 FPS slow GPU).
  let avgRafMs = Math.max(16.6, avgCpuMs);
  if (hasRealRaf) {
    const sorted = [...rafDeltaSamples].sort((a, b) => a - b);
    avgRafMs = sorted[Math.floor(sorted.length / 2)];
  }

  const avgFps = hasRealRaf
    ? Math.min(60, Math.max(1, Math.round(1000 / Math.max(16.6, avgRafMs))))
    : avgCpuMs > 0.1
      ? Math.min(60, Math.round(1000 / Math.max(16.6, avgCpuMs)))
      : 60;
  const roundedMs = Math.round(frameMs * 100) / 100;
  const roundedRafMs = Math.round(avgRafMs * 10) / 10;

  // Publish immediately when FPS shifts meaningfully, otherwise cadence-throttle to avoid React churn
  if (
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
  state = {
    ...state,
    cachedSnapshots,
    cachedSnapshotBytes,
    snapshotHits: hit === true ? state.snapshotHits + 1 : state.snapshotHits,
    snapshotMisses: hit === false ? state.snapshotMisses + 1 : state.snapshotMisses,
  };
  publish();
}

export function resetStudio3DMetricsForTests(): void {
  frameSamples = [];
  rafDeltaSamples = [];
  frameTickCounter = 0;
  state = {
    activeWebGLContexts: 0,
    liveCanvases: 0,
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
    pausedCanvases: 0,
    isPaused: false,
    webglAvailable: null,
  };
  publish();
}

export function hasActiveLiveStudio3DCanvas(): boolean {
  return state.liveCanvases > state.pausedCanvases;
}

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__KITE_BOT3D_METRICS__ = cachedSnapshot;
}
