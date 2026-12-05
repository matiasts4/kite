import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatThreadSummary } from '../../components/sidebar/types';
import type { AgentProfile, SubagentRun, Workspace } from '../../types';
import { listAllSubagentRuns } from '../ipc/chat';
import { isTauriEnvironment } from '../ipc/core';
import { subscribeLiveChatRuns, type SharedLiveChatRun } from '../liveChatRunsStore';
import { subscriptionQuotaManager } from '../quota/quotaManager';
import { PROVIDER_LABELS, type ProviderQuotaStatus, type QuotaWindow } from '../quota/types';
import { formatTimeUntil } from '../quota/useResetCountdownClock';

export interface CommandCenterQuotaCard {
  providerId: string;
  providerLabel: string;
  lowestRemainingPct: number;
  tone: 'ok' | 'warn' | 'low';
  resetLabel: string | null;
  windowCount: number;
}

export interface CommandCenterThreadSummary {
  id: string;
  title: string;
  workspaceId: string | null;
  workspaceName: string;
  isRunning: boolean;
  unread: boolean;
  updatedAt: number;
}

export interface CommandCenterSnapshot {
  activeRunsCount: number;
  blockedRunsCount: number;
  completedRunsCount: number;
  activeRuns: SubagentRun[];
  quotaCards: CommandCenterQuotaCard[];
  recentThreads: CommandCenterThreadSummary[];
  workspacesCount: number;
  agentsCount: number;
  loadingQuotas: boolean;
  quotaError: string | null;
  refreshQuotas: () => Promise<void>;
}

export interface UseCommandCenterDataOptions {
  threads: readonly ChatThreadSummary[];
  agents: readonly AgentProfile[];
  workspaces: readonly Workspace[];
  activeRuns?: readonly SubagentRun[];
}

const BLOCKED_RUN_STATUSES = new Set([
  'waiting',
  'needsinput',
  'pendingapproval',
  'blocked',
]);

const ACTIVE_RUN_STATUSES = new Set([
  'running',
  'queued',
  'pending',
  'inprogress',
  'in_progress',
  'waiting',
  'needsinput',
  'pendingapproval',
  'blocked',
]);

function normalizeRunStatus(status?: string | null): string {
  return (status ?? '').trim().toLowerCase();
}

function isSubagentRunBlocked(status?: string | null): boolean {
  return BLOCKED_RUN_STATUSES.has(normalizeRunStatus(status));
}

function isSubagentRunActive(status?: string | null): boolean {
  return ACTIVE_RUN_STATUSES.has(normalizeRunStatus(status));
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function computeWindowRemainingPct(win: QuotaWindow): number {
  if (win.isExhausted) return 0;
  if (typeof win.remainingFraction === 'number' && Number.isFinite(win.remainingFraction)) {
    return clampPercent(win.remainingFraction * 100);
  }
  if (typeof win.usagePercent === 'number' && Number.isFinite(win.usagePercent)) {
    return clampPercent(100 - win.usagePercent);
  }
  return 0;
}

function resolveResetMs(
  timeUntilResetMs?: number | null,
  resetsAt?: string | null
): number | null {
  if (typeof timeUntilResetMs === 'number' && Number.isFinite(timeUntilResetMs) && timeUntilResetMs > 0) {
    return timeUntilResetMs;
  }
  if (typeof resetsAt === 'string' && resetsAt.trim().length > 0) {
    const parsed = Date.parse(resetsAt);
    if (Number.isFinite(parsed)) {
      const diff = parsed - Date.now();
      return diff > 0 ? diff : null;
    }
  }
  return null;
}

function resolveQuotaTone(lowestRemainingPct: number): 'ok' | 'warn' | 'low' {
  if (lowestRemainingPct <= 15) return 'low';
  if (lowestRemainingPct <= 50) return 'warn';
  return 'ok';
}

/**
 * Normalizes raw provider quota statuses into compact Command Center cards.
 */
export function buildCommandCenterQuotaCards(
  raw: Record<string, ProviderQuotaStatus> | null | undefined
): CommandCenterQuotaCard[] {
  if (!raw || typeof raw !== 'object') return [];

  const cards: CommandCenterQuotaCard[] = [];
  for (const [key, status] of Object.entries(raw)) {
    if (!status || typeof status !== 'object') continue;
    if (!status.isAvailable || !status.isAuth || status.error) continue;

    const providerId = status.providerId || key;
    const providerLabel = PROVIDER_LABELS[providerId] || status.displayName || providerId;
    const windows = Array.isArray(status.windows) ? status.windows : [];

    let lowestRemainingPct: number;
    let resetMs: number | null = null;

    if (windows.length > 0) {
      let minPct = Infinity;
      let constrainedWindow: QuotaWindow | null = null;
      for (const win of windows) {
        const pct = computeWindowRemainingPct(win);
        if (pct < minPct) {
          minPct = pct;
          constrainedWindow = win;
        }
      }
      lowestRemainingPct = Number.isFinite(minPct) ? minPct : 0;
      resetMs = constrainedWindow
        ? resolveResetMs(constrainedWindow.timeUntilResetMs, constrainedWindow.resetsAt)
        : null;
    } else if (
      typeof status.primaryRemainingPercent === 'number' &&
      Number.isFinite(status.primaryRemainingPercent)
    ) {
      lowestRemainingPct = clampPercent(status.primaryRemainingPercent);
      resetMs = resolveResetMs(status.timeUntilResetMs, status.primaryResetAt);
    } else if (
      typeof status.primaryUsagePercent === 'number' &&
      Number.isFinite(status.primaryUsagePercent)
    ) {
      lowestRemainingPct = clampPercent(100 - status.primaryUsagePercent);
      resetMs = resolveResetMs(status.timeUntilResetMs, status.primaryResetAt);
    } else {
      continue;
    }

    if (resetMs === null) {
      resetMs = resolveResetMs(status.timeUntilResetMs, status.primaryResetAt);
    }

    cards.push({
      providerId,
      providerLabel,
      lowestRemainingPct,
      tone: resolveQuotaTone(lowestRemainingPct),
      resetLabel: formatTimeUntil(resetMs),
      windowCount: windows.length,
    });
  }

  cards.sort((a, b) => {
    if (a.lowestRemainingPct !== b.lowestRemainingPct) {
      return a.lowestRemainingPct - b.lowestRemainingPct;
    }
    return a.providerLabel.localeCompare(b.providerLabel);
  });

  return cards;
}

/**
 * Projects sidebar thread summaries and workspace metadata into sorted Command Center thread items.
 */
export function buildCommandCenterThreads(
  threads: readonly ChatThreadSummary[],
  workspaces: readonly Workspace[],
  liveRuns: readonly SharedLiveChatRun[] = []
): CommandCenterThreadSummary[] {
  const workspaceNames = new Map<string, string>();
  for (const ws of workspaces) {
    workspaceNames.set(ws.id, ws.displayName);
  }

  const liveRunningThreadIds = new Set<string>();
  for (const run of liveRuns) {
    if (run.threadId) {
      liveRunningThreadIds.add(run.threadId);
    }
  }

  const summaries: CommandCenterThreadSummary[] = [];
  for (const thread of threads) {
    if (!thread || thread.parentThreadId || thread.sideChat) continue;
    const workspaceId = thread.workspaceId ?? null;
    const workspaceName =
      (workspaceId ? workspaceNames.get(workspaceId) : undefined) ?? 'No workspace';
    const isRunning =
      thread.status === 'running' || liveRunningThreadIds.has(thread.id);
    const updatedAt =
      thread.lastTurnAtUnixMs ??
      thread.updatedAtUnixMs ??
      thread.createdAtUnixMs ??
      0;

    summaries.push({
      id: thread.id,
      title: (thread.title ?? '').trim() || 'Untitled thread',
      workspaceId,
      workspaceName,
      isRunning,
      unread: Boolean(thread.unread),
      updatedAt,
    });
  }

  summaries.sort((a, b) => {
    if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
    if (a.unread !== b.unread) return a.unread ? -1 : 1;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.title.localeCompare(b.title);
  });

  return summaries.slice(0, 12);
}

/**
 * Aggregates live subagent runs, subscription quotas, and recent threads for Command Center.
 */
export function useCommandCenterData({
  threads,
  agents,
  workspaces,
  activeRuns: providedActiveRuns,
}: UseCommandCenterDataOptions): CommandCenterSnapshot {
  const [rawQuotas, setRawQuotas] = useState<Record<string, ProviderQuotaStatus>>(() =>
    subscriptionQuotaManager.getAllQuotas()
  );
  const [loadingQuotas, setLoadingQuotas] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [fetchedRuns, setFetchedRuns] = useState<SubagentRun[]>([]);
  const [liveChatRuns, setLiveChatRuns] = useState<SharedLiveChatRun[]>([]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscriptionQuotaManager.subscribe((quotas) => {
      if (mountedRef.current) {
        setRawQuotas(quotas);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unsubscribe = subscribeLiveChatRuns(
      (runs) => {
        if (mountedRef.current) {
          setLiveChatRuns(runs);
        }
      },
      { immediate: true }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (providedActiveRuns !== undefined || !isTauriEnvironment()) return;
    let cancelled = false;

    const loadRuns = async () => {
      try {
        const snapshot = await listAllSubagentRuns({
          includeHistory: true,
          limit: 60,
        });
        if (!cancelled && mountedRef.current) {
          setFetchedRuns(snapshot.runs.map((entry) => entry.run));
        }
      } catch (err) {
        console.warn('[useCommandCenterData] Failed to load subagent runs:', err);
      }
    };

    void loadRuns();
    return () => {
      cancelled = true;
    };
  }, [providedActiveRuns, liveChatRuns.length]);

  const refreshQuotas = useCallback(async () => {
    if (mountedRef.current) {
      setLoadingQuotas(true);
      setQuotaError(null);
    }
    try {
      const next = await subscriptionQuotaManager.fetchAll(true);
      if (mountedRef.current) {
        setRawQuotas(next);
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message.trim()
          : 'Failed to refresh subscription quotas.';
      console.warn('[useCommandCenterData] Failed to refresh quotas:', err);
      if (mountedRef.current) {
        setQuotaError(message);
      }
    } finally {
      if (mountedRef.current) {
        setLoadingQuotas(false);
      }
    }
  }, []);

  const runStats = useMemo(() => {
    const sourceRuns = providedActiveRuns ?? fetchedRuns;
    let blockedRunsCount = 0;
    let completedRunsCount = 0;
    const activeRuns: SubagentRun[] = [];

    for (const run of sourceRuns) {
      if (!run) continue;
      if (isSubagentRunBlocked(run.status)) {
        blockedRunsCount += 1;
        activeRuns.push(run);
      } else if (isSubagentRunActive(run.status)) {
        activeRuns.push(run);
      } else {
        completedRunsCount += 1;
      }
    }

    activeRuns.sort((a, b) => {
      const aBlocked = isSubagentRunBlocked(a.status) ? 0 : 1;
      const bBlocked = isSubagentRunBlocked(b.status) ? 0 : 1;
      if (aBlocked !== bBlocked) return aBlocked - bBlocked;
      return (b.startedAtUnixMs || 0) - (a.startedAtUnixMs || 0);
    });

    return {
      activeRunsCount: activeRuns.length,
      blockedRunsCount,
      completedRunsCount,
      activeRuns,
    };
  }, [providedActiveRuns, fetchedRuns]);

  const quotaCards = useMemo(() => buildCommandCenterQuotaCards(rawQuotas), [rawQuotas]);

  const recentThreads = useMemo(
    () => buildCommandCenterThreads(threads, workspaces, liveChatRuns),
    [threads, workspaces, liveChatRuns]
  );

  return {
    activeRunsCount: runStats.activeRunsCount,
    blockedRunsCount: runStats.blockedRunsCount,
    completedRunsCount: runStats.completedRunsCount,
    activeRuns: runStats.activeRuns,
    quotaCards,
    recentThreads,
    workspacesCount: workspaces.length,
    agentsCount: agents.length,
    loadingQuotas,
    quotaError,
    refreshQuotas,
  };
}
