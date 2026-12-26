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
  selectThreadProvider,
  switchWorkModeViaCommandPalette,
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

// Native 1.5x HiDPI capture (2160x1350) for true 1.40x zero-blur zoom headroom & high activeFps
const VIEWPORT = { width: 1440, height: 900 };
const DEVICE_SCALE = 1.5;
const VIDEO_MAX_WIDTH = 2160;
const VIDEO_MAX_HEIGHT = 1350;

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

const SPOT_03_SCENARIO = {
  defaultRule: {
    steps: [
      {
        delayMs: 240,
        streamWords:
          'Verified annual checkout ($468.00) and duplicate webhook replay in the embedded browser: **Idempotency Guard Passed · 0 Duplicate Charges**.',
        wordDelayMs: 34,
      },
    ],
  },
  rules: [
    {
      promptIncludes: 'Test annual checkout and duplicate webhook replay',
      steps: [
        {
          delayMs: 650,
          thoughtDelta:
            'Opening Meridian Pay Billing & Checkout Studio in the wide RightDock browser to test annual checkout and duplicate webhook replay...',
        },
        {
          delayMs: 110,
          streamWords:
            'Opening **Meridian Pay** in the embedded browser to run annual checkout and replay verification…\n\n',
          wordDelayMs: 34,
        },
        {
          toolCall: {
            id: 'acp-spot3-open',
            name: 'kite_browser',
            title: 'Browser · open Meridian Pay Studio',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'open', url: 'http://127.0.0.1/', width: 700, height: 760 },
          },
        },
        {
          delayMs: 420,
          toolCall: {
            id: 'acp-spot3-open',
            name: 'kite_browser',
            title: 'Browser · open Meridian Pay Studio',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'open', url: 'http://127.0.0.1/', width: 700, height: 760 },
            output: 'Loaded Meridian Pay · 700x760 · 0 console errors',
          },
        },
        {
          toolCall: {
            id: 'acp-spot3-annual',
            name: 'kite_browser',
            title: 'Browser · click #billing-annual-btn',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'click', selector: '#billing-annual-btn' },
          },
        },
        {
          delayMs: 560,
          toolCall: {
            id: 'acp-spot3-annual',
            name: 'kite_browser',
            title: 'Browser · click #billing-annual-btn',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'click', selector: '#billing-annual-btn' },
            output: 'Switched to Annual ($39/mo · $468/yr)',
          },
        },
        {
          toolCall: {
            id: 'acp-spot3-fill',
            name: 'kite_browser',
            title: 'Browser · fill #customer-email "qa@meridian.dev"',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'fill', selector: '#customer-email', value: 'qa@meridian.dev' },
          },
        },
        {
          delayMs: 560,
          toolCall: {
            id: 'acp-spot3-fill',
            name: 'kite_browser',
            title: 'Browser · fill #customer-email "qa@meridian.dev"',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'fill', selector: '#customer-email', value: 'qa@meridian.dev' },
            output: 'Filled qa@meridian.dev',
          },
        },
        {
          toolCall: {
            id: 'acp-spot3-checkout',
            name: 'kite_browser',
            title: 'Browser · click #checkout-submit-btn',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'click', selector: '#checkout-submit-btn' },
          },
        },
        {
          delayMs: 620,
          toolCall: {
            id: 'acp-spot3-checkout',
            name: 'kite_browser',
            title: 'Browser · click #checkout-submit-btn',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'click', selector: '#checkout-submit-btn' },
            output: '201 Created · Order #MRD-8421 · Paid $468.00',
          },
        },
        {
          toolCall: {
            id: 'acp-spot3-replay',
            name: 'kite_browser',
            title: 'Browser · click #replay-webhook-btn',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'click', selector: '#replay-webhook-btn' },
          },
        },
        {
          delayMs: 620,
          toolCall: {
            id: 'acp-spot3-replay',
            name: 'kite_browser',
            title: 'Browser · click #replay-webhook-btn',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'click', selector: '#replay-webhook-btn' },
            output: '200 OK · Deduplicated · 0 Duplicate Charges',
          },
        },
        {
          delayMs: 220,
          streamWords:
            'Verified Meridian Pay in the embedded browser: Annual checkout committed **Order #MRD-8421 ($468.00)** and duplicate webhook replay returned **200 OK · Deduplicated** with **0 Duplicate Charges**.',
          wordDelayMs: 34,
        },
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
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot03-rec-'));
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
  await switchWorkModeViaCommandPalette(page, 'chat');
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
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot03-dist-'));
  await fsp.cp(distDir, snapshotDir, { recursive: true });
  return snapshotDir;
}

async function createIsolatedBinarySnapshot(sourceBin) {
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot03-bin-'));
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

const QA_CONSOLE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Meridian Pay — Billing & Checkout Studio</title>
    <style>
      :root {
        --bg: #090b10;
        --panel: #10141d;
        --panel-2: #141925;
        --border: rgba(255, 255, 255, 0.09);
        --text: #f3f6fc;
        --muted: #8b96ab;
        --accent: #58a6ff;
        --amber: #e2b870;
        --green: #4ade80;
        --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        padding: 0;
        background: radial-gradient(120% 90% at 15% 0%, #131b2b 0%, var(--bg) 58%);
        color: var(--text);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
        font-size: 13px;
        line-height: 1.45;
        min-height: 100vh;
      }
      .studio {
        max-width: 700px;
        margin: 0 auto;
        padding: 16px 18px 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 14px;
        background: rgba(16, 20, 29, 0.92);
        border: 1px solid var(--border);
        border-radius: 12px;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 9px;
      }
      .brand-mark {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%);
        display: grid;
        place-items: center;
        box-shadow: 0 2px 10px rgba(59, 130, 246, 0.35);
      }
      .brand-name { font-weight: 700; font-size: 14px; letter-spacing: -0.02em; }
      .brand-sub { font-size: 11px; color: var(--muted); }
      .nav-pills { display: flex; align-items: center; gap: 6px; }
      .nav-pill {
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--muted);
        border: 1px solid transparent;
      }
      .nav-pill.active {
        color: var(--text);
        background: rgba(88, 166, 255, 0.14);
        border-color: rgba(88, 166, 255, 0.32);
      }
      .env-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 9px;
        border-radius: 999px;
        font-family: var(--mono);
        font-size: 10.5px;
        color: var(--green);
        background: rgba(74, 222, 128, 0.11);
        border: 1px solid rgba(74, 222, 128, 0.28);
        white-space: nowrap;
      }
      .dot { width: 6px; height: 6px; border-radius: 999px; background: var(--green); }

      .grid {
        display: grid;
        grid-template-columns: 0.94fr 1.16fr;
        gap: 14px;
        align-items: start;
      }
      .card {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .card-title {
        font-size: 11.5px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--muted);
      }
      .status-pill {
        font-family: var(--mono);
        font-size: 11px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 999px;
        color: var(--amber);
        background: rgba(226, 184, 112, 0.12);
        border: 1px solid rgba(226, 184, 112, 0.3);
      }
      .status-pill.paid {
        color: var(--green);
        background: rgba(74, 222, 128, 0.14);
        border-color: rgba(74, 222, 128, 0.4);
      }
      .cycle-switch {
        display: grid;
        grid-template-columns: 1fr 1.35fr;
        gap: 4px;
        padding: 4px;
        background: #0a0d14;
        border: 1px solid var(--border);
        border-radius: 9px;
      }
      .cycle-btn {
        height: 28px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--muted);
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: background 140ms ease, color 140ms ease;
      }
      .cycle-btn.active {
        background: #1a2335;
        color: #ffffff;
        box-shadow: inset 0 0 0 1px rgba(88, 166, 255, 0.38);
      }
      .plan-box {
        padding: 12px;
        border-radius: 10px;
        background: var(--panel-2);
        border: 1px solid rgba(255, 255, 255, 0.07);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .plan-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .plan-name { font-weight: 600; font-size: 13.5px; }
      .save-pill {
        font-family: var(--mono);
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        color: var(--green);
        background: rgba(74, 222, 128, 0.12);
        border: 1px solid rgba(74, 222, 128, 0.32);
        display: none;
      }
      .save-pill.visible { display: inline-block; }
      .plan-price {
        font-size: 20px;
        font-weight: 700;
        letter-spacing: -0.02em;
        font-family: var(--mono);
      }
      .plan-sub { font-size: 11.5px; color: var(--muted); }
      .line-items {
        display: flex;
        flex-direction: column;
        gap: 7px;
        padding-top: 6px;
        border-top: 1px solid var(--border);
      }
      .line-row {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: var(--muted);
      }
      .line-row strong {
        color: var(--text);
        font-family: var(--mono);
        font-weight: 600;
      }
      .line-row.total {
        padding-top: 7px;
        border-top: 1px dashed var(--border);
        font-size: 13px;
        color: var(--text);
        font-weight: 600;
      }

      label {
        display: block;
        font-size: 11px;
        font-weight: 600;
        color: #9ba6bc;
        margin-bottom: 5px;
      }
      input#customer-email {
        width: 100%;
        height: 34px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #080b11;
        color: var(--text);
        font-family: var(--mono);
        font-size: 12.5px;
      }
      input#customer-email:focus {
        outline: none;
        border-color: var(--accent);
        box-shadow: 0 0 0 2px rgba(88, 166, 255, 0.18);
      }
      .card-display {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 9px 11px;
        border-radius: 8px;
        background: #0b0e15;
        border: 1px solid rgba(255, 255, 255, 0.08);
        font-family: var(--mono);
        font-size: 12px;
        color: #d4deef;
      }
      .card-brand {
        font-size: 10.5px;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 4px;
        background: rgba(88, 166, 255, 0.14);
        color: var(--accent);
      }
      .btn-stack { display: flex; flex-direction: column; gap: 8px; }
      button.primary-btn {
        width: 100%;
        height: 35px;
        border-radius: 8px;
        border: 1px solid rgba(92, 143, 255, 0.6);
        background: linear-gradient(180deg, #2d63eb 0%, #214bc2 100%);
        color: #ffffff;
        font-weight: 600;
        font-size: 12.5px;
        cursor: pointer;
      }
      button.secondary-btn {
        width: 100%;
        height: 33px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #151b28;
        color: #e2e8f0;
        font-weight: 600;
        font-size: 12px;
        cursor: pointer;
      }
      button.secondary-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .qa-banner {
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid rgba(226, 184, 112, 0.3);
        background: rgba(226, 184, 112, 0.08);
      }
      .qa-banner.paid {
        border-color: rgba(88, 166, 255, 0.4);
        background: rgba(88, 166, 255, 0.1);
      }
      .qa-banner.verified {
        border-color: rgba(74, 222, 128, 0.52);
        background: rgba(74, 222, 128, 0.13);
      }
      .qa-banner-title {
        font-family: var(--mono);
        font-weight: 700;
        font-size: 11px;
        color: var(--amber);
      }
      .qa-banner.paid .qa-banner-title { color: #7cc0ff; }
      .qa-banner.verified .qa-banner-title { color: var(--green); }
      .qa-banner-sub {
        font-size: 11.5px;
        color: #b7c3d8;
        margin-top: 2px;
      }
      .log-card {
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .log-table {
        width: 100%;
        border-collapse: collapse;
        font-family: var(--mono);
        font-size: 11.5px;
      }
      .log-table th {
        text-align: left;
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--muted);
        padding: 0 6px 6px;
        border-bottom: 1px solid var(--border);
      }
      .log-table td {
        padding: 7px 6px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.05);
        color: #d6e0f0;
      }
      .log-table tr:last-child td { border-bottom: 0; }
      .http-badge {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 600;
        background: rgba(74, 222, 128, 0.12);
        border: 1px solid rgba(74, 222, 128, 0.3);
        color: var(--green);
      }
      .delta-zero { color: var(--green); font-weight: 700; }
    </style>
  </head>
  <body>
    <div class="studio">
      <div class="topbar">
        <div class="brand">
          <div class="brand-mark">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M3 12L8 3L13 12H9.8L8 8.6L6.2 12H3Z" fill="#ffffff"/>
            </svg>
          </div>
          <div>
            <div class="brand-name">Meridian Pay</div>
            <div class="brand-sub">Billing & Checkout Studio</div>
          </div>
        </div>
        <div class="nav-pills">
          <span class="nav-pill active">Checkout</span>
          <span class="nav-pill">Webhooks</span>
          <span class="nav-pill">Sandbox</span>
        </div>
        <span class="env-badge"><span class="dot"></span>0 console errors</span>
      </div>

      <div class="grid">
        <div class="card">
          <div class="card-head">
            <span class="card-title">Subscription & Order Summary</span>
            <span id="order-status-badge" class="status-pill">Draft</span>
          </div>

          <div class="cycle-switch" role="group" aria-label="Billing cycle">
            <button id="billing-monthly-btn" type="button" class="cycle-btn active">Monthly</button>
            <button id="billing-annual-btn" type="button" class="cycle-btn">Annual · Save 20%</button>
          </div>

          <div class="plan-box">
            <div class="plan-top">
              <span class="plan-name">Pro Workspace</span>
              <span id="annual-save-pill" class="save-pill">Save $120/yr</span>
            </div>
            <div id="plan-price" class="plan-price">$49/mo</div>
            <div id="plan-sub" class="plan-sub">Billed monthly · 10 seats included</div>
          </div>

          <div class="line-items">
            <div class="line-row"><span>Subtotal</span><strong id="subtotal-val">$49.00</strong></div>
            <div class="line-row"><span>Tax (Sandbox)</span><strong>$0.00</strong></div>
            <div class="line-row total"><span>Total due today</span><strong id="total-val">$49.00</strong></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="card-title">Checkout & Idempotency Verification</span>
          </div>

          <div>
            <label for="customer-email">Customer Email</label>
            <input id="customer-email" type="email" aria-label="Customer Email" placeholder="qa@company.dev" value="" />
          </div>

          <div>
            <label>Test Payment Method</label>
            <div class="card-display">
              <span>•••• •••• •••• 4242 · 08/29</span>
              <span class="card-brand">VISA TEST</span>
            </div>
          </div>

          <div class="btn-stack">
            <button id="checkout-submit-btn" type="button" class="primary-btn">Complete Test Checkout</button>
            <button id="replay-webhook-btn" type="button" class="secondary-btn" disabled>Replay Duplicate Webhook</button>
          </div>

          <div id="qa-result-banner" class="qa-banner">
            <div id="qa-result-title" class="qa-banner-title">Ready · Key idem_mrd_8421 armed</div>
            <div id="qa-result-sub" class="qa-banner-sub">Switch billing cycle and complete checkout to test replay safety</div>
          </div>
        </div>
      </div>

      <div class="log-card">
        <div class="card-head">
          <span class="card-title">Webhook Delivery Log</span>
          <span class="brand-sub">300s TTL · 256-slot bounded queue</span>
        </div>
        <table class="log-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Endpoint</th>
              <th>HTTP Status</th>
              <th>Charge Delta</th>
            </tr>
          </thead>
          <tbody id="webhook-log-body">
            <tr>
              <td>--:--:--</td>
              <td>GET /v1/checkout/session</td>
              <td><span class="http-badge">200 Ready</span></td>
              <td>$0.00</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <script>
      let billingCycle = 'monthly';
      let orderPaid = false;

      const monthlyBtn = document.getElementById('billing-monthly-btn');
      const annualBtn = document.getElementById('billing-annual-btn');
      const savePill = document.getElementById('annual-save-pill');
      const planPrice = document.getElementById('plan-price');
      const planSub = document.getElementById('plan-sub');
      const subtotalVal = document.getElementById('subtotal-val');
      const totalVal = document.getElementById('total-val');
      const orderBadge = document.getElementById('order-status-badge');
      const checkoutBtn = document.getElementById('checkout-submit-btn');
      const replayBtn = document.getElementById('replay-webhook-btn');
      const banner = document.getElementById('qa-result-banner');
      const bannerTitle = document.getElementById('qa-result-title');
      const bannerSub = document.getElementById('qa-result-sub');
      const logBody = document.getElementById('webhook-log-body');

      function nowStamp() {
        const d = new Date();
        return d.toTimeString().slice(0, 8);
      }

      function applyCycle(cycle) {
        billingCycle = cycle;
        if (cycle === 'annual') {
          monthlyBtn.classList.remove('active');
          annualBtn.classList.add('active');
          savePill.classList.add('visible');
          planPrice.textContent = '$39/mo · $468/yr';
          planSub.textContent = 'Billed annually · 20% discount applied';
          subtotalVal.textContent = '$468.00';
          totalVal.textContent = '$468.00';
        } else {
          annualBtn.classList.remove('active');
          monthlyBtn.classList.add('active');
          savePill.classList.remove('visible');
          planPrice.textContent = '$49/mo';
          planSub.textContent = 'Billed monthly · 10 seats included';
          subtotalVal.textContent = '$49.00';
          totalVal.textContent = '$49.00';
        }
      }

      monthlyBtn.addEventListener('click', () => applyCycle('monthly'));
      annualBtn.addEventListener('click', () => applyCycle('annual'));

      checkoutBtn.addEventListener('click', () => {
        const email = document.getElementById('customer-email').value.trim() || 'qa@meridian.dev';
        const amount = billingCycle === 'annual' ? '$468.00' : '$49.00';
        orderPaid = true;
        orderBadge.textContent = 'Paid #MRD-8421';
        orderBadge.classList.add('paid');
        replayBtn.disabled = false;
        banner.classList.remove('verified');
        banner.classList.add('paid');
        bannerTitle.textContent = 'Order #MRD-8421 · Paid ' + amount;
        bannerSub.textContent = 'Receipt issued to ' + email + ' · Ready for duplicate webhook replay';

        const tr = document.createElement('tr');
        tr.innerHTML =
          '<td>' + nowStamp() + '</td>' +
          '<td>POST /v1/checkout/confirm</td>' +
          '<td><span class="http-badge">201 Created</span></td>' +
          '<td>' + amount + '</td>';
        logBody.prepend(tr);
      });

      replayBtn.addEventListener('click', () => {
        if (!orderPaid) return;
        banner.classList.remove('paid');
        banner.classList.add('verified');
        bannerTitle.textContent = 'Idempotency Guard Passed · 0 Duplicate Charges';
        bannerSub.textContent = 'Duplicate event wh_evt_mrd_8421 deduplicated inside 300s TTL · 0 console errors';

        const tr = document.createElement('tr');
        tr.innerHTML =
          '<td>' + nowStamp() + '</td>' +
          '<td>POST /v1/webhooks/replay</td>' +
          '<td><span class="http-badge">200 OK · Deduplicated</span></td>' +
          '<td class="delta-zero">$0.00</td>';
        logBody.prepend(tr);
      });
    </script>
  </body>
</html>`;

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

  const qaServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(QA_CONSOLE_HTML);
  });
  await new Promise((resolve, reject) => {
    qaServer.once('error', reject);
    qaServer.listen(0, '127.0.0.1', () => resolve());
  });
  const qaPort = qaServer.address().port;
  const qaUrl = `http://127.0.0.1:${qaPort}/`;
  console.log(`[spot03:server] Webhook QA Console listening on ${qaUrl}`);

  console.log('Launching isolated Kite Code desktop instance over CDP for Spot 3 (Browser QA)...');
  const session = await launchIsolatedDesktop({
    runId: `spot03-${Date.now()}`,
    bootTimeoutMs: 75_000,
    extraPathDirs: [binDir],
    showWindow: false,
    setupSandbox: async (sandbox) => {
      await prepareFakeDriverSandbox(sandbox, SPOT_03_SCENARIO);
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
  const stageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-spot03-stage-'));
  const recorder = new CdpVideoRecorder(page, cdp, stageDir);
  let openedSurfaceId = null;
  let mirroredCount = 0;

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
    await page
      .evaluate(async () => {
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (typeof invoke === 'function') {
          await invoke('update_browser_policy', {
            request: {
              autoAllowDiscoveredLoopback: true,
              jsEvalPolicy: 'allow',
              addAllowRule: '127.0.0.1',
              allowJsEvalDomain: '127.0.0.1',
            },
          }).catch(() => {});
          await invoke('update_browser_policy', {
            request: {
              addAllowRule: 'localhost',
              allowJsEvalDomain: 'localhost',
            },
          }).catch(() => {});
        }
      })
      .catch(() => {});

    await enterKiteCoreThread(page, 'Gemini 4 Neon');

    // Pre-size RightDock to ~720px wide (50% of 1440px viewport) before recording starts
    const preDockToggle = page.locator('[data-testid="side-panel-toggle"]').first();
    if (await preDockToggle.isVisible().catch(() => false)) {
      await preDockToggle.click();
      const grip = page.locator('.app-browser-sidebar__grip').first();
      await grip.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      const gripBox = await grip.boundingBox().catch(() => null);
      if (gripBox) {
        await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(710, gripBox.y + gripBox.height / 2, { steps: 12 });
        await page.mouse.up();
        await sleep(160);
      }
      await closeRightDockIfOpen(page);
    }

    const composer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    const composerBox = await composer.boundingBox();
    await placeCursorSilently(page, (composerBox?.x ?? 520) + 120, (composerBox?.y ?? 790) + 22);
    await sleep(220);

    await recorder.start('spot-03-browser-qa');
    await sleep(100);

    await clickLocatorOrganic(page, composer, recorder, {
      durationMs: 200,
      hoverDwellMs: 60,
      settleAfterMs: 60,
    });

    console.log(`[spot03:beforeType] elapsed=${recorder.elapsedMs()}ms`);
    await typeHuman(
      page,
      'Test annual checkout and duplicate webhook replay',
      recorder,
      { msPerChar: 21 },
    );
    console.log(`[spot03:afterType] elapsed=${recorder.elapsedMs()}ms`);

    // Crisp Linear pause before clicking Send
    await sleep(200);

    const sendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
    recorder.markEnter();
    await clickLocatorOrganic(page, sendBtn, recorder, {
      durationMs: 180,
      hoverDwellMs: 45,
      settleAfterMs: 45,
    });
    console.log(`[spot03:afterSend] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 620, 460, { durationMs: 220 });

    // Wait for agent thought + announcement before opening embedded browser
    await page.waitForFunction(
      () => {
        const text = document.querySelector('.chat-surface--thread')?.textContent || '';
        return text.includes('Opening Meridian Pay');
      },
      null,
      { timeout: 15_000 },
    );
    await sleep(220);

    const activeThreadId = await page
      .evaluate(async () => {
        const selectedRow = document.querySelector('.chat-thread-row--selected[data-thread-id]');
        if (selectedRow?.getAttribute('data-thread-id')) return selectedRow.getAttribute('data-thread-id');
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (typeof invoke !== 'function') return 'spot03-browser-thread';
        const res = await invoke('list_chat_summaries', {}).catch(() => null);
        const summaries = Array.isArray(res?.summaries) ? res.summaries : [];
        return summaries[0]?.id || 'spot03-browser-thread';
      })
      .catch(() => 'spot03-browser-thread');

    recorder.markCue('browserOpenedSec');
    const openRes = await page.evaluate(
      async ({ url, tid }) => {
        const invoke = window.__TAURI_INTERNALS__?.invoke;
        if (typeof invoke !== 'function') return { ok: false };
        return invoke('browser_agent_action', {
          request: {
            supportedSchemaVersion: 1,
            action: 'open',
            url,
            width: 700,
            height: 760,
            mobile: false,
            waitUntil: 'load',
            includeSnapshot: true,
            mode: 'auto',
            threadId: tid,
            sessionId: 'spot03-browser-sess',
          },
        });
      },
      { url: qaUrl, tid: activeThreadId },
    );
    openedSurfaceId = openRes?.surfaceId || null;
    console.log(
      `[spot03:open] surfaceId=${openedSurfaceId} ok=${openRes?.ok} elapsed=${recorder.elapsedMs()}ms err=${openRes?.error || 'none'}`,
    );
    if (!openRes?.ok || !openedSurfaceId) {
      throw new Error(`Spot 03 browser open failed: ${JSON.stringify(openRes)}`);
    }

    // Keep BrowserCostStrip 100% collapsed so browser viewport gets maximum vertical room
    await page
      .waitForFunction(
        () => {
          const el = document.querySelector('.browser-runtime__anchor');
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 300 && r.height > 300;
        },
        null,
        { timeout: 6_000 },
      )
      .catch(() => {});
    await sleep(250);

    let loggedMirrorDims = false;
    let mirrorInFlight = false;
    let mirrorInterval = null;
    const mirrorChildFrame = async () => {
      if (!openedSurfaceId || mirrorInFlight) return false;
      mirrorInFlight = true;
      try {
        const info = await page
          .evaluate(async (sid) => {
            const invoke = window.__TAURI_INTERNALS__?.invoke;
            if (typeof invoke !== 'function') return { ok: false };
            const shot = await invoke('capture_browser_surface_screenshot', {
              request: {
                supportedSchemaVersion: 1,
                surfaceId: sid,
                format: 'jpeg',
                quality: 86,
                recordCost: false,
                maxEdge: 1100,
                preserveOverlay: true,
              },
            }).catch(() => null);
            if (!shot?.ok || !shot?.dataBase64) return { ok: false };
            const anchor = document.querySelector('.browser-runtime__anchor');
            if (!anchor) return { ok: false };
            const ar = anchor.getBoundingClientRect();
            const dataUrl = `data:image/jpeg;base64,${shot.dataBase64}`;
            const pre = new Image();
            pre.src = dataUrl;
            try {
              await pre.decode();
            } catch {
              return { ok: false };
            }
            const nw = pre.naturalWidth || 0;
            const nh = pre.naturalHeight || 0;
            const expectedAspect = ar.width > 0 && ar.height > 0 ? ar.width / ar.height : 0.92;
            const actualAspect = nh > 0 ? nw / nh : 0;
            if (nw < 360 || nh < 360 || Math.abs(actualAspect - expectedAspect) > 0.25) {
              return { ok: false, rejected: true, nw, nh, aw: Math.round(ar.width), ah: Math.round(ar.height) };
            }
            let img = document.getElementById('kite-v9-browser-mirror');
            if (!img) {
              img = document.createElement('img');
              img.id = 'kite-v9-browser-mirror';
              img.style.cssText =
                'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:top center;display:block;pointer-events:none;z-index:5;background:#090b10;';
              anchor.appendChild(img);
            }
            img.src = dataUrl;
            return {
              ok: true,
              nw,
              nh,
              aw: Math.round(ar.width),
              ah: Math.round(ar.height),
            };
          }, openedSurfaceId)
          .catch(() => ({ ok: false }));
        if (info?.ok) {
          mirroredCount += 1;
          if (!loggedMirrorDims && info.nw > 0) {
            loggedMirrorDims = true;
            console.log(`[spot03:mirror] natural=${info.nw}x${info.nh} anchor=${info.aw}x${info.ah}`);
          }
          return true;
        }
        if (info?.rejected) {
          console.log(`[spot03:mirror] skipped transient frame ${info.nw}x${info.nh} (anchor=${info.aw}x${info.ah})`);
        }
        return false;
      } finally {
        mirrorInFlight = false;
      }
    };

    const browserAct = async (step) => {
      return page.evaluate(
        async ({ sid, st }) => {
          return window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'act',
              surfaceId: sid,
              sessionId: 'spot03-browser-sess',
              step: st,
            },
          });
        },
        { sid: openedSurfaceId, st: step },
      );
    };

    // Initial real agent hover on #billing-annual-btn BEFORE mirroring first frame (eliminates 2x2 DirectComposition tile)
    await browserAct({ op: 'hover', selector: '#billing-annual-btn' }).catch(() => {});
    await sleep(220);
    await mirrorChildFrame();

    // Start continuous ~7fps live mirroring while browser is active
    mirrorInterval = setInterval(() => {
      mirrorChildFrame().catch(() => {});
    }, 140);

    const waitForThreadToolText = async (snippet, timeoutMs = 2_600) => {
      await page
        .waitForFunction(
          (needle) => (document.querySelector('.chat-surface--thread')?.textContent || '').includes(needle),
          snippet,
          { timeout: timeoutMs },
        )
        .catch(() => {});
    };

    try {
      // Lock each live DOM action strictly behind its matching left-thread `kite_browser` tool call!
      await waitForThreadToolText('click #billing-annual-btn');

      // 1. Click Annual · Save 20%
      recorder.markCue('browserActionSec');
      const annualRes = await browserAct({ op: 'click', selector: '#billing-annual-btn' });
      console.log(`[spot03:annual] ok=${annualRes?.ok} elapsed=${recorder.elapsedMs()}ms`);
      if (!annualRes?.ok) throw new Error(`Spot 03 annual click failed: ${JSON.stringify(annualRes)}`);
      await sleep(110);
      await mirrorChildFrame();

      // 2. Wait for left thread fill tool call -> Hover + Fill #customer-email
      await waitForThreadToolText('fill #customer-email');
      await browserAct({ op: 'hover', selector: '#customer-email' }).catch(() => {});
      await sleep(90);
      const fillRes = await browserAct({ op: 'fill', selector: '#customer-email', value: 'qa@meridian.dev' });
      console.log(`[spot03:fill] ok=${fillRes?.ok} elapsed=${recorder.elapsedMs()}ms`);
      if (!fillRes?.ok) throw new Error(`Spot 03 fill failed: ${JSON.stringify(fillRes)}`);
      await sleep(110);
      await mirrorChildFrame();

      // 3. Wait for left thread checkout tool call -> Hover + Click Complete Test Checkout
      await waitForThreadToolText('click #checkout-submit-btn');
      await browserAct({ op: 'hover', selector: '#checkout-submit-btn' }).catch(() => {});
      await sleep(90);
      const checkoutRes = await browserAct({ op: 'click', selector: '#checkout-submit-btn' });
      console.log(`[spot03:checkout] ok=${checkoutRes?.ok} elapsed=${recorder.elapsedMs()}ms`);
      if (!checkoutRes?.ok) throw new Error(`Spot 03 checkout click failed: ${JSON.stringify(checkoutRes)}`);
      await sleep(110);
      await mirrorChildFrame();

      // 4. Wait for left thread replay tool call -> Hover + Click Replay Duplicate Webhook
      await waitForThreadToolText('click #replay-webhook-btn');
      await browserAct({ op: 'hover', selector: '#replay-webhook-btn' }).catch(() => {});
      await sleep(90);
      const replayRes = await browserAct({ op: 'click', selector: '#replay-webhook-btn' });
      console.log(`[spot03:replay] ok=${replayRes?.ok} elapsed=${recorder.elapsedMs()}ms`);
      if (!replayRes?.ok) throw new Error(`Spot 03 replay click failed: ${JSON.stringify(replayRes)}`);
      await sleep(120);
      await mirrorChildFrame();

      const assertRes = await browserAct({
        op: 'assert_text',
        selector: '#qa-result-title',
        text: 'Idempotency Guard Passed · 0 Duplicate Charges',
      });
      console.log(`[spot03:assert] ok=${assertRes?.ok} err=${assertRes?.error || 'none'}`);
      if (!assertRes?.ok) throw new Error(`Spot 03 assert_text failed: ${JSON.stringify(assertRes)}`);

      await page.evaluate(async (sid) => {
        await window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
          request: {
            supportedSchemaVersion: 1,
            action: 'snapshot',
            surfaceId: sid,
            sessionId: 'spot03-browser-sess',
            mode: 'auto',
          },
        });
      }, openedSurfaceId);

      await page.evaluate(
        async ({ sid, tid }) => {
          await window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'resume',
              surfaceId: sid,
              threadId: tid,
              sessionId: 'spot03-browser-sess',
            },
          });
        },
        { sid: openedSurfaceId, tid: activeThreadId },
      );

      // Wait for assistant summary to finish streaming calmly
      await page
        .waitForFunction(
          () =>
            Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
              (el.textContent || '').includes('0 Duplicate Charges'),
            ),
          null,
          { timeout: 15_000 },
        )
        .catch(() => {});
      await mirrorChildFrame();
      console.log(`[spot03:afterDone] elapsed=${recorder.elapsedMs()}ms mirroredFrames=${mirroredCount}`);

      await glideCursor(page, 1380, 845, { durationMs: 220 });
      await sleep(650);
      await recorder.padToMinDuration(10_200);
      await mirrorChildFrame();
    } finally {
      if (mirrorInterval) {
        clearInterval(mirrorInterval);
        mirrorInterval = null;
      }
    }
    const liveSec = Number(Math.max(9.5, recorder.elapsedMs() / 1000 - 0.12).toFixed(3));
    const clipMeta = await recorder.stop('spot-03-browser-qa.mp4', { liveSec });

    for (const f of ['spot-03-browser-qa.mp4', clipMeta.bridges?.first, clipMeta.bridges?.last].filter(Boolean)) {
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
    const manifestPath = path.join(CAPTURES_DIR, 'spot-03-manifest.json');
    await fsp.writeFile(manifestPath, JSON.stringify(spotManifest, null, 2), 'utf8');
    console.log(`[spot03:done] Wrote ${manifestPath}`);
  } finally {
    if (openedSurfaceId) {
      await page
        .evaluate(async (sid) => {
          await window.__TAURI_INTERNALS__?.invoke('close_browser_surface', {
            surfaceId: sid,
          });
        }, openedSurfaceId)
        .catch(() => {});
    }
    qaServer.closeAllConnections?.();
    await new Promise((resolve) => qaServer.close(() => resolve()));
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
  console.error('[spot03:error]', err);
  process.exit(1);
});
