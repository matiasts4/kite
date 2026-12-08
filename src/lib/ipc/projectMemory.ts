import { invokeFlatCommand, isTauriEnvironment } from './core';

export type ProjectMemoryObsType =
  | 'decision'
  | 'lesson'
  | 'architecture'
  | 'bugfix'
  | 'odd_state'
  | 'pattern'
  | 'config'
  | 'preference';

export type ProjectMemoryStatus = 'active' | 'superseded' | 'needs_review';

export interface ProjectMemoryObservationDto {
  id: number | string;
  syncId?: string;
  projectKey?: string;
  title: string;
  content: string;
  summary?: string;
  obsType: ProjectMemoryObsType | string;
  topicKey?: string | null;
  scope?: string | null;
  sourceKind?: string | null;
  sourceRef?: string | null;
  pinned: boolean;
  status: ProjectMemoryStatus | string;
  revisionCount: number;
  relationCount?: number;
  reviewAfter?: number | null;
  needsReview?: boolean;
  createdAt?: number;
  updatedAt?: number;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface ProjectMemorySearchParams {
  cwd?: string | null;
  query?: string;
  obsType?: string | null;
  status?: string | null;
  includeSuperseded?: boolean;
  limit?: number;
}

export interface ProjectMemorySaveParams {
  cwd?: string | null;
  title: string;
  content: string;
  obsType: string;
  topicKey?: string | null;
  scope?: string | null;
  sourceRef?: string | null;
  pinned?: boolean;
}

export interface ProjectMemorySyncResultDto {
  ok?: boolean;
  syncedFiles?: number;
  skippedFiles?: number;
  addedCount?: number;
  updatedCount?: number;
  syncedCount?: number;
  observationCount?: number;
  relationCount?: number;
  skippedCount?: number;
}

export interface ProjectMemoryImportResultDto {
  ok?: boolean;
  projectKey?: string;
  importedObservations?: number;
  skippedObservations?: number;
  importedSessions?: number;
  importedRelations?: number;
  redactedCount?: number;
  importedCount?: number;
  skippedCount?: number;
  message?: string;
}

function normalizeCwd(cwd?: string | null): string | null {
  return cwd?.trim() ? cwd.trim() : null;
}

function hydrateObservationEntry(raw: ProjectMemoryObservationDto): ProjectMemoryObservationDto {
  const body =
    typeof raw.content === 'string' && raw.content.trim().length > 0
      ? raw.content
      : (raw.summary ?? '');
  return {
    ...raw,
    content: body,
  };
}

function normalizeObservationList(raw: unknown): ProjectMemoryObservationDto[] {
  let list: ProjectMemoryObservationDto[] = [];
  if (Array.isArray(raw)) {
    list = raw as ProjectMemoryObservationDto[];
  } else if (raw && typeof raw === 'object') {
    const record = raw as {
      observations?: unknown;
      items?: unknown;
      results?: unknown;
    };
    if (Array.isArray(record.observations)) {
      list = record.observations as ProjectMemoryObservationDto[];
    } else if (Array.isArray(record.items)) {
      list = record.items as ProjectMemoryObservationDto[];
    } else if (Array.isArray(record.results)) {
      list = record.results as ProjectMemoryObservationDto[];
    }
  }
  return list.map(hydrateObservationEntry);
}

/**
 * Searches native Project Memory observations via FTS5 / structured filters.
 */
export async function searchProjectMemory(
  params: ProjectMemorySearchParams = {}
): Promise<ProjectMemoryObservationDto[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  const raw = await invokeFlatCommand<unknown>('project_memory_search', {
    cwd: normalizeCwd(params.cwd),
    query: params.query?.trim() ?? '',
    obsType: params.obsType?.trim() || null,
    status: params.status?.trim() || null,
    includeSuperseded: params.includeSuperseded ?? false,
    limit: params.limit ?? 50,
  });
  return normalizeObservationList(raw);
}

/**
 * Fetches a single Project Memory observation by ID.
 */
export async function getProjectMemoryObservation(
  id: number | string
): Promise<ProjectMemoryObservationDto | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  const raw = await invokeFlatCommand<unknown>('project_memory_get', { id });
  if (!raw || typeof raw !== 'object') return null;
  const wrapped = raw as { observation?: ProjectMemoryObservationDto | null };
  if ('observation' in wrapped) {
    return wrapped.observation ? hydrateObservationEntry(wrapped.observation) : null;
  }
  return hydrateObservationEntry(raw as ProjectMemoryObservationDto);
}

/**
 * Saves or upserts (via `topicKey`) a Project Memory observation.
 */
export async function saveProjectMemoryObservation(
  params: ProjectMemorySaveParams
): Promise<ProjectMemoryObservationDto | { id?: number | string; ok?: boolean }> {
  return invokeFlatCommand('project_memory_save', {
    cwd: normalizeCwd(params.cwd),
    title: params.title,
    content: params.content,
    obsType: params.obsType,
    topicKey: params.topicKey?.trim() || null,
    scope: params.scope?.trim() || null,
    sourceRef: params.sourceRef?.trim() || null,
    pinned: params.pinned ?? false,
  });
}

/**
 * Pins or unpins a Project Memory observation.
 */
export async function pinProjectMemoryObservation(
  id: number | string,
  pinned: boolean
): Promise<{ ok?: boolean; pinned?: boolean } | ProjectMemoryObservationDto> {
  return invokeFlatCommand('project_memory_pin', { id, pinned });
}

/**
 * Lists Project Memory observations due for review.
 */
export async function listProjectMemoryReviewQueue(
  cwd?: string | null,
  limit = 50
): Promise<ProjectMemoryObservationDto[]> {
  if (!isTauriEnvironment()) {
    return [];
  }
  const raw = await invokeFlatCommand<unknown>('project_memory_review_list', {
    cwd: normalizeCwd(cwd),
    limit,
  });
  return normalizeObservationList(raw);
}

/**
 * Marks a `needs_review` Project Memory observation as reviewed.
 */
export async function markProjectMemoryReviewed(
  id: number | string
): Promise<{ ok?: boolean } | ProjectMemoryObservationDto> {
  return invokeFlatCommand('project_memory_mark_reviewed', { id });
}

/**
 * Syncs workspace `odd/tasks/*.md` specs and graph relations into Project Memory.
 */
export async function syncProjectMemoryOdds(
  cwd?: string | null,
  force = false
): Promise<ProjectMemorySyncResultDto> {
  return invokeFlatCommand<ProjectMemorySyncResultDto>('project_memory_sync_odds', {
    cwd: normalizeCwd(cwd),
    force,
  });
}

/**
 * Imports observations safely from an external read-only SQLite database into Project Memory.
 */
export async function importProjectMemoryDb(params: {
  dbPath: string;
  cwd?: string | null;
  sourceProject?: string | null;
}): Promise<ProjectMemoryImportResultDto> {
  return invokeFlatCommand<ProjectMemoryImportResultDto>('project_memory_import_db', {
    dbPath: params.dbPath.trim(),
    cwd: normalizeCwd(params.cwd),
    sourceProject: params.sourceProject?.trim() || null,
  });
}
