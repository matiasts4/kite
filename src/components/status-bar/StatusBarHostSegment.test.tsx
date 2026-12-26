// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RemoteNodeInfo } from '../../lib/ipc/remote';
import { SSH_RECENT_WORKSPACES_KEY } from './StatusBarHostsPopover';

const mockState = vi.hoisted(() => ({
  nodes: [] as RemoteNodeInfo[],
  remoteEntries: [] as Array<{ node: RemoteNodeInfo; entry: Record<string, unknown> }>,
  loading: false,
  error: null as string | null,
  busyNodeId: null as string | null,
  refresh: vi.fn(async () => {}),
  connect: vi.fn(async () => null),
  syncConfig: vi.fn(async () => ({ ok: true })),
}));

const openRemoteThreadMock = vi.hoisted(() => vi.fn());
const openRemoteWorkspaceMock = vi.hoisted(() => vi.fn());
const remoteNodeUpdateMock = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, message: 'Up to date', appVersion: '0.1.158' }))
);

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => ({
    nodes: mockState.nodes,
    connectedNodes: mockState.nodes.filter((node) => node.status === 'connected'),
    loading: mockState.loading,
    error: mockState.error,
    busyNodeId: mockState.busyNodeId,
    busyAction: null,
    lastSyncByNodeId: {},
    refresh: mockState.refresh,
    connect: mockState.connect,
    disconnect: vi.fn(async () => null),
    remove: vi.fn(async () => {}),
    setAutoConnect: vi.fn(async () => null),
    setPolicy: vi.fn(async () => null),
    syncConfig: mockState.syncConfig,
  }),
}));

vi.mock('../../lib/remote/remoteNodeStore', () => ({
  useAllRemoteThreads: () => mockState.remoteEntries,
}));

vi.mock('../../lib/ipc/remote', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/ipc/remote')>();
  return {
    ...actual,
    remoteNodeUpdate: remoteNodeUpdateMock,
  };
});

vi.mock('../../lib/remoteNodeNav', () => ({
  openRemoteThread: openRemoteThreadMock,
  openRemoteWorkspace: openRemoteWorkspaceMock,
}));

vi.mock('../../hooks/useAppUpdater', () => ({
  CURRENT_APP_VERSION: '0.1.158',
}));

import { StatusBarHostSegment } from './StatusBarHostSegment';

function makeNode(overrides: Partial<RemoteNodeInfo> & { id: string; name: string }): RemoteNodeInfo {
  return {
    baseUrl: `https://${overrides.name}.local:7777`,
    deviceId: null,
    hostName: `${overrides.name}.local`,
    protocol: 'v1',
    appVersion: '0.1.0',
    status: 'disconnected',
    latencyMs: null,
    lastConnectedAtUnixMs: null,
    lastError: null,
    hasToken: true,
    ...overrides,
  };
}

describe('StatusBarHostSegment & StatusBarHostsPopover', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockState.nodes = [];
    mockState.remoteEntries = [];
    mockState.loading = false;
    mockState.error = null;
    mockState.busyNodeId = null;
    mockState.refresh.mockClear();
    mockState.connect.mockClear();
    mockState.syncConfig.mockClear();
    openRemoteThreadMock.mockClear();
    openRemoteWorkspaceMock.mockClear();
    remoteNodeUpdateMock.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('toggles upward Hosts popover with Local Machine row and aria state without jumping to SSH modal', () => {
    const onOpenHosts = vi.fn();
    render(<StatusBarHostSegment onOpenHosts={onOpenHosts} />);

    const trigger = screen.getByTestId('statusbar-host-segment');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('data-host-mode')).toBe('local');
    expect(trigger.textContent).toContain('Local');

    fireEvent.click(trigger);

    expect(onOpenHosts).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const popover = screen.getByTestId('statusbar-hosts-popover');
    expect(popover.getAttribute('role')).toBe('dialog');
    expect(popover.getAttribute('data-placement')).toBe('top');
    expect(screen.getByTestId('statusbar-host-row-local').textContent).toContain('Local Machine');
    expect(screen.getByTestId('statusbar-hosts-online-count').textContent).toContain('1 online');
    expect(screen.queryByTestId('statusbar-hosts-search')).toBeNull();
  });

  it('lists deduplicated remote nodes and saved SSH hosts ordered by status with error disclosure', () => {
    mockState.nodes = [
      makeNode({ id: 'n-offline', name: 'staging-box', status: 'disconnected' }),
      makeNode({ id: 'n-online', name: 'gpu-box', status: 'connected' }),
      makeNode({
        id: 'n-err',
        name: 'auth-fail-node',
        status: 'error',
        lastError: 'HTTP 401 unauthorized token',
      }),
    ];
    window.localStorage.setItem(
      SSH_RECENT_WORKSPACES_KEY,
      JSON.stringify([
        {
          id: 'ssh-dup',
          host: 'gpu-box.local',
          username: 'dev',
          folder: '~/app',
          port: 22,
          lastConnectedAtUnixMs: 1,
        },
        {
          id: 'ssh-unique',
          host: 'bastion.example.com',
          username: 'ops',
          folder: '~/infra',
          port: 22,
          lastConnectedAtUnixMs: 2,
        },
      ])
    );

    render(<StatusBarHostSegment />);
    fireEvent.click(screen.getByTestId('statusbar-host-segment'));

    expect(screen.getByTestId('statusbar-hosts-online-count').textContent).toContain('2 online');

    const rows = screen.getAllByRole('listitem');
    expect(rows[0].textContent).toContain('Local Machine');
    expect(rows[1].textContent).toContain('gpu-box');
    expect(rows[2].textContent).toContain('auth-fail-node');
    expect(rows[3].textContent).toContain('staging-box');
    expect(rows[4].textContent).toContain('ops@bastion.example.com');
    expect(rows).toHaveLength(5);

    const errorStrip = screen.getByTestId('statusbar-host-error-n-err');
    expect(errorStrip.textContent).toContain('Authentication failed');

    fireEvent.click(screen.getByTestId('statusbar-host-retry-n-err'));
    expect(mockState.connect).toHaveBeenCalledWith('n-err');

    // Connected node expands inline Node Ops instead of jumping to RemoteNodeWorkspaceView
    fireEvent.click(screen.getByTestId('statusbar-host-action-n-online'));
    expect(openRemoteWorkspaceMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('statusbar-host-ops-n-online')).toBeTruthy();
  });

  it('shows version drift, inline Sync Config & Update actions, and jumps to pending remote approval thread natively', async () => {
    const vpsNode = makeNode({
      id: 'n-vps',
      name: 'Ubuntu VPS',
      status: 'connected',
      appVersion: '0.1.154',
      latencyMs: 24,
      hostProfile: {
        os: 'linux',
        arch: 'x86_64',
        defaultShell: 'bash',
        guiCapable: false,
        toolchains: ['cargo'],
        providers: ['antigravity'],
        mcpServers: [],
        hostName: 'ubuntu-vps',
        appVersion: '0.1.154',
        detectedAtUnixMs: 1,
      },
    });
    mockState.nodes = [vpsNode];
    mockState.remoteEntries = [
      {
        node: vpsNode,
        entry: {
          bootstrap: { appVersion: '0.1.154' },
          hostProfile: vpsNode.hostProfile,
          workspaces: [{ id: 'ws-remote-kite', name: 'kite', displayName: 'Kite' }],
          liveRuns: [{ threadId: 'rthr-1', status: 'running' }],
          pendingApprovals: [{ threadId: 'rthr-approve', workspaceId: 'ws-remote-kite' }],
        },
      },
    ];

    render(<StatusBarHostSegment />);
    fireEvent.click(screen.getByTestId('statusbar-host-segment'));

    expect(screen.getByTestId('statusbar-host-drift-n-vps').textContent).toContain('v0.1.154 → v0.1.158');
    expect(screen.getByTestId('statusbar-host-row-n-vps').textContent).toContain('24ms');
    expect(screen.getByTestId('statusbar-host-row-n-vps').textContent).toContain('1 running');

    fireEvent.click(screen.getByTestId('statusbar-host-action-n-vps'));
    expect(screen.getByTestId('statusbar-host-ops-n-vps')).toBeTruthy();

    fireEvent.click(screen.getByTestId('statusbar-host-sync-n-vps'));
    await waitFor(() => {
      expect(mockState.syncConfig).toHaveBeenCalledWith('n-vps', 'merge');
      expect(screen.getByTestId('statusbar-host-ops-feedback-n-vps').textContent).toContain('Config synced');
    });

    fireEvent.click(screen.getByTestId('statusbar-host-update-n-vps'));
    await waitFor(() => {
      expect(remoteNodeUpdateMock).toHaveBeenCalledWith('n-vps', 'pull_and_check', 'ws-remote-kite');
    });

    fireEvent.click(screen.getByTestId('statusbar-host-approvals-n-vps'));
    expect(openRemoteThreadMock).toHaveBeenCalledWith({
      nodeId: 'n-vps',
      threadId: 'rthr-approve',
      workspaceId: 'ws-remote-kite',
    });
    expect(screen.queryByTestId('statusbar-hosts-popover')).toBeNull();
  });

  it('shows search filter when total hosts exceed 6 and caps idle entries at 25', () => {
    mockState.nodes = Array.from({ length: 28 }, (_, index) =>
      makeNode({ id: `n-${index}`, name: `worker-${index}`, status: 'disconnected' })
    );

    render(<StatusBarHostSegment />);
    fireEvent.click(screen.getByTestId('statusbar-host-segment'));

    const searchInput = screen.getByTestId('statusbar-hosts-search');
    expect(screen.getByTestId('statusbar-hosts-overflow').textContent).toContain('+3 more idle hosts');

    fireEvent.change(searchInput, { target: { value: 'worker-27' } });
    expect(screen.getByTestId('statusbar-host-row-n-27')).toBeTruthy();
    expect(screen.queryByTestId('statusbar-hosts-overflow')).toBeNull();
  });

  it('closes on Escape with focus restoration, closes on outside click, and invokes refresh & footer actions', async () => {
    const onOpenHosts = vi.fn();
    const onOpenRemoteNodes = vi.fn();

    render(
      <StatusBarHostSegment onOpenHosts={onOpenHosts} onOpenRemoteNodes={onOpenRemoteNodes} />
    );

    const trigger = screen.getByTestId('statusbar-host-segment');
    fireEvent.click(trigger);

    fireEvent.click(screen.getByTestId('statusbar-hosts-refresh-btn'));
    await waitFor(() => {
      expect(mockState.refresh).toHaveBeenCalledTimes(1);
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('statusbar-hosts-popover')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('statusbar-hosts-popover')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('statusbar-hosts-connect-ssh'));
    expect(screen.queryByTestId('statusbar-hosts-popover')).toBeNull();
    expect(onOpenHosts).toHaveBeenCalledTimes(1);

    fireEvent.click(trigger);
    fireEvent.click(screen.getByTestId('statusbar-hosts-manage-remote'));
    expect(screen.queryByTestId('statusbar-hosts-popover')).toBeNull();
    expect(onOpenRemoteNodes).toHaveBeenCalledTimes(1);
  });
});
