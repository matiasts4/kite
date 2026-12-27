import { renderHook, act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../lib/i18n';
import {
  THREADS_CHANGED_DEBOUNCE_MS,
  preserveEqualThreadSummaries,
  useAppGlobalEvents,
} from './useAppGlobalEvents';
import { OPEN_RIGHT_DOCK_SUBAGENT_EVENT } from '../../lib/subagentNav';
import {
  OPEN_RIGHT_DOCK_SIDECAR_EVENT,
  consumePendingSidecarRequest,
} from '../../lib/sidecarNav';
import {
  accountVaultStore,
  resetAccountVaultStoreForTest,
} from '../../lib/accounts/accountVaultStore';
import {
  openOrCreateDockTerminalTab,
  resetDockScopeStoreForTest,
} from '../dock/dockScopeStore';

const tauriMocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(event: { payload: any }) => void>>();
  const listen = vi.fn(async (name: string, handler: (event: { payload: any }) => void) => {
    const arr = listeners.get(name) ?? [];
    arr.push(handler);
    listeners.set(name, arr);
    return () => {
      listeners.set(
        name,
        (listeners.get(name) ?? []).filter((fn) => fn !== handler)
      );
    };
  });
  return { listeners, listen };
});

const ipcMocks = vi.hoisted(() => ({
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  confirmPendingAutoSwitch: vi.fn(),
  dismissPendingAutoSwitch: vi.fn(),
  closeResidualProviderProcesses: vi.fn(),
  listSavedAccountsFull: vi.fn().mockResolvedValue({ profiles: [], unregisteredLiveSession: null }),
  getAutoSwitchPolicy: vi.fn().mockResolvedValue({
    provider: 'agy',
    policy: {
      enabled: true,
      triggerThresholdPercent: 0,
      selectionStrategy: 'highest_quota',
      priorityOrder: [],
      excludedAccountIds: [],
      modelMismatchPolicy: 'confirm_notification',
      busyTerminalsPolicy: 'wait_idle',
      autoContinueChatTurn: true,
      cooldownSeconds: 120,
      maxConsecutiveSwitches: 3,
    },
    status: { paused: false, recentSwitchCount: 0 },
  }),
  listPendingAutoSwitches: vi.fn().mockResolvedValue({ success: true, confirmations: [] }),
  getSubscriptionQuotas: vi.fn().mockResolvedValue({}),
  listConnections: vi.fn().mockResolvedValue([]),
}));

const toastMocks = vi.hoisted(() => ({
  registerToastNavigator: vi.fn(() => () => {}),
  toast: {
    action: vi.fn(() => 'toast-action-1'),
    success: vi.fn(() => 'toast-success-1'),
    error: vi.fn(() => 'toast-error-1'),
    warning: vi.fn(() => 'toast-warn-1'),
    dismiss: vi.fn(),
  },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: tauriMocks.listen,
}));
vi.mock('../../lib/ipc', () => ipcMocks);
vi.mock('../../lib/toast', () => toastMocks);

describe('useAppGlobalEvents Hook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tauriMocks.listeners.clear();
    resetAccountVaultStoreForTest();
    delete (window as any).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
    resetAccountVaultStoreForTest();
  });

  it('handles kite:navigate-mode event with aliases', () => {
    const setWorkMode = vi.fn();
    const setSettingsOpen = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode,
        setSettingsOpen,
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:navigate-mode', { detail: 'threads' }));
    });

    expect(setWorkMode).toHaveBeenCalledWith('chat');
    expect(setSettingsOpen).toHaveBeenCalledWith(false);
  });

  it('handles kite:open-settings event', () => {
    const setSettingsOpen = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen,
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:open-settings'));
    });

    expect(setSettingsOpen).toHaveBeenCalledWith(true);
  });

  it('handles kite:open-command-palette event', () => {
    const setIsCommandPaletteOpen = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen,
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:open-command-palette'));
    });

    expect(setIsCommandPaletteOpen).toHaveBeenCalledWith(true);
  });

  it('opens RightDock and selects workspace when kite:open-right-dock-subagent fires', () => {
    const setRightDockVisible = vi.fn();
    const setSelectedWorkspaceId = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId,
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_RIGHT_DOCK_SUBAGENT_EVENT, {
          detail: { threadId: 't-1', subagentId: 'sub-1', workspaceId: 'ws-9' },
        })
      );
    });

    expect(setRightDockVisible).toHaveBeenCalledWith(true);
    expect(setSelectedWorkspaceId).toHaveBeenCalledWith('ws-9');
  });

  it('opens RightDock on kite:open-right-dock-diffs, kite:open-diffs, and Ctrl+Alt+S', () => {
    const setRightDockVisible = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:open-right-dock-diffs'));
      window.dispatchEvent(new CustomEvent('kite:open-diffs'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, altKey: true }));
    });

    expect(setRightDockVisible).toHaveBeenCalledTimes(3);
    expect(setRightDockVisible).toHaveBeenNthCalledWith(1, true);
    expect(setRightDockVisible).toHaveBeenNthCalledWith(2, true);
    expect(setRightDockVisible).toHaveBeenNthCalledWith(3, true);
  });

  it('opens RightDock and creates or focuses a scoped Terminal tab on Ctrl+Alt+T', async () => {
    localStorage.clear();
    const {
      resetDockScopeStoreForTest,
      getDockScopeState,
    } = await import('../dock/dockScopeStore');
    resetDockScopeStoreForTest();
    const setRightDockVisible = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        activeDockScopeKey: 'thread:shortcut-term',
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', ctrlKey: true, altKey: true }));
    });

    expect(setRightDockVisible).toHaveBeenCalledWith(true);
    const scope = getDockScopeState('thread:shortcut-term');
    const terminals = scope.tabs.filter((t) => t.kind === 'terminal');
    expect(terminals).toHaveLength(1);
    expect(scope.activeTabId).toBe(terminals[0].id);
  });

  it('triggers toast.action on kite://auto-switch-confirmation and confirms with suggested model', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const loadThreads = vi.fn().mockResolvedValue(undefined);
    const notifEvents: Event[] = [];
    const onNotif = (e: Event) => notifEvents.push(e);
    window.addEventListener('kite:notifications-refresh', onNotif);

    ipcMocks.confirmPendingAutoSwitch.mockResolvedValueOnce({
      success: true,
      confirmationId: 'conf-99',
      provider: 'agy',
      toAccountId: 'acc-2',
      toAccountLabel: 'Work (Free)',
      appliedModel: 'gemini-2.5-flash',
      modelAdjusted: true,
      resumedThreadId: 'thread-5',
    });

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads,
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('kite://auto-switch-confirmation')?.length).toBeGreaterThan(0);
    });

    const confirmationPayload = {
      confirmationId: 'conf-99',
      provider: 'agy',
      fromAccountId: 'acc-1',
      fromAccountLabel: 'Personal',
      fromEmail: 'personal@kite.local',
      toAccountId: 'acc-2',
      toAccountLabel: 'Work (Free)',
      toEmail: 'work@kite.local',
      toPlanName: 'Free',
      sourcePlanName: 'Google AI Pro',
      requestedModel: 'claude-opus-4-6',
      suggestedFallbackModel: 'gemini-2.5-flash',
      availableTargetModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
      threadId: 'thread-5',
      busySessions: [],
      reason: 'model_mismatch',
      createdAtUnixMs: 1000,
      expiresAtUnixMs: 901000,
    };

    act(() => {
      for (const h of tauriMocks.listeners.get('kite://auto-switch-confirmation') ?? []) {
        h({ payload: confirmationPayload });
      }
    });

    expect(notifEvents.length).toBeGreaterThanOrEqual(1);
    expect(accountVaultStore.getSnapshot('antigravity').pendingAutoSwitchConfirmations).toHaveLength(1);
    expect(toastMocks.toast.action).toHaveBeenCalledTimes(1);

    const [title, button] = toastMocks.toast.action.mock.calls[0] as unknown as [
      string,
      { title: string; onClick: () => Promise<void> | void }
    ];
    expect(title).toContain('Personal');
    expect(button.title).toContain('gemini-2.5-flash');

    await act(async () => {
      await button.onClick();
    });

    expect(ipcMocks.confirmPendingAutoSwitch).toHaveBeenCalledWith({
      confirmationId: 'conf-99',
      selectedModelId: 'gemini-2.5-flash',
    });
    expect(toastMocks.toast.dismiss).toHaveBeenCalledWith('toast-action-1');

    act(() => {
      for (const h of tauriMocks.listeners.get('kite://auto-switch-executed') ?? []) {
        h({
          payload: {
            provider: 'agy',
            confirmationId: 'conf-99',
            fromAccountId: 'acc-1',
            fromAccountLabel: 'Personal',
            toAccountId: 'acc-2',
            toAccountLabel: 'Work (Free)',
            appliedModel: 'gemini-2.5-flash',
            modelAdjusted: true,
            autoContinueChatTurn: true,
            compatibility: 'model_adjusted',
            triggerSource: 'confirmation',
            threadId: 'thread-5',
            resumedThreadId: 'thread-5',
          },
        });
      }
    });

    expect(loadThreads).toHaveBeenCalled();
    expect(toastMocks.toast.success).toHaveBeenCalled();

    act(() => {
      for (const h of tauriMocks.listeners.get('kite://auto-switch-status') ?? []) {
        h({
          payload: {
            provider: 'agy',
            status: {
              paused: true,
              pauseReason: 'ALL_ACCOUNTS_EXHAUSTED',
              cooldownUntilMs: null,
              recentSwitchCount: 2,
              nextResetMs: 1800000,
            },
          },
        });
      }
    });

    expect(accountVaultStore.getSnapshot('antigravity').autoSwitchRuntimeStatus.paused).toBe(true);
    expect(accountVaultStore.getSnapshot('antigravity').autoSwitchRuntimeStatus.pauseReason).toBe(
      'ALL_ACCOUNTS_EXHAUSTED'
    );

    window.removeEventListener('kite:notifications-refresh', onNotif);
  });

  it('surfaces PROVIDER_BUSY cleanly from toast.action without overlapping flows', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    ipcMocks.confirmPendingAutoSwitch
      .mockResolvedValueOnce({
        success: false,
        confirmationId: 'conf-busy',
        code: 'PROVIDER_BUSY',
        error: 'Quedaron procesos residuales de Antigravity.',
        providerBusyKind: 'residual_only',
        canCloseProcesses: true,
        residualProcessCount: 1,
      })
      .mockResolvedValueOnce({
        success: true,
        confirmationId: 'conf-busy',
        provider: 'agy',
        toAccountId: 'acc-2',
        toAccountLabel: 'Work',
        appliedModel: 'gemini-2.5-flash',
      });
    ipcMocks.closeResidualProviderProcesses.mockResolvedValueOnce({
      success: true,
      closedCount: 1,
      closedPids: [99],
    });

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('kite://auto-switch-confirmation')?.length).toBeGreaterThan(0);
    });

    act(() => {
      for (const h of tauriMocks.listeners.get('kite://auto-switch-confirmation') ?? []) {
        h({
          payload: {
            confirmationId: 'conf-busy',
            provider: 'agy',
            fromAccountLabel: 'Personal',
            toAccountId: 'acc-2',
            toAccountLabel: 'Work',
            requestedModel: 'claude-opus-4-6',
            suggestedFallbackModel: 'gemini-2.5-flash',
            availableTargetModels: ['gemini-2.5-flash'],
            busySessions: [],
            reason: 'model_mismatch',
            createdAtUnixMs: 1000,
            expiresAtUnixMs: 901000,
          },
        });
      }
    });

    const firstButton = (toastMocks.toast.action.mock.calls[0] as unknown as [
      string,
      { title: string; onClick: () => Promise<void> }
    ])?.[1];
    await act(async () => {
      await firstButton.onClick();
    });

    expect(toastMocks.toast.action).toHaveBeenCalledTimes(2);
    const secondButton = (toastMocks.toast.action.mock.calls[1] as unknown as [
      string,
      { title: string; onClick: () => Promise<void> }
    ])?.[1];
    expect(secondButton.title).toContain('Close Antigravity processes');

    await act(async () => {
      await secondButton.onClick();
    });

    expect(ipcMocks.closeResidualProviderProcesses).toHaveBeenCalledWith('agy');
    expect(ipcMocks.confirmPendingAutoSwitch).toHaveBeenCalledTimes(2);
  });

  it('routes agent-scoped kite:select-thread to selectedAgentThreadId without mutating Thread selection', () => {
    const setWorkMode = vi.fn();
    const setSelectedAgentId = vi.fn();
    const setSelectedAgentThreadId = vi.fn();
    const setSelectedThreadId = vi.fn();
    const setAgentViewMode = vi.fn();
    const onMarkThreadRead = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode,
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId,
        setSelectedAgentThreadId,
        setSelectedThreadId,
        setAgentViewMode,
        onMarkThreadRead,
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: 'a-t1', agentId: 'ship-guard', mode: 'agent' },
        })
      );
    });

    expect(setSelectedAgentId).toHaveBeenCalledWith('ship-guard');
    expect(setSelectedAgentThreadId).toHaveBeenCalledWith('a-t1');
    expect(setAgentViewMode).toHaveBeenCalledWith('chats');
    expect(setWorkMode).toHaveBeenCalledWith('agent');
    expect(setSelectedThreadId).not.toHaveBeenCalled();
    expect(onMarkThreadRead).toHaveBeenCalledWith('a-t1');

    onMarkThreadRead.mockClear();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: 'a-t1', mode: 'chat' },
        })
      );
    });

    expect(setSelectedThreadId).toHaveBeenCalledWith('a-t1');
    expect(setWorkMode).toHaveBeenCalledWith('chat');
    expect(onMarkThreadRead).toHaveBeenCalledWith('a-t1');

    // Passive selection sync (e.g. closing neighbor split pane) preserves unread state.
    onMarkThreadRead.mockClear();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: 't-passive', mode: 'chat', passive: true },
        })
      );
    });
    expect(setSelectedThreadId).toHaveBeenCalledWith('t-passive');
    expect(onMarkThreadRead).not.toHaveBeenCalled();

    // Direct kite:mark-thread-read acknowledges the target thread.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:mark-thread-read', { detail: { threadId: 't-explicit' } })
      );
    });
    expect(onMarkThreadRead).toHaveBeenCalledWith('t-explicit');
  });

  it('registers deep toast navigation for chat threads, agent threads, and terminal sessions', () => {
    const setWorkMode = vi.fn();
    const setSettingsOpen = vi.fn();
    const setRoutinesOpen = vi.fn();
    const setSelectedWorkspaceId = vi.fn();
    const setSelectedAgentId = vi.fn();
    const setSelectedAgentThreadId = vi.fn();
    const setSelectedThreadId = vi.fn();
    const setAgentViewMode = vi.fn();
    const setThreadSurface = vi.fn();
    const focusEvents: CustomEvent[] = [];
    const onFocusTerminal = (e: Event) => focusEvents.push(e as CustomEvent);
    window.addEventListener('kite:focus-terminal-session', onFocusTerminal);

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode,
          setSettingsOpen,
          setRoutinesOpen,
          setSelectedWorkspaceId,
          setSelectedAgentId,
          setSelectedAgentThreadId,
          setSelectedThreadId,
          setAgentViewMode,
          setThreadSurface,
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      const regCalls = toastMocks.registerToastNavigator.mock.calls;
      const nav = (regCalls[regCalls.length - 1] as unknown as [any])?.[0];
      expect(nav).toBeDefined();

      nav.onNavigateThread('chat-thread-1', null);
      expect(setWorkMode).toHaveBeenCalledWith('chat');
      expect(setSelectedThreadId).toHaveBeenCalledWith('chat-thread-1');
      expect(setSettingsOpen).toHaveBeenCalledWith(false);
      expect(setRoutinesOpen).toHaveBeenCalledWith(false);

      nav.onNavigateThread('agent-thread-2', 'agent-chip');
      expect(setSelectedAgentId).toHaveBeenCalledWith('agent-chip');
      expect(setAgentViewMode).toHaveBeenCalledWith('chats');
      expect(setSelectedAgentThreadId).toHaveBeenCalledWith('agent-thread-2');
      expect(setWorkMode).toHaveBeenCalledWith('agent');

      nav.onNavigateTerminal('term-1', 'ws-99');
      expect(setSelectedWorkspaceId).toHaveBeenCalledWith('ws-99');
      expect(setWorkMode).toHaveBeenCalledWith('code');
      expect(focusEvents).toHaveLength(1);
      expect(focusEvents[0].detail).toEqual({ sessionId: 'term-1', workspaceId: 'ws-99' });

      // Thread dock terminal navigates back to the originating thread and opens its RightDock tab instead of forcing Code mode
      resetDockScopeStoreForTest();
      const dockTab = openOrCreateDockTerminalTab('thread:chat-dock-9', {
        sessionId: 'dock-term-nav-9',
        engine: 'codex',
        openDock: false,
      });
      setWorkMode.mockClear();
      setSelectedThreadId.mockClear();
      nav.onNavigateTerminal('dock-term-nav-9', 'ws-99');
      expect(setThreadSurface).toHaveBeenCalledWith('thread');
      expect(setSelectedThreadId).toHaveBeenCalledWith('chat-dock-9');
      expect(setWorkMode).toHaveBeenCalledWith('chat');
      expect(dockTab.terminalSessionId).toBe('dock-term-nav-9');
      resetDockScopeStoreForTest();
    } finally {
      window.removeEventListener('kite:focus-terminal-session', onFocusTerminal);
    }
  });

  it('routes kite:agent-announce through notifications_report_attention or refresh without direct toasts', async () => {
    const refreshEvents: Event[] = [];
    const onRefresh = (e: Event) => refreshEvents.push(e);
    window.addEventListener('kite:notifications-refresh', onRefresh);

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      // 1. alreadyPersisted skips duplicate notifications_report_attention and only refreshes
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:agent-announce', {
            detail: {
              source: 'routine',
              agentId: 'agent-chip',
              agentName: 'Chip Worker',
              threadId: 'thread-r1',
              summary: 'Daily scan finished',
              alreadyPersisted: true,
            },
          })
        );
      });

      expect(ipcMocks.invokeCommand).not.toHaveBeenCalled();
      expect(refreshEvents).toHaveLength(1);
      expect(toastMocks.toast.success).not.toHaveBeenCalled();
      expect(toastMocks.toast.action).not.toHaveBeenCalled();
      expect(toastMocks.toast.error).not.toHaveBeenCalled();

      // 2. Non-persisted announcement reports enriched attention payload and refreshes
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:agent-announce', {
            detail: {
              source: 'routine',
              agentId: 'agent-chip',
              agentName: 'Chip Worker',
              threadId: 'thread-r2',
              threadTitle: 'Nightly build',
              workspaceId: 'ws-1',
              summary: 'Build failed on lint',
              failed: true,
            },
          })
        );
      });

      await waitFor(() => {
        expect(ipcMocks.invokeCommand).toHaveBeenCalledWith('notifications_report_attention', {
          payload: expect.objectContaining({
            kind: 'error',
            source: 'agentChat',
            module: 'agent',
            profileId: 'agent-chip',
            actorName: 'Chip Worker',
            threadId: 'thread-r2',
            threadTitle: 'Nightly build',
            workspaceId: 'ws-1',
            body: 'Build failed on lint',
          }),
        });
        expect(refreshEvents).toHaveLength(2);
      });

      expect(toastMocks.toast.error).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('kite:notifications-refresh', onRefresh);
    }
  });

  it('bridges Tauri agent items, suggestions, group room, and turn-settled events to window CustomEvents (S3/S4)', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const received: Record<string, unknown[]> = {
      'kite:agent-items-changed': [],
      'kite:agent-suggestions-changed': [],
      'kite:agent-group-updated': [],
      'kite:agent-turn-settled': [],
    };
    const handlers = Object.keys(received).map((name) => {
      const fn = (ev: Event) => received[name].push((ev as CustomEvent).detail);
      window.addEventListener(name, fn);
      return [name, fn] as const;
    });

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('kite:agent-items-changed')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('kite:agent-suggestions-changed')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('kite:agent-group-updated')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('kite:agent-turn-settled')?.length).toBeGreaterThan(0);
      });

      const fixtures: Record<string, unknown> = {
        'kite:agent-items-changed': { agentId: 'a1', summary: { needsYouCount: 3 } },
        'kite:agent-suggestions-changed': { agentId: 'a1', pendingCount: 2 },
        'kite:agent-group-updated': { groupId: 'g1', activeAgentIds: ['a2'], error: null },
        'kite:agent-turn-settled': { agentId: 'a1', threadId: 't1' },
      };

      act(() => {
        for (const [name, payload] of Object.entries(fixtures)) {
          for (const h of tauriMocks.listeners.get(name) ?? []) {
            h({ payload });
          }
        }
      });

      for (const [name, payload] of Object.entries(fixtures)) {
        expect(received[name]).toEqual([payload]);
      }
    } finally {
      for (const [name, fn] of handlers) {
        window.removeEventListener(name, fn);
      }
    }
  });

  it('reveals RightDock, dismisses Settings, and opens android sidecars on android:reveal-device-hub and android:reveal-sidecar', async () => {
    const setRightDockVisible = vi.fn();
    const setSettingsOpen = vi.fn();
    const setRoutinesOpen = vi.fn();
    const received: unknown[] = [];
    const handler = (ev: Event) => {
      received.push((ev as CustomEvent).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handler);

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen,
          setRoutinesOpen,
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible,
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('android:reveal-device-hub')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('android:reveal-sidecar')?.length).toBeGreaterThan(0);
      });

      act(() => {
        for (const h of tauriMocks.listeners.get('android:reveal-device-hub') ?? []) {
          h({ payload: { namespacedId: 'android-cli-plugin/device-hub', deviceSerial: 'emulator-5554' } });
          h({ payload: {} });
        }
        for (const h of tauriMocks.listeners.get('android:reveal-sidecar') ?? []) {
          h({ payload: { namespacedId: 'android-cli-plugin/compose-preview' } });
        }
      });

      expect(setSettingsOpen).toHaveBeenCalledWith(false);
      expect(setRoutinesOpen).toHaveBeenCalledWith(false);
      expect(setRightDockVisible).toHaveBeenCalledWith(true);
      expect(received).toEqual([
        { sidecarId: 'android-cli-plugin/device-hub' },
        { sidecarId: 'android-cli-plugin/device-hub' },
        { sidecarId: 'android-cli-plugin/compose-preview' },
      ]);
    } finally {
      consumePendingSidecarRequest();
      window.removeEventListener(OPEN_RIGHT_DOCK_SIDECAR_EVENT, handler);
    }
  });

  it('routes background-thread browser:reveal-surface to that thread scope without hijacking the active thread dock', async () => {
    localStorage.clear();
    const {
      getDockScopeState,
      resetDockScopeStoreForTest,
    } = await import('../dock/dockScopeStore');
    resetDockScopeStoreForTest();
    (window as any).__TAURI_INTERNALS__ = {};
    const setRightDockVisible = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        activeDockScopeKey: 'thread:thread-active',
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('browser:reveal-surface')?.length).toBeGreaterThan(0);
    });

    act(() => {
      for (const h of tauriMocks.listeners.get('browser:reveal-surface') ?? []) {
        h({
          payload: {
            surfaceId: 'agent-surf-bg',
            workspaceId: 'ws-1',
            ownerThreadId: 'thread-bg',
          },
        });
      }
    });

    // Active thread dock was NOT hijacked
    expect(setRightDockVisible).not.toHaveBeenCalled();
    expect(getDockScopeState('thread:thread-active').visible).toBe(false);

    // Background thread scope recorded the browser tab + visible=true for when the user switches to it
    const bgState = getDockScopeState('thread:thread-bg');
    expect(bgState.visible).toBe(true);
    expect(bgState.activeTabId).toBe('browser');
    expect(bgState.tabs.some((t) => t.kind === 'browser')).toBe(true);
  });

  it('routes browser:approval-requested using threadId without hijacking the active thread dock', async () => {
    localStorage.clear();
    const {
      getDockScopeState,
      resetDockScopeStoreForTest,
    } = await import('../dock/dockScopeStore');
    resetDockScopeStoreForTest();
    (window as any).__TAURI_INTERNALS__ = {};
    const setRightDockVisible = vi.fn();

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        activeDockScopeKey: 'thread:thread-active',
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('browser:approval-requested')?.length).toBeGreaterThan(0);
    });

    // Rust PendingBrowserApproval serializes `threadId` (not `ownerThreadId`)
    act(() => {
      for (const h of tauriMocks.listeners.get('browser:approval-requested') ?? []) {
        h({
          payload: {
            id: 'appr-1',
            surfaceId: 'agent-surf-approval-bg',
            threadId: 'thread-bg-approval',
          },
        });
      }
    });

    expect(setRightDockVisible).not.toHaveBeenCalled();
    expect(getDockScopeState('thread:thread-active').visible).toBe(false);

    const bgState = getDockScopeState('thread:thread-bg-approval');
    expect(bgState.visible).toBe(true);
    expect(bgState.activeTabId).toBe('browser');

    // Active thread approval reveals the active dock
    act(() => {
      for (const h of tauriMocks.listeners.get('browser:approval-requested') ?? []) {
        h({
          payload: {
            id: 'appr-2',
            surfaceId: 'agent-surf-approval-active',
            threadId: 'thread-active',
          },
        });
      }
    });
    expect(setRightDockVisible).toHaveBeenCalledWith(true);
  });

  it('routes active-thread browser:reveal-surface to Center Workbench without popping RightDock, and keeps RightDock when already open there', async () => {
    localStorage.clear();
    const {
      ensureDockScopeTab,
      resetDockScopeStoreForTest,
    } = await import('../dock/dockScopeStore');
    const { consumePendingAttachSurface } = await import(
      '../views/browser/browserSurfaceRegistry'
    );
    resetDockScopeStoreForTest();
    (window as any).__TAURI_INTERNALS__ = {};
    const setRightDockVisible = vi.fn();

    const wbDetails: Array<{ surfaceId?: string; url?: string }> = [];
    const onWorkbenchOpenBrowser = (event: Event) => {
      event.preventDefault();
      wbDetails.push((event as CustomEvent<{ surfaceId?: string; url?: string }>).detail);
    };
    window.addEventListener('kite:workbench:open-browser', onWorkbenchOpenBrowser);

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible,
          activeDockScopeKey: 'thread:thread-active',
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('browser:reveal-surface')?.length).toBeGreaterThan(0);
      });

      // 1. No RightDock browser tab yet -> routes into Center Workbench without opening RightDock
      act(() => {
        for (const h of tauriMocks.listeners.get('browser:reveal-surface') ?? []) {
          h({
            payload: {
              surfaceId: 'surf-wb-1',
              workspaceId: 'ws-1',
              ownerThreadId: 'thread-active',
            },
          });
        }
      });

      expect(wbDetails).toHaveLength(1);
      expect(wbDetails[0]?.surfaceId).toBe('surf-wb-1');
      expect(setRightDockVisible).not.toHaveBeenCalled();
      expect(consumePendingAttachSurface()?.surfaceId).toBe('surf-wb-1');

      // 2. Active scope already has a RightDock browser tab -> stays in RightDock (no duplicate Workbench tab)
      ensureDockScopeTab(
        'thread:thread-active',
        { id: 'browser', kind: 'browser', ephemeral: true },
        { activate: true, openDock: true }
      );
      act(() => {
        for (const h of tauriMocks.listeners.get('browser:reveal-surface') ?? []) {
          h({
            payload: {
              surfaceId: 'surf-dock-2',
              workspaceId: 'ws-1',
              ownerThreadId: 'thread-active',
            },
          });
        }
      });

      expect(wbDetails).toHaveLength(1);
      expect(setRightDockVisible).toHaveBeenCalledWith(true);
      expect(consumePendingAttachSurface()?.surfaceId).toBe('surf-dock-2');
    } finally {
      window.removeEventListener('kite:workbench:open-browser', onWorkbenchOpenBrowser);
    }
  });

  it('localizes toast confirmation copy when app locale is Spanish', async () => {
    resetAppLocaleForTests('es');
    (window as any).__TAURI_INTERNALS__ = {};
    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('kite://auto-switch-confirmation')?.length).toBeGreaterThan(0);
      });

      act(() => {
        for (const h of tauriMocks.listeners.get('kite://auto-switch-confirmation') ?? []) {
          h({
            payload: {
              confirmationId: 'conf-es-1',
              provider: 'agy',
              fromAccountLabel: 'Personal',
              toAccountId: 'acc-2',
              toAccountLabel: 'Work',
              requestedModel: 'claude-opus-4-6',
              suggestedFallbackModel: 'gemini-2.5-flash',
              availableTargetModels: ['gemini-2.5-flash'],
              busySessions: [],
              reason: 'model_mismatch',
              createdAtUnixMs: 1000,
              expiresAtUnixMs: 901000,
            },
          });
        }
      });

      expect(toastMocks.toast.action).toHaveBeenCalledWith(
        expect.stringContaining('Cuota agotada'),
        expect.objectContaining({
          title: expect.stringContaining('Cambiar y usar'),
        }),
        expect.stringContaining('no está disponible en Work'),
        expect.any(Object)
      );
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('subscribes and bridges kite:context-monitor-updated to window', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const received: unknown[] = [];
    const onContextUpdated = (ev: Event) => {
      received.push((ev as CustomEvent).detail);
    };
    window.addEventListener('kite:context-monitor-updated', onContextUpdated);

    try {
      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads: vi.fn(),
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('kite:context-monitor-updated')?.length).toBeGreaterThan(0);
      });

      act(() => {
        for (const h of tauriMocks.listeners.get('kite:context-monitor-updated') ?? []) {
          h({ payload: { reason: 'ledger_record' } });
        }
      });

      expect(received).toEqual([{ reason: 'ledger_record' }]);
    } finally {
      window.removeEventListener('kite:context-monitor-updated', onContextUpdated);
    }
  });

  it('resolves agentId via load_chat_thread or in-memory threads when preferAgentMode is true and falls back to chat mode otherwise', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const setWorkMode = vi.fn();
    const setThreadSurface = vi.fn();
    const setSelectedAgentId = vi.fn();
    const setSelectedAgentThreadId = vi.fn();
    const setSelectedThreadId = vi.fn();
    const setAgentViewMode = vi.fn();
    const onMarkThreadRead = vi.fn();

    try {
      // 1. Resolves profileId asynchronously from load_chat_thread -> routes to Agent Mode
      ipcMocks.invokeCommand.mockResolvedValueOnce({
        id: 'teammate-thread-77',
        profileId: 'agent-backend',
      });

      const { rerender } = renderHook(
        ({ threads }: { threads?: Array<{ id: string; profileId?: string | null }> }) =>
          useAppGlobalEvents({
            setWorkMode,
            setThreadSurface,
            setSettingsOpen: vi.fn(),
            setRoutinesOpen: vi.fn(),
            setSelectedWorkspaceId: vi.fn(),
            setSelectedAgentId,
            setSelectedAgentThreadId,
            setSelectedThreadId,
            setAgentViewMode,
            onMarkThreadRead,
            setRightDockVisible: vi.fn(),
            setIsCommandPaletteOpen: vi.fn(),
            onAddWorkspace: vi.fn(),
            loadBootstrap: vi.fn(),
            loadThreads: vi.fn(),
            setAgents: vi.fn(),
            selectedAgentId: null,
            threads,
          }),
        { initialProps: { threads: [] as Array<{ id: string; profileId?: string | null }> } },
      );

      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: 'teammate-thread-77', preferAgentMode: true },
          }),
        );
      });

      await waitFor(() => {
        expect(setSelectedAgentId).toHaveBeenCalledWith('agent-backend');
      });
      expect(ipcMocks.invokeCommand).toHaveBeenCalledWith('load_chat_thread', {
        supportedSchemaVersion: 1,
        threadId: 'teammate-thread-77',
      });
      expect(setAgentViewMode).toHaveBeenCalledWith('chats');
      expect(setSelectedAgentThreadId).toHaveBeenCalledWith('teammate-thread-77');
      expect(setWorkMode).toHaveBeenCalledWith('agent');
      expect(setSelectedThreadId).not.toHaveBeenCalled();
      expect(onMarkThreadRead).toHaveBeenCalledWith('teammate-thread-77');

      // 2. Uses in-memory threads directly without extra IPC call when profileId is already present
      vi.clearAllMocks();
      rerender({ threads: [{ id: 'teammate-thread-88', profileId: 'agent-frontend' }] });
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: 'teammate-thread-88', preferAgentMode: true },
          }),
        );
      });
      expect(ipcMocks.invokeCommand).not.toHaveBeenCalled();
      expect(setSelectedAgentId).toHaveBeenCalledWith('agent-frontend');
      expect(setSelectedAgentThreadId).toHaveBeenCalledWith('teammate-thread-88');
      expect(setWorkMode).toHaveBeenCalledWith('agent');

      // 3. Falls back gracefully to chat mode when load_chat_thread has no profileId
      vi.clearAllMocks();
      ipcMocks.invokeCommand.mockResolvedValueOnce({ id: 'plain-thread-1', profileId: null });
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: 'plain-thread-1', preferAgentMode: true },
          }),
        );
      });

      await waitFor(() => {
        expect(setSelectedThreadId).toHaveBeenCalledWith('plain-thread-1');
      });
      expect(setThreadSurface).toHaveBeenCalledWith('thread');
      expect(setWorkMode).toHaveBeenCalledWith('chat');
      expect(setSelectedAgentId).not.toHaveBeenCalled();

      // 4. Falls back gracefully to chat mode when load_chat_thread rejects
      vi.clearAllMocks();
      ipcMocks.invokeCommand.mockRejectedValueOnce(new Error('ipc down'));
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: 'err-thread-2', preferAgentMode: true },
          }),
        );
      });

      await waitFor(() => {
        expect(setSelectedThreadId).toHaveBeenCalledWith('err-thread-2');
      });
      expect(setThreadSurface).toHaveBeenCalledWith('thread');
      expect(setWorkMode).toHaveBeenCalledWith('chat');
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('coalesces rapid kite:threads-changed bursts with 180ms trailing debounce and supports force flush', async () => {
    try {
      (window as any).__TAURI_INTERNALS__ = {};
      const loadThreads = vi.fn().mockResolvedValue(undefined);

      renderHook(() =>
        useAppGlobalEvents({
          setWorkMode: vi.fn(),
          setSettingsOpen: vi.fn(),
          setRoutinesOpen: vi.fn(),
          setSelectedWorkspaceId: vi.fn(),
          setSelectedAgentId: vi.fn(),
          setSelectedThreadId: vi.fn(),
          setRightDockVisible: vi.fn(),
          setIsCommandPaletteOpen: vi.fn(),
          onAddWorkspace: vi.fn(),
          loadBootstrap: vi.fn(),
          loadThreads,
          setAgents: vi.fn(),
          selectedAgentId: null,
        })
      );

      await waitFor(() => {
        expect(tauriMocks.listeners.get('chat:thread-created')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('kite:thread-settled')?.length).toBeGreaterThan(0);
        expect(tauriMocks.listeners.get('kite:agent-turn-settled')?.length).toBeGreaterThan(0);
      });

      vi.useFakeTimers();

      // Rapid burst of 6 kite:threads-changed events collapses to 1 trailing call after 180ms
      act(() => {
        for (let i = 0; i < 6; i += 1) {
          window.dispatchEvent(new CustomEvent('kite:threads-changed'));
        }
      });
      expect(loadThreads).toHaveBeenCalledTimes(0);

      await act(async () => {
        vi.advanceTimersByTime(THREADS_CHANGED_DEBOUNCE_MS - 1);
        await Promise.resolve();
      });
      expect(loadThreads).toHaveBeenCalledTimes(0);

      await act(async () => {
        vi.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(loadThreads).toHaveBeenCalledTimes(1);

      // Tauri thread-created + thread-settled + agent-turn-settled coalesce to 1 call
      loadThreads.mockClear();
      act(() => {
        for (const h of tauriMocks.listeners.get('chat:thread-created') ?? []) {
          h({ payload: { threadId: 't-new', open: false } });
        }
        for (const h of tauriMocks.listeners.get('kite:thread-settled') ?? []) {
          h({ payload: { threadId: 't-new' } });
        }
        for (const h of tauriMocks.listeners.get('kite:agent-turn-settled') ?? []) {
          h({ payload: { agentId: 'a1', threadId: 't-new' } });
        }
      });
      expect(loadThreads).toHaveBeenCalledTimes(0);

      await act(async () => {
        vi.advanceTimersByTime(THREADS_CHANGED_DEBOUNCE_MS);
        await Promise.resolve();
      });
      expect(loadThreads).toHaveBeenCalledTimes(1);

      // Explicit force refresh executes immediately
      loadThreads.mockClear();
      act(() => {
        window.dispatchEvent(
          new CustomEvent('kite:threads-changed', { detail: { force: true } })
        );
      });
      expect(loadThreads).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserveEqualThreadSummaries retains array reference when summaries are unchanged', () => {
    const prev = [
      {
        id: 't-1',
        title: 'Alpha',
        status: 'running',
        updatedAtUnixMs: 100,
        unread: false,
        pinned: true,
        archived: false,
        workspaceId: 'ws-1',
        activeSubagentCount: 2,
      },
    ];
    const identicalClone = prev.map((t) => ({ ...t }));
    expect(preserveEqualThreadSummaries(prev, identicalClone)).toBe(prev);

    const changed = [{ ...prev[0], activeSubagentCount: 3 }];
    expect(preserveEqualThreadSummaries(prev, changed)).toBe(changed);

    const titleChanged = [{ ...prev[0], title: 'Beta' }];
    expect(preserveEqualThreadSummaries(prev, titleChanged)).toBe(titleChanged);
  });

  it('deduplicates identical kite:agent-announce payloads arriving via window and Tauri listen', async () => {
    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible: vi.fn(),
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('kite:agent-announce')?.length).toBeGreaterThan(0);
    });

    const payload = {
      source: 'routine',
      agentId: 'agent-1',
      agentName: 'Audit Agent',
      routineId: 'routine-1',
      threadId: 'thread-1',
      status: 'succeeded',
      message: 'Routine complete',
      summary: 'All checks passed.',
      alreadyPersisted: false,
    };

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:agent-announce', { detail: payload }));
      for (const h of tauriMocks.listeners.get('kite:agent-announce') ?? []) {
        h({ payload });
      }
    });

    const attentionCalls = ipcMocks.invokeCommand.mock.calls.filter(
      ([cmd]) => cmd === 'notifications_report_attention'
    );
    expect(attentionCalls).toHaveLength(1);
  });

  it('reuses an already-open Workbench browser on browser:reveal-surface without popping RightDock even when dock scope has a stale browser tab', async () => {
    localStorage.clear();
    const { resetDockScopeStoreForTest, ensureDockScopeTab } = await import('../dock/dockScopeStore');
    resetDockScopeStoreForTest();
    ensureDockScopeTab('thread:t-reuse', { id: 'browser', kind: 'browser', ephemeral: true }, { activate: true });

    const setRightDockVisible = vi.fn();
    (window as any).__TAURI_INTERNALS__ = {};

    renderHook(() =>
      useAppGlobalEvents({
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedAgentId: vi.fn(),
        setSelectedThreadId: vi.fn(),
        setRightDockVisible,
        activeDockScopeKey: 'thread:t-reuse',
        setIsCommandPaletteOpen: vi.fn(),
        onAddWorkspace: vi.fn(),
        loadBootstrap: vi.fn(),
        loadThreads: vi.fn(),
        setAgents: vi.fn(),
        selectedAgentId: null,
      })
    );

    await waitFor(() => {
      expect(tauriMocks.listeners.get('browser:reveal-surface')?.length).toBeGreaterThan(0);
    });

    const seenDetails: Array<Record<string, unknown>> = [];
    const onQueryBrowser = (e: Event) => {
      e.preventDefault();
    };
    const onWbBrowser = (e: Event) => {
      seenDetails.push((e as CustomEvent<Record<string, unknown>>).detail ?? {});
      e.preventDefault();
    };
    window.addEventListener('kite:workbench:query-browser', onQueryBrowser);
    window.addEventListener('kite:workbench:open-browser', onWbBrowser);
    try {
      act(() => {
        for (const h of tauriMocks.listeners.get('browser:reveal-surface') ?? []) {
          h({
            payload: {
              surfaceId: 'agent-tab-99',
              workspaceId: 'ws-1',
              ownerThreadId: 't-reuse',
              view: {
                surfaceId: 'agent-tab-99',
                displayUrl: 'http://localhost:3000/home',
                title: 'Home',
                ownerThreadId: 't-reuse',
              },
            },
          });
        }
      });

      expect(seenDetails).toHaveLength(1);
      expect(seenDetails[0].surfaceId).toBe('agent-tab-99');
      expect(setRightDockVisible).not.toHaveBeenCalledWith(true);
    } finally {
      window.removeEventListener('kite:workbench:query-browser', onQueryBrowser);
      window.removeEventListener('kite:workbench:open-browser', onWbBrowser);
    }
  });
});
