import { act, render, screen, waitFor } from '@testing-library/react';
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
import KiteSpaceBridgeMiniMod, {
  refreshKiteSpaceBridgeTelemetry,
  resetKiteSpaceBridgeStoreForTests,
  useKiteSpaceBridgeSnapshot,
} from './KiteSpaceBridgeMiniMod';

const ipcMocks = vi.hoisted(() => ({
  getWorkspaceBackendStatus: vi.fn(),
  loadContextMonitor: vi.fn(),
  refreshContextMonitor: vi.fn(),
  getCtxEconomyConfig: vi.fn(),
}));

vi.mock('../../../lib/ipc/workspaceBackend', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/workspaceBackend')>(
    '../../../lib/ipc/workspaceBackend'
  );
  return {
    ...actual,
    getWorkspaceBackendStatus: ipcMocks.getWorkspaceBackendStatus,
  };
});

vi.mock('../../../lib/contextMonitor', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/contextMonitor')>(
    '../../../lib/contextMonitor'
  );
  return {
    ...actual,
    loadContextMonitor: ipcMocks.loadContextMonitor,
    refreshContextMonitor: ipcMocks.refreshContextMonitor,
  };
});

vi.mock('../../../lib/ipc/browser', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/browser')>(
    '../../../lib/ipc/browser'
  );
  return {
    ...actual,
    getCtxEconomyConfig: ipcMocks.getCtxEconomyConfig,
  };
});

function makeManifestFixture(): KiteModManifest {
  const res = validateModManifest({
    schemaVersion: 2,
    id: 'kitespace-bridge',
    name: 'Space × Context Pulse',
    version: '1.0.0',
    description: 'Combined KiteSpace slot pool and kite-ctx telemetry.',
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry',
    runtimeKind: 'declarative',
    tags: ['kitespace', 'context'],
    iconName: 'layers',
    allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
    defaultRegion: 'right-dock',
    allowedSlots: ['titlebar.pill', 'right-dock', 'sidebar.mod-dock', 'status-bar'],
    defaultSlots: ['titlebar.pill'],
    dataSources: ['workspace'],
    dataSlices: ['git', 'context'],
    widgets: [
      { id: 'bridge-pill', kind: 'status-pill', label: 'Bridge', dataKey: 'context.occupancyPct', tone: 'ok' },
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
  threadsActiveTitle: 'Bridge Session',
  quotasSummaryPct: 60,
  quotasStatusTone: 'ok',
  quotasActiveLabel: 'Claude 60%',
  tasksPendingCount: 0,
  tasksInProgressCount: 1,
  tasksCompletedCount: 2,
  sessionElapsedLabel: '10m',
  skillsTotalCount: 3,
};

function makeBackendStatus(
  overrides: Partial<WorkspaceBackendStatus> = {}
): WorkspaceBackendStatus {
  return {
    ok: true,
    configuredBackend: 'kite_space',
    activeBackend: 'kite_space',
    workspacePath: 'C:/repo/kite',
    initialized: true,
    probe: {
      repoRoot: 'C:/repo/kite',
      gitCommonDir: 'C:/repo/kite/.git',
      stateDir: 'C:/repo/kite/.git/kite-space',
      os: 'windows',
      filesystem: 'ntfs',
      gitVersion: '2.45.0',
      recommendedStrategy: 'warm-pool',
      availableStrategies: ['warm-pool', 'plain-worktree'],
      packageManagers: ['npm', 'cargo'],
      warmSlots: 3,
      activeTransactions: 2,
    },
    poolStatus: {
      warm: 3,
      leased: 2,
      dirty: 1,
      broken: 0,
      slots: [],
    },
    ...overrides,
  };
}

function makeOnlineContextMonitor(cacheHitRate = 78, savingsPercent = 34) {
  const totals = {
    requests: 20,
    rawTokens: 200_000,
    compressedTokens: 132_000,
    tokensSaved: 68_000,
    savingsPercent,
    cacheHits: 15,
    cacheHitRate,
    estimatedUsdSaved: 0.42,
    weightedUsdSaved: 0.42,
    grossTokensSaved: 68_000,
    ccrRetrievedTokens: 1200,
    ccrRetrieveCalls: 2,
    effectiveTokens: 132_000,
    mechanismOverheadTokens: 500,
    mechanismOverheadFrac: 0.003,
    fallbackPricedSessions: 0,
    overheadByKind: {},
  };
  return {
    status: 'online' as const,
    view: {
      engineVersion: '1.4.2',
      activeSessionId: 'sess-1',
      session: totals,
      lifetime: totals,
      agents: [],
      models: [],
      categories: [],
      features: [],
      discovery: {
        scannedCommands: 0,
        alreadyOptimized: 0,
        missedCommands: 0,
        estimatedMissedTokens: 0,
        topCandidates: [],
      },
      audit: {
        totalFiles: 0,
        totalTokens: 0,
        wastedTokens: 0,
        duplicateBlocks: 0,
        staleBlocks: 0,
        oversizedFiles: 0,
        findings: [],
      },
      sparkline: [],
      avgOverheadMs: 2.1,
      ccrEntries: 4,
      ccrRetrieveCalls: 2,
      ccrRetrieveTokens: 1200,
      sharedEntries: 7,
      readRecords: 18,
      kvSessions: 1,
      kvPrefixHits: 12,
      toolCacheEntries: 19,
      quotaPreservation: {
        savedTokens30d: 68_000,
        proEquivalentPct: 12,
        tier5xPct: 3,
        tier20xPct: 1,
      },
      cacheLedger: {
        requests: 20,
        inputTokens: 200_000,
        cachedTokens: 156_000,
        cacheHitPct: cacheHitRate,
        newContentTokens: 44_000,
        compRepayTokens: 0,
        ttlRepayTokens: 0,
        residual: 0,
        foldCount: 0,
        foldsPaidBack: 0,
        foldPaybackRatio: 0,
        topAttributionCause: null,
      },
    },
  };
}

describe('KiteSpaceBridgeMiniMod', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetModHostStoreForTests();
    resetKiteSpaceBridgeStoreForTests();

    ipcMocks.getWorkspaceBackendStatus.mockResolvedValue(makeBackendStatus());
    ipcMocks.loadContextMonitor.mockResolvedValue(makeOnlineContextMonitor());
    ipcMocks.refreshContextMonitor.mockResolvedValue(makeOnlineContextMonitor(82, 41));
    ipcMocks.getCtxEconomyConfig.mockResolvedValue({
      config: { enabled: true },
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
    resetKiteSpaceBridgeStoreForTests();
    vi.restoreAllMocks();
  });

  it('renders combined KiteSpace slots and kite-ctx online telemetry across KPIs and details', async () => {
    const manifest = makeManifestFixture();

    act(() => {
      batchPublishModHostSlices({
        git: {
          workspaceId: 'ws-1',
          workspaceName: 'kite',
          branch: 'main',
          ahead: 0,
          behind: 0,
          changedCount: 0,
          modifiedFiles: [],
          worktrees: [
            { path: 'C:/repo/kite', branch: 'main', isMain: true },
            { path: 'C:/repo/kite-wt', branch: 'feat', isMain: false },
          ],
        },
      });
    });

    render(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-bridge-backend')).toHaveTextContent(
        'KiteSpace · Warm Pool'
      );
      expect(screen.getByTestId('kitespace-bridge-daemon')).toHaveTextContent(
        'Online · v1.4.2'
      );
      expect(screen.getByTestId('kitespace-bridge-slots')).toHaveTextContent(
        '3 warm / 2 leased / 1 dirty'
      );
      expect(screen.getByTestId('kitespace-bridge-slots-kpi')).toHaveTextContent('3w / 2l');
      expect(screen.getByTestId('kitespace-bridge-savings')).toHaveTextContent('-34%');
      expect(screen.getByTestId('kitespace-bridge-cache')).toHaveTextContent('78%');
      expect(screen.getByTestId('kitespace-bridge-cache-details')).toHaveTextContent(
        '19 cache · 7 shared'
      );
    });

    expect(ipcMocks.getWorkspaceBackendStatus).toHaveBeenCalledWith('C:/repo/kite');
    expect(ipcMocks.loadContextMonitor).toHaveBeenCalledTimes(1);
    expect(ipcMocks.getCtxEconomyConfig).toHaveBeenCalledTimes(1);
  });

  it('degrades gracefully when kite-ctx is offline while still rendering KiteSpace slots', async () => {
    const manifest = makeManifestFixture();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    ipcMocks.loadContextMonitor.mockRejectedValue(new Error('daemon unreachable'));
    ipcMocks.getCtxEconomyConfig.mockResolvedValue(null);

    render(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-bridge-daemon')).toHaveTextContent('Offline');
      expect(screen.getByTestId('kitespace-bridge-backend')).toHaveTextContent(
        'KiteSpace · Warm Pool'
      );
      expect(screen.getByTestId('kitespace-bridge-slots-kpi')).toHaveTextContent('3w / 2l');
      expect(screen.getByTestId('kitespace-bridge-cache')).toHaveTextContent('0%');
    });

    expect(warnSpy).toHaveBeenCalled();
  });

  it('manual refresh calls refreshContextMonitor and getWorkspaceBackendStatus and updates store', async () => {
    const user = userEvent.setup();
    const manifest = makeManifestFixture();

    function StoreProbe() {
      const snap = useKiteSpaceBridgeSnapshot();
      return (
        <span data-testid="store-probe">
          {snap.ctxOnline ? `${snap.contextView?.engineVersion}:${snap.backendStatus?.poolStatus?.warm}` : 'off'}
        </span>
      );
    }

    render(
      <>
        <StoreProbe />
        <KiteSpaceBridgeMiniMod
          manifest={manifest}
          region="right-dock"
          slot="titlebar.pill"
          data={BASE_DATA}
          onAction={vi.fn()}
        />
      </>
    );

    await waitFor(() => {
      expect(screen.getByTestId('kitespace-bridge-savings')).toHaveTextContent('-34%');
      expect(screen.getByTestId('store-probe')).toHaveTextContent('1.4.2:3');
    });

    ipcMocks.getWorkspaceBackendStatus.mockResolvedValue(
      makeBackendStatus({
        poolStatus: { warm: 5, leased: 1, dirty: 0, broken: 0, slots: [] },
      })
    );

    await user.click(screen.getByTestId('kitespace-bridge-refresh-btn'));

    await waitFor(() => {
      expect(ipcMocks.refreshContextMonitor).toHaveBeenCalledTimes(1);
      expect(ipcMocks.getWorkspaceBackendStatus).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('kitespace-bridge-savings')).toHaveTextContent('-41%');
      expect(screen.getByTestId('kitespace-bridge-cache')).toHaveTextContent('82%');
      expect(screen.getByTestId('kitespace-bridge-slots-kpi')).toHaveTextContent('5w / 1l');
      expect(screen.getByTestId('store-probe')).toHaveTextContent('1.4.2:5');
    });
  });

  it('renders all 4 region projections cleanly (status-bar, titlebar.pill, sidebar, right-dock)', async () => {
    const manifest = makeManifestFixture();
    const onOpenInDock = vi.fn();

    await act(async () => {
      await refreshKiteSpaceBridgeTelemetry({ forceRefresh: false, workspacePath: null });
    });

    const { rerender } = render(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="status-bar"
        slot="status-bar"
        data={BASE_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );
    expect(screen.getByTestId('kitespace-bridge-statusbar')).toHaveTextContent('KS 3w/2l');

    rerender(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="right-dock"
        slot="titlebar.pill"
        data={BASE_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );
    expect(screen.getByTestId('kitespace-bridge-content')).toBeInTheDocument();
    expect(screen.queryByTestId('kitespace-bridge-dock')).not.toBeInTheDocument();

    rerender(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );
    expect(screen.getByTestId('kitespace-bridge-sidebar')).toBeInTheDocument();

    rerender(
      <KiteSpaceBridgeMiniMod
        manifest={manifest}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
        onOpenInDock={onOpenInDock}
      />
    );
    expect(screen.getByTestId('kitespace-bridge-dock')).toBeInTheDocument();
  });
});
