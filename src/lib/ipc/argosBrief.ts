import { invokeCommand } from './core';
import type { AgentWorkItemOption } from './agentItems';

export const ARGOS_PRIMARY_AGENT_ID = 'a1111111-1111-4111-8111-111111111111';

export function isArgosPrimaryAgentId(agentId: string | null | undefined): boolean {
  return (agentId ?? '').trim() === ARGOS_PRIMARY_AGENT_ID;
}

export type ArgosBriefPeriod = 'morning' | 'evening' | 'on_demand';
export type NotificationTier = 'silent' | 'digest' | 'now';
export type ReminderKind = 'time' | 'condition';
export type ReminderStatus = 'pending' | 'triggered' | 'canceled';

export interface ArgosAutonomousActionWhy {
  decidingLayer: string;
  decidingLabel: string;
  reason: string;
}

export interface ArgosCompletedWorkItem {
  id: string;
  title: string;
  linkedThreadId?: string | null;
  updatedAtUnixMs: number;
}

export interface ArgosAutonomousActionSummary {
  entryId: string;
  threadId: string;
  toolName: string;
  actionSummary: string;
  targetPath?: string | null;
  why: ArgosAutonomousActionWhy;
  checkpointRef?: string | null;
  undoKind?: string | null;
  undoTarget?: string | null;
  undoable: boolean;
  undone: boolean;
  createdAtUnixMs: number;
}

export interface ArgosAgentDoneGroup {
  agentId: string;
  agentName: string;
  completedItems: ArgosCompletedWorkItem[];
  autonomousActions: ArgosAutonomousActionSummary[];
  totalDoneCount: number;
}

export interface ArgosReadyMandateSummary {
  id: string;
  title: string;
  scope: string;
  linkedOdd?: string | null;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
  host: string;
  spentUsd: number;
  spentTokens: number;
  updatedAtUnixMs: number;
}

export interface ArgosNeedsYouDecision {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  question?: string | null;
  description?: string | null;
  options: AgentWorkItemOption[];
  gateKind?: string | null;
  sensitiveModules: string[];
  linkedThreadId?: string | null;
  worktreeBranch?: string | null;
  version: number;
  updatedAtUnixMs: number;
}

export interface ArgosPendingOddTask {
  slug: string;
  specTitle: string;
  relativePath: string;
  taskId: string;
  description: string;
}

export interface ArgosUnmergedBranch {
  mandateId: string;
  title: string;
  status: string;
  worktreeBranch: string;
  worktreePath?: string | null;
  host: string;
}

export interface ArgosDirtyWorkspace {
  workspaceId: string;
  workspaceName: string;
  branch?: string | null;
  dirtyFileCount: number;
  samplePaths: string[];
}

export interface ArgosPendingConsolidated {
  openOddTasks: ArgosPendingOddTask[];
  openNeedsYouCount: number;
  unmergedMandateBranches: ArgosUnmergedBranch[];
  dirtyGitWorkspaces: ArgosDirtyWorkspace[];
  totalCount: number;
}

export interface RoutedProactiveItem {
  id: string;
  sourceAgentId: string;
  sourceAgentName: string;
  kind: string;
  dedupKey: string;
  title: string;
  body: string;
  tier: string;
  linkedThreadId?: string | null;
  linkedItemId?: string | null;
  count: number;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface ReactiveReminderRecord {
  id: string;
  ownerThreadId: string;
  agentId: string;
  kind: ReminderKind;
  title: string;
  message?: string | null;
  tier: NotificationTier;
  dueAtUnixMs?: number | null;
  targetThreadId?: string | null;
  conditionLabel?: string | null;
  status: ReminderStatus;
  linkedWatchId?: string | null;
  triggeredAtUnixMs?: number | null;
  deliveredTier?: string | null;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface ArgosCostSpentSummary {
  freeLaneTodayUsd: number;
  freeLaneTodayTokens: number;
  freeLaneTodayMinutes: number;
  freeLaneDailyLimitUsd: number;
  freeLaneExhausted: boolean;
  mandatesSpentUsd: number;
  mandatesSpentTokens: number;
  mandatesSpentMinutes: number;
  totalUsd: number;
  totalTokens: number;
}

export interface ArgosBriefSnapshot {
  period: ArgosBriefPeriod;
  generatedAtUnixMs: number;
  argosAgentId: string;
  donePerAgent: ArgosAgentDoneGroup[];
  readyToReview: ArgosReadyMandateSummary[];
  needsYouBatch: ArgosNeedsYouDecision[];
  pendingItems: ArgosPendingConsolidated;
  routedItems: RoutedProactiveItem[];
  reminders: ReactiveReminderRecord[];
  costSpent: ArgosCostSpentSummary;
}

export interface BatchDecisionInput {
  agentId: string;
  itemId: string;
  expectedVersion?: number;
  optionId?: string;
  answer?: string;
  resumeThread?: boolean;
}

export interface BatchDecisionResultEntry {
  agentId: string;
  itemId: string;
  ok: boolean;
  error?: string;
}

export interface BatchAnswerResponse {
  results: BatchDecisionResultEntry[];
  answeredCount: number;
  failedCount: number;
  brief?: ArgosBriefSnapshot;
}

export interface CreateArgosReminderInput {
  ownerThreadId?: string;
  agentId?: string;
  kind?: ReminderKind;
  title: string;
  message?: string;
  tier?: NotificationTier;
  dueAtUnixMs?: number;
  when?: string;
  tzOffsetMinutes?: number;
  targetThreadId?: string;
  conditionLabel?: string;
}

export interface ListArgosRemindersInput {
  ownerThreadId?: string;
  status?: ReminderStatus | 'all';
}

export async function getArgosBrief(params?: {
  period?: ArgosBriefPeriod;
  workspacePath?: string;
  workspaceId?: string;
}): Promise<ArgosBriefSnapshot | null> {
  return invokeCommand<ArgosBriefSnapshot | null>('get_argos_brief', params ?? {});
}

export async function batchAnswerArgosNeedsYou(
  decisions: BatchDecisionInput[],
): Promise<BatchAnswerResponse> {
  return invokeCommand<BatchAnswerResponse>('batch_answer_argos_needs_you', { decisions });
}

export async function createArgosReminder(
  input: CreateArgosReminderInput,
): Promise<{ reminder: ReactiveReminderRecord }> {
  return invokeCommand<{ reminder: ReactiveReminderRecord }>('create_argos_reminder', {
    ...input,
  });
}

export async function listArgosReminders(
  input?: ListArgosRemindersInput,
): Promise<{ reminders: ReactiveReminderRecord[] }> {
  return invokeCommand<{ reminders: ReactiveReminderRecord[] }>(
    'list_argos_reminders',
    input ? { ...input } : {},
  );
}

export async function cancelArgosReminder(
  reminderId: string,
): Promise<{ reminder: ReactiveReminderRecord }> {
  return invokeCommand<{ reminder: ReactiveReminderRecord }>('cancel_argos_reminder', {
    reminderId,
  });
}

export async function evaluateDueArgosReminders(
  nowUnixMs?: number,
): Promise<{ triggered: ReactiveReminderRecord[] }> {
  return invokeCommand<{ triggered: ReactiveReminderRecord[] }>(
    'evaluate_due_argos_reminders',
    typeof nowUnixMs === 'number' ? { nowUnixMs } : {},
  );
}
