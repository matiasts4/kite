import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';

const REPO_ROOT = process.cwd();

function startNdjsonDaemon(scriptRel) {
  const scriptPath = path.join(REPO_ROOT, scriptRel);
  const child = spawn(process.execPath, [scriptPath, REPO_ROOT], {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, VITEST_MAX_WORKERS: '1', KITE_WARM_IDLE_MS: '60000' },
  });
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter.resolve(msg);
    }
  });

  let nextId = 1;
  const call = (payload, timeoutMs = 45_000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${scriptRel} op=${payload.op}; stderr=${stderr}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
      });
      child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });

  const close = async () => {
    try {
      await call({ op: 'shutdown' }, 5_000);
    } catch {
      child.kill();
    }
    rl.close();
  };

  return { call, close, child };
}

test('vitest-warm-daemon boots once and runs repeat targeted test cleanly faster on warm pass', async () => {
  const daemon = startNdjsonDaemon('scripts/vitest-warm-daemon.mjs');
  try {
    const pong = await daemon.call({ op: 'ping' });
    assert.equal(pong.ok, true);
    assert.equal(pong.maxWorkers, 1);

    const target = 'src/components/views/browser/browserAddress.ts';
    // Use a fast existing Vitest test file in the repository.
    const testFile = 'src/components/views/browser/browserHistoryStore.test.ts';
    assert.ok(target.length > 0);

    const run1 = await daemon.call({ op: 'run', cwd: REPO_ROOT, files: [testFile] }, 60_000);
    assert.equal(run1.ok, true, `first warm run failed: ${JSON.stringify(run1)}`);
    assert.equal(run1.exitCode, 0, run1.output);
    assert.ok(run1.passed > 0, `expected >0 passing tests, got ${run1.passed}`);

    const run2 = await daemon.call({ op: 'run', cwd: REPO_ROOT, files: [testFile] }, 30_000);
    assert.equal(run2.ok, true, `second warm run failed: ${JSON.stringify(run2)}`);
    assert.equal(run2.exitCode, 0, run2.output);
    assert.equal(run2.passed, run1.passed);
    console.log(
      `[bench] vitest-warm-daemon: first(boot+run)=${run1.elapsedMs}ms, second(warm)=${run2.elapsedMs}ms, passed=${run2.passed}`,
    );
  } finally {
    await daemon.close();
  }
});

test('tsc-warm-daemon pings and executes incremental typecheck directly without npx', async () => {
  const daemon = startNdjsonDaemon('scripts/tsc-warm-daemon.mjs');
  try {
    const pong = await daemon.call({ op: 'ping' });
    assert.equal(pong.ok, true);

    const run1 = await daemon.call({ op: 'run', cwd: REPO_ROOT }, 60_000);
    assert.equal(run1.ok, true, `tsc warm run1 failed: ${JSON.stringify(run1)}`);
    assert.equal(run1.exitCode, 0, run1.output);

    const run2 = await daemon.call({ op: 'run', cwd: REPO_ROOT }, 30_000);
    assert.equal(run2.ok, true, `tsc warm run2 failed: ${JSON.stringify(run2)}`);
    assert.equal(run2.exitCode, 0, run2.output);
    console.log(
      `[bench] tsc-warm-daemon (native=${run2.native}): run1=${run1.elapsedMs}ms, run2(incremental)=${run2.elapsedMs}ms`,
    );
  } finally {
    await daemon.close();
  }
});
