import { invokeCommand } from './core';

export type AgentLearningCategory =
  | 'preference'
  | 'dislike'
  | 'convention'
  | 'constraint'
  | 'decision'
  | 'open_odd';

export type AgentLearningSourceKind = 'odd' | 'prompt' | 'manual' | 'agent';

export type AgentLearningStatus = 'active' | 'pending_review' | 'dismissed';

export type AgentLearningConfidence = 'explicit' | 'inferred';

export type AgentLearningReviewAction =
  | 'approve'
  | 'dismiss'
  | 'pin'
  | 'unpin'
  | 'forget'
  | 'promote_to_shared';

export interface AgentLearningRecord {
  id: string;
  agentId: string;
  text: string;
  summary: string;
  category: AgentLearningCategory;
  sourceKind: AgentLearningSourceKind;
  sourceRef: string;
  workspaceId?: string | null;
  linkedThreadId?: string | null;
  status: AgentLearningStatus;
  confidence: AgentLearningConfidence;
  learnedAtUnixMs: number;
  lastSeenAtUnixMs: number;
  seenCount: number;
  pinned: boolean;
}

export interface AgentLearningSummary {
  agentId: string;
  activeCount: number;
  pendingReviewCount: number;
  dismissedCount: number;
  fromOddCount: number;
  fromPromptCount: number;
  fromManualCount: number;
  pinnedCount: number;
  lastOddSyncUnixMs?: number | null;
  recentEntries: AgentLearningRecord[];
}

export interface ListAgentLearningsParams {
  agentId: string;
  status?: AgentLearningStatus;
  sourceKind?: AgentLearningSourceKind;
  category?: AgentLearningCategory;
  includeWorkspacePending?: boolean;
}

export interface ListAgentLearningsResponse {
  schemaVersion: number;
  agentId: string;
  entries: AgentLearningRecord[];
  summary: AgentLearningSummary;
}

export interface SyncAgentOddLearningsParams {
  agentId: string;
  workspacePath?: string;
  workspaceId?: string;
  force?: boolean;
}

export interface SyncAgentOddLearningsResponse {
  schemaVersion: number;
  agentId: string;
  syncedFiles: number;
  skippedFiles: number;
  addedCount: number;
  updatedCount: number;
  entries: AgentLearningRecord[];
  summary: AgentLearningSummary;
}

export interface ReviewAgentLearningParams {
  agentId: string;
  learningId: string;
  action: AgentLearningReviewAction;
  confirmedByBuilder?: boolean;
}

export interface ReviewAgentLearningResponse {
  ok: boolean;
  agentId: string;
  entry: AgentLearningRecord | null;
  summary: AgentLearningSummary;
}

export async function listAgentLearnings(
  params: ListAgentLearningsParams,
): Promise<ListAgentLearningsResponse> {
  return invokeCommand<ListAgentLearningsResponse>('list_agent_learnings', {
    agentId: params.agentId,
    ...(params.status ? { status: params.status } : {}),
    ...(params.sourceKind ? { sourceKind: params.sourceKind } : {}),
    ...(params.category ? { category: params.category } : {}),
    ...(params.includeWorkspacePending !== undefined
      ? { includeWorkspacePending: params.includeWorkspacePending }
      : {}),
  });
}

export async function syncAgentOddLearnings(
  params: SyncAgentOddLearningsParams,
): Promise<SyncAgentOddLearningsResponse> {
  return invokeCommand<SyncAgentOddLearningsResponse>('sync_agent_odd_learnings', {
    agentId: params.agentId,
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
    ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
    ...(params.force !== undefined ? { force: params.force } : {}),
  });
}

export async function reviewAgentLearning(
  params: ReviewAgentLearningParams,
): Promise<ReviewAgentLearningResponse> {
  return invokeCommand<ReviewAgentLearningResponse>('review_agent_learning', {
    agentId: params.agentId,
    learningId: params.learningId,
    action: params.action,
    ...(params.confirmedByBuilder !== undefined
      ? { confirmedByBuilder: params.confirmedByBuilder }
      : {}),
  });
}

export async function getAgentLearningSummary(
  agentId: string,
): Promise<AgentLearningSummary> {
  return invokeCommand<AgentLearningSummary>('get_agent_learning_summary', {
    agentId,
  });
}
