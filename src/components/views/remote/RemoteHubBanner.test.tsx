import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RemoteHubBanner } from './RemoteHubBanner';
import type { HubSnapshotResult, HubStatusResult } from '../../../lib/ipc/remoteHub';

const mockRemoteHubStatus = vi.fn();
const mockRemoteHubPromote = vi.fn();
const mockRemoteHubStepDown = vi.fn();
const mockRemoteHubSnapshot = vi.fn();

vi.mock('../../../lib/ipc/remoteHub', () => ({
  remoteHubStatus: (...args: unknown[]) => mockRemoteHubStatus(...args),
  remoteHubPromote: (...args: unknown[]) => mockRemoteHubPromote(...args),
  remoteHubStepDown: (...args: unknown[]) => mockRemoteHubStepDown(...args),
  remoteHubSnapshot: (...args: unknown[]) => mockRemoteHubSnapshot(...args),
}));

const BASE_SNAPSHOT: HubSnapshotResult = {
  generatedAtUnixMs: 1_700_000_000_000,
  totalNodes: 3,
  reachableNodes: 2,
  totalLiveRuns: 1,
  totalPendingApprovals: 0,
  totalErrors: 0,
  totalWorkspaces: 4,
  nodes: [],
};

describe('RemoteHubBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Hub Active chip, connected nodes count, and steps down on click', async () => {
    const activeStatus: HubStatusResult = {
      isHub: true,
      revision: 3,
      hostOs: 'linux',
      canHostHub: true,
      promotedAtMs: 1_700_000_000_000,
      hostMovedTo: null,
      sharedNodeCount: 2,
    };
    mockRemoteHubStatus.mockResolvedValue(activeStatus);
    mockRemoteHubSnapshot.mockResolvedValue(BASE_SNAPSHOT);
    mockRemoteHubStepDown.mockResolvedValue({
      isHub: false,
      revision: 4,
      promotedAtMs: 1_700_000_000_000,
      hostMovedTo: null,
      nodes: [],
    });

    render(<RemoteHubBanner nodeId="vps-1" />);

    expect(await screen.findByTestId('hub-status-chip')).toHaveTextContent('Hub Active');
    expect(screen.getByTestId('hub-connected-count')).toHaveTextContent('2/3 nodes connected');

    fireEvent.click(screen.getByRole('button', { name: 'Step Down' }));

    await waitFor(() => {
      expect(mockRemoteHubStepDown).toHaveBeenCalledWith('vps-1');
    });
    expect(await screen.findByTestId('hub-status-chip')).toHaveTextContent('Standard Node');
  });

  it('renders Standard Node and promotes to Hub on click', async () => {
    const standardStatus: HubStatusResult = {
      isHub: false,
      revision: 1,
      hostOs: 'linux',
      canHostHub: true,
      promotedAtMs: null,
      hostMovedTo: null,
      sharedNodeCount: 1,
    };
    mockRemoteHubStatus.mockResolvedValue(standardStatus);
    mockRemoteHubSnapshot.mockResolvedValue(BASE_SNAPSHOT);
    mockRemoteHubPromote.mockResolvedValue({
      isHub: true,
      revision: 2,
      promotedAtMs: 1_700_000_100_000,
      hostMovedTo: null,
      nodes: [],
    });

    render(<RemoteHubBanner nodeId="vps-2" />);

    expect(await screen.findByTestId('hub-status-chip')).toHaveTextContent('Standard Node');

    fireEvent.click(screen.getByRole('button', { name: 'Promote to Hub' }));

    await waitFor(() => {
      expect(mockRemoteHubPromote).toHaveBeenCalledWith('vps-2');
    });
    expect(await screen.findByTestId('hub-status-chip')).toHaveTextContent('Hub Active');
  });

  it('shows Windows ineligible notice and disables Promote to Hub', async () => {
    const winStatus: HubStatusResult = {
      isHub: false,
      revision: 0,
      hostOs: 'windows',
      canHostHub: false,
      promotedAtMs: null,
      hostMovedTo: null,
      sharedNodeCount: 0,
    };
    mockRemoteHubStatus.mockResolvedValue(winStatus);
    mockRemoteHubSnapshot.mockResolvedValue(BASE_SNAPSHOT);

    render(<RemoteHubBanner nodeId="win-1" />);

    expect(await screen.findByTestId('hub-status-chip')).toHaveTextContent(
      'Windows cannot host Hub'
    );
    expect(screen.getByRole('button', { name: 'Promote to Hub' })).toBeDisabled();
  });

  it('renders an explicit error alert when a Hub action fails', async () => {
    const standardStatus: HubStatusResult = {
      isHub: false,
      revision: 1,
      hostOs: 'linux',
      canHostHub: true,
      promotedAtMs: null,
      hostMovedTo: null,
      sharedNodeCount: 1,
    };
    mockRemoteHubStatus.mockResolvedValue(standardStatus);
    mockRemoteHubSnapshot.mockResolvedValue(BASE_SNAPSHOT);
    mockRemoteHubPromote.mockRejectedValue(new Error('windows_cannot_host_hub'));

    render(<RemoteHubBanner nodeId="vps-3" />);

    await screen.findByRole('button', { name: 'Promote to Hub' });
    fireEvent.click(screen.getByRole('button', { name: 'Promote to Hub' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Hub action failed');
    expect(alert).toHaveTextContent('windows_cannot_host_hub');
  });

  it('displays checked-in peer reachability summary when snapshot includes peer nodes', async () => {
    const activeStatus: HubStatusResult = {
      isHub: true,
      revision: 5,
      hostOs: 'linux',
      canHostHub: true,
      promotedAtMs: 1_700_000_000_000,
      hostMovedTo: null,
      sharedNodeCount: 1,
      checkedInPeerCount: 1,
    };
    mockRemoteHubStatus.mockResolvedValue(activeStatus);
    mockRemoteHubSnapshot.mockResolvedValue({
      ...BASE_SNAPSHOT,
      totalNodes: 2,
      reachableNodes: 1,
      nodes: [
        {
          nodeId: 'self',
          name: 'Ubuntu VPS',
          baseUrl: 'local',
          hostOs: 'linux',
          reachable: true,
          lastSeenUnixMs: 1_700_000_000_000,
          liveRunCount: 0,
          pendingApprovalCount: 0,
          errorCount: 0,
          workspaceCount: 2,
          threads: [],
          approvals: [],
        },
        {
          nodeId: 'peer-desktop',
          name: 'Desktop PC',
          baseUrl: 'https://pc.tail.ts.net',
          candidateUrls: ['http://192.168.1.40:17420', 'https://pc.tail.ts.net'],
          hostOs: 'windows',
          reachable: false,
          lastSeenUnixMs: 1_699_990_000_000,
          liveRunCount: 0,
          pendingApprovalCount: 0,
          errorCount: 0,
          workspaceCount: 3,
          threads: [],
          approvals: [],
        },
      ],
    });

    render(<RemoteHubBanner nodeId="vps-1" />);

    expect(await screen.findByTestId('hub-peer-summary')).toHaveTextContent(
      'Peers: Desktop PC (offline)'
    );
  });
});
