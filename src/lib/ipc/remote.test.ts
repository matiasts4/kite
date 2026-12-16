import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addRemoteNode,
  bootstrapRemoteNode,
  callRemoteNodeRpc,
  cloneWorkspaceOnRemoteNode,
  connectRemoteNode,
  disconnectRemoteNode,
  getRemoteNodeMemorySyncStatus,
  getRemoteNodeReceiptsSummary,
  listRemoteNodePreviews,
  listRemoteNodes,
  onRemoteContextMirrorUpdated,
  onRemoteMemorySyncUpdated,
  onRemoteNodeEvent,
  onRemoteNodesChanged,
  pairRemoteNode,
  pullBackRemoteThread,
  REMOTE_CONTEXT_MIRROR_UPDATED_EVENT,
  REMOTE_MEMORY_SYNC_UPDATED_EVENT,
  REMOTE_NODE_EVENT,
  remoteNodeApprove,
  remoteNodeBootstrap,
  remoteNodeCampaignAction,
  remoteNodeCancelThread,
  remoteNodeContextMirrorStatus,
  remoteNodeContextSummary,
  remoteNodeCreateThread,
  remoteNodeFastForwardWorkspace,
  remoteNodeFileDiff,
  remoteNodeGitFetch,
  remoteNodeGitPull,
  remoteNodeListCampaigns,
  remoteNodeListPlaybooks,
  remoteNodeListSubagents,
  remoteNodeListThreads,
  remoteNodeLoadThread,
  remoteNodePushContextMirror,
  remoteNodeReplayEvents,
  remoteNodeRepoFreshness,
  remoteNodeRunPlaybook,
  remoteNodeSendMessage,
  remoteNodeStopSubagent,
  remoteNodeUpdate,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
  remoteTerminalKill,
  remoteTerminalResize,
  remoteTerminalStart,
  remoteTerminalWrite,
  removeRemoteNode,
  renameRemoteThread,
  setRemoteNodeAutoConnect,
  syncRemoteNodeConfig,
  syncRemoteNodeMemory,
  transferThreadToRemoteNode,
  type BidirectionalMemorySyncReportDto,
  type EventReplayPage,
  type HostProfile,
  type NodeReceiptSummary,
  type PortCompatibilityReport,
  type RemoteMemorySyncStatusDto,
  type RemoteNodeBootstrapResult,
  type RemoteNodeConfigSyncResult,
  type RemoteNodeEventEnvelope,
  type RemoteNodeInfo,
  type RemotePreviewServer,
  type RemoteTerminalStartResult,
  type RemoteThreadPullBackResult,
  type RemoteThreadTransferResult,
} from './remote';

const SAMPLE_NODE: RemoteNodeInfo = {
  id: 'node-1',
  name: 'Linux VPS',
  baseUrl: 'https://my-vps.tailnet.ts.net',
  deviceId: 'dev-node-1',
  hostName: 'vps-host',
  protocol: 'kite-remote/v1',
  appVersion: '0.1.123',
  status: 'disconnected',
  latencyMs: null,
  lastConnectedAtUnixMs: null,
  lastError: null,
  hasToken: true,
};

const SAMPLE_BOOTSTRAP: RemoteNodeBootstrapResult = {
  node: {
    ...SAMPLE_NODE,
    status: 'connected',
    latencyMs: 24,
    lastConnectedAtUnixMs: 1_760_000_000_000,
  },
  latencyMs: 24,
  hostName: 'vps-host',
  appVersion: '0.1.123',
  protocol: 'kite-remote/v1',
  workspaceCount: 3,
  agentCount: 4,
  liveRunCount: 2,
  pendingApprovalCount: 1,
  workspaces: [{ id: 'ws-1', name: 'kite', path: '/srv/kite' }],
  agents: [{ id: 'ag-1', name: 'Builder', role: 'hunter' }],
  liveRuns: [{ threadId: 'th-1', title: 'Deploy check', status: 'running' }],
};

describe('BYO Remote Nodes IPC wrappers', () => {
  const mockTauriInvoke = vi.fn();
  const win = window as unknown as {
    __TAURI_INTERNALS__?: {
      invoke: typeof mockTauriInvoke;
      transformCallback: (cb: unknown) => number;
      unregisterCallback: () => void;
    };
    __TAURI_EVENT_PLUGIN_INTERNALS__?: {
      unregisterListener: (event: string, eventId: number) => void;
    };
  };

  beforeEach(() => {
    mockTauriInvoke.mockReset();
    win.__TAURI_INTERNALS__ = {
      invoke: mockTauriInvoke,
      transformCallback: () => 1,
      unregisterCallback: () => {},
    };
  });

  afterEach(() => {
    delete win.__TAURI_INTERNALS__;
    delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
  });

  it('calls remote_node_list with empty args object', async () => {
    mockTauriInvoke.mockResolvedValueOnce([SAMPLE_NODE]);

    const res = await listRemoteNodes();

    expect(mockTauriInvoke).toHaveBeenCalledTimes(1);
    expect(mockTauriInvoke).toHaveBeenCalledWith('remote_node_list', {}, undefined);
    expect(res).toEqual([SAMPLE_NODE]);
  });

  it('calls remote_node_add with camelCase name, baseUrl, and deviceToken', async () => {
    mockTauriInvoke.mockResolvedValueOnce(SAMPLE_NODE);

    const res = await addRemoteNode({
      name: 'Linux VPS',
      baseUrl: 'https://my-vps.tailnet.ts.net',
      deviceToken: 'tok-secret-123',
    });

    expect(mockTauriInvoke).toHaveBeenCalledWith(
      'remote_node_add',
      {
        name: 'Linux VPS',
        baseUrl: 'https://my-vps.tailnet.ts.net',
        deviceToken: 'tok-secret-123',
      },
      undefined
    );
    expect(res).toEqual(SAMPLE_NODE);
  });

  it('calls remote_node_pair with camelCase URI or manual pairing fields', async () => {
    mockTauriInvoke.mockResolvedValueOnce(SAMPLE_NODE);

    await pairRemoteNode({
      name: 'Paired VPS',
      pairingUri: 'kite-remote://pair?v=1&host=example.ts.net&port=17420&code=123456&secret=abc',
    });

    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_pair',
      {
        name: 'Paired VPS',
        pairingUri: 'kite-remote://pair?v=1&host=example.ts.net&port=17420&code=123456&secret=abc',
        baseUrl: undefined,
        code: undefined,
        secret: undefined,
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce(SAMPLE_NODE);

    await pairRemoteNode({
      name: 'Manual VPS',
      baseUrl: 'http://100.64.0.10:17420',
      code: '654321',
      secret: 'sec-xyz',
    });

    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_pair',
      {
        name: 'Manual VPS',
        pairingUri: undefined,
        baseUrl: 'http://100.64.0.10:17420',
        code: '654321',
        secret: 'sec-xyz',
      },
      undefined
    );
  });

  it('calls remote_node_connect, remote_node_bootstrap, remote_node_disconnect, and remote_node_remove with trimmed nodeId', async () => {
    mockTauriInvoke.mockResolvedValueOnce(SAMPLE_BOOTSTRAP);
    const connected = await connectRemoteNode('  node-1  ');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_connect',
      { nodeId: 'node-1' },
      undefined
    );
    expect(connected.workspaceCount).toBe(3);

    mockTauriInvoke.mockResolvedValueOnce(SAMPLE_BOOTSTRAP);
    const bootstrapped = await bootstrapRemoteNode('node-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_bootstrap',
      { nodeId: 'node-1' },
      undefined
    );
    expect(bootstrapped.agentCount).toBe(4);

    const disconnectedNode: RemoteNodeInfo = { ...SAMPLE_NODE, status: 'disconnected' };
    mockTauriInvoke.mockResolvedValueOnce(disconnectedNode);
    const disconnected = await disconnectRemoteNode('node-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_disconnect',
      { nodeId: 'node-1' },
      undefined
    );
    expect(disconnected.status).toBe('disconnected');

    mockTauriInvoke.mockResolvedValueOnce([]);
    const remaining = await removeRemoteNode('node-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_remove',
      { nodeId: 'node-1' },
      undefined
    );
    expect(remaining).toEqual([]);
  });

  it('rejects empty nodeId before invoking IPC', async () => {
    await expect(connectRemoteNode('   ')).rejects.toThrow(
      /connectRemoteNode requires a non-empty nodeId/i
    );
    await expect(disconnectRemoteNode('')).rejects.toThrow(
      /disconnectRemoteNode requires a non-empty nodeId/i
    );
    await expect(removeRemoteNode('  ')).rejects.toThrow(
      /removeRemoteNode requires a non-empty nodeId/i
    );
    await expect(bootstrapRemoteNode('')).rejects.toThrow(
      /bootstrapRemoteNode requires a non-empty nodeId/i
    );
    await expect(setRemoteNodeAutoConnect('   ', true)).rejects.toThrow(
      /setRemoteNodeAutoConnect requires a non-empty nodeId/i
    );
    await expect(syncRemoteNodeConfig('', 'merge')).rejects.toThrow(
      /syncRemoteNodeConfig requires a non-empty nodeId/i
    );
    expect(mockTauriInvoke).not.toHaveBeenCalled();
  });

  it('calls remote_node_set_auto_connect and remote_node_sync_config with trimmed nodeId', async () => {
    const autoConnectedNode: RemoteNodeInfo = { ...SAMPLE_NODE, autoConnect: true };
    mockTauriInvoke.mockResolvedValueOnce(autoConnectedNode);

    const updated = await setRemoteNodeAutoConnect('  node-1  ', true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_set_auto_connect',
      { nodeId: 'node-1', autoConnect: true },
      undefined
    );
    expect(updated.autoConnect).toBe(true);

    const syncResult: RemoteNodeConfigSyncResult = {
      nodeId: 'node-1',
      direction: 'merge',
      dryRun: true,
      syncedAtUnixMs: 1_760_005_000_000,
      localApplied: {
        agentsAdded: 1,
        agentsUpdated: 0,
        playbooksAdded: 2,
        playbooksUpdated: 0,
        campaignsAdded: 0,
        campaignsUpdated: 1,
        preferencesUpdated: 3,
      },
      remoteApplied: {
        agentsAdded: 0,
        agentsUpdated: 1,
        playbooksAdded: 0,
        playbooksUpdated: 0,
        campaignsAdded: 0,
        campaignsUpdated: 0,
        preferencesUpdated: 0,
      },
      skippedSensitiveCount: 2,
      warnings: [],
    };
    mockTauriInvoke.mockResolvedValueOnce(syncResult);

    const synced = await syncRemoteNodeConfig('  node-1 ', 'merge', true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_sync_config',
      { nodeId: 'node-1', direction: 'merge', dryRun: true },
      undefined
    );
    expect(synced.skippedSensitiveCount).toBe(2);
    expect(synced.localApplied?.agentsAdded).toBe(1);
  });

  it('returns a safe no-op unsubscriber from onRemoteNodesChanged outside Tauri', async () => {
    delete win.__TAURI_INTERNALS__;
    const listener = vi.fn();
    const unlisten = await onRemoteNodesChanged(listener);
    expect(typeof unlisten).toBe('function');
    unlisten();
    expect(listener).not.toHaveBeenCalled();
  });

  it('calls remote_node_rpc with trimmed nodeId, method, and default empty params', async () => {
    mockTauriInvoke.mockResolvedValueOnce({ ok: true });

    const res = await callRemoteNodeRpc<{ ok: boolean }>('  node-1 ', '  system.ping ');
    expect(mockTauriInvoke).toHaveBeenCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'system.ping', params: {} },
      undefined
    );
    expect(res).toEqual({ ok: true });

    await expect(callRemoteNodeRpc('   ', 'system.ping')).rejects.toThrow(
      /callRemoteNodeRpc requires a non-empty nodeId/i
    );
    await expect(callRemoteNodeRpc('node-1', '   ')).rejects.toThrow(
      /callRemoteNodeRpc requires a non-empty method/i
    );
  });

  it('invokes typed kite-remote/v1 operational RPC wrappers cleanly', async () => {
    mockTauriInvoke.mockResolvedValueOnce({
      protocol: 'kite-remote/v1',
      hostName: 'build-vps',
      appVersion: '0.1.124',
      workspaces: [{ id: 'ws-1', name: 'kite' }],
      agents: [{ id: 'ag-1', name: 'Builder' }],
      liveRuns: [],
      pendingApprovals: [],
    });
    const boot = await remoteNodeBootstrap('node-1');
    expect(boot.hostName).toBe('build-vps');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'system.bootstrap', params: {} },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ summaries: [], liveRuns: [] });
    await remoteNodeListThreads('node-1', { workspaceId: 'ws-1', allAgents: true });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.list',
        params: { workspaceId: 'ws-1', allAgents: true },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ id: 'th-1', items: [] });
    await remoteNodeLoadThread('node-1', ' th-1 ', { subscribe: true, tailItems: 120 });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.load',
        params: { threadId: 'th-1', subscribe: true, tailItems: 120 },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ id: 'th-2', items: [] });
    await remoteNodeCreateThread('node-1', {
      kind: 'agent',
      workspaceId: 'ws-1',
      agentId: 'ag-1',
    });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.create',
        params: { kind: 'agent', workspaceId: 'ws-1', agentId: 'ag-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ runId: 'run-1' });
    await remoteNodeSendMessage('node-1', {
      threadId: ' th-2 ',
      prompt: 'Run tests',
      agentId: 'ag-1',
    });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.send',
        params: { threadId: 'th-2', prompt: 'Run tests', agentId: 'ag-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ok: true, threadId: 'th-2' });
    await remoteNodeCancelThread('node-1', ' th-2 ', 'ag-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.cancel',
        params: { threadId: 'th-2', agentId: 'ag-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ id: 'th-2', items: [] });
    await remoteNodeApprove('node-1', {
      threadId: ' th-2 ',
      decision: 'allowOnce',
      approvalId: 'apr-1',
    });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'thread.approve',
        params: { threadId: 'th-2', decision: 'allowOnce', approvalId: 'apr-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ current: 'main', branches: ['main', 'feat/remote'] });
    await remoteNodeWorkspaceBranches('node-1', ' ws-1 ');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'workspace.branches',
        params: { workspaceId: 'ws-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ branch: 'main', files: [] });
    await remoteNodeWorkspaceChanges('node-1', ' ws-1 ');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'workspace.changes',
        params: { workspaceId: 'ws-1' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ path: 'src/App.tsx', diff: '@@ -1 +1 @@' });
    await remoteNodeFileDiff('node-1', ' ws-1 ', ' src/App.tsx ', true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'workspace.file_diff',
        params: { workspaceId: 'ws-1', path: 'src/App.tsx', untracked: true },
      },
      undefined
    );
  });

  it('rejects empty required parameters on typed RPC wrappers before invoking IPC', async () => {
    await expect(remoteNodeLoadThread('node-1', '   ')).rejects.toThrow(
      /remoteNodeLoadThread requires a non-empty threadId/i
    );
    await expect(
      remoteNodeSendMessage('node-1', { threadId: '', prompt: 'hi' })
    ).rejects.toThrow(/remoteNodeSendMessage requires a non-empty threadId/i);
    await expect(remoteNodeCancelThread('node-1', ' ')).rejects.toThrow(
      /remoteNodeCancelThread requires a non-empty threadId/i
    );
    await expect(
      remoteNodeApprove('node-1', { threadId: '', decision: 'deny' })
    ).rejects.toThrow(/remoteNodeApprove requires a non-empty threadId/i);
    await expect(remoteNodeWorkspaceBranches('node-1', '')).rejects.toThrow(
      /remoteNodeWorkspaceBranches requires a non-empty workspaceId/i
    );
    await expect(remoteNodeWorkspaceChanges('node-1', ' ')).rejects.toThrow(
      /remoteNodeWorkspaceChanges requires a non-empty workspaceId/i
    );
    await expect(remoteNodeFileDiff('node-1', 'ws-1', ' ')).rejects.toThrow(
      /remoteNodeFileDiff requires a non-empty path/i
    );
    expect(mockTauriInvoke).not.toHaveBeenCalled();
  });

  it('subscribes to remote:node-event inside Tauri and returns no-op outside Tauri', async () => {
    const callbackBox: {
      fn: ((event: { event: string; id: number; payload: unknown }) => void) | null;
    } = { fn: null };
    win.__TAURI_INTERNALS__ = {
      invoke: mockTauriInvoke,
      transformCallback: (cb: unknown) => {
        callbackBox.fn = cb as (event: { event: string; id: number; payload: unknown }) => void;
        return 42;
      },
      unregisterCallback: () => {},
    };
    mockTauriInvoke.mockResolvedValueOnce(7); // listener id returned by plugin:event|listen

    const received: RemoteNodeEventEnvelope[] = [];
    const unlisten = await onRemoteNodeEvent((ev) => received.push(ev));

    expect(mockTauriInvoke).toHaveBeenCalledWith(
      'plugin:event|listen',
      expect.objectContaining({
        event: REMOTE_NODE_EVENT,
        handler: 42,
      }),
      undefined
    );

    callbackBox.fn?.({
      event: REMOTE_NODE_EVENT,
      id: 7,
      payload: {
        nodeId: 'node-1',
        event: 'thread.delta',
        seq: 4,
        ts: 12345,
        payload: { threadId: 'th-1', delta: 'hello' },
      },
    });
    // Malformed payloads are ignored safely
    callbackBox.fn?.({ event: REMOTE_NODE_EVENT, id: 7, payload: { invalid: true } });

    expect(received).toEqual([
      {
        nodeId: 'node-1',
        event: 'thread.delta',
        seq: 4,
        ts: 12345,
        payload: { threadId: 'th-1', delta: 'hello' },
      },
    ]);

    const mockUnregisterListener = vi.fn();
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: mockUnregisterListener,
    };
    mockTauriInvoke.mockResolvedValueOnce(undefined);
    await unlisten();
    expect(mockUnregisterListener).toHaveBeenCalledWith(REMOTE_NODE_EVENT, 7);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'plugin:event|unlisten',
      expect.objectContaining({
        event: REMOTE_NODE_EVENT,
        eventId: 7,
      }),
      undefined
    );

    delete win.__TAURI_INTERNALS__;
    const noopListener = vi.fn();
    const noopUnsub = await onRemoteNodeEvent(noopListener);
    noopUnsub();
    expect(noopListener).not.toHaveBeenCalled();
  });

  it('routes overview telemetry and operational actions to allowlisted kite-remote/v1 RPC methods', async () => {
    mockTauriInvoke.mockResolvedValue({ ok: true, runs: [], playbooks: [], campaigns: [] });

    await remoteNodeContextSummary('node-1', 'ws-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'context.summary', params: { workspaceId: 'ws-1' } },
      undefined
    );

    await remoteNodeListSubagents('node-1', { workspaceId: 'ws-1', limit: 20 });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'subagent.list', params: { workspaceId: 'ws-1', limit: 20 } },
      undefined
    );

    await remoteNodeStopSubagent('node-1', 'th-1', 'sub-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'subagent.stop', params: { threadId: 'th-1', subagentId: 'sub-1' } },
      undefined
    );

    await remoteNodeListPlaybooks('node-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'agent.playbooks.list', params: {} },
      undefined
    );

    await remoteNodeRunPlaybook('node-1', { playbookId: 'pb-1', workspaceId: 'ws-1' });
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'agent.playbooks.run', params: { playbookId: 'pb-1', workspaceId: 'ws-1' } },
      undefined
    );

    await remoteNodeListCampaigns('node-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'campaign.list', params: {} },
      undefined
    );

    await remoteNodeCampaignAction('node-1', 'pause', 'camp-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      { nodeId: 'node-1', method: 'campaign.pause', params: { campaignId: 'camp-1' } },
      undefined
    );
  });

  it('invokes typed S9 git fetch, git pull, and node update Tauri commands', async () => {
    mockTauriInvoke.mockResolvedValueOnce({
      ok: true,
      workspaceId: 'ws-1',
      fetched: true,
      branch: 'main',
      headSha: 'abc1234',
      dirty: false,
      ahead: 0,
      behind: 1,
    });
    const fetchRes = await remoteNodeGitFetch(' node-1 ', ' ws-1 ', {
      remote: ' origin ',
      prune: true,
    });
    expect(fetchRes.fetched).toBe(true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_git_fetch',
      { nodeId: 'node-1', workspaceId: 'ws-1', remote: 'origin', prune: true },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({
      ok: true,
      workspaceId: 'ws-1',
      status: 'updated',
      updated: true,
      branch: 'main',
      beforeSha: 'abc1234',
      afterSha: 'def5678',
      dirty: false,
      ahead: 0,
      behind: 0,
    });
    const pullRes = await remoteNodeGitPull('node-1', 'ws-1', {
      remote: 'origin',
      branch: 'main',
    });
    expect(pullRes.updated).toBe(true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_git_pull',
      { nodeId: 'node-1', workspaceId: 'ws-1', remote: 'origin', branch: 'main' },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({
      ok: true,
      action: 'pull_and_check',
      appVersion: '0.1.131',
      branch: 'main',
      headSha: 'def5678',
      dirty: false,
      ahead: 0,
      behind: 0,
      pullStatus: 'pulled_ff_only',
      rebuildRequired: true,
    });
    const updRes = await remoteNodeUpdate('node-1', 'pull_and_check', 'ws-1');
    expect(updRes.rebuildRequired).toBe(true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_update',
      { nodeId: 'node-1', action: 'pull_and_check', workspaceId: 'ws-1' },
      undefined
    );
  });

  it('invokes transfer, pull-back, clone-workspace, rename-thread, receipts-summary, and list-previews Tauri commands', async () => {
    const sampleProfile: HostProfile = {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo', 'node', 'git'],
      providers: ['codex', 'claude'],
      mcpServers: ['kite-dispatch'],
      hostName: 'vps-ubuntu',
      appVersion: '0.1.132',
      detectedAtUnixMs: 1_760_100_000_000,
    };
    expect(sampleProfile.os).toBe('linux');

    const samplePortReport: PortCompatibilityReport = {
      sourceOs: 'windows',
      targetOs: 'linux',
      crossOs: true,
      compatible: true,
      sourceShell: 'powershell',
      targetShell: 'bash',
      pathMapping: 'workspace-relative',
      shellTranslationHints: ['Use bash instead of PowerShell'],
      missingToolchains: [],
      deferredChecks: ['[DEFER TO WINDOWS] WebView2 CDP test'],
      warnings: [],
      manifestXml: '<host_port_manifest />',
    };

    const transferRes: RemoteThreadTransferResult = {
      ok: true,
      sourceThreadId: 'th-local-1',
      nodeId: 'node-1',
      nodeName: 'Linux VPS',
      remoteThreadId: 'th-remote-1',
      address: 'remote:node-1/th-remote-1',
      workspaceId: 'ws-1',
      worktreeBranch: 'port/th-local-1',
      dirtyPatchApplied: true,
      portReport: samplePortReport,
    };
    mockTauriInvoke.mockResolvedValueOnce(transferRes);

    const transferred = await transferThreadToRemoteNode({
      nodeId: ' node-1 ',
      threadId: ' th-local-1 ',
      targetWorkspaceId: ' ws-1 ',
      includeDirty: true,
      worktree: true,
      portMode: 'auto',
      kickoffPrompt: ' Continue porting ',
      titleOverride: ' Ported fix ',
    });
    expect(transferred.remoteThreadId).toBe('th-remote-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_transfer_thread',
      {
        nodeId: 'node-1',
        threadId: 'th-local-1',
        targetWorkspaceId: 'ws-1',
        includeDirty: true,
        worktree: true,
        portMode: 'auto',
        kickoffPrompt: 'Continue porting',
        titleOverride: 'Ported fix',
      },
      undefined
    );

    const pullBackRes: RemoteThreadPullBackResult = {
      ok: true,
      localThreadId: 'th-local-2',
      workspaceId: 'ws-local-1',
      worktreeBranch: 'pull/th-remote-1',
      worktreePath: '/tmp/worktrees/pull',
      dirtyPatchApplied: true,
      portReport: samplePortReport,
    };
    mockTauriInvoke.mockResolvedValueOnce(pullBackRes);

    const pulledBack = await pullBackRemoteThread({
      nodeId: ' node-1 ',
      remoteThreadId: ' th-remote-1 ',
      localWorkspaceId: ' ws-local-1 ',
      includeDirty: true,
      createWorktree: true,
    });
    expect(pulledBack.localThreadId).toBe('th-local-2');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_pull_back_thread',
      {
        nodeId: 'node-1',
        remoteThreadId: 'th-remote-1',
        localWorkspaceId: 'ws-local-1',
        includeDirty: true,
        createWorktree: true,
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ok: true, workspaceId: 'ws-cloned' });
    const cloned = await cloneWorkspaceOnRemoteNode({
      nodeId: ' node-1 ',
      gitUrl: ' https://github.com/org/repo.git ',
      directoryName: ' repo ',
      branch: ' main ',
    });
    expect(cloned.ok).toBe(true);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_clone_workspace',
      {
        nodeId: 'node-1',
        gitUrl: 'https://github.com/org/repo.git',
        directoryName: 'repo',
        branch: 'main',
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({
      ok: true,
      threadId: 'th-remote-1',
      title: 'Clean title',
    });
    const renamed = await renameRemoteThread(' node-1 ', ' th-remote-1 ', ' Clean title ');
    expect(renamed.title).toBe('Clean title');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rename_thread',
      { nodeId: 'node-1', threadId: 'th-remote-1', title: 'Clean title' },
      undefined
    );

    const summaries: NodeReceiptSummary[] = [
      {
        nodeId: 'node-1',
        runCount: 4,
        inputTokens: 2000,
        outputTokens: 500,
        totalTokens: 2500,
        costUsd: 0.08,
        totalWallMs: 9200,
      },
    ];
    mockTauriInvoke.mockResolvedValueOnce({ summaries, recent: [{ id: 'rcpt-1' }] });
    const receipts = await getRemoteNodeReceiptsSummary({
      nodeId: ' node-1 ',
      sinceUnixMs: 1_760_000_000_000,
    });
    expect(receipts.summaries[0].totalTokens).toBe(2500);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_receipts_summary',
      { nodeId: 'node-1', sinceUnixMs: 1_760_000_000_000 },
      undefined
    );

    const servers: RemotePreviewServer[] = [
      {
        url: 'http://127.0.0.1:5173',
        host: '127.0.0.1',
        port: 5173,
        source: 'remote',
        frameworkHint: 'vite',
        reachable: true,
        nodeId: 'node-1',
        nodeName: 'Linux VPS',
        proxyUrl: 'http://127.0.0.1:17420/__kite_preview__/open',
      },
    ];
    mockTauriInvoke.mockResolvedValueOnce({ servers });
    const previews = await listRemoteNodePreviews();
    expect(previews.servers[0].port).toBe(5173);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_list_previews',
      {},
      undefined
    );
  });

  it('invokes events.replay and terminal.{start,write,resize,kill} RPC wrappers and validates params', async () => {
    const replayPage: EventReplayPage = {
      events: [{ event: 'thread.item', seq: 11, payload: { threadId: 'th-1' } }],
      latestSeq: 11,
      oldestAvailableSeq: 1,
      resyncRequired: false,
      truncated: false,
    };
    mockTauriInvoke.mockResolvedValueOnce(replayPage);
    const replayed = await remoteNodeReplayEvents(' node-1 ', 10, ' th-1 ', 50);
    expect(replayed.latestSeq).toBe(11);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'events.replay',
        params: { afterSeq: 10, threadId: 'th-1', limit: 50 },
      },
      undefined
    );

    const termStart: RemoteTerminalStartResult = {
      terminalId: 'term-1',
      shell: 'bash',
      cwd: '/srv/kite',
      cols: 120,
      rows: 32,
    };
    mockTauriInvoke.mockResolvedValueOnce(termStart);
    const started = await remoteTerminalStart(' node-1 ', {
      workspaceId: ' ws-1 ',
      cols: 120,
      rows: 32,
      shell: ' bash ',
    });
    expect(started.terminalId).toBe('term-1');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'terminal.start',
        params: { workspaceId: 'ws-1', cols: 120, rows: 32, shell: 'bash' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ok: true });
    await remoteTerminalWrite(' node-1 ', ' term-1 ', 'ls -la\n');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'terminal.write',
        params: { terminalId: 'term-1', data: 'ls -la\n' },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ok: true });
    await remoteTerminalResize(' node-1 ', ' term-1 ', 140, 40);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'terminal.resize',
        params: { terminalId: 'term-1', cols: 140, rows: 40 },
      },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ok: true });
    await remoteTerminalKill(' node-1 ', ' term-1 ');
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_rpc',
      {
        nodeId: 'node-1',
        method: 'terminal.kill',
        params: { terminalId: 'term-1' },
      },
      undefined
    );

    await expect(
      transferThreadToRemoteNode({ nodeId: ' ', threadId: 'th-1' })
    ).rejects.toThrow(/transferThreadToRemoteNode requires a non-empty nodeId/i);
    await expect(
      transferThreadToRemoteNode({ nodeId: 'node-1', threadId: ' ' })
    ).rejects.toThrow(/transferThreadToRemoteNode requires a non-empty threadId/i);
    await expect(
      pullBackRemoteThread({ nodeId: 'node-1', remoteThreadId: ' ' })
    ).rejects.toThrow(/pullBackRemoteThread requires a non-empty remoteThreadId/i);
    await expect(
      cloneWorkspaceOnRemoteNode({ nodeId: 'node-1', gitUrl: ' ' })
    ).rejects.toThrow(/cloneWorkspaceOnRemoteNode requires a non-empty gitUrl/i);
    await expect(renameRemoteThread('node-1', 'th-1', ' ')).rejects.toThrow(
      /renameRemoteThread requires a non-empty title/i
    );
    await expect(remoteTerminalWrite('node-1', ' ', 'hi')).rejects.toThrow(
      /remoteTerminalWrite requires a non-empty terminalId/i
    );
    await expect(remoteTerminalResize('node-1', ' ', 80, 24)).rejects.toThrow(
      /remoteTerminalResize requires a non-empty terminalId/i
    );
    await expect(remoteTerminalKill('node-1', ' ')).rejects.toThrow(
      /remoteTerminalKill requires a non-empty terminalId/i
    );
  });

  it('calls context mirror and repo freshness IPC commands with expected payloads', async () => {
    const mirrorStatus = {
      nodeId: 'node-1',
      synced: true,
      checksum: 'sha256:abcdef123456',
      syncedAtUnixMs: 1_760_010_000_000,
      sourceHostName: 'DESKTOP-MAIN',
      sourceOs: 'windows',
      workstreamCount: 4,
      repoCount: 2,
      projectMemoryCount: 18,
      pendingRemoteProposalsCount: 1,
      syncedAgentCount: 5,
      skippedNoOp: false,
      drainedProposalsCount: 0,
    };
    mockTauriInvoke.mockResolvedValueOnce(mirrorStatus);
    const pushed = await remoteNodePushContextMirror(' node-1 ', true);
    expect(pushed).toEqual(mirrorStatus);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_push_context_mirror',
      { nodeId: 'node-1', force: true },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce(mirrorStatus);
    const status = await remoteNodeContextMirrorStatus(' node-1 ');
    expect(status).toEqual(mirrorStatus);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_context_mirror_status',
      { nodeId: 'node-1' },
      undefined
    );

    const freshness = {
      nodeId: 'node-1',
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      matchedLocalWorkspaceName: 'kite',
      gitRemote: 'git@github.com:org/kite.git',
      remoteBranch: 'main',
      remoteHeadSha: '1111111',
      remoteDirtyCount: 0,
      remoteAhead: 0,
      remoteBehind: 2,
      primaryBranch: 'main',
      primaryHeadSha: '2222222',
      primaryAhead: 0,
      primaryBehind: 0,
      primaryDirtyCount: 0,
      status: 'behind',
      canFastForward: true,
      reason: 'Remote checkout is 2 commits behind primary.',
    };
    mockTauriInvoke.mockResolvedValueOnce(freshness);
    const fetchedFreshness = await remoteNodeRepoFreshness(' node-1 ', ' ws-1 ');
    expect(fetchedFreshness).toEqual(freshness);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_repo_freshness',
      { nodeId: 'node-1', workspaceId: 'ws-1' },
      undefined
    );

    const ffResult = { ok: true, fastForwarded: true, branch: 'main' };
    mockTauriInvoke.mockResolvedValueOnce(ffResult);
    const ff = await remoteNodeFastForwardWorkspace(' node-1 ', ' ws-1 ');
    expect(ff).toEqual(ffResult);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_fast_forward_workspace',
      { nodeId: 'node-1', workspaceId: 'ws-1' },
      undefined
    );

    await expect(remoteNodePushContextMirror(' ')).rejects.toThrow(
      /remoteNodePushContextMirror requires a non-empty nodeId/i
    );
    await expect(remoteNodeContextMirrorStatus(' ')).rejects.toThrow(
      /remoteNodeContextMirrorStatus requires a non-empty nodeId/i
    );
    await expect(remoteNodeRepoFreshness('node-1', ' ')).rejects.toThrow(
      /remoteNodeRepoFreshness requires a non-empty workspaceId/i
    );
    await expect(remoteNodeFastForwardWorkspace('node-1', ' ')).rejects.toThrow(
      /remoteNodeFastForwardWorkspace requires a non-empty workspaceId/i
    );

    const callbackBox: { fn: ((event: unknown) => void) | null } = { fn: null };
    win.__TAURI_INTERNALS__ = {
      invoke: mockTauriInvoke,
      transformCallback: (cb) => {
        callbackBox.fn = cb as (event: unknown) => void;
        return 77;
      },
      unregisterCallback: () => {},
    };
    mockTauriInvoke.mockResolvedValueOnce(12);
    const receivedMirror: unknown[] = [];
    const unlisten = await onRemoteContextMirrorUpdated((status) => receivedMirror.push(status));
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'plugin:event|listen',
      expect.objectContaining({
        event: REMOTE_CONTEXT_MIRROR_UPDATED_EVENT,
        handler: 77,
      }),
      undefined
    );
    callbackBox.fn?.({
      event: REMOTE_CONTEXT_MIRROR_UPDATED_EVENT,
      id: 12,
      payload: mirrorStatus,
    });
    expect(receivedMirror).toEqual([mirrorStatus]);
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: vi.fn(),
    };
    mockTauriInvoke.mockResolvedValueOnce(undefined);
    await unlisten();
  });

  it('calls bidirectional memory sync IPC commands and listens to remote:memory-sync-updated', async () => {
    const syncReport: BidirectionalMemorySyncReportDto = {
      nodeId: 'node-1',
      localNodeId: 'local-desktop',
      remoteNodeId: 'remote-vps',
      supported: true,
      pulledObservations: 3,
      pulledUpdatedObservations: 1,
      pulledConflicts: 0,
      pulledRelations: 2,
      pulledSessions: 1,
      pulledPrompts: 0,
      pushedObservations: 4,
      pushedUpdatedObservations: 0,
      pushedConflicts: 1,
      pushedRelations: 1,
      pushedSessions: 0,
      pushedPrompts: 2,
      pullPages: 1,
      pushPages: 1,
      lastPulledSeq: 42,
      lastPushedSeq: 58,
      syncedAtUnixSecs: 1_760_050_000,
      status: 'ok',
      error: null,
    };

    mockTauriInvoke.mockResolvedValueOnce(syncReport);
    const report = await syncRemoteNodeMemory(' node-1 ');
    expect(report).toEqual(syncReport);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_sync_memory',
      { nodeId: 'node-1' },
      undefined
    );

    const statusDto: RemoteMemorySyncStatusDto = {
      nodeId: 'local-desktop',
      peerId: 'node-1',
      connected: true,
      currentSeq: 58,
      cursors: [
        {
          peerId: 'node-1',
          direction: 'push',
          lastSeq: 58,
          lastSyncedAt: 1_760_050_000,
          lastError: null,
        },
        {
          peerId: 'node-1',
          direction: 'pull',
          lastSeq: 42,
          lastSyncedAt: 1_760_050_000,
          lastError: null,
        },
      ],
      pendingOutboundDeltas: 2,
      unresolvedConflicts: 1,
      lastSyncAt: 1_760_050_000,
      lastStatus: 'ok',
      lastError: null,
      supportsMemorySync: true,
      remoteEndpointSnippet: {
        endpointUrl: 'https://my-vps.tailnet.ts.net/mcp/memory',
        restBaseUrl: 'https://my-vps.tailnet.ts.net/api/v1/memory',
        transport: 'streamable-http',
        authHeader: 'Authorization: Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
        mcpConfigJson: JSON.stringify({
          mcpServers: {
            'kite-memory-remote': {
              type: 'http',
              url: 'https://my-vps.tailnet.ts.net/mcp/memory',
              headers: { Authorization: 'Bearer <YOUR_PAIRED_DEVICE_TOKEN>' },
            },
          },
        }),
      },
    };

    mockTauriInvoke.mockResolvedValueOnce(statusDto);
    const perNodeStatus = await getRemoteNodeMemorySyncStatus(' node-1 ');
    expect(perNodeStatus).toEqual(statusDto);
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_memory_sync_status',
      { nodeId: 'node-1' },
      undefined
    );

    mockTauriInvoke.mockResolvedValueOnce({ ...statusDto, nodes: [] });
    await getRemoteNodeMemorySyncStatus();
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'remote_node_memory_sync_status',
      {},
      undefined
    );

    await expect(syncRemoteNodeMemory(' ')).rejects.toThrow(
      /syncRemoteNodeMemory requires a non-empty nodeId/i
    );

    const callbackBox: { fn: ((event: unknown) => void) | null } = { fn: null };
    win.__TAURI_INTERNALS__ = {
      invoke: mockTauriInvoke,
      transformCallback: (cb) => {
        callbackBox.fn = cb as (event: unknown) => void;
        return 88;
      },
      unregisterCallback: () => {},
    };
    mockTauriInvoke.mockResolvedValueOnce(15);
    const receivedReports: BidirectionalMemorySyncReportDto[] = [];
    const unlisten = await onRemoteMemorySyncUpdated((payload) => receivedReports.push(payload));
    expect(mockTauriInvoke).toHaveBeenLastCalledWith(
      'plugin:event|listen',
      expect.objectContaining({
        event: REMOTE_MEMORY_SYNC_UPDATED_EVENT,
        handler: 88,
      }),
      undefined
    );
    callbackBox.fn?.({
      event: REMOTE_MEMORY_SYNC_UPDATED_EVENT,
      id: 15,
      payload: syncReport,
    });
    expect(receivedReports).toEqual([syncReport]);
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: vi.fn(),
    };
    mockTauriInvoke.mockResolvedValueOnce(undefined);
    await unlisten();
  });
});
