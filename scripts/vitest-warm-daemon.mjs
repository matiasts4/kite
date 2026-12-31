#!/usr/bin/env node
/**
 * Resident warm Vitest verification daemon for `kite-ctxd`.
 *
 * Keeps ONE warm Vite transform server + bounded worker pool alive over NDJSON
 * stdio so parallel agent test runs avoid repeated Node/Vite/esbuild/jsdom
 * cold-boots (300-600 MB & 2-4s each). Auto-exits cleanly on stdin EOF or idle.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createVitest } from 'vitest/node';

const IDLE_MS = Math.max(
  10_000,
  Number.parseInt(process.env.KITE_WARM_IDLE_MS || '180000', 10) || 180_000,
);
const MAX_WORKERS = Math.max(
  1,
  Math.min(4, Number.parseInt(process.env.VITEST_MAX_WORKERS || '2', 10) || 2),
);
const ROOT = path.resolve(process.argv[2] || process.cwd());

const CONFIG_WATCH_FILES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'vite.config.ts',
  'vite.config.mjs',
  'vite.config.js',
  'vitest.config.ts',
  'vitest.config.mjs',
  'tsconfig.json',
];

function snapshotConfigMtimes(rootDir) {
  const parts = [];
  for (const rel of CONFIG_WATCH_FILES) {
    const full = path.join(rootDir, rel);
    try {
      const st = fs.statSync(full);
      parts.push(`${rel}:${st.mtimeMs}:${st.size}`);
    } catch {
      parts.push(`${rel}:missing`);
    }
  }
  return parts.join('|');
}

const initialConfigSig = snapshotConfigMtimes(ROOT);
const startedAt = Date.now();
let idleTimer = null;
let vitestInstance = null;
let closing = false;

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    void shutdown(0);
  }, IDLE_MS);
  idleTimer.unref?.();
}

async function ensureVitest() {
  if (vitestInstance) return vitestInstance;
  // Redirect console noise to stderr so stdout stays strictly valid NDJSON.
  const origLog = console.log;
  console.log = (...args) => console.error(...args);
  try {
    vitestInstance = await createVitest(
      'test',
      {
        root: ROOT,
        watch: true,
        run: false,
        ui: false,
        open: false,
        maxWorkers: MAX_WORKERS,
        reporters: [],
        allowOnly: true,
      },
      {
        server: {
          watch: { ignored: ['**/*'] },
        },
      },
      {
        stdout: process.stderr,
        stderr: process.stderr,
      },
    );
    await vitestInstance.init();
  } finally {
    console.log = origLog;
  }
  return vitestInstance;
}

function specFilepath(spec) {
  if (Array.isArray(spec)) return spec[1];
  return spec?.moduleId || spec?.filepath || '';
}

function collectTestResults(vitest, specs) {
  let passed = 0;
  let failed = 0;
  const failureLines = [];

  const fileIds = specs.map(specFilepath).filter(Boolean);
  const files = vitest.state.getFiles(fileIds);

  const walk = (tasks, fileName) => {
    for (const task of tasks || []) {
      if (task.type === 'suite') {
        walk(task.tasks, fileName);
      } else if (task.type === 'test') {
        const state = task.result?.state;
        if (state === 'pass') {
          passed += 1;
        } else if (state === 'fail') {
          failed += 1;
          const err = task.result?.errors?.[0];
          const msg = err?.message || err?.stack || 'test failed';
          const firstLine = String(msg).split(/\r?\n/)[0].slice(0, 240);
          failureLines.push(`FAIL ${fileName} > ${task.name}: ${firstLine}`);
        }
      }
    }
  };

  for (const file of files) {
    const rel = path.relative(ROOT, file.filepath || file.name || '').replace(/\\/g, '/');
    if (file.result?.state === 'fail' && (!file.tasks || file.tasks.length === 0)) {
      failed += 1;
      const err = file.result?.errors?.[0];
      const msg = err?.message || err?.stack || 'suite load failed';
      failureLines.push(`FAIL ${rel}: ${String(msg).split(/\r?\n/)[0].slice(0, 240)}`);
    } else {
      walk(file.tasks, rel || file.name);
    }
  }

  return { passed, failed, failureLines };
}

async function handleRun(req) {
  const t0 = Date.now();
  const currentSig = snapshotConfigMtimes(ROOT);
  if (currentSig !== initialConfigSig) {
    return {
      id: req.id,
      ok: false,
      configStale: true,
      error: 'workspace config changed; restart required',
    };
  }

  const rawFiles = Array.isArray(req.files) ? req.files.filter(Boolean) : [];
  if (rawFiles.length === 0) {
    return {
      id: req.id,
      ok: false,
      error: 'warm vitest requires at least one explicit test file target',
    };
  }

  const vitest = await ensureVitest();
  // Invalidate only project source modules (preserving warm node_modules/jsdom transforms)
  // so every workspace file edit is picked up while keeping warm reruns sub-second.
  const invalidateProjectGraph = (mg) => {
    if (!mg?.idToModuleMap) return;
    for (const [id, mod] of mg.idToModuleMap.entries()) {
      if (!id.includes('/node_modules/') && !id.includes('\\node_modules\\')) {
        mg.invalidateModule(mod);
      }
    }
  };
  invalidateProjectGraph(vitest.server?.moduleGraph);
  if (Array.isArray(vitest.projects)) {
    for (const proj of vitest.projects) {
      invalidateProjectGraph(proj?.server?.moduleGraph);
    }
  }

  const normalized = rawFiles.map((f) =>
    path.isAbsolute(f)
      ? path.relative(ROOT, f).replace(/\\/g, '/')
      : path.relative(ROOT, path.resolve(req.cwd || ROOT, f)).replace(/\\/g, '/'),
  );
  const specs =
    typeof vitest.globTestSpecs === 'function'
      ? await vitest.globTestSpecs(normalized)
      : await vitest.getRelevantTestSpecifications(normalized);
  if (!specs || specs.length === 0) {
    return {
      id: req.id,
      ok: false,
      error: `no matching vitest specifications for [${rawFiles.join(', ')}]`,
    };
  }

  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, encoding, cb) => {
    return process.stderr.write(chunk, encoding, cb);
  };
  try {
    if (typeof vitest.runFiles === 'function') {
      await vitest.runFiles(specs, false);
    } else {
      await vitest.rerunTestSpecifications(specs, false);
    }
  } finally {
    process.stdout.write = origStdoutWrite;
    process.exitCode = 0;
  }

  const { passed, failed, failureLines } = collectTestResults(vitest, specs);
  const elapsedMs = Date.now() - t0;
  const exitCode = failed > 0 ? 1 : 0;
  const summary =
    failed > 0
      ? `[warm-vitest] ${failed} failed, ${passed} passed (${elapsedMs}ms)\n${failureLines.slice(0, 20).join('\n')}`
      : `[warm-vitest] PASS ${passed} passed (${specs.length} file(s), ${elapsedMs}ms)`;

  return {
    id: req.id,
    ok: true,
    exitCode,
    passed,
    failed,
    elapsedMs,
    output: summary,
  };
}

async function shutdown(code) {
  if (closing) return;
  closing = true;
  if (idleTimer) clearTimeout(idleTimer);
  try {
    await vitestInstance?.close?.();
  } catch {
    // best-effort teardown
  }
  process.exit(code);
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
    try {
      if (req.op === 'ping') {
        writeMessage({
          id: req.id,
          ok: true,
          pid: process.pid,
          uptimeMs: Date.now() - startedAt,
          maxWorkers: MAX_WORKERS,
        });
      } else if (req.op === 'run') {
        const res = await handleRun(req);
        writeMessage(res);
      } else if (req.op === 'shutdown') {
        writeMessage({ id: req.id, ok: true });
        await shutdown(0);
      } else {
        writeMessage({ id: req.id, ok: false, error: `unknown op: ${req.op}` });
      }
    } catch (err) {
      writeMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
});

rl.on('close', () => {
  void shutdown(0);
});
