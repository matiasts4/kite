#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ext = process.platform === 'win32' ? '.exe' : '';
const bundledBin = path.join(__dirname, 'native', `kite-ctx${ext}`);

const targetBin = fs.existsSync(bundledBin) ? bundledBin : `kite-ctx${ext}`;
const res = spawnSync(targetBin, process.argv.slice(2), {
  stdio: 'inherit',
  windowsHide: true,
});

if (res.error) {
  console.error(
    `kite-ctx native binary not found (${res.error.message}). Reinstall @kite-code/ctx or run install.sh / install.ps1.`,
  );
  process.exit(1);
}

process.exit(typeof res.status === 'number' ? res.status : 1);
