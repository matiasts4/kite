import type {
  AgentMindSnapshot,
  CuratorReport,
  EstopStatus,
  LearnedSkillSummary,
  PendingMindWrite,
  PromptFootprint,
  SkillGuardReport,
  SkillLedgerDiff,
  SkillLedgerEntry,
} from '../../components/views/agents/types';
import { invokeCommand } from './core';

export type {
  CuratorReport,
  EstopStatus,
  PendingMindWrite,
  PromptFootprint,
  PromptSectionFootprint,
  SkillGuardFinding,
  SkillGuardReport,
  SkillLedgerDiff,
  SkillLedgerEntry,
} from '../../components/views/agents/types';

export interface ListAgentPendingWritesResponse {
  agentId: string;
  entries: PendingMindWrite[];
  pendingCount: number;
}

export interface ReviewPendingWriteResponse {
  ok: boolean;
  entry: PendingMindWrite;
}

export interface BatchReviewPendingWritesResponse {
  agentId: string;
  approved: boolean;
  processed: PendingMindWrite[];
  errors: Array<{ id: string; code: string; message: string }>;
  pendingCount: number;
}

export interface ListSkillLedgerResponse {
  agentId: string;
  skillId?: string | null;
  entries: SkillLedgerEntry[];
}

export interface RollbackSkillLedgerResponse {
  rolledBack: boolean;
  skillId: string;
  entry: SkillLedgerEntry;
  skill: LearnedSkillSummary;
}

export interface SetAgentSkillFlagsResponse {
  ok: boolean;
  agentId: string;
  skill: LearnedSkillSummary;
}

export interface ListArchivedSkillsResponse {
  agentId: string;
  skills: LearnedSkillSummary[];
}

export interface RestoreArchivedSkillResponse {
  restored: boolean;
  skillId: string;
  entry: SkillLedgerEntry;
  mind: AgentMindSnapshot;
}

export interface PinThreadItemResponse {
  ok: boolean;
  threadId: string;
  itemId: string;
  pinned: boolean;
}

export interface AskThreadSideQuestionResponse {
  ok?: boolean;
  threadId?: string;
  question?: string;
  answer: string;
  ephemeral?: boolean;
}

export async function getAgentPromptFootprint(agentId: string): Promise<PromptFootprint> {
  return invokeCommand<PromptFootprint>('get_agent_prompt_footprint', { agentId });
}

export async function listAgentPendingWrites(
  agentId: string,
  status?: string,
): Promise<ListAgentPendingWritesResponse> {
  return invokeCommand<ListAgentPendingWritesResponse>('list_agent_pending_writes', {
    agentId,
    ...(status !== undefined ? { status } : {}),
  });
}

export async function approveAgentPendingWrite(
  agentId: string,
  writeId: string,
): Promise<ReviewPendingWriteResponse> {
  return invokeCommand<ReviewPendingWriteResponse>('approve_agent_pending_write', {
    agentId,
    writeId,
  });
}

export async function rejectAgentPendingWrite(
  agentId: string,
  writeId: string,
): Promise<ReviewPendingWriteResponse> {
  return invokeCommand<ReviewPendingWriteResponse>('reject_agent_pending_write', {
    agentId,
    writeId,
  });
}

export async function batchReviewAgentPendingWrites(
  agentId: string,
  ids: string[],
  approve: boolean,
): Promise<BatchReviewPendingWritesResponse> {
  return invokeCommand<BatchReviewPendingWritesResponse>('batch_review_agent_pending_writes', {
    agentId,
    ids,
    approve,
  });
}

export async function listSkillLedger(
  agentId: string,
  skillId?: string,
  limit?: number,
): Promise<ListSkillLedgerResponse> {
  return invokeCommand<ListSkillLedgerResponse>('list_skill_ledger', {
    agentId,
    ...(skillId !== undefined ? { skillId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
}

export async function diffSkillLedgerEntry(
  agentId: string,
  entryId: string,
): Promise<SkillLedgerDiff> {
  return invokeCommand<SkillLedgerDiff>('diff_skill_ledger_entry', {
    agentId,
    entryId,
  });
}

export async function rollbackSkillLedgerEntry(
  agentId: string,
  entryId: string,
  mode?: 'revert_entry_change' | 'restore_entry_snapshot',
): Promise<RollbackSkillLedgerResponse> {
  return invokeCommand<RollbackSkillLedgerResponse>('rollback_skill_ledger_entry', {
    agentId,
    entryId,
    ...(mode !== undefined ? { mode } : {}),
  });
}

export async function setAgentSkillFlags(
  agentId: string,
  skillId: string,
  flags: {
    locked?: boolean;
    pinned?: boolean;
    alwaysInline?: boolean;
    state?: string;
  },
): Promise<SetAgentSkillFlagsResponse> {
  return invokeCommand<SetAgentSkillFlagsResponse>('set_agent_skill_flags', {
    agentId,
    skillId,
    ...flags,
  });
}

export async function listArchivedSkills(
  agentId: string,
): Promise<ListArchivedSkillsResponse> {
  return invokeCommand<ListArchivedSkillsResponse>('list_archived_skills', {
    agentId,
  });
}

export async function restoreArchivedSkill(
  agentId: string,
  skillId: string,
): Promise<RestoreArchivedSkillResponse> {
  return invokeCommand<RestoreArchivedSkillResponse>('restore_archived_skill', {
    agentId,
    skillId,
  });
}

export async function scanAgentSkillGuard(
  skillId: string,
  content: string,
): Promise<SkillGuardReport> {
  return invokeCommand<SkillGuardReport>('scan_agent_skill_guard', {
    skillId,
    content,
  });
}

export async function runAgentSkillCurator(
  agentId: string,
  dryRun?: boolean,
  force?: boolean,
): Promise<CuratorReport> {
  return invokeCommand<CuratorReport>('run_agent_skill_curator', {
    agentId,
    ...(dryRun !== undefined ? { dryRun } : {}),
    ...(force !== undefined ? { force } : {}),
  });
}

export async function getEstopStatus(): Promise<EstopStatus> {
  return invokeCommand<EstopStatus>('get_estop_status');
}

export async function activateEstop(
  reason?: string,
  activatedBy?: string,
): Promise<EstopStatus> {
  return invokeCommand<EstopStatus>('activate_estop', {
    ...(reason !== undefined ? { reason } : {}),
    ...(activatedBy !== undefined ? { activatedBy } : {}),
  });
}

export async function resumeEstop(): Promise<EstopStatus> {
  return invokeCommand<EstopStatus>('resume_estop');
}

export async function pinThreadItem(
  threadId: string,
  itemId: string,
  pinned: boolean,
): Promise<PinThreadItemResponse> {
  return invokeCommand<PinThreadItemResponse>('pin_thread_item', {
    threadId,
    itemId,
    pinned,
  });
}

export async function askThreadSideQuestion(
  threadId: string,
  question: string,
): Promise<AskThreadSideQuestionResponse> {
  return invokeCommand<AskThreadSideQuestionResponse>('ask_thread_side_question', {
    threadId,
    question,
  });
}
