import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_WIDTH_STORAGE_KEY } from './Sidebar';

const { mockInvokeCommand } = vi.hoisted(() => ({
  mockInvokeCommand: vi.fn(),
}));

vi.mock('../lib/ipc', () => ({
  invokeCommand: mockInvokeCommand,
  isTauriEnvironment: () => true,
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
    expect(grip).toHaveAttribute('aria-valuemax', '360');
    expect(grip).toHaveAttribute('aria-valuenow', String(SIDEBAR_DEFAULT_WIDTH));
    expect(screen.getByTestId('sidebar')).toHaveStyle({ width: '252px' });
  });

  it('resizes via keyboard arrows/Home/End, clamps to [200, 360], and persists', () => {
    renderSidebar();
    const grip = screen.getByRole('separator', { name: 'Resize sidebar' });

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
    expect(grip).toHaveAttribute('aria-valuenow', '360');
    fireEvent.keyDown(grip, { key: 'ArrowRight' });
    expect(grip).toHaveAttribute('aria-valuenow', '360');
    expect(window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe('360');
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

    fireEvent.click(within(agentsBand).getByRole('button', { name: 'Group Rooms' }));
    expect(onOpenRooms).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Routines' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);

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
    fireEvent.click(screen.getByRole('button', { name: 'Command palette' }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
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
});
