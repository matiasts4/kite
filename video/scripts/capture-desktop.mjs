import fs from 'node:fs';
import fsp from 'node:fs/promises';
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

const VIEWPORT = { width: 1440, height: 900 };

/**
 * Claro de Luna (`lunar-eclipse`) desktop theme preset with 31% background dimming,
 * 5px background blur, and glass surface translucency matching Kite Code Settings.
 */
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
    blur: 20,
    contrast: 50,
  },
  overrides: {
    accent: null,
    surface: null,
    ink: null,
    diffAdded: null,
    diffRemoved: null,
    daltonizedDiffs: false,
    uiFont: null,
    codeFont: null,
  },
};

/**
 * Deterministic Antigravity (`agy`) & Swarm demo scenario with natural human-readable
 * streaming cadence and zero leaked raw fallback prompts.
 */
const DEMO_SCENARIO = {
  defaultRule: {
    steps: [
      { delayMs: 120, textDelta: 'Analyzing `kite-core` workspace state...\n\n' },
      { delayMs: 160, textDelta: 'All checks verified cleanly across active surfaces.' },
    ],
  },
  rules: [
    {
      promptIncludes: 'Audit framed IPC latency',
      steps: [
        {
          delayMs: 220,
          stepIndex: 0,
          thoughtDelta: 'Mapping framed IPC queues and evaluating `kite ctx` stream compression across `kite-core`...',
          state: 'RUNNING',
        },
        {
          delayMs: 360,
          stepIndex: 0,
          thoughtDelta: 'Mapped framed IPC queues (1.2ms p99) and verified `kite ctx` signature index.',
          state: 'COMPLETED',
        },
        {
          delayMs: 420,
          stepIndex: 1,
          toolCall: {
            id: 'agy-tool-ctx-1',
            name: 'Bash',
            state: 'RUNNING',
            parameters: { command: 'kite ctx read src/orchestrator/runtime.ts --mode signatures' },
          },
        },
        {
          delayMs: 360,
          stepIndex: 1,
          toolCall: {
            id: 'agy-tool-ctx-1',
            name: 'Bash',
            state: 'COMPLETED',
            parameters: { command: 'kite ctx read src/orchestrator/runtime.ts --mode signatures' },
            output: '4 signatures extracted · 85.7% tokens saved',
          },
        },
        {
          delayMs: 240,
          stepIndex: 2,
          textDelta: 'Inspecting `kite-core` framed IPC channels and `kite ctx` stream filters...\n\n',
        },
        { delayMs: 240, stepIndex: 2, textDelta: '### Verification Snapshot\n' },
        {
          delayMs: 230,
          stepIndex: 2,
          textDelta: '- **Core Daemon**: Framed pipe round-trip `1.2ms` p99 across active panes.\n',
        },
        {
          delayMs: 240,
          stepIndex: 2,
          textDelta: '- **Context Engine**: `kite ctx` compacted test logs by **85.7%** while preserving 100% of error lines.\n',
        },
        {
          delayMs: 240,
          stepIndex: 2,
          textDelta: '- **Workspace Diffs**: Unstaged changes in `src/ctx/crusher.rs` and `src/orchestrator/swarm.ts` ready for review.',
        },
      ],
    },
    {
      promptIncludes: '[Swarm Coordinator Wakeup',
      steps: [
        { delayMs: 120, textDelta: 'All three Antigravity workers reported passing checks. ' },
        {
          delayMs: 140,
          textDelta: 'Context overhead dropped 85.7% via `kite ctx`, and side-by-side diffs are staged for review.',
        },
      ],
    },
    {
      promptIncludes: 'Audit the parallel dispatch pipeline',
      steps: [
        {
          delayMs: 180,
          textDelta: 'Launching a coordinated 3-agent Swarm on Antigravity across isolated surfaces...\n\n',
        },
        {
          exec: {
            args: ['dispatch', 'swarm', 'title', 'Release Engine v2 Swarm'],
            emitTool: false,
          },
        },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'add',
              '--name',
              'scout',
              '--provider',
              'antigravity',
              '--role',
              'Architecture Scout',
              '--workspace',
              'inherit',
              '--brief',
              'Map ConPTY frame dispatch latency and IPC backpressure boundaries',
            ],
            emitTool: false,
          },
        },
        { delayMs: 420 },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'add',
              '--name',
              'optimizer',
              '--provider',
              'antigravity',
              '--role',
              'Context Optimizer',
              '--workspace',
              'inherit',
              '--brief',
              'Tune kite ctx crusher rules for cargo test and vitest streams',
            ],
            emitTool: false,
          },
        },
        { delayMs: 420 },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'add',
              '--name',
              'verifier',
              '--provider',
              'antigravity',
              '--role',
              'Desktop Verifier',
              '--workspace',
              'inherit',
              '--brief',
              'Run isolated WebView2 CDP checks across Code and Thread modes',
            ],
            emitTool: false,
          },
        },
        { delayMs: 2400 },
        {
          exec: {
            args: ['dispatch', 'swarm', 'status'],
            emitTool: true,
          },
        },
        { delayMs: 160, textDelta: '### Swarm Summary\n' },
        {
          delayMs: 180,
          textDelta: '- **scout**: Framed IPC latency reduced to `< 1.4ms` p99 on native Rust core daemon.\n',
        },
        {
          delayMs: 180,
          textDelta: '- **optimizer**: `kite ctx` compacted test runner output (**85.7% saved**) with zero errors dropped.\n',
        },
        {
          delayMs: 180,
          textDelta: '- **verifier**: All desktop hit-test and layout assertions passed cleanly.\n\nSwarm board synchronized.',
        },
      ],
    },
    {
      promptIncludes: 'Map ConPTY frame dispatch latency',
      steps: [
        { delayMs: 650, textDelta: 'Profiling framed IPC queue depth and ConPTY ring buffers...' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@coordinator Scout complete: p99 IPC dispatch latency 1.4ms across 8 active panes.',
            ],
            allowNonZero: true,
          },
        },
      ],
    },
    {
      promptIncludes: 'Tune kite ctx crusher rules',
      steps: [
        { delayMs: 1250, textDelta: 'Evaluating lossless signatures and test log filters...' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@coordinator Optimizer complete: 85.7% token reduction with 100% failure lines preserved.',
            ],
            allowNonZero: true,
          },
        },
      ],
    },
    {
      promptIncludes: 'Run isolated WebView2 CDP checks',
      steps: [
        { delayMs: 1850, textDelta: 'Verifying native desktop shell hit-testing and diff surfaces...' },
        {
          exec: {
            args: [
              'dispatch',
              'swarm',
              'post',
              '@coordinator Verifier complete: zero layout overlaps, all CDP assertions green.',
            ],
            allowNonZero: true,
          },
        },
      ],
    },
  ],
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function toFfmpegPath(p) {
  return p.replace(/\\/g, '/').replace(/'/g, "'\\''");
}

/**
 * Records silky 60fps MP4 video clips directly from WebView2 over CDP Page.startScreencast
 * and encodes via Remotion's bundled ffmpeg.exe with exact frame timestamps.
 */
class CdpVideoRecorder {
  constructor(page, cdp) {
    this.page = page;
    this.cdp = cdp;
    this.active = null;
  }

  async start(clipName, { format = 'jpeg', quality = 96 } = {}) {
    if (this.active) {
      throw new Error(`Recorder already active for ${this.active.clipName}`);
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), `kite-rec-${clipName}-`));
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

    const initialSnap = await this.cdp.send('Page.captureScreenshot', {
      format,
      quality: format === 'jpeg' ? quality : undefined,
    });
    await writeFrame(initialSnap.data, Date.now(), null);

    const onFrame = (payload) => {
      this.cdp.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
      const metaTs = typeof payload.metadata?.timestamp === 'number' ? payload.metadata.timestamp : null;
      writeFrame(payload.data, Date.now(), metaTs);
    };

    this.cdp.on('Page.screencastFrame', onFrame);
    await this.cdp.send('Page.startScreencast', {
      format,
      quality: format === 'jpeg' ? quality : undefined,
      maxWidth: VIEWPORT.width,
      maxHeight: VIEWPORT.height,
      everyNthFrame: 2,
    });

    this.active = {
      clipName,
      format,
      quality,
      tmpDir,
      frames,
      writeQueue,
      onFrame,
    };
    console.log(`[rec] Started ${clipName}...`);
  }

  async stop(outFileName) {
    const rec = this.active;
    if (!rec) {
      throw new Error('No active recording to stop');
    }
    this.active = null;

    await sleep(180);
    await this.cdp.send('Page.stopScreencast').catch(() => {});
    this.cdp.off('Page.screencastFrame', rec.onFrame);

    const endSnap = await this.cdp.send('Page.captureScreenshot', {
      format: rec.format,
      quality: rec.format === 'jpeg' ? rec.quality : undefined,
    });
    const ext = rec.format === 'jpeg' ? 'jpg' : 'png';
    const endPath = path.join(rec.tmpDir, `frame_${String(rec.frames.length).padStart(5, '0')}.${ext}`);
    rec.frames.push({ filePath: endPath, arrivalMs: Date.now(), metaTs: null });
    rec.writeQueue.push(fsp.writeFile(endPath, Buffer.from(endSnap.data, 'base64')));

    await Promise.all(rec.writeQueue);

    try {
      const concatLines = [];
      for (let i = 0; i < rec.frames.length; i += 1) {
        const cur = rec.frames[i];
        concatLines.push(`file '${toFfmpegPath(cur.filePath)}'`);
        if (i < rec.frames.length - 1) {
          const next = rec.frames[i + 1];
          let dt;
          if (cur.metaTs !== null && next.metaTs !== null) {
            const metaDt = next.metaTs - cur.metaTs;
            dt = metaDt > 0 && metaDt < 5 ? metaDt : (next.arrivalMs - cur.arrivalMs) / 1000;
          } else {
            dt = (next.arrivalMs - cur.arrivalMs) / 1000;
          }
          dt = Math.max(0.016, Math.min(4.0, dt));
          concatLines.push(`duration ${dt.toFixed(4)}`);
        } else {
          concatLines.push('duration 0.4500');
          concatLines.push(`file '${toFfmpegPath(cur.filePath)}'`);
        }
      }

      const framesTxtPath = path.join(rec.tmpDir, 'frames.txt');
      await fsp.writeFile(framesTxtPath, `${concatLines.join('\n')}\n`, 'utf8');

      const outPath = path.join(CAPTURES_DIR, outFileName);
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
          'medium',
          '-crf',
          '14',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          outPath,
        ],
        { maxBuffer: 25 * 1024 * 1024 },
      );

      const { stdout: probeOut } = await execFileAsync(FFPROBE_EXE, [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-show_entries',
        'stream=width,height,r_frame_rate,nb_frames',
        '-of',
        'json',
        outPath,
      ]);
      const probe = JSON.parse(probeOut);
      const durationSec = Number(probe?.format?.duration || 0);
      const stream = probe?.streams?.[0] || {};
      const nbFrames = Number(stream.nb_frames || 0);

      if (!Number.isFinite(durationSec) || durationSec < 6.0 || nbFrames < 360) {
        throw new Error(
          `Clip ${outFileName} failed duration/frame gate: duration=${durationSec}s, nbFrames=${nbFrames}`,
        );
      }

      console.log(
        `[rec] Saved ${outFileName}: ${durationSec.toFixed(2)}s (${nbFrames} frames @ ${stream.r_frame_rate}, raw=${rec.frames.length} snaps)`,
      );

      return {
        file: outFileName,
        durationSec: Number(durationSec.toFixed(3)),
        nbFrames,
        width: stream.width || VIEWPORT.width,
        height: stream.height || VIEWPORT.height,
        rawSnapshots: rec.frames.length,
      };
    } finally {
      await fsp.rm(rec.tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Seeds an isolated git repository with .gitignore excluding .kite/ and crisp,
 * well-formatted Rust & TypeScript diffs so code never wraps inside DiffsView.
 */
async function seedDemoGitWorkspace(workspaceDir) {
  const srcDir = path.join(workspaceDir, 'src');
  await fsp.mkdir(path.join(srcDir, 'orchestrator'), { recursive: true });
  await fsp.mkdir(path.join(srcDir, 'ctx'), { recursive: true });

  await execFileAsync('git', ['init'], { cwd: workspaceDir });
  await execFileAsync('git', ['config', 'user.name', 'Kite Demo'], { cwd: workspaceDir });
  await execFileAsync('git', ['config', 'user.email', 'demo@kitecode.dev'], { cwd: workspaceDir });
  await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: workspaceDir });

  await fsp.writeFile(
    path.join(workspaceDir, '.gitignore'),
    '.kite/\nMicrosoft/\nnode_modules/\ntarget/\n',
    'utf8',
  );

  const initialSwarmTs = [
    'export interface SwarmWorker {',
    '  id: string;',
    '  role: string;',
    "  provider: 'claude' | 'gemini' | 'codex';",
    "  state: 'queued' | 'working' | 'done';",
    '}',
    '',
    'export async function dispatchParallel(workers: SwarmWorker[]) {',
    '  const results = [];',
    '  for (const w of workers) {',
    '    results.push(await runWorker(w));',
    '  }',
    '  return results;',
    '}',
    '',
    'async function runWorker(worker: SwarmWorker) {',
    '  return { id: worker.id, ok: true, ms: 420 };',
    '}',
    '',
  ].join('\n');

  const initialCrusherRs = [
    'pub struct ContextMetrics {',
    '    pub raw_tokens: usize,',
    '    pub kept_tokens: usize,',
    '}',
    '',
    'impl ContextMetrics {',
    '    pub fn savings_pct(&self) -> f32 {',
    '        if self.raw_tokens == 0 {',
    '            return 0.0;',
    '        }',
    '        let used = self.kept_tokens as f32;',
    '        100.0 - (used / self.raw_tokens as f32) * 100.0',
    '    }',
    '}',
    '',
  ].join('\n');

  const runtimeTs = [
    'export interface DispatchEnvelope<T = unknown> {',
    '  id: string;',
    '  channel: string;',
    '  payload: T;',
    '  timestampMs: number;',
    '}',
    '',
    'export interface ChannelMetrics {',
    '  dispatched: number;',
    '  dropped: number;',
    '  p99LatencyMs: number;',
    '}',
    '',
    'export class FramedIpcRouter {',
    '  private readonly handlers = new Map<string, (env: DispatchEnvelope) => Promise<void>>();',
    '  private metrics: ChannelMetrics = { dispatched: 0, dropped: 0, p99LatencyMs: 1.2 };',
    '',
    '  public register<T>(channel: string, handler: (env: DispatchEnvelope<T>) => Promise<void>): void {',
    '    // Wrap handler so heterogeneous payloads route over one framed pipe',
    '    this.handlers.set(channel, handler as (env: DispatchEnvelope) => Promise<void>);',
    '  }',
    '',
    '  public async dispatch(envelope: DispatchEnvelope): Promise<boolean> {',
    '    const handler = this.handlers.get(envelope.channel);',
    '    if (!handler) {',
    '      this.metrics.dropped += 1;',
    '      return false;',
    '    }',
    '    const startedAt = performance.now();',
    '    await handler(envelope);',
    '    const elapsed = performance.now() - startedAt;',
    '    this.metrics.dispatched += 1;',
    '    this.metrics.p99LatencyMs = Math.max(this.metrics.p99LatencyMs * 0.9, elapsed);',
    '    return true;',
    '  }',
    '',
    '  public snapshotMetrics(): ChannelMetrics {',
    '    return { ...this.metrics };',
    '  }',
    '}',
    '',
    'export function buildBackpressureGuard(maxQueueDepth: number) {',
    '  let active = 0;',
    '  return async function withGuard<T>(task: () => Promise<T>): Promise<T> {',
    '    if (active >= maxQueueDepth) {',
    '      throw new Error(`IPC queue limit reached (${maxQueueDepth})`);',
    '    }',
    '    active += 1;',
    '    try {',
    '      return await task();',
    '    } finally {',
    '      active -= 1;',
    '    }',
    '  };',
    '}',
    '',
    'export function summarizeDispatchHealth(metrics: ChannelMetrics): string {',
    '  const ratio = metrics.dispatched === 0 ? 100 : (1 - metrics.dropped / metrics.dispatched) * 100;',
    '  return `dispatched=${metrics.dispatched} ok=${ratio.toFixed(1)}% p99=${metrics.p99LatencyMs.toFixed(2)}ms`;',
    '}',
    '',
  ].join('\n');

  await fsp.writeFile(path.join(srcDir, 'orchestrator', 'swarm.ts'), initialSwarmTs, 'utf8');
  await fsp.writeFile(path.join(srcDir, 'orchestrator', 'runtime.ts'), runtimeTs, 'utf8');
  await fsp.writeFile(path.join(srcDir, 'ctx', 'crusher.rs'), initialCrusherRs, 'utf8');
  await fsp.writeFile(
    path.join(workspaceDir, 'README.md'),
    '# Kite Core\n\nNative multi-model desktop orchestration runtime.\n',
    'utf8',
  );

  await execFileAsync('git', ['add', '.'], { cwd: workspaceDir });
  await execFileAsync('git', ['commit', '-m', 'feat: seed orchestrator and context engine'], {
    cwd: workspaceDir,
  });

  const updatedSwarmTs = [
    'export interface SwarmWorker {',
    '  id: string;',
    '  role: string;',
    "  provider: 'antigravity' | 'claude' | 'gemini' | 'codex';",
    "  workspace: 'inherit' | 'share' | 'branch';",
    "  state: 'queued' | 'working' | 'done';",
    '}',
    '',
    'export async function dispatchParallel(workers: SwarmWorker[]) {',
    '  // Fan out isolated workers concurrently via framed IPC',
    '  return Promise.all(',
    '    workers.map(async (w) => {',
    '      const started = performance.now();',
    '      const res = await runWorker(w);',
    '      const ms = Math.round(performance.now() - started);',
    '      return { ...res, role: w.role, ms };',
    '    }),',
    '  );',
    '}',
    '',
    'async function runWorker(w: SwarmWorker) {',
    '  return { id: w.id, model: w.provider, ok: true, ms: 118 };',
    '}',
    '',
  ].join('\n');

  const updatedCrusherRs = [
    'pub struct ContextMetrics {',
    '    pub raw_tokens: usize,',
    '    pub kept_tokens: usize,',
    '    pub errors_kept: usize,',
    '}',
    '',
    'impl ContextMetrics {',
    '    pub fn savings_pct(&self) -> f32 {',
    '        if self.raw_tokens == 0 {',
    '            return 0.0;',
    '        }',
    '        let saved = self.raw_tokens.saturating_sub(self.kept_tokens);',
    '        (saved as f32 / self.raw_tokens as f32) * 100.0',
    '    }',
    '',
    '    pub fn preserves_failures(&self) -> bool {',
    '        self.errors_kept > 0 || self.kept_tokens <= self.raw_tokens',
    '    }',
    '}',
    '',
  ].join('\n');

  await fsp.writeFile(path.join(srcDir, 'orchestrator', 'swarm.ts'), updatedSwarmTs, 'utf8');
  await fsp.writeFile(path.join(srcDir, 'ctx', 'crusher.rs'), updatedCrusherRs, 'utf8');
}

async function seedIsolatedAppState(sandbox) {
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
      [wsId]: sandbox.workspaceDir,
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

/**
 * Applies Kite's Claro de Luna (`lunar-eclipse`) theme customization in localStorage
 * with 31% background dimming, 5px background blur, and translucent frosted glass surfaces,
 * reloads cleanly, and waits until the wallpaper and CSS glass tokens are active.
 */
async function applyClaroDeLunaTheme(page) {
  await page.evaluate((themePayload) => {
    localStorage.setItem('kite.themeCustomizations', JSON.stringify(themePayload));
    localStorage.setItem('kite.pref.theme', 'dark');
    localStorage.setItem('kite.pref.palette', 'kite-dark');
  }, DEMO_THEME_CUSTOMIZATIONS);

  await page.reload({ waitUntil: 'domcontentloaded' });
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

  // Ensure /wallpapers/lunar-eclipse.jpg is decoded into WebView2 texture memory before recording
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = '/wallpapers/lunar-eclipse.jpg';
      }),
  );
  await sleep(450);
  console.log('[theme] Applied Claro de Luna (lunar-eclipse · dim=31% · blur=5px · translucent glass)');
}

/**
 * Applies clean demo-only presentation hygiene inside the isolated WebView2 capture page:
 * - Hides update notification badges, unread bell badges, toasts, and empty quota placeholder pill
 * - Replaces personal account display name/avatar with clean "Kite" / "K"
 * - Installs a precision vector cursor overlay synced to real Playwright mouse events
 */
async function applyDemoHygiene(page) {
  const closeUpdateBtn = page.locator('button[aria-label="Cerrar panel de actualización"]');
  if (await closeUpdateBtn.isVisible().catch(() => false)) {
    await closeUpdateBtn.click().catch(() => {});
    await page.waitForTimeout(200);
  }

  await page.evaluate(() => {
    if (!document.getElementById('kite-demo-hygiene')) {
      const style = document.createElement('style');
      style.id = 'kite-demo-hygiene';
      style.textContent = `
        [data-agent-updates-badge],
        .notification-bell__badge,
        [data-sileo-toast],
        [data-sileo-viewport] {
          display: none !important;
        }
        .notification-bell--active svg {
          fill: none !important;
        }
        #kite-demo-cursor {
          position: fixed;
          left: -100px;
          top: -100px;
          width: 24px;
          height: 28px;
          pointer-events: none;
          z-index: 2147483647;
          transform-origin: 3px 3px;
          transition: transform 110ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
          filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.72));
          opacity: 0;
        }
        #kite-demo-cursor[data-visible="true"] {
          opacity: 1;
        }
        #kite-demo-cursor[data-down="true"] {
          transform: scale(0.86);
        }
        #kite-demo-ripple {
          position: fixed;
          width: 30px;
          height: 30px;
          margin-left: -15px;
          margin-top: -15px;
          border-radius: 9999px;
          border: 1.5px solid rgba(148, 226, 255, 0.85);
          box-shadow: 0 0 12px rgba(56, 232, 255, 0.38);
          pointer-events: none;
          z-index: 2147483646;
          opacity: 0;
          transform: scale(0.32);
        }
        #kite-demo-ripple.is-pulsing {
          animation: kite-demo-pulse 520ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }
        @keyframes kite-demo-pulse {
          0% { opacity: 0.88; transform: scale(0.32); }
          100% { opacity: 0; transform: scale(2.05); }
        }
      `;
      document.head.appendChild(style);
    }

    const scrubProfile = () => {
      document.querySelectorAll('.account-row__name').forEach((el) => {
        if (el.textContent !== 'Kite') el.textContent = 'Kite';
      });
      document.querySelectorAll('.account-row__avatar').forEach((el) => {
        if (el.textContent !== 'K') el.textContent = 'K';
      });
      document.querySelectorAll('.subscription-quota-container').forEach((el) => {
        const text = (el.textContent || '').trim();
        if (text === 'Quotas' || text === 'Cuotas') {
          el.style.display = 'none';
        }
      });
    };
    scrubProfile();

    if (!window.__kiteDemoObserver) {
      window.__kiteDemoObserver = new MutationObserver(scrubProfile);
      window.__kiteDemoObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }

    if (!document.getElementById('kite-demo-cursor')) {
      const cursor = document.createElement('div');
      cursor.id = 'kite-demo-cursor';
      cursor.innerHTML = `<svg width="24" height="28" viewBox="0 0 24 28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M3 2.5L20.5 14.5L12.4 16.0L16.0 24.2L12.6 25.7L9.0 17.5L3.3 22.1L3 2.5Z" fill="#FFFFFF" stroke="#06080D" stroke-width="2" stroke-linejoin="round"/>
      </svg>`;
      document.body.appendChild(cursor);

      const ripple = document.createElement('div');
      ripple.id = 'kite-demo-ripple';
      document.body.appendChild(ripple);

      window.addEventListener(
        'mousemove',
        (ev) => {
          cursor.style.left = `${ev.clientX}px`;
          cursor.style.top = `${ev.clientY}px`;
          cursor.dataset.visible = ev.clientX < 0 || ev.clientY < 0 ? 'false' : 'true';
        },
        { passive: true },
      );

      window.addEventListener(
        'mousedown',
        (ev) => {
          cursor.dataset.down = 'true';
          ripple.style.left = `${ev.clientX}px`;
          ripple.style.top = `${ev.clientY}px`;
          ripple.classList.remove('is-pulsing');
          void ripple.offsetWidth;
          ripple.classList.add('is-pulsing');
        },
        { passive: true },
      );

      window.addEventListener(
        'mouseup',
        () => {
          cursor.dataset.down = 'false';
        },
        { passive: true },
      );
    }
  });
}

const mousePos = { x: 720, y: 450 };
let bezierFlip = 1;

/**
 * Unhurried human Bézier cursor movement with gentle orthogonal arc, quintic ease-in-out,
 * and automatic distance-calibrated pacing.
 */
async function moveMouseBezier(page, targetX, targetY, { durationMs, arcBias } = {}) {
  const startX = mousePos.x;
  const startY = mousePos.y;
  const dx = targetX - startX;
  const dy = targetY - startY;
  const dist = Math.hypot(dx, dy);

  if (dist < 4) {
    await page.mouse.move(targetX, targetY);
    mousePos.x = targetX;
    mousePos.y = targetY;
    return;
  }

  const effectiveDuration = durationMs ?? clamp(Math.round(460 + dist * 0.45), 480, 860);
  const steps = clamp(Math.round(effectiveDuration / 28), 18, 32);
  const stepDelay = Math.max(18, Math.round(effectiveDuration / steps));

  const dirX = dx / dist;
  const dirY = dy / dist;
  const perpX = -dirY;
  const perpY = dirX;
  bezierFlip = -bezierFlip;
  const arc = (arcBias ?? clamp(dist * 0.14, 16, 78)) * bezierFlip;

  const ctrlX = (startX + targetX) * 0.5 + perpX * arc;
  const ctrlY = (startY + targetY) * 0.5 + perpY * arc;

  for (let i = 1; i <= steps; i += 1) {
    const rawT = i / steps;
    const t =
      rawT < 0.5
        ? 16 * Math.pow(rawT, 5)
        : 1 - Math.pow(-2 * rawT + 2, 5) / 2;
    const inv = 1 - t;
    const nx = inv * inv * startX + 2 * inv * t * ctrlX + t * t * targetX;
    const ny = inv * inv * startY + 2 * inv * t * ctrlY + t * t * targetY;
    await page.mouse.move(nx, ny);
    await sleep(stepDelay);
  }
  mousePos.x = targetX;
  mousePos.y = targetY;
}

async function hoverLocatorBezier(page, locator, { durationMs, hoverDwellMs = 340 } = {}) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error('Target locator has no bounding box for smooth hover');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await moveMouseBezier(page, cx, cy, { durationMs });
  if (hoverDwellMs > 0) {
    await sleep(hoverDwellMs);
  }
  return { x: cx, y: cy, box };
}

async function parkCursorOffscreen(page) {
  await page.mouse.move(-100, -100);
  await page.evaluate(() => {
    const el = document.getElementById('kite-demo-cursor');
    if (el) el.dataset.visible = 'false';
  });
}

async function clickLocatorSmooth(
  page,
  locator,
  { durationMs, hoverDwellMs = 220, settleAfterMs = 420 } = {},
) {
  const { x, y, box } = await hoverLocatorBezier(page, locator, { durationMs, hoverDwellMs });
  await page.mouse.down();
  await sleep(75);
  await page.mouse.up();
  if (settleAfterMs > 0) {
    await sleep(settleAfterMs);
  }
  return { x, y, box };
}

async function smoothWheelScroll(page, totalDeltaY, { steps = 16, stepMs = 36 } = {}) {
  const perStep = totalDeltaY / steps;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, perStep);
    await sleep(stepMs);
  }
}

async function enterKiteCoreThread(page, initialModel = 'Gemini 4 Hydrogen') {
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
    await sleep(340);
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
      await sleep(220);
    }
  }
}

async function openDiffsRightDockTab(page) {
  const tabSelect = page.locator('.side-panel-tab[data-kind="diffs"] button.side-panel-tab__select');
  if (await tabSelect.isVisible().catch(() => false)) {
    await tabSelect.click();
    return true;
  }

  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    if (!(await toggleBtn.isVisible().catch(() => false))) return false;
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }

  if (await tabSelect.isVisible().catch(() => false)) {
    await tabSelect.click();
    return true;
  }

  await newTabBtn.click();
  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const diffsItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Diffs$/ }) })
    .first();
  await diffsItem.click();
  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await tabSelect.getAttribute('aria-selected')) !== 'true') {
    await tabSelect.click();
  }
  return true;
}

async function widenRightDockForDiffs(page, targetWidth = 780) {
  const grip = page.locator('.app-browser-sidebar__grip[aria-label="Resize side panel"]').first();
  const box = await grip.boundingBox();
  if (!box) return;
  const curDock = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="app-browser-sidebar"]');
    return el ? el.getBoundingClientRect().width : 440;
  });
  const deltaLeft = Math.max(0, targetWidth - curDock);
  if (deltaLeft < 40) return;

  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - deltaLeft, startY, { steps: 14 });
  await page.mouse.up();
  await sleep(260);
}

async function measureRects(page) {
  return page.evaluate(() => {
    const pick = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
        nx: Number(((r.x + r.width / 2) / window.innerWidth).toFixed(4)),
        ny: Number(((r.y + r.height / 2) / window.innerHeight).toFixed(4)),
      };
    };

    const root = document.documentElement;
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      theme: {
        backdrop: root.getAttribute('data-backdrop'),
        surfaceGlass: root.getAttribute('data-surface-glass'),
        dimming: root.style.getPropertyValue('--theme-backdrop-dim'),
        blur: root.style.getPropertyValue('--theme-backdrop-blur'),
      },
      workModeToggle: pick('fieldset[aria-label="Work mode"]'),
      sidebar: pick('[data-testid="sidebar"]'),
      rightDock: pick('[data-testid="app-browser-sidebar"]'),
      swarmCard: pick('button.chat-swarm-card'),
      composer: pick('.chat-surface--thread textarea.kite-composer-textarea'),
      modelPicker: pick('div[role="dialog"][aria-label="Select model and provider"]'),
      terminal: pick('canvas.terminal-canvas-surface'),
      agentsHub: pick('section.agents-hub'),
    };
  });
}

async function snapKey(page, filename, manifest) {
  await applyDemoHygiene(page);
  await sleep(180);
  const fullPath = path.join(CAPTURES_DIR, filename);
  await page.screenshot({ path: fullPath, fullPage: false, animations: 'allow' });
  const rects = await measureRects(page);
  manifest.keyframes[filename] = rects;
  console.log(
    `[snap] ${filename} (${rects.viewport.width}x${rects.viewport.height}, backdrop=${rects.theme.backdrop}, dim=${rects.theme.dimming}, blur=${rects.theme.blur})`,
  );
}

async function main() {
  await fsp.mkdir(CAPTURES_DIR, { recursive: true });

  const manifest = {
    capturedAt: new Date().toISOString(),
    viewport: VIEWPORT,
    theme: DEMO_THEME_CUSTOMIZATIONS.backdrop,
    clips: {},
    keyframes: {},
  };

  const desktopBin = resolveDesktopBinary();
  const binDir = path.dirname(desktopBin);
  const kiteCli = path.join(binDir, process.platform === 'win32' ? 'kite.exe' : 'kite');

  console.log('Launching isolated Kite Code native Tauri desktop instance over CDP...');
  const session = await launchIsolatedDesktop({
    runId: `trailer-v3-${Date.now()}`,
    extraPathDirs: [binDir],
    setupSandbox: async (sandbox) => {
      await prepareFakeDriverSandbox(sandbox, DEMO_SCENARIO);
      sandbox.env.KITE_E2E_DRIVER_ENTRY = path.join(__dirname, 'demo-driver.mjs');
      await seedDemoGitWorkspace(sandbox.workspaceDir);
      await seedIsolatedAppState(sandbox);
      if (fs.existsSync(kiteCli)) {
        sandbox.env.KITE_DISPATCH_BIN = kiteCli;
      }
    },
  });

  const { page } = session;
  const cdp = await page.context().newCDPSession(page);
  const recorder = new CdpVideoRecorder(page, cdp);

  try {
    await assertNativeTauriShell(page);
    await waitForBootCoverCleared(page);
    await page.setViewportSize(VIEWPORT);
    await applyClaroDeLunaTheme(page);
    await applyDemoHygiene(page);

    // =========================================================================
    // CLIP 1: Antigravity-Direct Thread -> Gemini 4 Neon -> Live Execution
    // =========================================================================
    await enterKiteCoreThread(page, 'Gemini 4 Hydrogen');
    await parkCursorOffscreen(page);
    await sleep(300);

    await recorder.start('01-antigravity-thread');
    await sleep(850);

    const modelCombo = page
      .locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]')
      .first();
    await clickLocatorSmooth(page, modelCombo, { hoverDwellMs: 240, settleAfterMs: 650 });

    const pickerDialog = page.locator('div[role="dialog"][aria-label="Select model and provider"]');
    await pickerDialog.waitFor({ state: 'visible', timeout: 8_000 });

    // Stay directly on connected Antigravity — browse Gemini 4 Carbon then select Gemini 4 Neon
    const carbonOpt = pickerDialog.locator('[role="option"]', { hasText: 'Gemini 4 Carbon' }).first();
    if (await carbonOpt.isVisible().catch(() => false)) {
      await hoverLocatorBezier(page, carbonOpt, { durationMs: 680, hoverDwellMs: 420 });
    }

    const neonOpt = pickerDialog.locator('[role="option"]', { hasText: 'Gemini 4 Neon' }).first();
    await neonOpt.waitFor({ state: 'visible', timeout: 8_000 });
    await hoverLocatorBezier(page, neonOpt, { durationMs: 560, hoverDwellMs: 320 });
    await snapKey(page, '01b-model-picker-key.png', manifest);

    await page.mouse.down();
    await sleep(75);
    await page.mouse.up();
    await pickerDialog.waitFor({ state: 'hidden', timeout: 5_000 }).catch(async () => {
      await page.keyboard.press('Escape');
    });
    await sleep(520);

    const composer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    await clickLocatorSmooth(page, composer, { hoverDwellMs: 220, settleAfterMs: 260 });
    await page.keyboard.type('Audit framed IPC latency and compact test streams across kite-core', {
      delay: 34,
    });
    await sleep(340);

    const sendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
    await clickLocatorSmooth(page, sendBtn, { hoverDwellMs: 220, settleAfterMs: 220 });

    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('ready for review.'),
        ),
      null,
      { timeout: 25_000 },
    );
    await parkCursorOffscreen(page);
    await sleep(2200);
    await snapKey(page, '01-antigravity-thread-key.png', manifest);
    manifest.clips['01-antigravity-thread.mp4'] = await recorder.stop('01-antigravity-thread.mp4');

    // =========================================================================
    // CLIP 2: Parallel Swarm Coordination (Antigravity) -> Board -> Graph -> Roster
    // =========================================================================
    await closeRightDockIfOpen(page);
    await enterKiteCoreThread(page, 'Gemini 4 Neon');
    await parkCursorOffscreen(page);

    const swarmComposer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    await swarmComposer.fill(
      'Audit the parallel dispatch pipeline, optimize context compaction, and verify desktop parity',
    );
    await sleep(250);

    await recorder.start('02-swarm-live');
    await sleep(850);

    const swarmSendBtn = page
      .locator('.chat-surface--thread button.kite-composer-action-btn--send')
      .first();
    await clickLocatorSmooth(page, swarmSendBtn, { hoverDwellMs: 220, settleAfterMs: 240 });

    const swarmCard = page.locator('button.chat-swarm-card').last();
    await swarmCard.waitFor({ state: 'visible', timeout: 35_000 });
    await sleep(480);
    await clickLocatorSmooth(page, swarmCard, { hoverDwellMs: 240, settleAfterMs: 420 });
    if (!(await page.locator('.app-browser-sidebar__page').isVisible().catch(() => false))) {
      await swarmCard.click();
    }

    await page.waitForFunction(
      () => {
        const dock = document.querySelector('.app-browser-sidebar__page');
        if (!dock) return false;
        const dockText = dock.textContent || '';
        const summaryReady = Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('Swarm board synchronized.'),
        );
        return (
          summaryReady &&
          dockText.includes('Release Engine v2 Swarm') &&
          dockText.includes('scout') &&
          dockText.includes('verifier')
        );
      },
      null,
      { timeout: 50_000 },
    );
    await sleep(2200);

    const activityGraphTab = page.getByRole('tab', { name: /Activity Graph/i });
    if (await activityGraphTab.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, activityGraphTab, { hoverDwellMs: 220, settleAfterMs: 420 });
      await page.waitForSelector('[data-testid="swarm-topology-svg"]', { timeout: 10_000 }).catch(() => {});
      await parkCursorOffscreen(page);
      await sleep(2700);
      await snapKey(page, '02-swarm-live-key.png', manifest);
    }

    const rosterTab = page.getByRole('tab', { name: /Roster/i });
    if (await rosterTab.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, rosterTab, { hoverDwellMs: 220, settleAfterMs: 420 });
      await parkCursorOffscreen(page);
      await sleep(2200);
    }

    manifest.clips['02-swarm-live.mp4'] = await recorder.stop('02-swarm-live.mp4');

    // =========================================================================
    // CLIP 3: TitleBar Code | Thread Switch -> Live ConPTY Terminal + kite ctx
    // =========================================================================
    await closeRightDockIfOpen(page);

    const codeBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Code"]');
    await assertVisibleAndClickableRect(codeBtn, 'TitleBar Code mode toggle');
    await codeBtn.click();

    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector('section.workspace-empty') ||
            document.querySelector('section.workspace-pane-canvas'),
        ),
      null,
      { timeout: 15_000 },
    );

    const wsItem = page.locator('[data-testid="sidebar"] button', { hasText: 'kite-core' }).first();
    if (await wsItem.isVisible().catch(() => false)) {
      await wsItem.click().catch(() => {});
      await sleep(300);
    }

    const terminalBtn = page
      .locator('button.workspace-empty__utility-card')
      .filter({ hasText: 'Terminal' })
      .first();
    await terminalBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await terminalBtn.click();

    const termCanvas = page.locator('canvas.terminal-canvas-surface').first();
    await termCanvas.waitFor({ state: 'visible', timeout: 15_000 });
    await sleep(2200);
    await termCanvas.click();
    await page.keyboard.type('kite ctx read src/orchestrator/runtime.ts --mode signatures', { delay: 10 });
    await page.keyboard.press('Enter');
    await sleep(900);
    await page.keyboard.type('function prompt { "kite-core > " }; cls', { delay: 10 });
    await page.keyboard.press('Enter');
    await sleep(800);

    const threadBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
    await threadBtn.click();
    await sleep(600);
    await parkCursorOffscreen(page);

    await recorder.start('03-mode-switch-code');
    await sleep(1250);

    await clickLocatorSmooth(page, codeBtn, {
      durationMs: 820,
      hoverDwellMs: 280,
      settleAfterMs: 1100,
    });
    await termCanvas.waitFor({ state: 'visible', timeout: 10_000 });

    await clickLocatorSmooth(page, termCanvas, {
      durationMs: 740,
      hoverDwellMs: 220,
      settleAfterMs: 360,
    });
    await page.keyboard.type('kite ctx read src/orchestrator/runtime.ts --mode signatures', {
      delay: 35,
    });
    await page.keyboard.press('Enter');
    await sleep(2400);

    await page.keyboard.type('kite ctx stats', { delay: 38 });
    await page.keyboard.press('Enter');
    await parkCursorOffscreen(page);
    await sleep(3100);

    await snapKey(page, '03-mode-switch-code-key.png', manifest);
    manifest.clips['03-mode-switch-code.mp4'] = await recorder.stop('03-mode-switch-code.mp4');

    // =========================================================================
    // CLIP 4: Wide Readable Code + Diffs Review in RightDock
    // =========================================================================
    await openDiffsRightDockTab(page);
    await sleep(750);
    await widenRightDockForDiffs(page, 780);
    await parkCursorOffscreen(page);
    await sleep(350);

    await recorder.start('04-code-diffs-wide');
    await sleep(1100);

    const crusherBtn = page.locator('.app-browser-sidebar__page button', { hasText: 'crusher.rs' }).first();
    if (await crusherBtn.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, crusherBtn, {
        durationMs: 740,
        hoverDwellMs: 240,
        settleAfterMs: 1150,
      });
    }

    const diffArea = page.locator('.diffs-focused-content, .diffs-stream').first();
    const diffBox = await diffArea.boundingBox().catch(() => null);
    if (diffBox) {
      await moveMouseBezier(page, diffBox.x + diffBox.width * 0.55, diffBox.y + diffBox.height * 0.45, {
        durationMs: 680,
      });
      await sleep(350);
      await smoothWheelScroll(page, 240, { steps: 16, stepMs: 36 });
      await sleep(1250);
      await smoothWheelScroll(page, -200, { steps: 16, stepMs: 36 });
      await sleep(950);
    }

    const swarmDiffBtn = page.locator('.app-browser-sidebar__page button', { hasText: 'swarm.ts' }).first();
    if (await swarmDiffBtn.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, swarmDiffBtn, {
        durationMs: 760,
        hoverDwellMs: 240,
        settleAfterMs: 1300,
      });
    }

    await parkCursorOffscreen(page);
    await sleep(2500);
    await snapKey(page, '04-code-diffs-wide-key.png', manifest);
    manifest.clips['04-code-diffs-wide.mp4'] = await recorder.stop('04-code-diffs-wide.mp4');

    // =========================================================================
    // CLIP 5: Agents Workspace Hub (My Agents -> Templates -> 29 Engines)
    // =========================================================================
    await closeRightDockIfOpen(page);
    await threadBtn.click();
    await sleep(550);
    await parkCursorOffscreen(page);

    const manageAgentsBtn = page.locator('[data-testid="sidebar-agents-manage"]').first();
    await manageAgentsBtn.waitFor({ state: 'visible', timeout: 10_000 });

    await recorder.start('05-agents-hub');
    await sleep(950);
    await clickLocatorSmooth(page, manageAgentsBtn, {
      durationMs: 760,
      hoverDwellMs: 240,
      settleAfterMs: 1900,
    });

    const agentsHub = page.locator('section.agents-hub');
    await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });
    const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');

    const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
    if (await templatesTab.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, templatesTab, {
        durationMs: 720,
        hoverDwellMs: 240,
        settleAfterMs: 2200,
      });
    }

    const envTab = hubTabs.getByRole('tab', { name: /Environment/i });
    if (await envTab.isVisible().catch(() => false)) {
      await clickLocatorSmooth(page, envTab, {
        durationMs: 720,
        hoverDwellMs: 240,
        settleAfterMs: 1300,
      });
      await agentsHub.locator('.agents-hub__engine-grid').waitFor({ state: 'visible', timeout: 6_000 });
      await parkCursorOffscreen(page);
      await sleep(1100);
      await snapKey(page, '05-agents-hub-key.png', manifest);
      await moveMouseBezier(page, 860, 520, { durationMs: 680 });
      await sleep(220);
      await smoothWheelScroll(page, 300, { steps: 18, stepMs: 36 });
      await parkCursorOffscreen(page);
      await sleep(1650);
    }

    manifest.clips['05-agents-hub.mp4'] = await recorder.stop('05-agents-hub.mp4');

    for (const staleFile of [
      '01-thread-stream.mp4',
      '01-thread-stream-key.png',
      '01-thread-swarm.png',
      '02-model-picker.png',
      '03-code-diffs.png',
      '04-agent-mode.png',
      '05-routines.png',
      'FAILURE-capture.png',
    ]) {
      await fsp.rm(path.join(CAPTURES_DIR, staleFile), { force: true }).catch(() => {});
    }

    await fsp.writeFile(
      path.join(CAPTURES_DIR, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
    console.log(`Capture complete! Manifest saved to ${path.join(CAPTURES_DIR, 'manifest.json')}`);
  } catch (err) {
    await page
      .screenshot({ path: path.join(CAPTURES_DIR, 'FAILURE-capture.png'), fullPage: false })
      .catch(() => {});
    throw err;
  } finally {
    await cdp.detach().catch(() => {});
    await session.close();
  }
}

main().catch((err) => {
  console.error('Desktop capture failed:', err);
  process.exit(1);
});
