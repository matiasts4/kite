import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanArtifacts } from './clean-artifacts.mjs';

function createTempFixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kite-clean-artifacts-test-'));
}

function touchFile(filePath, sizeBytes, mtimeMs) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(sizeBytes, 0x61));
  const atime = new Date(mtimeMs);
  fs.utimesSync(filePath, atime, atime);
}

function touchDir(dirPath, mtimeMs) {
  fs.mkdirSync(dirPath, { recursive: true });
  const atime = new Date(mtimeMs);
  fs.utimesSync(dirPath, atime, atime);
}

test('prunes stale incremental hashes while preserving newest 2 per crate, active grace window, and soft cap', () => {
  const root = createTempFixture();
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const incDir = path.join(root, 'src-tauri', 'target', 'debug', 'incremental');

    // 4 kite_code incremental hashes (newest 2 stay; 2 old removed)
    touchFile(path.join(incDir, 'kite_code-aaaaaaaaaaaa0001', 's-1', 'dep-graph.bin'), 1024, now - 1 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0001', 's-1'), now - 1 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0001'), now - 1 * hour);

    touchFile(path.join(incDir, 'kite_code-aaaaaaaaaaaa0002', 's-1', 'dep-graph.bin'), 1024, now - 2 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0002', 's-1'), now - 2 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0002'), now - 2 * hour);

    touchFile(path.join(incDir, 'kite_code-aaaaaaaaaaaa0003', 's-1', 'dep-graph.bin'), 2048, now - 5 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0003', 's-1'), now - 5 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0003'), now - 5 * hour);

    touchFile(path.join(incDir, 'kite_code-aaaaaaaaaaaa0004', 's-1', 'dep-graph.bin'), 2048, now - 24 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0004', 's-1'), now - 24 * hour);
    touchDir(path.join(incDir, 'kite_code-aaaaaaaaaaaa0004'), now - 24 * hour);

    // A 3rd kite hash modified 2 minutes ago (within grace period) must NOT be deleted
    for (const [idx, min] of [[1, 1], [2, 2], [3, 3]]) {
      const h = `kite-bbbbbbbbbbbb000${idx}`;
      touchFile(path.join(incDir, h, 's-1', 'q.bin'), 512, now - min * 60 * 1000);
      touchDir(path.join(incDir, h, 's-1'), now - min * 60 * 1000);
      touchDir(path.join(incDir, h), now - min * 60 * 1000);
    }

    // Dry-run must not delete anything
    const dry = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: true, nowMs: now });
    assert.equal(dry.removedEntries, 2);
    assert.equal(dry.reclaimedBytes, 4096);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0003')), true);

    // Real run deletes only the 2 stale kite_code dirs
    const res = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: false, nowMs: now });
    assert.equal(res.removedEntries, 2);
    assert.equal(res.reclaimedBytes, 4096);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0001')), true);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0002')), true);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0003')), false);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0004')), false);
    assert.equal(fs.existsSync(path.join(incDir, 'kite-bbbbbbbbbbbb0003')), true);

    // Soft budget cap accounts for active-grace dirs and trims eligible non-newest kept dir
    const capped = cleanArtifacts({
      repoRoot: root,
      includeTemp: false,
      dryRun: false,
      nowMs: now,
      policy: { maxIncrementalBytes: 2800 }, // protected (1024 + 3*512 = 2560) + trimmable (1024) = 3584 > 2800
    });
    assert.equal(capped.removedEntries, 1);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0001')), true);
    assert.equal(fs.existsSync(path.join(incDir, 'kite_code-aaaaaaaaaaaa0002')), false);
    assert.equal(fs.existsSync(path.join(incDir, 'kite-bbbbbbbbbbbb0003')), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('groups lib<crate>.rlib with <crate>.d atomically and protects live binaries and recent/few external crates', () => {
  const root = createTempFixture();
  try {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const hour = 60 * 60 * 1000;
    const debugDir = path.join(root, 'src-tauri', 'target', 'debug');
    const depsDir = path.join(debugDir, 'deps');

    // Top-level live binary must NEVER be touched
    touchFile(path.join(debugDir, 'kite-code.exe'), 4096, now - 30 * day);

    // Workspace crate kite_ctx with BOTH lib (.rlib + .d) and bin (.exe + .d) -> 2 hashes stay, 3rd pruned
    touchFile(path.join(depsDir, 'libkite_ctx-0000000000000001.rlib'), 1000, now - 1 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000001.d'), 100, now - 1 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000002.exe'), 1000, now - 2 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000002.d'), 100, now - 2 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000003.exe'), 1000, now - 10 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000003.pdb'), 500, now - 10 * hour);
    touchFile(path.join(depsDir, 'kite_ctx-0000000000000003.d'), 100, now - 10 * hour);

    // External crate (libwindows + windows.d sharing hash): 5 hashes
    const winAgesDays = [0.2, 0.5, 1, 2, 10];
    winAgesDays.forEach((ageDays, i) => {
      const hash = `111111111111111${i + 1}`;
      touchFile(path.join(depsDir, `libwindows-${hash}.rlib`), 2000, now - ageDays * day);
      touchFile(path.join(depsDir, `libwindows-${hash}.rmeta`), 1000, now - ageDays * day);
      touchFile(path.join(depsDir, `windows-${hash}.d`), 100, now - ageDays * day);
    });

    // Crate whose own name starts with `lib` (`libsqlite3_sys`): liblibsqlite3_sys-*.rlib and libsqlite3_sys-*.d pair cleanly
    [1, 2, 3, 10].forEach((ageDays, i) => {
      const hash = `555555555555555${i + 1}`;
      touchFile(path.join(depsDir, `liblibsqlite3_sys-${hash}.rlib`), 800, now - ageDays * day);
      touchFile(path.join(depsDir, `libsqlite3_sys-${hash}.d`), 100, now - ageDays * day);
    });

    // External build_script_build with 3 hashes > 10d old must NOT be treated as workspace (all 3 kept)
    for (let i = 1; i <= 3; i += 1) {
      touchFile(path.join(depsDir, `build_script_build-333333333333333${i}.exe`), 500, now - (10 + i) * day);
    }

    // Release external crate: 4th hash at 5 days old (< 7d release threshold) stays, 5th at 10 days old pruned
    const relDepsDir = path.join(root, 'src-tauri', 'target', 'release', 'deps');
    [1, 2, 3, 5, 10].forEach((ageDays, i) => {
      const hash = `444444444444444${i + 1}`;
      touchFile(path.join(relDepsDir, `libtauri-${hash}.rlib`), 1500, now - ageDays * day);
      touchFile(path.join(relDepsDir, `tauri-${hash}.d`), 100, now - ageDays * day);
    });

    const res = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: false, nowMs: now });

    assert.equal(fs.existsSync(path.join(debugDir, 'kite-code.exe')), true);
    // kite_ctx lib hash 1 (.rlib AND .d) + bin hash 2 kept; hash 3 pruned
    assert.equal(fs.existsSync(path.join(depsDir, 'libkite_ctx-0000000000000001.rlib')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'kite_ctx-0000000000000001.d')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'kite_ctx-0000000000000002.exe')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'kite_ctx-0000000000000003.exe')), false);
    // libwindows hashes 1..4 kept (including windows-*.d), hash 5 pruned together
    assert.equal(fs.existsSync(path.join(depsDir, 'windows-1111111111111114.d')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'libwindows-1111111111111115.rlib')), false);
    assert.equal(fs.existsSync(path.join(depsDir, 'windows-1111111111111115.d')), false);
    // libsqlite3_sys hashes 1..3 kept (both .rlib and .d), 10d hash 4 pruned together
    assert.equal(fs.existsSync(path.join(depsDir, 'libsqlite3_sys-5555555555555553.d')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'liblibsqlite3_sys-5555555555555554.rlib')), false);
    assert.equal(fs.existsSync(path.join(depsDir, 'libsqlite3_sys-5555555555555554.d')), false);
    // build_script_build treated as external (3 kept)
    assert.equal(fs.existsSync(path.join(depsDir, 'build_script_build-3333333333333333.exe')), true);
    // release 7-day threshold: 5d hash stays, 10d hash pruned
    assert.equal(fs.existsSync(path.join(relDepsDir, 'libtauri-4444444444444444.rlib')), true);
    assert.equal(fs.existsSync(path.join(relDepsDir, 'libtauri-4444444444444445.rlib')), false);
    assert.equal(fs.existsSync(path.join(relDepsDir, 'tauri-4444444444444445.d')), false);
    assert.equal(res.reclaimedBytes, 1600 + 3100 + 900 + 1600);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('uses inner file mtime (NTFS/POSIX safe) for build, .fingerprint, kite-e2e-build, and Kite temp folders', () => {
  const root = createTempFixture();
  const tempRoot = createTempFixture();
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const day = 24 * 60 * 60 * 1000;

    // 5 kite-code build dirs: dir #5 has 10-day-old outer dir mtime BUT a 5-min-old inner out/asset.bin -> MUST STAY!
    const buildDir = path.join(root, 'src-tauri', 'target', 'release', 'build');
    for (let i = 1; i <= 5; i += 1) {
      const d = path.join(buildDir, `kite-code-aaaaaaaaaaaaaaa${i}`);
      const innerAge = i === 5 ? 5 * 60 * 1000 : i * hour;
      const outerAge = i === 5 ? 10 * day : i * hour;
      touchFile(path.join(d, 'out', 'asset.bin'), 500, now - innerAge);
      touchDir(path.join(d, 'out'), now - outerAge);
      touchDir(d, now - outerAge);
    }

    // 10 workspace .fingerprint dirs > 3 days old -> keep 8 newest, delete 2 oldest
    const fpDir = path.join(root, 'src-tauri', 'target', 'debug', '.fingerprint');
    for (let i = 1; i <= 10; i += 1) {
      const h = i.toString(16).padStart(16, 'a');
      const d = path.join(fpDir, `kite-code-${h}`);
      const age = (3 + i) * day;
      touchFile(path.join(d, 'invoked.timestamp'), 64, now - age);
      touchDir(d, now - age);
    }

    // test-results/quality-gate: 4 runs -> keep 3 newest, delete 1 oldest
    const qgDir = path.join(root, 'test-results', 'quality-gate');
    for (let i = 1; i <= 4; i += 1) {
      const d = path.join(qgDir, `run-${i}`);
      touchFile(path.join(d, 'report.json'), 250, now - i * hour);
      touchDir(d, now - i * hour);
    }

    // kite-e2e-build with 10-day-old outer dir mtime BUT fresh debug/kite-code.exe (5 min old) -> MUST NOT be deleted whole
    const e2eBuild = path.join(tempRoot, 'kite-e2e-build');
    touchFile(path.join(e2eBuild, 'debug', 'kite-code.exe'), 1200, now - 5 * 60 * 1000);
    touchDir(path.join(e2eBuild, 'debug'), now - 10 * day);
    touchDir(e2eBuild, now - 10 * day);

    // Active e2e sandbox whose outer dir is 10h old BUT inner appdata/state.db is 5m old -> MUST STAY
    const activeSandbox = path.join(tempRoot, 'kite-e2e-12345-active');
    touchFile(path.join(activeSandbox, 'appdata', 'state.db'), 400, now - 5 * 60 * 1000);
    touchDir(path.join(activeSandbox, 'appdata'), now - 10 * hour);
    touchDir(activeSandbox, now - 10 * hour);

    // Stale UUID Rust test leftovers & updater -> deleted
    const staleRollback = path.join(tempRoot, 'kite-rollback-test-01964875-3ffd-427f-9c90-1f2bb68a448f');
    touchFile(path.join(staleRollback, 'state.json'), 300, now - 5 * hour);
    touchDir(staleRollback, now - 5 * hour);

    const oldUpdater = path.join(tempRoot, 'Kite Code-0.1.50-updater-abc123');
    touchFile(path.join(oldUpdater, 'setup.exe'), 700, now - 5 * hour);
    touchDir(oldUpdater, now - 5 * hour);

    // Named single-digit temp folder (not a PID/UUID test dir) must NOT be deleted
    const namedTemp = path.join(tempRoot, 'kite-cache-1');
    touchFile(path.join(namedTemp, 'index.bin'), 200, now - 10 * day);
    touchDir(namedTemp, now - 10 * day);

    // Unrelated user temp folder -> MUST NEVER BE TOUCHED
    const unrelated = path.join(tempRoot, 'other-app-important-cache');
    touchFile(path.join(unrelated, 'keep.bin'), 900, now - 30 * day);
    touchDir(unrelated, now - 30 * day);

    const res = cleanArtifacts({
      repoRoot: root,
      tempDir: tempRoot,
      includeTemp: true,
      dryRun: false,
      nowMs: now,
    });

    // Build dir #5 was spared because of fresh inner file; dir #4 was the 5th-newest and got pruned
    assert.equal(fs.existsSync(path.join(buildDir, 'kite-code-aaaaaaaaaaaaaaa5')), true);
    assert.equal(fs.existsSync(path.join(buildDir, 'kite-code-aaaaaaaaaaaaaaa4')), false);
    assert.equal(fs.readdirSync(fpDir).length, 8);
    assert.equal(fs.readdirSync(qgDir).length, 3);
    assert.equal(fs.existsSync(path.join(e2eBuild, 'debug', 'kite-code.exe')), true);
    assert.equal(fs.existsSync(activeSandbox), true);
    assert.equal(fs.existsSync(staleRollback), false);
    assert.equal(fs.existsSync(oldUpdater), false);
    assert.equal(fs.existsSync(namedTemp), true);
    assert.equal(fs.existsSync(unrelated), true);
    assert.equal(res.reclaimedBytes, 500 + 128 + 250 + 300 + 700);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('refuses to traverse symlinked/junction artifact directories escaping repo root and detects duplicate cargo config', () => {
  const root = createTempFixture();
  const outside = createTempFixture();
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;

    // Duplicate .cargo/config.toml warning
    touchFile(path.join(root, '.cargo', 'config.toml'), 16, now);
    touchFile(path.join(root, 'src-tauri', '.cargo', 'config.toml'), 16, now);

    // Place 4 old folders in outside dir, then symlink test-results/e2e -> outside
    for (let i = 1; i <= 4; i += 1) {
      const d = path.join(outside, `precious-${i}`);
      touchFile(path.join(d, 'data.bin'), 500, now - (10 + i) * hour);
      touchDir(d, now - (10 + i) * hour);
    }
    const testResultsDir = path.join(root, 'test-results');
    fs.mkdirSync(testResultsDir, { recursive: true });
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(outside, path.join(testResultsDir, 'e2e'), symlinkType);

    const res = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: false, nowMs: now });
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0], /Duplicate \.cargo\/config\.toml/);
    // All 4 directories in outside target MUST remain untouched!
    assert.equal(fs.readdirSync(outside).length, 4);
    assert.equal(res.removedEntries, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('prunes extracted workspace crates and repo-local e2e-build / verify-check auxiliary targets', () => {
  const root = createTempFixture();
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const day = 24 * 60 * 60 * 1000;

    // Newly extracted workspace crate kite_acp with 3 hashes in debug/deps -> keep 2 newest, prune 3rd
    const depsDir = path.join(root, 'src-tauri', 'target', 'debug', 'deps');
    for (let i = 1; i <= 3; i += 1) {
      const h = `666666666666666${i}`;
      touchFile(path.join(depsDir, `libkite_acp-${h}.rlib`), 1000, now - i * hour);
      touchFile(path.join(depsDir, `kite_acp-${h}.d`), 100, now - i * hour);
    }

    // Repo-local src-tauri/target/e2e-build > 3 days old -> pruned whole
    const repoE2e = path.join(root, 'src-tauri', 'target', 'e2e-build');
    touchFile(path.join(repoE2e, 'debug', 'kite-code.exe'), 4000, now - 5 * day);
    touchDir(path.join(repoE2e, 'debug'), now - 5 * day);
    touchDir(repoE2e, now - 5 * day);

    // Ephemeral .kite/cache/verify-check > 12h old -> pruned whole
    const verifyCheck = path.join(root, '.kite', 'cache', 'verify-check');
    touchFile(path.join(verifyCheck, 'debug', 'deps', 'kite_code-7777777777777771.d'), 2000, now - 16 * hour);
    touchDir(path.join(verifyCheck, 'debug', 'deps'), now - 16 * hour);
    touchDir(path.join(verifyCheck, 'debug'), now - 16 * hour);
    touchDir(verifyCheck, now - 16 * hour);

    const res = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: false, nowMs: now });
    assert.equal(fs.existsSync(path.join(depsDir, 'libkite_acp-6666666666666661.rlib')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'libkite_acp-6666666666666662.rlib')), true);
    assert.equal(fs.existsSync(path.join(depsDir, 'libkite_acp-6666666666666663.rlib')), false);
    assert.equal(fs.existsSync(repoE2e), false);
    assert.equal(fs.existsSync(verifyCheck), false);
    assert.equal(res.reclaimedBytes, 1100 + 4000 + 2000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prunes stale video-rec dirs and underscore runtime/sqlite temp leftovers while keeping fresh and persistent folders', () => {
  const root = createTempFixture();
  const tempRoot = createTempFixture();
  try {
    const now = Date.now();
    const hour = 60 * 60 * 1000;

    // Stale targets (>24h video rec, >2h runtime/campaign/uuid leftovers)
    const staleRec = path.join(tempRoot, 'kite-v7-rec-06-agentic-browser-UvgHXf');
    touchFile(path.join(staleRec, 'clip.webm'), 1200, now - 30 * hour);
    touchDir(staleRec, now - 30 * hour);

    const staleStage = path.join(tempRoot, 'kite-v7-stage-2Vu0b6');
    touchFile(path.join(staleStage, 'frame.png'), 800, now - 26 * hour);
    touchDir(staleStage, now - 26 * hour);

    const staleKvCtx = path.join(tempRoot, 'kite_runtime_kv_ctx_1234_1796000000000');
    touchFile(path.join(staleKvCtx, 'state.json'), 400, now - 4 * hour);
    touchDir(staleKvCtx, now - 4 * hour);

    const staleSqlite = path.join(tempRoot, 'kite_camp_test_dry_run_1234567890abcdef1234567890abcdef.sqlite');
    touchFile(staleSqlite, 300, now - 4 * hour);

    const staleEndpoint = path.join(tempRoot, 'kite-cli-wire-endpoint-1234567890abcdef1234567890abcdef.json');
    touchFile(staleEndpoint, 150, now - 4 * hour);

    // Fresh (<24h video rec, <2h runtime) & persistent named folders MUST survive
    const freshRec = path.join(tempRoot, 'kite-rec-02-swarm-live-JaY4Fg');
    touchFile(path.join(freshRec, 'active.webm'), 900, now - 6 * hour);
    touchDir(freshRec, now - 6 * hour);

    const freshKv = path.join(tempRoot, 'kite_runtime_kv_ctx_9999_1796900000000');
    touchFile(path.join(freshKv, 'state.json'), 200, now - 1 * hour);
    touchDir(freshKv, now - 1 * hour);

    const namedDev = path.join(tempRoot, 'kite-dev');
    const namedClipboard = path.join(tempRoot, 'kite-clipboard');
    const namedAndroid = path.join(tempRoot, 'kite-android-qa');
    touchFile(path.join(namedDev, 'keep.txt'), 100, now - 100 * hour);
    touchDir(namedDev, now - 100 * hour);
    touchFile(path.join(namedClipboard, 'clip.png'), 100, now - 100 * hour);
    touchDir(namedClipboard, now - 100 * hour);
    touchFile(path.join(namedAndroid, 'state.json'), 100, now - 100 * hour);
    touchDir(namedAndroid, now - 100 * hour);

    const res = cleanArtifacts({
      repoRoot: root,
      tempDir: tempRoot,
      includeTemp: true,
      dryRun: false,
      nowMs: now,
    });

    assert.equal(fs.existsSync(staleRec), false);
    assert.equal(fs.existsSync(staleStage), false);
    assert.equal(fs.existsSync(staleKvCtx), false);
    assert.equal(fs.existsSync(staleSqlite), false);
    assert.equal(fs.existsSync(staleEndpoint), false);

    assert.equal(fs.existsSync(freshRec), true);
    assert.equal(fs.existsSync(freshKv), true);
    assert.equal(fs.existsSync(namedDev), true);
    assert.equal(fs.existsSync(namedClipboard), true);
    assert.equal(fs.existsSync(namedAndroid), true);
    assert.equal(res.reclaimedBytes, 1200 + 800 + 400 + 300 + 150);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('prunes idle leaked src-tauri/target inside .kite/worktrees while warning on active leaks', () => {
  const root = createTempFixture();
  try {
    const now = Date.now();
    const min = 60 * 1000;

    // Idle leaked worktree target (30 min old > 15 min activeGraceMs) -> pruned whole
    const idleTarget = path.join(root, '.kite', 'worktrees', 'subagent-idle', 'src-tauri', 'target');
    touchFile(path.join(idleTarget, 'debug', 'deps', 'kite_code-1111111111111111.rlib'), 5000, now - 30 * min);
    touchDir(path.join(idleTarget, 'debug', 'deps'), now - 30 * min);
    touchDir(path.join(idleTarget, 'debug'), now - 30 * min);
    touchDir(idleTarget, now - 30 * min);

    // Active leaked worktree target (2 min old < 15 min activeGraceMs) -> preserved with warning
    const activeTarget = path.join(root, '.kite', 'worktrees', 'subagent-busy', 'src-tauri', 'target');
    touchFile(path.join(activeTarget, 'debug', 'deps', 'kite_code-2222222222222222.rlib'), 3000, now - 2 * min);
    touchDir(path.join(activeTarget, 'debug', 'deps'), now - 2 * min);
    touchDir(path.join(activeTarget, 'debug'), now - 2 * min);
    touchDir(activeTarget, now - 2 * min);

    const res = cleanArtifacts({ repoRoot: root, includeTemp: false, dryRun: false, nowMs: now });
    assert.equal(fs.existsSync(idleTarget), false);
    assert.equal(fs.existsSync(activeTarget), true);
    assert.equal(res.reclaimedBytes, 5000);
    assert.ok(res.byCategory['worktrees/leaked-target']);
    assert.ok(res.warnings.some((w) => w.includes('subagent-busy')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
