import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(VIDEO_ROOT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
const DEFAULT_SPOTS_DIR = path.join(VIDEO_ROOT, 'out', 'spots');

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
      else reject(new Error(`Remotion exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function parseArgs(argv) {
  const positionals = [];
  const opts = {
    out: null,
    stills: [],
    stillOnly: false,
    stillOut: null,
    frame: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && i + 1 < argv.length) {
      opts.out = argv[++i];
    } else if (arg === '--stills' && i + 1 < argv.length) {
      opts.stills = argv[++i]
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 0);
    } else if (arg === '--still-only') {
      opts.stillOnly = true;
    } else if (arg === '--still-out' && i + 1 < argv.length) {
      opts.stillOut = argv[++i];
    } else if (arg === '--frame' && i + 1 < argv.length) {
      const f = Number(argv[++i]);
      if (Number.isFinite(f) && f >= 0) opts.frame = Math.floor(f);
    } else if (!arg.startsWith('--')) {
      positionals.push(arg);
    }
  }

  return { compositionId: positionals[0] ?? null, opts };
}

async function renderStillFrame(target, compositionId, frame, outPath, browserExe) {
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  const args = [
    CLI_ENTRY,
    'still',
    target,
    compositionId,
    outPath,
    `--frame=${frame}`,
    '--image-format=png',
    '--gl=angle',
    '--hardware-acceleration=if-possible',
    '--concurrency=2',
    '--offthreadvideo-cache-size-in-bytes=268435456',
    '--media-cache-size-in-bytes=134217728',
    '--offthreadvideo-video-threads=2',
  ];
  if (browserExe) {
    args.push(`--browser-executable=${browserExe}`);
  }
  console.log(`Rendering still ${compositionId} @ frame ${frame} -> ${outPath}`);
  await runNode(args);
}

async function renderSpotVideo(target, compositionId, outPath, browserExe) {
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  const args = [
    CLI_ENTRY,
    'render',
    target,
    compositionId,
    outPath,
    '--gl=angle',
    '--hardware-acceleration=if-possible',
    '--image-format=jpeg',
    '--jpeg-quality=96',
    '--codec=h264',
    '--crf=15',
    '--pixel-format=yuv420p',
    '--color-space=bt709',
    '--audio-codec=aac',
    '--audio-bitrate=256k',
    '--concurrency=4',
    '--offthreadvideo-cache-size-in-bytes=268435456',
    '--media-cache-size-in-bytes=134217728',
    '--offthreadvideo-video-threads=2',
  ];
  if (browserExe) {
    args.push(`--browser-executable=${browserExe}`);
  }
  console.log(`Rendering MP4 ${compositionId} -> ${outPath}`);
  await runNode(args);
}

async function main() {
  const { compositionId, opts } = parseArgs(process.argv.slice(2));
  if (!compositionId) {
    console.error(
      'Usage: node video/scripts/render-spot.mjs <CompositionId> --out <mp4Path> [--stills 30,180,300] [--still-only] [--still-out <pngPath>] [--frame 45]',
    );
    process.exit(1);
  }

  const target = path.join(VIDEO_ROOT, 'src', 'index.ts');
  const browserExe = detectBrowserExecutable();

  if (opts.stillOnly) {
    const framesToRender =
      opts.stills.length > 0 ? opts.stills : [opts.frame !== null ? opts.frame : 45];
    for (const f of framesToRender) {
      const stillPath =
        opts.stillOut && framesToRender.length === 1
          ? path.resolve(opts.stillOut)
          : path.join(DEFAULT_SPOTS_DIR, `${compositionId}-f${f}.png`);
      await renderStillFrame(target, compositionId, f, stillPath, browserExe);
    }
    return;
  }

  const outMp4 = opts.out
    ? path.resolve(opts.out)
    : path.join(DEFAULT_SPOTS_DIR, `${compositionId}.mp4`);
  await renderSpotVideo(target, compositionId, outMp4, browserExe);

  const extraStills =
    opts.stills.length > 0 ? opts.stills : opts.frame !== null ? [opts.frame] : [];
  for (const f of extraStills) {
    const stillPath = path.join(DEFAULT_SPOTS_DIR, `${compositionId}-f${f}.png`);
    await renderStillFrame(target, compositionId, f, stillPath, browserExe);
  }
}

main().catch((err) => {
  console.error('render-spot failed:', err);
  process.exit(1);
});
