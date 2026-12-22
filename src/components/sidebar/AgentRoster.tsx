import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BellOff, ChevronRight, MessagesSquare, PauseCircle, PlayCircle, X } from 'lucide-react';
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
import { SidebarAgentRow } from '../views/agents/cockpit/SidebarAgentRow';
import { mapAgentToSidebarRowProps } from '../views/agents/cockpit/cockpitAdapter';
import type { AgentProfile } from '../../types';
import type { AgentRailActivity, MenuItem, ContextMenuState, SidebarProps } from './types';
import '../views/agents/agent-items.css';
import '../views/agents/agent-hub.css';
import '../views/agents/cockpit/agent-cockpit.css';
import './sidebar-pro.css';
import {
  engineDisplayNames,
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

export type AgentRosterBatchAction = 'mute' | 'pause' | 'resume';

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
  onBatchAction?: (action: AgentRosterBatchAction, agentIds: string[]) => void;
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
  onBatchAction,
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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  const [mutedIds, setMutedIds] = useState<Set<string>>(() => new Set());
  const [pausedIds, setPausedIds] = useState<Set<string>>(() => new Set());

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

  const allAgents = useMemo(() => {
    const ids = new Set(agents.map((a) => a.id));
    const extra = createdAgents.filter((a) => !ids.has(a.id));
    return [...agents, ...extra];
  }, [agents, createdAgents]);

  const pinnedAgents = useMemo(() => allAgents.filter((a) => a.pinned), [allAgents]);
  const unpinnedAgents = useMemo(() => allAgents.filter((a) => !a.pinned), [allAgents]);
  const orderedAgentIds = useMemo(
    () => [...pinnedAgents, ...unpinnedAgents].map((a) => a.id),
    [pinnedAgents, unpinnedAgents],
  );

  // Drop stale multi-selected IDs when roster changes
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(allAgents.map((a) => a.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [allAgents]);

  const clearMultiSelect = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const executeBatchAction = useCallback(
    (action: AgentRosterBatchAction, targetIds: string[]) => {
      if (targetIds.length === 0) return;
      if (action === 'mute') {
        setMutedIds((prev) => {
          const next = new Set(prev);
          for (const id of targetIds) next.add(id);
          return next;
        });
      } else if (action === 'pause') {
        setPausedIds((prev) => {
          const next = new Set(prev);
          for (const id of targetIds) next.add(id);
          return next;
        });
      } else if (action === 'resume') {
        setPausedIds((prev) => {
          const next = new Set(prev);
          for (const id of targetIds) next.delete(id);
          return next;
        });
        setMutedIds((prev) => {
          const next = new Set(prev);
          for (const id of targetIds) next.delete(id);
          return next;
        });
      }
      onBatchAction?.(action, targetIds);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kite:agents-batch-action', {
            detail: { action, agentIds: targetIds },
          }),
        );
      }
    },
    [onBatchAction],
  );

  const handleInstallEngine = (engine: string) => {
    void startAgentEngineInstall(engine, shownAvailability, onInstallAgent, onUpdateAvailability);
  };

  const handleRowPointerClick = (
    agentId: string,
    event: React.MouseEvent,
  ): boolean => {
    const isCtrlOrMeta = event.ctrlKey || event.metaKey;
    const isShift = event.shiftKey;
    if (!isCtrlOrMeta && !isShift) {
      if (selectedIds.size > 0) setSelectedIds(new Set());
      setLastClickedId(agentId);
      return false;
    }

    event.preventDefault();
    event.stopPropagation();

    if (isShift) {
      const anchor = lastClickedId ?? selectedAgentId ?? agentId;
      const startIdx = orderedAgentIds.indexOf(anchor);
      const endIdx = orderedAgentIds.indexOf(agentId);
      if (startIdx >= 0 && endIdx >= 0) {
        const [from, to] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const range = orderedAgentIds.slice(from, to + 1);
        setSelectedIds(new Set(range));
        return true;
      }
    }

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.size === 0 && selectedAgentId && selectedAgentId !== agentId) {
        next.add(selectedAgentId);
      }
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
    setLastClickedId(agentId);
    return true;
  };

  const handleOpenAgentMenu = (
    agent: AgentProfile,
    e: React.MouseEvent,
    isPinnedGroup: boolean,
    indexInGroup: number,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    if (!openMenu) return;

    const isProbed = shownAvailability?.hasProbed ?? true;
    const isInstalled = isProbed
      ? shownAvailability
        ? (shownAvailability[agent.engine] ?? true)
        : true
      : true;
    const group = isPinnedGroup ? pinnedAgents : unpinnedAgents;
    const engineLabel = engineDisplayNames[agent.engine] || agent.engine;
    const installSupport = getEngineInstallSupport(agent.engine);
    const inMultiSelection = selectedIds.size >= 2 && selectedIds.has(agent.id);
    const batchTargets = inMultiSelection ? Array.from(selectedIds) : [];

    const batchSection: MenuItem[] = inMultiSelection
      ? [
          {
            id: 'batch-mute',
            title: `Mute notifications (${batchTargets.length})`,
            icon: <BellOff size={12} />,
            action: () => executeBatchAction('mute', batchTargets),
          },
          {
            id: 'batch-pause',
            title: `Pause selected (${batchTargets.length})`,
            icon: <PauseCircle size={12} />,
            action: () => executeBatchAction('pause', batchTargets),
          },
          {
            id: 'batch-resume',
            title: `Resume selected (${batchTargets.length})`,
            icon: <PlayCircle size={12} />,
            action: () => executeBatchAction('resume', batchTargets),
          },
        ]
      : [];

    const sections: MenuItem[][] = [
      batchSection,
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
        title: inMultiSelection ? `${batchTargets.length} agents selected` : agent.name,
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
    const isMultiSelected = selectedIds.has(agent.id);
    const isMuted = mutedIds.has(agent.id);
    const isLocallyPaused = pausedIds.has(agent.id);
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
    const usageLimited = Boolean(act?.usageLimited || isLocallyPaused);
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
    const hoverSummary = formatHoverSummary(act);
    const childRuns = act?.childRuns ?? [];
    const isExpanded = Boolean(expandedAgents[agent.id]);
    const engineLabel = engineDisplayNames[agent.engine] || agent.engine;

    const rowModel = mapAgentToSidebarRowProps({
      agent,
      activity: isLocallyPaused ? { ...act, usageLimited: true } : act,
      isInstalled,
      active: isSelected,
      onSelect: onSelectAgent,
    });

    const avatarState = hasSensitiveApproval
      ? 'needsYou'
      : runningCount > 0
        ? 'running'
        : needsYou
          ? 'needsYou'
          : 'idle';

    const hoverActionsNode =
      onNewAgentChat ? (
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
      ) : undefined;

    return (
      <React.Fragment key={agent.id}>
        <div
          className={`entity-row entity-row--agent${
            isSelected ? ' entity-row--selected' : ''
          }${isMultiSelected ? ' entity-row--multi-selected' : ''}${
            !isInstalled ? ' entity-row--runtime-unavailable' : ''
          }${menuTargetId === agent.id ? ' entity-row--menu-open' : ''}${
            childRuns.length > 0 ? ' entity-row--agent--has-trailing' : ''
          }`}
          data-multi-selected={isMultiSelected ? 'true' : undefined}
          data-muted={isMuted ? 'true' : undefined}
          data-paused={isLocallyPaused ? 'true' : undefined}
          title={
            !isInstalled
              ? t('engineNotInstalledDash', { engine: engineLabel })
              : isPinnedGroup
                ? t('pinnedAgentTitle', { name: agent.name, engine: engineLabel })
                : t('poweredByEngine', { engine: engineLabel })
          }
          onClickCapture={(e) => {
            if ((e.target as HTMLElement)?.closest('.entity-row__trailing, .entity-row__add')) {
              return;
            }
            handleRowPointerClick(agent.id, e);
          }}
          onContextMenu={(e) => handleOpenAgentMenu(agent, e, isPinnedGroup, idx)}
        >
          <SidebarAgentRow
            {...rowModel}
            needsYouCount={0}
            active={isSelected || isMultiSelected}
            avatar={
              <AgentAvatar
                id={agent.id}
                choice={agent.avatar}
                size={34}
                interactive={false}
                state={avatarState}
              />
            }
            hoverActions={hoverActionsNode}
          />

          <div className="entity-row__trailing">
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

            {isMuted ? (
              <span className="entity-row__muted" title="Notifications muted" aria-label="Muted">
                <BellOff size={11} aria-hidden="true" />
              </span>
            ) : null}

            {childRuns.length > 0 ? (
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
            ) : null}
          </div>

          {hoverSummary ? (
            <span className="entity-row__hover-summary">{hoverSummary}</span>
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

  const selectedArray = Array.from(selectedIds);

  return (
    <div className="agent-rail">
      {selectedArray.length >= 2 && (
        <div
          className="sidebar-roster__batch-bar"
          data-testid="agent-roster-batch-toolbar"
          role="toolbar"
          aria-label="Selected agents actions"
        >
          <span className="sidebar-roster__batch-count">{selectedArray.length} selected</span>
          <button type="button" className="chrome-button sidebar-roster__batch-btn" aria-label="Mute notifications for selected agents" onClick={() => executeBatchAction('mute', selectedArray)}>
            <BellOff size={12} aria-hidden="true" />
            <span>Mute</span>
          </button>
          <button type="button" className="chrome-button sidebar-roster__batch-btn" aria-label="Pause selected agents" onClick={() => executeBatchAction('pause', selectedArray)}>
            <PauseCircle size={12} aria-hidden="true" />
            <span>Pause</span>
          </button>
          <button type="button" className="chrome-button sidebar-roster__batch-btn" aria-label="Resume selected agents" onClick={() => executeBatchAction('resume', selectedArray)}>
            <PlayCircle size={12} aria-hidden="true" />
            <span>Resume</span>
          </button>
          <button type="button" className="chrome-button" style={{ height: 'var(--vl-control-sm)', borderRadius: 'var(--control-radius)' }} aria-label="Clear selection" onClick={clearMultiSelect}>
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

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
