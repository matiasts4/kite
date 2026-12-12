import type {
  CampaignQuotaPolicy,
  FocusCharter,
  SaveCampaignParams,
} from '../../../lib/ipc/agentCampaigns';

export const PIPELINE_STAGES: Array<{ id: string; label: string }> = [
  { id: 'scout', label: 'Scout' },
  { id: 'blind_debate', label: 'Blind Debate' },
  { id: 'odd_and_build', label: 'ODD & Build' },
  { id: 'verify_and_evidence', label: 'Verify & Evidence' },
  { id: 'refine', label: 'Refine' },
  { id: 'settle', label: 'Settle' },
];

export type DigestFilter =
  | 'ready_for_review'
  | 'awaiting_approval'
  | 'all'
  | 'needs_you'
  | 'debate_rejected'
  | 'accepted'
  | 'rejected';

export function createDefaultQuotaPolicy(): CampaignQuotaPolicy {
  const utcOffsetMinutes =
    typeof Date !== 'undefined' ? -new Date().getTimezoneOffset() : 0;
  return {
    weeklyWarnPercent: 15,
    weeklyPausePercent: 20,
    minWeeklyRemainingFloor: null,
    fallbackMaxSlicesPerCycle: 8,
    maxConsecutiveFailures: 3,
    activeWindowStartHour: null,
    activeWindowEndHour: null,
    utcOffsetMinutes,
  };
}

export function createEmptyFocus(priority = 1): FocusCharter {
  return {
    id: `focus-${Math.random().toString(36).slice(2, 8)}`,
    title: '',
    goal: '',
    scopePaths: [],
    oddFilters: [],
    targetSlicesMin: 1,
    targetSlicesMax: 4,
    forbiddenZones: ['src/components/TitleBar.tsx'],
    priority,
    status: 'queued',
    completedSlices: 0,
    executionMode: null,
    references: [],
  };
}

export function createEmptyCampaignDraft(
  defaultAgentId: string,
  defaultWorkspaceId?: string | null,
): SaveCampaignParams {
  return {
    name: '',
    goal: '',
    agentId: defaultAgentId,
    workspaceId: defaultWorkspaceId ?? null,
    executionMode: 'autonomous',
    debateMode: 'adaptive',
    maxRefinementPasses: 3,
    requireVisualPair: false,
    dryRun: false,
    quotaPolicy: createDefaultQuotaPolicy(),
    focuses: [createEmptyFocus(1)],
  };
}

export function formatExecutionModeLabel(mode?: string | null): string {
  return mode === 'propose_first' ? 'Propose First' : 'Autonomous';
}

export function formatSliceStatusLabel(status: string): string {
  switch (status) {
    case 'awaiting_approval':
      return 'Awaiting Approval';
    case 'approved_for_build':
      return 'Approved · Queued to Build';
    case 'ready_for_review':
      return 'Ready for Review';
    case 'needs_you':
      return 'Needs You';
    case 'debate_rejected':
      return 'Debate Rejected';
    case 'accepted':
      return 'Accepted & Merged';
    case 'rejected':
      return 'Rejected';
    case 'building':
      return 'Building';
    case 'verifying':
      return 'Verifying';
    case 'refining':
      return 'Refining';
    case 'debating':
      return 'Blind Debate';
    default:
      return status;
  }
}

export function formatCampaignStatusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'Running';
    case 'paused':
      return 'Paused';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    default:
      return 'Idle';
  }
}
