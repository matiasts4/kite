import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  RemoteBootstrapPayload,
  RemoteNodeEventEnvelope,
  RemoteNodeInfo,
  RemoteThreadDetail,
} from '../ipc/remote';

const {
  mockRemoteNodeBootstrap,
  mockRemoteNodeListThreads,
  mockRemoteNodeLoadThread,
  mockRemoteNodeReplayEvents,
  mockCallRemoteNodeRpc,
  mockOnRemoteNodesChanged,
  mockOnRemoteNodeEvent,
} = vi.hoisted(() => ({
  mockRemoteNodeBootstrap: vi.fn(),
  mockRemoteNodeListThreads: vi.fn(),
  mockRemoteNodeLoadThread: vi.fn(),
  mockRemoteNodeReplayEvents: vi.fn(),
  mockCallRemoteNodeRpc: vi.fn(),
  mockOnRemoteNodesChanged: vi.fn(),
  mockOnRemoteNodeEvent: vi.fn(),
}));

vi.mock('../ipc/remote', () => ({
  remoteNodeBootstrap: mockRemoteNodeBootstrap,
  remoteNodeListThreads: mockRemoteNodeListThreads,
  remoteNodeLoadThread: mockRemoteNodeLoadThread,
  remoteNodeReplayEvents: mockRemoteNodeReplayEvents,
  callRemoteNodeRpc: mockCallRemoteNodeRpc,
  onRemoteNodesChanged: mockOnRemoteNodesChanged,
  onRemoteNodeEvent: mockOnRemoteNodeEvent,
}));

import {
  MAX_CACHED_THREADS_PER_NODE,
  REMOTE_NODE_CACHE_STORAGE_KEY,
  remoteNodeStore,
  resetRemoteNodeStoreForTest,
  useAllRemoteThreads,
  useRemoteNodeCache,
} from './remoteNodeStore';

function makeBootstrap(overrides: Partial<RemoteBootstrapPayload> = {}): RemoteBootstrapPayload {
  return {
    protocol: 'kite-remote/v1',
    hostName: 'vps-linux',
    appVersion: '0.1.133',
    workspaces: [
      { id: 'ws-1', name: 'kite', path: '/srv/kite', gitRemote: 'git@github.com:acme/kite.git' },
    ],
    agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter' }],
    liveRuns: [],
    pendingApprovals: [],
    latestEventSeq: 5,
    ...overrides,
  };
}

function makeThreadDetail(id: string, title = 'Thread'): RemoteThreadDetail {
  return {
    id,
    title,
    workspaceId: 'ws-1',
    status: 'idle',
    running: false,
    items: [
      { id: `${id}-1`, kind: 'user', text: 'Hello' },
      { id: `${id}-2`, kind: 'assistant', text: 'World' },
    ],
    pendingApproval: null,
  };
}

describe('remoteNodeStore', () => {
  let activeEventListener: ((ev: RemoteNodeEventEnvelope) => void) | null = null;
  let activeNodesListener: ((nodes: RemoteNodeInfo[]) => void) | null = null;
  let mockUnlistenEvent: ReturnType<typeof vi.fn>;
  let mockUnlistenNodes: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetRemoteNodeStoreForTest();
    activeEventListener = null;
    activeNodesListener = null;
    mockUnlistenEvent = vi.fn();
    mockUnlistenNodes = vi.fn();

    mockRemoteNodeBootstrap.mockResolvedValue(makeBootstrap());
    mockRemoteNodeListThreads.mockResolvedValue({
      summaries: [{ id: 'th-1', title: 'Initial', workspaceId: 'ws-1', itemCount: 2 }],
      liveRuns: [],
    });
    mockRemoteNodeLoadThread.mockImplementation(async (_nodeId: string, threadId: string) =>
      makeThreadDetail(threadId, `Title ${threadId}`)
    );
    mockRemoteNodeReplayEvents.mockResolvedValue({
      events: [],
      latestSeq: 5,
      oldestAvailableSeq: 1,
      resyncRequired: false,
      truncated: false,
    });
    mockCallRemoteNodeRpc.mockResolvedValue({ ok: true });
    mockOnRemoteNodeEvent.mockImplementation(async (cb) => {
      activeEventListener = cb;
      return mockUnlistenEvent;
    });
    mockOnRemoteNodesChanged.mockImplementation(async (cb) => {
      activeNodesListener = cb;
      return mockUnlistenNodes;
    });
  });

  afterEach(() => {
    resetRemoteNodeStoreForTest();
    vi.restoreAllMocks();
  });

  it('dedupes concurrent bootstrap calls and survives component unmount', async () => {
    const p1 = remoteNodeStore.bootstrapNode('node-1');
    const p2 = remoteNodeStore.bootstrapNode('node-1');
    await Promise.all([p1, p2]);

    expect(mockRemoteNodeBootstrap).toHaveBeenCalledTimes(1);
    expect(mockRemoteNodeListThreads).toHaveBeenCalledTimes(1);

    const { result, unmount } = renderHook(() => useRemoteNodeCache('node-1'));
    expect(result.current?.workspaces).toHaveLength(1);
    expect(result.current?.threads).toHaveLength(1);

    await act(async () => {
      await remoteNodeStore.loadThread('node-1', 'th-1');
    });
    expect(result.current?.threadDetails['th-1']?.detail.title).toBe('Title th-1');

    // Unmount and remount — cached thread & workspaces remain immediately available
    unmount();
    const { result: remounted } = renderHook(() => useRemoteNodeCache('node-1'));
    expect(remounted.current?.threadDetails['th-1']?.detail.title).toBe('Title th-1');
    expect(remounted.current?.workspaces[0]?.gitRemote).toBe('git@github.com:acme/kite.git');
  });

  it('enforces LRU cap of 24 cached threads per node and bounded localStorage persistence', async () => {
    await remoteNodeStore.bootstrapNode('node-1');

    for (let i = 1; i <= MAX_CACHED_THREADS_PER_NODE + 3; i += 1) {
      await remoteNodeStore.loadThread('node-1', `th-${i}`);
    }

    const entry = remoteNodeStore.getNodeEntry('node-1');
    expect(entry).not.toBeNull();
    const cachedIds = Object.keys(entry!.threadDetails);
    expect(cachedIds).toHaveLength(MAX_CACHED_THREADS_PER_NODE);
    // Oldest 3 (th-1, th-2, th-3) evicted
    expect(cachedIds).not.toContain('th-1');
    expect(cachedIds).not.toContain('th-2');
    expect(cachedIds).not.toContain('th-3');
    expect(cachedIds).toContain(`th-${MAX_CACHED_THREADS_PER_NODE + 3}`);

    remoteNodeStore.flushPersist();
    const raw = localStorage.getItem(REMOTE_NODE_CACHE_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(raw!.length).toBeLessThanOrEqual(512 * 1024);
    const parsed = JSON.parse(raw!) as {
      version: number;
      nodes: Record<string, { threadOrder: string[] }>;
    };
    expect(parsed.version).toBe(1);
    expect(parsed.nodes['node-1'].threadOrder.length).toBeLessThanOrEqual(8);
  });

  it('uses stale-while-revalidate on loadThread and swallows prefetch failures', async () => {
    await remoteNodeStore.bootstrapNode('node-1');
    await remoteNodeStore.loadThread('node-1', 'th-1');
    expect(mockRemoteNodeLoadThread).toHaveBeenCalledTimes(1);

    // Fresh cached thread returns immediately without RPC
    const fresh = await remoteNodeStore.loadThread('node-1', 'th-1');
    expect(fresh?.id).toBe('th-1');
    expect(mockRemoteNodeLoadThread).toHaveBeenCalledTimes(1);

    // Prefetch failure never sets error state
    mockRemoteNodeLoadThread.mockRejectedValueOnce(new Error('Network timeout'));
    await remoteNodeStore.prefetchThread('node-1', 'th-missing');
    expect(remoteNodeStore.getNodeEntry('node-1')?.error).toBeNull();
  });

  it('patches streaming deltas, items, approvals, and replays on reconnect via single global listener', async () => {
    const node: RemoteNodeInfo = {
      id: 'node-1',
      name: 'VPS',
      baseUrl: 'https://vps.ts.net',
      deviceId: 'dev-1',
      hostName: 'vps-linux',
      protocol: 'kite-remote/v1',
      appVersion: '0.1.133',
      status: 'connected',
      latencyMs: 12,
      lastConnectedAtUnixMs: 1_760_000_000_000,
      lastError: null,
      hasToken: true,
    };

    const { result, unmount } = renderHook(() => useAllRemoteThreads([node]));

    await waitFor(() => {
      expect(result.current[0].entry.workspaces).toHaveLength(1);
    });
    await act(async () => {
      await remoteNodeStore.loadThread('node-1', 'th-1');
    });

    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.delta',
        seq: 6,
        payload: { threadId: 'th-1', delta: 'Streaming...' },
      });
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'thread.item',
        seq: 7,
        payload: {
          threadId: 'th-1',
          item: { id: 'th-1-3', kind: 'assistant', text: 'Done' },
        },
      });
    });

    expect(result.current[0].entry.threadDetails['th-1']?.streamingDelta).toBe('Streaming...');
    expect(result.current[0].entry.threadDetails['th-1']?.detail.items).toHaveLength(3);

    // Reconnect triggers replay
    mockRemoteNodeReplayEvents.mockResolvedValueOnce({
      events: [
        {
          event: 'thread.renamed',
          seq: 8,
          threadId: 'th-1',
          payload: { threadId: 'th-1', title: 'Renamed via Replay' },
        },
      ],
      latestSeq: 8,
      oldestAvailableSeq: 1,
      resyncRequired: false,
      truncated: false,
    });

    act(() => {
      activeNodesListener?.([{ ...node, status: 'reconnecting' }]);
    });
    await act(async () => {
      activeNodesListener?.([{ ...node, status: 'connected' }]);
    });

    await waitFor(() => {
      expect(result.current[0].entry.threads[0]?.title).toBe('Renamed via Replay');
    });

    unmount();
    expect(mockUnlistenEvent).toHaveBeenCalledTimes(1);
    expect(mockUnlistenNodes).toHaveBeenCalledTimes(1);
  });
});
