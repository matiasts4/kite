import type { ReactNode } from 'react';
import type { AgentProfile, RoutineItem } from '../../../../types';
import type {
  AgentCockpitSummary,
  AgentWorkItem,
  PrWatchRecord,
  SnoozePreset,
} from '../../../../lib/ipc/agentItems';
import type { CloseGuardPromptState } from './CockpitStatusStrip';
import type { AgentSuggestion } from '../../../../lib/ipc/agentSuggestions';
import type { EvolutionCampaign } from '../../../../lib/ipc/agentCampaigns';
import {
  mergeNeedsYouQueue,
  type NeedsYouLiveApprovalInput,
  type NeedsYouPendingWriteInput,
  type NeedsYouQueueInput,
  type NeedsYouReplyPayload,
  type NeedsYouRiskLevel,
  type NeedsYouWorkItemInput,
} from '../../../../lib/agentCockpit/needsYouQueue';
import type { CockpitSettingsNavState, CockpitSettingsSubpageId } from '../../../../lib/agentCockpit/cockpitSettingsNav';
import { engineDisplayNames, formatAgentPurpose, formatRelativeTime, type AgentRailActivity } from '../../../sidebar/types';
import type { AgentLiveApprovalState } from '../agentLiveApprovalBridge';
import { isArgosPrimaryAgent, type PendingMindWrite } from '../types';
import type {
  AgentCockpitPanelProps, AgentCockpitStatus, CockpitSummaryRowItem,
  CockpitTrustLadderProps, CockpitWorkRowItem,
} from './AgentCockpitPanel';
import type { SidebarAgentRowProps, SidebarAgentRowStatus } from './SidebarAgentRow';

export interface CockpitAdapterInput {
  agent: AgentProfile;
  displayName?: string;
  liveApproval?: AgentLiveApprovalState | null;
  pendingWrites?: readonly PendingMindWrite[];
  workItems?: readonly AgentWorkItem[];
  routines?: readonly RoutineItem[];
  campaigns?: readonly EvolutionCampaign[];
  suggestions?: readonly AgentSuggestion[];
  isRunning?: boolean;
  hasError?: boolean;
  trustLadder?: CockpitTrustLadderProps;
  cockpitSummary?: AgentCockpitSummary | null;
  activeWorkLinksCount?: number;
  prWatches?: readonly PrWatchRecord[];
  closeGuardPrompt?: CloseGuardPromptState | null;
  settingsNav?: CockpitSettingsNavState;
  onSettingsNavChange?: (next: CockpitSettingsNavState) => void;
  onNeedsYouReply?: (payload: NeedsYouReplyPayload) => void;
  onSelectWorkRow?: (item: CockpitWorkRowItem) => void;
  onSnoozeWorkItem?: (itemId: string, preset: SnoozePreset) => void;
  onCloseWorkItem?: (itemId: string) => void;
  onForceCloseWorkItem?: (itemId: string, reason: string) => void;
  onCancelForceClose?: () => void;
  onPausePrWatch?: (watchId: string) => void;
  onStartVoiceCall?: () => void;
  onEmergencyStop?: () => void;
  renderSettingsSubpage?: (subpage: CockpitSettingsSubpageId, controls: { onBack: () => void }) => ReactNode;
}

export interface SidebarAgentAdapterInput {
  agent: AgentProfile;
  activity?: AgentRailActivity;
  isInstalled?: boolean;
  active?: boolean;
  onSelect?: (agentId: string) => void;
}

const VALID_RISKS = new Set<NeedsYouRiskLevel>(['low', 'medium', 'high', 'critical']);
const WORK_STATUS_LABELS: Record<string, string> = {
  needs_you: 'Needs you', working: 'Working', waiting: 'Waiting', planned: 'Planned', done: 'Done', canceled: 'Canceled',
};

function mapRiskLevel(raw?: string | null): NeedsYouRiskLevel | null {
  if (!raw) return null;
  const norm = raw.trim().toLowerCase() as NeedsYouRiskLevel;
  return VALID_RISKS.has(norm) ? norm : null;
}

function formatNextRunLabel(nextRunAtUnixMs: number, now: number = Date.now()): string {
  if (!Number.isFinite(nextRunAtUnixMs) || nextRunAtUnixMs <= 0) return 'Scheduled';
  const deltaSec = Math.floor((nextRunAtUnixMs - now) / 1000);
  if (deltaSec <= 0) return 'Due now';
  if (deltaSec < 3600) return `in ${Math.max(1, Math.round(deltaSec / 60))}m`;
  if (deltaSec < 86400) return `in ${Math.round(deltaSec / 3600)}h`;
  return `in ${Math.round(deltaSec / 86400)}d`;
}

export function buildNeedsYouQueueInput(params: {
  liveApproval?: AgentLiveApprovalState | null;
  pendingWrites?: readonly PendingMindWrite[];
  workItems?: readonly AgentWorkItem[];
}): NeedsYouQueueInput {
  const liveApprovals: NeedsYouLiveApprovalInput[] = [];
  if (params.liveApproval?.approval) {
    const req = params.liveApproval.approval;
    liveApprovals.push({
      id: req.id, title: req.title || req.toolName || 'Tool approval required',
      summary: req.detail || req.impact || req.decisionReason || '',
      threadId: params.liveApproval.threadId ?? null, approvalRequestId: req.id,
      riskLevel: req.sensitiveGate?.matchedModules?.length ? 'high' : mapRiskLevel(req.risk),
      toolName: req.toolName || null,
    });
  }
  const pendingWrites: NeedsYouPendingWriteInput[] = (params.pendingWrites ?? [])
    .filter((w) => !w.status || w.status === 'pending')
    .map((w) => ({
      id: w.id, title: w.summary || `${w.targetKind}: ${w.targetId}`,
      summary: w.action ? `${w.action} · ${w.targetKind}` : w.targetKind,
      targetKind: w.targetKind, targetId: w.targetId, origin: w.origin,
      diffPreview: w.diffPreview, createdAtUnixMs: w.createdAtUnixMs,
    }));
  const workItems: NeedsYouWorkItemInput[] = (params.workItems ?? [])
    .filter((item) => item.status === 'needs_you')
    .map((item) => ({
      id: item.id, title: item.title,
      summary: item.question || item.description || item.waitNote || '',
      threadId: item.linkedThreadId ?? null,
      promptPreview: item.commandPreview || item.diffStat || null,
      gateKind: item.gateKind ?? null, approvalRequestId: item.approvalRequestId ?? null,
      requiresReply: true, createdAtUnixMs: item.createdAtUnixMs,
    }));
  return { liveApprovals, pendingWrites, workItems };
}

export function getDeduplicatedNeedsYouCount(input: NeedsYouQueueInput): number {
  return mergeNeedsYouQueue(input).length;
}

export function mapWorkItemsToCockpitRows(items: readonly AgentWorkItem[]): CockpitWorkRowItem[] {
  return items
    .filter((item) => item.status !== 'done' && item.status !== 'canceled')
    .map((item) => ({
      id: item.id, title: item.title,
      statusLabel: WORK_STATUS_LABELS[item.status] ?? (item.status || 'Open'),
      preview: item.question || item.waitNote || item.description || undefined,
    }));
}

export function mapUpcomingToCockpitRows(
  routines: readonly RoutineItem[],
  campaigns: readonly EvolutionCampaign[],
  now: number = Date.now(),
): CockpitSummaryRowItem[] {
  const routineRows = [...routines]
    .filter((r) => r.enabled)
    .sort((a, b) => (a.nextRunAtUnixMs || 0) - (b.nextRunAtUnixMs || 0))
    .map((r) => ({ id: `routine:${r.id}`, title: r.name, meta: formatNextRunLabel(r.nextRunAtUnixMs, now) }));
  const campaignRows = campaigns
    .filter((c) => c.status !== 'completed')
    .map((c) => ({ id: `campaign:${c.id}`, title: c.name, meta: c.status }));
  return [...routineRows, ...campaignRows];
}

export function mapSuggestionsToProposalRows(suggestions: readonly AgentSuggestion[]): CockpitSummaryRowItem[] {
  return suggestions
    .filter((s) => s.status === 'pending')
    .map((s) => ({ id: s.id, title: s.title, meta: s.impact ? String(s.impact) : undefined }));
}

export function buildAgentCockpitPanelProps(input: CockpitAdapterInput): AgentCockpitPanelProps {
  const queueInput = buildNeedsYouQueueInput({
    liveApproval: input.liveApproval, pendingWrites: input.pendingWrites, workItems: input.workItems,
  });
  const dedupedCount = getDeduplicatedNeedsYouCount(queueInput);
  const status: AgentCockpitStatus = input.hasError
    ? 'error' : dedupedCount > 0 ? 'needs_you' : input.isRunning ? 'running' : 'healthy';
  return {
    agentId: input.agent.id, agentName: input.displayName || input.agent.name, status,
    isArgosPrimary: isArgosPrimaryAgent(input.agent),
    liveApprovals: queueInput.liveApprovals, pendingWrites: queueInput.pendingWrites, workItems: queueInput.workItems,
    workItemsList: mapWorkItemsToCockpitRows(input.workItems ?? []),
    upcomingItems: mapUpcomingToCockpitRows(input.routines ?? [], input.campaigns ?? []),
    proposalItems: mapSuggestionsToProposalRows(input.suggestions ?? []),
    trustLadder: input.trustLadder,
    cockpitSummary: input.cockpitSummary,
    activeWorkLinksCount: input.activeWorkLinksCount,
    prWatches: input.prWatches,
    closeGuardPrompt: input.closeGuardPrompt,
    settingsNav: input.settingsNav,
    onSettingsNavChange: input.onSettingsNavChange,
    onNeedsYouReply: input.onNeedsYouReply,
    onSelectWorkRow: input.onSelectWorkRow,
    onSnoozeWorkItem: input.onSnoozeWorkItem,
    onCloseWorkItem: input.onCloseWorkItem,
    onForceCloseWorkItem: input.onForceCloseWorkItem,
    onCancelForceClose: input.onCancelForceClose,
    onPausePrWatch: input.onPausePrWatch,
    onStartVoiceCall: input.onStartVoiceCall,
    onEmergencyStop: input.onEmergencyStop,
    renderSettingsSubpage: input.renderSettingsSubpage,
  };
}

export function mapAgentToSidebarRowProps(input: SidebarAgentAdapterInput): SidebarAgentRowProps {
  const { agent, activity, isInstalled = true, active = false, onSelect } = input;
  const runningCount = activity?.runningCount ?? 0;
  const rawNeedsYouCount = activity?.needsYouCount ?? (activity?.needsYou ? 1 : 0);
  const hasErrorRun = Boolean(activity?.childRuns?.some((r) => r.attention === 'error' || r.status === 'error'));
  const status: SidebarAgentRowStatus = activity?.usageLimited
    ? 'usage_limit_paused'
    : runningCount === 0 && (activity?.needsYou || rawNeedsYouCount > 0) ? 'needs_you'
      : runningCount > 0 ? 'running' : hasErrorRun ? 'error' : 'healthy';
  const latestRun = activity?.childRuns?.find(
    (r) => r.latestActivity?.trim() || r.attention === 'running' || r.attention === 'approval',
  );
  const summary = formatAgentPurpose(
    agent, { line: activity?.line || latestRun?.latestActivity || undefined }, isInstalled,
  ) || 'Ready';
  const activeModel = agent.defaultModel || engineDisplayNames[agent.engine] || agent.engine || null;
  const lastActivityLabel = typeof activity?.atUnixMs === 'number' && activity.atUnixMs > 0
    ? formatRelativeTime(activity.atUnixMs) : null;
  return { agentId: agent.id, name: agent.name, summary, status, needsYouCount: rawNeedsYouCount, activeModel, lastActivityLabel, active, onSelect };
}
