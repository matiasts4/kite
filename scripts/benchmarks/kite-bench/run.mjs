#!/usr/bin/env node
/**
 * `kite-bench` CLI Runner — 5-Level Industry Benchmark Suite (L1–L5).
 *
 * Flags:
 *   --levels l1,l2,l3,l4,l5
 *   --trials 7
 *   --skip-large
 *   --commit-limit 50
 *   --live
 *   --cmd <template>
 *   --runs 5
 *   --out <dir>
 *   --no-write-docs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectHostDisclosure, resolveReleaseBinary } from './lib/stats.mjs';
import { runL1Systems } from './lib/l1-systems.mjs';
import { runL2IrQuality } from './lib/l2-ir-quality.mjs';
import { runL3Replay } from './lib/l3-replay.mjs';
import { runL4LiveAb } from './lib/l4-live-ab.mjs';
import { buildL5Matrix } from './lib/l5-matrix.mjs';
import { writeSuiteArtifacts } from './lib/report.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export function parseCliArgs(argv) {
  const args = {
    levels: ['l1', 'l2', 'l3', 'l4', 'l5'],
    trials: 7,
    skipLarge: false,
    commitLimit: 50,
    live: false,
    cmd: '',
    runs: 5,
    out: path.join(__dirname, 'results'),
    writeDocs: true,
    repoRoot: DEFAULT_REPO_ROOT,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--levels' && next) {
      args.levels = next
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      i += 1;
    } else if (flag === '--trials' && next) {
      args.trials = Math.max(1, Number.parseInt(next, 10) || 7);
      i += 1;
    } else if (flag === '--skip-large') {
      args.skipLarge = true;
    } else if (flag === '--commit-limit' && next) {
      args.commitLimit = Math.max(1, Number.parseInt(next, 10) || 50);
      i += 1;
    } else if (flag === '--live') {
      args.live = true;
    } else if (flag === '--cmd' && next) {
      args.cmd = next;
      i += 1;
    } else if (flag === '--runs' && next) {
      args.runs = Math.max(5, Number.parseInt(next, 10) || 5);
      i += 1;
    } else if (flag === '--out' && next) {
      args.out = path.resolve(next);
      i += 1;
    } else if (flag === '--no-write-docs') {
      args.writeDocs = false;
    }
  }
  return args;
}

function loadBaselineV06(repoRoot) {
  const baselinePath = path.join(
    repoRoot,
    'docs',
    'benchmarks',
    'baselines',
    'v0.6.0-baseline.json',
  );
  if (!fs.existsSync(baselinePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  } catch {
    return null;
  }
}

export async function runSuite(cli) {
  const selected = new Set(cli.levels);
  const baselineV06 = loadBaselineV06(cli.repoRoot);
  const binaryPath = resolveReleaseBinary(null, cli.repoRoot);

  let l1 = null;
  let l2 = null;
  let l3 = null;
  let l4 = null;
  let l5 = null;

  if (selected.has('l1')) {
    l1 = await runL1Systems({ binaryPath, repoRoot: cli.repoRoot, trials: cli.trials, skipLarge: cli.skipLarge });
  }
  if (selected.has('l2')) {
    l2 = await runL2IrQuality({ binaryPath, repoRoot: cli.repoRoot, commitLimit: cli.commitLimit });
  }
  if (selected.has('l3')) {
    l3 = runL3Replay({ binaryPath, repoRoot: cli.repoRoot });
  }
  if (selected.has('l4')) {
    l4 = runL4LiveAb({ repoRoot: cli.repoRoot, cmdTemplate: cli.cmd, runs: cli.runs, dryRun: !cli.live });
  }
  if (selected.has('l5')) {
    l5 = buildL5Matrix({ baselineV06, l1, l2, l3, l4 });
  }

  const countErrors = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const errorCount =
    countErrors(l1?.errors) +
    countErrors(l2?.errors) +
    countErrors(l3?.errors) +
    countErrors(l4?.errors);

  const l1Ok = !l1 || countErrors(l1.errors) === 0;
  const l2Ok = !l2 || (l2.ok !== false && l2.non_inferiority?.passed !== false && countErrors(l2.errors) === 0);
  const l3Ok =
    !l3 ||
    (l3.ok !== false &&
      l3.report?.all_residuals_zero === true &&
      l3.report?.all_recall_non_inferior === true);
  const l4Ok = !l4 || l4.ok !== false;
  const gatesPassed = l1Ok && l2Ok && l3Ok && l4Ok;

  const hostDisclosure = collectHostDisclosure({
    binaryPath,
    buildProfile: 'release',
    limiter: Array.isArray(l1?.limiters) && l1.limiters.length
      ? l1.limiters.join('; ')
      : 'Local Windows NTFS/pipe IPC + CLI process spawn overhead',
    errors: errorCount,
  });

  const bundle = {
    schemaVersion: 'kite-bench-v1',
    generatedAt: new Date().toISOString(),
    verdict: gatesPassed ? 'pass' : 'fail',
    gates: {
      l1ZeroErrors: l1 ? l1Ok : null,
      l2NonInferiority: l2 ? l2Ok : null,
      l3ResidualsZero: l3 ? l3.report?.all_residuals_zero === true : null,
      l3RecallNonInferior: l3 ? l3.report?.all_recall_non_inferior === true : null,
      l4NonInferiority: l4 ? l4Ok : null,
      passed: gatesPassed,
    },
    config: {
      levels: cli.levels,
      trials: cli.trials,
      skipLarge: cli.skipLarge,
      commitLimit: cli.commitLimit,
      live: cli.live,
      runs: cli.runs,
    },
    host: hostDisclosure,
    baselineLoaded: Boolean(baselineV06),
    l1,
    l2,
    l3,
    l4,
    l5,
  };

  const artifacts = writeSuiteArtifacts(bundle, {
    repoRoot: cli.repoRoot,
    outDir: cli.out,
    writeDocs: cli.writeDocs,
  });

  return { bundle, artifacts };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const cli = parseCliArgs(process.argv.slice(2));
  runSuite(cli)
    .then(({ bundle, artifacts }) => {
      const summary = {
        verdict: bundle.verdict,
        gates: bundle.gates,
        levelsExecuted: bundle.config.levels,
        errorCount: bundle.host?.errors ?? bundle.host?.errorCount ?? 0,
        artifacts,
      };
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      if (!bundle.gates.passed) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      process.stderr.write(`${err?.stack || err?.message || String(err)}\n`);
      process.exitCode = 1;
    });
}
