import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import type { WorkspacePeerRadarSnapshot } from '../../../lib/ipc/workspaceBackend';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import {
  PeerRadarMiniMod,
  refreshPeerRadarMiniTelemetry,
  resetPeerRadarMiniStoreForTests,
  usePeerRadarMiniSnapshot,
} from './PeerRadarMiniMod';

const ipcMocks = vi.hoisted(() => ({
  getWorkspacePeerRadar: vi.fn(),
}));

vi.mock('../../../lib/ipc/workspaceBackend', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/workspaceBackend')>(
    '../../../lib/ipc/workspaceBackend'
  );
  return {
    ...actual,
    getWorkspacePeerRadar: ipcMocks.getWorkspacePeerRadar,
  };
});

function makeManifest(): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: 'peer-radar-mini',
    name: 'Peer Radar Mini',
    version: '1.0.0',
    description: 'Compact KiteSpace peer radar mini-mod.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['kitespace', 'radar'],
    iconName: 'radar',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['titlebar.pill', 'right-dock', 'sidebar.mod-dock', 'status-bar'],
    defaultSlots: ['titlebar.pill'],
    dataSources: ['workspace'],
    dataSlices: ['session', 'threads', 'git'],
    widgets: [
      { id: 'peer-radar-pill', kind: 'status-pill', label: 'Peer Radar', dataKey: 'workspace.name', tone: 'accent' },
    ],
  });
  if (!res.ok) throw new Error(`Invalid manifest: ${res.errors.join(', ')}`);
  return res.manifest;
}

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 2,
  agentsRunningCount: 2,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'KiteSpace Radar',
  quotasSummaryPct: 70,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 70%',
  tasksPendingCount: 0,
  tasksInProgressCount: 1,
  tasksCompletedCount: 0,
  sessionElapsedLabel: '5m',
  skillsTotalCount: 2,
};

function makeRadarSnapshot(overrides?: Partial<WorkspacePeerRadarSnapshot>): WorkspacePeerRadarSnapshot {
  return {
    ok: true,
    configuredBackend: 'kite_space',
    activeBackend: 'kite_space',
    repoRoot: '/repo/kite',
    initialized: true,
    probe: {
      repoRoot: '/repo/kite',
      gitCommonDir: '/repo/kite/.git',
      stateDir: '/repo/kite/.git/kite-space',
      os: 'windows',
      filesystem: 'ntfs',
      gitVersion: '2.45.0',
      recommendedStrategy: 'warm-pool',
      availableStrategies: ['warm-pool', 'plain-worktree'],
      packageManagers: ['npm'],
      warmSlots: 2,
      activeTransactions: 2,
    },
    latestSeq: 12,
    estimatedTokens: 180,
    truncated: false,
    compactText: '',
    peers: [
      {
        txId: 'tx-alpha',
        agentId: 'worker-alpha',
        role: 'frontend',
        intent: 'Build widget',
        state: 'active',
        claims: ['write:src/a.tsx'],
        touchedCount: 2,
        topPaths: ['src/a.tsx', 'src/b.tsx'],
        publicDeltas: ['+export Foo'],
        overlapWarning: false,
      },
      {
        txId: 'tx-beta',
        agentId: 'worker-beta',
        role: 'frontend',
        intent: 'Update shared hook',
        state: 'verifying',
        claims: ['write:src/shared.ts'],
        touchedCount: 4,
        topPaths: ['src/shared.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'],
        publicDeltas: [],
        overlapWarning: true,
      },
    ],
    overlaps: [],
    error: null,
    ...overrides,
  };
}

describe('PeerRadarMiniMod', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetModHostStoreForTests();
    resetPeerRadarMiniStoreForTests();
    ipcMocks.getWorkspacePeerRadar.mockReset();

    batchPublishModHostSlices({
      session: {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        activeThreadId: 'th-42',
        activeThreadTitle: 'KiteSpace Radar',
        effectiveMode: 'chat',
        elapsedMinutes: 5,
        elapsedLabel: '5m',
        startedAtMs: Date.now() - 300_000,
      },
      threads: [
        { id: 'th-42', title: 'KiteSpace Radar', status: 'running', isActive: true, contextPct: 30 },
      ],
      git: {
        workspaceId: 'ws-kite',
        workspaceName: 'kite',
        branch: 'main',
        ahead: 0,
        behind: 0,
        changedCount: 2,
        modifiedFiles: [],
        worktrees: [
          { path: '/repo/kite', branch: 'main', isMain: true, dirtyCount: 0 },
        ],
      },
    });
  });

  afterEach(() => {
    resetPeerRadarMiniStoreForTests();
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('renders active transactions, token budget, claims, publicDeltas, and truncation indicator', async () => {
    ipcMocks.getWorkspacePeerRadar.mockResolvedValue(
      makeRadarSnapshot({ estimatedTokens: 245, truncated: true })
    );

    render(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="right-dock"
        slot="right-dock"
        config={{ maxTokens: 250 }}
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('peer-radar-mini-tx-count')).toHaveTextContent('2 txs');
    });

    expect(ipcMocks.getWorkspacePeerRadar).toHaveBeenCalledWith({
      workspacePath: '/repo/kite',
      threadId: 'th-42',
      maxTokens: 250,
    });
    expect(screen.getByTestId('peer-radar-mini-dock')).toBeInTheDocument();
    expect(screen.getByTestId('peer-radar-mini-tokens')).toHaveTextContent('~245 / 250 tok');
    expect(screen.getByTestId('peer-radar-mini-tokens')).toHaveTextContent('Truncated');
    expect(screen.getByTestId('peer-radar-mini-peer-tx-alpha')).toHaveTextContent('@worker-alpha');
    expect(screen.getByTestId('peer-radar-mini-peer-tx-alpha')).toHaveTextContent('claim: write:src/a.tsx');
    expect(screen.getByTestId('peer-radar-mini-public-delta')).toHaveTextContent('+export Foo');
    expect(screen.getByTestId('peer-radar-mini-peer-tx-beta')).toHaveTextContent('+1 more');
  });

  it('renders advisory and conflict likely overlaps with symbolConflicts', async () => {
    ipcMocks.getWorkspacePeerRadar.mockResolvedValue(
      makeRadarSnapshot({
        overlaps: [
          {
            txId: 'tx-adv',
            agentId: 'worker-adv',
            severity: 'advisory',
            pathOverlaps: [
              { path: 'src/util.ts', peerTxId: 'tx-alpha', peerAgentId: 'worker-alpha', source: 'claim' },
            ],
            contractOverlaps: [],
            baseDrift: [],
            symbolConflicts: [],
          },
          {
            txId: 'tx-crit',
            agentId: 'worker-crit',
            severity: 'conflict_likely',
            pathOverlaps: [],
            contractOverlaps: [
              { target: 'api:radar', peerTxId: 'tx-beta', peerAgentId: 'worker-beta', reason: 'schema' },
            ],
            baseDrift: [],
            symbolConflicts: ['fn getRadar signature changed'],
          },
        ],
      })
    );

    render(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    const overlaps = await screen.findByTestId('peer-radar-mini-overlaps');
    expect(overlaps).toHaveTextContent('@worker-adv');
    expect(overlaps).toHaveTextContent('advisory');
    expect(overlaps).toHaveTextContent('src/util.ts ↔ @worker-alpha');
    expect(overlaps).toHaveTextContent('@worker-crit');
    expect(overlaps).toHaveTextContent('conflict likely');
    expect(overlaps).toHaveTextContent('contract:api:radar ↔ @worker-beta');
    expect(screen.getByTestId('peer-radar-mini-symbol-conflict')).toHaveTextContent(
      'fn getRadar signature changed'
    );
  });

  it('shows empty state when there are no active peers or overlaps', async () => {
    ipcMocks.getWorkspacePeerRadar.mockResolvedValue(
      makeRadarSnapshot({ peers: [], overlaps: [], estimatedTokens: 0, activeBackend: 'native_git' })
    );

    render(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('peer-radar-mini-empty')).toBeInTheDocument();
    expect(screen.getByTestId('peer-radar-mini-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('peer-radar-mini-tx-count')).toHaveTextContent('0 txs');
  });

  it('supports manual refresh and shows inline error banner without swallowing IPC errors', async () => {
    const user = userEvent.setup();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    ipcMocks.getWorkspacePeerRadar
      .mockResolvedValueOnce(makeRadarSnapshot({ peers: [], overlaps: [], estimatedTokens: 0 }))
      .mockRejectedValueOnce(new Error('IPC timeout'));

    render(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await screen.findByTestId('peer-radar-mini-empty');
    await user.click(screen.getByTestId('peer-radar-mini-refresh-btn'));

    expect(await screen.findByTestId('peer-radar-mini-error')).toHaveTextContent('IPC timeout');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('renders all 4 projections with appropriate status tone', async () => {
    ipcMocks.getWorkspacePeerRadar.mockResolvedValue(
      makeRadarSnapshot({
        overlaps: [
          {
            txId: 'tx-crit',
            agentId: 'worker-crit',
            severity: 'conflict_likely',
            pathOverlaps: [],
            contractOverlaps: [],
            baseDrift: [],
            symbolConflicts: ['type Foo mismatch'],
          },
        ],
      })
    );

    const { rerender } = render(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      const chip = screen.getByTestId('peer-radar-mini-statusbar');
      expect(chip).toHaveClass('hum-tone--danger');
      expect(chip).toHaveTextContent('TX 2 · 1!');
    });

    rerender(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('peer-radar-mini-content')).toBeInTheDocument();
    expect(screen.queryByTestId('peer-radar-mini-dock')).not.toBeInTheDocument();

    rerender(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('peer-radar-mini-sidebar')).toBeInTheDocument();

    rerender(
      <PeerRadarMiniMod
        manifest={makeManifest()}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('peer-radar-mini-dock')).toBeInTheDocument();
  });

  it('updates external store via refreshPeerRadarMiniTelemetry and usePeerRadarMiniSnapshot', async () => {
    ipcMocks.getWorkspacePeerRadar.mockResolvedValue(makeRadarSnapshot({ latestSeq: 99 }));

    function Probe() {
      const snap = usePeerRadarMiniSnapshot();
      return <div data-testid="probe">{snap.radar?.latestSeq ?? 'none'}</div>;
    }

    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('none');

    await act(async () => {
      await refreshPeerRadarMiniTelemetry({ workspacePath: '/repo/kite', threadId: 'th-42', maxTokens: 300 });
    });

    expect(ipcMocks.getWorkspacePeerRadar).toHaveBeenCalledWith({
      workspacePath: '/repo/kite',
      threadId: 'th-42',
      maxTokens: 300,
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('99');
  });
});
