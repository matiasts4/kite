import fs from 'node:fs';
import path from 'node:path';
import { matchesAnyGlob } from './git-diff-files.mjs';

const BINARY_PUBLIC_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.icns', '.bmp',
  '.mp3', '.wav', '.ogg', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.otf',
  '.zip', '.tar', '.gz', '.wasm', '.glb', '.gltf', '.bin', '.pdf',
]);

export function isBinaryPublicAsset(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/').toLowerCase();
  if (!normalized.startsWith('public/')) return false;
  const ext = path.extname(normalized);
  return BINARY_PUBLIC_EXTS.has(ext);
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Diff-scoped mechanical lint for `public/**` assets (binary-safe: stat-only).
 * Prevents dead scratch/concept exports, oversized images, and duplicate `.jpg`/`.png`
 * siblings next to `.webp` from bloating `dist/`, `kite-code.exe` `.rdata`, and NSIS.
 */
export function collectPublicAssetBudgetFindings({ repoRoot, normalized, rule, findings }) {
  const abs = path.join(repoRoot, normalized);
  if (!fs.existsSync(abs)) return;
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return;
  }
  if (!stat.isFile()) return;

  const forbiddenPatterns = rule.forbiddenPathPatterns || [];
  if (forbiddenPatterns.length > 0 && matchesAnyGlob(normalized, forbiddenPatterns)) {
    findings.push({
      ruleId: rule.id,
      severity: rule.severity || 'error',
      file: normalized,
      line: 1,
      message: `Unreferenced art/concept/showcase artifact '${normalized}' inside public/ bloats dist/ and binary .rdata.`,
      fixHint: rule.fixHint,
    });
    return;
  }

  const siblingPatterns = rule.forbidRasterSiblingOfWebp || [];
  if (
    siblingPatterns.length > 0 &&
    matchesAnyGlob(normalized, siblingPatterns) &&
    /\.(?:jpe?g|png)$/i.test(normalized)
  ) {
    const webpRel = normalized.replace(/\.(?:jpe?g|png)$/i, '.webp');
    if (fs.existsSync(path.join(repoRoot, webpRel))) {
      findings.push({
        ruleId: rule.id,
        severity: rule.severity || 'error',
        file: normalized,
        line: 1,
        message: `Raster asset '${normalized}' duplicates existing WebP sibling '${webpRel}' inside public/.`,
        fixHint: `Archive '${normalized}' to .kite/art-archive/ and serve only '${webpRel}'.`,
      });
    }
  }

  const baselines = rule.legacyFileSizeBaselines || {};
  const hasBaseline = Object.prototype.hasOwnProperty.call(baselines, normalized);
  const limit = hasBaseline ? Number(baselines[normalized]) : Number(rule.maxFileBytes || 358400);
  if (Number.isFinite(limit) && stat.size > limit) {
    findings.push({
      ruleId: rule.id,
      severity: rule.severity || 'error',
      file: normalized,
      line: 1,
      message: `Public asset '${normalized}' (${formatKb(stat.size)}) exceeds ${formatKb(limit)} budget; every byte in public/ embeds into kite-code.exe and NSIS.`,
      fixHint: rule.fixHint,
    });
  }
}

/**
 * Flags static value imports of heavy IPC/UI/App modules inside test-setup or i18n hubs.
 * Type-only imports (`import type`) and lazy `import(...)` calls are allowed.
 */
export function findTestSetupHeavyImports(cleanLines, forbiddenPatterns = []) {
  const regexes = (forbiddenPatterns.length > 0
    ? forbiddenPatterns
    : ['(^|/)ipc/', '(^|/)components/', '(^|/)App(?:\\.tsx?)?$']
  ).map((p) => new RegExp(p));
  const findings = [];

  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = cleanLines[i];
    if (/^\s*import\s+type\b/.test(line) || /^\s*export\s+type\b/.test(line)) continue;
    const m =
      line.match(/^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/) ||
      line.match(/^\s*import\s+['"]([^'"]+)['"]/);
    if (!m) continue;
    const spec = m[1];
    if (regexes.some((re) => re.test(spec))) {
      findings.push({ line: i + 1, specifier: spec });
    }
  }
  return findings;
}

/**
 * Flags raw `vitest related` CLI invocations in production scripts, enforcing
 * `resolveAffectedVitestFiles()` from `scripts/quality/verify-gate-planner.mjs`.
 */
export function findRawVitestRelatedCalls(cleanLines) {
  const findings = [];
  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = cleanLines[i];
    if (/\bvitest\s+related\b/i.test(line)) {
      findings.push({ line: i + 1, snippet: line.trim().slice(0, 120) });
    }
  }
  return findings;
}

const TAURI_COUPLING_RE =
  /\btauri::|#\[\s*tauri::command\b|\btauri_plugin_|\bAppHandle\b|\bWebviewWindow\b|\btauri::Manager\b/;

/**
 * Flags newly added self-contained zero-Tauri Rust modules (> minLines) placed directly
 * under `src-tauri/src/` instead of a standalone workspace crate `src-tauri/crates/kite-<domain>/`.
 */
export function findNewTauriFreeMonolithModule({ normalized, lines, cleanLines, rule }) {
  const minLines = Number(rule.minLines || 300);
  if (lines.length <= minLines) return [];
  const fullClean = cleanLines.join('\n');
  if (TAURI_COUPLING_RE.test(fullClean)) return [];

  // Derive top-level domain segment under `src-tauri/src/<domain>/...` or `src-tauri/src/<file>.rs`.
  const relUnderSrc = normalized.replace(/^src-tauri\/src\//, '');
  const domain = relUnderSrc.includes('/') ? relUnderSrc.split('/')[0] : relUnderSrc.replace(/\.rs$/, '');

  // If the file imports other monolith modules via `crate::<other>`, it is coupled to an
  // existing monolith subsystem (e.g., a refactor decomposition split) rather than a new standalone domain.
  const crateImportRe = /\bcrate::([a-zA-Z0-9_]+)/g;
  let m;
  while ((m = crateImportRe.exec(fullClean)) !== null) {
    if (m[1] !== domain) {
      return [];
    }
  }

  return [
    {
      line: 1,
      lineCount: lines.length,
      domain,
    },
  ];
}

/**
 * Dispatches performance & build-velocity hygiene rules inside `verify-design.mjs`.
 * Returns true if the rule was handled.
 */
export function collectPerfHygieneFindings({
  rule,
  normalized,
  lines,
  cleanLines,
  checkEscape,
  findings,
  repoRoot,
}) {
  if (rule.id === 'public-asset-budget') {
    if (repoRoot) {
      collectPublicAssetBudgetFindings({ repoRoot, normalized, rule, findings });
    }
    return true;
  }

  if (rule.id === 'no-test-setup-heavy-imports') {
    const hits = findTestSetupHeavyImports(cleanLines, rule.forbiddenSpecifiers || []);
    for (const hit of hits) {
      if (checkEscape(hit.line - 1, rule.id)) continue;
      findings.push({
        ruleId: rule.id,
        severity: rule.severity || 'error',
        file: normalized,
        line: hit.line,
        message: `${rule.message} Found static import '${hit.specifier}'.`,
        fixHint: rule.fixHint,
      });
    }
    return true;
  }

  if (rule.id === 'no-raw-vitest-related') {
    const hits = findRawVitestRelatedCalls(cleanLines);
    for (const hit of hits) {
      if (checkEscape(hit.line - 1, rule.id)) continue;
      findings.push({
        ruleId: rule.id,
        severity: rule.severity || 'error',
        file: normalized,
        line: hit.line,
        message: `${rule.message} (${hit.snippet})`,
        fixHint: rule.fixHint,
      });
    }
    return true;
  }

  if (rule.id === 'no-new-tauri-free-monolith-module') {
    const hits = findNewTauriFreeMonolithModule({ normalized, lines, cleanLines, rule });
    for (const hit of hits) {
      if (checkEscape(0, rule.id)) continue;
      findings.push({
        ruleId: rule.id,
        severity: rule.severity || 'error',
        file: normalized,
        line: hit.line,
        message: `${rule.message} (${hit.lineCount} lines in '${normalized}', zero Tauri/monolith coupling).`,
        fixHint: rule.fixHint,
      });
    }
    return true;
  }

  return false;
}

/**
 * Parses Rust compiler warning counts from Cargo stdout/stderr WITHOUT requiring
 * `RUSTFLAGS="-D warnings"` (which would invalidate the shared Cargo target cache).
 */
export function parseCargoWarningSummary(output) {
  const text = String(output || '');
  const byCrate = {};
  let summaryTotal = 0;
  let foundSummaryLine = false;

  const summaryRe = /^warning:\s+`([^`]+)`\s+\([^)]+\)\s+generated\s+(\d+)\s+warning/gm;
  let m;
  while ((m = summaryRe.exec(text)) !== null) {
    foundSummaryLine = true;
    const crateName = m[1];
    const count = Number.parseInt(m[2], 10);
    if (Number.isFinite(count) && count > 0) {
      byCrate[crateName] = Math.max(byCrate[crateName] || 0, count);
    }
  }

  if (foundSummaryLine) {
    summaryTotal = Object.values(byCrate).reduce((sum, n) => sum + n, 0);
    return { totalWarnings: summaryTotal, byCrate };
  }

  // Fallback when rustc emits individual warning lines without a trailing summary line
  const singleWarningRe = /^warning(?:\[[a-z0-9_:-]+\])?:/gm;
  let fallbackCount = 0;
  while (singleWarningRe.exec(text) !== null) {
    fallbackCount += 1;
  }
  return { totalWarnings: fallbackCount, byCrate };
}

function extractTomlSection(tomlText, sectionHeader) {
  const escaped = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startRe = new RegExp(`^\\[${escaped}\\]\\s*$`, 'm');
  const startMatch = startRe.exec(tomlText);
  if (!startMatch) return null;
  const afterStart = tomlText.slice(startMatch.index + startMatch[0].length);
  const nextSection = afterStart.search(/^\[[^\]]+\]\s*$/m);
  return nextSection === -1 ? afterStart : afterStart.slice(0, nextSection);
}

function extractDepVersionsFromManifest(tomlText) {
  const deps = new Map();
  let section = '';
  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    const isDepSection =
      section === 'dependencies' ||
      section === 'dev-dependencies' ||
      section === 'build-dependencies' ||
      section === 'workspace.dependencies' ||
      /\.dependencies$/.test(section);
    if (!isDepSection) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const name = line.slice(0, eqIdx).trim();
    const rhs = line.slice(eqIdx + 1).trim();
    if (/workspace\s*=\s*true/.test(rhs)) continue;

    const strMatch = rhs.match(/^"([^"]+)"$/);
    const tblMatch = rhs.match(/\bversion\s*=\s*"([^"]+)"/);
    const ver = strMatch?.[1] || tblMatch?.[1];
    if (name && ver) {
      if (!deps.has(name)) deps.set(name, new Set());
      deps.get(name).add(ver);
    }
  }
  return deps;
}

const PINNED_WORKSPACE_DEPS = [
  'reqwest',
  'rusqlite',
  'serde',
  'serde_json',
  'tokio',
  'uuid',
  'sha2',
  'regex',
  'base64',
  'vt100',
  'windows',
  'windows-sys',
];

/**
 * Mechanically audits Cargo workspace invariants against drift across `src-tauri/Cargo.toml`,
 * `src-tauri/crates/<crate>/Cargo.toml`, and `scripts/clean-artifacts.mjs`.
 */
export function auditCargoWorkspaceInvariants(repoRoot) {
  const errors = [];
  const rootCargoPath = path.join(repoRoot, 'src-tauri', 'Cargo.toml');
  const rootToml = fs.readFileSync(rootCargoPath, 'utf8');

  // 1. Default features must stay empty so debug/test/E2E share one warm feature hash.
  const featuresSec = extractTomlSection(rootToml, 'features') || '';
  if (!/^\s*default\s*=\s*\[\s*\]/m.test(featuresSec)) {
    errors.push('src-tauri/Cargo.toml [features] must keep `default = []` (never embed custom-protocol in debug defaults).');
  }

  // 2. Local incremental release profile must exist.
  const releaseLocalSec = extractTomlSection(rootToml, 'profile.release-local') || '';
  if (!/^\s*incremental\s*=\s*true/m.test(releaseLocalSec)) {
    errors.push('src-tauri/Cargo.toml must keep `[profile.release-local]` with `incremental = true`.');
  }

  // 3. Standalone `kite` CLI binary must never move back into `src-tauri/Cargo.toml`.
  if (/\[\[bin\]\][\s\S]{0,120}\bname\s*=\s*"kite"/m.test(rootToml)) {
    errors.push('src-tauri/Cargo.toml must not declare `[[bin]] name = "kite"`; keep it in standalone `src-tauri/crates/kite-cli`.');
  }

  // 4. `[workspace.dependencies]` must exist and pin core shared crates.
  const wsDepsSec = extractTomlSection(rootToml, 'workspace.dependencies');
  if (!wsDepsSec) {
    errors.push('src-tauri/Cargo.toml must define `[workspace.dependencies]` as single source of truth for shared crates.');
  } else {
    for (const required of ['reqwest', 'rusqlite', 'serde', 'serde_json', 'tokio', 'uuid', 'sha2', 'regex', 'base64']) {
      if (!new RegExp(`^\\s*${required}\\s*=`, 'm').test(wsDepsSec)) {
        errors.push(`src-tauri/Cargo.toml [workspace.dependencies] is missing shared crate '${required}'.`);
      }
    }
  }

  // 5. Parse `[workspace] members` -> every `crates/<name>` must have release opt-level=2 AND clean-artifacts registration.
  const wsSec = extractTomlSection(rootToml, 'workspace') || '';
  const membersMatch = wsSec.match(/members\s*=\s*\[([\s\S]*?)\]/);
  const memberCrates = [];
  if (membersMatch) {
    for (const m of membersMatch[1].matchAll(/"crates\/([^"]+)"/g)) {
      memberCrates.push(m[1]);
    }
  }

  const cleanArtifactsPath = path.join(repoRoot, 'scripts', 'clean-artifacts.mjs');
  const cleanArtifactsSrc = fs.existsSync(cleanArtifactsPath)
    ? fs.readFileSync(cleanArtifactsPath, 'utf8')
    : '';

  for (const crate of memberCrates) {
    const profSec = extractTomlSection(rootToml, `profile.release.package.${crate}`);
    if (!profSec || !/^\s*opt-level\s*=\s*2\b/m.test(profSec)) {
      errors.push(
        `Workspace crate '${crate}' is missing [profile.release.package.${crate}] with opt-level = 2 in src-tauri/Cargo.toml.`,
      );
    }
    const underscoreName = crate.replace(/-/g, '_');
    if (cleanArtifactsSrc && !cleanArtifactsSrc.includes(`'${crate}'`)) {
      errors.push(`Workspace crate '${crate}' is missing from WORKSPACE_BUILD_CRATES in scripts/clean-artifacts.mjs.`);
    }
    if (cleanArtifactsSrc && !cleanArtifactsSrc.includes(`'${underscoreName}'`)) {
      errors.push(`Workspace crate '${underscoreName}' is missing from WORKSPACE_CODE_CRATES in scripts/clean-artifacts.mjs.`);
    }
  }

  // 6. Zero duplicate version requirements for pinned heavy deps across all workspace manifests.
  const versionsByCrate = new Map();
  const recordManifest = (label, text) => {
    const depMap = extractDepVersionsFromManifest(text);
    for (const dep of PINNED_WORKSPACE_DEPS) {
      const vers = depMap.get(dep);
      if (!vers) continue;
      if (!versionsByCrate.has(dep)) versionsByCrate.set(dep, new Map());
      for (const v of vers) {
        if (!versionsByCrate.get(dep).has(v)) versionsByCrate.get(dep).set(v, []);
        versionsByCrate.get(dep).get(v).push(label);
      }
    }
  };
  recordManifest('src-tauri/Cargo.toml', rootToml);
  for (const crate of memberCrates) {
    const manifestPath = path.join(repoRoot, 'src-tauri', 'crates', crate, 'Cargo.toml');
    if (fs.existsSync(manifestPath)) {
      recordManifest(`src-tauri/crates/${crate}/Cargo.toml`, fs.readFileSync(manifestPath, 'utf8'));
    }
  }
  for (const [dep, verMap] of versionsByCrate.entries()) {
    if (verMap.size > 1) {
      const detail = [...verMap.entries()].map(([v, files]) => `${v} (${files.join(', ')})`).join(' vs ');
      errors.push(`Duplicate workspace dependency version for '${dep}': ${detail}. Align via [workspace.dependencies].`);
    }
  }

  return { ok: errors.length === 0, errors, memberCrates };
}

/**
 * Mechanically verifies `vite.config.ts` keeps pure `node` as the default Vitest environment
 * so new logic `.test.ts` suites never silently pay `jsdom` boot overhead.
 */
export function auditVitestNodeDefaultInvariant(repoRoot, maxLegacyJsdomEntries = 130) {
  const errors = [];
  const vitePath = path.join(repoRoot, 'vite.config.ts');
  const src = fs.readFileSync(vitePath, 'utf8');

  const testMatch = src.match(/\btest\s*:\s*\{/);
  if (!testMatch || testMatch.index === undefined) {
    return { ok: false, errors: ['vite.config.ts is missing a test: configuration block.'], legacyJsdomCount: 0 };
  }
  const testBlock = src.slice(testMatch.index);

  if (!/\benvironment\s*:\s*'node'/.test(testBlock)) {
    errors.push("vite.config.ts test.environment must default to 'node' (use '**/*.test.tsx' -> 'jsdom' and per-file '// @vitest-environment jsdom').");
  }
  if (!/\[\s*'\*\*\/\*\.test\.tsx'\s*,\s*'jsdom'\s*\]/.test(testBlock)) {
    errors.push("vite.config.ts test.environmentMatchGlobs must map ['**/*.test.tsx', 'jsdom'].");
  }

  const legacyMatches = [...testBlock.matchAll(/\[\s*'src\/[^']+\.test\.ts'\s*,\s*'jsdom'\s*\]/g)];
  if (legacyMatches.length > maxLegacyJsdomEntries) {
    errors.push(
      `vite.config.ts legacy jsdom .test.ts list grew to ${legacyMatches.length} (cap ${maxLegacyJsdomEntries}); add '// @vitest-environment jsdom' at line 1 of DOM .test.ts files instead.`,
    );
  }

  return { ok: errors.length === 0, errors, legacyJsdomCount: legacyMatches.length };
}
