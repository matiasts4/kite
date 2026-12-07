import manifestJson from '../public/captures/manifest.json';

export const VIDEO_FPS = 60;
export const TRANSITION_FRAMES = 36; // Smooth 0.60s (1 beat @ 100 BPM) S-curve Freeze-Frame Bridge transitions
export const BRIDGE_FRAMES = 36;     // First & last 36f of each desktop scene render crisp <Img> bridges

/**
 * Locked v10 100.80s (6048 exact frames @ 60fps = 42 musical bars @ 100 BPM) timeline.
 *
 * Tempo grid: 1 beat = 0.600s = 36f; 1 bar = 2.400s = 144f.
 *
 * Narrative Arc:
 *   - Cold Open (0.00s - 3.00s)
 *   - Act I (Thread Mode):
 *       01 · THREAD     (2.40s - 17.40s, 828f / 13.80s live)
 *       02 · BROWSER QA (16.80s - 31.80s, 828f / 13.80s live)
 *       03 · SUBAGENTS  (31.20s - 43.80s, 684f / 11.40s live)
 *       Swarm Bridge    (43.20s - 46.20s, /kite-swarm -> La Manada hardware ignition at f=2664 / 44.40s = Bar 18 Beat 3)
 *       04 · KITESWARM  (45.60s - 60.60s, 828f / 13.80s live)
 *       Agents Bridge   (60.00s - 63.00s, Specialists hardware ignition at f=3672 / 61.20s = Bar 25 Beat 3)
 *       05 · AGENTS     (62.40s - 75.00s, 684f / 11.40s live)
 *   - Act II (Code Mode):
 *       Mode Switch     (74.40s - 77.40s, Thread -> Code stadium pill snap at f=4536 / 75.60s = Bar 31 Beat 3)
 *       06 · CODE       (76.80s - 91.80s, 828f / 13.80s live)
 *   - Act III (Unified Closing):
 *       Closing         (91.20s - 100.80s, chime at f=5760 / 96.00s = Bar 40 Beat 1, clean 36f fade to 0.0)
 *
 * Frame math:
 *   Sum of 11 scenes (6408f) - 10 smooth 36f transitions (360f) = 6048 exact frames.
 *   Every desktop scene opens & closes with a 36f lossless <Img> Freeze-Frame Bridge
 *   (`*-first.png` / `*-last.png`), guaranteeing ZERO abrupt 0f hard cuts AND strictly
 *   <= 1 <OffthreadVideo> decoder active on any frame (0 decoders during all 10 transitions).
 */
export const SCENE_DURATIONS = {
  coldOpen: 180,          // 0.00s -> 3.00s   (global 0..180)
  complexThread: 900,     // 2.40s -> 17.40s  (global 144..1044; 36 + 828 live [13.80s] + 36)
  agenticBrowser: 900,    // 16.80s -> 31.80s (global 1008..1908; 36 + 828 live [13.80s] + 36)
  subagentsExpanded: 756, // 31.20s -> 43.80s (global 1872..2628; 36 + 684 live [11.40s] + 36)
  swarmBridge: 180,       // 43.20s -> 46.20s (global 2592..2772; snap at local f=72 = global f=2664 / 44.40s)
  kiteSwarmPack: 900,     // 45.60s -> 60.60s (global 2736..3636; 36 + 828 live [13.80s] + 36)
  agentsBridge: 180,      // 60.00s -> 63.00s (global 3600..3780; snap at local f=72 = global f=3672 / 61.20s)
  agentsExecute: 756,     // 62.40s -> 75.00s (global 3744..4500; 36 + 684 live [11.40s] + 36)
  modeSwitch: 180,        // 74.40s -> 77.40s (global 4464..4644; snap at local f=72 = global f=4536 / 75.60s)
  realAgyCode: 900,       // 76.80s -> 91.80s (global 4608..5508; 36 + 828 live [13.80s] + 36)
  unifiedClosing: 576,    // 91.20s -> 100.80s (global 5472..6048; chime at local f=288 = global f=5760 / 96.00s)
} as const;

export const TRANSITION_COUNT = 10;

export const TOTAL_DURATION_FRAMES =
  SCENE_DURATIONS.coldOpen +
  SCENE_DURATIONS.complexThread +
  SCENE_DURATIONS.agenticBrowser +
  SCENE_DURATIONS.subagentsExpanded +
  SCENE_DURATIONS.swarmBridge +
  SCENE_DURATIONS.kiteSwarmPack +
  SCENE_DURATIONS.agentsBridge +
  SCENE_DURATIONS.agentsExecute +
  SCENE_DURATIONS.modeSwitch +
  SCENE_DURATIONS.realAgyCode +
  SCENE_DURATIONS.unifiedClosing -
  TRANSITION_FRAMES * TRANSITION_COUNT;

/** Global & local frame indices for audio/visual synchronization anchors. */
export const TIMELINE_CUES = {
  t1StartGlobal: 144,               // 2.40s exact — Bar 1 beat 1 into 01 · THREAD
  t2StartGlobal: 1008,              // 16.80s exact — wipe into 02 · BROWSER QA
  t3StartGlobal: 1872,              // 31.20s exact — slide into 03 · SUBAGENTS
  t4StartGlobal: 2592,              // 43.20s exact — dissolve into Swarm Bridge
  swarmBridgeStartGlobal: 2592,
  swarmBridgeSnapGlobal: 2664,      // 44.40s exact — Bar 18 Beat 3 tactile /kite-swarm ignition
  swarmBridgeSnapLocal: 72,         // 2664 - 2592 (1.20s ignition beat)
  t5StartGlobal: 2736,              // 45.60s exact — La Manada hero lift & slide
  t6StartGlobal: 3600,              // 60.00s exact — dissolve into Agents Bridge
  agentsBridgeStartGlobal: 3600,
  agentsBridgeSnapGlobal: 3672,     // 61.20s exact — Bar 25 Beat 3 tactile Specialists ignition
  agentsBridgeSnapLocal: 72,        // 3672 - 3600 (1.20s ignition beat)
  t7StartGlobal: 3744,              // 62.40s exact — slide into 05 · AGENTS
  t8StartGlobal: 4464,              // 74.40s exact — dissolve into Code | Thread pill macro
  modeSwitchStartGlobal: 4464,
  modePillSnapGlobal: 4536,         // 75.60s exact — Bar 31 Beat 3 synced to pill-detent.wav
  modePillSnapLocal: 72,            // 4536 - 4464 (1.20s crisp snap delay)
  t9StartGlobal: 4608,              // 76.80s exact — directional match-slide into 06 · CODE
  t10StartGlobal: 5472,             // 91.20s exact — dissolve into Unified Closing
  unifiedClosingStartGlobal: 5472,
  closingChimeGlobal: 5760,         // 96.00s exact — Bar 40 Beat 1 synced to chime-resolve.wav
  closingChimeLocal: 288,           // 5760 - 5472
} as const;

export type CaptureClipKey =
  | '01-complex-thread.mp4'
  | '02-real-agy-code.mp4'
  | '03-subagents-expanded.mp4'
  | '04-kiteswarm-manada.mp4'
  | '05-agents-execute.mp4'
  | '06-agentic-browser.mp4';

export interface MeasuredRect {
  x: number;
  y: number;
  width: number;
  height: number;
  nx: number;
  ny: number;
}

export interface ClipCueEvent {
  type?: string;
  label?: string;
  timeSec: number;
}

export interface ClipCueMap {
  clicks?: number[];
  enters?: number[];
  enterSec?: number;
  typingStart?: number;
  typingEnd?: number;
}

export interface ClipBridgePair {
  first?: string;
  last?: string;
  liveSec?: number;
}

export interface CaptureClipMeta {
  file?: string;
  durationSec?: number;
  nbFrames?: number;
  width?: number;
  height?: number;
  activeFps?: number;
  rawSnapshots?: number;
  cueEvents?: ClipCueMap | ClipCueEvent[];
  bridges?: ClipBridgePair;
}

export interface KeyframeMetrics {
  workModeToggle?: MeasuredRect | null;
  rightDock?: MeasuredRect | null;
  sidebar?: MeasuredRect | null;
  composer?: MeasuredRect | null;
  terminal?: MeasuredRect | null;
  agentsHub?: MeasuredRect | null;
}

export interface CaptureManifestV7 {
  capturedAt?: string;
  fps?: number;
  viewport?: { width: number; height: number };
  clips?: Record<string, CaptureClipMeta>;
  bridges?: Record<string, ClipBridgePair>;
  keyframes?: Record<string, KeyframeMetrics>;
}

export const CAPTURE_MANIFEST = manifestJson as unknown as CaptureManifestV7;

function clipStem(clipKey: CaptureClipKey): string {
  return clipKey.replace(/\.mp4$/i, '');
}

export function resolveClipEntry(clipKey: CaptureClipKey): {
  file: string;
  meta: CaptureClipMeta | undefined;
} {
  const clips = CAPTURE_MANIFEST.clips ?? {};
  const direct = clips[clipKey];
  if (direct) {
    return { file: direct.file ?? clipKey, meta: direct };
  }
  return { file: clipKey, meta: undefined };
}

/**
 * Resolves exact lossless Freeze-Frame Bridge PNG paths (`<stem>-first.png` & `<stem>-last.png`)
 * from `manifest.json` (either per-clip `clip.bridges` or top-level `manifest.bridges`) with
 * deterministic filename fallbacks.
 */
export function resolveClipBridges(clipKey: CaptureClipKey): {
  firstFrameSrc: string;
  lastFrameSrc: string;
} {
  const stem = clipStem(clipKey);
  const clipMeta = CAPTURE_MANIFEST.clips?.[clipKey];
  const topBridges = CAPTURE_MANIFEST.bridges?.[clipKey] ?? CAPTURE_MANIFEST.bridges?.[stem];
  const pair = clipMeta?.bridges ?? topBridges;

  const firstFile = pair?.first ?? `${stem}-first.png`;
  const lastFile = pair?.last ?? `${stem}-last.png`;

  return {
    firstFrameSrc: firstFile.startsWith('captures/') ? firstFile : `captures/${firstFile}`,
    lastFrameSrc: lastFile.startsWith('captures/') ? lastFile : `captures/${lastFile}`,
  };
}

interface ClipPlaybackOptions {
  startSec?: number;
  tailMarginSec?: number;
  maxRate?: number;
  minRate?: number;
}

/**
 * Computes <OffthreadVideo> playback parameters for a scene's live video segment
 * (`liveFrames = sceneFrames - inBridgeFrames - outBridgeFrames`), defaulting strictly
 * to `1.000x` real cadence (`startFromFrame = 0`). Only slows below 1.0 if a clip is ever
 * shorter than `liveFrames`, preventing EOF frame freeze.
 */
export function computeClipPlayback(
  clipKey: CaptureClipKey,
  liveFrames: number,
  {
    startSec = 0,
    tailMarginSec = 0.04,
    maxRate = 1.0,
    minRate = 1.0,
  }: ClipPlaybackOptions = {},
): { src: string; startFromFrame: number; playbackRate: number } {
  const { file, meta } = resolveClipEntry(clipKey);
  const fps = CAPTURE_MANIFEST.fps ?? VIDEO_FPS;
  const durationSec = meta?.durationSec ?? liveFrames / fps + 0.5;
  const nbFrames = meta?.nbFrames ?? Math.round(durationSec * fps);

  const safeStartSec = Math.max(0, Math.min(startSec, Math.max(0, durationSec - 1.5)));
  const usableSec = Math.max(1.2, durationSec - safeStartSec - tailMarginSec);
  const segmentSec = liveFrames / VIDEO_FPS;

  const rawRate = usableSec / Math.max(0.1, segmentSec);
  let playbackRate = Number(Math.min(maxRate, Math.max(minRate, rawRate)).toFixed(3));

  const startFromFrame = Math.min(
    Math.round(safeStartSec * fps),
    Math.max(0, nbFrames - 4),
  );
  const maxAllowedRate = Math.max(
    0.5,
    (Math.max(1, nbFrames - 2) - startFromFrame) / Math.max(1, liveFrames),
  );
  if (playbackRate > maxAllowedRate) {
    playbackRate = Number(Math.max(0.5, maxAllowedRate).toFixed(3));
  }

  return {
    src: `captures/${file}`,
    startFromFrame,
    playbackRate,
  };
}

/**
 * Official Matte Editorial Pack medallions for `/kite-swarm · La Manada` (`SwarmBridgeHero`).
 */
export const SWARM_PACK_MEDALLIONS = [
  {
    name: 'Alpha',
    role: 'Lead',
    asset: 'brand/argos/argos-pack-alpha.png',
    accent: '#E2C086',
  },
  {
    name: 'Tracker',
    role: 'Trace',
    asset: 'brand/argos/argos-pack-tracker.png',
    accent: '#38bdf8',
  },
  {
    name: 'Hunter',
    role: 'Build',
    asset: 'brand/argos/argos-pack-hunter.png',
    accent: '#818cf8',
  },
  {
    name: 'Sentinel',
    role: 'Guard',
    asset: 'brand/argos/argos-pack-sentinel.png',
    accent: '#4ade80',
  },
] as const;

/**
 * Curated 14 verified high-contrast logos (8 Agents + 6 Tools).
 * Rendered at 24px inside 52x52px `#0d0f12` tiles on 16:9 (53.8% breathing margin).
 */
export const ECOSYSTEM_AGENTS = [
  { name: 'Antigravity', logo: 'brand/logos/agent-antigravity.png' },
  { name: 'Claude', logo: 'brand/logos/agent-claude.png' },
  { name: 'Codex', logo: 'brand/logos/agent-codex-onDark.png' },
  { name: 'Gemini', logo: 'brand/logos/agent-gemini-onDark.png' },
  { name: 'Cursor', logo: 'brand/logos/agent-cursor-onDark.png' },
  { name: 'Copilot', logo: 'brand/logos/agent-copilot-onDark.png' },
  { name: 'Grok', logo: 'brand/logos/agent-grok-onDark.png' },
  { name: 'Kimi', logo: 'brand/logos/agent-kimi-onDark.png' },
] as const;

export const ECOSYSTEM_TOOLS = [
  { name: 'GitHub', logo: 'brand/logos/plugin-github-onDark.png' },
  { name: 'Supabase', logo: 'brand/logos/plugin-supabase-onDark.png' },
  { name: 'Vercel', logo: 'brand/logos/plugin-vercel-onDark.png' },
  { name: 'Sentry', logo: 'brand/logos/plugin-sentry-onDark.png' },
  { name: 'Notion', logo: 'brand/logos/plugin-notion-onDark.png' },
  { name: 'Slack', logo: 'brand/logos/plugin-slack.png' },
] as const;
