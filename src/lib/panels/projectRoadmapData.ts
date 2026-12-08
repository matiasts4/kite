import { useCallback, useEffect, useRef, useState } from 'react';
import { copyWorkspacePath, invokeFlatCommand, isTauriEnvironment } from '../ipc/core';
import {
  getProjectMemoryObservation,
  type ProjectMemoryObservationDto,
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
