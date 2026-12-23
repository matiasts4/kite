/**
 * Level 5 — Clean-Room Industry Category Competitive Matrix & Scorecard.
 *
 * STRICT POLICY:
 * - Zero fabricated competitor numbers: every numeric cell comes from either
 *   directly measured host runs (`l1`, `l2`, `l3`, `l4`), the frozen
 *   `v0.6.0-baseline.json`, or is honestly marked `"unmeasured-on-host"`.
 * - Zero external brand names: strictly generic industry categories.
 */

export const UNMEASURED = 'unmeasured-on-host';

export const INDUSTRY_CATEGORIES = [
  'Host Vanilla (No Context Engine)',
  'Shell-Only Output Filters',
  'Static Code-Graph MCPs',
  'Local Proxy / ML Compressors',
  'Passive Memory MCPs',
  'Standalone Build Caches',
];

const CAP_KEYS = [
  'codeGraph', 'shellOutputFilter', 'epistemicSessionDelta', 'hermeticCheckCache',
  'singleflightSwarm', 'kvPrefixCoalescing', 'freeRideCompaction', 'persistentMemory', 'zeroResidualLedger',
];

const caps = (enabled) => Object.fromEntries(CAP_KEYS.map((k) => [k, enabled.includes(k)]));
const numOrUnmeasured = (value) => (Number.isFinite(value) ? Number(value) : UNMEASURED);

const emptyMetrics = () => ({
  coldIndexMs: UNMEASURED,
  incrementalEditP95Ms: UNMEASURED,
  recallAt10: UNMEASURED,
  recallPer1kTokens: UNMEASURED,
  turn2DeltaPct: UNMEASURED,
  replayEffectiveDeltaPct: UNMEASURED,
  replayUsdDeltaPct: UNMEASURED,
  grandLedgerResidual: UNMEASURED,
  l4PassAt1: UNMEASURED,
});

function getScaleList(l1) {
  const scales = l1?.scales || l1?.results;
  if (Array.isArray(scales)) return scales;
  if (scales && typeof scales === 'object') return Object.values(scales).filter(Boolean);
  return [];
}

function getMediumL1(l1) {
  const scales = getScaleList(l1);
  return (
    scales.find((s) => /medium|kite/i.test(String(s?.name || s?.scale || ''))) ||
    scales[0] ||
    null
  );
}

function getSmallL1(l1) {
  const scales = getScaleList(l1);
  return scales.find((s) => /small/i.test(String(s?.name || s?.scale || ''))) || null;
}

function extractV06Metrics(baselineV06) {
  const pre = baselineV06?.pre_odd0_v060 || {};
  const post = baselineV06?.post_odd0_hygiene || {};
  const recent = pre?.recent_10_benchmark || {};
  const marathon = (baselineV06?.deterministic_replay_v060?.workloads || []).find(
    (w) => w.workload === 'marathon_300t',
  );
  return {
    doctorMedianMs: numOrUnmeasured(post?.doctor_wall_ms_median),
    storageDbMb: numOrUnmeasured(post?.storage?.ctx_db_mb ?? pre?.storage?.store_db_mb),
    cacheHitPct: numOrUnmeasured(recent?.avg_cache_hit_rate),
    avgContextTokens: numOrUnmeasured(recent?.avg_context_tokens),
    turnsGe150kPct: numOrUnmeasured(recent?.turns_ge_150k_pct),
    replayEffectiveDeltaPct: numOrUnmeasured(marathon?.effective_tokens_delta_pct),
    grandLedgerResidual: numOrUnmeasured(recent?.grand_ledger_residual),
  };
}

function extractV10Metrics({ l1, l2, l3, l4 }) {
  const med = getMediumL1(l1);
  const sml = getSmallL1(l1);
  const l3Report = l3?.report || null;
  const candT1 = l2?.candidate_turn1 || l2?.candidate || l2?.metrics?.candidate || {};
  const candT2 = l2?.candidate_turn2 || {};
  return {
    coldIndexMs: numOrUnmeasured(med?.coldIndexMs?.median ?? med?.cold_index_ms?.median ?? med?.coldIndexMs),
    rehydrateMs: numOrUnmeasured(med?.reboot_rehydrate_ms?.median ?? med?.rehydrateMs?.median),
    warmPingRttMs: numOrUnmeasured(med?.warm_ping_rtt_ms?.median),
    warmExploreMs: numOrUnmeasured(med?.warm_explore_ms?.median),
    warmCapsuleMs: numOrUnmeasured(med?.warm_capsule_ms?.median),
    kgraphDiskMb: numOrUnmeasured(med?.graph_stats?.kgraph_disk_mb ?? med?.graph_stats?.last_disk_mb),
    kgraphRamMb: numOrUnmeasured(med?.graph_stats?.approx_ram_mb),
    incrementalEditP95Ms: numOrUnmeasured(
      (med?.incremental_edit_ms?.n > 0 ? med.incremental_edit_ms.p95 : null)
      ?? (med?.incrementalEditMs?.n > 0 ? med.incrementalEditMs.p95 : null)
      ?? (sml?.incremental_edit_ms?.n > 0 ? sml.incremental_edit_ms.p95 : null)
      ?? med?.incrementalEditP95Ms,
    ),
    recallAt10: numOrUnmeasured(candT1?.recallAt10?.mean ?? candT1?.recallAt10?.median ?? candT1?.recallAt10 ?? l2?.recallAt10),
    recallPer1kTokens: numOrUnmeasured(candT1?.recallPer1kTokens?.mean ?? candT1?.recallPer1kTokens?.median ?? candT1?.recallPer1kTokens),
    turn2DeltaPct: numOrUnmeasured(candT2?.tokenReductionPct?.mean ?? candT2?.tokenReductionPct?.median ?? l2?.turn2TokenReductionPct),
    replayEffectiveDeltaPct: numOrUnmeasured(l3Report?.total_effective_delta_pct),
    replayUsdDeltaPct: numOrUnmeasured(l3Report?.total_usd_delta_pct),
    replayResidual:
      l3Report && typeof l3Report.all_residuals_zero === 'boolean'
        ? (l3Report.all_residuals_zero ? 0 : 'non-zero')
        : UNMEASURED,
    l4PassAt1: l4?.mode === 'live-worktree-ab' ? numOrUnmeasured(l4?.summary?.armB?.passAt1Rate) : UNMEASURED,
  };
}

const row = (category, measurementStatus, enabledCaps, metrics) => ({
  category,
  measurementStatus,
  capabilities: caps(enabledCaps),
  metrics,
});

export function buildL5Matrix({ baselineV06 = null, l1 = null, l2 = null, l3 = null, l4 = null } = {}) {
  const v06 = extractV06Metrics(baselineV06);
  const v10 = extractV10Metrics({ l1, l2, l3, l4 });

  const rows = [
    row('Host Vanilla (No Context Engine)', l3?.report || l2 ? 'baseline-host-measured' : UNMEASURED, [], {
      ...emptyMetrics(),
      replayBaselineEffectiveTokens: numOrUnmeasured(l3?.report?.total_baseline_effective_tokens),
      recallAt10: numOrUnmeasured(l2?.baseline?.recallAt10?.mean ?? l2?.baseline?.recallAt10 ?? l2?.metrics?.baseline?.recallAt10),
      recallPer1kTokens: numOrUnmeasured(l2?.baseline?.recallPer1kTokens?.mean ?? l2?.baseline?.recallPer1kTokens ?? l2?.metrics?.baseline?.recallPer1kTokens),
    }),
    row('Shell-Only Output Filters', UNMEASURED, ['shellOutputFilter'], emptyMetrics()),
    row('Static Code-Graph MCPs', UNMEASURED, ['codeGraph'], emptyMetrics()),
    row('Local Proxy / ML Compressors', UNMEASURED, ['shellOutputFilter'], emptyMetrics()),
    row('Passive Memory MCPs', UNMEASURED, ['persistentMemory'], emptyMetrics()),
    row('Standalone Build Caches', UNMEASURED, ['hermeticCheckCache', 'singleflightSwarm'], emptyMetrics()),
    row('Kite Context Engine v0.6.0', baselineV06 ? 'frozen-baseline-json' : UNMEASURED, [
      'shellOutputFilter', 'epistemicSessionDelta', 'persistentMemory', 'zeroResidualLedger',
    ], {
      ...emptyMetrics(),
      replayEffectiveDeltaPct: v06.replayEffectiveDeltaPct,
      grandLedgerResidual: v06.grandLedgerResidual,
      doctorMedianMs: v06.doctorMedianMs,
      storageDbMb: v06.storageDbMb,
      avgContextTokens: v06.avgContextTokens,
      turnsGe150kPct: v06.turnsGe150kPct,
    }),
    row('Kite Context Engine v1.0', l1 || l2 || l3 ? 'host-measured' : UNMEASURED, CAP_KEYS, {
      ...v10,
      grandLedgerResidual: v10.replayResidual,
    }),
  ];

  const scorecard = [
    { metric: 'Warm daemon RPC ping RTT (median ms)', v06: UNMEASURED, v10: v10.warmPingRttMs, source: 'L1 Systems' },
    { metric: 'Warm graph explore latency (median ms)', v06: UNMEASURED, v10: v10.warmExploreMs, source: 'L1 Systems' },
    { metric: 'Warm context capsule latency (median ms)', v06: UNMEASURED, v10: v10.warmCapsuleMs, source: 'L1 Systems' },
    { metric: 'Semantic graph disk snapshot (MB, Kite repo)', v06: UNMEASURED, v10: v10.kgraphDiskMb, source: 'L1 Systems' },
    { metric: 'Semantic graph RAM footprint (MB, Kite repo)', v06: UNMEASURED, v10: v10.kgraphRamMb, source: 'L1 Systems' },
    { metric: 'Medium repo cold index (median ms)', v06: UNMEASURED, v10: v10.coldIndexMs, source: 'L1 Systems' },
    { metric: 'Medium repo reboot rehydrate (median ms)', v06: UNMEASURED, v10: v10.rehydrateMs, source: 'L1 Systems' },
    { metric: 'Incremental edit CLI round-trip (p95 ms, small)', v06: UNMEASURED, v10: v10.incrementalEditP95Ms, source: 'L1 Systems' },
    { metric: 'ctx.db storage footprint (MB)', v06: v06.storageDbMb, v10: v06.storageDbMb, source: 'v0.6.0-baseline.json (post-ODD0 split)' },
    { metric: 'Doctor wall latency (median ms)', v06: v06.doctorMedianMs, v10: v06.doctorMedianMs, source: 'v0.6.0-baseline.json (post-ODD0)' },
    { metric: 'IR Recall@10 (50-commit + 8 verified)', v06: UNMEASURED, v10: v10.recallAt10, source: 'L2 IR Quality' },
    { metric: 'IR Recall / 1k tokens', v06: UNMEASURED, v10: v10.recallPer1kTokens, source: 'L2 IR Quality' },
    { metric: '4-Topology replay effective tokens delta (%)', v06: UNMEASURED, v10: v10.replayEffectiveDeltaPct, source: 'L3 Replay (v1.0 4-topology)' },
    { metric: '4-Topology replay USD delta (%)', v06: UNMEASURED, v10: v10.replayUsdDeltaPct, source: 'L3 Replay (v1.0 4-topology)' },
    { metric: 'Single-workload marathon_300t replay delta (%)', v06: v06.replayEffectiveDeltaPct, v10: UNMEASURED, source: 'v0.6.0-baseline.json (v0.6 replay)' },
    { metric: 'Grand Ledger residual', v06: v06.grandLedgerResidual, v10: v10.replayResidual, source: 'L3 Replay' },
    { metric: 'Live A/B Pass@1 (%)', v06: UNMEASURED, v10: v10.l4PassAt1, source: 'L4 Live A/B' },
  ];

  return {
    level: 'L5',
    ok: true,
    cleanRoomPolicy: 'generic-industry-categories-only',
    noFabricatedFiguresPolicy: true,
    industryCategories: INDUSTRY_CATEGORIES,
    rows,
    scorecard,
  };
}
