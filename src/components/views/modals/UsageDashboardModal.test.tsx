import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UsageDashboardModal } from './UsageDashboardModal';
import type { QuotaConsumptionReport } from '../../../lib/ipc/usage';

const mockGetQuotaConsumptionReport = vi.fn();
const mockSaveUsageShareCard = vi.fn();

vi.mock('../../../lib/ipc/usage', () => ({
  getQuotaConsumptionReport: (...args: unknown[]) => mockGetQuotaConsumptionReport(...args),
  saveUsageShareCard: (...args: unknown[]) => mockSaveUsageShareCard(...args),
}));

vi.mock('../../../lib/quota/quotaManager', () => ({
  subscriptionQuotaManager: {
    getAllQuotas: () => ({
      claude: {
        providerId: 'claude',
        displayName: 'Claude Code',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 32,
        primaryRemainingPercent: 68,
        windows: [{ name: '5h', usagePercent: 32, remainingFraction: 0.68, isExhausted: false }],
        metadata: {},
        lastUpdatedMs: Date.now(),
        error: null,
      },
    }),
    subscribe: () => () => {},
  },
}));

const SAMPLE_REPORT: QuotaConsumptionReport = {
  generatedAtMs: 1_797_039_000_000,
  period: '30d',
  providerFilter: 'all',
  originFilter: 'all',
  availableProviders: ['antigravity', 'claude'],
  summary: {
    totalTokens: 125_000,
    inputTokens: 70_000,
    outputTokens: 35_000,
    cachedTokens: 20_000,
    estimatedCostUsd: 0.42,
    totalQuotaDeltaPct: 18.5,
    turnCount: 14,
    threadCount: 4,
    totalDurationMs: 420_000,
    autonomousTokens: 90_000,
    autonomousSharePct: 72,
    manualTokens: 35_000,
    manualSharePct: 28,
    exactTurnCount: 12,
    estimatedTurnCount: 2,
    activeDays: 3,
    peakDay: {
      day: '2026-12-12',
      totalTokens: 75_000,
      manualTokens: 15_000,
      autonomousTokens: 60_000,
      quotaDeltaPct: 11.2,
      turnCount: 8,
    },
  },
  providers: [
    {
      provider: 'claude',
      totalTokens: 85_000,
      inputTokens: 50_000,
      outputTokens: 20_000,
      cachedTokens: 15_000,
      sharePct: 68,
      quotaDeltaPct: 14.5,
      estimatedCostUsd: 0.32,
      turnCount: 9,
      threadCount: 2,
    },
    {
      provider: 'antigravity',
      totalTokens: 40_000,
      inputTokens: 20_000,
      outputTokens: 15_000,
      cachedTokens: 5_000,
      sharePct: 32,
      quotaDeltaPct: 4.0,
      estimatedCostUsd: 0.1,
      turnCount: 5,
      threadCount: 2,
    },
  ],
  agents: [
    {
      agentId: 'agent-sentinel',
      agentName: 'Sentinel Guard',
      engine: 'claude',
      avatar: null,
      totalTokens: 90_000,
      inputTokens: 50_000,
      outputTokens: 25_000,
      cachedTokens: 15_000,
      sharePct: 72,
      quotaDeltaPct: 14.5,
      estimatedCostUsd: 0.32,
      autonomousTokens: 80_000,
      manualTokens: 10_000,
      routineTokens: 75_000,
      subagentTokens: 5_000,
      autonomousSharePct: 88.9,
      turnCount: 9,
      threadCount: 2,
      routineCount: 2,
      totalDurationMs: 310_000,
      avgTokensPerTurn: 10_000,
      topProvider: 'claude',
      isEstimatedOnly: false,
      activeDays: 3,
      lastActiveAtMs: 1_797_038_000_000,
      efficiencyTag: 'high_burn',
    },
    {
      agentId: null,
      agentName: null,
      engine: 'antigravity',
      avatar: null,
      totalTokens: 35_000,
      inputTokens: 20_000,
      outputTokens: 10_000,
      cachedTokens: 5_000,
      sharePct: 28,
      quotaDeltaPct: 4.0,
      estimatedCostUsd: 0.1,
      autonomousTokens: 10_000,
      manualTokens: 25_000,
      routineTokens: 0,
      subagentTokens: 10_000,
      autonomousSharePct: 28.6,
      turnCount: 5,
      threadCount: 2,
      routineCount: 0,
      totalDurationMs: 110_000,
      avgTokensPerTurn: 7_000,
      topProvider: 'antigravity',
      isEstimatedOnly: true,
      activeDays: 2,
      lastActiveAtMs: 1_797_030_000_000,
      efficiencyTag: 'normal',
    },
  ],
  threads: [
    {
      threadId: 'thread-night-watch',
      title: 'Overnight QA sweep',
      workspaceId: 'ws-1',
      agentId: 'agent-sentinel',
      agentName: 'Sentinel Guard',
      routineId: 'rt-night',
      origin: 'routine',
      provider: 'claude',
      model: 'claude-sonnet-4',
      totalTokens: 75_000,
      inputTokens: 45_000,
      outputTokens: 20_000,
      cachedTokens: 10_000,
      sharePct: 60,
      quotaDeltaPct: 12.0,
      estimatedCostUsd: 0.25,
      turnCount: 7,
      durationMs: 280_000,
      isEstimated: false,
      firstActiveAtMs: 1_797_010_000_000,
      lastActiveAtMs: 1_797_038_000_000,
      heavyReason: 'autonomous_loop',
    },
    {
      threadId: 'thread-manual-chat',
      title: 'Fix CSS alignment',
      workspaceId: 'ws-1',
      agentId: null,
      agentName: null,
      routineId: null,
      origin: 'manual',
      provider: 'antigravity',
      model: 'gemini-3-flash',
      totalTokens: 25_000,
      inputTokens: 15_000,
      outputTokens: 8_000,
      cachedTokens: 2_000,
      sharePct: 20,
      quotaDeltaPct: 2.5,
      estimatedCostUsd: 0.05,
      turnCount: 3,
      durationMs: 85_000,
      isEstimated: true,
      firstActiveAtMs: 1_797_020_000_000,
      lastActiveAtMs: 1_797_030_000_000,
      heavyReason: 'high_tokens',
    },
  ],
  days: [
    {
      day: '2026-12-11',
      totalTokens: 50_000,
      manualTokens: 20_000,
      autonomousTokens: 30_000,
      quotaDeltaPct: 7.3,
      turnCount: 6,
      byProvider: { claude: 30_000, antigravity: 20_000 },
    },
    {
      day: '2026-12-12',
      totalTokens: 75_000,
      manualTokens: 15_000,
      autonomousTokens: 60_000,
      quotaDeltaPct: 11.2,
      turnCount: 8,
      byProvider: { claude: 55_000, antigravity: 20_000 },
    },
  ],
  heatmapDays: [
    {
      day: '2026-12-12',
      totalTokens: 75_000,
      quotaDeltaPct: 11.2,
      autonomousTokens: 60_000,
      manualTokens: 15_000,
    },
  ],
};

describe('UsageDashboardModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetQuotaConsumptionReport.mockResolvedValue(SAMPLE_REPORT);
    mockSaveUsageShareCard.mockResolvedValue({ ok: true });
  });

  it('renders KPI summary, switches between Overview, Agents, and Conversations tabs, and jumps to agent/thread', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onOpenAgent = vi.fn();
    const onOpenThread = vi.fn();

    render(
      <UsageDashboardModal
        isOpen={true}
        onClose={onClose}
        onOpenAgent={onOpenAgent}
        onOpenThread={onOpenThread}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('usage-kpi-total')).toHaveTextContent('125k');
    });
    expect(screen.getByTestId('usage-kpi-autonomous')).toHaveTextContent('72%');
    expect(screen.getByTestId('usage-kpi-peak')).toHaveTextContent('75k');
    expect(screen.getByText(/68% left/i)).toBeInTheDocument();

    // Switch to By Agent tab and verify agent attribution + open jump
    await user.click(screen.getByTestId('usage-tab-btn-agents'));
    expect(screen.getByTestId('usage-tab-agents')).toBeInTheDocument();
    expect(screen.getByText('Sentinel Guard')).toBeInTheDocument();
    expect(screen.getByText(/High burn/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /open agent/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenAgent).toHaveBeenCalledWith('agent-sentinel');

    // Switch to Top Conversations tab and verify origin badge + open jump
    await user.click(screen.getByTestId('usage-tab-btn-threads'));
    expect(screen.getByTestId('usage-tab-threads')).toBeInTheDocument();
    expect(screen.getByText('Overnight QA sweep')).toBeInTheDocument();
    expect(screen.getByText('Routine')).toBeInTheDocument();

    const openChatBtns = screen.getAllByRole('button', { name: /open chat/i });
    await user.click(openChatBtns[0]);
    expect(onOpenThread).toHaveBeenCalledWith('thread-night-watch');
  });

  it('re-queries backend when period or origin filter changes', async () => {
    const user = userEvent.setup();
    render(<UsageDashboardModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(mockGetQuotaConsumptionReport).toHaveBeenCalledWith({
        period: '30d',
        provider: 'all',
        origin: 'all',
      });
    });

    await user.click(screen.getByTestId('usage-period-7d'));
    await waitFor(() => {
      expect(mockGetQuotaConsumptionReport).toHaveBeenCalledWith({
        period: '7d',
        provider: 'all',
        origin: 'all',
      });
    });

    await user.click(screen.getByTestId('usage-origin-autonomous'));
    await waitFor(() => {
      expect(mockGetQuotaConsumptionReport).toHaveBeenCalledWith({
        period: '7d',
        provider: 'all',
        origin: 'autonomous',
      });
    });
  });

  it('renders efficiency strip, efficiency alerts, and thread effort/cache chips when present', async () => {
    const user = userEvent.setup();
    const enrichedReport: QuotaConsumptionReport = {
      ...SAMPLE_REPORT,
      summary: {
        ...SAMPLE_REPORT.summary,
        cacheHitPct: 88.4,
        effectiveTokens: 61_500,
        subagentAvgTurnsPerThread: 2.3,
        avgFreshTokensPerTurn: 4_200,
        highEffortSharePct: 14.0,
      },
      threads: SAMPLE_REPORT.threads.map((t, i) => ({
        ...t,
        effort: i === 0 ? 'xhigh' : 'low',
        cacheHitPct: i === 0 ? 96.1 : 72.4,
      })),
      efficiencyAlerts: [
        {
          kind: 'high_effort_auto',
          severity: 'warning',
          metric: 'xhigh 14%',
          detail: 'Autonomous runs spent 14% of turns on high/xhigh effort.',
        },
      ],
    };
    mockGetQuotaConsumptionReport.mockResolvedValueOnce(enrichedReport);

    render(<UsageDashboardModal isOpen={true} onClose={vi.fn()} />);

    const strip = await screen.findByTestId('usage-efficiency-strip');
    expect(strip).toHaveTextContent('88.4%');
    expect(strip).toHaveTextContent('61.5k');
    expect(strip).toHaveTextContent('2.3');

    const alerts = screen.getByTestId('usage-efficiency-alerts');
    expect(alerts).toHaveTextContent('xhigh 14%');
    expect(alerts).toHaveTextContent('Autonomous runs spent 14% of turns');

    await user.click(screen.getByTestId('usage-tab-btn-threads'));
    const nightRow = screen.getByTestId('usage-thread-row-thread-night-watch');
    expect(nightRow).toHaveTextContent('xhigh');
    expect(nightRow).toHaveTextContent('96% cache');
    const manualRow = screen.getByTestId('usage-thread-row-thread-manual-chat');
    expect(manualRow).toHaveTextContent('low');
    expect(manualRow).toHaveTextContent('72% cache');
  });

  it('surfaces an explicit error alert when report fetch fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockGetQuotaConsumptionReport.mockRejectedValueOnce(new Error('SQLite busy'));

    render(<UsageDashboardModal isOpen={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    warnSpy.mockRestore();
  });
});
