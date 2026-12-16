import { useCallback, useEffect, useRef, useState } from 'react';
import { copyWorkspacePath, invokeFlatCommand, isTauriEnvironment } from '../ipc/core';
import {
  diagnoseProjectMemory,
  getProjectMemoryObservation,
  gitSyncProjectMemory,
  importProjectMemoryDb,
  listProjectMemoryConflicts,
  listProjectMemoryReviewQueue,
  searchProjectMemoryFiltered,
  syncProjectMemoryOdds,
  type ProjectMemoryDoctorCheckDto,
  type ProjectMemoryDoctorReportDto,
  type ProjectMemoryGitSyncExportDto,
  type ProjectMemoryGitSyncImportDto,
  type ProjectMemoryObservationDto,
  type ProjectMemoryPendingJudgmentDto,
  type ProjectMemorySyncResultDto,
} from '../ipc/projectMemory';
import {
  createEmptyProjectRoadmapSnapshot,
  scanProjectRoadmap,
  type ProjectRoadmapSnapshotDto,
  type RoadmapLinkedOddDto,
  type RoadmapModuleDto,
} from '../ipc/projectRoadmap';
import { ODD_TRACKER_REFRESH_EVENT } from './oddTrackerData';
import type { RemoteMirrorAndFreshnessState } from '../remote/remoteNodeStore';

export const PROJECT_ROADMAP_REFRESH_EVENT = 'kite:project-roadmap-refresh';
export const PROJECT_ROADMAP_SELECT_TAB_EVENT = 'kite:project-roadmap-select-tab';

let pendingRoadmapTab: 'roadmap' | 'memory' | null = null;

/**
 * Requests switching the Project Roadmap panel to a specific tab (immediate if mounted, queued if lazy-mounting).
 */
export function requestProjectRoadmapTab(tab: 'roadmap' | 'memory'): void {
  pendingRoadmapTab = tab;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PROJECT_ROADMAP_SELECT_TAB_EVENT, { detail: { tab } }));
}

/**
 * Consumes any pending tab selection queued before `ProjectRoadmapPanel` mounted.
 */
export function consumePendingProjectRoadmapTab(): 'roadmap' | 'memory' | null {
  const next = pendingRoadmapTab;
  pendingRoadmapTab = null;
  return next;
}

/**
 * Dispatches a global refresh event so mounted Project Roadmap panels and widgets rescan.
 */
export function dispatchProjectRoadmapRefresh(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PROJECT_ROADMAP_REFRESH_EVENT));
}

/**
 * Resolves a workspace ID or filesystem path to a concrete workspace directory path.
 */
export async function resolveRoadmapWorkspaceCwd(
  workspaceId?: string | null
): Promise<string | null> {
  const trimmed = workspaceId?.trim() ?? '';
  if (!trimmed) return null;
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return trimmed;
  }

  if (typeof window !== 'undefined') {
    const winState = (window as unknown as {
      __kiteActiveWorkspace?: { id?: string; path?: string };
    }).__kiteActiveWorkspace;
    if (
      winState &&
      winState.id === trimmed &&
      typeof winState.path === 'string' &&
      winState.path.trim()
    ) {
      return winState.path.trim();
    }
  }

  if (isTauriEnvironment()) {
    try {
      const resolved = await copyWorkspacePath(trimmed);
      return resolved.trim() ? resolved.trim() : null;
    } catch (err) {
      console.warn('[useProjectRoadmapData] Failed to resolve workspace path:', err);
      return null;
    }
  }

  return trimmed;
}

const MODULE_STATUS_RANK: Record<string, number> = {
  active: 1,
  'in-progress': 1,
  planned: 2,
  parked: 3,
  completed: 4,
};

/**
 * Sorts roadmap modules deterministically: Active Focus first, then active -> planned -> parked -> completed.
 */
export function sortRoadmapModules(
  modules: readonly RoadmapModuleDto[]
): RoadmapModuleDto[] {
  return [...modules].sort((a, b) => {
    if (a.inActiveFocus !== b.inActiveFocus) {
      return a.inActiveFocus ? -1 : 1;
    }
    const rankA = MODULE_STATUS_RANK[a.status.toLowerCase()] ?? 2;
    const rankB = MODULE_STATUS_RANK[b.status.toLowerCase()] ?? 2;
    if (rankA !== rankB) return rankA - rankB;
    return a.priority.localeCompare(b.priority) || a.title.localeCompare(b.title);
  });
}

/**
 * Builds a concise prompt referencing a roadmap module or linked ODD spec.
 */
export function buildModuleContinuePrompt(
  mod: RoadmapModuleDto,
  odd?: RoadmapLinkedOddDto
): string {
  if (odd) {
    return `Continue Module "${mod.title}" (${mod.slug}) — Spec: ${odd.relativePath}`;
  }
  if (mod.nextMilestone?.trim()) {
    return `Continue Module "${mod.title}" (${mod.slug}) — Next milestone: ${mod.nextMilestone.trim()}`;
  }
  return `Continue Module "${mod.title}" (${mod.slug})`;
}

/**
 * Copies prompt text to clipboard with explicit warning logging on failure.
 */
export async function copyRoadmapPrompt(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clipboard || typeof clipboard.writeText !== 'function') return;
  try {
    await clipboard.writeText(text);
  } catch (err) {
    console.warn('[ProjectRoadmap] Failed to copy prompt to clipboard:', err);
  }
}

/**
 * Extracts a clean user-facing error message with fallback.
 */
export function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim().length > 0) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim().length > 0) {
      return msg.trim();
    }
  }
  return fallback;
}

export const MODULE_STATUS_LABELS: Record<string, string> = {
  active: 'Activo',
  'in-progress': 'Activo',
  planned: 'Planeado',
  completed: 'Completo',
  parked: 'Pausado',
};

export interface ObservationVersionDto {
  revision: number;
  title: string;
  updatedAt?: number;
}

export interface ObservationRelationDto {
  id: number | string;
  sourceId: number | string;
  targetId: number | string;
  relation: string;
  reason?: string;
  sourceTitle?: string | null;
  targetTitle?: string | null;
}

export interface ExpandedObsDetailState {
  loading: boolean;
  error?: string | null;
  observation?: ProjectMemoryObservationDto | null;
  versions: ObservationVersionDto[];
  relations: ObservationRelationDto[];
}

/**
 * Formats an honest user notice for `project_memory_sync_odds` outcomes.
 */
export function formatOddSyncNotice(res: ProjectMemorySyncResultDto): string {
  const changed = (res.addedCount ?? 0) + (res.updatedCount ?? 0);
  const skippedFiles = res.skippedFiles ?? 0;
  const count = res.syncedFiles ?? res.syncedCount ?? res.observationCount ?? changed;
  if (changed > 0) {
    return `Sincronización ODD completada (${count} archivos, ${changed} registros).`;
  }
  if (skippedFiles > 0) {
    return `Sincronización al día (${skippedFiles} archivos sin cambios).`;
  }
  return `Sincronización ODD completada (${count} registros).`;
}

/**
 * Builds an editable initial title and merged content seed from selected observations.
 */
export function buildConsolidationSeed(
  observations: readonly ProjectMemoryObservationDto[]
): { title: string; content: string; obsType: string; topicKey: string | null } {
  const primary = observations[0];
  const title = primary?.title?.trim() ?? '';
  const content = observations
    .map((obs) => `- ${obs.title.trim()}: ${(obs.content || obs.summary || '').trim()}`)
    .join('\n');
  const obsType = primary?.obsType?.trim() || 'decision';
  const topicKey = primary?.topicKey?.trim() || null;
  return { title, content, obsType, topicKey };
}

/**
 * Returns non-ok checks from a memory doctor report for compact health signaling.
 */
export function getMemoryDoctorIssues(
  report: ProjectMemoryDoctorReportDto | null | undefined
): ProjectMemoryDoctorCheckDto[] {
  if (!report || !Array.isArray(report.checks)) return [];
  return report.checks.filter((check) => {
    const normalized = check.status.trim().toLowerCase();
    return normalized !== 'ok' && normalized !== 'pass' && normalized !== 'healthy';
  });
}

export interface VpsMemorySyncSummary {
  active: boolean;
  nodeCount: number;
  pushed: number;
  pulled: number;
  syncing: boolean;
  hasError: boolean;
  errorMessage: string | null;
}

/**
 * Summarizes paired VPS bidirectional memory sync state from the reactive remote node store.
 */
export function summarizeVpsMemorySync(
  mirrorState: Pick<
    RemoteMirrorAndFreshnessState,
    'memorySyncByNode' | 'memorySyncingByNode' | 'memorySyncErrorByNode'
  >
): VpsMemorySyncSummary {
  const entries = Object.entries(mirrorState.memorySyncByNode ?? {}).filter(([, status]) => {
    if (!status || status.supportsMemorySync === false) return false;
    return status.connected !== false;
  });
  if (entries.length === 0) {
    return {
      active: false,
      nodeCount: 0,
      pushed: 0,
      pulled: 0,
      syncing: false,
      hasError: false,
      errorMessage: null,
    };
  }

  let pushed = 0;
  let pulled = 0;
  let syncing = false;
  let errorMessage: string | null = null;
  for (const [nodeId, status] of entries) {
    if (mirrorState.memorySyncingByNode?.[nodeId]) syncing = true;
    const err = mirrorState.memorySyncErrorByNode?.[nodeId] ?? status.lastError ?? null;
    if (err && !errorMessage) errorMessage = err;
    const report = status.lastReport ?? null;
    if (report) {
      pushed +=
        (report.pushedObservations ?? 0) +
        (report.pushedUpdatedObservations ?? 0) +
        (report.pushedRelations ?? 0) +
        (report.pushedSessions ?? 0) +
        (report.pushedPrompts ?? 0);
      pulled +=
        (report.pulledObservations ?? 0) +
        (report.pulledUpdatedObservations ?? 0) +
        (report.pulledRelations ?? 0) +
        (report.pulledSessions ?? 0) +
        (report.pulledPrompts ?? 0);
    } else {
      pushed += status.cursors?.find((c) => c.direction === 'push')?.lastSeq ?? 0;
      pulled += status.cursors?.find((c) => c.direction === 'pull')?.lastSeq ?? 0;
    }
  }

  return {
    active: true,
    nodeCount: entries.length,
    pushed,
    pulled,
    syncing,
    hasError: Boolean(errorMessage),
    errorMessage,
  };
}

/**
 * Lazily fetches observation detail, revision history, and `pm_relations` graph edges.
 */
export async function loadProjectMemoryDetail(
  obs: ProjectMemoryObservationDto
): Promise<Omit<ExpandedObsDetailState, 'loading'>> {
  const rawObs = await getProjectMemoryObservation(obs.id);
  const extended = rawObs as (ProjectMemoryObservationDto & {
    observation?: ProjectMemoryObservationDto | null;
    versions?: ObservationVersionDto[];
    relations?: ObservationRelationDto[];
  }) | null;
  let observation = extended?.observation ?? rawObs ?? obs;
  let versions = Array.isArray(extended?.versions) ? extended.versions : [];
  let relations = Array.isArray(extended?.relations) ? extended.relations : [];

  if (isTauriEnvironment() && versions.length === 0 && relations.length === 0) {
    const full = await invokeFlatCommand<{
      observation?: ProjectMemoryObservationDto | null;
      versions?: ObservationVersionDto[];
      relations?: ObservationRelationDto[];
    } | null>('project_memory_get', { id: obs.id });
    if (full && typeof full === 'object') {
      if (full.observation) observation = full.observation;
      if (Array.isArray(full.versions)) versions = full.versions;
      if (Array.isArray(full.relations)) relations = full.relations;
    }
  }
  return { observation, versions, relations };
}

/**
 * Inserts a prompt via callback or `kite:insert-prompt` event; copies to clipboard when no composer handled it.
 */
export function dispatchRoadmapPrompt(
  promptText: string,
  meta: { moduleSlug?: string; specPath?: string },
  onInsertPrompt?: (text: string) => void
): 'inserted' | 'copied' {
  if (onInsertPrompt) {
    onInsertPrompt(promptText);
    return 'inserted';
  }
  const detail = { text: promptText, moduleSlug: meta.moduleSlug, specPath: meta.specPath, handled: false };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kite:insert-prompt', { detail }));
  }
  if (detail.handled) return 'inserted';
  void copyRoadmapPrompt(promptText);
  return 'copied';
}

/**
 * Loads and subscribes to live Project Roadmap state for RightDock, Sidebar, and StatusBar views.
 */
export function useProjectRoadmapData(workspaceId?: string | null): {
  snapshot: ProjectRoadmapSnapshotDto;
  resolvedCwd: string | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<ProjectRoadmapSnapshotDto>(() =>
    createEmptyProjectRoadmapSnapshot()
  );
  const [resolvedCwd, setResolvedCwd] = useState<string | null>(null);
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
      const cwd = await resolveRoadmapWorkspaceCwd(workspaceId);
      if (mountedRef.current && requestSeq === requestSeqRef.current) {
        setResolvedCwd(cwd);
      }
      const next = await scanProjectRoadmap(cwd);
      if (!mountedRef.current || requestSeq !== requestSeqRef.current) return;
      setSnapshot(next);
    } catch (err) {
      const message = extractErrorMessage(err, 'Failed to scan project roadmap');
      console.warn('[useProjectRoadmapData] Failed to scan project roadmap:', err);
      if (mountedRef.current && requestSeq === requestSeqRef.current) {
        setError(message);
      }
    } finally {
      if (mountedRef.current && requestSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleRefresh = () => {
      void refresh();
    };
    window.addEventListener(PROJECT_ROADMAP_REFRESH_EVENT, handleRefresh);
    window.addEventListener(ODD_TRACKER_REFRESH_EVENT, handleRefresh);
    return () => {
      window.removeEventListener(PROJECT_ROADMAP_REFRESH_EVENT, handleRefresh);
      window.removeEventListener(ODD_TRACKER_REFRESH_EVENT, handleRefresh);
    };
  }, [refresh]);

  return {
    snapshot,
    resolvedCwd,
    loading,
    error,
    refresh,
  };
}

export type ProjectMemoryScopeTab = 'project' | 'personal' | 'all';
export type ProjectMemoryCategoryFilter =
  | 'all'
  | 'decision'
  | 'lesson'
  | 'architecture'
  | 'review'
  | 'conflicts';

/**
 * Manages Project Memory observations, pending conflicts, health diagnostics, and lazy detail expansion.
 */
export function useProjectMemoryData(params: {
  cwd?: string | null;
  scopeTab: ProjectMemoryScopeTab;
  category: ProjectMemoryCategoryFilter;
  debouncedQuery: string;
  queryErrorFallback: string;
  detailErrorFallback: string;
  onSynced?: () => void;
}) {
  const {
    cwd,
    scopeTab,
    category,
    debouncedQuery,
    queryErrorFallback,
    detailErrorFallback,
    onSynced,
  } = params;
  const [observations, setObservations] = useState<ProjectMemoryObservationDto[]>([]);
  const [conflicts, setConflicts] = useState<ProjectMemoryPendingJudgmentDto[]>([]);
  const [doctorReport, setDoctorReport] = useState<ProjectMemoryDoctorReportDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [conflictsLoading, setConflictsLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [gitSyncing, setGitSyncing] = useState<'export' | 'import' | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [detailsById, setDetailsById] = useState<Record<string, ExpandedObsDetailState>>({});

  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadConflictsAndHealth = useCallback(async () => {
    if (mountedRef.current) setConflictsLoading(true);
    try {
      const [conflictRes, doctorRes] = await Promise.all([
        listProjectMemoryConflicts(cwd, 50),
        diagnoseProjectMemory(cwd),
      ]);
      if (!mountedRef.current) return;
      setConflicts(Array.isArray(conflictRes?.judgments) ? conflictRes.judgments : []);
      setDoctorReport(doctorRes ?? null);
    } catch (err) {
      console.warn('[useProjectMemoryData] Failed to load conflicts/doctor:', err);
    } finally {
      if (mountedRef.current) setConflictsLoading(false);
    }
  }, [cwd]);

  const loadObservations = useCallback(
    async (queryOverride?: string) => {
      if (category === 'conflicts') {
        await loadConflictsAndHealth();
        return;
      }
      const activeQuery = queryOverride ?? debouncedQuery;
      const seq = ++seqRef.current;
      if (mountedRef.current) {
        setLoading(true);
        setError(null);
      }
      try {
        let rows: ProjectMemoryObservationDto[];
        if (category === 'review') {
          rows = await listProjectMemoryReviewQueue(cwd, 50);
          if (scopeTab === 'personal') {
            rows = rows.filter((item) => item.scope === 'personal');
          } else if (scopeTab === 'project') {
            rows = rows.filter((item) => item.scope !== 'personal');
          }
        } else {
          const res = await searchProjectMemoryFiltered({
            cwd,
            query: activeQuery,
            scope: scopeTab === 'all' ? null : scopeTab,
            allProjects: scopeTab !== 'project',
            obsType: category === 'all' ? null : category,
            matchMode: 'all',
            limit: 50,
          });
          rows = Array.isArray(res?.observations) ? res.observations : [];
        }
        if (!mountedRef.current || seq !== seqRef.current) return;
        const trimmed = activeQuery.trim().toLowerCase();
        const filtered =
          category === 'review' && trimmed
            ? rows.filter((item) =>
                [item.title, item.content, item.topicKey ?? ''].some((v) =>
                  v.toLowerCase().includes(trimmed)
                )
              )
            : rows;
        setObservations(filtered);
      } catch (err) {
        console.warn('[useProjectMemoryData] Failed to load project memory:', err);
        if (mountedRef.current && seq === seqRef.current) {
          setError(extractErrorMessage(err, queryErrorFallback));
        }
      } finally {
        if (mountedRef.current && seq === seqRef.current) setLoading(false);
      }
    },
    [category, cwd, debouncedQuery, loadConflictsAndHealth, queryErrorFallback, scopeTab]
  );

  useEffect(() => {
    void loadObservations();
  }, [loadObservations]);

  useEffect(() => {
    void loadConflictsAndHealth();
  }, [loadConflictsAndHealth]);

  const toggleDetail = useCallback(
    async (obs: ProjectMemoryObservationDto) => {
      const key = String(obs.id);
      const nextOpen = !expandedIds[key];
      setExpandedIds((prev) => ({ ...prev, [key]: nextOpen }));
      if (!nextOpen) return;
      const existing = detailsById[key];
      if (existing && !existing.error && (existing.observation || existing.loading)) return;
      setDetailsById((prev) => ({
        ...prev,
        [key]: { loading: true, versions: [], relations: [] },
      }));
      try {
        const detail = await loadProjectMemoryDetail(obs);
        if (!mountedRef.current) return;
        setDetailsById((prev) => ({ ...prev, [key]: { loading: false, ...detail } }));
      } catch (err) {
        console.warn('[useProjectMemoryData] Failed to load observation detail:', err);
        if (!mountedRef.current) return;
        setDetailsById((prev) => ({
          ...prev,
          [key]: {
            loading: false,
            error: extractErrorMessage(err, detailErrorFallback),
            versions: [],
            relations: [],
          },
        }));
      }
    },
    [detailErrorFallback, detailsById, expandedIds]
  );

  const runObsAction = useCallback(
    async (
      id: string | number,
      fallback: string,
      fn: () => Promise<void>,
      refreshRoadmap = false
    ) => {
      setBusyId(String(id));
      setError(null);
      try {
        await fn();
        await loadObservations();
        if (refreshRoadmap) onSynced?.();
      } catch (err) {
        console.warn('[useProjectMemoryData] Action failed:', err);
        if (mountedRef.current) setError(extractErrorMessage(err, fallback));
      } finally {
        if (mountedRef.current) setBusyId(null);
      }
    },
    [loadObservations, onSynced]
  );

  const runSyncOdds = useCallback(
    async (
      activeQuery: string,
      formatNotice: (res: ProjectMemorySyncResultDto) => string,
      errorFallback: string
    ) => {
      setSyncing(true);
      setError(null);
      setNotice(null);
      try {
        const res = await syncProjectMemoryOdds(cwd, false);
        if (mountedRef.current) setNotice(formatNotice(res));
        await Promise.all([loadObservations(activeQuery), loadConflictsAndHealth()]);
        onSynced?.();
      } catch (err) {
        console.warn('[useProjectMemoryData] Failed to sync ODDs:', err);
        if (mountedRef.current) setError(extractErrorMessage(err, errorFallback));
      } finally {
        if (mountedRef.current) setSyncing(false);
      }
    },
    [cwd, loadConflictsAndHealth, loadObservations, onSynced]
  );

  const runGitSync = useCallback(
    async (
      mode: 'export' | 'import',
      messages: {
        missingCwd: string;
        exportNotice: (res: ProjectMemoryGitSyncExportDto) => string;
        importNotice: (res: ProjectMemoryGitSyncImportDto) => string;
        errorFallback: string;
      }
    ) => {
      if (!cwd?.trim()) {
        setError(messages.missingCwd);
        return;
      }
      setGitSyncing(mode);
      setError(null);
      setNotice(null);
      try {
        const res = await gitSyncProjectMemory(mode, cwd);
        if (mountedRef.current) {
          setNotice(
            mode === 'export'
              ? messages.exportNotice(res as ProjectMemoryGitSyncExportDto)
              : messages.importNotice(res as ProjectMemoryGitSyncImportDto)
          );
        }
        if (mode === 'import') {
          await Promise.all([loadObservations(), loadConflictsAndHealth()]);
          onSynced?.();
        }
      } catch (err) {
        console.warn(`[useProjectMemoryData] Git ${mode} failed:`, err);
        if (mountedRef.current) setError(extractErrorMessage(err, messages.errorFallback));
      } finally {
        if (mountedRef.current) setGitSyncing(null);
      }
    },
    [cwd, loadConflictsAndHealth, loadObservations, onSynced]
  );

  const runImportDb = useCallback(
    async (
      dbPath: string,
      sourceProject: string,
      messages: {
        missingPath: string;
        successNotice: (imported: number, skipped: number) => string;
        errorFallback: string;
      }
    ): Promise<boolean> => {
      if (!dbPath.trim()) {
        setError(messages.missingPath);
        return false;
      }
      setImporting(true);
      setError(null);
      setNotice(null);
      try {
        const res = await importProjectMemoryDb({
          dbPath,
          cwd,
          sourceProject: sourceProject.trim() || null,
        });
        if (mountedRef.current) {
          setNotice(
            messages.successNotice(
              res.importedObservations ?? res.importedCount ?? 0,
              res.skippedObservations ?? res.skippedCount ?? 0
            )
          );
        }
        await Promise.all([loadObservations(), loadConflictsAndHealth()]);
        onSynced?.();
        return true;
      } catch (err) {
        console.warn('[useProjectMemoryData] Failed to import External SQLite DB:', err);
        if (mountedRef.current) setError(extractErrorMessage(err, messages.errorFallback));
        return false;
      } finally {
        if (mountedRef.current) setImporting(false);
      }
    },
    [cwd, loadConflictsAndHealth, loadObservations, onSynced]
  );

  return {
    observations,
    conflicts,
    doctorReport,
    loading,
    conflictsLoading,
    busyId,
    syncing,
    gitSyncing,
    importing,
    notice,
    setNotice,
    error,
    setError,
    expandedIds,
    detailsById,
    loadObservations,
    loadConflictsAndHealth,
    toggleDetail,
    runObsAction,
    runSyncOdds,
    runGitSync,
    runImportDb,
  };
}
