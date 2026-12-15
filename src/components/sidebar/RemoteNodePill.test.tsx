import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { OPEN_REMOTE_WORKSPACE_EVENT } from '../../lib/remoteNodeNav';
import { OPEN_SETTINGS_EVENT } from '../../lib/settingsNav';
import { RemoteNodePill } from './RemoteNodePill';

const mockUseRemoteNodes = vi.fn();

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => mockUseRemoteNodes(),
}));

function makeHookState(overrides: Record<string, unknown> = {}) {
  return {
    nodes: [],
    loading: false,
    error: null,
    busyNodeId: null,
    busyAction: null,
    lastSyncByNodeId: {},
    refresh: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue(null),
    disconnect: vi.fn().mockResolvedValue(null),
    remove: vi.fn().mockResolvedValue(undefined),
    setAutoConnect: vi.fn().mockResolvedValue(null),
    syncConfig: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

function makeNode(overrides: Record<string, unknown> = {}) {
  return {
    id: 'node-vps-1',
    name: 'Ubuntu Build VPS',
    baseUrl: 'https://my-vps.tailnet.ts.net',
    deviceId: 'dev-1',
    hostName: 'my-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.123',
    status: 'connected',
    latencyMs: 24,
    lastConnectedAtUnixMs: 1730000000000,
    lastError: null,
    hasToken: true,
    autoConnect: true,
    workspaceCount: 3,
    agentCount: 5,
    liveRunCount: 2,
    pendingApprovalCount: 4,
    lastSyncedAtUnixMs: null,
    ...overrides,
  };
}

describe('RemoteNodePill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders null when zero remote nodes are configured', () => {
    mockUseRemoteNodes.mockReturnValue(makeHookState({ nodes: [] }));

    const { container } = render(<RemoteNodePill onOpenSettings={vi.fn()} />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('remote-node-pill')).not.toBeInTheDocument();
  });

  it('renders primary active node, latency, extra count badge, and pending approvals pill', () => {
    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [
          makeNode({ id: 'node-1', name: 'Build VPS', status: 'connected', latencyMs: 24, pendingApprovalCount: 2 }),
          makeNode({ id: 'node-2', name: 'Staging VPS', status: 'reconnecting', latencyMs: null, pendingApprovalCount: 1 }),
        ],
      })
    );

    render(<RemoteNodePill onOpenSettings={vi.fn()} />);

    const pill = screen.getByTestId('remote-node-pill');
    expect(pill).toHaveTextContent('Build VPS');
    expect(screen.getByTestId('remote-node-pill-dot')).toHaveAttribute('data-status', 'connected');
    expect(screen.getByTestId('remote-node-pill-extra')).toHaveTextContent('+1');
    expect(screen.getByTestId('remote-node-pill-latency')).toHaveTextContent('24ms');
    expect(screen.getByTestId('remote-node-pill-approvals')).toHaveTextContent('3 approvals');
  });

  it('opens popover on click, triggers connect, disconnect, syncConfig(merge), and onOpenSettings, and closes on Escape', async () => {
    const user = userEvent.setup();
    const connect = vi.fn().mockResolvedValue(null);
    const disconnect = vi.fn().mockResolvedValue(null);
    const syncConfig = vi.fn().mockResolvedValue(null);
    const onOpenSettings = vi.fn();

    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [
          makeNode({
            id: 'node-connected',
            name: 'Prod VPS',
            status: 'connected',
            latencyMs: 18,
            workspaceCount: 2,
            agentCount: 4,
            liveRunCount: 1,
            pendingApprovalCount: 0,
          }),
          makeNode({
            id: 'node-offline',
            name: 'Backup VPS',
            status: 'disconnected',
            latencyMs: null,
            workspaceCount: null,
            agentCount: null,
            liveRunCount: null,
            pendingApprovalCount: null,
          }),
        ],
        lastSyncByNodeId: {
          'node-connected': {
            nodeId: 'node-connected',
            direction: 'merge',
            dryRun: false,
            syncedAtUnixMs: 1730000010000,
            localApplied: {
              agentsAdded: 1,
              agentsUpdated: 1,
              playbooksAdded: 0,
              playbooksUpdated: 1,
              campaignsAdded: 0,
              campaignsUpdated: 0,
              preferencesUpdated: 0,
            },
            remoteApplied: {
              agentsAdded: 0,
              agentsUpdated: 1,
              playbooksAdded: 0,
              playbooksUpdated: 0,
              campaignsAdded: 0,
              campaignsUpdated: 0,
              preferencesUpdated: 1,
            },
            skippedSensitiveCount: 0,
            warnings: [],
          },
        },
        connect,
        disconnect,
        syncConfig,
      })
    );

    render(<RemoteNodePill onOpenSettings={onOpenSettings} />);

    expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('remote-node-pill'));

    const popover = screen.getByTestId('remote-node-popover');
    expect(popover).toBeInTheDocument();
    expect(screen.getByTestId('remote-node-sync-summary-node-connected')).toHaveTextContent('Synced 5 items');

    // Refresh connected node
    await user.click(screen.getByRole('button', { name: 'Refresh Prod VPS' }));
    expect(connect).toHaveBeenCalledWith('node-connected');

    // Connect disconnected node
    await user.click(screen.getByRole('button', { name: 'Connect Backup VPS' }));
    expect(connect).toHaveBeenCalledWith('node-offline');

    // Disconnect connected node
    await user.click(screen.getByRole('button', { name: 'Disconnect Prod VPS' }));
    expect(disconnect).toHaveBeenCalledWith('node-connected');

    // Sync config with merge direction
    await user.click(screen.getByRole('button', { name: 'Sync config with Prod VPS' }));
    expect(syncConfig).toHaveBeenCalledWith('node-connected', 'merge');

    // Dismiss on Escape
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();

    // Re-open and click Manage Remote Nodes (routes straight to Settings -> Remote)
    const settingsEvents: CustomEvent[] = [];
    const onSettingsEvent = (ev: Event) => settingsEvents.push(ev as CustomEvent);
    window.addEventListener(OPEN_SETTINGS_EVENT, onSettingsEvent);
    try {
      await user.click(screen.getByTestId('remote-node-pill'));
      await user.click(screen.getByRole('button', { name: 'Manage Remote Nodes' }));
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      expect(settingsEvents).toHaveLength(1);
      expect(settingsEvents[0].detail).toEqual({ tab: 'remote', provider: undefined });
      expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener(OPEN_SETTINGS_EVENT, onSettingsEvent);
    }
  });

  it('dispatches OPEN_REMOTE_WORKSPACE_EVENT with nodeId and closes popover on Open Workspace click', async () => {
    const user = userEvent.setup();
    const openEvents: CustomEvent[] = [];
    const onOpenWorkspace = (ev: Event) => openEvents.push(ev as CustomEvent);
    window.addEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);

    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [makeNode({ id: 'node-vps-open', name: 'Prod VPS', status: 'connected' })],
      })
    );

    try {
      render(<RemoteNodePill onOpenSettings={vi.fn()} />);

      await user.click(screen.getByTestId('remote-node-pill'));
      expect(screen.getByTestId('remote-node-popover')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Open workspace for Prod VPS' }));
      expect(openEvents).toHaveLength(1);
      expect(openEvents[0].detail).toEqual({ nodeId: 'node-vps-open', mode: 'node-ops' });
      expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);
    }
  });

  it('switches labels live between English and Spanish', async () => {
    const user = userEvent.setup();
    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [
          makeNode({
            id: 'node-1',
            name: 'Build VPS',
            status: 'reconnecting',
            latencyMs: 30,
            pendingApprovalCount: 1,
          }),
        ],
      })
    );

    render(<RemoteNodePill onOpenSettings={vi.fn()} />);

    expect(screen.getByTestId('remote-node-pill-approvals')).toHaveTextContent('1 approval');
    await user.click(screen.getByTestId('remote-node-pill'));
    expect(screen.getByRole('button', { name: 'Open workspace for Build VPS' })).toHaveTextContent(
      'Open Workspace'
    );
    expect(screen.getByRole('button', { name: 'Manage Remote Nodes' })).toBeInTheDocument();
    expect(screen.getByText('Reconnecting')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('remote-node-pill-approvals')).toHaveTextContent('1 aprobación');
    expect(
      screen.getByRole('button', { name: 'Abrir espacio de trabajo de Build VPS' })
    ).toHaveTextContent('Abrir espacio');
    expect(screen.getByRole('button', { name: 'Administrar nodos remotos' })).toBeInTheDocument();
    expect(screen.getByText('Reconectando')).toBeInTheDocument();
  });

  it('portals the popover to document.body, keeps it open on inside mousedown, and closes on outside mousedown', async () => {
    const user = userEvent.setup();
    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [makeNode({ id: 'node-portal', name: 'Portal VPS', status: 'connected' })],
      })
    );

    const { container } = render(<RemoteNodePill onOpenSettings={vi.fn()} />);

    await user.click(screen.getByTestId('remote-node-pill'));
    const popover = screen.getByTestId('remote-node-popover');

    expect(popover.parentElement).toBe(document.body);
    expect(container.contains(popover)).toBe(false);

    // Mousedown inside the portaled popover must not dismiss it
    fireEvent.mouseDown(popover);
    expect(screen.getByTestId('remote-node-popover')).toBeInTheDocument();

    // Mousedown outside both trigger and popover dismisses it
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();
  });

  it('supports direct Overview and Approvals quick-jumps from the node card', async () => {
    const user = userEvent.setup();
    const openEvents: CustomEvent[] = [];
    const onOpenWorkspace = (ev: Event) => openEvents.push(ev as CustomEvent);
    window.addEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);

    mockUseRemoteNodes.mockReturnValue(
      makeHookState({
        nodes: [
          makeNode({
            id: 'node-quick',
            name: 'Prod VPS',
            status: 'connected',
            pendingApprovalCount: 2,
          }),
        ],
      })
    );

    try {
      render(<RemoteNodePill onOpenSettings={vi.fn()} />);

      await user.click(screen.getByTestId('remote-node-pill'));
      await user.click(screen.getByRole('button', { name: 'Open overview for Prod VPS' }));
      expect(openEvents[0].detail).toEqual({ nodeId: 'node-quick', tab: 'overview', mode: 'node-ops' });
      expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('remote-node-pill'));
      await user.click(screen.getByRole('button', { name: 'Review pending approvals for Prod VPS' }));
      expect(openEvents[1].detail).toEqual({ nodeId: 'node-quick', tab: 'approvals', mode: 'node-ops' });
      expect(screen.queryByTestId('remote-node-popover')).not.toBeInTheDocument();
    } finally {
      window.removeEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);
    }
  });
});
