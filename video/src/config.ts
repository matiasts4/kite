import manifestJson from '../public/captures/manifest.json';

export const VIDEO_FPS = 60;
export const TRANSITION_FRAMES = 30; // Crisp 0.50s (1 exact beat @ 120 BPM) Linear cross-dissolve
export const BRIDGE_FRAMES = 30;     // First & last 30f of each desktop scene render crisp <Img> bridges

/**
 * Locked v15 Agile Linear-Style Launch Film — 78.00s (`4680` exact frames @ 60fps, `39` exact bars @ `120.00 BPM`).
 *
 * Frame math:
 *   Sum of 9 spots:
 *     270 + 630 + 630 + 750 + 390 + 630 + 630 + 510 + 480 = 4920f
 *   Minus 8 beat-locked 30f cross-dissolve transitions (8 * 30 = 240f):
 *     4920 - 240 = 4680 exact frames (78.000s @ 60fps = 39 exact bars @ 120 BPM).
 *
 *   Every single transition (T1..T8) lands on an exact bar downbeat (multiple of 120f = 2.00s),
 *   and every desktop scene opens & closes with a 30f lossless <Img> Freeze-Frame Bridge or
 *   150f bespoke Linear bridge, guaranteeing <= 1 <OffthreadVideo> decoder per frame (0 during transitions).
 */
export const V15_SPOT_DURATIONS = {
  spot01ColdOpen: 270,        // 0.00s -> 4.50s    (global 0..270)      [COLD OPEN]
  spot04Subagents: 630,       // 4.00s -> 14.50s   (global 240..870)    [01 · THREADS & SUBAGENTS]
  spot05SwarmLaManada: 750,   // 14.00s -> 26.50s  (global 840..1590)   [02 · KITESWARM]
  spot03AgenticBrowser: 630,  // 26.00s -> 36.50s  (global 1560..2190)  [03 · AGENTIC BROWSER]
  spot06ArgosVoicePacks: 390, // 36.00s -> 42.50s  (global 2160..2550)  [04 · ARGOS VOICE]
  spot07AgentsCampaigns: 630, // 42.00s -> 52.50s  (global 2520..3150)  [05 · AUTONOMOUS AGENTS]
  spot09CodeModeDiffs: 630,   // 52.00s -> 62.50s  (global 3120..3750)  [06 · WORKBENCH & DIFFS]
  spot08KiteMobile: 510,      // 62.00s -> 70.50s  (global 3720..4230)  [07 · KITE MOBILE V2]
  spot10UnifiedClosing: 480,  // 70.00s -> 78.00s  (global 4200..4680)  [08 · OPEN ECOSYSTEM]
} as const;

/** Backwards-compatible alias for downstream callers during v15 migration. */
export const V14_SPOT_DURATIONS = V15_SPOT_DURATIONS;

export const TRANSITION_COUNT = 8;

export const TOTAL_DURATION_FRAMES =
  V15_SPOT_DURATIONS.spot01ColdOpen +
  V15_SPOT_DURATIONS.spot03AgenticBrowser +
  V15_SPOT_DURATIONS.spot04Subagents +
  V15_SPOT_DURATIONS.spot05SwarmLaManada +
  V15_SPOT_DURATIONS.spot06ArgosVoicePacks +
  V15_SPOT_DURATIONS.spot07AgentsCampaigns +
  V15_SPOT_DURATIONS.spot09CodeModeDiffs +
  V15_SPOT_DURATIONS.spot08KiteMobile +
  V15_SPOT_DURATIONS.spot10UnifiedClosing -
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

/** Global & local frame indices for v15.1 120 BPM audio/visual synchronization anchors (`4680f` / `78.00s`). */
export const TIMELINE_CUES = {
  t1StartGlobal: 240,               // 4.00s  (Bar 2)  -> Ch 01 Threads & Subagents
  t2StartGlobal: 840,               // 14.00s (Bar 7)  -> Ch 02 KiteSwarm
  t3StartGlobal: 1560,              // 26.00s (Bar 13) -> Ch 03 Agentic Browser
  t4StartGlobal: 2160,              // 36.00s (Bar 18) -> Ch 04 Argos Voice
  t5StartGlobal: 2520,              // 42.00s (Bar 21) -> Ch 05 Autonomous Agents
  t6StartGlobal: 3120,              // 52.00s (Bar 26) -> Ch 06 Workbench & Diffs
  t7StartGlobal: 3720,              // 62.00s (Bar 31) -> Ch 07 Kite Mobile V2
  t8StartGlobal: 4200,              // 70.00s (Bar 35) -> Ch 08 Open Ecosystem / Closing
  swarmBridgeSnapLocal: 54,
  swarmDissolveLocal: 126,
  argosVoicePhase2Local: 114,
  argosVoicePhase3Local: 222,
  agentsBridgeSnapLocal: 54,
  agentsDissolveLocal: 126,
  workbenchBridgeSnapLocal: 54,
  workbenchDissolveLocal: 126,
  modePillSnapLocal: 54,
  mobileSyncChimeLocal: 120,
  mobileRowTapLocal: 150,
  mobileApproveLocal: 294,
  closingChimeGlobal: 4440,         // 4200 + 240 (74.00s, Bar 37 exact downbeat)
  closingChimeLocal: 240,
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
