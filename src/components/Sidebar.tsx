import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  Clock,
  Columns,
  FileDiff,
  FolderKanban,
  MessagesSquare,
  Radar,
  Search,
  Users,
} from 'lucide-react';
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
  type ChatThreadSummary,
} from './sidebar/types';
import { SidebarFooter, SidebarContextMenu, WORKSPACE_STAGE_SYNCED_EVENT } from './sidebar/SidebarFooter';
import { SidebarModStrip } from './mods/SidebarModStrip';
import { SidebarTopBarSlot } from './mods/SidebarTopBarSlot';
import './mods/mods-slots.css';
import { WorkspaceRoster } from './sidebar/WorkspaceRoster';
import { SidebarAgentsBand } from './sidebar/SidebarAgentsBand';
import { mergeAgentRailActivity } from './sidebar/agentRailHelpers';
import { SidebarFilesExplorerBand } from './sidebar/SidebarFilesExplorerBand';
import { ThreadRoster } from './sidebar/ThreadRoster';
import type { ThreadStatusFilter } from './sidebar/SidebarQuickNav';
import {
  PlusIcon,
  FolderOpenIcon,
  NetworkIcon,
  SunIcon,
  MoonIcon,
  SettingsIcon,
} from './sidebar/sidebarIcons';
import { BrandLogo } from './ui/BrandLogo';
import { invokeCommand } from '../lib/ipc';
import { useMessages } from '../lib/i18n/react';
import { sidebarNavigationMessages } from '../lib/i18n/messages/sidebarNavigation';
import { openFileInRightDock } from '../lib/filePreviewNav';
import { useEffectiveLayoutStructure } from '../lib/templates/useSurfaceSlot';
import {
  TEMPLATE_CHANGED_EVENT,
  getActiveTemplateState,
  resetLayoutResizeOverrides,
  setLayoutResizeOverride,
} from '../lib/templates/templateRuntime';
import {
  OPEN_WORKSPACE_STAGE_EVENT,
  getWorkspaceStageDefinition,
  isCustomWorkspaceStageId,
  openWorkspaceStage,
  type CustomWorkspaceStageId,
  type OpenWorkspaceStageEventDetail,
  type WorkspaceStageId,
} from '../lib/stages/stageRegistry';
import { AnimatePresence, motion } from 'motion/react';
import { MOTION_EXIT_MS } from '../motion/contract';
import { surfaceMotion } from '../motion/standard/surfaces';
import { isViewportCollapsedOrHidden, readStableViewportWidth } from '../lib/viewportGuard';
import './sidebar/sidebar-layout-modes.css';

// ---------------------------------------------------------------------------
// Main Sidebar Component
// ---------------------------------------------------------------------------

export type ThreadSidebarCallbacks = {
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingThreadIds?: ReadonlySet<string>;
  recentlyUpdatedTitleIds?: ReadonlySet<string>;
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
export const SIDEBAR_ICON_RAIL_WIDTH = 52;
const SIDEBAR_STEP_PX = 12;

function useActiveLayoutId(): string {
  const readId = () => {
    const state = getActiveTemplateState();
    return (state.previewTemplateManifest ?? state.activeTemplate)?.id ?? 'default';
  };
  const [layoutId, setLayoutId] = useState<string>(readId);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setLayoutId(readId());
    sync();
    window.addEventListener(TEMPLATE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(TEMPLATE_CHANGED_EVENT, sync);
  }, []);
  return layoutId;
}

function resolveThreadPipStatus(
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
  if (thread.status === 'running' || (thread.liveSubagentCount ?? 0) > 0) {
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

export function clampSidebarWidth(width: number, viewportWidth: number): number {
  const safe = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
  const bounded = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(safe)));
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return bounded;
  }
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

export type SidebarRemoteThreadProps = {
  selectedRemoteThreadKey?: string | null;
  onSelectRemoteThread?: (detail: {
    nodeId: string;
    workspaceId?: string;
    threadId: string;
  }) => void;
};

const SidebarInner: React.FC<
  SidebarProps &
    ThreadSidebarCallbacks &
    SidebarRemoteThreadProps & {
      routinesOpen?: boolean;
      onOpenFile?: (relativePath: string) => void;
      activeWorkspaceStage?: WorkspaceStageId;
      onOpenWorkspaceStage?: (stage: WorkspaceStageId) => void;
    }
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
  selectedAgentThreadId = null,
  onSelectAgent,
  onSelectAgentThread,
  selectedThreadId,
  onSelectThread,
  selectedRemoteThreadKey = null,
  onSelectRemoteThread,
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
  regeneratingThreadIds,
  recentlyUpdatedTitleIds,
  titlePending = false,
  onRestoreThread,
  onOpenRoutines,
  routinesOpen = false,
  onOpenCampaigns: _onOpenCampaigns,
  campaignsOpen = false,
  campaignsReadyCount: _campaignsReadyCount = 0,
  onOpenCommandPalette,
  marketplaceOpen = false,
  onOpenMarketplace: _onOpenMarketplace,
  onOpenTemplates: _onOpenTemplates,
  onOpenRooms,
  onOpenAgentsHub,
  onOpenNeedsYou,
  needsYouCount: _needsYouCount,
  activeAgentNav = null,
  groupRooms,
  selectedGroupId: _selectedGroupId = null,
  onSelectGroupRoom: _onSelectGroupRoom,
  onNewGroupRoom: _onNewGroupRoom,
  workspaceGitSummaries,
  runningAgentsCount,
  onRailActivitySummaryChange,
  modRuntimeData,
  onModAction,
  onOpenFile,
  activeWorkspaceStage,
  onOpenWorkspaceStage,
}) => {
  const { t } = useMessages(sidebarNavigationMessages);
  const layoutStructure = useEffectiveLayoutStructure();
  const activeLayoutId = useActiveLayoutId();
  const sidebarPosition = layoutStructure.sidebarPosition;
  const sidebarMode = layoutStructure.sidebarMode;
  const isIconRail = sidebarMode === 'icon-rail';
  const [filesFirstThreadsOverride, setFilesFirstThreadsOverride] = useState(false);

  useEffect(() => {
    setFilesFirstThreadsOverride(false);
  }, [sidebarMode]);

  const showFilesFirstExplorer = sidebarMode === 'files-first' && !filesFirstThreadsOverride;
  const selectedWorkspaceDisplayName = React.useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId)?.displayName ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const layoutSeedWidth = React.useMemo(() => {
    if (activeLayoutId === 'default') return SIDEBAR_DEFAULT_WIDTH;
    const rawSeed =
      layoutStructure.proportions.sidebarWidthPx ??
      (layoutStructure.sidebarVariant === 'compact-rail' ? 204 : SIDEBAR_DEFAULT_WIDTH);
    return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(rawSeed)));
  }, [activeLayoutId, layoutStructure.proportions.sidebarWidthPx, layoutStructure.sidebarVariant]);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [threadFilter, setThreadFilter] = useState<ThreadStatusFilter>('all');
  const [createdAgents, setCreatedAgents] = useState<AgentProfile[]>([]);
  const [probedAvailability, setProbedAvailability] = useState<SidebarProps['availability']>();
  const [railActivity, setRailActivity] = useState<NonNullable<SidebarProps['agentActivity']>>({});
  const [flyoutTarget, setFlyoutTarget] = useState<IconRailFlyoutTarget | null>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);
  const [railMounted, setRailMounted] = useState(!hidden);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (activeLayoutId === 'default') {
      return loadInitialSidebarWidth();
    }
    const override = layoutStructure.resizeOverrides.sidebarWidthPx;
    if (typeof override === 'number' && Number.isFinite(override) && override >= SIDEBAR_MIN_WIDTH) {
      return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(override)));
    }
    return layoutSeedWidth;
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    readStableViewportWidth(1366)
  );
  const [isResizing, setIsResizing] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [syncedStageForRail, setSyncedStageForRail] = useState<WorkspaceStageId>(() => {
    if (activeWorkspaceStage) return activeWorkspaceStage;
    if (typeof document !== 'undefined') {
      const raw = document.documentElement.getAttribute('data-active-workspace-stage');
      if (raw === 'default' || isCustomWorkspaceStageId(raw)) return raw;
    }
    return layoutStructure.stagePreset;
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
    if (isResizing) return;
    if (activeLayoutId === 'default') {
      const nextDefault = loadInitialSidebarWidth();
      setSidebarWidth(nextDefault);
      sidebarWidthRef.current = nextDefault;
      return;
    }
    const override = layoutStructure.resizeOverrides.sidebarWidthPx;
    const next =
      typeof override === 'number' && Number.isFinite(override) && override >= SIDEBAR_MIN_WIDTH
        ? Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(override)))
        : layoutSeedWidth;
    setSidebarWidth(next);
    sidebarWidthRef.current = next;
  }, [activeLayoutId, layoutSeedWidth, layoutStructure.resizeOverrides.sidebarWidthPx, isResizing]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleViewportResize = () => {
      if (isViewportCollapsedOrHidden()) return;
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleViewportResize);
    document.addEventListener('visibilitychange', handleViewportResize);
    return () => {
      window.removeEventListener('resize', handleViewportResize);
      document.removeEventListener('visibilitychange', handleViewportResize);
    };
  }, []);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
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

  const effectiveWidth = isIconRail
    ? SIDEBAR_ICON_RAIL_WIDTH
    : clampSidebarWidth(sidebarWidth, viewportWidth);
  const resizeDeltaSign = sidebarPosition === 'right' ? -1 : 1;

  const commitSidebarWidth = (nextWidth: number) => {
    const clamped = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(nextWidth)));
    setSidebarWidth(clamped);
    sidebarWidthRef.current = clamped;
    setLayoutResizeOverride(activeLayoutId, { sidebarWidthPx: clamped });
    if (activeLayoutId === 'default') {
      persistSidebarWidth(clamped);
    }
  };

  const handleGripPointerDown = (e: React.PointerEvent<HTMLHRElement>) => {
    if (e.button !== 0 || isIconRail) return;
    e.preventDefault();
    dragCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = effectiveWidth;
    const sign = resizeDeltaSign;
    setIsResizing(true);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const delta = (moveEvent.clientX - startX) * sign;
      const next = Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, Math.round(startWidth + delta))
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
      setLayoutResizeOverride(activeLayoutId, { sidebarWidthPx: sidebarWidthRef.current });
      if (activeLayoutId === 'default') {
        persistSidebarWidth(sidebarWidthRef.current);
      }
    };

    dragCleanupRef.current = stopDragging;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
  };

  const handleGripKeyDown = (e: React.KeyboardEvent<HTMLHRElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth - SIDEBAR_STEP_PX * resizeDeltaSign);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitSidebarWidth(sidebarWidth + SIDEBAR_STEP_PX * resizeDeltaSign);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MIN_WIDTH);
    } else if (e.key === 'End') {
      e.preventDefault();
      commitSidebarWidth(SIDEBAR_MAX_WIDTH);
    }
  };

  const handleGripDoubleClick = () => {
    resetLayoutResizeOverrides(activeLayoutId, 'sidebarWidthPx');
    setSidebarWidth(layoutSeedWidth);
    sidebarWidthRef.current = layoutSeedWidth;
    if (activeLayoutId === 'default') {
      persistSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
    }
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
            sensitiveApprovalCount?: number;
            sensitiveModules?: string[];
            activeItemCount?: number;
            pendingSuggestionsCount?: number;
            unreadCount?: number;
            usageLimited?: boolean;
            usageLimitReason?: string | null;
            childRuns?: Array<{
              id: string;
              title: string;
              status: string;
              threadId?: string | null;
              attention?: string | null;
              unread?: boolean;
              pinned?: boolean;
              pendingApproval?: boolean;
              pendingUserInput?: boolean;
              routineId?: string | null;
              provider?: string | null;
              createdAtUnixMs?: number | null;
              updatedAtUnixMs?: number | null;
              latestActivity?: string | null;
              worktree?: string | null;
            }>;
            totalConversationCount?: number;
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
            sensitiveApprovalCount: row.sensitiveApprovalCount,
            sensitiveModules: row.sensitiveModules,
            activeItemCount: row.activeItemCount,
            pendingSuggestionsCount: row.pendingSuggestionsCount,
            unreadCount: row.unreadCount,
            usageLimited: row.usageLimited,
            usageLimitReason: row.usageLimitReason ?? undefined,
            childRuns: row.childRuns,
            totalConversationCount: row.totalConversationCount,
            atUnixMs: row.atUnixMs ?? undefined,
            line: row.line ?? undefined,
          };
        }
        setRailActivity(next);
      } catch (err) {
        console.warn('[Sidebar] list_agent_rail_activity notice:', err);
      }
    };

    let refreshTimer: number | null = null;
    const scheduleImmediateRefresh = () => {
      if (cancelled || !isPageVisible() || refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!cancelled && isPageVisible()) {
          void loadActivity();
        }
      }, 120);
    };

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
        refreshTimer = null;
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
    if (typeof window !== 'undefined') {
      window.addEventListener('kite:threads-changed', scheduleImmediateRefresh);
      window.addEventListener('kite:agent-turn-settled', scheduleImmediateRefresh);
      window.addEventListener('kite:notifications-refresh', scheduleImmediateRefresh);
      window.addEventListener('kite:mark-thread-read', scheduleImmediateRefresh);
    }

    return () => {
      cancelled = true;
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('kite:threads-changed', scheduleImmediateRefresh);
        window.removeEventListener('kite:agent-turn-settled', scheduleImmediateRefresh);
        window.removeEventListener('kite:notifications-refresh', scheduleImmediateRefresh);
        window.removeEventListener('kite:mark-thread-read', scheduleImmediateRefresh);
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

  const headingTitle = effectiveMode === 'code' ? t('workspacesHeading') : t('threadsHeading');
  const addTitle = effectiveMode === 'code' ? t('addWorkspace') : t('newThread');
  const commandShortcut =
    typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
      ? '⌘K'
      : 'Ctrl+K';

  useEffect(() => {
    if (!onRailActivitySummaryChange) return;
    let runningCount = 0;
    let computedNeedsYou = 0;
    const ids = new Set([...Object.keys(agentActivity), ...Object.keys(railActivity)]);
    for (const id of ids) {
      const a = agentActivity[id];
      const r = railActivity[id];
      runningCount += Math.max(a?.runningCount ?? 0, r?.runningCount ?? 0);
      const count = Math.max(
        a?.needsYouCount ?? 0,
        r?.needsYouCount ?? 0,
        a?.sensitiveApprovalCount ?? 0,
        r?.sensitiveApprovalCount ?? 0,
      );
      if (count > 0) {
        computedNeedsYou += count;
      } else if (a?.needsYou || r?.needsYou) {
        computedNeedsYou += 1;
      }
    }
    onRailActivitySummaryChange({ runningCount, needsYouCount: computedNeedsYou });
  }, [agentActivity, railActivity, onRailActivitySummaryChange]);

  const mergedAgentActivity = React.useMemo(
    () => mergeAgentRailActivity(agentActivity, railActivity),
    [agentActivity, railActivity],
  );

  const resolvedRunningCount = React.useMemo(() => {
    if (runningAgentsCount !== undefined) return runningAgentsCount;
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      total += act.runningCount ?? 0;
    }
    return total;
  }, [runningAgentsCount, mergedAgentActivity]);

  const resolvedNeedsYouAgentsCount = React.useMemo(() => {
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      if (
        (act.runningCount ?? 0) === 0 &&
        (act.needsYou || (act.needsYouCount ?? 0) > 0 || (act.sensitiveApprovalCount ?? 0) > 0)
      ) {
        total += 1;
      }
    }
    return total;
  }, [mergedAgentActivity]);

  const resolvedUnreadAgentsCount = React.useMemo(() => {
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      if (
        (act.runningCount ?? 0) === 0 &&
        !act.needsYou &&
        (act.needsYouCount ?? 0) === 0 &&
        (act.unreadCount ?? 0) > 0
      ) {
        total += 1;
      }
    }
    return total;
  }, [mergedAgentActivity]);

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

  const handleOpenModFile = React.useCallback(
    (relativePath: string) => {
      if (onOpenFile) {
        onOpenFile(relativePath);
        return;
      }
      openFileInRightDock({
        candidate: relativePath,
        workspaceId: selectedWorkspaceId,
      });
    },
    [onOpenFile, selectedWorkspaceId]
  );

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
              title: t('localFolderEllipsis'),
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
                  title: t('connectViaSshEllipsis'),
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
    const clampedTop = Math.max(48, Math.min(rawTop, (typeof window !== 'undefined' ? window.innerHeight : 840) - 240));
    setFlyoutTarget({ ...target, top: clampedTop });
  };

  const railThreads = React.useMemo(() => {
    const base = threads.filter((t) => !t.sideChat && !(t.parentThreadId && t.startedByAgent));
    const priorityScore = (t: ChatThreadSummary) => {
      const pip = resolveThreadPipStatus(t);
      if (pip === 'needs-you') return 0;
      if (pip === 'running') return 1;
      if (pip === 'error') return 2;
      if (t.id === selectedThreadId) return 3;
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
    isCustomWorkspaceStageId(layoutStructure.stagePreset) &&
    effectiveRailStage !== layoutStructure.stagePreset
      ? getWorkspaceStageDefinition(layoutStructure.stagePreset)
      : null;

  const renderIconRailFlyout = () => {
    if (!isIconRail || !flyoutTarget) return null;
    const posStyle: React.CSSProperties =
      sidebarPosition === 'right'
        ? { right: `${SIDEBAR_ICON_RAIL_WIDTH + 6}px`, top: `${flyoutTarget.top}px` }
        : { left: `${SIDEBAR_ICON_RAIL_WIDTH + 6}px`, top: `${flyoutTarget.top}px` };

    let content: React.ReactNode = null;
    if (flyoutTarget.kind === 'workspace') {
      const ws = workspaces.find((item) => item.id === flyoutTarget.workspaceId);
      if (!ws) return null;
      const wsThreads = threads
        .filter((t) => t.workspaceId === ws.id && !t.sideChat && !(t.parentThreadId && t.startedByAgent))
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
                  wsThreads.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`icon-rail-flyout__item${
                        t.id === selectedThreadId ? ' icon-rail-flyout__item--selected' : ''
                      }`}
                      onClick={() => {
                        setFlyoutTarget(null);
                        onSelectThread?.(t.id);
                      }}
                    >
                      <BrandLogo engine={t.provider || 'antigravity'} size={13} />
                      <span className="icon-rail-flyout__item-label">{t.title}</span>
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

  const motionKind = sidebarPosition === 'right' ? 'panel' : 'panel-left';

  return (
    <>
      {isResizing && <div className="sidebar-resize-overlay" aria-hidden="true" />}
      <AnimatePresence initial={false} onExitComplete={() => setRailMounted(false)}>
        {!hidden && (
          <motion.aside
            key="sidebar"
            {...surfaceMotion(motionKind, { exitMs: MOTION_EXIT_MS })}
            className={`sidebar${isResizing ? ' sidebar--resizing' : ''}${
              isIconRail ? ' sidebar--icon-rail' : ''
            }`}
            data-testid="sidebar"
            data-sidebar-position={sidebarPosition}
            data-sidebar-mode={sidebarMode}
            data-motion-dir={sidebarPosition === 'right' ? 'panel-right' : 'panel-left'}
            style={
              {
                '--sidebar-width': `${effectiveWidth}px`,
                width: `${effectiveWidth}px`,
              } as React.CSSProperties
            }
          >
            {isIconRail ? (
              <div className="icon-rail" data-testid="sidebar-icon-rail">
                <div className="icon-rail__section">
                  <button
                    ref={addBtnRef}
                    type="button"
                    className="icon-rail__btn icon-rail__btn--primary"
                    aria-label={addTitle}
                    title={addTitle}
                    onClick={handleAddClick}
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
                    railThreads.map((t) => {
                      const pip = resolveThreadPipStatus(t);
                      const isActive = effectiveThreadSurface === 'thread' && t.id === selectedThreadId;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`icon-rail__btn${isActive ? ' icon-rail__btn--active' : ''}`}
                          aria-label={t.title}
                          title={t.title}
                          onMouseEnter={(e) => openFlyoutFor({ kind: 'thread', threadId: t.id }, e.currentTarget)}
                          onMouseLeave={scheduleFlyoutClose}
                          onClick={() => {
                            setFlyoutTarget(null);
                            onSelectThread?.(t.id);
                          }}
                        >
                          <BrandLogo engine={t.provider || 'antigravity'} size={15} />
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
                    const wsThreads = threads.filter((t) => t.workspaceId === ws.id && !t.sideChat);
                    const hasNeedsYou = wsThreads.some((t) => resolveThreadPipStatus(t) === 'needs-you');
                    const hasRunning = wsThreads.some((t) => resolveThreadPipStatus(t) === 'running');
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
                      onClick={handleOpenRoutinesClick}
                    >
                      <Clock size={14} aria-hidden="true" />
                    </button>
                  ) : null}

                  {effectiveMode === 'chat' && onOpenRooms ? (
                    <button
                      type="button"
                      className={`icon-rail__btn${activeAgentNav === 'rooms' ? ' icon-rail__btn--active' : ''}`}
                      data-testid="sidebar-nav-group-rooms"
                      aria-label={t('groupRooms')}
                      aria-pressed={activeAgentNav === 'rooms'}
                      title={t('groupRooms')}
                      onClick={onOpenRooms}
                    >
                      <MessagesSquare size={14} aria-hidden="true" />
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
            ) : (
              <>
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

            <SidebarTopBarSlot
              workspaceId={selectedWorkspaceId}
              effectiveMode={effectiveMode}
              onAction={onModAction}
            />

            <div className="sidebar__list">
              {sidebarMode === 'files-first' && filesFirstThreadsOverride && (
                <div className="sidebar__files-return-row">
                  <button
                    type="button"
                    className="sfe-switch-btn sidebar__files-return-btn"
                    data-testid="sidebar-threads-to-files"
                    onClick={() => setFilesFirstThreadsOverride(false)}
                  >
                    <FolderOpenIcon size={12} />
                    <span>{t('files')}</span>
                  </button>
                </div>
              )}

              {showFilesFirstExplorer ? (
                <SidebarFilesExplorerBand
                  workspaceId={selectedWorkspaceId}
                  workspaceName={selectedWorkspaceDisplayName}
                  onOpenFile={handleOpenModFile}
                  onSwitchToThreads={() => setFilesFirstThreadsOverride(true)}
                />
              ) : (
                <>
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
                      {...({
                        selectedRemoteThreadKey,
                        onSelectRemoteThread,
                      } as Record<string, unknown>)}
                      threads={threads}
                      workspaces={workspaces}
                      workspaceGitSummaries={workspaceGitSummaries}
                      selectedThreadId={
                        effectiveThreadSurface === 'thread' &&
                        !routinesOpen &&
                        !marketplaceOpen &&
                        !selectedRemoteThreadKey
                          ? selectedThreadId
                          : null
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
                      regeneratingThreadIds={regeneratingThreadIds}
                      recentlyUpdatedTitleIds={recentlyUpdatedTitleIds}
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
                          selectedAgentThreadId={
                            effectiveThreadSurface === 'agent' && !routinesOpen && !marketplaceOpen
                              ? selectedAgentThreadId
                              : null
                          }
                          isAgentSurfaceActive={
                            effectiveThreadSurface === 'agent' &&
                            !routinesOpen &&
                            !campaignsOpen &&
                            !marketplaceOpen &&
                            activeAgentNav !== 'templates' &&
                            activeAgentNav !== 'rooms' &&
                            activeAgentNav !== 'hub'
                          }
                          onSelectAgent={onSelectAgent}
                          onSelectAgentThread={onSelectAgentThread}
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
                          onOpenAgentsHub={onOpenAgentsHub}
                        />
                      )}
                    />
                  )}
                </>
              )}
            </div>

            {effectiveMode === 'chat' && onOpenRooms ? (
              <div className="sidebar__nav-footer">
                <button
                  type="button"
                  className={`chat-rail__more sidebar__routines-button${
                    activeAgentNav === 'rooms' ? ' sidebar__routines-button--active' : ''
                  }`}
                  data-testid="sidebar-nav-group-rooms"
                  aria-label={t('groupRooms')}
                  aria-pressed={activeAgentNav === 'rooms'}
                  onClick={onOpenRooms}
                >
                  <MessagesSquare size={13} aria-hidden="true" />
                  <span>{t('groupRooms')}</span>
                  {(groupRooms?.length ?? 0) > 0 && (
                    <span className="chat-rail__badge" aria-hidden="true">
                      {groupRooms?.length}
                    </span>
                  )}
                </button>
              </div>
            ) : null}
          </section>

          {/* Region Mod Host for enabled sidebar.mod-dock mods (returns null when empty on default) */}
          <SidebarModStrip
            data={modRuntimeData}
            onAction={onModAction}
            workspaceId={selectedWorkspaceId}
            threadId={selectedThreadId}
            onOpenFile={handleOpenModFile}
            effectiveMode={effectiveMode}
          />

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
            workspaceId={selectedWorkspaceId}
            effectiveMode={effectiveMode}
            onModAction={onModAction}
            activeWorkspaceStage={activeWorkspaceStage}
            onReturnToStageHome={
              onOpenWorkspaceStage
                ? (stageId: CustomWorkspaceStageId) => onOpenWorkspaceStage(stageId)
                : undefined
            }
          />
              </>
            )}

          {/* Context Menu / Add Popup Menu Overlay */}
          <SidebarContextMenu
            contextMenu={contextMenu}
            onClose={() => {
              setContextMenu(null);
              setAddMenuOpen(false);
            }}
          />

          {!isIconRail && (
            <hr
              role="separator"
              className="sidebar__grip"
              aria-label={t('resizeSidebar')}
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
          )}
        </motion.aside>
      )}
    </AnimatePresence>
    {renderIconRailFlyout()}
    </>
  );
};

export const Sidebar = React.memo(SidebarInner);
