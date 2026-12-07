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

// 14 curated v10 stills covering all 11 scenes (6048f / 100.80s @ 60fps, 100 BPM).
const STILLS = [
  { name: '01-cold-open.png', frame: 96 },
  { name: '02-rich-thread-show.png', frame: 840 },
  { name: '03-agentic-browser-qa.png', frame: 1820 },
  { name: '04-subagents-expanded.png', frame: 2490 },
  { name: '05-swarm-bridge.png', frame: 2710 },
  { name: '06-manada-overview.png', frame: 2940 },
  { name: '07-manada-territory.png', frame: 3230 },
  { name: '08-manada-constellation.png', frame: 3520 },
  { name: '09-agents-bridge.png', frame: 3720 },
  { name: '10-agents-execute.png', frame: 4380 },
  { name: '11-mode-switch.png', frame: 4572 },
  { name: '12-real-agy-code-task.png', frame: 5390 },
  { name: '13-ecosystem-matrix.png', frame: 5640 },
  { name: '14-unified-closing.png', frame: 5840 },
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
