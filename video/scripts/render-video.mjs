import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(VIDEO_ROOT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');

const CANDIDATE_BROWSERS = [
  process.env.REMOTION_BROWSER_EXECUTABLE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

function detectBrowserExecutable() {
  for (const candidate of CANDIDATE_BROWSERS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: VIDEO_ROOT,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

async function main() {
  const isVertical = process.argv.includes('--vertical');
  const compId = isVertical ? 'KiteTrailerVertical' : 'KiteTrailer';
  const outName = isVertical ? 'kite-trailer-vertical-1080x1920.mp4' : 'kite-trailer-1080p.mp4';
  const outPath = path.join(VIDEO_ROOT, 'out', outName);

  await fsp.mkdir(path.dirname(outPath), { recursive: true });

  const target = path.join(VIDEO_ROOT, 'src', 'index.ts');
  const browserExe = detectBrowserExecutable();
  const requestedConcurrency = Number(process.env.REMOTION_CONCURRENCY);
  const concurrency =
    Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
      ? Math.min(4, Math.floor(requestedConcurrency))
      : 2;

  const args = [
    CLI_ENTRY,
    'render',
    target,
    compId,
    outPath,
    '--image-format=jpeg',
    '--jpeg-quality=96',
    '--gl=angle',
    '--hardware-acceleration=if-possible',
    '--codec=h264',
    '--crf=15',
    '--pixel-format=yuv420p',
    '--color-space=bt709',
    '--audio-codec=aac',
    '--audio-bitrate=256k',
    `--concurrency=${concurrency}`,
    '--offthreadvideo-cache-size-in-bytes=268435456',
    '--media-cache-size-in-bytes=134217728',
    '--offthreadvideo-video-threads=2',
  ];
  if (browserExe) {
    args.push(`--browser-executable=${browserExe}`);
  }

  console.log(`Rendering ${compId} -> ${outPath} (ANGLE GPU, q=96 JPEG frames, bt709, concurrency=${concurrency})`);
  await runNode(args);
}

main().catch((err) => {
  console.error('Render failed:', err);
  process.exit(1);
});
