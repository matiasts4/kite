import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAppSidebarHandlers } from './useAppSidebarHandlers';
import {
  openOrCreateDockTerminalTab,
  resolveDockScopeKey,
  resetDockScopeStoreForTest,
  getDockScopeState,
} from '../dock/dockScopeStore';

const releaseTerminalMock = vi.fn();
const deleteChatThreadMock = vi.fn().mockResolvedValue(undefined);
const archiveChatThreadMock = vi.fn().mockResolvedValue(undefined);
const regenerateChatThreadTitleMock = vi.fn();
const toastInfoMock = vi.fn();
const closeBrowserScopeSurfacesMock = vi.fn().mockResolvedValue(undefined);

vi.mock('../../lib/toast', () => ({
  toast: {
    info: (...args: unknown[]) => toastInfoMock(...args),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../views/terminal/terminalSessionRegistry', () => ({
  releaseTerminal: (...args: unknown[]) => releaseTerminalMock(...args),
}));

vi.mock('../../lib/ipc/chat', () => ({
  deleteChatThread: (...args: unknown[]) => deleteChatThreadMock(...args),
  regenerateChatThreadTitle: (...args: unknown[]) => regenerateChatThreadTitleMock(...args),
  renameChatThread: vi.fn(),
  saveChatThread: vi.fn(),
  loadChatThread: vi.fn(),
  createChatThread: vi.fn(),
  archiveChatThread: (...args: unknown[]) => archiveChatThreadMock(...args),
}));

vi.mock('../views/browser/browserSurfaceRegistry', () => ({
  closeBrowserScopeSurfaces: (...args: unknown[]) => closeBrowserScopeSurfacesMock(...args),
}));

describe('useAppSidebarHandlers — RightDock terminal teardown on thread deletion', () => {
  beforeEach(() => {
    localStorage.clear();
    resetDockScopeStoreForTest();
    releaseTerminalMock.mockClear();
    deleteChatThreadMock.mockClear();
    archiveChatThreadMock.mockClear();
    regenerateChatThreadTitleMock.mockReset();
    toastInfoMock.mockClear();
    closeBrowserScopeSurfacesMock.mockClear();
  });

  it('releases all terminal PTYs owned by a deleted thread without touching other threads', async () => {
    const scopeA = resolveDockScopeKey('chat', 'thread-del-a');
    const scopeB = resolveDockScopeKey('chat', 'thread-del-b');

    openOrCreateDockTerminalTab(scopeA, { alwaysCreate: true, sessionId: 'dock-term-del-1' });
    openOrCreateDockTerminalTab(scopeA, { alwaysCreate: true, sessionId: 'dock-term-del-2' });
    openOrCreateDockTerminalTab(scopeB, { alwaysCreate: true, sessionId: 'dock-term-keep-1' });

    const loadThreads = vi.fn().mockResolvedValue(undefined);
    const setSelectedThreadId = vi.fn();

    const { result } = renderHook(() =>
      useAppSidebarHandlers({
        workspaces: [],
        threads: [],
        selectedWorkspaceId: null,
        selectedThreadId: 'thread-del-a',
        workMode: 'chat',
        setWorkMode: vi.fn(),
        setThreadSurface: vi.fn(),
        setHasOpenedChat: vi.fn(),
        setHasOpenedCode: vi.fn(),
        setSelectedWorkspaceId: vi.fn(),
        setSelectedThreadId,
        setSelectedAgentId: vi.fn(),
        setSelectedAgentThreadId: vi.fn(),
        setAgentViewMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setRoutinesOpen: vi.fn(),
        setRightDockVisible: vi.fn(),
        setSelectedTabId: vi.fn(),
        setSshModalOpen: vi.fn(),
        loadBootstrap: vi.fn().mockResolvedValue(undefined),
        loadThreads,
        onShowWorkspaceStage: vi.fn(),
      } as any)
    );

    await act(async () => {
      await result.current.handleDeleteThread('thread-del-a');
    });

    expect(deleteChatThreadMock).toHaveBeenCalledWith('thread-del-a');
    expect(releaseTerminalMock).toHaveBeenCalledTimes(2);
    expect(releaseTerminalMock).toHaveBeenCalledWith('dock-term-del-1');
    expect(releaseTerminalMock).toHaveBeenCalledWith('dock-term-del-2');
    expect(releaseTerminalMock).not.toHaveBeenCalledWith('dock-term-keep-1');
    expect(getDockScopeState(scopeB).tabs.some((t) => t.terminalSessionId === 'dock-term-keep-1')).toBe(true);
  });

  it('runs full scope cleanup parity when archiving a thread', async () => {
    const scopeArc = resolveDockScopeKey('chat', 'thread-arc-a');
    openOrCreateDockTerminalTab(scopeArc, { alwaysCreate: true, sessionId: 'dock-term-arc-1' });

    const { result } = renderHook(() =>
      useAppSidebarHandlers({
        setWorkspaces: vi.fn(),
        agents: [],
        setAgents: vi.fn(),
        loadBootstrap: vi.fn().mockResolvedValue(undefined),
        loadThreads: vi.fn().mockResolvedValue(undefined),
        selectedWorkspaceId: null,
        setSelectedWorkspaceId: vi.fn(),
        selectedAgentId: null,
        setSelectedAgentId: vi.fn(),
        selectedThreadId: 'thread-arc-a',
        setSelectedThreadId: vi.fn(),
        workMode: 'chat',
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setNewSessionRequest: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.handleArchiveThread('thread-arc-a');
    });

    expect(archiveChatThreadMock).toHaveBeenCalledWith('thread-arc-a');
    expect(releaseTerminalMock).toHaveBeenCalledWith('dock-term-arc-1');
    expect(closeBrowserScopeSurfacesMock).toHaveBeenCalledWith(null, scopeArc);
    expect(getDockScopeState(scopeArc).tabs.some((t) => t.terminalSessionId === 'dock-term-arc-1')).toBe(false);
  });

  it('tracks per-thread regeneratingThreadIds and shows fallback info toast when titleOrigin is generated', async () => {
    let resolveFirst!: (val: { id: string; title: string; titleOrigin: string }) => void;
    regenerateChatThreadTitleMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ id: 'thread-2', title: 'Smart LLM Title', titleOrigin: 'llm' });

    const loadThreads = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useAppSidebarHandlers({
        setWorkspaces: vi.fn(),
        agents: [],
        setAgents: vi.fn(),
        loadBootstrap: vi.fn().mockResolvedValue(undefined),
        loadThreads,
        selectedWorkspaceId: null,
        setSelectedWorkspaceId: vi.fn(),
        selectedAgentId: null,
        setSelectedAgentId: vi.fn(),
        selectedThreadId: 'thread-1',
        setSelectedThreadId: vi.fn(),
        workMode: 'chat',
        setWorkMode: vi.fn(),
        setSettingsOpen: vi.fn(),
        setNewSessionRequest: vi.fn(),
      }),
    );

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.handleRegenerateTitle('thread-1');
    });

    expect(result.current.regeneratingThreadIds.has('thread-1')).toBe(true);
    expect(result.current.regeneratingThreadIds.has('thread-2')).toBe(false);
    expect(result.current.titlePending).toBe(true);

    await act(async () => {
      resolveFirst({ id: 'thread-1', title: 'Local Fallback Title', titleOrigin: 'generated' });
      await firstPromise;
    });

    expect(result.current.regeneratingThreadIds.size).toBe(0);
    expect(result.current.titlePending).toBe(false);
    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(toastInfoMock).toHaveBeenCalledWith('Title updated using local fallback');

    toastInfoMock.mockClear();
    await act(async () => {
      await result.current.handleRegenerateTitle('thread-2');
    });
    expect(toastInfoMock).not.toHaveBeenCalled();
  });
});
