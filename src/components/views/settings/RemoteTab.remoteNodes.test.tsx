import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { OPEN_REMOTE_WORKSPACE_EVENT } from '../../../lib/remoteNodeNav';
import type {
  BidirectionalMemorySyncReportDto,
  RemoteGatewayStatus,
  RemoteMemorySyncStatusDto,
  RemoteNodeBootstrapResult,
  RemoteNodeConfigSyncResult,
  RemoteNodeInfo,
  RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';

const {
  mockGetStatus,
  mockConfigure,
  mockCreatePairing,
  mockListDevices,
  mockRevokeDevice,
  mockGetTailscaleStatus,
  mockConfigureTailscale,
  mockListRemoteNodes,
  mockAddRemoteNode,
  mockPairRemoteNode,
  mockConnectRemoteNode,
  mockDisconnectRemoteNode,
  mockRemoveRemoteNode,
  mockSetRemoteNodeAutoConnect,
  mockSyncRemoteNodeConfig,
  mockOnRemoteNodesChanged,
  mockSyncRemoteNodeMemory,
  mockGetRemoteNodeMemorySyncStatus,
  mockOnRemoteMemorySyncUpdated,
} = vi.hoisted(() => ({
  mockGetStatus: vi.fn(),
  mockConfigure: vi.fn(),
  mockCreatePairing: vi.fn(),
  mockListDevices: vi.fn(),
  mockRevokeDevice: vi.fn(),
  mockGetTailscaleStatus: vi.fn(),
  mockConfigureTailscale: vi.fn(),
  mockListRemoteNodes: vi.fn(),
  mockAddRemoteNode: vi.fn(),
  mockPairRemoteNode: vi.fn(),
  mockConnectRemoteNode: vi.fn(),
  mockDisconnectRemoteNode: vi.fn(),
  mockRemoveRemoteNode: vi.fn(),
  mockSetRemoteNodeAutoConnect: vi.fn(),
  mockSyncRemoteNodeConfig: vi.fn(),
  mockOnRemoteNodesChanged: vi.fn(),
  mockSyncRemoteNodeMemory: vi.fn(),
  mockGetRemoteNodeMemorySyncStatus: vi.fn(),
  mockOnRemoteMemorySyncUpdated: vi.fn(),
}));

vi.mock('../../../lib/ipc/remote', () => ({
  getRemoteGatewayStatus: mockGetStatus,
  configureRemoteGateway: mockConfigure,
  createRemotePairing: mockCreatePairing,
  listRemoteDevices: mockListDevices,
  revokeRemoteDevice: mockRevokeDevice,
  getRemoteTailscaleStatus: mockGetTailscaleStatus,
  configureRemoteTailscale: mockConfigureTailscale,
  listRemoteNodes: mockListRemoteNodes,
  addRemoteNode: mockAddRemoteNode,
  pairRemoteNode: mockPairRemoteNode,
  connectRemoteNode: mockConnectRemoteNode,
  disconnectRemoteNode: mockDisconnectRemoteNode,
  removeRemoteNode: mockRemoveRemoteNode,
  setRemoteNodeAutoConnect: mockSetRemoteNodeAutoConnect,
  syncRemoteNodeConfig: mockSyncRemoteNodeConfig,
  onRemoteNodesChanged: mockOnRemoteNodesChanged,
  syncRemoteNodeMemory: mockSyncRemoteNodeMemory,
  getRemoteNodeMemorySyncStatus: mockGetRemoteNodeMemorySyncStatus,
  onRemoteMemorySyncUpdated: mockOnRemoteMemorySyncUpdated,
}));

import { RemoteTab } from './RemoteTab';
import * as useRemoteNodesModule from '../../../hooks/useRemoteNodes';
import { resetRemoteNodeStoreForTest } from '../../../lib/remote/remoteNodeStore';

const BASE_STATUS: RemoteGatewayStatus = {
  enabled: false,
  running: false,
  port: 17420,
  bindMode: 'lan',
  autoStart: false,
  hostName: 'WORKSTATION',
  connectedClients: 0,
};

const BASE_TAILSCALE: RemoteTailscaleStatus = {
  installed: false,
  cliPath: null,
  backendState: 'NotInstalled',
  running: false,
  ipv4: null,
  dnsName: null,
  magicDnsSuffix: null,
  funnelCapable: false,
  configuredMode: 'off',
  activeMode: 'off',
  httpsUrl: null,
  directIpUrl: null,
  approvalUrl: null,
  lastError: null,
};

function makeNode(overrides: Partial<RemoteNodeInfo> = {}): RemoteNodeInfo {
  return {
    id: 'node-vps-1',
    name: 'Build VPS',
    baseUrl: 'https://my-vps.tailnet.ts.net',
    deviceId: 'dev-99',
    hostName: 'build-vps',
    protocol: 'kite-remote/v1',
    appVersion: '0.1.123',
    status: 'disconnected',
    latencyMs: null,
    lastConnectedAtUnixMs: null,
    lastError: null,
    hasToken: true,
    ...overrides,
  };
}

describe('RemoteTab — BYO Remote Nodes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
    resetRemoteNodeStoreForTest();
    mockGetStatus.mockResolvedValue({ ...BASE_STATUS });
    mockListDevices.mockResolvedValue([]);
    mockGetTailscaleStatus.mockResolvedValue({ ...BASE_TAILSCALE });
    mockListRemoteNodes.mockResolvedValue([]);
    mockOnRemoteNodesChanged.mockResolvedValue(() => {});
    mockOnRemoteMemorySyncUpdated.mockResolvedValue(() => {});
    mockGetRemoteNodeMemorySyncStatus.mockImplementation(async (nodeId?: string) => ({
      nodeId: 'local-desktop',
      peerId: nodeId ?? 'node-vps-1',
      connected: true,
      currentSeq: 0,
      cursors: [],
      pendingOutboundDeltas: 0,
      unresolvedConflicts: 0,
      lastSyncAt: null,
      lastStatus: 'idle',
      lastError: null,
      supportsMemorySync: true,
      remoteEndpointSnippet: {
        endpointUrl: 'https://my-vps.tailnet.ts.net/mcp/memory',
        restBaseUrl: 'https://my-vps.tailnet.ts.net/api/v1/memory',
        transport: 'streamable-http',
        authHeader: 'Authorization: Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
        mcpConfigJson: JSON.stringify(
          {
            mcpServers: {
              'kite-memory-remote': {
                type: 'http',
                url: 'https://my-vps.tailnet.ts.net/mcp/memory',
                headers: {
                  Authorization: 'Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
                },
              },
            },
          },
          null,
          2
        ),
      },
    }));
  });

  afterEach(() => {
    resetRemoteNodeStoreForTest();
    resetAppLocaleForTests();
  });

  it('renders empty state when no remote nodes are configured and supports ES/EN switching', async () => {
    render(<RemoteTab />);

    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    expect(await scoped.findByText('No remote nodes configured')).toBeInTheDocument();
    expect(scoped.getByRole('button', { name: 'Add Remote Node' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('region', { name: 'Nodos Remotos (BYO VPS / Tailscale)' })).toBeInTheDocument();
    expect(screen.getByText('No hay nodos remotos configurados')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agregar nodo remoto' })).toBeInTheDocument();
  });

  it('pairs a new remote node via pairing URI and displays it in the list', async () => {
    const user = userEvent.setup();
    const pairedNode = makeNode({ id: 'node-paired', name: 'Tailscale VPS' });
    mockPairRemoteNode.mockResolvedValueOnce(pairedNode);

    render(<RemoteTab />);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    await user.click(scoped.getByRole('button', { name: 'Add Remote Node' }));

    await user.type(scoped.getByLabelText('Node name'), 'Tailscale VPS');
    await user.type(
      scoped.getByLabelText('Pairing URI (optional)'),
      'kite-remote://pair?v=1&host=my-vps.tailnet.ts.net&port=17420&code=482910&secret=sec123'
    );
    await user.click(scoped.getByRole('button', { name: 'Pair & Add Node' }));

    await waitFor(() => {
      expect(mockPairRemoteNode).toHaveBeenCalledWith({
        name: 'Tailscale VPS',
        pairingUri:
          'kite-remote://pair?v=1&host=my-vps.tailnet.ts.net&port=17420&code=482910&secret=sec123',
        baseUrl: undefined,
        code: undefined,
        secret: undefined,
      });
    });

    expect(await scoped.findByText('Tailscale VPS')).toBeInTheDocument();
    expect(scoped.getByText('Disconnected')).toHaveAttribute('data-tone', 'neutral');
    expect(scoped.queryByRole('button', { name: 'Pair & Add Node' })).not.toBeInTheDocument();
  });

  it('adds a remote node via Token mode and validates empty fields', async () => {
    const user = userEvent.setup();
    const tokenNode = makeNode({ id: 'node-token', name: 'Staging Host', baseUrl: 'http://100.64.0.12:17420' });
    mockAddRemoteNode.mockResolvedValueOnce(tokenNode);

    render(<RemoteTab />);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    await user.click(scoped.getByRole('button', { name: 'Add Remote Node' }));
    await user.click(scoped.getByRole('button', { name: 'Token' }));

    // Empty submit surfaces inline validation alert without calling IPC
    await user.click(scoped.getByRole('button', { name: 'Save Node' }));
    expect(await scoped.findByRole('alert')).toHaveTextContent(/node name, base URL, and device token/i);
    expect(mockAddRemoteNode).not.toHaveBeenCalled();

    await user.type(scoped.getByLabelText('Node name'), 'Staging Host');
    await user.type(scoped.getByLabelText('Base URL'), 'http://100.64.0.12:17420');
    await user.type(scoped.getByLabelText('Device token'), 'tok-live-abc');
    await user.click(scoped.getByRole('button', { name: 'Save Node' }));

    await waitFor(() => {
      expect(mockAddRemoteNode).toHaveBeenCalledWith({
        name: 'Staging Host',
        baseUrl: 'http://100.64.0.12:17420',
        deviceToken: 'tok-live-abc',
      });
    });

    expect(await scoped.findByText('Staging Host')).toBeInTheDocument();
  });

  it('connects to a node, displays latency + bootstrap metrics, disconnects, and removes it', async () => {
    const user = userEvent.setup();
    const initialNode = makeNode();
    mockListRemoteNodes.mockResolvedValueOnce([initialNode]);

    const connectedNode = makeNode({
      status: 'connected',
      latencyMs: 18,
      lastConnectedAtUnixMs: 1_760_000_000_000,
    });
    const bootstrapResult: RemoteNodeBootstrapResult = {
      node: connectedNode,
      latencyMs: 18,
      hostName: 'build-vps',
      appVersion: '0.1.123',
      protocol: 'kite-remote/v1',
      workspaceCount: 5,
      agentCount: 3,
      liveRunCount: 2,
      pendingApprovalCount: 1,
      workspaces: [],
      agents: [],
      liveRuns: [],
    };
    mockConnectRemoteNode.mockResolvedValueOnce(bootstrapResult);
    mockDisconnectRemoteNode.mockResolvedValueOnce(makeNode({ status: 'disconnected', latencyMs: null }));
    mockRemoveRemoteNode.mockResolvedValueOnce([]);

    render(<RemoteTab />);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    expect(await scoped.findByText('Build VPS')).toBeInTheDocument();

    // Connect
    await user.click(scoped.getByRole('button', { name: 'Connect to Build VPS' }));
    await waitFor(() => {
      expect(mockConnectRemoteNode).toHaveBeenCalledWith('node-vps-1');
    });

    expect(await scoped.findByText('Connected')).toHaveAttribute('data-tone', 'running');
    expect(scoped.getByText('18 ms')).toBeInTheDocument();

    const summary = scoped.getByTestId('remote-node-summary-node-vps-1');
    expect(within(summary).getByText('Workspaces')).toBeInTheDocument();
    expect(within(summary).getByText('5')).toBeInTheDocument();
    expect(within(summary).getByText('Agents')).toBeInTheDocument();
    expect(within(summary).getByText('3')).toBeInTheDocument();
    expect(within(summary).getByText('Live Runs')).toBeInTheDocument();
    expect(within(summary).getByText('2')).toBeInTheDocument();
    expect(within(summary).getByText('Pending Approvals')).toBeInTheDocument();
    expect(within(summary).getByText('1')).toBeInTheDocument();

    // Disconnect
    await user.click(scoped.getByRole('button', { name: 'Disconnect Build VPS' }));
    await waitFor(() => {
      expect(mockDisconnectRemoteNode).toHaveBeenCalledWith('node-vps-1');
    });
    expect(await scoped.findByText('Disconnected')).toHaveAttribute('data-tone', 'neutral');
    expect(scoped.queryByTestId('remote-node-summary-node-vps-1')).not.toBeInTheDocument();

    // Remove
    await user.click(scoped.getByRole('button', { name: 'Remove Build VPS' }));
    await waitFor(() => {
      expect(mockRemoveRemoteNode).toHaveBeenCalledWith('node-vps-1');
    });
    expect(await scoped.findByText('No remote nodes configured')).toBeInTheDocument();
  });

  it('surfaces inline error when remote node list or connect fails without breaking gateway settings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();

    mockListRemoteNodes.mockRejectedValueOnce(new Error('Remote store unavailable'));
    render(<RemoteTab />);

    // Existing gateway settings still render cleanly
    expect(await screen.findByText('Stopped')).toBeInTheDocument();

    const section = screen.getByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    const loadAlert = await scoped.findByRole('alert');
    expect(loadAlert).toHaveTextContent('Remote store unavailable');

    await user.click(scoped.getByRole('button', { name: 'Dismiss' }));
    expect(scoped.queryByRole('alert')).not.toBeInTheDocument();

    // Reload with an errored node and test connect failure
    mockListRemoteNodes.mockResolvedValueOnce([
      makeNode({ status: 'error', lastError: 'TLS handshake failed' }),
    ]);
    await user.click(scoped.getByRole('button', { name: 'Refresh' }));
    expect(await scoped.findByText('Error')).toHaveAttribute('data-tone', 'failed');
    expect(scoped.getByText('TLS handshake failed')).toBeInTheDocument();

    mockConnectRemoteNode.mockRejectedValueOnce(new Error('Connection timed out'));
    await user.click(scoped.getByRole('button', { name: 'Connect to Build VPS' }));
    expect(await scoped.findByRole('alert')).toHaveTextContent('Connection timed out');

    warnSpy.mockRestore();
  });

  it('toggles autoConnect, syncs config (Merge/Push/Pull) with feedback, and renders reconnecting + live RemoteNodeInfo counters', async () => {
    const user = userEvent.setup();
    let pushNodes: ((nodes: RemoteNodeInfo[]) => void) | null = null;
    mockOnRemoteNodesChanged.mockImplementationOnce(
      async (cb: (nodes: RemoteNodeInfo[]) => void) => {
        pushNodes = cb;
        return () => {};
      }
    );

    mockListRemoteNodes.mockResolvedValueOnce([
      makeNode({
        status: 'connected',
        latencyMs: 22,
        autoConnect: false,
        workspaceCount: 4,
        agentCount: 7,
        liveRunCount: 2,
        pendingApprovalCount: 1,
      }),
    ]);

    mockSetRemoteNodeAutoConnect.mockResolvedValueOnce(
      makeNode({
        status: 'connected',
        latencyMs: 22,
        autoConnect: true,
        workspaceCount: 4,
        agentCount: 7,
        liveRunCount: 2,
        pendingApprovalCount: 1,
      })
    );

    const mergeResult: RemoteNodeConfigSyncResult = {
      nodeId: 'node-vps-1',
      direction: 'merge',
      dryRun: false,
      syncedAtUnixMs: 1_760_020_000_000,
      localApplied: {
        agentsAdded: 1,
        agentsUpdated: 1,
        playbooksAdded: 2,
        playbooksUpdated: 0,
        campaignsAdded: 0,
        campaignsUpdated: 1,
        preferencesUpdated: 2,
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
      skippedSensitiveCount: 4,
      warnings: [],
    };
    const pushResult: RemoteNodeConfigSyncResult = {
      ...mergeResult,
      direction: 'push',
      skippedSensitiveCount: 1,
    };
    const pullResult: RemoteNodeConfigSyncResult = {
      ...mergeResult,
      direction: 'pull',
      skippedSensitiveCount: 0,
    };
    mockSyncRemoteNodeConfig
      .mockResolvedValueOnce(mergeResult)
      .mockResolvedValueOnce(pushResult)
      .mockResolvedValueOnce(pullResult);

    render(<RemoteTab />);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    // Live counters render directly from RemoteNodeInfo without a manual Connect/Refresh click
    const summary = await scoped.findByTestId('remote-node-summary-node-vps-1');
    expect(within(summary).getByText('4')).toBeInTheDocument();
    expect(within(summary).getByText('7')).toBeInTheDocument();
    expect(within(summary).getByText('2')).toBeInTheDocument();
    expect(within(summary).getByText('1')).toBeInTheDocument();

    // Auto-connect switch toggle
    const autoConnectSwitch = scoped.getByRole('switch', {
      name: 'Auto-connect Build VPS on startup',
    });
    expect(autoConnectSwitch).toHaveAttribute('aria-checked', 'false');
    await user.click(autoConnectSwitch);
    await waitFor(() => {
      expect(mockSetRemoteNodeAutoConnect).toHaveBeenCalledWith('node-vps-1', true);
    });
    expect(autoConnectSwitch).toHaveAttribute('aria-checked', 'true');

    // Sync Config: Merge, Push, Pull
    await user.click(scoped.getByRole('button', { name: 'Merge config with Build VPS' }));
    await waitFor(() => {
      expect(mockSyncRemoteNodeConfig).toHaveBeenCalledWith('node-vps-1', 'merge', undefined);
    });
    const feedback = await scoped.findByTestId('remote-node-sync-feedback-node-vps-1');
    expect(feedback).toHaveTextContent(/Synced \(Merge\)/);
    expect(feedback).toHaveTextContent(/Agents: 3 · Playbooks: 3 · Campaigns: 1 · Preferences: 2/);
    expect(feedback).toHaveTextContent(/Skipped sensitive items: 4/);

    await user.click(scoped.getByRole('button', { name: 'Push local config to Build VPS' }));
    await waitFor(() => {
      expect(mockSyncRemoteNodeConfig).toHaveBeenCalledWith('node-vps-1', 'push', undefined);
    });
    expect(scoped.getByTestId('remote-node-sync-feedback-node-vps-1')).toHaveTextContent(
      /Synced \(Push\)/
    );

    await user.click(scoped.getByRole('button', { name: 'Pull config from Build VPS' }));
    await waitFor(() => {
      expect(mockSyncRemoteNodeConfig).toHaveBeenCalledWith('node-vps-1', 'pull', undefined);
    });
    expect(scoped.getByTestId('remote-node-sync-feedback-node-vps-1')).toHaveTextContent(
      /Synced \(Pull\)/
    );

    // Reactive push transition to 'reconnecting' renders warning badge in EN and ES
    act(() => {
      pushNodes?.([
        makeNode({
          status: 'reconnecting',
          autoConnect: true,
        }),
      ]);
    });
    expect(await scoped.findByText('Reconnecting')).toHaveAttribute('data-tone', 'warning');
    expect(scoped.getByRole('button', { name: 'Disconnect Build VPS' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('Reconectando')).toHaveAttribute('data-tone', 'warning');
  });

  it('dispatches OPEN_REMOTE_WORKSPACE_EVENT with nodeId when clicking Open Workspace on a remote node row', async () => {
    const user = userEvent.setup();
    const openEvents: CustomEvent[] = [];
    const onOpenWorkspace = (ev: Event) => openEvents.push(ev as CustomEvent);
    window.addEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);

    mockListRemoteNodes.mockResolvedValueOnce([
      makeNode({ id: 'node-vps-1', name: 'Build VPS', status: 'connected' }),
    ]);

    try {
      render(<RemoteTab />);
      expect(await screen.findByText('Stopped')).toBeInTheDocument();
      const section = await screen.findByRole('region', {
        name: 'Remote Nodes (BYO VPS / Tailscale)',
      });
      const scoped = within(section);

      const openBtn = await scoped.findByRole('button', { name: 'Open workspace for Build VPS' });
      expect(openBtn).toHaveTextContent('Open Workspace');

      await user.click(openBtn);
      expect(openEvents).toHaveLength(1);
      expect(openEvents[0].detail).toEqual({ nodeId: 'node-vps-1' });
    } finally {
      window.removeEventListener(OPEN_REMOTE_WORKSPACE_EVENT, onOpenWorkspace);
    }
  });

  it('renders On-demand only badge by default, calls setPolicy(nodeId, true) when toggled, and reflects server-locked automationsEnabled: false', async () => {
    const user = userEvent.setup();
    const mockSetPolicy = vi.fn().mockResolvedValue(
      makeNode({ id: 'node-vps-1', name: 'Build VPS', allowAutomations: true } as Partial<RemoteNodeInfo>)
    );

    const spy = vi.spyOn(useRemoteNodesModule, 'useRemoteNodes').mockReturnValue({
      nodes: [
        makeNode({
          id: 'node-vps-1',
          name: 'Build VPS',
          status: 'connected',
          allowAutomations: false,
        } as Partial<RemoteNodeInfo>),
        makeNode({
          id: 'node-vps-locked',
          name: 'Locked VPS',
          status: 'connected',
          allowAutomations: true,
          hostProfile: {
            os: 'linux',
            arch: 'x86_64',
            defaultShell: '/bin/bash',
            guiCapable: false,
            toolchains: [],
            providers: [],
            mcpServers: [],
            hostName: 'locked-vps',
            appVersion: '0.1.133',
            detectedAtUnixMs: 1_760_000_000_000,
            automationsEnabled: false,
          } as RemoteNodeInfo['hostProfile'],
        } as Partial<RemoteNodeInfo>),
      ],
      connectedNodes: [],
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
      setPolicy: mockSetPolicy,
    } as ReturnType<typeof useRemoteNodesModule.useRemoteNodes>);

    try {
      render(<RemoteTab />);
      expect(await screen.findByText('Stopped')).toBeInTheDocument();
      const section = await screen.findByRole('region', {
        name: 'Remote Nodes (BYO VPS / Tailscale)',
      });
      const scoped = within(section);

      // Default allowAutomations: false shows On-demand only badge and unchecked switch
      expect(scoped.getByTestId('remote-node-ondemand-badge-node-vps-1')).toHaveTextContent(
        'On-demand only'
      );
      const vps1Switch = scoped.getByRole('switch', {
        name: 'Allow background routines and campaigns on Build VPS',
      });
      expect(vps1Switch).toHaveAttribute('aria-checked', 'false');
      expect(vps1Switch).not.toBeDisabled();

      await user.click(vps1Switch);
      await waitFor(() => {
        expect(mockSetPolicy).toHaveBeenCalledWith('node-vps-1', true);
      });

      // Server-locked node (automationsEnabled: false) shows On-demand only + server-locked notice + disabled switch
      expect(scoped.getByTestId('remote-node-ondemand-badge-node-vps-locked')).toHaveTextContent(
        'On-demand only'
      );
      expect(scoped.getByTestId('remote-node-server-locked-node-vps-locked')).toHaveTextContent(
        /--no-automations/
      );
      const lockedSwitch = scoped.getByRole('switch', {
        name: 'Allow background routines and campaigns on Locked VPS',
      });
      expect(lockedSwitch).toHaveAttribute('aria-checked', 'false');
      expect(lockedSwitch).toBeDisabled();
    } finally {
      spy.mockRestore();
    }
  });

  it('displays Argos Context Mirror status and triggers forced mirror push on click', async () => {
    const user = userEvent.setup();
    const mockPushContextMirror = vi.fn().mockResolvedValue({
      nodeId: 'node-vps-1',
      synced: true,
      checksum: 'sha256:abcdef123456',
      syncedAtUnixMs: 1_760_020_000_000,
      sourceHostName: 'DESKTOP-MAIN',
      sourceOs: 'windows',
      workstreamCount: 3,
      repoCount: 2,
      projectMemoryCount: 12,
      pendingRemoteProposalsCount: 2,
      skippedNoOp: false,
      drainedProposalsCount: 0,
    });

    const spy = vi.spyOn(useRemoteNodesModule, 'useRemoteNodes').mockReturnValue({
      nodes: [makeNode({ id: 'node-vps-1', name: 'Build VPS', status: 'connected' })],
      connectedNodes: [makeNode({ id: 'node-vps-1', name: 'Build VPS', status: 'connected' })],
      loading: false,
      error: null,
      busyNodeId: null,
      busyAction: null,
      lastSyncByNodeId: {},
      contextMirrorByNode: {
        'node-vps-1': {
          nodeId: 'node-vps-1',
          synced: true,
          checksum: 'sha256:1234567890abcdef',
          syncedAtUnixMs: 1_760_020_000_000,
          sourceHostName: 'DESKTOP-MAIN',
          sourceOs: 'windows',
          workstreamCount: 4,
          repoCount: 2,
          projectMemoryCount: 15,
          pendingRemoteProposalsCount: 3,
          skippedNoOp: false,
          drainedProposalsCount: 0,
        },
      },
      contextMirrorSyncingByNode: {},
      contextMirrorErrorByNode: {},
      refresh: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(null),
      disconnect: vi.fn().mockResolvedValue(null),
      remove: vi.fn().mockResolvedValue(undefined),
      setAutoConnect: vi.fn().mockResolvedValue(null),
      setPolicy: vi.fn().mockResolvedValue(null),
      syncConfig: vi.fn().mockResolvedValue(null),
      pushContextMirror: mockPushContextMirror,
    });

    try {
      render(<RemoteTab />);
      const section = await screen.findByRole('region', {
        name: 'Remote Nodes (BYO VPS / Tailscale)',
      });
      const scoped = within(section);

      expect(scoped.getByTestId('remote-node-mirror-badge-node-vps-1')).toHaveTextContent(
        'Synced'
      );
      expect(scoped.getByTestId('remote-node-mirror-proposals-node-vps-1')).toHaveTextContent(
        '3 pending proposals'
      );
      expect(scoped.getByTestId('remote-node-mirror-node-vps-1')).toHaveTextContent(
        '4 workstreams · 2 repos · 15 memories'
      );

      const syncBtn = scoped.getByTestId('remote-node-mirror-sync-node-vps-1');
      expect(syncBtn).not.toBeDisabled();
      await user.click(syncBtn);

      await waitFor(() => {
        expect(mockPushContextMirror).toHaveBeenCalledWith('node-vps-1', true);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('renders Bidirectional Memory Sync telemetry, triggers manual Sync Memory, copies credential-safe MCP snippet, and flags legacy nodes', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const modernNode = makeNode({
      id: 'node-modern',
      name: 'Memory VPS',
      baseUrl: 'https://memory-vps.tailnet.ts.net',
      status: 'connected',
      supportsMemorySync: true,
    });
    const legacyNode = makeNode({
      id: 'node-legacy',
      name: 'Legacy VPS',
      baseUrl: 'https://legacy-vps.tailnet.ts.net',
      status: 'connected',
      supportsMemorySync: false,
    });

    const modernStatus: RemoteMemorySyncStatusDto = {
      nodeId: 'local-desktop',
      peerId: 'node-modern',
      connected: true,
      currentSeq: 15,
      cursors: [
        { peerId: 'node-modern', direction: 'push', lastSeq: 12, lastSyncedAt: 1_760_050_000, lastError: null },
        { peerId: 'node-modern', direction: 'pull', lastSeq: 9, lastSyncedAt: 1_760_050_000, lastError: null },
      ],
      pendingOutboundDeltas: 3,
      unresolvedConflicts: 2,
      lastSyncAt: 1_760_050_000,
      lastStatus: 'ok',
      lastError: null,
      supportsMemorySync: true,
      remoteEndpointSnippet: {
        endpointUrl: 'https://memory-vps.tailnet.ts.net/mcp/memory',
        restBaseUrl: 'https://memory-vps.tailnet.ts.net/api/v1/memory',
        transport: 'streamable-http',
        authHeader: 'Authorization: Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
        mcpConfigJson: JSON.stringify(
          {
            mcpServers: {
              'kite-memory-remote': {
                type: 'http',
                url: 'https://memory-vps.tailnet.ts.net/mcp/memory',
                headers: {
                  Authorization: 'Bearer <YOUR_PAIRED_DEVICE_TOKEN>',
                },
              },
            },
          },
          null,
          2
        ),
      },
    };
    const legacyStatus: RemoteMemorySyncStatusDto = {
      nodeId: 'local-desktop',
      peerId: 'node-legacy',
      connected: true,
      currentSeq: 15,
      cursors: [],
      pendingOutboundDeltas: 0,
      unresolvedConflicts: 0,
      lastSyncAt: null,
      lastStatus: 'idle',
      lastError: null,
      supportsMemorySync: false,
      remoteEndpointSnippet: null,
    };

    mockListRemoteNodes.mockResolvedValueOnce([modernNode, legacyNode]);
    mockGetRemoteNodeMemorySyncStatus.mockImplementation(async (nodeId?: string) => {
      if (nodeId === 'node-legacy') return legacyStatus;
      return modernStatus;
    });

    const syncReport: BidirectionalMemorySyncReportDto = {
      nodeId: 'node-modern',
      localNodeId: 'local-desktop',
      remoteNodeId: 'remote-vps',
      supported: true,
      pulledObservations: 4,
      pulledUpdatedObservations: 0,
      pulledConflicts: 0,
      pulledRelations: 1,
      pulledSessions: 0,
      pulledPrompts: 0,
      pushedObservations: 3,
      pushedUpdatedObservations: 0,
      pushedConflicts: 0,
      pushedRelations: 0,
      pushedSessions: 0,
      pushedPrompts: 0,
      pullPages: 1,
      pushPages: 1,
      lastPulledSeq: 14,
      lastPushedSeq: 15,
      syncedAtUnixSecs: 1_760_055_000,
      status: 'ok',
      error: null,
    };
    mockSyncRemoteNodeMemory.mockResolvedValueOnce(syncReport);

    render(<RemoteTab />);
    const section = await screen.findByRole('region', {
      name: 'Remote Nodes (BYO VPS / Tailscale)',
    });
    const scoped = within(section);

    const modernStrip = await scoped.findByTestId('remote-node-memory-sync-node-modern');
    await waitFor(() => {
      expect(within(modernStrip).getByTestId('remote-node-memory-sync-metrics-node-modern')).toHaveTextContent(
        /Pushed 12 · Pulled 9 · Pending 3 · Conflicts 2/
      );
    });
    expect(within(modernStrip).getByTestId('remote-node-memory-sync-conflicts-node-modern')).toHaveTextContent(
      '2 conflicts'
    );

    // Trigger Sync Memory
    const syncBtn = within(modernStrip).getByTestId('remote-memory-sync-btn');
    expect(syncBtn).not.toBeDisabled();
    await user.click(syncBtn);

    await waitFor(() => {
      expect(mockSyncRemoteNodeMemory).toHaveBeenCalledWith('node-modern');
    });
    await waitFor(() => {
      expect(within(modernStrip).getByTestId('remote-node-memory-sync-metrics-node-modern')).toHaveTextContent(
        /Pushed 3 · Pulled 5/
      );
    });

    // Copy MCP Config — MUST use <YOUR_PAIRED_DEVICE_TOKEN> placeholder
    const copyBtn = within(modernStrip).getByTestId('remote-memory-copy-mcp-btn');
    await user.click(copyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedSnippet = writeText.mock.calls[0]?.[0] as string;
    expect(copiedSnippet).toContain('https://memory-vps.tailnet.ts.net/mcp/memory');
    expect(copiedSnippet).toContain('<YOUR_PAIRED_DEVICE_TOKEN>');
    expect(copyBtn).toHaveTextContent('Copied');

    // Legacy node displays Legacy Node (Mirror Only) and disables Sync Memory
    const legacyStrip = await scoped.findByTestId('remote-node-memory-sync-node-legacy');
    await waitFor(() => {
      expect(within(legacyStrip).getByTestId('remote-node-memory-sync-badge-node-legacy')).toHaveTextContent(
        'Legacy Node (Mirror Only)'
      );
    });
    expect(within(legacyStrip).getByTestId('remote-memory-sync-btn')).toBeDisabled();

    // ES localization check
    act(() => {
      setAppLocale('es');
    });
    expect(within(legacyStrip).getByTestId('remote-node-memory-sync-badge-node-legacy')).toHaveTextContent(
      'Nodo legado (solo espejo)'
    );
    expect(within(modernStrip).getByTestId('remote-memory-sync-btn')).toHaveTextContent(
      'Sincronizar memoria'
    );

    // Sync error feedback
    mockSyncRemoteNodeMemory.mockRejectedValueOnce(new Error('Sync RPC failed'));
    await user.click(within(modernStrip).getByTestId('remote-memory-sync-btn'));
    expect(await within(modernStrip).findByTestId('remote-node-memory-sync-error-node-modern')).toHaveTextContent(
      'Sync RPC failed'
    );

    warnSpy.mockRestore();
  });
});
