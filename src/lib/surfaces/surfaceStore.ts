/**
 * Per-thread UI state store (pinned surfaces, active pinned tab, expanded surface)
 * and pure transcript supersede home resolution for Kite Inline Interactive Surfaces.
 */

import { useCallback, useEffect, useState } from 'react';

export interface ThreadSurfaceUiState {
  pinnedIds: string[];
  activePinnedId: string | null;
  expandedId: string | null;
}

const DEFAULT_THREAD_STATE: ThreadSurfaceUiState = {
  pinnedIds: [],
  activePinnedId: null,
  expandedId: null,
};

const STORAGE_PREFIX = 'kite.surfacePins.';

const memoryStore = new Map<string, ThreadSurfaceUiState>();
const listenersByThread = new Map<string, Set<() => void>>();

function storageKey(threadId: string): string {
  return `${STORAGE_PREFIX}${threadId}`;
}

function readPersistedPins(threadId: string): { pinnedIds: string[]; activePinnedId: string | null } {
  if (!threadId || typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return { pinnedIds: [], activePinnedId: null };
  }
  try {
    const raw = window.localStorage.getItem(storageKey(threadId));
    if (!raw) return { pinnedIds: [], activePinnedId: null };
    const parsed = JSON.parse(raw) as { pinnedIds?: unknown; activePinnedId?: unknown };
    const pinnedIds = Array.isArray(parsed.pinnedIds)
      ? parsed.pinnedIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const activePinnedId =
      typeof parsed.activePinnedId === 'string' && pinnedIds.includes(parsed.activePinnedId)
        ? parsed.activePinnedId
        : pinnedIds[0] ?? null;
    return { pinnedIds, activePinnedId };
  } catch (err) {
    console.warn(`[SurfaceStore] Failed reading pinned surfaces for thread ${threadId}:`, err);
    return { pinnedIds: [], activePinnedId: null };
  }
}

function writePersistedPins(threadId: string, state: ThreadSurfaceUiState): void {
  if (!threadId || typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    if (state.pinnedIds.length === 0) {
      window.localStorage.removeItem(storageKey(threadId));
    } else {
      window.localStorage.setItem(
        storageKey(threadId),
        JSON.stringify({
          pinnedIds: state.pinnedIds,
          activePinnedId: state.activePinnedId,
        })
      );
    }
  } catch (err) {
    console.warn(`[SurfaceStore] Failed persisting pinned surfaces for thread ${threadId}:`, err);
  }
}

function notifyThread(threadId: string): void {
  const set = listenersByThread.get(threadId);
  if (!set) return;
  for (const fn of set) fn();
}

function getOrLoadState(threadId: string): ThreadSurfaceUiState {
  const key = threadId.trim();
  if (!key) return DEFAULT_THREAD_STATE;
  const existing = memoryStore.get(key);
  if (existing) return existing;
  const persisted = readPersistedPins(key);
  const loaded: ThreadSurfaceUiState = {
    pinnedIds: persisted.pinnedIds,
    activePinnedId: persisted.activePinnedId,
    expandedId: null,
  };
  memoryStore.set(key, loaded);
  return loaded;
}

function updateState(
  threadId: string,
  updater: (prev: ThreadSurfaceUiState) => ThreadSurfaceUiState,
  persist: boolean
): ThreadSurfaceUiState {
  const key = threadId.trim();
  if (!key) return DEFAULT_THREAD_STATE;
  const prev = getOrLoadState(key);
  const next = updater(prev);
  memoryStore.set(key, next);
  if (persist) {
    writePersistedPins(key, next);
  }
  notifyThread(key);
  return next;
}

export function getThreadSurfaceUiState(threadId: string): ThreadSurfaceUiState {
  return getOrLoadState(threadId);
}

export function pinThreadSurface(threadId: string, surfaceId: string): ThreadSurfaceUiState {
  const id = surfaceId.trim();
  if (!id) return getOrLoadState(threadId);
  return updateState(
    threadId,
    (prev) => {
      const pinnedIds = prev.pinnedIds.includes(id) ? prev.pinnedIds : [...prev.pinnedIds, id];
      return {
        ...prev,
        pinnedIds,
        activePinnedId: id,
      };
    },
    true
  );
}

export function unpinThreadSurface(threadId: string, surfaceId: string): ThreadSurfaceUiState {
  const id = surfaceId.trim();
  if (!id) return getOrLoadState(threadId);
  return updateState(
    threadId,
    (prev) => {
      const pinnedIds = prev.pinnedIds.filter((item) => item !== id);
      const activePinnedId =
        prev.activePinnedId === id ? pinnedIds[pinnedIds.length - 1] ?? null : prev.activePinnedId;
      return {
        ...prev,
        pinnedIds,
        activePinnedId,
      };
    },
    true
  );
}

export function selectPinnedThreadSurface(threadId: string, surfaceId: string): ThreadSurfaceUiState {
  const id = surfaceId.trim();
  return updateState(
    threadId,
    (prev) => ({
      ...prev,
      activePinnedId: prev.pinnedIds.includes(id) ? id : prev.activePinnedId,
    }),
    true
  );
}

export function expandThreadSurface(threadId: string, surfaceId: string): ThreadSurfaceUiState {
  const id = surfaceId.trim();
  if (!id) return getOrLoadState(threadId);
  return updateState(
    threadId,
    (prev) => ({
      ...prev,
      expandedId: id,
    }),
    false
  );
}

export function collapseThreadSurface(threadId: string): ThreadSurfaceUiState {
  return updateState(
    threadId,
    (prev) => ({
      ...prev,
      expandedId: null,
    }),
    false
  );
}

/** Clears the in-memory store cache (useful in unit tests). */
export function resetSurfaceStoreCache(): void {
  memoryStore.clear();
  listenersByThread.clear();
}

export interface UseThreadSurfaceUiApi extends ThreadSurfaceUiState {
  pinSurface: (surfaceId: string) => void;
  unpinSurface: (surfaceId: string) => void;
  selectPinnedSurface: (surfaceId: string) => void;
  expandSurface: (surfaceId: string) => void;
  collapseSurface: () => void;
  isPinned: (surfaceId: string) => boolean;
  isExpanded: (surfaceId: string) => boolean;
}

/** React hook managing per-thread pinned and expanded inline surfaces. */
export function useThreadSurfaceUi(threadId: string): UseThreadSurfaceUiApi {
  const normalizedId = threadId.trim();
  const [state, setState] = useState<ThreadSurfaceUiState>(() => getOrLoadState(normalizedId));

  useEffect(() => {
    setState(getOrLoadState(normalizedId));
    if (!normalizedId) return;

    let set = listenersByThread.get(normalizedId);
    if (!set) {
      set = new Set();
      listenersByThread.set(normalizedId, set);
    }
    const onChange = () => setState(getOrLoadState(normalizedId));
    set.add(onChange);
    return () => {
      set?.delete(onChange);
      if (set && set.size === 0) {
        listenersByThread.delete(normalizedId);
      }
    };
  }, [normalizedId]);

  const pinSurface = useCallback(
    (surfaceId: string) => {
      pinThreadSurface(normalizedId, surfaceId);
    },
    [normalizedId]
  );

  const unpinSurface = useCallback(
    (surfaceId: string) => {
      unpinThreadSurface(normalizedId, surfaceId);
    },
    [normalizedId]
  );

  const selectPinnedSurface = useCallback(
    (surfaceId: string) => {
      selectPinnedThreadSurface(normalizedId, surfaceId);
    },
    [normalizedId]
  );

  const expandSurface = useCallback(
    (surfaceId: string) => {
      expandThreadSurface(normalizedId, surfaceId);
    },
    [normalizedId]
  );

  const collapseSurface = useCallback(() => {
    collapseThreadSurface(normalizedId);
  }, [normalizedId]);

  const isPinned = useCallback(
    (surfaceId: string) => state.pinnedIds.includes(surfaceId),
    [state.pinnedIds]
  );

  const isExpanded = useCallback(
    (surfaceId: string) => state.expandedId === surfaceId,
    [state.expandedId]
  );

  return {
    pinnedIds: state.pinnedIds,
    activePinnedId: state.activePinnedId,
    expandedId: state.expandedId,
    pinSurface,
    unpinSurface,
    selectPinnedSurface,
    expandSurface,
    collapseSurface,
    isPinned,
    isExpanded,
  };
}

// ---------------------------------------------------------------------------
// Transcript Supersede Home Resolution
// ---------------------------------------------------------------------------

export interface TranscriptItemLike {
  kind?: string;
  toolName?: string | null;
  title?: string | null;
  detail?: string | null;
  text?: string | null;
  status?: string | null;
  exitCode?: number | null;
  createdAtUnixMs?: number | null;
}

export interface LiveShowViewTimestampLike {
  pane: string;
  at?: number;
  updatedAt?: number;
}

/** Matches a spilled ACP `kite_show` tool item (missing inline pane/JSON) to its persisted live view. */
export function matchLiveViewForSpilledItem<T extends LiveShowViewTimestampLike>(
  itemCreatedAt: number | null | undefined,
  liveViews: readonly T[] | undefined
): T | null {
  if (!liveViews || liveViews.length === 0) return null;
  if (liveViews.length === 1) return liveViews[0]!;
  if (typeof itemCreatedAt === 'number' && itemCreatedAt > 0) {
    let best: T | null = null;
    let bestDelta = Infinity;
    for (const view of liveViews) {
      const ts = Math.max(view.updatedAt ?? 0, view.at ?? 0);
      if (ts <= 0) continue;
      const delta = Math.abs(ts - itemCreatedAt);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = view;
      }
    }
    if (best && bestDelta <= 120_000) return best;
  }
  return liveViews[0] ?? null;
}

export interface TranscriptSurfaceHome {
  isHome: boolean;
  latestItemIndex: number;
  pane: string;
  versionHint: number;
}

const STRICT_KITE_SHOW_TOOL_RE = /(?:^|[._:/\-\s·])kite_show$/i;
const STRICT_KITE_SHOW_CMD_RE =
  /^(?:(?:"[^"]*[\\/])?kite(?:\.exe)?"?)\s+(?:show\b|dispatch\s+agent\s+show\b)/i;

function parseJsonObject(raw?: string | null): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (err) {
    console.warn('[SurfaceStore] Ignoring non-JSON tool detail while resolving surface homes:', err);
  }
  return null;
}

function isFailedItem(item: TranscriptItemLike): boolean {
  const status = (item.status ?? '').trim().toLowerCase();
  if (
    status === 'failed' ||
    status === 'error' ||
    status === 'denied' ||
    status === 'canceled' ||
    status === 'cancelled'
  ) {
    return true;
  }
  if (typeof item.exitCode === 'number' && item.exitCode !== 0) {
    return true;
  }
  return false;
}

function extractSurfacePane(
  item: TranscriptItemLike,
  liveViews?: readonly LiveShowViewTimestampLike[]
): string | null {
  if (item.kind !== 'tool' && item.kind !== 'command') return null;
  if (isFailedItem(item)) return null;

  let isShow = false;
  if (item.kind === 'tool') {
    const toolName = (item.toolName ?? '').trim();
    if (toolName) {
      isShow = STRICT_KITE_SHOW_TOOL_RE.test(toolName);
      if (!isShow && toolName.toLowerCase() === 'call_mcp_tool') {
        const outer = parseJsonObject(item.detail);
        const inner =
          typeof outer?.ToolName === 'string'
            ? outer.ToolName
            : typeof outer?.toolName === 'string'
              ? outer.toolName
              : '';
        isShow = inner.trim()
          ? STRICT_KITE_SHOW_TOOL_RE.test(inner.trim())
          : STRICT_KITE_SHOW_TOOL_RE.test((item.title ?? '').trim());
      }
    } else {
      isShow = STRICT_KITE_SHOW_TOOL_RE.test((item.title ?? '').trim());
    }
  } else {
    isShow = STRICT_KITE_SHOW_CMD_RE.test((item.title ?? item.detail ?? '').trim());
  }

  if (!isShow) return null;

  const rawDetail = parseJsonObject(item.detail);
  const rawText = parseJsonObject(item.text);
  const textView =
    rawText?.view && typeof rawText.view === 'object' && !Array.isArray(rawText.view)
      ? (rawText.view as Record<string, unknown>)
      : rawText;
  const rawObj = rawDetail ?? textView;
  if (!rawObj) {
    const trimmedText = (item.text ?? '').trim();
    const isSpilled =
      trimmedText.length > 0 &&
      (/^file:\/\//i.test(trimmedText) ||
        trimmedText.includes('.system_generated/') ||
        trimmedText.includes('output.txt') ||
        trimmedText.includes('<<ccr:'));
    if (isSpilled) {
      return matchLiveViewForSpilledItem(item.createdAtUnixMs, liveViews)?.pane ?? null;
    }
    return null;
  }
  const nested = rawObj.Arguments ?? rawObj.arguments;
  const payload =
    nested && typeof nested === 'object' && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : rawObj;

  const rawPane =
    typeof payload.pane === 'string' && payload.pane.trim()
      ? payload.pane.trim()
      : typeof payload.id === 'string' && payload.id.trim()
        ? payload.id.trim()
        : typeof textView?.pane === 'string' && textView.pane.trim()
          ? textView.pane.trim()
          : null;

  if (rawPane) return rawPane;
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) return 'default';
  if ((typeof payload.kind === 'string' || typeof payload.surfaceKind === 'string') && (payload.spec || payload.surfaceSpec)) {
    return 'default';
  }
  return null;
}

/**
 * Scans transcript items for `kite_show` tool calls and computes for each matching item index
 * whether it is the latest live home for its `pane`/`id` or superseded by a newer update below.
 */
export function resolveTranscriptSurfaceHomes(
  items: readonly TranscriptItemLike[],
  liveViews?: readonly LiveShowViewTimestampLike[]
): Map<number, TranscriptSurfaceHome> {
  const occurrences = new Map<string, number[]>();

  items.forEach((item, index) => {
    const pane = extractSurfacePane(item, liveViews);
    if (!pane) return;
    let indices = occurrences.get(pane);
    if (!indices) {
      indices = [];
      occurrences.set(pane, indices);
    }
    indices.push(index);
  });

  const homes = new Map<number, TranscriptSurfaceHome>();
  for (const [pane, indices] of occurrences.entries()) {
    const latestItemIndex = indices[indices.length - 1]!;
    indices.forEach((itemIndex, pos) => {
      homes.set(itemIndex, {
        isHome: itemIndex === latestItemIndex,
        latestItemIndex,
        pane,
        versionHint: pos + 1,
      });
    });
  }
  return homes;
}
