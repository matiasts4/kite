import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteShowView,
  listShowViews,
  normalizeShowView,
  OPEN_SHOW_PANE_EVENT,
  subscribeShowUpdated,
  type OpenShowPaneDetail,
} from '../ipc/showCanvas';
import type { ShowViewSpec } from './types';

const SHOW_VIEWS_SWR_TTL_MS = 10_000;
const viewsCache = new Map<string, ShowViewSpec[]>();
const viewsFetchedAt = new Map<string, number>();

function sortViewsNewestFirst(views: readonly ShowViewSpec[]): ShowViewSpec[] {
  return [...views].sort((a, b) => {
    const updatedDelta = (b.updatedAt || 0) - (a.updatedAt || 0);
    if (updatedDelta !== 0) return updatedDelta;
    return (b.at || 0) - (a.at || 0);
  });
}

function upsertViewInList(
  list: readonly ShowViewSpec[],
  nextView: ShowViewSpec
): ShowViewSpec[] {
  const filtered = list.filter((v) => v.pane !== nextView.pane);
  return sortViewsNewestFirst([nextView, ...filtered]);
}

/** Clears the in-memory Show views cache (primarily for tests). */
export function clearShowViewsCache(threadId?: string): void {
  if (threadId) {
    const key = threadId.trim();
    viewsCache.delete(key);
    viewsFetchedAt.delete(key);
  } else {
    viewsCache.clear();
    viewsFetchedAt.clear();
  }
}

export interface UseThreadShowViewsResult {
  views: ShowViewSpec[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  activePane: string | null;
  setActivePane: (pane: string | null) => void;
  removeView: (pane: string) => Promise<void>;
  updateViewLocal: (view: ShowViewSpec) => void;
}

/**
 * React hook managing Show Canvas views for a thread, backed by a per-thread cache
 * and live `kite-show-updated` + `kite:open-show-pane` subscriptions.
 */
export function useThreadShowViews(
  threadId: string | null | undefined
): UseThreadShowViewsResult {
  const normalizedThreadId = threadId?.trim() || '';
  const [views, setViews] = useState<ShowViewSpec[]>(() =>
    normalizedThreadId ? viewsCache.get(normalizedThreadId) ?? [] : []
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [activePane, setActivePane] = useState<string | null>(() => {
    const cached = normalizedThreadId ? viewsCache.get(normalizedThreadId) : undefined;
    return cached && cached.length > 0 ? cached[0].pane : null;
  });

  const activeThreadRef = useRef(normalizedThreadId);
  activeThreadRef.current = normalizedThreadId;

  const syncViewsState = useCallback(
    (next: ShowViewSpec[], preferredPane?: string | null) => {
      const sorted = sortViewsNewestFirst(next);
      if (activeThreadRef.current) {
        viewsCache.set(activeThreadRef.current, sorted);
        viewsFetchedAt.set(activeThreadRef.current, Date.now());
      }
      setViews(sorted);
      setActivePane((prev) => {
        if (preferredPane && sorted.some((v) => v.pane === preferredPane)) {
          return preferredPane;
        }
        if (prev && sorted.some((v) => v.pane === prev)) {
          return prev;
        }
        return sorted[0]?.pane ?? null;
      });
    },
    []
  );

  const refresh = useCallback(async (preferredPane?: string | null) => {
    const tid = activeThreadRef.current;
    if (!tid) {
      setViews([]);
      setActivePane(null);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const fetched = await listShowViews(tid);
      if (activeThreadRef.current !== tid) return;
      syncViewsState(fetched, preferredPane);
    } catch (err) {
      if (activeThreadRef.current !== tid) return;
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[ShowStore] Failed loading Show views for thread ${tid}:`, err);
      setError(message);
    } finally {
      if (activeThreadRef.current === tid) {
        setLoading(false);
      }
    }
  }, [syncViewsState]);

  useEffect(() => {
    if (!normalizedThreadId) {
      setViews([]);
      setActivePane(null);
      setError(null);
      setLoading(false);
      return;
    }

    const cached = viewsCache.get(normalizedThreadId);
    if (cached) {
      setViews(cached);
      setActivePane((prev) =>
        prev && cached.some((v) => v.pane === prev) ? prev : cached[0]?.pane ?? null
      );
      const lastFetched = viewsFetchedAt.get(normalizedThreadId) ?? 0;
      if (Date.now() - lastFetched < SHOW_VIEWS_SWR_TTL_MS) {
        return;
      }
    } else {
      setViews([]);
      setActivePane(null);
    }

    void refresh();
  }, [normalizedThreadId, refresh]);

  useEffect(() => {
    if (!normalizedThreadId) return undefined;

    const unsubUpdate = subscribeShowUpdated((payload) => {
      if (!payload || payload.threadId !== normalizedThreadId) return;

      if (payload.action === 'delete' || payload.action === 'deleted') {
        const current = viewsCache.get(normalizedThreadId) ?? [];
        const next = current.filter((v) => v.pane !== payload.pane);
        syncViewsState(next);
        return;
      }

      if (payload.view) {
        const normalizedView = normalizeShowView(payload.view);
        const current = viewsCache.get(normalizedThreadId) ?? [];
        const next = upsertViewInList(current, normalizedView);
        const focusPane =
          payload.action === 'upsert' ||
          payload.action === 'created' ||
          payload.action === 'updated' ||
          payload.action === 'blueprint_sync'
            ? normalizedView.pane
            : undefined;
        syncViewsState(next, focusPane);
      } else {
        const focusPane =
          payload.action === 'upsert' ||
          payload.action === 'created' ||
          payload.action === 'updated' ||
          payload.action === 'blueprint_sync'
            ? payload.pane
            : undefined;
        void refresh(focusPane);
      }
    });

    const onOpenPane = (event: Event) => {
      const detail = (event as CustomEvent<OpenShowPaneDetail | undefined>).detail;
      if (!detail) return;
      if (detail.threadId && detail.threadId !== normalizedThreadId) return;
      if (detail.pane) {
        setActivePane(detail.pane);
      }
    };

    window.addEventListener(OPEN_SHOW_PANE_EVENT, onOpenPane);

    return () => {
      unsubUpdate();
      window.removeEventListener(OPEN_SHOW_PANE_EVENT, onOpenPane);
    };
  }, [normalizedThreadId, refresh, syncViewsState]);

  const removeView = useCallback(
    async (pane: string) => {
      const tid = activeThreadRef.current;
      if (!tid) return;
      setError(null);
      try {
        await deleteShowView(tid, pane);
        const current = viewsCache.get(tid) ?? [];
        const next = current.filter((v) => v.pane !== pane);
        syncViewsState(next);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[ShowStore] Failed deleting Show view ${pane}:`, err);
        setError(message);
        throw err;
      }
    },
    [syncViewsState]
  );

  const updateViewLocal = useCallback(
    (view: ShowViewSpec) => {
      const tid = activeThreadRef.current;
      if (!tid || view.threadId !== tid) return;
      const current = viewsCache.get(tid) ?? [];
      const next = upsertViewInList(current, view);
      syncViewsState(next);
    },
    [syncViewsState]
  );

  return {
    views,
    loading,
    error,
    refresh,
    activePane,
    setActivePane,
    removeView,
    updateViewLocal,
  };
}
