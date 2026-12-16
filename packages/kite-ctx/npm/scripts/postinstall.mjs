#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.env.KITE_CTX_SKIP_DOWNLOAD === '1') {
  process.exit(0);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const repo = process.env.KITE_CTX_REPO || 'kite-code/kite-ctx';
const version = process.env.KITE_CTX_VERSION || `v${pkg.version}`;

const TARGET_MAP = {
  'win32:x64': { target: 'x86_64-pc-windows-msvc', archive: 'zip', bin: 'kite-ctx.exe' },
  'win32:arm64': { target: 'aarch64-pc-windows-msvc', archive: 'zip', bin: 'kite-ctx.exe' },
  'darwin:arm64': { target: 'aarch64-apple-darwin', archive: 'tar.gz', bin: 'kite-ctx' },
  'darwin:x64': { target: 'x86_64-apple-darwin', archive: 'tar.gz', bin: 'kite-ctx' },
  'linux:x64': { target: 'x86_64-unknown-linux-gnu', archive: 'tar.gz', bin: 'kite-ctx' },
  'linux:arm64': { target: 'aarch64-unknown-linux-gnu', archive: 'tar.gz', bin: 'kite-ctx' },
};

const spec = TARGET_MAP[`${process.platform}:${process.arch}`];
if (!spec) {
  console.warn(`@kite-code/ctx: no prebuilt binary for ${process.platform}/${process.arch}; build from source via cargo install.`);
  process.exit(0);
}

const nativeDir = path.join(__dirname, '..', 'bin', 'native');
const binPath = path.join(nativeDir, spec.bin);
if (fs.existsSync(binPath)) {
  process.exit(0);
}

const archiveName = `kite-ctx-${spec.target}.${spec.archive}`;
const baseUrl = `https://github.com/${repo}/releases/download/${version}`;

async function main() {
  fs.mkdirSync(nativeDir, { recursive: true });
  const archiveRes = await fetch(`${baseUrl}/${archiveName}`);
  if (!archiveRes.ok) {
    throw new Error(`HTTP ${archiveRes.status} downloading ${archiveName}`);
  }
  const shaRes = await fetch(`${baseUrl}/${archiveName}.sha256`);
  if (!shaRes.ok) {
    throw new Error(`HTTP ${shaRes.status} downloading ${archiveName}.sha256`);
  }

  const archiveBuf = Buffer.from(await archiveRes.arrayBuffer());
  const expectedSha = (await shaRes.text()).trim().split(/\s+/)[0].toLowerCase();
  const actualSha = crypto.createHash('sha256').update(archiveBuf).digest('hex').toLowerCase();
  if (expectedSha !== actualSha) {
    throw new Error(`SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
  }

  const tmpArchive = path.join(nativeDir, archiveName);
  fs.writeFileSync(tmpArchive, archiveBuf);
  try {
    if (spec.archive === 'zip') {
      const ps = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', `Expand-Archive -Path '${tmpArchive}' -DestinationPath '${nativeDir}' -Force`],
        { stdio: 'inherit', windowsHide: true },
      );
      if (ps.status !== 0) throw new Error('Expand-Archive failed');
    } else {
      const tar = spawnSync('tar', ['-xzf', tmpArchive, '-C', nativeDir], {
        stdio: 'inherit',
        windowsHide: true,
      });
      if (tar.status !== 0) throw new Error('tar extraction failed');
      fs.chmodSync(binPath, 0o755);
    }
  } finally {
    fs.rmSync(tmpArchive, { force: true });
  }
}

main().catch((err) => {
  console.warn(`@kite-code/ctx postinstall skipped (${err.message}). Install manually with install.sh / install.ps1 or cargo.`);
  process.exit(0);
});
