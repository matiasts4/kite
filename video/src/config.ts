import manifestJson from '../public/captures/manifest.json';

export const VIDEO_FPS = 60;
export const TRANSITION_FRAMES = 48; // Silky 0.80s @ 60fps feathered cross-dissolve transitions
export const BRIDGE_FRAMES = 48;     // First & last 48f of each desktop scene render crisp <Img> bridges

/**
 * Locked v13 148.30s (8898 exact frames @ 60fps) 10-spot Master Timeline.
 *
 * Frame math:
 *   Sum of 10 spots:
 *     360 + 1320 + 1170 + 1230 + 1560 + 420 + 1290 + 600 + 840 + 540 = 9330f
 *   Minus 9 silky 48f cross-dissolve transitions (9 * 48 = 432f):
 *     9330 - 432 = 8898 exact frames (148.30s @ 60fps).
 *
 *   Every desktop spot opens & closes with a 48f lossless <Img> Freeze-Frame Bridge
 *   (`*-first.png` / `*-last.png`) or 240f editorial bridge, guaranteeing ZERO abrupt
 *   cuts AND strictly <= 1 <OffthreadVideo> decoder active on any frame (0 decoders during
 *   all 9 transitions).
 */
export const V13_SPOT_DURATIONS = {
  spot01ColdOpen: 360,        // 0.00s -> 6.00s     (global 0..360)
  spot02ThreadShow: 1320,     // 5.20s -> 27.20s    (global 312..1632)
  spot03AgenticBrowser: 1170, // 26.40s -> 45.90s   (global 1584..2754)
  spot04Subagents: 1230,      // 45.10s -> 65.60s   (global 2706..3936)
  spot05SwarmLaManada: 1560,  // 64.80s -> 90.80s   (global 3888..5448)
  spot06ArgosVoicePacks: 420, // 90.00s -> 97.00s   (global 5400..5820)
  spot07AgentsCampaigns: 1290,// 96.20s -> 117.70s  (global 5772..7062)
  spot08KiteMobile: 600,      // 116.90s -> 126.90s (global 7014..7614)
  spot09CodeModeDiffs: 840,   // 126.10s -> 140.10s (global 7566..8406)
  spot10UnifiedClosing: 540,  // 139.30s -> 148.30s (global 8358..8898)
} as const;

export const TRANSITION_COUNT = 9;

export const TOTAL_DURATION_FRAMES =
  V13_SPOT_DURATIONS.spot01ColdOpen +
  V13_SPOT_DURATIONS.spot02ThreadShow +
  V13_SPOT_DURATIONS.spot03AgenticBrowser +
  V13_SPOT_DURATIONS.spot04Subagents +
  V13_SPOT_DURATIONS.spot05SwarmLaManada +
  V13_SPOT_DURATIONS.spot06ArgosVoicePacks +
  V13_SPOT_DURATIONS.spot07AgentsCampaigns +
  V13_SPOT_DURATIONS.spot08KiteMobile +
  V13_SPOT_DURATIONS.spot09CodeModeDiffs +
  V13_SPOT_DURATIONS.spot10UnifiedClosing -
  TRANSITION_FRAMES * TRANSITION_COUNT;

export const SCENE_DURATIONS = {
  coldOpen: 288,
  complexThread: 672,
  agenticBrowser: 672,
  subagentsExpanded: 544,
  swarmBridge: 160,
  kiteSwarmPack: 672,
  argosVoicePacks: 288,
  agentsBridge: 160,
  agentsExecute: 672,
  modeSwitch: 160,
  realAgyCode: 672,
  unifiedClosing: 640,
} as const;

/** Global & local frame indices for v13 audio/visual synchronization anchors. */
export const TIMELINE_CUES = {
  t1StartGlobal: 312,               // 5.20s -> Spot 02 Thread + Show
  t2StartGlobal: 1584,              // 26.40s -> Spot 03 Browser QA
  t3StartGlobal: 2706,              // 45.10s -> Spot 04 Subagents
  t4StartGlobal: 3888,              // 64.80s -> Spot 05 Swarm La Manada
  t5StartGlobal: 5400,              // 90.00s -> Spot 06 Argos Voice & Packs
  t6StartGlobal: 5772,              // 96.20s -> Spot 07 Agents & Campaigns
  t7StartGlobal: 7014,              // 116.90s -> Spot 08 Kite Mobile
  t8StartGlobal: 7566,              // 126.10s -> Spot 09 Code Mode & Diffs
  t9StartGlobal: 8358,              // 139.30s -> Spot 10 Unified Closing
  swarmBridgeSnapLocal: 96,
  argosVoicePhase2Local: 136,
  argosVoicePhase3Local: 276,
  agentsBridgeSnapLocal: 96,
  modePillSnapLocal: 90,
  closingChimeGlobal: 8646,         // 8358 + 288 (144.10s)
  closingChimeLocal: 288,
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
