import type { AgentProfile } from '../../types';
import type { SidebarAgentVisibilityMode } from '../../lib/sidebarAgentPrefs';
import {
  engineDisplayNames,
  type AgentRailActivity,
  type AgentRailChildRun,
  type ChatThreadSummary,
} from './types';

export const MAX_COLLAPSED_SIDEBAR_AGENTS = 3;
export const DEFAULT_VISIBLE_AGENT_CONVERSATIONS = 3;
export const LAZY_AGENT_CONVERSATIONS_PAGE_SIZE = 10;

export interface LoadMoreAgentConversationsResult {
  summaries: ChatThreadSummary[];
  totalCount?: number;
  hasMore?: boolean;
}

export function mapSummaryToChildRun(summary: ChatThreadSummary): AgentRailChildRun {
  const isPinned = Boolean(summary.isPinned ?? summary.pinned);
  const hasApproval = Boolean(summary.pendingApproval);
  const hasInput = Boolean(summary.pendingUserInput);
  const rawStatus = (summary.status ?? 'idle').trim().toLowerCase();
  const isUnread = Boolean(summary.unread);

  let attention: AgentRailChildRun['attention'] = 'idle';
  if (hasApproval) attention = 'approval';
  else if (hasInput) attention = 'input';
  else if (rawStatus === 'running') attention = 'running';
  else if (rawStatus === 'waiting') attention = 'waiting';
  else if (rawStatus === 'error') attention = 'error';
  else if (isPinned && isUnread) attention = 'unread';
  else if (isPinned) attention = 'pinned';
  else if (isUnread) attention = 'unread';

  return {
    id: summary.id,
    threadId: summary.id,
    title: summary.title,
    status: rawStatus,
    attention,
    unread: isUnread,
    pinned: isPinned,
    pendingApproval: hasApproval,
    pendingUserInput: hasInput,
    provider: summary.provider ?? null,
    createdAtUnixMs: summary.createdAtUnixMs ?? null,
    updatedAtUnixMs: summary.updatedAtUnixMs ?? null,
  };
}

export interface SelectVisibleSidebarAgentsParams {
  agents: AgentProfile[];
  agentActivity?: Record<string, AgentRailActivity>;
  searchQuery?: string;
  selectedAgentId?: string | null;
  isAgentSurfaceActive?: boolean;
  expanded?: boolean;
  visibilityMode?: SidebarAgentVisibilityMode;
  hiddenAgentIds?: ReadonlySet<string> | readonly string[];
}

export interface SelectVisibleSidebarAgentsResult {
  visibleAgents: AgentProfile[];
  hiddenCount: number;
  hiddenByUserCount: number;
  unpinnedOmittedCount: number;
  totalCount: number;
}

function matchesAgentSearch(agent: AgentProfile, query: string): boolean {
  if (!query) return true;
  const engineLabel = (engineDisplayNames[agent.engine] || agent.engine || '').toLowerCase();
  return (
    agent.name.toLowerCase().includes(query) ||
    (agent.engine ?? '').toLowerCase().includes(query) ||
    engineLabel.includes(query) ||
    (agent.purpose ?? '').toLowerCase().includes(query)
  );
}

export function selectVisibleSidebarAgents({
  agents,
  agentActivity: _agentActivity = {},
  searchQuery = '',
  selectedAgentId: _selectedAgentId = null,
  isAgentSurfaceActive: _isAgentSurfaceActive = false,
  expanded = false,
  visibilityMode = 'auto',
  hiddenAgentIds,
}: SelectVisibleSidebarAgentsParams): SelectVisibleSidebarAgentsResult {
  const hiddenSet =
    hiddenAgentIds instanceof Set
      ? hiddenAgentIds
      : new Set(hiddenAgentIds ?? []);
  const nonHiddenAll = agents.filter((agent) => !hiddenSet.has(agent.id));
  const hiddenByUserCount = agents.length - nonHiddenAll.length;

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filtered = normalizedQuery
    ? nonHiddenAll.filter((agent) => matchesAgentSearch(agent, normalizedQuery))
    : nonHiddenAll;

  // Keep agents in a strictly stable position without jumping on activity, pin, or timestamp changes.
  const sorted = [...filtered].sort((a, b) => {
    const orderDiff = (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER);
    if (orderDiff !== 0) return orderDiff;

    return (a.createdAtUnixMs ?? 0) - (b.createdAtUnixMs ?? 0);
  });

  const totalCount = sorted.length;

  if (visibilityMode === 'pinned-only' && normalizedQuery.length === 0) {
    const pinnedOnly = sorted.filter((agent) => Boolean(agent.pinned));
    return {
      visibleAgents: pinnedOnly,
      hiddenCount: 0,
      hiddenByUserCount,
      unpinnedOmittedCount: Math.max(0, totalCount - pinnedOnly.length),
      totalCount,
    };
  }

  if (expanded || normalizedQuery.length > 0 || totalCount <= MAX_COLLAPSED_SIDEBAR_AGENTS) {
    return {
      visibleAgents: sorted,
      hiddenCount: 0,
      hiddenByUserCount,
      unpinnedOmittedCount: 0,
      totalCount,
    };
  }

  const visibleAgents = sorted.slice(0, MAX_COLLAPSED_SIDEBAR_AGENTS);

  return {
    visibleAgents,
    hiddenCount: Math.max(0, totalCount - visibleAgents.length),
    hiddenByUserCount,
    unpinnedOmittedCount: 0,
    totalCount,
  };
}
