import { describe, expect, it, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContextTab } from './ContextTab';
import {
  formatPercent,
  formatTokenCount,
  parseContextMonitorEnvelope,
} from '../../../lib/contextMonitor';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const online = parseContextMonitorEnvelope({
  ok: true,
  engine_version: '0.2.0',
  active_session_id: 's1',
  lifetime: {
    requests: 12,
    raw_tokens: 50000,
    compressed_tokens: 10000,
    tokens_saved: 38000,
    savings_percent: 76.0,
    cache_hits: 5,
    cache_hit_rate: 41.67,
    estimated_usd_saved: 0.11,
    gross_tokens_saved: 40000,
    ccr_retrieved_tokens: 2000,
    ccr_retrieve_calls: 3,
  },
  session: {
    requests: 3,
    raw_tokens: 10000,
    compressed_tokens: 1500,
    tokens_saved: 8500,
    savings_percent: 85.0,
    cache_hits: 1,
    cache_hit_rate: 33.33,
    estimated_usd_saved: 0.03,
    gross_tokens_saved: 8500,
    ccr_retrieved_tokens: 0,
    ccr_retrieve_calls: 0,
  },
  agents: [{ agent: 'Orion', requests: 3, tokens_saved: 8500, savings_percent: 85.0, cache_hits: 1 }],
  models: [{ model: 'gemini-2.5-pro', requests: 12, tokens_saved: 38000, savings_usd: 0.11, savings_percent: 76.0 }],
  categories: [{ category: 'read', requests: 6, tokens_saved: 20000, savings_percent: 85.0 }],
  features: [
    {
      feature: 'read:signatures',
      category: 'read',
      requests: 6,
      raw_tokens: 24000,
      compressed_tokens: 4000,
      tokens_saved: 20000,
      savings_percent: 83.3,
      cache_hits: 2,
      avg_overhead_ms: 1.2,
    },
  ],
  discovery: {
    scanned_commands: 20,
    already_optimized: 18,
    missed_commands: 2,
    estimated_missed_tokens: 1800,
    top_candidates: [{ command: 'cargo test', count: 2, estimated_missed_tokens: 1800 }],
  },
  audit: {
    total_files: 5,
    total_tokens: 14200,
    wasted_tokens: 1650,
    duplicate_blocks: 1,
    stale_blocks: 1,
    oversized_files: 0,
    findings: [
      {
        kind: 'stale_tool_rules',
        agent: 'gemini',
        path: 'C:/Users/demo/.gemini/GEMINI.md',
        label: 'Tool Mapping',
        wasted_tokens: 1650,
        fixable: true,
        detail: 'References unregistered ctx_* tools',
      },
    ],
  },
  recent_sparkline: [500, 1200, 3000],
  avg_overhead_ms: 2.5,
  ccr_entries: 4,
  ccr_retrieve_calls: 3,
  ccr_retrieve_tokens: 2000,
  shared_entries: 1,
  read_records: 8,
  kv_sessions: 2,
  kv_prefix_hits: 7,
  tool_cache_entries: 5,
  quota_preservation: {
    saved_tokens_30d: 38000,
    pro_equivalent_pct: 0.76,
    tier_5x_pct: 0.15,
    tier_20x_pct: 0.04,
  },
});

describe('ContextTab', () => {
  it('renders lifetime net/gross savings, engine health grid, Turn-0 audit, and quota preservation', async () => {
    const load = vi.fn().mockResolvedValue(online);
    render(<ContextTab load={load} intervalMs={0} />);

    expect(await screen.findByText(/Net Savings/i)).toBeInTheDocument();
    expect(screen.getByText('Net')).toBeInTheDocument();
    expect(screen.getByText(`${formatTokenCount(38000)} tokens`)).toBeInTheDocument();
    expect(
      screen.getByText(`Gross ${formatTokenCount(40000)} − CCR ${formatTokenCount(2000)}`)
    ).toBeInTheDocument();

    expect(screen.getByText(/Engine Health/i)).toBeInTheDocument();
    expect(screen.getByText('Real Cache')).toBeInTheDocument();
    expect(screen.getByText('KV Prefix Hits')).toBeInTheDocument();
    expect(screen.getByText('CCR FTS5')).toBeInTheDocument();
    expect(screen.getByText('Tool Cache')).toBeInTheDocument();
    expect(screen.getByText('2 sessions')).toBeInTheDocument();
    expect(screen.getByText('3 queries')).toBeInTheDocument();

    expect(screen.getByText('Turn-0 Audit')).toBeInTheDocument();
    expect(screen.getByText('kite ctx audit --fix')).toBeInTheDocument();

    expect(screen.getByText('Orion')).toBeInTheDocument();
    expect(screen.getByText('gemini-2.5-pro')).toBeInTheDocument();
    expect(screen.getByText(/By Feature/i)).toBeInTheDocument();
    expect(screen.getByText(/Read · Signatures/i)).toBeInTheDocument();
    expect(screen.getByText(/Interception Audit/i)).toBeInTheDocument();
    expect(screen.getByText(/↳ cargo test/i)).toBeInTheDocument();
    expect(screen.getByText(/kite-ctx v0.2.0/i)).toBeInTheDocument();
    expect(load).toHaveBeenCalled();
  });

  it('renders Empirical Session Health card with multimodal >=180k guidance', async () => {
    if (online.status !== 'online') {
      throw new Error('Expected online fixture');
    }
    const withBench = {
      status: 'online' as const,
      view: {
        ...online.view,
        lifetime: { ...online.view.lifetime, weightedUsdSaved: 0.03 },
        benchmark: {
          sessions: 15,
          llmTurns: 881,
          logicalOps: 2084,
          turnsPer10LogicalOps: 4.23,
          avgBatchPacking: 1.85,
          effectiveTps: 48.3,
          avgContextTokens: 238474,
          turn1MedianTokens: 33745,
          turnsGe150kPct: 71.1,
          multimodal180kTurns: 454,
          avgCacheHitRate: 82.6,
          prefixAlignmentPct: 94.2,
          topCacheMissCause: 'plan_mode_switch',
          totalCacheMisses: 99,
          sustainedCollapseRuns: 4,
          weightedBillableQuotaPerOp: 15387,
        },
      },
    };
    render(<ContextTab load={vi.fn().mockResolvedValue(withBench)} intervalMs={0} />);
    expect(await screen.findByText(/Empirical Session Health \(15 recent\)/i)).toBeInTheDocument();
    expect(screen.getByText(formatPercent(82.6))).toBeInTheDocument();
    expect(screen.getByText('4.23')).toBeInTheDocument();
    expect(screen.getByText('454 turns')).toBeInTheDocument();
    expect(screen.getByText('kite ctx benchmark')).toBeInTheDocument();
  });

  it('refreshes metrics with onRefresh when Refresh is clicked and supports reset', async () => {
    const user = userEvent.setup();
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'offline', message: 'No records.' })
      .mockResolvedValue(online);
    const onRefresh = vi.fn().mockResolvedValue(online);
    const onReset = vi.fn().mockResolvedValue(true);

    render(<ContextTab load={load} onRefresh={onRefresh} onReset={onReset} intervalMs={0} />);
    expect(await screen.findByText('No records.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/Net Savings/i)).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('renders Browser Economics and saves Model Pricing configuration', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') {
      throw new Error('Expected online fixture');
    }
    const withBrowserEconomics = {
      status: 'online' as const,
      view: {
        ...online.view,
        browserCost: {
          lifetime: {
            runs: 2,
            actionCount: 9,
            rawTokens: 32000,
            deliveredTokens: 4200,
            tokensSaved: 27800,
            savingsPercent: 86.9,
            screenshotCount: 2,
            screenshotDedupHits: 1,
            recipeReplays: 3,
            axStubs: 2,
            axDiffs: 2,
            chromeStrips: 4,
            baselineUsd: 0.125,
            actualUsd: 0.015,
            savedUsd: 0.11,
            costReductionPct: 88.0,
          },
          session: {
            runs: 1,
            actionCount: 4,
            rawTokens: 12000,
            deliveredTokens: 1500,
            tokensSaved: 10500,
            savingsPercent: 87.5,
            screenshotCount: 1,
            screenshotDedupHits: 1,
            recipeReplays: 1,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 2,
            baselineUsd: 0.045,
            actualUsd: 0.005,
            savedUsd: 0.04,
            costReductionPct: 88.9,
          },
          recentRuns: [
            {
              sessionId: 'sess-e2e-1',
              agent: 'browser-agent',
              provider: 'antigravity',
              model: 'gemini-3-flash',
              lastOrigin: 'http://127.0.0.1:4173',
              actionCount: 4,
              rawTokens: 12000,
              deliveredTokens: 1500,
              tokensSaved: 10500,
              screenshotCount: 1,
              screenshotDedupHits: 1,
              recipeReplays: 1,
              axStubs: 1,
              axDiffs: 1,
              chromeStrips: 2,
              baselineUsd: 0.045,
              actualUsd: 0.005,
              savedUsd: 0.04,
              costReductionPct: 88.9,
              startedAt: 100,
              updatedAt: 200,
            },
          ],
          pricing: [
            {
              modelPattern: 'flash',
              inputUsdPer1m: 0.3,
              cachedInputUsdPer1m: 0.03,
              outputUsdPer1m: 1.2,
              imageTokensPerShot: 800,
              updatedAt: 100,
            },
          ],
        },
      },
    };
    const load = vi.fn().mockResolvedValue(withBrowserEconomics);
    const onRefresh = vi.fn().mockResolvedValue(withBrowserEconomics);
    const onSaveModelPricing = vi.fn().mockResolvedValue({ ok: true });

    render(
      <ContextTab
        load={load}
        onRefresh={onRefresh}
        onSaveModelPricing={onSaveModelPricing}
        intervalMs={0}
      />
    );

    expect(await screen.findByTestId('ctx-browser-economics')).toBeInTheDocument();
    expect(screen.getByText(/9 ops · 2 diffs · 2 stubs · 3 replays · 1 dedups/)).toBeInTheDocument();
    expect(screen.getByTestId('ctx-model-pricing')).toBeInTheDocument();

    await user.click(screen.getByTestId('ctx-pricing-preset-flash'));
    const inputUsdEl = screen.getByTestId('ctx-pricing-input-usd') as HTMLInputElement;
    await user.clear(inputUsdEl);
    await user.type(inputUsdEl, '0.25');

    await user.click(screen.getByTestId('ctx-save-pricing-btn'));

    expect(onSaveModelPricing).toHaveBeenCalledWith({
      modelPattern: 'flash',
      inputUsdPer1m: 0.25,
      cachedInputUsdPer1m: 0.03,
      outputUsdPer1m: 1.2,
      imageTokensPerShot: 800,
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Saved pricing for "flash"./)).toBeInTheDocument();
  });

  it('switches ContextTab and BrowserEconomicsSection labels live between English and Spanish', async () => {
    resetAppLocaleForTests('en');
    try {
      const load = vi.fn().mockResolvedValue(online);
      render(<ContextTab load={load} intervalMs={0} />);

      expect(await screen.findByText('Net Savings')).toBeInTheDocument();
      expect(screen.getByText('Engine Health')).toBeInTheDocument();
      expect(screen.getByText('Browser Economics')).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Ahorro neto')).toBeInTheDocument();
      expect(screen.getByText('Salud del motor')).toBeInTheDocument();
      expect(screen.getByText('Economía del navegador')).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });
});
