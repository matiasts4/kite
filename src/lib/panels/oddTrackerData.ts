import { useCallback, useEffect, useRef, useState } from 'react';
import { copyWorkspacePath, isTauriEnvironment } from '../ipc/core';
import {
  createEmptyOddSpecsSnapshot,
  scanOddSpecs,
  type OddSpecItemDto,
  type OddSpecsSnapshotDto,
  type OddSpecTaskItemDto,
} from '../ipc/oddTracker';

export const ODD_TRACKER_REFRESH_EVENT = 'kite:odd-tracker-refresh';

export type OddSpecFilterMode = 'open' | 'completed' | 'archived' | 'all';

export interface FilterOddSpecsOptions {
  mode?: OddSpecFilterMode;
  query?: string;
}

const MAX_PROMPT_DESC_CHARS = 140;

/**
 * Returns true when an ODD spec is superseded or parked and belongs in the Archived filter.
 */
export function isOddSpecArchived(spec: OddSpecItemDto): boolean {
  return spec.lifecycleStatus === 'superseded' || spec.lifecycleStatus === 'parked';
}

/**
 * Dispatches a global refresh event so mounted ODD Tracker surfaces rescan workspace specs.
 */
export function dispatchOddTrackerRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(ODD_TRACKER_REFRESH_EVENT));
}

function matchesOddSpecQuery(spec: OddSpecItemDto, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (spec.title.toLowerCase().includes(normalizedQuery)) return true;
  if (spec.slug.toLowerCase().includes(normalizedQuery)) return true;
  if (spec.module && spec.module.toLowerCase().includes(normalizedQuery)) return true;
  if (spec.objective && spec.objective.toLowerCase().includes(normalizedQuery)) return true;

  return spec.tasks.some((task) => {
    if (task.id.toLowerCase().includes(normalizedQuery)) return true;
    if (task.description.toLowerCase().includes(normalizedQuery)) return true;
    return task.specs.some((specRef) => specRef.toLowerCase().includes(normalizedQuery));
  });
}

/**
 * Filters ODD specifications deterministically by completion/lifecycle status (`open` default)
 * and search query across title, slug, module, objective, and task metadata.
 */
export function filterOddSpecs(
  specs: readonly OddSpecItemDto[],
  options: FilterOddSpecsOptions = {}
): OddSpecItemDto[] {
  const mode: OddSpecFilterMode = options.mode ?? 'open';
  const normalizedQuery = (options.query ?? '').trim().toLowerCase();

  return specs.filter((spec) => {
    const archived = isOddSpecArchived(spec);
    if (mode === 'open') {
      if (archived || spec.status === 'completed' || spec.lifecycleStatus === 'completed') {
        return false;
      }
    } else if (mode === 'completed') {
      if (archived || (spec.status !== 'completed' && spec.lifecycleStatus !== 'completed')) {
        return false;
      }
    } else if (mode === 'archived') {
      if (!archived) return false;
    }
    return matchesOddSpecQuery(spec, normalizedQuery);
  });
}

function truncateDescription(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_PROMPT_DESC_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_PROMPT_DESC_CHARS - 3)}...`;
}

/**
 * Builds a concise, non-intrusive reference prompt targeting a specific ODD spec or task.
 */
export function buildOddContinuePrompt(
  spec: OddSpecItemDto,
  task?: OddSpecTaskItemDto
): string {
  if (task) {
    const specsPart = task.specs.length > 0 ? ` (${task.specs.join(', ')})` : '';
    const shortDesc = truncateDescription(task.description);
    return shortDesc
      ? `Continue Spec: ${spec.relativePath}, ${task.id}${specsPart} — ${shortDesc}`
      : `Continue Spec: ${spec.relativePath}, ${task.id}${specsPart}`;
  }

  const pendingIds = spec.tasks.filter((item) => !item.completed).map((item) => item.id);
  if (pendingIds.length > 0) {
    return `Continue Spec: ${spec.relativePath} (pending: ${pendingIds.join(', ')})`;
  }
  return `Continue Spec: ${spec.relativePath}`;
}

async function resolveWorkspaceCwd(workspaceId?: string | null): Promise<string | null> {
  const trimmed = workspaceId?.trim() ?? '';
  if (!trimmed) return null;
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return trimmed;
  }

  if (typeof window !== 'undefined') {
    const winState = (window as unknown as {
      __kiteActiveWorkspace?: { id?: string; path?: string };
    }).__kiteActiveWorkspace;
    if (winState && winState.id === trimmed && typeof winState.path === 'string' && winState.path.trim()) {
      return winState.path.trim();
    }
  }

  if (isTauriEnvironment()) {
    try {
      const resolved = await copyWorkspacePath(trimmed);
      return resolved.trim() ? resolved.trim() : null;
    } catch (err) {
      console.warn('[useOddTrackerData] Failed to resolve workspace path:', err);
      return null;
    }
  }

  return trimmed;
}

/**
 * Loads and subscribes to workspace ODD specifications for RightDock, Sidebar, and StatusBar views.
 */
export function useOddTrackerData(
  workspaceId?: string | null,
  includeInternal?: boolean
): {
  snapshot: OddSpecsSnapshotDto;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<OddSpecsSnapshotDto>(() =>
    createEmptyOddSpecsSnapshot()
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const requestSeq = ++requestSeqRef.current;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }

    try {
      const cwd = await resolveWorkspaceCwd(workspaceId);
      const next = await scanOddSpecs(cwd, includeInternal);
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
      setSnapshot(next);
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message.trim()
          : 'Failed to scan ODD specifications';
      console.warn('[useOddTrackerData] Failed to scan ODD specifications:', err);
      if (mountedRef.current && requestSeq === requestSeqRef.current) {
        setError(message);
      }
    } finally {
      if (mountedRef.current && requestSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [workspaceId, includeInternal]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleRefresh = () => {
      void refresh();
    };
    window.addEventListener(ODD_TRACKER_REFRESH_EVENT, handleRefresh);
    return () => {
      window.removeEventListener(ODD_TRACKER_REFRESH_EVENT, handleRefresh);
    };
  }, [refresh]);

  return {
    snapshot,
    loading,
    error,
    refresh,
  };
}
