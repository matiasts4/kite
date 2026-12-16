import { MOD_REGISTRY_CHANGED_EVENT } from './modRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  getActiveModsForRegion,
  getDockAvailableMods,
} from './modRuntime';
import { getManifestDataSlices } from './modSchema';
import {
  MOD_DATA_SLICE_KEYS,
  type ModDataSliceKey,
  type ModHostSliceMap,
  type ModHostSnapshot,
  type ModRuntimeDataContext,
  type ModShowWhenRule,
  type ModTone,
  type ModToneRule,
} from './modTypes';

export type {
  ModAgentItem,
  ModAskItem,
  ModContextSlice,
  ModDataSliceKey,
  ModGitModifiedFile,
  ModGitSlice,
  ModGitWorktreeItem,
  ModHostSliceMap,
  ModHostSnapshot,
  ModMcpServerItem,
  ModMcpSlice,
  ModOddSpecItem,
  ModPortItem,
  ModQuotasProviderItem,
  ModQuotasSlice,
  ModRuntimeDataContext,
  ModSessionSlice,
  ModSkillItem,
  ModTaskItem,
  ModTasksSlice,
  ModThreadItem,
} from './modTypes';

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function createDefaultModHostState(): ModHostSliceMap {
  return {
    quotas: {
      lowestRemainingPct: null,
      summaryPct: null,
      statusTone: 'neutral',
      activeLabel: 'Unavailable',
      resetLabel: null,
      resetAtMs: null,
      providers: [],
      updatedAtMs: 0,
    },
    oddSpecs: [],
    tasks: {
      pendingCount: 0,
      inProgressCount: 0,
      completedCount: 0,
      totalCount: 0,
      activeTaskTitle: null,
      items: [],
    },
    skills: [],
    git: {
      workspaceId: null,
      workspaceName: 'Workspace',
      branch: '',
      ahead: 0,
      behind: 0,
      changedCount: 0,
      modifiedFiles: [],
      worktrees: [],
    },
    agents: [],
    asks: [],
    threads: [],
    ports: [],
    session: {
      workspaceId: null,
      workspaceName: 'Workspace',
      activeThreadId: null,
      activeThreadTitle: 'Untitled',
      effectiveMode: 'chat',
      elapsedMinutes: 0,
      elapsedLabel: '0m',
      startedAtMs: 0,
    },
    mcp: {
      servers: [],
      totalCount: 0,
      readyCount: 0,
      needsConfigCount: 0,
      errorCount: 0,
      updatedAtMs: 0,
    },
    context: {
      usedTokens: 0,
      maxTokens: 0,
      occupancyPct: 0,
      savedTokens: 0,
      savedPct: 0,
      activeThreadId: null,
      updatedAtMs: 0,
    },
  };
}

let currentSnapshot: ModHostSliceMap = createDefaultModHostState();

const sliceListeners: Record<ModDataSliceKey, Set<() => void>> = {
  quotas: new Set(),
  oddSpecs: new Set(),
  tasks: new Set(),
  skills: new Set(),
  git: new Set(),
  agents: new Set(),
  asks: new Set(),
  threads: new Set(),
  ports: new Set(),
  session: new Set(),
  mcp: new Set(),
  context: new Set(),
};

const snapshotListeners = new Set<() => void>();
const requiredSliceListeners = new Set<(slices: ReadonlySet<ModDataSliceKey>) => void>();
let cachedRequiredSlices: ReadonlySet<ModDataSliceKey> = new Set<ModDataSliceKey>();
let windowSyncBound = false;

function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function computeRequiredSlices(): Set<ModDataSliceKey> {
  const next = new Set<ModDataSliceKey>();

  for (const key of MOD_DATA_SLICE_KEYS) {
    if (sliceListeners[key].size > 0) {
      next.add(key);
    }
  }

  const activeMods = [...getActiveModsForRegion(), ...getDockAvailableMods()];
  for (const active of activeMods) {
    for (const slice of getManifestDataSlices(active.manifest)) {
      next.add(slice);
    }
  }

  return next;
}

function syncRequiredSlices(notify: boolean): ReadonlySet<ModDataSliceKey> {
  const next = computeRequiredSlices();
  if (!setsEqual(cachedRequiredSlices, next)) {
    cachedRequiredSlices = next;
    if (notify) {
      for (const listener of requiredSliceListeners) {
        listener(cachedRequiredSlices);
      }
    }
  }
  return cachedRequiredSlices;
}

const handleRuntimeOrRegistryChange = () => {
  syncRequiredSlices(true);
};

function ensureWindowSyncBound(): void {
  if (windowSyncBound || typeof window === 'undefined') return;
  window.addEventListener(REGION_MODS_CHANGED_EVENT, handleRuntimeOrRegistryChange);
  window.addEventListener(MOD_REGISTRY_CHANGED_EVENT, handleRuntimeOrRegistryChange);
  windowSyncBound = true;
}

function releaseWindowSyncIfUnused(): void {
  if (!windowSyncBound || requiredSliceListeners.size > 0 || typeof window === 'undefined') return;
  window.removeEventListener(REGION_MODS_CHANGED_EVENT, handleRuntimeOrRegistryChange);
  window.removeEventListener(MOD_REGISTRY_CHANGED_EVENT, handleRuntimeOrRegistryChange);
  windowSyncBound = false;
}

export function getModHostSlice<K extends ModDataSliceKey>(sliceKey: K): ModHostSliceMap[K] {
  return currentSnapshot[sliceKey];
}

export function getModHostSnapshot(): ModHostSnapshot {
  return currentSnapshot;
}

export function publishModHostSlice<K extends ModDataSliceKey>(
  sliceKey: K,
  value: ModHostSliceMap[K]
): void {
  if (Object.is(currentSnapshot[sliceKey], value)) return;
  currentSnapshot = {
    ...currentSnapshot,
    [sliceKey]: value,
  };
  for (const listener of sliceListeners[sliceKey]) {
    listener();
  }
  for (const listener of snapshotListeners) {
    listener();
  }
}

export function batchPublishModHostSlices(partial: Partial<ModHostSliceMap>): void {
  const changedKeys: ModDataSliceKey[] = [];
  const next: ModHostSliceMap = { ...currentSnapshot };

  for (const key of MOD_DATA_SLICE_KEYS) {
    if (!(key in partial)) continue;
    const incoming = partial[key];
    if (incoming === undefined || Object.is(currentSnapshot[key], incoming)) continue;
    (next as Record<ModDataSliceKey, unknown>)[key] = incoming;
    changedKeys.push(key);
  }

  if (changedKeys.length === 0) return;

  currentSnapshot = next;
  const notified = new Set<() => void>();
  for (const key of changedKeys) {
    for (const listener of sliceListeners[key]) {
      if (!notified.has(listener)) {
        notified.add(listener);
        listener();
      }
    }
  }
  for (const listener of snapshotListeners) {
    listener();
  }
}

export function subscribeModHostSlice<K extends ModDataSliceKey>(
  sliceKey: K,
  listener: () => void
): () => void {
  const bucket = sliceListeners[sliceKey];
  const wasEmpty = bucket.size === 0;
  bucket.add(listener);
  if (wasEmpty) {
    syncRequiredSlices(true);
  }
  return () => {
    bucket.delete(listener);
    if (bucket.size === 0) {
      syncRequiredSlices(true);
    }
  };
}

export function subscribeModHostSnapshot(listener: () => void): () => void {
  snapshotListeners.add(listener);
  return () => {
    snapshotListeners.delete(listener);
  };
}

/**
 * Returns the referentially stable set of ModDataSliceKey values currently needed
 * by either active `useModHostSlice` subscribers or enabled mods' `dataSources`.
 */
export function getRequiredModDataSlices(): ReadonlySet<ModDataSliceKey> {
  return syncRequiredSlices(false);
}

/**
 * Subscribes to changes in the set of active required slices so `App.tsx` activates
 * collectors ONLY for slices actually needed by enabled mods (zero idle overhead).
 */
export function subscribeRequiredModDataSlices(
  cb: (slices: ReadonlySet<ModDataSliceKey>) => void
): () => void {
  ensureWindowSyncBound();
  syncRequiredSlices(false);
  requiredSliceListeners.add(cb);
  return () => {
    requiredSliceListeners.delete(cb);
    releaseWindowSyncIfUnused();
  };
}

function formatMinutesLabel(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
}

function toLegacyQuotaTone(tone: ModTone): ModRuntimeDataContext['quotasStatusTone'] {
  if (tone === 'ok' || tone === 'warn' || tone === 'danger' || tone === 'neutral') {
    return tone;
  }
  return 'neutral';
}

/**
 * Derives live values for all 15 legacy ModRuntimeDataContext keys from the v2 ModHostSnapshot
 * so existing declarative widgets receive real data instead of placeholder stubs.
 */
export function deriveLegacyModRuntimeData(
  snapshot: ModHostSnapshot = currentSnapshot
): ModRuntimeDataContext {
  const runningAgents = snapshot.agents.reduce(
    (acc, agent) => acc + (agent.status === 'running' ? 1 : 0),
    0
  );
  const needsYouAgents = snapshot.agents.reduce(
    (acc, agent) => acc + (agent.status === 'needs-you' ? 1 : 0),
    0
  );
  const activeThread = snapshot.threads.find((t) => t.isActive) ?? null;

  const oddPendingFallback =
    snapshot.tasks.totalCount === 0 && snapshot.oddSpecs.length > 0
      ? snapshot.oddSpecs.reduce((acc, spec) => acc + Math.max(0, spec.pendingTasks), 0)
      : snapshot.tasks.pendingCount;
  const oddCompletedFallback =
    snapshot.tasks.totalCount === 0 && snapshot.oddSpecs.length > 0
      ? snapshot.oddSpecs.reduce((acc, spec) => acc + Math.max(0, spec.completedTasks), 0)
      : snapshot.tasks.completedCount;

  return {
    workspaceName:
      snapshot.git.workspaceName || snapshot.session.workspaceName || 'Workspace',
    workspaceChangedCount: snapshot.git.changedCount,
    agentsTotalCount: snapshot.agents.length,
    agentsRunningCount: runningAgents,
    agentsNeedsYouCount: Math.max(needsYouAgents, snapshot.asks.length),
    threadsTotalCount: snapshot.threads.length,
    threadsActiveTitle: snapshot.session.activeThreadTitle || activeThread?.title || 'Untitled',
    quotasSummaryPct: snapshot.quotas.lowestRemainingPct ?? snapshot.quotas.summaryPct,
    quotasStatusTone: toLegacyQuotaTone(snapshot.quotas.statusTone),
    quotasActiveLabel: snapshot.quotas.activeLabel || 'Unavailable',
    tasksPendingCount: oddPendingFallback,
    tasksInProgressCount: snapshot.tasks.inProgressCount,
    tasksCompletedCount: oddCompletedFallback,
    sessionElapsedLabel:
      snapshot.session.elapsedLabel || formatMinutesLabel(snapshot.session.elapsedMinutes),
    skillsTotalCount: snapshot.skills.length,
    mcpReadyCount: snapshot.mcp.readyCount,
    mcpTotalCount: snapshot.mcp.totalCount,
    contextOccupancyPct: snapshot.context.occupancyPct,
    contextSavedPct: snapshot.context.savedPct,
  };
}

function resolveSafePathValue(
  key: string,
  snapshot: ModHostSnapshot,
  config?: Record<string, unknown>
): unknown {
  const segments = key.split('.');
  if (segments.length === 0 || segments.some((seg) => !seg || PROTOTYPE_KEYS.has(seg))) {
    return undefined;
  }

  // Legacy 15-key fast path for seamless showWhen / toneRules compatibility
  const legacy = deriveLegacyModRuntimeData(snapshot);
  const legacyLookup: Record<string, unknown> = {
    'workspace.name': legacy.workspaceName,
    'workspace.changedCount': legacy.workspaceChangedCount,
    'agents.totalCount': legacy.agentsTotalCount,
    'agents.runningCount': legacy.agentsRunningCount,
    'agents.needsYouCount': legacy.agentsNeedsYouCount,
    'threads.totalCount': legacy.threadsTotalCount,
    'threads.activeTitle': legacy.threadsActiveTitle,
    'quotas.summaryPct': legacy.quotasSummaryPct,
    'quotas.statusTone': legacy.quotasStatusTone,
    'quotas.activeLabel': legacy.quotasActiveLabel,
    'tasks.pendingCount': legacy.tasksPendingCount,
    'tasks.inProgressCount': legacy.tasksInProgressCount,
    'tasks.completedCount': legacy.tasksCompletedCount,
    'session.elapsedLabel': legacy.sessionElapsedLabel,
    'skills.totalCount': legacy.skillsTotalCount,
  };
  if (key in legacyLookup) {
    return legacyLookup[key];
  }

  let cursor: unknown;
  if (segments[0] === 'config') {
    cursor = config;
    segments.shift();
  } else {
    cursor = snapshot as unknown;
  }

  for (const seg of segments) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor) && seg === 'length') {
      cursor = cursor.length;
      continue;
    }
    if (typeof cursor !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, seg)) return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

export function evaluateModShowWhen(
  rule: ModShowWhenRule,
  snapshot: ModHostSnapshot = currentSnapshot,
  config?: Record<string, unknown>
): boolean {
  const actual = resolveSafePathValue(rule.key, snapshot, config);
  switch (rule.op) {
    case 'truthy':
      return Boolean(actual);
    case 'nonEmpty':
      if (Array.isArray(actual)) return actual.length > 0;
      if (typeof actual === 'string') return actual.trim().length > 0;
      if (typeof actual === 'number') return actual > 0;
      return Boolean(actual);
    case 'eq':
      return actual === rule.value;
    case 'neq':
      return actual !== rule.value;
    case 'gt':
      return (
        typeof actual === 'number' &&
        typeof rule.value === 'number' &&
        actual > rule.value
      );
    case 'gte':
      return (
        typeof actual === 'number' &&
        typeof rule.value === 'number' &&
        actual >= rule.value
      );
    default:
      return false;
  }
}

export function resolveModToneRules(
  rules: readonly ModToneRule[] | undefined,
  snapshot: ModHostSnapshot = currentSnapshot,
  fallbackTone: ModTone = 'neutral',
  config?: Record<string, unknown>
): ModTone {
  if (!rules || rules.length === 0) return fallbackTone;
  for (const rule of rules) {
    if (evaluateModShowWhen(rule.when, snapshot, config)) {
      return rule.tone;
    }
  }
  return fallbackTone;
}

export function resetModHostStoreForTests(): void {
  currentSnapshot = createDefaultModHostState();
  for (const key of MOD_DATA_SLICE_KEYS) {
    sliceListeners[key].clear();
  }
  snapshotListeners.clear();
  requiredSliceListeners.clear();
  releaseWindowSyncIfUnused();
  cachedRequiredSlices = new Set<ModDataSliceKey>();
}
