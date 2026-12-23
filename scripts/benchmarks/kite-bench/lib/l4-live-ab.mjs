/**
 * Level 4 — Live Agent A/B Evaluation Harness (10-Task Catalog).
 *
 * Offline mode (default, $0 API cost): validates all 10 task specifications,
 * alternating A/B schedule (N >= 5 per arm), metric schema, and non-inferiority
 * gate wiring.
 *
 * Live mode (`dryRun: false` + `cmdTemplate`): runs alternating A (disabled) vs
 * B (v1.0 enabled) trials inside isolated detached git worktrees cleaned up in
 * `finally`, executes each task's `verifyCommand` for `Pass@1`, summarizes via
 * `stats.summarize`, and enforces `Pass@1 >= baseline`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { alternatingSchedule, evaluateNonInferiority, summarize } from './stats.mjs';

export const L4_METRIC_SCHEMA = [
  'passAt1',
  'wallMsLlm',
  'wallMsTools',
  'turns',
  'effectiveTokens',
  'usd',
  'kvHitPct',
  'turnsUnder150kPct',
];

export const L4_TASK_CATALOG = [
  {
    id: 'bugfix-01-cache-key-collision',
    category: 'bugfix',
    title: 'Fix cache key normalization on Windows path separators',
    prompt: 'Normalize relative path separators before hashing check-cache keys and add a regression test.',
    verifyCommand: 'node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/cmd_filters.rs'],
  },
  {
    id: 'bugfix-02-empty-diff-guard',
    category: 'bugfix',
    title: 'Guard empty git diff hunk parsing without panic',
    prompt: 'Ensure diff parser returns an empty hunk list on zero-byte input and cover it with a unit test.',
    verifyCommand: 'cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 lossless::',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/lossless.rs'],
  },
  {
    id: 'bugfix-03-ttl-gap-accounting',
    category: 'bugfix',
    title: 'Fix TTL gap accounting on idle session resume',
    prompt: 'Verify idle gap repayment is attributed to ttl_repay rather than comp_repay with zero residual.',
    verifyCommand: 'cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 ledger::',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/ledger.rs'],
  },
  {
    id: 'feature-01-capsule-depth-flag',
    category: 'multi-module-feature',
    title: 'Add depth filter flag to context capsule builder',
    prompt: 'Expose a max-depth option in capsule assembly and CLI argument parsing with unit coverage.',
    verifyCommand: 'cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/lib.rs', 'src-tauri/crates/kite-ctx/src/main.rs'],
  },
  {
    id: 'feature-02-report-json-export',
    category: 'multi-module-feature',
    title: 'Add structured JSON summary export to report helper',
    prompt: 'Add a deterministic summary payload helper shared by markdown and HTML benchmark renderers.',
    verifyCommand: 'node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs',
    expectedFiles: ['scripts/benchmarks/kite-bench/lib/report.mjs', 'scripts/benchmarks/kite-bench/run.mjs'],
  },
  {
    id: 'feature-03-health-check-latency-field',
    category: 'multi-module-feature',
    title: 'Include per-check latency budget warning in doctor report',
    prompt: 'Surface latency budget threshold warnings consistently in doctor JSON and CLI output.',
    verifyCommand: 'cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/doctor.rs', 'src-tauri/crates/kite-ctx/src/main.rs'],
  },
  {
    id: 'refactor-01-split-stats-helpers',
    category: 'large-refactor',
    title: 'Decompose percentile and bootstrap helpers cleanly',
    prompt: 'Extract reusable quantile and seeded PRNG helpers without changing numerical outputs.',
    verifyCommand: 'node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs',
    expectedFiles: ['scripts/benchmarks/kite-bench/lib/stats.mjs', 'scripts/benchmarks/kite-bench/kite-bench.test.mjs'],
  },
  {
    id: 'refactor-02-normalize-replay-schema',
    category: 'large-refactor',
    title: 'Unify replay report schema serialization helpers',
    prompt: 'Consolidate shared effective-token and USD delta calculations across replay scenarios.',
    verifyCommand: 'cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -- --test-threads=1 replay_v1::',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/replay_v1.rs', 'src-tauri/crates/kite-ctx/src/replay_bench.rs'],
  },
  {
    id: 'swarm-01-parallel-module-audit',
    category: 'parallel-swarm',
    title: 'Coordinate 4-worker read-only audit with shared prefix',
    prompt: 'Dispatch 4 parallel workers inspecting distinct crates using a shared repository capsule.',
    verifyCommand: 'node --test scripts/benchmarks/kite-bench/kite-bench.test.mjs',
    expectedFiles: ['scripts/benchmarks/kite-bench/lib/l4-live-ab.mjs', 'scripts/benchmarks/kite-bench/lib/l5-matrix.mjs'],
  },
  {
    id: 'swarm-02-singleflight-check-fanout',
    category: 'parallel-swarm',
    title: 'Verify 6-worker concurrent test request singleflight coalescing',
    prompt: 'Execute 6 parallel worker requests against the same check key and verify deduplicated execution.',
    verifyCommand: 'cargo check --manifest-path src-tauri/Cargo.toml -p kite-ctx',
    expectedFiles: ['src-tauri/crates/kite-ctx/src/lib.rs', 'scripts/benchmarks/kite-bench/lib/l1-systems.mjs'],
  },
];

const REQUIRED_CATEGORIES = ['bugfix', 'multi-module-feature', 'large-refactor', 'parallel-swarm'];

function countCategories(tasks) {
  const counts = {};
  for (const cat of REQUIRED_CATEGORIES) counts[cat] = 0;
  for (const task of tasks) {
    counts[task.category] = (counts[task.category] || 0) + 1;
  }
  return counts;
}

function validateTaskSpecs(tasks) {
  const errors = [];
  const seen = new Set();
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return ['L4 task catalog is empty.'];
  }
  for (const task of tasks) {
    if (!task.id || typeof task.id !== 'string') errors.push('Task missing valid string id.');
    if (seen.has(task.id)) errors.push(`Duplicate task id: ${task.id}`);
    seen.add(task.id);
    if (!REQUIRED_CATEGORIES.includes(task.category)) {
      errors.push(`Task "${task.id}" has invalid category "${task.category}".`);
    }
    if (!task.title || !task.prompt || !task.verifyCommand) {
      errors.push(`Task "${task.id}" is missing title, prompt, or verifyCommand.`);
    }
    if (!Array.isArray(task.expectedFiles) || task.expectedFiles.length === 0) {
      errors.push(`Task "${task.id}" must declare at least one expectedFile.`);
    }
  }
  return errors;
}

function parseTrialMetrics(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return {};
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        return JSON.parse(line);
      } catch {
        // continue scanning earlier lines
      }
    }
  }
  return {};
}

function summarizeArm(trials) {
  const pick = (key) => trials.map((t) => Number(t[key])).filter(Number.isFinite);
  const sumKey = (key) => { const s = pick(key); return s.length ? summarize(s) : null; };
  const passCount = trials.reduce((acc, t) => acc + (t.passAt1 ? 1 : 0), 0);
  const passFraction = trials.length ? passCount / trials.length : 0;
  return {
    trialCount: trials.length,
    passAt1Rate: Number((passFraction * 100).toFixed(2)),
    passAt1Fraction: passFraction,
    errorCount: trials.filter((t) => t.error).length,
    wallMsLlm: sumKey('wallMsLlm'),
    wallMsTools: sumKey('wallMsTools'),
    turns: sumKey('turns'),
    effectiveTokens: sumKey('effectiveTokens'),
    usd: sumKey('usd'),
    kvHitPct: sumKey('kvHitPct'),
    turnsUnder150kPct: sumKey('turnsUnder150kPct'),
  };
}

function renderCommand(template, task, arm, worktreeDir) {
  return template
    .replaceAll('{prompt}', task.prompt.replaceAll('"', '\\"'))
    .replaceAll('{task_id}', task.id)
    .replaceAll('{arm}', arm)
    .replaceAll('{worktree}', worktreeDir);
}

function executeWorktreeTrial({ repoRoot, task, arm, trialIndex, cmdTemplate }) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), `kite-bench-l4-${arm}-${trialIndex}-`));
  const wtDir = path.join(tmpBase, 'wt');
  const env = { ...process.env };
  if (arm === 'A') {
    env.KITE_CTX_NO_DAEMON = '1';
    env.KITE_CTX_DISABLED = '1';
  } else {
    delete env.KITE_CTX_NO_DAEMON;
    delete env.KITE_CTX_DISABLED;
  }

  try {
    execFileSync('git', ['worktree', 'add', '--detach', wtDir, 'HEAD'], {
      cwd: repoRoot, windowsHide: true, encoding: 'utf8',
    });
    const runOpts = { cwd: wtDir, env, shell: true, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 };
    const runStart = Date.now();
    const agentRes = spawnSync(renderCommand(cmdTemplate, task, arm, wtDir), { ...runOpts, windowsHide: true });
    const totalWallMs = Date.now() - runStart;
    const parsed = parseTrialMetrics(agentRes.stdout);
    const verifyStart = Date.now();
    const verifyRes = spawnSync(task.verifyCommand, { ...runOpts, windowsHide: true });
    const numOr = (v, fb = null) => (Number.isFinite(Number(v)) ? Number(v) : fb);

    return {
      trialIndex, taskId: task.id, category: task.category, arm,
      passAt1: verifyRes.status === 0 ? 1 : 0,
      wallMsLlm: numOr(parsed.wallMsLlm, totalWallMs),
      wallMsTools: numOr(parsed.wallMsTools, Date.now() - verifyStart),
      turns: numOr(parsed.turns), effectiveTokens: numOr(parsed.effectiveTokens),
      usd: numOr(parsed.usd), kvHitPct: numOr(parsed.kvHitPct),
      turnsUnder150kPct: numOr(parsed.turnsUnder150kPct),
      agentExitCode: agentRes.status, verifyExitCode: verifyRes.status,
      error: agentRes.error ? String(agentRes.error.message || agentRes.error) : null,
    };
  } catch (err) {
    return {
      trialIndex, taskId: task.id, category: task.category, arm,
      passAt1: 0, wallMsLlm: null, wallMsTools: null, turns: null,
      effectiveTokens: null, usd: null, kvHitPct: null, turnsUnder150kPct: null,
      agentExitCode: -1, verifyExitCode: -1, error: err?.message || String(err),
    };
  } finally {
    try { execFileSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: repoRoot, windowsHide: true, stdio: 'ignore' }); } catch {}
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
}

export function runL4LiveAb({
  repoRoot = process.cwd(),
  cmdTemplate = '',
  runs = 5,
  taskIds = null,
  dryRun = true,
} = {}) {
  const effectiveRuns = Math.max(5, Number.parseInt(runs, 10) || 5);
  const selectedTasks = Array.isArray(taskIds) && taskIds.length > 0
    ? L4_TASK_CATALOG.filter((t) => taskIds.includes(t.id))
    : L4_TASK_CATALOG;

  const validationErrors = validateTaskSpecs(selectedTasks);
  const categoryCounts = countCategories(selectedTasks);
  const rawSchedule = alternatingSchedule(effectiveRuns * 2, ['A', 'B']);
  const schedule = rawSchedule.map((step) => (typeof step === 'string' ? step : step.arm));
  const scheduleValid =
    schedule.length === effectiveRuns * 2 &&
    schedule.every((arm, idx) => arm === (idx % 2 === 0 ? 'A' : 'B'));
  if (!scheduleValid) {
    validationErrors.push('Alternating A/B schedule failed validation.');
  }

  if (dryRun || !cmdTemplate) {
    const gateSelfTest = evaluateNonInferiority({
      baseline: 1,
      candidate: 1,
      metric: 'Pass@1',
      tolerance: 0,
    });
    return {
      level: 'L4',
      mode: 'catalog-validated-offline',
      ok: validationErrors.length === 0 && gateSelfTest.passed !== false,
      apiCostUsd: 0,
      runsPerArm: effectiveRuns,
      schedule,
      taskCount: selectedTasks.length,
      categoryCounts,
      metricSchema: L4_METRIC_SCHEMA,
      tasks: selectedTasks,
      trials: [],
      summary: null,
      nonInferiorityGate: {
        status: 'schema-validated-offline',
        metric: 'Pass@1',
        passed: gateSelfTest.passed !== false,
        detail: 'Live LLM calls skipped ($0 cost); Pass@1 gate wired and validated offline.',
      },
      errors: validationErrors,
    };
  }

  const trials = [];
  let trialIndex = 0;
  for (const task of selectedTasks) {
    for (const arm of schedule) {
      trials.push(
        executeWorktreeTrial({
          repoRoot,
          task,
          arm,
          trialIndex,
          cmdTemplate,
        }),
      );
      trialIndex += 1;
    }
  }

  const armATrials = trials.filter((t) => t.arm === 'A');
  const armBTrials = trials.filter((t) => t.arm === 'B');
  const armA = summarizeArm(armATrials);
  const armB = summarizeArm(armBTrials);

  const nonInferiorityGate = evaluateNonInferiority({
    baseline: armA.passAt1Fraction,
    candidate: armB.passAt1Fraction,
    metric: 'Pass@1',
    tolerance: 0,
  });

  const trialErrors = trials.filter((t) => t.error).map((t) => `${t.taskId} [${t.arm}#${t.trialIndex}]: ${t.error}`);
  const errors = [...validationErrors, ...trialErrors];

  return {
    level: 'L4',
    mode: 'live-worktree-ab',
    ok: validationErrors.length === 0 && nonInferiorityGate.passed !== false,
    apiCostUsd: Number(
      trials.reduce((sum, t) => sum + (Number.isFinite(t.usd) ? t.usd : 0), 0).toFixed(4),
    ),
    runsPerArm: effectiveRuns,
    schedule,
    taskCount: selectedTasks.length,
    categoryCounts,
    metricSchema: L4_METRIC_SCHEMA,
    tasks: selectedTasks,
    trials,
    summary: { armA, armB },
    nonInferiorityGate,
    errors,
  };
}
