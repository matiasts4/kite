import { describe, expect, it, vi } from 'vitest';
import type { RemoteNodeInfo } from '../ipc/remote';

const storeMock = vi.hoisted(() => ({
  entries: {} as Record<string, any>,
}));

vi.mock('./remoteNodeStore', () => ({
  remoteNodeStore: {
    getNodeEntry: (nodeId: string) => storeMock.entries[nodeId] ?? null,
  },
}));

import { LOCAL_DOCK_HOST_TARGET, resolveDockHostTarget } from './dockHostTarget';

describe('resolveDockHostTarget', () => {
  const sampleNode: RemoteNodeInfo = {
    id: 'node-vps-1',
    name: 'Ubuntu VPS',
    baseUrl: 'https://vps.ts.net',
    deviceId: 'dev-1',
    hostName: 'ubuntu-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.158',
    status: 'connected',
    latencyMs: 20,
    lastConnectedAtUnixMs: 1,
    lastError: null,
    hasToken: true,
    hostProfile: {
      os: 'linux',
      arch: 'x86_64',
      defaultShell: 'bash',
      guiCapable: false,
      toolchains: ['cargo'],
      providers: ['antigravity'],
      mcpServers: [],
      hostName: 'ubuntu-vps',
      appVersion: '0.1.158',
      detectedAtUnixMs: 1,
    },
  };

  it('returns local target when no remote workspace target is active', () => {
    expect(resolveDockHostTarget(null, [sampleNode])).toEqual(LOCAL_DOCK_HOST_TARGET);
  });

  it('resolves remote target node, workspace, and OS metadata from active thread and RemoteNodeStore', () => {
    storeMock.entries['node-vps-1'] = {
      hostProfile: sampleNode.hostProfile,
      workspaces: [{ id: 'ws-remote-kite', name: 'kite', displayName: 'Kite' }],
      threads: [{ id: 'rthr-1', title: 'VPS Build', workspaceId: 'ws-remote-kite' }],
      threadDetails: {},
    };

    expect(
      resolveDockHostTarget({ nodeId: 'node-vps-1', threadId: 'rthr-1' }, [sampleNode])
    ).toEqual({
      kind: 'remote',
      nodeId: 'node-vps-1',
      nodeName: 'Ubuntu VPS',
      hostOs: 'linux',
      remoteWorkspaceId: 'ws-remote-kite',
      remoteWorkspaceName: 'Kite',
    });
  });
});
