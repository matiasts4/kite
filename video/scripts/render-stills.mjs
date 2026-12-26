import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const STILLS_DIR = path.join(VIDEO_ROOT, 'out', 'stills');
const BUNDLE_DIR = path.join(VIDEO_ROOT, 'out', 'bundle');

const CANDIDATE_BROWSERS = [
  process.env.REMOTION_BROWSER_EXECUTABLE,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

function detectBrowserExecutable() {
  for (const candidate of CANDIDATE_BROWSERS) {
    if (fsSync.existsSync(candidate)) return candidate;
  }
  return null;
}

// 16 curated v15.1 Linear Agile stills covering all 9 acts (4680f / 78.00s @ 60fps, 120 BPM).
const STILLS = [
  { name: '01-cold-open.png', frame: 156 },
  { name: '02-ch01-subagents-live.png', frame: 660 },
  { name: '03-ch02-swarm-bridge.png', frame: 945 },
  { name: '04-ch02-manada-desktop.png', frame: 1360 },
  { name: '05-ch03-browser-typing.png', frame: 1660 },
  { name: '06-ch03-browser-push.png', frame: 2020 },
  { name: '07-ch04-argos-voice-dock.png', frame: 2300 },
  { name: '08-ch04-bot-studio-cast.png', frame: 2450 },
  { name: '09-ch05-agents-bridge.png', frame: 2625 },
  { name: '10-ch05-agents-desktop.png', frame: 3000 },
  { name: '11-ch06-workbench-bridge.png', frame: 3225 },
  { name: '12-ch06-workbench-diffs.png', frame: 3580 },
  { name: '13-ch07-mobile-threads.png', frame: 3820 },
  { name: '14-ch07-mobile-approved.png', frame: 4080 },
  { name: '15-ch08-closing-matrix.png', frame: 4320 },
  { name: '16-ch08-closing-logo.png', frame: 4540 },
];

async function main() {
  const startedAt = Date.now();
  await fs.rm(STILLS_DIR, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(STILLS_DIR, { recursive: true });

  const entryPoint = path.join(VIDEO_ROOT, 'src', 'index.ts');
  const browserExecutable = detectBrowserExecutable() ?? undefined;

  console.log('Bundling Remotion composition once...');
  const serveUrl = await bundle({
    entryPoint,
    outDir: BUNDLE_DIR,
    publicDir: path.join(VIDEO_ROOT, 'public'),
  });

  const browser = await openBrowser('chrome', {
    browserExecutable,
    chromiumOptions: {
      disableWebSecurity: false,
    },
  });

  try {
    const composition = await selectComposition({
      serveUrl,
      id: 'KiteTrailer',
      puppeteerInstance: browser,
    });

    for (const item of STILLS) {
      const outPath = path.join(STILLS_DIR, item.name);
      const clampedFrame = Math.min(Math.max(0, item.frame), composition.durationInFrames - 1);
      console.log(`Rendering ${item.name} (frame ${clampedFrame}/${composition.durationInFrames})...`);
      await renderStill({
        composition,
        serveUrl,
        output: outPath,
        frame: clampedFrame,
        imageFormat: 'png',
        puppeteerInstance: browser,
        offthreadVideoCacheSizeInBytes: 134217728,
        offthreadVideoThreads: 2,
      });
    }
  } finally {
    await browser.close({ silent: false });
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`Rendered ${STILLS.length} PNG still frames into ${STILLS_DIR} in ${elapsedSec}s`);
}

main().catch((err) => {
  console.error('Failed rendering stills:', err);
  process.exit(1);
});
