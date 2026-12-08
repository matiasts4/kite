import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Compass, MessagesSquare } from 'lucide-react';
import type { AgentProfile } from '../../types';
import {
  setSidebarAgentHidden,
  useSidebarAgentPrefs,
  type SidebarAgentVisibilityMode,
} from '../../lib/sidebarAgentPrefs';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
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
import {
  PinIcon,
  PlusIcon,
  SlidersHorizontalIcon,
} from './sidebarIcons';
import {
  engineDisplayNames,
  type AgentRailActivity,
  type ContextMenuState,
  type SidebarProps,
} from './types';
import './sidebar-agents-band.css';

export const MAX_COLLAPSED_SIDEBAR_AGENTS = 3;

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

function agentAttentionScore(act?: AgentRailActivity): number {
  if (!act) return 0;
  if ((act.runningCount ?? 0) > 0) return 3;
  if (act.needsYou || (act.needsYouCount ?? 0) > 0) return 2;
  if ((act.unreadCount ?? 0) > 0) return 1;
  return 0;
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
  agentActivity = {},
  searchQuery = '',
  selectedAgentId = null,
  isAgentSurfaceActive = false,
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

  const sorted = [...filtered].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;

    const actA = agentActivity[a.id];
    const actB = agentActivity[b.id];
    const attentionDiff = agentAttentionScore(actB) - agentAttentionScore(actA);
    if (attentionDiff !== 0) return attentionDiff;

    const timeDiff = (actB?.atUnixMs ?? 0) - (actA?.atUnixMs ?? 0);
    if (timeDiff !== 0) return timeDiff;

    const orderDiff = (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER);
    if (orderDiff !== 0) return orderDiff;

    return (b.createdAtUnixMs ?? 0) - (a.createdAtUnixMs ?? 0);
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
  if (
    isAgentSurfaceActive &&
    selectedAgentId &&
    !visibleAgents.some((agent) => agent.id === selectedAgentId)
  ) {
    const selectedAgent = sorted.find((agent) => agent.id === selectedAgentId);
    if (selectedAgent) {
      visibleAgents[MAX_COLLAPSED_SIDEBAR_AGENTS - 1] = selectedAgent;
    }
  }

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
  isAgentSurfaceActive?: boolean;
  onSelectAgent: (id: string) => void;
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
  isAgentSurfaceActive = false,
  onSelectAgent,
  onNewAgent,
  onNewAgentChat,
  onOpenAgentSettings,
  onTogglePinAgent,
  onDeleteAgent,
  onInstallAgent,
  agentActivity = {},
  railActivity = {},
  availability,
  probedAvailability,
  onUpdateAvailability,
  onOpenMenu,
  contextMenuTargetId,
  searchQuery = '',
  activeAgentNav = null,
  onOpenNeedsYou,
  onOpenRooms,
  onOpenCampaigns,
  campaignsReadyCount = 0,
  onOpenAgentsHub,
  groupRooms,
  selectedGroupId = null,
  onSelectGroupRoom,
  onNewGroupRoom,
}) => {
  const [bandExpanded, setBandExpanded] = useState(true);
  const [listExpanded, setListExpanded] = useState(false);
  const [roomsExpanded, setRoomsExpanded] = useState(true);
  const { t, locale } = useMessages(sidebarNavigationMessages);
  const { visibilityMode, hiddenSet } = useSidebarAgentPrefs();

  const shownAvailability = probedAvailability ?? availability;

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

  const rooms = groupRooms ?? [];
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
  const showRoomsSublist =
    !normalizedQuery && (rooms.length > 0 || activeAgentNav === 'rooms');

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
          {onOpenCampaigns && (
            <button
              type="button"
              className={`sidebar-agents-band__icon-btn${
                activeAgentNav === 'campaigns' ? ' sidebar-agents-band__icon-btn--active' : ''
              }`}
              aria-label={t('evolutionCampaigns')}
              title={t('evolutionCampaigns')}
              onClick={onOpenCampaigns}
            >
              <Compass size={15} aria-hidden="true" />
              {campaignsReadyCount > 0 && (
                <span className="sidebar-agents-band__mini-count">{campaignsReadyCount}</span>
              )}
            </button>
          )}
          {onOpenRooms && (
            <button
              type="button"
              className={`sidebar-agents-band__icon-btn${
                activeAgentNav === 'rooms' ? ' sidebar-agents-band__icon-btn--active' : ''
              }`}
              aria-label={t('groupRooms')}
              title={t('groupRooms')}
              onClick={onOpenRooms}
            >
              <MessagesSquare size={15} aria-hidden="true" />
              {rooms.length > 0 && (
                <span className="sidebar-agents-band__mini-count">{rooms.length}</span>
              )}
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

                return (
                  <div
                    key={agent.id}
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
                        size={26}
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

                    {(onTogglePinAgent || onOpenAgentSettings) && (
                      <span className="sidebar-agent-row__actions">
                        {onTogglePinAgent && (
                          <button
                            type="button"
                            aria-label={
                              agent.pinned
                                ? t('unpinAgentAria', { name: agent.name })
                                : t('pinAgentAria', { name: agent.name })
                            }
                            title={agent.pinned ? t('unpinAgentTitle') : t('pinAgentTitle')}
                            onClick={(e) => {
                              e.stopPropagation();
                              onTogglePinAgent(agent.id, !agent.pinned);
                            }}
                          >
                            <PinIcon size={13} filled={agent.pinned} />
                          </button>
                        )}
                        {onOpenAgentSettings && (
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
                        )}
                      </span>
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

          {showRoomsSublist && (
            <div className="sidebar-agents-band__rooms" aria-label={t('groupRooms')}>
              <div className="sidebar-agents-band__rooms-header">
                <button
                  type="button"
                  className="sidebar-roster__groups-toggle"
                  aria-expanded={roomsExpanded}
                  onClick={() => setRoomsExpanded((prev) => !prev)}
                >
                  <ChevronRight
                    size={10}
                    aria-hidden="true"
                    className={`sidebar-agents-band__chevron${
                      roomsExpanded ? ' sidebar-agents-band__chevron--open' : ''
                    }`}
                  />
                  <span>{t('groupRooms')}</span>
                  <span className="sidebar-agents-band__count">{rooms.length}</span>
                </button>
                {onNewGroupRoom && (
                  <button
                    type="button"
                    className="sidebar-roster__group-new"
                    aria-label={t('newGroupRoomAria')}
                    title={t('newGroupRoomTitle')}
                    onClick={onNewGroupRoom}
                  >
                    <span>{t('plusNew')}</span>
                  </button>
                )}
              </div>

              {roomsExpanded && (
                <div className="sidebar-roster__group-list">
                  {rooms.length === 0 ? (
                    <p className="sidebar-roster__groups-empty">{t('noGroupRoomsYet')}</p>
                  ) : (
                    rooms.map((room) => {
                      const isRoomSelected =
                        activeAgentNav === 'rooms' && selectedGroupId === room.id;
                      const memberCount = room.memberAgentIds.length;
                      return (
                        <button
                          key={room.id}
                          type="button"
                          aria-current={isRoomSelected ? 'page' : undefined}
                          className={`sidebar-roster__room-row${
                            isRoomSelected ? ' sidebar-roster__room-row--selected' : ''
                          }`}
                          onClick={() => onSelectGroupRoom?.(room.id)}
                        >
                          <MessagesSquare
                            size={13}
                            aria-hidden="true"
                            className="sidebar-roster__room-icon"
                          />
                          <span className="sidebar-roster__room-name">{room.name}</span>
                          <span
                            className="sidebar-roster__room-members"
                            title={
                              memberCount === 1
                                ? t('memberSingular', { count: memberCount })
                                : t('memberPlural', { count: memberCount })
                            }
                          >
                            {memberCount}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
};

export default SidebarAgentsBand;
