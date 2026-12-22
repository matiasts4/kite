// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RemoteNodeInfo } from '../../lib/ipc/remote';
import { SSH_RECENT_WORKSPACES_KEY } from './StatusBarHostsPopover';

const mockState = vi.hoisted(() => ({
  nodes: [] as RemoteNodeInfo[],
  loading: false,
  error: null as string | null,
  busyNodeId: null as string | null,
  refresh: vi.fn(async () => {}),
  connect: vi.fn(async () => null),
}));

const openRemoteWorkspaceMock = vi.hoisted(() => vi.fn());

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
    syncConfig: vi.fn(async () => null),
  }),
}));

vi.mock('../../lib/remoteNodeNav', () => ({
  openRemoteWorkspace: openRemoteWorkspaceMock,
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
    mockState.loading = false;
    mockState.error = null;
    mockState.busyNodeId = null;
    mockState.refresh.mockClear();
    mockState.connect.mockClear();
    openRemoteWorkspaceMock.mockClear();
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

    fireEvent.click(screen.getByTestId('statusbar-host-action-n-online'));
    expect(openRemoteWorkspaceMock).toHaveBeenCalledWith({ nodeId: 'n-online', tab: 'overview' });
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
