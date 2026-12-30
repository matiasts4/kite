import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  Sidebar,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampSidebarWidth,
  computeMaxSidebarWidth,
  readVisibleRightDockWidth,
} from './Sidebar';

const { mockInvokeCommand } = vi.hoisted(() => ({
  mockInvokeCommand: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({
  invokeCommand: mockInvokeCommand,
  isTauriEnvironment: () => true,
  setBrowserDragPassthrough: vi.fn().mockResolvedValue(undefined),
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
}));

describe('Sidebar agent availability probe caching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_availability') {
        return { hasProbed: false, phase: 'initial', teammates: [] };
      }
      if (cmd === 'probe_agent_availability') {
        return { hasProbed: true, phase: 'ready', teammates: [{ engine: 'claude', installed: true }] };
      }
      if (cmd === 'list_agent_rail_activity') {
        return [];
      }
      return null;
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('probes agent availability only once across mode switches back to agent', async () => {
    const baseProps = {
      workspaces: [],
      agents: [{ id: 'a1', name: 'Agent 1', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 }],
      threads: [],
      selectedWorkspaceId: null,
      onSelectWorkspace: vi.fn(),
      selectedAgentId: 'a1',
      onSelectAgent: vi.fn(),
      selectedThreadId: null,
      onSelectThread: vi.fn(),
      accountName: 'Dev',
      accountTier: 'FREE',
      accountTierPaid: false,
      creditsLabel: undefined,
      onNewAgent: vi.fn(),
      onAddWorkspace: vi.fn(),
      onNewChat: vi.fn(),
      onNewAgentChat: vi.fn(),
      onCopyWorkspacePath: vi.fn(),
      onTogglePinWorkspace: vi.fn(),
      onTogglePinAgent: vi.fn(),
      onMoveAgent: vi.fn(),
      onDeleteAgent: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      onRenameWorkspace: vi.fn(),
      onRemoveWorkspaceFromList: vi.fn(),
      onMoveWorkspace: vi.fn(),
      onNewWorkspaceSession: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenArchivedChats: vi.fn(),
      onConnectSsh: vi.fn(),
      appearance: 'dark' as const,
      onToggleAppearance: vi.fn(),
    };

    const { rerender } = render(<Sidebar {...baseProps} mode="agent" />);
    await waitFor(() => {
      const probes = mockInvokeCommand.mock.calls.filter(([c]) => c === 'probe_agent_availability');
      expect(probes).toHaveLength(1);
    });

    rerender(<Sidebar {...baseProps} mode="chat" />);
    rerender(<Sidebar {...baseProps} mode="agent" />);
    rerender(<Sidebar {...baseProps} mode="code" />);
    rerender(<Sidebar {...baseProps} mode="agent" />);

    await new Promise((r) => setTimeout(r, 20));
    const totalProbes = mockInvokeCommand.mock.calls.filter(([c]) => c === 'probe_agent_availability');
    expect(totalProbes).toHaveLength(1);
  });

  it('renders Routines button without fixed-square chrome-button class and defines auto-width CSS', async () => {
    render(
      <Sidebar
        mode="agent"
        workspaces={[]}
        agents={[
          {
            id: 'a1',
            name: 'Ship Guard',
            engine: 'antigravity',
            purpose: 'Prepare safe slices',
            avatar: null,
            createdAtUnixMs: 1,
            pinned: false,
            order: 0,
          },
        ]}
        threads={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        selectedAgentId="a1"
        onSelectAgent={vi.fn()}
        selectedThreadId={null}
        onSelectThread={vi.fn()}
        accountName="Dev"
        accountTier="FREE"
        accountTierPaid={false}
        onNewAgent={vi.fn()}
        onAddWorkspace={vi.fn()}
        onNewChat={vi.fn()}
        onNewAgentChat={vi.fn()}
        onCopyWorkspacePath={vi.fn()}
        onTogglePinWorkspace={vi.fn()}
        onTogglePinAgent={vi.fn()}
        onMoveAgent={vi.fn()}
        onDeleteAgent={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onRenameWorkspace={vi.fn()}
        onRemoveWorkspaceFromList={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onNewWorkspaceSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenArchivedChats={vi.fn()}
        onConnectSsh={vi.fn()}
        appearance="dark"
        onToggleAppearance={vi.fn()}
      />
    );

    const routinesBtn = screen.getByRole('button', { name: 'Routines' });
    expect(routinesBtn).toHaveClass('sidebar__routines-button');
    expect(routinesBtn).not.toHaveClass('chrome-button');

    const fsSpecifier = ['node', 'fs'].join(':');
    const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const visualCss = fsMod.readFileSync('src/visual-language.css', 'utf8');
    expect(visualCss).toMatch(/\.sidebar__routines-button\s*\{[^}]*width:\s*auto/s);
    expect(visualCss).toMatch(/\.sidebar__routines-button\s*\{[^}]*white-space:\s*nowrap/s);
  });

  it('marks Sidebar Routines button active when routinesOpen is true', () => {
    render(
      <Sidebar
        mode="agent"
        routinesOpen={true}
        workspaces={[]}
        agents={[
          {
            id: 'a1',
            name: 'Ship Guard',
            engine: 'antigravity',
            purpose: 'Prepare safe slices',
            avatar: null,
            createdAtUnixMs: 1,
            pinned: false,
            order: 0,
          },
        ]}
        threads={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        selectedAgentId="a1"
        onSelectAgent={vi.fn()}
        selectedThreadId={null}
        onSelectThread={vi.fn()}
        accountName="Dev"
        accountTier="FREE"
        accountTierPaid={false}
        onNewAgent={vi.fn()}
        onAddWorkspace={vi.fn()}
        onNewChat={vi.fn()}
        onNewAgentChat={vi.fn()}
        onCopyWorkspacePath={vi.fn()}
        onTogglePinWorkspace={vi.fn()}
        onTogglePinAgent={vi.fn()}
        onMoveAgent={vi.fn()}
        onDeleteAgent={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onRenameWorkspace={vi.fn()}
        onRemoveWorkspaceFromList={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onNewWorkspaceSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenArchivedChats={vi.fn()}
        onConnectSsh={vi.fn()}
        appearance="dark"
        onToggleAppearance={vi.fn()}
      />
    );

    const routinesBtn = screen.getByRole('button', { name: 'Routines' });
    expect(routinesBtn).toHaveAttribute('aria-pressed', 'true');
    expect(routinesBtn).toHaveClass('sidebar__routines-button--active');
  });
});

describe('Sidebar resize grip', () => {
  const originalInnerWidth = window.innerWidth;

  const setViewportWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: width,
    });
  };

  const renderSidebar = () =>
    render(
      <Sidebar
        mode="chat"
        workspaces={[]}
        agents={[]}
        threads={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        selectedThreadId={null}
        onSelectThread={vi.fn()}
        accountName="Dev"
        accountTier="FREE"
        accountTierPaid={false}
        onNewAgent={vi.fn()}
        onAddWorkspace={vi.fn()}
        onNewChat={vi.fn()}
        onNewAgentChat={vi.fn()}
        onCopyWorkspacePath={vi.fn()}
        onTogglePinWorkspace={vi.fn()}
        onTogglePinAgent={vi.fn()}
        onMoveAgent={vi.fn()}
        onDeleteAgent={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onRenameWorkspace={vi.fn()}
        onRemoveWorkspaceFromList={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onNewWorkspaceSession={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenArchivedChats={vi.fn()}
        onConnectSsh={vi.fn()}
        appearance="dark"
        onToggleAppearance={vi.fn()}
      />
    );

  beforeEach(() => {
    window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
    setViewportWidth(1366);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
    setViewportWidth(originalInnerWidth);
  });

  it('renders vertical separator grip with default 252px width', () => {
    renderSidebar();
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(grip).toHaveAttribute('aria-orientation', 'vertical');
    expect(grip).toHaveAttribute('aria-valuemin', '200');
    expect(grip).toHaveAttribute('aria-valuemax', String(computeMaxSidebarWidth(1366)));
    expect(grip).toHaveAttribute('aria-valuenow', String(SIDEBAR_DEFAULT_WIDTH));
    expect(screen.getByTestId('sidebar')).toHaveStyle({ width: '252px' });
  });

  it('resizes via keyboard arrows/Home/End, clamps to [200, maxWidth], and persists', () => {
    renderSidebar();
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
    const expectedMax = computeMaxSidebarWidth(1366);

    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(grip).toHaveAttribute('aria-valuenow', '264');
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('264');

    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    expect(grip).toHaveAttribute('aria-valuenow', '252');
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('252');

    fireEvent.keyDown(grip, { key: 'Home' });
    expect(grip).toHaveAttribute('aria-valuenow', '200');
    fireEvent.keyDown(grip, { key: 'ArrowLeft' });
    expect(grip).toHaveAttribute('aria-valuenow', '200');

    fireEvent.keyDown(grip, { key: 'End' });
    expect(grip).toHaveAttribute('aria-valuenow', String(expectedMax));
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(grip).toHaveAttribute('aria-valuenow', String(expectedMax));
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe(String(expectedMax));
  });

  it('computes smart proportional max width and clamps against visible RightDock', () => {
    expect(SIDEBAR_MAX_WIDTH).toBe(420);
    expect(computeMaxSidebarWidth(0)).toBe(420);
    expect(computeMaxSidebarWidth(Number.NaN)).toBe(420);
    expect(computeMaxSidebarWidth(860, 400)).toBe(184);
    expect(computeMaxSidebarWidth(960, 400)).toBe(216);
    expect(computeMaxSidebarWidth(1024, 0)).toBe(287);
    expect(computeMaxSidebarWidth(1280, 0)).toBe(358);
    expect(computeMaxSidebarWidth(1366, 0)).toBe(382);
    expect(computeMaxSidebarWidth(1536, 360)).toBe(420);
    expect(computeMaxSidebarWidth(1366, 700)).toBe(318);
    expect(clampSidebarWidth(360, 1536, 360)).toBe(360);
    expect(clampSidebarWidth(720, 1536, 360)).toBe(420);
    expect(clampSidebarWidth(500, 1366, 0)).toBe(382);
    expect(clampSidebarWidth(500, 1366, 700)).toBe(318);
    expect(clampSidebarWidth(340, 960, 0)).toBe(216);
    expect(clampSidebarWidth(340, 820, 0)).toBe(184);
  });

  it('ignores absent, hidden, zero-width, and fullscreen RightDock when measuring width', () => {
    expect(readVisibleRightDockWidth()).toBe(0);

    const dock = document.createElement('aside');
    dock.className = 'app-browser-sidebar';
    vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue({
      width: 360,
      height: 800,
      top: 0,
      left: 1176,
      right: 1536,
      bottom: 800,
      x: 1176,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(dock);

    try {
      expect(readVisibleRightDockWidth()).toBe(360);

      dock.classList.add('app-browser-sidebar--fullscreen');
      expect(readVisibleRightDockWidth()).toBe(0);
      dock.classList.remove('app-browser-sidebar--fullscreen');

      dock.hidden = true;
      expect(readVisibleRightDockWidth()).toBe(0);
      dock.hidden = false;

      dock.style.display = 'none';
      expect(readVisibleRightDockWidth()).toBe(0);
    } finally {
      dock.remove();
    }
  });

  it('caps wide-viewport pointer drag at smart 420px ceiling and publishes live left width', async () => {
    const { getCachedVisibleLeftSidebarWidth } = await import('./sidebar/sidebarWidthCache');
    const dock = document.createElement('aside');
    dock.className = 'app-browser-sidebar';
    vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue({
      width: 360,
      height: 900,
      top: 0,
      left: 1176,
      right: 1536,
      bottom: 900,
      x: 1176,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(dock);
    setViewportWidth(1536);

    try {
      renderSidebar();
      const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
      expect(grip).toHaveAttribute('aria-valuemax', '420');

      fireEvent.pointerDown(grip, { button: 0, clientX: 252 });
      fireEvent.pointerMove(window, { clientX: 380 });
      expect(grip).toHaveAttribute('aria-valuenow', '380');

      fireEvent.pointerMove(window, { clientX: 1100 });
      expect(grip).toHaveAttribute('aria-valuenow', '420');

      fireEvent.pointerUp(window);
      expect(getCachedVisibleLeftSidebarWidth()).toBe(420);
      expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('420');
      expect(1536 - 360 - 420).toBeGreaterThanOrEqual(348);
    } finally {
      dock.remove();
    }
  });

  it('caps Left Sidebar at 318px on 1366px viewport when RightDock is 700px wide', () => {
    const dock = document.createElement('aside');
    dock.className = 'app-browser-sidebar';
    vi.spyOn(dock, 'getBoundingClientRect').mockReturnValue({
      width: 700,
      height: 840,
      top: 0,
      left: 666,
      right: 1366,
      bottom: 840,
      x: 666,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(dock);
    setViewportWidth(1366);

    try {
      renderSidebar();
      const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
      expect(grip).toHaveAttribute('aria-valuemax', '318');

      fireEvent.pointerDown(grip, { button: 0, clientX: 252 });
      fireEvent.pointerMove(window, { clientX: 600 });
      expect(grip).toHaveAttribute('aria-valuenow', '318');
      fireEvent.pointerUp(window);
      expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('318');

      fireEvent.keyDown(grip, { key: 'Home' });
      expect(grip).toHaveAttribute('aria-valuenow', '200');
      fireEvent.keyDown(grip, { key: 'End' });
      expect(grip).toHaveAttribute('aria-valuenow', '318');
      expect(1366 - 700 - 318).toBe(348);
    } finally {
      dock.remove();
    }
  });

  it('resizes via pointer drag, persists on pointerup, and resets on double click', () => {
    renderSidebar();
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.pointerDown(grip, { button: 0, clientX: 252 });
    fireEvent.pointerMove(window, { clientX: 300 });
    expect(grip).toHaveAttribute('aria-valuenow', '300');
    expect(screen.getByTestId('sidebar')).toHaveClass('sidebar--resizing');

    fireEvent.pointerUp(window);
    expect(screen.getByTestId('sidebar')).not.toHaveClass('sidebar--resizing');
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('300');

    fireEvent.doubleClick(grip);
    expect(grip).toHaveAttribute('aria-valuenow', String(SIDEBAR_DEFAULT_WIDTH));
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe(String(SIDEBAR_DEFAULT_WIDTH));
  });

  it('clamps effective width automatically at <=960px and <=860px viewports', () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '340');
    setViewportWidth(960);
    renderSidebar();
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(grip).toHaveAttribute('aria-valuenow', '216');
    expect(screen.getByTestId('sidebar')).toHaveStyle({ width: '216px' });

    setViewportWidth(820);
    fireEvent(window, new Event('resize'));
    expect(grip).toHaveAttribute('aria-valuenow', '184');
    expect(screen.getByTestId('sidebar')).toHaveStyle({ width: '184px' });
  });

  it('ignores transient minimized/hidden/iconic viewport resize events and disables legacy CSS width transition', async () => {
    const originalInnerHeight = window.innerHeight;
    const setViewportSize = (w: number, h: number) => {
      setViewportWidth(w);
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: h,
      });
    };

    try {
      expect(clampSidebarWidth(300, 0)).toBe(300);

      window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, '300');
      setViewportSize(1366, 840);
      document.documentElement.setAttribute('data-window-state', 'focused');
      renderSidebar();

      const sidebar = screen.getByTestId('sidebar');
      const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
      expect(sidebar).toHaveStyle({ width: '300px' });
      expect(grip).toHaveAttribute('aria-valuenow', '300');

      // Win32 minimize 0x0 must NOT collapse effective width to 184px
      setViewportSize(0, 0);
      fireEvent(window, new Event('resize'));
      expect(sidebar).toHaveStyle({ width: '300px' });
      expect(grip).toHaveAttribute('aria-valuenow', '300');

      // Win32 iconic minimized rect (160x28) must NOT collapse effective width
      setViewportSize(160, 28);
      fireEvent(window, new Event('resize'));
      expect(sidebar).toHaveStyle({ width: '300px' });

      // Minimized window state must ignore transient resize events
      document.documentElement.setAttribute('data-window-state', 'minimized');
      setViewportSize(700, 768);
      fireEvent(window, new Event('resize'));
      expect(sidebar).toHaveStyle({ width: '300px' });

      // Returning to focused full desktop keeps the exact width without flicker
      document.documentElement.setAttribute('data-window-state', 'focused');
      setViewportSize(1366, 840);
      fireEvent(window, new Event('resize'));
      expect(sidebar).toHaveStyle({ width: '300px' });

      // Legacy bundle.css .sidebar width/min-width transition must be disabled on the desktop shell sidebar
      const fsSpecifier = ['node', 'fs'].join(':');
      const fsMod = (await import(/* @vite-ignore */ fsSpecifier)) as {
        readFileSync: (filePath: string, encoding: 'utf8') => string;
      };
      const visualCss = fsMod.readFileSync('src/visual-language.css', 'utf8');
      expect(visualCss).toMatch(/body\.kite-app\s+\.workspace-shell\s*>\s*\.sidebar\s*\{[^}]*transition:\s*none;/s);
    } finally {
      document.documentElement.removeAttribute('data-window-state');
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: originalInnerHeight,
      });
    }
  });
});

describe('Sidebar Quick Navigation integration', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders unified Thread + Agents band routing and Workspaces in Code mode', () => {
    const onOpenCommandPalette = vi.fn();
    const onNewAgent = vi.fn();
    const onOpenRooms = vi.fn();
    const onOpenAgentsHub = vi.fn();
    const onOpenRoutines = vi.fn();

    const baseProps = {
      workspaces: [],
      agents: [],
      threads: [],
      selectedWorkspaceId: null,
      onSelectWorkspace: vi.fn(),
      selectedAgentId: null,
      onSelectAgent: vi.fn(),
      selectedThreadId: null,
      onSelectThread: vi.fn(),
      onNewAgent,
      onAddWorkspace: vi.fn(),
      onNewChat: vi.fn(),
      onOpenSettings: vi.fn(),
      appearance: 'dark' as const,
      onToggleAppearance: vi.fn(),
      onOpenCommandPalette,
      onOpenMarketplace: vi.fn(),
      onOpenRooms,
      onOpenAgentsHub,
      onOpenRoutines,
      activeWorkspaceChangedCount: 4,
      groupRooms: [{ id: 'r1', name: 'Release Ops', memberAgentIds: ['a1', 'a2'] }],
    };

    const { rerender } = render(<Sidebar {...baseProps} mode="chat" />);

    const agentsBand = screen.getByTestId('sidebar-agents-band');
    expect(agentsBand).toBeInTheDocument();

    fireEvent.click(within(agentsBand).getByRole('button', { name: 'Manage agents & templates' }));
    expect(onOpenAgentsHub).toHaveBeenCalledWith('agents');

    fireEvent.click(within(agentsBand).getByRole('button', { name: 'New agent' }));
    expect(onNewAgent).toHaveBeenCalledTimes(1);

    expect(within(agentsBand).queryByRole('button', { name: 'Group Rooms' })).toBeNull();
    expect(screen.queryByTestId('sidebar-nav-group-rooms')).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-nav-marketplace'));
    expect(baseProps.onOpenMarketplace).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Routines' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);

    expect(screen.queryByRole('button', { name: 'Command palette' })).not.toBeInTheDocument();

    rerender(<Sidebar {...baseProps} mode="code" />);
    expect(screen.getByText('Workspaces')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-agents-band')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-quick-nav')).not.toBeInTheDocument();
  });

  it('renders a single unified toolbar in chat mode without duplicate search or section heading', () => {
    const onOpenCommandPalette = vi.fn();
    render(
      <Sidebar
        mode="chat"
        workspaces={[]}
        agents={[]}
        threads={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        selectedThreadId={null}
        onSelectThread={vi.fn()}
        onNewAgent={vi.fn()}
        onAddWorkspace={vi.fn()}
        onNewChat={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenCommandPalette={onOpenCommandPalette}
        runningAgentsCount={2}
        appearance="dark"
        onToggleAppearance={vi.fn()}
      />
    );

    expect(screen.getAllByRole('textbox', { name: 'Search threads' })).toHaveLength(1);
    expect(screen.queryByTestId('sidebar-command-search')).not.toBeInTheDocument();
    expect(screen.getByTestId('thread-sidebar-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-footer-running')).toHaveTextContent('2');
    expect(screen.queryByRole('button', { name: 'Command palette' })).not.toBeInTheDocument();
  });

  it('forwards project rename, remove, pin, move, and copy path actions in Thread mode', async () => {
    const onRenameWorkspace = vi.fn();
    const onRemoveWorkspaceFromList = vi.fn();
    const onTogglePinWorkspace = vi.fn();
    const onMoveWorkspace = vi.fn();
    const onCopyWorkspacePath = vi.fn();

    render(
      <Sidebar
        mode="chat"
        workspaces={[
          { id: 'ws-1', displayName: 'Project One', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true },
          { id: 'ws-2', displayName: 'Project Two', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true },
        ]}
        agents={[]}
        threads={[]}
        selectedWorkspaceId={null}
        onSelectWorkspace={vi.fn()}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        selectedThreadId={null}
        onSelectThread={vi.fn()}
        onNewAgent={vi.fn()}
        onAddWorkspace={vi.fn()}
        onNewChat={vi.fn()}
        onOpenSettings={vi.fn()}
        onRenameWorkspace={onRenameWorkspace}
        onRemoveWorkspaceFromList={onRemoveWorkspaceFromList}
        onTogglePinWorkspace={onTogglePinWorkspace}
        onMoveWorkspace={onMoveWorkspace}
        onCopyWorkspacePath={onCopyWorkspacePath}
        appearance="dark"
        onToggleAppearance={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Project options for Project One' }));
    expect(screen.getByRole('menuitem', { name: 'Pin Project' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Move Down' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Copy Path' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const input = screen.getByLabelText('Project name');
    fireEvent.change(input, { target: { value: 'Renamed One' } });
    fireEvent.submit(input.closest('form')!);
    expect(onRenameWorkspace).toHaveBeenCalledWith('ws-1', 'Renamed One');

    fireEvent.click(screen.getByRole('button', { name: 'Project options for Project One' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Remove from List/i }));
    expect(onRemoveWorkspaceFromList).toHaveBeenCalledWith('ws-1');
  });

  it('forwards onOpenFile and effectiveMode to SidebarModStrip for sidebar mods', async () => {
    const { enableMod, resetRegionModsState } = await import('../lib/mods/modRuntime');
    const oddIpc = await import('../lib/ipc/oddTracker');
    const showIpc = await import('../lib/ipc/showCanvas');
    const { clearShowViewsCache } = await import('../lib/show/showStore');

    localStorage.clear();
    clearShowViewsCache();
    resetRegionModsState();

    const scanSpy = vi.spyOn(oddIpc, 'scanOddSpecs').mockResolvedValue({
      workspacePath: '/repo',
      scannedAtMs: 1000,
      totalOddCount: 1,
      openCount: 1,
      inProgressCount: 1,
      completedCount: 0,
      totalTasks: 2,
      totalCompletedTasks: 1,
      totalPendingTasks: 1,
      specs: [
        {
          slug: 'layouts-v2',
          title: 'Layouts Platform v2',
          objective: 'Upgrade layouts',
          tier: 'public',
          relativePath: 'odd/tasks/layouts-v2.md',
          status: 'in-progress',
          specsCount: 1,
          totalTasks: 2,
          completedTasks: 1,
          pendingTasks: 1,
          progressPct: 50,
          modifiedAtUnixMs: 1000,
          tasks: [],
        },
      ],
    });
    const showSpy = vi.spyOn(showIpc, 'listShowViews').mockResolvedValue([
      {
        pane: 'kpi-1',
        title: 'KPIs',
        threadId: 'thread-1',
        placement: 'right',
        at: 1000,
        updatedAt: 2000,
        blocks: [{ type: 'stats', items: [{ label: 'Req/s', value: 120 }] }],
      },
    ]);

    const onOpenFile = vi.fn();
    const modData = {
      workspaceName: 'kite',
      workspaceChangedCount: 0,
      agentsTotalCount: 0,
      agentsRunningCount: 0,
      agentsNeedsYouCount: 0,
      threadsTotalCount: 1,
      threadsActiveTitle: 'Thread 1',
      quotasSummaryPct: null,
      quotasStatusTone: 'neutral' as const,
      quotasActiveLabel: 'N/A',
      tasksPendingCount: 1,
      tasksInProgressCount: 0,
      tasksCompletedCount: 1,
      sessionElapsedLabel: '5m',
      skillsTotalCount: 0,
    };

    try {
      // First verify Show collapses in code mode when Sidebar passes effectiveMode="code"
      enableMod('show', 'sidebar');
      const { rerender } = render(
        <Sidebar
          mode="code"
          workspaces={[]}
          agents={[]}
          threads={[]}
          selectedWorkspaceId="ws-1"
          onSelectWorkspace={vi.fn()}
          selectedAgentId={null}
          onSelectAgent={vi.fn()}
          selectedThreadId="thread-1"
          onSelectThread={vi.fn()}
          onNewAgent={vi.fn()}
          onAddWorkspace={vi.fn()}
          onNewChat={vi.fn()}
          onOpenSettings={vi.fn()}
          appearance="dark"
          onToggleAppearance={vi.fn()}
          modRuntimeData={modData}
          onModAction={vi.fn()}
          onOpenFile={onOpenFile}
        />
      );
      expect(screen.queryByTestId('sidebar-mod-strip')).toBeNull();

      // Enable odd-tracker and verify clicking a spec row invokes onOpenFile
      enableMod('odd-tracker', 'sidebar');
      rerender(
        <Sidebar
          mode="chat"
          workspaces={[]}
          agents={[]}
          threads={[]}
          selectedWorkspaceId="ws-1"
          onSelectWorkspace={vi.fn()}
          selectedAgentId={null}
          onSelectAgent={vi.fn()}
          selectedThreadId="thread-1"
          onSelectThread={vi.fn()}
          onNewAgent={vi.fn()}
          onAddWorkspace={vi.fn()}
          onNewChat={vi.fn()}
          onOpenSettings={vi.fn()}
          appearance="dark"
          onToggleAppearance={vi.fn()}
          modRuntimeData={modData}
          onModAction={vi.fn()}
          onOpenFile={onOpenFile}
        />
      );

      const oddRow = await screen.findByText('Layouts Platform v2');
      fireEvent.click(oddRow);
      expect(onOpenFile).toHaveBeenCalledWith('odd/tasks/layouts-v2.md');
    } finally {
      scanSpy.mockRestore();
      showSpy.mockRestore();
      resetRegionModsState();
    }
  });
});

describe('Sidebar Phase 1 structural modes (right-edge resize, per-layout persistence, icon-rail)', () => {
  const originalInnerWidth = window.innerWidth;

  const setViewportWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: width,
    });
  };

  const makeProps = () => ({
    mode: 'chat' as const,
    workspaces: [
      { id: 'ws-1', displayName: 'Kite Core', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true },
      { id: 'ws-2', displayName: 'Docs', createdAtUnixMs: 2, lastOpenedAtUnixMs: 2, pinned: false, available: true },
    ],
    agents: [
      { id: 'a-1', name: 'Architect', engine: 'claude', purpose: '', avatar: null, createdAtUnixMs: 1, pinned: false, order: 0 },
    ],
    threads: [
      { id: 't-run', title: 'Build runner', workspaceId: 'ws-1', status: 'running' as const, provider: 'claude' as const },
      { id: 't-wait', title: 'Approve deploy', workspaceId: 'ws-2', status: 'waiting' as const, provider: 'codex' as const, pendingApproval: { requestId: 'req-1' } },
    ],
    selectedWorkspaceId: 'ws-1',
    onSelectWorkspace: vi.fn(),
    selectedAgentId: 'a-1',
    onSelectAgent: vi.fn(),
    selectedThreadId: 't-run',
    onSelectThread: vi.fn(),
    onNewAgent: vi.fn(),
    onAddWorkspace: vi.fn(),
    onNewChat: vi.fn(),
    onNewChatInWorkspace: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenCommandPalette: vi.fn(),
    onOpenAgentsHub: vi.fn(),
    appearance: 'dark' as const,
    onToggleAppearance: vi.fn(),
    workspaceGitSummaries: { 'ws-1': { branch: 'feat/v2', changedCount: 3 } },
  });

  beforeEach(async () => {
    setViewportWidth(1366);
    const runtime = await import('../lib/templates/templateRuntime');
    runtime.resetTemplateRuntimeForTests();
    runtime.resetLayoutPreferencesForTests();
    window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
  });

  afterEach(async () => {
    cleanup();
    const runtime = await import('../lib/templates/templateRuntime');
    runtime.resetTemplateRuntimeForTests();
    runtime.resetLayoutPreferencesForTests();
    window.localStorage.removeItem(SIDEBAR_WIDTH_STORAGE_KEY);
    setViewportWidth(originalInnerWidth);
  });

  it('inverts drag resize delta on right-positioned sidebar, persists per layoutId, and resets to layout seed on double-click', async () => {
    const runtime = await import('../lib/templates/templateRuntime');
    const { DEFAULT_KITE_TEMPLATE } = await import('../lib/templates/templateSchema');
    runtime.applyTemplateToDocument({
      ...DEFAULT_KITE_TEMPLATE,
      schemaVersion: 2,
      id: 'right-rail-test',
      name: 'Right Rail Test',
      layout: {
        ...DEFAULT_KITE_TEMPLATE.layout,
        sidebarPosition: 'right',
        sidebarMode: 'workspace-tree',
        proportions: { sidebarWidthPx: 240 },
      },
    });

    render(<Sidebar {...makeProps()} />);

    const aside = screen.getByTestId('sidebar');
    expect(aside).toHaveAttribute('data-sidebar-position', 'right');
    expect(aside).toHaveAttribute('data-motion-dir', 'panel-right');
    expect(aside).toHaveStyle({ width: '240px' });

    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });
    // Dragging LEFT (clientX decreases by 40) widens a right-edge sidebar from 240 -> 280
    fireEvent.pointerDown(grip, { button: 0, clientX: 1126 });
    fireEvent.pointerMove(window, { clientX: 1086 });
    expect(grip).toHaveAttribute('aria-valuenow', '280');
    fireEvent.pointerUp(window);

    expect(runtime.getLayoutResizeOverrides('right-rail-test').sidebarWidthPx).toBe(280);

    // Double-click resets override back to layout seed (240px)
    fireEvent.doubleClick(grip);
    expect(grip).toHaveAttribute('aria-valuenow', '240');
    expect(runtime.getLayoutResizeOverrides('right-rail-test').sidebarWidthPx).toBeUndefined();
  });

  it('renders 52px icon-rail mode with live status pips and hover/click flyout without changing rail geometry', async () => {
    const runtime = await import('../lib/templates/templateRuntime');
    const { DEFAULT_KITE_TEMPLATE } = await import('../lib/templates/templateSchema');
    runtime.applyTemplateToDocument({
      ...DEFAULT_KITE_TEMPLATE,
      schemaVersion: 2,
      id: 'focus-studio',
      name: 'Focus Studio',
      layout: {
        ...DEFAULT_KITE_TEMPLATE.layout,
        sidebarPosition: 'left',
        sidebarMode: 'icon-rail',
        sidebarVariant: 'compact-rail',
      },
    });

    const props = makeProps();
    render(<Sidebar {...props} />);

    const aside = screen.getByTestId('sidebar');
    expect(aside).toHaveAttribute('data-sidebar-mode', 'icon-rail');
    expect(aside).toHaveStyle({ width: '52px' });
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).not.toBeInTheDocument();

    // Live status pips for running and needs-you threads
    expect(aside.querySelector('[data-pip-status="running"]')).toBeInTheDocument();
    expect(aside.querySelector('[data-pip-status="needs-you"]')).toBeInTheDocument();

    // Hover/click a workspace icon opens flyout popover with full label & threads without altering 52px width
    const wsBtn = screen.getByRole('button', { name: /Kite Core/i });
    fireEvent.mouseEnter(wsBtn);
    const flyout = screen.getByTestId('icon-rail-flyout');
    expect(within(flyout).getByText('Kite Core')).toBeInTheDocument();
    expect(within(flyout).getByText('Build runner')).toBeInTheDocument();
    expect(aside).toHaveStyle({ width: '52px' });

    fireEvent.click(within(flyout).getByRole('button', { name: /Build runner/i }));
    expect(props.onSelectThread).toHaveBeenCalledWith('t-run');
  });

  it('mounts SidebarTopBarSlot above the roster only when a sidebar.top-bar mod passes showWhen', async () => {
    const { registerInstalledMod, resetModRegistryForTests } = await import('../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState } = await import('../lib/mods/modRuntime');
    const { batchPublishModHostSlices, resetModHostStoreForTests } = await import('../lib/mods/modHostContext');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    try {
      const { unmount } = render(<Sidebar {...makeProps()} />);
      expect(screen.queryByTestId('sidebar-top-bar-slot')).toBeNull();

      act(() => {
        registerInstalledMod({
          schemaVersion: 2,
          id: 'sidebar-triage-banner',
          name: 'Triage Banner',
          version: '1.0.0',
          description: 'Top-bar alert strip',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'workflow',
          runtimeKind: 'declarative',
          tags: ['triage'],
          iconName: 'activity',
          allowedRegions: ['sidebar.top-bar'],
          defaultRegion: 'sidebar.top-bar',
          dataSources: ['asks'],
          widgets: [
            {
              id: 'banner-ask',
              kind: 'status-pill',
              label: 'Approvals waiting',
              itemsSource: 'asks',
              showWhen: { key: 'asks.length', op: 'gt', value: 0 },
              slots: ['sidebar.top-bar'],
            },
          ],
        });
        enableMod('sidebar-triage-banner', 'sidebar.top-bar');
      });
      expect(screen.queryByTestId('sidebar-top-bar-slot')).toBeNull();

      act(() => {
        batchPublishModHostSlices({
          asks: [{ id: 'a1', kind: 'approval', title: 'Approve shell', threadId: 't-run', createdAtMs: 1 }],
        });
      });
      expect(screen.getByTestId('sidebar-top-bar-strip-sidebar-triage-banner')).toHaveTextContent('Approvals waiting');
      unmount();
    } finally {
      resetModRegistryForTests();
      resetRegionModsState();
      resetModHostStoreForTests();
    }
  });

  it('renders Group Rooms nav item in standard and icon-rail modes (replacing fixed Gallery) and switches files-first mode cleanly', async () => {
    const runtime = await import('../lib/templates/templateRuntime');
    const { DEFAULT_KITE_TEMPLATE } = await import('../lib/templates/templateSchema');
    const onOpenRooms = vi.fn();
    const onOpenMarketplace = vi.fn();

    const props = {
      ...makeProps(),
      mode: 'chat' as const,
      activeAgentNav: 'rooms' as const,
      groupRooms: [{ id: 'room-1', name: 'Release Ops', memberAgentIds: ['a-1'] }],
      onOpenRooms,
      marketplaceOpen: true,
      onOpenMarketplace,
    };

    const { rerender } = render(<Sidebar {...props} />);
    expect(screen.queryByTestId('sidebar-nav-group-rooms')).toBeNull();
    const navBtn = screen.getByTestId('sidebar-nav-marketplace');
    expect(navBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(navBtn);
    expect(onOpenMarketplace).toHaveBeenCalledTimes(1);

    // Apply files-first layout (ide-workbench)
    act(() => {
      runtime.applyTemplateToDocument({
        ...DEFAULT_KITE_TEMPLATE,
        schemaVersion: 2,
        id: 'ide-workbench',
        name: 'IDE Workbench',
        layout: {
          ...DEFAULT_KITE_TEMPLATE.layout,
          sidebarPosition: 'left',
          sidebarMode: 'files-first',
        },
      });
      window.dispatchEvent(new CustomEvent(runtime.TEMPLATE_CHANGED_EVENT));
    });
    rerender(<Sidebar {...props} />);

    expect(screen.getByTestId('sidebar-files-explorer-band')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('sidebar-files-to-threads'));
    expect(screen.queryByTestId('sidebar-files-explorer-band')).not.toBeInTheDocument();
    const returnFilesBtn = screen.getByTestId('sidebar-threads-to-files');
    fireEvent.click(returnFilesBtn);
    expect(screen.getByTestId('sidebar-files-explorer-band')).toBeInTheDocument();

    // Switch to icon-rail mode and confirm Customizations icon button renders while Group Rooms stays absent
    act(() => {
      runtime.applyTemplateToDocument({
        ...DEFAULT_KITE_TEMPLATE,
        schemaVersion: 2,
        id: 'agent-kanban',
        name: 'Agent Board',
        layout: {
          ...DEFAULT_KITE_TEMPLATE.layout,
          sidebarPosition: 'left',
          sidebarMode: 'icon-rail',
        },
      });
      window.dispatchEvent(new CustomEvent(runtime.TEMPLATE_CHANGED_EVENT));
    });
    rerender(<Sidebar {...props} />);

    expect(screen.queryByTestId('sidebar-nav-group-rooms')).toBeNull();
    const railNavBtn = screen.getByTestId('sidebar-nav-marketplace');
    expect(railNavBtn).toHaveClass('icon-rail__btn--active');
    fireEvent.click(railNavBtn);
    expect(onOpenMarketplace).toHaveBeenCalledTimes(2);
  });

  it('surfaces active/waiting/unread agent conversations from list_agent_rail_activity in SidebarAgentsBand and forwards onSelectAgentThread', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_availability') {
        return { hasProbed: true, phase: 'ready', teammates: [{ engine: 'claude', installed: true }] };
      }
      if (cmd === 'list_agent_rail_activity') {
        return [
          {
            agentId: 'a-1',
            runningCount: 1,
            unreadCount: 1,
            childRuns: [
              {
                id: 't-agent-run',
                threadId: 't-agent-run',
                title: 'Inspect workspace hooks',
                status: 'running',
                attention: 'running',
                provider: 'claude',
              },
              {
                id: 't-agent-unread',
                threadId: 't-agent-unread',
                title: 'Routine: Daily summary',
                status: 'unread',
                attention: 'unread',
                unread: true,
                provider: 'claude',
              },
            ],
          },
        ];
      }
      return null;
    });

    const onSelectAgentThread = vi.fn();
    render(
      <Sidebar
        {...makeProps()}
        activeThreadSurface="agent"
        selectedAgentThreadId="t-agent-run"
        onSelectAgentThread={onSelectAgentThread}
      />,
    );

    const toggleBtn = await screen.findByRole('button', {
      name: 'Expand conversations for Architect',
    });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(toggleBtn).toHaveTextContent('2');

    fireEvent.click(toggleBtn);
    const activeConv = screen.getByRole('button', { name: /^Inspect workspace hooks,/i });
    expect(activeConv).toHaveAttribute('aria-current', 'page');

    const unreadConv = screen.getByRole('button', { name: /^Routine: Daily summary,/i });
    fireEvent.click(unreadConv);
    expect(onSelectAgentThread).toHaveBeenCalledWith('a-1', 't-agent-unread');
  });

  it('pins an agent conversation from SidebarAgentsBand and refreshes list_agent_rail_activity to retain it once read', async () => {
    let isPinned = false;
    let isUnread = true;
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'get_agent_availability') {
        return { hasProbed: true, phase: 'ready', teammates: [{ engine: 'claude', installed: true }] };
      }
      if (cmd === 'set_chat_thread_pinned') {
        isPinned = Boolean(args?.pinned);
        return { id: args?.threadId, pinned: isPinned };
      }
      if (cmd === 'list_agent_rail_activity') {
        const childRuns = isUnread || isPinned
          ? [
              {
                id: 't-agent-keep',
                threadId: 't-agent-keep',
                title: 'Release Checklist',
                status: isUnread ? 'unread' : 'pinned',
                attention: isUnread ? 'unread' : 'pinned',
                unread: isUnread,
                pinned: isPinned,
                provider: 'claude',
              },
            ]
          : [];
        return [
          {
            agentId: 'a-1',
            runningCount: 0,
            unreadCount: isUnread ? 1 : 0,
            childRuns,
          },
        ];
      }
      return null;
    });

    render(
      <Sidebar
        {...makeProps()}
        activeThreadSurface="agent"
        selectedAgentThreadId={null}
      />,
    );

    const toggleBtn = await screen.findByRole('button', {
      name: 'Expand conversations for Architect',
    });
    fireEvent.click(toggleBtn);

    const pinBtn = screen.getByRole('button', { name: 'Pin Release Checklist' });
    await act(async () => {
      fireEvent.click(pinBtn);
    });

    expect(mockInvokeCommand).toHaveBeenCalledWith('set_chat_thread_pinned', {
      supportedSchemaVersion: 1,
      threadId: 't-agent-keep',
      pinned: true,
    });

    // Simulate reading the conversation -> unread becomes false, kite:threads-changed refreshes rail activity
    isUnread = false;
    await act(async () => {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      await new Promise((r) => setTimeout(r, 180));
    });

    expect(screen.getByText('Release Checklist')).toBeInTheDocument();
    expect(screen.getByText('Pinned')).toBeInTheDocument();
  });

  it('forwards totalConversationCount from list_agent_rail_activity and loads extra conversations only on Show more click', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_availability') {
        return { hasProbed: true, phase: 'ready', teammates: [{ engine: 'claude', installed: true }] };
      }
      if (cmd === 'list_agent_rail_activity') {
        return [
          {
            agentId: 'a-1',
            runningCount: 0,
            unreadCount: 0,
            totalConversationCount: 5,
            childRuns: [
              { id: 't-1', threadId: 't-1', title: 'Conv 1', status: 'idle', attention: 'idle', unread: false },
              { id: 't-2', threadId: 't-2', title: 'Conv 2', status: 'idle', attention: 'idle', unread: false },
              { id: 't-3', threadId: 't-3', title: 'Conv 3', status: 'idle', attention: 'idle', unread: false },
            ],
          },
        ];
      }
      if (cmd === 'list_agent_chat_summaries') {
        return {
          summaries: [
            { id: 't-4', title: 'Conv 4', status: 'idle', unread: false },
            { id: 't-5', title: 'Conv 5', status: 'idle', unread: false },
          ],
          totalCount: 5,
          hasMore: false,
        };
      }
      return null;
    });

    render(
      <Sidebar
        {...makeProps()}
        activeThreadSurface="agent"
        selectedAgentThreadId={null}
      />,
    );

    const toggleBtn = await screen.findByRole('button', {
      name: 'Expand conversations for Architect',
    });
    expect(toggleBtn).toHaveTextContent('5');
    expect(mockInvokeCommand).not.toHaveBeenCalledWith('list_agent_chat_summaries', expect.anything());

    fireEvent.click(toggleBtn);
    expect(screen.getByText('Conv 1')).toBeInTheDocument();
    expect(mockInvokeCommand).not.toHaveBeenCalledWith('list_agent_chat_summaries', expect.anything());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show more (2)' }));
    });

    expect(mockInvokeCommand).toHaveBeenCalledWith('list_agent_chat_summaries', {
      agentId: 'a-1',
      offset: 0,
      limit: 10,
      excludeIds: ['t-1', 't-2', 't-3'],
    });
    expect(screen.getByText('Conv 4')).toBeInTheDocument();
    expect(screen.getByText('Conv 5')).toBeInTheDocument();
  });

  it('keeps Sidebar DOM warm across hide/show toggles without remounting and defers post-unhide activity polling', async () => {
    vi.useFakeTimers();
    try {
      const { getCachedVisibleLeftSidebarWidth } = await import('./sidebar/sidebarWidthCache');
      mockInvokeCommand.mockImplementation(async (cmd: string) => {
        if (cmd === 'get_agent_availability') {
          return { hasProbed: true, phase: 'ready', teammates: [{ engine: 'claude', installed: true }] };
        }
        if (cmd === 'list_agent_rail_activity') {
          return [];
        }
        return null;
      });

      const onRailPresenceChange = vi.fn();
      const baseProps = {
        mode: 'chat' as const,
        workspaces: [
          {
            id: 'ws-warm',
            displayName: 'Warm Repo',
            createdAtUnixMs: 1,
            lastOpenedAtUnixMs: 2,
            pinned: false,
            available: true,
          },
        ],
        agents: [
          {
            id: 'a-warm',
            name: 'Warm Architect',
            engine: 'claude',
            purpose: '',
            avatar: null,
            createdAtUnixMs: 1,
            pinned: false,
            order: 0,
          },
        ],
        threads: [
          {
            id: 't-warm-1',
            title: 'Warm Thread Row',
            provider: 'claude',
            status: 'idle' as const,
            pinned: false,
            unread: false,
            workspaceId: 'ws-warm',
            createdAtUnixMs: 1,
            updatedAtUnixMs: 2,
          },
        ],
        selectedWorkspaceId: 'ws-warm',
        onSelectWorkspace: vi.fn(),
        selectedAgentId: null,
        onSelectAgent: vi.fn(),
        selectedThreadId: 't-warm-1',
        onSelectThread: vi.fn(),
        accountName: 'Dev',
        accountTier: 'FREE',
        accountTierPaid: false,
        onNewAgent: vi.fn(),
        onAddWorkspace: vi.fn(),
        onNewChat: vi.fn(),
        onNewAgentChat: vi.fn(),
        onCopyWorkspacePath: vi.fn(),
        onTogglePinWorkspace: vi.fn(),
        onTogglePinAgent: vi.fn(),
        onMoveAgent: vi.fn(),
        onDeleteAgent: vi.fn(),
        onOpenAgentSettings: vi.fn(),
        onRenameWorkspace: vi.fn(),
        onRemoveWorkspaceFromList: vi.fn(),
        onMoveWorkspace: vi.fn(),
        onNewWorkspaceSession: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenArchivedChats: vi.fn(),
        onConnectSsh: vi.fn(),
        appearance: 'dark' as const,
        onToggleAppearance: vi.fn(),
        onRailPresenceChange,
      };

      const { rerender } = render(<Sidebar {...baseProps} hidden={false} />);
      await act(async () => {
        await Promise.resolve();
      });

      const initialAside = screen.getByTestId('sidebar');
      const initialThreadNode = screen.getByText('Warm Thread Row');
      expect(initialAside.hidden).toBe(false);
      expect(getCachedVisibleLeftSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);

      const initialActivityCalls = mockInvokeCommand.mock.calls.filter(
        ([cmd]) => cmd === 'list_agent_rail_activity'
      ).length;
      expect(initialActivityCalls).toBeGreaterThanOrEqual(1);

      // Hide sidebar: exits with GPU class then becomes [hidden] without unmounting DOM subtree.
      rerender(<Sidebar {...baseProps} hidden={true} />);
      expect(initialAside).toHaveClass('sidebar--exiting');
      act(() => {
        vi.advanceTimersByTime(130);
      });
      expect(screen.getByTestId('sidebar')).toBe(initialAside);
      expect(initialAside.hidden).toBe(true);
      expect(onRailPresenceChange).toHaveBeenLastCalledWith(false);
      expect(getCachedVisibleLeftSidebarWidth()).toBe(0);

      // Reopen sidebar: exact same DOM element & ThreadRoster node stay warm (zero remount)
      // and activity poll defers until after the 160ms GPU slide settles.
      mockInvokeCommand.mockClear();
      rerender(<Sidebar {...baseProps} hidden={false} />);
      expect(screen.getByTestId('sidebar')).toBe(initialAside);
      expect(screen.getByText('Warm Thread Row')).toBe(initialThreadNode);
      expect(initialAside.hidden).toBe(false);
      expect(initialAside).toHaveClass('sidebar--entering');
      expect(onRailPresenceChange).toHaveBeenLastCalledWith(true);
      expect(getCachedVisibleLeftSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);
      expect(
        mockInvokeCommand.mock.calls.filter(([cmd]) => cmd === 'list_agent_rail_activity')
      ).toHaveLength(0);

      await act(async () => {
        vi.advanceTimersByTime(190);
        await Promise.resolve();
      });
      expect(initialAside).not.toHaveClass('sidebar--entering');
      expect(
        mockInvokeCommand.mock.calls.filter(([cmd]) => cmd === 'list_agent_rail_activity')
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
