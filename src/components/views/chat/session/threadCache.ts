import {
  ChatProvider,
  ExtendedChatThread,
  OrchestratorSelection,
  QueuedRunItem,
  engineToChatProvider,
} from '../types';
import { isEphemeralDraftId } from '../ephemeralDraft';
import { getSavedSelectedProvider } from '../modelPersistence';

export const MAX_HYDRATED_THREADS_IN_MEMORY = 8;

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
  maxHydrated: number = MAX_HYDRATED_THREADS_IN_MEMORY
): Record<string, ExtendedChatThread> {
  const keys = Object.keys(map);
  if (keys.length <= maxHydrated) return map;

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

  const excess = keys.length - maxHydrated;
  if (excess <= 0 || evictable.length === 0) return map;

  const toDrop = new Set(evictable.slice(0, excess));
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

export function areThreadSnapshotsEquivalent(
  current: ExtendedChatThread | undefined,
  incoming: ExtendedChatThread
): boolean {
  if (!current || current.id !== incoming.id) return false;
  if (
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
    current.usage?.inputTokens !== incoming.usage?.inputTokens ||
    current.usage?.outputTokens !== incoming.usage?.outputTokens
  ) {
    return false;
  }
  if (
    current.pendingApproval ||
    incoming.pendingApproval ||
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
      (cur.attachments?.length ?? 0) !== (next.attachments?.length ?? 0)
    ) {
      return false;
    }
  }
  return true;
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
    status: existing.status,
    ...(resolvedQueuedRuns !== undefined ? { queuedRuns: resolvedQueuedRuns } : {}),
    stoppedByBuilder: existing.stoppedByBuilder,
    pendingApproval: existing.pendingApproval,
    pendingUserInput: existing.pendingUserInput,
    turnFailure: existing.turnFailure,
    subagentRuns: existing.subagentRuns,
    swarmState: existing.swarmState,
    quotaHandoffOffer: existing.quotaHandoffOffer,
    reflectionCandidate: existing.reflectionCandidate,
    usage: existing.usage,
    ...(existingExtra.liveActivity !== undefined
      ? { liveActivity: existingExtra.liveActivity }
      : {}),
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
