#!/usr/bin/env node
/**
 * Deterministic Fluidity Benchmark Runner (S1 / benchmark-checklist)
 * Runs both Rust SQLite/load_thread and Frontend thread-switch/Markdown benches
 * with real I/O and work verification, outputting structured JSON metrics.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const args = process.argv.slice(2);

function readArg(flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

const outPath = readArg('--out');
const comparePath = readArg('--compare');
const skipRust = args.includes('--skip-rust');
const skipFrontend = args.includes('--skip-frontend');

function extractJsonMarker(text, marker) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const idx = lines[i].indexOf(marker);
    if (idx >= 0) {
      return JSON.parse(lines[i].slice(idx + marker.length).trim());
    }
  }
  return null;
}

function runCommand(cmd, cmdArgs, extraEnv = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || (res.error ? String(res.error) : ''),
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  rust: null,
  frontend: null,
};

if (!skipRust) {
  console.log('[fluidity-bench] Running Rust SQLite & thread-load benchmark...');
  const rustRun = runCommand(
    'cargo',
    [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '--bin',
      'kite-code',
      '--',
      '--test-threads=1',
      '--nocapture',
      'fluidity_bench_suite',
    ],
    { KITE_FLUIDITY_BENCH: '1' }
  );
  if (rustRun.status !== 0) {
    const errLines = rustRun.stderr
      .split(/\r?\n/)
      .filter((l) => /error(\[|:)|^\s*-->/.test(l))
      .slice(0, 40)
      .join('\n');
    console.error('[fluidity-bench] Rust benchmark failed:\n' + (errLines || rustRun.stderr.slice(-1500)));
    process.exit(rustRun.status);
  }
  report.rust = extractJsonMarker(rustRun.stdout, 'FLUIDITY_RUST_BENCH_JSON:');
  if (!report.rust) {
    console.error('[fluidity-bench] Missing FLUIDITY_RUST_BENCH_JSON marker in stdout');
    process.exit(1);
  }
}

if (!skipFrontend) {
  console.log('[fluidity-bench] Running Frontend cache & Markdown benchmark...');
  const vitestEntry = path.join(REPO_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const feRun = runCommand(
    process.execPath,
    [vitestEntry, 'run', 'src/components/views/chat/fluidityBench.test.tsx'],
    { KITE_FLUIDITY_BENCH: '1' }
  );
  if (feRun.status !== 0) {
    console.error('[fluidity-bench] Frontend benchmark failed:', feRun.stderr.slice(-1500));
    process.exit(feRun.status);
  }
  report.frontend = extractJsonMarker(feRun.stdout, 'FLUIDITY_FE_BENCH_JSON:');
  if (!report.frontend) {
    console.error('[fluidity-bench] Missing FLUIDITY_FE_BENCH_JSON marker in stdout');
    process.exit(1);
  }
}

if (outPath) {
  const resolved = path.resolve(REPO_ROOT, outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`[fluidity-bench] Saved report to ${outPath}`);
}

console.log(JSON.stringify(report, null, 2));

if (comparePath) {
  const baseline = JSON.parse(fs.readFileSync(path.resolve(REPO_ROOT, comparePath), 'utf8'));
  console.log('\n=== Baseline vs After Comparison ===');
  for (const domain of ['rust', 'frontend']) {
    const baseMetrics = baseline?.[domain]?.metrics || {};
    const curMetrics = report?.[domain]?.metrics || {};
    for (const [name, after] of Object.entries(curMetrics)) {
      const before = baseMetrics[name];
      if (!before) continue;
      const speedup = before.medianMs > 0 && after.medianMs > 0
        ? (before.medianMs / after.medianMs).toFixed(2)
        : 'n/a';
      console.log(
        `  [${domain}] ${name}: ${before.medianMs}ms -> ${after.medianMs}ms median (p95 ${before.p95Ms}ms -> ${after.p95Ms}ms, ${speedup}x)`
      );
    }
  }
}
