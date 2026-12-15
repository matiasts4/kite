import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  computeNetSavings,
  computeSessionMetrics,
  parseTranscriptJsonl,
} from './lib/metrics.mjs';
import {
  buildAlternatingSchedule,
  checkAntiSilentFallback,
  runObjectiveGrader,
} from './lib/runner.mjs';
import {
  aggregateReport,
  computeStats,
  isGarbageRun,
  renderHtmlReport,
  renderMarkdownReport,
} from './lib/report.mjs';
import { executeBenchmarkSuite, loadTaskSpec, parseCliArgs } from './run.mjs';

test('buildAlternatingSchedule enforces strict A/B alternation', () => {
  const sched = buildAlternatingSchedule(3, 'both');
  assert.deepEqual(
    sched.map((s) => s.arm),
    ['baseline', 'optimized', 'baseline', 'optimized', 'baseline', 'optimized'],
  );
  assert.deepEqual(
    sched.map((s) => s.trialIndex),
    [1, 2, 3, 4, 5, 6],
  );
});

test('metrics.mjs computes honest contextInput = input + cacheRead + cacheWrite and net savings', () => {
  const jsonl = [
    JSON.stringify({
      type: 'step_finish',
      sessionId: 'sess_1',
      optimizerActive: true,
      mechanismOverheadTokens: 120,
      usage: {
        input_tokens: 1_000,
        cache_read_input_tokens: 9_000,
        cache_creation_input_tokens: 500,
        output_tokens: 200,
      },
    }),
  ].join('\n');

  const events = parseTranscriptJsonl(jsonl);
  assert.equal(events.length, 1);

  const m = computeSessionMetrics(events);
  assert.equal(m.contextInput, 10_500);
  assert.ok(Math.abs(m.cacheHitPct - (9_000 / 10_500) * 100) < 1e-6);
  // 1000*1 + 9000*0.1 + 500*1.25 + 200*5 = 1000 + 900 + 625 + 1000 = 3525
  assert.ok(Math.abs(m.effectiveTokens - 3_525) < 1e-6);
  assert.equal(m.mechanismOverheadTokens, 120);
  assert.equal(m.optimizerTelemetryCount, 1);

  const baseline = {
    effectiveTokens: 6_000,
    estimatedUsd: 0.05,
    mechanismOverheadTokens: 0,
  };
  const net = computeNetSavings(baseline, m);
  assert.ok(Math.abs(net.grossEffectiveSaved - 2_475) < 1e-6);
  assert.ok(Math.abs(net.netEffectiveSaved - 2_355) < 1e-6);
  assert.ok(net.netUsdSaved < net.grossUsdSaved);
});

test('isGarbageRun quarantines infra-empty runs but keeps real 0-score model failures', () => {
  const infraDead = {
    trialIndex: 1,
    arm: 'baseline',
    metrics: { steps: 0, output: 0, sessionId: null },
    grade: { score: 0 },
  };
  const realZeroFailure = {
    trialIndex: 2,
    arm: 'optimized',
    metrics: { steps: 3, output: 450, sessionId: 'sess_real' },
    grade: { score: 0 },
  };
  assert.equal(isGarbageRun(infraDead), true);
  assert.equal(isGarbageRun(realZeroFailure), false);
});

test('computeStats and aggregateReport produce median, p90, min, max, mean and MD/HTML/JSON', () => {
  const stats = computeStats([10, 20, 30, 40, 100]);
  assert.equal(stats.count, 5);
  assert.equal(stats.median, 30);
  assert.equal(stats.min, 10);
  assert.equal(stats.max, 100);
  assert.equal(stats.p90, 100);
  assert.equal(stats.mean, 40);

  const trials = [
    {
      trialIndex: 1,
      arm: 'baseline',
      degraded: false,
      metrics: {
        steps: 4,
        sessionId: 'b1',
        contextInput: 20_000,
        cacheRead: 4_000,
        cacheHitPct: 20,
        output: 1_000,
        mechanismOverheadTokens: 0,
        effectiveTokens: 12_000,
        estimatedUsd: 0.08,
      },
      grade: { score: 1 },
    },
    {
      trialIndex: 2,
      arm: 'optimized',
      degraded: false,
      metrics: {
        steps: 4,
        sessionId: 'o1',
        contextInput: 18_000,
        cacheRead: 15_000,
        cacheHitPct: 83.33,
        output: 600,
        mechanismOverheadTokens: 150,
        effectiveTokens: 6_000,
        estimatedUsd: 0.03,
      },
      grade: { score: 1 },
    },
    {
      trialIndex: 3,
      arm: 'baseline',
      degraded: false,
      metrics: { steps: 0, output: 0, sessionId: null },
      grade: { score: 0 },
    },
  ];

  const summary = aggregateReport(trials, { id: 'demo', title: 'Demo Task' });
  assert.equal(summary.quarantinedCount, 1);
  assert.equal(summary.validTrials, 2);
  assert.ok(Math.abs(summary.deltas.effectiveTokensMedianPct - -50) < 1e-6);
  assert.ok(summary.deltas.usdMedianSaved > 0);

  const md = renderMarkdownReport(summary);
  assert.ok(md.includes('Demo Task'));
  assert.ok(md.includes('-50.0%'));

  const html = renderHtmlReport(summary);
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('Demo Task'));
});

test('checkAntiSilentFallback detects unactivated optimized runs', () => {
  const bad = checkAntiSilentFallback({
    arm: 'optimized',
    metrics: { optimizerTelemetryCount: 0 },
    dbPath: path.join(os.tmpdir(), 'nonexistent-kite-ctx-ab.db'),
  });
  assert.equal(bad.degraded, true);

  const good = checkAntiSilentFallback({
    arm: 'optimized',
    metrics: { optimizerTelemetryCount: 2 },
    dbPath: null,
  });
  assert.equal(good.degraded, false);
});

test('end-to-end mock alternating A/B suite writes report.md, report.html, summary.json', () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-ctx-ab-e2e-'));
  const task = loadTaskSpec('marathon-refactor');
  assert.equal(task.id, 'marathon-refactor');

  // Mock agent command writes JSONL transcript to {transcript} with arm-specific telemetry.
  const mockScript = [
    "const fs=require('fs');",
    "const arm=process.env.KITE_CTX_ARM;",
    "const out=process.argv[1];",
    "const ev={type:'step_finish',sessionId:'s_'+arm,optimizerActive:arm==='optimized',mechanismOverheadTokens:arm==='optimized'?80:0,usage:{input_tokens:arm==='optimized'?400:2000,cache_read_input_tokens:arm==='optimized'?3600:400,output_tokens:arm==='optimized'?150:300}};",
    "const line=JSON.stringify(ev)+'\\nCONSTRAINT_VERIFIED Open objectives: done\\n';",
    "fs.writeFileSync(out,line,'utf8');",
  ].join('');
  const cmdTemplate = `node -e "${mockScript}" "{transcript}"`;

  const parsed = parseCliArgs([
    '--task',
    'marathon-refactor',
    '--arm',
    'both',
    '--runs',
    '2',
    '--cmd',
    cmdTemplate,
    '--out',
    outDir,
  ]);
  assert.equal(parsed.runs, 2);

  const { summary, paths } = executeBenchmarkSuite({ ...parsed, task });
  assert.equal(summary.totalTrials, 4);
  assert.equal(summary.validTrials, 4);
  assert.equal(summary.quarantinedCount, 0);
  assert.equal(summary.optimized.degradedCount, 0);
  assert.ok(summary.deltas.usdMedianSaved > 0);
  assert.ok(fs.existsSync(paths.mdPath));
  assert.ok(fs.existsSync(paths.htmlPath));
  assert.ok(fs.existsSync(paths.jsonPath));

  // Verify objective command grader also works on short-smoke
  const smokeTask = loadTaskSpec('short-smoke');
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-ctx-ab-ws-'));
  fs.mkdirSync(path.join(tmpWs, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpWs, 'src', 'math.mjs'),
    'export function sumRange(s,e){let t=0;for(let i=s;i<=e;i++)t+=i;return t;}\n',
  );
  fs.writeFileSync(path.join(tmpWs, 'src', 'math.test.mjs'), smokeTask.files['src/math.test.mjs']);
  const grade = runObjectiveGrader(smokeTask, { workspaceDir: tmpWs, transcriptText: '' });
  assert.equal(grade.score, 1);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.rmSync(tmpWs, { recursive: true, force: true });
});
