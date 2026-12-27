import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureSharedViteDevServer, launchIsolatedDesktop } from './launch-desktop.mjs';
import { killProcessTree } from './sandbox.mjs';
import { captureArtifactScreenshot } from './assertions.mjs';
import { cleanArtifacts, formatBytes } from '../clean-artifacts.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SPECS_DIR = path.join(__dirname, 'specs');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const MAX_E2E_WORKERS = 4;

export function parseE2eArgs(argv) {
  const specFilters = [];
  let sabotageMode = null;
  let showWindow = false;
  let workers = null;
  let noClean = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--spec' && argv[i + 1]) {
      specFilters.push(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--spec=')) {
      specFilters.push(arg.slice('--spec='.length));
    } else if (arg === '--workers' && argv[i + 1]) {
      workers = Number.parseInt(argv[i + 1], 10);
      i += 1;
    } else if (arg.startsWith('--workers=')) {
      workers = Number.parseInt(arg.slice('--workers='.length), 10);
    } else if (arg === '--sabotage') {
      sabotageMode = 'overlay';
    } else if (arg.startsWith('--sabotage=')) {
      sabotageMode = arg.slice('--sabotage='.length) || 'overlay';
    } else if (arg === '--show-window' || arg === '--headed') {
      showWindow = true;
    } else if (arg === '--no-clean') {
      noClean = true;
    }
  }
  return { specFilters, sabotageMode, showWindow, workers, noClean };
}

export function resolveE2eWorkerCount({
  specCount,
  requestedWorkers = null,
  showWindow = false,
  sabotageMode = null,
  envWorkers = process.env.KITE_E2E_WORKERS,
}) {
  if (!Number.isFinite(specCount) || specCount <= 1) return 1;
  if (showWindow || sabotageMode) return 1;
  let candidate = requestedWorkers;
  if (!Number.isFinite(candidate) && envWorkers !== undefined && envWorkers !== '') {
    candidate = Number.parseInt(String(envWorkers), 10);
  }
  if (!Number.isFinite(candidate)) {
    candidate = 2;
  }
  return Math.max(1, Math.min(MAX_E2E_WORKERS, Math.min(specCount, candidate)));
}

export async function runSpecsWithConcurrency(items, workerCount, runner) {
  const total = items.length;
  if (total === 0) return [];
  const concurrency = Math.max(1, Math.min(total, workerCount || 1));
  const results = new Array(total);
  let nextIndex = 0;

  async function workerLoop() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= total) break;
      results[idx] = await runner(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));
  return results;
}

async function applySabotageFault(page, mode) {
  if (mode === 'ipc-drop') {
    await page.evaluate(() => {
      const origFetch = window.fetch.bind(window);
      const parseIpcCmd = (rawUrl) => {
        try {
          const parsed = new URL(rawUrl, window.location.href);
          if (parsed.hostname === 'ipc.localhost' || parsed.protocol === 'ipc:') {
            return decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
          }
        } catch {}
        return '';
      };
      const emptyTurnUpdates = (bodyText) => {
        let req = {};
        try {
          req = (typeof bodyText === 'string' ? JSON.parse(bodyText) : {})?.request || {};
        } catch {}
        return {
          schemaVersion: 1,
          runId: req.runId || '',
          nextSequence: req.afterSequence || 0,
          events: [],
        };
      };
      const okJsonResponse = (data) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'Tauri-Response': 'ok',
          },
        });

      window.fetch = async (input, init) => {
        const rawUrl =
          typeof input === 'string' ? input : input instanceof Request ? input.url : String(input || '');
        const cmd = parseIpcCmd(rawUrl);
        if (cmd === 'plugin:event|listen') {
          return okJsonResponse(0);
        }
        if (cmd === 'read_chat_turn_updates' || cmd === 'read_agent_chat_turn_updates') {
          return okJsonResponse(emptyTurnUpdates(init?.body));
        }
        return origFetch(input, init);
      };

      try {
        const ipc = window.ipc;
        if (ipc && typeof ipc.postMessage === 'function') {
          const origPostMessage = ipc.postMessage.bind(ipc);
          ipc.postMessage = (payload) => {
            try {
              const parsed = typeof payload === 'string' ? JSON.parse(payload) : null;
              if (parsed?.cmd === 'plugin:event|listen') {
                window.__TAURI_INTERNALS__?.runCallback?.(parsed.callback, 0);
                return;
              }
              if (
                parsed?.cmd === 'read_chat_turn_updates' ||
                parsed?.cmd === 'read_agent_chat_turn_updates'
              ) {
                window.__TAURI_INTERNALS__?.runCallback?.(
                  parsed.callback,
                  emptyTurnUpdates(JSON.stringify(parsed.payload || {})),
                );
                return;
              }
            } catch {}
            return origPostMessage(payload);
          };
        }
      } catch {}
    });
    return;
  }

  // Default `overlay`: inject a full-viewport hit-test interceptor mimicking z-index occlusion.
  await page.evaluate(() => {
    const blocker = document.createElement('div');
    blocker.id = 'kite-e2e-sabotage-blocker';
    blocker.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:rgba(220,38,38,0.12);pointer-events:auto;';
    document.body.appendChild(blocker);
  });
}

async function discoverSpecs(filters) {
  const entries = await fs.readdir(SPECS_DIR, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.e2e.mjs'))
    .map((entry) => entry.name)
    .sort();

  const selected =
    filters.length === 0
      ? files
      : files.filter((file) =>
          filters.some((f) => file.includes(f) || file.replace(/\.e2e\.mjs$/, '') === f)
        );

  return selected.map((file) => path.join(SPECS_DIR, file));
}

async function runSingleSpec(
  specPath,
  runArtifactsRoot,
  sabotageMode,
  showWindow = false,
  sharedViteReady = false,
) {
  const specModule = await import(pathToFileURL(specPath).href);
  const specId = specModule.meta?.id || path.basename(specPath, '.e2e.mjs');
  const specArtifactsDir = path.join(runArtifactsRoot, specId);
  const startedAt = Date.now();

  let session = null;
  let failureShot = null;
  let failed = false;
  try {
    session = await launchIsolatedDesktop({
      ...(specModule.launchOptions || {}),
      artifactsDir: specArtifactsDir,
      sharedViteReady,
      ...(showWindow ? { showWindow: true } : {}),
    });

    if (sabotageMode) {
      await applySabotageFault(session.page, sabotageMode);
    }

    await specModule.run(session);
    const elapsedMs = Date.now() - startedAt;

    if (sabotageMode) {
      failed = true;
      console.error(`[SABOTAGE MISS] ${specId} passed unexpectedly under --sabotage=${sabotageMode}`);
      return { specId, ok: false, elapsedMs, artifactsDir: specArtifactsDir };
    }

    console.log(`[PASS] ${specId} (${elapsedMs}ms) — artifacts: ${specArtifactsDir}`);
    return { specId, ok: true, elapsedMs, artifactsDir: specArtifactsDir };
  } catch (err) {
    failed = !sabotageMode;
    if (session?.page) {
      failureShot = await captureArtifactScreenshot(
        session.page,
        specArtifactsDir,
        'FAILURE-state'
      ).catch(() => null);
    }
    const elapsedMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);

    if (sabotageMode) {
      if (!failureShot) {
        console.error(`[FAIL] ${specId} (${elapsedMs}ms): Sabotage caught failure without FAILURE-state screenshot.`);
        return { specId, ok: false, elapsedMs, message, artifactsDir: specArtifactsDir };
      }
      console.log(`[SABOTAGE CAUGHT] ${specId} (${elapsedMs}ms) under --sabotage=${sabotageMode}: ${message}`);
      console.log(`  Verified failure screenshot: ${failureShot}`);
      return { specId, ok: true, elapsedMs, artifactsDir: specArtifactsDir };
    }

    console.error(`[FAIL] ${specId} (${elapsedMs}ms): ${message}`);
    if (failureShot) {
      console.error(`  Failure screenshot: ${failureShot}`);
    }
    console.error(`  Logs & artifacts: ${specArtifactsDir}`);
    return { specId, ok: false, elapsedMs, message, artifactsDir: specArtifactsDir };
  } finally {
    if (session) {
      await session.close({ failed }).catch(() => {});
    }
  }
}

async function main() {
  const { specFilters, sabotageMode, showWindow, workers, noClean } = parseE2eArgs(process.argv.slice(2));
  const specPaths = await discoverSpecs(specFilters);
  if (specPaths.length === 0) {
    throw new Error(`No desktop E2E specs matched filters: ${JSON.stringify(specFilters)}`);
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const runArtifactsRoot = path.join(REPO_ROOT, 'test-results', 'e2e', timestamp);
  await fs.mkdir(runArtifactsRoot, { recursive: true });

  const workerCount = resolveE2eWorkerCount({
    specCount: specPaths.length,
    requestedWorkers: workers,
    showWindow,
    sabotageMode,
  });

  const modeLabel = showWindow
    ? 'visible window (--show-window)'
    : workerCount > 1
      ? `background non-intrusive mode, ${workerCount} parallel workers`
      : 'background non-intrusive mode';
  console.log(
    sabotageMode
      ? `Running sabotage check (--sabotage=${sabotageMode}, ${modeLabel}) across ${specPaths.length} desktop E2E spec(s)...`
      : `Running ${specPaths.length} isolated desktop E2E spec(s) (${modeLabel})...`,
  );

  // Pre-warm shared Vite server once when running multiple specs in parallel so workers
  // never race on port :1420 and reuse the same Vite process across the run.
  let sharedVite = { viteChild: null, viteOwned: false };
  let results = [];
  try {
    if (workerCount > 1) {
      sharedVite = await ensureSharedViteDevServer();
    }
    results = await runSpecsWithConcurrency(specPaths, workerCount, (specPath) =>
      runSingleSpec(specPath, runArtifactsRoot, sabotageMode, showWindow, workerCount > 1),
    );
  } finally {
    if (sharedVite.viteOwned && sharedVite.viteChild?.pid) {
      killProcessTree(sharedVite.viteChild.pid);
    }
  }

  if (!noClean) {
    try {
      const cleaned = cleanArtifacts({ repoRoot: REPO_ROOT, includeTemp: true, quiet: true });
      if (cleaned.reclaimedBytes > 0) {
        console.log(
          `[clean-artifacts] Pruned ${formatBytes(cleaned.reclaimedBytes)} (${cleaned.removedEntries} stale entries).`,
        );
      }
    } catch {
      // Non-fatal post-E2E artifact hygiene
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nDesktop E2E summary: ${passed}/${results.length} passed, ${failed} failed.`);

  process.exit(failed > 0 ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
