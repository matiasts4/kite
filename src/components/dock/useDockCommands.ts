import React, { useEffect, useCallback, type MutableRefObject } from 'react';
import {
  closeBrowserScopeSurfaces,
  closeInactiveBrowserSurfaces,
  getBrowserSurfaceSession,
  requestAttachBrowserSurface,
} from '../views/browser/browserSurfaceRegistry';
import {
  OPEN_RIGHT_DOCK_BROWSER_EVENT,
  consumePendingBrowserRequest,
  type OpenBrowserInDockRequest,
} from '../../lib/terminalLinkNav';
import {
  OPEN_DIFFS_EVENT,
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  peekPendingDiffPreview,
} from '../../lib/diffPreviewNav';
import {
  OPEN_RIGHT_DOCK_FILE_EVENT,
  peekPendingFilePreview,
} from '../../lib/filePreviewNav';
import {
  dispatchPanelCommand,
  isLegacyShimEventActive,
  subscribePanelCommands,
  type ResolvedPanelCommand,
} from '../../lib/panels/panelCommands';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { MOD_REGISTRY_CHANGED_EVENT, getRegisteredModById } from '../../lib/mods/modRegistry';
import type { ActiveRegionMod, ModWidgetAction } from '../../lib/mods/modTypes';
import { OPEN_MOD_TAB_EVENT } from '../mods/RegionModHost';
import { OPEN_SHOW_PANE_EVENT, subscribeShowUpdated } from '../../lib/ipc/showCanvas';
import {
  consumePendingVoiceTranscriptRequest,
  type PendingVoiceTranscriptRequest,
} from '../views/chat/VoiceTranscriptCard';
import {
  OPEN_RIGHT_DOCK_SUBAGENT_EVENT,
  consumePendingSubagentRequest,
  type OpenRightDockSubagentDetail,
} from '../../lib/subagentNav';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  consumePendingSidecarRequest,
  type OpenRightDockSidecarDetail,
} from '../../lib/sidecarNav';
import {
  runSidecarAction,
  type McpAppEntrypointDto,
  type SidecarStatusSnapshot,
} from '../../lib/ipc/pluginRuntime';
import { releaseTerminal } from '../views/terminal/terminalSessionRegistry';
import type { DockTabItem, StandardMenuTabKind } from './dockConfig';
import {
  type DockScopeKey,
  ensureDockScopeTab,
  openOrCreateDockTerminalTab,
  resolveDockScopeKey,
  updateDockScopeTabs,
  updateDockTerminalTab,
} from './dockScopeStore';

export interface UseDockCommandsParams {
  visibleRef: MutableRefObject<boolean>;
  onCloseRef: MutableRefObject<() => void>;
  effectiveScopeKeyRef: MutableRefObject<DockScopeKey>;
  effectiveWorkspaceId: string | null;
  tabsRef: MutableRefObject<DockTabItem[]>;
  activeTabIdRef: MutableRefObject<string>;
  setTabs: (updater: React.SetStateAction<DockTabItem[]>, targetScope?: DockScopeKey) => void;
  setActiveTabId: (nextTabId: string, targetScope?: DockScopeKey) => void;
  setIsFullScreen: (next: boolean | ((prev: boolean) => boolean)) => void;
  setIsNewTabMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  uiSidecarsRef: MutableRefObject<SidecarStatusSnapshot[]>;
  refreshUiSidecars: () => Promise<void>;
  setRequestedSubagentTarget: React.Dispatch<React.SetStateAction<OpenRightDockSubagentDetail | null>>;
  setLiveSubagentsCount: React.Dispatch<React.SetStateAction<number>>;
  trackedSubagentThreadIdRef: MutableRefObject<string | null>;
  lastReportedSubagentThreadRef: MutableRefObject<string | null>;
  setRequestedVoiceCallId: React.Dispatch<React.SetStateAction<string | null>>;
  setRequestedVoiceThreadId: React.Dispatch<React.SetStateAction<string | null>>;
  resolvedModAction: (action: ModWidgetAction) => void;
}

export function useDockCommands({
  visibleRef,
  onCloseRef,
  effectiveScopeKeyRef,
  effectiveWorkspaceId,
  tabsRef,
  activeTabIdRef,
  setTabs,
  setActiveTabId,
  setIsFullScreen,
  setIsNewTabMenuOpen,
  uiSidecarsRef,
  refreshUiSidecars,
  setRequestedSubagentTarget,
  setLiveSubagentsCount,
  trackedSubagentThreadIdRef,
  lastReportedSubagentThreadRef,
  setRequestedVoiceCallId,
  setRequestedVoiceThreadId,
  resolvedModAction,
}: UseDockCommandsParams) {
  useEffect(() => {
    const applyVoiceTranscriptRequest = (detail?: PendingVoiceTranscriptRequest | null) => {
      if (detail?.callId !== undefined) {
        setRequestedVoiceCallId(detail.callId ?? null);
      }
      if (detail?.threadId !== undefined) {
        setRequestedVoiceThreadId(detail.threadId ?? null);
      }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'voice-transcript')) {
          return [...prev, { id: 'voice-transcript', kind: 'voice-transcript' }];
        }
        return prev;
      });
      setActiveTabId('voice-transcript');
    };

    const handleOpenVoiceTranscript = (e: Event) => {
      const custom = e as CustomEvent<PendingVoiceTranscriptRequest>;
      consumePendingVoiceTranscriptRequest();
      applyVoiceTranscriptRequest(custom.detail);
    };

    const pending = consumePendingVoiceTranscriptRequest();
    if (pending) {
      applyVoiceTranscriptRequest(pending);
    }
    window.addEventListener('kite:open-voice-transcript', handleOpenVoiceTranscript);
    return () => window.removeEventListener('kite:open-voice-transcript', handleOpenVoiceTranscript);
  }, [setActiveTabId, setRequestedVoiceCallId, setRequestedVoiceThreadId, setTabs]);

  const handleOpenFile = useCallback(() => {
    setTabs((prev) => {
      if (!prev.some((t) => t.id === 'files')) {
        return [...prev, { id: 'files', kind: 'files' }];
      }
      return prev;
    });
    setActiveTabId('files');
  }, [setTabs, setActiveTabId]);

  useEffect(() => {
    const onLegacyOpenFile = () => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_FILE_EVENT)) return;
      handleOpenFile();
    };
    if (peekPendingFilePreview()) {
      handleOpenFile();
    }
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacyOpenFile);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacyOpenFile);
  }, [handleOpenFile]);

  useEffect(() => {
    const handleOpenTasks = () => {
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'tasks')) {
          return [...prev, { id: 'tasks', kind: 'tasks' }];
        }
        return prev;
      });
      setActiveTabId('tasks');
    };
    window.addEventListener('kite:open-right-dock-tasks', handleOpenTasks);
    return () => window.removeEventListener('kite:open-right-dock-tasks', handleOpenTasks);
  }, [setTabs, setActiveTabId]);

  const applyBrowserRequest = useCallback(
    (detail?: OpenBrowserInDockRequest) => {
      const targetThreadId = detail?.threadId ?? detail?.surface?.ownerThreadId ?? null;
      const isCodeActive = effectiveScopeKeyRef.current === 'code';
      const isAgentSurfaceReveal = Boolean(detail?.surface || detail?.surfaceId);
      const targetScope: DockScopeKey =
        targetThreadId && !(isCodeActive && isAgentSurfaceReveal)
          ? resolveDockScopeKey('chat', targetThreadId)
          : effectiveScopeKeyRef.current;

      ensureDockScopeTab(targetScope, { id: 'browser', kind: 'browser' }, { activate: true });

      if (detail?.surface || detail?.surfaceId) {
        if (targetScope === effectiveScopeKeyRef.current) {
          requestAttachBrowserSurface({
            surfaceId: detail.surfaceId,
            surface: detail.surface,
            ownerThreadId: isCodeActive ? null : targetThreadId,
            scopeKey: targetScope,
          });
        } else if (detail.surface) {
          const targetWorkspaceId = detail.workspaceId ?? effectiveWorkspaceId;
          const session = getBrowserSurfaceSession(targetWorkspaceId, targetScope);
          void session.attachSurface(detail.surface);
        }
      } else if (detail?.url) {
        const targetWorkspaceId = detail?.workspaceId ?? effectiveWorkspaceId;
        const session = getBrowserSurfaceSession(targetWorkspaceId, targetScope);
        void session.openAddress(detail.url);
      }
    },
    [effectiveScopeKeyRef, effectiveWorkspaceId]
  );

  useEffect(() => {
    const handleOpenBrowser = (e: Event) => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_BROWSER_EVENT)) return;
      const custom = e as CustomEvent<OpenBrowserInDockRequest>;
      consumePendingBrowserRequest();
      applyBrowserRequest(custom.detail);
    };

    const pendingBrowser = consumePendingBrowserRequest();
    if (pendingBrowser) {
      applyBrowserRequest(pendingBrowser);
    }

    window.addEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowser);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowser);
  }, [applyBrowserRequest]);

  const openOrFocusSidecarTab = useCallback((detail: OpenRightDockSidecarDetail) => {
    const rawId = detail.sidecarId?.trim();
    if (!rawId) return;

    const known = uiSidecarsRef.current;
    let matched = known.find(
      (s) =>
        s.namespacedId.toLowerCase() === rawId.toLowerCase() ||
        s.sidecarId.toLowerCase() === rawId.toLowerCase()
    );
    let resolvedViewPath = detail.viewPath;

    if (!matched && rawId.includes('/')) {
      const [head, ...rest] = rawId.split('/');
      const shortMatch = known.find((s) => s.sidecarId.toLowerCase() === head.toLowerCase());
      if (shortMatch) {
        matched = shortMatch;
        const prefix = `/${rest.join('/')}`;
        if (!resolvedViewPath || resolvedViewPath === '/') {
          resolvedViewPath = prefix;
        }
      }
    }

    const resolvedSidecarId = matched?.namespacedId ?? rawId;
    const defaultTabId = `sidecar:${resolvedSidecarId}`;
    const resolvedTitle =
      detail.title?.trim() ||
      matched?.views[0]?.title?.trim() ||
      matched?.displayName?.trim() ||
      null;
    const nextViewPath = resolvedViewPath ?? matched?.views[0]?.path ?? '/';

    const existingCurrent = tabsRef.current.find(
      (t) =>
        t.id === defaultTabId ||
        (t.kind === 'sidecar' &&
          matched &&
          (t.sidecarId?.toLowerCase() === matched.namespacedId.toLowerCase() ||
            t.sidecarId?.toLowerCase() === matched.sidecarId.toLowerCase()))
    );
    const targetTabId = existingCurrent?.id ?? defaultTabId;

    setTabs((prev) => {
      const existing = prev.find((t) => t.id === targetTabId);
      if (existing) {
        const updatedViewPath = resolvedViewPath ?? existing.viewPath ?? nextViewPath;
        const updatedTitle = detail.title?.trim() || existing.title || resolvedTitle;
        if (updatedViewPath === existing.viewPath && updatedTitle === existing.title) {
          return prev;
        }
        return prev.map((t) =>
          t.id === existing.id
            ? { ...t, viewPath: updatedViewPath, title: updatedTitle }
            : t
        );
      }
      return [
        ...prev,
        {
          id: defaultTabId,
          kind: 'sidecar',
          sidecarId: resolvedSidecarId,
          viewPath: nextViewPath,
          title: resolvedTitle,
        },
      ];
    });
    setActiveTabId(targetTabId);
  }, [setActiveTabId, setTabs, tabsRef, uiSidecarsRef]);

  useEffect(() => {
    const handleOpenSidecar = (e: Event) => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_SIDECAR_EVENT)) return;
      const custom = e as CustomEvent<OpenRightDockSidecarDetail>;
      consumePendingSidecarRequest();
      if (custom.detail?.sidecarId) {
        openOrFocusSidecarTab(custom.detail);
      }
    };

    const pendingSidecar = consumePendingSidecarRequest();
    if (pendingSidecar?.sidecarId) {
      openOrFocusSidecarTab(pendingSidecar);
    }

    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecar);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handleOpenSidecar);
  }, [openOrFocusSidecarTab]);

  useEffect(() => {
    const handleOpenDiffs = () => {
      if (isLegacyShimEventActive(OPEN_RIGHT_DOCK_DIFFS_EVENT)) return;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'diffs')) {
          return [...prev, { id: 'diffs', kind: 'diffs' }];
        }
        return prev;
      });
      setActiveTabId('diffs');
    };
    if (peekPendingDiffPreview()) {
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'diffs')) {
          return [...prev, { id: 'diffs', kind: 'diffs' }];
        }
        return prev;
      });
      setActiveTabId('diffs');
    }
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleOpenDiffs);
    window.addEventListener(OPEN_DIFFS_EVENT, handleOpenDiffs);
    return () => {
      window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleOpenDiffs);
      window.removeEventListener(OPEN_DIFFS_EVENT, handleOpenDiffs);
    };
  }, [setTabs, setActiveTabId]);

  useEffect(() => {
    const handleOpenAgents = (e?: Event) => {
      const custom = e as CustomEvent<OpenRightDockSubagentDetail> | undefined;
      const pending = consumePendingSubagentRequest();
      const target = custom?.detail ?? pending ?? null;
      if (target) {
        setRequestedSubagentTarget(target);
      }
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'agents')) {
          return [{ id: 'agents', kind: 'agents' }, ...prev];
        }
        return prev;
      });
      setActiveTabId('agents');
    };

    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'diffs',
          region: 'right-dock',
          source: 'shortcut',
        });
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'agents',
          region: 'right-dock',
          source: 'shortcut',
        });
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 't' || e.key === 'T')) {
        const isLinux =
          typeof navigator !== 'undefined' &&
          /linux/i.test(navigator.platform || navigator.userAgent || '');
        if (isLinux) return;
        e.preventDefault();
        dispatchPanelCommand({
          type: 'panel.open',
          panelId: 'terminal',
          region: 'right-dock',
          source: 'shortcut',
        });
      }
    };
    const handleSubagentCount = (e: Event) => {
      const custom = e as CustomEvent<{ threadId?: string; count?: number }>;
      const incomingThreadId = custom.detail?.threadId;
      if (incomingThreadId && incomingThreadId !== trackedSubagentThreadIdRef.current) {
        return;
      }
      if (typeof custom.detail?.count === 'number') {
        lastReportedSubagentThreadRef.current =
          incomingThreadId ?? trackedSubagentThreadIdRef.current;
        setLiveSubagentsCount(Math.max(0, custom.detail.count));
      }
    };

    const pendingOnMount = consumePendingSubagentRequest();
    if (pendingOnMount) {
      setRequestedSubagentTarget(pendingOnMount);
      setTabs((prev) => {
        if (!prev.some((t) => t.id === 'agents')) {
          return [{ id: 'agents', kind: 'agents' }, ...prev];
        }
        return prev;
      });
      setActiveTabId('agents');
    }

    function handleOpenSubagent(e: Event) {
      handleOpenAgents(e);
    }

    window.addEventListener('keydown', handleGlobalShortcuts);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagent);
    window.addEventListener('kite:subagent-activity-count', handleSubagentCount);
    return () => {
      window.removeEventListener('keydown', handleGlobalShortcuts);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagent);
      window.removeEventListener('kite:subagent-activity-count', handleSubagentCount);
    };
  }, [lastReportedSubagentThreadRef, setActiveTabId, setLiveSubagentsCount, setRequestedSubagentTarget, setTabs, trackedSubagentThreadIdRef]);

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const currentTabs = tabsRef.current;
      const closingTab = currentTabs.find((t) => t.id === tabId);
      const targetSidecarId =
        closingTab?.kind === 'sidecar' && closingTab.sidecarId
          ? closingTab.sidecarId
          : null;
      const shouldStopSidecar =
        targetSidecarId !== null &&
        !currentTabs.some(
          (t) =>
            t.id !== tabId &&
            t.kind === 'sidecar' &&
            t.sidecarId === targetSidecarId
        );

      updateDockScopeTabs(effectiveScopeKeyRef.current, (prev, prevActiveId) => {
        const tabIndex = prev.findIndex((t) => t.id === tabId);
        if (tabIndex === -1) return { tabs: prev, activeTabId: prevActiveId };
        const next = prev.filter((t) => t.id !== tabId);
        let nextActiveId = prevActiveId;
        if (prevActiveId === tabId) {
          const fallbackIdx = Math.max(0, tabIndex - 1);
          const fallbackTab = next[fallbackIdx] || next[0];
          if (fallbackTab) nextActiveId = fallbackTab.id;
        }
        return { tabs: next, activeTabId: nextActiveId };
      });
      if (closingTab?.kind === 'terminal' && closingTab.terminalSessionId) {
        releaseTerminal(closingTab.terminalSessionId);
      }
      if (tabId === 'browser') {
        const closingScope = effectiveScopeKeyRef.current;
        void closeBrowserScopeSurfaces(effectiveWorkspaceId, closingScope);
        if (closingScope === 'code') {
          void closeInactiveBrowserSurfaces(effectiveWorkspaceId);
        }
      }
      if (shouldStopSidecar && targetSidecarId) {
        void runSidecarAction(targetSidecarId, 'stop', {
          workspaceId: effectiveWorkspaceId,
        })
          .then(() => {
            void refreshUiSidecars();
          })
          .catch((err) => {
            console.warn(`[RightDock] Failed to stop closed sidecar ${targetSidecarId}:`, err);
          });
      }
    },
    [effectiveScopeKeyRef, effectiveWorkspaceId, refreshUiSidecars, tabsRef]
  );

  useEffect(() => {
    const resolveTargetTabId = (cmd: Exclude<ResolvedPanelCommand, { type: 'dock.toggle' }>) => {
      if (cmd.tabId) return cmd.tabId;
      return cmd.definition.id;
    };

    const openOrFocusFromCommand = (
      cmd: Exclude<ResolvedPanelCommand, { type: 'dock.toggle' | 'panel.close' }>
    ) => {
      const def = cmd.definition;
      const payload = cmd.payload;

      if (def.id === 'browser') {
        const pending = consumePendingBrowserRequest();
        const detail = (pending ?? payload) as OpenBrowserInDockRequest | undefined;
        applyBrowserRequest(detail);
        return;
      }

      if (def.id === 'sidecar') {
        const pending = consumePendingSidecarRequest();
        const detail = (pending ?? payload) as OpenRightDockSidecarDetail | undefined;
        if (detail?.sidecarId) {
          openOrFocusSidecarTab(detail);
          return;
        }
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
        }
        return;
      }

      if (def.id === 'agents') {
        if (payload && typeof payload.threadId === 'string') {
          setRequestedSubagentTarget(payload as unknown as OpenRightDockSubagentDetail);
        }
        setTabs((prev) => {
          if (!prev.some((t) => t.id === 'agents')) {
            return [{ id: 'agents', kind: 'agents' }, ...prev];
          }
          return prev;
        });
        setActiveTabId('agents');
        return;
      }

      if (def.id === 'voice-transcript') {
        if (payload) {
          if (payload.callId !== undefined) {
            setRequestedVoiceCallId((payload.callId as string | null) ?? null);
          }
          if (payload.threadId !== undefined) {
            setRequestedVoiceThreadId((payload.threadId as string | null) ?? null);
          }
        }
      }

      if (def.id === 'mcp-app') {
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
        }
        return;
      }

      if (def.id === 'terminal') {
        if (cmd.tabId && tabsRef.current.some((t) => t.id === cmd.tabId)) {
          setActiveTabId(cmd.tabId);
          return;
        }
        const alwaysCreate =
          cmd.type === 'panel.open' &&
          cmd.source !== 'shortcut' &&
          payload?.alwaysCreate !== false;
        openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, {
          alwaysCreate,
          engine: typeof payload?.engine === 'string' ? payload.engine : undefined,
          title: typeof payload?.title === 'string' ? payload.title : undefined,
        });
        return;
      }

      const tabId = def.id;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [...prev, { id: tabId, kind: def.kind }];
        }
        return prev;
      });
      setActiveTabId(tabId);
    };

    return subscribePanelCommands((cmd) => {
      if (cmd.region !== 'right-dock') return;

      if (cmd.type === 'dock.toggle') {
        if (cmd.visible === false || (cmd.visible === undefined && visibleRef.current)) {
          onCloseRef.current?.();
        }
        return;
      }

      const targetTabId = resolveTargetTabId(cmd);

      if (cmd.type === 'panel.close') {
        if (!cmd.definition.pinned && cmd.definition.closable !== false) {
          handleCloseTab(targetTabId);
        }
        return;
      }

      if (cmd.type === 'panel.toggle') {
        if (cmd.definition.id === 'terminal' && !cmd.tabId) {
          const active = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
          if (active?.kind === 'terminal') {
            handleCloseTab(active.id);
            return;
          }
          openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, { alwaysCreate: false });
          return;
        }
        const isOpenAndActive =
          tabsRef.current.some((t) => t.id === targetTabId) &&
          activeTabIdRef.current === targetTabId;
        if (isOpenAndActive && !cmd.definition.pinned && cmd.definition.closable !== false) {
          handleCloseTab(targetTabId);
          return;
        }
        openOrFocusFromCommand(cmd);
        return;
      }

      if (cmd.type === 'panel.focus') {
        if (tabsRef.current.some((t) => t.id === targetTabId)) {
          setActiveTabId(targetTabId);
          return;
        }
        openOrFocusFromCommand(cmd);
        return;
      }

      openOrFocusFromCommand(cmd);
    });
  }, [
    activeTabIdRef,
    applyBrowserRequest,
    effectiveScopeKeyRef,
    handleCloseTab,
    onCloseRef,
    openOrFocusSidecarTab,
    setActiveTabId,
    setRequestedSubagentTarget,
    setRequestedVoiceCallId,
    setRequestedVoiceThreadId,
    setTabs,
    tabsRef,
    visibleRef,
  ]);

  const handleRenameTerminalTab = useCallback((tabId: string, nextTitle: string) => {
    updateDockTerminalTab(effectiveScopeKeyRef.current, tabId, { title: nextTitle });
  }, [effectiveScopeKeyRef]);

  const handleChangeTerminalEngine = useCallback(
    (tabId: string, currentSessionId: string, nextEngine: string) => {
      const trimmed = nextEngine.trim();
      if (!trimmed) return;
      releaseTerminal(currentSessionId);
      const nextSessionId = `dock-term-${
        typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      }`;
      updateDockTerminalTab(effectiveScopeKeyRef.current, tabId, {
        terminalEngine: trimmed,
        terminalSessionId: nextSessionId,
      });
    },
    [effectiveScopeKeyRef]
  );

  const handleNewTerminalTab = useCallback(() => {
    openOrCreateDockTerminalTab(effectiveScopeKeyRef.current, { alwaysCreate: true });
  }, [effectiveScopeKeyRef]);

  const handleOpenStandardTab = useCallback((kind: StandardMenuTabKind) => {
    dispatchPanelCommand({
      type: 'panel.open',
      panelId: kind,
      region: 'right-dock',
      source: 'new-tab-menu',
    });
    setIsNewTabMenuOpen(false);
  }, [setIsNewTabMenuOpen]);

  const handleOpenSidecarTab = useCallback(
    (sidecar: SidecarStatusSnapshot) => {
      openOrFocusSidecarTab({
        sidecarId: sidecar.namespacedId || sidecar.sidecarId,
        viewPath: sidecar.views[0]?.path ?? '/',
        title: sidecar.views[0]?.title?.trim() || sidecar.displayName || sidecar.sidecarId,
        workspaceId: effectiveWorkspaceId,
      });
      setIsNewTabMenuOpen(false);
    },
    [effectiveWorkspaceId, openOrFocusSidecarTab, setIsNewTabMenuOpen]
  );

  const handleOpenMcpAppTab = useCallback(
    (entry: McpAppEntrypointDto) => {
      const tabId = `mcp-app:${entry.serverName}:${entry.toolName}`;
      const tabTitle = entry.title?.trim() || entry.toolName;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [
            ...prev,
            {
              id: tabId,
              kind: 'mcp-app',
              title: tabTitle,
              mcpAppSpec: {
                serverName: entry.serverName,
                toolName: entry.toolName,
                resourceUri: entry.resourceUri,
                title: tabTitle,
              },
            },
          ];
        }
        return prev;
      });
      setActiveTabId(tabId);
      setIsNewTabMenuOpen(false);
    },
    [setActiveTabId, setIsNewTabMenuOpen, setTabs]
  );

  const handleOpenModTab = useCallback((entry: ActiveRegionMod) => {
    const tabId = `mod:${entry.manifest.id}`;
    setTabs((prev) => {
      if (!prev.some((t) => t.id === tabId)) {
        return [
          ...prev,
          {
            id: tabId,
            kind: 'mod',
            modId: entry.manifest.id,
            title: entry.manifest.name,
          },
        ];
      }
      return prev;
    });
    setActiveTabId(tabId);
    setIsNewTabMenuOpen(false);
  }, [setActiveTabId, setIsNewTabMenuOpen, setTabs]);

  const handleExploreMods = useCallback(() => {
    setIsNewTabMenuOpen(false);
    try {
      localStorage.setItem('kite.settingsTab', 'layouts-mods');
      localStorage.setItem('kite.gallery.initialPillar', 'mods');
      localStorage.setItem('kite.gallery.initialSubTab', 'gallery');
    } catch {
      // localStorage may be unavailable; the dispatched settings intent still routes cleanly.
    }
    dispatchModIntent('settings.open:customizations', {
      explicitUserGesture: true,
      sourceModId: 'dock-new-tab-menu',
      onLegacyAction: resolvedModAction,
    });
  }, [resolvedModAction, setIsNewTabMenuOpen]);

  useEffect(() => {
    const onOpenModRequest = (event: Event) => {
      const modId = (event as CustomEvent<{ modId?: string } | undefined>).detail?.modId?.trim();
      if (!modId) return;
      const entry = getRegisteredModById(modId);
      if (!entry) return;
      const tabId = `mod:${entry.manifest.id}`;
      setTabs((prev) => {
        if (!prev.some((t) => t.id === tabId)) {
          return [
            ...prev,
            {
              id: tabId,
              kind: 'mod',
              modId: entry.manifest.id,
              title: entry.manifest.name,
            },
          ];
        }
        return prev;
      });
      setActiveTabId(tabId);
    };

    const onModRegistryChanged = () => {
      updateDockScopeTabs(effectiveScopeKeyRef.current, (prev, prevActiveId) => {
        const next = prev.filter(
          (tab) => tab.kind !== 'mod' || (Boolean(tab.modId) && Boolean(getRegisteredModById(tab.modId!)))
        );
        if (next.length === prev.length) return { tabs: prev, activeTabId: prevActiveId };
        const nextActive = next.some((tab) => tab.id === prevActiveId)
          ? prevActiveId
          : (next[0]?.id ?? 'agents');
        return { tabs: next, activeTabId: nextActive };
      });
    };

    window.addEventListener(OPEN_MOD_TAB_EVENT, onOpenModRequest);
    window.addEventListener(MOD_REGISTRY_CHANGED_EVENT, onModRegistryChanged);
    return () => {
      window.removeEventListener(OPEN_MOD_TAB_EVENT, onOpenModRequest);
      window.removeEventListener(MOD_REGISTRY_CHANGED_EVENT, onModRegistryChanged);
    };
  }, [effectiveScopeKeyRef, setTabs, setActiveTabId]);

  useEffect(() => {
    const openShowTabForScope = (targetThreadId?: string | null, zoomed?: boolean) => {
      const targetScope: DockScopeKey =
        targetThreadId && targetThreadId !== 'default'
          ? resolveDockScopeKey('chat', targetThreadId)
          : effectiveScopeKeyRef.current;
      ensureDockScopeTab(targetScope, { id: 'show', kind: 'show' }, { activate: true });
      if (targetScope === effectiveScopeKeyRef.current) {
        if (zoomed) {
          setIsFullScreen(true);
        }
        dispatchPanelCommand({
          type: 'dock.toggle',
          visible: true,
          region: 'right-dock',
          source: 'show-canvas',
        });
      }
    };

    const onOpenShowPane = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string; pane?: string } | undefined>).detail;
      openShowTabForScope(detail?.threadId ?? null, false);
    };

    window.addEventListener(OPEN_SHOW_PANE_EVENT, onOpenShowPane);
    const unlisten = subscribeShowUpdated((payload) => {
      const isUpsert =
        payload.action === 'upsert' ||
        payload.action === 'created' ||
        payload.action === 'updated';
      if (!isUpsert) return;
      if (payload.placement === 'browser' && payload.browserUrl) {
        applyBrowserRequest({
          threadId: payload.threadId,
          url: payload.browserUrl,
        });
        dispatchPanelCommand({
          type: 'dock.toggle',
          visible: true,
          region: 'right-dock',
          source: 'show-canvas',
        });
        return;
      }
      openShowTabForScope(payload.threadId, payload.placement === 'zoomed');
    });

    return () => {
      window.removeEventListener(OPEN_SHOW_PANE_EVENT, onOpenShowPane);
      unlisten();
    };
  }, [applyBrowserRequest, effectiveScopeKeyRef, setIsFullScreen]);

  return {
    applyBrowserRequest,
    handleCloseTab,
    handleRenameTerminalTab,
    handleChangeTerminalEngine,
    handleNewTerminalTab,
    handleOpenStandardTab,
    handleOpenSidecarTab,
    handleOpenMcpAppTab,
    handleOpenModTab,
    handleExploreMods,
  };
}
