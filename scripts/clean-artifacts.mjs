#!/usr/bin/env node
/**
 * Safe, retention-based build & temp artifact pruner for Kite Code.
 *
 * Removes stale Cargo hashes (incremental, deps, build, .fingerprint), old E2E
 * test-result runs, and orphaned Kite temp directories while preserving warm
 * build caches (recent hashes, compiled third-party dependencies, release
 * bundles, running executables, and user AppData).
 *
 * Usage:
 *   node scripts/clean-artifacts.mjs [--dry-run] [--quiet] [--verbose] [--no-temp] [--temp-dir=<path>]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// Canonical workspace crate names (after stripping any leading `lib` prefix on library artifacts).
const WORKSPACE_CODE_CRATES = new Set([
  'kite_code',
  'kite',
  'kite_ctx',
  'kite_ctx_cli',
  'kite_ctx_qa',
  'kite_graph',
  'kite_exec',
  'kite_acp',
  'kite_show',
  'kite_tickets',
  'kite_vt',
  'kite_templates',
  'kite_native_agent',
  'kite_browser_core',
  'kite_cli_core',
  'kite_cli',
  'kite_dispatch_core',
  'kite_odd',
  'kite_gpui',
  'kite_ondemand',
]);

const WORKSPACE_BUILD_CRATES = new Set([
  'kite-code',
  'kite-ctx',
  'kite-ctx-cli',
  'kite-ctx-qa',
  'kite-graph',
  'kite-exec',
  'kite-acp',
  'kite-show',
  'kite-tickets',
  'kite-vt',
  'kite-templates',
  'kite-native-agent',
  'kite-browser-core',
  'kite-cli-core',
  'kite-cli',
  'kite-dispatch-core',
  'kite-odd',
  'kite-gpui',
  'kite-ondemand',
]);

const INCREMENTAL_DIR_RE = /^(.+)-([a-z0-9]{10,})$/;
const CARGO_HASH_DIR_RE = /^(.+)-([0-9a-f]{16})$/;
const CARGO_DEPS_FILE_RE = /^(.+)-([0-9a-f]{16})(?:\.(.+))?$/;

const TEMP_STALE_RULES = [
  { id: 'temp-updater', pattern: /^Kite Code-[\d.]+-updater-/, maxAgeMs: 1 * HOUR_MS },
  {
    id: 'temp-video-rec',
    pattern: /^kite-(?:(?:v\d+-)?(?:rec|stage|trailer-stage|mix-chk|browser)(?:-[a-z0-9_-]+)?)-[A-Za-z0-9]{6}$/i,
    maxAgeMs: 24 * HOUR_MS,
  },
  { id: 'temp-e2e-sandbox', pattern: /^kite-e2e-(?!build$).+/, maxAgeMs: 2 * HOUR_MS },
  {
    id: 'temp-test-leftover',
    pattern: /^(?:kite-ui-cmd-|kite-cargo-test-|kite-wire-|kite_as_|kite_diff_|kite_eval_|kite_fb_|kite_preflight_|kite_rank_|kite_tpl_)/,
    maxAgeMs: 2 * HOUR_MS,
  },
  {
    id: 'temp-test-leftover',
    pattern: /^kite_(?:runtime_|ctx_|camp_|browser_cdp_)[a-z0-9_]+(?:\.sqlite(?:-wal|-shm)?)?$/i,
    maxAgeMs: 2 * HOUR_MS,
  },
  {
    id: 'temp-test-leftover',
    pattern: /^kite-(?:cli-wire-endpoint|gui-wait-bridge|load-heal|async-invoke)-[0-9a-f]{8,}(?:-[0-9a-f]{4,}){0,4}(?:\.json)?$/i,
    maxAgeMs: 2 * HOUR_MS,
  },
  {
    id: 'temp-test-leftover',
    // Matches UUID / hex / PID-suffixed Rust & Node test temp folders created by Kite tests
    pattern: /^kite[-_][a-z0-9_-]+(?:-[0-9a-f]{8,}(?:-[0-9a-f]{4,}){0,4}|-\d{3,}(?:-\d+)?)$/i,
    maxAgeMs: 2 * HOUR_MS,
  },
  { id: 'temp-replaced-bin', pattern: /^kite\.replaced\.exe$/i, maxAgeMs: 2 * HOUR_MS },
];

export const DEFAULT_POLICY = Object.freeze({
  keepIncrementalPerCrate: 2,
  keepWorkspaceDepsPerCrate: 2,
  keepExternalDepsPerCrate: 3,
  keepWorkspaceBuildPerCrate: 4,
  keepExternalBuildPerCrate: 4,
  keepWorkspaceFingerprintsPerCrate: 8,
  keepTestResultRuns: 3,
  activeGraceMs: 15 * MINUTE_MS,
  debugExternalMaxAgeMs: 3 * DAY_MS,
  releaseExternalMaxAgeMs: 7 * DAY_MS,
  fingerprintMaxAgeMs: 2 * DAY_MS,
  e2eBuildMaxAgeMs: 3 * DAY_MS,
  verifyCheckMaxAgeMs: 12 * HOUR_MS,
  maxIncrementalBytes: 6 * 1024 * 1024 * 1024,
});

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex >= 3 ? 2 : unitIndex >= 2 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

function normalizeForComparison(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

function safeLstat(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function safeReaddir(dirPath) {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isRealPathInside(candidateRealPath, rootRealPath) {
  if (!candidateRealPath || !rootRealPath) return false;
  const normRoot = normalizeForComparison(rootRealPath);
  const normCandidate = normalizeForComparison(candidateRealPath);
  const rel = path.relative(normRoot, normCandidate);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Verifies every path segment from `boundaryRealRoot` down to `dirPath` is a real
 * non-symlink directory staying strictly within `boundaryRealRoot`.
 */
function resolveSafeSubdir(dirPath, boundaryRealRoot) {
  if (!boundaryRealRoot) return null;
  const targetAbs = path.resolve(dirPath);
  const boundaryAbs = path.resolve(boundaryRealRoot);
  const rel = path.relative(normalizeForComparison(boundaryAbs), normalizeForComparison(targetAbs));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;

  // Walk each segment relative to boundaryAbs to catch symlinks or NTFS junctions on intermediate dirs
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cursor = boundaryAbs;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const st = safeLstat(cursor);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  }

  const realDir = safeRealpath(cursor);
  if (!realDir) return null;
  if (parts.length === 0) {
    return normalizeForComparison(realDir) === normalizeForComparison(boundaryRealRoot) ? realDir : null;
  }
  return isRealPathInside(realDir, boundaryRealRoot) ? realDir : null;
}

/**
 * Returns the newest mtime across `entryPath` and its non-symlink descendants up to `maxDepth`.
 * Avoids NTFS/POSIX false-stale detection when inner files are updated without bumping outer dir mtime.
 */
function getNewestMtimeMs(entryPath, maxDepth = 2) {
  const rootStat = safeLstat(entryPath);
  if (!rootStat) return 0;
  let newest = rootStat.mtimeMs;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || maxDepth <= 0) {
    return newest;
  }

  const stack = [{ dir: entryPath, depth: 0 }];
  while (stack.length > 0) {
    const { dir, depth } = stack.pop();
    const entries = safeReaddir(dir);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      const st = safeLstat(fullPath);
      if (!st || st.isSymbolicLink()) continue;
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      if (st.isDirectory() && depth + 1 < maxDepth) {
        stack.push({ dir: fullPath, depth: depth + 1 });
      }
    }
  }
  return newest;
}

function measureEntryBytes(entryPath) {
  const stat = safeLstat(entryPath);
  if (!stat || stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;

  let total = 0;
  const stack = [entryPath];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = safeReaddir(current);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      const st = safeLstat(fullPath);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        stack.push(fullPath);
      } else if (st.isFile()) {
        total += st.size;
      }
    }
  }
  return total;
}

const LIB_PREFIXED_EXTS = new Set(['rlib', 'rmeta', 'a', 'so', 'dylib']);

function canonicalCrateKey(rawPrefix, ext = '') {
  const normalizedExt = String(ext || '').toLowerCase();
  if (LIB_PREFIXED_EXTS.has(normalizedExt) && rawPrefix.startsWith('lib') && rawPrefix.length > 3) {
    return rawPrefix.slice(3);
  }
  return rawPrefix;
}

function createCollector(options) {
  const { dryRun, verbose } = options;
  const byCategory = Object.create(null);
  const warnings = [];
  let removedEntries = 0;
  let removedFiles = 0;
  let reclaimedBytes = 0;
  let skippedLocked = 0;

  function recordCategory(category, bytes, count) {
    if (!byCategory[category]) {
      byCategory[category] = { entries: 0, bytes: 0 };
    }
    byCategory[category].entries += count;
    byCategory[category].bytes += bytes;
  }

  function removeTarget(targetPath, allowedRealRoot, category, precomputedBytes = null) {
    const stat = safeLstat(targetPath);
    if (!stat || stat.isSymbolicLink()) return false;

    const parentReal = safeRealpath(path.dirname(targetPath));
    const targetReal = safeRealpath(targetPath);
    if (
      !allowedRealRoot ||
      !parentReal ||
      !targetReal ||
      (normalizeForComparison(parentReal) !== normalizeForComparison(allowedRealRoot) &&
        !isRealPathInside(parentReal, allowedRealRoot)) ||
      !isRealPathInside(targetReal, allowedRealRoot)
    ) {
      warnings.push(`Refused to remove path outside allowed root: ${targetPath}`);
      return false;
    }

    const bytes = precomputedBytes !== null ? precomputedBytes : measureEntryBytes(targetPath);
    if (dryRun) {
      removedEntries += 1;
      if (!stat.isDirectory()) removedFiles += 1;
      reclaimedBytes += bytes;
      recordCategory(category, bytes, 1);
      if (verbose) {
        console.log(`  [dry-run] ${category}: ${targetPath} (${formatBytes(bytes)})`);
      }
      return true;
    }

    try {
      fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 1, retryDelay: 50 });
      removedEntries += 1;
      if (!stat.isDirectory()) removedFiles += 1;
      reclaimedBytes += bytes;
      recordCategory(category, bytes, 1);
      if (verbose) {
        console.log(`  [removed] ${category}: ${targetPath} (${formatBytes(bytes)})`);
      }
      return true;
    } catch {
      skippedLocked += 1;
      return false;
    }
  }

  return {
    removeTarget,
    addWarning(msg) {
      warnings.push(msg);
    },
    summary() {
      return {
        dryRun,
        removedEntries,
        removedFiles,
        reclaimedBytes,
        skippedLocked,
        byCategory,
        warnings,
      };
    },
  };
}

function pruneIncrementalDir(incDir, boundaryRealRoot, policy, nowMs, collector, category) {
  const realIncDir = resolveSafeSubdir(incDir, boundaryRealRoot);
  if (!realIncDir) return;
  const entries = safeReaddir(realIncDir);
  if (entries.length === 0) return;

  const groups = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const match = entry.name.match(INCREMENTAL_DIR_RE);
    if (!match) continue;
    const fullPath = path.join(realIncDir, entry.name);
    const stat = safeLstat(fullPath);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    const mtimeMs = getNewestMtimeMs(fullPath, 2);
    const prefix = match[1];
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push({ name: entry.name, fullPath, mtimeMs, prefix });
  }

  const protectedKept = [];
  const trimmableKept = [];

  for (const items of groups.values()) {
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const ageMs = nowMs - item.mtimeMs;
      const inKeepCount = i < policy.keepIncrementalPerCrate;
      const inGrace = ageMs < policy.activeGraceMs;

      if (inKeepCount || inGrace) {
        if (i === 0 || inGrace) {
          protectedKept.push(item);
        } else {
          trimmableKept.push(item);
        }
        continue;
      }
      collector.removeTarget(item.fullPath, realIncDir, category);
    }
  }

  // Soft budget guard: include ALL kept incremental dirs (newest + active-grace + trimmable) in totalBytes
  if (policy.maxIncrementalBytes > 0 && trimmableKept.length > 0) {
    let totalBytes = 0;
    for (const item of protectedKept) {
      totalBytes += measureEntryBytes(item.fullPath);
    }
    const trimmableWithSizes = trimmableKept
      .map((item) => ({ ...item, bytes: measureEntryBytes(item.fullPath) }))
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of trimmableWithSizes) {
      totalBytes += item.bytes;
    }

    for (const item of trimmableWithSizes) {
      if (totalBytes <= policy.maxIncrementalBytes) break;
      if (collector.removeTarget(item.fullPath, realIncDir, category, item.bytes)) {
        totalBytes -= item.bytes;
      }
    }
  }
}

function fileDeletionPriority(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.exe') || lower.endsWith('.dll')) return 0;
  if (lower.endsWith('.pdb')) return 1;
  return 2;
}

function pruneDepsDir(depsDir, boundaryRealRoot, externalMaxAgeMs, policy, nowMs, collector, category) {
  const realDepsDir = resolveSafeSubdir(depsDir, boundaryRealRoot);
  if (!realDepsDir) return;
  const entries = safeReaddir(realDepsDir);
  if (entries.length === 0) return;

  // Group files by canonical crate key (stripping leading `lib`) -> hash unit so
  // `libfoo-<hash>.rlib`, `libfoo-<hash>.rmeta`, and `foo-<hash>.d` stay paired together.
  const byCrate = new Map();
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const match = entry.name.match(CARGO_DEPS_FILE_RE);
    if (!match) continue;
    const crateKey = canonicalCrateKey(match[1], match[3]);
    const hash = match[2];
    const fullPath = path.join(realDepsDir, entry.name);
    const stat = safeLstat(fullPath);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;

    if (!byCrate.has(crateKey)) byCrate.set(crateKey, new Map());
    const hashMap = byCrate.get(crateKey);
    if (!hashMap.has(hash)) {
      hashMap.set(hash, { hash, newestMtimeMs: stat.mtimeMs, files: [] });
    }
    const unit = hashMap.get(hash);
    if (stat.mtimeMs > unit.newestMtimeMs) unit.newestMtimeMs = stat.mtimeMs;
    unit.files.push({ fullPath, size: stat.size });
  }

  for (const [crateKey, hashMap] of byCrate.entries()) {
    const isWorkspace = WORKSPACE_CODE_CRATES.has(crateKey);
    const keepCount = isWorkspace ? policy.keepWorkspaceDepsPerCrate : policy.keepExternalDepsPerCrate;
    const units = [...hashMap.values()].sort((a, b) => b.newestMtimeMs - a.newestMtimeMs);

    for (let i = 0; i < units.length; i += 1) {
      const unit = units[i];
      const ageMs = nowMs - unit.newestMtimeMs;
      if (i < keepCount || ageMs < policy.activeGraceMs) continue;
      if (!isWorkspace && ageMs < externalMaxAgeMs) continue;

      // Remove .exe/.dll first; if a live binary is locked, abort deleting its companion .pdb/.d/.rlib files.
      const orderedFiles = [...unit.files].sort(
        (a, b) => fileDeletionPriority(a.fullPath) - fileDeletionPriority(b.fullPath),
      );
      for (const file of orderedFiles) {
        const removed = collector.removeTarget(file.fullPath, realDepsDir, category, file.size);
        if (!removed && fileDeletionPriority(file.fullPath) === 0) {
          break;
        }
      }
    }
  }
}

function pruneHashSubdirs(parentDir, boundaryRealRoot, opts, policy, nowMs, collector, category) {
  const realParentDir = resolveSafeSubdir(parentDir, boundaryRealRoot);
  if (!realParentDir) return;
  const entries = safeReaddir(realParentDir);
  if (entries.length === 0) return;

  const groups = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const match = entry.name.match(CARGO_HASH_DIR_RE);
    if (!match) continue;
    const prefix = match[1];
    const isWorkspace = WORKSPACE_BUILD_CRATES.has(prefix);
    if (opts.workspaceOnly && !isWorkspace) continue;

    const fullPath = path.join(realParentDir, entry.name);
    const stat = safeLstat(fullPath);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    const mtimeMs = getNewestMtimeMs(fullPath, 2);
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push({ fullPath, mtimeMs, isWorkspace });
  }

  for (const items of groups.values()) {
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const ageMs = nowMs - item.mtimeMs;
      const keepCount = item.isWorkspace ? opts.keepWorkspace : opts.keepExternal;
      const minAgeMs = item.isWorkspace ? opts.workspaceMinAgeMs : opts.externalMinAgeMs;

      if (i < keepCount || ageMs < policy.activeGraceMs || ageMs < minAgeMs) continue;
      collector.removeTarget(item.fullPath, realParentDir, category);
    }
  }
}

function pruneTargetProfile(targetDir, boundaryRealRoot, profileName, policy, nowMs, collector) {
  const realProfileDir = resolveSafeSubdir(path.join(targetDir, profileName), boundaryRealRoot);
  if (!realProfileDir) return;

  const externalMaxAgeMs =
    profileName === 'release' ? policy.releaseExternalMaxAgeMs : policy.debugExternalMaxAgeMs;

  pruneIncrementalDir(
    path.join(realProfileDir, 'incremental'),
    realProfileDir,
    policy,
    nowMs,
    collector,
    `target/${profileName}/incremental`,
  );

  pruneDepsDir(
    path.join(realProfileDir, 'deps'),
    realProfileDir,
    externalMaxAgeMs,
    policy,
    nowMs,
    collector,
    `target/${profileName}/deps`,
  );

  pruneHashSubdirs(
    path.join(realProfileDir, 'build'),
    realProfileDir,
    {
      workspaceOnly: false,
      keepWorkspace: policy.keepWorkspaceBuildPerCrate,
      keepExternal: policy.keepExternalBuildPerCrate,
      workspaceMinAgeMs: 0,
      externalMinAgeMs: externalMaxAgeMs,
    },
    policy,
    nowMs,
    collector,
    `target/${profileName}/build`,
  );

  pruneHashSubdirs(
    path.join(realProfileDir, '.fingerprint'),
    realProfileDir,
    {
      workspaceOnly: true,
      keepWorkspace: policy.keepWorkspaceFingerprintsPerCrate,
      keepExternal: 0,
      workspaceMinAgeMs: policy.fingerprintMaxAgeMs,
      externalMinAgeMs: externalMaxAgeMs,
    },
    policy,
    nowMs,
    collector,
    `target/${profileName}/.fingerprint`,
  );
}

function pruneTestResults(repoRealRoot, policy, nowMs, collector) {
  for (const bucket of ['e2e', 'quality-gate']) {
    const bucketDir = resolveSafeSubdir(path.join(repoRealRoot, 'test-results', bucket), repoRealRoot);
    if (!bucketDir) continue;
    const entries = safeReaddir(bucketDir);
    if (entries.length === 0) continue;

    const runs = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const fullPath = path.join(bucketDir, entry.name);
      const stat = safeLstat(fullPath);
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
      runs.push({ fullPath, mtimeMs: getNewestMtimeMs(fullPath, 2) });
    }
    runs.sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (let i = policy.keepTestResultRuns; i < runs.length; i += 1) {
      const run = runs[i];
      if (nowMs - run.mtimeMs < policy.activeGraceMs) continue;
      collector.removeTarget(run.fullPath, bucketDir, `test-results/${bucket}`);
    }
  }
}

function getE2eBuildNewestMtimeMs(e2eBuildDir) {
  let newest = getNewestMtimeMs(e2eBuildDir, 2);
  const debugDir = path.join(e2eBuildDir, 'debug');
  const debugNewest = getNewestMtimeMs(debugDir, 2);
  if (debugNewest > newest) newest = debugNewest;
  const incDir = path.join(debugDir, 'incremental');
  const incNewest = getNewestMtimeMs(incDir, 2);
  if (incNewest > newest) newest = incNewest;
  return newest;
}

function pruneAuxCargoTarget(auxDir, boundaryRealRoot, maxAgeMs, policy, nowMs, collector, category) {
  const realAuxDir = resolveSafeSubdir(auxDir, boundaryRealRoot);
  if (!realAuxDir) return;
  const newestMtimeMs = getE2eBuildNewestMtimeMs(realAuxDir);
  const ageMs = nowMs - newestMtimeMs;
  if (ageMs >= maxAgeMs && ageMs >= policy.activeGraceMs) {
    collector.removeTarget(realAuxDir, boundaryRealRoot, category);
    return;
  }
  pruneTargetProfile(
    realAuxDir,
    realAuxDir,
    'debug',
    {
      ...policy,
      keepIncrementalPerCrate: 1,
      keepWorkspaceDepsPerCrate: 1,
      keepWorkspaceBuildPerCrate: 1,
    },
    nowMs,
    collector,
  );
}

function pruneKiteTempDir(tempDir, policy, nowMs, collector) {
  if (!tempDir) return;
  const tempStat = safeLstat(tempDir);
  if (!tempStat || tempStat.isSymbolicLink() || !tempStat.isDirectory()) return;
  const realTempDir = safeRealpath(tempDir);
  if (!realTempDir) return;

  const entries = safeReaddir(realTempDir);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(realTempDir, entry.name);
    const stat = safeLstat(fullPath);
    if (!stat || stat.isSymbolicLink()) continue;

    if (entry.name === 'kite-e2e-build' && stat.isDirectory()) {
      const newestMtimeMs = getE2eBuildNewestMtimeMs(fullPath);
      const ageMs = nowMs - newestMtimeMs;
      if (ageMs >= policy.e2eBuildMaxAgeMs && ageMs >= policy.activeGraceMs) {
        collector.removeTarget(fullPath, realTempDir, 'temp/kite-e2e-build');
      } else {
        // Keep isolated E2E build lean without colliding lib/bin workspace artifacts
        pruneTargetProfile(
          fullPath,
          realTempDir,
          'debug',
          { ...policy, keepIncrementalPerCrate: 1, keepWorkspaceDepsPerCrate: 2, keepWorkspaceBuildPerCrate: 2 },
          nowMs,
          collector,
        );
      }
      continue;
    }

    for (const rule of TEMP_STALE_RULES) {
      if (rule.pattern.test(entry.name)) {
        const newestMtimeMs = stat.isDirectory() ? getNewestMtimeMs(fullPath, 3) : stat.mtimeMs;
        const ageMs = nowMs - newestMtimeMs;
        if (ageMs >= rule.maxAgeMs && ageMs >= policy.activeGraceMs) {
          collector.removeTarget(fullPath, realTempDir, `temp/${rule.id}`);
        }
        break;
      }
    }
  }
}

function pruneWorktreeLeakedTargets(repoRealRoot, policy, nowMs, collector) {
  const worktreesDir = resolveSafeSubdir(
    path.join(repoRealRoot, '.kite', 'worktrees'),
    repoRealRoot,
  );
  if (!worktreesDir) return;
  const entries = safeReaddir(worktreesDir);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const wtRoot = resolveSafeSubdir(path.join(worktreesDir, entry.name), worktreesDir);
    if (!wtRoot) continue;
    const leakedTarget = resolveSafeSubdir(path.join(wtRoot, 'src-tauri', 'target'), wtRoot);
    if (!leakedTarget) continue;

    const newestMtimeMs = getE2eBuildNewestMtimeMs(leakedTarget);
    const ageMs = nowMs - newestMtimeMs;
    if (ageMs >= policy.activeGraceMs) {
      collector.removeTarget(leakedTarget, wtRoot, 'worktrees/leaked-target');
    } else {
      collector.addWarning(
        `Active leaked Cargo target inside worktree '.kite/worktrees/${entry.name}/src-tauri/target' ` +
          '(worktrees must reuse the shared CARGO_TARGET_DIR; will be pruned once idle).',
      );
    }
  }
}

function checkCargoConfigDuplication(repoRealRoot, collector) {
  const rootCfg = path.join(repoRealRoot, '.cargo', 'config.toml');
  const subCfg = path.join(repoRealRoot, 'src-tauri', '.cargo', 'config.toml');
  if (fs.existsSync(rootCfg) && fs.existsSync(subCfg)) {
    collector.addWarning(
      'Duplicate .cargo/config.toml detected at repo root and src-tauri/.cargo/config.toml. ' +
        'Cargo merges rustflags across nested configs, causing duplicate target hashes. Keep only the root .cargo/config.toml.',
    );
  }
}

/**
 * Run retention-based artifact cleanup across Kite target directories, test-results, and Kite temp folders.
 *
 * @param {{
 *   repoRoot?: string,
 *   tempDir?: string,
 *   includeTemp?: boolean,
 *   targetProfiles?: string[],
 *   dryRun?: boolean,
 *   verbose?: boolean,
 *   quiet?: boolean,
 *   nowMs?: number,
 *   policy?: Partial<typeof DEFAULT_POLICY>,
 * }} [options]
 */
export function cleanArtifacts(options = {}) {
  const repoRootInput = options.repoRoot ? path.resolve(options.repoRoot) : DEFAULT_REPO_ROOT;
  const repoRealRoot = safeRealpath(repoRootInput);
  const tempDir = options.tempDir !== undefined ? options.tempDir : os.tmpdir();
  const includeTemp = options.includeTemp !== false;
  const targetProfiles = options.targetProfiles || ['debug', 'release', 'release-local'];
  const dryRun = Boolean(options.dryRun);
  const verbose = Boolean(options.verbose);
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const policy = { ...DEFAULT_POLICY, ...(options.policy || {}) };

  const collector = createCollector({ dryRun, verbose });
  if (!repoRealRoot) {
    collector.addWarning(`Repository root does not exist: ${repoRootInput}`);
    return collector.summary();
  }

  checkCargoConfigDuplication(repoRealRoot, collector);

  const targetRoots = [
    path.join(repoRealRoot, 'src-tauri', 'target'),
    path.join(repoRealRoot, 'crates', 'kite-gpui', 'target'),
    path.join(repoRealRoot, 'crates', 'kite-ondemand', 'target'),
  ];

  for (const targetRoot of targetRoots) {
    const realTargetRoot = resolveSafeSubdir(targetRoot, repoRealRoot);
    if (!realTargetRoot) continue;
    for (const profile of targetProfiles) {
      pruneTargetProfile(realTargetRoot, realTargetRoot, profile, policy, nowMs, collector);
    }
  }

  pruneAuxCargoTarget(
    path.join(repoRealRoot, 'src-tauri', 'target', 'e2e-build'),
    repoRealRoot,
    policy.e2eBuildMaxAgeMs,
    policy,
    nowMs,
    collector,
    'target/e2e-build',
  );
  pruneAuxCargoTarget(
    path.join(repoRealRoot, '.kite', 'cache', 'verify-check'),
    repoRealRoot,
    policy.verifyCheckMaxAgeMs,
    policy,
    nowMs,
    collector,
    '.kite/cache/verify-check',
  );

  pruneWorktreeLeakedTargets(repoRealRoot, policy, nowMs, collector);

  pruneTestResults(repoRealRoot, policy, nowMs, collector);

  if (includeTemp) {
    pruneKiteTempDir(tempDir, policy, nowMs, collector);
  }

  return collector.summary();
}

function parseCliArgs(argv) {
  let tempDir;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--temp-dir' && argv[i + 1]) {
      tempDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--temp-dir=')) {
      tempDir = arg.slice('--temp-dir='.length);
    }
  }
  return {
    dryRun: argv.includes('--dry-run') || argv.includes('-n'),
    quiet: argv.includes('--quiet') || argv.includes('-q'),
    verbose: argv.includes('--verbose') || argv.includes('-v'),
    includeTemp: !argv.includes('--no-temp'),
    ...(tempDir ? { tempDir } : {}),
  };
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  const argvReal = safeRealpath(process.argv[1]) || path.resolve(process.argv[1]);
  const selfReal = safeRealpath(__filename) || path.resolve(__filename);
  return normalizeForComparison(argvReal) === normalizeForComparison(selfReal);
}

if (isExecutedDirectly()) {
  const args = parseCliArgs(process.argv.slice(2));
  const startedAt = Date.now();
  const result = cleanArtifacts(args);
  const elapsedMs = Date.now() - startedAt;
  const actionLabel = result.dryRun ? '[dry-run] Would reclaim' : 'Reclaimed';

  if (!args.quiet) {
    console.log(
      `${actionLabel} ${formatBytes(result.reclaimedBytes)} across ${result.removedEntries} stale entries in ${elapsedMs}ms` +
        (result.skippedLocked > 0 ? ` (${result.skippedLocked} locked/skipped)` : '') +
        '.',
    );
    const categories = Object.entries(result.byCategory).sort((a, b) => b[1].bytes - a[1].bytes);
    for (const [category, stats] of categories) {
      console.log(`  - ${category}: ${formatBytes(stats.bytes)} (${stats.entries} entries)`);
    }
  } else if (result.reclaimedBytes > 0) {
    console.log(
      `[clean-artifacts] ${actionLabel} ${formatBytes(result.reclaimedBytes)} (${result.removedEntries} stale entries).`,
    );
  }

  for (const warning of result.warnings) {
    console.warn(`[clean-artifacts] WARNING: ${warning}`);
  }
}
