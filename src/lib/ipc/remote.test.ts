import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addRemoteNode,
  bootstrapRemoteNode,
  callRemoteNodeRpc,
  connectRemoteNode,
  disconnectRemoteNode,
  listRemoteNodes,
  onRemoteNodeEvent,
  onRemoteNodesChanged,
  pairRemoteNode,
  REMOTE_NODE_EVENT,
  remoteNodeApprove,
  remoteNodeBootstrap,
  remoteNodeCampaignAction,
  remoteNodeCancelThread,
  remoteNodeContextSummary,
  remoteNodeCreateThread,
  remoteNodeFileDiff,
  remoteNodeGitFetch,
  remoteNodeGitPull,
  remoteNodeListCampaigns,
  remoteNodeListPlaybooks,
  remoteNodeListSubagents,
  remoteNodeListThreads,
  remoteNodeLoadThread,
  remoteNodeRunPlaybook,
  remoteNodeSendMessage,
  remoteNodeStopSubagent,
  remoteNodeUpdate,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
  removeRemoteNode,
  setRemoteNodeAutoConnect,
  syncRemoteNodeConfig,
  type RemoteNodeBootstrapResult,
  type RemoteNodeConfigSyncResult,
  type RemoteNodeEventEnvelope,
  type RemoteNodeInfo,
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
});
