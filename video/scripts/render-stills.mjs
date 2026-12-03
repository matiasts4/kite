import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(VIDEO_ROOT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
const STILLS_DIR = path.join(VIDEO_ROOT, 'out', 'stills');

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

const STILLS = [
  { name: '01-cold-open-fragment.png', frame: 118 },
  { name: '02-cold-open-emblem.png', frame: 395 },
  { name: '03-chapter-01.png', frame: 622 },
  { name: '04-antigravity-picker.png', frame: 840 },
  { name: '05-antigravity-stream.png', frame: 1460 },
  { name: '06-chapter-02-swarm.png', frame: 1626 },
  { name: '07-swarm-graph.png', frame: 2310 },
  { name: '08-code-terminal.png', frame: 3340 },
  { name: '09-diffs-wide.png', frame: 4060 },
  { name: '10-agents-hub.png', frame: 4820 },
  { name: '11-ecosystem-marquee.png', frame: 5220 },
  { name: '12-finale.png', frame: 5790 },
];

async function main() {
  await fs.rm(STILLS_DIR, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(STILLS_DIR, { recursive: true });

  const target = path.join(VIDEO_ROOT, 'src', 'index.ts');
  const browserExe = detectBrowserExecutable();

  for (const item of STILLS) {
    const outPath = path.join(STILLS_DIR, item.name);
    const args = [
      CLI_ENTRY,
      'still',
      target,
      'KiteTrailer',
      outPath,
      `--frame=${item.frame}`,
      '--offthreadvideo-cache-size-in-bytes=134217728',
      '--media-cache-size-in-bytes=67108864',
      '--offthreadvideo-video-threads=2',
    ];
    if (browserExe) {
      args.push(`--browser-executable=${browserExe}`);
    }
    console.log(`Rendering ${item.name} (frame ${item.frame})...`);
    const { stdout, stderr } = await execFileAsync(process.execPath, args, {
      cwd: VIDEO_ROOT,
      maxBuffer: 15 * 1024 * 1024,
    });
    if (stdout.trim()) console.log(stdout.trim());
    if (stderr.trim()) console.error(stderr.trim());
  }

  console.log(`Rendered ${STILLS.length} still frames into ${STILLS_DIR}`);
}

main().catch((err) => {
  console.error('Failed rendering stills:', err);
  process.exit(1);
});
