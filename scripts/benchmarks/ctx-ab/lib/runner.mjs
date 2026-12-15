/**
 * Isolated A/B trial runner with alternating schedule, anti-silent-fallback gate,
 * and objective command / transcript-contains graders.
 *
 * Windows subprocess hygiene: every spawnSync call sets `windowsHide: true`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { computeSessionMetrics, parseTranscriptJsonl } from './metrics.mjs';

/**
 * Build a strict alternating trial schedule (`baseline, optimized, baseline, optimized, ...`)
 * to neutralize provider cache-warming and time-of-day load drift.
 */
export function buildAlternatingSchedule(runs, armMode = 'both') {
  const n = Math.max(1, Number.parseInt(String(runs ?? 1), 10) || 1);
  const schedule = [];
  for (let i = 0; i < n; i += 1) {
    if (armMode === 'both') {
      schedule.push({ trialIndex: schedule.length + 1, arm: 'baseline' });
      schedule.push({ trialIndex: schedule.length + 1, arm: 'optimized' });
    } else if (armMode === 'baseline' || armMode === 'optimized') {
      schedule.push({ trialIndex: schedule.length + 1, arm: armMode });
    } else {
      throw new Error(`Unsupported arm mode: ${armMode}`);
    }
  }
  return schedule;
}

/**
 * Verify that an `optimized` run actually activated the optimizer (anti-silent-fallback).
 */
export function checkAntiSilentFallback({ arm, metrics, dbPath }) {
  if (arm !== 'optimized') {
    return { degraded: false, reason: null };
  }
  if ((metrics?.optimizerTelemetryCount ?? 0) > 0) {
    return { degraded: false, reason: null };
  }
  if (dbPath && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
    return { degraded: false, reason: null };
  }
  return {
    degraded: true,
    reason: 'optimized arm produced zero optimizer telemetry or store activity (possible silent fallback)',
  };
}

/**
 * Execute an objective task grader (`command` or `transcript-contains`).
 */
export function runObjectiveGrader(task, { workspaceDir, transcriptText }) {
  const grader = task?.grader ?? { type: 'transcript-contains', patterns: [] };

  if (grader.type === 'command') {
    const cmd = grader.command;
    const args = Array.isArray(grader.args) ? grader.args : [];
    const res = spawnSync(cmd, args, {
      cwd: workspaceDir,
      encoding: 'utf8',
      windowsHide: true,
      shell: Boolean(grader.shell),
      timeout: grader.timeoutMs ?? 60_000,
    });
    const passed = res.status === 0 ? 1 : 0;
    return {
      score: passed,
      passed,
      total: 1,
      details: `exit=${res.status ?? -1}\n${res.stdout ?? ''}${res.stderr ?? ''}`.trim(),
    };
  }

  if (grader.type === 'transcript-contains') {
    const patterns = Array.isArray(grader.patterns) ? grader.patterns : [];
    if (patterns.length === 0) {
      return { score: 1, passed: 1, total: 1, details: 'no patterns configured' };
    }
    const text = transcriptText ?? '';
    let passed = 0;
    const missing = [];
    for (const pat of patterns) {
      if (text.includes(pat)) {
        passed += 1;
      } else {
        missing.push(pat);
      }
    }
    const total = patterns.length;
    return {
      score: passed / total,
      passed,
      total,
      details: missing.length === 0 ? 'all patterns matched' : `missing: ${missing.join(', ')}`,
    };
  }

  throw new Error(`Unsupported grader type: ${grader.type}`);
}

function interpolateTemplate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (_, key) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  );
}

/**
 * Execute a single isolated trial in a fresh temp HOME and workspace directory.
 */
export function runSingleTrial({
  trialIndex,
  arm,
  task,
  cmdTemplate,
  outDir,
  execFn = spawnSync,
}) {
  const trialTag = `trial-${String(trialIndex).padStart(3, '0')}-${arm}`;
  const trialDir = path.join(outDir, 'trials', trialTag);
  fs.mkdirSync(trialDir, { recursive: true });

  const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), `kite-ctx-ab-${trialTag}-`));
  const isolatedHome = path.join(isolatedRoot, 'home');
  const workspaceDir = path.join(isolatedRoot, 'workspace');
  fs.mkdirSync(isolatedHome, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  if (task?.files && typeof task.files === 'object') {
    for (const [relPath, content] of Object.entries(task.files)) {
      const target = path.join(workspaceDir, relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(content), 'utf8');
    }
  }

  const transcriptPath = path.join(trialDir, 'transcript.jsonl');
  const dbPath = path.join(isolatedHome, '.kite', 'ctx', 'store.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const promptText = task?.prompt ?? 'Complete the assigned task.';
  const renderedCmd = interpolateTemplate(cmdTemplate, {
    arm,
    prompt: promptText,
    workspace: workspaceDir,
    transcript: transcriptPath,
    home: isolatedHome,
    taskId: task?.id ?? 'unknown',
  });

  const env = {
    ...process.env,
    HOME: isolatedHome,
    USERPROFILE: isolatedHome,
    KITE_CTX_ARM: arm,
    KITE_CTX_DB_PATH: dbPath,
    KITE_CTX_FOLD: arm === 'optimized' ? 'auto' : 'off',
    KITE_CTX_OUTPUT_STEERING: arm === 'optimized' ? 'on' : 'off',
    KITE_CTX_REASONING_DROP: arm === 'optimized' ? 'on' : 'off',
    KITE_CTX_IMAGE_RESCALE: arm === 'optimized' ? 'on' : 'off',
  };

  const startedAt = Date.now();
  const proc = execFn(renderedCmd, {
    cwd: workspaceDir,
    env,
    encoding: 'utf8',
    shell: true,
    windowsHide: true,
    timeout: task?.timeoutMs ?? 300_000,
  });
  const durationMs = Date.now() - startedAt;

  let transcriptText = '';
  if (fs.existsSync(transcriptPath)) {
    transcriptText = fs.readFileSync(transcriptPath, 'utf8');
  } else if (proc.stdout) {
    transcriptText = proc.stdout;
    fs.writeFileSync(transcriptPath, transcriptText, 'utf8');
  } else {
    fs.writeFileSync(transcriptPath, '', 'utf8');
  }

  const events = parseTranscriptJsonl(transcriptText);
  const metrics = computeSessionMetrics(events);
  const health = checkAntiSilentFallback({ arm, metrics, dbPath });
  const grade = runObjectiveGrader(task, { workspaceDir, transcriptText });

  const result = {
    trialIndex,
    arm,
    taskId: task?.id ?? 'unknown',
    exitCode: proc.status ?? -1,
    durationMs,
    degraded: health.degraded,
    degradedReason: health.reason,
    metrics,
    grade,
  };

  fs.writeFileSync(path.join(trialDir, 'metrics.json'), JSON.stringify(result, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(trialDir, 'grade.log'),
    `score=${grade.score} (${grade.passed}/${grade.total})\n${grade.details}\n`,
    'utf8',
  );

  try {
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of temp workspace
  }

  return result;
}
