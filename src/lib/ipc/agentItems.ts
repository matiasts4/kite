import { invokeCommand } from './core';

export type AgentWorkItemStatus =
  | 'planned'
  | 'working'
  | 'waiting'
  | 'needs_you'
  | 'done'
  | 'canceled';

export interface AgentWorkItemOption {
  id: string;
  label: string;
  description?: string | null;
  recommended?: boolean;
}

export type SensitiveGateKind =
  | 'live_tool_approval'
  | 'worktree_merge_approval'
  | 'commit_approval'
  | 'campaign_launch_approval';

export interface AgentWorkItem {
  id: string;
  agentId: string;
  title: string;
  description?: string | null;
  status: AgentWorkItemStatus | string;
  question?: string | null;
  options: AgentWorkItemOption[];
  answer?: string | null;
  selectedOptionId?: string | null;
  waitNote?: string | null;
  linkedThreadId?: string | null;
  linkedDispatchId?: string | null;
  externalUrl?: string | null;
  snoozeUntilUnixMs?: number | null;
  gateKind?: SensitiveGateKind | string | null;
  approvalRequestId?: string | null;
  linkedRoutineId?: string | null;
  linkedCampaignId?: string | null;
  sensitiveModules?: string[];
  targetPaths?: string[];
  commandPreview?: string | null;
  diffStat?: string | null;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
  version: number;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  answeredAtUnixMs?: number | null;
}

export interface AgentItemsRailSummary {
  needsYouCount: number;
  snoozedCount: number;
  activeItemCount: number;
  workingCount: number;
  waitingCount: number;
  plannedCount: number;
  doneCount: number;
  sensitiveApprovalCount?: number;
  sensitiveModules?: string[];
}

export function isSensitiveApprovalItem(
  item: Pick<AgentWorkItem, 'gateKind' | 'sensitiveModules'> | null | undefined,
): boolean {
  if (!item) return false;
  return Boolean(item.gateKind || (Array.isArray(item.sensitiveModules) && item.sensitiveModules.length > 0));
}

export interface ListAgentWorkItemsResponse {
  agentId: string;
  items: AgentWorkItem[];
  summary: AgentItemsRailSummary;
}

export interface CreateAgentWorkItemParams {
  agentId: string;
  title: string;
  description?: string | null;
  status?: AgentWorkItemStatus;
  question?: string | null;
  options?: AgentWorkItemOption[];
  waitNote?: string | null;
  linkedThreadId?: string | null;
  linkedDispatchId?: string | null;
  externalUrl?: string | null;
}

export interface CreateAgentWorkItemResponse {
  created: boolean;
  item: AgentWorkItem;
  summary: AgentItemsRailSummary;
}

export interface UpdateAgentWorkItemParams {
  agentId: string;
  itemId: string;
  expectedVersion: number;
  title?: string;
  description?: string | null;
  status?: AgentWorkItemStatus;
  question?: string | null;
  options?: AgentWorkItemOption[];
  waitNote?: string | null;
  linkedThreadId?: string | null;
  linkedDispatchId?: string | null;
  externalUrl?: string | null;
  snoozeUntilUnixMs?: number | null;
}

export interface UpdateAgentWorkItemResponse {
  updated: boolean;
  item: AgentWorkItem;
  summary: AgentItemsRailSummary;
}

export interface AnswerAgentWorkItemParams {
  agentId: string;
  itemId: string;
  expectedVersion: number;
  optionId?: string | null;
  answer?: string | null;
}

export interface AnswerAgentWorkItemResponse {
  answered: boolean;
  item: AgentWorkItem;
  summary: AgentItemsRailSummary;
}

export interface DeleteAgentWorkItemResponse {
  deleted: boolean;
  itemId: string;
  summary: AgentItemsRailSummary;
}

export function isVersionConflictError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : '';
  return raw.includes('version_conflict');
}

export async function listAgentWorkItems(
  agentId: string,
  status?: AgentWorkItemStatus | 'all',
): Promise<ListAgentWorkItemsResponse> {
  return invokeCommand<ListAgentWorkItemsResponse>('list_agent_work_items', {
    agentId,
    ...(status ? { status } : {}),
  });
}

export async function createAgentWorkItem(
  params: CreateAgentWorkItemParams,
): Promise<CreateAgentWorkItemResponse> {
  return invokeCommand<CreateAgentWorkItemResponse>('create_agent_work_item', {
    agentId: params.agentId,
    title: params.title,
    description: params.description ?? null,
    status: params.status ?? 'planned',
    question: params.question ?? null,
    options: params.options ?? [],
    waitNote: params.waitNote ?? null,
    linkedThreadId: params.linkedThreadId ?? null,
    linkedDispatchId: params.linkedDispatchId ?? null,
    externalUrl: params.externalUrl ?? null,
  });
}

export async function updateAgentWorkItem(
  params: UpdateAgentWorkItemParams,
): Promise<UpdateAgentWorkItemResponse> {
  return invokeCommand<UpdateAgentWorkItemResponse>('update_agent_work_item', {
    agentId: params.agentId,
    itemId: params.itemId,
    expectedVersion: params.expectedVersion,
    ...(params.title !== undefined ? { title: params.title } : {}),
    ...(params.description !== undefined ? { description: params.description } : {}),
    ...(params.status !== undefined ? { status: params.status } : {}),
    ...(params.question !== undefined ? { question: params.question } : {}),
    ...(params.options !== undefined ? { options: params.options } : {}),
    ...(params.waitNote !== undefined ? { waitNote: params.waitNote } : {}),
    ...(params.linkedThreadId !== undefined ? { linkedThreadId: params.linkedThreadId } : {}),
    ...(params.linkedDispatchId !== undefined ? { linkedDispatchId: params.linkedDispatchId } : {}),
    ...(params.externalUrl !== undefined ? { externalUrl: params.externalUrl } : {}),
    ...(params.snoozeUntilUnixMs !== undefined
      ? { snoozeUntilUnixMs: params.snoozeUntilUnixMs }
      : {}),
  });
}

export async function answerAgentWorkItem(
  params: AnswerAgentWorkItemParams,
): Promise<AnswerAgentWorkItemResponse> {
  return invokeCommand<AnswerAgentWorkItemResponse>('answer_agent_work_item', {
    agentId: params.agentId,
    itemId: params.itemId,
    expectedVersion: params.expectedVersion,
    ...(params.optionId !== undefined ? { optionId: params.optionId } : {}),
    ...(params.answer !== undefined ? { answer: params.answer } : {}),
  });
}

export async function deleteAgentWorkItem(
  agentId: string,
  itemId: string,
): Promise<DeleteAgentWorkItemResponse> {
  return invokeCommand<DeleteAgentWorkItemResponse>('delete_agent_work_item', {
    agentId,
    itemId,
  });
}
