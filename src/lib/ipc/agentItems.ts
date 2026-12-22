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
  staleCount?: number;
  activeItemCount: number;
  workingCount: number;
  waitingCount: number;
  plannedCount: number;
  doneCount: number;
  sensitiveApprovalCount?: number;
  sensitiveModules?: string[];
}

export type SnoozePreset = 'later' | 'tomorrow' | 'monday' | 'week';

export interface AgentWorkLink {
  id: string;
  agentId: string;
  threadId: string;
  dispatchId?: string | null;
  subagentThreadId?: string | null;
  worktreePath?: string | null;
  prUrl?: string | null;
  status: 'active' | 'completed' | 'superseded' | string;
  updatedAtUnixMs: number;
  createdAtUnixMs: number;
}

export interface AgentCockpitSummary {
  agentId: string;
  needsYouCount: number;
  liveApprovalCount: number;
  pendingWritesCount: number;
  openItemsCount: number;
  snoozedCount: number;
  staleCount: number;
  workingCount: number;
  waitingCount: number;
  plannedCount: number;
  doneCount: number;
  upcomingCount: number;
  activeWorkLinksCount: number;
  prWatchCount: number;
  lastSummary?: string | null;
}

export interface PrWatchRecord {
  id: string;
  agentId: string;
  prSubject: string;
  prUrl?: string | null;
  linkedItemId?: string | null;
  state: 'active' | 'paused' | 'merged' | 'closed' | string;
  pauseReason?: string | null;
  ciConflictCycles: number;
  commentOnlyWakes: number;
  lastActivityUnixMs: number;
  updatedAtUnixMs: number;
}

export interface AgentJournalEntry {
  month: string;
  line: string;
  itemId?: string | null;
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
  snoozePreset?: SnoozePreset;
  force?: boolean;
  forceReason?: string | null;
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
    ...(params.snoozePreset !== undefined ? { snoozePreset: params.snoozePreset } : {}),
    ...(params.force !== undefined ? { force: params.force } : {}),
    ...(params.forceReason !== undefined ? { forceReason: params.forceReason } : {}),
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

export function isCloseGuardBlockedError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : '';
  return raw.includes('item_has_open_work');
}

export async function getAgentCockpitSummary(agentId: string): Promise<AgentCockpitSummary> {
  return invokeCommand<AgentCockpitSummary>('agent_cockpit_summary', { agentId });
}

export async function listAgentWorkLinks(
  agentId: string,
  includeClosed = false,
): Promise<{ agentId: string; links: AgentWorkLink[] }> {
  return invokeCommand<{ agentId: string; links: AgentWorkLink[] }>('list_agent_work_links', {
    agentId,
    includeClosed,
  });
}

export async function listPrWatches(
  agentId?: string,
): Promise<{ watches: PrWatchRecord[] }> {
  return invokeCommand<{ watches: PrWatchRecord[] }>('list_pr_watches', {
    ...(agentId ? { agentId } : {}),
  });
}

export async function startPrWatch(params: {
  agentId: string;
  prSubject?: string;
  prUrl?: string | null;
  linkedItemId?: string | null;
}): Promise<{ ok: boolean; watch: PrWatchRecord }> {
  return invokeCommand<{ ok: boolean; watch: PrWatchRecord }>('start_pr_watch', {
    agentId: params.agentId,
    ...(params.prSubject !== undefined ? { prSubject: params.prSubject } : {}),
    ...(params.prUrl !== undefined ? { prUrl: params.prUrl } : {}),
    ...(params.linkedItemId !== undefined ? { linkedItemId: params.linkedItemId } : {}),
  });
}

export async function pausePrWatch(
  agentId: string,
  watchId: string,
  reason = 'manual_stop',
): Promise<{ ok: boolean; watch: PrWatchRecord }> {
  return invokeCommand<{ ok: boolean; watch: PrWatchRecord }>('pause_pr_watch', {
    agentId,
    watchId,
    reason,
  });
}

export async function listAgentJournalEntries(
  agentId: string,
  limit = 50,
): Promise<{ agentId: string; entries: AgentJournalEntry[] }> {
  return invokeCommand<{ agentId: string; entries: AgentJournalEntry[] }>(
    'list_agent_journal_entries',
    { agentId, limit },
  );
}

export async function recordAgentMemoryEditorSave(
  agentId: string,
  before: string,
  after: string,
): Promise<{ ok: boolean; recordedRemovals: number }> {
  return invokeCommand<{ ok: boolean; recordedRemovals: number }>(
    'record_agent_memory_editor_save',
    { agentId, before, after },
  );
}

export async function stopAgentGroupCascade(
  groupId: string,
): Promise<{ ok: boolean; groupId: string; stoppedThroughUnixMs?: number }> {
  return invokeCommand<{ ok: boolean; groupId: string; stoppedThroughUnixMs?: number }>(
    'stop_agent_group_cascade',
    { groupId },
  );
}
