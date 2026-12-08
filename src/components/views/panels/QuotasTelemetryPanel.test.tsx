import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import QuotasTelemetryPanelDefault, {
  QuotasTelemetryPanel,
} from './QuotasTelemetryPanel';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  useQuotasPanelData,
  type QuotaProviderSummary,
  type QuotasTelemetrySnapshot,
} from '../../../lib/panels/quotasPanelData';

vi.mock('../../../lib/panels/quotasPanelData', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../lib/panels/quotasPanelData')>();
  return {
    ...actual,
    useQuotasPanelData: vi.fn(),
  };
});

const SAMPLE_PROVIDERS: QuotaProviderSummary[] = [
  {
    providerId: 'claude',
    providerLabel: 'Claude Code',
    connected: true,
    planLabel: 'Max',
    windows: [
      {
        id: 'claude:5h:0',
        label: 'Session (5h)',
        remainingPct: 78,
        usedPct: 22,
        resetLabel: '2h 15m',
        tone: 'ok',
      },
      {
        id: 'claude:weekly:1',
        label: 'Weekly',
        remainingPct: 32,
        usedPct: 68,
        resetLabel: '3d 4h',
        tone: 'warn',
      },
    ],
    lowestRemainingPct: 32,
    tone: 'warn',
    updatedAt: '2026-12-03T18:30:00.000Z',
    error: null,
  },
  {
    providerId: 'codex',
    providerLabel: 'Codex',
    connected: true,
    planLabel: 'Pro',
    windows: [
      {
        id: 'codex:daily:0',
        label: 'Daily',
        remainingPct: 12,
        usedPct: 88,
        resetLabel: '45m',
        tone: 'low',
      },
    ],
    lowestRemainingPct: 12,
    tone: 'low',
    updatedAt: '2026-12-03T18:30:00.000Z',
    error: null,
  },
];

function mockHookState(
  overrides: Partial<QuotasTelemetrySnapshot> = {},
  refresh = vi.fn().mockResolvedValue(undefined)
) {
  const value: QuotasTelemetrySnapshot & { refresh: () => Promise<void> } = {
    providers: SAMPLE_PROVIDERS,
    overallLowestPct: 12,
    alertCount: 2,
    lastUpdatedAt: '2026-12-03T18:30:00.000Z',
    loading: false,
    error: null,
    ...overrides,
    refresh,
  };
  vi.mocked(useQuotasPanelData).mockReturnValue(value);
  return { refresh, value };
}

describe('QuotasTelemetryPanel', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('exports both named and default component references for React.lazy', () => {
    expect(QuotasTelemetryPanelDefault).toBe(QuotasTelemetryPanel);
  });

  it('renders bars mode by default with provider cards, progress meters, reset countdowns, and alert status pill', () => {
    mockHookState();

    render(<QuotasTelemetryPanel workspaceId="ws-1" />);

    expect(screen.getByText('Cuotas y costo')).toBeInTheDocument();
    expect(screen.getByTestId('quotas-mode-bars')).toBeInTheDocument();
    expect(screen.getByTestId('quotas-status-pill')).toHaveTextContent('2 alertas');

    expect(screen.getByText('Claude Code')).toBeInTheDocument();
    expect(screen.getByText('Max')).toBeInTheDocument();
    expect(screen.getByText('Session (5h)')).toBeInTheDocument();
    expect(screen.getByText('2h 15m')).toBeInTheDocument();
    expect(screen.getByText('78%')).toBeInTheDocument();
    expect(screen.getByText('Codex')).toBeInTheDocument();
    expect(screen.getByText('45m')).toBeInTheDocument();

    const progressBars = screen.getAllByRole('progressbar');
    expect(progressBars).toHaveLength(3);
    expect(progressBars[0]).toHaveAttribute('aria-valuenow', '78');
    expect(progressBars[1]).toHaveAttribute('aria-valuenow', '32');
    expect(progressBars[2]).toHaveAttribute('aria-valuenow', '12');
  });

  it('switches across bars, radial-gauges, and compact-hud modes live via segmented tabs', () => {
    mockHookState();
    const onModeChange = vi.fn();

    render(<QuotasTelemetryPanel onModeChange={onModeChange} />);

    const barsTab = screen.getByRole('tab', { name: 'Barras' });
    const radialTab = screen.getByRole('tab', { name: 'Radial' });
    const hudTab = screen.getByRole('tab', { name: 'HUD' });

    expect(barsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('quotas-mode-bars')).toBeInTheDocument();

    fireEvent.click(radialTab);
    expect(onModeChange).toHaveBeenCalledWith('radial-gauges');
    expect(radialTab).toHaveAttribute('aria-selected', 'true');
    const radialGrid = screen.getByTestId('quotas-mode-radial');
    expect(radialGrid).toBeInTheDocument();
    const arcs = radialGrid.querySelectorAll('circle.quotas-radial__arc');
    expect(arcs).toHaveLength(2);
    expect(arcs[0].getAttribute('stroke-dasharray')).toBeTruthy();
    expect(arcs[0].getAttribute('stroke-dashoffset')).toBeTruthy();
    expect(screen.getByText('Session (5h)')).toBeInTheDocument();

    fireEvent.click(hudTab);
    expect(onModeChange).toHaveBeenCalledWith('compact-hud');
    expect(hudTab).toHaveAttribute('aria-selected', 'true');
    const hudContainer = screen.getByTestId('quotas-mode-hud');
    expect(hudContainer).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(hudContainer).toHaveTextContent('2 proveedores · 3 ventanas');

    // Keyboard arrow cycling wraps back to Bars
    fireEvent.keyDown(hudTab, { key: 'ArrowRight' });
    expect(onModeChange).toHaveBeenCalledWith('bars');
    expect(screen.getByTestId('quotas-mode-bars')).toBeInTheDocument();
  });

  it('respects activeMode prop and allows local segmented-toggle override', () => {
    mockHookState({
      providers: [
        {
          ...SAMPLE_PROVIDERS[0],
          tone: 'ok',
          lowestRemainingPct: 78,
          windows: [SAMPLE_PROVIDERS[0].windows[0]],
        },
      ],
      overallLowestPct: 78,
      alertCount: 0,
    });

    const { rerender } = render(
      <QuotasTelemetryPanel activeMode="radial-gauges" />
    );

    expect(screen.getByTestId('quotas-mode-radial')).toBeInTheDocument();
    expect(screen.getByTestId('quotas-status-pill')).toHaveTextContent('78% mín.');

    // User locally overrides to HUD
    fireEvent.click(screen.getByRole('tab', { name: 'HUD' }));
    expect(screen.getByTestId('quotas-mode-hud')).toBeInTheDocument();

    // Parent updates activeMode externally -> panel syncs
    rerender(<QuotasTelemetryPanel activeMode="bars" />);
    expect(screen.getByTestId('quotas-mode-bars')).toBeInTheDocument();
  });

  it('renders clean empty state when no providers are configured and triggers refresh from CTA', () => {
    const { refresh } = mockHookState({
      providers: [],
      overallLowestPct: null,
      alertCount: 0,
      lastUpdatedAt: null,
      loading: false,
      error: null,
    });

    render(<QuotasTelemetryPanel />);

    expect(screen.getByTestId('quotas-empty-state')).toBeInTheDocument();
    expect(screen.getByText('Sin cuotas de proveedores activas')).toBeInTheDocument();
    expect(screen.queryByTestId('quotas-mode-bars')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /volver a comprobar/i }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('renders error banner with Retry action when refresh fails', () => {
    const { refresh } = mockHookState({
      error: 'Quota daemon unreachable',
    });

    render(<QuotasTelemetryPanel />);

    const banner = screen.getByTestId('quotas-error-banner');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent('Quota daemon unreachable');

    fireEvent.click(screen.getByTestId('quotas-retry-btn'));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('triggers refresh when the header Refresh button is clicked', () => {
    const { refresh } = mockHookState();

    render(<QuotasTelemetryPanel />);

    const refreshBtn = screen.getByTestId('quotas-refresh-btn');
    fireEvent.click(refreshBtn);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('switches live between en and es locales', () => {
    mockHookState();
    act(() => {
      resetAppLocaleForTests('en');
    });

    render(<QuotasTelemetryPanel workspaceId="ws-1" />);

    expect(screen.getByText('Quotas & Cost')).toBeInTheDocument();
    expect(screen.getByTestId('quotas-status-pill')).toHaveTextContent('2 alerts');
    expect(screen.getByRole('tab', { name: 'Bars' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Cuotas y costo')).toBeInTheDocument();
    expect(screen.getByTestId('quotas-status-pill')).toHaveTextContent('2 alertas');
    expect(screen.getByRole('tab', { name: 'Barras' })).toBeInTheDocument();
  });
});
