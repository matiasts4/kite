import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
