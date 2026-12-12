import { invokeCommand } from './core';

export type WorkLane = 'free' | 'proposal' | 'builder';

export type MandateStatus =
  | 'proposed'
  | 'active'
  | 'paused_budget'
  | 'ready'
  | 'merged'
  | 'canceled';

export interface FreeLaneBudgetConfig {
  dailyTokens: number;
  dailyMinutes: number;
  dailyUsd: number;
}

export interface FreeLaneDailySpend {
  dateUtc: string;
  spentTokens: number;
  spentMinutes: number;
  spentUsd: number;
}

export interface FreeLaneRemainingBudget {
  tokens: number;
  minutes: number;
  usd: number;
}

export interface FreeLaneBudgetSnapshot {
  config: FreeLaneBudgetConfig;
  today: FreeLaneDailySpend;
  remainingTokens: number;
  remainingMinutes: number;
  remainingUsd: number;
  exhausted: boolean;
}

export interface WorkLaneClassificationInput {
  origin: string;
  oddTaskCount?: number;
  estimatedLines?: number;
  estimatedMinutes?: number;
  estimatedCostUsd?: number;
  estimatedTokens?: number;
  reversible?: boolean;
  housekeeping?: boolean;
}

export interface WorkLaneDecision {
  lane: WorkLane;
  requiresAuthorization: boolean;
  reason: string;
  reasons: string[];
  remainingFreeBudget: FreeLaneRemainingBudget;
}

export interface MandateRecord {
  id: string;
  title: string;
  scope: string;
  lane: WorkLane;
  linkedOdd?: string | null;
  budgetTokens: number;
  budgetMinutes: number;
  budgetUsd: number;
  spentTokens: number;
  spentMinutes: number;
  spentUsd: number;
  host: string;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  status: MandateStatus;
  estimatedCostUsd: number;
  estimatedTokens: number;
  estimatedMinutes: number;
  proposedByAgentId?: string | null;
  approvedBy?: string | null;
  needsYouItemId?: string | null;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface CreateMandateInput {
  title: string;
  scope: string;
  lane?: WorkLane;
  origin?: string;
  linkedOdd?: string | null;
  budgetTokens?: number;
  budgetMinutes?: number;
  budgetUsd?: number;
  host?: string;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  estimatedCostUsd?: number;
  estimatedTokens?: number;
  estimatedMinutes?: number;
  estimatedLines?: number;
  oddTaskCount?: number;
  reversible?: boolean;
  housekeeping?: boolean;
  proposedByAgentId?: string | null;
  approvedBy?: string | null;
}

export interface ListMandatesResponse {
  mandates: MandateRecord[];
}

export interface ConflictingMandateInfo {
  mandateId: string;
  branchName: string;
  files: string[];
  relationship: 'incoming' | 'merged' | string;
}

export interface IntegrationMergeResult {
  merged: boolean;
  mandateId: string;
  branchName: string;
  integrationPath: string;
  integrationBranch: string;
  mergeCommitSha?: string | null;
  conflicts: string[];
  conflictingMandates: ConflictingMandateInfo[];
  message: string;
}

export interface ConflictReport {
  mandateId: string;
  branchName: string;
  integrationPath: string;
  integrationBranch: string;
  conflicts: string[];
  conflictingMandates: ConflictingMandateInfo[];
  message: string;
}

export interface MandateWorktreeProvision {
  mandateId: string;
  slug: string;
  worktreePath: string;
  branchName: string;
  sharedCargoTargetDir: string;
  reusedExisting: boolean;
}

export interface MandateMutationResponse {
  mandate: MandateRecord;
  needsYouItemCreated?: boolean;
  worktreeProvision?: MandateWorktreeProvision;
  integrationMerge?: IntegrationMergeResult;
  conflictReport?: ConflictReport | null;
}

export interface ApproveMandateInput {
  id: string;
  approvedBy?: string;
  budgetTokens?: number;
  budgetMinutes?: number;
  budgetUsd?: number;
}

export interface RejectMandateInput {
  id: string;
}

export interface UpdateMandateStatusInput {
  id: string;
  status: MandateStatus;
  repoRoot?: string;
  remoteUrl?: string;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
}

export interface RecordMandateSpendInput {
  id: string;
  tokens?: number;
  minutes?: number;
  usd?: number;
}

export const DEFAULT_FREE_LANE_BUDGET_CONFIG: FreeLaneBudgetConfig = {
  dailyTokens: 200_000,
  dailyMinutes: 30,
  dailyUsd: 2.0,
};

export async function listMandates(status?: MandateStatus): Promise<ListMandatesResponse> {
  return invokeCommand<ListMandatesResponse>(
    'list_mandates',
    status ? { status } : {},
  );
}

export async function createMandate(
  input: CreateMandateInput,
): Promise<MandateMutationResponse> {
  return invokeCommand<MandateMutationResponse>('create_mandate', { ...input });
}

export async function approveMandate(
  input: ApproveMandateInput,
): Promise<MandateMutationResponse> {
  return invokeCommand<MandateMutationResponse>('approve_mandate', { ...input });
}

export async function rejectMandate(
  input: RejectMandateInput,
): Promise<MandateMutationResponse> {
  return invokeCommand<MandateMutationResponse>('reject_mandate', { ...input });
}

export async function updateMandateStatus(
  input: UpdateMandateStatusInput,
): Promise<MandateMutationResponse> {
  return invokeCommand<MandateMutationResponse>('update_mandate_status', { ...input });
}

export async function recordMandateSpend(
  input: RecordMandateSpendInput,
): Promise<MandateMutationResponse> {
  return invokeCommand<MandateMutationResponse>('record_mandate_spend', { ...input });
}

export async function classifyWorkLane(
  input: WorkLaneClassificationInput,
): Promise<WorkLaneDecision> {
  return invokeCommand<WorkLaneDecision>('classify_work_lane_cmd', { ...input });
}

export async function getFreeLaneBudget(): Promise<FreeLaneBudgetSnapshot> {
  return invokeCommand<FreeLaneBudgetSnapshot>('get_free_lane_budget');
}

export async function setFreeLaneBudget(
  config: FreeLaneBudgetConfig,
): Promise<FreeLaneBudgetSnapshot> {
  return invokeCommand<FreeLaneBudgetSnapshot>('set_free_lane_budget', { ...config });
}
