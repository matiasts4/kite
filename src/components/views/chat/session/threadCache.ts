import {
  ChatProvider,
  ExtendedChatThread,
  OrchestratorSelection,
  QueuedRunItem,
  engineToChatProvider,
} from '../types';
import { isEphemeralDraftId } from '../ephemeralDraft';
import { getSavedSelectedProvider } from '../modelPersistence';

export const MAX_HYDRATED_THREADS_IN_MEMORY = 10;
export const MAX_HYDRATED_BYTES_IN_MEMORY = 16 * 1024 * 1024;

export function estimateThreadByteSize(thread: ExtendedChatThread | null | undefined): number {
  if (!thread) return 0;
  let bytes = 512;
  const items = thread.items ?? [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    bytes +=
      256 +
      ((item.text?.length ?? 0) + (item.detail?.length ?? 0) + (item.title?.length ?? 0)) * 2 +
      (item.attachments?.length ?? 0) * 256;
  }
  if (thread.diff?.rawPatch) {
    bytes += thread.diff.rawPatch.length * 2;
  }
  const runs = thread.subagentRuns ?? [];
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    bytes +=
      512 +
      ((run.prompt?.length ?? 0) + (run.latestActivity?.length ?? 0)) * 2;
    const runItems = run.items ?? [];
    for (let j = 0; j < runItems.length; j += 1) {
      bytes += 128 + ((runItems[j].text?.length ?? 0) + (runItems[j].detail?.length ?? 0)) * 2;
    }
  }
  const extra = thread as ExtendedChatThread & {
    actionLedger?: unknown[];
    availableCommands?: unknown[];
  };
  if (Array.isArray(extra.actionLedger)) {
    bytes += extra.actionLedger.length * 512;
  }
  if (Array.isArray(extra.availableCommands)) {
    bytes += extra.availableCommands.length * 256;
  }
  if (thread.swarmState) {
    bytes += 4096 + (thread.swarmState.members?.length ?? 0) * 512;
  }
  return bytes;
}

export function emitSessionThreadTouched(threadId: string | null | undefined): void {
  if (!threadId || isEphemeralDraftId(threadId) || typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('kite:session-thread-touched', { detail: { threadId } })
  );
}

export function emitMarkThreadRead(threadId: string | null | undefined): void {
  if (!threadId || isEphemeralDraftId(threadId) || typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('kite:mark-thread-read', { detail: { threadId } })
  );
}

/**
 * Bounded LRU dehydration for `threadsMap`.
 * Keeps protected threads (open in grid/focused/drafts), running/waiting threads,
 * and ephemeral drafts, while evicting oldest idle threads above `maxHydrated`.
 */
export function evictExcessHydratedThreads(
  map: Record<string, ExtendedChatThread>,
  protectedIds: Iterable<string>,
  lruOrder: readonly string[],
  maxHydrated: number = MAX_HYDRATED_THREADS_IN_MEMORY,
  maxBytes: number = MAX_HYDRATED_BYTES_IN_MEMORY
): Record<string, ExtendedChatThread> {
  const keys = Object.keys(map);
  let totalBytes = 0;
  const sizeById: Record<string, number> = {};
  for (const key of keys) {
    const sz = estimateThreadByteSize(map[key]);
    sizeById[key] = sz;
    totalBytes += sz;
  }
  if (keys.length <= maxHydrated && totalBytes <= maxBytes) return map;

  const keep = new Set<string>();
  for (const id of protectedIds) {
    if (id && map[id]) keep.add(id);
  }
  for (const [id, thread] of Object.entries(map)) {
    if (
      isEphemeralDraftId(id) ||
      thread?.status === 'running' ||
      thread?.status === 'waiting'
    ) {
      keep.add(id);
    }
  }

  const lruSet = new Set(lruOrder);
  const evictable: string[] = [];
  for (const id of keys) {
    if (!lruSet.has(id) && !keep.has(id)) {
      evictable.push(id);
    }
  }
  for (const id of lruOrder) {
    if (map[id] && !keep.has(id)) {
      evictable.push(id);
    }
  }

  if (evictable.length === 0) return map;

  let remainingCount = keys.length;
  let remainingBytes = totalBytes;
  const toDrop = new Set<string>();
  for (const id of evictable) {
    if (remainingCount <= maxHydrated && remainingBytes <= maxBytes) break;
    toDrop.add(id);
    remainingCount -= 1;
    remainingBytes -= sizeById[id] ?? 0;
  }
  if (toDrop.size === 0) return map;

  const next: Record<string, ExtendedChatThread> = {};
  for (const key of keys) {
    if (!toDrop.has(key)) {
      next[key] = map[key];
    }
  }
  return next;
}

export function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Structural check over the lifecycle fields that drive subagent cards. Step
 * transcripts are intentionally ignored: IPC snapshots omit them and live events
 * merge them in locally, so comparing `items` would always report a difference.
 */
export function areSubagentRunsEquivalent(
  current: ExtendedChatThread['subagentRuns'] | null,
  incoming: ExtendedChatThread['subagentRuns'] | null
): boolean {
  const a = current ?? [];
  const b = incoming ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.subagentId !== y.subagentId ||
      x.status !== y.status ||
      x.stepCount !== y.stepCount ||
      x.updatedAtUnixMs !== y.updatedAtUnixMs ||
      x.latestActivity !== y.latestActivity ||
      (x.childThreadId ?? null) !== (y.childThreadId ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function areOrchestratorSelectionsEqual(
  a: OrchestratorSelection | null | undefined,
  b: OrchestratorSelection | null | undefined
): boolean {
  const ap = a?.planner ?? null;
  const bp = b?.planner ?? null;
  const ae = a?.executor ?? null;
  const be = b?.executor ?? null;
  return (
    (ap?.modelId ?? null) === (bp?.modelId ?? null) &&
    (ap?.effort ?? null) === (bp?.effort ?? null) &&
    (ae?.modelId ?? null) === (be?.modelId ?? null) &&
    (ae?.effort ?? null) === (be?.effort ?? null)
  );
}

function areContextUsageFactsEqual(
  a: ExtendedChatThread['contextUsage'],
  b: ExtendedChatThread['contextUsage']
): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (
    (a.window?.tokens ?? null) !== (b.window?.tokens ?? null) ||
    (a.window?.capturedAt ?? null) !== (b.window?.capturedAt ?? null)
  ) {
    return false;
  }
  const au = a.used ?? null;
  const bu = b.used ?? null;
  if (au === bu) return true;
  if (!au || !bu || au.kind !== bu.kind || au.capturedAt !== bu.capturedAt) {
    return false;
  }
  if (au.kind === 'estimate' && bu.kind === 'estimate') {
    return (
      au.usage.inputTokens === bu.usage.inputTokens &&
      au.usage.cacheCreationInputTokens === bu.usage.cacheCreationInputTokens &&
      au.usage.cacheReadInputTokens === bu.usage.cacheReadInputTokens &&
      au.usage.outputTokens === bu.usage.outputTokens
    );
  }
  if (au.kind === 'report' && bu.kind === 'report') {
    return (
      au.usedTokens === bu.usedTokens &&
      au.windowTokens === bu.windowTokens &&
      au.percentage === bu.percentage &&
      (au.autoCompactAtTokens ?? null) === (bu.autoCompactAtTokens ?? null) &&
      au.categories.length === bu.categories.length
    );
  }
  if (au.kind === 'percentage' && bu.kind === 'percentage') {
    return au.percentage === bu.percentage;
  }
  return true;
}

function areCompactionMetaEqual(
  a: ExtendedChatThread['items'][number]['compaction'],
  b: ExtendedChatThread['items'][number]['compaction']
): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  return (
    (a.state ?? null) === (b.state ?? null) &&
    (a.tokensBefore ?? null) === (b.tokensBefore ?? null) &&
    (a.tokensAfter ?? null) === (b.tokensAfter ?? null) &&
    Boolean(a.idle) === Boolean(b.idle) &&
    Boolean(a.auto) === Boolean(b.auto) &&
    (a.detail ?? null) === (b.detail ?? null)
  );
}

function checkpointStamp(cp: Record<string, unknown> | null | undefined): string {
  if (!cp || typeof cp !== 'object') return '';
  return `${String(cp.createdAtUnixMs ?? '')}:${String(cp.tokensAfter ?? '')}`;
}

export function areThreadSnapshotsEquivalent(
  current: ExtendedChatThread | undefined,
  incoming: ExtendedChatThread
): boolean {
  if (!current || current.id !== incoming.id) return false;
  const sameContextAndUsage =
    (current.usage?.inputTokens ?? null) === (incoming.usage?.inputTokens ?? null) &&
    (current.usage?.outputTokens ?? null) === (incoming.usage?.outputTokens ?? null) &&
    (current.usage?.contextUsedTokens ?? null) === (incoming.usage?.contextUsedTokens ?? null) &&
    (current.usage?.contextWindowTokens ?? null) === (incoming.usage?.contextWindowTokens ?? null) &&
    areContextUsageFactsEqual(current.contextUsage, incoming.contextUsage) &&
    checkpointStamp(current.compactionCheckpoint) === checkpointStamp(incoming.compactionCheckpoint);
  const lastCur = current.items?.length ? current.items[current.items.length - 1] : null;
  const lastInc = incoming.items?.length ? incoming.items[incoming.items.length - 1] : null;
  const sameTailCompaction =
    (lastCur?.kind !== 'compaction' && lastInc?.kind !== 'compaction') ||
    (lastCur?.id === lastInc?.id && areCompactionMetaEqual(lastCur?.compaction, lastInc?.compaction));
  if (
    current.id === incoming.id &&
    Boolean(current.revision) &&
    current.revision === incoming.revision &&
    current.updatedAtUnixMs === incoming.updatedAtUnixMs &&
    sameContextAndUsage &&
    sameTailCompaction &&
    (current.items?.length ?? 0) === (incoming.items?.length ?? 0) &&
    (current.loadedFromIndex ?? 0) === (incoming.loadedFromIndex ?? 0) &&
    (current.earlierTurnIndex?.length ?? 0) === (incoming.earlierTurnIndex?.length ?? 0) &&
    current.earlierTurnIndex?.[0]?.userItemId === incoming.earlierTurnIndex?.[0]?.userItemId &&
    (current.earlierChangedFilesSummary === undefined) === (incoming.earlierChangedFilesSummary === undefined) &&
    (Array.isArray(current.earlierChangedFilesSummary) ? current.earlierChangedFilesSummary.length : 0) ===
      (Array.isArray(incoming.earlierChangedFilesSummary) ? incoming.earlierChangedFilesSummary.length : 0) &&
    current.status === incoming.status &&
    current.title === incoming.title &&
    current.model === incoming.model &&
    current.mode === incoming.mode &&
    current.effort === incoming.effort &&
    current.plan === incoming.plan &&
    current.provider === incoming.provider &&
    current.workspaceId === incoming.workspaceId &&
    (current.connectionId ?? null) === (incoming.connectionId ?? null) &&
    current.pinned === incoming.pinned &&
    current.stoppedByBuilder === incoming.stoppedByBuilder &&
    current.unread === incoming.unread &&
    !current.isHydratingTail &&
    !incoming.isHydratingTail &&
    !current.pendingApproval &&
    !incoming.pendingApproval &&
    (current.pendingApprovals?.length ?? 0) === 0 &&
    (incoming.pendingApprovals?.length ?? 0) === 0 &&
    !current.pendingUserInput &&
    !incoming.pendingUserInput &&
    !current.turnFailure &&
    !incoming.turnFailure &&
    !current.swarmState &&
    !incoming.swarmState &&
    !current.quotaHandoffOffer &&
    !incoming.quotaHandoffOffer &&
    !current.reflectionCandidate &&
    !incoming.reflectionCandidate &&
    (current.queuedRuns?.length ?? 0) === 0 &&
    (incoming.queuedRuns?.length ?? 0) === 0 &&
    areOrchestratorSelectionsEqual(current.orchestrator, incoming.orchestrator) &&
    areSubagentRunsEquivalent(current.subagentRuns, incoming.subagentRuns)
  ) {
    return true;
  }
  if (
    Boolean(current.isHydratingTail) !== Boolean(incoming.isHydratingTail) ||
    (current.loadedFromIndex ?? 0) !== (incoming.loadedFromIndex ?? 0) ||
    (current.earlierTurnIndex?.length ?? 0) !== (incoming.earlierTurnIndex?.length ?? 0) ||
    current.earlierTurnIndex?.[0]?.userItemId !== incoming.earlierTurnIndex?.[0]?.userItemId ||
    (current.earlierChangedFilesSummary === undefined) !== (incoming.earlierChangedFilesSummary === undefined) ||
    (Array.isArray(current.earlierChangedFilesSummary) ? current.earlierChangedFilesSummary.length : 0) !==
      (Array.isArray(incoming.earlierChangedFilesSummary) ? incoming.earlierChangedFilesSummary.length : 0) ||
    current.unread !== incoming.unread ||
    current.status !== incoming.status ||
    current.title !== incoming.title ||
    current.model !== incoming.model ||
    current.mode !== incoming.mode ||
    current.effort !== incoming.effort ||
    !areOrchestratorSelectionsEqual(current.orchestrator, incoming.orchestrator) ||
    current.plan !== incoming.plan ||
    current.provider !== incoming.provider ||
    current.workspaceId !== incoming.workspaceId ||
    (current.connectionId ?? null) !== (incoming.connectionId ?? null) ||
    current.pinned !== incoming.pinned ||
    current.stoppedByBuilder !== incoming.stoppedByBuilder ||
    current.updatedAtUnixMs !== incoming.updatedAtUnixMs ||
    current.revision !== incoming.revision ||
    !sameContextAndUsage
  ) {
    return false;
  }
  if (
    current.pendingApproval ||
    incoming.pendingApproval ||
    (current.pendingApprovals?.length ?? 0) > 0 ||
    (incoming.pendingApprovals?.length ?? 0) > 0 ||
    current.pendingUserInput ||
    incoming.pendingUserInput ||
    current.turnFailure ||
    incoming.turnFailure ||
    current.swarmState ||
    incoming.swarmState ||
    current.quotaHandoffOffer ||
    incoming.quotaHandoffOffer ||
    current.reflectionCandidate ||
    incoming.reflectionCandidate ||
    (current.queuedRuns?.length ?? 0) > 0 ||
    (incoming.queuedRuns?.length ?? 0) > 0 ||
    !areSubagentRunsEquivalent(current.subagentRuns, incoming.subagentRuns)
  ) {
    return false;
  }
  const curItems = current.items ?? [];
  const nextItems = incoming.items ?? [];
  if (curItems.length !== nextItems.length) return false;
  for (let i = 0; i < curItems.length; i += 1) {
    const cur = curItems[i];
    const next = nextItems[i];
    if (
      cur.id !== next.id ||
      cur.kind !== next.kind ||
      cur.title !== next.title ||
      cur.status !== next.status ||
      cur.streaming !== next.streaming ||
      cur.exitCode !== next.exitCode ||
      cur.text !== next.text ||
      cur.detail !== next.detail ||
      (cur.attachments?.length ?? 0) !== (next.attachments?.length ?? 0) ||
      !areCompactionMetaEqual(cur.compaction, next.compaction)
    ) {
      return false;
    }
  }
  return true;
}

export function resolveLoadTailOptions(
  existing: ExtendedChatThread | null | undefined,
  defaultTailLimit: number
): { tailLimit: number } | undefined {
  const keepFull = Boolean(
    existing &&
      (existing.items?.length ?? 0) > defaultTailLimit &&
      existing.hasEarlierItems === false &&
      (existing.loadedFromIndex ?? 0) === 0
  );
  return keepFull ? undefined : { tailLimit: defaultTailLimit };
}

export function mergeEarlierThreadPage(
  current: ExtendedChatThread,
  earlier: ExtendedChatThread
): ExtendedChatThread {
  const existingIds = new Set((current.items ?? []).map((item) => item.id));
  const prepended = (earlier.items ?? []).filter((item) => !existingIds.has(item.id));
  const mergedItems = [...prepended, ...(current.items ?? [])];
  const nextLoadedFromIndex = earlier.loadedFromIndex ?? 0;
  const nextHasEarlier = earlier.hasEarlierItems ?? nextLoadedFromIndex > 0;
  const nextTotal = Math.max(
    current.totalItemsCount ?? 0,
    earlier.totalItemsCount ?? 0,
    mergedItems.length
  );
  return {
    ...current,
    items: mergedItems,
    loadedFromIndex: nextLoadedFromIndex,
    hasEarlierItems: nextHasEarlier,
    earlierTurnIndex: nextHasEarlier ? earlier.earlierTurnIndex : undefined,
    earlierChangedFilesSummary: nextHasEarlier ? earlier.earlierChangedFilesSummary : undefined,
    totalItemsCount: nextTotal,
    isHydratingTail: false,
  };
}

export function mergeFullHydratedThread(
  current: ExtendedChatThread | undefined,
  full: ExtendedChatThread,
  options?: { preserveLiveTail?: boolean }
): ExtendedChatThread {
  const preservedQueue =
    current?.queuedRuns && current.queuedRuns.length > 0 && (full.queuedRuns?.length ?? 0) === 0
      ? current.queuedRuns
      : full.queuedRuns;
  const fullItems = full.items ?? [];
  const curItems = current?.items ?? [];
  const preserveTail = Boolean(options?.preserveLiveTail && current && curItems.length > 0);
  let mergedItems = fullItems;
  if (preserveTail) {
    const curIds = new Set(curItems.map((item) => item.id));
    const firstOverlapIdx = fullItems.findIndex((item) => curIds.has(item.id));
    const earlierPrefix =
      firstOverlapIdx >= 0
        ? fullItems.slice(0, firstOverlapIdx)
        : fullItems.filter((item) => !curIds.has(item.id));
    mergedItems = [...earlierPrefix, ...curItems];
  }
  const nextTotal = Math.max(full.totalItemsCount ?? 0, mergedItems.length);
  return {
    ...(preserveTail && current ? { ...full, status: current.status } : full),
    ...(preservedQueue !== undefined ? { queuedRuns: preservedQueue } : {}),
    items: mergedItems,
    loadedFromIndex: 0,
    hasEarlierItems: false,
    earlierTurnIndex: undefined,
    earlierChangedFilesSummary: undefined,
    totalItemsCount: nextTotal,
    isHydratingTail: false,
  };
}

export function mergeThreadConfigUpdate(
  existing: ExtendedChatThread | undefined,
  mergedThread: ExtendedChatThread,
  pendingQueue: QueuedRunItem[] | undefined,
  isLiveTurn: boolean
): ExtendedChatThread {
  if (!existing || !isLiveTurn) {
    return pendingQueue !== undefined
      ? { ...mergedThread, queuedRuns: pendingQueue }
      : mergedThread;
  }
  const resolvedQueuedRuns = pendingQueue ?? existing.queuedRuns ?? mergedThread.queuedRuns;
  const existingExtra = existing as ExtendedChatThread & Record<string, unknown>;
  return {
    ...mergedThread,
    items: existing.items,
    loadedFromIndex: existing.loadedFromIndex,
    hasEarlierItems: existing.hasEarlierItems,
    totalItemsCount: existing.totalItemsCount,
    earlierTurnIndex: existing.earlierTurnIndex,
    earlierChangedFilesSummary: existing.earlierChangedFilesSummary,
    changedFilesSummary: existing.changedFilesSummary ?? mergedThread.changedFilesSummary,
    status: existing.status,
    ...(resolvedQueuedRuns !== undefined ? { queuedRuns: resolvedQueuedRuns } : {}),
    stoppedByBuilder: existing.stoppedByBuilder,
    pendingApproval: existing.pendingApproval,
    ...(existing.pendingApprovals !== undefined
      ? { pendingApprovals: existing.pendingApprovals }
      : {}),
    pendingUserInput: existing.pendingUserInput,
    turnFailure: existing.turnFailure,
    subagentRuns: existing.subagentRuns,
    swarmState: existing.swarmState,
    quotaHandoffOffer: existing.quotaHandoffOffer,
    reflectionCandidate: existing.reflectionCandidate,
    usage: existing.usage,
    contextUsage: existing.contextUsage,
    ...(existingExtra.liveActivity !== undefined
      ? { liveActivity: existingExtra.liveActivity }
      : {}),
  };
}

/**
 * Merges a thread metadata mutation (pin, rename, title regeneration) without wiping
 * tail-sliced items, `earlierTurnIndex`, or `earlierChangedFilesSummary`.
 */
export function mergeThreadMetadataUpdate(
  existing: ExtendedChatThread | undefined,
  updated: ExtendedChatThread
): ExtendedChatThread {
  if (!existing) return updated;
  if (!existing.hasEarlierItems) {
    return {
      ...existing,
      ...updated,
      ...(updated.items?.length ? {} : { items: existing.items }),
    };
  }
  return {
    ...existing,
    ...updated,
    items: existing.items,
    loadedFromIndex: existing.loadedFromIndex,
    hasEarlierItems: existing.hasEarlierItems,
    totalItemsCount: existing.totalItemsCount,
    earlierTurnIndex: existing.earlierTurnIndex,
    earlierChangedFilesSummary: existing.earlierChangedFilesSummary,
    changedFilesSummary: existing.changedFilesSummary ?? updated.changedFilesSummary,
  };
}

export function mergeHydratingThreadSnapshot(
  existing: ExtendedChatThread,
  incoming: ExtendedChatThread,
  options: { preserveInFlightRunning: boolean; preserveQueue: boolean }
): ExtendedChatThread {
  const incomingItems = incoming.items ?? [];
  const incomingIds = new Set(incomingItems.map((item) => item.id));
  const localTail = (existing.items ?? []).filter((item) => !incomingIds.has(item.id));
  const mergedItems = localTail.length > 0 ? [...incomingItems, ...localTail] : incomingItems;
  const preserveError =
    !options.preserveInFlightRunning &&
    existing.status === 'error' &&
    localTail.some((item) => item.kind === 'error');
  const base =
    options.preserveQueue && existing.queuedRuns && existing.queuedRuns.length > 0 && (incoming.queuedRuns?.length ?? 0) === 0
      ? { ...incoming, queuedRuns: existing.queuedRuns }
      : incoming;
  return {
    ...base,
    items: mergedItems,
    status: options.preserveInFlightRunning ? 'running' : preserveError ? 'error' : incoming.status,
    ...(options.preserveInFlightRunning ? { stoppedByBuilder: false, turnFailure: undefined } : {}),
    totalItemsCount: Math.max(incoming.totalItemsCount ?? 0, mergedItems.length),
    isHydratingTail: false,
  };
}

export function resolveDefaultProvider(
  agentEngine: string | undefined,
  currentAgentEngine: string | undefined
): ChatProvider {
  if (agentEngine) {
    return engineToChatProvider(agentEngine);
  }
  if (currentAgentEngine) {
    return engineToChatProvider(currentAgentEngine);
  }
  const saved = getSavedSelectedProvider();
  if (saved && ['claude', 'codex', 'cursor', 'grok', 'opencode', 'antigravity'].includes(saved)) {
    return saved as ChatProvider;
  }
  return 'antigravity';
}
