// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProviderQuotaStatus, QuotaPreferences } from '../../lib/quota/types';
import {
  DEFAULT_STATUS_BAR_PREFS,
  STATUS_BAR_PREFS_STORAGE_KEY,
  readStatusBarPrefs,
} from './statusBarPrefs';

const quotaMockState = vi.hoisted(() => ({
  quotas: {} as Record<string, ProviderQuotaStatus>,
  prefs: {
    enabled: true,
    pinnedProvider: null,
    autoDetectActive: true,
    providerOrder: ['claude', 'codex', 'gemini'],
    enabledProviders: ['claude', 'codex'],
    displayMode: 'percent_remaining' as const,
    setupVersion: 2,
  } as QuotaPreferences,
  popoverProps: null as Record<string, unknown> | null,
}));

const remoteNodesMockState = vi.hoisted(() => ({
  nodes: [] as Array<{ id: string; name: string; status: string }>,
  connectedNodes: [] as Array<{ id: string; name: string; status: string }>,
}));

const childBadgesMock = vi.hoisted(() => ({
  systemResourceProps: null as Record<string, unknown> | null,
  agentUpdatesProps: null as Record<string, unknown> | null,
  titleBarModPillsProps: null as Record<string, unknown> | null,
  hostSegmentProps: null as Record<string, unknown> | null,
}));

let resizeCallback: ResizeObserverCallback | null = null;

class MockResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    resizeCallback = cb;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock('../../lib/quota/quotaManager', () => ({
  QUOTA_PREFS_CHANGED_EVENT: 'kite:quota-preferences-changed',
  readQuotaPreferences: () => quotaMockState.prefs,
  detectProviderFromSession: () => null,
  resolveDisplayProvider: (prefs: QuotaPreferences) => prefs.enabledProviders[0] ?? null,
  subscriptionQuotaManager: {
    subscribe: (cb: (data: Record<string, ProviderQuotaStatus>) => void) => {
      cb(quotaMockState.quotas);
      return () => {};
    },
    fetchAll: vi.fn(async () => quotaMockState.quotas),
  },
}));

vi.mock('../quota/SubscriptionQuotaPopover', () => ({
  SubscriptionQuotaPopover: (props: Record<string, unknown>) => {
    quotaMockState.popoverProps = props;
    return (
      <div
        data-testid="mock-quota-popover"
        data-placement={String(props.placement ?? '')}
        data-align={String(props.align ?? '')}
        data-selected-provider={String(props.selectedProvider ?? '')}
      />
    );
  },
}));

vi.mock('../views/agents/engineMetadata', () => ({
  BrandLogo: ({ engine }: { engine: string }) => (
    <span data-testid={`brand-logo-${engine}`}>{engine}</span>
  ),
}));

vi.mock('./StatusBarHostSegment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./StatusBarHostSegment')>();
  return {
    ...actual,
    StatusBarHostSegment: (props: Record<string, unknown>) => {
      childBadgesMock.hostSegmentProps = props;
      return (
        <actual.StatusBarHostSegment
          {...(props as Parameters<typeof actual.StatusBarHostSegment>[0])}
        />
      );
    },
  };
});

vi.mock('../../hooks/useRemoteNodes', () => ({
  useRemoteNodes: () => ({
    nodes: remoteNodesMockState.nodes,
    connectedNodes: remoteNodesMockState.connectedNodes,
    loading: false,
    error: null,
  }),
}));

vi.mock('../mods/TitleBarModPills', () => ({
  TitleBarModPills: (props: Record<string, unknown>) => {
    childBadgesMock.titleBarModPillsProps = props;
    return (
      <div
        data-testid="mock-titlebar-mod-pills"
        data-placement={String(props.placement ?? '')}
        data-surface={String(props.surface ?? '')}
      />
    );
  },
}));

vi.mock('../telemetry/SystemResourceBadge', () => ({
  SystemResourceBadge: (props: Record<string, unknown>) => {
    childBadgesMock.systemResourceProps = props;
    return (
      <div
        data-testid="mock-system-resource-badge"
        data-placement={String(props.placement ?? '')}
        data-surface={String(props.surface ?? '')}
      />
    );
  },
}));

vi.mock('../updates/AgentUpdatesBadge', () => ({
  AgentUpdatesBadge: (props: Record<string, unknown>) => {
    childBadgesMock.agentUpdatesProps = props;
    return (
      <div
        data-testid="mock-agent-updates-badge"
        data-placement={String(props.placement ?? '')}
        data-surface={String(props.surface ?? '')}
      />
    );
  },
}));

vi.mock('../../lib/mods/useRegionMods', () => ({
  useRegionMods: () => ({ enabledMods: [] }),
  useRegionModsForSlot: () => ({ enabledMods: [], getConfig: () => ({}) }),
}));

vi.mock('../../lib/mods/useModHostSlice', () => ({
  useModHostSnapshot: () => ({
    asks: [],
    agents: [],
    ports: [],
    quotas: { updatedAtMs: 0 },
    session: { startedAtMs: 0 },
  }),
  useLegacyModRuntimeData: () => ({
    workspaceName: 'kite',
    workspaceChangedCount: 0,
    agentsRunningCount: 0,
    agentsNeedsYouCount: 0,
    sessionElapsedLabel: '0m',
  }),
}));

import { StatusBar } from './StatusBar';

function makeQuota(
  providerId: string,
  remainingPct: number,
  timeUntilResetMs: number | null = 2 * 3600 * 1000 + 48 * 60 * 1000
): ProviderQuotaStatus {
  return {
    providerId,
    displayName: providerId,
    isAvailable: true,
    isAuth: true,
    primaryUsagePercent: 100 - remainingPct,
    primaryRemainingPercent: remainingPct,
    primaryResetAt: null,
    timeUntilResetMs,
    windows: [
      {
        name: '5h',
        usagePercent: 100 - remainingPct,
        remainingFraction: remainingPct / 100,
        resetsAt: null,
        timeUntilResetMs,
        isExhausted: remainingPct <= 0,
      },
    ],
    lastUpdatedMs: Date.now(),
  };
}

describe('StatusBar suite', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.statusbarVisible;
    resizeCallback = null;
    (globalThis as unknown as { ResizeObserver: typeof ResizeObserver }).ResizeObserver =
      MockResizeObserver as unknown as typeof ResizeObserver;

    quotaMockState.prefs = {
      enabled: true,
      pinnedProvider: null,
      autoDetectActive: true,
      providerOrder: ['claude', 'codex', 'gemini'],
      enabledProviders: ['claude', 'codex'],
      displayMode: 'percent_remaining',
      setupVersion: 2,
    };
    quotaMockState.quotas = {
      claude: makeQuota('claude', 64, 2 * 3600 * 1000 + 48 * 60 * 1000),
      codex: makeQuota('codex', 14, 45 * 60 * 1000),
      gemini: makeQuota('gemini', 3, 15 * 60 * 1000),
    };
    quotaMockState.popoverProps = null;
    remoteNodesMockState.nodes = [];
    remoteNodesMockState.connectedNodes = [];
    childBadgesMock.systemResourceProps = null;
    childBadgesMock.agentUpdatesProps = null;
    childBadgesMock.titleBarModPillsProps = null;
    childBadgesMock.hostSegmentProps = null;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renders all 4 zones with upward status-bar surface props and hides default layout chip', () => {
    render(<StatusBar activeLayoutId="default" activeLayoutName="Default" />);

    const footer = screen.getByTestId('workspace-status-bar');
    expect(footer.tagName).toBe('FOOTER');
    expect(footer.classList.contains('kite-statusbar')).toBe(true);

    expect(screen.getByTestId('statusbar-quota-strip')).toBeTruthy();
    expect(screen.getByTestId('statusbar-mods-strip')).toBeTruthy();
    expect(screen.getByTestId('statusbar-host-segment')).toBeTruthy();
    expect(screen.getByTestId('mock-system-resource-badge')).toBeTruthy();
    expect(screen.getByTestId('mock-agent-updates-badge')).toBeTruthy();
    expect(screen.queryByTestId('workspace-status-bar-layout-pill')).toBeNull();

    expect(childBadgesMock.titleBarModPillsProps).toMatchObject({
      placement: 'top',
      surface: 'status-bar',
    });
    expect(childBadgesMock.systemResourceProps).toMatchObject({
      placement: 'top',
      surface: 'status-bar',
    });
    expect(childBadgesMock.agentUpdatesProps).toMatchObject({
      placement: 'top',
      surface: 'status-bar',
    });
  });

  it('renders non-default active layout chip and invokes layout settings callback', () => {
    const onOpenLayoutSettings = vi.fn();
    render(
      <StatusBar
        activeLayoutId="focus-split"
        activeLayoutName="Focus Split"
        onOpenLayoutSettings={onOpenLayoutSettings}
      />
    );

    const layoutBtn = screen.getByTestId('workspace-status-bar-layout-pill');
    expect(layoutBtn.textContent).toContain('Focus Split');
    fireEvent.click(layoutBtn);
    expect(onOpenLayoutSettings).toHaveBeenCalledTimes(1);
  });

  it('renders multi-provider inline quotas with severity tokens, countdown, and upward popover trigger', () => {
    quotaMockState.prefs = {
      ...quotaMockState.prefs,
      enabledProviders: ['claude', 'codex', 'gemini'],
    };

    render(<StatusBar />);

    const claudeBtn = screen.getByTestId('statusbar-quota-provider-claude');
    const codexBtn = screen.getByTestId('statusbar-quota-provider-codex');
    const geminiBtn = screen.getByTestId('statusbar-quota-provider-gemini');

    expect(claudeBtn.getAttribute('data-severity')).toBe('normal');
    expect(claudeBtn.textContent).toContain('64%');
    expect(screen.getByTestId('statusbar-quota-reset-claude').textContent).toBe('2h 48m');

    expect(codexBtn.getAttribute('data-severity')).toBe('warning');
    expect(codexBtn.textContent).toContain('14%');

    expect(geminiBtn.getAttribute('data-severity')).toBe('critical');
    expect(geminiBtn.textContent).toContain('3%');

    fireEvent.click(codexBtn);
    const popover = screen.getByTestId('mock-quota-popover');
    expect(popover.getAttribute('data-placement')).toBe('top');
    expect(popover.getAttribute('data-align')).toBe('right');
    expect(popover.getAttribute('data-selected-provider')).toBe('codex');
  });

  it('progressively compacts quota strip via ResizeObserver (Level 0 -> Level 1 -> Level 2)', () => {
    quotaMockState.prefs = {
      ...quotaMockState.prefs,
      enabledProviders: ['claude', 'codex', 'gemini'],
    };

    render(<StatusBar />);
    const strip = screen.getByTestId('statusbar-quota-strip');
    expect(strip.getAttribute('data-compaction-level')).toBe('0');

    // Level 1: moderate width drops countdowns but keeps all providers
    act(() => {
      resizeCallback?.(
        [{ contentRect: { width: 200 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver
      );
    });
    expect(strip.getAttribute('data-compaction-level')).toBe('1');
    expect(screen.queryByTestId('statusbar-quota-reset-claude')).toBeNull();
    expect(screen.getByTestId('statusbar-quota-provider-claude')).toBeTruthy();

    // Level 2: narrow width stays compact with mini meters and zero +N overflow button
    act(() => {
      resizeCallback?.(
        [{ contentRect: { width: 120 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver
      );
    });
    expect(strip.getAttribute('data-compaction-level')).toBe('2');
    expect(screen.getByTestId('statusbar-quota-provider-gemini')).toBeTruthy();
    expect(screen.getByTestId('statusbar-quota-provider-claude')).toBeTruthy();
    expect(screen.queryByTestId('statusbar-quota-overflow')).toBeNull();
  });

  it('renders minimal Tokens trigger when quota tracking is disabled', () => {
    quotaMockState.prefs = { ...quotaMockState.prefs, enabled: false };
    const onOpenUsage = vi.fn();

    render(<StatusBar onOpenUsage={onOpenUsage} />);

    const tokensBtn = screen.getByTestId('statusbar-tokens-trigger');
    expect(tokensBtn.textContent).toContain('Tokens');
    fireEvent.click(tokensBtn);
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
  });

  it('shows Local host when 0 remote nodes, N hosts when remote nodes exist, and forwards onOpenRemoteNodes', () => {
    const onOpenHosts = vi.fn();
    const onOpenRemoteNodes = vi.fn();
    const { rerender } = render(
      <StatusBar onOpenHosts={onOpenHosts} onOpenRemoteNodes={onOpenRemoteNodes} />
    );

    expect(childBadgesMock.hostSegmentProps?.onOpenHosts).toBe(onOpenHosts);
    expect(childBadgesMock.hostSegmentProps?.onOpenRemoteNodes).toBe(onOpenRemoteNodes);

    const localBtn = screen.getByTestId('statusbar-host-segment');
    expect(localBtn.getAttribute('data-host-mode')).toBe('local');
    expect(localBtn.textContent).toContain('Local');
    fireEvent.click(localBtn);
    expect(screen.getByTestId('statusbar-hosts-popover')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('statusbar-hosts-connect-ssh'));
    expect(onOpenHosts).toHaveBeenCalledTimes(1);

    remoteNodesMockState.nodes = [
      { id: 'n1', name: 'gpu-box', status: 'connected' },
      { id: 'n2', name: 'build-vps', status: 'disconnected' },
    ];
    remoteNodesMockState.connectedNodes = [remoteNodesMockState.nodes[0]];

    rerender(<StatusBar key="remote" onOpenHosts={onOpenHosts} onOpenRemoteNodes={onOpenRemoteNodes} />);

    const remoteBtn = screen.getByTestId('statusbar-host-segment');
    expect(remoteBtn.getAttribute('data-host-mode')).toBe('remote');
    expect(remoteBtn.getAttribute('data-host-status')).toBe('online');
    expect(remoteBtn.textContent).toContain('2 hosts');
  });

  it('opens right-click visibility menu, toggles segments with localStorage persistence, and hides bar', () => {
    render(<StatusBar />);

    const footer = screen.getByTestId('workspace-status-bar');
    fireEvent.contextMenu(footer, { clientX: 200, clientY: 820 });

    const menu = screen.getByTestId('statusbar-visibility-menu');
    expect(menu.getAttribute('role')).toBe('menu');

    // Toggle Quotas off
    fireEvent.click(screen.getByTestId('statusbar-menu-toggle-showQuotas'));
    expect(screen.queryByTestId('statusbar-quota-strip')).toBeNull();
    expect(readStatusBarPrefs()).toEqual({
      ...DEFAULT_STATUS_BAR_PREFS,
      showQuotas: false,
    });
    expect(JSON.parse(window.localStorage.getItem(STATUS_BAR_PREFS_STORAGE_KEY) || '{}')).toMatchObject({
      showQuotas: false,
    });

    // Toggle Hosts off
    fireEvent.click(screen.getByTestId('statusbar-menu-toggle-showHosts'));
    expect(screen.queryByTestId('statusbar-host-segment')).toBeNull();

    // Hide entire Status Bar
    fireEvent.click(screen.getByTestId('statusbar-menu-hide'));
    expect(screen.queryByTestId('workspace-status-bar')).toBeNull();
    expect(document.documentElement.dataset.statusbarVisible).toBe('false');
    expect(readStatusBarPrefs().visible).toBe(false);
  });

  it('synchronizes document.documentElement.dataset.statusbarVisible on mount and unmount', () => {
    const { unmount } = render(<StatusBar />);
    expect(document.documentElement.dataset.statusbarVisible).toBe('true');

    unmount();
    expect(document.documentElement.dataset.statusbarVisible).toBe('false');
  });

  it('defaults showContextRing to true for legacy localStorage prefs', () => {
    window.localStorage.setItem(
      STATUS_BAR_PREFS_STORAGE_KEY,
      JSON.stringify({
        visible: true,
        showQuotas: false,
        showMods: true,
        showHosts: true,
        showResources: true,
        showUpdates: true,
      })
    );

    expect(readStatusBarPrefs()).toEqual({
      ...DEFAULT_STATUS_BAR_PREFS,
      showQuotas: false,
      showContextRing: true,
    });
  });

  it('renders StatusBarContextRing when contextUsage is provided and toggles via visibility menu', () => {
    const onCompactContext = vi.fn();
    const { rerender } = render(<StatusBar />);
    expect(screen.queryByTestId('statusbar-context-ring')).toBeNull();

    rerender(
      <StatusBar
        contextUsage={{
          messages: 20_000,
          tools: 10_000,
          memory: 5_000,
          files: 5_000,
          windowTokens: 100_000,
          autoCompactAtTokens: 80_000,
          sessionSavedTokens: 12_000,
          savedRatio: 0.23,
          foldCount: 4,
        }}
        onCompactContext={onCompactContext}
      />
    );

    expect(screen.getByTestId('context-ring-pct').textContent).toBe('40%');
    expect(screen.getByTestId('context-ring-savings-pill').textContent).toBe('-23%');

    fireEvent.click(screen.getByTestId('statusbar-context-ring'));
    fireEvent.click(screen.getByTestId('context-ring-compact-btn'));
    expect(onCompactContext).toHaveBeenCalledTimes(1);

    fireEvent.contextMenu(screen.getByTestId('workspace-status-bar'), { clientX: 200, clientY: 820 });
    const ctxToggle = screen.getByTestId('statusbar-menu-toggle-showContextRing');
    expect(ctxToggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(ctxToggle);
    expect(screen.queryByTestId('statusbar-context-ring')).toBeNull();
    expect(readStatusBarPrefs().showContextRing).toBe(false);
  });

  it('omits floating terminal trigger and supports keyboard navigation in the visibility menu', () => {
    render(<StatusBar />);
    expect(screen.queryByTestId('statusbar-floating-terminal-btn')).toBeNull();

    fireEvent.contextMenu(screen.getByTestId('workspace-status-bar'), { clientX: 200, clientY: 820 });
    expect(screen.queryByTestId('statusbar-menu-toggle-showFloatingTerminal')).toBeNull();
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(
      screen.getByTestId('statusbar-menu-toggle-showContextRing')
    );
  });

  it('renders Argos Orb and Notification Bell in right cluster ordered after telemetry and before updates', () => {
    const onToggleOperator = vi.fn();
    const onOpenNotifications = vi.fn();
    const { container, rerender } = render(
      <StatusBar
        platform="windows"
        operatorVisible={true}
        onToggleOperator={onToggleOperator}
        unreadCount={4}
        onOpenNotifications={onOpenNotifications}
      />
    );

    const leftCluster = container.querySelector('.kite-statusbar__left-cluster')!;
    const rightCluster = container.querySelector('.kite-statusbar__right-cluster')!;
    const operatorBtn = screen.getByTestId('operator-toggle');
    const bellBtn = screen.getByTestId('notification-bell');
    const modsZone = container.querySelector('[data-zone="mods"]')!;
    const quotaZone = container.querySelector('[data-zone="quotas"]')!;
    const telemetryZone = container.querySelector('[data-zone="telemetry"]')!;
    const utilitiesZone = container.querySelector('[data-zone="utilities"]')!;
    const updatesZone = container.querySelector('[data-zone="updates"]')!;

    expect(leftCluster.contains(modsZone)).toBe(false);
    expect(leftCluster.contains(operatorBtn)).toBe(false);
    expect(leftCluster.contains(bellBtn)).toBe(false);
    expect(leftCluster.contains(quotaZone)).toBe(false);
    expect(rightCluster.contains(modsZone)).toBe(true);
    expect(rightCluster.contains(quotaZone)).toBe(true);
    expect(rightCluster.contains(telemetryZone)).toBe(true);
    expect(rightCluster.contains(utilitiesZone)).toBe(true);
    expect(utilitiesZone.contains(operatorBtn)).toBe(true);
    expect(utilitiesZone.contains(bellBtn)).toBe(true);
    expect(modsZone.compareDocumentPosition(quotaZone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(quotaZone.compareDocumentPosition(telemetryZone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(telemetryZone.compareDocumentPosition(utilitiesZone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(utilitiesZone.compareDocumentPosition(updatesZone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(operatorBtn.compareDocumentPosition(bellBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(operatorBtn.getAttribute('aria-pressed')).toBe('true');
    expect(operatorBtn.getAttribute('aria-keyshortcuts')).toBe('Control+Shift+K');
    expect(operatorBtn.querySelector('.zed-mini-orb')?.getAttribute('data-active')).toBe('true');
    expect(operatorBtn.textContent).toContain('Argos');
    fireEvent.click(operatorBtn);
    expect(onToggleOperator).toHaveBeenCalledTimes(1);

    expect(bellBtn.getAttribute('aria-label')).toBe('Notifications, 4 unread');
    expect(screen.getByTestId('notification-bell-badge').textContent).toBe('4');
    fireEvent.click(bellBtn);
    expect(onOpenNotifications).toHaveBeenCalledTimes(1);
    expect(onOpenNotifications.mock.calls[0]?.[0]).toBeDefined();

    rerender(
      <StatusBar
        platform="macos"
        operatorVisible={false}
        onToggleOperator={onToggleOperator}
        unreadCount={12}
        onOpenNotifications={onOpenNotifications}
      />
    );
    expect(screen.getByTestId('operator-toggle').getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+K');
    expect(screen.getByTestId('notification-bell-badge').textContent).toBe('9+');
  });

  it('aligns left mini-mods cluster to the left sidebar width and resets when hidden, right-positioned, or icon-rail', async () => {
    const { rerender } = render(
      <div className="app-frame">
        <div className="workspace-shell">
          <aside
            className="sidebar"
            data-sidebar-position="left"
            data-sidebar-mode="full"
            style={{ '--sidebar-width': '252px', width: '252px' } as React.CSSProperties}
          />
        </div>
        <StatusBar />
      </div>
    );

    const footer = screen.getByTestId('workspace-status-bar');
    expect(footer.getAttribute('data-sidebar-offset')).toBe('252');
    expect(footer.style.getPropertyValue('--statusbar-sidebar-offset')).toBe('252px');

    // Icon-rail mode (52px)
    rerender(
      <div className="app-frame">
        <div className="workspace-shell">
          <aside
            className="sidebar sidebar--icon-rail"
            data-sidebar-position="left"
            data-sidebar-mode="icon-rail"
            style={{ '--sidebar-width': '52px', width: '52px' } as React.CSSProperties}
          />
        </div>
        <StatusBar />
      </div>
    );
    await act(async () => {});
    expect(footer.getAttribute('data-sidebar-offset')).toBe('52');
    expect(footer.style.getPropertyValue('--statusbar-sidebar-offset')).toBe('52px');

    // Right-positioned sidebar -> no left offset
    rerender(
      <div className="app-frame">
        <div className="workspace-shell">
          <aside
            className="sidebar"
            data-sidebar-position="right"
            data-sidebar-mode="full"
            style={{ '--sidebar-width': '252px', width: '252px' } as React.CSSProperties}
          />
        </div>
        <StatusBar />
      </div>
    );
    await act(async () => {});
    expect(footer.getAttribute('data-sidebar-offset')).toBe('0');
    expect(footer.style.getPropertyValue('--statusbar-sidebar-offset')).toBe('0px');

    // Hidden sidebar -> no left offset
    rerender(
      <div className="app-frame">
        <div className="workspace-shell workspace-shell--sidebar-hidden" />
        <StatusBar />
      </div>
    );
    await act(async () => {});
    expect(footer.getAttribute('data-sidebar-offset')).toBe('0');

    // Explicit prop override
    rerender(<StatusBar sidebarOffsetPx={310} />);
    expect(screen.getByTestId('workspace-status-bar').getAttribute('data-sidebar-offset')).toBe('310');
    expect(
      screen.getByTestId('workspace-status-bar').style.getPropertyValue('--statusbar-sidebar-offset')
    ).toBe('310px');
  });

  it('renders accountControls inside left cluster reusing .sidebar__footer selector without nested footer tag', () => {
    const onOpenSettings = vi.fn();
    const onToggleAppearance = vi.fn();
    const onOpenCommandPalette = vi.fn();

    const { container } = render(
      <StatusBar
        accountControls={{
          accountName: 'Matias Tobar',
          appearance: 'dark',
          onOpenSettings,
          onToggleAppearance,
          onOpenCommandPalette,
          runningAgentsCount: 1,
        }}
      />
    );

    const leftCluster = container.querySelector('.kite-statusbar__left-cluster')!;
    const footerWrapper = leftCluster.querySelector('.sidebar__footer')!;
    expect(footerWrapper).not.toBeNull();
    expect(footerWrapper.tagName).toBe('DIV');
    expect(footerWrapper.textContent).toContain('Matias Tobar');
    expect(screen.getByTestId('sidebar-footer-running').textContent).toBe('1');
    expect(footerWrapper.querySelector('button[aria-label="Command palette"]')).toBeNull();
    fireEvent.click(footerWrapper.querySelector('button[aria-label="Use light theme"]')!);
    fireEvent.click(footerWrapper.querySelector('button[aria-label="Settings"]')!);
    expect(onOpenCommandPalette).not.toHaveBeenCalled();
    expect(onToggleAppearance).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('causes zero sidebar.getBoundingClientRect() calls across 60 streaming DOM mutations inside .workspace-shell', async () => {
    const { container } = render(
      <div className="app-frame">
        <div className="workspace-shell">
          <aside
            className="sidebar"
            data-sidebar-position="left"
            data-sidebar-mode="full"
            style={{ '--sidebar-width': '252px', width: '252px' } as React.CSSProperties}
          />
          <main className="main-stage">
            <div className="chat-transcript" />
          </main>
        </div>
        <StatusBar />
      </div>
    );

    const sidebar = container.querySelector('.sidebar') as HTMLElement;
    const transcript = container.querySelector('.chat-transcript') as HTMLElement;
    const rectSpy = vi.spyOn(sidebar, 'getBoundingClientRect').mockReturnValue({
      width: 252,
      height: 800,
      top: 0,
      left: 0,
      right: 252,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    await act(async () => {
      for (let i = 0; i < 60; i += 1) {
        const node = document.createElement('div');
        node.textContent = `stream-token-${i}`;
        node.setAttribute('style', `opacity: ${(i % 10) / 10}`);
        transcript.appendChild(node);
      }
      await Promise.resolve();
    });

    expect(rectSpy).not.toHaveBeenCalled();
    rectSpy.mockRestore();
  });
});
