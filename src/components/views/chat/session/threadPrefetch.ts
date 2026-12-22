import { isBackgroundPollingAllowed } from '../../../../lib/lifecycle/windowVisibilityStore';
import { isEphemeralDraftId } from '../ephemeralDraft';
import {
  loadThreadWithFallback,
  threadMatchesAgentScope,
  type LoadThreadOptions,
} from '../hooks/useChatGridPersistence';
import type { ExtendedChatThread } from '../types';

export const HOVER_PREFETCH_DEBOUNCE_MS = 70;
export const MAX_PREFETCH_ENTRIES = 12;
export const PREFETCH_TTL_MS = 60_000;
export const DEFAULT_TAIL_LIMIT = 140;

interface PrefetchEntry {
  thread: ExtendedChatThread;
  cachedAtMs: number;
}

const hoverTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightLoads = new Map<string, Promise<ExtendedChatThread | null>>();
const prefetchCache = new Map<string, PrefetchEntry>();

function buildLoadKey(
  threadId: string,
  agentId: string | null | undefined,
  options?: LoadThreadOptions
): string {
  const scope = agentId ?? '';
  const tail = options?.tailLimit !== undefined ? String(options.tailLimit) : 'full';
  const before = options?.beforeIndex !== undefined ? String(options.beforeIndex) : 'tail';
  return `${scope}::${threadId}::${tail}::${before}`;
}

export function readPrefetchedThread(threadId: string): ExtendedChatThread | null {
  if (!threadId || isEphemeralDraftId(threadId)) return null;
  const entry = prefetchCache.get(threadId);
  if (!entry) return null;
  if (Date.now() - entry.cachedAtMs > PREFETCH_TTL_MS) {
    prefetchCache.delete(threadId);
    return null;
  }
  return entry.thread;
}

export function seedPrefetchedThread(thread: ExtendedChatThread | null | undefined): void {
  if (!thread?.id || isEphemeralDraftId(thread.id) || thread.isHydratingTail) {
    return;
  }
  if (prefetchCache.has(thread.id)) {
    prefetchCache.delete(thread.id);
  }
  prefetchCache.set(thread.id, { thread, cachedAtMs: Date.now() });
  while (prefetchCache.size > MAX_PREFETCH_ENTRIES) {
    const oldestKey = prefetchCache.keys().next().value;
    if (oldestKey === undefined) break;
    prefetchCache.delete(oldestKey);
  }
}

export function clearThreadPrefetchCache(): void {
  for (const timer of hoverTimers.values()) {
    clearTimeout(timer);
  }
  hoverTimers.clear();
  inFlightLoads.clear();
  prefetchCache.clear();
}

export function loadThreadDeduplicated(
  threadId: string,
  agentId?: string | null,
  options?: LoadThreadOptions
): Promise<ExtendedChatThread | null> {
  if (!threadId || isEphemeralDraftId(threadId)) {
    return Promise.resolve(null);
  }
  const key = buildLoadKey(threadId, agentId, options);
  const existing = inFlightLoads.get(key);
  if (existing) {
    return existing;
  }
  const promise = loadThreadWithFallback(threadId, agentId, options)
    .then((loaded) => {
      if (loaded && loaded.id && options?.beforeIndex === undefined) {
        seedPrefetchedThread(loaded);
      }
      return loaded;
    })
    .finally(() => {
      if (inFlightLoads.get(key) === promise) {
        inFlightLoads.delete(key);
      }
    });
  inFlightLoads.set(key, promise);
  return promise;
}

export function cancelHoverPrefetch(threadId: string): void {
  const timer = hoverTimers.get(threadId);
  if (timer !== undefined) {
    clearTimeout(timer);
    hoverTimers.delete(threadId);
  }
}

export function prefetchThreadImmediate(
  threadId: string,
  agentId?: string | null
): Promise<ExtendedChatThread | null> {
  if (!threadId || isEphemeralDraftId(threadId)) {
    return Promise.resolve(null);
  }
  cancelHoverPrefetch(threadId);
  const cached = readPrefetchedThread(threadId);
  if (cached && threadMatchesAgentScope(cached, agentId)) {
    return Promise.resolve(cached);
  }
  return loadThreadDeduplicated(threadId, agentId, { tailLimit: DEFAULT_TAIL_LIMIT });
}

export function scheduleHoverPrefetch(threadId: string, agentId?: string | null): void {
  if (!threadId || isEphemeralDraftId(threadId)) return;
  if (!isBackgroundPollingAllowed()) return;
  const cached = readPrefetchedThread(threadId);
  if (cached && threadMatchesAgentScope(cached, agentId)) return;
  cancelHoverPrefetch(threadId);
  const timer = setTimeout(() => {
    hoverTimers.delete(threadId);
    if (!isBackgroundPollingAllowed()) return;
    void loadThreadDeduplicated(threadId, agentId, { tailLimit: DEFAULT_TAIL_LIMIT });
  }, HOVER_PREFETCH_DEBOUNCE_MS);
  hoverTimers.set(threadId, timer);
}

export function getThreadPrefetchHandlers(threadId: string, agentId?: string | null) {
  return {
    onPointerEnter: () => scheduleHoverPrefetch(threadId, agentId),
    onPointerLeave: () => cancelHoverPrefetch(threadId),
    onPointerDown: () => {
      void prefetchThreadImmediate(threadId, agentId);
    },
  };
}
