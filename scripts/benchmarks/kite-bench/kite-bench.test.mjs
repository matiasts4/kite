import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  alternatingSchedule,
  evaluateNonInferiority,
  summarize,
} from './lib/stats.mjs';
import { generateSyntheticRepo } from './lib/l1-systems.mjs';
import { computeIrMetrics } from './lib/l2-ir-quality.mjs';
import { L4_TASK_CATALOG, runL4LiveAb } from './lib/l4-live-ab.mjs';
import { INDUSTRY_CATEGORIES, UNMEASURED, buildL5Matrix } from './lib/l5-matrix.mjs';
import { renderHtmlReport, renderMarkdownReport } from './lib/report.mjs';

test('stats.summarize produces deterministic median, p90, and bootstrap CI95', () => {
  const samples = [10, 12, 11, 15, 20, 13, 14];
  const a = summarize(samples, { seed: 42 });
  const b = summarize(samples, { seed: 42 });

  assert.equal(a.n, 7);
  assert.equal(a.median, 13);
  assert.ok(a.p90 >= a.median && a.p90 <= a.max);
  assert.deepEqual(a.ci95, b.ci95);
  assert.ok(Array.isArray(a.ci95) && a.ci95.length === 2);
  assert.ok(a.ci95[0] <= a.median && a.ci95[1] >= a.median);
});

test('stats.alternatingSchedule produces strict alternating A/B schedule', () => {
  const sched = alternatingSchedule(10, ['A', 'B']);
  assert.deepEqual(
    sched.map((s) => (typeof s === 'string' ? s : s.arm)),
    ['A', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'B'],
  );
});

test('stats.evaluateNonInferiority passes on parity/improvement and rejects regression', () => {
  const pass = evaluateNonInferiority({
    baseline: 0.8,
    candidate: 0.82,
    metric: 'Recall@10',
    tolerance: 0,
  });
  assert.equal(pass.passed, true);

  const fail = evaluateNonInferiority({
    baseline: 0.8,
    candidate: 0.72,
    metric: 'Pass@1',
    tolerance: 0,
  });
  assert.equal(fail.passed, false);
});

test('l1 generateSyntheticRepo creates polyglot files in isolated temp directory', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-bench-test-synth-'));
  try {
    const info = generateSyntheticRepo(tmpDir, 24);
    assert.ok(info);
    const created = fs.readdirSync(tmpDir, { recursive: true });
    assert.ok(created.length >= 20);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('l2 computeIrMetrics computes Recall@K and Recall per 1k tokens', () => {
  const metrics = computeIrMetrics(
    ['src/a.rs', 'src/c.rs', 'src/b.rs'],
    ['src/a.rs', 'src/b.rs'],
    1000,
    5,
  );
  assert.ok(metrics);
  assert.equal(metrics.recallAt5, 1);
  assert.equal(metrics.recallAt10, 1);
  assert.ok((metrics.recallPer1kTokens ?? 0) > 0);
});

test('l4 catalog contains 10 tasks across all 4 categories and validates offline at $0', () => {
  assert.equal(L4_TASK_CATALOG.length, 10);
  const res = runL4LiveAb({ dryRun: true, runs: 5 });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'catalog-validated-offline');
  assert.equal(res.apiCostUsd, 0);
  assert.equal(res.categoryCounts.bugfix, 3);
  assert.equal(res.categoryCounts['multi-module-feature'], 3);
  assert.equal(res.categoryCounts['large-refactor'], 2);
  assert.equal(res.categoryCounts['parallel-swarm'], 2);
  assert.equal(res.schedule.length, 10);
});

test('l5 matrix includes all 6 generic industry categories with zero fabricated figures', () => {
  const matrix = buildL5Matrix({
    baselineV06: {
      pre_odd0_v060: {
        recent_10_benchmark: {
          avg_cache_hit_rate: 93.64,
          avg_context_tokens: 194800,
          turns_ge_150k_pct: 57.28,
          grand_ledger_residual: 0,
        },
      },
      post_odd0_hygiene: {
        doctor_wall_ms_median: 274,
        storage: { ctx_db_mb: 8.72 },
      },
      deterministic_replay_v060: {
        workloads: [{ workload: 'marathon_300t', effective_tokens_delta_pct: -89.07 }],
      },
    },
    l3: {
      report: {
        total_baseline_effective_tokens: 100000,
        total_optimized_effective_tokens: 20000,
        total_effective_delta_pct: -80,
        total_usd_delta_pct: -80,
        all_residuals_zero: true,
        all_recall_non_inferior: true,
      },
    },
  });

  assert.equal(matrix.noFabricatedFiguresPolicy, true);
  const names = matrix.rows.map((r) => r.category);
  for (const cat of INDUSTRY_CATEGORIES) {
    assert.ok(names.includes(cat), `Missing industry category: ${cat}`);
  }

  for (const row of matrix.rows) {
    if (
      row.category !== 'Kite Context Engine v1.0' &&
      row.category !== 'Kite Context Engine v0.6.0' &&
      row.category !== 'Host Vanilla (No Context Engine)'
    ) {
      assert.equal(row.measurementStatus, UNMEASURED);
      for (const value of Object.values(row.metrics)) {
        assert.equal(value, UNMEASURED, `Unexpected numeric value in ${row.category}`);
      }
    }
  }
});

test('report renderers emit clean-room Markdown and self-contained HTML without CDN links', () => {
  const bundle = {
    schemaVersion: 'kite-bench-v1',
    generatedAt: '2026-12-23T00:00:00.000Z',
    verdict: 'pass',
    config: { levels: ['l3', 'l4', 'l5'], trials: 7, commitLimit: 50, runs: 5 },
    host: {
      os: 'Windows_NT',
      cpuModel: 'Test CPU',
      cpuLogicalCores: 8,
      totalRamGb: 32,
      nodeVersion: 'v26.0.0',
      buildProfile: 'release',
      limiter: 'CPU / IO',
      errorCount: 0,
    },
    l3: {
      ok: true,
      report: {
        pricing_model: 'sonnet-tier',
        total_effective_delta_pct: -82.5,
        total_usd_delta_pct: -82.5,
        total_usd_saved: 12.34,
        all_residuals_zero: true,
        all_recall_non_inferior: true,
        topologies: [
          {
            topology: 'single_agent',
            effective_tokens_delta_pct: -80,
            usd_saved: 4,
            usd_delta_pct: -80,
            cache_hit_delta_pp: 70,
            recall_non_inferior: true,
            residual_zero: true,
          },
        ],
      },
    },
    l4: runL4LiveAb({ dryRun: true, runs: 5 }),
    l5: buildL5Matrix({}),
  };

  const md = renderMarkdownReport(bundle);
  assert.ok(md.includes('Executive `v0.6.0 -> v1.0` Scorecard'));
  assert.ok(md.includes('7-Check `benchmark-checklist` Audit'));
  assert.ok(md.includes('L3 — 4-Topology Zero-USD Replay'));
  assert.ok(md.includes('L5 — Industry Category Competitive Matrix'));
  assert.ok(md.includes('unmeasured-on-host'));

  const html = renderHtmlReport(bundle);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!html.includes('https://cdn.'));
  assert.ok(!html.includes('http://cdn.'));
  assert.ok(html.includes('Industry Category Matrix'));
});
