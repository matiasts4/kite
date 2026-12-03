import React, { useState, useEffect, useRef } from 'react';
import type { AgentProfile } from '../types';

export type {
  WorkMode,
  ChatThreadSummary,
  WorkspaceSessionTab,
  SidebarProps,
  MenuItem,
  MenuHeader,
  ContextMenuState,
} from './sidebar/types';
import {
  type SidebarProps,
  type ContextMenuState,
  type MenuItem,
} from './sidebar/types';
import { SidebarFooter, SidebarContextMenu } from './sidebar/SidebarFooter';
import { WorkspaceRoster } from './sidebar/WorkspaceRoster';
import { SidebarAgentsBand } from './sidebar/SidebarAgentsBand';
import { ThreadRoster } from './sidebar/ThreadRoster';
import type { ThreadStatusFilter } from './sidebar/SidebarQuickNav';
import {
  PlusIcon,
  FolderOpenIcon,
  NetworkIcon,
} from './sidebar/sidebarIcons';
import { invokeCommand } from '../lib/ipc';
import { AnimatePresence, motion } from 'motion/react';
import { MOTION_EXIT_MS } from '../motion/contract';
import { surfaceMotion } from '../motion/standard/surfaces';

// ---------------------------------------------------------------------------
// Main Sidebar Component
// ---------------------------------------------------------------------------

export type ThreadSidebarCallbacks = {
  onRegenerateTitle?: (threadId: string) => void;
  titlePending?: boolean;
  onRestoreThread?: (threadId: string) => void;
  onArchiveThread?: (threadId: string) => void;
  archivedCount?: number;
  onOpenRoutines?: () => void;
};

export const SIDEBAR_WIDTH_STORAGE_KEY = 'kite:sidebar-width';
export const SIDEBAR_DEFAULT_WIDTH = 252;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 360;
const SIDEBAR_STEP_PX = 12;

export function clampSidebarWidth(width: number, viewportWidth: number): number {
  const safe = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
  const bounded = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(safe)));
  if (viewportWidth <= 860) {
    return Math.min(bounded, 184);
  }
  if (viewportWidth <= 960) {
    return Math.min(bounded, 216);
  }
  return bounded;
}

function loadInitialSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return SIDEBAR_DEFAULT_WIDTH;
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(parsed)));
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function persistSidebarWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
  } catch {
    // ignore storage errors in restricted environments
  }
}

const SidebarInner: React.FC<
  SidebarProps & ThreadSidebarCallbacks & { routinesOpen?: boolean }
> = ({
  hidden = false,
  onRailPresenceChange,
  mode,
  activeThreadSurface,
  workspaces,
  agents,
  threads = [],
  selectedWorkspaceId,
  onSelectWorkspace,
  selectedAgentId,
  onSelectAgent,
  selectedThreadId,
  onSelectThread,
  onNewAgent,
  onAddWorkspace,
  onNewChat,
  onNewChatInWorkspace,
  onNewAgentChat,
  onCopyWorkspacePath,
  onTogglePinWorkspace,
  onTogglePinAgent,
  onTogglePinThread,
  onOpenSettings,
  appearance,
  onToggleAppearance,
  accountName = '',
  accountTier = '',
  accountTierPaid = false,
  creditsLabel = '',
  onShowModeHome,
  onConnectSsh,
  onRenameWorkspace,
  onRemoveWorkspaceFromList,
  onNewWorkspaceSession,
  onSelectWorkspaceTab,
  onCloseWorkspaceTab,
  onRenameWorkspaceTab,
  workspaceSessions,
  onDeleteAgent,
  onOpenAgentSettings,
  onInstallAgent,
  agentActivity = {},
  availability,
  onOpenArchivedChats,
  archivedCount,
  onRenameThread,
  onArchiveThread,
  onDeleteThread,
  onMoveWorkspace,
  onMoveAgent: _onMoveAgent,
  onRegenerateTitle,
  titlePending = false,
  onRestoreThread,
  onOpenRoutines,
  routinesOpen = false,
  onOpenCommandPalette,
  onOpenTemplates: _onOpenTemplates,
  onOpenRooms,
  onOpenAgentsHub,
  onOpenNeedsYou,
  needsYouCount: _needsYouCount,
  activeAgentNav = null,
  groupRooms,
  selectedGroupId = null,
  onSelectGroupRoom,
  onNewGroupRoom,
  workspaceGitSummaries,
  runningAgentsCount,
  onRailActivitySummaryChange,
}) => {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState<ThreadStatusFilter>('all');
  const [createdAgents, setCreatedAgents] = useState<AgentProfile[]>([]);
  const [probedAvailability, setProbedAvailability] = useState<SidebarProps['availability']>();
  const [railActivity, setRailActivity] = useState<NonNullable<SidebarProps['agentActivity']>>({});
  const addBtnRef = useRef<HTMLButtonElement | null>(null);
  const [railMounted, setRailMounted] = useState(!hidden);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadInitialSidebarWidth());
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366
  );
  const [isResizing, setIsResizing] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, []);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const effectiveWidth = clampSidebarWidth(sidebarWidth, viewportWidth);

  const commitSidebarWidth = (nextWidth: number) => {
    const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(nextWidth)));
    setSidebarWidth(clamped);
    sidebarWidthRef.current = clamped;
    persistSidebarWidth(clamped);
  };

  const handleGripPointerDown = (e: React.PointerEvent<HTMLHRElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = effectiveWidth;
    setIsResizing(true);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const next = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, Math.round(startWidth + (moveEvent.clientX - startX)))
      );
      setSidebarWidth(next);
      sidebarWidthRef.current = next;
    };

    const stopDragging = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
      dragCleanupRef.current = null;
      setIsResizing(false);
      persistSidebarWidth(sidebarWidthRef.current);
    };

    dragCleanupRef.current = stopDragging;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
  };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLHRElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth - SIDEBAR_STEP_PX);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth + SIDEBAR_STEP_PX);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MIN_WIDTH);
    } else if (e.key === 'End') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MAX_WIDTH);
    }
  };

  const handleGripDoubleClick = () => {
    commitSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
  };

  useEffect(() => {
    if (!hidden) setRailMounted(true);
  }, [hidden]);

  useEffect(() => {
    onRailPresenceChange?.(railMounted);
  }, [railMounted, onRailPresenceChange]);

  // Listen for agent creation events
  useEffect(() => {
    const onCreated = (event: Event) => {
      const agent = (event as CustomEvent<AgentProfile>).detail;
      if (!agent?.id) return;
      setCreatedAgents((current) =>
        current.some((item) => item.id === agent.id) ? current : [...current, agent]
      );
      onSelectAgent(agent.id);
    };
    window.addEventListener('studio-agent-created', onCreated);
    return () => window.removeEventListener('studio-agent-created', onCreated);
  }, [onSelectAgent]);

  const availabilityProbedRef = useRef(false);
  const effectiveMode: 'code' | 'chat' = mode === 'code' ? 'code' : 'chat';
  const effectiveThreadSurface: 'thread' | 'agent' =
    activeThreadSurface ?? (mode === 'agent' ? 'agent' : 'thread');

  // Probe agent engine availability once per session instead of re-probing on every mode switch
  useEffect(() => {
    if (effectiveMode !== 'chat' || availabilityProbedRef.current) return;
    let cancelled = false;

    const apply = (
      payload: {
        hasProbed?: boolean;
        phase?: string;
        teammates?: Array<{ engine?: string; installed?: boolean }>;
      } | null
    ) => {
      if (!payload?.teammates) return;
      const next: NonNullable<SidebarProps['availability']> = {
        hasProbed: payload.hasProbed ?? payload.phase === 'ready',
      };
      for (const teammate of payload.teammates) {
        if (teammate.engine) next[teammate.engine] = teammate.installed === true;
      }
      setProbedAvailability(next);
    };

    const loadAvailability = async () => {
      let cachedProbed = false;
      try {
        const cached = await invokeCommand<{
          hasProbed?: boolean;
          phase?: string;
          teammates?: Array<{ engine?: string; installed?: boolean }>;
        }>('get_agent_availability', {
          supportedSchemaVersion: 1,
        });
        if (!cancelled) {
          apply(cached);
          cachedProbed = Boolean(cached?.hasProbed ?? cached?.phase === 'ready');
          if (cachedProbed) {
            availabilityProbedRef.current = true;
          }
        }
      } catch (err) {
        console.warn('[Sidebar] get_agent_availability notice:', err);
      }
      if (cancelled || availabilityProbedRef.current) return;
      try {
        const probed = await invokeCommand<{
          hasProbed?: boolean;
          phase?: string;
          teammates?: Array<{ engine?: string; installed?: boolean }>;
        }>('probe_agent_availability', {
          supportedSchemaVersion: 1,
          force: false,
        });
        if (!cancelled) {
          apply(probed);
          availabilityProbedRef.current = true;
        }
      } catch (err) {
        console.warn('[Sidebar] probe_agent_availability notice:', err);
      }
    };

    void loadAvailability();
    return () => {
      cancelled = true;
    };
  }, [effectiveMode]);

  // Poll agent rail activity only when Sidebar is visible and document is visible
  useEffect(() => {
    if (effectiveMode !== 'chat' || hidden) return;
    let cancelled = false;
    let timer: number | null = null;

    const isPageVisible = () =>
      typeof document === 'undefined' ||
      (!document.hidden && document.visibilityState === 'visible');

    let wasVisible = isPageVisible();

    const loadActivity = async () => {
      if (cancelled || !isPageVisible()) return;
      try {
        const rows = await invokeCommand<
          Array<{
            agentId?: string;
            runningCount?: number;
            runningSources?: string[];
            needsYou?: boolean;
            needsYouCount?: number;
            activeItemCount?: number;
            pendingSuggestionsCount?: number;
            usageLimited?: boolean;
            usageLimitReason?: string | null;
            childRuns?: Array<{
              id: string;
              title: string;
              status: string;
              threadId?: string | null;
              worktree?: string | null;
            }>;
            atUnixMs?: number | null;
            line?: string | null;
          }>
        >('list_agent_rail_activity', {
          supportedSchemaVersion: 1,
        });
        if (cancelled || !Array.isArray(rows)) return;
        const next: NonNullable<SidebarProps['agentActivity']> = {};
        for (const row of rows) {
          if (!row.agentId) continue;
          next[row.agentId] = {
            runningCount: row.runningCount ?? 0,
            runningSources: row.runningSources,
            needsYou: row.needsYou ?? false,
            needsYouCount: row.needsYouCount,
            activeItemCount: row.activeItemCount,
            usageLimited: row.usageLimited,
            usageLimitReason: row.usageLimitReason ?? undefined,
            childRuns: row.childRuns,
            atUnixMs: row.atUnixMs ?? undefined,
            line: row.line ?? undefined,
          };
        }
        setRailActivity(next);
      } catch (err) {
        console.warn('[Sidebar] list_agent_rail_activity notice:', err);
      }
    };

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const startPolling = () => {
      if (cancelled || timer !== null || !isPageVisible()) return;
      timer = window.setInterval(() => {
        if (!cancelled && isPageVisible()) {
          void loadActivity();
        }
      }, 4000);
    };

    const handleVisibilityChange = () => {
      const visibleNow = isPageVisible();
      if (visibleNow) {
        if (!wasVisible) {
          void loadActivity();
        }
        wasVisible = true;
        startPolling();
      } else {
        wasVisible = false;
        stopPolling();
      }
    };

    if (wasVisible) {
      void loadActivity();
      startPolling();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [effectiveMode, hidden]);

  // Global listener to close context menu
  useEffect(() => {
    if (!contextMenu && !addMenuOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ui-menu')) return;
      setContextMenu(null);
      setAddMenuOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setAddMenuOpen(false);
      }
    };

    const handleCloseMenu = () => {
      setContextMenu(null);
      setAddMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleCloseMenu);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleCloseMenu);
    };
  }, [contextMenu, addMenuOpen]);

  const headingTitle = effectiveMode === 'code' ? 'Workspaces' : 'Threads';
  const addTitle = effectiveMode === 'code' ? 'Add workspace' : 'New thread';

  useEffect(() => {
    if (!onRailActivitySummaryChange) return;
    let runningCount = 0;
    let computedNeedsYou = 0;
    const ids = new Set([...Object.keys(agentActivity), ...Object.keys(railActivity)]);
    for (const id of ids) {
      const a = agentActivity[id];
      const r = railActivity[id];
      runningCount += Math.max(a?.runningCount ?? 0, r?.runningCount ?? 0);
      const count = Math.max(a?.needsYouCount ?? 0, r?.needsYouCount ?? 0);
      if (count > 0) {
        computedNeedsYou += count;
      } else if (a?.needsYou || r?.needsYou) {
        computedNeedsYou += 1;
      }
    }
    onRailActivitySummaryChange({ runningCount, needsYouCount: computedNeedsYou });
  }, [agentActivity, railActivity, onRailActivitySummaryChange]);

  const resolvedRunningCount = React.useMemo(() => {
    if (runningAgentsCount !== undefined) return runningAgentsCount;
    let total = 0;
    const ids = new Set([...Object.keys(agentActivity), ...Object.keys(railActivity)]);
    for (const id of ids) {
      const a = agentActivity[id];
      const r = railActivity[id];
      total += Math.max(a?.runningCount ?? 0, r?.runningCount ?? 0);
    }
    return total;
  }, [runningAgentsCount, agentActivity, railActivity]);

  const handleOpenRoutinesClick = () => {
    if (onOpenRoutines) {
      onOpenRoutines();
    } else {
      window.dispatchEvent(
        new CustomEvent('kite:op-request', {
          detail: {
            reqId: 'sidebar-routines',
            kind: 'navigate-view',
            payload: { view: 'routines' },
          },
        })
      );
    }
  };

  const openNewAgent = () => {
    window.dispatchEvent(new CustomEvent('studio-new-agent'));
    onNewAgent();
  };

  const handleAddClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (effectiveMode === 'code') {
      // Toggle menu for Local Folder, SSH
      const rect = e.currentTarget.getBoundingClientRect();
      setContextMenu({
        x: rect.left,
        y: rect.bottom + 4,
        sections: [
          [
            {
              id: 'local',
              title: 'Local Folder…',
              icon: <FolderOpenIcon size={14} />,
              action: () => {
                setContextMenu(null);
                setAddMenuOpen(false);
                onAddWorkspace();
              },
            },
            onConnectSsh
              ? {
                  id: 'ssh',
                  title: 'Connect via SSH…',
                  icon: <NetworkIcon size={14} />,
                  action: () => {
                    setContextMenu(null);
                    setAddMenuOpen(false);
                    onConnectSsh();
                  },
                }
              : null,
          ].filter(Boolean) as MenuItem[],
        ],
      });
      setAddMenuOpen(true);
    } else {
      onNewChat();
    }
  };

  return (
    <>
      {isResizing && <div className="sidebar-resize-overlay" aria-hidden="true" />}
      <AnimatePresence onExitComplete={() => setRailMounted(false)}>
        {!hidden && (
          <motion.aside
            key="sidebar"
            {...surfaceMotion('panel-left', { exitMs: MOTION_EXIT_MS })}
            className={`sidebar${isResizing ? ' sidebar--resizing' : ''}`}
            data-testid="sidebar"
            style={
              {
                '--sidebar-width': `${effectiveWidth}px`,
                width: `${effectiveWidth}px`,
              } as React.CSSProperties
            }
          >
          {/* Primary Rail Section */}
          <section aria-labelledby="rail-heading" className="sidebar__primary">
            {effectiveMode === 'chat' ? (
              <h2 id="rail-heading" className="sr-only">
                {headingTitle}
              </h2>
            ) : (
              <div className="sidebar__section-heading">
                <button className="sidebar__heading-button" onClick={onShowModeHome} type="button">
                  <span id="rail-heading">{headingTitle}</span>
                </button>
                <button
                  ref={addBtnRef}
                  aria-label={addTitle}
                  className="sidebar__add"
                  onClick={handleAddClick}
                  title={addTitle}
                  type="button"
                >
                  <PlusIcon size={13} strokeWidth={2.4} />
                </button>
              </div>
            )}

            <div className="sidebar__list">
              {/* ======================= CODE MODE ======================= */}
              {effectiveMode === 'code' && (
                <WorkspaceRoster
                  workspaces={workspaces}
                  selectedWorkspaceId={selectedWorkspaceId}
                  onSelectWorkspace={onSelectWorkspace}
                  onCopyWorkspacePath={onCopyWorkspacePath}
                  onTogglePinWorkspace={onTogglePinWorkspace}
                  onRenameWorkspace={onRenameWorkspace}
                  onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
                  onMoveWorkspace={onMoveWorkspace}
                  onNewWorkspaceSession={onNewWorkspaceSession}
                  onSelectWorkspaceTab={onSelectWorkspaceTab}
                  onCloseWorkspaceTab={onCloseWorkspaceTab}
                  onRenameWorkspaceTab={onRenameWorkspaceTab}
                  workspaceSessions={workspaceSessions}
                  gitSummaries={workspaceGitSummaries}
                  onAddWorkspace={onAddWorkspace}
                  onConnectSsh={onConnectSsh}
                />
              )}

              {/* ======================= UNIFIED THREAD + AGENTS MODE ======================= */}
              {effectiveMode === 'chat' && (
                <ThreadRoster
                  threads={threads}
                  workspaces={workspaces}
                  selectedThreadId={
                    effectiveThreadSurface === 'thread' && !routinesOpen ? selectedThreadId : null
                  }
                  onSelectThread={onSelectThread}
                  onNewChat={onNewChat}
                  onNewChatInWorkspace={onNewChatInWorkspace}
                  onAddWorkspace={onAddWorkspace}
                  onCopyWorkspacePath={onCopyWorkspacePath}
                  onTogglePinWorkspace={onTogglePinWorkspace}
                  onRenameWorkspace={onRenameWorkspace}
                  onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
                  onMoveWorkspace={onMoveWorkspace}
                  onTogglePinThread={onTogglePinThread}
                  onRenameThread={onRenameThread}
                  onArchiveThread={onArchiveThread}
                  onDeleteThread={onDeleteThread}
                  onRestoreThread={onRestoreThread}
                  onRegenerateTitle={onRegenerateTitle}
                  titlePending={titlePending}
                  onOpenArchivedChats={onOpenArchivedChats}
                  archivedCount={archivedCount}
                  onOpenMenu={setContextMenu}
                  contextMenuTargetId={contextMenu?.targetId}
                  statusFilter={threadFilter}
                  onStatusFilterChange={setThreadFilter}
                  onOpenRoutines={handleOpenRoutinesClick}
                  routinesOpen={routinesOpen}
                  renderAgentsBand={({ searchQuery }) => (
                    <SidebarAgentsBand
                      agents={agents}
                      createdAgents={createdAgents}
                      selectedAgentId={selectedAgentId}
                      isAgentSurfaceActive={
                        effectiveThreadSurface === 'agent' &&
                        !routinesOpen &&
                        activeAgentNav !== 'templates' &&
                        activeAgentNav !== 'rooms' &&
                        activeAgentNav !== 'hub'
                      }
                      onSelectAgent={onSelectAgent}
                      onNewAgent={openNewAgent}
                      onNewAgentChat={onNewAgentChat}
                      onTogglePinAgent={onTogglePinAgent}
                      onDeleteAgent={onDeleteAgent}
                      onOpenAgentSettings={onOpenAgentSettings}
                      onInstallAgent={onInstallAgent}
                      availability={availability}
                      probedAvailability={probedAvailability}
                      onUpdateAvailability={setProbedAvailability}
                      agentActivity={agentActivity}
                      railActivity={railActivity}
                      onOpenMenu={setContextMenu}
                      contextMenuTargetId={contextMenu?.targetId}
                      searchQuery={searchQuery}
                      activeAgentNav={activeAgentNav}
                      onOpenNeedsYou={onOpenNeedsYou}
                      onOpenRooms={onOpenRooms}
                      onOpenAgentsHub={onOpenAgentsHub}
                      groupRooms={groupRooms}
                      selectedGroupId={selectedGroupId}
                      onSelectGroupRoom={onSelectGroupRoom}
                      onNewGroupRoom={onNewGroupRoom}
                    />
                  )}
                />
              )}
            </div>
          </section>

          {/* Compact Sidebar Utility Footer */}
          <SidebarFooter
            accountName={accountName}
            accountTier={accountTier}
            accountTierPaid={accountTierPaid}
            creditsLabel={creditsLabel}
            appearance={appearance}
            onToggleAppearance={onToggleAppearance}
            onOpenSettings={onOpenSettings}
            onOpenCommandPalette={onOpenCommandPalette}
            runningAgentsCount={resolvedRunningCount}
          />

          {/* Context Menu / Add Popup Menu Overlay */}
          <SidebarContextMenu
            contextMenu={contextMenu}
            onClose={() => {
              setContextMenu(null);
              setAddMenuOpen(false);
            }}
          />

          <hr
            role="separator"
            className="sidebar__grip"
            aria-label="Resize sidebar"
            aria-orientation="vertical"
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={effectiveWidth}
            data-dragging={isResizing ? 'true' : undefined}
            tabIndex={0}
            onPointerDown={handleGripPointerDown}
            onKeyDown={handleGripKeyDown}
            onDoubleClick={handleGripDoubleClick}
          />
        </motion.aside>
      )}
    </AnimatePresence>
    </>
  );
};

export const Sidebar = React.memo(SidebarInner);
