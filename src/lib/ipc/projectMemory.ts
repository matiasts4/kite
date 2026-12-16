import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from './core';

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

export type ProjectMemoryScope = 'project' | 'personal' | 'global';
export type ProjectMemoryMatchMode = 'all' | 'any';
export type ProjectMemoryRelationKind =
  | 'supersedes'
  | 'fixes'
  | 'conflicts_with'
  | 'compatible'
  | 'related'
  | 'scoped'
  | 'not_conflict';
export type ProjectMemoryGitSyncMode = 'export' | 'import';

export interface ProjectMemoryResolutionDto {
  cwd: string;
  project: string | null;
  projectSource: string;
  availableProjects: string[];
  recoveryToken: string | null;
  knownInDb: boolean;
}

export interface ProjectMemorySearchFilteredParams {
  cwd?: string | null;
  projectKey?: string | null;
  allProjects?: boolean;
  query?: string;
  scope?: ProjectMemoryScope | string | null;
  obsType?: string | null;
  status?: string | null;
  matchMode?: ProjectMemoryMatchMode;
  includeSuperseded?: boolean;
  limit?: number;
}

export interface ProjectMemoryStatsSnapshotDto {
  projectKey: string;
  activeCount: number;
  supersededCount: number;
  pinnedCount: number;
  lessonCount: number;
  decisionCount: number;
  oddCount: number;
  reviewDueCount: number;
  relationCount: number;
  sessionCount: number;
}

export interface ProjectMemorySearchFilteredResultDto {
  projectKey?: string | null;
  allProjects: boolean;
  count: number;
  observations: ProjectMemoryObservationDto[];
  stats?: ProjectMemoryStatsSnapshotDto | null;
}

export interface ProjectMemoryUpdateParams {
  id: number;
  cwd?: string | null;
  projectKey?: string | null;
  title?: string;
  content?: string;
  obsType?: string;
  topicKey?: string;
  scope?: ProjectMemoryScope | string;
  status?: ProjectMemoryStatus | string;
  pinned?: boolean;
}

export interface ProjectMemoryTimelineDto {
  projectKey: string;
  focus: ProjectMemoryObservationDto;
  before: ProjectMemoryObservationDto[];
  after: ProjectMemoryObservationDto[];
  totalInProject: number;
}

export interface ProjectMemoryPendingJudgmentDto {
  id: number;
  syncId: string;
  sourceId: number;
  targetId: number;
  relation: string;
  reason: string;
  evidence: string;
  confidence: number;
  judgmentStatus: string;
  sourceTitle?: string | null;
  targetTitle?: string | null;
  targetSummary?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectMemoryConflictsListDto {
  projectKey?: string | null;
  count: number;
  judgments: ProjectMemoryPendingJudgmentDto[];
}

export interface ProjectMemoryRelationDto {
  id: number;
  sourceId: number;
  targetId: number;
  relation: string;
  reason: string;
  evidence: string;
  confidence: number;
  judgmentStatus: string;
  createdAt: number;
  updatedAt: number;
  sourceTitle?: string | null;
  targetTitle?: string | null;
}

export interface ProjectMemoryJudgeSingleParams {
  judgmentId: string | number;
  relation: ProjectMemoryRelationKind | string;
  reason?: string;
  evidence?: string;
  confidence?: number;
  actor?: string;
  modelProvenance?: string;
  cwd?: string | null;
  projectKey?: string | null;
}

export interface ProjectMemoryJudgeManyParams {
  judgments: Array<Omit<ProjectMemoryJudgeSingleParams, 'cwd' | 'projectKey'>>;
  cwd?: string | null;
  projectKey?: string | null;
}

export type ProjectMemoryJudgeParams =
  | ProjectMemoryJudgeSingleParams
  | ProjectMemoryJudgeManyParams;

export interface ProjectMemoryJudgmentResultDto {
  judgmentId: string;
  relation?: ProjectMemoryRelationDto | null;
  syncId?: string | null;
  applied: boolean;
  targetSuperseded: boolean;
  message: string;
}

export interface ProjectMemoryJudgeManyResultDto {
  count: number;
  results: ProjectMemoryJudgmentResultDto[];
}

export interface ProjectMemoryCompareParams {
  idA: number;
  idB: number;
  relation: ProjectMemoryRelationKind | string;
  confidence?: number;
  reasoning?: string;
  model?: string;
  actor?: string;
  cwd?: string | null;
  projectKey?: string | null;
}

export interface ProjectMemoryCompareResultDto {
  relation: ProjectMemoryRelationDto;
  syncId: string;
  cachedNotConflict: boolean;
  targetSuperseded: boolean;
}

export interface ProjectMemoryConsolidateParams {
  cwd?: string | null;
  projectKey?: string | null;
  sourceIds: number[];
  title: string;
  content: string;
  obsType?: string | null;
  topicKey?: string | null;
  scope?: ProjectMemoryScope | string | null;
  pinned?: boolean;
  confirm?: boolean;
  fingerprint?: string | null;
  sourceAgent?: string | null;
  sessionId?: string | null;
}

export interface ProjectMemoryConsolidateResultDto {
  applied: boolean;
  driftDetected: boolean;
  fingerprint: string;
  sourceIds: number[];
  sourceTitles: string[];
  survivorId?: number | null;
  survivor?: ProjectMemoryObservationDto | null;
  previewContent: string;
  message: string;
}

export interface ProjectMemoryProjectInfoDto {
  projectKey: string;
  observationCount: number;
  activeCount: number;
  pinnedCount: number;
  sessionCount: number;
  promptCount: number;
  lastUpdatedAt: number;
}

export interface ProjectMemoryListProjectsResultDto {
  count: number;
  projects: ProjectMemoryProjectInfoDto[];
}

export interface ProjectMemoryGitSyncExportDto {
  projectKey: string;
  memoryDir: string;
  exportedObservations: number;
  exportedRelations: number;
  skippedNonProjectScope: number;
  chunkFiles: string[];
  manifestSha256: string;
}

export interface ProjectMemoryGitSyncImportDto {
  projectKey: string;
  importedObservations: number;
  updatedObservations: number;
  skippedObservations: number;
  importedRelations: number;
  redactedCount: number;
  blockedCount: number;
}

export type ProjectMemoryGitSyncResultDto =
  | ProjectMemoryGitSyncExportDto
  | ProjectMemoryGitSyncImportDto;

export interface ProjectMemoryDoctorCheckDto {
  name: string;
  status: string;
  detail: string;
}

export interface ProjectMemoryDoctorReportDto {
  healthy: boolean;
  schemaVersion: number;
  nodeId: string;
  changeSeq: number;
  projectKey?: string | null;
  observationCount: number;
  ftsObservationCount: number;
  promptCount: number;
  ftsPromptCount: number;
  pendingJudgmentCount: number;
  overdueReviewCount: number;
  syncCursorLag: number;
  checks: ProjectMemoryDoctorCheckDto[];
}

/**
 * Resolves the canonical Project Memory key and ambiguity metadata for a workspace directory.
 */
export async function resolveProjectMemoryKey(
  cwd: string
): Promise<ProjectMemoryResolutionDto | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeFlatCommand<ProjectMemoryResolutionDto>('project_memory_resolve_project', {
    cwd: cwd.trim(),
  });
}

/**
 * Searches Project Memory observations with scope (`project | personal | global`), cross-project,
 * and match-mode (`all | any`) filtering.
 */
export async function searchProjectMemoryFiltered(
  params: ProjectMemorySearchFilteredParams = {}
): Promise<ProjectMemorySearchFilteredResultDto> {
  if (!isTauriEnvironment()) {
    return {
      projectKey: null,
      allProjects: Boolean(params.allProjects),
      count: 0,
      observations: [],
      stats: null,
    };
  }
  const raw = await invokeCommand<ProjectMemorySearchFilteredResultDto>(
    'project_memory_search_filtered',
    {
      cwd: normalizeCwd(params.cwd),
      projectKey: params.projectKey?.trim() || null,
      allProjects: params.allProjects ?? false,
      query: params.query?.trim() ?? '',
      scope: params.scope?.trim() || null,
      obsType: params.obsType?.trim() || null,
      status: params.status?.trim() || null,
      matchMode: params.matchMode ?? 'all',
      includeSuperseded: params.includeSuperseded ?? false,
      limit: params.limit ?? 50,
    }
  );
  const observations = normalizeObservationList(raw);
  return {
    projectKey: raw?.projectKey ?? null,
    allProjects: Boolean(raw?.allProjects),
    count: typeof raw?.count === 'number' ? raw.count : observations.length,
    observations,
    stats: raw?.stats ?? null,
  };
}

/**
 * Updates an existing Project Memory observation in place while archiving its previous revision.
 */
export async function updateProjectMemoryObservation(
  params: ProjectMemoryUpdateParams
): Promise<ProjectMemoryObservationDto> {
  const payload: Record<string, unknown> = {
    id: params.id,
    cwd: normalizeCwd(params.cwd),
    projectKey: params.projectKey?.trim() || null,
  };
  if (params.title !== undefined) payload.title = params.title;
  if (params.content !== undefined) payload.content = params.content;
  if (params.obsType !== undefined) payload.obsType = params.obsType;
  if (params.topicKey !== undefined) payload.topicKey = params.topicKey;
  if (params.scope !== undefined) payload.scope = params.scope;
  if (params.status !== undefined) payload.status = params.status;
  if (params.pinned !== undefined) payload.pinned = params.pinned;
  const raw = await invokeCommand<ProjectMemoryObservationDto>('project_memory_update', payload);
  return hydrateObservationEntry(raw);
}

/**
 * Fetches chronological neighboring observations before and after a focused observation ID.
 */
export async function getProjectMemoryTimeline(
  cwd: string,
  id: number,
  before = 5,
  after = 5
): Promise<ProjectMemoryTimelineDto | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  const raw = await invokeFlatCommand<ProjectMemoryTimelineDto>('project_memory_timeline', {
    cwd: cwd.trim(),
    id,
    before,
    after,
  });
  if (!raw || typeof raw !== 'object') return null;
  return {
    ...raw,
    focus: hydrateObservationEntry(raw.focus),
    before: Array.isArray(raw.before) ? raw.before.map(hydrateObservationEntry) : [],
    after: Array.isArray(raw.after) ? raw.after.map(hydrateObservationEntry) : [],
  };
}

/**
 * Lists unresolved candidate memory conflicts / pending relation judgments.
 */
export async function listProjectMemoryConflicts(
  cwd?: string | null,
  limit = 50
): Promise<ProjectMemoryConflictsListDto> {
  if (!isTauriEnvironment()) {
    return { projectKey: null, count: 0, judgments: [] };
  }
  const raw = await invokeFlatCommand<ProjectMemoryConflictsListDto>(
    'project_memory_list_conflicts',
    {
      cwd: normalizeCwd(cwd),
      limit,
    }
  );
  const judgments = Array.isArray(raw?.judgments) ? raw.judgments : [];
  return {
    projectKey: raw?.projectKey ?? null,
    count: typeof raw?.count === 'number' ? raw.count : judgments.length,
    judgments,
  };
}

/**
 * Records a verdict on one or more pending memory conflict judgments.
 */
export async function judgeProjectMemoryConflict(
  params: ProjectMemoryJudgeParams
): Promise<ProjectMemoryJudgmentResultDto | ProjectMemoryJudgeManyResultDto> {
  if ('judgments' in params) {
    return invokeCommand<ProjectMemoryJudgeManyResultDto>('project_memory_judge', {
      cwd: normalizeCwd(params.cwd),
      projectKey: params.projectKey?.trim() || null,
      judgments: params.judgments.map((item) => ({
        judgmentId: String(item.judgmentId),
        relation: item.relation,
        reason: item.reason ?? '',
        evidence: item.evidence ?? '',
        confidence: item.confidence,
        actor: item.actor,
        modelProvenance: item.modelProvenance,
      })),
    });
  }
  return invokeCommand<ProjectMemoryJudgmentResultDto>('project_memory_judge', {
    cwd: normalizeCwd(params.cwd),
    projectKey: params.projectKey?.trim() || null,
    judgmentId: String(params.judgmentId),
    relation: params.relation,
    reason: params.reason ?? '',
    evidence: params.evidence ?? '',
    confidence: params.confidence,
    actor: params.actor,
    modelProvenance: params.modelProvenance,
  });
}

/**
 * Explicitly compares two observations and persists their relation in the memory graph.
 */
export async function compareProjectMemoryObservations(
  params: ProjectMemoryCompareParams
): Promise<ProjectMemoryCompareResultDto> {
  return invokeCommand<ProjectMemoryCompareResultDto>('project_memory_compare', {
    idA: params.idA,
    idB: params.idB,
    relation: params.relation,
    confidence: params.confidence ?? 0.8,
    reasoning: params.reasoning ?? '',
    model: params.model?.trim() || null,
    actor: params.actor?.trim() || null,
    cwd: normalizeCwd(params.cwd),
    projectKey: params.projectKey?.trim() || null,
  });
}

/**
 * Previews (`confirm: false`) or atomically applies (`confirm: true` + `fingerprint`)
 * consolidation of two or more observations into one canonical entry.
 */
export async function consolidateProjectMemoryObservations(
  params: ProjectMemoryConsolidateParams
): Promise<ProjectMemoryConsolidateResultDto> {
  const raw = await invokeCommand<ProjectMemoryConsolidateResultDto>(
    'project_memory_consolidate',
    {
      cwd: normalizeCwd(params.cwd),
      projectKey: params.projectKey?.trim() || null,
      sourceIds: params.sourceIds,
      title: params.title.trim(),
      content: params.content.trim(),
      obsType: params.obsType?.trim() || null,
      topicKey: params.topicKey?.trim() || null,
      scope: params.scope?.trim() || null,
      pinned: params.pinned ?? false,
      confirm: params.confirm ?? false,
      fingerprint: params.fingerprint?.trim() || null,
      sourceAgent: params.sourceAgent?.trim() || null,
      sessionId: params.sessionId?.trim() || null,
    }
  );
  if (raw?.survivor) {
    return { ...raw, survivor: hydrateObservationEntry(raw.survivor) };
  }
  return raw;
}

/**
 * Lists all distinct projects stored in Kite Unified Memory with aggregate counts.
 */
export async function listProjectMemoryProjects(): Promise<ProjectMemoryListProjectsResultDto> {
  if (!isTauriEnvironment()) {
    return { count: 0, projects: [] };
  }
  const raw = await invokeFlatCommand<ProjectMemoryListProjectsResultDto>(
    'project_memory_list_projects'
  );
  const projects = Array.isArray(raw?.projects) ? raw.projects : [];
  return {
    count: typeof raw?.count === 'number' ? raw.count : projects.length,
    projects,
  };
}

/**
 * Exports or imports portable `.kite/memory/` Git chunks for the workspace project.
 */
export async function gitSyncProjectMemory(
  mode: ProjectMemoryGitSyncMode,
  cwd: string,
  projectKey?: string | null
): Promise<ProjectMemoryGitSyncResultDto> {
  return invokeCommand<ProjectMemoryGitSyncResultDto>('project_memory_git_sync', {
    mode,
    cwd: cwd.trim(),
    projectKey: projectKey?.trim() || null,
  });
}

/**
 * Runs read-only diagnostics on Kite Unified Memory (DB integrity, FTS parity, pending queues).
 */
export async function diagnoseProjectMemory(
  cwd?: string | null
): Promise<ProjectMemoryDoctorReportDto | null> {
  if (!isTauriEnvironment()) {
    return null;
  }
  return invokeFlatCommand<ProjectMemoryDoctorReportDto>('project_memory_doctor', {
    cwd: normalizeCwd(cwd),
  });
}
