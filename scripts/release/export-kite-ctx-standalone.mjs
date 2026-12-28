#!/usr/bin/env node
/**
 * Clean-room exporter for standalone open-source `kite-ctx` repository & Cargo workspace.
 * Copies strictly the zero-Tauri pure-Rust crates (`kite-exec`, `kite-graph`, `kite-ctx`, `kite-cli-core`,
 * `kite-ctx-cli`) plus multi-channel distribution assets (`packages/kite-ctx/*`) and
 * optionally verifies `cargo check --bins` inside the standalone workspace.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const STANDALONE_CRATES = [
  'kite-exec',
  'kite-graph',
  'kite-ctx',
  'kite-cli-core',
  'kite-ctx-cli',
];

function parseArgs(argv) {
  const opts = {
    out: path.join(REPO_ROOT, '.kite', 'diagnostics', 'kite-ctx-standalone'),
    checkBuild: false,
    runTests: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out' && argv[i + 1]) {
      opts.out = path.resolve(argv[++i]);
    } else if (a === '--check-build') {
      opts.checkBuild = true;
    } else if (a === '--test') {
      opts.runTests = true;
    }
  }
  return opts;
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyTree(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function buildStandaloneCargoToml() {
  return `[workspace]
resolver = "2"
members = [
    "crates/kite-exec",
    "crates/kite-graph",
    "crates/kite-ctx",
    "crates/kite-cli-core",
    "crates/kite-ctx-cli",
]
default-members = ["crates/kite-ctx-cli"]

[profile.release]
opt-level = 2
lto = "thin"
codegen-units = 1
strip = "symbols"
`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.rmSync(opts.out, { recursive: true, force: true });
  fs.mkdirSync(opts.out, { recursive: true });

  // 1. Copy standalone Cargo crates (zero Tauri dependencies)
  for (const crate of STANDALONE_CRATES) {
    const src = path.join(REPO_ROOT, 'src-tauri', 'crates', crate);
    const dst = path.join(opts.out, 'crates', crate);
    copyTree(src, dst);
  }

  // 2. Write standalone workspace Cargo.toml + pruned standalone Cargo.lock
  fs.writeFileSync(path.join(opts.out, 'Cargo.toml'), buildStandaloneCargoToml(), 'utf8');
  const lockSrc = path.join(REPO_ROOT, 'src-tauri', 'Cargo.lock');
  const lockDst = path.join(opts.out, 'Cargo.lock');
  if (fs.existsSync(lockSrc)) {
    fs.copyFileSync(lockSrc, lockDst);
    const prune = spawnSync('cargo', ['metadata', '--format-version', '1'], {
      cwd: opts.out,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    if (prune.status !== 0) {
      const stderr = prune.stderr ? prune.stderr.toString('utf8').trim() : '';
      throw new Error(`Failed to prune standalone Cargo.lock via cargo metadata (exit ${prune.status}): ${stderr}`);
    }
    const prunedLock = fs.readFileSync(lockDst, 'utf8');
    if (/\bname = "tauri(?:-|"|\b)/i.test(prunedLock)) {
      throw new Error('Standalone export invariant violated: Tauri package remained in pruned Cargo.lock');
    }
  }

  // 3. Copy distribution assets (README, LICENSE, install.sh/ps1, npm, Formula, claude-plugin, workflows)
  const pkgSrc = path.join(REPO_ROOT, 'packages', 'kite-ctx');
  if (fs.existsSync(pkgSrc)) {
    copyTree(pkgSrc, opts.out);
  }

  // 3b. Emit root .claude-plugin/marketplace.json pointing to ./claude-plugin so
  // `/plugin marketplace add matiasts4/kite-ctx` resolves cleanly from repo root.
  const nestedMarketplacePath = path.join(opts.out, 'claude-plugin', '.claude-plugin', 'marketplace.json');
  if (fs.existsSync(nestedMarketplacePath)) {
    const marketplace = JSON.parse(fs.readFileSync(nestedMarketplacePath, 'utf8'));
    if (Array.isArray(marketplace.plugins)) {
      marketplace.plugins = marketplace.plugins.map((entry) => ({
        ...entry,
        source: './claude-plugin',
      }));
    }
    const rootClaudeDir = path.join(opts.out, '.claude-plugin');
    fs.mkdirSync(rootClaudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(rootClaudeDir, 'marketplace.json'),
      JSON.stringify(marketplace, null, 2) + '\n',
      'utf8',
    );
  }

  // 4. Assert zero Tauri references in exported Cargo manifests
  for (const crate of STANDALONE_CRATES) {
    const toml = fs.readFileSync(path.join(opts.out, 'crates', crate, 'Cargo.toml'), 'utf8');
    if (/\btauri\b/i.test(toml)) {
      throw new Error(`Standalone export invariant violated: Tauri dependency found in ${crate}/Cargo.toml`);
    }
  }

  console.log(`Exported standalone kite-ctx workspace -> ${opts.out}`);

  if (opts.checkBuild) {
    console.log('Verifying standalone zero-Tauri build (cargo check --bins)...');
    const res = spawnSync('cargo', ['check', '--bins'], {
      cwd: opts.out,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (res.status !== 0) {
      process.exit(res.status || 1);
    }
    console.log('PASS: standalone kite-ctx compiles cleanly with zero Tauri dependencies.');
  }

  if (opts.runTests) {
    console.log('Verifying standalone zero-Tauri unit tests (cargo test --workspace -- --test-threads=1)...');
    const res = spawnSync('cargo', ['test', '--workspace', '--', '--test-threads=1'], {
      cwd: opts.out,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (res.status !== 0) {
      process.exit(res.status || 1);
    }
    console.log('PASS: standalone kite-ctx workspace tests passed.');
  }
}

main();
