import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TicketIssue, TicketSnapshot } from '../../components/views/tickets/types';
import { invokeCommand } from '../ipc/core';
import { getTicketSnapshot } from '../ipc/tickets';

export type PlanBoardColumnId = 'pending' | 'in-progress' | 'done';

export type PlanBoardSourceFilter = 'all' | 'ticket' | 'spec';

export interface PlanBoardItem {
  id: string;
  title: string;
  source: 'ticket' | 'spec';
  column: PlanBoardColumnId;
  completedChecks: number;
  totalChecks: number;
  statusLabel: string;
  path: string | null;
  threadId: string | null;
  updatedAtMs: number;
  engine: string | null;
}

export interface PlansBoardColumns {
  pending: PlanBoardItem[];
  'in-progress': PlanBoardItem[];
  done: PlanBoardItem[];
}

/**
 * Matches the JSON shape returned by `list_odd_task_files` in `src-tauri/src/odd_tasks.rs`
 * (`relative_path`, `total_checks`, `completed_checks`, `modified_at_unix_ms`) while also
 * supporting camelCase test fixtures.
 */
export interface RawOddTaskFile {
  slug?: string;
  title?: string;
  status?: string;
  engine?: string;
  relative_path?: string;
  path?: string;
  total_checks?: number;
  totalChecks?: number;
  completed_checks?: number;
  completedChecks?: number;
  modified_at_unix_ms?: number;
  modifiedAtUnixMs?: number;
}

export interface UsePlansBoardDataResult {
  columns: PlansBoardColumns;
  totalCount: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

function emptyColumns(): PlansBoardColumns {
  return {
    pending: [],
    'in-progress': [],
    done: [],
  };
}

function resolveTicketColumn(state: TicketIssue['state'] | string | undefined): PlanBoardColumnId {
  const normalized = (state ?? '').trim().toLowerCase();
  if (normalized === 'done' || normalized === 'completed') return 'done';
  if (normalized === 'in progress' || normalized === 'in_progress' || normalized === 'review') {
    return 'in-progress';
  }
  return 'pending';
}

function resolveSpecColumn(
  status: string | undefined,
  completedChecks: number,
  totalChecks: number
): PlanBoardColumnId {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'done' || normalized === 'completed' || normalized === 'verified') {
    return 'done';
  }
  if (
    normalized === 'in_progress' ||
    normalized === 'in-progress' ||
    normalized === 'in progress' ||
    normalized === 'running' ||
    normalized === 'active' ||
    normalized === 'review'
  ) {
    return 'in-progress';
  }
  if (normalized === 'pending' || normalized === 'to do' || normalized === 'todo') {
    return 'pending';
  }
  if (totalChecks > 0 && completedChecks >= totalChecks) {
    return 'done';
  }
  if (completedChecks > 0) {
    return 'in-progress';
  }
  return 'pending';
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatErrorReason(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim().length > 0) {
    return reason.message.trim();
  }
  if (typeof reason === 'string' && reason.trim().length > 0) {
    return reason.trim();
  }
  return 'Unknown error';
}

function sortColumnItems(items: PlanBoardItem[]): void {
  items.sort((a, b) => {
    if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
    return a.title.localeCompare(b.title);
  });
}

/**
 * Merges ticket snapshot issues and ODD specification task files into sorted Kanban columns.
 */
export function buildPlansBoardColumns(
  ticketsSnapshot: TicketSnapshot | null | undefined,
  oddFiles: readonly RawOddTaskFile[] | null | undefined
): PlansBoardColumns {
  const columns = emptyColumns();

  const issues = Array.isArray(ticketsSnapshot?.issues) ? ticketsSnapshot.issues : [];
  for (const issue of issues) {
    if (!issue || issue.archivedAt) continue;
    const column = resolveTicketColumn(issue.state);
    columns[column].push({
      id: `ticket:${issue.id || issue.uuid}`,
      title: (issue.title ?? '').trim() || 'Untitled task',
      source: 'ticket',
      column,
      completedChecks: 0,
      totalChecks: 0,
      statusLabel: issue.state || 'To Do',
      path: issue.oddPath ?? null,
      threadId: issue.sourceThreadId ?? null,
      updatedAtMs: parseTimestampMs(issue.updatedAt || issue.createdAt),
      engine: issue.delegate ?? issue.sourceAgent ?? null,
    });
  }

  const specs = Array.isArray(oddFiles) ? oddFiles : [];
  specs.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const totalChecks = Math.max(0, Number(raw.total_checks ?? raw.totalChecks ?? 0) || 0);
    const completedChecks = Math.max(
      0,
      Number(raw.completed_checks ?? raw.completedChecks ?? 0) || 0
    );
    const column = resolveSpecColumn(raw.status, completedChecks, totalChecks);
    const path =
      raw.relative_path ??
      raw.path ??
      (raw.slug ? `.kite/tasks/${raw.slug}.md` : null);
    const title = (raw.title ?? '').trim() || (raw.slug ?? '').trim() || 'Untitled spec';

    columns[column].push({
      id: `spec:${raw.slug || path || `${title}-${index}`}`,
      title,
      source: 'spec',
      column,
      completedChecks,
      totalChecks,
      statusLabel: (raw.status ?? '').trim() || 'pending',
      path,
      threadId: null,
      updatedAtMs: Number(raw.modified_at_unix_ms ?? raw.modifiedAtUnixMs ?? 0) || 0,
      engine: (raw.engine ?? '').trim() || null,
    });
  });

  sortColumnItems(columns.pending);
  sortColumnItems(columns['in-progress']);
  sortColumnItems(columns.done);

  return columns;
}

/**
 * Filters Plans Board columns by search query and optional source type (`'all' | 'ticket' | 'spec'`).
 */
export function filterPlansBoardColumns(
  columns: PlansBoardColumns,
  query: string,
  sourceFilter: PlanBoardSourceFilter = 'all'
): PlansBoardColumns {
  const normalizedQuery = query.trim().toLowerCase();

  const matches = (item: PlanBoardItem): boolean => {
    if (sourceFilter !== 'all' && item.source !== sourceFilter) {
      return false;
    }
    if (!normalizedQuery) return true;
    const haystack = [
      item.title,
      item.statusLabel,
      item.path ?? '',
      item.engine ?? '',
      item.id,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  };

  return {
    pending: columns.pending.filter(matches),
    'in-progress': columns['in-progress'].filter(matches),
    done: columns.done.filter(matches),
  };
}

function unwrapOddTaskFiles(payload: unknown): RawOddTaskFile[] {
  if (Array.isArray(payload)) {
    return payload as RawOddTaskFile[];
  }
  if (payload && typeof payload === 'object' && Array.isArray((payload as { tasks?: unknown }).tasks)) {
    return (payload as { tasks: RawOddTaskFile[] }).tasks;
  }
  return [];
}

/**
 * Loads tickets and ODD task specification files for the Plans Board stage.
 */
export function usePlansBoardData(workspacePath?: string | null): UsePlansBoardDataResult {
  const [columns, setColumns] = useState<PlansBoardColumns>(() => emptyColumns());
  const [loading, setLoading] = useState(false);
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
    const seq = ++requestSeqRef.current;
    if (mountedRef.current) {
      setLoading(true);
    }

    const [ticketsResult, oddFilesResult] = await Promise.allSettled([
      getTicketSnapshot(),
      invokeCommand<{ tasks?: RawOddTaskFile[] } | RawOddTaskFile[]>('list_odd_task_files', {
        cwd: workspacePath ?? undefined,
      }),
    ]);

    if (!mountedRef.current || seq !== requestSeqRef.current) return;

    const ticketsSnapshot =
      ticketsResult.status === 'fulfilled' ? ticketsResult.value : null;
    const oddFiles =
      oddFilesResult.status === 'fulfilled' ? unwrapOddTaskFiles(oddFilesResult.value) : [];

    setColumns(buildPlansBoardColumns(ticketsSnapshot, oddFiles));

    if (ticketsResult.status === 'rejected' && oddFilesResult.status === 'rejected') {
      const ticketErr = formatErrorReason(ticketsResult.reason);
      const specErr = formatErrorReason(oddFilesResult.reason);
      console.warn('[usePlansBoardData] Both ticket and spec fetches failed:', {
        ticketErr,
        specErr,
      });
      setError(`Failed to load tasks and specs: ${ticketErr}; ${specErr}`);
    } else if (ticketsResult.status === 'rejected') {
      const ticketErr = formatErrorReason(ticketsResult.reason);
      console.warn('[usePlansBoardData] Failed to load tickets:', ticketErr);
      setError(`Partial data loaded: failed to load tasks (${ticketErr})`);
    } else if (oddFilesResult.status === 'rejected') {
      const specErr = formatErrorReason(oddFilesResult.reason);
      console.warn('[usePlansBoardData] Failed to load ODD specs:', specErr);
      setError(`Partial data loaded: failed to load ODD specs (${specErr})`);
    } else {
      setError(null);
    }

    setLoading(false);
  }, [workspacePath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const totalCount = useMemo(
    () =>
      columns.pending.length +
      columns['in-progress'].length +
      columns.done.length,
    [columns]
  );

  return {
    columns,
    totalCount,
    loading,
    error,
    refresh,
  };
}
