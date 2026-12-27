import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesAnyGlob, normalizeRelPath } from './git-diff-files.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..');

const VALID_TIERS = new Set(['micro', 'scoped', 'large']);

export const HIGH_FAN_IN_VITEST_PATTERNS = [
  'src/test/setup.ts',
  'src/lib/i18n/core.ts',
  'src/lib/i18n/index.ts',
  'src/lib/i18n/glossary.ts',
  'src/lib/i18n/react.ts',
  'src/lib/i18n/messages/**',
  'src/lib/ipc/*.ts',
  'src/lib/kitePrefs.ts',
  'src/types.ts',
  'src/types/**',
  'src/App.tsx',
  'src/components/RightDock.tsx',
  'src/components/Sidebar.tsx',
  'src/components/dock/dockConfig.tsx',
  'src/lib/panels/panelRegistry.ts',
];

export const MAX_VITEST_RELATED_FILES = 20;
export const MAX_RESOLVED_VITEST_SUITES = 24;

export const PARALLEL_STATIC_STAGE_IDS = new Set([
  'ipc',
  'design',
  'agent-contracts',
  'sanitizer',
  'quality-tests',
  'tsc',
]);

const AGENT_CONTRACT_GATE_PATTERNS = [
  'src-tauri/src/agent_templates.rs',
  'src-tauri/src/agent_reconcile.rs',
  'src-tauri/src/agent_mind/**',
  'src-tauri/src/agents.rs',
  'src-tauri/src/routines.rs',
  'src-tauri/src/routines/**',
  'src-tauri/src/estop.rs',
  'src-tauri/src/dispatch/mcp.rs',
  'src-tauri/src/dispatch/mcp/**',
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
    /_tests?\.rs$/i.test(normalized) ||
    /(^|\/)tests?\.rs$/i.test(normalized)
  );
}

/**
 * Extract run-scoped E2E artifact directories printed by scripts/e2e/run.mjs.
 */
export function extractE2eArtifactDirs(output, repoRoot = DEFAULT_REPO_ROOT) {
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
  const repoRoot = options.repoRoot || DEFAULT_REPO_ROOT;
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

  const changedSrcCodeFiles = normalizedFiles.filter(
    (f) => f.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(f),
  );
  const touchedI18n = normalizedFiles.some((f) => f.startsWith('src/lib/i18n/'));
  const hubCompanionTests = new Set();
  if (touchedI18n) {
    vitestPaths.add('src/lib/i18n/i18n.test.ts');
    hubCompanionTests.add('src/lib/i18n/i18n.test.ts');
  }
  for (const f of changedSrcCodeFiles) {
    if (!isTestFile(f) && /^src\/lib\/ipc\/[^/]+\.ts$/i.test(f)) {
      const siblingTest = f.replace(/\.ts$/i, '.test.ts');
      if (fs.existsSync(path.join(repoRoot, siblingTest))) {
        vitestPaths.add(siblingTest);
        hubCompanionTests.add(siblingTest);
      }
    }
  }

  const scopedRelatedFiles = changedSrcCodeFiles.filter(
    (f) => isTestFile(f) || !matchesAnyGlob(f, HIGH_FAN_IN_VITEST_PATTERNS),
  );
  const hubFilteredCount = changedSrcCodeFiles.length - scopedRelatedFiles.length;
  // `--spec` scopes E2E specs (Tier 2 scoped visual) and must NOT disable `vitest related --run`.
  // Exclude `.css` and high-fan-in hub files from `vitest related` so broad dependency fan-out
  // cannot stall scoped gates for 18-47 minutes; targeted hub tests stay covered via `vitestPaths`.
  const canUseVitestRelated =
    !options.all &&
    profileName !== 'full' &&
    scopedRelatedFiles.length > 0 &&
    scopedRelatedFiles.length <= MAX_VITEST_RELATED_FILES &&
    scopedRelatedFiles.join(' ').length <= 6000;
  const vitestRelatedFiles = canUseVitestRelated
    ? [...new Set([...scopedRelatedFiles, ...hubCompanionTests])]
    : [];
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
    hubFilteredCount,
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

const IMPORT_SPEC_RE =
  /(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/**
 * Fast (~1s) static reverse-import test resolver replacing Vitest's slow full-graph
 * `vitest related` crawler (which takes 5–47 min across 1,934 TS/TSX files).
 * Stops transitive BFS propagation past high-fan-in shell/barrel barriers (collecting
 * direct test files of the barrier itself without fanning out through App/RightDock/ipc).
 */
export function resolveAffectedVitestFiles(
  repoRoot,
  seedFiles,
  fallbackVitestPaths = [],
  options = {},
) {
  const maxSuites = options.maxSuites ?? MAX_RESOLVED_VITEST_SUITES;
  const normalizedSeeds = [...new Set((seedFiles || []).map((f) => f.replace(/\\/g, '/')))]
    .filter((f) => f.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(f))
    .filter((f) => fs.existsSync(path.join(repoRoot, f)));

  if (normalizedSeeds.length === 0) {
    return [];
  }

  // Fast path: when every seed is already a test file, skip graph scanning completely (0ms).
  if (normalizedSeeds.every((f) => isTestFile(f))) {
    return normalizedSeeds.sort();
  }

  const srcRoot = path.join(repoRoot, 'src');
  if (!fs.existsSync(srcRoot)) {
    return normalizedSeeds.filter((f) => isTestFile(f)).sort();
  }

  const allFiles = [];
  const stack = [srcRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'dist') {
          stack.push(abs);
        }
      } else if (entry.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(entry.name)) {
        allFiles.push(path.relative(repoRoot, abs).replace(/\\/g, '/'));
      }
    }
  }

  const fileSet = new Set(allFiles);
  const reverseImports = new Map();
  for (const rel of allFiles) {
    let text;
    try {
      text = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    } catch {
      continue;
    }
    const dir = path.posix.dirname(rel);
    IMPORT_SPEC_RE.lastIndex = 0;
    let match;
    while ((match = IMPORT_SPEC_RE.exec(text)) !== null) {
      const spec = match[1] || match[2];
      if (!spec || !spec.startsWith('.')) continue;
      const base = path.posix.normalize(path.posix.join(dir, spec));
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.jsx`,
        `${base}.mjs`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
        `${base}/index.js`,
      ];
      const target = candidates.find((c) => fileSet.has(c));
      if (target) {
        let importers = reverseImports.get(target);
        if (!importers) {
          importers = new Set();
          reverseImports.set(target, importers);
        }
        importers.add(rel);
      }
    }
  }

  const directTests = new Set();
  const transitiveTests = new Set();
  const queue = [];
  const visited = new Set();

  for (const seed of normalizedSeeds) {
    if (isTestFile(seed)) {
      directTests.add(seed);
      visited.add(seed);
      continue;
    }
    visited.add(seed);
    queue.push({ file: seed, depth: 0 });
    // Also capture colocated Foo.test.ts / Foo.test.tsx even if imported indirectly.
    const stem = seed.replace(/\.(ts|tsx|js|jsx|mjs|cjs)$/i, '');
    for (const ext of ['.test.ts', '.test.tsx', '.spec.ts', '.spec.tsx']) {
      const colocated = `${stem}${ext}`;
      if (fileSet.has(colocated)) directTests.add(colocated);
    }
  }

  while (queue.length > 0) {
    const { file, depth } = queue.shift();
    const importers = reverseImports.get(file);
    if (!importers) continue;
    const isBarrier = depth > 0 && matchesAnyGlob(file, HIGH_FAN_IN_VITEST_PATTERNS);
    for (const importer of importers) {
      if (isTestFile(importer)) {
        if (depth === 0) directTests.add(importer);
        else transitiveTests.add(importer);
        continue;
      }
      if (isBarrier || depth >= 3) continue;
      if (!visited.has(importer)) {
        visited.add(importer);
        queue.push({ file: importer, depth: depth + 1 });
      }
    }
  }

  const combined = [...directTests];
  for (const t of [...transitiveTests].sort()) {
    if (!directTests.has(t)) combined.push(t);
  }

  if (combined.length > maxSuites) {
    const fallbackTests = (fallbackVitestPaths || [])
      .map((p) => p.replace(/\\/g, '/'))
      .filter((p) => isTestFile(p) && fileSet.has(p));
    const prioritized = [...new Set([...directTests, ...fallbackTests])];
    if (prioritized.length > 0 && prioritized.length <= maxSuites) {
      return prioritized.sort();
    }
    // Always preserve every directly matching test file; cap only transitive fan-out.
    const directList = [...directTests].sort();
    if (directList.length >= maxSuites) {
      return directList;
    }
    const remainingSlots = maxSuites - directList.length;
    const transitiveOnly = [...transitiveTests].filter((t) => !directTests.has(t)).sort();
    return [...directList, ...transitiveOnly.slice(0, remainingSlots)].sort();
  }

  return combined.sort();
}

/**
 * Groups consecutive stages into execution waves so independent read-only static stages
 * (`ipc`, `design`, `agent-contracts`, `sanitizer`, `quality-tests`, `tsc`) run concurrently
 * via `Promise.all` while preserving deterministic report ordering.
 */
export function groupStagesForExecution(stageCommands) {
  const groups = [];
  for (const stage of stageCommands) {
    const isParallelStatic = PARALLEL_STATIC_STAGE_IDS.has(stage.id);
    const last = groups[groups.length - 1];
    if (isParallelStatic && last && last.parallel) {
      last.stages.push(stage);
    } else {
      groups.push({ parallel: isParallelStatic, stages: [stage] });
    }
  }
  return groups;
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
