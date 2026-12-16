#!/usr/bin/env node
/**
 * Pre-release Windows Defender static scan gate (`npm run verify:defender`).
 *
 * Runs `MpCmdRun.exe -Scan -ScanType 3 -File <path> -DisableRemediation` with
 * `windowsHide: true` against release PE binaries so ML false positives
 * (e.g. `Trojan:Win32/Bearfoos!ml`) are caught before packaging or publishing.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function resolveDefaultDefenderPath(env = process.env, existsSync = fs.existsSync) {
  const candidates = [];
  if (env.ProgramFiles) {
    candidates.push(path.join(env.ProgramFiles, 'Windows Defender', 'MpCmdRun.exe'));
  }
  candidates.push('C:\\Program Files\\Windows Defender\\MpCmdRun.exe');
  if (env.ProgramW6432) {
    candidates.push(path.join(env.ProgramW6432, 'Windows Defender', 'MpCmdRun.exe'));
  }

  const seen = new Set();
  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function discoverReleaseScanTargets(repoRoot = DEFAULT_REPO_ROOT, fsApi = fs) {
  const releaseDir = path.join(repoRoot, 'src-tauri', 'target', 'release');
  const targets = [];

  for (const binName of ['kite.exe', 'kite-code.exe']) {
    const candidate = path.join(releaseDir, binName);
    if (fsApi.existsSync(candidate)) {
      targets.push(candidate);
    }
  }

  const nsisDir = path.join(releaseDir, 'bundle', 'nsis');
  if (fsApi.existsSync(nsisDir)) {
    try {
      const installers = fsApi
        .readdirSync(nsisDir)
        .filter((name) => /setup\.exe$/i.test(name))
        .map((name) => {
          const fullPath = path.join(nsisDir, name);
          return { fullPath, mtimeMs: fsApi.statSync(fullPath).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      if (installers.length > 0) {
        targets.push(installers[0].fullPath);
      }
    } catch {
      // Non-fatal: directory may not be readable yet.
    }
  }

  return targets;
}

export function parseMpCmdRunOutput(rawOutput = '', exitCode = 0) {
  const text = String(rawOutput ?? '');
  const threats = [];
  const threatRe = /^\s*Threat\s*:\s*(.+?)\s*$/gim;
  let match;
  while ((match = threatRe.exec(text)) !== null) {
    const name = match[1].trim();
    if (name && !threats.includes(name)) {
      threats.push(name);
    }
  }

  const countMatch = text.match(/found\s+(\d+)\s+threats?\b/i);
  const reportedCount = countMatch ? Number.parseInt(countMatch[1], 10) : 0;
  const clean = exitCode === 0 && threats.length === 0 && reportedCount === 0;

  let summary = 'clean';
  if (!clean) {
    if (threats.length > 0) {
      summary = threats.join(', ');
    } else if (reportedCount > 0) {
      summary = `${reportedCount} threat(s) detected (exit ${exitCode})`;
    } else {
      const firstErr = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => /error|failed|denied|0x80/i.test(line));
      summary = firstErr || `scanner exited with code ${exitCode}`;
    }
  }

  return {
    clean,
    exitCode,
    threats,
    reportedCount: Math.max(reportedCount, threats.length),
    summary,
  };
}

function defaultMpRunner(mpCmdRunPath, filePath) {
  const res = spawnSync(
    mpCmdRunPath,
    ['-Scan', '-ScanType', '3', '-File', filePath, '-DisableRemediation'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  const output = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const exitCode = typeof res.status === 'number' ? res.status : 1;
  return { exitCode, output, error: res.error || null };
}

export function scanFilesWithDefender(
  files = [],
  {
    platform = process.platform,
    env = process.env,
    strict = false,
    mpCmdRunPath = undefined,
    existsSync = fs.existsSync,
    runner = defaultMpRunner,
  } = {},
) {
  if (platform !== 'win32') {
    return {
      ok: !strict,
      skipped: true,
      reason: `Windows Defender scan skipped on non-Windows platform (${platform}).`,
      scannerPath: null,
      scanned: 0,
      threatsFound: 0,
      results: [],
    };
  }

  const resolvedScanner =
    mpCmdRunPath !== undefined ? mpCmdRunPath : resolveDefaultDefenderPath(env, existsSync);
  if (!resolvedScanner) {
    return {
      ok: !strict,
      skipped: true,
      reason: 'MpCmdRun.exe not found under Program Files\\Windows Defender.',
      scannerPath: null,
      scanned: 0,
      threatsFound: 0,
      results: [],
    };
  }

  const existingFiles = [...new Set(files.map((f) => path.resolve(f)))].filter((f) => existsSync(f));
  if (existingFiles.length === 0) {
    return {
      ok: !strict,
      skipped: true,
      reason: 'No existing target binaries found to scan.',
      scannerPath: resolvedScanner,
      scanned: 0,
      threatsFound: 0,
      results: [],
    };
  }

  const results = [];
  let threatsFound = 0;

  for (const filePath of existingFiles) {
    const startedAt = Date.now();
    const runResult = runner(resolvedScanner, filePath);
    const parsed = parseMpCmdRunOutput(runResult.output, runResult.exitCode);
    if (runResult.error) {
      results.push({
        file: filePath,
        clean: false,
        exitCode: runResult.exitCode,
        threats: [],
        summary: runResult.error.message || String(runResult.error),
        durationMs: Date.now() - startedAt,
      });
      threatsFound += 1;
      continue;
    }
    if (!parsed.clean) {
      threatsFound += Math.max(1, parsed.reportedCount);
    }
    results.push({
      file: filePath,
      clean: parsed.clean,
      exitCode: parsed.exitCode,
      threats: parsed.threats,
      summary: parsed.summary,
      durationMs: Date.now() - startedAt,
    });
  }

  return {
    ok: results.every((r) => r.clean),
    skipped: false,
    reason: null,
    scannerPath: resolvedScanner,
    scanned: results.length,
    threatsFound,
    results,
  };
}

function parseCliArgs(argv) {
  const files = [];
  let strict = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict') {
      strict = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('--files=')) {
      const list = arg.slice('--files='.length).split(',').map((s) => s.trim()).filter(Boolean);
      files.push(...list);
    } else if (arg === '--files' || arg === '--file') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        files.push(...next.split(',').map((s) => s.trim()).filter(Boolean));
        i += 1;
      }
    } else if (!arg.startsWith('--')) {
      files.push(arg);
    }
  }

  return { files, strict, json, help };
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/quality/verify-defender.mjs [--files a.exe,b.exe] [--strict] [--json]\n' +
        'Scans built release binaries with Windows Defender MpCmdRun.exe (-DisableRemediation).',
    );
    process.exit(0);
  }

  const targets = opts.files.length > 0 ? opts.files : discoverReleaseScanTargets(DEFAULT_REPO_ROOT);
  const report = scanFilesWithDefender(targets, { strict: opts.strict });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.skipped) {
    const prefix = report.ok ? 'ℹ' : '✖';
    console.log(`${prefix} [verify:defender] ${report.reason}`);
  } else {
    for (const item of report.results) {
      const label = path.relative(DEFAULT_REPO_ROOT, item.file) || item.file;
      if (item.clean) {
        console.log(`✔ [verify:defender] CLEAN (${item.durationMs}ms): ${label}`);
      } else {
        console.error(`✖ [verify:defender] FLAGGED (${item.durationMs}ms): ${label} -> ${item.summary}`);
      }
    }
  }

  process.exit(report.ok ? 0 : 1);
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runCli();
}
