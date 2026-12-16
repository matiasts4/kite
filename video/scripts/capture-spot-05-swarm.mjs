import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { launchIsolatedDesktop, resolveDesktopBinary } from '../../scripts/e2e/launch-desktop.mjs';
import { prepareFakeDriverSandbox } from '../../scripts/e2e/fake-driver/setup.mjs';
import {
  assertNativeTauriShell,
  assertVisibleAndClickableRect,
  waitForBootCoverCleared,
} from '../../scripts/e2e/assertions.mjs';
import {
  closeRightDockIfOpen,
  openSubagentsRightDockTab,
  selectThreadProvider,
  waitForThreadSurfaceSettled,
} from '../../scripts/e2e/helpers/thread-helpers.mjs';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const CAPTURES_DIR = path.join(VIDEO_ROOT, 'public', 'captures');
const COMPOSITOR_DIR = path.join(
  VIDEO_ROOT,
  'node_modules',
  '@remotion',
  'compositor-win32-x64-msvc',
);
const FFMPEG_EXE = path.join(COMPOSITOR_DIR, 'ffmpeg.exe');
const FFPROBE_EXE = path.join(COMPOSITOR_DIR, 'ffprobe.exe');

// Native 1.25x HiDPI capture (1800x1125) for 45-60 activeFps fluidity
const VIEWPORT = { width: 1440, height: 900 };
const DEVICE_SCALE = 1.25;
const VIDEO_MAX_WIDTH = 1800;
const VIDEO_MAX_HEIGHT = 1126;

const REAL_AGY_BIN =
  process.env.KITE_DEMO_REAL_AGY_BIN || 'C:\\Users\\PC\\AppData\\Local\\agy\\bin\\agy.exe';

const CONPTY_AGY_SHIM_RS = `use std::env;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{exit, Command};

fn main() {
    let exe_path = env::current_exe().unwrap_or_default();
    let stem = Path::new(&exe_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("agy");
    let driver_entry = env::var("KITE_E2E_DRIVER_ENTRY")
        .expect("KITE_E2E_DRIVER_ENTRY must be set");
    let node_bin = env::var("KITE_E2E_NODE_BIN").unwrap_or_else(|_| "node".to_string());
    let args: Vec<String> = env::args().skip(1).collect();

    let is_non_interactive = args.iter().any(|a| {
        matches!(
            a.as_str(),
            "acp"
                | "--acp"
                | "-p"
                | "--print"
                | "--version"
                | "-V"
                | "version"
                | "models"
                | "usage"
                | "/usage"
                | "--input-format"
                | "--output-format"
        )
    });

    let mut cmd = Command::new(node_bin);
    #[cfg(windows)]
    if is_non_interactive {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let status = cmd
        .arg(driver_entry)
        .arg("--driver")
        .arg(stem)
        .args(&args)
        .status()
        .expect("failed to execute node demo driver");
    exit(status.code().unwrap_or(1));
}
`;

async function ensureConPtyAgyShimExe() {
  if (process.platform !== 'win32') return null;
  const cacheDir = path.join(os.homedir(), '.cache', 'kite-code-e2e');
  const exePath = path.join(cacheDir, 'win-shim-conpty-v1.exe');
  try {
    const stat = await fsp.stat(exePath);
    if (stat.size > 0) return exePath;
  } catch {
    // Compile cached ConPTY-aware shim once via rustc.
  }
  await fsp.mkdir(cacheDir, { recursive: true });
  const srcPath = path.join(cacheDir, 'win-shim-conpty-v1.rs');
  await fsp.writeFile(srcPath, CONPTY_AGY_SHIM_RS, 'utf8');
  await execFileAsync('rustc', ['-O', srcPath, '-o', exePath], { windowsHide: true });
  return exePath;
}

const DEMO_THEME_CUSTOMIZATIONS = {
  schemaVersion: 1,
  appearanceMode: 'dark',
  darkThemeId: 'kite-dark',
  lightThemeId: 'kite-light',
  backdrop: {
    preset: 'lunar-eclipse',
    customImageUrl: '',
    dimming: 31,
    blur: 5,
    grain: false,
  },
  figure: {
    character: 'argos-hound',
    style: 'theme-default',
    color: null,
    showWatermark: false,
  },
  surface: {
    translucent: true,
    opacity: 56,
    blur: 0,
    contrast: 50,
  },
  overrides: {
    accentPrimary: '#d4822a',
    accentSecondary: '#58a6ff',
  },
};

const SPOT_05_SCENARIO = {
  defaultRule: {
    steps: [
      {
        delayMs: 240,
        streamWords: 'Alpha coordinated Webhook Idempotency v2 handoffs across La Manada.',
        wordDelayMs: 32,
      },
    ],
  },
  rules: [
    {
      promptIncludes: '[Swarm Coordinator Wakeup',
      steps: [
        { delayMs: 120, streamWords: 'Alpha coordinated Webhook Idempotency v2 handoffs across the pack.' },
      ],
    },
    {
      promptIncludes: 'Ship webhook idempotency v2: trace replay races',
      steps: [
        {
          delayMs: 140,
          wordDelayMs: 28,
          streamWords: 'Assembling **La Manada** cross-provider pack for **Webhook Idempotency v2**…\n',
        },
        {
          exec: {
            args: ['dispatch', 'swarm', 'title', 'Webhook Idempotency v2 · La Manada'],
            allowNonZero: true,
          },
        },
        {
          staggerMs: 220,
          execParallel: [
            {
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'tracker',
                '--provider',
                'antigravity',
                '--role',
                'Explore',
                '--workspace',
                'inherit',
                '--brief',
                'Trace replay races and TTL eviction paths in src/runtime.ts',
              ],
              allowNonZero: true,
            },
            {
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'hunter',
                '--provider',
                'claude',
                '--role',
                'Code',
                '--workspace',
                'inherit',
                '--brief',
                'Patch retry worker backoff and 256-slot backpressure guard',
              ],
              allowNonZero: true,
            },
            {
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'sentinel',
                '--provider',
                'codex',
                '--role',
                'Review',
                '--workspace',
                'inherit',
                '--brief',
                'Verify load tests, mutex lock ordering, and release gate contracts',
              ],
              allowNonZero: true,
            },
            {
              args: [
                'dispatch',
                'swarm',
                'add',
                '--name',
                'scout',
                '--provider',
                'antigravity',
                '--role',
                'Browser',
                '--workspace',
                'inherit',
                '--brief',
                'Verify webhook telemetry Show Canvas and diff layout over CDP',
              ],
              allowNonZero: true,
            },
          ],
        },
        { delayMs: 850 },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@tracker @hunter @sentinel @scout Pack deployed for Webhook Idempotency v2: trace replay races, patch retry worker, verify load tests, and validate CDP release gate.',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 250 },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'view',
              '--json',
              JSON.stringify({
                version: 1,
                as_of_seq: 6,
                headline: 'Webhook Idempotency v2 — La Manada Active',
                workstreams: [
                  { id: 'ws-replay', title: 'Replay Race Trace', owners: ['tracker'], state: 'running' },
                  { id: 'ws-retry', title: 'Retry Worker & Cap', owners: ['hunter', 'sentinel'], state: 'running' },
                  { id: 'ws-gate', title: 'Load & CDP Gate', owners: ['scout'], state: 'done' },
                ],
              }),
            ],
            allowNonZero: true,
          },
        },
        {
          delayMs: 110,
          wordDelayMs: 28,
          streamWords:
            '\nPack active on the shared board: `@tracker`, `@hunter`, `@sentinel`, and `@scout` coordinating live.',
        },
      ],
    },
    {
      promptIncludes: 'Trace replay races and TTL eviction paths',
      steps: [
        { delayMs: 550, streamWords: 'Tracing `src/runtime.ts` replay windows and 300s TTL eviction edges…' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@hunter Traced replay race windows & TTL eviction in src/runtime.ts — ready for retry worker patch.',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 15000 },
        { streamWords: '\n\nReplay trace complete.' },
      ],
    },
    {
      promptIncludes: 'Patch retry worker backoff and 256-slot backpressure guard',
      steps: [
        { delayMs: 900, textDelta: 'Patching exponential retry worker and 256-slot cap in src/runtime.ts...' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@sentinel Patched retry worker backoff & 256-slot cap in src/runtime.ts (1.18ms p99) — please verify load tests.',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 15000 },
        { textDelta: ' Patch verified.' },
      ],
    },
    {
      promptIncludes: 'Verify load tests, mutex lock ordering, and release gate contracts',
      steps: [
        { delayMs: 1400, textDelta: 'Verifying 24/24 load tests, lock ordering, and IPC envelope contracts...' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@coordinator @hunter Verified 24/24 load tests & zero lock inversions; Webhook Idempotency v2 release gate green.',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 15000 },
        { textDelta: ' Release gate green.' },
      ],
    },
    {
      promptIncludes: 'Verify webhook telemetry Show Canvas and diff layout over CDP',
      steps: [
        { delayMs: 1150, streamWords: 'Verified `Webhook Queue Telemetry` Show Canvas and `1440x900` Diffs layout over CDP.' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@coordinator [done] Verified Show Canvas telemetry & Diffs layout matrix green over CDP.',
            ],
            allowNonZero: true,
          },
        },
        { delayMs: 350, streamWords: '\n\nCDP verification complete.' },
      ],
    },
  ],
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toFfmpegPath(p) {
  return p.replace(/\\/g, '/').replace(/'/g, "'\\''");
}

class CdpVideoRecorder {
  constructor(page, cdp, outDir = CAPTURES_DIR) {
    this.page = page;
    this.cdp = cdp;
    this.outDir = outDir;
    this.active = null;
  }

  elapsedMs() {
    return this.active ? Date.now() - this.active.startedAtMs : 0;
  }

  async padToMinDuration(minDurationMs) {
    if (!this.active) return;
    const rem = minDurationMs - this.elapsedMs();
    if (rem > 0) {
      await sleep(rem);
    }
  }

  markClick() {
    if (!this.active) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    const sec = Math.max(0, t);
    this.active.cueEvents.clicks.push(sec);
    return sec;
  }

  markEnter() {
    if (!this.active) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    const sec = Math.max(0, t);
    this.active.cueEvents.enters.push(sec);
    if (this.active.cueEvents.enterSec === undefined) {
      this.active.cueEvents.enterSec = sec;
    }
    return sec;
  }

  markTypingStart() {
    if (!this.active || this.active.cueEvents.typingStart !== undefined) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    this.active.cueEvents.typingStart = Math.max(0, t);
  }

  markTypingEnd() {
    if (!this.active) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    this.active.cueEvents.typingEnd = Math.max(0, t);
  }

  markCue(key) {
    if (!this.active) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    const sec = Math.max(0, t);
    this.active.cueEvents[key] = sec;
    return sec;
  }

  async start(clipName, { format = 'jpeg', quality = 86 } = {}) {
    if (this.active) {
      throw new Error(`Recorder already active for ${this.active.clipName}`);
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot04-rec-'));
    const frames = [];
    const writeQueue = [];
    let frameIndex = 0;

    const writeFrame = (base64Data, arrivalMs, metaTs) => {
      const idx = frameIndex++;
      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const filePath = path.join(tmpDir, `frame_${String(idx).padStart(5, '0')}.${ext}`);
      const record = { filePath, arrivalMs, metaTs };
      frames.push(record);
      const p = fsp.writeFile(filePath, Buffer.from(base64Data, 'base64'));
      writeQueue.push(p);
      return p;
    };

    await this.page.evaluate(() => {
      window.__kiteRecActive = true;
      let el = document.getElementById('kite-rec-pulse');
      if (!el) {
        el = document.createElement('div');
        el.id = 'kite-rec-pulse';
        el.style.cssText =
          'position:fixed;right:0;bottom:0;width:2px;height:2px;pointer-events:none;z-index:2147483645;background:#0a0b0e;opacity:0.01;will-change:transform,opacity;';
        document.body.appendChild(el);
      }
      if (!window.__kiteRecTickRunning) {
        window.__kiteRecTickRunning = true;
        let tick = 0;
        const step = () => {
          if (!window.__kiteRecActive) {
            window.__kiteRecTickRunning = false;
            return;
          }
          tick = (tick + 1) % 60;
          el.style.transform = `translate3d(${-(tick % 4)}px, 0, 0)`;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
    });

    let firstFrameArrivalMs = null;
    const onFrame = (payload) => {
      this.cdp.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
      const now = Date.now();
      if (firstFrameArrivalMs === null) {
        firstFrameArrivalMs = now;
      }
      const metaTs =
        typeof payload.metadata?.timestamp === 'number' ? payload.metadata.timestamp : null;
      writeFrame(payload.data, now, metaTs);
    };

    this.cdp.on('Page.screencastFrame', onFrame);
    const fallbackStartMs = Date.now();
    await this.cdp.send('Page.startScreencast', {
      format,
      quality: format === 'jpeg' ? quality : undefined,
      maxWidth: VIDEO_MAX_WIDTH,
      maxHeight: VIDEO_MAX_HEIGHT,
      everyNthFrame: 1,
    });

    const waitStart = Date.now();
    while (frames.length === 0 && Date.now() - waitStart < 600) {
      await sleep(16);
    }

    const startedAtMs = firstFrameArrivalMs ?? fallbackStartMs;

    this.active = {
      clipName,
      format,
      quality,
      tmpDir,
      frames,
      writeQueue,
      onFrame,
      startedAtMs,
      cueEvents: { clicks: [], enters: [] },
    };
    console.log(`[rec] Started ${clipName}...`);
  }

  async stop(outFileName, { liveSec }) {
    const rec = this.active;
    if (!rec) {
      throw new Error('No active recording to stop');
    }
    this.active = null;

    await sleep(120);
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    this.cdp.off('Page.screencastFrame', rec.onFrame);
    await this.page
      .evaluate(() => {
        window.__kiteRecActive = false;
      })
      .catch(() => {});

    await Promise.all(rec.writeQueue);

    if (rec.frames.length < 15) {
      await fsp.rm(rec.tmpDir, { recursive: true, force: true }).catch(() => {});
      throw new Error(`Clip ${outFileName} captured too few frames (${rec.frames.length})`);
    }

    try {
      const baseMeta = rec.frames[0]?.metaTs;
      const baseArrival = rec.frames[0]?.arrivalMs ?? rec.startedAtMs;
      const useMeta =
        typeof baseMeta === 'number' &&
        rec.frames.every((f) => typeof f.metaTs === 'number' && f.metaTs >= baseMeta);

      const keptFrames = [];
      let emittedSec = 0;
      for (let i = 0; i < rec.frames.length; i += 1) {
        const cur = rec.frames[i];
        const targetSec = useMeta
          ? cur.metaTs - baseMeta
          : (cur.arrivalMs - baseArrival) / 1000;
        if (i === 0) {
          keptFrames.push({ filePath: cur.filePath, targetSec: 0 });
          continue;
        }
        const rawDt = targetSec - emittedSec;
        if (rawDt < 0.002 && i < rec.frames.length - 1) {
          continue;
        }
        const dt = Math.max(0.002, Math.min(0.5, rawDt));
        emittedSec += dt;
        keptFrames.push({ filePath: cur.filePath, dt });
      }

      const concatLines = [];
      for (let i = 0; i < keptFrames.length; i += 1) {
        concatLines.push(`file '${toFfmpegPath(keptFrames[i].filePath)}'`);
        if (i < keptFrames.length - 1) {
          concatLines.push(`duration ${keptFrames[i + 1].dt.toFixed(5)}`);
        } else {
          concatLines.push('duration 0.1200');
          concatLines.push(`file '${toFfmpegPath(keptFrames[i].filePath)}'`);
        }
      }

      const framesTxtPath = path.join(rec.tmpDir, 'frames.txt');
      await fsp.writeFile(framesTxtPath, `${concatLines.join('\n')}\n`, 'utf8');

      const outPath = path.join(this.outDir, outFileName);
      await execFileAsync(
        FFMPEG_EXE,
        [
          '-y',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          framesTxtPath,
          '-vf',
          'scale=trunc(iw/2)*2:trunc(ih/2)*2',
          '-fps_mode',
          'cfr',
          '-r',
          '60',
          '-c:v',
          'libx264',
          '-preset',
          'fast',
          '-crf',
          '13',
          '-g',
          '30',
          '-keyint_min',
          '30',
          '-bf',
          '0',
          '-pix_fmt',
          'yuv420p',
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-color_range',
          'tv',
          '-movflags',
          '+faststart',
          outPath,
        ],
        { maxBuffer: 40 * 1024 * 1024, windowsHide: true },
      );

      const { stdout: probeOut } = await execFileAsync(
        FFPROBE_EXE,
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-show_entries',
          'stream=width,height,r_frame_rate,nb_frames,pix_fmt,color_space',
          '-of',
          'json',
          outPath,
        ],
        { windowsHide: true },
      );
      const probe = JSON.parse(probeOut);
      const durationSec = Number(probe?.format?.duration || 0);
      const stream = probe?.streams?.[0] || {};
      const nbFrames = Number(stream.nb_frames || 0);
      const streamWidth = Number(stream.width || 0);
      const streamHeight = Number(stream.height || 0);
      const activeFps = Number((rec.frames.length / Math.max(0.1, durationSec)).toFixed(2));

      console.log(
        `[rec] Encoded ${outFileName}: ${streamWidth}x${streamHeight} ${durationSec.toFixed(2)}s (${nbFrames}f @ 60fps, raw=${rec.frames.length}, activeFps=${activeFps}, pix=${stream.pix_fmt}, cs=${stream.color_space})`,
      );

      if (
        !Number.isFinite(durationSec) ||
        durationSec < liveSec ||
        nbFrames < Math.round(liveSec * 60) ||
        streamWidth < 1800 ||
        activeFps < 20
      ) {
        throw new Error(
          `Clip ${outFileName} failed gate: ${streamWidth}x${streamHeight}, duration=${durationSec}s (need >= ${liveSec.toFixed(2)}s), nbFrames=${nbFrames}, activeFps=${activeFps}`,
        );
      }

      const stem = outFileName.replace(/\.mp4$/i, '');
      const firstFile = `${stem}-first.png`;
      const lastFile = `${stem}-last.png`;
      const firstPath = path.join(this.outDir, firstFile);
      const lastPath = path.join(this.outDir, lastFile);
      const exactLastFrameIdx = Math.min(Math.max(0, Math.round(liveSec * 60) - 1), nbFrames - 1);
      const exactLastSec = (exactLastFrameIdx / 60).toFixed(6);

      await execFileAsync(
        FFMPEG_EXE,
        ['-y', '-i', outPath, '-frames:v', '1', firstPath],
        { maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      );
      await execFileAsync(
        FFMPEG_EXE,
        ['-y', '-i', outPath, '-ss', exactLastSec, '-frames:v', '1', lastPath],
        { maxBuffer: 20 * 1024 * 1024, windowsHide: true },
      );
      console.log(
        `[bridge] Extracted ${firstFile} (f=0) & ${lastFile} (f=${exactLastFrameIdx}, liveSec=${liveSec.toFixed(2)}s)`,
      );

      return {
        file: outFileName,
        durationSec: Number(durationSec.toFixed(3)),
        nbFrames,
        width: streamWidth,
        height: streamHeight,
        rawSnapshots: rec.frames.length,
        activeFps,
        cueEvents: rec.cueEvents,
        bridges: {
          first: firstFile,
          last: lastFile,
          liveSec: Number(liveSec.toFixed(3)),
        },
      };
    } finally {
      await fsp.rm(rec.tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function seedDemoGitWorkspace(workspaceDir) {
  const srcDir = path.join(workspaceDir, 'src');
  await fsp.mkdir(path.join(srcDir, 'orchestrator'), { recursive: true });
  await fsp.mkdir(path.join(srcDir, 'ctx'), { recursive: true });

  await execFileAsync('git', ['init'], { cwd: workspaceDir, windowsHide: true });
  await execFileAsync('git', ['config', 'user.name', 'Kite Demo'], {
    cwd: workspaceDir,
    windowsHide: true,
  });
  await execFileAsync('git', ['config', 'user.email', 'demo@kitecode.dev'], {
    cwd: workspaceDir,
    windowsHide: true,
  });
  await execFileAsync('git', ['config', 'core.autocrlf', 'false'], {
    cwd: workspaceDir,
    windowsHide: true,
  });

  await fsp.writeFile(
    path.join(workspaceDir, '.gitignore'),
    '.kite/\nMicrosoft/\nnode_modules/\ntarget/\n',
    'utf8',
  );

  const runtimeTs = [
    'export interface WebhookEvent<T = unknown> {',
    '  id: string;',
    '  idempotencyKey: string;',
    '  topic: string;',
    '  payload: T;',
    '}',
    '',
    'export class WebhookQueue {',
    '  private seen = new Map<string, number>();',
    '  public async enqueue(event: WebhookEvent): Promise<boolean> {',
    '    return !this.seen.has(event.idempotencyKey);',
    '  }',
    '}',
    '',
  ].join('\n');

  await fsp.writeFile(path.join(srcDir, 'runtime.ts'), runtimeTs, 'utf8');
  await fsp.writeFile(
    path.join(workspaceDir, 'README.md'),
    '# Kite Core\n\nNative multi-model desktop orchestration runtime.\n',
    'utf8',
  );

  await execFileAsync('git', ['add', '.'], { cwd: workspaceDir, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'feat: seed kite-core webhook runtime'], {
    cwd: workspaceDir,
    windowsHide: true,
  });
}

async function seedIsolatedAppState(sandbox, workspaceDir = sandbox.workspaceDir) {
  const now = Date.now();
  const wsId = 'ws-kite-core-demo';
  const seedState = {
    workspaces: [
      {
        id: wsId,
        displayName: 'kite-core',
        createdAtUnixMs: now,
        lastOpenedAtUnixMs: now,
        pinned: true,
        available: true,
      },
    ],
    paths: {
      [wsId]: workspaceDir,
    },
    lastProvider: 'antigravity',
    revision: 2,
  };

  for (const folder of ['Kite Code Dev', 'Kite Code']) {
    const dir = path.join(sandbox.appDataDir, folder);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'state.json'), JSON.stringify(seedState, null, 2), 'utf8');
  }
}

async function sideloadLunarEclipseWallpaper(page) {
  const repoRoot = path.resolve(VIDEO_ROOT, '..');
  const zipPath = path.join(repoRoot, 'template-packs', 'dist', 'wallpapers', 'lunar-eclipse.zip');
  if (!fs.existsSync(zipPath)) return false;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-wp-sideload-'));
  try {
    const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar';
    await execFileAsync(tarBin, ['-xf', zipPath, '-C', tmpDir], {
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    const res = await page.evaluate(async (folderPath) => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (typeof invoke !== 'function') return { ok: false, reason: 'no invoke' };
      try {
        const dto = await invoke('sideload_local_wallpaper_pack', { folderPath });
        return { ok: true, id: dto?.id || 'lunar-eclipse' };
      } catch (err) {
        return { ok: false, reason: String(err) };
      }
    }, tmpDir);
    console.log('[theme] sideload_local_wallpaper_pack:', JSON.stringify(res));
    return Boolean(res?.ok);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function applyClaroDeLunaAndLiveQuotas(page) {
  await sideloadLunarEclipseWallpaper(page);
  await page.evaluate((themePayload) => {
    localStorage.setItem('kite.themeCustomizations', JSON.stringify(themePayload));
    localStorage.setItem('kite.pref.theme', 'dark');
    localStorage.setItem('kite.pref.palette', 'kite-dark');
    localStorage.setItem('kite:agent-inspector-open', 'true');
    localStorage.setItem('kite.diffs.filetree.v1', 'false');
    localStorage.setItem('kite.diffs.viewmode.v1', 'focused');
    localStorage.setItem(
      'kite_quota_preferences',
      JSON.stringify({
        enabled: true,
        pinnedProvider: 'antigravity',
        autoDetectActive: false,
        providerOrder: ['antigravity', 'claude', 'codex', 'gemini', 'cursor', 'copilot', 'grok', 'kimi'],
        enabledProviders: ['antigravity'],
        displayMode: 'percent_remaining',
        setupVersion: 2,
      }),
    );
    setTimeout(() => window.location.reload(), 30);
  }, DEMO_THEME_CUSTOMIZATIONS);

  await sleep(1800);
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {});
  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  await page.waitForFunction(
    () => {
      const root = document.documentElement;
      const backdrop = root.getAttribute('data-backdrop');
      const glass = root.getAttribute('data-surface-glass');
      const dim = root.style.getPropertyValue('--theme-backdrop-dim');
      const blur = root.style.getPropertyValue('--theme-backdrop-blur');
      const wp = document.querySelector('[data-testid="stage-backdrop-wallpaper-lunar-eclipse"]');
      return (
        backdrop === 'lunar-eclipse' &&
        glass === 'true' &&
        dim === '31%' &&
        blur === '5px' &&
        Boolean(wp)
      );
    },
    null,
    { timeout: 15_000 },
  );

  await sleep(450);

  const quotaReady = await page
    .waitForFunction(
      () => {
        const badge = document.querySelector('.subscription-quota-badge');
        return Boolean(badge && /\d+%/.test(badge.textContent || ''));
      },
      null,
      { timeout: 25_000 },
    )
    .then(() => true)
    .catch(() => false);
  const badgeText = await page
    .locator('.subscription-quota-badge')
    .first()
    .innerText()
    .catch(() => '');
  console.log(
    `[theme] Applied Claro de Luna (dim=31% · blur=5px · glass) | liveQuotaReady=${quotaReady} ("${badgeText.replace(/\s+/g, ' ').trim()}")`,
  );
  await sleep(320);
}

async function applyMinimalPrivacyHygiene(page) {
  const closeUpdateBtn = page
    .locator('button[aria-label="Close update panel"], button[aria-label="Cerrar panel de actualización"]')
    .first();
  if (await closeUpdateBtn.isVisible().catch(() => false)) {
    await closeUpdateBtn.click().catch(() => {});
    await page.waitForTimeout(150);
  }

  await page.evaluate(() => {
    if (!document.getElementById('kite-v7-hygiene')) {
      const style = document.createElement('style');
      style.id = 'kite-v7-hygiene';
      style.textContent = `
        #boot,
        .app-intro,
        [data-agent-updates-badge],
        [data-testid="update-detail-card"],
        .update-detail-card,
        [data-testid="update-circular-button"],
        .system-resource-container,
        [data-testid="system-resource-badge"],
        .notification-bell__badge,
        [data-slot="island-toast"],
        [data-slot="island-toaster"] {
          display: none !important;
        }
        .notification-bell--active svg {
          fill: none !important;
        }
        #kite-v7-pointer {
          position: fixed;
          left: 0;
          top: 0;
          width: 20px;
          height: 24px;
          pointer-events: none;
          z-index: 2147483647;
          transform: translate3d(720px, 450px, 0);
          transform-origin: 2px 2px;
          will-change: transform, opacity;
          transition: opacity 200ms ease;
          opacity: 0;
        }
        #kite-v7-pointer[data-visible="true"] {
          opacity: 1;
        }
        #kite-v7-pointer-inner {
          width: 100%;
          height: 100%;
          transform-origin: 2px 2px;
          transition: transform 85ms cubic-bezier(0.23, 1, 0.32, 1);
        }
        #kite-v7-pointer[data-down="true"] #kite-v7-pointer-inner {
          transform: scale(0.9);
        }
      `;
      document.head.appendChild(style);
    }

    if (!document.getElementById('kite-v7-pointer')) {
      const ptr = document.createElement('div');
      ptr.id = 'kite-v7-pointer';
      ptr.innerHTML = `<div id="kite-v7-pointer-inner"><svg width="20" height="24" viewBox="0 0 24 28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M3 2.5L20.5 14.5L12.4 16.0L16.0 24.2L12.6 25.7L9.0 17.5L3.3 22.1L3 2.5Z" fill="#FAFAFA" stroke="#090A0C" stroke-width="2" stroke-linejoin="round"/>
      </svg></div>`;
      document.body.appendChild(ptr);

      window.addEventListener(
        'mousemove',
        (ev) => {
          ptr.style.transform = `translate3d(${ev.clientX.toFixed(1)}px, ${ev.clientY.toFixed(1)}px, 0)`;
          ptr.dataset.visible = ev.clientX >= 0 && ev.clientY >= 0 ? 'true' : 'false';
        },
        { passive: true },
      );
      window.addEventListener(
        'mousedown',
        () => {
          ptr.dataset.down = 'true';
        },
        { passive: true },
      );
      window.addEventListener(
        'mouseup',
        () => {
          ptr.dataset.down = 'false';
        },
        { passive: true },
      );
    }

    const scrubPrivacy = () => {
      document.querySelectorAll('.account-row__name').forEach((el) => {
        if (el.textContent !== 'Kite') el.textContent = 'Kite';
      });
      document.querySelectorAll('.account-row__avatar').forEach((el) => {
        if (el.textContent !== 'K') el.textContent = 'K';
      });
      document.querySelectorAll('textarea, input').forEach((el) => {
        if (el.getAttribute('spellcheck') !== 'false') {
          el.setAttribute('spellcheck', 'false');
        }
      });
    };
    scrubPrivacy();
    if (!window.__kiteV7PrivacyTimer) {
      window.__kiteV7PrivacyTimer = window.setInterval(scrubPrivacy, 250);
    }
  });
}

let cursorPos = { x: 720, y: 450 };

async function placeCursorSilently(page, x, y) {
  cursorPos = { x, y };
  await page.mouse.move(x, y);
}

async function glideCursor(page, toX, toY, { durationMs = 460 } = {}) {
  const from = { ...cursorPos };
  const steps = Math.max(12, Math.round(durationMs / 16));
  const dx = toX - from.x;
  const dy = toY - from.y;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    const x = from.x + dx * ease;
    const y = from.y + dy * ease;
    await page.mouse.move(x, y);
    await sleep(Math.max(10, Math.round(durationMs / steps)));
  }
  cursorPos = { x: toX, y: toY };
}

async function hoverLocatorOrganic(page, locator, { durationMs = 440, dwellMs = 150 } = {}) {
  await locator.waitFor({ state: 'visible', timeout: 12_000 });
  const box = await locator
    .evaluate((el) => {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0
        ? { x: r.left, y: r.top, width: r.width, height: r.height }
        : null;
    })
    .catch(() => null);
  if (!box) {
    throw new Error('Target locator has no bounding box for hover');
  }
  const cx = box.x + box.width * 0.5;
  const cy = box.y + box.height * 0.5;
  await glideCursor(page, cx, cy, { durationMs });
  if (dwellMs > 0) {
    await sleep(dwellMs);
  }
  return { x: cx, y: cy, box };
}

async function clickLocatorOrganic(
  page,
  locator,
  recorder,
  { durationMs = 440, hoverDwellMs = 150, settleAfterMs = 200, onBeforeClick = null } = {},
) {
  const { x, y, box } = await hoverLocatorOrganic(page, locator, {
    durationMs,
    dwellMs: hoverDwellMs,
  });
  const clickSec = recorder?.markClick();
  if (typeof onBeforeClick === 'function') {
    onBeforeClick(clickSec);
  }
  await page.mouse.down();
  await sleep(65);
  await page.mouse.up();
  if (settleAfterMs > 0) {
    await sleep(settleAfterMs);
  }
  return { x, y, box, clickSec };
}

async function typeHuman(page, text, recorder, { msPerChar = 31 } = {}) {
  recorder?.markTypingStart();

  const typedInPage = await page
    .evaluate(
      ({ str, targetMsPerChar }) => {
        const el = document.activeElement;
        const isTextarea = el instanceof HTMLTextAreaElement;
        const isInput = el instanceof HTMLInputElement;
        if (!isTextarea && !isInput) return false;
        if (
          el.classList.contains('xterm-helper-textarea') ||
          !el.matches('textarea.kite-composer-textarea, .chat-composer textarea')
        ) {
          return false;
        }
        const proto = isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const valueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (!valueSetter) return false;
        return new Promise((resolve) => {
          let idx = 0;
          const baseVal = el.value || '';
          let nextCharDue = performance.now();
          const step = (now) => {
            let updated = false;
            while (idx < str.length && now >= nextCharDue) {
              const ch = str[idx] || 'a';
              idx += 1;
              updated = true;
              const wordBreath = ch === ' ' ? 18 : /[,.:;!?]/.test(ch) ? 35 : 0;
              nextCharDue += targetMsPerChar + wordBreath;
              if (nextCharDue < now - targetMsPerChar * 2) {
                nextCharDue = now + targetMsPerChar * 0.5;
              }
            }
            if (updated) {
              valueSetter.call(el, baseVal + str.slice(0, idx));
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            if (idx >= str.length) {
              resolve(true);
              return;
            }
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
      },
      { str: text, targetMsPerChar: msPerChar },
    )
    .catch(() => false);

  if (typedInPage) {
    recorder?.markTypingEnd();
    return;
  }

  for (let i = 0; i < text.length; i += 1) {
    await page.keyboard.insertText(text[i]);
    await sleep(msPerChar);
  }
  recorder?.markTypingEnd();
}

async function setCaptureScale(cdp, scale) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    deviceScaleFactor: scale,
    mobile: false,
  });
  await sleep(140);
}

async function enterKiteCoreThread(page, initialModel = 'Gemini 4 Neon') {
  const threadBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
  await assertVisibleAndClickableRect(threadBtn, 'TitleBar Thread mode toggle');
  if ((await threadBtn.getAttribute('aria-pressed')) !== 'true') {
    await threadBtn.click();
  }
  await page.waitForSelector('[data-testid="sidebar"]', { state: 'visible', timeout: 15_000 });

  const alreadyDraftInCore = await page.evaluate(() => {
    const hero = document.querySelector('section.chat-surface--thread .chat-draft-hero');
    const hdr = document.querySelector('section.chat-surface--thread .chat-thread-header');
    return Boolean(hero && hdr && (hdr.textContent || '').includes('kite-core'));
  });

  if (!alreadyDraftInCore) {
    const newInCoreBtn = page.locator('button[aria-label="New thread in kite-core"]').first();
    if (await newInCoreBtn.isVisible().catch(() => false)) {
      await assertVisibleAndClickableRect(newInCoreBtn, 'New thread in kite-core');
      await newInCoreBtn.click();
    }
    await waitForThreadSurfaceSettled(page, { expectDraft: true });
    await sleep(220);
  } else {
    await waitForThreadSurfaceSettled(page, { expectDraft: true });
  }

  await selectThreadProvider(page, 'Antigravity');

  if (initialModel) {
    const currentLabel = await page
      .locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]')
      .first()
      .innerText()
      .catch(() => '');
    if (!currentLabel.includes(initialModel)) {
      const modelCombo = page
        .locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]')
        .first();
      await modelCombo.click();
      const dialog = page.locator('div[role="dialog"][aria-label="Select model and provider"]');
      await dialog.waitFor({ state: 'visible', timeout: 8_000 });
      const opt = dialog.locator('[role="option"]', { hasText: initialModel }).first();
      if (await opt.isVisible().catch(() => false)) {
        await opt.click();
        await dialog.waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});
      } else {
        await page.keyboard.press('Escape');
      }
      await sleep(160);
    }
  }
}

const STATIC_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

async function startStaticDistServerIfFree(distDir) {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) return null;
  const alreadyUp = await new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:1420/', { timeout: 900 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
  if (alreadyUp) return null;

  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const cleanRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      let filePath = path.resolve(distDir, cleanRel);
      if (!filePath.startsWith(path.resolve(distDir))) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (/\.(js|mjs|ts|tsx|css|map|png|jpg|jpeg|webp|svg|woff2?|ttf|wasm|json)$/i.test(reqPath)) {
          res.writeHead(404);
          res.end();
          return;
        }
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      const body = await fsp.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': STATIC_MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(1420, '127.0.0.1', () => resolve());
  });
  console.log('[dist-server] Serving frozen dist/ on http://127.0.0.1:1420');
  return server;
}

async function createIsolatedDistSnapshot(distDir) {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) return null;
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot04-dist-'));
  await fsp.cp(distDir, snapshotDir, { recursive: true });
  return snapshotDir;
}

async function createIsolatedBinarySnapshot(sourceBin) {
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot04-bin-'));
  const binName = path.basename(sourceBin);
  const dstBin = path.join(snapshotDir, binName);
  await fsp.copyFile(sourceBin, dstBin);
  const srcDir = path.dirname(sourceBin);
  const cliName = process.platform === 'win32' ? 'kite.exe' : 'kite';
  const srcCli = path.join(srcDir, cliName);
  let dstCli = null;
  if (fs.existsSync(srcCli)) {
    dstCli = path.join(snapshotDir, cliName);
    await fsp.copyFile(srcCli, dstCli);
  }
  return { snapshotDir, binPath: dstBin, cliPath: dstCli };
}

async function main() {
  await fsp.mkdir(CAPTURES_DIR, { recursive: true });

  const demoWorkspaceRoot = path.join(os.homedir(), '.kite-demo');
  const demoWorkspaceDir = path.join(demoWorkspaceRoot, 'kite-core');
  await fsp.rm(demoWorkspaceDir, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(demoWorkspaceDir, { recursive: true });

  const repoRoot = path.resolve(VIDEO_ROOT, '..');
  const distSnapshotDir = await createIsolatedDistSnapshot(path.join(repoRoot, 'dist'));
  const distServer = distSnapshotDir ? await startStaticDistServerIfFree(distSnapshotDir) : null;
  const sourceDesktopBin = resolveDesktopBinary();
  const binSnapshot = await createIsolatedBinarySnapshot(sourceDesktopBin);
  process.env.KITE_E2E_BIN = binSnapshot.binPath;
  const binDir = binSnapshot.snapshotDir;
  const kiteCli =
    binSnapshot.cliPath ||
    path.join(path.dirname(sourceDesktopBin), process.platform === 'win32' ? 'kite.exe' : 'kite');
  const hostPath = process.env.PATH || process.env.Path || '';

  console.log('Launching isolated Kite Code desktop instance over CDP for Spot 5 (Swarm La Manada)...');
  const session = await launchIsolatedDesktop({
    runId: `spot05-${Date.now()}`,
    bootTimeoutMs: 75_000,
    extraPathDirs: [binDir],
    showWindow: false,
    setupSandbox: async (sandbox) => {
      await prepareFakeDriverSandbox(sandbox, SPOT_05_SCENARIO);
      const conPtyShim = await ensureConPtyAgyShimExe();
      if (conPtyShim) {
        await fsp.copyFile(conPtyShim, path.join(sandbox.binDir, 'agy.exe'));
      }
      sandbox.env.KITE_E2E_DRIVER_ENTRY = path.join(__dirname, 'demo-driver.mjs');
      sandbox.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `${sandbox.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS || ''} --force-device-scale-factor=${DEVICE_SCALE}`.trim();
      sandbox.env.KITE_DEMO_REAL_AGY_BIN = REAL_AGY_BIN;
      if (process.env.LOCALAPPDATA) sandbox.env.KITE_DEMO_HOST_LOCALAPPDATA = process.env.LOCALAPPDATA;
      if (process.env.USERPROFILE) sandbox.env.KITE_DEMO_HOST_USERPROFILE = process.env.USERPROFILE;
      sandbox.env.KITE_DEMO_HOST_HOME = os.homedir();
      sandbox.env.KITE_DEMO_HOST_PATH = hostPath;
      sandbox.env.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';

      await seedDemoGitWorkspace(demoWorkspaceDir);
      await seedIsolatedAppState(sandbox, demoWorkspaceDir);
      if (fs.existsSync(kiteCli)) {
        sandbox.env.KITE_DISPATCH_BIN = kiteCli;
      }
    },
  });

  const { page } = session;
  const cdp = await page.context().newCDPSession(page);
  const stageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot05-stage-'));
  const recorder = new CdpVideoRecorder(page, cdp, stageDir);

  try {
    await assertNativeTauriShell(page);
    await page.addInitScript(() => {
      if (window.__kiteDemoWsPatched) return;
      window.__kiteDemoWsPatched = true;
      const OrigWS = window.WebSocket;
      const WrappedWS = function (url, protocols) {
        const hasHmrProto =
          protocols === 'vite-hmr' ||
          (Array.isArray(protocols) && protocols.includes('vite-hmr'));
        if (!hasHmrProto) {
          return protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
        }
        const listeners = new Map();
        const stub = {
          readyState: 1,
          url: String(url),
          protocol: 'vite-hmr',
          extensions: '',
          bufferedAmount: 0,
          binaryType: 'blob',
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send() {},
          close() {},
          addEventListener(type, fn) {
            const set = listeners.get(type) || new Set();
            set.add(fn);
            listeners.set(type, set);
          },
          removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
          },
          dispatchEvent(ev) {
            for (const fn of listeners.get(ev.type) || []) {
              if (typeof fn === 'function') fn.call(stub, ev);
            }
            return true;
          },
        };
        queueMicrotask(() => {
          const ev = new Event('open');
          if (typeof stub.onopen === 'function') stub.onopen(ev);
          stub.dispatchEvent(ev);
        });
        return stub;
      };
      WrappedWS.prototype = OrigWS.prototype;
      WrappedWS.CONNECTING = OrigWS.CONNECTING;
      WrappedWS.OPEN = OrigWS.OPEN;
      WrappedWS.CLOSING = OrigWS.CLOSING;
      WrappedWS.CLOSED = OrigWS.CLOSED;
      window.WebSocket = WrappedWS;
    });

    await waitForBootCoverCleared(page);
    await page.setViewportSize(VIEWPORT);
    await applyClaroDeLunaAndLiveQuotas(page);
    await setCaptureScale(cdp, DEVICE_SCALE);
    await applyMinimalPrivacyHygiene(page);

    await closeRightDockIfOpen(page);
    await enterKiteCoreThread(page, 'Gemini 4 Neon');

    // Pre-size RightDock to ~620px wide before recording starts
    const preDockToggle = page.locator('[data-testid="side-panel-toggle"]').first();
    if (await preDockToggle.isVisible().catch(() => false)) {
      await preDockToggle.click();
      const grip = page.locator('.app-browser-sidebar__grip').first();
      await grip.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      const gripBox = await grip.boundingBox().catch(() => null);
      if (gripBox) {
        await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(820, gripBox.y + gripBox.height / 2, { steps: 10 });
        await page.mouse.up();
        await sleep(140);
      }
      await closeRightDockIfOpen(page);
    }

    const composer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    const composerBox = await composer.boundingBox();
    await placeCursorSilently(page, (composerBox?.x ?? 520) + 120, (composerBox?.y ?? 790) + 22);
    await sleep(220);

    await recorder.start('spot-05-swarm');
    await sleep(100);

    await clickLocatorOrganic(page, composer, recorder, {
      durationMs: 200,
      hoverDwellMs: 60,
      settleAfterMs: 60,
    });

    console.log(`[spot05:beforeType] elapsed=${recorder.elapsedMs()}ms`);
    await typeHuman(
      page,
      '/kite-swarm Ship webhook idempotency v2: trace replay races and release gate',
      recorder,
      { msPerChar: 31 },
    );
    console.log(`[spot05:afterType] elapsed=${recorder.elapsedMs()}ms`);

    // Calm human pause before clicking Send
    await sleep(420);

    const sendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
    recorder.markEnter();
    await clickLocatorOrganic(page, sendBtn, recorder, {
      durationMs: 240,
      hoverDwellMs: 80,
      settleAfterMs: 80,
    });
    console.log(`[spot05:afterSend] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 620, 480, { durationMs: 320 });

    // Wait for La Manada swarm card + all 4 wolves active on the board (~5-6s after Send, NOT blocked on worker exit)
    await page
      .waitForFunction(
        () => {
          const card = document.querySelector('button.chat-swarm-card');
          const txt = card?.textContent || '';
          const inspector = document.querySelector('[data-testid="swarm-board-inspector"]');
          return Boolean(card) && (txt.includes('4/4') || txt.includes('3/4') || Boolean(inspector));
        },
        null,
        { timeout: 14_000 },
      )
      .catch(() => {});
    // Let Pack workers post their initial @mention handoffs onto the real board
    await sleep(1400);

    // Ensure RightDock Swarm Board is open (Kite auto-opens it; only click swarm card if not yet open)
    recorder.markCue('swarmOpenedSec');
    const inspectorAlreadyOpen = await page
      .locator('[data-testid="swarm-board-inspector"]')
      .first()
      .isVisible()
      .catch(() => false);
    if (!inspectorAlreadyOpen) {
      const swarmCardBtn = page.locator('button.chat-swarm-card').last();
      await swarmCardBtn.scrollIntoViewIfNeeded().catch(() => {});
      await clickLocatorOrganic(page, swarmCardBtn, recorder, {
        durationMs: 300,
        hoverDwellMs: 80,
        settleAfterMs: 180,
      });
      await page.waitForSelector('[data-testid="swarm-board-inspector"]', { state: 'visible', timeout: 10_000 });
    }

    const swarmScopeBtn = page.locator('[data-testid="agents-scope-swarm"]').first();
    if (await swarmScopeBtn.isVisible().catch(() => false)) {
      if ((await swarmScopeBtn.getAttribute('aria-pressed')) !== 'true' && (await swarmScopeBtn.getAttribute('aria-selected')) !== 'true') {
        await swarmScopeBtn.click().catch(() => {});
      }
    }

    // 1. Tour Overview (wolves formation + workstreams), dwell ~2.8s
    const overviewTab = page.locator('[data-testid="swarm-tab-overview"]').first();
    if (await overviewTab.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, overviewTab, recorder, {
        durationMs: 260,
        hoverDwellMs: 70,
        settleAfterMs: 160,
      });
    }
    await page.waitForSelector('[data-testid="swarm-overview-tab"], [data-testid="swarm-pack-formation"]', { timeout: 6_000 }).catch(() => {});
    const packFormation = page.locator('[data-testid="swarm-pack-formation"] button').nth(1);
    if (await packFormation.isVisible().catch(() => false)) {
      await hoverLocatorOrganic(page, packFormation, { durationMs: 280, dwellMs: 550 });
    }
    await sleep(1800);

    // 2. Switch to Graph -> Tactical Pack Field (Open -> Hex), dwell ~3.6s
    const graphTab = page.locator('[data-testid="swarm-tab-graph"]').first();
    await clickLocatorOrganic(page, graphTab, recorder, {
      durationMs: 260,
      hoverDwellMs: 70,
      settleAfterMs: 160,
    });
    await page.waitForSelector('[data-testid="swarm-territory-map"]', { timeout: 6_000 }).catch(() => {});
    const openModeBtn = page.locator('[data-testid="swarm-territory-mode-open"]').first();
    if (await openModeBtn.isVisible().catch(() => false)) {
      const pressed = await openModeBtn.getAttribute('aria-pressed').catch(() => null);
      if (pressed !== 'true') {
        await openModeBtn.click().catch(() => {});
      }
    }
    await glideCursor(page, 1140, 480, { durationMs: 260 });
    await sleep(1500);

    const hexModeBtn = page.locator('[data-testid="swarm-territory-mode-hex"]').first();
    if (await hexModeBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, hexModeBtn, recorder, {
        durationMs: 260,
        hoverDwellMs: 70,
        settleAfterMs: 160,
      });
    }
    await glideCursor(page, 1140, 440, { durationMs: 240 });
    await sleep(1600);

    // 3. Switch to Orbital Constellation (Mentions) + hover-focus @hunter, dwell ~3.4s
    const mentionsBtn = page.locator('[data-testid="swarm-graph-view-mentions"]').first();
    if (await mentionsBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, mentionsBtn, recorder, {
        durationMs: 260,
        hoverDwellMs: 70,
        settleAfterMs: 160,
      });
    }
    await page.waitForSelector('[data-testid="swarm-topology-svg"]', { timeout: 6_000 }).catch(() => {});
    const hunterNode = page.locator('[data-testid="swarm-topology-node-hunter"]').first();
    if (await hunterNode.isVisible().catch(() => false)) {
      await hoverLocatorOrganic(page, hunterNode, { durationMs: 300, dwellMs: 1300 });
    } else {
      const anyNode = page.locator('[data-testid^="swarm-topology-node-"]').first();
      if (await anyNode.isVisible().catch(() => false)) {
        await hoverLocatorOrganic(page, anyNode, { durationMs: 300, dwellMs: 1300 });
      }
    }
    await glideCursor(page, 1380, 845, { durationMs: 300 });
    await sleep(1300);

    await recorder.padToMinDuration(19_500);
    const liveSec = Number(Math.max(19.5, recorder.elapsedMs() / 1000 - 0.12).toFixed(3));
    const clipMeta = await recorder.stop('spot-05-swarm.mp4', { liveSec });

    for (const f of ['spot-05-swarm.mp4', clipMeta.bridges?.first, clipMeta.bridges?.last].filter(Boolean)) {
      const src = path.join(stageDir, f);
      if (fs.existsSync(src)) {
        await fsp.copyFile(src, path.join(CAPTURES_DIR, f));
      }
    }

    const spotManifest = {
      capturedAt: new Date().toISOString(),
      fps: 60,
      viewport: VIEWPORT,
      deviceScale: DEVICE_SCALE,
      theme: DEMO_THEME_CUSTOMIZATIONS.backdrop,
      clip: clipMeta,
    };
    const manifestPath = path.join(CAPTURES_DIR, 'spot-05-manifest.json');
    await fsp.writeFile(manifestPath, JSON.stringify(spotManifest, null, 2), 'utf8');
    console.log(`[spot05:done] Wrote ${manifestPath}`);
  } finally {
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    await session.cleanup?.().catch(() => {});
    if (distServer) {
      distServer.closeAllConnections?.();
      await new Promise((resolve) => distServer.close(() => resolve()));
    }
    if (distSnapshotDir) {
      await fsp.rm(distSnapshotDir, { recursive: true, force: true }).catch(() => {});
    }
    await fsp.rm(binSnapshot.snapshotDir, { recursive: true, force: true }).catch(() => {});
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[spot04:error]', err);
  process.exit(1);
});
