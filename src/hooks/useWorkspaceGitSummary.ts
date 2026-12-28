import { useEffect, useMemo, useRef, useState } from 'react';
import { readWorkspaceChanges, type WorkspaceChanges } from '../lib/ipc/git';

export const WORKSPACE_GIT_SUMMARY_TTL_MS = 30_000;
export const MAX_WORKSPACE_GIT_SUMMARIES = 12;

export interface WorkspaceGitSummary {
  isRepo: boolean;
  branch: string | null;
  changedCount: number;
  stagedCount: number;
  ahead: number;
  behind: number;
}

interface CacheEntry {
  summary: WorkspaceGitSummary;
  fetchedAt: number;
}

const summaryCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<WorkspaceGitSummary | null>>();

export function clearWorkspaceGitSummaryCache(): void {
  summaryCache.clear();
  inFlightRequests.clear();
}

export function toWorkspaceGitSummary(changes: WorkspaceChanges): WorkspaceGitSummary {
  const files = Array.isArray(changes.files) ? changes.files : [];
  let stagedCount = 0;
  for (const file of files) {
    if (file.staged) stagedCount += 1;
  }

  return {
    isRepo: Boolean(changes.isRepo),
    branch: changes.branch ?? null,
    changedCount: files.length,
    stagedCount,
    ahead: changes.upstream?.ahead ?? 0,
    behind: changes.upstream?.behind ?? 0,
  };
}

function getFreshCachedSummary(workspaceId: string | null): WorkspaceGitSummary | null {
  if (!workspaceId) return null;
  const cached = summaryCache.get(workspaceId);
  if (!cached) return null;
  if (Date.now() - cached.fetchedAt >= WORKSPACE_GIT_SUMMARY_TTL_MS) {
    return null;
  }
  return cached.summary;
}

async function fetchWorkspaceGitSummary(
  workspaceId: string,
  forceRefresh = false,
): Promise<WorkspaceGitSummary | null> {
  if (!forceRefresh) {
    const fresh = getFreshCachedSummary(workspaceId);
    if (fresh) return fresh;

    const existing = inFlightRequests.get(workspaceId);
    if (existing) return existing;
  }

  const request = (async () => {
    try {
      const changes = await readWorkspaceChanges(workspaceId);
      const summary = toWorkspaceGitSummary(changes);
      summaryCache.set(workspaceId, { summary, fetchedAt: Date.now() });
      return summary;
    } catch (err) {
      console.warn(
        `[useWorkspaceGitSummary] Failed to read git summary for workspace "${workspaceId}":`,
        err,
      );
      return null;
    }
  })();

  inFlightRequests.set(workspaceId, request);
  return request.finally(() => {
    if (inFlightRequests.get(workspaceId) === request) {
      inFlightRequests.delete(workspaceId);
    }
  });
}

function buildInitialSummaries(workspaceIds: string[]): Record<string, WorkspaceGitSummary> {
  const initial: Record<string, WorkspaceGitSummary> = {};
  for (const id of workspaceIds) {
    const cached = getFreshCachedSummary(id);
    if (cached) {
      initial[id] = cached;
    }
  }
  return initial;
}

function workspaceGitSummaryEqual(
  a: WorkspaceGitSummary | null | undefined,
  b: WorkspaceGitSummary | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.isRepo === b.isRepo &&
    a.branch === b.branch &&
    a.changedCount === b.changedCount &&
    a.stagedCount === b.stagedCount &&
    a.ahead === b.ahead &&
    a.behind === b.behind
  );
}

function workspaceGitSummariesEqual(
  prev: Record<string, WorkspaceGitSummary>,
  next: Record<string, WorkspaceGitSummary>,
): boolean {
  if (prev === next) return true;
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of nextKeys) {
    if (!(key in prev)) return false;
    if (!workspaceGitSummaryEqual(prev[key], next[key])) return false;
  }
  return true;
}

export function useWorkspaceGitSummary(workspaceId: string | null): WorkspaceGitSummary | null {
  const [summary, setSummary] = useState<WorkspaceGitSummary | null>(() =>
    getFreshCachedSummary(workspaceId),
  );

  useEffect(() => {
    const initial = getFreshCachedSummary(workspaceId);
    setSummary((prev) => (workspaceGitSummaryEqual(prev, initial) ? prev : initial));

    if (!workspaceId) return;

    let cancelled = false;

    const load = async (forceRefresh: boolean) => {
      const next = await fetchWorkspaceGitSummary(workspaceId, forceRefresh);
      if (!cancelled && next) {
        setSummary((prev) => (workspaceGitSummaryEqual(prev, next) ? prev : next));
      }
    };

    void load(false);

    const handleFocus = () => {
      void load(true);
    };

    window.addEventListener('focus', handleFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleFocus);
    };
  }, [workspaceId]);

  return summary;
}

export function useWorkspaceGitSummaries(
  workspaceIds: string[],
): Record<string, WorkspaceGitSummary> {
  const cappedIds = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const rawId of workspaceIds) {
      const id = rawId?.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
      if (result.length >= MAX_WORKSPACE_GIT_SUMMARIES) break;
    }
    return result;
  }, [workspaceIds]);

  const idsKey = cappedIds.join('\0');

  const [summaries, setSummaries] = useState<Record<string, WorkspaceGitSummary>>(() =>
    buildInitialSummaries(cappedIds),
  );
  const summariesRef = useRef(summaries);
  summariesRef.current = summaries;

  useEffect(() => {
    if (cappedIds.length === 0) {
      if (Object.keys(summariesRef.current).length !== 0) {
        summariesRef.current = {};
        setSummaries({});
      }
      return;
    }

    const initial = buildInitialSummaries(cappedIds);
    if (!workspaceGitSummariesEqual(summariesRef.current, initial)) {
      summariesRef.current = initial;
      setSummaries(initial);
    }

    let cancelled = false;

    const loadAll = async (forceRefresh: boolean) => {
      const entries = await Promise.all(
        cappedIds.map(async (id) => {
          const summary = await fetchWorkspaceGitSummary(id, forceRefresh);
          return [id, summary] as const;
        }),
      );
      if (cancelled) return;

      const prev = summariesRef.current;
      const next: Record<string, WorkspaceGitSummary> = {};
      for (const [id, result] of entries) {
        if (result) {
          next[id] = result;
        } else if (prev[id]) {
          next[id] = prev[id];
        }
      }
      if (!workspaceGitSummariesEqual(prev, next)) {
        summariesRef.current = next;
        setSummaries(next);
      }
    };

    void loadAll(false);

    const handleFocus = () => {
      void loadAll(false);
    };

    window.addEventListener('focus', handleFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleFocus);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  return summaries;
}
