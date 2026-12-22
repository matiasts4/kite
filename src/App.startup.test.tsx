import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockGetBootstrap,
  mockGetAuthBootstrap,
  mockGetCreditsBalance,
  mockListChatSummaries,
  mockListArchivedChats,
  mockMarkChatThreadRead,
} = vi.hoisted(() => ({
  mockGetBootstrap: vi.fn(),
  mockGetAuthBootstrap: vi.fn(),
  mockGetCreditsBalance: vi.fn(),
  mockListChatSummaries: vi.fn(),
  mockListArchivedChats: vi.fn(),
  mockMarkChatThreadRead: vi.fn(),
}));

vi.mock('./lib/ipc', () => ({
  getBootstrap: mockGetBootstrap,
  getAuthBootstrap: mockGetAuthBootstrap,
  getCreditsBalance: mockGetCreditsBalance,
  getCampaignReviewDigest: vi.fn().mockResolvedValue({
    readyForReviewCount: 0,
    awaitingApprovalCount: 0,
  }),
  listChatSummaries: mockListChatSummaries,
  listArchivedChats: mockListArchivedChats,
  markChatThreadRead: mockMarkChatThreadRead,
  windowApi: {
    ready: vi.fn().mockResolvedValue(undefined),
  },
  windowControls: {
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    startDragging: vi.fn().mockResolvedValue(undefined),
  },
  isTauriEnvironment: () => true,
  invokeCommand: vi.fn().mockResolvedValue(null),
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('./components/status-bar/StatusBar', () => ({
  StatusBar: () => <footer data-testid="mock-status-bar" />,
}));
vi.mock('./components/chrome/WindowCaptionOverlay', () => ({
  WindowCaptionOverlay: () => <div data-testid="mock-window-caption-overlay" />,
}));
vi.mock('./components/chrome/CenterShellHeader', () => ({
  CenterShellHeader: ({ activeViewTitle }: { activeViewTitle?: string | null }) => (
    <header data-testid="mock-center-shell-header" data-view-title={activeViewTitle ?? ''} />
  ),
}));
vi.mock('./components/chrome/SidebarTopChrome', () => ({
  CollapsedSidebarChrome: ({ onToggleSidebar }: { onToggleSidebar: () => void }) => (
    <button type="button" data-testid="mock-collapsed-sidebar-chrome" onClick={onToggleSidebar}>
      Show Sidebar
    </button>
  ),
}));

vi.mock('./components/Sidebar', () => ({
  Sidebar: ({
    mode,
    routinesOpen,
    onOpenRoutines,
    onShowModeHome,
    onSelectAgent,
    onSelectAgentThread,
    onSelectWorkspace,
    onSelectThread,
    threads,
    selectedThreadId,
  }: {
    mode: string;
    routinesOpen?: boolean;
    onOpenRoutines?: () => void;
    onShowModeHome?: () => void;
    onSelectAgent?: (id: string) => void;
    onSelectAgentThread?: (agentId: string, threadId: string) => void;
    onSelectWorkspace?: (id: string) => void;
    onSelectThread?: (id: string) => void;
    threads?: Array<{ id: string; unread?: boolean }>;
    selectedThreadId?: string | null;
  }) => (
    <div
      data-testid="mock-sidebar"
      data-mode={mode}
      data-routines-open={String(Boolean(routinesOpen))}
      data-selected-thread={selectedThreadId ?? ''}
      data-thread1-unread={String(Boolean(threads?.find((t) => t.id === 'thread-1')?.unread))}
      data-thread2-unread={String(Boolean(threads?.find((t) => t.id === 'thread-2')?.unread))}
    >
      <button type="button" onClick={onOpenRoutines}>Sidebar Routines</button>
      <button type="button" onClick={onShowModeHome}>Sidebar Home</button>
      <button type="button" onClick={() => onSelectAgent?.('agent-1')}>Sidebar Agent</button>
      <button type="button" onClick={() => onSelectAgentThread?.('agent-1', 'agent-thr-2')}>Sidebar Agent Thread</button>
      <button type="button" onClick={() => onSelectWorkspace?.('ws-1')}>Sidebar Workspace</button>
      <button type="button" onClick={() => onSelectThread?.('thread-1')}>Sidebar Thread</button>
      <button type="button" onClick={() => onSelectThread?.('thread-2')}>Sidebar Thread 2</button>
    </div>
  ),
}));

vi.mock('./components/RightDock', () => ({
  RightDock: () => null,
}));

vi.mock('./components/app/AppMainStage', () => ({
  AppMainStage: ({
    centerHeader,
    workMode,
    threadSurface,
    selectedAgentId,
    selectedAgentThreadId,
    hasOpenedChat,
    routinesOpen,
  }: {
    centerHeader?: React.ReactNode;
    workMode: string;
    threadSurface?: string;
    selectedAgentId?: string | null;
    selectedAgentThreadId?: string | null;
    hasOpenedChat: boolean;
    routinesOpen?: boolean;
  }) => (
    <div
      data-testid="mock-main-stage"
      data-work-mode={workMode}
      data-thread-surface={threadSurface ?? 'thread'}
      data-selected-agent={selectedAgentId ?? ''}
      data-selected-agent-thread={selectedAgentThreadId ?? ''}
      data-has-opened-chat={String(hasOpenedChat)}
      data-routines-open={String(Boolean(routinesOpen))}
    >
      {centerHeader}
    </div>
  ),
}));

vi.mock('./components/app/AppModals', () => ({
  AppModals: ({
    setWorkMode,
    setRoutinesOpen,
  }: {
    setWorkMode: (mode: 'agent' | 'code' | 'chat') => void;
    setRoutinesOpen: (open: boolean) => void;
  }) => (
    <div data-testid="mock-modals">
      <button type="button" onClick={() => { setWorkMode('code'); setRoutinesOpen(false); }}>Switch Code</button>
      <button type="button" onClick={() => { setWorkMode('chat'); setRoutinesOpen(false); }}>Switch Chat</button>
    </div>
  ),
}));
vi.mock('./components/app/AppNotificationsPopover', () => ({ AppNotificationsPopover: () => null }));
vi.mock('./components/views/SettingsView', () => ({ SettingsView: () => null }));
vi.mock('./components/ZedStrip', () => ({ ZedStripHost: () => null }));
vi.mock('./components/quota/GuidedLoginBanner', () => ({ GuidedLoginBanner: () => null }));
vi.mock('./motion/AppIntro', () => ({
  AppIntro: ({ open }: { open: boolean }) => <div data-testid="mock-intro" data-open={String(open)} />,
  releaseBootCover: vi.fn(),
}));
vi.mock('./lib/toast', () => ({ Toaster: () => null }));
vi.mock('./lib/notifications/useNotifications', () => ({
  useNotifications: () => ({ unreadCount: 0, snapshot: null }),
}));
vi.mock('./components/app/useAppShortcuts', () => ({ useAppShortcuts: () => {} }));
vi.mock('./components/app/useAppGlobalEvents', async () => {
  const React = await import('react');
  return {
    useAppGlobalEvents: ({ loadThreads }: { loadThreads?: () => Promise<void> }) => {
      React.useEffect(() => {
        if (!loadThreads) return;
        const onChange = () => {
          void loadThreads();
        };
        window.addEventListener('kite:threads-changed', onChange);
        return () => window.removeEventListener('kite:threads-changed', onChange);
      }, [loadThreads]);
    },
  };
});
vi.mock('./components/app/useAppSidebarHandlers', () => ({
  useAppSidebarHandlers: () => ({
    handleAddWorkspace: vi.fn(),
    handleCopyPath: vi.fn(),
    handleTogglePinWorkspace: vi.fn(),
    handleTogglePinAgent: vi.fn(),
    handleMoveAgent: vi.fn(),
    handleDeleteAgent: vi.fn(),
    handleRenameWorkspace: vi.fn(),
    handleRemoveWorkspaceFromList: vi.fn(),
    handleMoveWorkspace: vi.fn(),
    handleTogglePinThread: vi.fn(),
    handleRenameThread: vi.fn(),
    handleArchiveThread: vi.fn(),
    handleRestoreThread: vi.fn(),
    handleDeleteThread: vi.fn(),
    handleCloseWorkspaceTab: vi.fn(),
    handleRenameWorkspaceTab: vi.fn(),
  }),
}));

import { App } from './App';

describe('App startup workMode persistence and single bootstrap', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockGetBootstrap.mockResolvedValue({
      workspaces: [{ id: 'ws-1', name: 'kite', path: 'c:/kite' }],
      agents: [{ id: 'agent-1', name: 'Coder', engine: 'claude' }],
      preferences: { workMode: 'code', appearance: 'dark' },
    });
    mockGetAuthBootstrap.mockResolvedValue({});
    mockGetCreditsBalance.mockResolvedValue({});
    mockListChatSummaries.mockResolvedValue([]);
    mockListArchivedChats.mockResolvedValue([]);
    mockMarkChatThreadRead.mockResolvedValue({ changed: false });
  });

  afterEach(() => {
    cleanup();
  });

  it('reopens in Thread (chat) when kite.workMode was last saved as chat', async () => {
    localStorage.setItem('kite.workMode', 'chat');

    render(<App />);

    const stage = screen.getByTestId('mock-main-stage');
    expect(stage.getAttribute('data-work-mode')).toBe('chat');
    expect(stage.getAttribute('data-has-opened-chat')).toBe('true');
    await waitFor(() => expect(mockGetBootstrap).toHaveBeenCalled());
  });

  it('normalizes legacy kite.workMode=agent into unified Thread mode with agent surface active', async () => {
    localStorage.setItem('kite.workMode', 'agent');

    render(<App />);

    const stage = screen.getByTestId('mock-main-stage');
    expect(stage.getAttribute('data-work-mode')).toBe('chat');
    expect(stage.getAttribute('data-thread-surface')).toBe('agent');
    expect(stage.getAttribute('data-has-opened-chat')).toBe('false');
    await waitFor(() => expect(mockGetBootstrap).toHaveBeenCalled());
  });

  it('falls back to backend preferences.workMode when localStorage has no saved mode', async () => {
    mockGetBootstrap.mockResolvedValueOnce({
      workspaces: [{ id: 'ws-1', name: 'kite', path: 'c:/kite' }],
      agents: [{ id: 'agent-1', name: 'Coder', engine: 'claude' }],
      preferences: { workMode: 'chat', appearance: 'dark' },
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('mock-main-stage').getAttribute('data-work-mode')).toBe('chat');
    });
  });

  it('persists mode changes to kite.workMode immediately, maps agent selection inside Thread, and runs bootstrap only once', async () => {
    localStorage.setItem('kite.workMode', 'code');

    render(<App />);

    await waitFor(() => {
      expect(mockGetBootstrap).toHaveBeenCalledTimes(1);
    });

    const stage = screen.getByTestId('mock-main-stage');

    fireEvent.click(screen.getByText('Switch Chat'));
    expect(localStorage.getItem('kite.workMode')).toBe('chat');
    expect(stage.getAttribute('data-work-mode')).toBe('chat');

    fireEvent.click(screen.getByText('Sidebar Agent'));
    expect(localStorage.getItem('kite.workMode')).toBe('chat');
    expect(stage.getAttribute('data-work-mode')).toBe('chat');
    expect(stage.getAttribute('data-thread-surface')).toBe('agent');

    fireEvent.click(screen.getByText('Sidebar Thread'));
    expect(stage.getAttribute('data-work-mode')).toBe('chat');
    expect(stage.getAttribute('data-thread-surface')).toBe('thread');

    await new Promise((r) => setTimeout(r, 20));
    expect(mockGetBootstrap).toHaveBeenCalledTimes(1);
  });

  it('closes routinesOpen when switching work mode, toggling Sidebar Routines, clicking mode home, or selecting an item', async () => {
    localStorage.setItem('kite.workMode', 'agent');
    render(<App />);

    await waitFor(() => expect(mockGetBootstrap).toHaveBeenCalledTimes(1));
    const stage = screen.getByTestId('mock-main-stage');
    expect(stage.getAttribute('data-routines-open')).toBe('false');

    // Open Routines -> click Switch Code closes Routines
    fireEvent.click(screen.getByText('Sidebar Routines'));
    expect(stage.getAttribute('data-routines-open')).toBe('true');
    fireEvent.click(screen.getByText('Switch Code'));
    expect(stage.getAttribute('data-routines-open')).toBe('false');

    // Open Routines -> click Switch Chat closes Routines
    fireEvent.click(screen.getByText('Sidebar Routines'));
    expect(stage.getAttribute('data-routines-open')).toBe('true');
    fireEvent.click(screen.getByText('Switch Chat'));
    expect(stage.getAttribute('data-routines-open')).toBe('false');

    // Open Routines -> click Sidebar Home closes Routines
    fireEvent.click(screen.getByText('Sidebar Routines'));
    expect(stage.getAttribute('data-routines-open')).toBe('true');
    fireEvent.click(screen.getByText('Sidebar Home'));
    expect(stage.getAttribute('data-routines-open')).toBe('false');

    // Open Routines -> clicking Sidebar Routines again toggles closed
    fireEvent.click(screen.getByText('Sidebar Routines'));
    expect(stage.getAttribute('data-routines-open')).toBe('true');
    fireEvent.click(screen.getByText('Sidebar Routines'));
    expect(stage.getAttribute('data-routines-open')).toBe('false');

    // Open Routines -> clicking Agent / Workspace / Thread closes Routines
    for (const label of ['Sidebar Agent', 'Sidebar Workspace', 'Sidebar Thread']) {
      fireEvent.click(screen.getByText('Sidebar Routines'));
      expect(stage.getAttribute('data-routines-open')).toBe('true');
      fireEvent.click(screen.getByText(label));
      expect(stage.getAttribute('data-routines-open')).toBe('false');
    }
  });

  it('keeps active thread unread green dot lit across settle and window focus until re-clicked or switched back', async () => {
    const focusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      localStorage.setItem('kite.workMode', 'chat');
      mockListChatSummaries.mockResolvedValue([
        { id: 'thread-1', title: 'Active Thread', status: 'idle', unread: true, workspaceId: 'ws-1' },
        { id: 'thread-2', title: 'Other Thread', status: 'idle', unread: false, workspaceId: 'ws-1' },
      ]);

      render(<App />);

      const sidebar = screen.getByTestId('mock-sidebar');
      await waitFor(() => {
        expect(sidebar.getAttribute('data-selected-thread')).toBe('thread-1');
        expect(sidebar.getAttribute('data-thread1-unread')).toBe('true');
      });

      // Window focus and visibility events must NOT silently clear the active thread unread dot.
      fireEvent(window, new Event('focus'));
      fireEvent(document, new Event('visibilitychange'));
      await new Promise((r) => setTimeout(r, 20));
      expect(mockMarkChatThreadRead).not.toHaveBeenCalled();
      expect(sidebar.getAttribute('data-thread1-unread')).toBe('true');

      // Switching to another thread clears only the clicked thread and preserves thread-1 unread.
      fireEvent.click(screen.getByText('Sidebar Thread 2'));
      expect(sidebar.getAttribute('data-selected-thread')).toBe('thread-2');
      expect(mockMarkChatThreadRead).toHaveBeenCalledWith('thread-2');
      expect(sidebar.getAttribute('data-thread1-unread')).toBe('true');

      mockMarkChatThreadRead.mockClear();

      // Returning to thread-1 marks it read and clears its unread green dot.
      fireEvent.click(screen.getByText('Sidebar Thread'));
      expect(sidebar.getAttribute('data-selected-thread')).toBe('thread-1');
      expect(mockMarkChatThreadRead).toHaveBeenCalledWith('thread-1');
      expect(sidebar.getAttribute('data-thread1-unread')).toBe('false');

      // Re-clicking the already-selected thread when a new reply marks it unread again also clears it.
      mockMarkChatThreadRead.mockClear();
      mockListChatSummaries.mockResolvedValue([
        { id: 'thread-1', title: 'Active Thread', status: 'idle', unread: true, workspaceId: 'ws-1' },
        { id: 'thread-2', title: 'Other Thread', status: 'idle', unread: false, workspaceId: 'ws-1' },
      ]);
      fireEvent(window, new Event('kite:threads-changed'));
      await waitFor(() => {
        expect(sidebar.getAttribute('data-thread1-unread')).toBe('true');
      });
      expect(mockMarkChatThreadRead).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText('Sidebar Thread'));
      expect(mockMarkChatThreadRead).toHaveBeenCalledWith('thread-1');
      expect(sidebar.getAttribute('data-thread1-unread')).toBe('false');
    } finally {
      focusSpy.mockRestore();
    }
  });

  it('routes Sidebar agent conversation clicks directly to that agent and thread and marks it read', async () => {
    localStorage.setItem('kite.workMode', 'chat');
    render(<App />);

    await waitFor(() => {
      expect(mockGetBootstrap).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByText('Sidebar Agent Thread'));

    const stage = screen.getByTestId('mock-main-stage');
    expect(stage.getAttribute('data-work-mode')).toBe('chat');
    expect(stage.getAttribute('data-thread-surface')).toBe('agent');
    expect(stage.getAttribute('data-selected-agent')).toBe('agent-1');
    expect(stage.getAttribute('data-selected-agent-thread')).toBe('agent-thr-2');
    expect(mockMarkChatThreadRead).toHaveBeenCalledWith('agent-thr-2');
  });

  it('boots into full-height 3-column chrome with workbench top chrome, StatusBar, WindowCaptionOverlay, and default chat mode', async () => {
    mockGetBootstrap.mockResolvedValueOnce({
      workspaces: [{ id: 'ws-1', name: 'kite', path: 'c:/kite' }],
      agents: [{ id: 'agent-1', name: 'Coder', engine: 'claude' }],
      preferences: { appearance: 'dark' },
    });

    const { container } = render(<App />);

    const frame = container.querySelector('.app-frame');
    expect(frame).toHaveAttribute('data-chrome-mode', 'full-height');
    expect(frame).toHaveAttribute('data-work-mode', 'chat');
    expect(frame).toHaveAttribute('data-workbench-top-chrome', 'true');
    expect(frame).toHaveAttribute('data-thread-top-chrome', 'false');
    expect(screen.queryByTestId('mock-center-shell-header')).toBeNull();
    expect(screen.getByTestId('mock-status-bar')).toBeInTheDocument();
    expect(screen.getByTestId('mock-window-caption-overlay')).toBeInTheDocument();
    expect(container.querySelector('.titlebar')).toBeNull();
    expect(container.querySelector('fieldset[aria-label="Work mode"]')).toBeNull();
    await waitFor(() => expect(mockGetBootstrap).toHaveBeenCalledTimes(1));
  });
});
