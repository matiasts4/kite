import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { MutableRefObject, Dispatch, SetStateAction } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { emitThreadGridChanged } from '../../../../lib/threadSplitNav';
import type { ChatProvider, ExtendedChatThread, ChatAttachment } from '../types';
import type { ChatDraftConfig } from './useChatDraftConfig';
import { buildEphemeralDraftThread, isEphemeralDraftId } from '../ephemeralDraft';
import { hydrateEmbeddedInitialChatState } from '../session/embeddedHydration';
import { buildTrimmedStubIndices } from '../pane/threadTurnHelpers';
import {
  buildTreeFromThreadIds,
  createThreadLeaf,
  equalizeThreadSplits,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getThreadIdsInTree,
  moveThreadLeafToZone,
  removeThreadLeaf,
  replaceLeafThread,
  splitThreadLeaf,
  swapAdjacentThreadLeaf,
  updateThreadSplitRatios,
  validateAndPruneTree,
  type ThreadSplitAxis,
  type ThreadSplitDropZone,
  type ThreadSplitNode,
} from '../threadSplitTree';

export const CHAT_GRID_STORAGE_KEY = 'kite.chat.grid.v1';
export const CHAT_SUMMARIES_STORAGE_KEY = 'kite.chat.summaries.v1';
export const CHAT_THREAD_STORAGE_PREFIX = 'kite.chat.thread.';
export const AGENT_SELECTED_THREAD_STORAGE_KEY = 'kite.agent.selectedThread.v1';
const MAX_SAVED_AGENT_THREAD_SELECTIONS = 64;
export const MAX_CACHED_THREADS_IN_MEMORY = 16;
export const THREAD_LOCAL_PERSIST_DEBOUNCE_MS = 350;
export const MAX_LOCAL_HYDRATION_STUB_ITEMS = 25;
export const MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS = 3_000;
export const MAX_LOCAL_HYDRATION_STUB_BYTES = 150 * 1024;

function stripAttachmentPreview(att: ChatAttachment): ChatAttachment {
  if (!att || !att.previewDataUrl) return att;
  // Keep legacy inline previews only when there is no external file/resource backing them.
  if (!att.path && !att.resourceId) return att;
  const { previewDataUrl: _stripped, ...rest } = att;
  return rest;
}

export function stripExternalizedAttachmentPreviews(
  thread: ExtendedChatThread
): ExtendedChatThread {
  let itemsChanged = false;
  const nextItems = Array.isArray(thread.items)
    ? thread.items.map((item) => {
        const atts = (item as { attachments?: ChatAttachment[] }).attachments;
        if (!Array.isArray(atts) || atts.length === 0) return item;
        let attChanged = false;
        const cleaned = atts.map((att) => {
          const next = stripAttachmentPreview(att);
          if (next !== att) attChanged = true;
          return next;
        });
        if (!attChanged) return item;
        itemsChanged = true;
        return { ...item, attachments: cleaned };
      })
    : thread.items;

  let queuedChanged = false;
  const nextQueued = Array.isArray(thread.queuedRuns)
    ? thread.queuedRuns.map((run) => {
        if (!Array.isArray(run.attachments) || run.attachments.length === 0) return run;
        let attChanged = false;
        const cleaned = run.attachments.map((att) => {
          const next = stripAttachmentPreview(att);
          if (next !== att) attChanged = true;
          return next;
        });
        if (!attChanged) return run;
        queuedChanged = true;
        return { ...run, attachments: cleaned };
      })
    : thread.queuedRuns;

  if (!itemsChanged && !queuedChanged) return thread;
  return {
    ...thread,
    ...(itemsChanged ? { items: nextItems } : {}),
    ...(queuedChanged ? { queuedRuns: nextQueued } : {}),
  };
}

/**
 * Builds a bounded hydration stub (`< 150 KB` serialized) for `localStorage` so
 * first-frame cold boot renders the recent tail while `kite.sqlite` remains the
 * durable source of truth for full transcripts and subagent step histories.
 */
export function toLocalHydrationStub(thread: ExtendedChatThread): ExtendedChatThread {
  const sanitized = stripExternalizedAttachmentPreviews(thread);
  const rawItems = Array.isArray(sanitized.items) ? sanitized.items : [];
  const trimItems = (maxItems: number, maxChars: number) => {
    const tail = rawItems.length > maxItems ? rawItems.slice(rawItems.length - maxItems) : rawItems;
    return tail.map((item) => {
      const text = typeof item.text === 'string' && item.text.length > maxChars
        ? item.text.slice(0, maxChars)
        : item.text;
      const detail = typeof item.detail === 'string' && item.detail.length > maxChars
        ? item.detail.slice(0, maxChars)
        : item.detail;
      if (text === item.text && detail === item.detail) return item;
      return { ...item, text, detail };
    });
  };
  const slimRuns = Array.isArray(sanitized.subagentRuns)
    ? sanitized.subagentRuns.map((run) =>
        Array.isArray(run.items) && run.items.length === 0 ? run : { ...run, items: [] }
      )
    : sanitized.subagentRuns;

  let stub: ExtendedChatThread = {
    ...sanitized,
    ...(rawItems.length > MAX_LOCAL_HYDRATION_STUB_ITEMS ? buildTrimmedStubIndices(sanitized, rawItems, rawItems.length - MAX_LOCAL_HYDRATION_STUB_ITEMS) : {}),
    items: trimItems(MAX_LOCAL_HYDRATION_STUB_ITEMS, MAX_LOCAL_HYDRATION_ITEM_TEXT_CHARS),
    ...(slimRuns !== undefined ? { subagentRuns: slimRuns } : {}),
  };

  try {
    if (JSON.stringify(stub).length > MAX_LOCAL_HYDRATION_STUB_BYTES) {
      stub = {
        ...stub,
        ...(rawItems.length > 8 ? buildTrimmedStubIndices(sanitized, rawItems, rawItems.length - 8) : {}),
        items: trimItems(8, 1_000),
      };
    }
  } catch {}
  return stub;
}

/**
 * Strips heavy transcript `items[]`, queued runs, and subagent step `items[]`
 * before storing a thread in `knownThreadsList` or `localStorage['kite.chat.summaries.v1']`.
 */
export function toThreadSummary(thread: ExtendedChatThread): ExtendedChatThread {
  const { items: _droppedItems, queuedRuns: _droppedQueue, subagentRuns, ...rest } = thread;
  if (!Array.isArray(subagentRuns)) {
    return rest as ExtendedChatThread;
  }
  const slimRuns = subagentRuns.map((run) =>
    Array.isArray(run.items) && run.items.length === 0 ? run : { ...run, items: [] }
  );
  return { ...rest, subagentRuns: slimRuns } as ExtendedChatThread;
}

function prunePersistedThreadsCache(
  cache: Record<string, ExtendedChatThread>,
  liveThreadsMap: Record<string, ExtendedChatThread>,
  dirtySet?: Set<string>
): void {
  for (const cachedId of Object.keys(cache)) {
    if (!Object.prototype.hasOwnProperty.call(liveThreadsMap, cachedId)) {
      delete cache[cachedId];
      dirtySet?.delete(cachedId);
    }
  }
}

/**
 * Keeps `threadsMap` bounded to `maxEntries` full threads in renderer memory,
 * preserving protected (open in grid / focused / active) and currently running
 * threads while evicting the oldest closed threads first.
 */
export function pruneThreadsMapLru(
  map: Record<string, ExtendedChatThread>,
  protectedIds: Iterable<string>,
  maxEntries: number = MAX_CACHED_THREADS_IN_MEMORY
): Record<string, ExtendedChatThread> {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return map;

  const keep = new Set<string>();
  for (const id of protectedIds) {
    if (id && map[id]) keep.add(id);
  }
  for (const [id, thread] of Object.entries(map)) {
    if (thread?.status === 'running') keep.add(id);
  }

  // Evict oldest non-protected entries first (Map/Object insertion order tracks recency).
  const evictable = keys.filter((id) => !keep.has(id));
  const excess = keys.length - maxEntries;
  if (excess <= 0 || evictable.length === 0) return map;

  const toDrop = new Set(evictable.slice(0, excess));
  if (typeof localStorage !== 'undefined') {
    for (const droppedId of toDrop) {
      try {
        localStorage.removeItem(`${CHAT_THREAD_STORAGE_PREFIX}${droppedId}`);
      } catch {}
    }
  }
  const next: Record<string, ExtendedChatThread> = {};
  for (const key of keys) {
    if (!toDrop.has(key)) {
      next[key] = map[key];
    }
  }
  return next;
}

export interface SavedGridState {
  threadIds: string[];
  focusedThreadId: string | null;
  root?: ThreadSplitNode | null;
  focusedLeafId?: string | null;
}

export function resolveGridStateFromPayload(raw: unknown): SavedGridState | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as {
    threadIds?: unknown;
    focusedThreadId?: unknown;
    root?: unknown;
    focusedLeafId?: unknown;
  };
  const legacyIds = Array.isArray(candidate.threadIds)
    ? candidate.threadIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0 && !isEphemeralDraftId(id)
      )
    : [];
  const rootFromPayload = candidate.root
    ? validateAndPruneTree(candidate.root, {
        stripPickers: true,
        excludeThreadId: isEphemeralDraftId,
      })
    : null;
  const root = rootFromPayload ?? buildTreeFromThreadIds(legacyIds);
  if (!root) {
    if (Array.isArray(candidate.threadIds)) {
      return {
        threadIds: [],
        focusedThreadId: null,
        root: null,
        focusedLeafId: null,
      };
    }
    return null;
  }

  const threadIds = getThreadIdsInTree(root);
  const rawFocusedLeafId = typeof candidate.focusedLeafId === 'string' ? candidate.focusedLeafId : null;
  const rawFocusedThreadId =
    typeof candidate.focusedThreadId === 'string' ? candidate.focusedThreadId : null;

  const leafById = rawFocusedLeafId ? findLeafById(root, rawFocusedLeafId) : null;
  const leafByThread = rawFocusedThreadId ? findLeafByThreadId(root, rawFocusedThreadId) : null;
  const fallbackLeaf = getAllThreadLeaves(root)[0] ?? null;

  const resolvedLeaf = leafById ?? leafByThread ?? fallbackLeaf;
  const resolvedFocusedThreadId =
    resolvedLeaf?.threadId ??
    (rawFocusedThreadId && threadIds.includes(rawFocusedThreadId) ? rawFocusedThreadId : threadIds[0] ?? null);

  return {
    threadIds,
    focusedThreadId: resolvedFocusedThreadId,
    root,
    focusedLeafId: resolvedLeaf?.id ?? null,
  };
}

export function threadMatchesAgentScope(
  thread: ExtendedChatThread | null | undefined,
  agentId?: string | null
): boolean {
  if (!thread || !thread.id) return false;
  if (!agentId) return true;
  return (thread.profileId ?? null) === agentId;
}

export const readCachedChatSummaries = (agentId?: string | null): ExtendedChatThread[] => {
  try {
    const raw = localStorage.getItem(CHAT_SUMMARIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const typed = parsed
      .filter((t): t is ExtendedChatThread => Boolean(t && t.id && !isEphemeralDraftId(t.id)))
      .map(toThreadSummary);
    if (agentId) {
      return sortAgentSummariesByTabOrder(typed.filter((t) => t.profileId === agentId));
    }
    return typed.filter((t) => !t.profileId);
  } catch {
    return [];
  }
};

export const readCachedSavedGrid = (): SavedGridState | null => {
  try {
    const raw = localStorage.getItem(CHAT_GRID_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return resolveGridStateFromPayload(parsed);
  } catch {}
  return null;
};

export const normalizeLoadedThread = (thread: ExtendedChatThread): ExtendedChatThread =>
  Array.isArray(thread.items) ? thread : { ...thread, items: [] };

export const readCachedThread = (tid: string): ExtendedChatThread | null => {
  if (isEphemeralDraftId(tid)) return null;
  try {
    const localRaw = localStorage.getItem(`${CHAT_THREAD_STORAGE_PREFIX}${tid}`);
    if (localRaw) {
      const parsed = JSON.parse(localRaw);
      if (parsed && parsed.id) return normalizeLoadedThread(parsed as ExtendedChatThread);
    }
  } catch {}
  return null;
};

export interface InitialChatHydration {
  hydrated: boolean;
  summaries: ExtendedChatThread[];
  threadsMap: Record<string, ExtendedChatThread>;
  grid: SavedGridState;
}

/**
 * Reads previously persisted Thread summaries, grid layout, and pane snapshots
 * synchronously so reopening Thread renders immediately while IPC reconciles.
 */
export function isRoutineThreadSummary(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const rec = row as { routineId?: string | null; routine_id?: string | null };
  return Boolean(rec.routineId ?? rec.routine_id);
}

export function isCampaignStageThreadSummary(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const rec = row as {
    campaignId?: string | null;
    campaign_id?: string | null;
    campaignStage?: string | null;
    campaign_stage?: string | null;
  };
  return Boolean(
    rec.campaignId ?? rec.campaign_id ?? rec.campaignStage ?? rec.campaign_stage
  );
}

function readAgentSelectedThreadMap(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(AGENT_SELECTED_THREAD_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof key === 'string' && key && typeof val === 'string' && val && !isEphemeralDraftId(val)) {
        out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readLastSelectedAgentThread(agentId?: string | null): string | null {
  const cleanAgentId = typeof agentId === 'string' ? agentId.trim() : '';
  if (!cleanAgentId) return null;
  const map = readAgentSelectedThreadMap();
  return map[cleanAgentId] ?? null;
}

export function writeLastSelectedAgentThread(
  agentId?: string | null,
  threadId?: string | null
): void {
  const cleanAgentId = typeof agentId === 'string' ? agentId.trim() : '';
  if (!cleanAgentId || typeof localStorage === 'undefined') return;
  if (typeof threadId === 'string' && isEphemeralDraftId(threadId.trim())) return;
  const cleanThreadId =
    typeof threadId === 'string' && threadId.trim() ? threadId.trim() : null;
  try {
    const map = readAgentSelectedThreadMap();
    if (!cleanThreadId) {
      if (!(cleanAgentId in map)) return;
      delete map[cleanAgentId];
    } else {
      delete map[cleanAgentId];
      map[cleanAgentId] = cleanThreadId;
      const keys = Object.keys(map);
      if (keys.length > MAX_SAVED_AGENT_THREAD_SELECTIONS) {
        for (const staleKey of keys.slice(0, keys.length - MAX_SAVED_AGENT_THREAD_SELECTIONS)) {
          delete map[staleKey];
        }
      }
    }
    localStorage.setItem(AGENT_SELECTED_THREAD_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function pickPreferredAgentThread(
  summaries: ExtendedChatThread[],
  agentId: string,
  initialThreadId?: string | null
): ExtendedChatThread | undefined {
  if (summaries.length === 0) return undefined;
  if (initialThreadId && !isEphemeralDraftId(initialThreadId)) {
    const byInitial = summaries.find((s) => s.id === initialThreadId);
    if (byInitial) return byInitial;
  }
  const savedThreadId = readLastSelectedAgentThread(agentId);
  if (savedThreadId) {
    const bySaved = summaries.find((s) => s.id === savedThreadId);
    if (bySaved) return bySaved;
  }
  return (
    summaries.find(
      (s) => !isRoutineThreadSummary(s) && !isCampaignStageThreadSummary(s) && !s.sideChat
    ) ?? summaries[0]
  );
}

export const hydrateInitialChatState = (
  agentId?: string | null,
  initialThreadId?: string | null,
  options?: { embedded?: boolean; defaultProvider?: ChatProvider; workspaceId?: string | null }
): InitialChatHydration => {
  const summaries = readCachedChatSummaries(agentId);
  if ((options?.embedded && !agentId) || (!agentId && initialThreadId && isEphemeralDraftId(initialThreadId))) {
    return hydrateEmbeddedInitialChatState({ initialThreadId, summaries, defaultProvider: options?.defaultProvider, workspaceId: options?.workspaceId, readCachedThread });
  }
  const threadsMap: Record<string, ExtendedChatThread> = {};

  if (agentId) {
    const preferred = pickPreferredAgentThread(summaries, agentId, initialThreadId);
    const rawCached = preferred?.id ? readCachedThread(preferred.id) : null;
    const cached = threadMatchesAgentScope(rawCached, agentId) ? rawCached : null;
    if (cached) {
      threadsMap[cached.id] = cached;
      const leaf = createThreadLeaf(cached.id, cached.id);
      return { hydrated: true, summaries, threadsMap, grid: { threadIds: [cached.id], focusedThreadId: cached.id, root: leaf, focusedLeafId: leaf.id } };
    }
    return { hydrated: false, summaries, threadsMap, grid: { threadIds: [], focusedThreadId: null, root: null, focusedLeafId: null } };
  }

  const savedGrid = readCachedSavedGrid();
  if (initialThreadId) {
    const targetCached = readCachedThread(initialThreadId);
    if (targetCached) {
      const ids = savedGrid?.threadIds.includes(initialThreadId)
        ? savedGrid.threadIds
        : [initialThreadId];
      for (const tid of ids) {
        const cached = readCachedThread(tid);
        if (cached) threadsMap[cached.id] = cached;
      }
      const allowedSet = new Set(Object.keys(threadsMap));
      const root =
        savedGrid?.threadIds.includes(initialThreadId) && savedGrid.root
          ? validateAndPruneTree(savedGrid.root, { stripPickers: true, allowedThreadIds: allowedSet })
          : createThreadLeaf(initialThreadId);
      const validIds = getThreadIdsInTree(root);
      if (root && validIds.length > 0) {
        const focusedLeaf = findLeafByThreadId(root, initialThreadId) ?? getAllThreadLeaves(root)[0] ?? null;
        return {
          hydrated: true,
          summaries,
          threadsMap,
          grid: {
            threadIds: validIds,
            focusedThreadId: focusedLeaf?.threadId ?? initialThreadId,
            root,
            focusedLeafId: focusedLeaf?.id ?? null,
          },
        };
      }
    }
  } else if (savedGrid !== null) {
    if (savedGrid.threadIds.length === 0) {
      return {
        hydrated: true,
        summaries,
        threadsMap,
        grid: { threadIds: [], focusedThreadId: null, root: null, focusedLeafId: null },
      };
    }
    for (const tid of savedGrid.threadIds) {
      const cached = readCachedThread(tid);
      if (cached) threadsMap[cached.id] = cached;
    }
    const allowedSet = new Set(Object.keys(threadsMap));
    const root = savedGrid.root
      ? validateAndPruneTree(savedGrid.root, { stripPickers: true, allowedThreadIds: allowedSet })
      : buildTreeFromThreadIds(savedGrid.threadIds.filter((id) => allowedSet.has(id)));
    const validIds = getThreadIdsInTree(root);
    if (root && validIds.length > 0) {
      const focusedLeaf =
        (savedGrid.focusedLeafId ? findLeafById(root, savedGrid.focusedLeafId) : null) ??
        (savedGrid.focusedThreadId ? findLeafByThreadId(root, savedGrid.focusedThreadId) : null) ??
        getAllThreadLeaves(root)[0] ??
        null;
      return {
        hydrated: true,
        summaries,
        threadsMap,
        grid: {
          threadIds: validIds,
          focusedThreadId: focusedLeaf?.threadId ?? validIds[0],
          root,
          focusedLeafId: focusedLeaf?.id ?? null,
        },
      };
    }
  }

  return {
    hydrated: false,
    summaries,
    threadsMap,
    grid: { threadIds: [], focusedThreadId: null, root: null, focusedLeafId: null },
  };
};

export const sortAgentSummariesByTabOrder = (
  summaries: ExtendedChatThread[]
): ExtendedChatThread[] => {
  return [...summaries].sort((left, right) => {
    const leftOrder = (left as { tabOrder?: number }).tabOrder ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = (right as { tabOrder?: number }).tabOrder ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder;
  });
};

export const loadAgentTabOrder = (summaries: ExtendedChatThread[]): string[] => {
  const sorted = sortAgentSummariesByTabOrder(summaries);
  return sorted.map((thread) => thread.id).filter(Boolean);
};

const syncCachedSummariesForScope = (
  summaries: ExtendedChatThread[],
  agentId?: string | null
): void => {
  try {
    const raw = localStorage.getItem(CHAT_SUMMARIES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const existing = Array.isArray(parsed)
      ? parsed.filter((t): t is ExtendedChatThread => Boolean(t && t.id && !isEphemeralDraftId(t.id)))
      : [];
    const otherScopes = agentId
      ? existing.filter((t) => t.profileId !== agentId)
      : existing.filter((t) => Boolean(t.profileId));
    const compactSummaries = summaries
      .filter((t) => Boolean(t && t.id && !isEphemeralDraftId(t.id)))
      .map(toThreadSummary);
    const compactOthers = otherScopes.map(toThreadSummary);
    localStorage.setItem(
      CHAT_SUMMARIES_STORAGE_KEY,
      JSON.stringify([...compactSummaries, ...compactOthers])
    );
  } catch {}
};

export const loadChatSummariesWithFallback = async (
  agentId?: string | null
): Promise<ExtendedChatThread[]> => {
  let summaries: ExtendedChatThread[] = [];
  let ipcSucceeded = false;
  try {
    const hist = agentId
      ? await invokeCommand<{ summaries: ExtendedChatThread[] }>('list_agent_chat_summaries', { agentId })
      : await invokeCommand<{ summaries: ExtendedChatThread[] }>('list_chat_summaries');
    if (hist && Array.isArray(hist.summaries)) {
      summaries = hist.summaries.map(toThreadSummary);
      ipcSucceeded = true;
    }
  } catch (err) {
    console.warn('[ChatView] list_chat_summaries notice:', err);
  }

  if (ipcSucceeded) {
    syncCachedSummariesForScope(summaries, agentId);
    return summaries;
  }

  return readCachedChatSummaries(agentId);
};

export const loadSavedGrid = async (initialThreadId?: string | null): Promise<SavedGridState> => {
  let resolvedFromIpc: SavedGridState | null = null;
  let ipcSucceeded = false;
  try {
    const gridRes = await invokeCommand<{ grid: Record<string, unknown> | null }>('load_thread_grid');
    if (gridRes && typeof gridRes === 'object' && 'grid' in gridRes) {
      ipcSucceeded = true;
      resolvedFromIpc = resolveGridStateFromPayload(gridRes.grid);
    }
  } catch (err) {
    console.warn('[ChatView] load_thread_grid notice:', err);
  }

  const effectiveInitialThreadId =
    initialThreadId && !isEphemeralDraftId(initialThreadId) ? initialThreadId : null;

  if (effectiveInitialThreadId) {
    if (resolvedFromIpc && resolvedFromIpc.threadIds.includes(effectiveInitialThreadId)) {
      const leaf =
        findLeafByThreadId(resolvedFromIpc.root, effectiveInitialThreadId) ??
        getAllThreadLeaves(resolvedFromIpc.root)[0] ??
        null;
      return {
        ...resolvedFromIpc,
        focusedThreadId: effectiveInitialThreadId,
        focusedLeafId: leaf?.id ?? null,
      };
    }
    const cached = readCachedSavedGrid();
    if (!ipcSucceeded && cached && cached.threadIds.includes(effectiveInitialThreadId)) {
      const leaf =
        findLeafByThreadId(cached.root, effectiveInitialThreadId) ??
        getAllThreadLeaves(cached.root)[0] ??
        null;
      return {
        ...cached,
        focusedThreadId: effectiveInitialThreadId,
        focusedLeafId: leaf?.id ?? null,
      };
    }
    const singleLeaf = createThreadLeaf(effectiveInitialThreadId);
    return {
      threadIds: [effectiveInitialThreadId],
      focusedThreadId: effectiveInitialThreadId,
      root: singleLeaf,
      focusedLeafId: singleLeaf.id,
    };
  }

  if (ipcSucceeded) {
    const normalized: SavedGridState = resolvedFromIpc ?? {
      threadIds: [],
      focusedThreadId: null,
      root: null,
      focusedLeafId: null,
    };
    try {
      localStorage.setItem(
        CHAT_GRID_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 2,
          threadIds: normalized.threadIds,
          focusedThreadId: normalized.focusedThreadId,
          root: normalized.root,
          focusedLeafId: normalized.focusedLeafId,
        })
      );
    } catch {}
    return normalized;
  }

  return (
    readCachedSavedGrid() ?? {
      threadIds: [],
      focusedThreadId: null,
      root: null,
      focusedLeafId: null,
    }
  );
};

export interface LoadThreadOptions { tailLimit?: number; beforeIndex?: number; }

export const loadThreadWithFallback = async (
  tid: string,
  agentId?: string | null,
  options?: LoadThreadOptions
): Promise<ExtendedChatThread | null> => {
  if (isEphemeralDraftId(tid)) return null;
  try {
    const tailPayload: Record<string, unknown> = {};
    if (options?.tailLimit !== undefined) tailPayload.tailLimit = options.tailLimit;
    if (options?.beforeIndex !== undefined) tailPayload.beforeIndex = options.beforeIndex;
    const t = agentId
      ? await invokeCommand<ExtendedChatThread | null>('load_agent_chat_thread', { agentId, threadId: tid, ...tailPayload })
      : await invokeCommand<ExtendedChatThread | null>('load_chat_thread', { threadId: tid, ...tailPayload });
    if (t === null) {
      return null;
    }
    if (t && t.id) {
      return threadMatchesAgentScope(t, agentId) ? normalizeLoadedThread(t) : null;
    }
  } catch {
    // Fall back to localStorage if IPC fails or thread is offline
  }
  const cached = readCachedThread(tid);
  return threadMatchesAgentScope(cached, agentId) ? cached : null;
};

export interface UseChatGridPersistenceOptions {
  agentId?: string | null;
  workspaceId?: string | null;
  embedded?: boolean;
  draftConfig: ChatDraftConfig;
  threadsMap: Record<string, ExtendedChatThread>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  knownThreadsList: ExtendedChatThread[];
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  attachmentsMapRef: MutableRefObject<Record<string, ChatAttachment[]>>;
  writeAttachments: (threadId: string, attachments: ChatAttachment[]) => void;
  isMountedRef: MutableRefObject<boolean>;
  initialGrid?: SavedGridState | null;
}

export function useChatGridPersistence({
  agentId,
  workspaceId,
  embedded = false,
  draftConfig,
  threadsMap,
  setThreadsMap,
  knownThreadsList,
  setKnownThreadsList: _setKnownThreadsList,
  threadWithResolvedBinding,
  attachmentsMapRef,
  writeAttachments,
  isMountedRef: _isMountedRef,
  initialGrid,
}: UseChatGridPersistenceOptions) {
  const initialRoot =
    initialGrid?.root ?? buildTreeFromThreadIds(initialGrid?.threadIds ?? []);
  const initialFocusedLeafId = (() => {
    if (!initialRoot) return null;
    if (initialGrid?.focusedLeafId && findLeafById(initialRoot, initialGrid.focusedLeafId)) {
      return initialGrid.focusedLeafId;
    }
    if (initialGrid?.focusedThreadId) {
      const byThread = findLeafByThreadId(initialRoot, initialGrid.focusedThreadId);
      if (byThread) return byThread.id;
    }
    return getAllThreadLeaves(initialRoot)[0]?.id ?? null;
  })();

  const [splitTree, setSplitTreeState] = useState<ThreadSplitNode | null>(initialRoot);
  const [focusedLeafId, setFocusedLeafIdState] = useState<string | null>(initialFocusedLeafId);
  const [maximizedLeafId, setMaximizedLeafIdState] = useState<string | null>(null);

  const splitTreeRef = useRef<ThreadSplitNode | null>(splitTree);
  splitTreeRef.current = splitTree;
  const focusedLeafIdRef = useRef<string | null>(focusedLeafId);
  focusedLeafIdRef.current = focusedLeafId;
  const maximizedLeafIdRef = useRef<string | null>(maximizedLeafId);
  maximizedLeafIdRef.current = maximizedLeafId;
  const saveGridTimerRef = useRef<number | null>(null);
  const pendingGridPayloadRef = useRef<Record<string, unknown> | null>(null);
  useEffect(() => () => {
    if (saveGridTimerRef.current !== null && typeof window !== 'undefined') window.clearTimeout(saveGridTimerRef.current);
  }, []);

  const gridThreadIds = useMemo(() => getThreadIdsInTree(splitTree), [splitTree]);

  const focusedThreadId = useMemo(() => {
    if (!splitTree) return null;
    const leaf = focusedLeafId ? findLeafById(splitTree, focusedLeafId) : null;
    if (leaf) return leaf.threadId;
    return getThreadIdsInTree(splitTree)[0] ?? null;
  }, [splitTree, focusedLeafId]);

  useEffect(() => {
    if (agentId || embedded) return;
    const persistedIds = gridThreadIds.filter((id) => !isEphemeralDraftId(id));
    const persistedFocused = isEphemeralDraftId(focusedThreadId) ? null : focusedThreadId;
    emitThreadGridChanged(persistedIds, persistedFocused, gridThreadIds.length);
  }, [agentId, embedded, gridThreadIds, focusedThreadId]);

  const persistAgentTabOrder = async (ids: string[]) => {
    if (!agentId) return;
    const threadIds = [...new Set(ids.filter((id) => Boolean(id) && !isEphemeralDraftId(id)))].slice(0, 512);
    if (threadIds.length === 0) return;
    try {
      await invokeCommand('reorder_agent_chat_tabs', {
        supportedSchemaVersion: 1,
        agentId,
        threadIds,
      });
    } catch (err) {
      console.warn('[ChatView] reorder_agent_chat_tabs notice:', err);
    }
  };

  const persistGrid = useCallback(
    async (
      treeOrIds: ThreadSplitNode | null | string[],
      focusedThreadOrLeafId: string | null
    ) => {
      if (embedded) return;
      if (agentId) {
        const ids = Array.isArray(treeOrIds) ? treeOrIds : getThreadIdsInTree(treeOrIds);
        await persistAgentTabOrder(ids);
        return;
      }
      const rawTree = Array.isArray(treeOrIds)
        ? buildTreeFromThreadIds(treeOrIds)
        : treeOrIds;
      const rawIds = getThreadIdsInTree(rawTree);
      const hadEphemeralDraft = rawIds.some((id) => isEphemeralDraftId(id));
      const persistedTree = validateAndPruneTree(rawTree, {
        stripPickers: true,
        excludeThreadId: isEphemeralDraftId,
      });
      const ids = getThreadIdsInTree(persistedTree);
      // Opening or sitting on an unsent ephemeral draft must never overwrite the
      // previously persisted grid with an empty layout.
      if (hadEphemeralDraft && ids.length === 0) {
        return;
      }
      const leafById = focusedThreadOrLeafId
        ? findLeafById(persistedTree, focusedThreadOrLeafId)
        : null;
      const leafByThread = focusedThreadOrLeafId
        ? findLeafByThreadId(persistedTree, focusedThreadOrLeafId)
        : null;
      const resolvedLeaf =
        leafById ?? leafByThread ?? getAllThreadLeaves(persistedTree)[0] ?? null;
      const focused = resolvedLeaf?.threadId ?? ids[0] ?? null;
      const resolvedLeafId = resolvedLeaf?.id ?? null;

      const baseGrid = { schemaVersion: 2, threadIds: ids, focusedThreadId: focused, root: persistedTree, focusedLeafId: resolvedLeafId };
      try { localStorage.setItem(CHAT_GRID_STORAGE_KEY, JSON.stringify(baseGrid)); } catch {}
      const gridPayload = { ...baseGrid, focusedThreadId: focused ?? '11111111-1111-4111-8111-111111111111' };
      pendingGridPayloadRef.current = gridPayload;
      if (typeof window !== 'undefined') {
        if (saveGridTimerRef.current !== null) window.clearTimeout(saveGridTimerRef.current);
        saveGridTimerRef.current = window.setTimeout(() => {
          saveGridTimerRef.current = null;
          const latest = pendingGridPayloadRef.current;
          pendingGridPayloadRef.current = null;
          if (latest) void invokeCommand<void>('save_thread_grid', { grid: latest }).catch((err) => console.warn('[ChatView] save_thread_grid notice:', err));
        }, 120);
      } else {
        try { await invokeCommand<void>('save_thread_grid', { grid: gridPayload }); } catch (err) { console.warn('[ChatView] save_thread_grid notice:', err); }
      }
      await persistAgentTabOrder(ids);
    },
    [agentId]
  );

  const commitSplitState = useCallback(
    (
      nextTree: ThreadSplitNode | null,
      preferredLeafId: string | null,
      options: { persist?: boolean; clearMaximize?: boolean } = {}
    ) => {
      const leaves = getAllThreadLeaves(nextTree);
      const resolvedLeaf =
        (preferredLeafId ? findLeafById(nextTree, preferredLeafId) : null) ??
        leaves[0] ??
        null;
      const nextLeafId = resolvedLeaf?.id ?? null;

      splitTreeRef.current = nextTree;
      setSplitTreeState(nextTree);
      focusedLeafIdRef.current = nextLeafId;
      setFocusedLeafIdState(nextLeafId);

      const currentMax = maximizedLeafIdRef.current;
      if (
        options.clearMaximize ||
        leaves.length <= 1 ||
        (currentMax && !findLeafById(nextTree, currentMax))
      ) {
        maximizedLeafIdRef.current = null;
        setMaximizedLeafIdState(null);
      }

      if (options.persist !== false) {
        void persistGrid(nextTree, nextLeafId);
      }
    },
    [persistGrid]
  );

  const setGridThreadIds = useCallback(
    (idsOrUpdater: SetStateAction<string[]>) => {
      const currentIds = getThreadIdsInTree(splitTreeRef.current);
      const nextIds =
        typeof idsOrUpdater === 'function' ? idsOrUpdater(currentIds) : idsOrUpdater;
      const nextTree = buildTreeFromThreadIds(nextIds);
      const currentFocusedThread =
        focusedLeafIdRef.current && splitTreeRef.current
          ? findLeafById(splitTreeRef.current, focusedLeafIdRef.current)?.threadId ?? null
          : null;
      const nextFocusedLeaf =
        (currentFocusedThread ? findLeafByThreadId(nextTree, currentFocusedThread) : null) ??
        getAllThreadLeaves(nextTree)[0] ??
        null;
      splitTreeRef.current = nextTree;
      setSplitTreeState(nextTree);
      focusedLeafIdRef.current = nextFocusedLeaf?.id ?? null;
      setFocusedLeafIdState(nextFocusedLeaf?.id ?? null);
      if (getAllThreadLeaves(nextTree).length <= 1) {
        maximizedLeafIdRef.current = null;
        setMaximizedLeafIdState(null);
      }
    },
    []
  );

  const setFocusedThreadId = useCallback((nextThreadId: SetStateAction<string | null>) => {
    const currentTree = splitTreeRef.current;
    const currentFocusedThread =
      focusedLeafIdRef.current && currentTree
        ? findLeafById(currentTree, focusedLeafIdRef.current)?.threadId ?? null
        : null;
    const resolvedThreadId =
      typeof nextThreadId === 'function' ? nextThreadId(currentFocusedThread) : nextThreadId;
    if (!currentTree || !resolvedThreadId) {
      focusedLeafIdRef.current = null;
      setFocusedLeafIdState(null);
      return;
    }
    const matchingLeaf = findLeafByThreadId(currentTree, resolvedThreadId);
    const fallbackLeaf = matchingLeaf ?? getAllThreadLeaves(currentTree)[0] ?? null;
    focusedLeafIdRef.current = fallbackLeaf?.id ?? null;
    setFocusedLeafIdState(fallbackLeaf?.id ?? null);
  }, []);

  const handleFocusLeaf = useCallback(
    (leafId: string) => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) return;
      const target = findLeafById(currentTree, leafId);
      if (!target) return;
      if (focusedLeafIdRef.current === leafId) return;
      focusedLeafIdRef.current = leafId;
      setFocusedLeafIdState(leafId);
      if (target.threadId && !isEphemeralDraftId(target.threadId)) {
        void persistGrid(currentTree, leafId);
      }
    },
    [persistGrid]
  );

  const handleSplitLeaf = useCallback(
    (
      targetLeafId: string,
      axis: ThreadSplitAxis,
      initialThreadId: string | null = null
    ): string | null => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) {
        const root = createThreadLeaf(initialThreadId);
        commitSplitState(root, root.id, {
          clearMaximize: true,
          persist: initialThreadId !== null,
        });
        return root.id;
      }
      const split = splitThreadLeaf(currentTree, targetLeafId, initialThreadId, axis, 'after');
      if (!split) return null;
      commitSplitState(split.root, split.newLeafId, {
        clearMaximize: true,
        persist: initialThreadId !== null,
      });
      return split.newLeafId;
    },
    [commitSplitState]
  );

  const handleOpenThreadInSplit = useCallback(
    (threadId: string, axis: ThreadSplitAxis): string | null => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) {
        const root = createThreadLeaf(threadId);
        commitSplitState(root, root.id, { clearMaximize: true, persist: true });
        return root.id;
      }

      const targetLeafId =
        focusedLeafIdRef.current ?? getAllThreadLeaves(currentTree)[0]?.id ?? null;
      const targetLeaf = targetLeafId ? findLeafById(currentTree, targetLeafId) : null;

      if (targetLeaf && targetLeaf.threadId === null) {
        const existing = findLeafByThreadId(currentTree, threadId);
        if (existing) {
          const withoutPicker = removeThreadLeaf(currentTree, targetLeaf.id);
          commitSplitState(withoutPicker, existing.id, { clearMaximize: true, persist: true });
          return existing.id;
        }
        const replaced = replaceLeafThread(currentTree, targetLeaf.id, threadId);
        commitSplitState(replaced, targetLeaf.id, { clearMaximize: true, persist: true });
        return targetLeaf.id;
      }

      const existing = findLeafByThreadId(currentTree, threadId);
      if (existing && (!targetLeaf || existing.id === targetLeaf.id)) {
        commitSplitState(currentTree, existing.id, { clearMaximize: true, persist: true });
        return existing.id;
      }

      if (!targetLeaf) return null;
      const split = splitThreadLeaf(currentTree, targetLeaf.id, threadId, axis, 'after');
      if (!split) {
        if (existing) {
          commitSplitState(currentTree, existing.id, { clearMaximize: true, persist: true });
          return existing.id;
        }
        return null;
      }
      commitSplitState(split.root, split.newLeafId, { clearMaximize: true, persist: true });
      return split.newLeafId;
    },
    [commitSplitState]
  );

  const handleAssignThreadToLeaf = useCallback(
    (leafId: string, threadId: string) => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) {
        const root = createThreadLeaf(threadId);
        commitSplitState(root, root.id, { clearMaximize: true, persist: true });
        return;
      }
      const target = findLeafById(currentTree, leafId);
      if (!target) return;
      const existing = findLeafByThreadId(currentTree, threadId);
      if (existing && existing.id !== leafId && target.threadId === null) {
        const withoutPicker = removeThreadLeaf(currentTree, leafId);
        commitSplitState(withoutPicker, existing.id, { clearMaximize: true, persist: true });
        return;
      }
      const nextTree = replaceLeafThread(currentTree, leafId, threadId);
      commitSplitState(nextTree, leafId, { clearMaximize: true, persist: true });
    },
    [commitSplitState]
  );

  const handleResizeSplit = useCallback(
    (
      splitId: string,
      dividerIndex: number,
      deltaRatio: number,
      baselineTree?: ThreadSplitNode | null
    ) => {
      const base = baselineTree ?? splitTreeRef.current;
      if (!base) return;
      const nextTree = updateThreadSplitRatios(base, splitId, dividerIndex, deltaRatio, 0.2);
      splitTreeRef.current = nextTree;
      setSplitTreeState(nextTree);
    },
    []
  );

  const handleCommitSplitLayout = useCallback(() => {
    void persistGrid(splitTreeRef.current, focusedLeafIdRef.current);
  }, [persistGrid]);

  const handleEqualizePanes = useCallback(() => {
    const currentTree = splitTreeRef.current;
    if (!currentTree) return;
    const nextTree = equalizeThreadSplits(currentTree);
    commitSplitState(nextTree, focusedLeafIdRef.current, { persist: true });
  }, [commitSplitState]);

  const handleSwapPane = useCallback(
    (leafId: string, direction: -1 | 1 = 1) => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) return;
      const nextTree = swapAdjacentThreadLeaf(currentTree, leafId, direction);
      commitSplitState(nextTree, leafId, { persist: true });
    },
    [commitSplitState]
  );

  const handleToggleMaximizePane = useCallback((leafId: string) => {
    const currentTree = splitTreeRef.current;
    if (!currentTree || getAllThreadLeaves(currentTree).length <= 1) {
      maximizedLeafIdRef.current = null;
      setMaximizedLeafIdState(null);
      return;
    }
    const nextMax = maximizedLeafIdRef.current === leafId ? null : leafId;
    maximizedLeafIdRef.current = nextMax;
    setMaximizedLeafIdState(nextMax);
    if (nextMax && focusedLeafIdRef.current !== leafId) {
      focusedLeafIdRef.current = leafId;
      setFocusedLeafIdState(leafId);
    }
  }, []);

  const handleCloseLeaf = useCallback(
    (leafId: string) => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) return;
      const closingLeaf = findLeafById(currentTree, leafId);
      if (!closingLeaf) return;

      if (closingLeaf.threadId) {
        const tid = closingLeaf.threadId;
        for (const item of attachmentsMapRef.current[tid] || []) {
          void invokeCommand('release_chat_attachment', {
            threadId: tid,
            resourceId: item.resourceId,
          });
        }
        writeAttachments(tid, []);
        if (isEphemeralDraftId(tid)) {
          setThreadsMap((prev) => {
            if (!(tid in prev)) return prev;
            const next = { ...prev };
            delete next[tid];
            return next;
          });
        }
      }

      const leaves = getAllThreadLeaves(currentTree);
      const closingIdx = leaves.findIndex((leaf) => leaf.id === leafId);
      const fallbackLeaf =
        leaves[closingIdx - 1] ?? leaves[closingIdx + 1] ?? null;
      const preferredFocus =
        focusedLeafIdRef.current === leafId
          ? fallbackLeaf?.id ?? null
          : focusedLeafIdRef.current;

      const nextTree = removeThreadLeaf(currentTree, leafId);
      commitSplitState(nextTree, preferredFocus, {
        clearMaximize: maximizedLeafIdRef.current === leafId,
        persist: true,
      });
    },
    [attachmentsMapRef, writeAttachments, commitSplitState]
  );

  const handleClosePane = useCallback(
    (threadId: string) => {
      const currentTree = splitTreeRef.current;
      if (!currentTree) return;
      const targetLeaf =
        findLeafByThreadId(currentTree, threadId) ?? findLeafById(currentTree, threadId);
      if (!targetLeaf) return;
      handleCloseLeaf(targetLeaf.id);
    },
    [handleCloseLeaf]
  );

  const handleDropThreadOnLeaf = useCallback(
    (targetLeafId: string, droppedThreadId: string, zone: ThreadSplitDropZone) => {
      const res = moveThreadLeafToZone(
        splitTreeRef.current,
        droppedThreadId,
        targetLeafId,
        zone
      );
      if (!res) return;
      commitSplitState(res.root, res.activeLeafId, {
        clearMaximize: true,
        persist: true,
      });
    },
    [commitSplitState]
  );

  const handleDropThread = useCallback(
    (
      targetThreadId: string,
      droppedThreadId: string,
      position: 'before' | 'replace' | 'after'
    ) => {
      const currentTree = splitTreeRef.current;
      const targetLeaf =
        findLeafByThreadId(currentTree, targetThreadId) ??
        findLeafById(currentTree, targetThreadId);
      if (!targetLeaf) return;
      const zone: ThreadSplitDropZone =
        position === 'before' ? 'left' : position === 'after' ? 'right' : 'replace';
      handleDropThreadOnLeaf(targetLeaf.id, droppedThreadId, zone);
    },
    [handleDropThreadOnLeaf]
  );

  const handleToggleSplit = useCallback(async () => {
    const currentTree = splitTreeRef.current;
    const leaves = getAllThreadLeaves(currentTree);
    if (leaves.length > 1) {
      const focused =
        (focusedLeafIdRef.current ? findLeafById(currentTree, focusedLeafIdRef.current) : null) ??
        leaves[0];
      const nextTree = focused?.threadId ? createThreadLeaf(focused.threadId, focused.id) : null;
      commitSplitState(nextTree, nextTree?.id ?? null, { clearMaximize: true, persist: true });
      return;
    }

    const singleLeaf = leaves[0];
    if (!singleLeaf) return;

    const currentThreadIds = getThreadIdsInTree(currentTree);
    const existingCandidate = knownThreadsList.find((t) => !currentThreadIds.includes(t.id));
    if (existingCandidate) {
      handleSplitLeaf(singleLeaf.id, 'vertical', existingCandidate.id);
      return;
    }

    const draftThread = buildEphemeralDraftThread({
      agentId,
      workspaceId: workspaceId ?? null,
      draftConfig,
    });
    const boundThread = threadWithResolvedBinding(draftThread);
    const split = splitThreadLeaf(
      splitTreeRef.current ?? createThreadLeaf(singleLeaf.threadId, singleLeaf.id),
      singleLeaf.id,
      boundThread.id,
      'vertical',
      'after'
    );
    const nextTree = split?.root ?? createThreadLeaf(boundThread.id);
    const nextGridIds = getThreadIdsInTree(nextTree);
    setThreadsMap((prev) => {
      const { [boundThread.id]: _reordered, ...rest } = prev;
      const updated = { ...rest, [boundThread.id]: boundThread };
      const protectedIds = [...nextGridIds, boundThread.id];
      return pruneThreadsMapLru(updated, protectedIds);
    });
    commitSplitState(nextTree, focusedLeafIdRef.current ?? singleLeaf.id, {
      clearMaximize: true,
      persist: false,
    });
  }, [
    agentId,
    workspaceId,
    draftConfig,
    knownThreadsList,
    threadWithResolvedBinding,
    setThreadsMap,
    commitSplitState,
    handleSplitLeaf,
  ]);

  const lastPersistedThreadsRef = useRef<Record<string, ExtendedChatThread>>({});
  const dirtyThreadIdsRef = useRef<Set<string>>(new Set());
  const latestThreadsMapRef = useRef<Record<string, ExtendedChatThread>>(threadsMap);
  latestThreadsMapRef.current = threadsMap;

  useEffect(() => {
    const prev = lastPersistedThreadsRef.current;
    prunePersistedThreadsCache(prev, threadsMap, dirtyThreadIdsRef.current);
    for (const [id, thread] of Object.entries(threadsMap)) {
      if (id && !isEphemeralDraftId(id) && thread && prev[id] !== thread) {
        dirtyThreadIdsRef.current.add(id);
      }
    }
    if (dirtyThreadIdsRef.current.size === 0) return;

    const flushDirty = () => {
      const pending = Array.from(dirtyThreadIdsRef.current);
      if (pending.length === 0) return;
      const current = latestThreadsMapRef.current;
      const nextPersisted = { ...lastPersistedThreadsRef.current };
      prunePersistedThreadsCache(nextPersisted, current, dirtyThreadIdsRef.current);
      for (const id of pending) {
        if (isEphemeralDraftId(id)) {
          dirtyThreadIdsRef.current.delete(id);
          continue;
        }
        const thread = current[id];
        if (!thread) {
          delete nextPersisted[id];
          dirtyThreadIdsRef.current.delete(id);
          continue;
        }
        const isStreamingTurn =
          thread.status === 'running' ||
          (Array.isArray(thread.items) && thread.items.some((it) => Boolean(it?.streaming)));
        // Defer mid-turn streaming writes until the turn settles so 350ms deltas never
        // block the UI thread with synchronous JSON.stringify + localStorage writes.
        if (isStreamingTurn && nextPersisted[id] !== undefined) {
          continue;
        }
        dirtyThreadIdsRef.current.delete(id);
        try {
          const stub = toLocalHydrationStub(thread);
          localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}${id}`, JSON.stringify(stub));
          nextPersisted[id] = thread;
        } catch {}
      }
      lastPersistedThreadsRef.current = nextPersisted;
    };

    const timer = window.setTimeout(flushDirty, THREAD_LOCAL_PERSIST_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [threadsMap]);

  useEffect(() => {
    return () => {
      const pending = Array.from(dirtyThreadIdsRef.current);
      dirtyThreadIdsRef.current.clear();
      const current = latestThreadsMapRef.current;
      lastPersistedThreadsRef.current = {};
      if (pending.length === 0) return;
      for (const id of pending) {
        if (isEphemeralDraftId(id)) continue;
        const thread = current[id];
        if (!thread) continue;
        try {
          const stub = toLocalHydrationStub(thread);
          localStorage.setItem(`${CHAT_THREAD_STORAGE_PREFIX}${id}`, JSON.stringify(stub));
        } catch {}
      }
    };
  }, []);

  useEffect(() => {
    if (knownThreadsList.length > 0) {
      syncCachedSummariesForScope(knownThreadsList, agentId);
    }
  }, [knownThreadsList, agentId]);

  return {
    splitTree,
    splitTreeRef,
    focusedLeafId,
    focusedLeafIdRef,
    maximizedLeafId,
    gridThreadIds,
    setGridThreadIds,
    focusedThreadId,
    setFocusedThreadId,
    commitSplitState,
    persistGrid,
    persistAgentTabOrder,
    handleFocusLeaf,
    handleSplitLeaf,
    handleOpenThreadInSplit,
    handleAssignThreadToLeaf,
    handleResizeSplit,
    handleCommitSplitLayout,
    handleEqualizePanes,
    handleSwapPane,
    handleToggleMaximizePane,
    handleToggleSplit,
    handleDropThreadOnLeaf,
    handleDropThread,
    handleCloseLeaf,
    handleClosePane,
  };
}
