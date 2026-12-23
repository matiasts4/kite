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
  it('renders compact 3-block layout with Hero, Engine Health 2x2, actionable badges, and segmented tabs', async () => {
    const user = userEvent.setup();
    const load = vi.fn().mockResolvedValue(online);
    render(<ContextTab load={load} intervalMs={0} />);

    expect(await screen.findByText(/Net Savings/i)).toBeInTheDocument();
    expect(screen.getByText('Net')).toBeInTheDocument();
    expect(screen.getByText(`${formatTokenCount(38000)} tokens`)).toBeInTheDocument();
    expect(
      screen.getByText(`Gross ${formatTokenCount(40000)} − CCR ${formatTokenCount(2000)}`)
    ).toBeInTheDocument();

    expect(screen.getByTestId('ctx-live-indicator')).toHaveTextContent(/Live/i);
    expect(screen.getByText(/Engine Health/i)).toBeInTheDocument();
    expect(screen.getByText('Real Cache')).toBeInTheDocument();
    expect(screen.getByText('KV Prefix Hits')).toBeInTheDocument();
    expect(screen.getByText('CCR FTS5')).toBeInTheDocument();
    expect(screen.getByText('Tool Cache')).toBeInTheDocument();
    expect(screen.getByText('2 sessions')).toBeInTheDocument();
    expect(screen.getByText('3 queries')).toBeInTheDocument();
    expect(screen.getByText(/kite-ctx v0.2.0/i)).toBeInTheDocument();

    // Default segmented tab is Session
    expect(screen.getByTestId('ctx-panel-session')).toBeInTheDocument();
    expect(screen.getByText(/Read · Signatures/i)).toBeInTheDocument();

    // Switch to Models & Agents
    await user.click(screen.getByRole('tab', { name: 'Models & Agents' }));
    expect(screen.getByTestId('ctx-panel-models')).toBeInTheDocument();
    expect(screen.getByText('Orion')).toBeInTheDocument();
    expect(screen.getByText('gemini-2.5-pro')).toBeInTheDocument();

    // Switch to Audits & QA
    await user.click(screen.getByRole('tab', { name: 'Audits & QA' }));
    expect(screen.getByTestId('ctx-panel-audits')).toBeInTheDocument();
    expect(screen.getByText('Turn-0 Audit')).toBeInTheDocument();
    expect(screen.getByText('kite ctx audit --fix')).toBeInTheDocument();
    expect(screen.getByText(/Interception Audit/i)).toBeInTheDocument();
    expect(screen.getByText(/↳ cargo test/i)).toBeInTheDocument();
    expect(load).toHaveBeenCalled();
  });

  it('caps lists at 4 rows and toggles Show all / Show less', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const manyFeatures = Array.from({ length: 6 }, (_, i) => ({
      feature: `exec:tool-${i + 1}`,
      category: 'exec',
      requests: i + 1,
      raw_tokens: 1000,
      compressed_tokens: 200,
      rawTokens: 1000,
      compressedTokens: 200,
      tokensSaved: 800,
      savingsPercent: 80,
      cacheHits: 0,
      avgOverheadMs: 1,
    }));

    const withMany = {
      status: 'online' as const,
      view: {
        ...online.view,
        features: manyFeatures,
      },
    };

    render(<ContextTab load={vi.fn().mockResolvedValue(withMany)} intervalMs={0} />);

    expect(await screen.findByText('CLI Filter · tool-1')).toBeInTheDocument();
    expect(screen.getByText('CLI Filter · tool-4')).toBeInTheDocument();
    expect(screen.queryByText('CLI Filter · tool-5')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all (6)' }));
    expect(screen.getByText('CLI Filter · tool-5')).toBeInTheDocument();
    expect(screen.getByText('CLI Filter · tool-6')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('CLI Filter · tool-5')).not.toBeInTheDocument();
  });

  it('clicking an actionable badge jumps directly to Audits & QA', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withBench = {
      status: 'online' as const,
      view: {
        ...online.view,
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
    const mediaBadge = await screen.findByTestId('ctx-badge-media180k');
    expect(screen.getByTestId('ctx-badge-turn0')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-badge-missed')).toBeInTheDocument();

    await user.click(mediaBadge);

    expect(screen.getByTestId('ctx-panel-audits')).toBeInTheDocument();
    expect(screen.getByText(/Empirical Session Health \(15 recent\)/i)).toBeInTheDocument();
    expect(screen.getByText(formatPercent(82.6))).toBeInTheDocument();
    expect(screen.getByText('454 turns')).toBeInTheDocument();
    expect(screen.getByText('kite ctx benchmark')).toBeInTheDocument();
  });

  it('renders combined Browser + Android QA economics in Audits & QA without an editable pricing form', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withQa = {
      status: 'online' as const,
      view: {
        ...online.view,
        browserCost: {
          lifetime: {
            runs: 1,
            actionCount: 5,
            rawTokens: 20000,
            deliveredTokens: 3000,
            tokensSaved: 17000,
            savingsPercent: 85,
            screenshotCount: 1,
            screenshotDedupHits: 1,
            recipeReplays: 2,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 2,
            baselineUsd: 0.08,
            actualUsd: 0.01,
            savedUsd: 0.07,
            costReductionPct: 87.5,
          },
          session: {
            runs: 1,
            actionCount: 5,
            rawTokens: 20000,
            deliveredTokens: 3000,
            tokensSaved: 17000,
            savingsPercent: 85,
            screenshotCount: 1,
            screenshotDedupHits: 1,
            recipeReplays: 2,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 2,
            baselineUsd: 0.08,
            actualUsd: 0.01,
            savedUsd: 0.07,
            costReductionPct: 87.5,
          },
          recentRuns: [],
          pricing: [],
        },
        androidCost: {
          lifetime: {
            runs: 1,
            actionCount: 4,
            rawTokens: 12000,
            deliveredTokens: 1500,
            tokensSaved: 10500,
            savingsPercent: 87.5,
            screenshotCount: 1,
            screenshotDedupHits: 2,
            recipeReplays: 1,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 0,
            baselineUsd: 0.04,
            actualUsd: 0.005,
            savedUsd: 0.035,
            costReductionPct: 87.5,
          },
          session: {
            runs: 1,
            actionCount: 4,
            rawTokens: 12000,
            deliveredTokens: 1500,
            tokensSaved: 10500,
            savingsPercent: 87.5,
            screenshotCount: 1,
            screenshotDedupHits: 2,
            recipeReplays: 1,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 0,
            baselineUsd: 0.04,
            actualUsd: 0.005,
            savedUsd: 0.035,
            costReductionPct: 87.5,
          },
          recentRuns: [],
          pricing: [],
        },
      },
    };

    render(<ContextTab load={vi.fn().mockResolvedValue(withQa)} intervalMs={0} />);
    await user.click(await screen.findByRole('tab', { name: 'Audits & QA' }));

    expect(screen.getByTestId('ctx-browser-economics')).toBeInTheDocument();
    expect(screen.getByText(/9 ops · 2 diffs · 2 stubs · 3 replays · 3 dedups/)).toBeInTheDocument();
    expect(screen.getByTestId('ctx-qa-surface-split')).toHaveTextContent(
      'Browser $0.01 · Android $0.0050'
    );
    expect(screen.queryByTestId('ctx-model-pricing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-model-pricing')).not.toBeInTheDocument();
  });

  it('refreshes live when kite:context-monitor-updated fires and supports Refresh/Reset', async () => {
    const user = userEvent.setup();
    const load = vi
      .fn()
      .mockResolvedValueOnce({ status: 'offline', message: 'No records.' })
      .mockResolvedValue(online);
    const onRefresh = vi.fn().mockResolvedValue(online);
    const onReset = vi.fn().mockResolvedValue(true);

    render(<ContextTab load={load} onRefresh={onRefresh} onReset={onReset} intervalMs={0} />);
    expect(await screen.findByText('No records.')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('kite:context-monitor-updated', { detail: { reason: 'ledger' } }));
    });
    expect(await screen.findByText(/Net Savings/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('switches ContextTab and BrowserEconomicsSection labels live between English and Spanish', async () => {
    resetAppLocaleForTests('en');
    const user = userEvent.setup();
    try {
      const load = vi.fn().mockResolvedValue(online);
      render(<ContextTab load={load} intervalMs={0} />);

      expect(await screen.findByText('Net Savings')).toBeInTheDocument();
      expect(screen.getByText('Engine Health')).toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: 'Audits & QA' }));
      expect(screen.getByText('Browser & Android QA Economics')).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Economía de QA (Navegador y Android)')).toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: 'Sesión' }));
      expect(screen.getByText('Ahorro neto')).toBeInTheDocument();
      expect(screen.getByText('Salud del motor')).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('renders mechanism overhead, economy badge, fallback pricing note, and Audits & QA economy summary', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withEconomy = {
      status: 'online' as const,
      view: {
        ...online.view,
        lifetime: {
          ...online.view.lifetime,
          effectiveTokens: 25000,
          mechanismOverheadTokens: 1200,
          mechanismOverheadFrac: 0.05,
          fallbackPricedSessions: 2,
        },
        session: {
          ...online.view.session,
          mechanismOverheadTokens: 400,
          mechanismOverheadFrac: 0.04,
        },
        economy: {
          activeEnvFacts: 3,
          candidateEnvFacts: 1,
          prunedToolsCount: 2,
          pendingPruneCount: 0,
          loopNudges: 1,
          loopAborts: 0,
          fallbackPricedSessions: 2,
        },
      },
    };

    render(<ContextTab load={vi.fn().mockResolvedValue(withEconomy)} intervalMs={0} />);

    const breakdown = await screen.findByTestId('ctx-hero-breakdown');
    expect(breakdown.textContent).toContain('Overhead');
    expect(breakdown.textContent).toContain(formatTokenCount(1200));
    expect(screen.getByText('Mechanism overhead')).toBeInTheDocument();

    const econBadge = screen.getByTestId('ctx-badge-economy');
    await user.click(econBadge);
    expect(screen.getByTestId('ctx-fallback-pricing-note')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Audits & QA' }));
    expect(screen.getByTestId('ctx-economy-summary')).toBeInTheDocument();
    expect(screen.getByText('Cross-Session Economy')).toBeInTheDocument();
  });

  it('renders Grand Ledger KV-Cache metrics inside Session tab when cacheLedger has requests', async () => {
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withLedger = {
      status: 'online' as const,
      view: {
        ...online.view,
        cacheLedger: {
          requests: 8,
          inputTokens: 80000,
          cachedTokens: 64000,
          cacheHitPct: 80.0,
          newContentTokens: 12000,
          compRepayTokens: 3000,
          ttlRepayTokens: 1000,
          residual: 0,
          foldCount: 4,
          foldsPaidBack: 3,
          foldPaybackRatio: 0.75,
          topAttributionCause: 'provider_ttl',
        },
      },
    };

    render(<ContextTab load={vi.fn().mockResolvedValue(withLedger)} intervalMs={0} />);

    const ledger = await screen.findByTestId('ctx-cache-ledger');
    expect(ledger).toBeInTheDocument();
    expect(screen.getByText('KV-Cache Grand Ledger')).toBeInTheDocument();
    expect(screen.getByText('KV Hit %')).toBeInTheDocument();
    expect(screen.getByText('Comp Repay')).toBeInTheDocument();
    expect(screen.getByText('Fold Payback')).toBeInTheDocument();
    expect(screen.getByText('Top Cause')).toBeInTheDocument();
    expect(screen.getByText('provider_ttl')).toBeInTheDocument();
  });

  it('renders Quota Economy (7d) row and hygiene badge in Audits & QA when quotaEconomy is present', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withDup = {
      status: 'online' as const,
      view: {
        ...online.view,
        engineVersion: '1.0.0',
        quotaEconomy: {
          cacheHitPct: 93.2,
          subagentSharePct: 24.5,
          avgTurnsPerSubagent: 2.4,
          highEffortSharePct: 10.0,
          turnCount: 55,
          duplicateRulesCount: 3,
        },
      },
    };

    const { rerender } = render(<ContextTab load={vi.fn().mockResolvedValue(withDup)} intervalMs={0} />);
    expect(await screen.findByText(/kite-ctx v1.0.0/i)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Audits & QA' }));
    const qe = screen.getByTestId('ctx-quota-economy');
    expect(qe).toBeInTheDocument();
    expect(qe).toHaveTextContent('Quota Economy (7d)');
    expect(qe).toHaveTextContent(formatPercent(93.2));
    expect(qe).toHaveTextContent('2.4 t/th');
    expect(qe).toHaveTextContent(formatPercent(24.5));
    expect(qe).toHaveTextContent(formatPercent(10.0));
    expect(screen.getByTestId('ctx-quota-hygiene-badge')).toHaveTextContent('3 dup rules/hooks');

    rerender(
      <ContextTab
        externalState={{
          status: 'online',
          view: {
            ...withDup.view,
            quotaEconomy: { ...withDup.view.quotaEconomy, duplicateRulesCount: 0 },
          },
        }}
        intervalMs={0}
      />
    );
    expect(screen.getByTestId('ctx-quota-hygiene-badge')).toHaveTextContent('Clean');
  });

  it('renders kite-ctx v1.0 daemon status pill and full Engine sub-tab telemetry', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const withV1 = {
      status: 'online' as const,
      view: {
        ...online.view,
        engineVersion: '1.0.0',
        v1Engine: {
          daemon: {
            online: true,
            pid: 9001,
            version: '1.0.0',
            uptimeSecs: 4200,
            requestsServed: 340,
            watchedRoots: 1,
            cachedFiles: 3806,
            endpoint: '\\\\.\\pipe\\kite-ctxd',
          },
          storage: {
            splitActive: true,
            ctxDbBytes: 9_140_000,
            memoryDbBytes: 18_100_000,
          },
          graph: {
            reposLoaded: 1,
            snapshotsOnDisk: 1,
            filesIndexed: 3806,
            symbolsIndexed: 59490,
            edgesIndexed: 142100,
            diskBytes: 17_595_000,
            ramBytes: 25_680_000,
            incrementalUpdates: 9,
            epistemicTrackedSymbols: 312,
            epistemicSessions: 4,
          },
          speculative: {
            hermeticHits: 12,
            hermeticMisses: 8,
            hermeticShadowHits: 5,
            hermeticHitRatePct: 60.0,
            hermeticPersistedEntries: 25,
            shadowEnabled: true,
            shadowScheduled: 15,
            shadowCompleted: 14,
            shadowCacheWrites: 11,
            shadowDiagnosticsDelivered: 2,
            singleflightExecutions: 8,
            singleflightCoalesced: 19,
            singleflightWaitMsSaved: 12400,
          },
          kvPlane: {
            swarmCohorts: 2,
            swarmTurn1Hits: 10,
            swarmTurn1Misses: 0,
            swarmAvgTurn1HitPct: 99.4,
            freeRideFolds: 3,
            totalFolds: 3,
            compRepayTokens: 0,
            ttlRepayTokens: 850,
            wireProxyLoopbackReady: true,
            wireProxyProviders: 3,
          },
        },
      },
    };

    render(<ContextTab externalState={withV1} intervalMs={0} />);
    const daemonPill = screen.getByTestId('ctx-daemon-status-pill');
    expect(daemonPill).toHaveTextContent('kite-ctxd Live');

    await user.click(daemonPill);
    expect(screen.getByTestId('ctx-panel-engine')).toBeInTheDocument();
    expect(screen.getByTestId('ctx-v1-daemon-storage')).toHaveTextContent('Split ctx.db + memory.db active');
    expect(screen.getByTestId('ctx-v1-graph-epistemic')).toHaveTextContent(`${formatTokenCount(59490)} sym`);
    expect(screen.getByTestId('ctx-v1-graph-epistemic')).toHaveTextContent(`${formatTokenCount(312)} symbols`);
    expect(screen.getByTestId('ctx-v1-speculative')).toHaveTextContent(formatPercent(60.0));
    expect(screen.getByTestId('ctx-v1-speculative')).toHaveTextContent('19 coalesced');
    expect(screen.getByTestId('ctx-v1-kv-plane')).toHaveTextContent(formatPercent(99.4));
    expect(screen.getByTestId('ctx-v1-kv-plane')).toHaveTextContent('127.0.0.1 ready');
  });

  it('renders balanced loading, offline (with Check again CTA), and sparse online states', async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn().mockResolvedValue(online);

    const { rerender } = render(
      <ContextTab externalState={{ status: 'loading' }} onRefresh={onRefresh} intervalMs={3000} />
    );
    expect(screen.getByTestId('ctx-state-loading')).toHaveTextContent('3s');

    rerender(
      <ContextTab
        externalState={{ status: 'offline', message: 'Standby until first prompt.' }}
        onRefresh={onRefresh}
        intervalMs={3000}
      />
    );
    const offlineCard = screen.getByTestId('ctx-state-offline');
    expect(offlineCard).toHaveTextContent('Standby until first prompt.');
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    if (online.status !== 'online') throw new Error('Expected online fixture');
    rerender(
      <ContextTab
        externalState={{
          status: 'online',
          view: {
            ...online.view,
            features: [],
            categories: [],
          },
        }}
        onRefresh={onRefresh}
        intervalMs={3000}
      />
    );
    expect(screen.getByText('Raw Input')).toBeInTheDocument();
    expect(screen.getByText('Delivered')).toBeInTheDocument();
  });

  it('mounts the sub-tab rail above panel content, switches all 4 tabs, and resets scrollTop on switch', async () => {
    const user = userEvent.setup();
    if (online.status !== 'online') throw new Error('Expected online fixture');

    const { container } = render(
      <div className="system-resource-popover__scroll" data-testid="mock-scroll">
        <ContextTab externalState={online} intervalMs={0} />
      </div>
    );

    const rail = screen.getByTestId('ctx-subtab-rail');
    const sessionPanel = screen.getByTestId('ctx-panel-session');
    expect(
      Boolean(rail.compareDocumentPosition(sessionPanel) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
    expect(container.querySelector('[data-slot="circular-gauge"]')).not.toBeNull();

    const scrollEl = screen.getByTestId('mock-scroll');
    scrollEl.scrollTop = 180;

    await user.click(screen.getByRole('tab', { name: 'Engine' }));
    expect(screen.getByTestId('ctx-panel-engine')).toBeInTheDocument();
    expect(scrollEl.scrollTop).toBe(0);

    scrollEl.scrollTop = 120;
    await user.click(screen.getByRole('tab', { name: 'Models & Agents' }));
    expect(screen.getByTestId('ctx-panel-models')).toBeInTheDocument();
    expect(scrollEl.scrollTop).toBe(0);

    scrollEl.scrollTop = 90;
    await user.click(screen.getByRole('tab', { name: 'Audits & QA' }));
    expect(screen.getByTestId('ctx-panel-audits')).toBeInTheDocument();
    expect(scrollEl.scrollTop).toBe(0);
    expect(screen.getByTestId('ctx-footer-meta')).toBeInTheDocument();
  });
});
