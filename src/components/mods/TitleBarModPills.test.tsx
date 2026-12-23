import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../lib/i18n';
import { batchPublishModHostSlices, resetModHostStoreForTests } from '../../lib/mods/modHostContext';
import { registerInstalledMod, resetModRegistryForTests } from '../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../lib/mods/modRuntime';
import { registerBuiltInModRenderers } from './registerBuiltInModRenderers';
import { TitleBarModPills } from './TitleBarModPills';
import { resetKiteSpaceBridgeStoreForTests } from './widgets/KiteSpaceBridgeMiniMod';
import { resetKiteSpaceSlotsStoreForTests } from './widgets/KiteSpaceSlotsMiniMod';
import { resetPeerRadarMiniStoreForTests } from './widgets/PeerRadarMiniMod';

const workspaceBackendMocks = vi.hoisted(() => ({
  getWorkspaceBackendStatus: vi.fn(),
  getWorkspacePeerRadar: vi.fn(),
}));

const contextMonitorMocks = vi.hoisted(() => ({
  loadContextMonitor: vi.fn(),
  refreshContextMonitor: vi.fn(),
}));

vi.mock('../../lib/ipc/workspaceBackend', async () => {
  const actual = await vi.importActual<typeof import('../../lib/ipc/workspaceBackend')>(
    '../../lib/ipc/workspaceBackend'
  );
  return {
    ...actual,
    getWorkspaceBackendStatus: workspaceBackendMocks.getWorkspaceBackendStatus,
    getWorkspacePeerRadar: workspaceBackendMocks.getWorkspacePeerRadar,
  };
});

vi.mock('../../lib/contextMonitor', async () => {
  const actual = await vi.importActual<typeof import('../../lib/contextMonitor')>(
    '../../lib/contextMonitor'
  );
  return {
    ...actual,
    loadContextMonitor: contextMonitorMocks.loadContextMonitor,
    refreshContextMonitor: contextMonitorMocks.refreshContextMonitor,
  };
});

vi.mock('../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../lib/ipc')>('../../lib/ipc');
  return {
    ...actual,
    invokeCommand: vi.fn(async () => ({ allServers: [] })),
    isTauriEnvironment: () => false,
  };
});

vi.mock('../../lib/ipc/pluginRuntime', async () => {
  const actual = await vi.importActual<typeof import('../../lib/ipc/pluginRuntime')>(
    '../../lib/ipc/pluginRuntime'
  );
  return {
    ...actual,
    listInstalledPlugins: vi.fn(async () => []),
  };
});

function makeTitlebarModManifest(id: string, name: string) {
  return {
    schemaVersion: 2 as const,
    id,
    name,
    version: '1.0.0',
    description: `${name} titlebar mini mod.`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'telemetry' as const,
    runtimeKind: 'declarative' as const,
    tags: ['titlebar'],
    iconName: 'gauge' as const,
    allowedRegions: ['status-bar', 'right-dock'] as const,
    defaultRegion: 'status-bar' as const,
    allowedSlots: ['titlebar.pill', 'status-bar', 'right-dock'] as const,
    defaultSlots: ['titlebar.pill'] as const,
    dataSources: ['workspace'] as const,
    widgets: [
      {
        id: `${id}-pill`,
        kind: 'status-pill' as const,
        label: name,
        dataKey: 'workspace.name' as const,
        tone: 'accent' as const,
      },
    ],
  };
}

describe('TitleBarModPills (T6 — titlebar.pill Mini-Mods system)', () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests('en');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
    resetKiteSpaceSlotsStoreForTests();
    resetPeerRadarMiniStoreForTests();
    resetKiteSpaceBridgeStoreForTests();
    registerBuiltInModRenderers();
    workspaceBackendMocks.getWorkspaceBackendStatus.mockReset();
    workspaceBackendMocks.getWorkspaceBackendStatus.mockResolvedValue(null);
    workspaceBackendMocks.getWorkspacePeerRadar.mockReset();
    workspaceBackendMocks.getWorkspacePeerRadar.mockResolvedValue(null);
    contextMonitorMocks.loadContextMonitor.mockReset();
    contextMonitorMocks.loadContextMonitor.mockResolvedValue({ status: 'offline', message: '' });
    contextMonitorMocks.refreshContextMonitor.mockReset();
    contextMonitorMocks.refreshContextMonitor.mockResolvedValue({ status: 'offline', message: '' });
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();
    resetAppLocaleForTests();
    vi.restoreAllMocks();
  });

  it('renders nothing when zero mods are enabled in titlebar.pill (zero idle chrome)', () => {
    const { container } = render(<TitleBarModPills />);
    expect(container.firstChild).toBeNull();
  });

  it('caps visible pills to 3 on wide viewports and 2 on compact 960px viewports with +N overflow', async () => {
    const user = userEvent.setup();
    for (const [id, name] of [
      ['pill-alpha', 'Alpha'],
      ['pill-beta', 'Beta'],
      ['pill-gamma', 'Gamma'],
      ['pill-delta', 'Delta'],
    ]) {
      const res = registerInstalledMod(makeTitlebarModManifest(id, name));
      expect(res.ok).toBe(true);
      enableMod(id, 'titlebar.pill');
    }

    render(<TitleBarModPills />);

    // 1366px -> 3 visible + 1 overflow
    expect(screen.getByTestId('titlebar-mod-pill-pill-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-mod-pill-pill-beta')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-mod-pill-pill-gamma')).toBeInTheDocument();
    expect(screen.queryByTestId('titlebar-mod-pill-pill-delta')).toBeNull();
    expect(screen.getByTestId('titlebar-mod-pills-overflow')).toHaveTextContent('+1');

    // Clicking overflow opens menu listing Delta; clicking Delta opens its popover
    await user.click(screen.getByTestId('titlebar-mod-pills-overflow'));
    expect(screen.getByTestId('titlebar-mod-overflow-popover')).toBeInTheDocument();
    await user.click(screen.getByTestId('titlebar-mod-overflow-item-pill-delta'));
    expect(screen.getByTestId('titlebar-mod-popover-pill-delta')).toBeInTheDocument();

    // Compact 960px viewport -> cap tightens to 2 visible + 2 overflow
    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 960,
      });
      window.dispatchEvent(new Event('resize'));
    });

    expect(screen.getByTestId('titlebar-mod-pill-pill-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('titlebar-mod-pill-pill-beta')).toBeInTheDocument();
    expect(screen.queryByTestId('titlebar-mod-pill-pill-gamma')).toBeNull();
    expect(screen.getByTestId('titlebar-mod-pills-overflow')).toHaveTextContent('+2');
  });

  it('opens compact floating popover on pill click and closes on Escape or outside click', async () => {
    const user = userEvent.setup();
    const res = registerInstalledMod(makeTitlebarModManifest('pill-one', 'One'));
    expect(res.ok).toBe(true);
    enableMod('pill-one', 'titlebar.pill');

    render(
      <div>
        <div data-testid="outside-area">Outside</div>
        <TitleBarModPills />
      </div>
    );

    await user.click(screen.getByTestId('titlebar-mod-pill-pill-one'));
    expect(screen.getByTestId('titlebar-mod-popover-pill-one')).toBeInTheDocument();

    // Escape closes popover
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('titlebar-mod-popover-pill-one')).toBeNull();
    });

    // Reopen and click outside -> closes popover
    await user.click(screen.getByTestId('titlebar-mod-pill-pill-one'));
    expect(screen.getByTestId('titlebar-mod-popover-pill-one')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('outside-area'));
    await waitFor(() => {
      expect(screen.queryByTestId('titlebar-mod-popover-pill-one')).toBeNull();
    });
  });

  it('renders live readouts for approvals-triage and local-ports-watcher in titlebar.pill', () => {
    for (const [id, name] of [
      ['approvals-triage', 'Approvals Queue'],
      ['local-ports-watcher', 'Local Ports'],
    ]) {
      registerInstalledMod(makeTitlebarModManifest(id, name));
      enableMod(id, 'titlebar.pill');
    }

    act(() => {
      batchPublishModHostSlices({
        asks: [
          { id: 'a1', kind: 'approval', title: 'Approve deploy', threadId: 't1', createdAtMs: Date.now() },
        ],
        ports: [
          { port: 5173, host: 'localhost', url: 'http://localhost:5173', label: 'Vite' },
          { port: 3000, host: 'localhost', url: 'http://localhost:3000', label: 'API' },
        ],
      });
    });

    render(<TitleBarModPills />);
    expect(screen.getByTestId('titlebar-mod-pill-approvals-triage')).toHaveTextContent('Asks1');
    expect(screen.getByTestId('titlebar-mod-pill-local-ports-watcher')).toHaveTextContent(':5173+1');
  });

  it('renders quick-notes pill in titlebar.pill slot with localized label and count', () => {
    registerInstalledMod(makeTitlebarModManifest('quick-notes', 'Quick Notes & Ideas'));
    enableMod('quick-notes', 'titlebar.pill');

    render(<TitleBarModPills />);
    const pill = screen.getByTestId('titlebar-mod-pill-quick-notes');
    expect(pill).toHaveTextContent('Ideas0');
  });

  it('renders live built-in KiteSpace mini-mod pills (kitespace-slots, peer-radar-mini, kitespace-bridge) with hydrated telemetry', async () => {
    workspaceBackendMocks.getWorkspaceBackendStatus.mockResolvedValue({
      ok: true,
      configuredBackend: 'kite_space',
      activeBackend: 'kite_space',
      initialized: true,
      probe: {
        repoRoot: '/repo',
        gitCommonDir: '/repo/.git',
        stateDir: '/repo/.git/kite-space',
        os: 'windows',
        filesystem: 'ntfs',
        gitVersion: '2.47.0',
        recommendedStrategy: 'warm-pool',
        availableStrategies: ['warm-pool'],
        packageManagers: ['npm'],
        warmSlots: 3,
        activeTransactions: 2,
      },
      poolStatus: { warm: 3, leased: 2, dirty: 1, broken: 0, slots: [] },
    });
    workspaceBackendMocks.getWorkspacePeerRadar.mockResolvedValue({
      ok: true,
      configuredBackend: 'kite_space',
      activeBackend: 'kite_space',
      repoRoot: '/repo',
      initialized: true,
      latestSeq: 5,
      estimatedTokens: 160,
      truncated: false,
      compactText: '',
      peers: [
        {
          txId: 'tx-1',
          agentId: 'worker-1',
          intent: 'Build mod',
          state: 'active',
          claims: ['write:src/a.tsx'],
          touchedCount: 1,
          topPaths: ['src/a.tsx'],
          publicDeltas: [],
          overlapWarning: false,
        },
      ],
      overlaps: [
        {
          txId: 'tx-1',
          agentId: 'worker-1',
          severity: 'advisory',
          pathOverlaps: [],
          contractOverlaps: [],
          baseDrift: [],
          symbolConflicts: [],
        },
      ],
    });
    contextMonitorMocks.loadContextMonitor.mockResolvedValue({
      status: 'online',
      view: {
        engineVersion: '1.0.0',
        activeSessionId: 's1',
        session: {
          requests: 4,
          rawTokens: 100_000,
          compressedTokens: 66_000,
          tokensSaved: 34_000,
          savingsPercent: 34,
          cacheHits: 3,
          cacheHitRate: 78,
        },
        lifetime: {
          requests: 4,
          rawTokens: 100_000,
          compressedTokens: 66_000,
          tokensSaved: 34_000,
          savingsPercent: 34,
          cacheHits: 3,
          cacheHitRate: 78,
        },
      },
    });

    enableMod('kitespace-slots', 'titlebar.pill');
    enableMod('peer-radar-mini', 'titlebar.pill');
    enableMod('kitespace-bridge', 'titlebar.pill');

    render(<TitleBarModPills />);

    await waitFor(() => {
      const slotsPill = screen.getByTestId('titlebar-mod-pill-kitespace-slots');
      expect(slotsPill).toHaveTextContent('Space');
      expect(slotsPill).toHaveTextContent('3w/2l');
      expect(slotsPill).toHaveTextContent('1d');
      expect(slotsPill).toHaveAttribute('data-tone', 'warn');

      const peerPill = screen.getByTestId('titlebar-mod-pill-peer-radar-mini');
      expect(peerPill).toHaveTextContent('Peers');
      expect(peerPill).toHaveTextContent('1tx');
      expect(peerPill).toHaveTextContent('1!');
      expect(peerPill).toHaveAttribute('data-tone', 'warn');

      const bridgePill = screen.getByTestId('titlebar-mod-pill-kitespace-bridge');
      expect(bridgePill).toHaveTextContent('Pulse');
      expect(bridgePill).toHaveTextContent('3w/2l');
      expect(bridgePill).toHaveTextContent('-34%');
    });
  });

  it('anchors popovers upward with viewport clamping and applies compact status-bar surface', async () => {
    const user = userEvent.setup();
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 840,
    });

    try {
      registerInstalledMod(makeTitlebarModManifest('pill-up', 'Upward Mod'));
      enableMod('pill-up', 'titlebar.pill');

      render(<TitleBarModPills placement="top" surface="status-bar" />);
      const pill = screen.getByTestId('titlebar-mod-pill-pill-up');
      expect(pill).toHaveAttribute('data-surface', 'status-bar');
      expect(pill.style.height).toBe('20px');

      vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue({
        x: 320,
        y: 814,
        top: 814,
        bottom: 840,
        left: 320,
        right: 400,
        width: 80,
        height: 26,
        toJSON: () => ({}),
      } as DOMRect);

      await user.click(pill);
      const popover = screen.getByTestId('titlebar-mod-popover-pill-up');
      expect(popover).toHaveAttribute('data-placement', 'top');
      expect(popover.style.bottom).toBe('32px');
      expect(popover.style.top).toBe('');
      expect(popover.style.maxHeight).toBe('calc(100vh - 72px)');
      expect(popover.style.left).toBe('320px');
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: originalHeight,
      });
    }
  });
});
