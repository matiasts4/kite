import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { resolveSurfaceNode, type SurfaceRenderContext } from './surfaceRegistry';
import type { ModRuntimeDataContext } from '../mods/modTypes';

vi.mock('../../components/views/FilesView', () => ({
  FilesView: (props: { workspaceId: string | null }) => (
    <div data-testid="mock-files-view">Files:{props.workspaceId}</div>
  ),
}));

vi.mock('../../components/views/diffs/DiffsView', () => ({
  DiffsView: (props: { workspaceId: string | null }) => (
    <div data-testid="mock-diffs-view">Diffs:{props.workspaceId}</div>
  ),
}));

vi.mock('../../components/views/BrowserView', () => ({
  BrowserView: (props: { workspaceId: string | null }) => (
    <div data-testid="mock-browser-view">Browser:{props.workspaceId}</div>
  ),
}));

vi.mock('../../components/views/TicketsView', () => ({
  TicketsView: (props: { selectedWorkspaceId: string | null }) => (
    <div data-testid="mock-tickets-view">Tasks:{props.selectedWorkspaceId}</div>
  ),
}));

vi.mock('../../components/mods/RegionModHost', () => ({
  RegionModHost: (props: { modId: string; region: string }) => (
    <div data-testid="mock-region-mod-host">
      {props.region}:{props.modId}
    </div>
  ),
}));

vi.mock('../../components/views/SidecarPanelView', () => ({
  SidecarPanelView: (props: { sidecarId: string; viewPath?: string }) => (
    <div data-testid="mock-sidecar-view">
      {props.sidecarId}:{props.viewPath ?? 'default'}
    </div>
  ),
}));

vi.mock('../../components/views/plugins/McpAppFrame', () => ({
  McpAppFrame: (props: { serverName: string; resourceUri: string }) => (
    <div data-testid="mock-mcp-frame">
      {props.serverName}:{props.resourceUri}
    </div>
  ),
}));

vi.mock('../../components/layout-composer/IdeStatusBand', () => ({
  IdeStatusBand: () => <div data-testid="mock-ide-status-band">IDE Status</div>,
}));

const BASE_MOD_DATA: ModRuntimeDataContext = {
  workspaceName: 'Kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 1,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Test Thread',
  quotasSummaryPct: 40,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude',
  tasksPendingCount: 1,
  tasksInProgressCount: 1,
  tasksCompletedCount: 2,
  sessionElapsedLabel: '00:05:00',
  skillsTotalCount: 3,
  contextOccupancyPct: 32,
};

function makeContext(overrides?: Partial<SurfaceRenderContext>): SurfaceRenderContext {
  return {
    workspaceNode: <div data-testid="live-workspace-node">WORKSPACE</div>,
    workspaces: [
      {
        id: 'ws-1',
        displayName: 'Kite',
        createdAtUnixMs: 1,
        lastOpenedAtUnixMs: 1,
        pinned: false,
        available: true,
      },
    ],
    threads: [],
    agents: [],
    selectedWorkspaceId: 'ws-1',
    selectedThreadId: 'th-1',
    workMode: 'chat',
    scopeKey: 'thread:th-1',
    isOccluded: false,
    rightDockOpen: false,
    onSelectThread: vi.fn(),
    onSelectWorkspace: vi.fn(),
    modRuntimeData: BASE_MOD_DATA,
    onModAction: vi.fn(),
    ...overrides,
  };
}

describe('surfaceRegistry', () => {
  it('returns workspaceNode directly for workspace surface', () => {
    const ctx = makeContext();
    const node = resolveSurfaceNode('workspace', ctx);
    expect(node).toBe(ctx.workspaceNode);
  });

  it('resolves files, diffs, browser, tasks, mod, sidecar, mcp, and band surfaces', async () => {
    const ctx = makeContext();

    render(
      <>
        {resolveSurfaceNode('files', ctx)}
        {resolveSurfaceNode('diffs', ctx)}
        {resolveSurfaceNode('browser', ctx)}
        {resolveSurfaceNode('tasks', ctx)}
        {resolveSurfaceNode('mod:git-timeline', ctx)}
        {resolveSurfaceNode('plugin-sidecar:my-sidecar', ctx, { viewPath: '/panel' })}
        {resolveSurfaceNode('plugin-mcp:my-mcp', ctx, { resourceUri: 'ui://custom' })}
        {resolveSurfaceNode('band:ide-status-strip', ctx)}
      </>
    );

    expect(await screen.findByTestId('mock-files-view')).toHaveTextContent('Files:ws-1');
    expect(await screen.findByTestId('mock-diffs-view')).toHaveTextContent('Diffs:ws-1');
    expect(screen.getByTestId('mock-browser-view')).toHaveTextContent('Browser:ws-1');
    expect(screen.getByTestId('mock-tickets-view')).toHaveTextContent('Tasks:ws-1');
    expect(screen.getByTestId('mock-region-mod-host')).toHaveTextContent('right-dock:git-timeline');
    expect(await screen.findByTestId('mock-sidecar-view')).toHaveTextContent('my-sidecar:/panel');
    expect(await screen.findByTestId('mock-mcp-frame')).toHaveTextContent('my-mcp:ui://custom');
    expect(screen.getByTestId('mock-ide-status-band')).toBeInTheDocument();
  });

  it('renders terminal launcher fallback and dispatches kite:shortcut-pane-action', () => {
    const ctx = makeContext();
    const listener = vi.fn();
    window.addEventListener('kite:shortcut-pane-action', listener);

    render(<>{resolveSurfaceNode('terminal', ctx)}</>);
    const btn = screen.getByRole('button', { name: /open terminal/i });
    fireEvent.click(btn);

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({
      action: 'new-terminal',
    });
    window.removeEventListener('kite:shortcut-pane-action', listener);
  });

  it('isolates errors in non-workspace surfaces inside ErrorBoundary', () => {
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeContext();

    render(<>{resolveSurfaceNode('band:nonexistent-band', ctx)}</>);
    expect(screen.getByTestId('surface-unknown-band:nonexistent-band')).toBeInTheDocument();

    consoleErr.mockRestore();
  });
});
