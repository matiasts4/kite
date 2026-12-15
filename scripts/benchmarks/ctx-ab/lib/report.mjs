/**
 * Statistical aggregation (median, p90, min, max, mean), garbage-run quarantine,
 * and deterministic Markdown / HTML / JSON report generation.
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * Quarantine ONLY true infrastructure failures where zero steps, zero output,
 * and no sessionId were recorded. Real model 0-score failures remain included.
 */
export function isGarbageRun(trial) {
  const m = trial?.metrics ?? {};
  return (m.steps ?? 0) === 0 && (m.output ?? 0) === 0 && !m.sessionId;
}

/**
 * Compute median, p90, min, max, and mean for a numeric sample array.
 */
export function computeStats(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return { count: 0, median: 0, p90: 0, min: 0, max: 0, mean: 0 };
  }
  const sorted = [...values].map(Number).sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / count;
  const mid = Math.floor(count / 2);
  const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p90Idx = Math.min(count - 1, Math.ceil(0.9 * count) - 1);
  return {
    count,
    median,
    p90: sorted[p90Idx],
    min: sorted[0],
    max: sorted[count - 1],
    mean,
  };
}

function summarizeArm(trials) {
  const pick = (fn) => computeStats(trials.map(fn));
  return {
    count: trials.length,
    degradedCount: trials.filter((t) => t.degraded).length,
    contextInput: pick((t) => t.metrics.contextInput),
    cacheRead: pick((t) => t.metrics.cacheRead),
    cacheHitPct: pick((t) => t.metrics.cacheHitPct),
    output: pick((t) => t.metrics.output),
    mechanismOverheadTokens: pick((t) => t.metrics.mechanismOverheadTokens),
    effectiveTokens: pick((t) => t.metrics.effectiveTokens),
    estimatedUsd: pick((t) => t.metrics.estimatedUsd),
    score: pick((t) => t.grade.score),
  };
}

function pctDelta(before, after) {
  if (!Number.isFinite(before) || Math.abs(before) < 1e-9) return 0;
  return ((after - before) / before) * 100;
}

/**
 * Aggregate trial results into a complete Before vs After summary.
 */
export function aggregateReport(trials, taskMeta = {}) {
  const quarantined = [];
  const valid = [];
  for (const trial of trials) {
    if (isGarbageRun(trial)) {
      quarantined.push(trial);
    } else {
      valid.push(trial);
    }
  }

  const baselineTrials = valid.filter((t) => t.arm === 'baseline');
  const optimizedTrials = valid.filter((t) => t.arm === 'optimized');

  const baseline = summarizeArm(baselineTrials);
  const optimized = summarizeArm(optimizedTrials);

  const deltas = {
    contextInputMedianPct: pctDelta(baseline.contextInput.median, optimized.contextInput.median),
    effectiveTokensMedianPct: pctDelta(
      baseline.effectiveTokens.median,
      optimized.effectiveTokens.median,
    ),
    usdMedianSaved: baseline.estimatedUsd.median - optimized.estimatedUsd.median,
    usdMedianDeltaPct: pctDelta(baseline.estimatedUsd.median, optimized.estimatedUsd.median),
    cacheHitMedianDeltaPp: optimized.cacheHitPct.median - baseline.cacheHitPct.median,
    scoreMedianDelta: optimized.score.median - baseline.score.median,
  };

  return {
    task: {
      id: taskMeta.id ?? 'unknown',
      title: taskMeta.title ?? taskMeta.id ?? 'unknown',
      description: taskMeta.description ?? '',
    },
    totalTrials: trials.length,
    validTrials: valid.length,
    quarantinedCount: quarantined.length,
    quarantinedTrials: quarantined.map((t) => ({ trialIndex: t.trialIndex, arm: t.arm })),
    baseline,
    optimized,
    deltas,
    trials: valid,
  };
}

function fmtNum(n, decimals = 0) {
  return Number(n ?? 0).toFixed(decimals);
}

/**
 * Render deterministic Markdown report.
 */
export function renderMarkdownReport(summary) {
  const b = summary.baseline;
  const o = summary.optimized;
  const d = summary.deltas;

  const lines = [
    `# kite-ctx Live A/B Report — ${summary.task.title}`,
    '',
    `- **Task**: \`${summary.task.id}\``,
    `- **Valid trials**: ${summary.validTrials} (quarantined garbage runs: ${summary.quarantinedCount})`,
    `- **Baseline n=${b.count}** vs **Optimized n=${o.count}** (degraded: ${o.degradedCount})`,
    '',
    '| Metric | Baseline (med / p90 / min..max) | Optimized (med / p90 / min..max) | Median Delta |',
    '|---|---:|---:|---:|',
    `| Context Input | ${fmtNum(b.contextInput.median)} / ${fmtNum(b.contextInput.p90)} / ${fmtNum(b.contextInput.min)}..${fmtNum(b.contextInput.max)} | ${fmtNum(o.contextInput.median)} / ${fmtNum(o.contextInput.p90)} / ${fmtNum(o.contextInput.min)}..${fmtNum(o.contextInput.max)} | ${d.contextInputMedianPct.toFixed(1)}% |`,
    `| Cache Hit % | ${fmtNum(b.cacheHitPct.median, 1)}% / ${fmtNum(b.cacheHitPct.p90, 1)}% | ${fmtNum(o.cacheHitPct.median, 1)}% / ${fmtNum(o.cacheHitPct.p90, 1)}% | ${d.cacheHitMedianDeltaPp >= 0 ? '+' : ''}${fmtNum(d.cacheHitMedianDeltaPp, 1)} pp |`,
    `| Effective Tokens | ${fmtNum(b.effectiveTokens.median)} / ${fmtNum(b.effectiveTokens.p90)} / ${fmtNum(b.effectiveTokens.min)}..${fmtNum(b.effectiveTokens.max)} | ${fmtNum(o.effectiveTokens.median)} / ${fmtNum(o.effectiveTokens.p90)} / ${fmtNum(o.effectiveTokens.min)}..${fmtNum(o.effectiveTokens.max)} | ${d.effectiveTokensMedianPct.toFixed(1)}% |`,
    `| Estimated USD | $${fmtNum(b.estimatedUsd.median, 4)} / $${fmtNum(b.estimatedUsd.p90, 4)} | $${fmtNum(o.estimatedUsd.median, 4)} / $${fmtNum(o.estimatedUsd.p90, 4)} | $${fmtNum(d.usdMedianSaved, 4)} (${d.usdMedianDeltaPct.toFixed(1)}%) |`,
    `| Grader Score | ${fmtNum(b.score.median, 2)} | ${fmtNum(o.score.median, 2)} | ${d.scoreMedianDelta >= 0 ? '+' : ''}${fmtNum(d.scoreMedianDelta, 2)} |`,
    '',
  ];
  return lines.join('\n');
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Render self-contained deterministic HTML report.
 */
export function renderHtmlReport(summary) {
  const b = summary.baseline;
  const o = summary.optimized;
  const d = summary.deltas;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>kite-ctx Live A/B Report — ${escHtml(summary.task.title)}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; color: #18181b; background: #fafafa; }
  h1 { margin-bottom: 0.25rem; }
  .meta { color: #52525b; margin-bottom: 1.5rem; }
  table { border-collapse: collapse; width: 100%; background: #fff; }
  th, td { border: 1px solid #e4e4e7; padding: 0.6rem 0.8rem; text-align: right; }
  th:first-child, td:first-child { text-align: left; }
  th { background: #f4f4f5; }
</style>
</head>
<body>
  <h1>kite-ctx Live A/B Report — ${escHtml(summary.task.title)}</h1>
  <div class="meta">Task: <code>${escHtml(summary.task.id)}</code> | Valid trials: ${summary.validTrials} | Quarantined: ${summary.quarantinedCount}</div>
  <table>
    <thead>
      <tr><th>Metric</th><th>Baseline (median / p90)</th><th>Optimized (median / p90)</th><th>Median Delta</th></tr>
    </thead>
    <tbody>
      <tr><td>Context Input</td><td>${fmtNum(b.contextInput.median)} / ${fmtNum(b.contextInput.p90)}</td><td>${fmtNum(o.contextInput.median)} / ${fmtNum(o.contextInput.p90)}</td><td>${d.contextInputMedianPct.toFixed(1)}%</td></tr>
      <tr><td>Cache Hit %</td><td>${fmtNum(b.cacheHitPct.median, 1)}% / ${fmtNum(b.cacheHitPct.p90, 1)}%</td><td>${fmtNum(o.cacheHitPct.median, 1)}% / ${fmtNum(o.cacheHitPct.p90, 1)}%</td><td>${d.cacheHitMedianDeltaPp >= 0 ? '+' : ''}${fmtNum(d.cacheHitMedianDeltaPp, 1)} pp</td></tr>
      <tr><td>Effective Tokens</td><td>${fmtNum(b.effectiveTokens.median)} / ${fmtNum(b.effectiveTokens.p90)}</td><td>${fmtNum(o.effectiveTokens.median)} / ${fmtNum(o.effectiveTokens.p90)}</td><td>${d.effectiveTokensMedianPct.toFixed(1)}%</td></tr>
      <tr><td>Estimated USD</td><td>$${fmtNum(b.estimatedUsd.median, 4)} / $${fmtNum(b.estimatedUsd.p90, 4)}</td><td>$${fmtNum(o.estimatedUsd.median, 4)} / $${fmtNum(o.estimatedUsd.p90, 4)}</td><td>$${fmtNum(d.usdMedianSaved, 4)} (${d.usdMedianDeltaPct.toFixed(1)}%)</td></tr>
      <tr><td>Grader Score</td><td>${fmtNum(b.score.median, 2)}</td><td>${fmtNum(o.score.median, 2)}</td><td>${d.scoreMedianDelta >= 0 ? '+' : ''}${fmtNum(d.scoreMedianDelta, 2)}</td></tr>
    </tbody>
  </table>
</body>
</html>
`;
}

/**
 * Write `report.md`, `report.html`, and `summary.json` into `outDir`.
 */
export function writeReports(outDir, summary) {
  fs.mkdirSync(outDir, { recursive: true });
  const mdPath = path.join(outDir, 'report.md');
  const htmlPath = path.join(outDir, 'report.html');
  const jsonPath = path.join(outDir, 'summary.json');

  fs.writeFileSync(mdPath, renderMarkdownReport(summary), 'utf8');
  fs.writeFileSync(htmlPath, renderHtmlReport(summary), 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2), 'utf8');

  return { mdPath, htmlPath, jsonPath };
}
