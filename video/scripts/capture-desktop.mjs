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

// Native 1.75x HiDPI capture (2520x1574) — 31% sharper than 1080p even at 1.28x focal zoom
// while keeping CDP screencast activeFps well above 30fps.
const VIEWPORT = { width: 1440, height: 900 };
const DEVICE_SCALE = 1.75;
const VIDEO_MAX_WIDTH = 2520;
const VIDEO_MAX_HEIGHT = 1575;

const REAL_AGY_BIN =
  process.env.KITE_DEMO_REAL_AGY_BIN || 'C:\\Users\\PC\\AppData\\Local\\agy\\bin\\agy.exe';

// ConPTY-aware Windows shim for `agy.exe`: applies `CREATE_NO_WINDOW` on all non-interactive
// probes/ACP calls (zero console flashes) while preserving ConPTY console inheritance when Kite
// Code opens an interactive `agy` terminal pane (preventing win-shim-v2's unconditional
// CREATE_NO_WINDOW from detaching the real TUI from ConPTY).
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

/**
 * Claro de Luna (`lunar-eclipse`) desktop theme preset matching Kite Code Settings:
 * 31% background dimming, 5px background blur, and translucent frosted glass surfaces.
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
    blur: 0,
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
 * Deterministic real-ACP scenario for v9 (`Webhook Idempotency & Backpressure Engine` in `kite-core`):
 *   - Clip 1: Extended Multi-Turn Thread (Turn 1 audit + Turn 2 bounded queue & p99 Show Canvas)
 *   - Clip 3: 3-Subagent Parallel Rollout (`Replay Auditor`, `Dedupe Verifier`, `Retry Benchmarker`)
 *   - Clip 4: `/kite-swarm` La Manada Webhook Idempotency v2 Mission
 *   - Clip 5: `Project Guardian` Release Gate Audit
 * Code Mode (`02-real-agy-code.mp4`) and live TitleBar Quotas bypass this scenario completely and run genuine `agy.exe`.
 */
const DEMO_SCENARIO = {
  defaultRule: {
    steps: [
      {
        delayMs: 220,
        streamWords: 'Audited `src/runtime.ts` webhook idempotency queue and verified backpressure checks cleanly.',
      },
    ],
  },
  rules: [
    // Background seed thread so sidebar feels lived-in before Clip 1
    {
      promptIncludes: 'Optimize ConPTY ring buffer',
      steps: [
        { delayMs: 60, textDelta: 'Pinned ConPTY ring buffer capacity to `256 KB` per active pane.\n' },
        { delayMs: 60, textDelta: 'Ring buffer stabilized.' },
      ],
    },

    // CLIP 1 TURN 1 (pre-seeded in same active thread BEFORE recorder.start so Thread opens as an extended session)
    {
      promptIncludes: 'Audit duplicate webhook bursts and backpressure drops in src/runtime.ts',
      steps: [
        {
          toolCall: {
            id: 'acp-c1-t1-read',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'RUNNING',
            parameters: { path: 'src/runtime.ts' },
          },
        },
        {
          delayMs: 90,
          toolCall: {
            id: 'acp-c1-t1-read',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'COMPLETED',
            parameters: { path: 'src/runtime.ts' },
            output: '26 lines · unbounded WebhookQueue.seen Set',
          },
        },
        {
          delayMs: 50,
          textDelta:
            '### Ingress Audit (`src/runtime.ts`)\n\n- **Unbounded `Set` Leak**: `WebhookQueue.seen` never expires `idempotencyKey` entries, growing memory linearly under retry storms.\n- **Missing Backpressure Gate**: `FramedIpcRouter` lacks an in-flight depth cap (`256`), spiking tail latency to **14.6ms p99** with burst drops.\n- **Next Step**: Introduce TTL-indexed `WebhookIdempotencyQueue` (`300s` window) and enforce `BACKPRESSURE_POLICY` on `dispatch()`.',
        },
      ],
    },

    // CLIP 1 TURN 2 (`01-complex-thread.mp4`, liveSec = 13.80s): Rich multi-step implementation + Show Canvas
    {
      promptIncludes: 'Implement idempotent webhook queue with bounded backpressure',
      steps: [
        {
          delayMs: 60,
          thoughtDelta: 'Designing TTL dedupe queue, 256-slot FramedIpcRouter cap, and p99 telemetry...',
        },
        {
          toolCall: {
            id: 'acp-c1-read-runtime',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'RUNNING',
            parameters: { path: 'src/runtime.ts' },
          },
        },
        {
          delayMs: 110,
          toolCall: {
            id: 'acp-c1-read-runtime',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'COMPLETED',
            parameters: { path: 'src/runtime.ts' },
            output: '48 lines · WebhookQueue & FramedIpcRouter',
          },
        },
        {
          toolCall: {
            id: 'acp-c1-read-swarm',
            name: 'Read',
            title: 'Read src/orchestrator/swarm.ts',
            kind: 'read',
            state: 'RUNNING',
            parameters: { path: 'src/orchestrator/swarm.ts' },
          },
        },
        {
          delayMs: 100,
          toolCall: {
            id: 'acp-c1-read-swarm',
            name: 'Read',
            title: 'Read src/orchestrator/swarm.ts',
            kind: 'read',
            state: 'COMPLETED',
            parameters: { path: 'src/orchestrator/swarm.ts' },
            output: '28 lines · worker fan-out bounds',
          },
        },
        {
          toolCall: {
            id: 'acp-c1-read-ring',
            name: 'Read',
            title: 'Read src/ctx/ring.ts',
            kind: 'read',
            state: 'RUNNING',
            parameters: { path: 'src/ctx/ring.ts' },
          },
        },
        {
          delayMs: 90,
          toolCall: {
            id: 'acp-c1-read-ring',
            name: 'Read',
            title: 'Read src/ctx/ring.ts',
            kind: 'read',
            state: 'COMPLETED',
            parameters: { path: 'src/ctx/ring.ts' },
            output: '31 lines · zero-copy frame ring',
          },
        },
        {
          toolCall: {
            id: 'acp-c1-edit-runtime',
            name: 'Edit',
            title: 'Edited src/runtime.ts',
            kind: 'edit',
            state: 'RUNNING',
            parameters: { path: 'src/runtime.ts' },
          },
        },
        {
          delayMs: 120,
          toolCall: {
            id: 'acp-c1-edit-runtime',
            name: 'Edit',
            title: 'Edited src/runtime.ts',
            kind: 'edit',
            state: 'COMPLETED',
            parameters: { path: 'src/runtime.ts' },
            output: 'Added WebhookIdempotencyQueue + 256-slot cap',
          },
        },
        {
          toolCall: {
            id: 'acp-c1-test',
            name: 'Bash',
            title: 'Ran 24 tests · vitest run src/runtime.test.ts',
            kind: 'execute',
            state: 'RUNNING',
            parameters: { command: 'npx vitest run src/runtime.test.ts' },
          },
        },
        {
          delayMs: 140,
          toolCall: {
            id: 'acp-c1-test',
            name: 'Bash',
            title: 'Ran 24 tests · vitest run src/runtime.test.ts',
            kind: 'execute',
            state: 'COMPLETED',
            parameters: { command: 'npx vitest run src/runtime.test.ts' },
            output: '24 passed · 0 failed · 1.18ms p99 · 0 drops',
          },
        },
        {
          delayMs: 30,
          wordDelayMs: 14,
          streamWords:
            '### Webhook Idempotency & Backpressure Engine\n\n- **TTL Dedupe Map**: `WebhookIdempotencyQueue` indexes keys with a `300s` window (`99.98%` dedupe under burst replays) and evicts expired slots on ingress.\n- **Bounded Backpressure**: `FramedIpcRouter.dispatch()` caps `inflight` at `256` frames, releasing deterministically in `finally` on handler throw.\n- **Telemetry Snapshot**: Tail latency holds at **1.18ms p99** with **0 drops**.\n\n```ts\nexport class WebhookIdempotencyQueue {\n  enqueue(ev: WebhookEvent, now = Date.now()) {\n    if ((this.seen.get(ev.idempotencyKey) ?? 0) > now) return { accepted: false };\n    if (this.queue.length >= 256) throw new Error(\'Backpressure cap exceeded\');\n    this.seen.set(ev.idempotencyKey, now + 300_000);\n    return { accepted: true, depth: this.queue.push(ev) };\n  }\n}\n```\n\n24/24 tests passing.',
        },
      ],
    },

    // CLIP 3 (`03-subagents-expanded.mp4`, liveSec = 8.00s): Substantive 3-subagent rollout
    {
      promptIncludes: 'Split webhook idempotency rollout across subagents',
      steps: [
        {
          delayMs: 60,
          wordDelayMs: 22,
          streamWords: 'Splitting webhook idempotency rollout across 3 specialized subagents…\n\n',
        },
        {
          staggerMs: 140,
          execParallel: [
            {
              args: [
                'dispatch',
                'run',
                '--via',
                'thread',
                '--provider',
                'antigravity',
                '--role',
                'Replay Auditor',
                '--workspace',
                'inherit',
                'Audit duplicate webhook replay races and TTL eviction in src/runtime.ts',
              ],
            },
            {
              args: [
                'dispatch',
                'run',
                '--via',
                'thread',
                '--provider',
                'antigravity',
                '--role',
                'Dedupe Verifier',
                '--workspace',
                'inherit',
                'Verify lock-free dedupe unit tests and bounded queue invariants',
              ],
            },
            {
              args: [
                'dispatch',
                'run',
                '--via',
                'thread',
                '--provider',
                'antigravity',
                '--role',
                'Retry Benchmarker',
                '--workspace',
                'inherit',
                'Benchmark retry worker throughput and p99 latency under 256-slot cap',
              ],
            },
          ],
        },
        { delayMs: 550 },
        {
          delayMs: 30,
          wordDelayMs: 16,
          streamWords:
            '### Rollout Tracks Verified\n- **Replay Auditor**: `0` replay races across 48k burst retries; TTL eviction safe.\n- **Dedupe Verifier**: `24/24` lock-free dedupe & backpressure tests passing.\n- **Retry Benchmarker**: `1.18ms` p99 latency under 256-slot queue cap.\n\nAll 3 rollout tracks verified: 0 replay races, 24/24 tests green, 1.18ms p99.',
        },
      ],
    },
    {
      promptIncludes: 'Audit duplicate webhook replay races and TTL eviction',
      steps: [
        {
          delayMs: 60,
          thoughtDelta: 'Tracing concurrent webhook replay windows and TTL boundary races in src/runtime.ts...',
        },
        {
          delayMs: 120,
          wordDelayMs: 16,
          streamWords:
            'Audited **48,000 replay bursts** across `src/runtime.ts`: **0 replay races** found; TTL boundary handles clock skew cleanly.',
        },
        { delayMs: 250 },
        { wordDelayMs: 16, streamWords: '\n\nReplay audit passed.' },
      ],
    },
    {
      promptIncludes: 'Verify lock-free dedupe unit tests and bounded queue invariants',
      steps: [
        {
          delayMs: 80,
          thoughtDelta: 'Running lock-free dedupe test suite and checking 256-slot backpressure rejection...',
        },
        {
          delayMs: 140,
          wordDelayMs: 16,
          streamWords:
            'Verified **24/24 dedupe & backpressure tests** green; bounded queue rejects overflow deterministically.',
        },
        { delayMs: 280 },
        { wordDelayMs: 16, streamWords: '\n\nDedupe suite green.' },
      ],
    },
    {
      promptIncludes: 'Benchmark retry worker throughput and p99 latency',
      steps: [
        {
          delayMs: 90,
          thoughtDelta: 'Benchmarking exponential retry jitter and p99 tail latency at 256-slot depth...',
        },
        {
          delayMs: 150,
          wordDelayMs: 16,
          streamWords:
            'Benchmarked **1.18ms p99** at 12k req/s under the 256-slot cap with zero dropped acknowledgements.',
        },
        { delayMs: 300 },
        { wordDelayMs: 16, streamWords: '\n\nBenchmark passed.' },
      ],
    },

    // CLIP 4 (`04-kiteswarm-manada.mp4`, liveSec = 14.00s): Genuine `/kite-swarm` + La Manada Pack
    {
      promptIncludes: '[Swarm Coordinator Wakeup',
      steps: [
        { delayMs: 120, streamWords: 'Alpha coordinated Webhook Idempotency v2 handoffs across the pack.' },
      ],
    },
    {
      promptIncludes: 'Ship webhook idempotency v2: trace replay races, patch retry worker, verify load tests and release gate',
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
          staggerMs: 260,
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
        { delayMs: 1200 },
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
        { delayMs: 350 },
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
                  {
                    id: 'ws-replay',
                    title: 'Replay Race Trace',
                    owners: ['tracker'],
                    state: 'running',
                  },
                  {
                    id: 'ws-retry',
                    title: 'Retry Worker & Cap',
                    owners: ['hunter', 'sentinel'],
                    state: 'running',
                  },
                  {
                    id: 'ws-gate',
                    title: 'Load & CDP Gate',
                    owners: ['scout'],
                    state: 'done',
                  },
                ],
              }),
            ],
            allowNonZero: true,
          },
        },
        {
          delayMs: 120,
          wordDelayMs: 28,
          streamWords:
            '\nPack active on the shared board: `@tracker`, `@hunter`, `@sentinel`, and `@scout` coordinating live.',
        },
      ],
    },
    // Pack workers (`tracker`, `hunter`, `sentinel`, `scout`): post rich @mention handoffs & stay live during Clip 4!
    {
      promptIncludes: 'Trace replay races and TTL eviction paths',
      steps: [
        { delayMs: 650, streamWords: 'Tracing `src/runtime.ts` replay windows and 300s TTL eviction edges…' },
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
        { delayMs: 17000 },
        { streamWords: '\n\nReplay trace complete.' },
      ],
    },
    {
      promptIncludes: 'Patch retry worker backoff and 256-slot backpressure guard',
      steps: [
        { delayMs: 1100, textDelta: 'Patching exponential retry worker and 256-slot cap in src/runtime.ts...' },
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
        { delayMs: 17000 },
        { textDelta: ' Patch verified.' },
      ],
    },
    {
      promptIncludes: 'Verify load tests, mutex lock ordering, and release gate contracts',
      steps: [
        { delayMs: 1700, textDelta: 'Verifying 24/24 load tests, lock ordering, and IPC envelope contracts...' },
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
        { delayMs: 17000 },
        { textDelta: ' Release gate green.' },
      ],
    },
    {
      promptIncludes: 'Verify webhook telemetry Show Canvas and diff layout over CDP',
      steps: [
        { delayMs: 1350, streamWords: 'Verified `Webhook Queue Telemetry` Show Canvas and `1440x900` Diffs layout over CDP.' },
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

    // CLIP 5 (`05-agents-execute.mp4`, liveSec = 11.40s): Substantive `Project Guardian` Release Gate Audit
    {
      promptIncludes: 'Audit webhook idempotency contract and release gate',
      steps: [
        {
          delayMs: 70,
          thoughtDelta: 'Auditing WebhookIdempotencyQueue contract, rollback safety, and IPC parity...',
        },
        {
          toolCall: {
            id: 'acp-agent-read-1',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'RUNNING',
            parameters: { path: 'src/runtime.ts' },
          },
        },
        {
          delayMs: 150,
          toolCall: {
            id: 'acp-agent-read-1',
            name: 'Read',
            title: 'Read src/runtime.ts',
            kind: 'read',
            state: 'COMPLETED',
            parameters: { path: 'src/runtime.ts' },
            output: 'Clean contract · 300s TTL & 256-slot cap',
          },
        },
        {
          toolCall: {
            id: 'acp-agent-check-2',
            name: 'Bash',
            title: 'Verify IPC & rollback safety gate',
            kind: 'execute',
            state: 'RUNNING',
            parameters: { command: 'npm run verify:ipc && npx vitest run src/runtime.test.ts' },
          },
        },
        {
          delayMs: 170,
          toolCall: {
            id: 'acp-agent-check-2',
            name: 'Bash',
            title: 'Verify IPC & rollback safety gate',
            kind: 'execute',
            state: 'COMPLETED',
            parameters: { command: 'npm run verify:ipc && npx vitest run src/runtime.test.ts' },
            output: '24/24 tests green · 0 IPC parity violations',
          },
        },
        {
          delayMs: 40,
          wordDelayMs: 22,
          streamWords:
            '### Project Guardian — Release Gate Audit\n\n- **Idempotency & Cap**: `WebhookIdempotencyQueue` enforces `300s` TTL dedupe and `256`-slot cap (`1.18ms` p99, `0` drops) with `finally` release.\n- **Rollback Safety**: Additive `idempotencyKey` preserves v1 payload compatibility for zero-downtime rollback.\n- **Gate Verdict**: **24/24** rollout checks green; awaiting sign-off on **Approve webhook dedupe schema v2**.',
        },
      ],
    },

    // CLIP 6 (`06-agentic-browser.mp4`, liveSec = 10.133s): Embedded RightDock Browser QA Console
    {
      promptIncludes: 'Test the Webhook QA Console in the embedded browser',
      steps: [
        {
          delayMs: 50,
          thoughtDelta: 'Opening Webhook & Checkout QA Console in embedded browser and testing duplicate webhook replay...',
        },
        {
          toolCall: {
            id: 'acp-c6-open',
            name: 'kite_browser',
            title: 'Browser · open Webhook & Checkout QA Console',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'open', url: 'http://127.0.0.1/' },
          },
        },
        {
          delayMs: 650,
          toolCall: {
            id: 'acp-c6-open',
            name: 'kite_browser',
            title: 'Browser · open Webhook & Checkout QA Console',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'open', url: 'http://127.0.0.1/' },
            output: 'Loaded Webhook & Checkout QA Console · 0 console errors',
          },
        },
        {
          toolCall: {
            id: 'acp-c6-fill',
            name: 'kite_browser',
            title: 'Browser · fill #event-id-input "wh_evt_0942_retry"',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'fill', selector: '#event-id-input', value: 'wh_evt_0942_retry' },
          },
        },
        {
          delayMs: 750,
          toolCall: {
            id: 'acp-c6-fill',
            name: 'kite_browser',
            title: 'Browser · fill #event-id-input "wh_evt_0942_retry"',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'fill', selector: '#event-id-input', value: 'wh_evt_0942_retry' },
            output: 'Filled wh_evt_0942_retry',
          },
        },
        {
          toolCall: {
            id: 'acp-c6-click',
            name: 'kite_browser',
            title: 'Browser · click "Trigger Duplicate Webhook"',
            kind: 'other',
            state: 'RUNNING',
            parameters: { action: 'click', selector: '#trigger-btn' },
          },
        },
        {
          delayMs: 550,
          toolCall: {
            id: 'acp-c6-click',
            name: 'kite_browser',
            title: 'Browser · click "Trigger Duplicate Webhook"',
            kind: 'other',
            state: 'COMPLETED',
            parameters: { action: 'click', selector: '#trigger-btn' },
            output: '200 OK · Deduplicated · 0 duplicate charges',
          },
        },
        {
          delayMs: 80,
          wordDelayMs: 14,
          streamWords:
            '### Embedded Browser QA Verified\n\n- **Replay Test**: Dispatched duplicate `wh_evt_0942_retry` (`idem_chk_88a1f`) via RightDock Browser -> **`200 OK · Deduplicated · 0 duplicate charges`**.\n- **Telemetry & Console**: `0` console errors, `1.18ms` p99, and `kite-ctx` snapshot delta reused.',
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

/**
 * High-FPS Native HiDPI CDP Screencast Recorder (`everyNthFrame: 1`, 2520x1574 @ 1.75x)
 * with page-side rAF compositor keepalive, cueEvent timestamping, short-GOP (`-g 30 -bf 0`),
 * explicit BT.709 tags, AND frame-exact Freeze-Frame Bridge PNG extraction (`*-first.png` & `*-last.png`).
 */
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
    this.active.cueEvents.clicks.push(Math.max(0, t));
  }

  markEnter() {
    if (!this.active) return;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    const sec = Math.max(0, t);
    this.active.cueEvents.enters.push(sec);
    if (this.active.cueEvents.enterSec === undefined) {
      this.active.cueEvents.enterSec = sec;
    }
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
    if (!this.active) return 0;
    const t = Number(((Date.now() - this.active.startedAtMs) / 1000).toFixed(3));
    const sec = Math.max(0, t);
    this.active.cueEvents[key] = sec;
    return sec;
  }

  async start(clipName, { format = 'jpeg', quality = 82 } = {}) {
    if (this.active) {
      throw new Error(`Recorder already active for ${this.active.clipName}`);
    }
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), `kite-v7-rec-${clipName}-`));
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

    // Subtle 2px invisible rAF compositor tick so Viz emits steady 35-65fps frames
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
      const metaTs = typeof payload.metadata?.timestamp === 'number' ? payload.metadata.timestamp : null;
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
      // Preserve true wall-clock pacing with zero cumulative drift across bursty CDP frames.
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
        durationSec < liveSec + 0.3 ||
        nbFrames < Math.round(liveSec * 60) + 18 ||
        streamWidth < 2160 ||
        activeFps < 20
      ) {
        throw new Error(
          `Clip ${outFileName} failed v7 gate: ${streamWidth}x${streamHeight}, duration=${durationSec}s (need >= ${(liveSec + 0.3).toFixed(2)}s), nbFrames=${nbFrames}, activeFps=${activeFps}`,
        );
      }

      // Extract frame-exact lossless Freeze-Frame Bridge PNGs (`*-first.png` at t=0, `*-last.png` at exact liveSec handoff)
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
  await execFileAsync('git', ['config', 'user.name', 'Kite Demo'], { cwd: workspaceDir, windowsHide: true });
  await execFileAsync('git', ['config', 'user.email', 'demo@kitecode.dev'], { cwd: workspaceDir, windowsHide: true });
  await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: workspaceDir, windowsHide: true });

  await fsp.writeFile(
    path.join(workspaceDir, '.gitignore'),
    '.kite/\nMicrosoft/\nnode_modules/\ntarget/\n',
    'utf8',
  );

  const swarmTs = [
    'export interface WorkerTask {',
    '  id: string;',
    '  role: string;',
    "  provider: 'antigravity' | 'claude' | 'codex';",
    '}',
    '',
    'export async function dispatchParallel(tasks: WorkerTask[], maxConcurrent = 4) {',
    '  const batch = tasks.slice(0, maxConcurrent);',
    '  return Promise.all(batch.map((task) => runTask(task)));',
    '}',
    '',
    'async function runTask(task: WorkerTask) {',
    '  return { id: task.id, role: task.role, settled: true };',
    '}',
    '',
  ].join('\n');

  const ringTs = [
    'export const RING_BUFFER_BYTES = 256 * 1024;',
    'export function frameCapacity(slots = 256): number {',
    '  return Math.max(16, Math.min(slots, 1024));',
    '}',
    '',
  ].join('\n');

  const runtimeTs = [
    'export interface WebhookEvent<T = unknown> {',
    '  id: string;',
    '  idempotencyKey: string;',
    '  topic: string;',
    '  payload: T;',
    '}',
    '',
    'export interface DispatchEnvelope<T = unknown> {',
    '  id: string;',
    '  channel: string;',
    '  payload: T;',
    '}',
    '',
    'export class FramedIpcRouter {',
    '  private handlers = new Map<string, (e: DispatchEnvelope) => Promise<void>>();',
    '  public register(channel: string, fn: (e: DispatchEnvelope) => Promise<void>): void {',
    '    this.handlers.set(channel, fn);',
    '  }',
    '}',
    '',
    'export class WebhookQueue {',
    '  private seen = new Set<string>();',
    '  public async enqueue(event: WebhookEvent): Promise<boolean> {',
    '    if (this.seen.has(event.idempotencyKey)) return false;',
    '    this.seen.add(event.idempotencyKey);',
    '    return true;',
    '  }',
    '}',
    '',
  ].join('\n');

  await fsp.writeFile(path.join(srcDir, 'orchestrator', 'swarm.ts'), swarmTs, 'utf8');
  await fsp.writeFile(path.join(srcDir, 'ctx', 'ring.ts'), ringTs, 'utf8');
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

  // Seed authentic uncommitted Webhook Idempotency & Backpressure Engine diff in src/runtime.ts
  const updatedRuntimeTs = [
    'export interface WebhookEvent<T = unknown> {',
    '  id: string;',
    '  idempotencyKey: string;',
    '  topic: string;',
    '  payload: T;',
    '  attempt?: number;',
    '}',
    '',
    'export interface DispatchEnvelope<T = unknown> {',
    '  id: string;',
    '  channel: string;',
    '  payload: T;',
    '}',
    '',
    'export const BACKPRESSURE_POLICY = {',
    '  maxQueueDepth: 256,',
    '  dedupeWindowMs: 300_000,',
    '  targetP99Ms: 1.18,',
    '} as const;',
    '',
    'export class FramedIpcRouter {',
    '  private handlers = new Map<string, (e: DispatchEnvelope) => Promise<void>>();',
    '  private inflight = 0;',
    '',
    '  public register(channel: string, fn: (e: DispatchEnvelope) => Promise<void>): void {',
    '    this.handlers.set(channel, fn);',
    '  }',
    '',
    '  public async dispatch(envelope: DispatchEnvelope): Promise<void> {',
    '    if (this.inflight >= BACKPRESSURE_POLICY.maxQueueDepth) {',
    '      throw new Error(`Backpressure limit reached on ${envelope.channel}`);',
    '    }',
    '    this.inflight += 1;',
    '    try {',
    '      const handler = this.handlers.get(envelope.channel);',
    '      if (handler) await handler(envelope);',
    '    } finally {',
    '      this.inflight -= 1;',
    '    }',
    '  }',
    '}',
    '',
    'export class WebhookIdempotencyQueue {',
    '  private seen = new Map<string, number>();',
    '  private queue: WebhookEvent[] = [];',
    '',
    '  public enqueue(event: WebhookEvent, nowMs = Date.now()): { accepted: boolean; depth: number } {',
    '    const expiresAt = this.seen.get(event.idempotencyKey) ?? 0;',
    '    if (expiresAt > nowMs) {',
    '      return { accepted: false, depth: this.queue.length };',
    '    }',
    '    if (this.queue.length >= BACKPRESSURE_POLICY.maxQueueDepth) {',
    '      throw new Error(`Webhook backpressure cap (${BACKPRESSURE_POLICY.maxQueueDepth}) exceeded`);',
    '    }',
    '    this.seen.set(event.idempotencyKey, nowMs + BACKPRESSURE_POLICY.dedupeWindowMs);',
    '    this.queue.push(event);',
    '    return { accepted: true, depth: this.queue.length };',
    '  }',
    '}',
    '',
  ].join('\n');

  await fsp.writeFile(path.join(srcDir, 'runtime.ts'), updatedRuntimeTs, 'utf8');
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
    // Enable real live Antigravity subscription quota badge in TitleBar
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

  // Wait briefly for `kite-wallpaper://` bitmap to decode & paint
  await sleep(450);

  // Wait for real live Antigravity quotas (`agy.exe -p /usage`) to populate the TitleBar badge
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

/**
 * Minimal, non-intrusive privacy hygiene — ZERO DOM rewrites of product chrome,
 * ZERO fake syntax highlighters, ZERO glowing click ripples, ZERO hidden quotas.
 * Only suppresses boot splash / update toasts / personal name & email, and mounts
 * a subtle continuous cursor synced to real Playwright mousemove events.
 */
async function applyMinimalPrivacyHygiene(page) {
  const closeUpdateBtn = page.locator(
    'button[aria-label="Close update panel"], button[aria-label="Cerrar panel de actualización"]',
  ).first();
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

// Continuous pointer tracker — always poised near the active region (no empty cross-screen walks)
const cursorPos = { x: 760, y: 460 };
let arcSign = 1;

async function placeCursorSilently(page, x, y) {
  cursorPos.x = x;
  cursorPos.y = y;
  await page.mouse.move(x, y);
}

async function hideCursorForStaticKeyframe(page) {
  await page.evaluate(() => {
    const ptr = document.getElementById('kite-v7-pointer');
    if (ptr) ptr.dataset.visible = 'false';
  });
}

async function glideCursor(page, targetX, targetY, { durationMs = 460, arcScale = 0.07 } = {}) {
  const sx = cursorPos.x;
  const sy = cursorPos.y;
  const dx = targetX - sx;
  const dy = targetY - sy;
  const dist = Math.hypot(dx, dy);

  if (dist < 4) {
    await page.mouse.move(targetX, targetY);
    cursorPos.x = targetX;
    cursorPos.y = targetY;
    return;
  }

  arcSign = -arcSign;
  const perpX = -dy / dist;
  const perpY = dx / dist;
  const arc = Math.min(34, Math.max(8, dist * arcScale)) * arcSign;
  const ctrlX = (sx + targetX) * 0.5 + perpX * arc;
  const ctrlY = (sy + targetY) * 0.5 + perpY * arc;

  // Animate visual pointer smoothly on the page's own 60fps rAF loop (zero CDP socket congestion),
  // then dispatch final real Playwright mousemove at destination for authentic hover/click hit-testing.
  await page.evaluate(
    ({ sx: x0, sy: y0, cx, cy, tx, ty, dur }) =>
      new Promise((resolve) => {
        const ptr = document.getElementById('kite-v7-pointer');
        const t0 = performance.now();
        const step = (now) => {
          const raw = Math.min(1, (now - t0) / Math.max(16, dur));
          const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
          const inv = 1 - t;
          const nx = inv * inv * x0 + 2 * inv * t * cx + t * t * tx;
          const ny = inv * inv * y0 + 2 * inv * t * cy + t * t * ty;
          if (ptr) {
            ptr.dataset.visible = 'true';
            ptr.style.transform = `translate3d(${nx}px, ${ny}px, 0)`;
          }
          if (raw >= 1) {
            resolve(true);
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { sx, sy, cx: ctrlX, cy: ctrlY, tx: targetX, ty: targetY, dur: durationMs },
  );
  await page.mouse.move(targetX, targetY);
  cursorPos.x = targetX;
  cursorPos.y = targetY;
}

async function hoverLocatorOrganic(page, locator, { durationMs = 460, dwellMs = 180 } = {}) {
  const box = await locator
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }
      const after = el.getBoundingClientRect();
      return after.width > 0 && after.height > 0
        ? { x: after.x, y: after.y, width: after.width, height: after.height }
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
  { durationMs = 440, hoverDwellMs = 150, settleAfterMs = 200 } = {},
) {
  const { x, y, box } = await hoverLocatorOrganic(page, locator, {
    durationMs,
    dwellMs: hoverDwellMs,
  });
  recorder?.markClick();
  await page.mouse.down();
  await sleep(65);
  await page.mouse.up();
  if (settleAfterMs > 0) {
    await sleep(settleAfterMs);
  }
  return { x, y, box };
}

/**
 * Genuine 1-character-at-a-time organic human typing cadence (~25-36 ms/char with subtle
 * space & punctuation micro-breaths). Runs in-page on `<textarea>`/`<input>` elements so
 * CDP HiDPI screencast traffic never stalls typing cadence; falls back to `insertText` for
 * ConPTY terminal canvas inputs.
 */
async function typeHuman(page, text, recorder, { minCharMs = 36, spanMs = 20, chunkSize = 1, useInsertText = true } = {}) {
  recorder?.markTypingStart();
  const size = Math.max(1, chunkSize);

  const typedInPage = await page
    .evaluate(
      ({ str, minMs, span, stepSize }) => {
        const el = document.activeElement;
        const isTextarea = el instanceof HTMLTextAreaElement;
        const isInput = el instanceof HTMLInputElement;
        if (!isTextarea && !isInput) return false;
        // Never use valueSetter on xterm.js helper textareas (xterm appends the full textarea value on every input event!)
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
          let i = 0;
          const baseVal = el.value || '';
          const pump = () => {
            if (i >= str.length) {
              resolve(true);
              return;
            }
            const nextEnd = Math.min(str.length, i + stepSize);
            const ch = str[i] || 'a';
            const nextVal = baseVal + str.slice(0, nextEnd);
            valueSetter.call(el, nextVal);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            const jitter = (i * 23 + ch.charCodeAt(0) * 7) % Math.max(1, span);
            const wordBreath = ch === ' ' ? 18 : /[,.:;]/.test(ch) ? 28 : 0;
            const delay = minMs * (nextEnd - i) + jitter + wordBreath;
            i = nextEnd;
            setTimeout(pump, delay);
          };
          pump();
        });
      },
      { str: text, minMs: minCharMs, span: spanMs, stepSize: size },
    )
    .catch(() => false);

  if (typedInPage) {
    recorder?.markTypingEnd();
    return;
  }

  let nextAt = Date.now();
  for (let i = 0; i < text.length; i += size) {
    const chunk = text.slice(i, i + size);
    const ch = chunk[0] || 'a';
    const jitter = (i * 23 + ch.charCodeAt(0) * 7) % Math.max(1, spanMs);
    const base = minCharMs * chunk.length + jitter;
    const wordBreath = ch === ' ' ? 18 : /[,.:;]/.test(ch) ? 28 : 0;
    nextAt += base + wordBreath;
    if (useInsertText) {
      await page.keyboard.insertText(chunk);
    } else {
      await page.keyboard.type(chunk, { delay: 0 });
    }
    const rem = nextAt - Date.now();
    if (rem > 2) {
      await sleep(rem);
    }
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

/**
 * Installs curated specialist templates (`project-guardian` Antigravity + `rust-systems-engineer` Codex)
 * via Kite's real native Rust IPC so Sidebar Agents Band and Clip 5 have genuine runnable specialists.
 */
async function seedSpecialistsViaIpc(page, workspacePath) {
  const result = await page.evaluate(async (wsPath) => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== 'function') {
      return { ok: false, reason: 'no __TAURI_INTERNALS__.invoke' };
    }
    const call = (cmd, args) =>
      args && Object.keys(args).length > 0 ? invoke(cmd, { request: args }) : invoke(cmd, {});

    const errors = [];
    for (const templateId of ['project-guardian', 'rust-systems-engineer']) {
      try {
        await call('install_agent_template_with_parts', {
          templateId,
          workspacePath: wsPath,
          confirmedByBuilder: true,
        });
      } catch (e) {
        errors.push(`install(${templateId}): ${String(e)}`);
      }
    }

    let agentList = [];
    try {
      const raw = await call('list_agent_profiles');
      agentList = Array.isArray(raw) ? raw : [];
    } catch (e) {
      errors.push(`list_agent_profiles: ${String(e)}`);
    }

    const guardian = agentList.find(
      (a) => /project guardian/i.test(String(a?.name || '')) || a?.id === 'project-guardian',
    );
    let seededItemsCount = 0;
    if (guardian?.id) {
      try {
        const existing = await call('list_agent_work_items', { agentId: guardian.id });
        const existingItems = Array.isArray(existing?.items) ? existing.items : [];
        if (existingItems.length === 0) {
          const itemsToSeed = [
            {
              agentId: guardian.id,
              title: 'Audit migration rollback safety',
              description: 'Confirmed backward-compatible webhook schema and zero-downtime rollback.',
              status: 'done',
            },
            {
              agentId: guardian.id,
              title: 'Verify retry backoff & IPC contract parity',
              description: 'Checking FramedIpcRouter backpressure errors and 256-slot cap invariants.',
              status: 'working',
            },
            {
              agentId: guardian.id,
              title: 'Approve webhook dedupe schema v2',
              description: 'Confirm 300s TTL dedupe window and 256-slot cap before tagging release.',
              status: 'needs_you',
              question: 'Approve webhook dedupe schema v2 for release?',
              options: [
                { id: 'approve', label: 'Approve schema v2', recommended: true },
                { id: 'fallback', label: 'Keep v1 fallback' },
              ],
            },
          ];
          for (const item of itemsToSeed) {
            await call('create_agent_work_item', item);
            seededItemsCount += 1;
          }
        } else {
          seededItemsCount = existingItems.length;
        }
      } catch (e) {
        errors.push(`seed_guardian_items: ${String(e)}`);
      }
    }

    return {
      ok: true,
      agentCount: agentList.length,
      names: agentList.map((a) => a.name),
      seededItemsCount,
      errors,
    };
  }, workspacePath);

  console.log('[ipc-seed] Seeded specialist agents:', JSON.stringify(result));
  return result;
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
      quotaBadge: document.querySelector('.subscription-quota-badge')?.textContent?.trim() || null,
      workModeToggle: pick('fieldset[aria-label="Work mode"]'),
      sidebar: pick('[data-testid="sidebar"]'),
      rightDock: pick('[data-testid="app-browser-sidebar"]'),
      composer: pick('.chat-surface--thread textarea.kite-composer-textarea, .chat-composer textarea'),
      terminal: pick('canvas.terminal-canvas-surface'),
      agentsHub: pick('section.agents-hub'),
    };
  });
}

async function snapKey(page, filename, manifest, outDir) {
  await hideCursorForStaticKeyframe(page);
  await applyMinimalPrivacyHygiene(page);
  await sleep(160);
  const fullPath = path.join(outDir, filename);
  await page.screenshot({ path: fullPath, fullPage: false, animations: 'allow' });
  const rects = await measureRects(page);
  manifest.keyframes[filename] = rects;
  console.log(
    `[snap] ${filename} (backdrop=${rects.theme.backdrop}, quota="${rects.quotaBadge || 'none'}")`,
  );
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
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

async function startStaticDistServerIfFree(distDir) {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) return null;
  // Probe whether port 1420 is already serving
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
  console.log(`[dist-server] Serving frozen v0.1.136 dist/ on http://127.0.0.1:1420 (zero Vite/src contention)`);
  return server;
}

async function createIsolatedDistSnapshot(distDir) {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) return null;
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-v11-dist-'));
  await fsp.cp(distDir, snapshotDir, { recursive: true });
  return snapshotDir;
}

async function createIsolatedBinarySnapshot(sourceBin) {
  const snapshotDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-v11-bin-'));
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

  const onlyIdx = process.argv.indexOf('--only');
  const onlyClip = onlyIdx >= 0 && process.argv[onlyIdx + 1] ? process.argv[onlyIdx + 1].trim() : null;
  const shouldRun = (clipStem) => !onlyClip || onlyClip === clipStem || onlyClip === `${clipStem}.mp4`;

  // Use a clean short demo workspace path (`~/.kite-demo/kite-core`) so real `agy.exe` displays
  // a crisp, readable path in its banner instead of a long AppData/Local/Temp sandbox directory.
  const demoWorkspaceRoot = path.join(os.homedir(), '.kite-demo');
  const demoWorkspaceDir = path.join(demoWorkspaceRoot, 'kite-core');
  await fsp.rm(demoWorkspaceDir, { recursive: true, force: true }).catch(() => {});
  await fsp.mkdir(demoWorkspaceDir, { recursive: true });

  let existingManifest = null;
  if (onlyClip) {
    try {
      existingManifest = JSON.parse(await fsp.readFile(path.join(CAPTURES_DIR, 'manifest.json'), 'utf8'));
    } catch {
      existingManifest = null;
    }
  }

  const manifest = {
    capturedAt: new Date().toISOString(),
    fps: 60,
    viewport: VIEWPORT,
    deviceScale: DEVICE_SCALE,
    theme: DEMO_THEME_CUSTOMIZATIONS.backdrop,
    clips: existingManifest?.clips ? { ...existingManifest.clips } : {},
    bridges: existingManifest?.bridges ? { ...existingManifest.bridges } : {},
    macros: {},
    keyframes: existingManifest?.keyframes ? { ...existingManifest.keyframes } : {},
  };

  // Snapshot & serve frozen `v0.1.136` dist/ on :1420 + snapshot desktop binary to temp dir so we NEVER
  // lock `src-tauri/target/debug/kite-code.exe` or get hit by a sibling `npm run build` replacing chunk hashes!
  const repoRoot = path.resolve(VIDEO_ROOT, '..');
  const distSnapshotDir = await createIsolatedDistSnapshot(path.join(repoRoot, 'dist'));
  const distServer = distSnapshotDir ? await startStaticDistServerIfFree(distSnapshotDir) : null;
  const sourceDesktopBin = resolveDesktopBinary();
  const binSnapshot = await createIsolatedBinarySnapshot(sourceDesktopBin);
  process.env.KITE_E2E_BIN = binSnapshot.binPath;
  const binDir = binSnapshot.snapshotDir;
  const kiteCli = binSnapshot.cliPath || path.join(path.dirname(sourceDesktopBin), process.platform === 'win32' ? 'kite.exe' : 'kite');
  const hostPath = process.env.PATH || process.env.Path || '';

  console.log(
    `Launching isolated Kite Code native Tauri desktop instance over CDP (v11 HiDPI${onlyClip ? ` · --only ${onlyClip}` : ''})...`,
  );
  const session = await launchIsolatedDesktop({
    runId: `trailer-v7-${Date.now()}`,
    bootTimeoutMs: 75_000,
    extraPathDirs: [binDir],
    showWindow: false,
    setupSandbox: async (sandbox) => {
      await prepareFakeDriverSandbox(sandbox, DEMO_SCENARIO);
      const conPtyShim = await ensureConPtyAgyShimExe();
      if (conPtyShim) {
        await fsp.copyFile(conPtyShim, path.join(sandbox.binDir, 'agy.exe'));
      }
      sandbox.env.KITE_E2E_DRIVER_ENTRY = path.join(__dirname, 'demo-driver.mjs');
      // Force true native 1.75x HiDPI swapchain inside WebView2 (1440x900 * 1.75 = 2520x1574)
      sandbox.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `${sandbox.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS || ''} --force-device-scale-factor=${DEVICE_SCALE}`.trim();
      // Pass real host agy.exe + auth env ONLY for Code Mode interactive `agy` & live `/usage` quotas,
      // while keeping Kite's own APPDATA / SQLite / WebView2 100% isolated in the temp sandbox.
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

  const { page, sandbox } = session;
  const cdp = await page.context().newCDPSession(page);
  const stageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kite-v7-stage-'));
  const recorder = new CdpVideoRecorder(page, cdp, stageDir);
  let captureCompleted = false;

  const recordFinishedClip = (clipName, meta) => {
    manifest.clips[clipName] = meta;
    manifest.bridges[clipName] = meta.bridges;
    // Incrementally flush verified clips + bridges + manifest so a later failure never discards earlier captures.
    for (const f of [clipName, meta.bridges?.first, meta.bridges?.last].filter(Boolean)) {
      const src = path.join(stageDir, f);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(CAPTURES_DIR, f));
      }
    }
    const partialTmp = path.join(CAPTURES_DIR, 'manifest.json.tmp');
    fs.writeFileSync(partialTmp, JSON.stringify(manifest, null, 2), 'utf8');
    fs.renameSync(partialTmp, path.join(CAPTURES_DIR, 'manifest.json'));
  };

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

      // Privacy scrub on 2D Canvas `fillText` runs (`canvasGridRenderer.ts`) so real `agy.exe`
      // renders `demo@kitecode.dev` in its exact native terminal font/color over moonlit glass
      // with ZERO Tauri IPC interference, ZERO blur boxes, and ZERO personal email anywhere.
      const DEMO_EMAIL = 'demo@kitecode.dev';
      const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
      window.__kiteCanvasStats = {
        calls: 0,
        scrubs: 0,
        hasLogo: false,
        hasPromptReady: false,
        hasTrust: false,
        hasUsage: false,
        hasTaskOutput: false,
        taskOutputCount: 0,
        trackPromptSent: false,
        recent: [],
      };
      const origFillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        if (typeof text === 'string' && text.length > 0) {
          const stats = window.__kiteCanvasStats;
          stats.calls += 1;
          if (text.includes('@')) {
            text = text.replace(EMAIL_RE, (m) => {
              if (m.toLowerCase() === DEMO_EMAIL) return m;
              stats.scrubs += 1;
              return DEMO_EMAIL;
            });
          }
          if (text.includes('Antigravity CLI')) stats.hasLogo = true;
          if (text.includes('Antigravity CLI 1.') || text.includes('? for shortcuts')) {
            stats.hasPromptReady = true;
          }
          if (text.includes('trust this folder') || text.includes('trust the contents')) {
            stats.hasTrust = true;
          }
          if (text.includes('Models & Quota') || text.includes('Weekly Limit Remaining')) {
            stats.hasUsage = true;
          }
          if (
            stats.trackPromptSent &&
            /(FramedIpcRouter\.dispatch|WebhookIdempotencyQueue|seen\s+map|breaking\s+API|permanent|unbounded|1\.\s|2\.\s|3\.\s|\u2022\s[A-Z])/i.test(
              text,
            ) &&
            !text.includes('in 3 bullets') &&
            !text.includes('in 3 concise bullets') &&
            !text.includes('Thought for') &&
            !text.includes('Explored ') &&
            !text.includes('Ran (')
          ) {
            stats.taskOutputCount += 1;
            if (stats.taskOutputCount >= 2) {
              stats.hasTaskOutput = true;
            }
          }
          if (text.trim().length > 2) {
            if (stats.recent.length >= 40) stats.recent.shift();
            stats.recent.push(text.trim().slice(0, 80));
          }
        }
        return maxWidth === undefined
          ? origFillText.call(this, text, x, y)
          : origFillText.call(this, text, x, y, maxWidth);
      };
    });
    await waitForBootCoverCleared(page);
    await page.setViewportSize(VIEWPORT);
    if (!onlyClip || shouldRun('05-agents-execute')) {
      await seedSpecialistsViaIpc(page, demoWorkspaceDir);
    }
    await applyClaroDeLunaAndLiveQuotas(page);
    await setCaptureScale(cdp, DEVICE_SCALE);
    await applyMinimalPrivacyHygiene(page);

    // Pre-warm lazy-loaded RightDock, ShowPanel, and DiffsView modules before recording
    const warmDockToggle = page.locator('[data-testid="side-panel-toggle"]').first();
    if (await warmDockToggle.isVisible().catch(() => false)) {
      await warmDockToggle.click();
      await page.locator('.app-browser-sidebar__page').waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
      await closeRightDockIfOpen(page);
    }
    if (!distServer) {
      await page
        .evaluate(async () => {
          await Promise.allSettled([
            import('/src/components/views/diffs/DiffsView.tsx'),
            import('/src/components/mods/show/ShowPanel.tsx'),
          ]);
        })
        .catch(() => {});
    }

    if (!onlyClip) {
      // Seed one lived-in prior thread in `kite-core`
      await enterKiteCoreThread(page, 'Gemini 4 Neon');
      const seedComposer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
      await seedComposer.fill('Optimize ConPTY ring buffer latency across active workspace panes');
      await page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first().click();
      await page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
            (el.textContent || '').includes('Ring buffer stabilized.'),
          ),
        null,
        { timeout: 20_000 },
      );
      await sleep(280);
    }

    // =========================================================================
    // CLIP 1: `01-complex-thread.mp4` (`liveSec = 11.20s`, capture ~12.6s)
    // Pre-seeded Turn 1 audit in the SAME active thread -> Live Turn 2 webhook
    // idempotency & backpressure implementation + rich Interactive Show Canvas
    // opening live in RightDock alongside real live quotas (zero RAM pill).
    // =========================================================================
    if (shouldRun('01-complex-thread')) {
    await enterKiteCoreThread(page, 'Gemini 4 Neon');

    // Pre-seed Turn 1 in the SAME active thread BEFORE recording so Clip 1 opens as an extended working session
    const turn1Composer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    await turn1Composer.fill('Audit duplicate webhook bursts and backpressure drops in src/runtime.ts');
    await page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first().click();
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('BACKPRESSURE_POLICY'),
        ),
      null,
      { timeout: 45_000 },
    );
    await sleep(220);

    const composer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    const composerBox = await composer.boundingBox();
    await placeCursorSilently(page, (composerBox?.x ?? 520) + 120, (composerBox?.y ?? 790) + 22);
    await sleep(200);

    await recorder.start('01-complex-thread');
    await sleep(60);

    await clickLocatorOrganic(page, composer, recorder, {
      durationMs: 180,
      hoverDwellMs: 50,
      settleAfterMs: 50,
    });
    console.log(`[clip1:beforeType] elapsed=${recorder.elapsedMs()}ms`);
    await typeHuman(
      page,
      'Implement idempotent webhook queue with bounded backpressure',
      recorder,
      { minCharMs: 18, spanMs: 9, chunkSize: 1, useInsertText: true },
    );
    console.log(`[clip1:afterType] elapsed=${recorder.elapsedMs()}ms`);
    await sleep(100);

    const sendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
    await clickLocatorOrganic(page, sendBtn, recorder, {
      durationMs: 240,
      hoverDwellMs: 70,
      settleAfterMs: 70,
    });
    console.log(`[clip1:afterSend] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 940, 480, { durationMs: 320 });

    // Wait until ACP begins streaming Turn 2 markdown, then open the live Interactive Show Canvas
    await page.waitForFunction(
      () =>
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('Webhook Idempotency & Backpressure Engine'),
        ),
      null,
      { timeout: 22_000 },
    );
    console.log(`[clip1:afterStreamStart] elapsed=${recorder.elapsedMs()}ms`);

    const showResult = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (typeof invoke !== 'function') return { ok: false, reason: 'no invoke' };
      const selectedRow = document.querySelector('.chat-thread-row--selected[data-thread-id]');
      let threadId = selectedRow?.getAttribute('data-thread-id') || null;
      if (!threadId) {
        const res = await invoke('list_chat_summaries', {}).catch(() => null);
        const summaries = Array.isArray(res?.summaries) ? res.summaries : [];
        const match =
          summaries.find((s) =>
            /webhook|idempotency/i.test(`${s?.title || ''} ${s?.lastMessagePreview || ''}`),
          ) || summaries[0];
        threadId = match?.id || null;
      }
      if (!threadId) return { ok: false, reason: 'no active threadId' };
      try {
        const res = await invoke('show_upsert_view', {
          input: {
            thread_id: threadId,
            pane: 'webhook-telemetry',
            title: 'Webhook Queue Telemetry',
            placement: 'right',
            blocks: [
              {
                type: 'stats',
                title: 'Queue & Dedupe KPIs',
                items: [
                  {
                    label: 'Pipe p99',
                    value: '1.18 ms',
                    delta: '-42%',
                    good: true,
                    spark: [2.42, 2.11, 1.76, 1.44, 1.25, 1.18],
                  },
                  { label: 'Drops', value: '0', delta: '24/24 green', good: true },
                  { label: 'Dedupe Rate', value: '99.98%', delta: '300s TTL', good: true },
                ],
              },
              {
                type: 'chart',
                title: 'Ingress Latency (ms)',
                kind: 'area',
                unit: 'ms',
                x: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'],
                y: [
                  { name: 'p99', values: [2.42, 2.11, 1.76, 1.44, 1.25, 1.18] },
                  { name: 'p50', values: [0.94, 0.86, 0.72, 0.61, 0.53, 0.48] },
                ],
              },
              {
                type: 'flow',
                title: 'Webhook Pipeline',
                direction: 'right',
                nodes: [
                  { id: 'ingress', label: 'Ingress', kind: 'round' },
                  { id: 'dedupe', label: 'Dedupe', kind: 'decision' },
                  { id: 'queue', label: 'Queue', kind: 'box' },
                  { id: 'worker', label: 'Worker', kind: 'round' },
                ],
                edges: [
                  { from: 'ingress', to: 'dedupe', label: 'TTL' },
                  { from: 'dedupe', to: 'queue', label: '256 cap' },
                  { from: 'queue', to: 'worker', label: '1.18ms' },
                ],
              },
            ],
          },
        });
        return { ok: true, threadId, pane: res?.view?.pane || 'webhook-telemetry' };
      } catch (err) {
        return { ok: false, threadId, reason: String(err) };
      }
    });
    console.log('[clip1:showCanvas]', JSON.stringify(showResult));

    await page.waitForSelector('[data-testid="show-panel"]', { state: 'visible', timeout: 8_000 }).catch(() => {});
    await page.waitForFunction(
      () => {
        const hasText = Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('24/24 tests passing.'),
        );
        const sendReady = Boolean(
          document.querySelector('.chat-surface--thread button.kite-composer-action-btn--send'),
        );
        return hasText && sendReady;
      },
      null,
      { timeout: 25_000 },
    );
    console.log(`[clip1:afterDone] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 1180, 410, { durationMs: 360 });
    await glideCursor(page, 1380, 845, { durationMs: 360 });
    await recorder.padToMinDuration(11_400);
    recordFinishedClip(
      '01-complex-thread.mp4',
      await recorder.stop('01-complex-thread.mp4', { liveSec: 10.133 }),
    );
    await snapKey(page, '01-complex-thread-key.png', manifest, stageDir);
    }

    // =========================================================================
    // CLIP 6: `06-agentic-browser.mp4` (`liveSec = 11.20s`, capture ~12.6s)
    // In-process dark-mode Webhook & Checkout QA Console served on 127.0.0.1 ->
    // Thread prompt triggers Kite's real embedded RightDock Browser via
    // `browser_agent_action` (live agent cursor filling #event-id-input &
    // clicking "Trigger Duplicate Webhook" + BrowserCostStrip + real child
    // WebView2 frames composited pixel-accurately onto `.browser-runtime__anchor`).
    // =========================================================================
    if (shouldRun('06-agentic-browser')) {
    const qaHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Webhook & Checkout QA Console</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 14px;
        background: #0a0c10;
        color: #f3f5fa;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
        font-size: 13px;
        line-height: 1.4;
      }
      .shell { display: flex; flex-direction: column; gap: 11px; }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 12px;
        background: #11151d;
        border: 1px solid rgba(255,255,255,0.09);
        border-radius: 10px;
      }
      .hdr-title { font-weight: 600; font-size: 13.5px; letter-spacing: -0.01em; }
      .hdr-sub { font-size: 11px; color: #8c96aa; margin-top: 2px; font-family: ui-monospace, Consolas, monospace; }
      .pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-family: ui-monospace, Consolas, monospace;
        background: rgba(74, 222, 128, 0.12);
        border: 1px solid rgba(74, 222, 128, 0.3);
        color: #4ade80;
        white-space: nowrap;
      }
      .dot { width: 6px; height: 6px; border-radius: 999px; background: #4ade80; }
      .metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
      .metric {
        padding: 9px 10px;
        background: #10131a;
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 9px;
      }
      .metric-lbl { font-size: 10.5px; color: #8c96aa; text-transform: uppercase; letter-spacing: 0.06em; }
      .metric-val { font-size: 15px; font-weight: 600; margin-top: 2px; font-family: ui-monospace, Consolas, monospace; color: #f8fafc; }
      .card {
        padding: 12px;
        background: #10131a;
        border: 1px solid rgba(255,255,255,0.09);
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      label { display: block; font-size: 11px; color: #9aa5ba; margin-bottom: 4px; font-weight: 500; }
      input {
        width: 100%;
        height: 32px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid rgba(255,255,255,0.12);
        background: #090b0f;
        color: #f8fafc;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
      }
      input:focus { outline: none; border-color: #5c8fff; }
      button#trigger-btn {
        width: 100%;
        height: 34px;
        border-radius: 8px;
        border: 1px solid rgba(92, 143, 255, 0.55);
        background: linear-gradient(180deg, #2d5be3 0%, #2449ba 100%);
        color: #ffffff;
        font-weight: 600;
        font-size: 12.5px;
        cursor: pointer;
      }
      .status-box {
        padding: 11px 12px;
        border-radius: 10px;
        border: 1px solid rgba(226, 192, 134, 0.32);
        background: rgba(226, 192, 134, 0.08);
      }
      .status-box.verified {
        border-color: rgba(74, 222, 128, 0.45);
        background: rgba(74, 222, 128, 0.11);
      }
      .status-head { font-weight: 600; font-size: 13px; color: #e2c086; font-family: ui-monospace, Consolas, monospace; }
      .status-box.verified .status-head { color: #4ade80; }
      .status-sub { font-size: 11.5px; color: #b5bfd4; margin-top: 3px; }
      .log { display: flex; flex-direction: column; gap: 6px; }
      .log-title { font-size: 11px; color: #8c96aa; text-transform: uppercase; letter-spacing: 0.06em; }
      .log-row {
        padding: 7px 9px;
        border-radius: 8px;
        background: #0d1016;
        border: 1px solid rgba(255,255,255,0.07);
        font-family: ui-monospace, Consolas, monospace;
        font-size: 11px;
        color: #cbd5e1;
        display: flex;
        justify-content: space-between;
        gap: 6px;
      }
      .log-row.new { border-color: rgba(74, 222, 128, 0.35); color: #dcfce7; }
      .ok-tag { color: #4ade80; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="shell">
      <div class="hdr">
        <div>
          <div class="hdr-title">Webhook & Checkout QA Console</div>
          <div class="hdr-sub">kite-core · /webhooks/checkout</div>
        </div>
        <span class="pill"><span class="dot"></span>0 console errors</span>
      </div>
      <div class="metrics">
        <div class="metric"><div class="metric-lbl">Dedupe TTL</div><div class="metric-val">300s</div></div>
        <div class="metric"><div class="metric-lbl">Queue Cap</div><div class="metric-val">256</div></div>
        <div class="metric"><div class="metric-lbl">Pipe p99</div><div class="metric-val">1.18ms</div></div>
      </div>
      <div class="card">
        <div>
          <label for="event-id-input">Webhook Event ID</label>
          <input id="event-id-input" aria-label="Webhook Event ID" placeholder="wh_evt_0942_retry" value="" />
        </div>
        <div>
          <label for="idem-key-input">Idempotency Key</label>
          <input id="idem-key-input" aria-label="Idempotency Key" value="idem_chk_88a1f" />
        </div>
        <button id="trigger-btn" type="button">Trigger Duplicate Webhook</button>
      </div>
      <div id="qa-status-card" class="status-box">
        <div id="qa-status-head" class="status-head">READY · 1st delivery committed ($49.00)</div>
        <div id="qa-status-sub" class="status-sub">Awaiting duplicate replay verification for idem_chk_88a1f</div>
      </div>
      <div class="log">
        <div class="log-title">Live Delivery Log</div>
        <div id="delivery-log">
          <div class="log-row"><span>POST /webhooks/checkout · #1</span><span class="ok-tag">201 · $49.00</span></div>
        </div>
      </div>
    </div>
    <script>
      document.getElementById('trigger-btn').addEventListener('click', () => {
        const evt = document.getElementById('event-id-input').value.trim() || 'wh_evt_0942_retry';
        const key = document.getElementById('idem-key-input').value.trim() || 'idem_chk_88a1f';
        const box = document.getElementById('qa-status-card');
        box.classList.add('verified');
        document.getElementById('qa-status-head').textContent = '200 OK · Deduplicated · 0 duplicate charges';
        document.getElementById('qa-status-sub').textContent =
          'Event ' + evt + ' matched ' + key + ' inside 300s TTL · 0 console errors';
        const log = document.getElementById('delivery-log');
        const row = document.createElement('div');
        row.className = 'log-row new';
        row.innerHTML = '<span>REPLAY ' + evt + '</span><span class="ok-tag">200 OK · 0 charges</span>';
        log.prepend(row);
      });
    </script>
  </body>
</html>`;

    const qaServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(qaHtml);
    });
    await new Promise((resolve, reject) => {
      qaServer.once('error', reject);
      qaServer.listen(0, '127.0.0.1', () => resolve());
    });
    const qaPort = qaServer.address().port;
    const qaUrl = `http://127.0.0.1:${qaPort}/`;
    console.log(`[clip6:server] Webhook QA Console listening on ${qaUrl}`);

    let openedSurfaceId = null;
    let pollingFrames = false;
    let mirroredCount = 0;

    try {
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
      const bComposer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
      const bBox = await bComposer.boundingBox();
      await placeCursorSilently(page, (bBox?.x ?? 520) + 120, (bBox?.y ?? 790) + 22);
      await sleep(180);

      await recorder.start('06-agentic-browser');
      await sleep(120);

      await clickLocatorOrganic(page, bComposer, recorder, {
        durationMs: 180,
        hoverDwellMs: 50,
        settleAfterMs: 50,
      });
      await typeHuman(
        page,
        'Test the Webhook QA Console in the embedded browser for retries',
        recorder,
        { minCharMs: 18, spanMs: 8, chunkSize: 1, useInsertText: true },
      );
      await sleep(60);

      const bSendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
      await clickLocatorOrganic(page, bSendBtn, recorder, {
        durationMs: 200,
        hoverDwellMs: 50,
        settleAfterMs: 60,
      });
      await glideCursor(page, 940, 460, { durationMs: 280 });

      // Wait briefly for threadId to resolve, then open the real RightDock Browser via `browser_agent_action`
      const activeThreadId = await page
        .evaluate(async () => {
          const selectedRow = document.querySelector('.chat-thread-row--selected[data-thread-id]');
          if (selectedRow?.getAttribute('data-thread-id')) return selectedRow.getAttribute('data-thread-id');
          const invoke = window.__TAURI_INTERNALS__?.invoke;
          if (typeof invoke !== 'function') return 'trailer-v9-browser-thread';
          const res = await invoke('list_chat_summaries', {}).catch(() => null);
          const summaries = Array.isArray(res?.summaries) ? res.summaries : [];
          return summaries[0]?.id || 'trailer-v9-browser-thread';
        })
        .catch(() => 'trailer-v9-browser-thread');

      const openRes = await page.evaluate(
        async ({ url, tid }) => {
          const invoke = window.__TAURI_INTERNALS__?.invoke;
          if (typeof invoke !== 'function') return { ok: false };
          return invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'open',
              url,
              width: 440,
              height: 676,
              mobile: false,
              waitUntil: 'load',
              includeSnapshot: true,
              mode: 'auto',
              threadId: tid,
              sessionId: 'trailer-v9-browser-sess',
            },
          });
        },
        { url: qaUrl, tid: activeThreadId },
      );
      openedSurfaceId = openRes?.surfaceId || null;
      console.log(`[clip6:open] surfaceId=${openedSurfaceId} ok=${openRes?.ok} elapsed=${recorder.elapsedMs()}ms err=${openRes?.error || 'none'}`);
      if (!openRes?.ok || !openedSurfaceId) {
        throw new Error(`Clip 6 browser open failed: ${JSON.stringify(openRes)}`);
      }

      // Reveal BrowserCostStrip cleanly so cost telemetry is visible above the viewport
      const costToggleBtn = page.locator('[data-testid="browser-cost-toggle-btn"]').first();
      if (await costToggleBtn.isVisible().catch(() => false)) {
        const costStrip = page.locator('[data-testid="browser-cost-strip"]').first();
        if (!(await costStrip.isVisible().catch(() => false))) {
          await costToggleBtn.click().catch(() => {});
          await costStrip.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => {});
        }
      }
      await page
        .waitForFunction(
          () => {
            const el = document.querySelector('.browser-runtime__anchor');
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 200 && r.height > 200;
          },
          null,
          { timeout: 6_000 },
        )
        .catch(() => {});
      await sleep(280);

      // Mirror live child WebView2 COM CDP screenshots (with real agent cursor overlay) directly into
      // `.browser-runtime__anchor` using strictly serialized, offscreen-decoded swaps (never racing
      // concurrently with `browser_agent_action` or DirectComposition resizes!).
      let loggedMirrorDims = false;
      const mirrorChildFrame = async () => {
        if (!openedSurfaceId) return false;
        const info = await page
          .evaluate(async (sid) => {
            const invoke = window.__TAURI_INTERNALS__?.invoke;
            if (typeof invoke !== 'function') return { ok: false };
            const shot = await invoke('capture_browser_surface_screenshot', {
              request: {
                supportedSchemaVersion: 1,
                surfaceId: sid,
                format: 'jpeg',
                quality: 90,
                recordCost: false,
                maxEdge: 1200,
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
            // Reject transient/corrupted DirectComposition resize frames (expect clean portrait aspect)
            const nw = pre.naturalWidth || 0;
            const nh = pre.naturalHeight || 0;
            const expectedAspect = ar.width > 0 && ar.height > 0 ? ar.width / ar.height : 0.65;
            const actualAspect = nh > 0 ? nw / nh : 0;
            if (nw < 360 || nh < 440 || Math.abs(actualAspect - expectedAspect) > 0.25) {
              return { ok: false, rejected: true, nw, nh, aw: Math.round(ar.width), ah: Math.round(ar.height) };
            }
            let img = document.getElementById('kite-v9-browser-mirror');
            if (!img) {
              img = document.createElement('img');
              img.id = 'kite-v9-browser-mirror';
              img.style.cssText =
                'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:top left;display:block;pointer-events:none;z-index:5;background:#090b10;';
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
            console.log(`[clip6:mirror] natural=${info.nw}x${info.nh} anchor=${info.aw}x${info.ah}`);
          }
          return true;
        }
        if (info?.rejected) {
          console.log(`[clip6:mirror] skipped transient frame ${info.nw}x${info.nh} (anchor=${info.aw}x${info.ah})`);
        }
        return false;
      };

      // Perform an initial real agent `hover` on `#event-id-input` BEFORE mirroring the first frame so
      // WebView2 commits a clean 1.75x compositor paint after `setDeviceMetricsOverride(440, 676)`
      // (eliminating the transient first-frame 2x2 DirectComposition tile artifact!).
      await page.evaluate(async (sid) => {
        return window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
          request: {
            supportedSchemaVersion: 1,
            action: 'act',
            surfaceId: sid,
            sessionId: 'trailer-v9-browser-sess',
            step: { op: 'hover', selector: '#event-id-input' },
          },
        });
      }, openedSurfaceId).catch(() => {});
      await sleep(220);
      await mirrorChildFrame();

      if (openedSurfaceId) {
        await sleep(200);
        const fillRes = await page.evaluate(async (sid) => {
          return window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'act',
              surfaceId: sid,
              sessionId: 'trailer-v9-browser-sess',
              step: { op: 'fill', selector: '#event-id-input', value: 'wh_evt_0942_retry' },
            },
          });
        }, openedSurfaceId);
        console.log(`[clip6:fill] ok=${fillRes?.ok} err=${fillRes?.error || 'none'}`);
        if (!fillRes?.ok) throw new Error(`Clip 6 fill failed: ${JSON.stringify(fillRes)}`);
        await sleep(120);
        await mirrorChildFrame();
        await sleep(260);

        const clickRes = await page.evaluate(async (sid) => {
          return window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'act',
              surfaceId: sid,
              sessionId: 'trailer-v9-browser-sess',
              step: { op: 'click', selector: '#trigger-btn' },
            },
          });
        }, openedSurfaceId);
        console.log(`[clip6:click] ok=${clickRes?.ok} err=${clickRes?.error || 'none'}`);
        if (!clickRes?.ok) throw new Error(`Clip 6 click failed: ${JSON.stringify(clickRes)}`);
        await sleep(120);
        await mirrorChildFrame();
        await sleep(260);

        const assertRes = await page.evaluate(async (sid) => {
          return window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'act',
              surfaceId: sid,
              sessionId: 'trailer-v9-browser-sess',
              step: { op: 'assert_text', selector: '#qa-status-head', text: '200 OK · Deduplicated' },
            },
          });
        }, openedSurfaceId);
        console.log(`[clip6:assert] ok=${assertRes?.ok} err=${assertRes?.error || 'none'}`);
        if (!assertRes?.ok) throw new Error(`Clip 6 assert_text failed: ${JSON.stringify(assertRes)}`);

        await page.evaluate(async (sid) => {
          await window.__TAURI_INTERNALS__?.invoke('browser_agent_action', {
            request: {
              supportedSchemaVersion: 1,
              action: 'snapshot',
              surfaceId: sid,
              sessionId: 'trailer-v9-browser-sess',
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
                sessionId: 'trailer-v9-browser-sess',
              },
            });
          },
          { sid: openedSurfaceId, tid: activeThreadId },
        );
        await sleep(160);
        await mirrorChildFrame();
      }

      await page
        .waitForFunction(
          () =>
            Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
              (el.textContent || '').includes('0 duplicate charges'),
            ),
          null,
          { timeout: 15_000 },
        )
        .catch(() => {});
      await mirrorChildFrame();
      console.log(`[clip6:afterDone] elapsed=${recorder.elapsedMs()}ms mirroredFrames=${mirroredCount}`);

      await glideCursor(page, 1380, 845, { durationMs: 320 });
      await recorder.padToMinDuration(11_400);
      await mirrorChildFrame();

      recordFinishedClip(
        '06-agentic-browser.mp4',
        await recorder.stop('06-agentic-browser.mp4', { liveSec: 10.133 }),
      );
      await snapKey(page, '06-agentic-browser-key.png', manifest, stageDir);
    } finally {
      pollingFrames = false;
      if (openedSurfaceId) {
        await page
          .evaluate(async (sid) => {
            await window.__TAURI_INTERNALS__?.invoke('close_browser_surface', {
              request: { supportedSchemaVersion: 1, surfaceId: sid, descriptorId: 'browser-main' },
            }).catch(() => {});
          }, openedSurfaceId)
          .catch(() => {});
      }
      await closeRightDockIfOpen(page).catch(() => {});
      qaServer.close();
    }
    }

    // =========================================================================
    // CLIP 2: `02-real-agy-code.mp4` (`liveSec = 12.70s`, capture ~14.2s)
    // Real WorkspaceEmptyLauncher -> click Antigravity -> REAL `agy.exe` inside
    // Kite's real ConPTY pane (zero email pill in CodePaneHeader!), executes a
    // real live engineering diff-review task on `src/runtime.ts` while Code
    // Mode's focused `Diffs` panel opens side-by-side!
    // =========================================================================
    if (shouldRun('02-real-agy-code')) {
    await closeRightDockIfOpen(page);
    await switchWorkModeViaCommandPalette(page, 'code');

    await page.waitForSelector('section.workspace-empty', { state: 'visible', timeout: 15_000 });
    const wsItem = page.locator('[data-testid="sidebar"] button', { hasText: 'kite-core' }).first();
    if (await wsItem.isVisible().catch(() => false)) {
      await wsItem.click().catch(() => {});
      await sleep(220);
    }

    const agyCard = page
      .locator('button.workspace-empty__agent')
      .filter({ hasText: /Antigravity/i })
      .first();
    await agyCard.waitFor({ state: 'visible', timeout: 10_000 });

    const resetCanvasStats = async () => {
      await page.evaluate(() => {
        if (window.__kiteCanvasStats) {
          window.__kiteCanvasStats.calls = 0;
          window.__kiteCanvasStats.scrubs = 0;
          window.__kiteCanvasStats.hasLogo = false;
          window.__kiteCanvasStats.hasPromptReady = false;
          window.__kiteCanvasStats.hasTrust = false;
          window.__kiteCanvasStats.hasUsage = false;
          window.__kiteCanvasStats.hasTaskOutput = false;
          window.__kiteCanvasStats.taskOutputCount = 0;
          window.__kiteCanvasStats.trackPromptSent = false;
          window.__kiteCanvasStats.recent = [];
        }
      });
    };

    // Start `02-real-agy-code` on a 100% CLEAN git working tree (0 changed files) so Diffs never
    // shows pre-baked edits before real `agy.exe` actually edits `src/runtime.ts` on camera!
    await execFileAsync('git', ['checkout', '--', 'src/runtime.ts'], {
      cwd: demoWorkspaceDir,
      windowsHide: true,
    }).catch(() => {});

    // Pre-trust `~/.kite-demo/kite-core` BEFORE recording so Clip 2 opens straight into the
    // genuine official colorful Antigravity CLI logo (`>` ready).
    await resetCanvasStats();
    await agyCard.click();
    const termCanvas = page.locator('canvas.terminal-canvas-surface').first();
    await termCanvas.waitFor({ state: 'visible', timeout: 15_000 });
    await page
      .waitForFunction(
        () => Boolean(window.__kiteCanvasStats?.hasTrust || window.__kiteCanvasStats?.hasPromptReady),
        null,
        { timeout: 10_000 },
      )
      .catch(() => {});
    const preStats = await page.evaluate(() => window.__kiteCanvasStats || null);
    console.log('[clip2:prewarm] canvas stats:', JSON.stringify(preStats));
    if (preStats?.hasTrust) {
      await termCanvas.click().catch(() => {});
      await page.keyboard.press('Enter'); // confirm "Yes, I trust this folder"
      await page
        .waitForFunction(() => Boolean(window.__kiteCanvasStats?.hasPromptReady), null, { timeout: 10_000 })
        .catch(() => {});
    }
    await sleep(300);

    // Focus terminal, dismiss any mode hint, and clear any stray ConPTY resize sequence (`Ctrl+U`)
    await termCanvas.click().catch(() => {});
    await page.keyboard.press('Escape');
    await sleep(320);
    await page.keyboard.press('Control+u');
    await sleep(180);

    const termBox = await termCanvas.boundingBox();
    await placeCursorSilently(page, (termBox?.x ?? 340) + 460, (termBox?.y ?? 340) + 210);
    await sleep(120);

    await recorder.start('02-real-agy-code');
    await sleep(60);

    // Give real `agy.exe` (`--mode auto`) a real edit task on `src/runtime.ts`
    await typeHuman(
      page,
      'Add export const BACKPRESSURE_POLICY = { maxQueueDepth: 256, dedupeWindowMs: 300_000 } to src/runtime.ts and summarize in 2 bullets',
      recorder,
      { minCharMs: 14, spanMs: 5, chunkSize: 1, useInsertText: true },
    );
    await page.evaluate(() => {
      if (window.__kiteCanvasStats) {
        window.__kiteCanvasStats.trackPromptSent = true;
      }
    });
    await sleep(60);
    recorder.markEnter();
    await page.keyboard.press('Enter');
    console.log(`[clip2:afterEnter] elapsed=${recorder.elapsedMs()}ms`);

    // WAIT CAUSALLY until real `agy.exe` genuinely modifies `src/runtime.ts` on disk AND streams output!
    const editDeadline = Date.now() + 34_000;
    let fileEdited = false;
    while (Date.now() < editDeadline) {
      const { stdout } = await execFileAsync('git', ['status', '--porcelain', 'src/runtime.ts'], {
        cwd: demoWorkspaceDir,
        windowsHide: true,
      }).catch(() => ({ stdout: '' }));
      if ((stdout || '').trim().length > 0) {
        fileEdited = true;
        break;
      }
      await sleep(350);
    }
    recorder.markCue('editLandedSec');
    console.log(`[clip2:editLanded] fileEdited=${fileEdited} elapsed=${recorder.elapsedMs()}ms`);

    // Wait briefly for `agy.exe` to finish printing its 2-bullet summary right after the edit lands
    await page
      .waitForFunction(
        () => Boolean(window.__kiteCanvasStats?.hasTaskOutput && (window.__kiteCanvasStats?.taskOutputCount || 0) >= 3),
        null,
        { timeout: 6_500 },
      )
      .catch(() => {});
    await sleep(950);
    console.log(
      `[clip2:taskOutput] elapsed=${recorder.elapsedMs()}ms stats=${JSON.stringify(
        await page.evaluate(() => window.__kiteCanvasStats || null),
      )}`,
    );

    // ONLY NOW — AFTER `agy.exe` edited `src/runtime.ts` and responded — open Right `Diffs` causally!
    recorder.markCue('diffsOpenedSec');
    const diffsToggleBtn = page
      .locator('button.code-workbench-action-btn[aria-label="Diffs"]')
      .first();
    if (await diffsToggleBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, diffsToggleBtn, recorder, {
        durationMs: 220,
        hoverDwellMs: 45,
        settleAfterMs: 80,
      });
      const retryBtn = page
        .locator('[data-testid="app-browser-sidebar"] button', { hasText: /^Retry$/ })
        .first();
      if (await retryBtn.isVisible().catch(() => false)) {
        await retryBtn.click().catch(() => {});
      }
      await page
        .waitForFunction(
          () =>
            Boolean(
              document.querySelector('[data-testid="app-browser-sidebar"] .diffs-focused-content') &&
                !document.body.innerText.includes('Loading diff for'),
            ),
          null,
          { timeout: 8_000 },
        )
        .catch(() => {});
      console.log(`[clip2:afterDiffs] elapsed=${recorder.elapsedMs()}ms`);
      await glideCursor(page, 1140, 440, { durationMs: 260 });
    }

    // Park cursor cleanly off the diff code lines and dwell 2.0s so viewer inspects both completed Terminal & fresh Diffs
    await glideCursor(page, 1392, 858, { durationMs: 260 });
    await sleep(1_850);

    await recorder.padToMinDuration(8_800);
    const liveSec = Number(Math.max(7.9, recorder.elapsedMs() / 1000 - 0.12).toFixed(3));
    recordFinishedClip(
      '02-real-agy-code.mp4',
      await recorder.stop('02-real-agy-code.mp4', { liveSec }),
    );
    await snapKey(page, '02-real-agy-code-key.png', manifest, stageDir);
    }

    // =========================================================================
    // CLIP 3: `03-subagents-expanded.mp4` (`liveSec = 11.00s`, capture ~12.4s)
    // Start recording right as delegation prompt is sent -> watch 3 substantive
    // subagents (`Replay Auditor`, `Dedupe Verifier`, `Retry Benchmarker`)
    // spawn & run live -> click left-sidebar `Expand subagents for ...` ->
    // open RightDock run card -> parent thread finishes cleanly before liveSec!
    // =========================================================================
    if (shouldRun('03-subagents-expanded')) {
    await closeRightDockIfOpen(page);
    await enterKiteCoreThread(page, 'Gemini 4 Neon');
    await sleep(180);

    const subComposer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    await subComposer.fill(
      'Split webhook idempotency rollout across subagents: audit replay races, verify lock-free dedupe tests, and benchmark retry p99',
    );
    const subSendBtn = page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first();
    const sendBox = await subSendBtn.boundingBox().catch(() => null);
    await placeCursorSilently(page, (sendBox?.x ?? 880) - 65, (sendBox?.y ?? 810) - 18);
    await sleep(160);

    await recorder.start('03-subagents-expanded');
    await sleep(160);
    await clickLocatorOrganic(page, subSendBtn, recorder, {
      durationMs: 240,
      hoverDwellMs: 70,
      settleAfterMs: 70,
    });
    console.log(`[clip3:afterSend] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 620, 480, { durationMs: 340 });

    await page.waitForFunction(
      () => {
        const text = document.body.innerText || '';
        return (
          Boolean(document.querySelector('[data-testid="subagent-disclosure-group"]')) ||
          text.includes('Replay Auditor') ||
          text.includes('Dedupe Verifier')
        );
      },
      null,
      { timeout: 20_000 },
    );
    console.log(`[clip3:afterSpawn] elapsed=${recorder.elapsedMs()}ms`);

    const disclosureToggle = page
      .locator('[data-testid="subagent-disclosure-group"] button.chat-subagent-group__toggle')
      .first();
    if (await disclosureToggle.isVisible().catch(() => false)) {
      if ((await disclosureToggle.getAttribute('aria-expanded')) === 'false') {
        await disclosureToggle.click().catch(() => {});
      }
    }

    const expandSidebarSubBtn = page
      .locator('[data-testid="sidebar"] button[aria-label^="Expand subagents for"]')
      .first();
    await expandSidebarSubBtn.waitFor({ state: 'visible', timeout: 8_000 }).catch(() => {});
    console.log(`[clip3:afterWaitSidebarExpand] elapsed=${recorder.elapsedMs()}ms visible=${await expandSidebarSubBtn.isVisible().catch(() => false)}`);
    if (await expandSidebarSubBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, expandSidebarSubBtn, recorder, {
        durationMs: 240,
        hoverDwellMs: 60,
        settleAfterMs: 140,
      });
    }

    const sidePanelToggle = page.locator('[data-testid="side-panel-toggle"]').first();
    if (
      (await sidePanelToggle.isVisible().catch(() => false)) &&
      !(await page.locator('button[aria-label="New tab"]').first().isVisible().catch(() => false))
    ) {
      await clickLocatorOrganic(page, sidePanelToggle, recorder, {
        durationMs: 240,
        hoverDwellMs: 60,
        settleAfterMs: 120,
      });
    }
    await openSubagentsRightDockTab(page);
    const subagentsToggle = page.locator('[data-testid="all-threads-subagents-toggle"]').first();
    if (await subagentsToggle.isVisible().catch(() => false)) {
      if ((await subagentsToggle.getAttribute('aria-expanded')) === 'false') {
        await subagentsToggle.click().catch(() => {});
      }
    }
    await page
      .waitForFunction(
        () => document.querySelectorAll('[data-testid="subagent-run-card"]').length >= 1,
        null,
        { timeout: 3_500 },
      )
      .catch(() => {});
    console.log(`[clip3:afterRightDockCards] elapsed=${recorder.elapsedMs()}ms`);

    const firstCard = page
      .locator('[data-testid="subagent-run-card"] button.subagent-run-card__trigger')
      .first();
    if (await firstCard.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, firstCard, recorder, {
        durationMs: 220,
        hoverDwellMs: 50,
        settleAfterMs: 120,
      });
      await page
        .waitForSelector('[data-testid="subagent-readonly-footer"]', { timeout: 2_000 })
        .catch(() => {});
      await glideCursor(page, 1140, 420, { durationMs: 280 });
    } else {
      // Fallback: click a live subagent card directly in the thread to open RightDock Inspector immediately
      const inlineCard = page
        .locator('[data-testid="subagent-disclosure-group"] button', {
          hasText: /Retry Benchmarker|Replay Auditor|Dedupe Verifier/i,
        })
        .first();
      if (await inlineCard.isVisible().catch(() => false)) {
        await clickLocatorOrganic(page, inlineCard, recorder, {
          durationMs: 220,
          hoverDwellMs: 50,
          settleAfterMs: 120,
        });
        await glideCursor(page, 1140, 420, { durationMs: 240 });
      }
    }
    console.log(`[clip3:afterCardClick] elapsed=${recorder.elapsedMs()}ms`);

    // Guarantee parent thread COMPLETELY finishes its synthesis response BEFORE liveSec (11.00s)
    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
            (el.textContent || '').includes('All 3 rollout tracks verified'),
          ),
        null,
        { timeout: 14_000 },
      )
      .catch(() => {});
    console.log(`[clip3:afterParentDone] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 1380, 845, { durationMs: 300 });

    await recorder.padToMinDuration(9_300);
    recordFinishedClip(
      '03-subagents-expanded.mp4',
      await recorder.stop('03-subagents-expanded.mp4', { liveSec: 8.0 }),
    );
    await snapKey(page, '03-subagents-expanded-key.png', manifest, stageDir);
    }

    // =========================================================================
    // CLIP 4: `04-kiteswarm-manada.mp4` (`liveSec = 14.00s`, capture ~15.4s)
    // Hero Showstopper: Genuine `/kite-swarm` thread card click -> La Manada!
    //   0.0–4.0s: Click `/kite-swarm` card -> RightDock Overview (wolves)
    //   4.0–7.1s: Graph -> Tactical Pack Field (`Open`)
    //   7.1–10.0s: Tactical Pack Field -> `Hex` mode
    //   10.0–14.0s: Orbital Constellation (`Mentions`) + hover-focus `@hunter`
    // =========================================================================
    if (shouldRun('04-kiteswarm-manada')) {
    await closeRightDockIfOpen(page);
    await enterKiteCoreThread(page, 'Gemini 4 Neon');
    await sleep(200);

    // Submit genuine `/kite-swarm` command (NEVER `/swarm`!)
    const swarmComposer = page.locator('.chat-surface--thread textarea.kite-composer-textarea').first();
    await swarmComposer.fill(
      '/kite-swarm Ship webhook idempotency v2: trace replay races, patch retry worker, verify load tests and release gate',
    );
    await page.locator('.chat-surface--thread button.kite-composer-action-btn--send').first().click();

    await page.waitForFunction(
      () =>
        Boolean(document.querySelector('button.chat-swarm-card')) &&
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes('coordinating live.'),
        ),
      null,
      { timeout: 25_000 },
    );
    // Let Pack workers post their initial @mention handoffs onto the real board before recording
    await sleep(2200);

    const swarmCardBtn = page.locator('button.chat-swarm-card').last();
    await swarmCardBtn.scrollIntoViewIfNeeded().catch(() => {});
    const cardBox = await swarmCardBtn.boundingBox().catch(() => null);
    await placeCursorSilently(page, (cardBox?.x ?? 520) + 90, (cardBox?.y ?? 540) - 42);
    await sleep(200);

    await recorder.start('04-kiteswarm-manada');
    // 0.0–4.0s: Click real `/kite-swarm` thread card -> opens RightDock into La Manada Overview
    await sleep(360);
    await clickLocatorOrganic(page, swarmCardBtn, recorder, {
      durationMs: 360,
      hoverDwellMs: 110,
      settleAfterMs: 240,
    });
    await page.waitForSelector('[data-testid="swarm-board-inspector"]', { state: 'visible', timeout: 15_000 });

    const swarmScopeBtn = page.locator('[data-testid="agents-scope-swarm"]').first();
    if (await swarmScopeBtn.isVisible().catch(() => false)) {
      if ((await swarmScopeBtn.getAttribute('aria-pressed')) !== 'true' && (await swarmScopeBtn.getAttribute('aria-selected')) !== 'true') {
        await swarmScopeBtn.click().catch(() => {});
      }
    }
    const overviewTab = page.locator('[data-testid="swarm-tab-overview"]').first();
    if (await overviewTab.isVisible().catch(() => false)) {
      await overviewTab.click().catch(() => {});
    }
    await page.waitForSelector('[data-testid="swarm-overview-tab"], [data-testid="swarm-pack-formation"]', { timeout: 10_000 }).catch(() => {});

    const packFormation = page.locator('[data-testid="swarm-pack-formation"] button').nth(1);
    if (await packFormation.isVisible().catch(() => false)) {
      await hoverLocatorOrganic(page, packFormation, { durationMs: 280, dwellMs: 340 });
    } else {
      await sleep(520);
    }
    await sleep(360);

    // 2.4–4.8s: Click Graph -> Tactical Pack Field (`Open`)
    const graphTab = page.locator('[data-testid="swarm-tab-graph"]').first();
    await clickLocatorOrganic(page, graphTab, recorder, {
      durationMs: 280,
      hoverDwellMs: 80,
      settleAfterMs: 180,
    });
    await page.waitForSelector('[data-testid="swarm-territory-map"]', { timeout: 8_000 }).catch(() => {});
    const openModeBtn = page.locator('[data-testid="swarm-territory-mode-open"]').first();
    if (await openModeBtn.isVisible().catch(() => false)) {
      const pressed = await openModeBtn.getAttribute('aria-pressed').catch(() => null);
      if (pressed !== 'true') {
        await openModeBtn.click().catch(() => {});
      }
    }
    await glideCursor(page, 1220, 480, { durationMs: 280 });
    await sleep(760);

    // 4.8–7.2s: Toggle Tactical Pack Field -> `Hex` mode
    const hexModeBtn = page.locator('[data-testid="swarm-territory-mode-hex"]').first();
    if (await hexModeBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, hexModeBtn, recorder, {
        durationMs: 260,
        hoverDwellMs: 70,
        settleAfterMs: 180,
      });
    }
    await glideCursor(page, 1220, 440, { durationMs: 260 });
    await sleep(760);

    // 7.2–10.13s: Switch to Orbital Constellation (`Mentions`) + hover-focus on `@hunter`
    const mentionsBtn = page.locator('[data-testid="swarm-graph-view-mentions"]').first();
    if (await mentionsBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, mentionsBtn, recorder, {
        durationMs: 260,
        hoverDwellMs: 80,
        settleAfterMs: 180,
      });
    }
    await page.waitForSelector('[data-testid="swarm-topology-svg"]', { timeout: 6_000 }).catch(() => {});
    const hunterNode = page.locator('[data-testid="swarm-topology-node-hunter"]').first();
    if (await hunterNode.isVisible().catch(() => false)) {
      await hoverLocatorOrganic(page, hunterNode, { durationMs: 320, dwellMs: 760 });
    } else {
      const anyNode = page.locator('[data-testid^="swarm-topology-node-"]').first();
      if (await anyNode.isVisible().catch(() => false)) {
        await hoverLocatorOrganic(page, anyNode, { durationMs: 320, dwellMs: 760 });
      }
    }

    await recorder.padToMinDuration(11_400);
    recordFinishedClip(
      '04-kiteswarm-manada.mp4',
      await recorder.stop('04-kiteswarm-manada.mp4', { liveSec: 10.133 }),
    );
    await snapKey(page, '04-kiteswarm-manada-key.png', manifest, stageDir);
    }

    // =========================================================================
    // CLIP 5: `05-agents-execute.mp4` (`liveSec = 11.00s`, capture ~12.4s)
    // Clean Templates browse (zero yellow "Needs setup" banner on frame 0) ->
    // clicks `Project Guardian` in Sidebar Agents Band -> executes live
    // release-gate audit completing before t = 9.5s alongside populated
    // `CONTROL PANEL` Work Items!
    // =========================================================================
    if (shouldRun('05-agents-execute')) {
    await closeRightDockIfOpen(page);
    const threadBtn = page.locator('fieldset[aria-label="Work mode"] button[data-label="Thread"]');
    if ((await threadBtn.getAttribute('aria-pressed').catch(() => null)) !== 'true') {
      await threadBtn.click().catch(() => {});
      await sleep(240);
    }
    const manageAgentsBtn = page.locator('[data-testid="sidebar-agents-manage"]').first();
    await manageAgentsBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await manageAgentsBtn.click();

    const agentsHub = page.locator('section.agents-hub');
    await agentsHub.waitFor({ state: 'visible', timeout: 10_000 });
    const hubTabs = agentsHub.locator('[role="tablist"][aria-label="Agents workspace sections"]');
    const templatesTab = hubTabs.getByRole('tab', { name: /Templates/i });
    await templatesTab.click();
    await sleep(240);

    // Pre-select a clean template (`Frontend Polish Specialist`, `needsSetup: null`) so frame 0 has zero yellow banner
    const codingCatBtn = agentsHub.locator('button', { hasText: /^Coding$/ }).first();
    if (await codingCatBtn.isVisible().catch(() => false)) {
      await codingCatBtn.click().catch(() => {});
      await sleep(160);
    }
    const cleanCodingCard = agentsHub.locator('button', { hasText: /Frontend Polish Specialist/i }).first();
    if (await cleanCodingCard.isVisible().catch(() => false)) {
      await cleanCodingCard.click().catch(() => {});
      await sleep(180);
    }

    // Expand Sidebar Agents Band (`+2 more`) before recording so `Project Guardian` is visibly listed on frame 0
    const showMoreAgentsBtn = page
      .locator('[data-testid="sidebar-agents-band"] button', { hasText: /^\+\d+\s+more/i })
      .first();
    if (await showMoreAgentsBtn.isVisible().catch(() => false)) {
      await showMoreAgentsBtn.click().catch(() => {});
      await sleep(180);
    }

    const releasesCatBtn = agentsHub.locator('button', { hasText: /^Releases$/ }).first();
    const releasesBox = await releasesCatBtn.boundingBox().catch(() => null);
    await placeCursorSilently(page, (releasesBox?.x ?? 380) + 20, (releasesBox?.y ?? 220) + 45);
    await sleep(160);

    await recorder.start('05-agents-execute');
    await sleep(180);

    // Tight fluid Templates browse (Releases -> PR Diff Reviewer, both clean with zero yellow banner)
    if (await releasesCatBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, releasesCatBtn, recorder, {
        durationMs: 220,
        hoverDwellMs: 60,
        settleAfterMs: 160,
      });
    }
    const prReviewerCard = agentsHub.locator('button', { hasText: /PR Diff Reviewer/i }).first();
    if (await prReviewerCard.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, prReviewerCard, recorder, {
        durationMs: 220,
        hoverDwellMs: 60,
        settleAfterMs: 160,
      });
    }

    // Open installed specialist `Project Guardian` from Sidebar Agents Band and execute a real live turn!
    const guardianSidebarBtn = page
      .locator('[data-testid="sidebar-agents-band"] button', { hasText: /Project Guardian/i })
      .first();
    await guardianSidebarBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await clickLocatorOrganic(page, guardianSidebarBtn, recorder, {
      durationMs: 260,
      hoverDwellMs: 70,
      settleAfterMs: 180,
    });

    const agentComposer = page.locator('.chat-composer textarea, textarea.kite-composer-textarea').first();
    await agentComposer.waitFor({ state: 'visible', timeout: 10_000 });
    await clickLocatorOrganic(page, agentComposer, recorder, {
      durationMs: 220,
      hoverDwellMs: 60,
      settleAfterMs: 60,
    });
    await typeHuman(
      page,
      'Audit webhook idempotency contract and release gate safety',
      recorder,
      { minCharMs: 22, spanMs: 10, chunkSize: 1, useInsertText: true },
    );
    await sleep(80);

    const agentSendBtn = page.locator('button.kite-composer-action-btn--send').first();
    if (await agentSendBtn.isVisible().catch(() => false)) {
      await clickLocatorOrganic(page, agentSendBtn, recorder, {
        durationMs: 220,
        hoverDwellMs: 60,
        settleAfterMs: 60,
      });
    } else {
      recorder.markEnter();
      await page.keyboard.press('Enter');
    }
    await glideCursor(page, 1140, 440, { durationMs: 320 });

    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
            (el.textContent || '').includes('Approve webhook dedupe schema v2'),
          ),
        null,
        { timeout: 18_000 },
      )
      .catch(() => {});
    console.log(`[clip5:afterDone] elapsed=${recorder.elapsedMs()}ms`);
    await glideCursor(page, 1380, 845, { durationMs: 320 });

    await recorder.padToMinDuration(11_400);
    recordFinishedClip(
      '05-agents-execute.mp4',
      await recorder.stop('05-agents-execute.mp4', { liveSec: 10.133 }),
    );
    await snapKey(page, '05-agents-execute-key.png', manifest, stageDir);
    }

    const stagedManifestTmp = path.join(stageDir, 'manifest.json.tmp');
    await fsp.writeFile(stagedManifestTmp, JSON.stringify(manifest, null, 2), 'utf8');
    await fsp.rename(stagedManifestTmp, path.join(stageDir, 'manifest.json'));
    captureCompleted = true;
  } catch (err) {
    await page
      .screenshot({ path: path.join(CAPTURES_DIR, 'FAILURE-capture.png'), fullPage: false })
      .catch(() => {});
    throw err;
  } finally {
    await cdp.detach().catch(() => {});
    await session.close();
    if (captureCompleted) {
      const stagedFiles = await fsp.readdir(stageDir);
      for (const name of stagedFiles) {
        if (name === 'manifest.json') continue;
        await fsp.copyFile(path.join(stageDir, name), path.join(CAPTURES_DIR, name));
      }
      const manifestTmp = path.join(CAPTURES_DIR, 'manifest.json.tmp');
      await fsp.copyFile(path.join(stageDir, 'manifest.json'), manifestTmp);
      await fsp.rename(manifestTmp, path.join(CAPTURES_DIR, 'manifest.json'));

      // Remove all obsolete v6 clips, old keyframes, and stale failure screenshots
      const expectedFiles = new Set([
        'manifest.json',
        ...Object.keys(manifest.clips),
        ...Object.keys(manifest.keyframes),
        ...Object.values(manifest.bridges).flatMap((b) => [b.first, b.last].filter(Boolean)),
      ]);
      const currentFiles = await fsp.readdir(CAPTURES_DIR);
      for (const existing of currentFiles) {
        if (!expectedFiles.has(existing) && !existing.startsWith('spot-')) {
          await fsp.rm(path.join(CAPTURES_DIR, existing), { force: true }).catch(() => {});
        }
      }
      console.log(`Capture v7 HiDPI complete! Atomic manifest saved to ${path.join(CAPTURES_DIR, 'manifest.json')}`);
    }
    await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(demoWorkspaceRoot, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(binSnapshot.snapshotDir, { recursive: true, force: true }).catch(() => {});
    if (distServer) {
      await new Promise((resolve) => distServer.close(() => resolve()));
    }
    if (distSnapshotDir) {
      await fsp.rm(distSnapshotDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error('Desktop capture v7 failed:', err);
  process.exit(1);
});
