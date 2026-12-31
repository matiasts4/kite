#!/usr/bin/env node
/**
 * Resident fast TypeScript `--noEmit` incremental daemon for `kite-ctxd`.
 *
 * Eliminates repeated `npx` / `cmd.exe` / Node wrapper startup overhead and
 * maintains per-slot `--tsBuildInfoFile` incremental caches while directly
 * invoking the resolved native TypeScript 7 (`tsgo`) or local `tsc` binary
 * with `windowsHide: true`. Auto-exits cleanly on stdin EOF or idle timeout.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);

const IDLE_MS = Math.max(
  10_000,
  Number.parseInt(process.env.KITE_WARM_IDLE_MS || '180000', 10) || 180_000,
);
const ROOT = path.resolve(process.argv[2] || process.cwd());
const CACHE_DIR = path.join(os.tmpdir(), 'kite-tsc-warm-cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const startedAt = Date.now();
let idleTimer = null;
let closing = false;

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => shutdown(0), IDLE_MS);
  idleTimer.unref?.();
}

function shutdown(code) {
  if (closing) return;
  closing = true;
  if (idleTimer) clearTimeout(idleTimer);
  process.exit(code);
}

/**
 * Resolves the fastest available local TypeScript executable without `npx`:
 * 1. TypeScript 7+ native platform executable (`@typescript/typescript-<os>-<arch>/lib/tsgo(.exe)`)
 * 2. Local `node_modules/typescript/bin/tsc` invoked via `process.execPath`
 */
function resolveTscRunner(repoRoot) {
  const platformKey = `${process.platform}-${process.arch}`;
  const tscExe = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
  const tsgoExe = process.platform === 'win32' ? 'tsgo.exe' : 'tsgo';
  const nativeCandidates = [
    path.join(repoRoot, 'node_modules', '@typescript', `typescript-${platformKey}`, 'lib', tscExe),
    path.join(repoRoot, 'node_modules', '@typescript', `typescript-${platformKey}`, 'bin', tscExe),
    path.join(repoRoot, 'node_modules', '@typescript', `typescript-${platformKey}`, 'lib', tsgoExe),
    path.join(repoRoot, 'node_modules', '@typescript', `native-preview-${platformKey}`, 'lib', tsgoExe),
  ];
  for (const cand of nativeCandidates) {
    if (fs.existsSync(cand)) {
      return { bin: cand, prefixArgs: [], native: true };
    }
  }
  const jsTsc = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  if (fs.existsSync(jsTsc)) {
    return { bin: process.execPath, prefixArgs: [jsTsc], native: false };
  }
  return null;
}

const resolvedRunner = resolveTscRunner(ROOT);
const ts5Programs = new Map();

function loadTs5Module(repoRoot) {
  const tsJs = path.join(repoRoot, 'node_modules', 'typescript', 'lib', 'typescript.js');
  if (!fs.existsSync(tsJs)) return null;
  try {
    return require(tsJs);
  } catch {
    return null;
  }
}

function tryRunTs5ResidentIncremental(req, cwd, t0) {
  const ts = loadTs5Module(cwd) || loadTs5Module(ROOT);
  if (!ts || typeof ts.createIncrementalProgram !== 'function') return null;

  const configPath = req.project
    ? path.resolve(cwd, String(req.project))
    : ts.findConfigFile(cwd, ts.sys.fileExists, 'tsconfig.json');
  if (!configPath || !fs.existsSync(configPath)) return null;

  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) return null;
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(configPath),
    { noEmit: true, incremental: true, tsBuildInfoFile: buildInfoPathFor(cwd, req.project) },
    configPath,
  );
  const key = `${path.resolve(cwd)}|${configPath}`;
  const prev = ts5Programs.get(key) || null;
  const host = ts.createIncrementalCompilerHost(parsed.options, ts.sys);
  const program = ts.createIncrementalProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    host,
    oldProgram: prev || undefined,
    configFileParsingDiagnostics: parsed.errors,
  });
  ts5Programs.set(key, program);

  const diagnostics = [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getOptionsDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ];
  const elapsedMs = Date.now() - t0;
  const formatHost = {
    getCanonicalFileName: (f) => (ts.sys.useCaseSensitiveFileNames ? f : f.toLowerCase()),
    getCurrentDirectory: () => cwd,
    getNewLine: () => '\n',
  };
  const formatted = diagnostics.length
    ? ts.formatDiagnostics(diagnostics, formatHost).trim()
    : '';
  const exitCode = diagnostics.length === 0 ? 0 : 2;
  return {
    id: req.id,
    ok: true,
    exitCode,
    timedOut: false,
    native: false,
    resident: true,
    elapsedMs,
    output: formatted || `[warm-tsc] PASS (resident-ts5, ${elapsedMs}ms)`,
  };
}

function tsconfigHasBuildInfo(cwd, project) {
  try {
    const cfgPath = project ? path.resolve(cwd, String(project)) : path.join(cwd, 'tsconfig.json');
    if (!fs.existsSync(cfgPath)) return false;
    const raw = fs.readFileSync(cfgPath, 'utf8');
    return /"tsBuildInfoFile"\s*:/.test(raw);
  } catch {
    return false;
  }
}

function buildInfoPathFor(cwd, project) {
  const key = crypto
    .createHash('sha256')
    .update(`${path.resolve(cwd)}|${project || 'tsconfig.json'}`)
    .digest('hex')
    .slice(0, 16);
  return path.join(CACHE_DIR, `tsbuild-${key}.tsbuildinfo`);
}

function runTscCheck(req) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const cwd = path.resolve(req.cwd || ROOT);
    const runner = resolveTscRunner(cwd) || resolvedRunner;
    if (!runner) {
      resolve({
        id: req.id,
        ok: false,
        error: 'local typescript compiler not found under node_modules',
      });
      return;
    }

    // For JS TypeScript 5.x repos (without native TypeScript 7 binary), keep an in-process
    // resident incremental program in memory across runs instead of cold-booting Node + tsc.
    if (!runner.native) {
      const residentRes = tryRunTs5ResidentIncremental(req, cwd, t0);
      if (residentRes) {
        resolve(residentRes);
        return;
      }
    }

    const args = [...runner.prefixArgs, '--noEmit', '--pretty', 'false'];
    if (req.project) {
      args.push('-p', String(req.project));
    }
    const isPrimaryRoot = path.resolve(cwd).toLowerCase() === path.resolve(ROOT).toLowerCase();
    if (!isPrimaryRoot || !tsconfigHasBuildInfo(cwd, req.project)) {
      const buildInfo = buildInfoPathFor(cwd, req.project);
      args.push('--incremental', '--tsBuildInfoFile', buildInfo);
    }

    const child = spawn(runner.bin, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const timeoutMs = Math.max(5_000, Math.min(120_000, Number(req.timeoutMs) || 60_000));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        id: req.id,
        ok: false,
        error: err.message,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const elapsedMs = Date.now() - t0;
      const combined = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
      const exitCode = timedOut ? -1 : (code ?? 1);
      const output =
        combined ||
        (exitCode === 0
          ? `[warm-tsc] PASS (${runner.native ? 'native-tsgo' : 'tsc'}, ${elapsedMs}ms)`
          : `[warm-tsc] FAIL exit=${exitCode} (${elapsedMs}ms)`);
      resolve({
        id: req.id,
        ok: true,
        exitCode,
        timedOut,
        native: runner.native,
        elapsedMs,
        output,
      });
    });
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
resetIdleTimer();

let queue = Promise.resolve();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  resetIdleTimer();
  queue = queue.then(async () => {
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch (err) {
      writeMessage({ id: null, ok: false, error: `invalid JSON: ${err.message}` });
      return;
    }
    if (req.op === 'ping') {
      writeMessage({
        id: req.id,
        ok: true,
        pid: process.pid,
        native: Boolean(resolvedRunner?.native),
        uptimeMs: Date.now() - startedAt,
      });
    } else if (req.op === 'run') {
      const res = await runTscCheck(req);
      writeMessage(res);
    } else if (req.op === 'shutdown') {
      writeMessage({ id: req.id, ok: true });
      shutdown(0);
    } else {
      writeMessage({ id: req.id, ok: false, error: `unknown op: ${req.op}` });
    }
  });
});

rl.on('close', () => shutdown(0));
