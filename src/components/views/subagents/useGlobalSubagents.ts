import { useCallback, useEffect, useRef, useState } from 'react';
import {
  listAllSubagentRuns,
  type GlobalSubagentEntry,
  type GlobalSubagentRunsSnapshot,
} from '../../../lib/ipc/chat';
import type { ChatSubagentEventPayload } from '../chat/hooks/useSubagentEvents';
import { runStatusPriority } from './subagentInspectorHelpers';

const EMPTY_SNAPSHOT: GlobalSubagentRunsSnapshot = {
  runs: [],
  totalCount: 0,
  activeCount: 0,
  waitingCount: 0,
  historyCount: 0,
};

function recomputeSnapshotStats(
  entries: GlobalSubagentEntry[],
  prev?: GlobalSubagentRunsSnapshot,
): GlobalSubagentRunsSnapshot {
  let activeCount = 0;
  let waitingCount = 0;
  for (const entry of entries) {
    const p = runStatusPriority(entry.run.status, entry.hasPendingApproval);
    if (p === 0) {
      waitingCount += 1;
      activeCount += 1;
    } else if (p === 1) {
      activeCount += 1;
    }
  }
  return {
    runs: entries,
    totalCount: entries.length,
    activeCount,
    waitingCount,
    historyCount: prev?.historyCount ?? 0,
    ...(typeof prev?.sessionStartedAtMs === 'number'
      ? { sessionStartedAtMs: prev.sessionStartedAtMs }
      : {}),
  };
}

function patchGlobalEntries(
  snapshot: GlobalSubagentRunsSnapshot,
  payload: ChatSubagentEventPayload,
): { next: GlobalSubagentRunsSnapshot; matched: boolean } {
  if (!payload.threadId) return { next: snapshot, matched: false };

  let matched = false;

  if (payload.kind === 'subagentRunRemoved') {
    const targetSid = payload.subagentId?.trim() || null;
    const targetCallId = payload.parentToolCallId?.trim() || null;
    if (!targetSid && !targetCallId) return { next: snapshot, matched: false };
    const filtered = snapshot.runs.filter((entry) => {
      if (entry.threadId !== payload.threadId) return true;
      const matches =
        (targetSid && entry.run.subagentId === targetSid) ||
        (targetCallId && entry.run.parentToolCallId === targetCallId);
      if (matches) matched = true;
      return !matches;
    });
    if (!matched) return { next: snapshot, matched: false };
    return { next: recomputeSnapshotStats(filtered, snapshot), matched: true };
  }

  const updated = snapshot.runs.map((entry) => {
    if (entry.threadId !== payload.threadId) return entry;

    if (payload.kind === 'subagentRunUpdated' && payload.run) {
      const incoming = payload.run;
      if (
        entry.run.subagentId === incoming.subagentId ||
        (incoming.parentToolCallId &&
          entry.run.parentToolCallId === incoming.parentToolCallId) ||
        (incoming.childThreadId && entry.run.childThreadId === incoming.childThreadId)
      ) {
        matched = true;
        return {
          ...entry,
          run: {
            ...entry.run,
            ...incoming,
            stalled: Boolean(incoming.stalled),
            stalledSinceUnixMs: incoming.stalled ? (incoming.stalledSinceUnixMs ?? null) : null,
            stallReason: incoming.stalled ? (incoming.stallReason ?? null) : null,
            items: [],
          },
        };
      }
    }

    if (payload.kind === 'subagentStepsUpdated' && payload.subagentId) {
      if (
        entry.run.subagentId === payload.subagentId ||
        entry.run.parentToolCallId === payload.subagentId ||
        (payload.childThreadId && entry.run.childThreadId === payload.childThreadId)
      ) {
        matched = true;
        const stepProgressed =
          (payload.stepCount ?? 0) > (entry.run.stepCount ?? 0) ||
          (payload.updatedAtUnixMs ?? 0) > (entry.run.updatedAtUnixMs ?? 0);
        return {
          ...entry,
          run: {
            ...entry.run,
            status: payload.status ?? entry.run.status,
            stepCount: Math.max(entry.run.stepCount ?? 0, payload.stepCount ?? 0),
            latestActivity:
              payload.latestActivity !== undefined
                ? payload.latestActivity
                : entry.run.latestActivity,
            model: payload.model ?? entry.run.model,
            provider: payload.provider ?? entry.run.provider,
            updatedAtUnixMs: payload.updatedAtUnixMs ?? entry.run.updatedAtUnixMs,
            ...(stepProgressed
              ? { stalled: false, stalledSinceUnixMs: null, stallReason: null }
              : {}),
          },
        };
      }
    }

    return entry;
  });

  if (!matched) {
    return { next: snapshot, matched: false };
  }
  return { next: recomputeSnapshotStats(updated, snapshot), matched: true };
}

export interface UseGlobalSubagentsOptions {
  enabled?: boolean;
  includeHistory?: boolean;
}

/** Loads and live-syncs subagent runs across threads (scoped to the current app session by default). */
export function useGlobalSubagents(options: UseGlobalSubagentsOptions = {}) {
  const enabled = options.enabled ?? true;
  const includeHistory = Boolean(options.includeHistory);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const includeHistoryRef = useRef(includeHistory);
  includeHistoryRef.current = includeHistory;
  const [snapshot, setSnapshot] = useState<GlobalSubagentRunsSnapshot>(EMPTY_SNAPSHOT);
  const [loading, setLoading] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const staleWhileHiddenRef = useRef(false);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    if (!enabledRef.current || typeof listAllSubagentRuns !== 'function') return;
    try {
      const next = await listAllSubagentRuns({
        limit: 120,
        includeHistory: includeHistoryRef.current,
      });
      if (mountedRef.current && next) {
        setSnapshot(next);
      }
    } catch (err) {
      console.warn('[useGlobalSubagents] Failed to refresh subagent runs:', err);
    }
  }, []);

  const scheduleRefresh = useCallback(() => {
    if (!enabledRef.current || refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      if (!enabledRef.current) return;
      // A hidden window repaints nothing; catch up once when it becomes visible again.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        staleWhileHiddenRef.current = true;
        return;
      }
      void refresh();
    }, 200);
  }, [refresh]);

  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && staleWhileHiddenRef.current) {
        staleWhileHiddenRef.current = false;
        scheduleRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, scheduleRefresh]);

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    if (typeof listAllSubagentRuns === 'function') {
      setLoading(true);
      void listAllSubagentRuns({ limit: 120, includeHistory })
        .then((next) => {
          if (!cancelled && mountedRef.current && next) {
            setSnapshot(next);
          }
        })
        .catch((err) => {
          console.warn('[useGlobalSubagents] Failed to load subagent runs:', err);
        })
        .finally(() => {
          if (!cancelled && mountedRef.current) {
            setLoading(false);
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [enabled, includeHistory]);

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      return;
    }
    let cancelled = false;

    const onThreadsChanged = () => {
      scheduleRefresh();
    };
    window.addEventListener('kite:threads-changed', onThreadsChanged);

    let unlistenSub: (() => void) | undefined;
    let unlistenSwarm: (() => void) | undefined;
    if ('__TAURI_INTERNALS__' in window) {
      void import('@tauri-apps/api/event')
        .then(async ({ listen }) => {
          const stopSub = await listen<ChatSubagentEventPayload>('chat-subagent-event', (ev) => {
            const payload = ev.payload;
            if (!payload || !mountedRef.current || !enabledRef.current) return;
            setSnapshot((prev) => {
              const { next, matched } = patchGlobalEntries(prev, payload);
              if (!matched) {
                scheduleRefresh();
              }
              return next;
            });
          });
          if (cancelled) {
            stopSub();
            return;
          }
          unlistenSub = stopSub;

          const stopSwarm = await listen<ChatSubagentEventPayload>('chat-swarm-event', () => {
            scheduleRefresh();
          });
          if (cancelled) {
            stopSwarm();
            return;
          }
          unlistenSwarm = stopSwarm;
        })
        .catch((err) => {
          console.warn('[useGlobalSubagents] Failed to subscribe to live events:', err);
        });
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.removeEventListener('kite:threads-changed', onThreadsChanged);
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      unlistenSub?.();
      unlistenSwarm?.();
    };
  }, [enabled, refresh, scheduleRefresh]);

  return {
    snapshot,
    loading,
    refresh,
  };
}
