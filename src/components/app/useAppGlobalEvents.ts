import { useEffect, useRef } from 'react';
import type React from 'react';
import { listen } from '@tauri-apps/api/event';
import { OPEN_SETTINGS_EVENT, openSettingsTab } from '../../lib/settingsNav';
import { OPEN_RIGHT_DOCK_BROWSER_EVENT, openBrowserInRightDock } from '../../lib/terminalLinkNav';
import { openSidecarInRightDock } from '../../lib/sidecarNav';
import {
  type DockScopeKey,
  ensureDockScopeTab,
  navigateToTerminalTarget,
  openOrCreateDockTerminalTab,
  resolveDockScopeKey,
  subscribeDockScopeRemovals,
} from '../dock/dockScopeStore';
import { collectTerminalSessionIds } from '../dock/dockConfig';
import { releaseTerminal } from '../views/terminal/terminalSessionRegistry';
import { getBrowserSurfaceSession } from '../views/browser/browserSurfaceRegistry';
import { subscriptionQuotaManager } from '../../lib/quota/quotaManager';
import {
  canonicalQuotaProviderId,
  collectExhaustedModelWindows,
  disarmRecoveredQuotaAlerts,
  quotaAlertWindowKey,
  tryArmQuotaWindowAlert,
  tryArmRuntimeUsageLimitAlert,
} from '../../lib/quota/modelQuota';
import { PROVIDER_LABELS, type ProviderQuotaStatus } from '../../lib/quota/types';
import {
  OPEN_RIGHT_DOCK_SUBAGENT_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../lib/subagentNav';
import { sendUiAck, type UiBusRequestPayload } from '../../lib/operator/executor/ui-bus';
import { registerToastNavigator, toast } from '../../lib/toast';
import { closeResidualProviderProcesses, invokeCommand } from '../../lib/ipc';
import { isEphemeralDraftId } from '../../lib/ephemeralDraft';
import { accountVaultStore } from '../../lib/accounts/accountVaultStore';
import { voiceSessionStore } from '../../lib/operator/voice/voiceSessionStore';
import { voiceTurnArbitrator } from '../../lib/operator/voice/turnArbitrator';
import { ttsNarrator } from '../../lib/operator/ttsNarrator';
import { normalizeForVoiceSpeech } from '../../lib/operator/voice/speechProsody';
import { loadOperatorConfig } from '../../lib/operator/operatorConfig';
import { translate } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import type { WorkMode } from '../Sidebar';
import type { AgentViewMode } from '../views/AgentsView';
import type {
  AgentProfile,
  AutoSwitchExecutedEvent,
  AutoSwitchStatusEvent,
  BrowserSurfaceView,
  PendingAutoSwitchConfirmation,
} from '../../types';

export interface UseAppGlobalEventsOptions {
  setWorkMode: (mode: WorkMode) => void;
  setThreadSurface?: (surface: 'thread' | 'agent') => void;
  setSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setRoutinesOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedWorkspaceId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedAgentId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedAgentThreadId?: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedThreadId: React.Dispatch<React.SetStateAction<string | null>>;
  setAgentViewMode?: React.Dispatch<React.SetStateAction<AgentViewMode>>;
  onMarkThreadRead?: (threadId: string) => void;
  setRightDockVisible: React.Dispatch<React.SetStateAction<boolean>>;
  activeDockScopeKey?: DockScopeKey;
  setIsCommandPaletteOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  onAddWorkspace?: (targetThreadId?: string) => Promise<void> | void;
  loadBootstrap: () => Promise<void>;
  loadThreads: () => Promise<void>;
  setAgents: React.Dispatch<React.SetStateAction<AgentProfile[]>>;
  selectedAgentId: string | null;
  threads?: Array<{ id: string; profileId?: string | null; agentId?: string | null }>;
}

export function useAppGlobalEvents({
  setWorkMode,
  setThreadSurface,
  setSettingsOpen,
  setRoutinesOpen,
  setSelectedWorkspaceId,
  setSelectedAgentId,
  setSelectedAgentThreadId,
  setSelectedThreadId,
  setAgentViewMode,
  onMarkThreadRead,
  setRightDockVisible,
  activeDockScopeKey,
  setIsCommandPaletteOpen,
  onAddWorkspace,
  loadBootstrap,
  loadThreads,
  setAgents,
  selectedAgentId,
  threads,
}: UseAppGlobalEventsOptions): void {
  const activeDockScopeKeyRef = useRef<DockScopeKey | undefined>(activeDockScopeKey);
  activeDockScopeKeyRef.current = activeDockScopeKey;
  const onMarkThreadReadRef = useRef(onMarkThreadRead);
  onMarkThreadReadRef.current = onMarkThreadRead;
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const setThreadSurfaceRef = useRef(setThreadSurface);
  setThreadSurfaceRef.current = setThreadSurface;
  useEffect(() => {
    return subscribeDockScopeRemovals((_scopeKey, removedState, reason) => {
      if (reason !== 'lru') return;
      const sids = new Set([
        ...collectTerminalSessionIds(removedState.tabs),
        ...collectTerminalSessionIds(removedState.bottomDrawerTabs),
      ]);
      for (const sid of sids) {
        releaseTerminal(sid);
      }
    });
  }, []);

  useEffect(() => {
    const openSettings = () => setSettingsOpen(true);
    window.addEventListener(OPEN_SETTINGS_EVENT, openSettings);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, openSettings);
  }, [setSettingsOpen]);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    let tauriMinimized = false;
    const applyWindowState = (focusedOverride?: boolean) => {
      const hidden = document.visibilityState === 'hidden' || tauriMinimized;
      const focused =
        focusedOverride !== undefined
          ? focusedOverride
          : typeof document.hasFocus === 'function'
            ? document.hasFocus()
            : true;
      const nextState = hidden ? 'minimized' : focused ? 'focused' : 'blurred';
      if (document.documentElement.getAttribute('data-window-state') !== nextState) {
        document.documentElement.setAttribute('data-window-state', nextState);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') tauriMinimized = false;
      applyWindowState();
    };
    const onFocus = () => {
      tauriMinimized = false;
      applyWindowState(true);
    };
    const onBlur = () => applyWindowState(false);

    applyWindowState();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);

    let unlistenTauri: (() => void) | undefined;
    let cancelled = false;
    const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
    if (host.__TAURI_INTERNALS__ || host.__TAURI__) {
      void listen<{ minimized?: boolean; focused?: boolean }>('kite:window-state', (ev) => {
        if (cancelled) return;
        tauriMinimized = Boolean(ev.payload?.minimized);
        applyWindowState(ev.payload?.focused);
      })
        .then((stop) => {
          if (cancelled) stop();
          else unlistenTauri = stop;
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      unlistenTauri?.();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    return registerToastNavigator({
      onNavigateAgent: (id) => {
        setSelectedAgentId(id);
        setAgentViewMode?.('chats');
        setWorkMode('agent');
        setSettingsOpen(false);
        setRoutinesOpen(false);
      },
      onNavigateThread: (threadId, agentId) => {
        if (agentId) {
          setSelectedAgentId(agentId);
          setAgentViewMode?.('chats');
          if (setSelectedAgentThreadId) {
            setSelectedAgentThreadId(threadId);
          } else {
            setSelectedThreadId(threadId);
          }
          setWorkMode('agent');
        } else {
          setThreadSurface?.('thread');
          setWorkMode('chat');
          setSelectedThreadId(threadId);
        }
        if (threadId) {
          onMarkThreadReadRef.current?.(threadId);
        }
        setSettingsOpen(false);
        setRoutinesOpen(false);
      },
      onNavigateTerminal: (sessionId, workspaceId) => {
        navigateToTerminalTarget(sessionId, workspaceId, {
          setSelectedWorkspaceId,
          setThreadSurface,
          setSelectedThreadId,
          setWorkMode,
        });
        setSettingsOpen(false);
        setRoutinesOpen(false);
      },
      onNavigateMode: (m) => {
        setWorkMode(m);
        setSettingsOpen(false);
        setRoutinesOpen(false);
      },
    });
  }, [
    setSelectedAgentId,
    setSelectedAgentThreadId,
    setSelectedThreadId,
    setSelectedWorkspaceId,
    setAgentViewMode,
    setWorkMode,
    setThreadSurface,
    setSettingsOpen,
    setRoutinesOpen,
  ]);

  useEffect(() => {
    let cancelled = false;
    let selectThreadSeq = 0;

    const readThreadAgentId = (
      thread: { profileId?: string | null; agentId?: string | null } | null | undefined,
    ): string | undefined => {
      if (!thread) return undefined;
      const profileId = typeof thread.profileId === 'string' ? thread.profileId.trim() : '';
      if (profileId) return profileId;
      const agentId = typeof thread.agentId === 'string' ? thread.agentId.trim() : '';
      return agentId || undefined;
    };

    const handleNavigate = (e: Event) => {
      const custom = e as CustomEvent<WorkMode | { mode?: string }>;
      const raw =
        typeof custom.detail === 'string' ? custom.detail : custom.detail?.mode;
      // Operator view modes use surface names (agents/threads); the app uses its own.
      const modeAlias: Record<string, WorkMode> = {
        agents: 'agent',
        agent: 'agent',
        threads: 'chat',
        chat: 'chat',
        code: 'code',
      };
      const nextMode = raw ? modeAlias[raw] : undefined;
      if (nextMode) {
        if (nextMode === 'chat') {
          setThreadSurface?.('thread');
        }
        setWorkMode(nextMode);
        setSettingsOpen(false);
      }
    };

    const handleSelectWorkspace = (e: Event) => {
      const custom = e as CustomEvent<string | { workspaceId?: string }>;
      const workspaceId =
        typeof custom.detail === 'string' ? custom.detail : custom.detail?.workspaceId;
      if (workspaceId) {
        setSelectedWorkspaceId(workspaceId);
      }
    };

    const handleSelectThread = (e: Event) => {
      const custom = e as CustomEvent<
        | string
        | {
            threadId?: string;
            mode?: WorkMode;
            agentId?: string;
            passive?: boolean;
            preferAgentMode?: boolean;
          }
      >;
      const detail = custom.detail;
      const threadId = typeof detail === 'string' ? detail : detail?.threadId;
      const targetAgentId =
        typeof detail === 'object' && typeof detail?.agentId === 'string'
          ? detail.agentId.trim() || undefined
          : undefined;
      const passive = typeof detail === 'object' && Boolean(detail?.passive);
      const preferAgentMode = typeof detail === 'object' && Boolean(detail?.preferAgentMode);
      const explicitMode = typeof detail === 'object' ? detail?.mode : undefined;
      const seq = ++selectThreadSeq;

      const applySelection = (resolvedAgentId?: string) => {
        const targetMode: WorkMode = explicitMode ?? (resolvedAgentId ? 'agent' : 'chat');
        if (resolvedAgentId && targetMode === 'agent') {
          setSelectedAgentId(resolvedAgentId);
          setAgentViewMode?.('chats');
          if (threadId) {
            if (setSelectedAgentThreadId) {
              setSelectedAgentThreadId(threadId);
            } else {
              setSelectedThreadId(threadId);
            }
            if (!passive) {
              onMarkThreadReadRef.current?.(threadId);
            }
          }
          setWorkMode('agent');
          setSettingsOpen(false);
          setRoutinesOpen(false);
          return;
        }
        if (resolvedAgentId) {
          setSelectedAgentId(resolvedAgentId);
          setAgentViewMode?.('chats');
        }
        if (threadId || resolvedAgentId) {
          if (threadId) {
            setSelectedThreadId(threadId);
            if (!passive) {
              onMarkThreadReadRef.current?.(threadId);
            }
          }
          if (targetMode === 'chat' && !resolvedAgentId) {
            setThreadSurfaceRef.current?.('thread');
          }
          setWorkMode(targetMode);
          setSettingsOpen(false);
          setRoutinesOpen(false);
        }
      };

      if (preferAgentMode && !targetAgentId && threadId) {
        const inMemory = threadsRef.current?.find((t) => t.id === threadId);
        const inlineAgentId = readThreadAgentId(inMemory);
        if (inlineAgentId) {
          applySelection(inlineAgentId);
          return;
        }
        if (threadId === 'draft' || isEphemeralDraftId(threadId)) {
          applySelection(undefined);
          return;
        }
        void (async () => {
          let resolvedAgentId: string | undefined;
          try {
            const loaded = await invokeCommand<{
              profileId?: string | null;
              agentId?: string | null;
            } | null>('load_chat_thread', {
              supportedSchemaVersion: 1,
              threadId,
            });
            resolvedAgentId = readThreadAgentId(loaded);
          } catch (err) {
            console.warn('[useAppGlobalEvents] Failed to resolve thread agentId:', err);
          }
          if (cancelled || selectThreadSeq !== seq) return;
          applySelection(resolvedAgentId);
        })();
        return;
      }

      applySelection(targetAgentId);
    };

    const handleMarkThreadReadEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ threadId?: string } | undefined>).detail;
      const threadId = typeof detail?.threadId === 'string' ? detail.threadId.trim() : '';
      if (threadId) {
        onMarkThreadReadRef.current?.(threadId);
      }
    };

    const handleOpenFilePreview = (e: Event) => {
      const custom = e as CustomEvent<{ workspaceId?: string | null }>;
      setRightDockVisible(true);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };

    const handleOpenBrowserInDock = (e: Event) => {
      const custom = e as CustomEvent<{
        workspaceId?: string | null;
        url?: string;
        threadId?: string | null;
        surface?: BrowserSurfaceView;
      }>;
      const targetThreadId =
        custom.detail?.threadId ?? custom.detail?.surface?.ownerThreadId ?? null;
      if (
        targetThreadId &&
        activeDockScopeKeyRef.current &&
        activeDockScopeKeyRef.current.startsWith('thread:')
      ) {
        const targetScope = resolveDockScopeKey('chat', targetThreadId);
        if (targetScope !== activeDockScopeKeyRef.current) {
          ensureDockScopeTab(
            targetScope,
            { id: 'browser', kind: 'browser' },
            { activate: true, openDock: true }
          );
          if (custom.detail?.surface) {
            const session = getBrowserSurfaceSession(
              custom.detail.workspaceId ?? null,
              targetScope
            );
            void session.attachSurface(custom.detail.surface);
          }
          return;
        }
      }
      setRightDockVisible(true);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };

    const handleOpenSubagentInDock = (e: Event) => {
      const custom = e as CustomEvent<OpenRightDockSubagentDetail>;
      setRightDockVisible(true);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };

    const handleOpenVoiceTranscriptInDock = () => {
      setRightDockVisible(true);
    };

    const handleOpenDiffsInDock = (e: Event) => {
      const custom = e as CustomEvent<{ workspaceId?: string | null }>;
      setRightDockVisible(true);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };

    const handleDockShortcutKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        setRightDockVisible(true);
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 't' || e.key === 'T')) {
        const isLinux =
          typeof navigator !== 'undefined' &&
          /linux/i.test(navigator.platform || navigator.userAgent || '');
        if (isLinux) return;
        e.preventDefault();
        const targetScope = activeDockScopeKeyRef.current ?? 'code';
        openOrCreateDockTerminalTab(targetScope, { alwaysCreate: false, openDock: true });
        setRightDockVisible(true);
      }
    };

    const handleSpawnAgentTerminal = (e: Event) => {
      const custom = e as CustomEvent<{ workspaceId?: string | null }>;
      setWorkMode('code');
      setSettingsOpen(false);
      setRoutinesOpen(false);
      if (custom.detail?.workspaceId) {
        setSelectedWorkspaceId(custom.detail.workspaceId);
      }
    };

    const handleOpRequest = (e: Event) => {
      const custom = e as CustomEvent<UiBusRequestPayload>;
      if (!custom.detail) return;
      if (custom.detail.kind === 'navigate') {
        const targetMode = custom.detail.payload?.mode as WorkMode;
        if (targetMode && ['agent', 'code', 'chat'].includes(targetMode)) {
          setWorkMode(targetMode);
          setSettingsOpen(false);
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: true,
            data: { mode: targetMode },
          });
        } else {
          sendUiAck({
            reqId: custom.detail.reqId,
            ok: false,
            reason: `Invalid mode: ${targetMode}`,
          });
        }
      }
    };

    const handleAddWorkspaceEvent = (e: Event) => {
      if (onAddWorkspace) {
        const custom = e as CustomEvent<{ threadId?: string } | undefined>;
        void onAddWorkspace(
          typeof custom.detail?.threadId === 'string' ? custom.detail.threadId : undefined
        );
      }
    };

    const handleOpenCommandPalette = () => {
      if (setIsCommandPaletteOpen) {
        setIsCommandPaletteOpen(true);
      }
    };

    window.addEventListener('kite:navigate-mode', handleNavigate);
    window.addEventListener('kite:select-workspace', handleSelectWorkspace);
    window.addEventListener('kite:select-thread', handleSelectThread);
    window.addEventListener('kite:mark-thread-read', handleMarkThreadReadEvent);
    window.addEventListener('kite:open-right-dock-file', handleOpenFilePreview);
    window.addEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowserInDock);
    window.addEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagentInDock);
    window.addEventListener('kite:open-voice-transcript', handleOpenVoiceTranscriptInDock);
    window.addEventListener('kite:open-right-dock-diffs', handleOpenDiffsInDock);
    window.addEventListener('kite:open-diffs', handleOpenDiffsInDock);
    window.addEventListener('keydown', handleDockShortcutKeyDown);
    window.addEventListener('kite:spawn-agent-terminal', handleSpawnAgentTerminal);
    window.addEventListener('kite:op-request', handleOpRequest);
    window.addEventListener('kite:add-workspace', handleAddWorkspaceEvent);
    window.addEventListener('kite:open-command-palette', handleOpenCommandPalette);

    return () => {
      cancelled = true;
      window.removeEventListener('kite:navigate-mode', handleNavigate);
      window.removeEventListener('kite:select-workspace', handleSelectWorkspace);
      window.removeEventListener('kite:select-thread', handleSelectThread);
      window.removeEventListener('kite:mark-thread-read', handleMarkThreadReadEvent);
      window.removeEventListener('kite:open-right-dock-file', handleOpenFilePreview);
      window.removeEventListener(OPEN_RIGHT_DOCK_BROWSER_EVENT, handleOpenBrowserInDock);
      window.removeEventListener(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, handleOpenSubagentInDock);
      window.removeEventListener('kite:open-right-dock-diffs', handleOpenDiffsInDock);
      window.removeEventListener('kite:open-diffs', handleOpenDiffsInDock);
      window.removeEventListener('keydown', handleDockShortcutKeyDown);
      window.removeEventListener('kite:open-voice-transcript', handleOpenVoiceTranscriptInDock);
      window.removeEventListener('kite:spawn-agent-terminal', handleSpawnAgentTerminal);
      window.removeEventListener('kite:op-request', handleOpRequest);
      window.removeEventListener('kite:add-workspace', handleAddWorkspaceEvent);
      window.removeEventListener('kite:open-command-palette', handleOpenCommandPalette);
    };
  }, [
    setWorkMode,
    setSettingsOpen,
    setSelectedWorkspaceId,
    setSelectedAgentId,
    setSelectedAgentThreadId,
    setSelectedThreadId,
    setAgentViewMode,
    setRoutinesOpen,
    setRightDockVisible,
    onAddWorkspace,
    setIsCommandPaletteOpen,
  ]);

  useEffect(() => {
    const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
    if (!host.__TAURI_INTERNALS__ && !host.__TAURI__) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    const timers = new Set<number>();
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ sessionId?: string; engine?: string; alias?: string | null }>(
          'dispatch-open-pane',
          (event) => {
            const sessionId = event.payload?.sessionId;
            if (!sessionId) return;
            setWorkMode('code');
            setSettingsOpen(false);
            setRoutinesOpen(false);
            const timer = window.setTimeout(() => {
              timers.delete(timer);
              const alias = event.payload?.alias || undefined;
              window.dispatchEvent(
                new CustomEvent('kite:spawn-agent-terminal', {
                  detail: {
                    sessionId,
                    engine: event.payload?.engine || undefined,
                    title: alias,
                    agentName: alias,
                    attachOnly: true,
                  },
                })
              );
            }, 200);
            timers.add(timer);
          }
        )
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [setWorkMode, setSettingsOpen, setRoutinesOpen]);

  useEffect(() => {
    const handleAgentsChanged = () => {
      void invokeCommand<AgentProfile[]>('list_agent_profiles')
        .then((roster) => {
          if (Array.isArray(roster)) {
            setAgents(roster);
          } else {
            void loadBootstrap();
          }
        })
        .catch(() => {
          void loadBootstrap();
        });
    };
    const handleAgentDeleted = (e: Event) => {
      const custom = e as CustomEvent<{ agentId: string }>;
      const deletedId = custom.detail?.agentId;
      if (deletedId) {
        setAgents((prev) => {
          const remaining = prev.filter((a) => a.id !== deletedId);
          if (selectedAgentId === deletedId) {
            setSelectedAgentId(remaining[0]?.id ?? null);
          }
          return remaining;
        });
      } else {
        void loadBootstrap();
      }
    };
    window.addEventListener('kite:agents-changed', handleAgentsChanged);
    window.addEventListener('kite:agent-deleted', handleAgentDeleted);
    return () => {
      window.removeEventListener('kite:agents-changed', handleAgentsChanged);
      window.removeEventListener('kite:agent-deleted', handleAgentDeleted);
    };
  }, [loadBootstrap, selectedAgentId, setAgents, setSelectedAgentId]);

  useEffect(() => {
    let inFlight = false, pending = false, disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => {
      if (disposed) return;
      inFlight = true;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; if (!disposed && pending && !inFlight) { pending = false; start(); } }, 50);
      void Promise.resolve(loadThreads()).catch(() => undefined).finally(() => {
        inFlight = false;
        if (!disposed && pending && timer === null) { pending = false; start(); }
      });
    };
    const handleThreadsChanged = () => { if (inFlight || timer !== null) pending = true; else start(); };
    const handleWorkspacesChanged = () => { void loadBootstrap(); handleThreadsChanged(); };
    window.addEventListener('kite:threads-changed', handleThreadsChanged);
    window.addEventListener('kite:workspaces-changed', handleWorkspacesChanged);
    return () => {
      disposed = true; if (timer !== null) clearTimeout(timer);
      window.removeEventListener('kite:threads-changed', handleThreadsChanged);
      window.removeEventListener('kite:workspaces-changed', handleWorkspacesChanged);
    };
  }, [loadBootstrap, loadThreads]);

  const confirmationToastsRef = useRef<Map<string, string>>(new Map());
  const loadThreadsRef = useRef(loadThreads);
  loadThreadsRef.current = loadThreads;

  useEffect(() => {
    const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
    if (!host.__TAURI_INTERNALS__ && !host.__TAURI__) return;
    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const register = (stop: () => void) => {
      if (cancelled) {
        stop();
      } else {
        unlisteners.push(stop);
      }
    };

    const runConfirmFromToast = async (
      payload: PendingAutoSwitchConfirmation,
      fallbackModel: string | undefined,
      activeToastId: string
    ) => {
      toast.dismiss(activeToastId);
      confirmationToastsRef.current.delete(payload.confirmationId);

      const confirmOpts = {
        confirmationId: payload.confirmationId,
        ...(fallbackModel ? { selectedModelId: fallbackModel } : {}),
        ...(payload.reason === 'busy_terminals_ask' ? { forceBusy: true } : {}),
      };

      const res = await accountVaultStore.confirmPendingAutoSwitch(
        confirmOpts,
        payload.provider
      );

      if (res.success) {
        return;
      }

      if (res.code === 'PROVIDER_BUSY' && res.canCloseProcesses) {
        let cleanupToastId = '';
        cleanupToastId = toast.action(
          translate(rightDockChromeMessages, 'closeResidualProcessesPrompt'),
          {
            title: translate(rightDockChromeMessages, 'closeAntigravityProcesses'),
            onClick: async () => {
              if (cleanupToastId) {
                toast.dismiss(cleanupToastId);
              }
              const closeRes = await closeResidualProviderProcesses(
                payload.provider || 'antigravity'
              );
              if (!closeRes?.success) {
                toast.error(
                  translate(rightDockChromeMessages, 'failedCloseAntigravityProcesses'),
                  closeRes?.error ||
                    translate(rightDockChromeMessages, 'closeIdeManuallyConfirm')
                );
                return;
              }
              const retryRes = await accountVaultStore.confirmPendingAutoSwitch(
                confirmOpts,
                payload.provider
              );
              if (!retryRes.success) {
                toast.error(
                  translate(rightDockChromeMessages, 'failedConfirmAutoSwitch'),
                  retryRes.error
                );
              }
            },
          },
          res.error ||
            translate(rightDockChromeMessages, 'residualProcessesBlockingSwitch'),
          { duration: 15000 }
        );
        return;
      }

      if (res.baseAppTitles?.length) {
        toast.error(
          translate(rightDockChromeMessages, 'closeIdeBeforeSwitching'),
          `${res.baseAppTitles.join(', ')}${res.error ? ` — ${res.error}` : ''}`
        );
        return;
      }

      toast.error(
        translate(rightDockChromeMessages, 'failedConfirmAutoSwitch'),
        res.error || translate(rightDockChromeMessages, 'openNotificationsRetry')
      );
    };

    void Promise.resolve()
      .then(async () => {
        const stopConfirm = await listen<PendingAutoSwitchConfirmation>(
          'kite://auto-switch-confirmation',
          (event) => {
            const payload = event?.payload;
            if (!payload?.confirmationId) return;

            accountVaultStore.applyPendingConfirmationEvent(payload);
            window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));

            const existingToast = confirmationToastsRef.current.get(
              payload.confirmationId
            );
            if (existingToast) {
              toast.dismiss(existingToast);
            }

            const fallbackModel =
              payload.suggestedFallbackModel ||
              payload.availableTargetModels?.[0] ||
              undefined;
            const fromLabel =
              payload.fromAccountLabel ||
              payload.fromEmail ||
              translate(rightDockChromeMessages, 'currentAccountFallback');
            const toLabel =
              payload.toAccountLabel ||
              payload.toEmail ||
              translate(rightDockChromeMessages, 'anotherAccountFallback');

            const title =
              payload.reason === 'busy_terminals_ask'
                ? translate(rightDockChromeMessages, 'activeTerminalsBlockingSwitch', {
                    from: fromLabel,
                    to: toLabel,
                  })
                : translate(rightDockChromeMessages, 'quotaExhaustedSwitchTo', {
                    from: fromLabel,
                    to: toLabel,
                  });

            let description: string;
            if (payload.reason === 'busy_terminals_ask') {
              const count = payload.busySessions?.length || 1;
              description = translate(rightDockChromeMessages, 'busySessionsCountBody', {
                count,
              });
            } else if (fallbackModel && payload.requestedModel) {
              const planInfo = payload.toPlanName ? ` (${payload.toPlanName})` : '';
              description = translate(
                rightDockChromeMessages,
                'modelUnavailableFallbackBody',
                {
                  requested: payload.requestedModel,
                  to: toLabel,
                  planInfo,
                  fallback: fallbackModel,
                }
              );
            } else if (payload.availableTargetModels?.length) {
              description = translate(
                rightDockChromeMessages,
                'chooseModelInNotificationsBody',
                { to: toLabel }
              );
            } else {
              description = translate(
                rightDockChromeMessages,
                'confirmAutoSwitchToBody',
                { to: toLabel }
              );
            }

            const buttonTitle =
              payload.reason === 'busy_terminals_ask'
                ? fallbackModel
                  ? translate(rightDockChromeMessages, 'confirmAndUseModel', {
                      model: fallbackModel,
                    })
                  : translate(rightDockChromeMessages, 'confirmSwitch')
                : fallbackModel
                  ? translate(rightDockChromeMessages, 'switchAndUseModel', {
                      model: fallbackModel,
                    })
                  : translate(rightDockChromeMessages, 'confirmSwitch');

            let createdToastId = '';
            createdToastId = toast.action(
              title,
              {
                title: buttonTitle,
                onClick: () => runConfirmFromToast(payload, fallbackModel, createdToastId),
              },
              description,
              { duration: 30000 }
            );
            if (createdToastId) {
              confirmationToastsRef.current.set(
                payload.confirmationId,
                createdToastId
              );
            }
          }
        );
        register(stopConfirm);

        const stopExecuted = await listen<AutoSwitchExecutedEvent>(
          'kite://auto-switch-executed',
          (event) => {
            const payload = event?.payload;
            if (!payload?.toAccountId) return;

            if (payload.confirmationId) {
              const tracked = confirmationToastsRef.current.get(
                payload.confirmationId
              );
              if (tracked) {
                toast.dismiss(tracked);
                confirmationToastsRef.current.delete(payload.confirmationId);
              }
            }

            accountVaultStore.handleAutoSwitchExecutedEvent(payload);
            if (payload.resumedThreadId || payload.threadId) {
              void loadThreadsRef.current();
            }
            window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));

            const targetName = payload.toAccountLabel || payload.toAccountId;
            toast.success(
              translate(rightDockChromeMessages, 'accountAutoSwitchedTo', {
                target: targetName,
              }),
              payload.appliedModel
                ? translate(rightDockChromeMessages, 'activeModelLabel', {
                    model: payload.appliedModel,
                  })
                : undefined
            );
          }
        );
        register(stopExecuted);

        const stopStatus = await listen<AutoSwitchStatusEvent>(
          'kite://auto-switch-status',
          (event) => {
            const payload = event?.payload;
            if (!payload?.status) return;
            accountVaultStore.applyAutoSwitchStatusEvent(
              payload.provider || 'antigravity',
              payload.status
            );
          }
        );
        register(stopStatus);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      for (const stop of unlisteners) {
        stop();
      }
      for (const toastId of confirmationToastsRef.current.values()) {
        toast.dismiss(toastId);
      }
      confirmationToastsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const previousExhaustedKeys = new Set<string>();
    let firstSubscribePass = true;

    const notifyModelQuotaExhausted = (
      providerId: string,
      displayName: string,
      windowName: string,
      resetsAt?: string | null
    ) => {
      const canon = canonicalQuotaProviderId(providerId) || providerId;
      if (!tryArmQuotaWindowAlert(canon, windowName)) return;

      const providerLabel = PROVIDER_LABELS[canon] || displayName || canon;
      const resetNote = resetsAt
        ? translate(rightDockChromeMessages, 'quotaResetNote', { resetsAt })
        : '';
      toast.action(
        translate(rightDockChromeMessages, 'quotaExhaustedWindowTitle', { windowName }),
        {
          title: translate(rightDockChromeMessages, 'viewQuotas'),
          onClick: () => openSettingsTab('quotas', canon),
        },
        translate(rightDockChromeMessages, 'providerReachedZeroBody', {
          provider: providerLabel,
          resetNote,
        }),
        { duration: 15000 }
      );
    };

    const unsubQuota = subscriptionQuotaManager.subscribe(
      (quotas: Record<string, ProviderQuotaStatus>) => {
        const recoveredKeys = disarmRecoveredQuotaAlerts(quotas);
        const currentHits = collectExhaustedModelWindows(quotas);

        if (firstSubscribePass) {
          firstSubscribePass = false;
          for (const hit of currentHits) {
            previousExhaustedKeys.add(quotaAlertWindowKey(hit.providerId, hit.window.name));
          }
          return;
        }

        // Disarm only keys explicitly observed recovered (>0%), never missing/fallback ones.
        for (const key of recoveredKeys) {
          previousExhaustedKeys.delete(key);
        }

        for (const hit of currentHits) {
          const key = quotaAlertWindowKey(hit.providerId, hit.window.name);
          if (previousExhaustedKeys.has(key)) continue;
          previousExhaustedKeys.add(key);
          notifyModelQuotaExhausted(
            hit.providerId,
            hit.displayName,
            hit.window.name,
            hit.window.resetsAt
          );
        }
      }
    );

    const handleRuntimeUsageLimit = (e: Event) => {
      const detail = (e as CustomEvent<{
        provider?: string | null;
        message?: string;
        resetAtUnixMs?: number | null;
      }>).detail;
      if (!detail) return;
      const canon = canonicalQuotaProviderId(detail.provider);
      const targets = canon ? [canon] : undefined;
      void subscriptionQuotaManager.fetchAll(true, targets);

      if (tryArmRuntimeUsageLimitAlert(canon, detail.message, detail.resetAtUnixMs)) {
        const label =
          (canon && PROVIDER_LABELS[canon]) ||
          canon ||
          translate(rightDockChromeMessages, 'currentProviderFallback');
        toast.action(
          translate(rightDockChromeMessages, 'quotaExhaustedProviderTitle', {
            provider: label,
          }),
          {
            title: translate(rightDockChromeMessages, 'viewQuotas'),
            onClick: () => openSettingsTab('quotas', canon || undefined),
          },
          detail.message ||
            translate(rightDockChromeMessages, 'providerUsageLimitReachedBody'),
          { duration: 15000 }
        );
      }
    };
    window.addEventListener('kite:usage-limit-detected', handleRuntimeUsageLimit);

    let cancelled = false;
    let stopExhausted: (() => void) | null = null;
    void Promise.resolve()
      .then(async () => {
        const stop = await listen<{
          providerId: string;
          displayName: string;
          windowName: string;
          resetsAt?: string | null;
        }>('kite://model-quota-exhausted', (event) => {
          const p = event?.payload;
          if (!p?.windowName) return;
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
          notifyModelQuotaExhausted(p.providerId, p.displayName, p.windowName, p.resetsAt);
        });
        if (cancelled) {
          stop();
        } else {
          stopExhausted = stop;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unsubQuota();
      window.removeEventListener('kite:usage-limit-detected', handleRuntimeUsageLimit);
      stopExhausted?.();
    };
  }, []);

  useEffect(() => {
    interface ThreadCreatedPayload {
      threadId?: string;
      open?: boolean;
    }

    interface AgentAnnouncePayload {
      source?: string;
      agentId?: string;
      agentName?: string;
      status?: string;
      message?: string;
      summary?: string;
      threadId?: string | null;
      threadTitle?: string | null;
      workspaceId?: string | null;
      failed?: boolean;
      alreadyPersisted?: boolean;
    }

    const handleAgentAnnounce = (payload: AgentAnnouncePayload | null | undefined) => {
      if (!payload || typeof payload !== 'object') return;
      const {
        source,
        agentId,
        agentName,
        status,
        message,
        summary,
        threadId,
        threadTitle,
        workspaceId,
        failed,
        alreadyPersisted,
      } = payload;
      const actor =
        (agentName || '').trim() ||
        (source === 'routine'
          ? translate(rightDockChromeMessages, 'actorRoutine')
          : source === 'autopilot'
            ? translate(rightDockChromeMessages, 'actorAutoPilot')
            : translate(rightDockChromeMessages, 'actorAgent'));
      const isError =
        Boolean(failed) ||
        status === 'failed' ||
        status === 'error' ||
        status === 'stuck';
      const rawDetail = (summary || message || '').trim();
      const title =
        (message || '').trim() ||
        (isError
          ? translate(rightDockChromeMessages, 'actorNeedsAttention', { actor })
          : translate(rightDockChromeMessages, 'actorFinished', { actor }));

      if (alreadyPersisted) {
        window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
      } else if (typeof invokeCommand === 'function') {
        void Promise.resolve(
          invokeCommand('notifications_report_attention', {
            payload: {
              kind: isError ? 'error' : 'settled',
              source: agentId ? 'agentChat' : 'terminal',
              module: agentId ? 'agent' : 'code',
              profileId: agentId || undefined,
              actorName: actor,
              threadId: threadId || undefined,
              ...(threadTitle ? { threadTitle } : {}),
              ...(workspaceId ? { workspaceId } : {}),
              title,
              body: rawDetail || title,
              sessionId: threadId || agentId || 'agent',
            },
          })
        )
          .then(() => {
            window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
          })
          .catch((err) => {
            console.warn('[useAppGlobalEvents] notifications_report_attention failed:', err);
          });
      }

      const vs = voiceSessionStore.getSnapshot();
      const isVoiceActive = vs.phase === 'active' || vs.phase === 'starting';
      if (isVoiceActive && !vs.speakerMuted) {
        const spoken = normalizeForVoiceSpeech(rawDetail || title, { maxSentences: 2 });
        if (spoken) {
          const opCfg = loadOperatorConfig();
          voiceTurnArbitrator.requestProactiveSpeech(
            spoken,
            (text) => {
              void ttsNarrator
                .speak(text, {
                  voiceName: opCfg.persona?.voice || 'Ara',
                  rate: opCfg.ttsRate || 1.0,
                  lang: opCfg.persona?.language === 'en' ? 'en-US' : 'es-ES',
                })
                .catch((err) => {
                  console.warn('[useAppGlobalEvents] Failed to speak agent announcement:', err);
                });
            },
            Date.now(),
            { role: actor, summary: spoken, foldable: true }
          );
        }
      }
    };

    const onWindowAnnounce = (event: Event) => {
      const custom = event as CustomEvent<AgentAnnouncePayload>;
      handleAgentAnnounce(custom.detail);
    };

    window.addEventListener('kite:agent-announce', onWindowAnnounce);

    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const register = (stop: () => void) => {
      if (cancelled) stop();
      else unlisteners.push(stop);
    };

    void Promise.resolve()
      .then(async () => {
        register(await listen<ThreadCreatedPayload>('chat:thread-created', (event) => {
          const payload = event?.payload;
          window.dispatchEvent(new CustomEvent('kite:threads-changed'));
          if (payload?.open && payload?.threadId) {
            setWorkMode('chat');
            setSelectedThreadId(payload.threadId);
            setSettingsOpen(false);
            setRoutinesOpen(false);
          }
        }));
        register(await listen<unknown>('chat:thread-updated', () => {
          window.dispatchEvent(new CustomEvent('kite:threads-changed'));
        }));

        const stopAnnounce = await listen<AgentAnnouncePayload>(
          'kite:agent-announce',
          (event) => {
            handleAgentAnnounce(event?.payload);
          }
        );
        register(stopAnnounce);

        const bridgedAgentEvents = [
          'kite:agents-changed',
          'kite:routines-changed',
          'kite:agent-items-changed',
          'kite:agent-suggestions-changed',
          'kite:agent-campaigns-changed',
          'kite:agent-group-updated',
          'kite:agent-learning-updated',
          'kite:agent-turn-settled',
          'kite:thread-settled',
          'kite:context-monitor-updated',
        ] as const;
        for (const eventName of bridgedAgentEvents) {
          const stopBridged = await listen<unknown>(eventName, (event) => {
            if (eventName === 'kite:thread-settled' || eventName === 'kite:agent-turn-settled') {
              window.dispatchEvent(new CustomEvent('kite:threads-changed'));
            }
            window.dispatchEvent(new CustomEvent(eventName, { detail: event?.payload }));
          });
          register(stopBridged);
        }

        const routeBrowserReveal = (opts: {
          surfaceId?: string;
          surface?: BrowserSurfaceView;
          workspaceId?: string | null;
          ownerThreadId?: string | null;
        }) => {
          const targetThreadId =
            opts.ownerThreadId ?? opts.surface?.ownerThreadId ?? null;
          if (
            targetThreadId &&
            activeDockScopeKeyRef.current &&
            activeDockScopeKeyRef.current.startsWith('thread:')
          ) {
            const targetScope = resolveDockScopeKey('chat', targetThreadId);
            if (targetScope !== activeDockScopeKeyRef.current) {
              ensureDockScopeTab(
                targetScope,
                { id: 'browser', kind: 'browser' },
                { activate: true, openDock: true }
              );
              if (opts.surface) {
                const session = getBrowserSurfaceSession(
                  opts.workspaceId ?? null,
                  targetScope
                );
                void session.attachSurface(opts.surface);
              }
              return;
            }
          }
          setRightDockVisible(true);
          openBrowserInRightDock({
            surfaceId: opts.surfaceId,
            surface: opts.surface,
            workspaceId: opts.workspaceId ?? null,
            threadId: targetThreadId,
          });
        };

        const stopBrowserRevealReq = await listen<{
          surfaceId?: string;
          workspaceId?: string | null;
          ownerThreadId?: string | null;
          view?: BrowserSurfaceView;
        }>('browser:reveal-surface', (event) => {
          routeBrowserReveal({
            surfaceId: event?.payload?.surfaceId,
            surface: event?.payload?.view,
            workspaceId: event?.payload?.workspaceId ?? null,
            ownerThreadId:
              event?.payload?.ownerThreadId ?? event?.payload?.view?.ownerThreadId ?? null,
          });
        });
        register(stopBrowserRevealReq);

        const stopAndroidRevealReq = await listen<{
          namespacedId?: string;
          deviceSerial?: string | null;
        }>('android:reveal-device-hub', (event) => {
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setRightDockVisible(true);
          openSidecarInRightDock({
            sidecarId: event?.payload?.namespacedId || 'android-cli-plugin/device-hub',
          });
        });
        register(stopAndroidRevealReq);

        const stopAndroidSidecarRevealReq = await listen<{
          namespacedId?: string;
          deviceSerial?: string | null;
        }>('android:reveal-sidecar', (event) => {
          const targetId = event?.payload?.namespacedId?.trim();
          if (!targetId) return;
          setSettingsOpen(false);
          setRoutinesOpen(false);
          setRightDockVisible(true);
          openSidecarInRightDock({ sidecarId: targetId });
        });
        register(stopAndroidSidecarRevealReq);

        const stopBrowserApprovalReq = await listen<{
          surfaceId?: string;
          workspaceId?: string | null;
          ownerThreadId?: string | null;
          threadId?: string | null;
        }>('browser:approval-requested', (event) => {
          routeBrowserReveal({
            surfaceId: event?.payload?.surfaceId,
            workspaceId: event?.payload?.workspaceId ?? null,
            ownerThreadId:
              event?.payload?.ownerThreadId ?? event?.payload?.threadId ?? null,
          });
        });
        register(stopBrowserApprovalReq);

        const stopBrowserSurfaceUpdated = await listen<Partial<BrowserSurfaceView>>(
          'browser:surface-updated',
          (event) => {
            if (event?.payload?.pausedForAuth === true) {
              routeBrowserReveal({
                surfaceId: event?.payload?.surfaceId,
                surface:
                  event?.payload?.surfaceId && event?.payload?.descriptorId
                    ? (event.payload as BrowserSurfaceView)
                    : undefined,
                workspaceId: event?.payload?.workspaceId ?? null,
                ownerThreadId: event?.payload?.ownerThreadId ?? null,
              });
            }
          }
        );
        register(stopBrowserSurfaceUpdated);
      })
      .catch((err) => {
        const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
        if (host.__TAURI_INTERNALS__ || host.__TAURI__) {
          console.warn('[useAppGlobalEvents] Failed to subscribe to thread/announce events:', err);
        }
      });

    return () => {
      cancelled = true;
      window.removeEventListener('kite:agent-announce', onWindowAnnounce);
      for (const stop of unlisteners) {
        stop();
      }
    };
  }, [setWorkMode, setSelectedAgentThreadId, setSelectedThreadId, setSelectedAgentId, setAgentViewMode, setSettingsOpen, setRoutinesOpen, setRightDockVisible]);
}
