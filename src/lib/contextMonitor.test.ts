import { describe, expect, it, vi } from 'vitest';
import {
  combineQaCostSummaries,
  formatContextFeatureLabel,
  formatUsdCompact,
  parseContextMonitorEnvelope,
  refreshContextMonitor,
} from './contextMonitor';
import * as ipc from './ipc';

const fixture = {
  ok: true,
  engine_version: '0.2.0',
  active_session_id: 'sess-99',
  lifetime: {
    requests: 25,
    raw_tokens: 100000,
    compressed_tokens: 18000,
    tokens_saved: 79000,
    savings_percent: 79.0,
    cache_hits: 9,
    cache_hit_rate: 36.0,
    estimated_usd_saved: 0.24,
    gross_tokens_saved: 82000,
    ccr_retrieved_tokens: 3000,
    ccr_retrieve_calls: 2,
  },
  session: {
    requests: 4,
    raw_tokens: 20000,
    compressed_tokens: 2500,
    tokens_saved: 17500,
    savings_percent: 87.5,
    cache_hits: 2,
    cache_hit_rate: 50.0,
    estimated_usd_saved: 0.05,
    gross_tokens_saved: 17500,
    ccr_retrieved_tokens: 0,
    ccr_retrieve_calls: 0,
  },
  agents: [
    { agent: 'Orion', requests: 4, tokens_saved: 17500, savings_percent: 87.5, cache_hits: 2 },
  ],
  models: [
    { model: 'gemini-2.5-pro', requests: 15, tokens_saved: 60000, savings_usd: 0.18, savings_percent: 80.0 },
  ],
  categories: [
    { category: 'exec', requests: 10, tokens_saved: 50000, savings_percent: 88.0 },
  ],
  features: [
    {
      feature: 'read:signatures',
      category: 'read',
      requests: 8,
      raw_tokens: 18000,
      compressed_tokens: 2200,
      tokens_saved: 15800,
      savings_percent: 87.8,
      cache_hits: 3,
      avg_overhead_ms: 1.5,
    },
  ],
  discovery: {
    scanned_commands: 42,
    already_optimized: 38,
    missed_commands: 4,
    estimated_missed_tokens: 3400,
    top_candidates: [
      { command: 'cargo test', count: 3, estimated_missed_tokens: 2800 },
    ],
  },
  audit: {
    total_files: 6,
    total_tokens: 18400,
    wasted_tokens: 2200,
    duplicate_blocks: 1,
    stale_blocks: 1,
    oversized_files: 1,
    findings: [
      {
        kind: 'stale_tool_rules',
        agent: 'gemini',
        path: 'C:/Users/demo/.gemini/GEMINI.md',
        label: 'Tool Mapping',
        wasted_tokens: 1400,
        fixable: true,
        detail: 'References unregistered ctx_* MCP tools',
      },
    ],
  },
  recent_sparkline: [400, 1200, 3500],
  avg_overhead_ms: 3.2,
  ccr_entries: 6,
  ccr_retrieve_calls: 2,
  ccr_retrieve_tokens: 3000,
  shared_entries: 2,
  read_records: 14,
  kv_sessions: 3,
  kv_prefix_hits: 11,
  tool_cache_entries: 5,
  quota_preservation: {
    saved_tokens_30d: 79000,
    pro_equivalent_pct: 1.58,
    tier_5x_pct: 0.32,
    tier_20x_pct: 0.08,
  },
};

describe('parseContextMonitorEnvelope', () => {
  it('parses lifetime net/gross savings, engine health, audit, and quota preservation', () => {
    const state = parseContextMonitorEnvelope(fixture);
    expect(state.status).toBe('online');
    if (state.status !== 'online') return;

    expect(state.view.engineVersion).toBe('0.2.0');
    expect(state.view.lifetime.tokensSaved).toBe(79000);
    expect(state.view.lifetime.grossTokensSaved).toBe(82000);
    expect(state.view.lifetime.ccrRetrievedTokens).toBe(3000);
    expect(state.view.lifetime.ccrRetrieveCalls).toBe(2);
    expect(state.view.lifetime.cacheHitRate).toBe(36.0);
    expect(state.view.session.savingsPercent).toBe(87.5);
    expect(state.view.agents[0]).toMatchObject({ agent: 'Orion', cacheHits: 2 });
    expect(state.view.models[0]).toMatchObject({ model: 'gemini-2.5-pro', tokensSaved: 60000 });
    expect(state.view.categories[0]).toMatchObject({ category: 'exec', tokensSaved: 50000 });
    expect(state.view.features[0]).toMatchObject({
      feature: 'read:signatures',
      tokensSaved: 15800,
      cacheHits: 3,
    });
    expect(state.view.sparkline).toEqual([400, 1200, 3500]);
    expect(state.view.ccrEntries).toBe(6);
    expect(state.view.ccrRetrieveCalls).toBe(2);
    expect(state.view.ccrRetrieveTokens).toBe(3000);
    expect(state.view.kvSessions).toBe(3);
    expect(state.view.kvPrefixHits).toBe(11);
    expect(state.view.toolCacheEntries).toBe(5);
    expect(state.view.audit).toMatchObject({
      totalFiles: 6,
      totalTokens: 18400,
      wastedTokens: 2200,
      duplicateBlocks: 1,
      staleBlocks: 1,
      oversizedFiles: 1,
    });
    expect(state.view.audit.findings[0]).toMatchObject({
      kind: 'stale_tool_rules',
      agent: 'gemini',
      wastedTokens: 1400,
      fixable: true,
    });
    expect(state.view.quotaPreservation.proEquivalentPct).toBeCloseTo(1.58);
    expect(state.view.discovery).toMatchObject({
      scannedCommands: 42,
      alreadyOptimized: 38,
      missedCommands: 4,
      estimatedMissedTokens: 3400,
    });
    expect(state.view.discovery.topCandidates[0]).toMatchObject({
      command: 'cargo test',
      count: 3,
      estimatedMissedTokens: 2800,
    });
    expect(formatContextFeatureLabel('mcp:context7')).toBe('MCP Proxy · context7');
    expect(formatContextFeatureLabel('runtime:thread_history')).toBe('Runtime · Thread history');
    expect(formatContextFeatureLabel('exec:json_crusher')).toBe('JSON Crusher · CLI');
    expect(formatContextFeatureLabel('cache:git log')).toBe('Command cache · git log');
  });

  it('parses cache-weighted USD and empirical benchmark telemetry', () => {
    const state = parseContextMonitorEnvelope({
      ...fixture,
      lifetime: {
        ...fixture.lifetime,
        weighted_usd_saved: 0.067,
      },
      benchmark: {
        sessions: 15,
        llm_turns: 881,
        logical_ops: 2084,
        turns_per_10_logical_ops: 4.23,
        avg_batch_packing: 1.85,
        effective_tps: 48.3,
        avg_context_tokens: 238474,
        turn1_median_tokens: 33745,
        turns_ge_150k_pct: 71.1,
        multimodal_180k_turns: 454,
        avg_cache_hit_rate: 82.6,
        prefix_alignment_pct: 94.2,
        top_cache_miss_cause: 'plan_mode_switch',
        cache_misses: {
          total_misses: 99,
          sustained_collapse_runs: 4,
        },
        weighted_billable_quota_per_op: 15387,
      },
    });
    expect(state.status).toBe('online');
    if (state.status !== 'online') return;
    expect(state.view.lifetime.weightedUsdSaved).toBeCloseTo(0.067);
    expect(state.view.benchmark).toMatchObject({
      sessions: 15,
      turnsPer10LogicalOps: 4.23,
      multimodal180kTurns: 454,
      avgCacheHitRate: 82.6,
      topCacheMissCause: 'plan_mode_switch',
      totalCacheMisses: 99,
      sustainedCollapseRuns: 4,
    });
    expect(formatContextFeatureLabel('kite_batch_search')).toBe('Batched Search (MCP/CLI)');
    expect(formatContextFeatureLabel('kite_run_checks')).toBe('Parallel Checks (MCP/CLI)');
  });

  it('defaults v0.2 fields safely when older envelopes omit them', () => {
    const legacy = {
      ok: true,
      engine_version: '0.1.0',
      lifetime: {
        requests: 5,
        raw_tokens: 10000,
        compressed_tokens: 2000,
        tokens_saved: 8000,
        savings_percent: 80,
        cache_hits: 1,
        cache_hit_rate: 20,
        estimated_usd_saved: 0.02,
      },
      session: {},
    };
    const state = parseContextMonitorEnvelope(legacy);
    expect(state.status).toBe('online');
    if (state.status !== 'online') return;

    expect(state.view.lifetime.grossTokensSaved).toBe(8000);
    expect(state.view.lifetime.ccrRetrievedTokens).toBe(0);
    expect(state.view.kvSessions).toBe(0);
    expect(state.view.kvPrefixHits).toBe(0);
    expect(state.view.toolCacheEntries).toBe(0);
    expect(state.view.audit.totalFiles).toBe(0);
    expect(state.view.audit.findings).toEqual([]);
    expect(state.view.browserCost?.lifetime.actualUsd).toBe(0);
    expect(state.view.browserCost?.recentRuns).toEqual([]);
  });

  it('parses parameterized browserCost runs, pricing profiles, and compact USD formatting', () => {
    const withCost = {
      ...fixture,
      browser_cost: {
        lifetime: {
          runs: 2,
          actionCount: 7,
          rawTokens: 20000,
          deliveredTokens: 3200,
          tokensSaved: 16800,
          savingsPercent: 84.0,
          screenshotCount: 1,
          screenshotDedupHits: 1,
          recipeReplays: 2,
          axStubs: 2,
          axDiffs: 2,
          chromeStrips: 3,
          baselineUsd: 0.064,
          actualUsd: 0.0085,
          savedUsd: 0.0555,
          costReductionPct: 86.7,
        },
        session: {
          runs: 1,
          actionCount: 4,
          rawTokens: 12000,
          deliveredTokens: 1800,
          tokensSaved: 10200,
          savingsPercent: 85.0,
          screenshotCount: 1,
          screenshotDedupHits: 0,
          recipeReplays: 1,
          axStubs: 1,
          axDiffs: 1,
          chromeStrips: 2,
          baselineUsd: 0.036,
          actualUsd: 0.0042,
          savedUsd: 0.0318,
          costReductionPct: 88.3,
        },
        recentRuns: [
          {
            sessionId: 'sess-b1',
            agent: 'browser-agent',
            provider: 'antigravity',
            model: 'gemini-3-flash',
            lastOrigin: 'http://localhost:5173',
            actionCount: 4,
            rawTokens: 12000,
            deliveredTokens: 1800,
            tokensSaved: 10200,
            screenshotCount: 1,
            screenshotDedupHits: 0,
            recipeReplays: 1,
            axStubs: 1,
            axDiffs: 1,
            chromeStrips: 2,
            baselineUsd: 0.036,
            actualUsd: 0.0042,
            savedUsd: 0.0318,
            costReductionPct: 88.3,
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
    };
    const parsed = parseContextMonitorEnvelope(withCost);
    expect(parsed.status).toBe('online');
    if (parsed.status !== 'online') return;
    expect(parsed.view.browserCost?.lifetime.actualUsd).toBeCloseTo(0.0085);
    expect(parsed.view.browserCost?.session.recipeReplays).toBe(1);
    expect(parsed.view.browserCost?.recentRuns[0].model).toBe('gemini-3-flash');
    expect(parsed.view.browserCost?.pricing[0].imageTokensPerShot).toBe(800);
    expect(formatUsdCompact(0.0042)).toBe('$0.0042');
    expect(formatUsdCompact(0)).toBe('$0.00');
  });

  it('invokes refresh_context_monitor when refreshContextMonitor runs in Tauri', async () => {
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue(fixture);

    try {
      const state = await refreshContextMonitor();
      expect(invokeSpy).toHaveBeenCalledWith('refresh_context_monitor');
      expect(state.status).toBe('online');
    } finally {
      isTauriSpy.mockRestore();
      invokeSpy.mockRestore();
    }
  });

  it('parses android_cost and combines Browser + Android QA metrics cleanly', () => {
    const withBoth = {
      ...fixture,
      browser_cost: {
        lifetime: {
          runs: 1,
          action_count: 5,
          raw_tokens: 20000,
          delivered_tokens: 4000,
          tokens_saved: 16000,
          baseline_usd: 0.10,
          actual_usd: 0.02,
          saved_usd: 0.08,
          ax_diffs: 2,
          ax_stubs: 1,
          recipe_replays: 1,
          screenshot_dedup_hits: 1,
        },
        session: {
          runs: 1,
          action_count: 5,
          raw_tokens: 20000,
          delivered_tokens: 4000,
          tokens_saved: 16000,
          baseline_usd: 0.10,
          actual_usd: 0.02,
          saved_usd: 0.08,
        },
        recent_runs: [
          {
            session_id: 'browser-1',
            agent: 'browser-agent',
            model: 'gemini-3-flash',
            last_origin: 'http://localhost:5173',
            action_count: 5,
            raw_tokens: 20000,
            delivered_tokens: 4000,
            tokens_saved: 16000,
            baseline_usd: 0.10,
            actual_usd: 0.02,
            saved_usd: 0.08,
            updated_at: 100,
          },
        ],
      },
      android_cost: {
        lifetime: {
          runs: 2,
          action_count: 10,
          raw_tokens: 30000,
          delivered_tokens: 6000,
          tokens_saved: 24000,
          baseline_usd: 0.20,
          actual_usd: 0.04,
          saved_usd: 0.16,
          ax_diffs: 3,
          ax_stubs: 2,
          recipe_replays: 2,
          screenshot_dedup_hits: 3,
        },
        session: {
          runs: 1,
          action_count: 4,
          raw_tokens: 10000,
          delivered_tokens: 2000,
          tokens_saved: 8000,
          baseline_usd: 0.05,
          actual_usd: 0.01,
          saved_usd: 0.04,
        },
        recent_runs: [
          {
            session_id: 'android-1',
            agent: 'android-agent',
            model: 'gemini-3-flash',
            last_origin: 'emulator-5554',
            action_count: 10,
            raw_tokens: 30000,
            delivered_tokens: 6000,
            tokens_saved: 24000,
            baseline_usd: 0.20,
            actual_usd: 0.04,
            saved_usd: 0.16,
            updated_at: 250,
          },
        ],
      },
    };

    const parsed = parseContextMonitorEnvelope(withBoth);
    expect(parsed.status).toBe('online');
    if (parsed.status !== 'online') return;

    expect(parsed.view.androidCost).toBeDefined();
    expect(parsed.view.androidCost?.lifetime.runs).toBe(2);
    expect(parsed.view.androidCost?.lifetime.actualUsd).toBeCloseTo(0.04);

    const combined = combineQaCostSummaries(parsed.view.browserCost, parsed.view.androidCost);
    expect(combined.lifetime.runs).toBe(3);
    expect(combined.lifetime.actionCount).toBe(15);
    expect(combined.lifetime.tokensSaved).toBe(40000);
    expect(combined.lifetime.savingsPercent).toBeCloseTo(80);
    expect(combined.lifetime.actualUsd).toBeCloseTo(0.06);
    expect(combined.lifetime.baselineUsd).toBeCloseTo(0.30);
    expect(combined.lifetime.savedUsd).toBeCloseTo(0.24);
    expect(combined.lifetime.costReductionPct).toBeCloseTo(80);
    expect(combined.lifetime.axDiffs).toBe(5);
    expect(combined.lifetime.axStubs).toBe(3);
    expect(combined.lifetime.recipeReplays).toBe(3);
    expect(combined.lifetime.screenshotDedupHits).toBe(4);
    expect(combined.session.actualUsd).toBeCloseTo(0.03);
    expect(combined.session.savedUsd).toBeCloseTo(0.12);
    expect(combined.recentRuns.map((r) => r.sessionId)).toEqual(['android-1', 'browser-1']);
  });

  it('parses cross-session economy summary and effective/overhead totals with safe defaults', () => {
    const withEconomy = {
      ...fixture,
      lifetime: {
        ...fixture.lifetime,
        effective_tokens: 18500,
        mechanism_overhead_tokens: 1200,
        mechanism_overhead_frac: 0.06,
        fallback_priced_sessions: 2,
        overhead_by_kind: { proposer: 800, loop_judge: 400 },
      },
      session: {
        ...fixture.session,
        effective_tokens: 4200,
        mechanism_overhead_tokens: 300,
        mechanism_overhead_frac: 0.07,
        overhead_by_kind: { loop_judge: 300 },
      },
      economy: {
        activeEnvFacts: 3,
        candidateEnvFacts: 1,
        prunedToolsCount: 4,
        pendingPruneCount: 2,
        loopNudges: 1,
        loopAborts: 0,
        fallbackPricedSessions: 2,
      },
    };
    const state = parseContextMonitorEnvelope(withEconomy);
    expect(state.status).toBe('online');
    if (state.status !== 'online') return;
    expect(state.view.lifetime.effectiveTokens).toBe(18500);
    expect(state.view.lifetime.mechanismOverheadTokens).toBe(1200);
    expect(state.view.lifetime.mechanismOverheadFrac).toBeCloseTo(0.06);
    expect(state.view.lifetime.fallbackPricedSessions).toBe(2);
    expect(state.view.lifetime.overheadByKind).toEqual({ proposer: 800, loop_judge: 400 });
    expect(state.view.economy).toEqual({
      activeEnvFacts: 3,
      candidateEnvFacts: 1,
      prunedToolsCount: 4,
      pendingPruneCount: 2,
      loopNudges: 1,
      loopAborts: 0,
      fallbackPricedSessions: 2,
    });
  });

  it('parses Grand Ledger cacheLedger summary when present and omits when absent', () => {
    const withoutLedger = parseContextMonitorEnvelope(fixture);
    expect(withoutLedger.status).toBe('online');
    if (withoutLedger.status !== 'online') return;
    expect(withoutLedger.view.cacheLedger).toBeUndefined();

    const withLedger = parseContextMonitorEnvelope({
      ...fixture,
      cacheLedger: {
        requests: 14,
        inputTokens: 120000,
        cachedTokens: 96000,
        cacheHitPct: 80.0,
        newContentTokens: 18000,
        compRepayTokens: 4500,
        ttlRepayTokens: 1500,
        residual: 0,
        foldCount: 4,
        foldsPaidBack: 3,
        foldPaybackRatio: 0.75,
        topAttributionCause: 'provider_ttl',
      },
    });
    expect(withLedger.status).toBe('online');
    if (withLedger.status !== 'online') return;
    expect(withLedger.view.cacheLedger).toEqual({
      requests: 14,
      inputTokens: 120000,
      cachedTokens: 96000,
      cacheHitPct: 80.0,
      newContentTokens: 18000,
      compRepayTokens: 4500,
      ttlRepayTokens: 1500,
      residual: 0,
      foldCount: 4,
      foldsPaidBack: 3,
      foldPaybackRatio: 0.75,
      topAttributionCause: 'provider_ttl',
    });
  });

  it('parses quotaEconomy summary when present and omits when absent', () => {
    const withoutQe = parseContextMonitorEnvelope(fixture);
    expect(withoutQe.status).toBe('online');
    if (withoutQe.status !== 'online') return;
    expect(withoutQe.view.quotaEconomy).toBeUndefined();

    const withQe = parseContextMonitorEnvelope({
      ...fixture,
      quotaEconomy: {
        cacheHitPct: 91.4,
        subagentSharePct: 18.2,
        avgTurnsPerSubagent: 2.6,
        highEffortSharePct: 12.5,
        turnCount: 42,
        duplicateRulesCount: 2,
      },
    });
    expect(withQe.status).toBe('online');
    if (withQe.status !== 'online') return;
    expect(withQe.view.quotaEconomy).toEqual({
      cacheHitPct: 91.4,
      subagentSharePct: 18.2,
      avgTurnsPerSubagent: 2.6,
      highEffortSharePct: 12.5,
      turnCount: 42,
      duplicateRulesCount: 2,
    });
  });

  it('parses v1Engine telemetry cleanly when present and omits when absent', () => {
    const withoutV1 = parseContextMonitorEnvelope(fixture);
    expect(withoutV1.status).toBe('online');
    if (withoutV1.status !== 'online') return;
    expect(withoutV1.view.v1Engine).toBeUndefined();

    const withV1 = parseContextMonitorEnvelope({
      ...fixture,
      engine_version: '1.0.0',
      v1Engine: {
        daemon: {
          online: true,
          pid: 4210,
          version: '1.0.0',
          uptimeSecs: 3720,
          requestsServed: 128,
          watchedRoots: 2,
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
          snapshotsOnDisk: 2,
          filesIndexed: 3806,
          symbolsIndexed: 59490,
          edgesIndexed: 142100,
          diskBytes: 17_595_000,
          ramBytes: 25_680_000,
          incrementalUpdates: 14,
          epistemicTrackedSymbols: 420,
          epistemicSessions: 6,
        },
        speculative: {
          hermeticHits: 18,
          hermeticMisses: 12,
          hermeticShadowHits: 7,
          hermeticHitRatePct: 60.0,
          hermeticPersistedEntries: 35,
          shadowEnabled: true,
          shadowScheduled: 21,
          shadowCompleted: 19,
          shadowCacheWrites: 14,
          shadowDiagnosticsDelivered: 3,
          singleflightExecutions: 10,
          singleflightCoalesced: 24,
          singleflightWaitMsSaved: 18500,
        },
        kvPlane: {
          swarmCohorts: 2,
          swarmTurn1Hits: 10,
          swarmTurn1Misses: 0,
          swarmAvgTurn1HitPct: 99.4,
          freeRideFolds: 4,
          totalFolds: 4,
          compRepayTokens: 0,
          ttlRepayTokens: 1200,
          wireProxyLoopbackReady: true,
          wireProxyProviders: 3,
        },
      },
    });
    expect(withV1.status).toBe('online');
    if (withV1.status !== 'online') return;
    expect(withV1.view.engineVersion).toBe('1.0.0');
    expect(withV1.view.v1Engine?.daemon.online).toBe(true);
    expect(withV1.view.v1Engine?.daemon.pid).toBe(4210);
    expect(withV1.view.v1Engine?.storage.splitActive).toBe(true);
    expect(withV1.view.v1Engine?.graph.symbolsIndexed).toBe(59490);
    expect(withV1.view.v1Engine?.speculative.hermeticHitRatePct).toBe(60.0);
    expect(withV1.view.v1Engine?.kvPlane.swarmAvgTurn1HitPct).toBe(99.4);
  });

  it('returns offline state when payload is missing or unsuccessful', () => {
    expect(parseContextMonitorEnvelope(null).status).toBe('offline');
    expect(parseContextMonitorEnvelope({ ok: false, error: 'db' }).status).toBe('offline');
  });
});
