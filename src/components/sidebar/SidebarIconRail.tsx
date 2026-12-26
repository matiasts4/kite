import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Clock,
  Columns,
  FileDiff,
  FolderKanban,
  LayoutGrid,
  PanelLeft,
  PanelRight,
  Radar,
  Search,
  Users,
} from 'lucide-react';
import type { AgentProfile, Workspace } from '../../types';
import { effectiveSidebarThreadStatus, type AgentRailActivity, type ChatThreadSummary } from './types';
import { useWindowDragHandlers } from '../chrome/useWindowDragHandlers';
import { BrandLogo } from '../ui/BrandLogo';
import {
  FolderOpenIcon,
  MoonIcon,
  PlusIcon,
  SettingsIcon,
  SunIcon,
} from './sidebarIcons';
import { WORKSPACE_STAGE_SYNCED_EVENT } from './SidebarFooter';
import { SIDEBAR_ICON_RAIL_WIDTH } from './useSidebarWidth';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import {
  OPEN_WORKSPACE_STAGE_EVENT,
  getWorkspaceStageDefinition,
  isCustomWorkspaceStageId,
  openWorkspaceStage,
  type OpenWorkspaceStageEventDetail,
  type WorkspaceStageId,
} from '../../lib/stages/stageRegistry';
import type { StagePreset } from '../../lib/templates/surfaceSlotTypes';

export function resolveThreadPipStatus(
  thread: ChatThreadSummary,
): 'needs-you' | 'running' | 'error' | 'unread' | null {
  if (
    thread.pendingApproval ||
    thread.pendingUserInput ||
    thread.status === 'waiting' ||
    (thread.waitingSubagentCount ?? 0) > 0
  ) {
    return 'needs-you';
  }
  if (effectiveSidebarThreadStatus(thread) === 'running' || (thread.liveSubagentCount ?? 0) > 0) {
    return 'running';
  }
  if (thread.status === 'error') {
    return 'error';
  }
  if (thread.unread) {
    return 'unread';
  }
  return null;
}

type IconRailFlyoutKind =
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'thread'; threadId: string }
  | { kind: 'agents' };

type IconRailFlyoutTarget = IconRailFlyoutKind & { top: number };

export interface SidebarIconRailProps {
  hidden: boolean;
  sidebarPosition: 'left' | 'right';
  effectiveMode: 'code' | 'chat';
  effectiveThreadSurface: 'thread' | 'agent';
  headingTitle: string;
  addTitle: string;
  commandShortcut: string;
  stagePreset: StagePreset;
  activeWorkspaceStage?: WorkspaceStageId;
  onOpenWorkspaceStage?: (stage: WorkspaceStageId) => void;
  workspaces: Workspace[];
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  selectedWorkspaceId: string | null;
  selectedThreadId: string | null;
  selectedAgentId: string | null;
  workspaceGitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  mergedAgentActivity: Record<string, AgentRailActivity>;
  resolvedNeedsYouAgentsCount: number;
  resolvedRunningCount: number;
  resolvedUnreadAgentsCount: number;
  routinesOpen: boolean;
  marketplaceOpen?: boolean;
  activeAgentNav?: 'needsYou' | 'routines' | 'campaigns' | 'templates' | 'rooms' | 'hub' | null;
  appearance: 'light' | 'dark';
  onToggleSidebar?: () => void;
  onAddClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onOpenCommandPalette?: () => void;
  onSelectThread?: (id: string) => void;
  onSelectWorkspace: (id: string) => void;
  onNewChat: () => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onSelectAgent: (id: string) => void;
  onOpenAgentsHub?: (tab?: 'agents' | 'templates' | 'environment') => void;
  onOpenRoutines?: () => void;
  onOpenRoutinesClick: () => void;
  onOpenMarketplace?: () => void;
  onOpenArchivedChats?: () => void;
  onToggleAppearance: () => void;
  onOpenSettings: () => void;
}

export const SidebarIconRail: React.FC<SidebarIconRailProps> = ({
  hidden,
  sidebarPosition,
  effectiveMode,
  effectiveThreadSurface,
  headingTitle,
  addTitle,
  commandShortcut,
  stagePreset,
  activeWorkspaceStage,
  onOpenWorkspaceStage,
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
  selectedThreadId,
  selectedAgentId,
  workspaceGitSummaries,
  mergedAgentActivity,
  resolvedNeedsYouAgentsCount,
  resolvedRunningCount,
  resolvedUnreadAgentsCount,
  routinesOpen,
  marketplaceOpen = false,
  activeAgentNav: _activeAgentNav = null,
  appearance,
  onToggleSidebar,
  onAddClick,
  onOpenCommandPalette,
  onSelectThread,
  onSelectWorkspace,
  onNewChat,
  onNewChatInWorkspace,
  onSelectAgent,
  onOpenAgentsHub,
  onOpenRoutines,
  onOpenRoutinesClick,
  onOpenMarketplace,
  onOpenArchivedChats,
  onToggleAppearance,
  onOpenSettings,
}) => {
  const { t } = useMessages(sidebarNavigationMessages);
  const topDragHandlers = useWindowDragHandlers();
  const [flyoutTarget, setFlyoutTarget] = useState<IconRailFlyoutTarget | null>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);

  const [syncedStageForRail, setSyncedStageForRail] = useState<WorkspaceStageId>(() => {
    if (activeWorkspaceStage) return activeWorkspaceStage;
    if (typeof document !== 'undefined') {
      const raw = document.documentElement.getAttribute('data-active-workspace-stage');
      if (raw === 'default' || isCustomWorkspaceStageId(raw)) return raw;
    }
    return stagePreset;
  });

  useEffect(() => {
    if (activeWorkspaceStage !== undefined || typeof window === 'undefined') return;
    const sync = (event: Event) => {
      const next = (event as CustomEvent<OpenWorkspaceStageEventDetail | undefined>).detail?.stageId;
      if (next === 'default' || isCustomWorkspaceStageId(next)) {
        setSyncedStageForRail(next);
      }
    };
    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, sync);
    window.addEventListener(WORKSPACE_STAGE_SYNCED_EVENT, sync);
    return () => {
      window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, sync);
      window.removeEventListener(WORKSPACE_STAGE_SYNCED_EVENT, sync);
    };
  }, [activeWorkspaceStage]);

  useEffect(() => {
    return () => {
      if (flyoutCloseTimerRef.current !== null) {
        window.clearTimeout(flyoutCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!flyoutTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFlyoutTarget(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.icon-rail-flyout') || target?.closest('.icon-rail')) return;
      setFlyoutTarget(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [flyoutTarget]);

  const cancelFlyoutClose = () => {
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  };

  const scheduleFlyoutClose = () => {
    cancelFlyoutClose();
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      setFlyoutTarget(null);
      flyoutCloseTimerRef.current = null;
    }, 180);
  };

  const openFlyoutFor = (
    target: IconRailFlyoutKind,
    el: HTMLElement | null,
  ) => {
    cancelFlyoutClose();
    const rect = el?.getBoundingClientRect();
    const rawTop = rect ? rect.top : 72;
    const clampedTop = Math.max(
      48,
      Math.min(rawTop, (typeof window !== 'undefined' ? window.innerHeight : 840) - 240),
    );
    setFlyoutTarget({ ...target, top: clampedTop });
  };

  const railThreads = useMemo(() => {
    const base = threads.filter((item) => !item.sideChat && !(item.parentThreadId && item.startedByAgent));
    const priorityScore = (item: ChatThreadSummary) => {
      const pip = resolveThreadPipStatus(item);
      if (pip === 'needs-you') return 0;
      if (pip === 'running') return 1;
      if (pip === 'error') return 2;
      if (item.id === selectedThreadId) return 3;
      if (pip === 'unread') return 4;
      return 5;
    };
    return [...base]
      .sort((a, b) => {
        const diff = priorityScore(a) - priorityScore(b);
        if (diff !== 0) return diff;
        return (b.updatedAtUnixMs ?? 0) - (a.updatedAtUnixMs ?? 0);
      })
      .slice(0, 6);
  }, [threads, selectedThreadId]);

  const effectiveRailStage = activeWorkspaceStage ?? syncedStageForRail;
  const railStageHomeDef =
    isCustomWorkspaceStageId(stagePreset) && effectiveRailStage !== stagePreset
      ? getWorkspaceStageDefinition(stagePreset)
      : null;

  const renderIconRailFlyout = () => {
    if (!flyoutTarget) return null;
    const posStyle: React.CSSProperties =
      sidebarPosition === 'right'
        ? { right: `${SIDEBAR_ICON_RAIL_WIDTH + 6}px`, top: `${flyoutTarget.top}px` }
        : { left: `${SIDEBAR_ICON_RAIL_WIDTH + 6}px`, top: `${flyoutTarget.top}px` };

    let content: React.ReactNode = null;
    if (flyoutTarget.kind === 'workspace') {
      const ws = workspaces.find((item) => item.id === flyoutTarget.workspaceId);
      if (!ws) return null;
      const wsThreads = threads
        .filter((item) => item.workspaceId === ws.id && !item.sideChat && !(item.parentThreadId && item.startedByAgent))
        .slice(0, 8);
      const git = workspaceGitSummaries?.[ws.id];
      content = (
        <>
          <div className="icon-rail-flyout__header">
            <h3 className="icon-rail-flyout__title">{ws.displayName}</h3>
            {git?.branch ? (
              <span className="icon-rail-flyout__subtitle">
                {git.branch}
                {git.changedCount > 0 ? ` · ${git.changedCount}` : ''}
              </span>
            ) : null}
          </div>
          {effectiveMode === 'chat' ? (
            <>
              <div className="icon-rail-flyout__list">
                {wsThreads.length > 0 ? (
                  wsThreads.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`icon-rail-flyout__item${
                        item.id === selectedThreadId ? ' icon-rail-flyout__item--selected' : ''
                      }`}
                      onClick={() => {
                        setFlyoutTarget(null);
                        onSelectThread?.(item.id);
                      }}
                    >
                      <BrandLogo engine={item.provider || 'antigravity'} size={13} />
                      <span className="icon-rail-flyout__item-label">{item.title}</span>
                    </button>
                  ))
                ) : (
                  <span className="icon-rail-flyout__subtitle">{t('noThreadsYet')}</span>
                )}
              </div>
              <button
                type="button"
                className="icon-rail-flyout__cta"
                onClick={() => {
                  setFlyoutTarget(null);
                  if (onNewChatInWorkspace) onNewChatInWorkspace(ws.id);
                  else onNewChat();
                }}
              >
                <PlusIcon size={12} />
                <span>{t('newThread')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="icon-rail-flyout__cta"
              onClick={() => {
                setFlyoutTarget(null);
                onSelectWorkspace(ws.id);
              }}
            >
              <FolderOpenIcon size={12} />
              <span>{t('openWorkspace')}</span>
            </button>
          )}
        </>
      );
    } else if (flyoutTarget.kind === 'thread') {
      const threadItem = threads.find((item) => item.id === flyoutTarget.threadId);
      if (!threadItem) return null;
      const wsName = workspaces.find((ws) => ws.id === threadItem.workspaceId)?.displayName;
      content = (
        <>
          <div className="icon-rail-flyout__header">
            <h3 className="icon-rail-flyout__title">{threadItem.title}</h3>
            {wsName ? <span className="icon-rail-flyout__subtitle">{wsName}</span> : null}
          </div>
          <button
            type="button"
            className="icon-rail-flyout__cta"
            onClick={() => {
              setFlyoutTarget(null);
              onSelectThread?.(threadItem.id);
            }}
          >
            <BrandLogo engine={threadItem.provider || 'antigravity'} size={12} />
            <span>{t('openThread')}</span>
          </button>
        </>
      );
    } else if (flyoutTarget.kind === 'agents') {
      content = (
        <>
          <div className="icon-rail-flyout__header">
            <h3 className="icon-rail-flyout__title">{t('agents')}</h3>
            <span className="icon-rail-flyout__subtitle">{agents.length}</span>
          </div>
          <div className="icon-rail-flyout__list">
            {agents.slice(0, 6).map((agent) => {
              const act = mergedAgentActivity[agent.id];
              const isRunning = (act?.runningCount ?? 0) > 0;
              const isNeedsYou = Boolean(act?.needsYou || (act?.needsYouCount ?? 0) > 0);
              const hasUnread = !isRunning && !isNeedsYou && (act?.unreadCount ?? 0) > 0;
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`icon-rail-flyout__item${
                    agent.id === selectedAgentId ? ' icon-rail-flyout__item--selected' : ''
                  }`}
                  onClick={() => {
                    setFlyoutTarget(null);
                    onSelectAgent(agent.id);
                  }}
                >
                  <BrandLogo engine={agent.engine} size={13} />
                  <span className="icon-rail-flyout__item-label">{agent.name}</span>
                  {hasUnread ? (
                    <i
                      aria-hidden="true"
                      data-testid={`icon-rail-agent-unread-${agent.id}`}
                      className="sidebar-agent-row__unread-dot"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          {onOpenAgentsHub ? (
            <button
              type="button"
              className="icon-rail-flyout__cta"
              onClick={() => {
                setFlyoutTarget(null);
                onOpenAgentsHub('agents');
              }}
            >
              <Users size={12} aria-hidden="true" />
              <span>{t('manageAgents')}</span>
            </button>
          ) : null}
        </>
      );
    }

    const flyoutEl = (
      <div
        className="icon-rail-flyout"
        data-testid="icon-rail-flyout"
        role="dialog"
        aria-label={t('sidebarQuickPreview')}
        style={posStyle}
        onMouseEnter={cancelFlyoutClose}
        onMouseLeave={scheduleFlyoutClose}
      >
        {content}
      </div>
    );
    return typeof document !== 'undefined' ? createPortal(flyoutEl, document.body) : flyoutEl;
  };

  return (
    <>
      <div className="icon-rail" data-testid="sidebar-icon-rail">
        {onToggleSidebar ? (
          <div
            className="sidebar-icon-rail-top-chrome"
            data-tauri-drag-region="deep"
            onMouseDown={topDragHandlers.onMouseDown}
            onDoubleClick={topDragHandlers.onDoubleClick}
          >
            <button
              type="button"
              className="chrome-button sidebar-top-chrome__toggle chrome-button--selected"
              data-rail-toggle
              data-sidebar-position={sidebarPosition}
              aria-pressed={!hidden}
              aria-label="Hide sidebar"
              title="Hide sidebar"
              onClick={onToggleSidebar}
            >
              {sidebarPosition === 'right' ? (
                <PanelRight size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <PanelLeft size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </div>
        ) : null}
        <div className="icon-rail__section">
          <button
            ref={addBtnRef}
            type="button"
            className="icon-rail__btn icon-rail__btn--primary"
            aria-label={addTitle}
            title={addTitle}
            onClick={onAddClick}
          >
            <PlusIcon size={14} strokeWidth={2.2} />
          </button>
          {onOpenCommandPalette ? (
            <button
              type="button"
              className="icon-rail__btn"
              aria-label={t('commandPalette')}
              title={t('commandPaletteShortcut', { shortcut: commandShortcut })}
              onClick={onOpenCommandPalette}
            >
              <Search size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="icon-rail__divider" aria-hidden="true" />

        <div className="icon-rail__scroll" aria-label={headingTitle}>
          {effectiveMode === 'chat' &&
            railThreads.map((item) => {
              const pip = resolveThreadPipStatus(item);
              const isActive = effectiveThreadSurface === 'thread' && item.id === selectedThreadId;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`icon-rail__btn${isActive ? ' icon-rail__btn--active' : ''}`}
                  aria-label={item.title}
                  title={item.title}
                  onMouseEnter={(e) => openFlyoutFor({ kind: 'thread', threadId: item.id }, e.currentTarget)}
                  onMouseLeave={scheduleFlyoutClose}
                  onClick={() => {
                    setFlyoutTarget(null);
                    onSelectThread?.(item.id);
                  }}
                >
                  <BrandLogo engine={item.provider || 'antigravity'} size={15} />
                  {pip ? (
                    <span
                      className={`icon-rail__pip icon-rail__pip--${pip}`}
                      data-pip-status={pip}
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              );
            })}

          {effectiveMode === 'chat' && railThreads.length > 0 && workspaces.length > 0 ? (
            <div className="icon-rail__divider" aria-hidden="true" />
          ) : null}

          {workspaces.map((ws) => {
            const isSelectedWs = ws.id === selectedWorkspaceId;
            const wsThreads = threads.filter((item) => item.workspaceId === ws.id && !item.sideChat);
            const hasNeedsYou = wsThreads.some((item) => resolveThreadPipStatus(item) === 'needs-you');
            const hasRunning = wsThreads.some((item) => resolveThreadPipStatus(item) === 'running');
            const dirty = (workspaceGitSummaries?.[ws.id]?.changedCount ?? 0) > 0;
            const pipStatus = hasNeedsYou
              ? 'needs-you'
              : hasRunning
                ? 'running'
                : dirty
                  ? 'unread'
                  : null;
            const monogram = (ws.displayName || 'W').trim().slice(0, 2).toUpperCase();
            return (
              <button
                key={ws.id}
                type="button"
                className={`icon-rail__btn${isSelectedWs ? ' icon-rail__btn--active' : ''}`}
                aria-label={ws.displayName}
                title={ws.displayName}
                onMouseEnter={(e) => openFlyoutFor({ kind: 'workspace', workspaceId: ws.id }, e.currentTarget)}
                onMouseLeave={scheduleFlyoutClose}
                onClick={(e) => {
                  if (effectiveMode === 'code') {
                    setFlyoutTarget(null);
                    onSelectWorkspace(ws.id);
                  } else {
                    openFlyoutFor({ kind: 'workspace', workspaceId: ws.id }, e.currentTarget);
                  }
                }}
              >
                <span className="icon-rail__monogram">{monogram}</span>
                {pipStatus ? (
                  <span
                    className={`icon-rail__pip icon-rail__pip--${pipStatus}`}
                    data-pip-status={pipStatus}
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            );
          })}

          {effectiveMode === 'chat' && (agents.length > 0 || onOpenAgentsHub) ? (
            <>
              <div className="icon-rail__divider" aria-hidden="true" />
              <button
                type="button"
                className={`icon-rail__btn${
                  effectiveThreadSurface === 'agent' ? ' icon-rail__btn--active' : ''
                }`}
                aria-label={t('agents')}
                title={t('agents')}
                onMouseEnter={(e) => openFlyoutFor({ kind: 'agents' }, e.currentTarget)}
                onMouseLeave={scheduleFlyoutClose}
                onClick={(e) => openFlyoutFor({ kind: 'agents' }, e.currentTarget)}
              >
                <Users size={15} aria-hidden="true" />
                {(() => {
                  const agentsPipStatus =
                    resolvedNeedsYouAgentsCount > 0
                      ? 'needs-you'
                      : resolvedRunningCount > 0
                        ? 'running'
                        : resolvedUnreadAgentsCount > 0
                          ? 'agent-unread'
                          : null;
                  return agentsPipStatus ? (
                    <span
                      className={`icon-rail__pip icon-rail__pip--${agentsPipStatus}`}
                      data-pip-status={
                        agentsPipStatus === 'agent-unread' ? 'unread' : agentsPipStatus
                      }
                      aria-hidden="true"
                    />
                  ) : null;
                })()}
              </button>
            </>
          ) : null}

          {effectiveMode === 'chat' && onOpenRoutines ? (
            <button
              type="button"
              className={`icon-rail__btn${routinesOpen ? ' icon-rail__btn--active' : ''}`}
              aria-label={t('routines')}
              aria-pressed={routinesOpen}
              title={t('routines')}
              onClick={onOpenRoutinesClick}
            >
              <Clock size={14} aria-hidden="true" />
            </button>
          ) : null}

          {onOpenMarketplace ? (
            <button
              type="button"
              className={`icon-rail__btn${marketplaceOpen ? ' icon-rail__btn--active' : ''}`}
              data-testid="sidebar-nav-marketplace"
              aria-label={t('customizations')}
              aria-pressed={marketplaceOpen}
              title={t('customizations')}
              onClick={onOpenMarketplace}
            >
              <LayoutGrid size={14} aria-hidden="true" />
            </button>
          ) : null}

          {effectiveMode === 'chat' && onOpenArchivedChats ? (
            <button
              type="button"
              className="icon-rail__btn"
              aria-label={t('archivedThreads')}
              title={t('archivedThreads')}
              onClick={onOpenArchivedChats}
            >
              <Archive size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="icon-rail__footer">
          {railStageHomeDef ? (
            <button
              type="button"
              className="icon-rail__btn icon-rail__btn--stage-home"
              data-testid="sidebar-stage-home-pill"
              aria-label={t('returnToStageHomeAria', { title: railStageHomeDef.title })}
              title={t('returnToStageHomeTitle', { title: railStageHomeDef.title })}
              onClick={() => {
                if (onOpenWorkspaceStage) {
                  onOpenWorkspaceStage(railStageHomeDef.id);
                } else {
                  openWorkspaceStage(railStageHomeDef.id);
                }
              }}
            >
              {railStageHomeDef.id === 'agent-board' ? (
                <Columns size={14} aria-hidden="true" />
              ) : railStageHomeDef.id === 'review-studio' ? (
                <FileDiff size={14} aria-hidden="true" />
              ) : railStageHomeDef.iconName === 'radar' ? (
                <Radar size={14} aria-hidden="true" />
              ) : (
                <FolderKanban size={14} aria-hidden="true" />
              )}
            </button>
          ) : null}
          <button
            type="button"
            className="icon-rail__btn"
            aria-label={appearance === 'dark' ? t('useLightTheme') : t('useDarkTheme')}
            title={appearance === 'dark' ? t('useLightTheme') : t('useDarkTheme')}
            onClick={onToggleAppearance}
          >
            {appearance === 'dark' ? <SunIcon /> : <MoonIcon />}
          </button>
          <button
            type="button"
            className="icon-rail__btn"
            aria-label={t('settings')}
            title={t('settings')}
            onClick={onOpenSettings}
          >
            <SettingsIcon />
          </button>
        </div>
      </div>
      {renderIconRailFlyout()}
    </>
  );
};
