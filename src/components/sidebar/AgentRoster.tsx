import React, { useEffect, useState } from 'react';
import { ChevronRight, MessagesSquare } from 'lucide-react';
import { AgentAvatar } from '../AgentAvatar';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  mergeAgentRailActivity,
  startAgentEngineInstall,
  subscribeAgentAvailabilityUpdates,
} from './agentRailHelpers';
import { getEngineInstallSupport } from '../views/agents/engineMetadata';
import type { AgentProfile } from '../../types';
import type { AgentRailActivity, MenuItem, ContextMenuState, SidebarProps } from './types';
import '../views/agents/agent-items.css';
import '../views/agents/agent-hub.css';
import './sidebar-pro.css';
import {
  engineDisplayNames,
  formatAgentPurpose,
  formatRelativeTime,
} from './types';
import {
  PlusIcon,
  PinIcon,
  SlidersHorizontalIcon,
  TrashIcon,
  DownloadIcon,
  MessageSquareIcon,
  ArrowUpIcon,
  ArrowDownIcon,
} from './sidebarIcons';

export interface AgentGroupRoomSummary {
  id: string;
  name: string;
  memberAgentIds: string[];
}

export interface AgentRosterProps {
  agents: AgentProfile[];
  createdAgents?: AgentProfile[];
  selectedAgentId: string | null;
  onSelectAgent: (id: string) => void;
  onNewAgent: () => void;
  onNewAgentChat?: (agentId: string) => void;
  onOpenAgentSettings?: (agentId: string) => void;
  onTogglePinAgent?: (id: string, pinned: boolean) => void;
  onMoveAgent?: (id: string, toIndex: number) => void;
  onDeleteAgent?: (id: string) => void;
  onInstallAgent?: (engine: string) => void;
  onSelectThread?: (threadId: string) => void;
  agentActivity?: Record<string, AgentRailActivity>;
  railActivity?: NonNullable<SidebarProps['agentActivity']>;
  availability?: { hasProbed?: boolean } & Record<string, boolean>;
  probedAvailability?: SidebarProps['availability'];
  onOpenMenu?: (menu: ContextMenuState) => void;
  onOpenContextMenu?: (menu: ContextMenuState) => void;
  contextMenuTargetId?: string | null;
  activeContextMenuTargetId?: string | null;
  onUpdateAvailability?: (availability: SidebarProps['availability']) => void;
  groupRooms?: AgentGroupRoomSummary[];
  selectedGroupId?: string | null;
  onSelectGroupRoom?: (id: string) => void;
  onNewGroupRoom?: () => void;
}

export const AgentRoster: React.FC<AgentRosterProps> = ({
  agents,
  createdAgents = [],
  selectedAgentId,
  onSelectAgent,
  onNewAgent,
  onNewAgentChat,
  onOpenAgentSettings,
  onTogglePinAgent,
  onMoveAgent,
  onDeleteAgent,
  onInstallAgent,
  onSelectThread,
  agentActivity = {},
  railActivity = {},
  availability,
  probedAvailability,
  onOpenMenu,
  onOpenContextMenu,
  contextMenuTargetId,
  activeContextMenuTargetId,
  onUpdateAvailability,
  groupRooms,
  selectedGroupId = null,
  onSelectGroupRoom,
  onNewGroupRoom,
}) => {
  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({});
  const [roomsExpanded, setRoomsExpanded] = useState(true);
  const { t, locale } = useMessages(sidebarNavigationMessages);
  const openMenu = onOpenMenu ?? onOpenContextMenu;
  const menuTargetId = contextMenuTargetId ?? activeContextMenuTargetId;
  const showGroupRooms = groupRooms !== undefined || onNewGroupRoom !== undefined;
  const rooms = groupRooms ?? [];

  const shownAvailability = probedAvailability ?? availability;

  useEffect(
    () => subscribeAgentAvailabilityUpdates(onUpdateAvailability),
    [onUpdateAvailability],
  );
  const shownActivity = mergeAgentRailActivity(agentActivity, railActivity);

  const allAgents = (() => {
    const ids = new Set(agents.map((a) => a.id));
    const extra = createdAgents.filter((a) => !ids.has(a.id));
    return [...agents, ...extra];
  })();

  const pinnedAgents = allAgents.filter((a) => a.pinned);
  const unpinnedAgents = allAgents.filter((a) => !a.pinned);

  const handleInstallEngine = (engine: string) => {
    void startAgentEngineInstall(engine, shownAvailability, onInstallAgent, onUpdateAvailability);
  };

  const handleOpenAgentMenu = (
    agent: AgentProfile,
    e: React.MouseEvent,
    isPinnedGroup: boolean,
    indexInGroup: number
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (!openMenu) return;

    const isProbed = shownAvailability?.hasProbed ?? true;
    const isInstalled = isProbed ? (shownAvailability ? shownAvailability[agent.engine] ?? true : true) : true;
    const group = isPinnedGroup ? pinnedAgents : unpinnedAgents;
    const engineLabel = engineDisplayNames[agent.engine] || agent.engine;
    const installSupport = getEngineInstallSupport(agent.engine);

    const sections: MenuItem[][] = [
      [
        !isInstalled
          ? installSupport === 'auto'
            ? {
                id: 'install',
                title: t('installEngineEllipsis', { engine: engineLabel }),
                icon: <DownloadIcon size={12} />,
                action: () => handleInstallEngine(agent.engine),
              }
            : {
                id: 'install',
                title:
                  installSupport === 'unavailable'
                    ? t('engineUnavailable', { engine: engineLabel })
                    : t('engineManualSetup', { engine: engineLabel }),
                icon: <DownloadIcon size={12} />,
                disabled: true,
                action: () => {},
              }
          : null,
        isInstalled && onNewAgentChat
          ? {
              id: 'chat',
              title: t('newChat'),
              icon: <MessageSquareIcon size={13} />,
              action: () => onNewAgentChat(agent.id),
            }
          : null,
        onOpenAgentSettings
          ? {
              id: 'settings',
              title: t('agentSettingsEllipsis'),
              icon: <SlidersHorizontalIcon size={13} />,
              action: () => onOpenAgentSettings(agent.id),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
      [
        onTogglePinAgent
          ? {
              id: 'pin-agent',
              title: agent.pinned ? t('unpinAgent') : t('pinAgent'),
              icon: <PinIcon size={12} filled={agent.pinned} />,
              action: () => onTogglePinAgent(agent.id, !agent.pinned),
            }
          : null,
        onMoveAgent
          ? {
              id: 'move-agent-up',
              title: agent.pinned ? t('moveLeft') : t('moveUp'),
              icon: <ArrowUpIcon size={12} />,
              disabled: indexInGroup <= 0,
              action: () => onMoveAgent(agent.id, indexInGroup - 1),
            }
          : null,
        onMoveAgent
          ? {
              id: 'move-agent-down',
              title: agent.pinned ? t('moveRight') : t('moveDown'),
              icon: <ArrowDownIcon size={12} />,
              disabled: indexInGroup >= group.length - 1,
              action: () => onMoveAgent(agent.id, indexInGroup + 1),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
      [
        onDeleteAgent
          ? {
              id: 'delete',
              title: t('deleteAgentEllipsis'),
              role: 'destructive',
              icon: <TrashIcon size={13} />,
              action: () => onDeleteAgent(agent.id),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
    ].filter((sec) => sec.length > 0);

    openMenu({
      x: e.clientX,
      y: e.clientY,
      targetId: agent.id,
      header: {
        title: agent.name,
        subtitle: !isInstalled
          ? t('engineNotInstalledDash', { engine: engineLabel })
          : t('poweredByEngine', { engine: engineLabel }),
      },
      sections,
    });
  };

  const renderGroupRoomsSection = () => {
    if (!showGroupRooms) return null;
    return (
      <section aria-label={t('groupRooms')} className="sidebar-roster__groups">
        <div className="sidebar-roster__groups-header">
          <button
            type="button"
            className="sidebar-roster__groups-toggle"
            aria-expanded={roomsExpanded}
            onClick={() => setRoomsExpanded((prev) => !prev)}
          >
            <ChevronRight
              size={11}
              aria-hidden="true"
              className="sidebar-roster__groups-chevron"
            />
            <span>{t('groupRooms')}</span>
            <span className="sidebar-roster__band-count" data-testid="agent-group-rooms-count">
              {rooms.length}
            </span>
          </button>
          {onNewGroupRoom ? (
            <button
              type="button"
              className="sidebar-roster__group-new"
              aria-label={t('newGroupRoomAria')}
              title={t('newGroupRoomTitle')}
              onClick={onNewGroupRoom}
            >
              <span>{t('plusNew')}</span>
            </button>
          ) : null}
        </div>
        {roomsExpanded && (
          <div className="sidebar-roster__group-list">
            {rooms.length === 0 ? (
              <p className="sidebar-roster__groups-empty">{t('noGroupRoomsYet')}</p>
            ) : (
              rooms.map((room) => {
                const isSelected = selectedGroupId === room.id;
                const memberCount = room.memberAgentIds.length;
                return (
                  <button
                    key={room.id}
                    type="button"
                    aria-current={isSelected ? 'page' : undefined}
                    className={`sidebar-roster__room-row${
                      isSelected ? ' sidebar-roster__room-row--selected' : ''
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
                      <span className="sr-only">{t('membersSrOnly')}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </section>
    );
  };

  if (allAgents.length === 0) {
    return (
      <div className="agent-rail">
        <div className="sidebar-empty sidebar-empty--agent">
          <p>{t('noAgentsEmpty')}</p>
          <button className="sidebar-empty__primary" onClick={onNewAgent} type="button">
            <PlusIcon size={12} strokeWidth={2.5} />
            {t('newAgent')}
          </button>
        </div>
        {renderGroupRoomsSection()}
      </div>
    );
  }

  const toggleExpandedAgent = (agentId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedAgents((prev) => ({ ...prev, [agentId]: !prev[agentId] }));
  };

  const formatHoverSummary = (act?: AgentRailActivity): string | null => {
    if (!act) return null;
    const parts: string[] = [];
    if (act.usageLimited) {
      parts.push(act.usageLimitReason?.trim() || t('usageLimitReached'));
    }
    const sensitiveApprovalCount = act.sensitiveApprovalCount ?? 0;
    const sensitiveModules = (act.sensitiveModules ?? []).filter(Boolean);
    if (sensitiveApprovalCount > 0) {
      const base =
        sensitiveApprovalCount === 1
          ? t('sensitiveApprovalSingular', { count: sensitiveApprovalCount })
          : t('sensitiveApprovalPlural', { count: sensitiveApprovalCount });
      parts.push(
        sensitiveModules.length > 0 ? `${base} · ${sensitiveModules.join(', ')}` : base,
      );
    }
    if ((act.runningCount ?? 0) > 0) {
      parts.push(t('runningCountLabel', { count: act.runningCount ?? 0 }));
    }
    if ((act.needsYouCount ?? 0) > 0) {
      const nyCount = act.needsYouCount ?? 0;
      parts.push(
        nyCount === 1
          ? t('needsYouCountLowerOne', { count: nyCount })
          : t('needsYouCountLowerOther', { count: nyCount }),
      );
    } else if (act.needsYou && sensitiveApprovalCount === 0) {
      parts.push(t('decisionPendingOne'));
    }
    if ((act.activeItemCount ?? 0) > 0) {
      const aiCount = act.activeItemCount ?? 0;
      parts.push(
        aiCount === 1
          ? t('activeItemSingular', { count: aiCount })
          : t('activeItemPlural', { count: aiCount }),
      );
    }
    if ((act.pendingSuggestionsCount ?? 0) > 0) {
      const psCount = act.pendingSuggestionsCount ?? 0;
      parts.push(
        psCount === 1
          ? t('proposalSingular', { count: psCount })
          : t('proposalPlural', { count: psCount }),
      );
    }
    if ((act.unreadCount ?? 0) > 0) {
      const uCount = act.unreadCount ?? 0;
      parts.push(
        uCount === 1
          ? t('unreadReplySingular')
          : t('unreadReplyPlural', { count: uCount }),
      );
    }
    return parts.length > 0 ? parts.join(' · ') : null;
  };

  const formatChildRunStatus = (status: string): string => {
    switch (status.trim().toLowerCase()) {
      case 'running':
        return t('runStatusRunning');
      case 'waiting':
        return t('runStatusWaiting');
      case 'blocked':
        return t('runStatusBlocked');
      case 'error':
        return t('runStatusError');
      case 'done':
        return t('runStatusDone');
      case 'pinned':
        return t('runStatusPinned');
      default:
        return status;
    }
  };

  const renderAgentRow = (agent: AgentProfile, idx: number, isPinnedGroup: boolean) => {
    const isSelected = selectedAgentId === agent.id;
    const isProbed = shownAvailability?.hasProbed ?? true;
    const isInstalled = isProbed
      ? shownAvailability
        ? (shownAvailability[agent.engine] ?? true)
        : true
      : true;
    const act = shownActivity[agent.id];
    const runningCount = act?.runningCount ?? 0;
    const needsYouCount = act?.needsYouCount ?? 0;
    const sensitiveApprovalCount = act?.sensitiveApprovalCount ?? 0;
    const sensitiveModules = (act?.sensitiveModules ?? []).filter(Boolean);
    const usageLimited = Boolean(act?.usageLimited);
    const hasSensitiveApproval = !usageLimited && sensitiveApprovalCount > 0;
    const needsYou = runningCount === 0 && Boolean(act?.needsYou || needsYouCount > 0);
    const hasExtraNeedsYou =
      needsYou && (!hasSensitiveApproval || needsYouCount > sensitiveApprovalCount);
    const pendingSuggestionsCount = act?.pendingSuggestionsCount ?? 0;
    const unreadCount = act?.unreadCount ?? 0;
    const hasProposals =
      runningCount === 0 &&
      !usageLimited &&
      !needsYou &&
      !hasSensitiveApproval &&
      pendingSuggestionsCount > 0;
    const hasUnreadReply =
      runningCount === 0 &&
      !usageLimited &&
      !needsYou &&
      !hasSensitiveApproval &&
      unreadCount > 0;
    const relativeTime =
      runningCount === 0 &&
      !needsYou &&
      !hasSensitiveApproval &&
      !usageLimited &&
      !hasProposals &&
      !hasUnreadReply &&
      act?.atUnixMs != null
        ? formatRelativeTime(act.atUnixMs, undefined, locale)
        : null;
    const purposeText = formatAgentPurpose(agent, act, isInstalled, locale);
    const hoverSummary = formatHoverSummary(act);
    const childRuns = act?.childRuns ?? [];
    const isExpanded = Boolean(expandedAgents[agent.id]);
    const engineLabel = engineDisplayNames[agent.engine] || agent.engine;

    return (
      <React.Fragment key={agent.id}>
        <div
          className={`entity-row entity-row--agent${
            isSelected ? ' entity-row--selected' : ''
          }${!isInstalled ? ' entity-row--runtime-unavailable' : ''}${
            menuTargetId === agent.id ? ' entity-row--menu-open' : ''
          }${childRuns.length > 0 ? ' entity-row--agent--has-trailing' : ''}`}
        >
          <button
            type="button"
            className="entity-row__select"
            onClick={() => onSelectAgent(agent.id)}
            onContextMenu={(e) => handleOpenAgentMenu(agent, e, isPinnedGroup, idx)}
            title={
              !isInstalled
                ? t('engineNotInstalledDash', { engine: engineLabel })
                : isPinnedGroup
                  ? t('pinnedAgentTitle', { name: agent.name, engine: engineLabel })
                  : t('poweredByEngine', { engine: engineLabel })
            }
          >
            <AgentAvatar
              id={agent.id}
              choice={agent.avatar}
              size={34}
              state={
                hasSensitiveApproval
                  ? 'needsYou'
                  : runningCount > 0
                    ? 'running'
                    : needsYou
                      ? 'needsYou'
                      : 'idle'
              }
            />
            <span className="entity-row__copy">
              <span className="entity-row__line">
                <strong>{agent.name}</strong>
                {runningCount > 0 && childRuns.length === 0 ? (
                  <span
                    className="entity-row__count entity-row__count-badge"
                    title={
                      act?.runningSources?.length
                        ? t('activeSourcesTitle', { sources: act.runningSources.join(', ') })
                        : t('agentWorking')
                    }
                  >
                    <AgentStatusIndicator status="running" size={10} />
                    <span>{runningCount}</span>
                  </span>
                ) : null}
                {usageLimited ? (
                  <span
                    className="entity-row__usage-limit"
                    data-testid="agent-usage-limit-badge"
                    title={act?.usageLimitReason || t('usageLimitReached')}
                  >
                    {t('paused')}
                  </span>
                ) : hasSensitiveApproval ? (
                  <>
                    <span
                      className="entity-row__approval"
                      data-testid="agent-roster-approval-badge"
                      title={
                        sensitiveModules.length > 0
                          ? `${
                              sensitiveApprovalCount === 1
                                ? t('sensitiveApprovalSingular', { count: sensitiveApprovalCount })
                                : t('sensitiveApprovalPlural', { count: sensitiveApprovalCount })
                            } · ${sensitiveModules.join(', ')}`
                          : sensitiveApprovalCount === 1
                            ? t('sensitiveApprovalSingular', { count: sensitiveApprovalCount })
                            : t('sensitiveApprovalPlural', { count: sensitiveApprovalCount })
                      }
                    >
                      <i aria-hidden="true" />
                      {sensitiveApprovalCount > 1
                        ? t('approvalCount', { count: sensitiveApprovalCount })
                        : t('approval')}
                    </span>
                    {hasExtraNeedsYou ? (
                      <span className="entity-row__needs-you">
                        <i aria-hidden="true" />
                        {needsYouCount - sensitiveApprovalCount > 1
                          ? t('needsYouCountBadge', { count: needsYouCount - sensitiveApprovalCount })
                          : t('statusNeedsYou')}
                      </span>
                    ) : null}
                  </>
                ) : needsYou && runningCount === 0 ? (
                  <span className="entity-row__needs-you">
                    <i aria-hidden="true" />
                    {needsYouCount > 1
                      ? t('needsYouCountBadge', { count: needsYouCount })
                      : t('statusNeedsYou')}
                  </span>
                ) : hasUnreadReply ? (
                  <>
                    <i
                      aria-hidden="true"
                      data-testid="agent-roster-unread-dot"
                      className="entity-row__unread-dot"
                      title={
                        unreadCount === 1
                          ? t('newReply')
                          : t('unreadReplyPlural', { count: unreadCount })
                      }
                    />
                    {hasProposals ? (
                      <span
                        className="entity-row__proposals"
                        data-testid="agent-roster-suggestions-badge"
                        title={
                          pendingSuggestionsCount === 1
                            ? t('pendingProposalSingular', { count: pendingSuggestionsCount })
                            : t('pendingProposalPlural', { count: pendingSuggestionsCount })
                        }
                      >
                        {pendingSuggestionsCount === 1
                          ? t('countNewSingular', { count: pendingSuggestionsCount })
                          : t('countNewPlural', { count: pendingSuggestionsCount })}
                      </span>
                    ) : null}
                  </>
                ) : hasProposals ? (
                  <span
                    className="entity-row__proposals"
                    data-testid="agent-roster-suggestions-badge"
                    title={
                      pendingSuggestionsCount === 1
                        ? t('pendingProposalSingular', { count: pendingSuggestionsCount })
                        : t('pendingProposalPlural', { count: pendingSuggestionsCount })
                    }
                  >
                    {pendingSuggestionsCount === 1
                      ? t('countNewSingular', { count: pendingSuggestionsCount })
                      : t('countNewPlural', { count: pendingSuggestionsCount })}
                  </span>
                ) : relativeTime ? (
                  <time className="entity-row__stamp">{relativeTime}</time>
                ) : null}
              </span>
              <small>{purposeText}</small>
              {hoverSummary ? (
                <span className="entity-row__hover-summary">{hoverSummary}</span>
              ) : null}
            </span>
          </button>

          {childRuns.length > 0 ? (
            <div className="entity-row__trailing">
              <button
                type="button"
                className={`entity-row__children-toggle${
                  runningCount > 0 ? ' entity-row__children-toggle--running' : ''
                }`}
                aria-expanded={isExpanded}
                aria-label={t('toggleChildRunsAria', { name: agent.name })}
                title={
                  runningCount > 0
                    ? childRuns.length === 1
                      ? t('activeChildRunsSingular', { running: runningCount, count: childRuns.length })
                      : t('activeChildRunsPlural', { running: runningCount, count: childRuns.length })
                    : childRuns.length === 1
                      ? t('childRunsSingular', { count: childRuns.length })
                      : t('childRunsPlural', { count: childRuns.length })
                }
                onClick={(e) => toggleExpandedAgent(agent.id, e)}
              >
                {runningCount > 0 ? (
                  <>
                    <AgentStatusIndicator status="running" size={10} />
                    <span>{runningCount}</span>
                  </>
                ) : (
                  <span>{childRuns.length}</span>
                )}
                <ChevronRight
                  size={11}
                  aria-hidden="true"
                  className="entity-row__children-chevron"
                />
              </button>
              {onNewAgentChat ? (
                <button
                  aria-label={t('newChatWithAgent', { name: agent.name })}
                  className="entity-row__add"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewAgentChat(agent.id);
                  }}
                  title={t('newChatWithAgent', { name: agent.name })}
                  type="button"
                >
                  <PlusIcon size={9} strokeWidth={3} />
                </button>
              ) : null}
            </div>
          ) : onNewAgentChat ? (
            <button
              aria-label={t('newChatWithAgent', { name: agent.name })}
              className="entity-row__add"
              onClick={(e) => {
                e.stopPropagation();
                onNewAgentChat(agent.id);
              }}
              title={t('newChatWithAgent', { name: agent.name })}
              type="button"
            >
              <PlusIcon size={9} strokeWidth={3} />
            </button>
          ) : null}
        </div>

        {childRuns.length > 0 && isExpanded ? (
          <div className="entity-row__children" role="group" aria-label={t('agentChildRunsAria', { name: agent.name })}>
            {childRuns.map((run) => (
              <button
                key={run.id}
                type="button"
                className="entity-row__child-run"
                onClick={() => {
                  if (run.threadId && onSelectThread) {
                    onSelectThread(run.threadId);
                  } else {
                    onSelectAgent(agent.id);
                  }
                }}
              >
                <span className="entity-row__child-title">{run.title}</span>
                <span className="entity-row__child-status">{formatChildRunStatus(run.status)}</span>
              </button>
            ))}
          </div>
        ) : null}
      </React.Fragment>
    );
  };

  return (
    <div className="agent-rail">
      {/* Pinned Agents Section */}
      {pinnedAgents.length > 0 && (
        <section aria-label={t('pinnedAgentsAria')}>
          <div className="sidebar-roster__band-header">
            <h3 className="chat-rail__band-title">{t('pinned')}</h3>
            <span className="sidebar-roster__band-count" data-testid="agent-pinned-count">
              {pinnedAgents.length}
            </span>
          </div>
          <div>{pinnedAgents.map((agent, idx) => renderAgentRow(agent, idx, true))}</div>
          <div className="sidebar__rule" />
        </section>
      )}

      {/* Roster of Agents (Unpinned) */}
      <section aria-label={t('agents')}>
        {(pinnedAgents.length > 0 || showGroupRooms) && unpinnedAgents.length > 0 && (
          <div className="sidebar-roster__band-header">
            <h3 className="chat-rail__band-title">{t('agents')}</h3>
            <span className="sidebar-roster__band-count" data-testid="agent-unpinned-count">
              {unpinnedAgents.length}
            </span>
          </div>
        )}
        <div>{unpinnedAgents.map((agent, idx) => renderAgentRow(agent, idx, false))}</div>
      </section>

      {renderGroupRoomsSection()}
    </div>
  );
};

export default AgentRoster;
