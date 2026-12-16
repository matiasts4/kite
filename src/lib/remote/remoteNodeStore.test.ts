import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  BidirectionalMemorySyncReportDto,
  ContextMirrorSyncStatus,
  RemoteBootstrapPayload,
  RemoteMemorySyncStatusDto,
  RemoteNodeEventEnvelope,
  RemoteNodeInfo,
  RemoteRepoFreshness,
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
  mockOnRemoteContextMirrorUpdated,
  mockOnRemoteMemorySyncUpdated,
  mockRemoteNodeContextMirrorStatus,
  mockRemoteNodePushContextMirror,
  mockGetRemoteNodeMemorySyncStatus,
  mockSyncRemoteNodeMemory,
  mockRemoteNodeRepoFreshness,
  mockRemoteNodeFastForwardWorkspace,
} = vi.hoisted(() => ({
  mockRemoteNodeBootstrap: vi.fn(),
  mockRemoteNodeListThreads: vi.fn(),
  mockRemoteNodeLoadThread: vi.fn(),
  mockRemoteNodeReplayEvents: vi.fn(),
  mockCallRemoteNodeRpc: vi.fn(),
  mockOnRemoteNodesChanged: vi.fn(),
  mockOnRemoteNodeEvent: vi.fn(),
  mockOnRemoteContextMirrorUpdated: vi.fn(),
  mockOnRemoteMemorySyncUpdated: vi.fn(),
  mockRemoteNodeContextMirrorStatus: vi.fn(),
  mockRemoteNodePushContextMirror: vi.fn(),
  mockGetRemoteNodeMemorySyncStatus: vi.fn(),
  mockSyncRemoteNodeMemory: vi.fn(),
  mockRemoteNodeRepoFreshness: vi.fn(),
  mockRemoteNodeFastForwardWorkspace: vi.fn(),
}));

vi.mock('../ipc/remote', () => ({
  remoteNodeBootstrap: mockRemoteNodeBootstrap,
  remoteNodeListThreads: mockRemoteNodeListThreads,
  remoteNodeLoadThread: mockRemoteNodeLoadThread,
  remoteNodeReplayEvents: mockRemoteNodeReplayEvents,
  callRemoteNodeRpc: mockCallRemoteNodeRpc,
  onRemoteNodesChanged: mockOnRemoteNodesChanged,
  onRemoteNodeEvent: mockOnRemoteNodeEvent,
  onRemoteContextMirrorUpdated: mockOnRemoteContextMirrorUpdated,
  onRemoteMemorySyncUpdated: mockOnRemoteMemorySyncUpdated,
  remoteNodeContextMirrorStatus: mockRemoteNodeContextMirrorStatus,
  remoteNodePushContextMirror: mockRemoteNodePushContextMirror,
  getRemoteNodeMemorySyncStatus: mockGetRemoteNodeMemorySyncStatus,
  syncRemoteNodeMemory: mockSyncRemoteNodeMemory,
  remoteNodeRepoFreshness: mockRemoteNodeRepoFreshness,
  remoteNodeFastForwardWorkspace: mockRemoteNodeFastForwardWorkspace,
}));

import {
  MAX_CACHED_THREADS_PER_NODE,
  REMOTE_NODE_CACHE_STORAGE_KEY,
  remoteNodeStore,
  resetRemoteNodeStoreForTest,
  useAllRemoteThreads,
  useRemoteContextMirror,
  useRemoteMemorySync,
  useRemoteNodeCache,
  useRemoteRepoFreshness,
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
    mockOnRemoteContextMirrorUpdated.mockResolvedValue(vi.fn());
    mockOnRemoteMemorySyncUpdated.mockResolvedValue(vi.fn());
    mockGetRemoteNodeMemorySyncStatus.mockResolvedValue({
      nodeId: 'local-desktop',
      peerId: 'node-1',
      currentSeq: 0,
      cursors: [],
      pendingOutboundDeltas: 0,
      unresolvedConflicts: 0,
      lastSyncAt: null,
      lastStatus: 'idle',
      lastError: null,
      supportsMemorySync: true,
      remoteEndpointSnippet: null,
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

  it('tracks context mirror status via events and pushContextMirror, and handles repo freshness + fast-forward', async () => {
    let mirrorListener: ((status: ContextMirrorSyncStatus) => void) | null = null;
    mockOnRemoteNodeEvent.mockImplementation(async (listener) => {
      activeEventListener = listener;
      return vi.fn();
    });
    mockOnRemoteNodesChanged.mockResolvedValue(vi.fn());
    mockOnRemoteContextMirrorUpdated.mockImplementation(async (listener) => {
      mirrorListener = listener;
      return vi.fn();
    });

    const { result: mirrorHook } = renderHook(() => useRemoteContextMirror('node-1'));
    const { result: freshnessHook } = renderHook(() => useRemoteRepoFreshness('node-1', 'ws-1'));

    await waitFor(() => {
      expect(mirrorListener).toBeTypeOf('function');
    });

    const pushedStatus: ContextMirrorSyncStatus = {
      nodeId: 'node-1',
      synced: true,
      checksum: 'sha256:1234567890ab',
      syncedAtUnixMs: 1_760_020_000_000,
      sourceHostName: 'DESKTOP-MAIN',
      sourceOs: 'windows',
      workstreamCount: 5,
      repoCount: 3,
      projectMemoryCount: 24,
      pendingRemoteProposalsCount: 2,
      skippedNoOp: false,
      drainedProposalsCount: 1,
    };
    mockRemoteNodePushContextMirror.mockResolvedValueOnce(pushedStatus);

    await act(async () => {
      await remoteNodeStore.pushContextMirror('node-1', true);
    });

    expect(mockRemoteNodePushContextMirror).toHaveBeenCalledWith('node-1', true);
    expect(mirrorHook.current.status?.checksum).toBe('sha256:1234567890ab');
    expect(mirrorHook.current.syncing).toBe(false);
    expect(mirrorHook.current.error).toBeNull();

    // Update via remote:node-event context_mirror.updated (without nodeId inside payload)
    act(() => {
      activeEventListener?.({
        nodeId: 'node-1',
        event: 'context_mirror.updated',
        seq: 10,
        payload: {
          synced: true,
          checksum: 'sha256:fedcba098765',
          syncedAtUnixMs: 1_760_020_005_000,
          sourceHostName: 'DESKTOP-MAIN',
          sourceOs: 'windows',
          workstreamCount: 6,
          repoCount: 3,
          projectMemoryCount: 25,
          pendingRemoteProposalsCount: 0,
        },
      });
    });

    expect(mirrorHook.current.status?.checksum).toBe('sha256:fedcba098765');
    expect(mirrorHook.current.status?.workstreamCount).toBe(6);

    // Update via dedicated remote:context-mirror-updated event
    act(() => {
      mirrorListener?.({
        ...pushedStatus,
        checksum: 'sha256:999999999999',
      });
    });
    expect(mirrorHook.current.status?.checksum).toBe('sha256:999999999999');

    // Repo freshness & fast-forward
    const behindFreshness: RemoteRepoFreshness = {
      nodeId: 'node-1',
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      matchedLocalWorkspaceName: 'kite',
      gitRemote: 'git@github.com:acme/kite.git',
      remoteBranch: 'main',
      remoteHeadSha: 'aaaa111',
      remoteDirtyCount: 0,
      remoteAhead: 0,
      remoteBehind: 3,
      primaryBranch: 'main',
      primaryHeadSha: 'bbbb222',
      primaryAhead: 0,
      primaryBehind: 0,
      primaryDirtyCount: 0,
      status: 'behind',
      canFastForward: true,
      reason: '3 commits behind primary',
    };
    const upToDateFreshness: RemoteRepoFreshness = {
      ...behindFreshness,
      remoteHeadSha: 'bbbb222',
      remoteBehind: 0,
      status: 'up_to_date',
      canFastForward: false,
      reason: null,
    };

    mockRemoteNodeRepoFreshness
      .mockResolvedValueOnce(behindFreshness)
      .mockResolvedValueOnce(upToDateFreshness);
    mockRemoteNodeFastForwardWorkspace.mockResolvedValueOnce({ ok: true, fastForwarded: true });
    mockRemoteNodeBootstrap.mockResolvedValueOnce(makeBootstrap());
    mockRemoteNodeListThreads.mockResolvedValueOnce({ summaries: [], liveRuns: [] });

    await act(async () => {
      await remoteNodeStore.fetchRepoFreshness('node-1', 'ws-1');
    });
    expect(freshnessHook.current.freshness?.status).toBe('behind');
    expect(freshnessHook.current.freshness?.canFastForward).toBe(true);

    await act(async () => {
      await remoteNodeStore.fastForwardWorkspace('node-1', 'ws-1');
    });
    expect(mockRemoteNodeFastForwardWorkspace).toHaveBeenCalledWith('node-1', 'ws-1');
    expect(mockRemoteNodeRepoFreshness).toHaveBeenCalledTimes(2);
    expect(freshnessHook.current.freshness?.status).toBe('up_to_date');
    expect(freshnessHook.current.fastForwarding).toBe(false);
    expect(freshnessHook.current.error).toBeNull();
  });

  it('tracks bidirectional memory sync status, manual syncNodeMemory, live events, and errors', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let memoryListener: ((report: BidirectionalMemorySyncReportDto) => void) | null = null;
    mockOnRemoteMemorySyncUpdated.mockImplementation(async (listener) => {
      memoryListener = listener;
      return vi.fn();
    });

    const { result: memoryHook } = renderHook(() => useRemoteMemorySync('node-1'));

    await waitFor(() => {
      expect(memoryListener).toBeTypeOf('function');
    });

    const initialStatus: RemoteMemorySyncStatusDto = {
      nodeId: 'local-desktop',
      peerId: 'node-1',
      connected: true,
      currentSeq: 12,
      cursors: [
        { peerId: 'node-1', direction: 'push', lastSeq: 10, lastSyncedAt: 1_760_040_000, lastError: null },
        { peerId: 'node-1', direction: 'pull', lastSeq: 8, lastSyncedAt: 1_760_040_000, lastError: null },
      ],
      pendingOutboundDeltas: 2,
      unresolvedConflicts: 1,
      lastSyncAt: 1_760_040_000,
      lastStatus: 'ok',
      lastError: null,
      supportsMemorySync: true,
      remoteEndpointSnippet: {
        endpointUrl: 'https://vps.ts.net/mcp/memory',
        restBaseUrl: 'https://vps.ts.net/api/v1/memory',
        transport: 'streamable-http',
        authHeader: 'Authorization: Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
        mcpConfigJson: '{"mcpServers":{}}',
      },
    };
    mockGetRemoteNodeMemorySyncStatus.mockResolvedValueOnce(initialStatus);

    await act(async () => {
      await remoteNodeStore.refreshMemorySyncStatus('node-1');
    });

    expect(mockGetRemoteNodeMemorySyncStatus).toHaveBeenCalledWith('node-1');
    expect(memoryHook.current.status?.pendingOutboundDeltas).toBe(2);
    expect(memoryHook.current.status?.unresolvedConflicts).toBe(1);
    expect(memoryHook.current.status?.remoteEndpointSnippet?.endpointUrl).toBe(
      'https://vps.ts.net/mcp/memory'
    );

    const syncReport: BidirectionalMemorySyncReportDto = {
      nodeId: 'node-1',
      localNodeId: 'local-desktop',
      remoteNodeId: 'remote-vps',
      supported: true,
      pulledObservations: 3,
      pulledUpdatedObservations: 0,
      pulledConflicts: 0,
      pulledRelations: 1,
      pulledSessions: 0,
      pulledPrompts: 0,
      pushedObservations: 2,
      pushedUpdatedObservations: 1,
      pushedConflicts: 0,
      pushedRelations: 0,
      pushedSessions: 0,
      pushedPrompts: 0,
      pullPages: 1,
      pushPages: 1,
      lastPulledSeq: 11,
      lastPushedSeq: 12,
      syncedAtUnixSecs: 1_760_045_000,
      status: 'ok',
      error: null,
    };
    mockSyncRemoteNodeMemory.mockResolvedValueOnce(syncReport);
    mockGetRemoteNodeMemorySyncStatus.mockResolvedValueOnce({
      ...initialStatus,
      pendingOutboundDeltas: 0,
      unresolvedConflicts: 0,
      lastSyncAt: 1_760_045_000,
    });

    await act(async () => {
      await remoteNodeStore.syncNodeMemory('node-1');
    });

    expect(mockSyncRemoteNodeMemory).toHaveBeenCalledWith('node-1');
    expect(memoryHook.current.syncing).toBe(false);
    expect(memoryHook.current.error).toBeNull();
    expect(memoryHook.current.status?.pendingOutboundDeltas).toBe(0);
    expect(memoryHook.current.status?.lastReport?.pushedObservations).toBe(2);
    expect(memoryHook.current.status?.lastReport?.pulledObservations).toBe(3);

    // Live push event updates metrics cleanly
    act(() => {
      memoryListener?.({
        ...syncReport,
        pulledObservations: 5,
        pulledConflicts: 2,
        syncedAtUnixSecs: 1_760_049_000,
      });
    });
    expect(memoryHook.current.status?.lastReport?.pulledObservations).toBe(5);
    expect(memoryHook.current.status?.unresolvedConflicts).toBe(2);

    // Sync failure surfaces honest error without clobbering existing snippet
    mockSyncRemoteNodeMemory.mockRejectedValueOnce(new Error('Tunnel unreachable'));
    await act(async () => {
      await remoteNodeStore.syncNodeMemory('node-1');
    });
    expect(memoryHook.current.syncing).toBe(false);
    expect(memoryHook.current.error).toBe('Tunnel unreachable');
    expect(memoryHook.current.status?.remoteEndpointSnippet?.endpointUrl).toBe(
      'https://vps.ts.net/mcp/memory'
    );

    warnSpy.mockRestore();
  });
});
