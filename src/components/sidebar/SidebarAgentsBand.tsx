import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Palette, PauseCircle } from 'lucide-react';
import type { AgentProfile } from '../../types';
import {
  setSidebarAgentHidden,
  useSidebarAgentPrefs,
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
  type ContextMenuState,
  type SidebarProps,
} from './types';
import {
  DEFAULT_VISIBLE_AGENT_CONVERSATIONS,
  LAZY_AGENT_CONVERSATIONS_PAGE_SIZE,
  MAX_COLLAPSED_SIDEBAR_AGENTS,
  mapSummaryToChildRun,
  selectVisibleSidebarAgents,
  type LoadMoreAgentConversationsResult,
  type SelectVisibleSidebarAgentsParams,
  type SelectVisibleSidebarAgentsResult,
} from './sidebarAgentsSelection';
import { AgentHoverCard } from '../views/agents/cockpit/AgentHoverCard';
import { mapAgentToSidebarRowProps } from '../views/agents/cockpit/cockpitAdapter';
import { SidebarAgentsSplit } from './SidebarAgentsSplit';
import '../views/agents/cockpit/agent-cockpit.css';
import './sidebar-agents-band.css';

export {
  DEFAULT_VISIBLE_AGENT_CONVERSATIONS,
  LAZY_AGENT_CONVERSATIONS_PAGE_SIZE,
  MAX_COLLAPSED_SIDEBAR_AGENTS,
  selectVisibleSidebarAgents,
  type LoadMoreAgentConversationsResult,
  type SelectVisibleSidebarAgentsParams,
  type SelectVisibleSidebarAgentsResult,
};
const EMPTY_AGENT_ACTIVITY: Record<string, AgentRailActivity> = {};

interface LazyAgentConversationsState {
  items: AgentRailChildRun[];
  offset: number;
  hasMore: boolean;
  loading: boolean;
  error?: string | null;
  totalCount?: number;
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
  resizableSplit?: boolean;
}

const SidebarAgentsBandInner: React.FC<SidebarAgentsBandProps> = ({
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
  resizableSplit = false,
}) => {
  const [bandExpanded, setBandExpanded] = useState(true);
  const [listExpanded, setListExpanded] = useState(false);
  const [expandedConversations, setExpandedConversations] = useState<Set<string>>(() => new Set());
  const [showAllConversations, setShowAllConversations] = useState<Record<string, boolean>>({});
  const [lazyConversationsByAgent, setLazyConversationsByAgent] = useState<
    Record<string, LazyAgentConversationsState>
  >({});
  const [pinnedOverrides, setPinnedOverrides] = useState<Record<string, boolean>>({});
  const [pokedAgentId, setPokedAgentId] = useState<string | null>(null);
  const pokeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerAvatarPoke = useCallback((agentId: string) => {
    setPokedAgentId(agentId);
    if (pokeTimerRef.current !== null) clearTimeout(pokeTimerRef.current);
    pokeTimerRef.current = setTimeout(() => {
      setPokedAgentId((cur) => (cur === agentId ? null : cur));
      pokeTimerRef.current = null;
    }, 520);
  }, []);
  useEffect(() => () => { if (pokeTimerRef.current !== null) clearTimeout(pokeTimerRef.current); }, []);
  const [hoveredAgent, setHoveredAgent] = useState<{
    id: string;
    anchorEl: HTMLElement;
  } | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);
  const dismissHover = useCallback(() => {
    clearHoverTimer();
    setHoveredAgent(null);
  }, [clearHoverTimer]);
  const scheduleHover = useCallback((agentId: string, anchorEl: HTMLElement) => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setHoveredAgent({ id: agentId, anchorEl });
      hoverTimerRef.current = null;
    }, 350);
  }, [clearHoverTimer]);
  useEffect(() => clearHoverTimer, [clearHoverTimer]);
  useEffect(() => {
    if (!hoveredAgent) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismissHover(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', dismissHover, { passive: true, capture: true });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', dismissHover, true);
    };
  }, [dismissHover, hoveredAgent]);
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
        expanded: resizableSplit || listExpanded,
        visibilityMode,
        hiddenAgentIds: hiddenSet,
      }),
    [
      allAgents,
      shownActivity,
      normalizedQuery,
      selectedAgentId,
      isAgentSurfaceActive,
      resizableSplit,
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
    !resizableSplit &&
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
      className={`chat-rail__band sidebar-agents-band${
        resizableSplit ? ' sidebar-agents-band--split' : ''
      }`}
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
          ) : (() => {
            const listEl = (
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

                const rowModel = mapAgentToSidebarRowProps({
                  agent,
                  activity: act,
                  isInstalled,
                  active: isSelected,
                  onSelect: onSelectAgent,
                });
                const hasCornerException =
                  rowModel.status === 'needs_you' ||
                  rowModel.status === 'running' ||
                  rowModel.status === 'error' ||
                  rowModel.status === 'usage_limit_paused';

                return (
                  <div key={agent.id} className="sidebar-agent-item">
                    <div
                      className={`sidebar-agent-row${
                        isSelected ? ' sidebar-agent-row--selected' : ''
                      }${!isInstalled ? ' sidebar-agent-row--unavailable' : ''}${
                        isMenuOpen ? ' sidebar-agent-row--menu-open' : ''
                      }`}
                      data-agent-id={agent.id}
                      data-status={rowModel.status}
                      onPointerEnter={(e) => scheduleHover(agent.id, e.currentTarget)}
                      onMouseEnter={(e) => scheduleHover(agent.id, e.currentTarget)}
                      onPointerLeave={dismissHover}
                      onMouseLeave={dismissHover}
                    >
                      <button
                        type="button"
                        className="sidebar-agent-row__select"
                        aria-label={agent.name}
                        aria-current={isSelected ? 'page' : undefined}
                        onClick={() => {
                          triggerAvatarPoke(agent.id);
                          onSelectAgent(agent.id);
                        }}
                        onContextMenu={(e) => handleRowContextMenu(agent, e)}
                        title={
                          !isInstalled
                            ? t('agentEngineNotInstalledTitle', { name: agent.name, engine: engineLabel })
                            : `${agent.name} · ${engineLabel}`
                        }
                      >
                        <span
                          className="sidebar-agent-row__avatar"
                          data-gaze-tracking="false"
                          data-poked={pokedAgentId === agent.id ? 'true' : undefined}
                          style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}
                        >
                          <AgentAvatar
                            id={agent.id}
                            choice={agent.avatar}
                            size={34}
                            interactive={false}
                            state={runningCount > 0 ? 'running' : needsYou ? 'needsYou' : 'idle'}
                          />
                          {hasCornerException && (
                            <span
                              className="ck-agent-row__indicator"
                              data-status-indicator={rowModel.status}
                              title={
                                rowModel.status === 'usage_limit_paused'
                                  ? act?.usageLimitReason || t('usageLimitReached')
                                  : rowModel.status
                              }
                            >
                              {rowModel.status === 'usage_limit_paused' ? (
                                <PauseCircle size={12} aria-hidden="true" />
                              ) : (
                                <span className={`ck-agent-row__dot ck-agent-row__dot--${rowModel.status}`} />
                              )}
                            </span>
                          )}
                        </span>
                        <span className="ck-agent-row__lines">
                          <span className="ck-agent-row__line1">
                            <span className="sidebar-agent-row__name">{agent.name}</span>
                          </span>
                          <span className="ck-agent-row__summary">{rowModel.summary}</span>
                        </span>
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

                      {hoveredAgent?.id === agent.id && (
                        <AgentHoverCard
                          anchorEl={hoveredAgent.anchorEl}
                          name={rowModel.name}
                          statusLabel={rowModel.status === 'usage_limit_paused' ? t('paused') : rowModel.status === 'needs_you' ? t('statusNeedsYou') : rowModel.status === 'running' ? t('childAttentionRunning') : rowModel.status === 'error' ? t('conversationStatusError') : 'Healthy'}
                          needsYouCount={rowModel.needsYouCount ?? 0}
                          activeModel={rowModel.activeModel}
                          lastActivityLabel={rowModel.lastActivityLabel}
                          summary={rowModel.summary}
                        />
                      )}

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
                            data-testid={`sidebar-agent-customize-${agent.id}`}
                            aria-label={`${agent.name} 3D Studio`}
                            title="3D Studio"
                            onClick={(e) => {
                              e.stopPropagation();
                              try {
                                window.sessionStorage.setItem('kite.autoExpandAvatarStudio', agent.id);
                              } catch {
                                // Ignore restricted storage contexts
                              }
                              onOpenAgentSettings(agent.id);
                            }}
                          >
                            <Palette size={12} aria-hidden="true" />
                          </button>
                          <button type="button" aria-label={t('settingsForAgentAria', { name: agent.name })} title={t('agentSettingsTitle')} onClick={(e) => { e.stopPropagation(); onOpenAgentSettings(agent.id); }}>
                            <SlidersHorizontalIcon size={13} />
                          </button>
                        </span>
                      )}

                      {totalConversationCount > 0 && (
                        <button
                          type="button"
                          className={`sidebar-agent-row__children-toggle${runningCount > 0 ? ' sidebar-agent-row__children-toggle--running' : ''}`}
                          aria-expanded={conversationsExpanded}
                          aria-label={conversationsExpanded ? t('collapseConversationsAria', { name: agent.name }) : t('expandConversationsAria', { name: agent.name })}
                          title={conversationsExpanded ? t('hideAgentConversations') : t('showAgentConversations')}
                          onClick={(e) => { e.stopPropagation(); toggleAgentConversations(agent.id); }}
                        >
                          {runningCount > 0 ? <AgentStatusIndicator status="running" size={11} /> : <MessageSquareIcon size={10} />}
                          <span className="sidebar-agent-row__children-count">{totalConversationCount}</span>
                          <ChevronRight size={10} aria-hidden="true" className={`sidebar-agent-row__children-chevron${conversationsExpanded ? ' sidebar-agent-row__children-chevron--open' : ''}`} />
                        </button>
                      )}
                    </div>

                    {conversationsExpanded && (
                      <div className="sidebar-agent-children" role="group" aria-label={t('agentConversationsFor', { name: agent.name })}>
                        {visibleConversations.map((run) => {
                          const targetThreadId = (run.threadId ?? run.id).trim();
                          const isPinned = targetThreadId in pinnedOverrides ? pinnedOverrides[targetThreadId] : Boolean(run.pinned);
                          const kind = resolveConversationAttention(run);
                          const statusLabel = getConversationStatusLabel(kind, run);
                          const activityPreview = run.latestActivity ? plainPreviewLine(humanizeActivityText(run.latestActivity)) : '';
                          const showActivity = Boolean(activityPreview && activityPreview.toLowerCase() !== (run.title ?? '').trim().toLowerCase());
                          const isSelectedThread = isSelected && Boolean(selectedAgentThreadId) && selectedAgentThreadId === targetThreadId;
                          const dotKind = kind === 'unread' ? 'unread' : kind === 'idle' ? 'idle' : kind === 'error' ? 'error' : 'waiting';

                          return (
                            <div
                              key={run.id}
                              className={`sidebar-agent-child-row sidebar-agent-child-row--${kind}${showActivity ? ' sidebar-agent-child-row--with-activity' : ''}${isSelectedThread ? ' sidebar-agent-child-row--selected' : ''}${isPinned ? ' sidebar-agent-child-row--pinned' : ''}`}
                            >
                              <button
                                type="button" aria-current={isSelectedThread ? 'page' : undefined} aria-label={`${run.title}, ${statusLabel}`}
                                title={showActivity ? `${run.title} · ${activityPreview}` : run.title}
                                className="sidebar-agent-child-row__select"
                                onClick={() => (targetThreadId && onSelectAgentThread ? onSelectAgentThread(agent.id, targetThreadId) : onSelectAgent(agent.id))}
                              >
                                {kind === 'running' ? <AgentStatusIndicator status="running" size={11} />
                                  : kind === 'pinned' ? <span aria-hidden="true" className="sidebar-agent-child-row__pin-glyph"><PinIcon size={10} filled /></span>
                                    : <i aria-hidden="true" className={`sidebar-agent-child-row__dot sidebar-agent-child-row__dot--${dotKind}`} />}
                                <BrandLogo engine={run.provider || agent.engine} size={11} className="sidebar-agent-child-row__logo" />
                                <span className="sidebar-agent-child-row__copy">
                                  <span className="sidebar-agent-child-row__title">{run.title}</span>
                                  {showActivity && <span className="sidebar-agent-child-row__activity">{activityPreview}</span>}
                                </span>
                                <span className={`sidebar-agent-child-row__status sidebar-agent-child-row__status--${kind}`}>{statusLabel}</span>
                              </button>
                              {targetThreadId ? (
                                <button
                                  type="button" className="sidebar-agent-child-row__pin" aria-pressed={isPinned} data-pinned={isPinned ? 'true' : undefined}
                                  aria-label={isPinned ? t('unpinConversation', { title: run.title }) : t('pinConversation', { title: run.title })}
                                  title={isPinned ? t('unpinConversationTitle') : t('pinConversationTitle')}
                                  onClick={(e) => { e.stopPropagation(); void handleTogglePinConversation(agent.id, targetThreadId, !isPinned); }}
                                >
                                  <PinIcon size={11} filled={isPinned} />
                                </button>
                              ) : null}
                            </div>
                          );
                        })}

                        {isInlineOverflow && (
                          <button type="button" className="sidebar-agent-children__more" aria-expanded={showAllAgentConversations} onClick={() => setShowAllConversations((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))}>
                            {showAllAgentConversations ? t('showLess') : t('moreCount', { count: hiddenConversationsCount })}
                          </button>
                        )}
                        {!isInlineOverflow && lazyState?.error ? (
                          <button type="button" className="sidebar-agent-children__more sidebar-agent-children__more--error" onClick={() => void loadMoreAgentConversations(agent.id, childRuns)}>
                            {t('loadMoreConversationsFailed')}
                          </button>
                        ) : (
                          hasMoreLazy && (
                            <button type="button" className="sidebar-agent-children__more" disabled={Boolean(lazyState?.loading)} aria-busy={lazyState?.loading ? 'true' : undefined} onClick={() => void loadMoreAgentConversations(agent.id, childRuns)}>
                              {lazyState?.loading ? t('loadingConversations') : t('showMoreConversations', { count: hiddenConversationsCount > 0 ? hiddenConversationsCount : LAZY_AGENT_CONVERSATIONS_PAGE_SIZE })}
                            </button>
                          )
                        )}
                        {!isInlineOverflow && extraLazyItems.length > 0 && (
                          <button type="button" className="sidebar-agent-children__more" onClick={() => collapseExtraAgentConversations(agent.id)}>
                            {t('showLess')}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            );
            return resizableSplit ? (
              <SidebarAgentsSplit>{listEl}</SidebarAgentsSplit>
            ) : (
              listEl
            );
          })()}

          {showOverflowToggle && (
            <button type="button" className="chat-thread-workspace__more sidebar-agents-band__more" aria-expanded={listExpanded} onClick={() => setListExpanded((prev) => !prev)}>
              {listExpanded ? t('showLess') : t('moreCount', { count: hiddenCount })}
            </button>
          )}
          {showManageFooter && (
            <button type="button" className="chat-thread-workspace__more sidebar-agents-band__more sidebar-agents-band__manage-meta" onClick={() => onOpenAgentsHub?.('agents')}>
              {hiddenByUserCount > 0
                ? t(hiddenByUserCount === 1 ? 'manageAgentsHiddenSingular' : 'manageAgentsHiddenPlural', { count: hiddenByUserCount })
                : t('allAgentsCount', { count: allAgents.length })}
            </button>
          )}
        </>
      )}
    </section>
  );
};

export const SidebarAgentsBand = React.memo(SidebarAgentsBandInner);
SidebarAgentsBand.displayName = 'SidebarAgentsBand';

export default SidebarAgentsBand;
