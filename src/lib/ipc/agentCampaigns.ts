import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { invokeCommand } from './core';

export type CampaignExecutionMode = 'autonomous' | 'propose_first' | string;

export interface FocusReference {
  label: string;
  urlOrPath: string;
  notes: string;
}

export interface FocusCharter {
  id: string;
  title: string;
  goal: string;
  scopePaths: string[];
  oddFilters: string[];
  targetSlicesMin: number;
  targetSlicesMax: number;
  forbiddenZones: string[];
  priority: number;
  status: 'queued' | 'active' | 'solid' | 'paused' | string;
  completedSlices: number;
  executionMode?: CampaignExecutionMode | null;
  references?: FocusReference[];
}

export interface CampaignQuotaPolicy {
  weeklyWarnPercent: number;
  weeklyPausePercent: number;
  minWeeklyRemainingFloor?: number | null;
  fallbackMaxSlicesPerCycle: number;
  maxConsecutiveFailures: number;
  activeWindowStartHour?: number | null;
  activeWindowEndHour?: number | null;
  utcOffsetMinutes: number;
}

export interface CampaignQuotaSnapshot {
  providerId: string;
  accountId?: string | null;
  windowName?: string | null;
  baselineUsagePercent: number;
  currentUsagePercent: number;
  deltaPercent: number;
  resetsAt?: string | null;
  fallbackActive: boolean;
  slicesInCycle: number;
  warned: boolean;
}

export interface TasteRejection {
  title: string;
  reason: string;
  source: 'user' | 'blind_debate' | string;
  recordedAtUnixMs: number;
}

export interface EvolutionCampaign {
  id: string;
  name: string;
  agentId: string;
  workspaceId?: string | null;
  executionMode?: CampaignExecutionMode;
  dryRun?: boolean;
  status: 'idle' | 'running' | 'paused' | 'completed' | 'failed' | string;
  pauseReason?: string | null;
  currentFocusId?: string | null;
  currentStage:
    | 'idle'
    | 'scout'
    | 'blind_debate'
    | 'odd_and_build'
    | 'verify_and_evidence'
    | 'settle'
    | string;
  currentSliceId?: string | null;
  consecutiveFailures: number;
  quotaPolicy: CampaignQuotaPolicy;
  quotaSnapshot?: CampaignQuotaSnapshot | null;
  focuses: FocusCharter[];
  tasteRejections: TasteRejection[];
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface DebateJudgeVerdict {
  judgeRole: 'product_value' | 'skeptic_blast_radius' | string;
  verdict: 'APPROVE' | 'REVISE' | 'REJECT' | string;
  confidence: number;
  rationale: string;
  blockingObjections: string[];
  requiredGuards: string[];
}

export interface DebateRecord {
  id: string;
  campaignId: string;
  sliceId: string;
  proposalTitle: string;
  round: number;
  judges: DebateJudgeVerdict[];
  finalDecision: 'APPROVE' | 'REVISE' | 'REJECT' | string;
  createdAtUnixMs: number;
}

export interface EvidenceArtifact {
  kind: 'png' | 'video' | 'log' | 'diff' | string;
  label: string;
  path: string;
  viewport?: string | null;
  phase?: 'before' | 'after' | 'final' | string | null;
}

export interface EvidenceBundle {
  oddPath?: string | null;
  branchName?: string | null;
  commitSha?: string | null;
  diffStat?: string | null;
  gateVerdict: string;
  tier: string;
  verifierVerdict?: string | null;
  testSummary?: string | null;
  artifacts: EvidenceArtifact[];
}

export interface CandidateProposalSummary {
  title: string;
  focusId: string;
  problemEvidence: string[];
  proposedChange: string;
  expectedUserValue: string;
  verificationPlan: string;
  tier: string;
  nonGoals: string[];
}

export interface CampaignSlice {
  id: string;
  campaignId: string;
  focusId: string;
  title: string;
  summary: string;
  status:
    | 'scouting'
    | 'debating'
    | 'awaiting_approval'
    | 'approved_for_build'
    | 'building'
    | 'verifying'
    | 'ready_for_review'
    | 'accepted'
    | 'rejected'
    | 'needs_you'
    | 'debate_rejected'
    | string;
  branchName?: string | null;
  worktreePath?: string | null;
  oddPath?: string | null;
  activeThreadId?: string | null;
  debateId?: string | null;
  debate?: DebateRecord | null;
  evidence?: EvidenceBundle | null;
  proposal?: CandidateProposalSummary | null;
  requiredGuards?: string[];
  needsYouItemId?: string | null;
  reviewNote?: string | null;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export interface CampaignReviewDigest {
  readyForReviewCount: number;
  awaitingApprovalCount?: number;
  needsYouCount: number;
  debateRejectedCount: number;
  readySlices: CampaignSlice[];
  awaitingApprovalSlices?: CampaignSlice[];
  campaignsCount: number;
}

export interface SaveCampaignParams {
  id?: string;
  name: string;
  agentId: string;
  workspaceId?: string | null;
  executionMode?: CampaignExecutionMode;
  dryRun?: boolean;
  quotaPolicy?: CampaignQuotaPolicy;
  focuses: FocusCharter[];
}

export function buildCampaignEvidenceUrl(sliceId: string, artifactIndex: number): string {
  const path = `${encodeURIComponent(sliceId)}/${artifactIndex}`;
  try {
    if (isTauri()) {
      return convertFileSrc(path, 'kite-campaign-media');
    }
  } catch (err) {
    console.warn('[agentCampaigns] convertFileSrc failed, falling back to kite-campaign-media URL:', err);
  }
  return `http://kite-campaign-media.localhost/${path}`;
}

export async function listAgentCampaigns(
  agentId?: string,
): Promise<{ campaigns: EvolutionCampaign[] }> {
  return invokeCommand<{ campaigns: EvolutionCampaign[] }>(
    'list_agent_campaigns',
    agentId ? { agentId } : {},
  );
}

export async function saveAgentCampaign(
  campaign: SaveCampaignParams,
): Promise<{ campaign: EvolutionCampaign }> {
  return invokeCommand<{ campaign: EvolutionCampaign }>('save_agent_campaign', {
    campaign,
  });
}

export async function deleteAgentCampaign(
  campaignId: string,
): Promise<{ deleted: boolean; campaignId: string }> {
  return invokeCommand<{ deleted: boolean; campaignId: string }>(
    'delete_agent_campaign',
    { campaignId },
  );
}

export async function startAgentCampaign(
  campaignId: string,
): Promise<{ campaign: EvolutionCampaign }> {
  return invokeCommand<{ campaign: EvolutionCampaign }>('start_agent_campaign', {
    campaignId,
  });
}

export async function pauseAgentCampaign(
  campaignId: string,
  reason?: string,
): Promise<{ campaign: EvolutionCampaign }> {
  return invokeCommand<{ campaign: EvolutionCampaign }>('pause_agent_campaign', {
    campaignId,
    ...(reason ? { reason } : {}),
  });
}

export async function resumeAgentCampaign(
  campaignId: string,
  addQuotaBudgetPercent?: number,
): Promise<{ campaign: EvolutionCampaign }> {
  return invokeCommand<{ campaign: EvolutionCampaign }>('resume_agent_campaign', {
    campaignId,
    ...(typeof addQuotaBudgetPercent === 'number'
      ? { addQuotaBudgetPercent }
      : {}),
  });
}

export async function listCampaignSlices(
  campaignId?: string,
  status?: string,
): Promise<{ slices: CampaignSlice[] }> {
  return invokeCommand<{ slices: CampaignSlice[] }>('list_campaign_slices', {
    ...(campaignId ? { campaignId } : {}),
    ...(status ? { status } : {}),
  });
}

export async function acceptCampaignSlice(
  sliceId: string,
): Promise<{ slice: CampaignSlice }> {
  return invokeCommand<{ slice: CampaignSlice }>('accept_campaign_slice', {
    sliceId,
  });
}

export async function rejectCampaignSlice(
  sliceId: string,
  reason: string,
): Promise<{ slice: CampaignSlice }> {
  return invokeCommand<{ slice: CampaignSlice }>('reject_campaign_slice', {
    sliceId,
    reason,
  });
}

export async function getCampaignReviewDigest(
  campaignId?: string,
): Promise<CampaignReviewDigest> {
  return invokeCommand<CampaignReviewDigest>(
    'get_campaign_review_digest',
    campaignId ? { campaignId } : {},
  );
}

export async function approveCampaignProposal(
  sliceId: string,
  autoStart = true,
): Promise<{ slice: CampaignSlice; started: boolean }> {
  return invokeCommand<{ slice: CampaignSlice; started: boolean }>(
    'approve_campaign_proposal',
    { sliceId, autoStart },
  );
}
