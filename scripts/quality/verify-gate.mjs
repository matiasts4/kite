import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { matchesAnyGlob, normalizeRelPath, resolveTargetFiles, walkFiles } from './git-diff-files.mjs';
import { cleanArtifacts, formatBytes } from '../clean-artifacts.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'gate.config.json');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const VALID_TIERS = new Set(['micro', 'scoped', 'large']);

const AGENT_CONTRACT_GATE_PATTERNS = [
  'src-tauri/src/agent_templates.rs',
  'src-tauri/src/agent_reconcile.rs',
  'src-tauri/src/agent_mind/**',
  'src-tauri/src/agents.rs',
  'src-tauri/src/routines.rs', 'src-tauri/src/routines/**',
  'src-tauri/src/estop.rs',
  'src-tauri/src/dispatch/mcp.rs', 'src-tauri/src/dispatch/mcp/**',
  'src/components/views/agents/agentTemplatesCatalog.ts',
  'src/components/views/agents/agentPresets.ts',
  'src/lib/ipc/agentTemplates.ts',
  '.agents/skills/**',
  'scripts/quality/verify-agent-contracts.mjs',
];

/**
 * Return true if the repo-relative path points to a unit/integration test file.
 */
export function isTestFile(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  return (
    /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(normalized) ||
    /(^|\/)__tests__\//.test(normalized) ||
    /_tests?\.rs$/i.test(normalized) || /(^|\/)tests?\.rs$/i.test(normalized)
  );
}

/**
 * Extract run-scoped E2E artifact directories printed by scripts/e2e/run.mjs.
 */
export function extractE2eArtifactDirs(output, repoRoot = REPO_ROOT) {
  if (!output) return [];
  const dirs = new Set();
  for (const line of String(output).split(/\r?\n/)) {
    const match = line.match(/(?:—\s*artifacts:|Logs\s*&\s*artifacts:)\s*(.+)$/);
    if (!match) continue;
    const rawDir = match[1].trim();
    if (!rawDir) continue;
    dirs.add(normalizeRelPath(rawDir, repoRoot));
  }
  return [...dirs];
}

function matchesAreaPatterns(file, area) {
  if (!matchesAnyGlob(file, area.patterns || [])) return false;
  if (area.excludePatterns && area.excludePatterns.length > 0 && matchesAnyGlob(file, area.excludePatterns)) {
    return false;
  }
  return true;
}

/**
 * Pure planner mapping changed files + profile/tier into concrete verification commands.
 */
export function planGateExecution(config, changedFiles, options = {}) {
  const tier = options.tier || null;
  if (tier && !VALID_TIERS.has(tier)) {
    throw new Error(`Unknown gate tier '${tier}'. Expected one of: micro, scoped, large`);
  }

  const profileName = options.profile || (tier === 'micro' ? 'fast' : 'standard');
  const profile = config.gate.profiles[profileName];
  if (!profile) {
    throw new Error(
      `Unknown gate profile '${profileName}'. Expected one of: ${Object.keys(config.gate.profiles).join(', ')}`,
    );
  }

  const normalizedFiles = changedFiles.map((f) => f.replace(/\\/g, '/'));
  const nonTestFiles = normalizedFiles.filter((f) => !isTestFile(f));
  const explicitSpecs = Array.isArray(options.specs)
    ? options.specs.map((s) => s.trim()).filter(Boolean)
    : [];

  const matchedAreas = [];
  const vitestPaths = new Set();
  const cargoFilters = new Set();
  const e2eSpecs = new Set();
  let needsVisualReview = false;

  for (const area of config.gate.areaMapping || []) {
    const matchedAny = normalizedFiles.some((f) => matchesAreaPatterns(f, area));
    const matchedProd = nonTestFiles.some((f) => matchesAreaPatterns(f, area));
    if (matchedAny) {
      matchedAreas.push(area.id);
      for (const vp of area.vitestPaths || []) vitestPaths.add(vp);
      for (const cf of area.cargoFilters || []) cargoFilters.add(cf);
    }
    if (matchedProd) {
      for (const spec of area.e2eSpecs || []) e2eSpecs.add(spec);
      if (area.visualReview) needsVisualReview = true;
    }
  }

  // Include directly modified frontend test files when no parent directory already covers them.
  const currentVitest = [...vitestPaths];
  for (const f of normalizedFiles) {
    if (!f.startsWith('src/') || !isTestFile(f)) continue;
    const covered = currentVitest.some((vp) => {
      const clean = vp.replace(/\/+$/, '');
      return f === clean || f.startsWith(`${clean}/`);
    });
    if (!covered) {
      vitestPaths.add(f);
    }
  }

  const hasSrcChanges = normalizedFiles.some((f) => f.startsWith('src/'));
  const hasContractChanges = normalizedFiles.some((f) => f.startsWith('contracts/'));
  const hasQualityScriptChanges = normalizedFiles.some((f) => f.startsWith('scripts/quality/'));
  const hasRustChanges = normalizedFiles.some((f) => f.startsWith('src-tauri/'));
  const hasProdRustChanges = nonTestFiles.some((f) => f.startsWith('src-tauri/'));
  const hasUiFileChanges = nonTestFiles.some(
    (f) => f.startsWith('src/') && (f.endsWith('.tsx') || f.endsWith('.css')),
  );

  // Always include every changed workspace crate unconditionally, even in mixed diffs
  // where a mapped area already added monolith or other crate filters.
  for (const f of normalizedFiles) {
    const crateMatch = f.match(/^src-tauri\/crates\/([^/]+)\//);
    if (crateMatch && crateMatch[1]) {
      cargoFilters.add(`-p ${crateMatch[1]}`);
    }
  }

  // Derive targeted cargo module filters for unmapped src-tauri/src/ files
  // instead of falling back to unfiltered monolith tests (never pass --no-default-features).
  if (hasRustChanges && cargoFilters.size === 0) {
    for (const f of normalizedFiles) {
      const modMatch = f.match(/^src-tauri\/src\/([^/]+)\//);
      if (modMatch && modMatch[1] && modMatch[1] !== 'bin') {
        cargoFilters.add(`--bin kite-code ${modMatch[1]}::`);
        continue;
      }
      const topFileMatch = f.match(/^src-tauri\/src\/([^/]+)\.rs$/);
      if (topFileMatch && topFileMatch[1] && topFileMatch[1] !== 'main' && topFileMatch[1] !== 'lib') {
        cargoFilters.add(`--bin kite-code ${topFileMatch[1]}::`);
      }
    }
  }

  const changedSrcFiles = normalizedFiles.filter(
    (f) => f.startsWith('src/') && /\.(ts|tsx|js|jsx|css)$/i.test(f),
  );
  // `--spec` scopes E2E specs (Tier 2 scoped visual) and must NOT disable `vitest related --run`.
  const canUseVitestRelated =
    !options.all &&
    profileName !== 'full' &&
    changedSrcFiles.length > 0 &&
    changedSrcFiles.join(' ').length <= 6000;
  const vitestRelatedFiles = canUseVitestRelated ? changedSrcFiles : [];
  const shouldRunTsc = Boolean(options.all || profileName === 'full' || hasSrcChanges || hasContractChanges);
  const shouldRunQualityTests = Boolean(options.all || profileName === 'full' || hasQualityScriptChanges);
  const hasAgentContractChanges = normalizedFiles.some((f) =>
    matchesAnyGlob(f, AGENT_CONTRACT_GATE_PATTERNS),
  );
  const shouldRunAgentContracts = Boolean(
    options.all || profileName === 'full' || hasAgentContractChanges,
  );

  if (hasUiFileChanges && tier !== 'micro') {
    needsVisualReview = true;
    if (e2eSpecs.size === 0) {
      e2eSpecs.add('desktop-smoke');
      e2eSpecs.add('ui-layout');
    }
  }

  if (explicitSpecs.length > 0 && tier !== 'micro') {
    e2eSpecs.clear();
    for (const s of explicitSpecs) e2eSpecs.add(s);
    needsVisualReview = true;
  }

  if (tier === 'micro') {
    e2eSpecs.clear();
    needsVisualReview = false;
  }

  let visualReviewMode = 'none';
  if (needsVisualReview && tier !== 'micro') {
    if (tier === 'scoped' || (explicitSpecs.length > 0 && tier !== 'large')) {
      visualReviewMode = 'inline';
    } else {
      visualReviewMode = 'independent-verifier';
    }
  }

  const effectiveTier =
    tier || (profileName === 'fast' ? 'fast' : explicitSpecs.length > 0 ? 'scoped' : 'large');

  const stages = [...profile.stages];
  if (!stages.includes('agent-contracts')) {
    const designIdx = stages.indexOf('design');
    if (designIdx !== -1) stages.splice(designIdx + 1, 0, 'agent-contracts');
    else stages.unshift('agent-contracts');
  }

  return {
    profile: profileName,
    tier: effectiveTier,
    visualReviewMode,
    explicitSpecs,
    stages,
    changedFiles: normalizedFiles,
    matchedAreas,
    vitestPaths: [...vitestPaths],
    vitestRelatedFiles,
    cargoFilters: [...cargoFilters],
    e2eSpecs: [...e2eSpecs],
    needsRustRebuild: hasProdRustChanges && tier !== 'micro',
    needsVisualReview,
    hasSrcChanges,
    hasContractChanges,
    hasQualityScriptChanges,
    hasAgentContractChanges,
    shouldRunAgentContracts,
    shouldRunTsc,
    shouldRunQualityTests,
    hasRustChanges,
  };
}

/**
 * Build minimal batched Cargo test/check stage commands from a gate execution plan.
 * Groups `-p <crate>` workspace crates into one command and `--bin kite-code <filter>`
 * module filters into one command (libtest treats multiple filters after `--` as OR).
 */
export function buildCargoStageCommands(plan) {
  if (!plan.hasRustChanges) {
    return [
      {
        id: 'cargo',
        command: null,
        notApplicableReason: 'No src-tauri/ Rust files changed',
      },
    ];
  }

  const filters = Array.isArray(plan.cargoFilters) ? plan.cargoFilters : [];
  if (filters.length === 0) {
    return [
      {
        id: 'cargo',
        command: 'cargo check --manifest-path src-tauri/Cargo.toml --bins',
      },
    ];
  }

  const crateNames = [];
  const crateSeen = new Set();
  const monolithFilters = [];
  const monolithSeen = new Set();
  const customFilters = [];
  const customSeen = new Set();

  for (const raw of filters) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;

    const crateMatch = trimmed.match(/^-p\s+([A-Za-z0-9_-]+)$/);
    if (crateMatch) {
      if (!crateSeen.has(crateMatch[1])) {
        crateSeen.add(crateMatch[1]);
        crateNames.push(crateMatch[1]);
      }
      continue;
    }

    const binMatch = trimmed.match(/^--bin\s+kite-code\s+([^\s-]\S*)$/);
    if (binMatch) {
      if (!monolithSeen.has(binMatch[1])) {
        monolithSeen.add(binMatch[1]);
        monolithFilters.push(binMatch[1]);
      }
      continue;
    }

    if (!trimmed.startsWith('-') && !/\s/.test(trimmed)) {
      if (!monolithSeen.has(trimmed)) {
        monolithSeen.add(trimmed);
        monolithFilters.push(trimmed);
      }
      continue;
    }

    if (!customSeen.has(trimmed)) {
      customSeen.add(trimmed);
      customFilters.push(trimmed);
    }
  }

  const stages = [];
  if (crateNames.length > 0) {
    stages.push({
      id: 'cargo:crates',
      command: `cargo test --manifest-path src-tauri/Cargo.toml ${crateNames.map((c) => `-p ${c}`).join(' ')}`,
    });
  }
  if (monolithFilters.length > 0) {
    stages.push({
      id: 'cargo:kite-code',
      command: `cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 ${monolithFilters.join(' ')}`,
    });
  }
  for (const custom of customFilters) {
    stages.push({
      id: `cargo:${custom}`,
      command: `cargo test --manifest-path src-tauri/Cargo.toml ${custom}`,
    });
  }
  if (stages.length === 0) {
    return [
      {
        id: 'cargo',
        command: 'cargo check --manifest-path src-tauri/Cargo.toml --bins',
      },
    ];
  }
  return stages;
}

/**
 * Build the markdown handoff consumed by the inline check or independent QA & Visual Verifier agent.
 */
export function buildVerifierHandoffMarkdown(report) {
  const effectiveVisualMode =
    report.visualReviewMode || (report.needsVisualReview ? 'independent-verifier' : 'none');

  const lines = [
    `# Quality Gate & Verifier Handoff`,
    '',
    `- **Timestamp**: \`${report.timestamp}\``,
    `- **Profile**: \`${report.profile}\``,
    `- **Tier**: \`${report.tier || 'large'}\``,
    `- **Verdict**: **${report.verdict}**${report.reason ? ` — ${report.reason}` : ''}`,
    `- **Matched Areas**: ${report.matchedAreas.length > 0 ? report.matchedAreas.map((a) => `\`${a}\``).join(', ') : '_none_'}`,
    `- **Visual Review Mode**: \`${effectiveVisualMode}\``,
    `- **Visual Review Required**: ${report.needsVisualReview ? (effectiveVisualMode === 'inline' ? '**YES (inline scoped check — 1–2 relevant PNGs)**' : '**YES (independent verifier must visually inspect every PNG below)**') : 'No'}`,
    '',
    '## Stage Results',
    '',
    '| Stage | Status | Duration | Summary |',
    '| :--- | :--- | ---: | :--- |',
  ];

  for (const s of report.stages) {
    lines.push(`| \`${s.id}\` | \`${s.status}\` | ${s.durationMs}ms | ${s.summary || ''} |`);
  }

  lines.push('', '## Captured Desktop E2E Screenshots (Inspect Visually)');
  if (report.screenshots && report.screenshots.length > 0) {
    for (const png of report.screenshots) {
      lines.push(`- \`${png}\``);
    }
  } else {
    lines.push('- _No screenshots captured in this run._');
  }

  lines.push('', `## Changed Files (${report.changedFiles.length})`);
  for (const f of report.changedFiles.slice(0, 80)) {
    lines.push(`- \`${f}\``);
  }
  if (report.changedFiles.length > 80) {
    lines.push(`- _...and ${report.changedFiles.length - 80} more file(s)._`);
  }

  if (effectiveVisualMode === 'none') {
    lines.push(
      '',
      '## Visual Review Status (Tier 1 — Micro / Non-Visual)',
      '',
      '- No visual review or Desktop CDP E2E is required for this change.',
      '',
    );
  } else if (effectiveVisualMode === 'inline') {
    lines.push(
      '',
      '## Scoped Inline Visual Check (Tier 2)',
      '',
      '1. Inspect only the 1–2 relevant PNGs above inline (no separate Verifier subagent required unless escalating to Tier 3).',
      '2. Confirm no clipping, overlap, broken layout, or console/IPC errors in `process-logs.txt`.',
      '3. Escalate to Tier 3 (`--tier large` + Independent Verifier) if shared shell/primitives, multiple areas, or high-risk contracts are affected.',
      '',
    );
  } else {
    lines.push(
      '',
      '## Independent Verifier Contract',
      '',
      '1. Load `.agents/skills/kite-delivery-loop/SKILL.md` and `references/verifier-checklist.md`.',
      '2. Reject automatically if Verdict is `FAILED` or `INCOMPLETE` for a UI/runtime slice.',
      '3. Read every PNG listed above visually (never approve on exit codes alone) and check `process-logs.txt`.',
      '4. Return either `APPROVE` or `REJECT` with exact `file:line` / screenshot defect pointers.',
      '',
    );
  }

  return lines.join('\n');
}

// Full Vitest / Cargo runs routinely exceed Node's 1 MiB `spawnSync` default, which kills the
// child with ENOBUFS and reports a false stage failure. Allow generous captured output.
const STAGE_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

function runShellStage(command, cwd) {
  const startedAt = Date.now();
  const res = spawnSync(command, {
    cwd,
    env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    shell: true,
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
    maxBuffer: STAGE_MAX_BUFFER_BYTES,
  });
  const durationMs = Date.now() - startedAt;
  const spawnError = res.error ? `[verify-gate] stage spawn error: ${res.error.message}` : '';
  const output = `${res.stdout || ''}\n${res.stderr || ''}\n${spawnError}`.trim();
  const tail = output
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(-12)
    .join('\n');
  return {
    ok: res.status === 0,
    exitCode: res.status ?? 1,
    durationMs,
    output,
    tail,
  };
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
    json,
  };
}

/**
 * Compute final gate verdict and process exit code deterministically.
 */
export function computeGateVerdict({
  anyFailed,
  incompleteReason = null,
  profile = 'standard',
  tier = null,
  needsVisualReview = false,
  allowIncomplete = false,
}) {
  if (anyFailed) {
    return {
      verdict: 'FAILED',
      reason: 'One or more required verification stages failed.',
      exitCode: 1,
    };
  }
  if (incompleteReason) {
    return {
      verdict: 'INCOMPLETE',
      reason: incompleteReason,
      exitCode: allowIncomplete ? 0 : 2,
    };
  }
  if (tier === 'micro') {
    return {
      verdict: 'PASS',
      reason: 'Tier 1 (micro) verified without Desktop CDP E2E.',
      exitCode: 0,
    };
  }
  if (profile === 'fast' && needsVisualReview) {
    return {
      verdict: 'FAST_ONLY',
      reason: 'Fast inner-loop profile passed; run standard verify:gate with Desktop CDP E2E before closeout.',
      exitCode: 0,
    };
  }
  return {
    verdict: 'PASS',
    reason: '',
    exitCode: 0,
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
  // Linked git worktrees store `.git` as a pointer file (`gitdir: <main>/.git/worktrees/<name>`).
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

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(opts.configPath, 'utf8'));
  const target = resolveTargetFiles(REPO_ROOT, {
    files: opts.files,
    all: opts.all,
    staged: opts.staged,
    baseRef: opts.baseRef,
    scanDirs: ['src', 'src-tauri/src', 'src-tauri/crates', 'scripts'],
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
        stageCommands.push({
          id: 'agent-contracts',
          command: buildAgentContractsCommand(opts),
        });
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
        ? (sanitizerPath === localSanitizer
            ? config.gate.sanitizerCommand
            : `node "${sanitizerPath}" --check`)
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
        stageCommands.push({
          id: 'vitest',
          command: `npx vitest related --run ${existingRelated.join(' ')}`,
        });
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
          command: specFlags
            ? `node scripts/e2e/run.mjs ${specFlags}`
            : 'node scripts/e2e/run.mjs',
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

  for (const stage of stageCommands) {
    if (!stage.command) {
      const status = stage.skippedByFlag ? 'skipped' : 'not-applicable';
      const reason = stage.skipReason || stage.notApplicableReason || 'Not applicable';
      if (stage.skippedByFlag) {
        incompleteReason = reason;
      }
      console.log(`  [${status.toUpperCase()}] ${stage.id}: ${reason}`);
      stageResults.push({
        id: stage.id,
        status,
        durationMs: 0,
        exitCode: 0,
        summary: reason,
      });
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
    if (stage.id === 'e2e' || stage.id === 'e2e-all') {
      e2eStartedAt = Date.now();
    }
    const res = runShellStage(stage.command, REPO_ROOT);
    if (stage.id === 'e2e' || stage.id === 'e2e-all') {
      e2eOutput = res.output || '';
    }
    const firstSummaryLine =
      res.tail
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .pop() || (res.ok ? 'Passed' : `Exit code ${res.exitCode}`);

    stageResults.push({
      id: stage.id,
      command: stage.command,
      status: res.ok ? 'passed' : 'failed',
      durationMs: res.durationMs,
      exitCode: res.exitCode,
      summary: firstSummaryLine.slice(0, 220),
    });

    if (res.ok) {
      console.log(`  [PASS] ${stage.id} (${res.durationMs}ms)`);
    } else {
      anyFailed = true;
      console.error(`  [FAIL] ${stage.id} (${res.durationMs}ms, exit ${res.exitCode})`);
      if (res.tail) {
        console.error(res.tail.split(/\r?\n/).map((l) => `    | ${l}`).join('\n'));
      }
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
  try {
    cleanedSummary = cleanArtifacts({ repoRoot: REPO_ROOT, includeTemp: true, quiet: true });
  } catch {
    // Non-fatal post-gate artifact hygiene
  }

  if (opts.json) {
    console.log(JSON.stringify({ ...report, reportJsonPath: normalizeRelPath(reportJsonPath, REPO_ROOT), handoffMdPath: normalizeRelPath(handoffMdPath, REPO_ROOT) }, null, 2));
  } else {
    console.log(`\n[verify:gate] VERDICT: ${verdict}${reason ? ` — ${reason}` : ''}`);
    console.log(`  Report JSON:      ${normalizeRelPath(reportJsonPath, REPO_ROOT)}`);
    console.log(`  Verifier Handoff: ${normalizeRelPath(handoffMdPath, REPO_ROOT)}`);
    if (cleanedSummary && cleanedSummary.reclaimedBytes > 0) {
      console.log(`  Artifact Hygiene: Pruned ${formatBytes(cleanedSummary.reclaimedBytes)} (${cleanedSummary.removedEntries} stale entries)`);
    }
  }

  process.exit(exitCode);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli();
}
