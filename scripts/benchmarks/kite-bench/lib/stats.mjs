/**
 * Statistical rigor core, PRNG, bootstrap CI, non-inferiority gate,
 * release binary resolution, and host disclosure for `kite-bench`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Round a finite number to `digits` decimal places.
 */
function roundTo(value, digits = 3) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Approximate token count from UTF-8 byte length (~4 bytes/token).
 */
export function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(String(text), 'utf8') / 4));
}

/**
 * Deterministic Mulberry32 PRNG returning floats in [0, 1).
 */
export function seededRng(seed = 1337) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function medianOfSorted(sorted) {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentileOfSorted(sorted, pct) {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const rank = (pct / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo];
  const weight = rank - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

/**
 * Compute summary statistics and deterministic seeded 95% bootstrap CI
 * for the median over numeric samples.
 */
export function summarize(samples, { seed = 1337, resamples = 1000 } = {}) {
  const clean = (Array.isArray(samples) ? samples : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));
  const runs = [...clean].sort((a, b) => a - b);
  const n = runs.length;

  if (n === 0) {
    return {
      n: 0,
      median: 0,
      p90: 0,
      p95: 0,
      min: 0,
      max: 0,
      mean: 0,
      ci95: [0, 0],
      runs: [],
    };
  }

  const med = medianOfSorted(runs);
  const sum = runs.reduce((acc, v) => acc + v, 0);
  const mean = sum / n;
  const p90 = percentileOfSorted(runs, 90);
  const p95 = percentileOfSorted(runs, 95);
  const min = runs[0];
  const max = runs[n - 1];

  let ciLow = med;
  let ciHigh = med;
  if (n >= 2 && resamples > 0) {
    const rng = seededRng(seed);
    const bootMedians = new Array(resamples);
    const draw = new Array(n);
    for (let r = 0; r < resamples; r += 1) {
      for (let i = 0; i < n; i += 1) {
        draw[i] = runs[Math.floor(rng() * n)];
      }
      draw.sort((a, b) => a - b);
      bootMedians[r] = medianOfSorted(draw);
    }
    bootMedians.sort((a, b) => a - b);
    ciLow = percentileOfSorted(bootMedians, 2.5);
    ciHigh = percentileOfSorted(bootMedians, 97.5);
  }

  return {
    n,
    median: roundTo(med),
    p90: roundTo(p90),
    p95: roundTo(p95),
    min: roundTo(min),
    max: roundTo(max),
    mean: roundTo(mean),
    ci95: [roundTo(ciLow), roundTo(ciHigh)],
    runs: runs.map((v) => roundTo(v)),
  };
}

/**
 * Produce a strictly alternating trial schedule across arms (e.g. A, B, A, B, ...).
 */
export function alternatingSchedule(n, arms = ['A', 'B']) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  const armList = Array.isArray(arms) && arms.length > 0 ? arms : ['A', 'B'];
  const schedule = [];
  for (let i = 0; i < count; i += 1) {
    schedule.push({
      trialIndex: i,
      arm: armList[i % armList.length],
    });
  }
  return schedule;
}

/**
 * Hard non-inferiority gate: fails whenever `candidate < baseline - tolerance`.
 */
export function evaluateNonInferiority({
  baseline,
  candidate,
  metric,
  tolerance = 0,
}) {
  const b = Number(baseline);
  const c = Number(candidate);
  const tol = Math.max(0, Number(tolerance) || 0);
  const delta = c - b;
  const passed = Number.isFinite(b) && Number.isFinite(c) && c >= b - tol;
  return {
    metric: String(metric || 'unknown'),
    baseline: roundTo(b),
    candidate: roundTo(c),
    delta: roundTo(delta),
    tolerance: roundTo(tol),
    passed,
  };
}

/**
 * Locate the compiled `--release` `kite-ctx` binary.
 */
export function resolveReleaseBinary(explicitPath, repoRoot) {
  if (explicitPath && fs.existsSync(explicitPath)) {
    return path.resolve(explicitPath);
  }
  const root = repoRoot ? path.resolve(repoRoot) : process.cwd();
  const ext = process.platform === 'win32' ? '.exe' : '';
  const binName = `kite-ctx${ext}`;
  const candidates = [
    process.env.CARGO_TARGET_DIR
      ? path.join(process.env.CARGO_TARGET_DIR, 'release', binName)
      : null,
    path.join(root, 'src-tauri', 'target', 'release', binName),
    path.join(root, 'target', 'release', binName),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return path.resolve(candidate);
    }
  }
  throw new Error(
    'Release kite-ctx binary not found. Build first with: cargo build --manifest-path src-tauri/Cargo.toml --release -p kite-ctx-cli --bin kite-ctx',
  );
}

/**
 * Capture host hardware, OS, runtime, build profile, limiter, and error counts.
 */
export function collectHostDisclosure({
  binaryPath,
  buildProfile = 'release',
  limiter = '',
  errors = 0,
} = {}) {
  const cpus = os.cpus() || [];
  const cpuModel = cpus.length > 0 ? String(cpus[0].model || 'unknown').trim() : 'unknown';
  const ramGb = roundTo(os.totalmem() / (1024 * 1024 * 1024), 2);
  return {
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    platform: process.platform,
    cpus: cpus.length,
    cpu_model: cpuModel,
    ram_gb: ramGb,
    node_version: process.version,
    build_profile: buildProfile,
    binary_basename: binaryPath ? path.basename(binaryPath) : '',
    limiter: String(limiter || ''),
    errors: Number(errors) || 0,
    captured_at_iso: new Date().toISOString(),
  };
}
