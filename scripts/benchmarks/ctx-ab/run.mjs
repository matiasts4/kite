#!/usr/bin/env node
/**
 * Level 4 — Live Alternating A/B Validation Runner CLI.
 *
 * Usage:
 *   node scripts/benchmarks/ctx-ab/run.mjs \
 *     --task short-smoke \
 *     --arm both \
 *     --runs 5 \
 *     --cmd "kite agent run --prompt {prompt}" \
 *     --out .kite/diagnostics/ctx-ab-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAlternatingSchedule, runSingleTrial } from './lib/runner.mjs';
import { aggregateReport, writeReports } from './lib/report.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function parseCliArgs(argv) {
  const args = {
    task: 'short-smoke',
    arm: 'both',
    runs: 3,
    cmd: '',
    out: path.join(process.cwd(), '.kite', 'diagnostics', 'ctx-ab'),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--task' && next) {
      args.task = next;
      i += 1;
    } else if (flag === '--arm' && next) {
      args.arm = next;
      i += 1;
    } else if (flag === '--runs' && next) {
      args.runs = Math.max(1, Number.parseInt(next, 10) || 1);
      i += 1;
    } else if (flag === '--cmd' && next) {
      args.cmd = next;
      i += 1;
    } else if (flag === '--out' && next) {
      args.out = path.resolve(next);
      i += 1;
    }
  }
  return args;
}

export function loadTaskSpec(taskArg) {
  const direct = path.resolve(taskArg);
  const candidates = [
    direct,
    path.join(direct, 'task.json'),
    path.join(__dirname, 'tasks', taskArg, 'task.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return JSON.parse(fs.readFileSync(candidate, 'utf8'));
    }
  }
  throw new Error(`Could not resolve task spec for: ${taskArg}`);
}

export function executeBenchmarkSuite({ task, arm, runs, cmd, out }) {
  if (!cmd) {
    throw new Error('--cmd <template> is required');
  }
  const schedule = buildAlternatingSchedule(runs, arm);
  const trials = [];
  for (const step of schedule) {
    const trial = runSingleTrial({
      trialIndex: step.trialIndex,
      arm: step.arm,
      task,
      cmdTemplate: cmd,
      outDir: out,
    });
    trials.push(trial);
  }
  const summary = aggregateReport(trials, task);
  const paths = writeReports(out, summary);
  return { summary, paths };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const cli = parseCliArgs(process.argv.slice(2));
  const task = loadTaskSpec(cli.task);
  const { summary, paths } = executeBenchmarkSuite({ ...cli, task });
  process.stdout.write(
    `Completed ${summary.validTrials}/${summary.totalTrials} valid trials -> ${paths.mdPath}\n`,
  );
}
