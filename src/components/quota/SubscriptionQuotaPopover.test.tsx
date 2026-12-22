// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SubscriptionQuotaPopover } from './SubscriptionQuotaPopover';
import { StatusBarQuotaStrip } from '../status-bar/StatusBarQuotaStrip';
import {
  DEFAULT_QUOTA_PREFERENCES,
  QUOTA_SETUP_VERSION,
  type ProviderQuotaStatus,
  type QuotaPreferences,
} from '../../lib/quota/types';
import { resetAppLocaleForTests } from '../../lib/i18n';

const mockState = vi.hoisted(() => ({
  saveQuotaPreferences: vi.fn(),
  openSettingsTab: vi.fn(),
  quotas: {} as Record<string, ProviderQuotaStatus>,
  prefs: {
    pinnedProvider: null,
    enabledProviders: ['claude', 'codex', 'gemini', 'cursor'],
    providerOrder: ['claude', 'codex', 'gemini', 'cursor'],
    displayMode: 'percent_remaining' as const,
    showInStatusBar: true,
    refreshIntervalMinutes: 5,
    setupVersion: 2,
  } as unknown as QuotaPreferences,
}));

vi.mock('../../lib/quota/quotaManager', () => ({
  QUOTA_PREFS_CHANGED_EVENT: 'kite:quota-preferences-changed',
  readQuotaPreferences: () => mockState.prefs,
  saveQuotaPreferences: (...args: unknown[]) => mockState.saveQuotaPreferences(...args),
  detectProviderFromSession: () => null,
  resolveDisplayProvider: (prefs: QuotaPreferences) => prefs.enabledProviders[0] ?? null,
  subscriptionQuotaManager: {
    subscribe: (cb: (data: Record<string, ProviderQuotaStatus>) => void) => {
      cb(mockState.quotas);
      return () => {};
    },
    fetchAll: vi.fn(async () => mockState.quotas),
  },
}));

vi.mock('../../lib/settingsNav', () => ({
  openSettingsTab: (...args: unknown[]) => mockState.openSettingsTab(...args),
}));

vi.mock('../../lib/accounts/useAccountVault', () => ({
  useAccountVault: () => ({
    profiles: [],
    unregisteredLiveSession: null,
    authTelemetry: null,
    loading: false,
    switchingId: null,
    saving: false,
    renamingId: null,
    deletingId: null,
    closingProcesses: false,
    error: null,
    notice: null,
    busyConfirm: null,
    deleteConfirmProfile: null,
    overwritePrompt: null,
    lastFailedSwitch: null,
    autoSwitchPolicy: null,
    autoSwitchRuntimeStatus: null,
    pendingAutoSwitchConfirmations: [],
    autoSwitchResuming: false,
    clearFeedback: vi.fn(),
    switchAccount: vi.fn(),
    saveCurrentAccount: vi.fn(),
    renameProfile: vi.fn(),
    closeResidualProcesses: vi.fn(),
    resumeAutoSwitch: vi.fn(),
    alignIde: vi.fn(),
    confirmBusySwitch: vi.fn(),
    cancelBusySwitch: vi.fn(),
    confirmDeleteProfile: vi.fn(),
    cancelDeleteProfile: vi.fn(),
    confirmOverwriteUpdate: vi.fn(),
    confirmOverwriteRename: vi.fn(),
    cancelOverwritePrompt: vi.fn(),
  }),
}));

vi.mock('../views/agents/engineMetadata', () => ({
  BrandLogo: ({ engine }: { engine: string }) => (
    <span data-testid={`brand-logo-${engine}`}>{engine}</span>
  ),
}));

function makeProviderQuota(
  providerId: string,
  displayName: string,
  remPct: number,
  overrides: Partial<ProviderQuotaStatus> = {}
): ProviderQuotaStatus {
  const usedPct = 100 - remPct;
  return {
    providerId,
    displayName,
    isAvailable: true,
    isAuth: true,
    primaryUsagePercent: usedPct,
    primaryRemainingPercent: remPct,
    primaryResetAt: null,
    timeUntilResetMs: 2 * 3600 * 1000 + 15 * 60 * 1000,
    windows: [
      {
        name: `${displayName} 5h`,
        usagePercent: usedPct,
        remainingFraction: remPct / 100,
        resetsAt: null,
        timeUntilResetMs: 2 * 3600 * 1000 + 15 * 60 * 1000,
        isExhausted: remPct <= 0,
      },
    ],
    lastUpdatedMs: Date.now(),
    error: null,
    ...overrides,
  };
}

describe('Minimalist SubscriptionQuotaPopover & StatusBarQuotaStrip (ODD-1 T7)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetAppLocaleForTests('en');
    vi.clearAllMocks();
    mockState.prefs = {
      ...DEFAULT_QUOTA_PREFERENCES,
      setupVersion: QUOTA_SETUP_VERSION,
      enabledProviders: ['claude', 'codex', 'gemini', 'cursor'],
      providerOrder: ['claude', 'codex', 'gemini', 'cursor'],
      displayMode: 'percent_remaining',
    };
    mockState.quotas = {
      claude: makeProviderQuota('claude', 'Claude', 72, {
        metadata: { planType: 'Max' },
      }),
      codex: makeProviderQuota('codex', 'Codex', 15),
      gemini: makeProviderQuota('gemini', 'Gemini', 0),
      cursor: {
        providerId: 'cursor',
        displayName: 'Cursor',
        isAvailable: false,
        isAuth: false,
        primaryUsagePercent: 0,
        primaryRemainingPercent: 0,
        primaryResetAt: null,
        timeUntilResetMs: null,
        windows: [],
        lastUpdatedMs: Date.now(),
        error: 'Not signed in',
      },
    };
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('sorts providers by tightest primary window, applies calm semantic tones, and dims limited rows', () => {
    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
        placement="top"
        align="right"
      />
    );

    const dialog = screen.getByTestId('subscription-quota-popover');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('data-placement')).toBe('top');
    expect(screen.getByText('Usage')).toBeTruthy();

    const rows = dialog.querySelectorAll('[data-provider-id]');
    expect(Array.from(rows).map((el) => el.getAttribute('data-provider-id'))).toEqual([
      'gemini',
      'codex',
      'claude',
      'cursor',
    ]);

    expect(screen.getByTestId('quota-provider-row-gemini').getAttribute('data-tone')).toBe('danger');
    expect(screen.getByTestId('quota-provider-row-gemini').getAttribute('data-limited')).toBe('true');
    expect(screen.getByTestId('quota-provider-row-codex').getAttribute('data-tone')).toBe('warn');
    expect(screen.getByTestId('quota-provider-row-claude').getAttribute('data-tone')).toBe('neutral');
    expect(screen.getByTestId('quota-provider-row-cursor').getAttribute('data-tone')).toBe('neutral');
    expect(screen.getByText('Max')).toBeTruthy();
  });

  it('toggles Detailed | Compact density with localStorage persistence', () => {
    const { unmount } = render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    expect(screen.getByText('Claude 5h')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quota-density-compact'));
    expect(screen.getByTestId('subscription-quota-popover').getAttribute('data-density')).toBe('compact');
    expect(screen.queryByText('Claude 5h')).toBeNull();
    expect(window.localStorage.getItem('kite_quota_popover_density')).toBe('compact');

    unmount();

    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );
    expect(screen.getByTestId('subscription-quota-popover').getAttribute('data-density')).toBe('compact');
  });

  it('toggles Left | Used mode, persists preference, and updates displayed values', () => {
    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    expect(screen.getByTestId('quota-provider-row-claude').textContent).toContain('72%');
    fireEvent.click(screen.getByTestId('quota-metric-used'));

    expect(mockState.saveQuotaPreferences).toHaveBeenCalledWith({
      displayMode: 'percent_used',
    });
    expect(screen.getByTestId('quota-provider-row-claude').textContent).toContain('28%');
    expect(screen.getByTestId('quota-provider-row-claude').textContent).toContain('used');
  });

  it('wires refresh button and 2-link footer actions', () => {
    const onRefresh = vi.fn();
    const onClose = vi.fn();
    const onOpenUsage = vi.fn();

    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={onRefresh}
        onClose={onClose}
        onOpenUsage={onOpenUsage}
        prefs={mockState.prefs}
      />
    );

    fireEvent.click(screen.getByTestId('quota-popover-refresh'));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('quota-popover-usage-btn'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenUsage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('quota-popover-manage-accounts-btn'));
    expect(mockState.openSettingsTab).toHaveBeenCalledWith('quotas', 'claude');
  });

  it('decouples outside-click detection via data-quota-trigger attribute', () => {
    const onClose = vi.fn();
    const trigger = document.createElement('button');
    trigger.setAttribute('data-quota-trigger', 'true');
    document.body.appendChild(trigger);

    try {
      render(
        <SubscriptionQuotaPopover
          allQuotas={mockState.quotas}
          selectedProvider="claude"
          onSelectProvider={vi.fn()}
          onRefresh={vi.fn()}
          onClose={onClose}
          prefs={mockState.prefs}
        />
      );

      fireEvent.pointerDown(trigger);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.pointerDown(document.body);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      trigger.remove();
    }
  });

  it('renders neutral mini progress meters on StatusBarQuotaStrip with threshold-only severity', () => {
    mockState.prefs = {
      ...mockState.prefs,
      enabledProviders: ['claude', 'codex', 'gemini'],
    };

    render(<StatusBarQuotaStrip />);

    const claudeMeter = screen.getByTestId('statusbar-quota-meter-claude');
    const codexMeter = screen.getByTestId('statusbar-quota-meter-codex');
    const geminiMeter = screen.getByTestId('statusbar-quota-meter-gemini');

    expect(claudeMeter.getAttribute('data-severity')).toBe('normal');
    expect(claudeMeter.getAttribute('data-provider-id')).toBe('claude');
    expect(codexMeter.getAttribute('data-severity')).toBe('warning');
    expect(codexMeter.getAttribute('data-provider-id')).toBe('codex');
    expect(geminiMeter.getAttribute('data-severity')).toBe('critical');
    expect(geminiMeter.getAttribute('data-provider-id')).toBe('gemini');
    expect(
      screen.getByTestId('statusbar-quota-provider-claude').getAttribute('data-quota-trigger')
    ).toBe('true');
  });

  it('persists pinnedProvider when clicking a provider row and shows Pinned/selected state', () => {
    const onSelectProvider = vi.fn();
    mockState.prefs = {
      ...mockState.prefs,
      pinnedProvider: 'claude',
    };

    const { rerender } = render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={onSelectProvider}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    const claudeRow = screen.getByTestId('quota-provider-row-claude');
    expect(claudeRow.getAttribute('data-selected')).toBe('true');
    expect(claudeRow.getAttribute('data-pinned')).toBe('true');
    expect(screen.queryByTestId('quota-provider-pinned-claude')).toBeNull();

    const codexRow = screen.getByTestId('quota-provider-row-codex');
    fireEvent.click(codexRow.querySelector('button.qt-roster-row')!);

    expect(onSelectProvider).toHaveBeenCalledWith('codex');
    expect(mockState.saveQuotaPreferences).toHaveBeenCalledWith({ pinnedProvider: 'codex' });

    mockState.prefs = { ...mockState.prefs, pinnedProvider: 'codex' };
    rerender(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="codex"
        onSelectProvider={onSelectProvider}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    expect(screen.getByTestId('quota-provider-row-codex').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('quota-provider-row-codex').getAttribute('data-pinned')).toBe('true');
    expect(screen.queryByTestId('quota-provider-pinned-codex')).toBeNull();
  });

  it('toggles status bar visibility per provider instead of rendering +1 overflow', () => {
    mockState.prefs = {
      ...mockState.prefs,
      enabledProviders: ['claude', 'codex'],
      statusBarHiddenProviders: [],
      pinnedProvider: 'claude',
    };

    const { container: _unused } = render(<StatusBarQuotaStrip />);
    void _unused;
    expect(screen.getByTestId('statusbar-quota-provider-claude')).toBeTruthy();
    expect(screen.getByTestId('statusbar-quota-provider-codex')).toBeTruthy();
    expect(screen.queryByTestId('statusbar-quota-overflow')).toBeNull();
    expect(screen.getByTestId('statusbar-quota-meter-claude')).toBeTruthy();
    expect(screen.getByTestId('statusbar-quota-meter-codex')).toBeTruthy();

    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    const switchBtn = screen.getByTestId('quota-show-in-bar-claude');
    expect(switchBtn.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(switchBtn);
    expect(mockState.saveQuotaPreferences).toHaveBeenCalledWith({
      statusBarHiddenProviders: ['claude'],
    });

    mockState.prefs = { ...mockState.prefs, statusBarHiddenProviders: ['claude'] };
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:quota-preferences-changed', { detail: mockState.prefs })
      );
    });
    expect(screen.queryByTestId('statusbar-quota-provider-claude')).toBeNull();
    expect(screen.getByTestId('statusbar-quota-provider-codex')).toBeTruthy();
    expect(screen.queryByTestId('statusbar-quota-overflow')).toBeNull();
  });

  it('renders mini progress meters at compaction levels 0, 1, and 2 with no +1 overflow', () => {
    mockState.prefs = {
      ...mockState.prefs,
      enabledProviders: ['claude', 'codex', 'gemini'],
      statusBarHiddenProviders: [],
      pinnedProvider: 'claude',
    };

    let resizeCb: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null;
    const originalRO = window.ResizeObserver;
    window.ResizeObserver = class MockResizeObserver {
      constructor(cb: (entries: Array<{ contentRect: { width: number } }>) => void) {
        resizeCb = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;

    try {
      render(<StatusBarQuotaStrip />);
      const strip = screen.getByTestId('statusbar-quota-strip');

      expect(strip.getAttribute('data-compaction-level')).toBe('0');
      expect(screen.getByTestId('statusbar-quota-meter-claude')).toBeTruthy();
      expect(screen.getByTestId('statusbar-quota-reset-claude')).toBeTruthy();

      act(() => {
        resizeCb?.([{ contentRect: { width: 200 } }]);
      });

      expect(strip.getAttribute('data-compaction-level')).toBe('1');
      expect(screen.queryByTestId('statusbar-quota-reset-claude')).toBeNull();
      expect(screen.getByTestId('statusbar-quota-meter-claude')).toBeTruthy();
      expect(screen.getByTestId('statusbar-quota-meter-codex')).toBeTruthy();
      expect(screen.getByTestId('statusbar-quota-meter-gemini')).toBeTruthy();

      act(() => {
        resizeCb?.([{ contentRect: { width: 100 } }]);
      });

      expect(strip.getAttribute('data-compaction-level')).toBe('2');
      expect(screen.queryByTestId('statusbar-quota-overflow')).toBeNull();
      expect(screen.getByTestId('statusbar-quota-provider-claude')).toBeTruthy();
      expect(screen.getByTestId('statusbar-quota-meter-claude')).toBeTruthy();
    } finally {
      window.ResizeObserver = originalRO;
    }
  });

  it('falls back to pinned or priority provider when all enabled providers are hidden', () => {
    mockState.prefs = {
      ...mockState.prefs,
      enabledProviders: ['claude', 'codex', 'gemini'],
      statusBarHiddenProviders: ['claude', 'codex', 'gemini'],
      pinnedProvider: null,
    };

    render(<StatusBarQuotaStrip />);
    expect(screen.getByTestId('statusbar-quota-provider-gemini')).toBeTruthy();
    expect(screen.getByTestId('statusbar-quota-meter-gemini')).toBeTruthy();
    expect(screen.queryByTestId('statusbar-quota-overflow')).toBeNull();
  });

  it('applies data-provider-id on rows and data-tone on expanded primary and sub-window bars', () => {
    render(
      <SubscriptionQuotaPopover
        allQuotas={mockState.quotas}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={mockState.prefs}
      />
    );

    const claudeRow = screen.getByTestId('quota-provider-row-claude');
    expect(claudeRow.getAttribute('data-provider-id')).toBe('claude');
    const claudeBars = claudeRow.querySelectorAll('.qt-bar');
    expect(claudeBars.length).toBe(2);
    expect(claudeBars[0].getAttribute('data-tone')).toBe('neutral');
    expect(claudeBars[1].getAttribute('data-tone')).toBe('neutral');

    const codexRow = screen.getByTestId('quota-provider-row-codex');
    expect(codexRow.getAttribute('data-provider-id')).toBe('codex');
    expect(codexRow.querySelector('.qt-bar')?.getAttribute('data-tone')).toBe('warn');

    const geminiRow = screen.getByTestId('quota-provider-row-gemini');
    expect(geminiRow.getAttribute('data-provider-id')).toBe('gemini');
    expect(geminiRow.querySelector('.qt-bar')?.getAttribute('data-tone')).toBe('danger');
  });

  it('enforces unified tp-segmented switches, borderless bar chip, fixed width with adaptive capped height, and health-semantic meters', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const css = fs.readFileSync('src/components/quota/quota-popover.css', 'utf8');
    const topbarCss = fs.readFileSync('src/components/titlebar/topbar-popovers.css', 'utf8');

    expect(css).toContain('width: 400px;');
    expect(css).toContain('height: auto;');
    expect(css).toContain('max-height: min(480px, calc(100vh - 72px));');
    expect(css).not.toMatch(/^\s*height:\s*min\(480px/m);
    expect(css).not.toMatch(/^\s*min-height:\s*min\(480px/m);
    expect(css).not.toContain('.kite-statusbar-quota-item--pinned');
    expect(css).not.toContain('.qt-min-seg');
    expect(css).not.toContain('.qt-row__pinned-badge');
    expect(css).not.toContain('--qt-bar-color:');
    expect(css).toContain('background: var(--status-running);');
    expect(css).toContain('background: var(--warning);');
    expect(css).toContain('background: var(--danger);');
    expect(css).toContain('width: 36px;');
    expect(css).toContain('width: 26px;');
    expect(css).toContain('width: 20px;');
    expect(topbarCss).toContain("html[data-theme='light'] .tp-segmented__item--active");
    expect(css).not.toMatch(/@media\s*\(max-width:\s*1020px\)\s*\{\s*\.kite-quota-mini-meter\s*\{\s*display:\s*none;/);

    render(
      <SubscriptionQuotaPopover
        allQuotas={{ claude: mockState.quotas.claude }}
        selectedProvider="claude"
        onSelectProvider={vi.fn()}
        onRefresh={vi.fn()}
        onClose={vi.fn()}
        prefs={{ ...mockState.prefs, enabledProviders: ['claude'] }}
        placement="top"
      />
    );
    const dialog = screen.getByTestId('subscription-quota-popover');
    expect(dialog.style.maxHeight).toBe('');
  });
});
