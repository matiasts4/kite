import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const upstreamDriver = path.resolve(__dirname, '..', '..', 'scripts', 'e2e', 'fake-driver', 'driver.mjs');

// Fail ACP handshake probes cleanly so Kite falls back deterministically to `-p` stream-json.
if (process.argv.includes('acp') && process.argv.includes('--stdio')) {
  process.exit(1);
}

// Prefix `-p` payloads beginning with hyphens (such as `--- Agent Instructions ...`)
// so upstream CLI flag parsing treats the full prompt as positional content.
const pIdx = process.argv.indexOf('-p');
if (pIdx >= 2 && process.argv[pIdx + 1] && process.argv[pIdx + 1].startsWith('-')) {
  process.argv[pIdx + 1] = `prompt:${process.argv[pIdx + 1]}`;
}

await import(pathToFileURL(upstreamDriver).href);
