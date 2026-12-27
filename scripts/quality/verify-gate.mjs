import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeRelPath, resolveTargetFiles, walkFiles } from './git-diff-files.mjs';
import { cleanArtifacts, formatBytes } from '../clean-artifacts.mjs';
import { parseCargoWarningSummary } from './perf-hygiene-lint.mjs';
import {
  HIGH_FAN_IN_VITEST_PATTERNS,
  MAX_VITEST_RELATED_FILES,
  PARALLEL_STATIC_STAGE_IDS,
  buildCargoStageCommands,
  buildVerifierHandoffMarkdown,
  computeGateVerdict,
  extractE2eArtifactDirs,
  groupStagesForExecution,
  isTestFile,
  planGateExecution,
  resolveAffectedVitestFiles,
} from './verify-gate-planner.mjs';

export {
  HIGH_FAN_IN_VITEST_PATTERNS,
  MAX_VITEST_RELATED_FILES,
  PARALLEL_STATIC_STAGE_IDS,
  buildCargoStageCommands,
  buildVerifierHandoffMarkdown,
  computeGateVerdict,
  extractE2eArtifactDirs,
  groupStagesForExecution,
  isTestFile,
  planGateExecution,
  resolveAffectedVitestFiles,
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'gate.config.json');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const CLEAN_COOLDOWN_MS = 30 * 60 * 1000;
const STAGE_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

function runShellStageAsync(command, cwd) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(command, {
      cwd,
      env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    const onData = (buf) => {
      if (totalBytes + buf.length <= STAGE_MAX_BUFFER_BYTES) {
        chunks.push(buf);
        totalBytes += buf.length;
      } else if (!truncated) {
        const remaining = STAGE_MAX_BUFFER_BYTES - totalBytes;
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);

    let spawnError = '';
    child.on('error', (err) => {
      spawnError = `[verify-gate] stage spawn error: ${err.message}`;
    });

    child.on('close', (code) => {
      const durationMs = Date.now() - startedAt;
      const body = Buffer.concat(chunks).toString('utf8');
      const output = `${body}\n${spawnError}`.trim();
      const tail = output
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .slice(-12)
        .join('\n');
      resolve({
        ok: code === 0 && !spawnError,
        exitCode: code ?? 1,
        durationMs,
        output,
        tail,
      });
    });
  });
}

function collectRecentE2eScreenshots(repoRoot, e2eArtifactsRel, startedAfterMs) {
  const e2eRoot = path.join(repoRoot, e2eArtifactsRel);
  if (!fs.existsSync(e2eRoot)) return [];
  const allPngs = walkFiles(e2eRoot, repoRoot, { extensions: ['.png'], ignoreDirs: new Set() });
  return allPngs.filter((rel) => {
    try {
      const stat = fs.statSync(path.join(repoRoot, rel));
      return stat.mtimeMs >= startedAfterMs - 2000;
    } catch {
      return false;
    }
  });
}

function collectE2eScreenshotsForRun(repoRoot, e2eArtifactsRel, e2eOutput, startedAfterMs) {
  const scopedDirs = extractE2eArtifactDirs(e2eOutput, repoRoot);
  if (scopedDirs.length > 0) {
    const pngs = new Set();
    for (const relDir of scopedDirs) {
      const absDir = path.join(repoRoot, relDir);
      if (!fs.existsSync(absDir)) continue;
      for (const png of walkFiles(absDir, repoRoot, { extensions: ['.png'], ignoreDirs: new Set() })) {
        pngs.add(png);
      }
    }
    return [...pngs].sort();
  }
  return collectRecentE2eScreenshots(repoRoot, e2eArtifactsRel, startedAfterMs);
}

function parseCliArgs(argv) {
  let configPath = DEFAULT_CONFIG_PATH;
  let profile = 'standard';
  let profileExplicit = false;
  let tier = null;
  const specs = [];
  let baseRef = null;
  let staged = false;
  let all = false;
  let dryRun = false;
  let skipE2e = false;
  let allowIncomplete = false;
  let continueOnError = false;
  let rebuildRust = false;
  let noClean = false;
  let json = false;
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile' && argv[i + 1]) {
      profile = argv[i + 1];
      profileExplicit = true;
      i += 1;
    } else if (arg.startsWith('--profile=')) {
      profile = arg.slice('--profile='.length);
      profileExplicit = true;
    } else if (arg === '--tier' && argv[i + 1]) {
      tier = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--tier=')) {
      tier = arg.slice('--tier='.length);
    } else if ((arg === '--spec' || arg === '--specs') && argv[i + 1]) {
      specs.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (arg.startsWith('--spec=')) {
      specs.push(...arg.slice('--spec='.length).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith('--specs=')) {
      specs.push(...arg.slice('--specs='.length).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg === '--base' && argv[i + 1]) {
      baseRef = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--base=')) {
      baseRef = arg.slice('--base='.length);
    } else if (arg === '--config' && argv[i + 1]) {
      configPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--staged') staged = true;
    else if (arg === '--all') all = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--skip-e2e') skipE2e = true;
    else if (arg === '--allow-incomplete') allowIncomplete = true;
    else if (arg === '--continue-on-error') continueOnError = true;
    else if (arg === '--rebuild-rust') rebuildRust = true;
    else if (arg === '--no-clean') noClean = true;
    else if (arg === '--json') json = true;
    else if (arg === '--files' && argv[i + 1]) {
      files.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (!arg.startsWith('-')) {
      files.push(arg);
    }
  }

  return {
    configPath,
    profile,
    profileExplicit,
    tier,
    specs,
    baseRef,
    staged,
    all,
    files,
    dryRun,
    skipE2e,
    allowIncomplete,
    continueOnError,
    rebuildRust,
    noClean,
    json,
  };
}

function buildDesignCommand(opts) {
  const parts = ['node', 'scripts/quality/verify-design.mjs'];
  if (opts.files.length > 0) parts.push('--files', opts.files.join(','));
  else if (opts.all) parts.push('--all');
  else if (opts.staged) parts.push('--staged');
  else if (opts.baseRef) parts.push('--base', opts.baseRef);
  return parts.join(' ');
}

function resolveSanitizerScriptPath(repoRoot) {
  const localPath = path.join(repoRoot, '.kite', 'sanitizer', 'audit-references.mjs');
  if (fs.existsSync(localPath)) return localPath;
  try {
    const dotGit = path.join(repoRoot, '.git');
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const raw = fs.readFileSync(dotGit, 'utf8').trim();
      const match = raw.match(/^gitdir:\s*(.+)$/i);
      if (match && match[1]) {
        const gitDir = path.resolve(repoRoot, match[1].trim());
        const commondirFile = path.join(gitDir, 'commondir');
        const commonDir = fs.existsSync(commondirFile)
          ? path.resolve(gitDir, fs.readFileSync(commondirFile, 'utf8').trim())
          : gitDir;
        if (path.basename(commonDir) === '.git') {
          const mainRoot = path.dirname(commonDir);
          const sharedPath = path.join(mainRoot, '.kite', 'sanitizer', 'audit-references.mjs');
          if (fs.existsSync(sharedPath)) return sharedPath;
        }
      }
    }
  } catch {
    // Best-effort worktree fallback
  }
  return null;
}

function buildAgentContractsCommand(opts) {
  const parts = ['node', 'scripts/quality/verify-agent-contracts.mjs', '--diff'];
  if (opts.files.length > 0) parts.push('--files', opts.files.join(','));
  else if (opts.staged) parts.push('--staged');
  else if (opts.baseRef) parts.push('--base', opts.baseRef);
  return parts.join(' ');
}

function recordNonRunnableStage(stage, stageResults, onIncomplete) {
  const status = stage.skippedByFlag ? 'skipped' : 'not-applicable';
  const reason = stage.skipReason || stage.notApplicableReason || 'Not applicable';
  if (stage.skippedByFlag) onIncomplete(reason);
  console.log(`  [${status.toUpperCase()}] ${stage.id}: ${reason}`);
  stageResults.push({ id: stage.id, status, durationMs: 0, exitCode: 0, summary: reason });
}

export function evaluateCargoWarningRatchet(stageId, output, budgets = { crates: 0, monolith: 110 }) {
  if (!String(stageId || '').startsWith('cargo')) {
    return { checked: false, ok: true, warningCount: 0, byCrate: {}, maxAllowed: null, reason: null };
  }
  const summary = parseCargoWarningSummary(output);
  const isStandaloneCrates = stageId === 'cargo:crates';
  const maxAllowed = isStandaloneCrates
    ? Number(budgets?.crates ?? 0)
    : Number(budgets?.monolith ?? 110);
  const ok = !Number.isFinite(maxAllowed) || summary.totalWarnings <= maxAllowed;
  const reason = ok
    ? null
    : `Cargo warning ratchet failed on '${stageId}': ${summary.totalWarnings} compiler warning(s) > budget ${maxAllowed}. Fix warnings without mutating RUSTFLAGS.`;
  return {
    checked: true,
    ok,
    warningCount: summary.totalWarnings,
    byCrate: summary.byCrate,
    maxAllowed,
    reason,
  };
}

function recordStageOutcome(stage, res, stageResults, warningBudgets) {
  const ratchet = res.ok
    ? evaluateCargoWarningRatchet(stage.id, res.output || '', warningBudgets)
    : { checked: false, ok: true, warningCount: 0, reason: null };
  const effectiveOk = res.ok && ratchet.ok;
  const firstSummaryLine = !ratchet.ok
    ? ratchet.reason
    : res.tail
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .pop() || (res.ok ? 'Passed' : `Exit code ${res.exitCode}`);
  const entry = {
    id: stage.id,
    command: stage.command,
    status: effectiveOk ? 'passed' : 'failed',
    durationMs: res.durationMs,
    exitCode: effectiveOk ? res.exitCode : (res.exitCode || 1),
    summary: firstSummaryLine.slice(0, 220),
  };
  if (ratchet.checked) {
    entry.warningCount = ratchet.warningCount;
  }
  stageResults.push(entry);
  if (effectiveOk) {
    const warnSuffix = ratchet.checked && ratchet.warningCount > 0 ? `, ${ratchet.warningCount} warning(s)` : '';
    console.log(`  [PASS] ${stage.id} (${res.durationMs}ms${warnSuffix})`);
  } else {
    console.error(`  [FAIL] ${stage.id} (${res.durationMs}ms, exit ${entry.exitCode})`);
    if (!ratchet.ok) {
      console.error(`    | ${ratchet.reason}`);
    } else if (res.tail) {
      console.error(res.tail.split(/\r?\n/).map((l) => `    | ${l}`).join('\n'));
    }
  }
  return effectiveOk;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(opts.configPath, 'utf8'));
  const target = resolveTargetFiles(REPO_ROOT, {
    files: opts.files,
    all: opts.all,
    staged: opts.staged,
    baseRef: opts.baseRef,
    scanDirs: ['src', 'src-tauri/src', 'src-tauri/crates', 'scripts', 'public'],
  });

  const plan = planGateExecution(config, target.files, {
    profile: opts.profileExplicit ? opts.profile : undefined,
    tier: opts.tier,
    specs: opts.specs,
    all: opts.all,
  });
  const stageCommands = [];

  for (const stageId of plan.stages) {
    if (stageId === 'ipc') {
      stageCommands.push({ id: 'ipc', command: 'node scripts/quality/verify-ipc.mjs' });
    } else if (stageId === 'design') {
      stageCommands.push({ id: 'design', command: buildDesignCommand(opts) });
    } else if (stageId === 'agent-contracts') {
      if (plan.shouldRunAgentContracts) {
        stageCommands.push({ id: 'agent-contracts', command: buildAgentContractsCommand(opts) });
      } else {
        stageCommands.push({
          id: 'agent-contracts',
          command: null,
          notApplicableReason: 'No agent, template, routine, or dispatch contract files changed',
        });
      }
    } else if (stageId === 'sanitizer') {
      const sanitizerPath = resolveSanitizerScriptPath(REPO_ROOT);
      const localSanitizer = path.join(REPO_ROOT, '.kite', 'sanitizer', 'audit-references.mjs');
      const sanitizerCmd = sanitizerPath
        ? sanitizerPath === localSanitizer
          ? config.gate.sanitizerCommand
          : `node "${sanitizerPath}" --check`
        : null;
      stageCommands.push({
        id: 'sanitizer',
        command: sanitizerCmd,
        skipReason: sanitizerCmd ? null : 'Local .kite/sanitizer not present in this environment',
      });
    } else if (stageId === 'quality-tests') {
      if (plan.shouldRunQualityTests) {
        stageCommands.push({ id: 'quality-tests', command: 'node --test scripts/quality/quality.test.mjs' });
      } else {
        stageCommands.push({
          id: 'quality-tests',
          command: null,
          notApplicableReason: 'No scripts/quality/ files changed',
        });
      }
    } else if (stageId === 'tsc') {
      if (plan.shouldRunTsc) {
        stageCommands.push({ id: 'tsc', command: 'npx tsc --noEmit' });
      } else {
        stageCommands.push({
          id: 'tsc',
          command: null,
          notApplicableReason: 'No src/ or contracts/ files changed',
        });
      }
    } else if (stageId === 'vitest') {
      const existingRelated = plan.vitestRelatedFiles.filter((p) => fs.existsSync(path.join(REPO_ROOT, p)));
      if (existingRelated.length > 0) {
        const resolvedTests = resolveAffectedVitestFiles(REPO_ROOT, existingRelated, plan.vitestPaths);
        if (resolvedTests.length > 0) {
          stageCommands.push({
            id: 'vitest',
            command: `npx vitest run ${resolvedTests.join(' ')}`,
          });
        } else if (plan.vitestPaths.length > 0) {
          const existing = plan.vitestPaths.filter((p) => fs.existsSync(path.join(REPO_ROOT, p)));
          stageCommands.push({
            id: 'vitest',
            command: existing.length > 0 ? `npx vitest run ${existing.join(' ')}` : null,
            notApplicableReason: existing.length > 0 ? null : 'No affected Vitest suites found for changed files',
          });
        } else {
          stageCommands.push({
            id: 'vitest',
            command: null,
            notApplicableReason: 'No Vitest test files import the changed source file(s)',
          });
        }
      } else if (plan.vitestPaths.length > 0) {
        const existing = plan.vitestPaths.filter((p) => fs.existsSync(path.join(REPO_ROOT, p)));
        stageCommands.push({
          id: 'vitest',
          command: existing.length > 0 ? `npx vitest run ${existing.join(' ')}` : null,
          skipReason: existing.length > 0 ? null : 'No affected Vitest paths matched',
        });
      } else {
        stageCommands.push({
          id: 'vitest',
          command: null,
          notApplicableReason: 'No frontend source paths affected in this slice',
        });
      }
    } else if (stageId === 'vitest-all') {
      stageCommands.push({ id: 'vitest-all', command: 'npx vitest run' });
    } else if (stageId === 'cargo') {
      stageCommands.push(...buildCargoStageCommands(plan));
    } else if (stageId === 'cargo-all') {
      stageCommands.push({
        id: 'cargo-all',
        command: 'cargo test --manifest-path src-tauri/Cargo.toml --workspace',
      });
    } else if (stageId === 'e2e' || stageId === 'e2e-all') {
      const specs = stageId === 'e2e-all' ? [] : plan.e2eSpecs;
      const shouldRunE2e = plan.tier !== 'micro' && (stageId === 'e2e-all' || specs.length > 0);
      if (!shouldRunE2e) {
        stageCommands.push({
          id: stageId,
          command: null,
          notApplicableReason:
            plan.tier === 'micro'
              ? 'Tier 1 (micro) skips Desktop CDP E2E'
              : 'No desktop UI/runtime areas matched for CDP E2E',
        });
      } else if (opts.skipE2e) {
        stageCommands.push({
          id: stageId,
          command: null,
          skippedByFlag: true,
          skipReason: 'Skipped via --skip-e2e (marks gate INCOMPLETE; cannot close ODD)',
        });
      } else {
        if (plan.needsRustRebuild && opts.rebuildRust) {
          stageCommands.push({ id: 'rust-debug-build', command: config.gate.rustRebuildCommand });
        }
        const specFlags = specs.map((s) => `--spec ${s}`).join(' ');
        stageCommands.push({
          id: stageId,
          command: specFlags ? `node scripts/e2e/run.mjs ${specFlags}` : 'node scripts/e2e/run.mjs',
        });
      }
    }
  }

  if (opts.dryRun) {
    const drySummary = {
      scope: target.scopeLabel,
      profile: plan.profile,
      tier: plan.tier,
      visualReviewMode: plan.visualReviewMode,
      e2eSpecs: plan.e2eSpecs,
      changedFilesCount: plan.changedFiles.length,
      matchedAreas: plan.matchedAreas,
      needsRustRebuild: plan.needsRustRebuild,
      needsVisualReview: plan.needsVisualReview,
      stages: stageCommands,
    };
    if (opts.json) {
      console.log(JSON.stringify(drySummary, null, 2));
    } else {
      console.log(`[verify:gate --dry-run] Profile: ${plan.profile} | Tier: ${plan.tier} | Scope: ${target.scopeLabel} (${plan.changedFiles.length} file(s))`);
      console.log(`  Matched areas: ${plan.matchedAreas.join(', ') || '(none)'}`);
      console.log(`  E2E specs: ${plan.e2eSpecs.join(', ') || '(none)'}`);
      console.log(`  Rust rebuild needed before CDP: ${plan.needsRustRebuild ? 'YES' : 'no'}`);
      console.log(`  Visual review required: ${plan.needsVisualReview ? 'YES' : 'no'} (mode: ${plan.visualReviewMode})`);
      console.log('  Planned stages:');
      for (const s of stageCommands) {
        console.log(`    - [${s.id}] ${s.command || `(${s.notApplicableReason || s.skipReason})`}`);
      }
    }
    process.exit(0);
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const artifactsDir = path.join(REPO_ROOT, config.gate.artifactsRoot, timestamp);
  fs.mkdirSync(artifactsDir, { recursive: true });

  const stageResults = [];
  let anyFailed = false;
  let incompleteReason = null;
  let e2eStartedAt = null;
  let e2eOutput = '';

  console.log(`[verify:gate] Profile: ${plan.profile} | Tier: ${plan.tier} | Scope: ${target.scopeLabel} (${plan.changedFiles.length} file(s))`);

  const executionGroups = groupStagesForExecution(stageCommands);
  for (const group of executionGroups) {
    if (group.parallel) {
      if (anyFailed && !opts.continueOnError) {
        for (const stage of group.stages) {
          if (!stage.command) {
            recordNonRunnableStage(stage, stageResults, (r) => { incompleteReason = r; });
          } else {
            stageResults.push({
              id: stage.id,
              status: 'skipped',
              durationMs: 0,
              exitCode: 0,
              summary: 'Skipped after prior stage failure (use --continue-on-error to collect all)',
            });
          }
        }
        continue;
      }
      const runnableStages = group.stages.filter((s) => Boolean(s.command));
      if (runnableStages.length > 1) {
        console.log(`  [PARALLEL] Running ${runnableStages.length} static stages concurrently: ${runnableStages.map((s) => s.id).join(', ')}`);
      }
      for (const stage of runnableStages) {
        console.log(`  [RUN] ${stage.id} -> ${stage.command}`);
      }
      const settled = await Promise.all(
        group.stages.map(async (stage) => ({
          stage,
          res: stage.command ? await runShellStageAsync(stage.command, REPO_ROOT) : null,
        })),
      );
      for (const { stage, res } of settled) {
        if (!stage.command) {
          recordNonRunnableStage(stage, stageResults, (r) => { incompleteReason = r; });
        } else {
          const stageOk = recordStageOutcome(stage, res, stageResults, config.gate.cargoWarningBudgets);
          if (!stageOk) anyFailed = true;
        }
      }
      continue;
    }

    for (const stage of group.stages) {
      if (!stage.command) {
        recordNonRunnableStage(stage, stageResults, (r) => { incompleteReason = r; });
        continue;
      }
      if (anyFailed && !opts.continueOnError) {
        stageResults.push({
          id: stage.id,
          status: 'skipped',
          durationMs: 0,
          exitCode: 0,
          summary: 'Skipped after prior stage failure (use --continue-on-error to collect all)',
        });
        continue;
      }
      console.log(`  [RUN] ${stage.id} -> ${stage.command}`);
      if (stage.id === 'e2e' || stage.id === 'e2e-all') e2eStartedAt = Date.now();
      const res = await runShellStageAsync(stage.command, REPO_ROOT);
      if (stage.id === 'e2e' || stage.id === 'e2e-all') e2eOutput = res.output || '';
      const stageOk = recordStageOutcome(stage, res, stageResults, config.gate.cargoWarningBudgets);
      if (!stageOk) anyFailed = true;
    }
  }

  const screenshots = e2eStartedAt
    ? collectE2eScreenshotsForRun(REPO_ROOT, config.gate.e2eArtifactsRoot, e2eOutput, e2eStartedAt)
    : [];

  const { verdict, reason, exitCode } = computeGateVerdict({
    anyFailed,
    incompleteReason,
    profile: plan.profile,
    tier: plan.tier,
    needsVisualReview: plan.needsVisualReview,
    allowIncomplete: opts.allowIncomplete,
  });

  const report = {
    timestamp,
    scope: target.scopeLabel,
    profile: plan.profile,
    tier: plan.tier,
    visualReviewMode: plan.visualReviewMode,
    verdict,
    reason,
    matchedAreas: plan.matchedAreas,
    needsRustRebuild: plan.needsRustRebuild,
    needsVisualReview: plan.needsVisualReview,
    changedFiles: plan.changedFiles,
    stages: stageResults,
    screenshots,
  };

  const reportJsonPath = path.join(artifactsDir, 'report.json');
  const handoffMdPath = path.join(artifactsDir, 'verifier-handoff.md');
  fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(handoffMdPath, buildVerifierHandoffMarkdown(report), 'utf8');

  let cleanedSummary = null;
  if (!opts.noClean) {
    try {
      const markerPath = path.join(REPO_ROOT, '.kite', 'cache', 'last-clean-artifacts.json');
      let shouldClean = true;
      if (fs.existsSync(markerPath)) {
        try {
          const prev = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
          if (typeof prev?.lastRunMs === 'number' && Date.now() - prev.lastRunMs < CLEAN_COOLDOWN_MS) {
            shouldClean = false;
          }
        } catch {
          shouldClean = true;
        }
      }
      if (shouldClean) {
        cleanedSummary = cleanArtifacts({ repoRoot: REPO_ROOT, includeTemp: true, quiet: true });
        fs.mkdirSync(path.dirname(markerPath), { recursive: true });
        fs.writeFileSync(markerPath, JSON.stringify({ lastRunMs: Date.now() }), 'utf8');
      }
    } catch {
      // Non-fatal post-gate artifact hygiene
    }
  }

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ...report,
          reportJsonPath: normalizeRelPath(reportJsonPath, REPO_ROOT),
          handoffMdPath: normalizeRelPath(handoffMdPath, REPO_ROOT),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`\n[verify:gate] VERDICT: ${verdict}${reason ? ` — ${reason}` : ''}`);
    console.log(`  Report JSON:      ${normalizeRelPath(reportJsonPath, REPO_ROOT)}`);
    console.log(`  Verifier Handoff: ${normalizeRelPath(handoffMdPath, REPO_ROOT)}`);
    if (cleanedSummary && cleanedSummary.reclaimedBytes > 0) {
      console.log(
        `  Artifact Hygiene: Pruned ${formatBytes(cleanedSummary.reclaimedBytes)} (${cleanedSummary.removedEntries} stale entries)`,
      );
    }
  }

  process.exit(exitCode);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    console.error('[verify:gate] Unexpected error:', err);
    process.exit(1);
  });
}
