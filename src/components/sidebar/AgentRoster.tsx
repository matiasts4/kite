import React, { useEffect, useState } from 'react';
import { ChevronRight, MessagesSquare } from 'lucide-react';
import { AgentAvatar } from '../AgentAvatar';
import { AgentStatusIndicator } from '../ui/AgentStatusIndicator';
import {
  startAgentEngineInstall,
  subscribeAgentAvailabilityUpdates,
} from './agentRailHelpers';
import { getEngineInstallSupport } from '../views/agents/engineMetadata';
import type { AgentProfile } from '../../types';
import type { AgentRailActivity, MenuItem, ContextMenuState, SidebarProps } from './types';
import '../views/agents/agent-items.css';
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
  const openMenu = onOpenMenu ?? onOpenContextMenu;
  const menuTargetId = contextMenuTargetId ?? activeContextMenuTargetId;
  const showGroupRooms = groupRooms !== undefined || onNewGroupRoom !== undefined;
  const rooms = groupRooms ?? [];

  const shownAvailability = probedAvailability ?? availability;

  useEffect(
    () => subscribeAgentAvailabilityUpdates(onUpdateAvailability),
    [onUpdateAvailability],
  );
  const shownActivity = (() => {
    const merged: NonNullable<SidebarProps['agentActivity']> = { ...agentActivity };
    for (const [id, rail] of Object.entries(railActivity)) {
      const prev = merged[id];
      if (!prev) {
        merged[id] = rail;
        continue;
      }
      const runningCount = Math.max(prev.runningCount ?? 0, rail.runningCount ?? 0);
      const needsYouCount = Math.max(prev.needsYouCount ?? 0, rail.needsYouCount ?? 0);
      const needsYou = Boolean(prev.needsYou || rail.needsYou || needsYouCount > 0);
      const activeItemCount = Math.max(prev.activeItemCount ?? 0, rail.activeItemCount ?? 0);
      const atUnixMs =
        prev.atUnixMs != null && rail.atUnixMs != null
          ? Math.max(prev.atUnixMs, rail.atUnixMs)
          : (rail.atUnixMs ?? prev.atUnixMs);
      merged[id] = {
        runningCount,
        needsYou,
        needsYouCount: needsYouCount > 0 ? needsYouCount : undefined,
        usageLimited: Boolean(rail.usageLimited ?? prev.usageLimited),
        usageLimitReason: rail.usageLimitReason ?? prev.usageLimitReason,
        activeItemCount: activeItemCount > 0 ? activeItemCount : undefined,
        childRuns: rail.childRuns?.length ? rail.childRuns : prev.childRuns,
        atUnixMs,
        line: rail.line ?? prev.line,
        runningSources: rail.runningSources?.length ? rail.runningSources : prev.runningSources,
      };
    }
    return merged;
  })();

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
                title: `Install ${engineLabel}…`,
                icon: <DownloadIcon size={12} />,
                action: () => handleInstallEngine(agent.engine),
              }
            : {
                id: 'install',
                title:
                  installSupport === 'unavailable'
                    ? `${engineLabel} (Unavailable)`
                    : `${engineLabel} (Manual setup)`,
                icon: <DownloadIcon size={12} />,
                disabled: true,
                action: () => {},
              }
          : null,
        isInstalled && onNewAgentChat
          ? {
              id: 'chat',
              title: 'New Chat',
              icon: <MessageSquareIcon size={13} />,
              action: () => onNewAgentChat(agent.id),
            }
          : null,
        onOpenAgentSettings
          ? {
              id: 'settings',
              title: 'Agent Settings…',
              icon: <SlidersHorizontalIcon size={13} />,
              action: () => onOpenAgentSettings(agent.id),
            }
          : null,
      ].filter(Boolean) as MenuItem[],
      [
        onTogglePinAgent
          ? {
              id: 'pin-agent',
              title: agent.pinned ? 'Unpin Agent' : 'Pin Agent',
              icon: <PinIcon size={12} filled={agent.pinned} />,
              action: () => onTogglePinAgent(agent.id, !agent.pinned),
            }
          : null,
        onMoveAgent
          ? {
              id: 'move-agent-up',
              title: agent.pinned ? 'Move Left' : 'Move Up',
              icon: <ArrowUpIcon size={12} />,
              disabled: indexInGroup <= 0,
              action: () => onMoveAgent(agent.id, indexInGroup - 1),
            }
          : null,
        onMoveAgent
          ? {
              id: 'move-agent-down',
              title: agent.pinned ? 'Move Right' : 'Move Down',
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
              title: 'Delete Agent…',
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
          ? `${engineDisplayNames[agent.engine] || agent.engine} — not installed`
          : `Powered by ${engineDisplayNames[agent.engine] || agent.engine}`,
      },
      sections,
    });
  };

  const renderGroupRoomsSection = () => {
    if (!showGroupRooms) return null;
    return (
      <section aria-label="Group Rooms" className="sidebar-roster__groups">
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
            <span>Group Rooms</span>
            <span className="sidebar-roster__band-count" data-testid="agent-group-rooms-count">
              {rooms.length}
            </span>
          </button>
          {onNewGroupRoom ? (
            <button
              type="button"
              className="sidebar-roster__group-new"
              aria-label="+ New group room"
              title="New group room"
              onClick={onNewGroupRoom}
            >
              <span>+ New</span>
            </button>
          ) : null}
        </div>
        {roomsExpanded && (
          <div className="sidebar-roster__group-list">
            {rooms.length === 0 ? (
              <p className="sidebar-roster__groups-empty">No group rooms yet</p>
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
                      title={`${memberCount} member${memberCount === 1 ? '' : 's'}`}
                    >
                      {memberCount}
                      <span className="sr-only"> members</span>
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
          <p>No agents yet. Name one, say what it’s for, and hand it work.</p>
          <button className="sidebar-empty__primary" onClick={onNewAgent} type="button">
            <PlusIcon size={12} strokeWidth={2.5} />
            New Agent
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
      parts.push(act.usageLimitReason?.trim() || 'Usage limit reached');
    }
    if ((act.runningCount ?? 0) > 0) {
      parts.push(`${act.runningCount} running`);
    }
    if ((act.needsYouCount ?? 0) > 0) {
      parts.push(`${act.needsYouCount} needs you`);
    } else if (act.needsYou) {
      parts.push('1 decision pending');
    }
    if ((act.activeItemCount ?? 0) > 0) {
      parts.push(`${act.activeItemCount} active item${act.activeItemCount === 1 ? '' : 's'}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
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
    const needsYou = runningCount === 0 && Boolean(act?.needsYou || needsYouCount > 0);
    const usageLimited = Boolean(act?.usageLimited);
    const relativeTime =
      runningCount === 0 && !needsYou && !usageLimited && act?.atUnixMs != null
        ? formatRelativeTime(act.atUnixMs)
        : null;
    const purposeText = formatAgentPurpose(agent, act, isInstalled);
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
                ? `${engineLabel} — not installed`
                : isPinnedGroup
                  ? `${agent.name} (Pinned) · Powered by ${engineLabel}`
                  : `Powered by ${engineLabel}`
            }
          >
            <AgentAvatar
              id={agent.id}
              choice={agent.avatar}
              size={28}
              state={runningCount > 0 ? 'running' : needsYou ? 'needsYou' : 'idle'}
            />
            <span className="entity-row__copy">
              <span className="entity-row__line">
                <strong>{agent.name}</strong>
                {runningCount > 0 ? (
                  childRuns.length === 0 ? (
                    <span
                      className="entity-row__count entity-row__count-badge"
                      title={
                        act?.runningSources?.length
                          ? `Active: ${act.runningSources.join(', ')}`
                          : 'Agent working'
                      }
                    >
                      <AgentStatusIndicator status="running" size={10} />
                      <span>{runningCount}</span>
                    </span>
                  ) : null
                ) : usageLimited ? (
                  <span
                    className="entity-row__usage-limit"
                    data-testid="agent-usage-limit-badge"
                    title={act?.usageLimitReason || 'Usage limit reached'}
                  >
                    Paused
                  </span>
                ) : needsYou ? (
                  <span className="entity-row__needs-you">
                    <i aria-hidden="true" />
                    {needsYouCount > 1 ? `Needs you (${needsYouCount})` : 'Needs you'}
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
                aria-label={`Toggle child runs for ${agent.name}`}
                title={
                  runningCount > 0
                    ? `${runningCount} active (${childRuns.length} child run${childRuns.length === 1 ? '' : 's'})`
                    : `${childRuns.length} child run${childRuns.length === 1 ? '' : 's'}`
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
                  aria-label={`New chat with ${agent.name}`}
                  className="entity-row__add"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNewAgentChat(agent.id);
                  }}
                  title={`New chat with ${agent.name}`}
                  type="button"
                >
                  <PlusIcon size={9} strokeWidth={3} />
                </button>
              ) : null}
            </div>
          ) : onNewAgentChat ? (
            <button
              aria-label={`New chat with ${agent.name}`}
              className="entity-row__add"
              onClick={(e) => {
                e.stopPropagation();
                onNewAgentChat(agent.id);
              }}
              title={`New chat with ${agent.name}`}
              type="button"
            >
              <PlusIcon size={9} strokeWidth={3} />
            </button>
          ) : null}
        </div>

        {childRuns.length > 0 && isExpanded ? (
          <div className="entity-row__children" role="group" aria-label={`${agent.name} child runs`}>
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
                <span className="entity-row__child-status">{run.status}</span>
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
        <section aria-label="Pinned agents">
          <div className="sidebar-roster__band-header">
            <h3 className="chat-rail__band-title">Pinned</h3>
            <span className="sidebar-roster__band-count" data-testid="agent-pinned-count">
              {pinnedAgents.length}
            </span>
          </div>
          <div>{pinnedAgents.map((agent, idx) => renderAgentRow(agent, idx, true))}</div>
          <div className="sidebar__rule" />
        </section>
      )}

      {/* Roster of Agents (Unpinned) */}
      <section aria-label="Agents">
        {(pinnedAgents.length > 0 || showGroupRooms) && unpinnedAgents.length > 0 && (
          <div className="sidebar-roster__band-header">
            <h3 className="chat-rail__band-title">Agents</h3>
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
