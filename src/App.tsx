import React, { useState, useEffect, useCallback, useMemo, useRef, useLayoutEffect, Suspense, lazy } from 'react';
import { TitleBar } from './components/TitleBar';
import { Sidebar, WorkMode } from './components/Sidebar';
import type { WorkspaceSessionTab, ChatThreadSummary } from './components/sidebar/types';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { openSettingsTab } from './lib/settingsNav';
import {
  CLOSE_MARKETPLACE_EVENT,
  OPEN_MARKETPLACE_EVENT,
  openMarketplace,
} from './lib/marketplaceNav';
import {
  CLOSE_REMOTE_WORKSPACE_EVENT,
  OPEN_REMOTE_WORKSPACE_EVENT,
  openRemoteThread,
  resolveRemoteWorkspaceMode,
  type OpenRemoteWorkspaceDetail,
} from './lib/remoteNodeNav';
import { buildRemoteThreadKey } from './lib/remote/workspaceMatcher';
import { OPEN_WORKSPACE_STAGE_EVENT } from './lib/stages/stageRegistry';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  type OpenRightDockSidecarDetail,
} from './lib/sidecarNav';
import { ArgosStageOverlay } from './components/ArgosStageOverlay';
const ArgosCompanionBar = lazy(() =>
  import('./components/ArgosCompanionBar').then((m) => ({ default: m.ArgosCompanionBar }))
);
import {
  attachContextSnapshotToVoiceTurn,
  captureVisualContextSnapshot,
  COMPANION_GLOBAL_HOTKEY_EVENT,
  loadCompanionGlobalShortcut,
  matchesCompanionHotkey,
  registerOsCompanionGlobalShortcut,
  transferVoiceCallSurface,
  type VisualContextSnapshot,
} from './lib/operator/voice/companionTransfer';
import { sendUiAck, type ControlDockPayload, type ControlThreadLayoutPayload, type NavigateViewPayload, type UiBusRequestPayload } from './lib/operator/executor/ui-bus';
import { getLiveStageSnapshot, publishStageSnapshot, type LiveStageSnapshot } from './lib/operator/context/stageSnapshot';

const RightDock = lazy(() => import('./components/RightDock').then((m) => ({ default: m.RightDock })));
const SettingsView = lazy(() => import('./components/views/SettingsView').then((m) => ({ default: m.SettingsView })));
const ZedStripHost = lazy(() => import('./components/ZedStrip').then((m) => ({ default: m.ZedStripHost })));
import { isValidWorkMode, normalizeWorkMode, readKitePref, readSavedWorkMode, writeSavedWorkMode } from './lib/kitePrefs';
import type { ZedCallState } from './components/ZedStrip';
import {
  shallowEqualVoiceSlice,
  useVoiceSessionSelector,
  voiceSessionStore,
} from './lib/operator/voice/voiceSessionStore';
import { ensureVoiceSessionPrewarmHook } from './lib/operator/voice/sessionPrewarm';
import {
  type DockScopeKey,
  collectVisibleDockTerminalSessionIds,
  getPreLayoutDockSnapshotLayoutId,
  resolveDockScopeKey,
  restorePreLayoutDockSnapshot,
  seedDockStateFromLayout,
  setBottomDrawerVisibility,
  setDockScopeVisible,
  useDockScopeState,
} from './components/dock/dockScopeStore';
import { BottomDrawerHost } from './components/dock/BottomDrawerHost';
import { LayoutShellComposer } from './components/layout-composer/LayoutShellComposer';
import { hideAllBrowserSurfaces } from './components/views/browser/browserSurfaceRegistry';
import { useNotifications } from './lib/notifications/useNotifications';
import { startTerminalNotificationBridge } from './lib/notifications/terminalNotificationBridge';
import { Toaster } from './lib/toast';
import { requestNewThread, resolveHeldThreadSelection } from './lib/newThreadRequest';
import { isEphemeralDraftId } from './lib/ephemeralDraft';
import './lib/sessionThreadActivity';
import {
  readLastSelectedAgentThread,
  writeLastSelectedAgentThread,
} from './components/views/chat/hooks/useChatGridPersistence';
import { getPlatform } from './lib/shortcuts/shortcutsRegistry';
import type { Workspace, AgentProfile, BootstrapResponse, ProviderSlashCommand } from './types';
import type { AgentViewMode } from './components/views/AgentsView';
import type { AgentsHubTab } from './components/views/agents/AgentsEnvironmentHub';
import {
  getBootstrap,
  getCampaignReviewDigest,
  listChatSummaries,
  listArchivedChats,
  markChatThreadRead,
  isTauriEnvironment,
  getCreditsBalance,
  getAuthBootstrap,
  windowApi,
  type ChatThreadTitleUpdatedPayload,
} from './lib/ipc';
import { isBrowserTestLane } from './lib/browserTestLane';
import { loadOperatorConfig, saveOperatorConfig } from './lib/operator/operatorConfig';
import { APP_INTRO_MIN_MS, pulseZedOrb } from './motion/contract';
import { AppIntro, releaseBootCover } from './motion/AppIntro';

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
import { useRegionMods } from './lib/mods/useRegionMods';
import { useModHostSnapshot } from './lib/mods/useModHostSlice';
import { listBuiltInMods } from './lib/mods/modRegistry';
import type { ModWidgetAction } from './lib/mods/modTypes';
import {
  WorkspaceStatusBar,
  computeToastBottomOffset,
  countVisibleStatusBarMods,
  resolveStatusBarMounted,
} from './components/mods/WorkspaceStatusBar';
import { useModHostDataPublisher } from './components/app/useModHostDataPublisher';
import {
  dispatchPanelCommand,
  panelCommandFromUiRequest,
  subscribePanelCommands,
} from './lib/panels/panelCommands';
import { StageBackdrop } from './components/theme/StageBackdrop';
import { THEME_CUSTOMIZATIONS_STORAGE_KEY } from './lib/themeCustomizations';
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
import { openFileInRightDock } from './lib/filePreviewNav';
import { openBrowserInRightDock } from './lib/terminalLinkNav';
import { openSubagentInRightDock } from './lib/subagentNav';
import { THREAD_GRID_CHANGED_EVENT, requestThreadSplit, type ThreadGridChangedDetail } from './lib/threadSplitNav';
import { readCachedSavedGrid } from './components/views/chat/hooks/useChatGridPersistence';
import { subscribeLiveChatRuns } from './lib/liveChatRunsStore';
import { useBrowserOverlayOcclusion } from './lib/browserOcclusion';
import { translate, useMessages } from './lib/i18n';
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
  const hadSavedWorkModeRef = useRef<boolean>(readSavedWorkMode() !== null);
  const initialModeState = React.useMemo(() => normalizeWorkMode(readSavedWorkMode()), []);
  const [workMode, setWorkModeState] = useState<WorkMode>(() => initialModeState.workMode);
  const [threadSurface, setThreadSurfaceState] = useState<'thread' | 'agent'>(
    () => initialModeState.threadSurface
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  const workModeRef = useRef<WorkMode>(workMode);
  workModeRef.current = workMode;
  const threadSurfaceRef = useRef<'thread' | 'agent'>(threadSurface);
  threadSurfaceRef.current = threadSurface;

  const setThreadSurface = useCallback((surface: 'thread' | 'agent') => {
    threadSurfaceRef.current = surface;
    setThreadSurfaceState(surface);
  }, []);

  const setWorkMode = useCallback<React.Dispatch<React.SetStateAction<WorkMode>>>((next) => {
    const resolved = typeof next === 'function' ? next(workModeRef.current) : next;
    let nextWorkMode: 'code' | 'chat';
    if (resolved === 'agent') {
      threadSurfaceRef.current = 'agent';
      setThreadSurfaceState('agent');
      nextWorkMode = 'chat';
    } else {
      nextWorkMode = resolved;
    }
    workModeRef.current = nextWorkMode;
    hadSavedWorkModeRef.current = true;
    writeSavedWorkMode(nextWorkMode);
    setWorkModeState(nextWorkMode);
  }, []);

  const isViewingAgent = workMode === 'chat' && threadSurface === 'agent';
  const {
    activeStage: activeWorkspaceStage,
    setActiveStage: setActiveWorkspaceStage,
    closeStage: closeWorkspaceStage,
  } = useWorkspaceStage();

  const [hasOpenedChat, setHasOpenedChat] = useState<boolean>(
    () => workMode === 'chat' && threadSurface === 'thread'
  );
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        void windowApi.ready().catch((err) => {
          console.warn('[App] app_window_ready failed:', err);
        });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);

  useEffect(() => {
    if (workMode === 'chat' && threadSurface === 'thread') {
      setHasOpenedChat(true);
    }
  }, [workMode, threadSurface]);

  useEffect(() => {
    writeSavedWorkMode(workMode === 'code' ? 'code' : 'chat');
  }, [workMode]);

  const skipModeAckRef = useRef(true);
  useEffect(() => {
    if (skipModeAckRef.current) {
      skipModeAckRef.current = false;
      return;
    }
    pulseZedOrb();
  }, [workMode]);

  const [newSessionRequest, setNewSessionRequest] = useState(0);
  const [sidebarVisible, setSidebarVisible] = useState<boolean>(true);
  const [sidebarRailMounted, setSidebarRailMounted] = useState<boolean>(true);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedAgentThreadId, setSelectedAgentThreadId] = useState<string | null>(null);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);

  const activeDockThreadId = isViewingAgent ? selectedAgentThreadId : selectedThreadId;
  const dockScopeKey = resolveDockScopeKey(workMode, activeDockThreadId);
  const dockScopeKeyRef = useRef<DockScopeKey>(dockScopeKey);
  dockScopeKeyRef.current = dockScopeKey;
  const dockScopeState = useDockScopeState(dockScopeKey);
  const dockScopeStateRef = useRef(dockScopeState);
  dockScopeStateRef.current = dockScopeState;
  const rightDockVisible = dockScopeState.visible;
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
      hideAllBrowserSurfaces();
    }
  }, [rightDockVisible]);

  const voiceSession = useVoiceSessionSelector(
    (s) => ({
      phase: s.phase,
      micMuted: s.micMuted,
      speakerMuted: s.speakerMuted,
      boundThreadId: s.boundThreadId,
    }),
    shallowEqualVoiceSlice
  );
  const isVoiceSessionRunning =
    voiceSession.phase === 'active' || voiceSession.phase === 'starting';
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

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(() => {
    try {
      return localStorage.getItem('kite.selectedWorkspaceId') || null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (selectedWorkspaceId) {
      try {
        localStorage.setItem('kite.selectedWorkspaceId', selectedWorkspaceId);
      } catch {}
    }
  }, [selectedWorkspaceId]);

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
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const agentsRef = useRef<AgentProfile[]>(agents);
  agentsRef.current = agents;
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
      const resolvedMode = resolveRemoteWorkspaceMode(detail);
      setRemoteWorkspaceTarget(detail);
      if (resolvedMode === 'inline-thread') {
        setWorkMode('chat');
        setThreadSurface('thread');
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
      for (const sid of collectVisibleDockTerminalSessionIds(dockScopeState)) {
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

  const [accountName, setAccountName] = useState<string>('');
  const [accountEmail, setAccountEmail] = useState<string>('');
  const [accountTier, setAccountTier] = useState<string>('');
  const [accountTierPaid, setAccountTierPaid] = useState<boolean>(false);
  const [creditsLabel, setCreditsLabel] = useState<string>('');

  const [isUsageModalOpen, setIsUsageModalOpen] = useState<boolean>(false);
  const [isWhatsNewOpen, setIsWhatsNewOpen] = useState<boolean>(false);
  const [isArchivedChatsOpen, setIsArchivedChatsOpen] = useState<boolean>(false);
  const [archivedCount, setArchivedCount] = useState<number>(0);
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
    ensureVoiceSessionPrewarmHook();
    const openWithContext = () => {
      const snap = captureVisualContextSnapshot({ activeSurface: 'companion' });
      setCompanionContextSnapshot(snap);
      void attachContextSnapshotToVoiceTurn(snap).catch(() => undefined);
      setCompanionBarOpen(true);
      const snapshot = voiceSessionStore.getSnapshot();
      if (snapshot.phase === 'active' || snapshot.phase === 'starting') {
        transferVoiceCallSurface('companion');
      }
    };

    const toggleCompanionFromHotkey = (allowClose: boolean) => {
      const next = allowClose ? !companionBarOpenRef.current : true;
      companionBarOpenRef.current = next;
      if (next) {
        openWithContext();
      } else {
        setCompanionBarOpen(false);
        setCompanionContextSnapshot(null);
      }
    };

    const handleWindowCompanionEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ wasFocused?: boolean }> | undefined)?.detail;
      toggleCompanionFromHotkey(Boolean(detail?.wasFocused));
    };

    const handleCompanionHotkey = (event: KeyboardEvent) => {
      if (!matchesCompanionHotkey(event, loadCompanionGlobalShortcut())) return;
      event.preventDefault();
      toggleCompanionFromHotkey(true);
    };

    window.addEventListener('keydown', handleCompanionHotkey);
    window.addEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleWindowCompanionEvent);

    let unlistenOsHotkey: (() => void) | undefined;
    let cancelled = false;
    if (isTauriEnvironment()) {
      void registerOsCompanionGlobalShortcut(loadCompanionGlobalShortcut());
      void import('@tauri-apps/api/event')
        .then(({ listen }) =>
          listen<{ wasFocused?: boolean }>(COMPANION_GLOBAL_HOTKEY_EVENT, (event) => {
            if (!cancelled) {
              toggleCompanionFromHotkey(Boolean(event.payload?.wasFocused));
            }
          })
        )
        .then((stop) => {
          if (cancelled) stop();
          else unlistenOsHotkey = stop;
        })
        .catch(() => undefined);
    }

    return () => {
      cancelled = true;
      unlistenOsHotkey?.();
      window.removeEventListener('keydown', handleCompanionHotkey);
      window.removeEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleWindowCompanionEvent);
    };
  }, []);
  const [loading, setLoading] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('kite.cached_workspaces');
      return !saved;
    } catch {
      return true;
    }
  });
  const [bootstrapDone, setBootstrapDone] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const introStartRef = useRef(Date.now());
  const [introDismissed, setIntroDismissed] = useState(() => isBrowserTestLane());
  const bootReady = (bootstrapDone && !loading) || error != null;

  useEffect(() => {
    if (isBrowserTestLane()) return;
    if (introDismissed || !bootReady) return;
    const elapsed = Date.now() - introStartRef.current;
    const wait = Math.max(0, APP_INTRO_MIN_MS - elapsed);
    const timer = window.setTimeout(() => setIntroDismissed(true), wait);
    return () => window.clearTimeout(timer);
  }, [bootReady, introDismissed]);

  useLayoutEffect(() => {
    if (!introDismissed) return;
    releaseBootCover();
  }, [introDismissed]);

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
      const phase = voiceSessionStore.getSnapshot().phase;
      if (phase !== 'active' && phase !== 'starting') {
        void import('./lib/operator/voice/zedVoice')
          .then(({ releaseOperatorCapture }) => releaseOperatorCapture())
          .catch(() => undefined);
      }
    }
  }, [operatorOpen]);

  const toggleOperator = useCallback(() => {
    setOperatorOpen((prev) => !prev);
  }, []);

  const bootstrappedRef = useRef(false);

  const selectedAgentIdRef = useRef<string | null>(selectedAgentId);
  selectedAgentIdRef.current = selectedAgentId;

  const loadThreads = useCallback(async () => {
    if (!isTauriEnvironment()) return;
    try {
      const list = await listChatSummaries();
      setThreads(list);
      if (list.length > 0) {
        setSelectedThreadId((prev) => resolveHeldThreadSelection(prev, list.map((t) => t.id)));
      }
      try {
        const currentIsAgent =
          workModeRef.current === 'chat' && threadSurfaceRef.current === 'agent';
        const currentAgentId = selectedAgentIdRef.current;
        const archived = await listArchivedChats(currentIsAgent ? currentAgentId : null);
        setArchivedCount(Array.isArray(archived) ? archived.length : 0);
      } catch {
        setArchivedCount(0);
      }
    } catch (err) {
      console.warn('Failed to load chat summaries:', err);
    }
  }, []);

  useEffect(() => {
    if (!isBrowserTestLane()) return;
    setWorkMode('agent');
    setOperatorOpen(true);
    const antigravity = agents.find((a) => a.engine === 'antigravity');
    if (antigravity) {
      setSelectedAgentId(antigravity.id);
    }
    const opCfg = loadOperatorConfig();
    if (opCfg.activeProvider !== 'local') {
      saveOperatorConfig({ ...opCfg, activeProvider: 'local' });
    }
  }, [agents]);

  const loadBootstrap = useCallback(async () => {
    if (!isTauriEnvironment()) {
      setLoading(false);
      setBootstrapDone(true);
      return;
    }

    try {
      const data: BootstrapResponse = await getBootstrap();
      setWorkspaces(data.workspaces || []);
      setAgents(data.agents || []);
      try {
        localStorage.setItem('kite.cached_workspaces', JSON.stringify(data.workspaces || []));
        localStorage.setItem('kite.cached_agents', JSON.stringify(data.agents || []));
      } catch {}

      if (data.preferences) {
        if (
          !bootstrappedRef.current &&
          !hadSavedWorkModeRef.current &&
          isValidWorkMode(data.preferences.workMode)
        ) {
          const normalizedPref = normalizeWorkMode(data.preferences.workMode);
          setThreadSurface(normalizedPref.threadSurface);
          setWorkMode(normalizedPref.workMode);
        }
        if (typeof data.preferences.sidebarVisible === 'boolean') {
          setSidebarVisible(data.preferences.sidebarVisible);
        }
        if (data.preferences.themeCustomizations) {
          const hasLocalCustomizations = Boolean(
            localStorage.getItem(THEME_CUSTOMIZATIONS_STORAGE_KEY)
          );
          if (!hasLocalCustomizations) {
            updateCustomizations(data.preferences.themeCustomizations);
          }
        } else if (data.preferences.appearance) {
          const hasLocalTheme = Boolean(readKitePref('theme'));
          if (!hasLocalTheme) {
            const app = data.preferences.appearance === 'light' ? 'light' : 'dark';
            const pal =
              app === 'light'
                ? data.preferences.lightTheme || 'kite-light'
                : data.preferences.darkTheme || 'kite-dark';
            applyTheme(app, pal);
          }
        }
      }

      if (data.workspaces && data.workspaces.length > 0) {
        setSelectedWorkspaceId((prev) => {
          if (prev && data.workspaces.some((w) => w.id === prev)) {
            return prev;
          }
          const saved = localStorage.getItem('kite.selectedWorkspaceId');
          if (saved && data.workspaces.some((w) => w.id === saved)) {
            return saved;
          }
          return data.preferences?.selectedWorkspaceId && data.workspaces.some((w) => w.id === data.preferences.selectedWorkspaceId)
            ? data.preferences.selectedWorkspaceId
            : data.workspaces[0].id;
        });
      }
      if (data.agents && data.agents.length > 0) {
        setSelectedAgentId((prev) => prev || data.preferences?.selectedAgentId || data.agents[0].id);
      }

      // Reveal UI immediately with 0 latency
      setLoading(false);
      bootstrappedRef.current = true;
      setBootstrapDone(true);
      setError(null);

      // Load identity, credits and threads asynchronously in background
      void (async () => {
        try {
          const auth = await getAuthBootstrap();
          if (auth?.user?.name) {
            setAccountName(auth.user.name);
          }
          if (auth?.user?.email) {
            setAccountEmail(auth.user.email);
          }
          if (auth?.subscriptionTier) {
            setAccountTier(auth.subscriptionTier.toUpperCase());
            setAccountTierPaid(auth.subscriptionTier !== 'free');
          }
        } catch (_) {}

        try {
          const creds = await getCreditsBalance();
          if (creds && typeof creds.balance === 'number') {
            setCreditsLabel(creds.balance.toLocaleString());
          }
        } catch (_) {}

        void loadThreads();
      })();
    } catch (err: any) {
      console.error('Failed to bootstrap Studio:', err);
      setError(err?.message || translate(appShellMessages, 'backendConnectError'));
      setLoading(false);
      setBootstrapDone(true);
    }
  }, [applyTheme, loadThreads]);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const archivedOwnerId = isViewingAgent ? selectedAgentId : null;
  useEffect(() => {
    if (!bootstrappedRef.current || !isTauriEnvironment()) return;
    let cancelled = false;
    void listArchivedChats(archivedOwnerId)
      .then((archived) => {
        if (!cancelled) {
          setArchivedCount(Array.isArray(archived) ? archived.length : 0);
        }
      })
      .catch(() => {
        if (!cancelled) setArchivedCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [archivedOwnerId]);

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
    isWhatsNewOpen ||
    isArchivedChatsOpen ||
    isSshModalOpen ||
    settingsOpen ||
    isCommandPaletteOpen;
  useBrowserOverlayOcclusion(appOverlaysOpen, 'app-overlays');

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
    isWhatsNewOpen,
    setIsWhatsNewOpen,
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
      prev.some((t) => t.id === cleanId && t.unread)
        ? prev.map((t) => (t.id === cleanId ? { ...t, unread: false, isSettled: true } : t))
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
      rightDockTabs: dockScopeState.tabs.map((tab) => tab.kind || tab.id),
      rightDockActiveTab: dockScopeState.activeTabId ?? null,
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
    dockScopeState.tabs,
    dockScopeState.activeTabId,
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
            const currentOpen = dockScopeStateRef.current.bottomDrawerVisibility === 'open';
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
            ...(typeof payload.url === 'string' && payload.url.trim()
              ? { url: payload.url.trim() }
              : {}),
            workspaceId: selectedWorkspaceIdRef.current ?? null,
            threadId:
              typeof payload.threadId === 'string' && payload.threadId.trim()
                ? payload.threadId.trim()
                : selectedThreadIdRef.current,
          });
          sendUiAck({ reqId: custom.detail.reqId, ok: true, data: { panel: 'browser', operation } });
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

  const remoteWorkspaceMode = remoteWorkspaceTarget
    ? resolveRemoteWorkspaceMode(remoteWorkspaceTarget)
    : null;
  const selectedRemoteThreadKey =
    remoteWorkspaceTarget?.nodeId &&
    remoteWorkspaceTarget.threadId &&
    remoteWorkspaceMode === 'inline-thread'
      ? buildRemoteThreadKey(remoteWorkspaceTarget.nodeId, remoteWorkspaceTarget.threadId)
      : null;

  const handleSelectRemoteThread = useCallback(
    (detail: { nodeId: string; workspaceId?: string; threadId: string }) => {
      closeWorkspaceStage();
      openRemoteThread(detail);
    },
    [closeWorkspaceStage]
  );
  const handleOpenArchivedChats = useCallback(() => setIsArchivedChatsOpen(true), []);
  const handleConnectSsh = useCallback(() => setIsSshModalOpen(true), []);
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
  const [liveRunCounts, setLiveRunCounts] = useState<{
    runningCount: number;
    needsYouCount: number;
  }>({ runningCount: 0, needsYouCount: 0 });
  const [groupRooms, setGroupRooms] = useState<AgentGroupRoom[]>([]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    return subscribeLiveChatRuns((runs) => {
      const runningCount = runs.filter((r) => r.status !== 'idle').length;
      const needsYouCount = runs.filter((r) => Boolean(r.needsYou)).length;
      setLiveRunCounts((prev) =>
        prev.runningCount === runningCount && prev.needsYouCount === needsYouCount
          ? prev
          : { runningCount, needsYouCount }
      );
    });
  }, []);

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

  const statusRunningCount = Math.max(railActivitySummary.runningCount, liveRunCounts.runningCount);
  const statusNeedsYouCount = Math.max(railActivitySummary.needsYouCount, liveRunCounts.needsYouCount);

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
      setRightDockVisible(true);
      openFileInRightDock({
        candidate: relativePath,
        line: line ?? null,
        workspaceId: targetWs,
      });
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

  const { enabledMods: enabledStatusBarMods } = useRegionMods('status-bar');
  const modHostSnapshot = useModHostSnapshot();
  const effectiveModWorkspaceId = effectiveDockWorkspaceId ?? selectedWorkspaceId;
  const effectiveModMode: 'code' | 'chat' = workMode === 'code' ? 'code' : 'chat';
  const visibleStatusBarModCount = useMemo(
    () =>
      countVisibleStatusBarMods(enabledStatusBarMods, modHostSnapshot, {
        workspaceId: effectiveModWorkspaceId,
        effectiveMode: effectiveModMode,
      }),
    [enabledStatusBarMods, modHostSnapshot, effectiveModWorkspaceId, effectiveModMode]
  );
  const isStatusBarMounted = resolveStatusBarMounted(
    layoutStructure.statusBar === 'visible',
    visibleStatusBarModCount
  );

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

  const modRuntimeData = useModHostDataPublisher({
    workspaces,
    selectedWorkspaceId,
    effectiveDockWorkspaceId,
    activeGitSummary,
    agents,
    threads,
    selectedThreadId,
    workMode,
    statusRunningCount,
    statusNeedsYouCount,
    isStatusBarMounted,
    workspaceSessions,
    onFocusThread: handleModFocusThread,
    onFocusAgent: handleModFocusAgent,
    onOpenFile: handleOpenModFile,
    onOpenBrowserUrl: handleModOpenBrowserUrl,
    onOpenStage: handleModOpenStage,
  });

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
        setMarketplaceOpen(false);
        setRemoteWorkspaceTarget(null);
        setSettingsOpen(true);
        openSettingsTab('layouts-mods');
      }
    },
    [setRightDockVisible, setActiveWorkspaceStage, closeWorkspaceStage]
  );

  const isBottomOnlyDockLayout =
    layoutStructure.dockPosition === 'bottom' &&
    (layoutStructure.bottomDrawer.visibility !== 'closed' || dockScopeState.bottomDrawerTabs.length > 0);
  const handleToggleSidePanel = useCallback(
    (targetThreadId?: string | null) => {
      if (isBottomOnlyDockLayout) {
        setBottomDrawerVisibility(dockScopeKeyRef.current, (prev) =>
          prev === 'open' ? 'peek-strip' : 'open'
        );
        return;
      }
      if (targetThreadId && workModeRef.current === 'chat' && threadSurfaceRef.current === 'thread') {
        const targetScope = resolveDockScopeKey('chat', targetThreadId);
        setDockScopeVisible(targetScope, (prev) => !prev);
        return;
      }
      setRightDockVisible((v) => !v);
    },
    [isBottomOnlyDockLayout, setRightDockVisible]
  );
  useEffect(() => {
    const onToggleDock = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string } | undefined>).detail;
      handleToggleSidePanel(detail?.threadId ?? null);
    };
    window.addEventListener('kite:toggle-right-dock', onToggleDock);
    return () => window.removeEventListener('kite:toggle-right-dock', onToggleDock);
  }, [handleToggleSidePanel]);
  const isThreadHeaderManagingDockToggle =
    workMode === 'chat' &&
    threadSurface === 'thread' &&
    !routinesOpen &&
    !campaignsOpen &&
    !marketplaceOpen &&
    !remoteWorkspaceTarget &&
    activeWorkspaceStage === 'default' &&
    visibleThreadPaneCount > 0;
  const hasBottomDrawerMounted = dockScopeState.bottomDrawerVisibility !== 'closed';
  const effectiveSeededSidebarWidthPx =
    effectiveLayoutManifest.id !== 'default'
      ? (layoutStructure.resizeOverrides.sidebarWidthPx ?? layoutStructure.proportions.sidebarWidthPx)
      : undefined;
  const workspaceShellStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (effectiveLayoutManifest.id === 'default') return undefined;
    const vars: Record<string, string> = {};
    if (typeof effectiveSeededSidebarWidthPx === 'number') {
      vars['--layout-sidebar-width'] = `${effectiveSeededSidebarWidthPx}px`;
    }
    const bottomHeightPx =
      layoutStructure.resizeOverrides.bottomDrawerHeightPx ??
      layoutStructure.bottomDrawer.heightPx ??
      layoutStructure.proportions.bottomDockHeightPx;
    if (typeof bottomHeightPx === 'number') {
      vars['--layout-bottom-height'] = `${bottomHeightPx}px`;
    }
    return Object.keys(vars).length > 0 ? (vars as React.CSSProperties) : undefined;
  }, [
    effectiveLayoutManifest.id,
    effectiveSeededSidebarWidthPx,
    layoutStructure.resizeOverrides.bottomDrawerHeightPx,
    layoutStructure.bottomDrawer.heightPx,
    layoutStructure.proportions.bottomDockHeightPx,
  ]);
  const shellOccluded =
    isUsageModalOpen ||
    isWhatsNewOpen ||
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

  return (
    <div
      className="zoom-viewport"
      data-palette={palette}
      data-theme={appearance}
    >
      <div
        className="app-frame app-frame--scaled"
        data-palette={palette}
        data-theme={appearance}
        data-active-view={activeViewAttr}
        data-work-mode={workMode}
        data-active-agent-id={activeAgentIdAttr}
        data-active-view-title={activeViewTitleAttr}
        style={{
          '--ui-scale': '1',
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

        {/* Top Frameless TitleBar */}
        <TitleBar
          title="Kite"
          activeMode={workMode}
          onModeChange={(m) => {
            setWorkMode(m);
            setSettingsOpen(false);
            setRoutinesOpen(false);
            setCampaignsOpen(false);
            setMarketplaceOpen(false);
            setRemoteWorkspaceTarget(null);
            closeWorkspaceStage();
          }}
          sidebarVisible={sidebarVisible}
          onToggleSidebar={() => setSidebarVisible((v) => !v)}
          sidebarPosition={layoutStructure.sidebarPosition}
          platform={appPlatform}
          browserVisible={
            isBottomOnlyDockLayout
              ? dockScopeState.bottomDrawerVisibility === 'open'
              : rightDockVisible
          }
          onToggleBrowser={
            isThreadHeaderManagingDockToggle ? undefined : () => handleToggleSidePanel()
          }
          dockPosition={layoutStructure.dockPosition}
          operatorVisible={operatorOpen}
          onToggleOperator={toggleOperator}
          settingsOpen={false}
          unreadCount={unreadCount}
          activeEngine={isViewingAgent ? agents.find((a) => a.id === selectedAgentId)?.engine : threads.find((t) => t.id === selectedThreadId)?.provider}
          activeSessionTitle={isViewingAgent ? agents.find((a) => a.id === selectedAgentId)?.name : threads.find((t) => t.id === selectedThreadId)?.title}
          onOpenNotifications={(rect) => {
            setIsNotificationsOpen((prev) => {
              if (prev) {
                setNotificationsAnchor(null);
                return false;
              }
              setNotificationsAnchor(rect ?? null);
              return true;
            });
          }}
          onOpenUsage={() => setIsUsageModalOpen(true)}
        />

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
            mode={workMode}
            activeThreadSurface={threadSurface}
            routinesOpen={routinesOpen}
            campaignsOpen={campaignsOpen}
            campaignsReadyCount={campaignsReadyCount}
            marketplaceOpen={marketplaceOpen}
            onOpenMarketplace={handleOpenMarketplace}
            onShowModeHome={() => {
              closeWorkspaceStage();
              handleShowModeHome();
            }}
            workspaces={workspaces}
            agents={agents}
            threads={threads}
            selectedWorkspaceId={selectedWorkspaceId}
            onSelectWorkspace={(id) => {
              closeWorkspaceStage();
              handleSelectWorkspace(id);
            }}
            selectedAgentId={selectedAgentId}
            selectedAgentThreadId={selectedAgentThreadId}
            onSelectAgent={(id) => {
              closeWorkspaceStage();
              handleSelectAgent(id);
            }}
            onSelectAgentThread={(agentId, threadId) => {
              closeWorkspaceStage();
              handleSelectAgentThread(agentId, threadId);
            }}
            selectedThreadId={selectedThreadId}
            onSelectThread={(id) => {
              closeWorkspaceStage();
              handleSelectThread(id);
            }}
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
            activeAgentNav={
              marketplaceOpen || remoteWorkspaceTarget
                ? null
                : isViewingAgent
                  ? routinesOpen
                    ? 'routines'
                    : campaignsOpen
                      ? 'campaigns'
                      : agentEditorOpen
                        ? 'templates'
                        : agentViewMode === 'hub'
                          ? agentHubTab === 'templates'
                            ? 'templates'
                            : 'hub'
                          : agentViewMode === 'groups'
                            ? 'rooms'
                            : null
                  : routinesOpen
                    ? 'routines'
                    : campaignsOpen
                      ? 'campaigns'
                      : null
            }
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
            modRuntimeData={modRuntimeData}
            onModAction={handleModAction}
            onOpenFile={handleOpenModFile}
          />

          {/* Center stage wrapped in LayoutShellComposer (100% display:contents passthrough on default). */}
          <LayoutShellComposer
            activeLayoutId={effectiveLayoutManifest.id}
            suppressed={
              routinesOpen ||
              campaignsOpen ||
              marketplaceOpen ||
              remoteWorkspaceMode === 'node-ops'
            }
            rightDockOpen={rightDockVisible}
            onToggleRightDock={() => setRightDockVisible((prev) => !prev)}
            workspaces={workspaces}
            threads={threads}
            agents={agents}
            selectedWorkspaceId={selectedWorkspaceId}
            selectedThreadId={selectedThreadId}
            workMode={workMode}
            onSelectThread={(id) => {
              closeWorkspaceStage();
              handleSelectThread(id);
            }}
            onSelectWorkspace={(id) => {
              closeWorkspaceStage();
              handleSelectWorkspace(id);
            }}
            onNewChat={handleNewGlobalChat}
          >
            <ErrorBoundary name="WorkspaceStage">
              <AppMainStage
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
          </LayoutShellComposer>

          {/* Resizable Bottom Drawer (5-Region Grid bottom-drawer area) */}
          <ErrorBoundary name="BottomDrawerHost">
            <BottomDrawerHost
              scopeKey={dockScopeKey}
              workspaceId={effectiveDockWorkspaceId}
              selectedThreadId={activeDockThreadId}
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
              modRuntimeData={modRuntimeData}
              onModAction={handleModAction}
            />
          </ErrorBoundary>

          {/* Authentic Right Tools & Browser Dock */}
          {shouldMountRightDock && (
            <ErrorBoundary name="RightDock">
              <Suspense fallback={null}>
                <RightDock
                  visible={rightDockVisible}
                  onClose={handleCloseRightDock}
                  workspaceId={effectiveDockWorkspaceId}
                  selectedThreadId={activeDockThreadId}
                  scopeKey={dockScopeKey}
                  isOccluded={shellOccluded}
                  workspaces={workspaces}
                  onSelectWorkspace={setSelectedWorkspaceId}
                  onStartAgent={handleStartAgentFromDock}
                  activeLayoutId={effectiveLayoutManifest.id}
                  seededDockRatioPct={layoutStructure.proportions.dockRatioPct}
                  layoutResizeWidthPx={layoutStructure.resizeOverrides.sideDockWidthPx}
                  modRuntimeData={modRuntimeData}
                  onModAction={handleModAction}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>

        {/* Optional Region Mod Host bottom status bar (renders null on default with no status-bar mods) */}
        <WorkspaceStatusBar
          data={modRuntimeData}
          onAction={handleModAction}
          activeLayoutName={effectiveLayoutManifest.name}
          activeLayoutId={effectiveLayoutManifest.id}
          statusBarVisibleByLayout={layoutStructure.statusBar === 'visible'}
          workspaceId={effectiveModWorkspaceId}
          effectiveMode={effectiveModMode}
        />

        {/* Auxiliary Dialogs & Modals */}
        <AppModals
          isCommandPaletteOpen={isCommandPaletteOpen}
          onCloseCommandPalette={() => setIsCommandPaletteOpen(false)}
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
          onCloseUsageModal={() => setIsUsageModalOpen(false)}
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
          isWhatsNewOpen={isWhatsNewOpen}
          onCloseWhatsNew={() => setIsWhatsNewOpen(false)}
          isArchivedChatsOpen={isArchivedChatsOpen}
          onCloseArchivedChats={() => setIsArchivedChatsOpen(false)}
          onRestoredArchivedChat={async (threadId) => {
            setThreadSurface('thread');
            setWorkMode('chat');
            setRoutinesOpen(false);
            setCampaignsOpen(false);
            setMarketplaceOpen(false);
            setRemoteWorkspaceTarget(null);
            await loadThreads();
            if (threadId) {
              setSelectedThreadId(threadId);
            }
          }}
          isSshModalOpen={isSshModalOpen}
          onCloseSshModal={() => setIsSshModalOpen(false)}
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
              onOpenWhatsNew={() => setIsWhatsNewOpen(true)}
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
          onClose={() => {
            setIsNotificationsOpen(false);
            setNotificationsAnchor(null);
          }}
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

        {/* Floating Argos Voice & Operations Orb */}
        {(operatorOpen || isVoiceSessionRunning || companionBarOpen) && (
          <Suspense fallback={null}>
            <ZedStripHost
              workspaceId={selectedWorkspaceId}
              companionOpen={companionBarOpen}
              call={{
                ...zedCallState,
                isActive: operatorOpen,
                muted: voiceSession.micMuted,
                speakerMuted: voiceSession.speakerMuted,
              }}
              onToggleMute={() => voiceSessionStore.toggleMicMuted()}
              onToggleSpeaker={() => voiceSessionStore.toggleSpeakerMuted()}
              onEndCall={() => setOperatorOpen(false)}
              onOpenSettingsZed={() => {
                setSettingsOpen(true);
                openSettingsTab('zed');
              }}
            />
          </Suspense>
        )}

        <ArgosStageOverlay />

        {companionBarOpen && (
          <Suspense fallback={null}>
            <ArgosCompanionBar
              open={companionBarOpen}
              onOpenChange={(nextOpen) => {
                companionBarOpenRef.current = nextOpen;
                setCompanionBarOpen(nextOpen);
                if (!nextOpen) {
                  setCompanionContextSnapshot(null);
                }
              }}
              enableGlobalHotkey={false}
              initialSnapshot={companionContextSnapshot}
              threadId={voiceSession.boundThreadId ?? activeDockThreadId}
              workspaceId={selectedWorkspaceId}
              onTransferToThread={(tid) => {
                const boundAgentId = voiceSessionStore.getSnapshot().boundAgentId;
                if (tid) {
                  if (boundAgentId) {
                    setSelectedAgentId(boundAgentId);
                    setSelectedAgentThreadId(tid);
                    setThreadSurface('agent');
                  } else {
                    setSelectedThreadId(tid);
                    setThreadSurface('thread');
                  }
                  markThreadReadIfNeeded(tid);
                } else {
                  setThreadSurface(boundAgentId ? 'agent' : 'thread');
                }
                setWorkMode('chat');
                setRoutinesOpen(false);
                setCampaignsOpen(false);
                setMarketplaceOpen(false);
                setRemoteWorkspaceTarget(null);
                companionBarOpenRef.current = false;
                setCompanionBarOpen(false);
                setCompanionContextSnapshot(null);
              }}
              onEndSession={() => {
                companionBarOpenRef.current = false;
                setCompanionBarOpen(false);
                setCompanionContextSnapshot(null);
              }}
            />
          </Suspense>
        )}

        <AppIntro open={!introDismissed} />

        {/* Ambient Sileo Toast System */}
        <Toaster
          position="bottom-right"
          theme={appearance}
          offset={{
            bottom: computeToastBottomOffset({ isVoiceSessionRunning, isStatusBarMounted }),
            right: 24,
          }}
        />
      </div>
    </div>
  );
};
