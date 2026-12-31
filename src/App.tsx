import React, { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue, useSyncExternalStore, Suspense, lazy } from 'react';
import { WindowCaptionOverlay } from './components/chrome/WindowCaptionOverlay';
import { CollapsedSidebarChrome } from './components/chrome/SidebarTopChrome';
import { CenterShellHeader } from './components/chrome/CenterShellHeader';
import { StatusBar } from './components/status-bar/StatusBar';
import type { ZedCallState } from './components/ZedStrip';
import { useStatusBarPrefs } from './components/status-bar/statusBarPrefs';
import { Sidebar } from './components/Sidebar';
import type { WorkspaceSessionTab, ChatThreadSummary } from './components/sidebar/types';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { openSettingsTab, resolveGalleryRedirectForSettingsTab } from './lib/settingsNav';
import { syncAutoArchiveActiveThreads } from './lib/ipc/autoArchiveSettings';
import {
  CLOSE_MARKETPLACE_EVENT,
  OPEN_MARKETPLACE_EVENT,
  openMarketplace,
} from './lib/marketplaceNav';
import {
  CLOSE_REMOTE_WORKSPACE_EVENT,
  OPEN_REMOTE_WORKSPACE_EVENT,
  openRemoteThread,
  type OpenRemoteWorkspaceDetail,
} from './lib/remoteNodeNav';
import { buildRemoteThreadKey } from './lib/remote/workspaceMatcher';
import { resolveDockHostTarget } from './lib/remote/dockHostTarget';
import { useRemoteNodes } from './hooks/useRemoteNodes';
import { OPEN_WORKSPACE_STAGE_EVENT } from './lib/stages/stageRegistry';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  type OpenRightDockSidecarDetail,
} from './lib/sidecarNav';
import { getStageOverlaySnapshot, subscribeStageOverlay } from './lib/operator/context/stageOverlayStore';
import { useStudio3DPrefs } from './components/agent-presence/studio3d/studio3dPrefs';
import { AppLifecycleBridge } from './components/lifecycle/AppLifecycleBridge';

const ArgosStageOverlay = lazy(() => import('./components/ArgosStageOverlay').then((m) => ({ default: m.ArgosStageOverlay })));
const Studio3DPerfHud = lazy(() => import('./components/agent-presence/studio3d/Studio3DPerfHud').then((m) => ({ default: m.Studio3DPerfHud })));
import type { VisualContextSnapshot } from './lib/operator/voice/companionTransfer';
import { sendUiAck, type ControlDockPayload, type ControlThreadLayoutPayload, type NavigateViewPayload, type UiBusRequestPayload } from './lib/operator/executor/ui-bus';
import { getLiveStageSnapshot, publishStageSnapshot, type LiveStageSnapshot } from './lib/operator/context/stageSnapshot';

const COMPANION_GLOBAL_HOTKEY_EVENT = 'kite:companion-global-hotkey';
const RightDock = lazy(() => import('./components/RightDock').then((m) => ({ default: m.RightDock })));
const SettingsView = lazy(() => import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView })));
const VoiceOverlayHost = lazy(() => import('./components/app/VoiceOverlayHost').then((m) => ({ default: m.VoiceOverlayHost })));
import { publishShellCatalogCache } from './components/views/subagents/allThreadsAgentsCache';
import { AppToaster } from './components/app/AppToaster';
import { GlobalBrowserApprovalHost } from './components/app/GlobalBrowserApprovalHost';
import { ModHostDataBridge } from './components/app/ModHostDataBridge';
import {
  type DockScopeKey,
  collectVisibleDockTerminalSessionIds,
  getDockScopeState,
  getPreLayoutDockSnapshotLayoutId,
  resolveDockScopeKey,
  restorePreLayoutDockSnapshot,
  seedDockStateFromLayout,
  setBottomDrawerVisibility,
  setDockScopeVisible,
  useDockScopeSelector,
  useDockShellFlags,
} from './components/dock/dockScopeStore';
import { resolveSpaceKey } from './lib/workbench/spaceScope';
import {
  resolveViewAnchorForThread,
  useThreadViewAnchor,
} from './lib/workbench';
const BottomDrawerHost = lazy(() => import('./components/dock/BottomDrawerHost').then((m) => ({ default: m.BottomDrawerHost })));
const LayoutShellComposer = lazy(() => import('./components/layout-composer/LayoutShellComposer').then((m) => ({ default: m.LayoutShellComposer })));
import { hideAllBrowserSurfaces } from './components/views/browser/browserSurfaceRegistry';
import { useNotifications } from './lib/notifications/useNotifications';
import { startTerminalNotificationBridge } from './lib/notifications/terminalNotificationBridge';
import { requestNewThread } from './lib/newThreadRequest';
import { isEphemeralDraftId } from './lib/ephemeralDraft';
import './lib/sessionThreadActivity';
import { readCachedChatSummaries, readLastSelectedAgentThread, writeLastSelectedAgentThread } from './components/views/chat/hooks/useChatGridPersistence';
import { getPlatform } from './lib/shortcuts/shortcutsRegistry';
import type { Workspace, AgentProfile, ProviderSlashCommand } from './types';
import type { AgentViewMode } from './components/views/AgentsView';
import type { AgentsHubTab } from './components/views/agents/AgentsEnvironmentHub';
import {
  getCampaignReviewDigest,
  markChatThreadRead,
  isTauriEnvironment,
  type ChatThreadTitleUpdatedPayload,
} from './lib/ipc';
import { isBrowserTestLane } from './lib/browserTestLane';
import { AppIntro } from './motion/AppIntro';
import { useAppWorkMode } from './components/app/hooks/useAppWorkMode';
import { useAppBootstrap } from './components/app/hooks/useAppBootstrap';
import { useAppTheme } from './components/app/useAppTheme';
import { useAppTemplate } from './components/app/useAppTemplate';
import { useWorkspaceStage } from './lib/stages/useWorkspaceStage';
import { useEffectiveLayoutStructure } from './lib/templates/useSurfaceSlot';
import {
  loadInstalledTemplateForRuntime,
  setActiveTemplateId,
} from './lib/ipc/templateCatalog';
import { hydrateInstalledModsIntoRegistry } from './lib/ipc/modCatalog';
import { readRegionModsState } from './lib/mods/modRuntime';
import { listBuiltInMods } from './lib/mods/modRegistry';
import type { ModWidgetAction } from './lib/mods/modTypes';
import {
  dispatchPanelCommand,
  panelCommandFromUiRequest,
  subscribePanelCommands,
} from './lib/panels/panelCommands';
import { StageBackdrop } from './components/theme/StageBackdrop';
import { useAppShortcuts } from './components/app/useAppShortcuts';
import { useAppGlobalEvents } from './components/app/useAppGlobalEvents';
import { useAppSidebarHandlers } from './components/app/useAppSidebarHandlers';
import { AppModals } from './components/app/AppModals';
import { AppNotificationsPopover } from './components/app/AppNotificationsPopover';
import { AppMainStage } from './components/app/AppMainStage';
import { GuidedLoginBanner } from './components/quota/GuidedLoginBanner';
import { initArgosRemoteBridge } from './lib/remote/argosRemoteBridge';
import { useWorkspaceGitSummary, useWorkspaceGitSummaries } from './hooks/useWorkspaceGitSummary';
import { listAgentGroups, type AgentGroupRoom } from './lib/ipc/agentGroups';
import { openDiffsInRightDock } from './lib/diffPreviewNav';
import { openFileInCenterWorkbench } from './lib/filePreviewNav';
import { openBrowserInRightDock } from './lib/terminalLinkNav';
import { openSubagentInRightDock } from './lib/subagentNav';
import { THREAD_GRID_CHANGED_EVENT, requestThreadSplit, type ThreadGridChangedDetail } from './lib/threadSplitNav';
import { readCachedSavedGrid } from './components/views/chat/hooks/useChatGridPersistence';
import { useBrowserOverlayOcclusion } from './lib/browserOcclusion';
import { useAutoBrowserOverlayCutouts } from './lib/browserAutoOverlayCutouts';
import { useMessages } from './lib/i18n';
import { appShellMessages } from './lib/i18n/messages/appShell';
import { remoteWorkspaceMessages } from './lib/i18n/messages/remoteWorkspace';

export type ShellRoute =
  | { kind: 'agent' }
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'chat'; threadId?: string | null }
  | { kind: 'destination'; destination: string };

export const App: React.FC = () => {
  const { t } = useMessages(appShellMessages);
  const { t: tRemoteWorkspace } = useMessages(remoteWorkspaceMessages);
  const {
    hadSavedWorkModeRef,
    workMode,
    workModeRef,
    setWorkMode,
    threadSurface,
    threadSurfaceRef,
    setThreadSurface,
    isViewingAgent,
    hasOpenedChat,
    setHasOpenedChat,
  } = useAppWorkMode();
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const {
    activeStage: activeWorkspaceStage,
    setActiveStage: setActiveWorkspaceStage,
    closeStage: closeWorkspaceStage,
  } = useWorkspaceStage();

  const [newSessionRequest, setNewSessionRequest] = useState(0);
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(true);
  const [sidebarRailMounted, setSidebarRailMounted] = useState<boolean>(true);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedAgentThreadId, setSelectedAgentThreadId] = useState<string | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(() => {
    try { return localStorage.getItem('kite.selectedWorkspaceId') || null; } catch { return null; }
  });
  useEffect(() => {
    if (!selectedWorkspaceId) return;
    try { localStorage.setItem('kite.selectedWorkspaceId', selectedWorkspaceId); } catch {}
  }, [selectedWorkspaceId]);

  const [threads, setThreads] = useState<ChatThreadSummary[]>(() => readCachedChatSummaries() as unknown as ChatThreadSummary[]);
  const activeWorktreePath = useMemo(
    () => (selectedThreadId ? (threads.find((t) => t.id === selectedThreadId)?.worktreePath ?? null) : null),
    [selectedThreadId, threads]
  );

  const activeDockThreadId = isViewingAgent ? selectedAgentThreadId : selectedThreadId;
  const deferredDockThreadId = useDeferredValue(activeDockThreadId);
  const activeSpaceKey = resolveSpaceKey({ workspaceId: selectedWorkspaceId, worktreePath: activeWorktreePath });
  const activeViewAnchor = useThreadViewAnchor(activeDockThreadId);
  const dockScopeKey = resolveDockScopeKey(workMode, activeViewAnchor);
  const dockScopeKeyRef = useRef<DockScopeKey>(dockScopeKey);
  dockScopeKeyRef.current = dockScopeKey;
  const dockShellFlags = useDockShellFlags(dockScopeKey);
  const hasBottomDrawerMounted = useDockScopeSelector(dockScopeKey, (s) => s.bottomDrawerVisibility !== 'closed');
  const [hasEverMountedBottomDrawer, setHasEverMountedBottomDrawer] = useState<boolean>(() => hasBottomDrawerMounted);
  useEffect(() => { if (hasBottomDrawerMounted) setHasEverMountedBottomDrawer(true); }, [hasBottomDrawerMounted]);
  const hasEverMountedBottomDrawerRef = useRef(hasEverMountedBottomDrawer);
  hasEverMountedBottomDrawerRef.current = hasEverMountedBottomDrawer;
  const hasStageAnnotations = useSyncExternalStore(subscribeStageOverlay, () => getStageOverlaySnapshot().annotations.length > 0, () => false);
  const studio3dPerfHudVisible = useStudio3DPrefs().perfHudVisible;
  const rightDockVisible = dockShellFlags.visible;
  const rightDockVisibleRef = useRef(rightDockVisible);
  rightDockVisibleRef.current = rightDockVisible;
  const setRightDockVisible = useCallback<React.Dispatch<React.SetStateAction<boolean>>>((next) => {
    setDockScopeVisible(dockScopeKeyRef.current, next);
  }, []);

  const [hasOpenedRightDock, setHasOpenedRightDock] = useState<boolean>(() => rightDockVisible);
  useEffect(() => {
    if (rightDockVisible) {
      setHasOpenedRightDock(true);
    } else {
      hideAllBrowserSurfaces('right-dock');
    }
  }, [rightDockVisible]);

  const shouldMountRightDock = rightDockVisible || hasOpenedRightDock;

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [hasOpenedSettings, setHasOpenedSettings] = useState<boolean>(false);
  useEffect(() => {
    if (settingsOpen) {
      setHasOpenedSettings(true);
    }
  }, [settingsOpen]);

  const {
    appearance,
    appearanceMode,
    palette,
    customizations,
    applyTheme,
    handleToggleAppearance,
    handleToggleMode,
    handleSelectTheme,
    updateCustomizations,
    resetThemeOverrides,
    resetAllCustomizations,
  } = useAppTheme();

  const { activeTemplate, previewTemplateManifest } = useAppTemplate({
    mode: workMode === 'code' ? 'code' : 'chat',
    workspaceId: selectedWorkspaceId,
    loadInstalledManifest: loadInstalledTemplateForRuntime,
    persistActiveTemplateId: async (templateId) => {
      try {
        await setActiveTemplateId(templateId);
      } catch (err) {
        console.warn('[App] Failed persisting activeTemplateId:', err);
      }
    },
  });

  const effectiveLayoutManifest = previewTemplateManifest ?? activeTemplate;
  const layoutStructure = useEffectiveLayoutStructure();
  const prevLayoutStagePresetRef = useRef(layoutStructure.stagePreset);

  useEffect(() => {
    const nextPreset = layoutStructure.stagePreset;
    if (prevLayoutStagePresetRef.current !== nextPreset) {
      prevLayoutStagePresetRef.current = nextPreset;
      setActiveWorkspaceStage(nextPreset);
      if (nextPreset !== 'default') {
        setRoutinesOpen(false);
      }
    }
  }, [layoutStructure.stagePreset, setActiveWorkspaceStage]);

  // Seed dockScopeStore from active layout (and restore pre-layout snapshot on return to default).
  const lastLayoutDockSeedSigRef = useRef<string | null>(null);
  const seededScopesForSigRef = useRef<Set<DockScopeKey>>(new Set());
  const wasNonDefaultLayoutRef = useRef<boolean>(effectiveLayoutManifest.id !== 'default');
  const effectiveSeedDockVisibility =
    layoutStructure.dockPosition === 'bottom' && layoutStructure.bottomDrawer.visibility !== 'closed'
      ? 'hidden'
      : layoutStructure.dockVisibility;
  const layoutBottomPanelsKey = (layoutStructure.bottomDrawer.defaultPanels ?? []).join(',');
  const layoutSidePanelsKey = layoutStructure.defaultDockPanels.join(',');
  const layoutDockSeedSig = [
    effectiveLayoutManifest.id,
    effectiveSeedDockVisibility,
    String(layoutStructure.sideDockSplit),
    layoutStructure.bottomDrawer.visibility,
    String(layoutStructure.bottomDrawer.heightPx ?? ''),
    layoutBottomPanelsKey,
    layoutSidePanelsKey,
  ].join('|');

  useEffect(() => {
    if (effectiveLayoutManifest.id === 'default') {
      if (wasNonDefaultLayoutRef.current || getPreLayoutDockSnapshotLayoutId() !== null) {
        restorePreLayoutDockSnapshot();
      }
      wasNonDefaultLayoutRef.current = false;
      lastLayoutDockSeedSigRef.current = layoutDockSeedSig;
      seededScopesForSigRef.current.clear();
      return;
    }

    if (lastLayoutDockSeedSigRef.current !== layoutDockSeedSig) {
      lastLayoutDockSeedSigRef.current = layoutDockSeedSig;
      seededScopesForSigRef.current.clear();
    }
    if (seededScopesForSigRef.current.has(dockScopeKey)) return;

    seededScopesForSigRef.current.add(dockScopeKey);
    wasNonDefaultLayoutRef.current = true;
    seedDockStateFromLayout({
      layoutId: effectiveLayoutManifest.id,
      scopeKey: dockScopeKey,
      defaultDockPanels: layoutStructure.defaultDockPanels,
      dockVisibility: effectiveSeedDockVisibility,
      sideDockSplit: layoutStructure.sideDockSplit,
      bottomDrawer: layoutStructure.bottomDrawer,
    });
  }, [
    dockScopeKey,
    effectiveLayoutManifest.id,
    effectiveSeedDockVisibility,
    layoutDockSeedSig,
    layoutStructure.bottomDrawer,
    layoutStructure.defaultDockPanels,
    layoutStructure.sideDockSplit,
  ]);

  // Sync sidebar visibility cleanly when layout sets sidebarMode/sidebarVisibility to hidden.
  const sidebarHiddenByLayout =
    effectiveLayoutManifest.id !== 'default' &&
    (layoutStructure.sidebarMode === 'hidden' || layoutStructure.sidebarVisibility === 'hidden');
  const prevSidebarHiddenByLayoutRef = useRef<boolean>(false);
  const preLayoutSidebarVisibleRef = useRef<boolean | null>(null);
  const sidebarVisibleRef = useRef<boolean>(sidebarVisible);
  sidebarVisibleRef.current = sidebarVisible;

  useEffect(() => {
    if (sidebarHiddenByLayout && !prevSidebarHiddenByLayoutRef.current) {
      preLayoutSidebarVisibleRef.current = sidebarVisibleRef.current;
      setSidebarVisible(false);
    } else if (!sidebarHiddenByLayout && prevSidebarHiddenByLayoutRef.current) {
      setSidebarVisible(preLayoutSidebarVisibleRef.current ?? true);
      preLayoutSidebarVisibleRef.current = null;
    }
    prevSidebarHiddenByLayoutRef.current = sidebarHiddenByLayout;
  }, [sidebarHiddenByLayout]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    const state = readRegionModsState();
    const builtInIds = new Set(listBuiltInMods().map((entry) => entry.manifest.id));
    const hasEnabledExternalMod = Object.entries(state.enabledById).some(
      ([id, pref]) => pref?.enabled && !builtInIds.has(id)
    );
    if (!hasEnabledExternalMod) return;
    void hydrateInstalledModsIntoRegistry().catch((err) => {
      console.warn('[App] Failed hydrating enabled installed mods:', err);
    });
  }, []);

  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => {
    try {
      const saved = localStorage.getItem('kite.cached_workspaces');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [agents, setAgents] = useState<AgentProfile[]>(() => {
    try {
      const saved = localStorage.getItem('kite.cached_agents');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const agentsRef = useRef<AgentProfile[]>(agents);
  agentsRef.current = agents;
  useEffect(() => {
    publishShellCatalogCache(threads, agents);
  }, [threads, agents]);
  const selectedThreadIdRef = useRef<string | null>(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;
  const selectedWorkspaceIdRef = useRef<string | null>(selectedWorkspaceId);
  selectedWorkspaceIdRef.current = selectedWorkspaceId;

  const [agentEditorOpen, setAgentEditorOpen] = useState<boolean>(false);
  const [agentViewMode, setAgentViewMode] = useState<AgentViewMode>('chats');
  const [agentHubTab, setAgentHubTab] = useState<AgentsHubTab>('agents');
  const [_route, _setRoute] = useState<ShellRoute>({ kind: 'agent' });
  const [routinesOpen, setRoutinesOpen] = useState<boolean>(false);
  const [campaignsOpen, setCampaignsOpen] = useState<boolean>(false);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [marketplaceOpen, setMarketplaceOpen] = useState<boolean>(false);
  const [remoteWorkspaceTarget, setRemoteWorkspaceTarget] = useState<OpenRemoteWorkspaceDetail | null>(null);
  const [campaignsReadyCount, setCampaignsReadyCount] = useState<number>(0);
  useEffect(() => {
    if (routinesOpen || campaignsOpen || settingsOpen) {
      closeWorkspaceStage();
      setRemoteWorkspaceTarget(null);
    }
  }, [routinesOpen, campaignsOpen, settingsOpen, closeWorkspaceStage]);
  useEffect(() => {
    if (settingsOpen) {
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    }
  }, [settingsOpen]);
  useEffect(() => {
    const handleOpenMarketplace = () => {
      setMarketplaceOpen(true);
      setRemoteWorkspaceTarget(null);
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setCampaignsOpen(false);
    };
    const handleCloseMarketplace = () => {
      setMarketplaceOpen(false);
    };
    const handleOpenWorkspaceStage = () => {
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    };
    const handleOpenRemoteWorkspace = (event: Event) => {
      const detail = (event as CustomEvent<OpenRemoteWorkspaceDetail | undefined>).detail;
      if (!detail?.nodeId) return;
      setRemoteWorkspaceTarget(detail);
      setWorkMode('chat');
      setThreadSurface('thread');
      if (detail.tab === 'changes') {
        setRightDockVisible(true);
        openDiffsInRightDock({ workspaceId: detail.workspaceId ?? null });
      } else if (detail.tab === 'terminal') {
        setRightDockVisible(true);
        dispatchPanelCommand({ type: 'panel.open', panelId: 'terminal', region: 'right-dock', source: 'remote-nav' });
      }
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      closeWorkspaceStage();
    };
    const handleCloseRemoteWorkspace = () => {
      setRemoteWorkspaceTarget(null);
    };
    const handleOpenCampaigns = (e: Event) => {
      const detail = (e as CustomEvent<{ campaignId?: string }>).detail;
      if (detail?.campaignId) {
        setSelectedCampaignId(detail.campaignId);
      }
      setCampaignsOpen(true);
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    };
    window.addEventListener(OPEN_MARKETPLACE_EVENT, handleOpenMarketplace);
    window.addEventListener(CLOSE_MARKETPLACE_EVENT, handleCloseMarketplace);
    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, handleOpenWorkspaceStage);
    window.addEventListener(OPEN_REMOTE_WORKSPACE_EVENT, handleOpenRemoteWorkspace);
    window.addEventListener(CLOSE_REMOTE_WORKSPACE_EVENT, handleCloseRemoteWorkspace);
    window.addEventListener('kite:open-campaigns', handleOpenCampaigns);
    return () => {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, handleOpenMarketplace);
      window.removeEventListener(CLOSE_MARKETPLACE_EVENT, handleCloseMarketplace);
      window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, handleOpenWorkspaceStage);
      window.removeEventListener(OPEN_REMOTE_WORKSPACE_EVENT, handleOpenRemoteWorkspace);
      window.removeEventListener(CLOSE_REMOTE_WORKSPACE_EVENT, handleCloseRemoteWorkspace);
      window.removeEventListener('kite:open-campaigns', handleOpenCampaigns);
    };
  }, [closeWorkspaceStage]);
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let cancelled = false;
    const refreshDigest = () => {
      void getCampaignReviewDigest()
        .then((res) => {
          if (!cancelled && typeof res?.readyForReviewCount === 'number') {
            setCampaignsReadyCount(
              res.readyForReviewCount + (res.awaitingApprovalCount ?? 0),
            );
          }
        })
        .catch((err) => {
          console.warn('[App] Failed to load campaign digest:', err);
        });
    };
    refreshDigest();
    window.addEventListener('kite:agent-campaigns-changed', refreshDigest);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:agent-campaigns-changed', refreshDigest);
    };
  }, []);
  const [openThreadIds, setOpenThreadIds] = useState<string[]>([]);
  const [visibleThreadPaneCount, setVisibleThreadPaneCount] = useState<number>(
    () => readCachedSavedGrid()?.threadIds?.length ?? 0
  );
  const [activeTerminalSessionId, setActiveTerminalSessionId] = useState<string | null>(null);

  useEffect(() => {
    const onGridChanged = (event: Event) => {
      const detail = (event as CustomEvent<ThreadGridChangedDetail>).detail;
      if (detail && Array.isArray(detail.openThreadIds)) {
        setOpenThreadIds(detail.openThreadIds);
        setVisibleThreadPaneCount(detail.visiblePaneCount ?? detail.openThreadIds.length);
      }
    };
    const onActiveTerminal = (event: Event) => {
      const sid = (event as CustomEvent<{ sessionId?: string | null }>).detail?.sessionId ?? null;
      setActiveTerminalSessionId(sid);
    };
    window.addEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    window.addEventListener('kite:active-terminal-changed', onActiveTerminal);
    return () => {
      window.removeEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
      window.removeEventListener('kite:active-terminal-changed', onActiveTerminal);
    };
  }, []);

  const visibleTerminalSessionIdsKey = (() => {
    const ids = new Set<string>();
    if (workMode === 'code' && activeTerminalSessionId) {
      ids.add(activeTerminalSessionId);
    }
    if (!settingsOpen && !routinesOpen && !marketplaceOpen && !remoteWorkspaceTarget) {
      for (const sid of collectVisibleDockTerminalSessionIds(getDockScopeState(dockScopeKey))) {
        ids.add(sid);
      }
    }
    return Array.from(ids).sort().join('\0');
  })();

  const visibleTerminalSessionIds = useMemo(
    () => (visibleTerminalSessionIdsKey ? visibleTerminalSessionIdsKey.split('\0') : []),
    [visibleTerminalSessionIdsKey]
  );

  const { snapshot: notifSnapshot, unreadCount } = useNotifications({
    activeContext: {
      workMode,
      threadSurface,
      selectedAgentId,
      selectedAgentThreadId,
      selectedThreadId,
      openThreadIds,
      selectedWorkspaceId,
      activeTerminalSessionId: workMode === 'code' ? activeTerminalSessionId : null,
      visibleTerminalSessionIds,
      settingsOpen,
      routinesOpen,
    },
    lookups: {
      agents,
      threads,
    },
  });

  useEffect(() => {
    return startTerminalNotificationBridge();
  }, []);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState<boolean>(false);
  const [notificationsAnchor, setNotificationsAnchor] = useState<DOMRect | null>(null);
  const [workspaceSessions, setWorkspaceSessions] = useState<Record<string, WorkspaceSessionTab[]>>({});
  const [requestedCodeTabId, setRequestedCodeTabId] = useState<string | null>(null);

  const handleCodeSessions = useCallback((workspaceId: string, sessions: WorkspaceSessionTab[]) => {
    setWorkspaceSessions((prev) => {
      const current = prev[workspaceId] ?? [];
      const same =
        current.length === sessions.length &&
        current.every((item, index) => {
          const next = sessions[index];
          if (!next) return false;
          if (
            item.id !== next.id ||
            item.title !== next.title ||
            item.status !== next.status ||
            item.isActive !== next.isActive ||
            item.paneCount !== next.paneCount
          ) {
            return false;
          }
          const itemPanes = item.panes ?? [];
          const nextPanes = next.panes ?? [];
          if (itemPanes.length !== nextPanes.length) return false;
          return itemPanes.every(
            (p, pIdx) =>
              p.id === nextPanes[pIdx]?.id &&
              p.label === nextPanes[pIdx]?.label &&
              p.engine === nextPanes[pIdx]?.engine &&
              p.status === nextPanes[pIdx]?.status &&
              p.isFocused === nextPanes[pIdx]?.isFocused
          );
        });
      if (same) return prev;
      return { ...prev, [workspaceId]: sessions };
    });
  }, []);

  const [isUsageModalOpen, setIsUsageModalOpen] = useState<boolean>(false);
  const [isArchivedChatsOpen, setIsArchivedChatsOpen] = useState<boolean>(false);
  const [archivedChatsIncludeAll, setArchivedChatsIncludeAll] = useState<boolean>(false);
  const [isSshModalOpen, setIsSshModalOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const appPlatform = getPlatform();
  const [companionBarOpen, setCompanionBarOpen] = useState<boolean>(false);
  const [companionContextSnapshot, setCompanionContextSnapshot] =
    useState<VisualContextSnapshot | null>(null);
  const companionBarOpenRef = useRef<boolean>(false);
  companionBarOpenRef.current = companionBarOpen;
  const [zedCallState] = useState<ZedCallState>({
    isActive: false,
    status: 'connected',
    orbState: 'connected',
    toolCalls: [],
    pendingConfirmation: null,
  });

  useEffect(() => {
    const openWithContext = () => {
      setCompanionBarOpen(true);
      void Promise.all([import('./lib/operator/voice/companionTransfer'), import('./lib/operator/voice/voiceSessionStore'), import('./lib/operator/voice/sessionPrewarm')])
        .then(([ct, vs, sp]) => {
          sp.ensureVoiceSessionPrewarmHook();
          const snap = ct.captureVisualContextSnapshot({ activeSurface: 'companion' });
          setCompanionContextSnapshot(snap);
          void ct.attachContextSnapshotToVoiceTurn(snap).catch(() => undefined);
          const phase = vs.voiceSessionStore.getSnapshot().phase;
          if (phase === 'active' || phase === 'starting') ct.transferVoiceCallSurface('companion');
        }).catch(() => undefined);
    };
    const toggleCompanionFromHotkey = (allowClose: boolean) => {
      const next = allowClose ? !companionBarOpenRef.current : true;
      companionBarOpenRef.current = next;
      if (next) openWithContext();
      else { setCompanionBarOpen(false); setCompanionContextSnapshot(null); }
    };
    const handleWindowCompanionEvent = (event: Event) => {
      toggleCompanionFromHotkey(Boolean((event as CustomEvent<{ wasFocused?: boolean }> | undefined)?.detail?.wasFocused));
    };
    const handleCompanionHotkey = (event: KeyboardEvent) => {
      if (!event.altKey && !event.ctrlKey && !event.metaKey) return;
      void import('./lib/operator/voice/companionTransfer').then((ct) => {
        if (ct.matchesCompanionHotkey(event, ct.loadCompanionGlobalShortcut())) toggleCompanionFromHotkey(true);
      }).catch(() => undefined);
    };
    window.addEventListener('keydown', handleCompanionHotkey);
    window.addEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleWindowCompanionEvent);
    let unlistenOsHotkey: (() => void) | undefined;
    let cancelled = false;
    let deferTimer: number | undefined;
    if (isTauriEnvironment()) {
      deferTimer = window.setTimeout(() => {
        if (cancelled) return;
        void import('./lib/operator/voice/companionTransfer')
          .then((ct) => ct.registerOsCompanionGlobalShortcut(ct.loadCompanionGlobalShortcut())).catch(() => undefined);
      }, 1500);
      void import('@tauri-apps/api/event')
        .then(({ listen }) => listen<{ wasFocused?: boolean }>(COMPANION_GLOBAL_HOTKEY_EVENT, (ev) => {
          if (!cancelled) toggleCompanionFromHotkey(Boolean(ev.payload?.wasFocused));
        }))
        .then((stop) => { if (cancelled) stop(); else unlistenOsHotkey = stop; })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      if (deferTimer !== undefined) window.clearTimeout(deferTimer);
      unlistenOsHotkey?.();
      window.removeEventListener('keydown', handleCompanionHotkey);
      window.removeEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleWindowCompanionEvent);
    };
  }, []);
  // Kite Operator Assistant Bar state (floating top bar)
  // By default, the assistant does NOT appear as a floating pill upon application launch.
  // The user can toggle it at any time via TitleBar or Ctrl+Shift+K / Cmd+Shift+K.
  const [operatorOpen, setOperatorOpen] = useState<boolean>(() => {
    try {
      if (isBrowserTestLane()) return true;
      localStorage.removeItem('kite.operatorOpen');
      const sessionSaved = sessionStorage.getItem('kite.operatorOpen');
      return sessionSaved === 'true';
    } catch {}
    return false; // Default closed
  });

  const wasOperatorOpenRef = useRef(operatorOpen);
  useEffect(() => {
    const wasOpen = wasOperatorOpenRef.current;
    wasOperatorOpenRef.current = operatorOpen;
    try {
      sessionStorage.setItem('kite.operatorOpen', String(operatorOpen));
    } catch {}
    if (!operatorOpen && wasOpen) {
      void import('./lib/operator/voice/voiceSessionStore')
        .then(({ voiceSessionStore }) => {
          const phase = voiceSessionStore.getSnapshot().phase;
          if (phase !== 'active' && phase !== 'starting') {
            return import('./lib/operator/voice/zedVoice').then(({ releaseOperatorCapture }) =>
              releaseOperatorCapture()
            );
          }
          return undefined;
        })
        .catch(() => undefined);
    }
  }, [operatorOpen]);

  const toggleOperator = useCallback(() => {
    setOperatorOpen((prev) => !prev);
  }, []);

  const selectedAgentIdRef = useRef<string | null>(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;

  const {
    accountName,
    accountEmail,
    accountTier,
    accountTierPaid,
    creditsLabel,
    archivedCount,
    loading,
    error,
    introDismissed,
    loadThreads,
    loadBootstrap,
  } = useAppBootstrap({
    workModeRef,
    threadSurfaceRef,
    hadSavedWorkModeRef,
    selectedAgentId,
    selectedAgentIdRef,
    isViewingAgent,
    agents,
    setWorkspaces,
    setAgents,
    setThreads,
    setSelectedThreadId,
    setSelectedWorkspaceId,
    setSelectedAgentId,
    setThreadSurface,
    setWorkMode,
    setSidebarVisible,
    setOperatorOpen,
    applyTheme,
    updateCustomizations,
  });

  const sidebarHandlers = useAppSidebarHandlers({
    setWorkspaces,
    agents,
    setAgents,
    loadBootstrap,
    loadThreads,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    selectedAgentId,
    setSelectedAgentId,
    selectedThreadId,
    setSelectedThreadId,
    workMode,
    setWorkMode,
    setSettingsOpen,
    setNewSessionRequest,
  });

  const appOverlaysOpen =
    isUsageModalOpen ||
    isArchivedChatsOpen ||
    isSshModalOpen ||
    settingsOpen ||
    isCommandPaletteOpen;
  useBrowserOverlayOcclusion(appOverlaysOpen, 'app-overlays');
  useAutoBrowserOverlayCutouts();

  useAppShortcuts({
    platform: appPlatform,
    workMode,
    setWorkMode,
    threadSurface,
    setThreadSurface,
    setSidebarVisible,
    setRightDockVisible,
    settingsOpen,
    setSettingsOpen,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isNotificationsOpen,
    setIsNotificationsOpen,
    isUsageModalOpen,
    setIsUsageModalOpen,
    isArchivedChatsOpen,
    setIsArchivedChatsOpen,
    isSshModalOpen,
    setIsSshModalOpen,
    routinesOpen,
    setRoutinesOpen,
    operatorOpen,
    setOperatorOpen,
  });

  const markThreadReadIfNeeded = useCallback((threadId: string | null | undefined) => {
    const cleanId = typeof threadId === 'string' ? threadId.trim() : '';
    if (!cleanId || isEphemeralDraftId(cleanId)) return;
    setThreads((prev) =>
      prev.some((t) => t.id === cleanId && (t.unread || t.status === 'error'))
        ? prev.map((t) =>
            t.id === cleanId
              ? {
                  ...t,
                  unread: false,
                  status: t.status === 'error' ? 'idle' : t.status,
                  isSettled: true,
                }
              : t,
          )
        : prev,
    );
    if (!isTauriEnvironment()) return;
    void markChatThreadRead(cleanId)
      .then((res) => {
        if (res?.changed) {
          window.dispatchEvent(new CustomEvent('kite:threads-changed'));
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        }
      })
      .catch((err) => {
        console.warn('[App] mark_chat_thread_read failed:', err);
      });
  }, []);

  useAppGlobalEvents({
    setWorkMode,
    setThreadSurface,
    setSettingsOpen,
    setRoutinesOpen,
    setSelectedWorkspaceId,
    setSelectedAgentId,
    setSelectedAgentThreadId,
    setSelectedThreadId,
    setAgentViewMode,
    onMarkThreadRead: markThreadReadIfNeeded,
    setRightDockVisible,
    activeDockScopeKey: dockScopeKey,
    setIsCommandPaletteOpen,
    onAddWorkspace: sidebarHandlers.handleAddWorkspace,
    loadBootstrap,
    loadThreads,
    setAgents,
    selectedAgentId,
    threads,
  });

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    return initArgosRemoteBridge();
  }, []);

  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const resolveOpenThreadsForStage = useCallback((openIds: readonly string[]) => {
    const list = threadsRef.current;
    return openIds.map((id) => {
      const found = list.find((th) => th.id === id);
      return { id, title: found?.title?.trim() || id };
    });
  }, []);

  useEffect(() => {
    const onGridChanged = (event: Event) => {
      const detail = (event as CustomEvent<ThreadGridChangedDetail | undefined>).detail;
      if (!detail || !Array.isArray(detail.openThreadIds)) return;
      publishStageSnapshot({
        openThreads: resolveOpenThreadsForStage(detail.openThreadIds),
      });
    };
    window.addEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    return () => {
      window.removeEventListener(THREAD_GRID_CHANGED_EVENT, onGridChanged);
    };
  }, [resolveOpenThreadsForStage]);

  useEffect(() => {
    const activeOverlay: LiveStageSnapshot['activeOverlay'] = settingsOpen
      ? 'settings'
      : routinesOpen
        ? 'routines'
        : campaignsOpen
          ? 'campaigns'
          : marketplaceOpen
            ? 'marketplace'
            : 'none';
    const selectedThreadTitle = selectedThreadId
      ? threads.find((th) => th.id === selectedThreadId)?.title ?? null
      : null;
    const selectedAgentName = selectedAgentId
      ? agents.find((ag) => ag.id === selectedAgentId)?.name ?? null
      : null;
    const liveOpenIds = getLiveStageSnapshot().openThreadIds;
      const snapDock = getDockScopeState(dockScopeKey);
      publishStageSnapshot({
      workMode,
      threadSurface,
      activeOverlay,
      selectedThreadId,
      selectedThreadTitle,
      selectedAgentId,
      selectedAgentName,
      sidebarVisible,
      openThreads: resolveOpenThreadsForStage(liveOpenIds),
      rightDockVisible,
      rightDockScopeKey: dockScopeKey,
      rightDockTabs: snapDock.tabs.map((tab) => tab.kind || tab.id),
      rightDockActiveTab: snapDock.activeTabId ?? null,
    });
  }, [
    workMode,
    threadSurface,
    settingsOpen,
    routinesOpen,
    campaignsOpen,
    marketplaceOpen,
    selectedThreadId,
    threads,
    selectedAgentId,
    agents,
    sidebarVisible,
    resolveOpenThreadsForStage,
    rightDockVisible,
    dockScopeKey,
  ]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as unknown as { __kiteAppUiBusMounted?: boolean }).__kiteAppUiBusMounted = true;
    }

    const handleNavigateViewRequest = (e: Event) => {
      const custom = e as CustomEvent<UiBusRequestPayload>;
      if (!custom.detail) return;

      if (custom.detail.kind === 'control-dock') {
        const payload = (custom.detail.payload || {}) as Partial<ControlDockPayload>;
        const operation = payload.operation;
        const panel = typeof payload.panel === 'string' ? payload.panel.trim() : '';
        const region =
          payload.region === 'left-sidebar' || panel === 'sidebar' || panel === 'left-sidebar'
            ? 'left-sidebar'
            : payload.region || 'right-dock';
        if (!operation) {
          sendUiAck({ reqId: custom.detail.reqId, ok: false, reason: 'missing_operation' });
          return;
        }
        if (region === 'left-sidebar') {
          const nextVisible =
            typeof payload.visible === 'boolean'
              ? payload.visible
              : operation === 'open' || operation === 'focus'
                ? true
                : operation === 'close'
                  ? false
                  : !sidebarVisibleRef.current;
          setSidebarVisible(nextVisible);
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: true,
            data: { operation, region: 'left-sidebar', visible: nextVisible },
          });
          return;
        }
        if (operation === 'toggle_dock') {
          let nextVisible: boolean;
          if (region === 'bottom-drawer') {
            const currentOpen = getDockScopeState(dockScopeKeyRef.current).bottomDrawerVisibility === 'open';
            nextVisible =
              typeof payload.visible === 'boolean' ? payload.visible : !currentOpen;
            setBottomDrawerVisibility(
              dockScopeKeyRef.current,
              nextVisible ? 'open' : 'closed'
            );
          } else {
            nextVisible =
              typeof payload.visible === 'boolean'
                ? payload.visible
                : !rightDockVisibleRef.current;
            setRightDockVisible(nextVisible);
          }
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: true,
            data: { operation, region, visible: nextVisible },
          });
          return;
        }
        if (!panel) {
          sendUiAck({ reqId: custom.detail.reqId, ok: false, reason: 'missing_panel' });
          return;
        }
        if (panel === 'browser' && operation === 'open') {
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setCampaignsOpen(false);
          setMarketplaceOpen(false);
          setRightDockVisible(true);
          openBrowserInRightDock({
            ...(typeof payload.url === 'string' && payload.url.trim() ? { url: payload.url.trim() } : {}),
            workspaceId: selectedWorkspaceIdRef.current ?? null,
            threadId: typeof payload.threadId === 'string' && payload.threadId.trim() ? payload.threadId.trim() : selectedThreadIdRef.current,
            placement: 'right-dock',
            focusOnNavigation: false,
          });
          sendUiAck({ reqId: custom.detail.reqId, ok: true, data: { panel: 'browser', operation, surfaceId: getLiveStageSnapshot().browserSurfaceId ?? undefined } });
          return;
        }
        if (
          panel === 'agents' &&
          (operation === 'open' || operation === 'focus') &&
          (payload.childThreadId || payload.subagentId)
        ) {
          const targetChildId =
            (typeof payload.childThreadId === 'string' && payload.childThreadId.trim()) ||
            (typeof payload.subagentId === 'string' && payload.subagentId.trim()) ||
            '';
          const targetThreadId =
            (typeof payload.threadId === 'string' && payload.threadId.trim()) || targetChildId;
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setCampaignsOpen(false);
          setMarketplaceOpen(false);
          setRightDockVisible(true);
          dispatchPanelCommand({
            type: 'panel.open',
            panelId: 'agents',
            region: 'right-dock',
            source: 'argos-director',
            payload: custom.detail.payload,
          });
          openSubagentInRightDock({
            threadId: targetThreadId,
            subagentId:
              (typeof payload.subagentId === 'string' && payload.subagentId.trim()) ||
              targetChildId,
            childThreadId: targetChildId || undefined,
            mode: 'subagent',
            workspaceId: selectedWorkspaceIdRef.current ?? null,
          });
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: true,
            data: {
              panel: 'agents',
              operation,
              threadId: targetThreadId,
              subagentId: payload.subagentId ?? targetChildId,
              childThreadId: targetChildId,
            },
          });
          return;
        }
        if (panel === 'voice-transcript' && (operation === 'open' || operation === 'focus')) {
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setCampaignsOpen(false);
          setMarketplaceOpen(false);
          setRightDockVisible(true);
          window.dispatchEvent(
            new CustomEvent('kite:open-voice-transcript', {
              detail: { threadId: payload.threadId ?? selectedThreadIdRef.current ?? null },
            })
          );
        }
        const cmdType =
          operation === 'close'
            ? 'panel.close'
            : operation === 'focus'
              ? 'panel.focus'
              : 'panel.open';
        const panelRes = dispatchPanelCommand({
          type: cmdType,
          panelId: panel,
          region,
          source: 'argos-director',
          payload: custom.detail.payload,
        });
        if (!panelRes.ok && operation === 'close' && panelRes.reason === 'panel-pinned') {
          if (region === 'bottom-drawer') {
            setBottomDrawerVisibility(dockScopeKeyRef.current, 'closed');
          } else {
            setRightDockVisible(false);
          }
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: true,
            data: {
              panel,
              operation: 'toggle_dock',
              region,
              visible: false,
              collapsedPinnedPanel: true,
            },
          });
          return;
        }
        if (panelRes.ok && operation !== 'close' && region === 'right-dock') {
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setCampaignsOpen(false);
          setMarketplaceOpen(false);
          setRightDockVisible(true);
        }
        sendUiAck({
          reqId: custom.detail.reqId,
          ok: panelRes.ok,
          ...(panelRes.ok ? { data: { panel, operation } } : { reason: panelRes.reason }),
        });
        return;
      }

      if (custom.detail.kind === 'control-thread-layout') {
        const payload = (custom.detail.payload || {}) as Partial<ControlThreadLayoutPayload>;
        const op = payload.operation;
        if (!op) {
          sendUiAck({ reqId: custom.detail.reqId, ok: false, reason: 'missing_operation' });
          return;
        }
        setThreadSurface('thread');
        setWorkMode('chat');
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        if (op === 'open') {
          if (payload.threadId) {
            setSelectedThreadId(payload.threadId);
          }
        } else if (op === 'split_open' && payload.threadId) {
          requestThreadSplit({
            action: 'open-in-split',
            threadId: payload.threadId,
            axis: payload.axis === 'horizontal' ? 'horizontal' : 'vertical',
          });
        } else if (op === 'split_picker') {
          requestThreadSplit({
            action: 'split-picker',
            axis: payload.axis === 'horizontal' ? 'horizontal' : 'vertical',
          });
        } else if (op === 'equalize') {
          requestThreadSplit({ action: 'equalize' });
        } else if (op === 'close_split') {
          requestThreadSplit({ action: 'close-focused' });
        } else if (op === 'remove_from_split' && payload.threadId) {
          requestThreadSplit({ action: 'remove-thread', threadId: payload.threadId });
        } else if (op === 'keep_only' && Array.isArray(payload.threadIds) && payload.threadIds.length > 0) {
          requestThreadSplit({ action: 'keep-only', threadIds: payload.threadIds });
        }
        sendUiAck({ reqId: custom.detail.reqId, ok: true, data: payload });
        return;
      }

      if (custom.detail.kind !== 'navigate-view') return;
      const payload = (custom.detail.payload || {}) as Partial<NavigateViewPayload>;
      const view = payload.view;
      if (!view) {
        sendUiAck({ reqId: custom.detail.reqId, ok: false, reason: 'missing_view' });
        return;
      }
      if (view === 'threads') {
        setThreadSurface('thread');
        setWorkMode('chat');
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        if (payload.threadId) setSelectedThreadId(payload.threadId);
      } else if (view === 'code') {
        setWorkMode('code');
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        if (payload.filePath) {
          setRightDockVisible(true);
          const cmd = panelCommandFromUiRequest(custom.detail.kind, custom.detail.payload);
          if (cmd) {
            dispatchPanelCommand(cmd);
          } else {
            window.dispatchEvent(
              new CustomEvent('kite:open-right-dock-file', { detail: { filePath: payload.filePath } })
            );
          }
        }
      } else if (view === 'agents') {
        setWorkMode('agent');
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        const rawAgentId = typeof payload.agentId === 'string' ? payload.agentId.trim() : '';
        const rawAgentQuery = typeof payload.agentQuery === 'string' ? payload.agentQuery.trim() : '';
        if (rawAgentId || rawAgentQuery) {
          const list = agentsRef.current || [];
          const q = (rawAgentId || rawAgentQuery).toLowerCase();
          const matched =
            list.find((a) => a.id.toLowerCase() === q || a.name.toLowerCase() === q) ||
            list.find((a) => a.name.toLowerCase().includes(q) || q.includes(a.name.toLowerCase()));
          if (!matched) {
            sendUiAck({ reqId: custom.detail.reqId, ok: false, reason: 'agent_not_found' });
            return;
          }
          setSelectedAgentId(matched.id);
          setAgentViewMode('chats');
        }
      } else if (view === 'diffs') {
        setRightDockVisible(true);
        const cmd = panelCommandFromUiRequest(custom.detail.kind, custom.detail.payload);
        if (cmd) {
          dispatchPanelCommand(cmd);
        } else {
          window.dispatchEvent(new CustomEvent('kite:open-right-dock-diffs'));
        }
      } else if (view === 'tasks') {
        setRightDockVisible(true);
        const cmd = panelCommandFromUiRequest(custom.detail.kind, custom.detail.payload);
        if (cmd) {
          dispatchPanelCommand(cmd);
        } else {
          window.dispatchEvent(
            new CustomEvent('kite:open-right-dock-tasks', {
              detail: payload.taskId ? { taskId: payload.taskId } : undefined,
            })
          );
        }
      } else if (view === 'routines') {
        setRoutinesOpen(true);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(false);
      } else if (view === 'campaigns') {
        setCampaignsOpen(true);
        setRoutinesOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(false);
      } else if (view === 'settings') {
        setSettingsOpen(true);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
      } else if (view === 'marketplace') {
        setMarketplaceOpen(true);
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setRemoteWorkspaceTarget(null);
      }
      sendUiAck({ reqId: custom.detail.reqId, ok: true, data: { view } });
    };
    window.addEventListener('kite:op-request', handleNavigateViewRequest);
    const unsubscribePanelCommands = subscribePanelCommands((cmd) => {
      if (cmd.region === 'bottom-drawer' && !hasEverMountedBottomDrawerRef.current) {
        setHasEverMountedBottomDrawer(true);
        void import('./components/dock/BottomDrawerHost').then((m) => {
          m.applyBottomDrawerPanelCommand(
            cmd,
            dockScopeKeyRef.current,
            selectedWorkspaceId,
            setSelectedWorkspaceId
          );
        });
      }
      if (cmd.type === 'dock.toggle') {
        if (cmd.region === 'bottom-drawer') return;
        setRightDockVisible((prev) =>
          typeof cmd.visible === 'boolean' ? cmd.visible : !prev
        );
        return;
      }
      if (
        (cmd.type === 'panel.open' || cmd.type === 'panel.focus') &&
        cmd.region === 'right-dock'
      ) {
        setSettingsOpen(false);
        setRoutinesOpen(false);
        setRightDockVisible(true);
        if (typeof cmd.payload?.workspaceId === 'string' && cmd.payload.workspaceId.trim()) {
          setSelectedWorkspaceId(cmd.payload.workspaceId.trim());
        }
      } else if (
        (cmd.type === 'panel.open' || cmd.type === 'panel.focus') &&
        cmd.region === 'bottom-drawer'
      ) {
        setSettingsOpen(false);
        setRoutinesOpen(false);
        if (typeof cmd.payload?.workspaceId === 'string' && cmd.payload.workspaceId.trim()) {
          setSelectedWorkspaceId(cmd.payload.workspaceId.trim());
        }
      }
    });
    return () => {
      if (typeof window !== 'undefined') {
        (window as unknown as { __kiteAppUiBusMounted?: boolean }).__kiteAppUiBusMounted = false;
      }
      window.removeEventListener('kite:op-request', handleNavigateViewRequest);
      unsubscribePanelCommands();
    };
  }, [setWorkMode, setRightDockVisible]);

  useEffect(() => {
    const handleOpenSidecarInDock = (e: Event) => {
      const custom = e as CustomEvent<OpenRightDockSidecarDetail | undefined>;
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setRightDockVisible(true);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };
    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecarInDock);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecarInDock);
  }, []);

  const handleNewChatInWorkspace = useCallback((targetWorkspaceId: string | null) => {
    setHasOpenedChat(true);
    setThreadSurface('thread');
    setWorkMode('chat');
    setSettingsOpen(false);
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    requestNewThread(targetWorkspaceId);
  }, [setThreadSurface, setWorkMode]);

  const handleShowModeHome = useCallback(() => {
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    setSettingsOpen(false);
    if (workModeRef.current === 'chat' && threadSurfaceRef.current === 'agent') {
      setAgentEditorOpen(false);
    }
  }, []);

  const handleSelectWorkspace = useCallback(
    (id: string) => {
      setSelectedWorkspaceId(id);
      setWorkMode('code');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    },
    [setSelectedWorkspaceId, setWorkMode],
  );

  const handleSelectAgent = useCallback(
    (id: string) => {
      if (id !== selectedAgentIdRef.current) {
        setSelectedAgentThreadId(readLastSelectedAgentThread(id));
      }
      setSelectedAgentId(id);
      setAgentEditorOpen(false);
      setAgentViewMode('chats');
      setThreadSurface('agent');
      setWorkMode('chat');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    },
    [setSelectedAgentId, setThreadSurface, setWorkMode],
  );

  const handleSelectAgentThread = useCallback(
    (agentId: string, threadId: string) => {
      writeLastSelectedAgentThread(agentId, threadId);
      setSelectedAgentThreadId(threadId);
      setSelectedAgentId(agentId);
      setAgentEditorOpen(false);
      setAgentViewMode('chats');
      setThreadSurface('agent');
      setWorkMode('chat');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      markThreadReadIfNeeded(threadId);
    },
    [setSelectedAgentId, setThreadSurface, setWorkMode, markThreadReadIfNeeded],
  );

  const handleSelectThread = useCallback(
    (id: string) => {
      setSelectedThreadId(id);
      setThreadSurface('thread');
      setWorkMode('chat');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      markThreadReadIfNeeded(id);
    },
    [setSelectedThreadId, setThreadSurface, setWorkMode, markThreadReadIfNeeded],
  );
  const handleStageSelectWorkspace = useCallback((id: string) => { closeWorkspaceStage(); handleSelectWorkspace(id); }, [closeWorkspaceStage, handleSelectWorkspace]);
  const handleStageSelectAgent = useCallback((id: string) => { closeWorkspaceStage(); handleSelectAgent(id); }, [closeWorkspaceStage, handleSelectAgent]);
  const handleStageSelectAgentThread = useCallback((agentId: string, threadId: string) => { closeWorkspaceStage(); handleSelectAgentThread(agentId, threadId); }, [closeWorkspaceStage, handleSelectAgentThread]);
  const handleStageSelectThread = useCallback((id: string) => { closeWorkspaceStage(); handleSelectThread(id); }, [closeWorkspaceStage, handleSelectThread]);
  const handleToggleRightDock = useCallback(() => setRightDockVisible((prev) => !prev), [setRightDockVisible]);

  const handleNewAgent = useCallback(() => {
    setThreadSurface('agent');
    setWorkMode('chat');
    setAgentEditorOpen(true);
    setSettingsOpen(false);
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
  }, [setThreadSurface, setWorkMode]);

  const handleAddWorkspaceClick = useCallback(() => {
    void sidebarHandlers.handleAddWorkspace();
  }, [sidebarHandlers.handleAddWorkspace]);

  const handleNewGlobalChat = useCallback(() => {
    void handleNewChatInWorkspace(null);
  }, [handleNewChatInWorkspace]);

  const handleNewAgentChat = useCallback(
    (agentId: string) => {
      if (agentId !== selectedAgentIdRef.current) {
        setSelectedAgentThreadId(null);
      }
      setSelectedAgentId(agentId);
      setThreadSurface('agent');
      setWorkMode('chat');
      setAgentEditorOpen(false);
      setAgentViewMode('chats');
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      window.dispatchEvent(new CustomEvent('studio-new-agent-chat', { detail: { agentId } }));
    },
    [setSelectedAgentId, setThreadSurface, setWorkMode],
  );

  const handleOpenAgentSettings = useCallback(
    (id: string) => {
      setSelectedAgentId(id);
      setThreadSurface('agent');
      setWorkMode('chat');
      setAgentEditorOpen(false);
      setAgentViewMode('settings');
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    },
    [setSelectedAgentId, setThreadSurface, setWorkMode],
  );

  const handleToggleRoutines = useCallback(() => {
    setRoutinesOpen((prev) => {
      const next = !prev;
      if (next) {
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
      }
      return next;
    });
    setSettingsOpen(false);
  }, []);

  const handleToggleCampaigns = useCallback(() => {
    setCampaignsOpen((prev) => {
      const next = !prev;
      if (next) {
        setRoutinesOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
      }
      return next;
    });
    setSettingsOpen(false);
  }, []);

  const handleOpenMarketplace = useCallback(() => {
    openMarketplace();
  }, []);

  const handleNewWorkspaceSession = useCallback(
    (id: string) => {
      setSelectedWorkspaceId(id);
      setWorkMode('code');
      setSettingsOpen(false);
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      setNewSessionRequest((n) => n + 1);
    },
    [setSelectedWorkspaceId, setWorkMode],
  );

  const handleSelectWorkspaceTab = useCallback(
    (workspaceId: string, tabId: string) => {
      setSelectedWorkspaceId(workspaceId);
      setRequestedCodeTabId(tabId);
      setWorkMode('code');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
    },
    [setSelectedWorkspaceId, setWorkMode],
  );

  const handleOpenSettings = useCallback(() => {
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    setSettingsOpen(true);
  }, []);

  const handleSelectRemoteWorkspaceNode = useCallback((nodeId: string) => {
    setRemoteWorkspaceTarget((prev) => ({ nodeId, tab: prev?.tab }));
  }, []);

  const handleCloseRemoteWorkspace = useCallback(() => {
    setRemoteWorkspaceTarget(null);
  }, []);

  const { nodes: remoteNodes } = useRemoteNodes();
  const activeDockHostTarget = useMemo(() => resolveDockHostTarget(remoteWorkspaceTarget, remoteNodes), [remoteWorkspaceTarget, remoteNodes]);
  const selectedRemoteThreadKey = remoteWorkspaceTarget?.nodeId && remoteWorkspaceTarget.threadId
    ? buildRemoteThreadKey(remoteWorkspaceTarget.nodeId, remoteWorkspaceTarget.threadId) : null;

  const handleSelectRemoteThread = useCallback(
    (detail: { nodeId: string; workspaceId?: string; threadId: string }) => {
      closeWorkspaceStage();
      openRemoteThread(detail);
    },
    [closeWorkspaceStage]
  );
  const handleOpenArchivedChats = useCallback(() => { setArchivedChatsIncludeAll(false); setIsArchivedChatsOpen(true); }, []);
  const handleOpenAllArchivedChats = useCallback(() => { setArchivedChatsIncludeAll(true); setIsArchivedChatsOpen(true); }, []);
  useEffect(() => { syncAutoArchiveActiveThreads([selectedThreadId, selectedAgentThreadId]); }, [selectedThreadId, selectedAgentThreadId]);
  const handleConnectSsh = useCallback(() => setIsSshModalOpen(true), []);
  const handleOpenRemoteNodes = useCallback(() => openSettingsTab('remote'), []);
  const handleCloseRightDock = useCallback(() => setRightDockVisible(false), []);
  const handleStartAgentFromDock = useCallback(() => {
    setRightDockVisible(false);
    if (selectedWorkspaceId) {
      setWorkMode('code');
      setNewSessionRequest((n) => n + 1);
    }
  }, [selectedWorkspaceId, setWorkMode]);

  const activeWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );
  const activeGitSummary = useWorkspaceGitSummary(activeWorkspace?.id ?? null);
  const workspaceIds = React.useMemo(() => workspaces.map((w) => w.id), [workspaces]);
  const workspaceGitSummaries = useWorkspaceGitSummaries(workspaceIds);

  const [railActivitySummary, setRailActivitySummary] = useState<{
    runningCount: number;
    needsYouCount: number;
  }>({ runningCount: 0, needsYouCount: 0 });
  const [groupRooms, setGroupRooms] = useState<AgentGroupRoom[]>([]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let active = true;
    const loadRooms = () => {
      void listAgentGroups()
        .then((rooms) => {
          if (active && Array.isArray(rooms)) {
            setGroupRooms(rooms);
          }
        })
        .catch((err) => {
          console.warn('[App] Failed to load agent group rooms:', err);
        });
    };
    loadRooms();
    window.addEventListener('kite:agent-groups-changed', loadRooms);
    return () => {
      active = false;
      window.removeEventListener('kite:agent-groups-changed', loadRooms);
    };
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of recentlyUpdatedTitleTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      recentlyUpdatedTitleTimersRef.current.clear();
    };
  }, []);

  const [recentlyUpdatedTitleIds, setRecentlyUpdatedTitleIds] = useState<Set<string>>(() => new Set());
  const recentlyUpdatedTitleTimersRef = useRef<Map<string, number>>(new Map());

  const markTitleRecentlyUpdated = useCallback((threadId: string) => {
    const prevTimer = recentlyUpdatedTitleTimersRef.current.get(threadId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    setRecentlyUpdatedTitleIds((prev) => {
      if (prev.has(threadId)) return prev;
      const next = new Set(prev);
      next.add(threadId);
      return next;
    });
    const timer = window.setTimeout(() => {
      recentlyUpdatedTitleTimersRef.current.delete(threadId);
      setRecentlyUpdatedTitleIds((prev) => {
        if (!prev.has(threadId)) return prev;
        const next = new Set(prev);
        next.delete(threadId);
        return next;
      });
    }, 1200);
    recentlyUpdatedTitleTimersRef.current.set(threadId, timer);
  }, []);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<ChatThreadTitleUpdatedPayload>('chat-thread-title-updated', (event) => {
          if (cancelled) return;
          const payload = event.payload;
          if (!payload?.threadId || typeof payload.title !== 'string') return;
          const nextOrigin =
            typeof payload.titleOrigin === 'string' ? payload.titleOrigin : undefined;
          let matchedThread = false;
          setThreads((prev) => {
            let changed = false;
            const next = prev.map((t) => {
              if (t.id !== payload.threadId) return t;
              matchedThread = true;
              const nextUpdated =
                typeof payload.updatedAtUnixMs === 'number'
                  ? payload.updatedAtUnixMs
                  : t.updatedAtUnixMs;
              const resolvedOrigin = nextOrigin ?? t.titleOrigin;
              if (
                t.title === payload.title &&
                t.titleOrigin === resolvedOrigin &&
                t.updatedAtUnixMs === nextUpdated
              ) {
                return t;
              }
              changed = true;
              return {
                ...t,
                title: payload.title,
                ...(nextOrigin !== undefined ? { titleOrigin: nextOrigin } : {}),
                ...(typeof payload.updatedAtUnixMs === 'number'
                  ? { updatedAtUnixMs: payload.updatedAtUnixMs }
                  : {}),
              };
            });
            return changed ? next : prev;
          });
          if (matchedThread) {
            markTitleRecentlyUpdated(payload.threadId);
          }
        })
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[App] Failed to subscribe to chat-thread-title-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [markTitleRecentlyUpdated]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ threadId?: string; availableCommands?: ProviderSlashCommand[] }>(
          'chat-thread-commands-updated',
          (event) => {
            if (cancelled) return;
            const payload = event.payload;
            if (!payload?.threadId || !Array.isArray(payload.availableCommands)) return;
            const nextCommands = payload.availableCommands;
            setThreads((prev) => {
              let changed = false;
              const next = prev.map((t) => {
                if (t.id !== payload.threadId) return t;
                changed = true;
                return {
                  ...t,
                  availableCommands: nextCommands,
                };
              });
              return changed ? next : prev;
            });
          }
        )
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[App] Failed to subscribe to chat-thread-commands-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onOpenSsh = () => setIsSshModalOpen(true);
    window.addEventListener('kite:open-ssh-modal', onOpenSsh);
    return () => window.removeEventListener('kite:open-ssh-modal', onOpenSsh);
  }, []);

  const statusRunningCount = railActivitySummary.runningCount;
  const statusNeedsYouCount = railActivitySummary.needsYouCount;

  const handleOpenCommandPalette = useCallback(() => setIsCommandPaletteOpen(true), []);
  const handleOpenAgentsHub = useCallback(
    (tab: AgentsHubTab = 'agents') => {
      setAgentHubTab(tab);
      setThreadSurface('agent');
      setWorkMode('chat');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      setSettingsOpen(false);
      setAgentEditorOpen(false);
      setAgentViewMode('hub');
    },
    [setThreadSurface, setWorkMode],
  );
  const handleOpenTemplates = useCallback(() => {
    handleOpenAgentsHub('templates');
  }, [handleOpenAgentsHub]);
  const handleOpenRooms = useCallback(() => {
    setThreadSurface('agent');
    setWorkMode('chat');
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    setSettingsOpen(false);
    setAgentEditorOpen(false);
    setAgentViewMode('groups');
  }, [setThreadSurface, setWorkMode]);
  const handleOpenNeedsYou = useCallback(() => {
    setThreadSurface('agent');
    setWorkMode('chat');
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    setSettingsOpen(false);
    setAgentEditorOpen(false);
    setAgentViewMode('chats');
    window.dispatchEvent(new CustomEvent('kite:open-agent-inspector', { detail: { tab: 'items' } }));
  }, [setThreadSurface, setWorkMode]);
  const handleSelectGroupRoom = useCallback(
    (groupId: string) => {
      setSelectedGroupId(groupId);
      setThreadSurface('agent');
      setWorkMode('chat');
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      setSettingsOpen(false);
      setAgentEditorOpen(false);
      setAgentViewMode('groups');
      window.dispatchEvent(
        new CustomEvent('studio-open-agent-mode', { detail: { viewMode: 'groups', groupId } })
      );
    },
    [setThreadSurface, setWorkMode]
  );
  const handleNewGroupRoom = useCallback(() => {
    setSelectedGroupId(null);
    setThreadSurface('agent');
    setWorkMode('chat');
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    setSettingsOpen(false);
    setAgentEditorOpen(false);
    setAgentViewMode('groups');
    window.dispatchEvent(
      new CustomEvent('studio-open-agent-mode', { detail: { viewMode: 'groups', createGroup: true } })
    );
  }, [setThreadSurface, setWorkMode]);
  const activeThreadWorkspaceId = React.useMemo(() => {
    if (workMode !== 'chat' || isViewingAgent || !selectedThreadId) return null;
    const match = threads.find((t) => t.id === selectedThreadId);
    const wsId = match?.workspaceId;
    return typeof wsId === 'string' && wsId.trim().length > 0 ? wsId : null;
  }, [workMode, isViewingAgent, selectedThreadId, threads]);
  const effectiveDockWorkspaceId = activeThreadWorkspaceId ?? selectedWorkspaceId;

  const handleOpenDiffs = useCallback(() => {
    openDiffsInRightDock({ workspaceId: effectiveDockWorkspaceId });
    setRightDockVisible(true);
  }, [effectiveDockWorkspaceId, setRightDockVisible]);
  const handleOpenFiles = useCallback(() => {
    setRightDockVisible(true);
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-file', { detail: { workspaceId: effectiveDockWorkspaceId } })
    );
  }, [effectiveDockWorkspaceId, setRightDockVisible]);
  const handleOpenModFile = useCallback(
    (relativePath: string, line?: number, region?: 'right-dock' | 'bottom-drawer') => {
      const targetWs = effectiveDockWorkspaceId ?? selectedWorkspaceId;
      if (region === 'bottom-drawer') {
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'files',
          region: 'bottom-drawer',
          source: 'mod-intent',
          payload: { filePath: relativePath, line, workspaceId: targetWs },
        });
        return;
      }
      const claimed = openFileInCenterWorkbench({ path: relativePath, line: line ?? null, workspaceId: targetWs, preview: true });
      if (!claimed) setRightDockVisible(true);
    },
    [effectiveDockWorkspaceId, selectedWorkspaceId, setRightDockVisible]
  );
  const handleOpenTasks = useCallback(() => {
    setRightDockVisible(true);
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-tasks', { detail: { workspaceId: effectiveDockWorkspaceId } })
    );
  }, [effectiveDockWorkspaceId, setRightDockVisible]);
  const handleRailSummaryChange = useCallback(
    (next: { runningCount: number; needsYouCount: number }) => {
      setRailActivitySummary((prev) =>
        prev.runningCount === next.runningCount && prev.needsYouCount === next.needsYouCount
          ? prev
          : next
      );
    },
    []
  );

  const [statusBarPrefs] = useStatusBarPrefs();
  const effectiveModWorkspaceId = effectiveDockWorkspaceId ?? selectedWorkspaceId;
  const effectiveModMode: 'code' | 'chat' = workMode === 'code' ? 'code' : 'chat';
  const isStatusBarMounted = statusBarPrefs.visible;

  const handleModFocusThread = useCallback(
    (threadId: string) => {
      closeWorkspaceStage();
      handleSelectThread(threadId);
    },
    [closeWorkspaceStage, handleSelectThread]
  );

  const handleModFocusAgent = useCallback(
    (agentId: string, threadId?: string) => {
      if (threadId) {
        setRightDockVisible(true);
        openSubagentInRightDock({
          threadId,
          subagentId: agentId,
          workspaceId: effectiveDockWorkspaceId ?? selectedWorkspaceId,
        });
        return;
      }
      closeWorkspaceStage();
      handleSelectAgent(agentId);
    },
    [
      closeWorkspaceStage,
      effectiveDockWorkspaceId,
      handleSelectAgent,
      selectedWorkspaceId,
      setRightDockVisible,
    ]
  );

  const handleModOpenBrowserUrl = useCallback(
    (url: string) => {
      setRightDockVisible(true);
      openBrowserInRightDock({
        url,
        workspaceId: effectiveDockWorkspaceId ?? selectedWorkspaceId,
        threadId: activeDockThreadId,
      });
    },
    [activeDockThreadId, effectiveDockWorkspaceId, selectedWorkspaceId, setRightDockVisible]
  );

  const handleModOpenStage = useCallback(
    (stageId: 'command-center' | 'plans-board' | 'default') => {
      if (stageId === 'default') {
        closeWorkspaceStage();
        return;
      }
      setRoutinesOpen(false);
      setCampaignsOpen(false);
      setMarketplaceOpen(false);
      setRemoteWorkspaceTarget(null);
      setSettingsOpen(false);
      setActiveWorkspaceStage(stageId);
    },
    [closeWorkspaceStage, setActiveWorkspaceStage]
  );

  const handleShowModeHomeWithCloseStage = useCallback(() => {
    closeWorkspaceStage();
    handleShowModeHome();
  }, [closeWorkspaceStage, handleShowModeHome]);

  const activeAgentNav = useMemo(() => {
    if (marketplaceOpen || remoteWorkspaceTarget) return null;
    if (isViewingAgent) {
      if (routinesOpen) return 'routines';
      if (campaignsOpen) return 'campaigns';
      if (agentEditorOpen) return 'templates';
      if (agentViewMode === 'hub') return agentHubTab === 'templates' ? 'templates' : 'hub';
      if (agentViewMode === 'groups') return 'rooms';
      return null;
    }
    if (routinesOpen) return 'routines';
    if (campaignsOpen) return 'campaigns';
    return null;
  }, [marketplaceOpen, remoteWorkspaceTarget, isViewingAgent, routinesOpen, campaignsOpen, agentEditorOpen, agentViewMode, agentHubTab]);

  const statusBarAccountControls = useMemo(
    () => ({
      accountName,
      appearance,
      onToggleAppearance: handleToggleAppearance,
      onOpenSettings: handleOpenSettings,
      onOpenCommandPalette: handleOpenCommandPalette,
      runningAgentsCount: statusRunningCount,
    }),
    [accountName, appearance, handleToggleAppearance, handleOpenSettings, handleOpenCommandPalette, statusRunningCount]
  );

  const handleOpenLayoutSettings = useCallback(() => openMarketplace({ pillar: 'layouts', subTab: 'installed' }), []);
  const handleCloseCommandPalette = useCallback(() => setIsCommandPaletteOpen(false), []);
  const handleCloseUsageModal = useCallback(() => setIsUsageModalOpen(false), []);
  const handleCloseArchivedChats = useCallback(() => {
    setIsArchivedChatsOpen(false);
    setArchivedChatsIncludeAll(false);
  }, []);
  const handleCloseSshModal = useCallback(() => setIsSshModalOpen(false), []);
  const handleCloseNotifications = useCallback(() => {
    setIsNotificationsOpen(false);
    setNotificationsAnchor(null);
  }, []);
  const handleEndVoiceCall = useCallback(() => setOperatorOpen(false), []);
  const handleOpenVoiceSettings = useCallback(() => setSettingsOpen(true), []);
  const handleCompanionOpenChange = useCallback((nextOpen: boolean) => {
    companionBarOpenRef.current = nextOpen;
    setCompanionBarOpen(nextOpen);
    if (!nextOpen) setCompanionContextSnapshot(null);
  }, []);
  const handleTransferVoiceToThread = useCallback((tid: string | null) => {
    void import('./lib/operator/voice/voiceSessionStore').then(({ voiceSessionStore }) => {
      const boundAgentId = voiceSessionStore.getSnapshot().boundAgentId;
      if (tid) {
        if (boundAgentId) { setSelectedAgentId(boundAgentId); setSelectedAgentThreadId(tid); setThreadSurface('agent'); }
        else { setSelectedThreadId(tid); setThreadSurface('thread'); }
        markThreadReadIfNeeded(tid);
      } else { setThreadSurface(boundAgentId ? 'agent' : 'thread'); }
    }).catch(() => { if (tid) { setSelectedThreadId(tid); setThreadSurface('thread'); markThreadReadIfNeeded(tid); } });
    setWorkMode('chat');
    setRoutinesOpen(false);
    setCampaignsOpen(false);
    setMarketplaceOpen(false);
    setRemoteWorkspaceTarget(null);
    companionBarOpenRef.current = false;
    setCompanionBarOpen(false);
    setCompanionContextSnapshot(null);
  }, [markThreadReadIfNeeded, setThreadSurface, setWorkMode]);
  const handleEndCompanionSession = useCallback(() => {
    companionBarOpenRef.current = false;
    setCompanionBarOpen(false);
    setCompanionContextSnapshot(null);
  }, []);

  const handleModAction = useCallback(
    (action: ModWidgetAction) => {
      if (action.startsWith('panel.open:')) {
        const panelId = action.slice('panel.open:'.length);
        setRightDockVisible(true);
        dispatchPanelCommand({
          type: 'panel.open',
          panelId,
          region: 'right-dock',
          source: 'mod-widget',
        });
        return;
      }
      if (action === 'stage.open:command-center') {
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(false);
        setActiveWorkspaceStage('command-center');
        return;
      }
      if (action === 'stage.open:plans-board') {
        setRoutinesOpen(false);
        setCampaignsOpen(false);
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(false);
        setActiveWorkspaceStage('plans-board');
        return;
      }
      if (action === 'stage.open:default') {
        closeWorkspaceStage();
        return;
      }
      if (action === 'settings.open:customizations' || action === 'settings.open:layouts-mods') {
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(false);
        const redirect = resolveGalleryRedirectForSettingsTab('layouts-mods') ?? {
          pillar: 'layouts' as const,
          subTab: 'gallery' as const,
        };
        openMarketplace(redirect);
      }
    },
    [setRightDockVisible, setActiveWorkspaceStage, closeWorkspaceStage]
  );

  const isBottomOnlyDockLayout =
    layoutStructure.dockPosition === 'bottom' &&
    (layoutStructure.bottomDrawer.visibility !== 'closed' || dockShellFlags.bottomTabCount > 0);
  const handleToggleSidePanel = useCallback(
    (targetThreadId?: string | null) => {
      if (isBottomOnlyDockLayout) {
        setBottomDrawerVisibility(dockScopeKeyRef.current, (prev) =>
          prev === 'open' ? 'peek-strip' : 'open'
        );
        return;
      }
      if (targetThreadId && workModeRef.current === 'chat' && threadSurfaceRef.current === 'thread') {
        const targetAnchor = resolveViewAnchorForThread(targetThreadId);
        setDockScopeVisible(resolveDockScopeKey('chat', targetAnchor), (prev) => !prev);
        return;
      }
      setRightDockVisible((v) => !v);
    },
    [isBottomOnlyDockLayout, setRightDockVisible]
  );
  const handleToggleDockFromHeader = useCallback(() => handleToggleSidePanel(), [handleToggleSidePanel]);
  useEffect(() => {
    const onToggleDock = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string } | undefined>).detail;
      handleToggleSidePanel(detail?.threadId ?? null);
    };
    window.addEventListener('kite:toggle-right-dock', onToggleDock);
    return () => window.removeEventListener('kite:toggle-right-dock', onToggleDock);
  }, [handleToggleSidePanel]);
  const isInlineRemoteThreadActive = Boolean(remoteWorkspaceTarget?.nodeId);
  const isThreadHeaderManagingDockToggle = workMode === 'chat' && threadSurface === 'thread' && !routinesOpen && !campaignsOpen &&
    !marketplaceOpen && activeWorkspaceStage === 'default' && (isInlineRemoteThreadActive || (!remoteWorkspaceTarget && visibleThreadPaneCount > 0));
  const layoutComp = layoutStructure.shellComposition;
  const isLayoutSuppressed = routinesOpen || campaignsOpen || marketplaceOpen;
  const isLayoutComposed = !isLayoutSuppressed && effectiveLayoutManifest.id !== 'default' && Boolean(
    layoutStructure.surfaceTree || (layoutComp?.topBand && layoutComp.topBand !== 'none') ||
    (layoutComp?.bottomBand && layoutComp.bottomBand !== 'none') ||
    (layoutComp?.workspaceCompanion && layoutComp.workspaceCompanion !== 'none') || layoutComp?.frameWorkspace
  );
  const isWorkbenchOwningTopChrome =
    workMode === 'chat' && threadSurface === 'thread' && !isLayoutComposed && activeWorkspaceStage === 'default' &&
    !routinesOpen && !campaignsOpen && !marketplaceOpen && !remoteWorkspaceTarget?.nodeId;
  const isThreadHeaderOwningTopChrome = isThreadHeaderManagingDockToggle && !isLayoutComposed && !isWorkbenchOwningTopChrome;
  const effectiveSeededSidebarWidthPx = effectiveLayoutManifest.id !== 'default'
    ? (layoutStructure.resizeOverrides.sidebarWidthPx ?? layoutStructure.proportions.sidebarWidthPx) : undefined;
  const workspaceShellStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (effectiveLayoutManifest.id === 'default') return undefined;
    const vars: Record<string, string> = {};
    if (typeof effectiveSeededSidebarWidthPx === 'number') vars['--layout-sidebar-width'] = `${effectiveSeededSidebarWidthPx}px`;
    const bottomHeightPx = layoutStructure.resizeOverrides.bottomDrawerHeightPx ?? layoutStructure.bottomDrawer.heightPx ?? layoutStructure.proportions.bottomDockHeightPx;
    if (typeof bottomHeightPx === 'number') vars['--layout-bottom-height'] = `${bottomHeightPx}px`;
    return Object.keys(vars).length > 0 ? (vars as React.CSSProperties) : undefined;
  }, [effectiveLayoutManifest.id, effectiveSeededSidebarWidthPx, layoutStructure.resizeOverrides.bottomDrawerHeightPx, layoutStructure.bottomDrawer.heightPx, layoutStructure.proportions.bottomDockHeightPx]);
  const shellOccluded = isUsageModalOpen ||
    isArchivedChatsOpen ||
    isSshModalOpen ||
    settingsOpen ||
    isCommandPaletteOpen;

  const activeViewAttr = settingsOpen
    ? 'settings'
    : remoteWorkspaceTarget
      ? 'remote-workspace'
      : routinesOpen
        ? 'routines'
        : workMode === 'code'
          ? 'code'
          : isViewingAgent
            ? 'agents'
            : 'threads';
  const activeAgentIdAttr = isViewingAgent && selectedAgentId ? selectedAgentId : undefined;
  const activeViewTitleAttr = settingsOpen
    ? t('viewSettings')
    : remoteWorkspaceTarget
      ? tRemoteWorkspace('viewTitle')
      : routinesOpen
        ? t('viewRoutines')
        : campaignsOpen
          ? t('viewCampaigns')
          : marketplaceOpen
            ? t('viewMarketplace')
            : isViewingAgent
              ? agents.find((a) => a.id === selectedAgentId)?.name || t('viewAgents')
              : workMode === 'code'
                ? workspaces.find((w) => w.id === selectedWorkspaceId)?.displayName || t('viewCode')
                : threads.find((tItem) => tItem.id === selectedThreadId)?.title || t('viewThreads');

  const handleToggleSidebar = useCallback(() => setSidebarVisible((v) => !v), []);
  const handleOpenUsageModal = useCallback(() => setIsUsageModalOpen(true), []);
  const handleOpenNotifications = useCallback((rect?: DOMRect) => {
    setIsNotificationsOpen((prev) => {
      if (prev) {
        setNotificationsAnchor(null);
        return false;
      }
      setNotificationsAnchor(rect ?? null);
      return true;
    });
  }, []);
  const activeEngine = isViewingAgent
    ? agents.find((a) => a.id === selectedAgentId)?.engine
    : threads.find((tItem) => tItem.id === selectedThreadId)?.provider;
  const activeSessionTitle = isViewingAgent
    ? agents.find((a) => a.id === selectedAgentId)?.name
    : threads.find((tItem) => tItem.id === selectedThreadId)?.title;
  const windowControlsInsetPx = appPlatform === 'macos' ? 0 : 138;
  const isSidebarShown = sidebarVisible || sidebarRailMounted;
  const collapsedSidebarInsetPx = !isSidebarShown
    ? (appPlatform === 'macos' ? 156 : 76)
    : (appPlatform === 'macos' && layoutStructure.sidebarPosition === 'right' ? 80 : 0);
  const isRightSideDockAtTopRight = rightDockVisible && !isBottomOnlyDockLayout;
  const isRightSideFullSidebarAtTopRight =
    isSidebarShown &&
    layoutStructure.sidebarPosition === 'right' &&
    layoutStructure.sidebarMode !== 'icon-rail';
  const isRightSideIconRailAtTopRight =
    isSidebarShown &&
    layoutStructure.sidebarPosition === 'right' &&
    layoutStructure.sidebarMode === 'icon-rail';
  const centerCaptionInsetPx =
    isRightSideDockAtTopRight || isRightSideFullSidebarAtTopRight
      ? 0
      : isRightSideIconRailAtTopRight
        ? Math.max(0, windowControlsInsetPx - 48)
        : windowControlsInsetPx;
  const showCenterDockToggle = !isThreadHeaderManagingDockToggle && !isWorkbenchOwningTopChrome && (!rightDockVisible || isBottomOnlyDockLayout);

  return (
    <div
      className="zoom-viewport"
      data-palette={palette}
      data-theme={appearance}
    >
      <div
        className="app-frame app-frame--scaled"
        data-chrome-mode="full-height"
        data-platform={appPlatform}
        data-palette={palette}
        data-theme={appearance}
        data-active-view={activeViewAttr}
        data-work-mode={workMode}
        data-active-agent-id={activeAgentIdAttr}
        data-active-view-title={activeViewTitleAttr}
        data-thread-top-chrome={isThreadHeaderOwningTopChrome ? 'true' : 'false'}
        data-workbench-top-chrome={isWorkbenchOwningTopChrome ? 'true' : undefined}
        style={{
          '--ui-scale': '1',
          '--chrome-band-height': '36px',
          '--window-controls-inset': `${windowControlsInsetPx}px`,
          '--collapsed-sidebar-inset': `${collapsedSidebarInsetPx}px`,
          '--center-caption-inset': `${centerCaptionInsetPx}px`,
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative',
        } as React.CSSProperties}
      >
        {/* Ambient Stage Backdrop & Surface Atmosphere */}
        <StageBackdrop customizations={customizations} />

        {!isSidebarShown && (
          <CollapsedSidebarChrome
            platform={appPlatform}
            sidebarPosition={layoutStructure.sidebarPosition}
            onToggleSidebar={handleToggleSidebar}
          />
        )}

        <GuidedLoginBanner />

        {/* Main Workspace Shell (5-Region Grid when layout or bottom drawer active) */}
        <div
          className={`workspace-shell${
            sidebarVisible || sidebarRailMounted ? '' : ' workspace-shell--sidebar-hidden'
          }${hasBottomDrawerMounted ? ' workspace-shell--has-bottom-drawer' : ''}${
            rightDockVisible ? ' workspace-shell--has-side-dock' : ''
          }`}
          data-sidebar-override={sidebarHiddenByLayout && sidebarVisible ? 'visible' : undefined}
          style={workspaceShellStyle}
        >
          {/* Authentic Left Rail Sidebar */}
          <Sidebar
            hidden={!sidebarVisible}
            onRailPresenceChange={setSidebarRailMounted}
            platform={appPlatform}
            onToggleSidebar={handleToggleSidebar}
            mode={workMode}
            activeThreadSurface={threadSurface}
            routinesOpen={routinesOpen}
            campaignsOpen={campaignsOpen}
            campaignsReadyCount={campaignsReadyCount}
            marketplaceOpen={marketplaceOpen}
            onOpenMarketplace={handleOpenMarketplace}
            onShowModeHome={handleShowModeHomeWithCloseStage}
            workspaces={workspaces}
            agents={agents}
            threads={threads}
            selectedWorkspaceId={selectedWorkspaceId}
            onSelectWorkspace={handleStageSelectWorkspace}
            selectedAgentId={selectedAgentId}
            selectedAgentThreadId={selectedAgentThreadId}
            onSelectAgent={handleStageSelectAgent}
            onSelectAgentThread={handleStageSelectAgentThread}
            selectedThreadId={selectedThreadId}
            onSelectThread={handleStageSelectThread}
            selectedRemoteThreadKey={selectedRemoteThreadKey}
            onSelectRemoteThread={handleSelectRemoteThread}
            accountName={accountName}
            accountTier={accountTier}
            accountTierPaid={accountTierPaid}
            creditsLabel={creditsLabel}
            onNewAgent={handleNewAgent}
            onAddWorkspace={handleAddWorkspaceClick}
            onNewChat={handleNewGlobalChat}
            onNewChatInWorkspace={handleNewChatInWorkspace}
            onNewAgentChat={handleNewAgentChat}
            onCopyWorkspacePath={sidebarHandlers.handleCopyPath}
            onTogglePinWorkspace={sidebarHandlers.handleTogglePinWorkspace}
            onTogglePinAgent={sidebarHandlers.handleTogglePinAgent}
            onMoveAgent={sidebarHandlers.handleMoveAgent}
            onDeleteAgent={sidebarHandlers.handleDeleteAgent}
            onOpenAgentSettings={handleOpenAgentSettings}
            onOpenRoutines={handleToggleRoutines}
            onOpenCampaigns={handleToggleCampaigns}
            onRenameWorkspace={sidebarHandlers.handleRenameWorkspace}
            onRemoveWorkspaceFromList={sidebarHandlers.handleRemoveWorkspaceFromList}
            onMoveWorkspace={sidebarHandlers.handleMoveWorkspace}
            onTogglePinThread={sidebarHandlers.handleTogglePinThread}
            onRenameThread={sidebarHandlers.handleRenameThread}
            onRegenerateTitle={sidebarHandlers.handleRegenerateTitle}
            regeneratingThreadIds={sidebarHandlers.regeneratingThreadIds}
            recentlyUpdatedTitleIds={recentlyUpdatedTitleIds}
            titlePending={sidebarHandlers.titlePending}
            onArchiveThread={sidebarHandlers.handleArchiveThread}
            onRestoreThread={sidebarHandlers.handleRestoreThread}
            onDeleteThread={sidebarHandlers.handleDeleteThread}
            archivedCount={archivedCount}
            onNewWorkspaceSession={handleNewWorkspaceSession}
            workspaceSessions={workspaceSessions}
            onSelectWorkspaceTab={handleSelectWorkspaceTab}
            onCloseWorkspaceTab={sidebarHandlers.handleCloseWorkspaceTab}
            onRenameWorkspaceTab={sidebarHandlers.handleRenameWorkspaceTab}
            onOpenSettings={handleOpenSettings}
            onOpenArchivedChats={handleOpenArchivedChats}
            onConnectSsh={handleConnectSsh}
            appearance={appearance}
            onToggleAppearance={handleToggleAppearance}
            onOpenCommandPalette={handleOpenCommandPalette}
            onOpenTemplates={handleOpenTemplates}
            onOpenRooms={handleOpenRooms}
            onOpenAgentsHub={handleOpenAgentsHub}
            onOpenNeedsYou={handleOpenNeedsYou}
            needsYouCount={statusNeedsYouCount}
            activeAgentNav={activeAgentNav}
            groupRooms={groupRooms}
            selectedGroupId={selectedGroupId}
            onSelectGroupRoom={handleSelectGroupRoom}
            onNewGroupRoom={handleNewGroupRoom}
            onOpenDiffs={handleOpenDiffs}
            onOpenFiles={handleOpenFiles}
            onOpenTasks={handleOpenTasks}
            activeWorkspaceChangedCount={activeGitSummary?.changedCount ?? 0}
            workspaceGitSummaries={workspaceGitSummaries}
            runningAgentsCount={statusRunningCount}
            onRailActivitySummaryChange={handleRailSummaryChange}
            onModAction={handleModAction}
            onOpenFile={handleOpenModFile}
          />

          {/* Center stage wrapped in LayoutShellComposer (100% display:contents passthrough on default). */}
          {(() => {
            const centerShellHeaderNode = !isThreadHeaderOwningTopChrome && !isWorkbenchOwningTopChrome ? (
              <CenterShellHeader
                activeViewTitle={activeViewTitleAttr} platform={appPlatform}
                dockVisible={isBottomOnlyDockLayout ? dockShellFlags.bottomOpen : rightDockVisible}
                dockPosition={layoutStructure.dockPosition} showDockToggle={showCenterDockToggle}
                onToggleDock={handleToggleDockFromHeader}
              />
            ) : undefined;
            const mainStageElement = (
              <ErrorBoundary name="WorkspaceStage">
                <AppMainStage
                  centerHeader={isLayoutComposed || isThreadHeaderOwningTopChrome || isWorkbenchOwningTopChrome ? undefined : centerShellHeaderNode}
                  rightDockVisible={rightDockVisible}
                  dockPosition={layoutStructure.dockPosition}
                  onToggleRightDock={handleToggleRightDock}
                  onNewThread={handleNewGlobalChat}
                  workMode={workMode}
                  setWorkMode={setWorkMode}
                  threadSurface={threadSurface}
                  loading={loading}
                  error={error}
                  workspaces={workspaces}
                  agents={agents}
                  setAgents={setAgents}
                  selectedWorkspaceId={selectedWorkspaceId}
                  setSelectedWorkspaceId={setSelectedWorkspaceId}
                  spaceKey={activeSpaceKey} worktreePath={activeWorktreePath}
                  selectedAgentId={selectedAgentId}
                  setSelectedAgentId={setSelectedAgentId}
                  selectedAgentThreadId={selectedAgentThreadId}
                  setSelectedAgentThreadId={setSelectedAgentThreadId}
                  selectedThreadId={selectedThreadId}
                  setSelectedThreadId={setSelectedThreadId}
                  agentEditorOpen={agentEditorOpen}
                  setAgentEditorOpen={setAgentEditorOpen}
                  agentViewMode={agentViewMode}
                  setAgentViewMode={setAgentViewMode}
                  agentHubTab={agentHubTab}
                  setAgentHubTab={setAgentHubTab}
                  onTogglePinAgent={sidebarHandlers.handleTogglePinAgent}
                  onDeleteAgent={sidebarHandlers.handleDeleteAgent}
                  routinesOpen={routinesOpen}
                  setRoutinesOpen={setRoutinesOpen}
                  campaignsOpen={campaignsOpen}
                  setCampaignsOpen={setCampaignsOpen}
                  initialCampaignId={selectedCampaignId}
                  marketplaceOpen={marketplaceOpen}
                  setMarketplaceOpen={setMarketplaceOpen}
                  remoteWorkspaceTarget={remoteWorkspaceTarget}
                  onSelectRemoteWorkspaceNode={handleSelectRemoteWorkspaceNode}
                  onCloseRemoteWorkspace={handleCloseRemoteWorkspace}
                  onCampaignDigestCountChange={setCampaignsReadyCount}
                  setSettingsOpen={setSettingsOpen}
                  hasOpenedChat={hasOpenedChat}
                  loadBootstrap={loadBootstrap}
                  loadThreads={loadThreads}
                  handleAddWorkspace={sidebarHandlers.handleAddWorkspace}
                  handleCodeSessions={handleCodeSessions}
                  requestedCodeTabId={requestedCodeTabId}
                  setRequestedCodeTabId={setRequestedCodeTabId}
                  newSessionRequest={newSessionRequest}
                  activeWorkspaceStage={activeWorkspaceStage}
                  threads={threads}
                  onOpenWorkspaceStage={setActiveWorkspaceStage}
                  onCloseWorkspaceStage={closeWorkspaceStage}
                  onMarkThreadRead={markThreadReadIfNeeded}
                />
              </ErrorBoundary>
            );
            if (!isLayoutComposed) {
              return mainStageElement;
            }
            return (
              <Suspense fallback={mainStageElement}>
                <LayoutShellComposer
                  activeLayoutId={effectiveLayoutManifest.id} suppressed={isLayoutSuppressed}
                  rightDockOpen={rightDockVisible} onToggleRightDock={handleToggleRightDock}
                  scopeKey={dockScopeKey} isOccluded={shellOccluded}
                  onModAction={handleModAction}
                  onOpenFile={handleOpenModFile} onStartAgent={handleStartAgentFromDock}
                  onOpenBrowserUrl={handleModOpenBrowserUrl}
                  workspaces={workspaces} threads={threads} agents={agents}
                  selectedWorkspaceId={selectedWorkspaceId} selectedThreadId={selectedThreadId} workMode={workMode}
                  onSelectThread={handleStageSelectThread} onSelectWorkspace={handleStageSelectWorkspace}
                  onNewChat={handleNewGlobalChat}
                  chromeHeader={centerShellHeaderNode}
                >
                  {mainStageElement}
                </LayoutShellComposer>
              </Suspense>
            );
          })()}

          {/* Resizable Bottom Drawer (5-Region Grid bottom-drawer area) */}
          {(hasBottomDrawerMounted || hasEverMountedBottomDrawer) && (
            <ErrorBoundary name="BottomDrawerHost">
              <Suspense fallback={null}>
                <BottomDrawerHost
                  scopeKey={dockScopeKey}
                  workspaceId={effectiveDockWorkspaceId}
                  selectedThreadId={deferredDockThreadId}
                  hostTarget={activeDockHostTarget}
                  workspaces={workspaces}
                  onSelectWorkspace={setSelectedWorkspaceId}
                  onStartAgent={handleStartAgentFromDock}
                  activeLayoutId={effectiveLayoutManifest.id}
                  seededHeightPx={
                    layoutStructure.bottomDrawer.heightPx ??
                    layoutStructure.proportions.bottomDockHeightPx
                  }
                  layoutResizeHeightPx={layoutStructure.resizeOverrides.bottomDrawerHeightPx}
                  isOccluded={shellOccluded}
                  onModAction={handleModAction}
                />
              </Suspense>
            </ErrorBoundary>
          )}

          {/* Authentic Right Tools & Browser Dock */}
          {shouldMountRightDock && (
            <ErrorBoundary name="RightDock">
              <Suspense fallback={null}>
                <RightDock
                  visible={rightDockVisible}
                  onClose={handleCloseRightDock}
                  workspaceId={effectiveDockWorkspaceId}
                  selectedThreadId={deferredDockThreadId}
                  hostTarget={activeDockHostTarget}
                  scopeKey={dockScopeKey}
                  isOccluded={shellOccluded}
                  workspaces={workspaces}
                  onSelectWorkspace={setSelectedWorkspaceId}
                  onStartAgent={handleStartAgentFromDock}
                  activeLayoutId={effectiveLayoutManifest.id}
                  seededDockRatioPct={layoutStructure.proportions.dockRatioPct}
                  layoutResizeWidthPx={layoutStructure.resizeOverrides.sideDockWidthPx}
                  onModAction={handleModAction}
                  dockToggleTestId={isWorkbenchOwningTopChrome || !isThreadHeaderManagingDockToggle ? 'side-panel-toggle' : 'side-dock-close-toggle'}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>

        <StatusBar
          accountControls={statusBarAccountControls}
          platform={appPlatform}
          operatorVisible={operatorOpen}
          onToggleOperator={toggleOperator}
          unreadCount={unreadCount}
          onOpenNotifications={handleOpenNotifications}
          activeSessionTitle={activeSessionTitle}
          activeEngine={activeEngine}
          workspaceId={effectiveModWorkspaceId}
          threadId={activeDockThreadId}
          effectiveMode={effectiveModMode}
          activeLayoutId={effectiveLayoutManifest.id}
          activeLayoutName={effectiveLayoutManifest.name}
          onModAction={handleModAction}
          onOpenFile={handleOpenModFile}
          onOpenUsage={handleOpenUsageModal}
          onOpenLayoutSettings={handleOpenLayoutSettings}
          onOpenHosts={handleConnectSsh}
          onOpenRemoteNodes={handleOpenRemoteNodes}
        />

        {/* Auxiliary Dialogs & Modals */}
        <AppModals
          isCommandPaletteOpen={isCommandPaletteOpen}
          onCloseCommandPalette={handleCloseCommandPalette}
          agents={agents}
          workMode={workMode}
          setWorkMode={(mode) => {
            setMarketplaceOpen(false);
            setRemoteWorkspaceTarget(null);
            setWorkMode(mode);
          }}
          setThreadSurface={setThreadSurface}
          setSettingsOpen={setSettingsOpen}
          setRoutinesOpen={setRoutinesOpen}
          setSelectedAgentId={setSelectedAgentId}
          selectedAgentId={selectedAgentId}
          setSidebarVisible={setSidebarVisible}
          setRightDockVisible={setRightDockVisible}
          operatorOpen={operatorOpen}
          setOperatorOpen={setOperatorOpen}
          platform={appPlatform}
          isUsageModalOpen={isUsageModalOpen}
          onCloseUsageModal={handleCloseUsageModal}
          onOpenUsageThread={(threadId) => {
            setSettingsOpen(false);
            handleSelectThread(threadId);
          }}
          onOpenUsageAgent={(agentId) => {
            setSelectedAgentId(agentId);
            setThreadSurface('agent');
            setWorkMode('agent');
            setSettingsOpen(false);
            setRoutinesOpen(false);
            setCampaignsOpen(false);
            setMarketplaceOpen(false);
            setRemoteWorkspaceTarget(null);
          }}
          isArchivedChatsOpen={isArchivedChatsOpen}
          archivedChatsIncludeAll={archivedChatsIncludeAll}
          onCloseArchivedChats={handleCloseArchivedChats}
          onRestoredArchivedChat={async (threadId, profileId) => {
            setSettingsOpen(false); setRoutinesOpen(false); setCampaignsOpen(false); setMarketplaceOpen(false); setRemoteWorkspaceTarget(null);
            if (profileId) { setWorkMode('agent'); setSelectedAgentId(profileId); if (threadId) setSelectedAgentThreadId(threadId); return; }
            setThreadSurface('thread'); setWorkMode('chat'); await loadThreads();
            if (threadId) setSelectedThreadId(threadId);
          }}
          isSshModalOpen={isSshModalOpen} onCloseSshModal={handleCloseSshModal}
          workspaceId={effectiveModWorkspaceId} threadId={activeDockThreadId}
          workspaces={workspaces} threads={threads} onSelectThread={handleSelectThread} onSelectWorkspace={handleSelectWorkspace}
          onModAction={handleModAction} onOpenFile={handleOpenModFile}
          onConnectSsh={(ws) => {
            setIsSshModalOpen(false);
            void loadBootstrap();
            setSelectedWorkspaceId(ws.id);
            setWorkMode('code');
            setRoutinesOpen(false);
            setCampaignsOpen(false);
            setMarketplaceOpen(false);
            setRemoteWorkspaceTarget(null);
          }}
        />

        {hasOpenedSettings && (
          <Suspense fallback={null}>
            <SettingsView
              isOpen={settingsOpen}
              onClose={() => setSettingsOpen(false)}
              onBack={() => setSettingsOpen(false)}
              accountName={accountName}
              accountEmail={accountEmail || 'developer@kite.local'}
              accountTier={accountTier}
              accountTierPaid={accountTierPaid}
              creditsLabel={creditsLabel}
              mode={appearance}
              appearanceMode={appearanceMode}
              palette={palette}
              customizations={customizations}
              onToggleMode={handleToggleMode}
              onSelectTheme={handleSelectTheme}
              onUpdateCustomizations={updateCustomizations}
              onResetThemeOverrides={resetThemeOverrides}
              onResetAllCustomizations={resetAllCustomizations}
              onOpenArchivedChats={handleOpenAllArchivedChats}
            />
          </Suspense>
        )}

        {/* Notifications Popover */}
        <AppNotificationsPopover
          isOpen={isNotificationsOpen}
          anchor={notificationsAnchor}
          notifSnapshot={notifSnapshot}
          agents={agents}
          threads={threads}
          onClose={handleCloseNotifications}
          setSelectedWorkspaceId={setSelectedWorkspaceId}
          setSelectedAgentId={setSelectedAgentId}
          setSelectedAgentThreadId={setSelectedAgentThreadId}
          setSelectedThreadId={setSelectedThreadId}
          setThreadSurface={setThreadSurface}
          setAgentViewMode={setAgentViewMode}
          setWorkMode={setWorkMode}
          setSettingsOpen={setSettingsOpen}
          setRoutinesOpen={setRoutinesOpen}
          setCampaignsOpen={setCampaignsOpen}
          onMarkThreadRead={markThreadReadIfNeeded}
        />

        {/* Headless ModHost Data Publisher + Live Run Count Subscriber */}
        <ModHostDataBridge
          workspaces={workspaces}
          selectedWorkspaceId={selectedWorkspaceId}
          effectiveDockWorkspaceId={effectiveDockWorkspaceId}
          activeGitSummary={activeGitSummary}
          agents={agents}
          threads={threads}
          selectedThreadId={selectedThreadId}
          workMode={workMode}
          railRunningCount={railActivitySummary.runningCount}
          railNeedsYouCount={railActivitySummary.needsYouCount}
          isStatusBarMounted={isStatusBarMounted}
          workspaceSessions={workspaceSessions}
          onFocusThread={handleModFocusThread}
          onFocusAgent={handleModFocusAgent}
          onOpenFile={handleOpenModFile}
          onOpenBrowserUrl={handleModOpenBrowserUrl}
          onOpenStage={handleModOpenStage}
        />

        {/* Isolated Argos Voice & Companion Bar Overlay Host */}
        {(operatorOpen || companionBarOpen) && (
          <Suspense fallback={null}>
            <VoiceOverlayHost
              workspaceId={selectedWorkspaceId}
              activeDockThreadId={activeDockThreadId}
              operatorOpen={operatorOpen}
              companionBarOpen={companionBarOpen}
              companionContextSnapshot={companionContextSnapshot}
              zedCallState={zedCallState}
              onEndCall={handleEndVoiceCall}
              onOpenSettings={handleOpenVoiceSettings}
              onCompanionOpenChange={handleCompanionOpenChange}
              onTransferToThread={handleTransferVoiceToThread}
              onEndCompanionSession={handleEndCompanionSession}
            />
          </Suspense>
        )}

        {hasStageAnnotations && <Suspense fallback={null}><ArgosStageOverlay /></Suspense>}
        {studio3dPerfHudVisible && <Suspense fallback={null}><Studio3DPerfHud /></Suspense>}

        <AppLifecycleBridge
          onLaunchIntent={(intent) => { if (intent.threadId) { setSettingsOpen(false); handleSelectThread(intent.threadId); } }}
          onReopenEntry={(r) => { if (r.entry.kind === 'thread' && r.entry.id) handleSelectThread(r.entry.id); }}
        />
        <AppIntro open={!introDismissed} />

        {/* Global Browser Permission Approval Host (always mounted independent of BrowserView) */}
        <GlobalBrowserApprovalHost threads={threads} />

        {/* Ambient Sileo Toast System */}
        <AppToaster theme={appearance} isStatusBarMounted={isStatusBarMounted} />
        <WindowCaptionOverlay platform={appPlatform} />
      </div>
    </div>
  );
};
