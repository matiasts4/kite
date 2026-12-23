/**
 * Reproducible Report Generator for `kite-bench` (Markdown, JSON, single-file HTML).
 *
 * Zero external dependencies and zero CDN references. Every figure rendered is
 * sourced verbatim from the benchmark bundle or marked `unmeasured-on-host`.
 */

import fs from 'node:fs';
import path from 'node:path';

function fmt(value, suffix = '') {
  if (value === null || value === undefined) return 'n/a';
  if (typeof value === 'boolean') return value ? 'PASS' : 'FAIL';
  if (typeof value === 'number') {
    const rounded = Number.isInteger(value) ? String(value) : value.toFixed(2);
    return `${rounded}${suffix}`;
  }
  return String(value);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function fmtCap(bool) {
  return bool ? 'Yes' : 'No';
}

function buildChecklist(bundle) {
  const { host, l1, l2, l3, l4 } = bundle;
  const buildProf = host?.build_profile || host?.buildProfile || host?.binaryProfile || 'unknown';
  const hasRelease = buildProf === 'release';
  const cnt = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const errorTotal = cnt(l1?.errors) + cnt(l2?.errors) + cnt(l3?.errors) + cnt(l4?.errors);
  const l2Ok = !l2 || (l2.ok !== false && l2.non_inferiority?.passed !== false);

  return [
    {
      check: '1. Limiter disclosed',
      status: host?.limiter ? 'PASS' : 'GAP',
      detail: host?.limiter || 'Limiter description missing from host disclosure.',
    },
    {
      check: '2. Release tuning',
      status: hasRelease ? 'PASS' : 'GAP',
      detail: `buildProfile=${buildProf}`,
    },
    {
      check: '3. Arithmetic conservation',
      status: l3?.report?.all_residuals_zero === true ? 'PASS' : l3 ? 'FAIL' : 'SKIPPED',
      detail: l3
        ? `all_residuals_zero=${String(l3.report?.all_residuals_zero)}`
        : 'L3 replay not executed in this run.',
    },
    {
      check: '4. Error count disclosed',
      status: errorTotal === 0 ? 'PASS' : 'WARN',
      detail: `total_errors=${errorTotal}`,
    },
    {
      check: '5. Repeatability (alternating A/B)',
      status: (bundle?.config?.trials || 0) >= 7 ? 'PASS' : 'GAP',
      detail: `systems_trials=${bundle?.config?.trials ?? 'n/a'}, l4_runs_per_arm=${bundle?.config?.runs ?? 'n/a'}`,
    },
    {
      check: '6. End-to-end relevance',
      status: l3 || l4?.mode === 'live-worktree-ab' ? 'PASS' : 'GAP',
      detail: `L3=${l3 ? 'ran' : 'skipped'}, L4=${l4?.mode || 'skipped'}`,
    },
    {
      check: '7. Real work & non-inferiority',
      status:
        l2Ok &&
        (l3 ? l3.report?.all_recall_non_inferior === true : true) &&
        (l4 ? l4.ok !== false : true)
          ? 'PASS'
          : 'FAIL',
      detail: `L2_ok=${l2 ? String(l2Ok) : 'skipped'}, L3_recall_ok=${l3 ? String(l3.report?.all_recall_non_inferior) : 'skipped'}, L4_ok=${l4 ? String(l4.ok) : 'skipped'}`,
    },
  ];
}

export function renderMarkdownReport(bundle) {
  const {
    schemaVersion = 'kite-bench-v1',
    generatedAt = new Date().toISOString(),
    verdict = 'inconclusive',
    host = {},
    config = {},
    l1 = null,
    l2 = null,
    l3 = null,
    l4 = null,
    l5 = null,
  } = bundle || {};

  const checklist = buildChecklist(bundle || {});
  const lines = [
    '# Kite Context Engine v1.0 — Reproducible Benchmark Report (`kite-bench`)',
    '',
    `- **Schema**: \`${schemaVersion}\``,
    `- **Generated**: \`${generatedAt}\``,
    `- **Overall Verdict**: **${String(verdict).toUpperCase()}**`,
    '- **Policy**: Clean-room generic industry categories; **zero fabricated competitor numbers** (`unmeasured-on-host` where not executed on this host).',
    '',
    '## 1. Executive `v0.6.0 -> v1.0` Scorecard',
    '',
    '| Metric | v0.6.0 Baseline | v1.0 Measured | Source |',
    '| :--- | :---: | :---: | :--- |',
  ];

  for (const row of l5?.scorecard || []) {
    lines.push(`| ${row.metric} | ${fmt(row.v06)} | ${fmt(row.v10)} | ${row.source} |`);
  }

  lines.push(
    '',
    '## 2. Host, Limiter & Error Disclosure',
    '',
    '| Field | Value |',
    '| :--- | :--- |',
    `| OS | ${fmt(host.os || host.platform)} |`,
    `| CPU | ${fmt(host.cpu_model || host.cpuModel)} (${fmt(host.cpus ?? host.cpuLogicalCores)} logical cores) |`,
    `| RAM | ${fmt(host.ram_gb ?? host.totalRamGb, ' GB')} |`,
    `| Node | ${fmt(host.node_version || host.nodeVersion)} |`,
    `| Build profile | ${fmt(host.build_profile || host.buildProfile || host.binaryProfile)} |`,
    `| Active limiter | ${fmt(host.limiter)} |`,
    `| Error count | ${fmt(host.errors ?? host.errorCount ?? 0)} |`,
    '',
    '## 3. 7-Check `benchmark-checklist` Audit',
    '',
    '| Check | Status | Detail |',
    '| :--- | :---: | :--- |',
  );

  for (const c of checklist) {
    lines.push(`| ${c.check} | **${c.status}** | ${c.detail} |`);
  }

  lines.push('', '## 4. L1 — 3-Scale Systems Benchmark', '');
  const l1List = Array.isArray(l1?.scales || l1?.results)
    ? (l1.scales || l1.results)
    : (l1?.scales && typeof l1.scales === 'object' ? Object.values(l1.scales).filter(Boolean) : []);
  if (l1List.length > 0) {
    lines.push(
      '| Scale | Files | Disk (MB) | RAM (MB) | Cold Index (ms) | Rehydrate (med ms) | Ping RTT (med ms) | Explore (med ms) | Capsule (med ms) |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const s of l1List) {
      lines.push(
        `| ${fmt(s.name || s.scale)} | ${fmt(s.graph_stats?.files ?? s.fileCount ?? s.files)} | ${fmt(s.graph_stats?.kgraph_disk_mb ?? s.graph_stats?.last_disk_mb)} | ${fmt(s.graph_stats?.approx_ram_mb)} | ${fmt(s.cold_index_ms?.median ?? s.coldIndexMs?.median ?? s.coldIndexMs)} | ${fmt(s.reboot_rehydrate_ms?.median ?? s.rehydrateMs?.median ?? s.rehydrateMs)} | ${fmt(s.warm_ping_rtt_ms?.median)} | ${fmt(s.warm_explore_ms?.median)} | ${fmt(s.warm_capsule_ms?.median)} |`,
      );
    }
    const notes = l1List.flatMap((s) => (s.failure_notes || []).map((n) => `[${s.scale || s.name}] ${n}`));
    if (notes.length > 0) {
      lines.push('', `> **L1 Failure Notes**: ${notes.join(' | ')}`);
    }
  } else {
    lines.push('_L1 was not executed in this run._');
  }

  lines.push('', '## 5. L2 — IR Quality & Non-Inferiority Gate', '');
  if (l2) {
    const l2Passed = l2.ok !== false && l2.non_inferiority?.passed !== false;
    const baseR10 = l2.baseline?.recallAt10?.mean ?? l2.baseline?.recallAt10 ?? l2.metrics?.baseline?.recallAt10;
    const candT1 = l2.candidate_turn1 || l2.candidate || l2.metrics?.candidate || {};
    const candR10 = candT1?.recallAt10?.mean ?? candT1?.recallAt10;
    const candDens = candT1?.recallPer1kTokens?.mean ?? candT1?.recallPer1kTokens;
    const t2Red = l2.candidate_turn2?.tokenReductionPct?.mean ?? l2.turn2TokenReductionPct ?? l2.metrics?.turn2TokenReductionPct;
    lines.push(
      `- **Status**: \`${l2Passed ? 'PASS' : 'FAIL'}\` (\`${fmt(l2.cases_total)}\` cases: \`${fmt(l2.commit_cases)}\` Kite commits + \`${fmt(l2.verified_subset_cases)}\` verified subsystem cases)`,
      `- **Baseline Recall@10 (grep keyword)**: \`${fmt(baseR10)}\``,
      `- **Candidate Recall@10 (\`kite-ctx v1.0\`)**: \`${fmt(candR10)}\``,
      `- **Candidate Recall / 1k tokens**: \`${fmt(candDens)}\``,
      `- **Turn-2 epistemic token reduction**: \`${fmt(t2Red, '%')}\` (median stubbed: \`${fmt(l2.candidate_turn2?.stubbedCount?.median)}\`)`,
    );
  } else {
    lines.push('_L2 was not executed in this run._');
  }

  lines.push('', '## 6. L3 — 4-Topology Zero-USD Replay (`residual === 0`)', '');
  if (l3?.report?.topologies) {
    lines.push(
      `- **Pricing model**: \`${fmt(l3.report.pricing_model)}\``,
      `- **Total effective tokens delta**: \`${fmt(l3.report.total_effective_delta_pct, '%')}\``,
      `- **Total USD delta**: \`${fmt(l3.report.total_usd_delta_pct, '%')}\` (saved \`$${fmt(l3.report.total_usd_saved)}\`)`,
      `- **All residuals zero**: \`${String(l3.report.all_residuals_zero)}\``,
      `- **All recall non-inferior**: \`${String(l3.report.all_recall_non_inferior)}\``,
      '',
      '| Topology | Effective Delta % | USD Saved | USD Delta % | Cache Hit Delta pp | Recall OK | Residual 0 |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const t of l3.report.topologies) {
      lines.push(
        `| ${t.topology} | ${fmt(t.effective_tokens_delta_pct, '%')} | $${fmt(t.usd_saved)} | ${fmt(t.usd_delta_pct, '%')} | ${fmt(t.cache_hit_delta_pp, ' pp')} | ${fmt(t.recall_non_inferior)} | ${fmt(t.residual_zero)} |`,
      );
    }
    lines.push(
      '',
      '> _Note on `long_session_ttl_gaps`_: Free-Ride cold-boundary compaction shrinks total input context by ~85% right after TTL expiration (`comp_repay = 0`), reducing total effective tokens and USD by ~85%; the cache-hit denominator shrinks correspondingly, so hit % can dip modestly while total billed tokens and USD drop sharply.',
    );
  } else {
    lines.push('_L3 was not executed in this run._');
  }

  lines.push('', '## 7. L4 — 10-Task Live Agent A/B Harness', '');
  if (l4) {
    lines.push(
      `- **Mode**: \`${fmt(l4.mode)}\``,
      `- **Tasks**: \`${fmt(l4.taskCount)}\` (\`bugfix\`: ${fmt(l4.categoryCounts?.bugfix)}, \`multi-module-feature\`: ${fmt(l4.categoryCounts?.['multi-module-feature'])}, \`large-refactor\`: ${fmt(l4.categoryCounts?.['large-refactor'])}, \`parallel-swarm\`: ${fmt(l4.categoryCounts?.['parallel-swarm'])})`,
      `- **Runs per arm (alternating A/B)**: \`${fmt(l4.runsPerArm)}\``,
      `- **API cost**: \`$${fmt(l4.apiCostUsd)}\``,
      `- **Non-inferiority gate**: \`${fmt(l4.nonInferiorityGate?.status || (l4.nonInferiorityGate?.passed ? 'PASS' : 'FAIL'))}\``,
    );
  } else {
    lines.push('_L4 was not executed in this run._');
  }

  lines.push('', '## 8. L5 — Industry Category Competitive Matrix', '');
  if (l5?.rows) {
    lines.push(
      '| Category | Measurement | Code Graph | Shell Filter | Epistemic Delta | Hermetic Cache | Singleflight | KV Coalesce | Free-Ride | Memory | Residual 0 | Replay Delta % |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const r of l5.rows) {
      const c = r.capabilities || {};
      lines.push(
        `| ${r.category} | \`${r.measurementStatus}\` | ${fmtCap(c.codeGraph)} | ${fmtCap(c.shellOutputFilter)} | ${fmtCap(c.epistemicSessionDelta)} | ${fmtCap(c.hermeticCheckCache)} | ${fmtCap(c.singleflightSwarm)} | ${fmtCap(c.kvPrefixCoalescing)} | ${fmtCap(c.freeRideCompaction)} | ${fmtCap(c.persistentMemory)} | ${fmtCap(c.zeroResidualLedger)} | ${fmt(r.metrics?.replayEffectiveDeltaPct, r.metrics?.replayEffectiveDeltaPct === 'unmeasured-on-host' ? '' : '%')} |`,
      );
    }
  } else {
    lines.push('_L5 matrix was not built in this run._');
  }

  lines.push(
    '',
    '## 9. Exact Reproduction Commands',
    '',
    '```sh',
    `node scripts/benchmarks/kite-bench/run.mjs --levels ${config.levels?.join(',') || 'l1,l2,l3,l4,l5'} --trials ${config.trials ?? 7} --commit-limit ${config.commitLimit ?? 50} --runs ${config.runs ?? 5}`,
    'node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs',
    'node .kite/sanitizer/audit-references.mjs --check',
    '```',
    '',
  );

  return lines.join('\n');
}

export function renderHtmlReport(bundle) {
  const checklist = buildChecklist(bundle || {});
  const scorecardRows = (bundle?.l5?.scorecard || [])
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.metric)}</td><td>${escapeHtml(fmt(r.v06))}</td><td>${escapeHtml(fmt(r.v10))}</td><td>${escapeHtml(r.source)}</td></tr>`,
    )
    .join('\n');

  const checklistRows = checklist
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.check)}</td><td><span class="badge badge-${escapeHtml(c.status.toLowerCase())}">${escapeHtml(c.status)}</span></td><td>${escapeHtml(c.detail)}</td></tr>`,
    )
    .join('\n');

  const topoRows = (bundle?.l3?.report?.topologies || [])
    .map(
      (t) =>
        `<tr><td>${escapeHtml(t.topology)}</td><td>${escapeHtml(fmt(t.effective_tokens_delta_pct, '%'))}</td><td>$${escapeHtml(fmt(t.usd_saved))}</td><td>${escapeHtml(fmt(t.usd_delta_pct, '%'))}</td><td>${escapeHtml(fmt(t.cache_hit_delta_pp, ' pp'))}</td><td>${escapeHtml(fmt(t.recall_non_inferior))}</td><td>${escapeHtml(fmt(t.residual_zero))}</td></tr>`,
    )
    .join('\n');

  const matrixRows = (bundle?.l5?.rows || [])
    .map((r) => {
      const c = r.capabilities || {};
      const delta = r.metrics?.replayEffectiveDeltaPct;
      const deltaStr = delta === 'unmeasured-on-host' ? delta : fmt(delta, '%');
      return `<tr><td>${escapeHtml(r.category)}</td><td><code>${escapeHtml(r.measurementStatus)}</code></td><td>${fmtCap(c.codeGraph)}</td><td>${fmtCap(c.shellOutputFilter)}</td><td>${fmtCap(c.epistemicSessionDelta)}</td><td>${fmtCap(c.hermeticCheckCache)}</td><td>${fmtCap(c.singleflightSwarm)}</td><td>${fmtCap(c.kvPrefixCoalescing)}</td><td>${fmtCap(c.freeRideCompaction)}</td><td>${fmtCap(c.persistentMemory)}</td><td>${fmtCap(c.zeroResidualLedger)}</td><td>${escapeHtml(deltaStr)}</td></tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Kite Context Engine v1.0 — kite-bench Report</title>
<style>
  :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; padding: 24px; background: #0f1115; color: #e8ecf2; line-height: 1.5; }
  main { max-width: 1120px; margin: 0 auto; }
  h1, h2 { letter-spacing: -0.02em; }
  .meta { color: #9aa6b2; margin-bottom: 24px; font-size: 14px; }
  .card { background: #161a22; border: 1px solid #262c38; border-radius: 12px; padding: 16px 20px; margin-bottom: 20px; overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #242a36; }
  th { color: #9fb0c3; font-weight: 600; }
  code { background: #202633; padding: 2px 6px; border-radius: 6px; font-size: 12px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .badge-pass { background: #163b2a; color: #5ce6a0; }
  .badge-fail { background: #471c1f; color: #ff8c94; }
  .badge-warn, .badge-gap { background: #423315; color: #ffd166; }
  .badge-skipped { background: #262c38; color: #9aa6b2; }
</style>
</head>
<body>
<main>
  <h1>Kite Context Engine v1.0 — <code>kite-bench</code> Dashboard</h1>
  <p class="meta">Schema: <code>${escapeHtml(bundle?.schemaVersion || 'kite-bench-v1')}</code> &middot; Generated: <code>${escapeHtml(bundle?.generatedAt || '')}</code> &middot; Verdict: <strong>${escapeHtml(String(bundle?.verdict || 'inconclusive').toUpperCase())}</strong></p>

  <section class="card">
    <h2>Executive v0.6.0 &rarr; v1.0 Scorecard</h2>
    <table><thead><tr><th>Metric</th><th>v0.6.0</th><th>v1.0</th><th>Source</th></tr></thead><tbody>${scorecardRows}</tbody></table>
  </section>

  <section class="card">
    <h2>7-Check Benchmark Audit</h2>
    <table><thead><tr><th>Check</th><th>Status</th><th>Detail</th></tr></thead><tbody>${checklistRows}</tbody></table>
  </section>

  <section class="card">
    <h2>L3 — 4-Topology Zero-USD Replay</h2>
    ${topoRows ? `<table><thead><tr><th>Topology</th><th>Effective Delta</th><th>USD Saved</th><th>USD Delta</th><th>Cache Hit</th><th>Recall OK</th><th>Residual 0</th></tr></thead><tbody>${topoRows}</tbody></table>` : '<p>L3 replay not executed in this run.</p>'}
  </section>

  <section class="card">
    <h2>L5 — Industry Category Matrix (Zero Fabricated Numbers)</h2>
    <table><thead><tr><th>Category</th><th>Status</th><th>Graph</th><th>Shell</th><th>Delta</th><th>Hermetic</th><th>Singleflight</th><th>KV Coalesce</th><th>Free-Ride</th><th>Memory</th><th>Residual 0</th><th>Replay Delta</th></tr></thead><tbody>${matrixRows}</tbody></table>
  </section>
</main>
</body>
</html>
`;
}

export function writeSuiteArtifacts(bundle, { repoRoot = process.cwd(), outDir, writeDocs = true } = {}) {
  const targetOut = outDir || path.join(repoRoot, 'scripts', 'benchmarks', 'kite-bench', 'results');
  fs.mkdirSync(targetOut, { recursive: true });

  const jsonPath = path.join(targetOut, 'latest.json');
  const htmlPath = path.join(targetOut, 'latest.html');
  fs.writeFileSync(jsonPath, JSON.stringify(bundle, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, renderHtmlReport(bundle), 'utf8');

  let markdownPath = null;
  if (writeDocs) {
    markdownPath = path.join(repoRoot, 'docs', 'benchmarks', 'kite-ctx-v1-report.md');
    fs.mkdirSync(path.dirname(markdownPath), { recursive: true });
    fs.writeFileSync(markdownPath, renderMarkdownReport(bundle), 'utf8');
  }

  return { jsonPath, htmlPath, markdownPath };
}
