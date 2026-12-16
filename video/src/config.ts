import manifestJson from '../public/captures/manifest.json';

export const VIDEO_FPS = 60;
export const TRANSITION_FRAMES = 32; // Smooth 0.533s (1 beat @ 112.5 BPM) S-curve Freeze-Frame Bridge transitions
export const BRIDGE_FRAMES = 32;     // First & last 32f of each desktop scene render crisp <Img> bridges

/**
 * Locked v11 87.47s (5248 exact frames @ 60fps = 41 musical bars @ 112.5 BPM) timeline.
 *
 * Tempo grid: 1 beat = 0.5333s = 32f; 1 bar = 2.1333s = 128f.
 *
 * Narrative Arc:
 *   - Cold Open (0..288, 0.00s - 4.80s)
 *   - Act I (Thread Mode):
 *       01 · THREAD         (256..928,   live 608f / 10.133s; T2 @ 896 = Bar 7)
 *       02 · BROWSER QA     (896..1568,  live 608f / 10.133s; T3 @ 1536 = Bar 12)
 *       03 · SUBAGENTS      (1536..2080, live 480f / 8.000s;  T4 @ 2048 = Bar 16)
 *       Swarm Bridge        (2048..2208, snapLocal=64 / global=2112 = Bar 16 Beat 3; T5 @ 2176 = Bar 17)
 *       04 · KITESWARM      (2176..2848, live 608f / 10.133s; T6 @ 2816 = Bar 22)
 *       Argos Voice & Packs (2816..3104, phase shifts local 64 & 192 / global 2880 & 3008; T7 @ 3072 = Bar 24)
 *       Agents Bridge       (3072..3232, snapLocal=64 / global=3136 = Bar 24 Beat 3; T8 @ 3200 = Bar 25)
 *       05 · AGENTS         (3200..3872, live 608f / 10.133s; T9 @ 3840 = Bar 30)
 *   - Act II (Code Mode):
 *       Mode Switch         (3840..4000, snapLocal=64 / global=3904 = Bar 30 Beat 3; T10 @ 3968 = Bar 31)
 *       06 · CODE           (3968..4640, live 608f / 10.133s; T11 @ 4608 = Bar 36)
 *   - Act III (Unified Closing):
 *       Closing             (4608..5248, chimeLocal=384 / global=4992 = Bar 39 Beat 1, 32f fade-to-zero 5216..5248)
 *
 * Frame math:
 *   Sum of 12 scenes (5600f) - 11 smooth 32f transitions (352f) = 5248 exact frames.
 *   Every desktop scene opens & closes with a 32f lossless <Img> Freeze-Frame Bridge
 *   (`*-first.png` / `*-last.png`), guaranteeing ZERO abrupt 0f hard cuts AND strictly
 *   <= 1 <OffthreadVideo> decoder active on any frame (0 decoders during all 11 transitions).
 */
export const SCENE_DURATIONS = {
  coldOpen: 288,          // 0.00s -> 4.80s   (global 0..288)
  complexThread: 672,     // 4.27s -> 15.47s  (global 256..928; 32 + 608 live [10.133s] + 32)
  agenticBrowser: 672,    // 14.93s -> 26.13s (global 896..1568; 32 + 608 live [10.133s] + 32)
  subagentsExpanded: 544, // 25.60s -> 34.67s (global 1536..2080; 32 + 480 live [8.000s] + 32)
  swarmBridge: 160,       // 34.13s -> 36.80s (global 2048..2208; snap at local f=64 = global f=2112)
  kiteSwarmPack: 672,     // 36.27s -> 47.47s (global 2176..2848; 32 + 608 live [10.133s] + 32)
  argosVoicePacks: 288,   // 46.93s -> 51.73s (global 2816..3104; phases at local f=64 & f=192)
  agentsBridge: 160,      // 51.20s -> 53.87s (global 3072..3232; snap at local f=64 = global f=3136)
  agentsExecute: 672,     // 53.33s -> 64.53s (global 3200..3872; 32 + 608 live [10.133s] + 32)
  modeSwitch: 160,        // 64.00s -> 66.67s (global 3840..4000; snap at local f=64 = global f=3904)
  realAgyCode: 672,       // 66.13s -> 77.33s (global 3968..4640; 32 + 608 live [10.133s] + 32)
  unifiedClosing: 640,    // 76.80s -> 87.47s (global 4608..5248; chime at local f=384 = global f=4992)
} as const;

export const TRANSITION_COUNT = 11;

export const TOTAL_DURATION_FRAMES =
  SCENE_DURATIONS.coldOpen +
  SCENE_DURATIONS.complexThread +
  SCENE_DURATIONS.agenticBrowser +
  SCENE_DURATIONS.subagentsExpanded +
  SCENE_DURATIONS.swarmBridge +
  SCENE_DURATIONS.kiteSwarmPack +
  SCENE_DURATIONS.argosVoicePacks +
  SCENE_DURATIONS.agentsBridge +
  SCENE_DURATIONS.agentsExecute +
  SCENE_DURATIONS.modeSwitch +
  SCENE_DURATIONS.realAgyCode +
  SCENE_DURATIONS.unifiedClosing -
  TRANSITION_FRAMES * TRANSITION_COUNT;

/** Global & local frame indices for audio/visual synchronization anchors. */
export const TIMELINE_CUES = {
  t1StartGlobal: 256,               // Bar 2 beat 1 into 01 · THREAD
  t2StartGlobal: 896,               // Bar 7 beat 1 into 02 · BROWSER QA
  t3StartGlobal: 1536,              // Bar 12 beat 1 into 03 · SUBAGENTS
  t4StartGlobal: 2048,              // Bar 16 beat 1 into Swarm Bridge
  swarmBridgeStartGlobal: 2048,
  swarmBridgeSnapGlobal: 2112,      // Bar 16 Beat 3 tactile /kite-swarm ignition
  swarmBridgeSnapLocal: 64,         // 2112 - 2048
  t5StartGlobal: 2176,              // Bar 17 beat 1 into 04 · KITESWARM
  t6StartGlobal: 2816,              // Bar 22 beat 1 into Argos Voice & Character Packs
  argosVoiceStartGlobal: 2816,
  argosVoicePhase2Global: 2880,     // Bar 22 Beat 3 Surge · Cast
  argosVoicePhase2Local: 64,        // 2880 - 2816
  argosVoicePhase3Global: 3008,     // Bar 23 Beat 3 Character Packs v1.2.0
  argosVoicePhase3Local: 192,       // 3008 - 2816
  t7StartGlobal: 3072,              // Bar 24 beat 1 into Agents Bridge
  agentsBridgeStartGlobal: 3072,
  agentsBridgeSnapGlobal: 3136,     // Bar 24 Beat 3 tactile Specialists ignition
  agentsBridgeSnapLocal: 64,        // 3136 - 3072
  t8StartGlobal: 3200,              // Bar 25 beat 1 into 05 · AGENTS
  t9StartGlobal: 3840,              // Bar 30 beat 1 into Code | Thread pill macro
  modeSwitchStartGlobal: 3840,
  modePillSnapGlobal: 3904,         // Bar 30 Beat 3 synced to pill-detent.wav
  modePillSnapLocal: 64,            // 3904 - 3840
  t10StartGlobal: 3968,             // Bar 31 beat 1 into 06 · CODE
  t11StartGlobal: 4608,             // Bar 36 beat 1 into Unified Closing
  unifiedClosingStartGlobal: 4608,
  closingChimeGlobal: 4992,         // Bar 39 Beat 1 synced to chime-resolve.wav
  closingChimeLocal: 384,           // 4992 - 4608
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
 * Authentic animated PixelFX v2 Pack medallions for `/kite-swarm · La Manada` (`SwarmBridgeHero`),
 * matching the exact 48x48 8-frame sprites rendered live on Kite's Swarm board (`public/assets/pixelfx/chars/`).
 */
export const SWARM_PACK_MEDALLIONS = [
  {
    name: 'Alpha',
    role: 'Lead',
    spriteSrc: 'brand/pixelfx/pack/coordinator-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-working-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-working-front.png',
    auraFrames: 18,
    auraFps: 12,
    spriteFrames: 8,
    spriteFps: 8,
    phaseOffsetFrames: 0,
    accent: '#E2C086',
  },
  {
    name: 'Tracker',
    role: 'Explore',
    spriteSrc: 'brand/pixelfx/pack/tracker-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-idle-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-idle-front.png',
    auraFrames: 16,
    auraFps: 8,
    spriteFrames: 8,
    spriteFps: 8,
    phaseOffsetFrames: 9,
    accent: '#38bdf8',
  },
  {
    name: 'Hunter',
    role: 'Code',
    spriteSrc: 'brand/pixelfx/pack/hunter-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-working-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-working-front.png',
    auraFrames: 18,
    auraFps: 12,
    spriteFrames: 8,
    spriteFps: 8,
    phaseOffsetFrames: 18,
    accent: '#818cf8',
  },
  {
    name: 'Sentinel',
    role: 'Review',
    spriteSrc: 'brand/pixelfx/pack/sentinel-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-idle-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-idle-front.png',
    auraFrames: 16,
    auraFps: 8,
    spriteFrames: 8,
    spriteFps: 8,
    phaseOffsetFrames: 27,
    accent: '#4ade80',
  },
  {
    name: 'Scout',
    role: 'Browser',
    spriteSrc: 'brand/pixelfx/pack/arctic-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-idle-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-idle-front.png',
    auraFrames: 16,
    auraFps: 8,
    spriteFrames: 8,
    spriteFps: 8,
    phaseOffsetFrames: 36,
    accent: '#67e8f9',
  },
] as const;

/**
 * Curated 16 verified high-contrast logos (8 Agents + 8 Tools).
 * Rendered inside `#0d0f12` tiles with >= 50% breathing margin.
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
  { name: 'Linear', logo: 'brand/logos/plugin-linear-onDark.png' },
  { name: 'Cloudflare', logo: 'brand/logos/plugin-cloudflare-onDark.png' },
  { name: 'Supabase', logo: 'brand/logos/plugin-supabase-onDark.png' },
  { name: 'Vercel', logo: 'brand/logos/plugin-vercel-onDark.png' },
  { name: 'Sentry', logo: 'brand/logos/plugin-sentry-onDark.png' },
  { name: 'Notion', logo: 'brand/logos/plugin-notion-onDark.png' },
  { name: 'Slack', logo: 'brand/logos/plugin-slack.png' },
] as const;
