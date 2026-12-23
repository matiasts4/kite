import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import type { WorkspaceBackendStatus } from '../../../lib/ipc/workspaceBackend';
import {
  batchPublishModHostSlices,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { validateModManifest } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import KiteSpaceSlotsMiniMod, {
  refreshKiteSpaceSlotsTelemetry,
  resetKiteSpaceSlotsStoreForTests,
  useKiteSpaceSlotsSnapshot,
} from './KiteSpaceSlotsMiniMod';

const workspaceBackendMocks = vi.hoisted(() => ({
  getWorkspaceBackendStatus: vi.fn(),
  setWorkspaceBackend: vi.fn(),
  pruneWorkspaceSlots: vi.fn(),
}));

vi.mock('../../../lib/ipc/workspaceBackend', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/workspaceBackend')>(
    '../../../lib/ipc/workspaceBackend'
  );
  return {
    ...actual,
    getWorkspaceBackendStatus: workspaceBackendMocks.getWorkspaceBackendStatus,
    setWorkspaceBackend: workspaceBackendMocks.setWorkspaceBackend,
    pruneWorkspaceSlots: workspaceBackendMocks.pruneWorkspaceSlots,
  };
});

function makeManifest(): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: 'kitespace-slots',
    name: 'KiteSpace Slots',
    version: '1.0.0',
    description: 'Monitor and manage KiteSpace workspace slots.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['kitespace', 'slots'],
    iconName: 'layers',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['titlebar.pill', 'right-dock', 'sidebar.mod-dock', 'status-bar'],
    defaultSlots: ['titlebar.pill'],
    dataSources: ['workspace'],
    dataSlices: ['git'],
    widgets: [
      { id: 'ks-pill', kind: 'status-pill', label: 'Slots', dataKey: 'workspace.name', tone: 'accent' },
    ],
  });
  if (!res.ok) throw new Error(`Invalid fixture: ${res.errors.join(', ')}`);
  return res.manifest;
}

const BASE_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 0,
  agentsTotalCount: 1,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Slots Session',
  quotasSummaryPct: 60,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 60%',
  tasksPendingCount: 0,
  tasksInProgressCount: 1,
  tasksCompletedCount: 2,
  sessionElapsedLabel: '10m',
  skillsTotalCount: 3,
};

function makeStatus(overrides: Partial<WorkspaceBackendStatus> = {}): WorkspaceBackendStatus {
  return {
    ok: true,
    configuredBackend: 'kite_space',
    activeBackend: 'kite_space',
    envOverride: null,
    workspacePath: '/repo',
    initialized: true,
    probe: {
      repoRoot: '/repo',
      gitCommonDir: '/repo/.git',
      stateDir: '/repo/.git/kite-space',
      os: 'windows',
      filesystem: 'ntfs',
      gitVersion: '2.47.0',
      recommendedStrategy: 'warm-pool',
      availableStrategies: ['warm-pool', 'plain-worktree'],
      packageManagers: ['npm'],
      sharedCargoTargetDir: null,
      warmSlots: 3,
      activeTransactions: 1,
    },
    poolStatus: {
      warm: 3,
      leased: 2,
      dirty: 1,
      broken: 0,
      slots: [],
    },
    probeError: null,
    ...overrides,
  };
}

describe('KiteSpaceSlotsMiniMod', () => {
  const manifest = makeManifest();

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetModHostStoreForTests();
    resetKiteSpaceSlotsStoreForTests();
    vi.clearAllMocks();
    workspaceBackendMocks.getWorkspaceBackendStatus.mockResolvedValue(makeStatus());
    workspaceBackendMocks.setWorkspaceBackend.mockResolvedValue(
      makeStatus({
        configuredBackend: 'native_git',
        activeBackend: 'native_git',
      })
    );
    workspaceBackendMocks.pruneWorkspaceSlots.mockResolvedValue({
      ok: true,
      prune: {
        staleTransactionsMarked: 1,
        slotsRemoved: 2,
        slotsRecycled: 1,
      },
      status: makeStatus({
        poolStatus: {
          warm: 4,
          leased: 0,
          dirty: 0,
          broken: 0,
          slots: [],
        },
      }),
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
    resetKiteSpaceSlotsStoreForTests();
    vi.restoreAllMocks();
  });

  it('renders KiteSpace backend, Warm Pool strategy, slot KPIs, and updates store snapshot', async () => {
    const { result } = renderHook(() => useKiteSpaceSlotsSnapshot());

    render(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-slots-backend-badge')).toHaveTextContent('KiteSpace');
      expect(screen.getByTestId('kitespace-slots-strategy')).toHaveTextContent('Warm Pool');
      expect(screen.getByTestId('kitespace-slots-warm')).toHaveTextContent('3');
      expect(screen.getByTestId('kitespace-slots-leased')).toHaveTextContent('2');
      expect(screen.getByTestId('kitespace-slots-dirty')).toHaveTextContent('1');
    });

    expect(result.current.status?.activeBackend).toBe('kite_space');
    expect(result.current.error).toBeNull();
    expect(result.current.updatedAtMs).toBeGreaterThan(0);
  });

  it('renders Native Git backend, CoW Reflink strategy, and envOverride badge', async () => {
    workspaceBackendMocks.getWorkspaceBackendStatus.mockResolvedValue(
      makeStatus({
        configuredBackend: 'kite_space',
        activeBackend: 'native_git',
        envOverride: 'native_git',
        probe: {
          ...makeStatus().probe!,
          recommendedStrategy: 'cow-reflink',
          warmSlots: 5,
        },
        poolStatus: null,
      })
    );

    render(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-slots-backend-badge')).toHaveTextContent('Native Git');
      expect(screen.getByTestId('kitespace-slots-strategy')).toHaveTextContent('CoW Reflink');
      expect(screen.getByTestId('kitespace-slots-warm')).toHaveTextContent('5');
      expect(screen.getByTestId('kitespace-slots-leased')).toHaveTextContent('0');
      expect(screen.getByTestId('kitespace-slots-dirty')).toHaveTextContent('0');
    });

    expect(screen.getByTestId('kitespace-slots-env-override')).toHaveTextContent('Override: Native Git');
  });

  it('derives workspacePath from git main worktree and supports backend toggle, prune, and manual refresh', async () => {
    const user = userEvent.setup();

    act(() => {
      batchPublishModHostSlices({
        git: {
          workspaceId: 'ws-kite',
          workspaceName: 'kite',
          branch: 'main',
          ahead: 0,
          behind: 0,
          changedCount: 0,
          modifiedFiles: [],
          worktrees: [
            { path: '/repo-secondary', branch: 'feat', isMain: false },
            { path: '/repo-main', branch: 'main', isMain: true },
          ],
        },
      });
    });

    render(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(workspaceBackendMocks.getWorkspaceBackendStatus).toHaveBeenCalledWith('/repo-main');
      expect(screen.getByTestId('kitespace-slots-backend-badge')).toHaveTextContent('KiteSpace');
    });

    // Toggle backend KiteSpace -> Native Git
    await user.click(screen.getByTestId('kitespace-slots-toggle-backend-btn'));
    expect(workspaceBackendMocks.setWorkspaceBackend).toHaveBeenCalledWith('native_git', '/repo-main');
    expect(await screen.findByTestId('kitespace-slots-notice')).toHaveTextContent(
      'Switched backend to Native Git'
    );
    expect(screen.getByTestId('kitespace-slots-backend-badge')).toHaveTextContent('Native Git');

    // Prune slots
    await user.click(screen.getByTestId('kitespace-slots-prune-btn'));
    expect(workspaceBackendMocks.pruneWorkspaceSlots).toHaveBeenCalledWith('/repo-main');
    expect(await screen.findByTestId('kitespace-slots-notice')).toHaveTextContent(
      'Pruned: 2 removed, 1 recycled, 1 stale'
    );
    expect(screen.getByTestId('kitespace-slots-warm')).toHaveTextContent('4');
    expect(screen.getByTestId('kitespace-slots-dirty')).toHaveTextContent('0');

    // Manual refresh
    workspaceBackendMocks.getWorkspaceBackendStatus.mockClear();
    await user.click(screen.getByTestId('kitespace-slots-refresh-btn'));
    await waitFor(() => {
      expect(workspaceBackendMocks.getWorkspaceBackendStatus).toHaveBeenCalledTimes(1);
    });
  });

  it('surfaces IPC errors visibly via inline alert banner and console.warn', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    workspaceBackendMocks.getWorkspaceBackendStatus.mockRejectedValueOnce(
      new Error('backend unreachable')
    );

    const status = await refreshKiteSpaceSlotsTelemetry('/repo');
    expect(status).toBeNull();
    expect(warnSpy).toHaveBeenCalled();

    workspaceBackendMocks.getWorkspaceBackendStatus.mockRejectedValueOnce(
      new Error('status ipc failed')
    );

    render(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    expect(await screen.findByTestId('kitespace-slots-error')).toHaveTextContent('status ipc failed');
  });

  it('renders all 4 region projections cleanly', async () => {
    const { rerender } = render(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-slots-statusbar')).toHaveTextContent('KiteSpace · 3w/2l/1d');
    });

    rerender(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('kitespace-slots-content')).toBeInTheDocument();
    expect(screen.queryByTestId('kitespace-slots-dock')).not.toBeInTheDocument();

    rerender(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('kitespace-slots-sidebar')).toBeInTheDocument();

    rerender(
      <KiteSpaceSlotsMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );
    expect(screen.getByTestId('kitespace-slots-dock')).toBeInTheDocument();
  });
});
