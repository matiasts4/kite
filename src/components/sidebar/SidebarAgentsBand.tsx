import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { AgentProfile } from '../../types';
import {
  setSidebarAgentHidden,
  useSidebarAgentPrefs,
  type SidebarAgentVisibilityMode,
} from '../../lib/sidebarAgentPrefs';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  humanizeActivityText,
  plainPreviewLine,
} from '../views/chat/subagentRunHelpers';
import { BrandLogo } from '../ui/BrandLogo';
import { AgentAvatar } from '../AgentAvatar';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import { RosterRowDecoratorBadges } from '../mods/RosterRowDecoratorBadges';
import {
  buildAgentContextMenuState,
  isAgentEngineInstalled,
  mergeAgentProfiles,
  mergeAgentRailActivity,
  startAgentEngineInstall,
  subscribeAgentAvailabilityUpdates,
} from './agentRailHelpers';
import { invokeCommand, isTauriEnvironment } from '../../lib/ipc';
import {
  MessageSquareIcon,
  PinIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from './sidebarIcons';
import {
  engineDisplayNames,
  formatRelativeTime,
  type AgentRailActivity,
  type AgentRailChildRun,
  type ChatThreadSummary,
  type ContextMenuState,
  type SidebarProps,
} from './types';
import './sidebar-agents-band.css';

export const MAX_COLLAPSED_SIDEBAR_AGENTS = 3;
export const DEFAULT_VISIBLE_AGENT_CONVERSATIONS = 3;
export const LAZY_AGENT_CONVERSATIONS_PAGE_SIZE = 10;
const EMPTY_AGENT_ACTIVITY: Record<string, AgentRailActivity> = {};

export interface LoadMoreAgentConversationsResult {
  summaries: ChatThreadSummary[];
  totalCount?: number;
  hasMore?: boolean;
}

interface LazyAgentConversationsState {
  items: AgentRailChildRun[];
  offset: number;
  hasMore: boolean;
  loading: boolean;
  error?: string | null;
  totalCount?: number;
}

function mapSummaryToChildRun(summary: ChatThreadSummary): AgentRailChildRun {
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

export interface SidebarAgentsBandProps {
  agents: AgentProfile[];
  createdAgents?: AgentProfile[];
  selectedAgentId: string | null;
  selectedAgentThreadId?: string | null;
  isAgentSurfaceActive?: boolean;
  onSelectAgent: (id: string) => void;
  onSelectAgentThread?: (agentId: string, threadId: string) => void;
  onTogglePinAgentThread?: (agentId: string, threadId: string, pinned: boolean) => void | Promise<void>;
  onLoadMoreAgentConversations?: (params: {
    agentId: string;
    offset: number;
    limit: number;
    excludeIds: string[];
  }) => Promise<LoadMoreAgentConversationsResult>;
  onNewAgent: () => void;
  onNewAgentChat?: (agentId: string) => void;
  onOpenAgentSettings?: (agentId: string) => void;
  onTogglePinAgent?: (id: string, pinned: boolean) => void;
  onDeleteAgent?: (id: string) => void;
  onInstallAgent?: (engine: string) => void;
  agentActivity?: Record<string, AgentRailActivity>;
  railActivity?: NonNullable<SidebarProps['agentActivity']>;
  availability?: SidebarProps['availability'];
  probedAvailability?: SidebarProps['availability'];
  onUpdateAvailability?: (availability: SidebarProps['availability']) => void;
  onOpenMenu?: (menu: ContextMenuState) => void;
  contextMenuTargetId?: string | null;
  searchQuery?: string;
  activeAgentNav?: 'needsYou' | 'routines' | 'campaigns' | 'templates' | 'rooms' | 'hub' | null;
  onOpenNeedsYou?: () => void;
  onOpenRooms?: () => void;
  onOpenCampaigns?: () => void;
  campaignsReadyCount?: number;
  onOpenAgentsHub?: (tab?: 'agents' | 'templates' | 'environment') => void;
  groupRooms?: Array<{ id: string; name: string; memberAgentIds: string[] }>;
  selectedGroupId?: string | null;
  onSelectGroupRoom?: (id: string) => void;
  onNewGroupRoom?: () => void;
}

export const SidebarAgentsBand: React.FC<SidebarAgentsBandProps> = ({
  agents,
  createdAgents = [],
  selectedAgentId,
  selectedAgentThreadId = null,
  isAgentSurfaceActive = false,
  onSelectAgent,
  onSelectAgentThread,
  onTogglePinAgentThread,
  onLoadMoreAgentConversations,
  onNewAgent,
  onNewAgentChat,
  onOpenAgentSettings,
  onTogglePinAgent,
  onDeleteAgent,
  onInstallAgent,
  agentActivity = EMPTY_AGENT_ACTIVITY,
  railActivity = EMPTY_AGENT_ACTIVITY,
  availability,
  probedAvailability,
  onUpdateAvailability,
  onOpenMenu,
  contextMenuTargetId,
  searchQuery = '',
  activeAgentNav = null,
  onOpenNeedsYou,
  onOpenRooms: _onOpenRooms,
  onOpenCampaigns: _onOpenCampaigns,
  campaignsReadyCount: _campaignsReadyCount = 0,
  onOpenAgentsHub,
  groupRooms: _groupRooms,
  selectedGroupId: _selectedGroupId = null,
  onSelectGroupRoom: _onSelectGroupRoom,
  onNewGroupRoom: _onNewGroupRoom,
}) => {
  const [bandExpanded, setBandExpanded] = useState(true);
  const [listExpanded, setListExpanded] = useState(false);
  const [expandedConversations, setExpandedConversations] = useState<Set<string>>(() => new Set());
  const [showAllConversations, setShowAllConversations] = useState<Record<string, boolean>>({});
  const [lazyConversationsByAgent, setLazyConversationsByAgent] = useState<
    Record<string, LazyAgentConversationsState>
  >({});
  const [pinnedOverrides, setPinnedOverrides] = useState<Record<string, boolean>>({});
  const { t, locale } = useMessages(sidebarNavigationMessages);
  const { visibilityMode, hiddenSet } = useSidebarAgentPrefs();

  const shownAvailability = probedAvailability ?? availability;

  useEffect(() => {
    setPinnedOverrides((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, [agentActivity, railActivity]);

  useEffect(
    () => subscribeAgentAvailabilityUpdates(onUpdateAvailability),
    [onUpdateAvailability],
  );
  const shownActivity = useMemo(
    () => mergeAgentRailActivity(agentActivity, railActivity),
    [agentActivity, railActivity],
  );
  const allAgents = useMemo(
    () => mergeAgentProfiles(agents, createdAgents),
    [agents, createdAgents],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const {
    visibleAgents,
    hiddenCount,
    hiddenByUserCount,
    unpinnedOmittedCount,
    totalCount,
  } = useMemo(
    () =>
      selectVisibleSidebarAgents({
        agents: allAgents,
        agentActivity: shownActivity,
        searchQuery: normalizedQuery,
        selectedAgentId,
        isAgentSurfaceActive,
        expanded: listExpanded,
        visibilityMode,
        hiddenAgentIds: hiddenSet,
      }),
    [
      allAgents,
      shownActivity,
      normalizedQuery,
      selectedAgentId,
      isAgentSurfaceActive,
      listExpanded,
      visibilityMode,
      hiddenSet,
    ],
  );

  const totalNeedsYou = useMemo(() => {
    let total = 0;
    for (const agent of allAgents) {
      const act = shownActivity[agent.id];
      if (!act) continue;
      if ((act.needsYouCount ?? 0) > 0) total += act.needsYouCount ?? 0;
      else if (act.needsYou) total += 1;
    }
    return total;
  }, [allAgents, shownActivity]);

  const showOverflowToggle =
    !normalizedQuery &&
    visibilityMode === 'auto' &&
    (hiddenCount > 0 || (listExpanded && totalCount > MAX_COLLAPSED_SIDEBAR_AGENTS));
  const showManageFooter =
    !normalizedQuery &&
    Boolean(onOpenAgentsHub) &&
    visibleAgents.length > 0 &&
    (hiddenByUserCount > 0 || (visibilityMode === 'pinned-only' && unpinnedOmittedCount > 0));

  const handleInstallEngine = (engine: string) => {
    void startAgentEngineInstall(engine, shownAvailability, onInstallAgent, onUpdateAvailability);
  };

  const handleToggleHideAgent = (agentId: string, hidden: boolean) => {
    setSidebarAgentHidden(agentId, hidden);
    if (hidden) {
      const target = allAgents.find((a) => a.id === agentId);
      if (target?.pinned) {
        onTogglePinAgent?.(agentId, false);
      }
    }
  };

  const toggleAgentConversations = (agentId: string) => {
    setExpandedConversations((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  };

  const loadMoreAgentConversations = async (
    agentId: string,
    topRuns: AgentRailChildRun[],
  ) => {
    const current = lazyConversationsByAgent[agentId];
    if (current?.loading) return;
    const excludeIds = Array.from(
      new Set(topRuns.map((r) => (r.threadId ?? r.id).trim()).filter(Boolean)),
    );
    const currentOffset = current?.offset ?? 0;

    setLazyConversationsByAgent((prev) => ({
      ...prev,
      [agentId]: {
        items: prev[agentId]?.items ?? [],
        offset: prev[agentId]?.offset ?? 0,
        hasMore: prev[agentId]?.hasMore ?? true,
        loading: true,
        error: null,
        totalCount: prev[agentId]?.totalCount,
      },
    }));

    try {
      const res = onLoadMoreAgentConversations
        ? await onLoadMoreAgentConversations({
            agentId,
            offset: currentOffset,
            limit: LAZY_AGENT_CONVERSATIONS_PAGE_SIZE,
            excludeIds,
          })
        : await invokeCommand<LoadMoreAgentConversationsResult>('list_agent_chat_summaries', {
            agentId,
            offset: currentOffset,
            limit: LAZY_AGENT_CONVERSATIONS_PAGE_SIZE,
            excludeIds,
          });
      const summaries = Array.isArray(res?.summaries) ? res.summaries : [];
      setLazyConversationsByAgent((prev) => {
        const existing = prev[agentId]?.items ?? [];
        const seen = new Set<string>(excludeIds);
        for (const item of existing) {
          const itemId = (item.threadId ?? item.id).trim();
          if (itemId) seen.add(itemId);
        }
        const appended: AgentRailChildRun[] = [];
        for (const summary of summaries) {
          const sid = (summary.id ?? '').trim();
          if (!sid || seen.has(sid)) continue;
          seen.add(sid);
          appended.push(mapSummaryToChildRun(summary));
        }
        return {
          ...prev,
          [agentId]: {
            items: [...existing, ...appended],
            offset: currentOffset + summaries.length,
            hasMore: Boolean(res?.hasMore),
            loading: false,
            error: null,
            totalCount: res?.totalCount ?? prev[agentId]?.totalCount,
          },
        };
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[SidebarAgentsBand] list_agent_chat_summaries notice:', err);
      setLazyConversationsByAgent((prev) => ({
        ...prev,
        [agentId]: {
          items: prev[agentId]?.items ?? [],
          offset: prev[agentId]?.offset ?? 0,
          hasMore: prev[agentId]?.hasMore ?? true,
          loading: false,
          error: message || 'Error',
          totalCount: prev[agentId]?.totalCount,
        },
      }));
    }
  };

  const collapseExtraAgentConversations = (agentId: string) => {
    setLazyConversationsByAgent((prev) => {
      if (!(agentId in prev)) return prev;
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
    setShowAllConversations((prev) => {
      if (!prev[agentId]) return prev;
      const next = { ...prev };
      delete next[agentId];
      return next;
    });
  };

  const handleTogglePinConversation = async (
    agentId: string,
    threadId: string,
    nextPinned: boolean,
  ) => {
    setPinnedOverrides((prev) => ({ ...prev, [threadId]: nextPinned }));
    try {
      if (onTogglePinAgentThread) {
        await onTogglePinAgentThread(agentId, threadId, nextPinned);
      } else if (isTauriEnvironment()) {
        await invokeCommand('set_chat_thread_pinned', {
          supportedSchemaVersion: 1,
          threadId,
          pinned: nextPinned,
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      }
    } catch (err) {
      setPinnedOverrides((prev) => {
        if (!(threadId in prev)) return prev;
        const copy = { ...prev };
        delete copy[threadId];
        return copy;
      });
      console.warn('[SidebarAgentsBand] set_chat_thread_pinned notice:', err);
    }
  };

  const resolveConversationAttention = (
    run: AgentRailChildRun,
  ): 'approval' | 'input' | 'running' | 'waiting' | 'pinned' | 'unread' | 'idle' | 'error' => {
    const rawAttention = (run.attention ?? '').trim().toLowerCase();
    if (run.pendingApproval || rawAttention === 'approval') return 'approval';
    if (run.pendingUserInput || rawAttention === 'input') return 'input';
    const rawStatus = (run.status ?? '').trim().toLowerCase();
    if (rawStatus === 'running' || rawStatus === 'working' || rawAttention === 'running') {
      return 'running';
    }
    if (rawStatus === 'waiting' || rawStatus === 'blocked' || rawAttention === 'waiting') {
      return 'waiting';
    }
    if (rawStatus === 'error' || rawStatus === 'failed' || rawAttention === 'error') {
      return 'error';
    }
    if (rawStatus === 'pinned' || rawAttention === 'pinned' || (Boolean(run.pinned) && !run.unread)) {
      return 'pinned';
    }
    if (rawStatus === 'idle' || rawAttention === 'idle' || run.unread === false) {
      return 'idle';
    }
    return 'unread';
  };

  const getConversationStatusLabel = (
    kind: 'approval' | 'input' | 'running' | 'waiting' | 'pinned' | 'unread' | 'idle' | 'error',
    run: AgentRailChildRun,
  ): string => {
    switch (kind) {
      case 'approval':
        return t('childAttentionApproval');
      case 'input':
        return t('childAttentionInput');
      case 'running':
        return t('childAttentionRunning');
      case 'waiting':
        return t('runStatusWaiting');
      case 'pinned':
        return t('childAttentionPinned');
      case 'idle':
        return typeof run.updatedAtUnixMs === 'number' && run.updatedAtUnixMs > 0
          ? formatRelativeTime(run.updatedAtUnixMs, Date.now(), locale)
          : t('conversationStatusIdle');
      case 'error':
        return t('conversationStatusError');
      case 'unread':
        return t('newReply');
    }
  };

  const handleRowContextMenu = (agent: AgentProfile, e: React.MouseEvent) => {
    if (!onOpenMenu) return;
    e.preventDefault();
    e.stopPropagation();
    const isInstalled = isAgentEngineInstalled(agent, shownAvailability);
    onOpenMenu(
      buildAgentContextMenuState({
        agent,
        isInstalled,
        isHidden: hiddenSet.has(agent.id),
        x: e.clientX,
        y: e.clientY,
        onInstallEngine: handleInstallEngine,
        onNewAgentChat,
        onOpenAgentSettings,
        onTogglePinAgent,
        onToggleHideAgent: handleToggleHideAgent,
        onDeleteAgent,
        locale,
      }),
    );
  };

  return (
    <section
      className="chat-rail__band sidebar-agents-band"
      data-testid="sidebar-agents-band"
      aria-label={t('agents')}
    >
      <div className="sidebar-agents-band__header">
        <button
          type="button"
          className="sidebar-agents-band__toggle"
          aria-expanded={bandExpanded}
          onClick={() => setBandExpanded((prev) => !prev)}
        >
          <ChevronRight
            size={13}
            aria-hidden="true"
            className={`sidebar-agents-band__chevron${
              bandExpanded ? ' sidebar-agents-band__chevron--open' : ''
            }`}
          />
          <span className="chat-rail__band-title sidebar-agents-band__title">{t('agents')}</span>
          {allAgents.length > 0 && (
            <span className="sidebar-agents-band__count">{allAgents.length}</span>
          )}
          {!bandExpanded && totalNeedsYou > 0 && (
            <span className="sidebar-agents-band__attention-badge">{totalNeedsYou}</span>
          )}
        </button>

        <div className="sidebar-agents-band__actions">
          {onOpenAgentsHub && (
            <button
              type="button"
              data-testid="sidebar-agents-manage"
              className={`sidebar-agents-band__icon-btn${
                activeAgentNav === 'hub' || activeAgentNav === 'templates'
                  ? ' sidebar-agents-band__icon-btn--active'
                  : ''
              }`}
              aria-label={t('manageAgentsTemplatesAria')}
              title={t('manageAgentsTemplatesTitle')}
              onClick={() => onOpenAgentsHub('agents')}
            >
              <SlidersHorizontalIcon size={15} />
            </button>
          )}
          <button
            type="button"
            className="sidebar-agents-band__icon-btn"
            aria-label={t('newAgentLower')}
            title={t('newAgentTemplatesTitle')}
            onClick={onNewAgent}
          >
            <PlusIcon size={15} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      {bandExpanded && (
        <>
          {allAgents.length === 0 ? (
            <button
              type="button"
              className="sidebar-agents-band__create-empty"
              onClick={onNewAgent}
            >
              <PlusIcon size={14} strokeWidth={2.4} />
              <span>{t('createAgent')}</span>
            </button>
          ) : visibleAgents.length === 0 ? (
            normalizedQuery ? (
              <p className="sidebar-agents-band__empty">{t('noMatchingAgents')}</p>
            ) : (
              <button
                type="button"
                className="sidebar-agents-band__manage-link"
                onClick={() => onOpenAgentsHub?.('agents')}
              >
                {visibilityMode === 'pinned-only'
                  ? t('noPinnedAgentsManage')
                  : t('allAgentsHiddenManage')}
              </button>
            )
          ) : (
            <div className="sidebar-agents-band__list" role="region" aria-label={t('agentsTeamAria')}>
              {visibleAgents.map((agent) => {
                const act = shownActivity[agent.id];
                const runningCount = act?.runningCount ?? 0;
                const unreadCount = act?.unreadCount ?? 0;
                const needsYouCount = act?.needsYouCount ?? 0;
                const needsYou = runningCount === 0 && Boolean(act?.needsYou || needsYouCount > 0);
                const hasUnreadReply = runningCount === 0 && !needsYou && unreadCount > 0;
                const usageLimited = Boolean(act?.usageLimited);
                const isInstalled = isAgentEngineInstalled(agent, shownAvailability);
                const isSelected = isAgentSurfaceActive && selectedAgentId === agent.id;
                const isMenuOpen = contextMenuTargetId === agent.id;
                const engineLabel = engineDisplayNames[agent.engine] || agent.engine;
                const childRuns = act?.childRuns ?? [];
                const lazyState = lazyConversationsByAgent[agent.id];
                const lazyItems = lazyState?.items ?? [];
                const totalConversationCount = Math.max(
                  act?.totalConversationCount ?? 0,
                  lazyState?.totalCount ?? 0,
                  childRuns.length + lazyItems.length,
                );
                const conversationsExpanded =
                  totalConversationCount > 0 && expandedConversations.has(agent.id);
                const isInlineOverflow =
                  childRuns.length > DEFAULT_VISIBLE_AGENT_CONVERSATIONS &&
                  totalConversationCount <= childRuns.length;
                const showAllAgentConversations = Boolean(showAllConversations[agent.id]);
                const seenTopIds = new Set(
                  childRuns.map((r) => (r.threadId ?? r.id).trim()).filter(Boolean),
                );
                const extraLazyItems = lazyItems.filter((r) => {
                  const id = (r.threadId ?? r.id).trim();
                  return !id || !seenTopIds.has(id);
                });
                const visibleConversations = isInlineOverflow
                  ? showAllAgentConversations
                    ? childRuns
                    : childRuns.slice(0, DEFAULT_VISIBLE_AGENT_CONVERSATIONS)
                  : [...childRuns, ...extraLazyItems];
                const hiddenConversationsCount = isInlineOverflow
                  ? childRuns.length - visibleConversations.length
                  : Math.max(0, totalConversationCount - visibleConversations.length);
                const hasMoreLazy =
                  !isInlineOverflow &&
                  (hiddenConversationsCount > 0 || Boolean(lazyState?.hasMore));

                return (
                  <div key={agent.id} className="sidebar-agent-item">
                    <div
                      className={`sidebar-agent-row${
                        isSelected ? ' sidebar-agent-row--selected' : ''
                      }${!isInstalled ? ' sidebar-agent-row--unavailable' : ''}${
                        isMenuOpen ? ' sidebar-agent-row--menu-open' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="sidebar-agent-row__select"
                        aria-current={isSelected ? 'page' : undefined}
                        onClick={() => onSelectAgent(agent.id)}
                        onContextMenu={(e) => handleRowContextMenu(agent, e)}
                        title={
                          !isInstalled
                            ? t('agentEngineNotInstalledTitle', { name: agent.name, engine: engineLabel })
                            : `${agent.name} · ${engineLabel}`
                        }
                      >
                        <AgentAvatar
                          id={agent.id}
                          choice={agent.avatar}
                          size={34}
                          state={runningCount > 0 ? 'running' : needsYou ? 'needsYou' : 'idle'}
                        />
                        <span className="sidebar-agent-row__name">{agent.name}</span>
                        {runningCount > 0 ? (
                          <span className="sidebar-agent-row__status" title={t('runningCountLabel', { count: runningCount })}>
                            <AgentStatusIndicator status="running" size={13} />
                            <span className="sidebar-agent-row__count">{runningCount}</span>
                          </span>
                        ) : hasUnreadReply ? (
                          <i
                            aria-hidden="true"
                            data-testid="agent-row-unread-dot"
                            className="sidebar-agent-row__unread-dot"
                            title={
                              unreadCount === 1
                                ? t('newReply')
                                : t('unreadReplyPlural', { count: unreadCount })
                            }
                          />
                        ) : usageLimited ? (
                          <span
                            className="sidebar-agent-row__paused"
                            title={act?.usageLimitReason || t('usageLimitReached')}
                          >
                            {t('paused')}
                          </span>
                        ) : !isInstalled ? (
                          <span className="sidebar-agent-row__missing">{t('missing')}</span>
                        ) : null}
                      </button>

                      <RosterRowDecoratorBadges
                        slot="agent-row.badge"
                        entityId={agent.id}
                        mode="chat"
                      />

                      {needsYou && (
                        <button
                          type="button"
                          data-testid="agent-row-needs-you"
                          className="sidebar-agent-row__needs-you"
                          aria-label={t('needsYouAgentAria', { name: agent.name })}
                          title={t('openItemsNeedingInput')}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectAgent(agent.id);
                            onOpenNeedsYou?.();
                          }}
                        >
                          {needsYouCount > 1
                            ? t('needsYouCountBadge', { count: needsYouCount })
                            : t('statusNeedsYou')}
                        </button>
                      )}

                      {onOpenAgentSettings && (
                        <span className="sidebar-agent-row__actions">
                          <button
                            type="button"
                            aria-label={t('settingsForAgentAria', { name: agent.name })}
                            title={t('agentSettingsTitle')}
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAgentSettings(agent.id);
                            }}
                          >
                            <SlidersHorizontalIcon size={13} />
                          </button>
                        </span>
                      )}

                      {totalConversationCount > 0 && (
                        <button
                          type="button"
                          className={`sidebar-agent-row__children-toggle${
                            runningCount > 0 ? ' sidebar-agent-row__children-toggle--running' : ''
                          }`}
                          aria-expanded={conversationsExpanded}
                          aria-label={
                            conversationsExpanded
                              ? t('collapseConversationsAria', { name: agent.name })
                              : t('expandConversationsAria', { name: agent.name })
                          }
                          title={
                            conversationsExpanded
                              ? t('hideAgentConversations')
                              : t('showAgentConversations')
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleAgentConversations(agent.id);
                          }}
                        >
                          {runningCount > 0 ? (
                            <AgentStatusIndicator status="running" size={11} />
                          ) : (
                            <MessageSquareIcon size={10} />
                          )}
                          <span className="sidebar-agent-row__children-count">
                            {totalConversationCount}
                          </span>
                          <ChevronRight
                            size={10}
                            aria-hidden="true"
                            className={`sidebar-agent-row__children-chevron${
                              conversationsExpanded ? ' sidebar-agent-row__children-chevron--open' : ''
                            }`}
                          />
                        </button>
                      )}
                    </div>

                    {conversationsExpanded && (
                      <div
                        className="sidebar-agent-children"
                        role="group"
                        aria-label={t('agentConversationsFor', { name: agent.name })}
                      >
                        {visibleConversations.map((run) => {
                          const targetThreadId = (run.threadId ?? run.id).trim();
                          const isPinned = targetThreadId in pinnedOverrides
                            ? pinnedOverrides[targetThreadId]
                            : Boolean(run.pinned);
                          const kind = resolveConversationAttention(run);
                          const statusLabel = getConversationStatusLabel(kind, run);
                          const activityPreview = run.latestActivity
                            ? plainPreviewLine(humanizeActivityText(run.latestActivity))
                            : '';
                          const showActivity = Boolean(
                            activityPreview &&
                              activityPreview.toLowerCase() !== (run.title ?? '').trim().toLowerCase(),
                          );
                          const isSelectedThread =
                            isSelected &&
                            Boolean(selectedAgentThreadId) &&
                            selectedAgentThreadId === targetThreadId;

                          return (
                            <div
                              key={run.id}
                              className={`sidebar-agent-child-row sidebar-agent-child-row--${kind}${
                                showActivity ? ' sidebar-agent-child-row--with-activity' : ''
                              }${isSelectedThread ? ' sidebar-agent-child-row--selected' : ''}${
                                isPinned ? ' sidebar-agent-child-row--pinned' : ''
                              }`}
                            >
                              <button
                                type="button"
                                aria-current={isSelectedThread ? 'page' : undefined}
                                aria-label={`${run.title}, ${statusLabel}`}
                                title={showActivity ? `${run.title} · ${activityPreview}` : run.title}
                                className="sidebar-agent-child-row__select"
                                onClick={() => {
                                  if (targetThreadId && onSelectAgentThread) {
                                    onSelectAgentThread(agent.id, targetThreadId);
                                  } else {
                                    onSelectAgent(agent.id);
                                  }
                                }}
                              >
                                {kind === 'running' ? (
                                  <AgentStatusIndicator status="running" size={11} />
                                ) : kind === 'pinned' ? (
                                  <span aria-hidden="true" className="sidebar-agent-child-row__pin-glyph">
                                    <PinIcon size={10} filled />
                                  </span>
                                ) : (
                                  <i
                                    aria-hidden="true"
                                    className={`sidebar-agent-child-row__dot sidebar-agent-child-row__dot--${
                                      kind === 'unread'
                                        ? 'unread'
                                        : kind === 'idle'
                                          ? 'idle'
                                          : kind === 'error'
                                            ? 'error'
                                            : 'waiting'
                                    }`}
                                  />
                                )}
                                <BrandLogo
                                  engine={run.provider || agent.engine}
                                  size={11}
                                  className="sidebar-agent-child-row__logo"
                                />
                                <span className="sidebar-agent-child-row__copy">
                                  <span className="sidebar-agent-child-row__title">{run.title}</span>
                                  {showActivity && (
                                    <span className="sidebar-agent-child-row__activity">
                                      {activityPreview}
                                    </span>
                                  )}
                                </span>
                                <span
                                  className={`sidebar-agent-child-row__status sidebar-agent-child-row__status--${kind}`}
                                >
                                  {statusLabel}
                                </span>
                              </button>
                              {targetThreadId ? (
                                <button
                                  type="button"
                                  className="sidebar-agent-child-row__pin"
                                  aria-pressed={isPinned}
                                  data-pinned={isPinned ? 'true' : undefined}
                                  aria-label={
                                    isPinned
                                      ? t('unpinConversation', { title: run.title })
                                      : t('pinConversation', { title: run.title })
                                  }
                                  title={
                                    isPinned
                                      ? t('unpinConversationTitle')
                                      : t('pinConversationTitle')
                                  }
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleTogglePinConversation(
                                      agent.id,
                                      targetThreadId,
                                      !isPinned,
                                    );
                                  }}
                                >
                                  <PinIcon size={11} filled={isPinned} />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}

                        {isInlineOverflow && (
                          <button
                            type="button"
                            className="sidebar-agent-children__more"
                            aria-expanded={showAllAgentConversations}
                            onClick={() =>
                              setShowAllConversations((prev) => ({
                                ...prev,
                                [agent.id]: !prev[agent.id],
                              }))
                            }
                          >
                            {showAllAgentConversations
                              ? t('showLess')
                              : t('moreCount', { count: hiddenConversationsCount })}
                          </button>
                        )}

                        {!isInlineOverflow && lazyState?.error ? (
                          <button
                            type="button"
                            className="sidebar-agent-children__more sidebar-agent-children__more--error"
                            onClick={() => void loadMoreAgentConversations(agent.id, childRuns)}
                          >
                            {t('loadMoreConversationsFailed')}
                          </button>
                        ) : (
                          hasMoreLazy && (
                            <button
                              type="button"
                              className="sidebar-agent-children__more"
                              disabled={Boolean(lazyState?.loading)}
                              aria-busy={lazyState?.loading ? 'true' : undefined}
                              onClick={() => void loadMoreAgentConversations(agent.id, childRuns)}
                            >
                              {lazyState?.loading
                                ? t('loadingConversations')
                                : t('showMoreConversations', {
                                    count:
                                      hiddenConversationsCount > 0
                                        ? hiddenConversationsCount
                                        : LAZY_AGENT_CONVERSATIONS_PAGE_SIZE,
                                  })}
                            </button>
                          )
                        )}

                        {!isInlineOverflow && extraLazyItems.length > 0 && (
                          <button
                            type="button"
                            className="sidebar-agent-children__more"
                            onClick={() => collapseExtraAgentConversations(agent.id)}
                          >
                            {t('showLess')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showOverflowToggle && (
            <button
              type="button"
              className="chat-thread-workspace__more sidebar-agents-band__more"
              aria-expanded={listExpanded}
              onClick={() => setListExpanded((prev) => !prev)}
            >
              {listExpanded ? t('showLess') : t('moreCount', { count: hiddenCount })}
            </button>
          )}

          {showManageFooter && (
            <button
              type="button"
              className="chat-thread-workspace__more sidebar-agents-band__more sidebar-agents-band__manage-meta"
              onClick={() => onOpenAgentsHub?.('agents')}
            >
              {hiddenByUserCount > 0
                ? hiddenByUserCount === 1
                  ? t('manageAgentsHiddenSingular', { count: hiddenByUserCount })
                  : t('manageAgentsHiddenPlural', { count: hiddenByUserCount })
                : t('allAgentsCount', { count: allAgents.length })}
            </button>
          )}
        </>
      )}
    </section>
  );
};

export default SidebarAgentsBand;
