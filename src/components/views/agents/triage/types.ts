import type { AgentWorkItemOption } from '../../../../lib/ipc/agentItems';
import type { ArgosAutonomousActionSummary } from '../../../../lib/ipc/argosBrief';
import type { RoutineItem } from '../../routines/types';
import type { DiffData } from '../../chat/types';
import type { GitFileChange } from '../../files/gitTypes';

export type TriageTabId = 'ready' | 'decisions' | 'automations';

export type ReadyReviewSource = 'mandate' | 'slice' | 'work_item' | 'routine_run';
export type CheckBadgeStatus = 'passed' | 'failed' | 'pending';

export interface ReviewReadyItem {
  id: string;
  source: ReadyReviewSource;
  sourceId: string;
  agentId: string;
  agentName: string;
  title: string;
  summary: string;
  branchName: string | null;
  worktreePath: string | null;
  host: string;
  checkStatus: CheckBadgeStatus;
  diffStat: string | null;
  targetPaths: string[];
  diffData: DiffData | string | null;
  files: GitFileChange[];
  linkedThreadId: string | null;
  gateKind?: string | null;
  expectedVersion?: number;
  approvalItemId?: string | null;
  approvalExpectedVersion?: number;
  updatedAtUnixMs: number;
}

export type DecisionSource = 'needs_you' | 'mandate_proposal';

export interface DecisionInboxItem {
  id: string;
  source: DecisionSource;
  sourceId: string;
  agentId: string;
  agentName: string;
  title: string;
  question: string | null;
  description: string | null;
  gateKind: string | null;
  sensitiveModules: string[];
  options: AgentWorkItemOption[];
  linkedThreadId: string | null;
  worktreeBranch: string | null;
  expectedVersion?: number;
  scope?: string | null;
  estimatedTokens?: number;
  estimatedMinutes?: number;
  estimatedCostUsd?: number;
  updatedAtUnixMs: number;
}

export interface AutomationEntry {
  routine: RoutineItem;
  agentName: string;
  hostLabel: string;
  isWorktree: boolean;
}

export interface AutopilotUndoEntry {
  agentId: string;
  agentName: string;
  action: ArgosAutonomousActionSummary;
}
