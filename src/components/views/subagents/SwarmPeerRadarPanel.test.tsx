import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: mockInvoke,
  invokeFlatCommand: mockInvoke,
  isTauriEnvironment: () => true,
}));

import { SwarmPeerRadarPanel } from './SwarmPeerRadarPanel';
import type { SwarmMember } from '../../../types';

const MEMBERS: SwarmMember[] = [
  {
    name: 'worker-a',
    role: 'Frontend',
    state: 'working',
    channels: ['main'],
  },
  {
    name: 'worker-b',
    role: 'Backend',
    state: 'working',
    channels: ['main'],
  },
];

describe('SwarmPeerRadarPanel', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('stays hidden when Native Git is active with zero peer transactions', async () => {
    mockInvoke.mockResolvedValue({
      ok: true,
      configuredBackend: 'native_git',
      activeBackend: 'native_git',
      initialized: false,
      latestSeq: 0,
      estimatedTokens: 0,
      truncated: false,
      compactText: '',
      peers: [],
      overlaps: [],
    });

    const { container } = render(
      <SwarmPeerRadarPanel
        threadId="thread-1"
        workingCount={1}
        postCount={2}
        members={MEMBERS}
      />,
    );

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('get_workspace_peer_radar', {
        threadId: 'thread-1',
        maxTokens: 250,
      });
    });
    expect(container.firstChild).toBeNull();
  });

  it('auto-expands and surfaces active peers, claims, and overlap alerts', async () => {
    const onInspect = vi.fn();
    mockInvoke.mockResolvedValue({
      ok: true,
      configuredBackend: 'kite_space',
      activeBackend: 'kite_space',
      initialized: true,
      probe: {
        recommendedStrategy: 'warm-pool',
        filesystem: 'NTFS',
        os: 'windows',
      },
      latestSeq: 4,
      estimatedTokens: 128,
      truncated: false,
      compactText: 'tx-1 @worker-a',
      peers: [
        {
          txId: 'tx-001',
          agentId: 'worker-a',
          role: 'frontend',
          intent: 'Update shared checkout types',
          state: 'active',
          claims: ['write:src/shared.ts'],
          touchedCount: 1,
          topPaths: ['src/shared.ts'],
          publicDeltas: [],
          overlapWarning: true,
        },
      ],
      overlaps: [
        {
          txId: 'tx-001',
          agentId: 'worker-a',
          severity: 'conflict_likely',
          pathOverlaps: [
            {
              path: 'src/shared.ts',
              peerTxId: 'tx-002',
              peerAgentId: 'worker-b',
              source: 'claim',
            },
          ],
          contractOverlaps: [],
          baseDrift: [],
          symbolConflicts: [],
        },
      ],
    });

    const user = userEvent.setup();
    render(
      <SwarmPeerRadarPanel
        threadId="thread-1"
        workingCount={2}
        postCount={3}
        members={MEMBERS}
        onInspectWorker={onInspect}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('swarm-peer-radar')).toBeInTheDocument();
    });
    expect(screen.getByTestId('swarm-peer-radar-overlap-badge')).toHaveTextContent('1 overlap');
    expect(screen.getByTestId('swarm-peer-radar-overlaps')).toHaveTextContent('src/shared.ts');
    expect(screen.getByTestId('swarm-peer-row-tx-001')).toHaveTextContent(
      'claim: write:src/shared.ts',
    );

    await user.click(screen.getByRole('button', { name: '@worker-a' }));
    expect(onInspect).toHaveBeenCalledWith(MEMBERS[0]);
  });

  it('renders semantic publicDeltas and cross-file symbolConflicts from kite-graph bridge', async () => {
    mockInvoke.mockResolvedValue({
      ok: true,
      configuredBackend: 'kite_space',
      activeBackend: 'kite_space',
      initialized: true,
      probe: {
        recommendedStrategy: 'warm-pool',
        filesystem: 'NTFS',
        os: 'windows',
      },
      latestSeq: 9,
      estimatedTokens: 164,
      truncated: false,
      compactText: 'tx-1 @worker-a',
      peers: [
        {
          txId: 'tx-101',
          agentId: 'worker-a',
          role: 'backend',
          intent: 'Update compute_total signature',
          state: 'active',
          claims: [],
          touchedCount: 1,
          topPaths: ['src/file_a.rs'],
          publicDeltas: ['pub sig changed: src/file_a.rs::compute_total'],
          overlapWarning: true,
        },
      ],
      overlaps: [
        {
          txId: 'tx-102',
          agentId: 'worker-b',
          severity: 'conflict_likely',
          pathOverlaps: [],
          contractOverlaps: [],
          baseDrift: [],
          symbolConflicts: [
            'semantic contract conflict: peer tx-101 (worker-a) changed src/file_a.rs::compute_total, referenced by src/file_b.rs',
          ],
        },
      ],
    });

    render(
      <SwarmPeerRadarPanel
        threadId="thread-1"
        workingCount={2}
        postCount={5}
        members={MEMBERS}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('swarm-peer-radar-symbol-conflict')).toBeInTheDocument();
    });
    expect(screen.getByTestId('swarm-peer-radar-symbol-conflict')).toHaveTextContent(
      'src/file_a.rs::compute_total',
    );
    expect(screen.getByTestId('swarm-peer-radar-public-delta')).toHaveTextContent(
      'pub sig changed: src/file_a.rs::compute_total',
    );
  });
});
