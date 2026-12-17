import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  RemoteNodeConfigSyncResult,
  RemoteNodeInfo,
} from '../lib/ipc/remote';

const {
  mockListRemoteNodes,
  mockConnectRemoteNode,
  mockDisconnectRemoteNode,
  mockRemoveRemoteNode,
  mockSetRemoteNodeAutoConnect,
  mockSyncRemoteNodeConfig,
  mockOnRemoteNodesChanged,
} = vi.hoisted(() => ({
  mockListRemoteNodes: vi.fn(),
  mockConnectRemoteNode: vi.fn(),
  mockDisconnectRemoteNode: vi.fn(),
  mockRemoveRemoteNode: vi.fn(),
  mockSetRemoteNodeAutoConnect: vi.fn(),
  mockSyncRemoteNodeConfig: vi.fn(),
  mockOnRemoteNodesChanged: vi.fn(),
}));

vi.mock('../lib/ipc/remote', () => ({
  listRemoteNodes: mockListRemoteNodes,
  connectRemoteNode: mockConnectRemoteNode,
  disconnectRemoteNode: mockDisconnectRemoteNode,
  removeRemoteNode: mockRemoveRemoteNode,
  setRemoteNodeAutoConnect: mockSetRemoteNodeAutoConnect,
  syncRemoteNodeConfig: mockSyncRemoteNodeConfig,
  onRemoteNodesChanged: mockOnRemoteNodesChanged,
}));

import { useRemoteNodes } from './useRemoteNodes';

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-1',
    name: 'Ubuntu VPS',
    baseUrl: 'https://vps.tailnet.ts.net',
    deviceId: 'dev-1',
    hostName: 'ubuntu-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.123',
    status: 'disconnected',
    latencyMs: null,
    lastConnectedAtUnixMs: null,
    lastError: null,
    hasToken: true,
    autoConnect: false,
    ...overrides,
  };
}

describe('useRemoteNodes', () => {
  let activeListener: ((nodes: RemoteNodeInfo[]) => void) | null = null;
  let mockUnlisten: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    activeListener = null;
    mockUnlisten = vi.fn();
    mockListRemoteNodes.mockResolvedValue([makeNode()]);
    mockOnRemoteNodesChanged.mockImplementation(
      async (listener: (nodes: RemoteNodeInfo[]) => void) => {
        activeListener = listener;
        return mockUnlisten;
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads nodes on mount, subscribes to remote:nodes-changed without polling, and reacts to push updates', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');

    const { result, unmount } = renderHook(() => useRemoteNodes());

    // Spy BEFORE waitFor so we only inspect setInterval calls made by useRemoteNodes itself.
    expect(setIntervalSpy).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.nodes).toHaveLength(1);
    });

    expect(mockListRemoteNodes).toHaveBeenCalledTimes(1);
    expect(mockOnRemoteNodesChanged).toHaveBeenCalledTimes(1);
    expect(result.current.nodes[0].status).toBe('disconnected');

    // Confirm zero background polling calls even if time advances.
    vi.useFakeTimers();
    try {
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(mockListRemoteNodes).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    act(() => {
      activeListener?.([
        makeNode({
          status: 'reconnecting',
          autoConnect: true,
          workspaceCount: 2,
          agentCount: 5,
          liveRunCount: 1,
          pendingApprovalCount: 0,
        }),
      ]);
    });

    expect(result.current.nodes[0].status).toBe('reconnecting');
    expect(result.current.nodes[0].workspaceCount).toBe(2);
    expect(result.current.nodes[0].agentCount).toBe(5);

    act(() => {
      activeListener?.([
        makeNode({
          status: 'connected',
          latencyMs: 28,
          autoConnect: true,
          workspaceCount: 3,
          agentCount: 6,
          liveRunCount: 2,
          pendingApprovalCount: 1,
        }),
      ]);
    });

    expect(result.current.nodes[0].status).toBe('connected');
    expect(result.current.nodes[0].latencyMs).toBe(28);
    expect(result.current.nodes[0].pendingApprovalCount).toBe(1);

    unmount();
    expect(mockUnlisten).toHaveBeenCalledTimes(1);
  });

  it('updates autoConnect and syncs across sibling useRemoteNodes instances', async () => {
    const updatedNode = makeNode({ autoConnect: true, status: 'connected', latencyMs: 19 });
    mockSetRemoteNodeAutoConnect.mockResolvedValueOnce(updatedNode);

    const first = renderHook(() => useRemoteNodes());
    const second = renderHook(() => useRemoteNodes());

    await waitFor(() => {
      expect(first.result.current.nodes).toHaveLength(1);
      expect(second.result.current.nodes).toHaveLength(1);
    });

    let returned: RemoteNodeInfo | null = null;
    await act(async () => {
      returned = await first.result.current.setAutoConnect('node-1', true);
    });

    expect(mockSetRemoteNodeAutoConnect).toHaveBeenCalledWith('node-1', true);
    expect(returned).toEqual(updatedNode);
    expect(first.result.current.nodes[0].autoConnect).toBe(true);
    expect(second.result.current.nodes[0].autoConnect).toBe(true);
    expect(second.result.current.nodes[0].status).toBe('connected');
  });

  it('runs syncConfig, records lastSyncByNodeId, and updates lastSyncedAtUnixMs', async () => {
    const syncResult: RemoteNodeConfigSyncResult = {
      nodeId: 'node-1',
      direction: 'merge',
      dryRun: false,
      syncedAtUnixMs: 1_760_010_000_000,
      localApplied: {
        agentsAdded: 1,
        agentsUpdated: 1,
        playbooksAdded: 0,
        playbooksUpdated: 2,
        campaignsAdded: 1,
        campaignsUpdated: 0,
        preferencesUpdated: 1,
      },
      remoteApplied: {
        agentsAdded: 0,
        agentsUpdated: 1,
        playbooksAdded: 1,
        playbooksUpdated: 0,
        campaignsAdded: 0,
        campaignsUpdated: 0,
        preferencesUpdated: 0,
      },
      skippedSensitiveCount: 3,
      warnings: [],
    };
    mockSyncRemoteNodeConfig.mockResolvedValueOnce(syncResult);

    const { result } = renderHook(() => useRemoteNodes());
    await waitFor(() => {
      expect(result.current.nodes).toHaveLength(1);
    });

    let returnedSync: RemoteNodeConfigSyncResult | null = null;
    await act(async () => {
      returnedSync = await result.current.syncConfig('node-1', 'merge');
    });

    expect(mockSyncRemoteNodeConfig).toHaveBeenCalledWith('node-1', 'merge', undefined);
    expect(returnedSync).toEqual(syncResult);
    expect(result.current.lastSyncByNodeId['node-1']).toEqual(syncResult);
    expect(result.current.nodes[0].lastSyncedAtUnixMs).toBe(1_760_010_000_000);
  });

  it('hydrates newly mounted consumers synchronously on frame 0 without duplicate IPC calls', async () => {
    const sidebar = renderHook(() => useRemoteNodes());
    await waitFor(() => {
      expect(sidebar.result.current.nodes).toHaveLength(1);
    });
    expect(mockListRemoteNodes).toHaveBeenCalledTimes(1);

    // Simulates SingleThreadHeader / HostSelectorPill mounting on a thread switch:
    // nodes must be available synchronously on frame 0 with zero extra IPC.
    const switchedPane = renderHook(() => useRemoteNodes());
    expect(switchedPane.result.current.nodes).toHaveLength(1);
    expect(switchedPane.result.current.nodes[0].id).toBe('node-1');
    expect(switchedPane.result.current.loading).toBe(false);
    expect(mockListRemoteNodes).toHaveBeenCalledTimes(1);

    switchedPane.unmount();
    sidebar.unmount();
  });
});
