import manifestJson from '../public/captures/manifest.json';

export const VIDEO_FPS = 60;
export const TRANSITION_FRAMES = 14; // Smooth 0.23s filmic dissolve between acts

export const SCENE_DURATIONS = {
  coldOpen: 570,          // 9.50s  (0.00s -> 9.50s)
  ch01: 132,              // 2.20s  (9.27s -> 11.47s)
  threadAntigravity: 900, // 15.00s (11.23s -> 26.23s)
  ch02: 132,              // 2.20s  (26.00s -> 28.20s)
  swarmLive: 930,         // 15.50s (27.97s -> 43.47s)
  ch03: 132,              // 2.20s  (43.23s -> 45.43s)
  codeTerminal: 750,      // 12.50s (45.20s -> 57.70s)
  ch04: 126,              // 2.10s  (57.47s -> 59.57s)
  diffsReview: 690,       // 11.50s (59.33s -> 70.83s)
  ch05: 126,              // 2.10s  (70.60s -> 72.70s)
  agentsHub: 660,         // 11.00s (72.47s -> 83.47s)
  ecosystemMarquee: 480,  // 8.00s  (83.23s -> 91.23s)
  finale: 540,            // 9.00s  (91.00s -> 100.00s)
} as const;

// 6168 - 12 * 14 = 6000 exact frames (100.00s @ 60fps)
export const TOTAL_DURATION_FRAMES =
  SCENE_DURATIONS.coldOpen +
  SCENE_DURATIONS.ch01 +
  SCENE_DURATIONS.threadAntigravity +
  SCENE_DURATIONS.ch02 +
  SCENE_DURATIONS.swarmLive +
  SCENE_DURATIONS.ch03 +
  SCENE_DURATIONS.codeTerminal +
  SCENE_DURATIONS.ch04 +
  SCENE_DURATIONS.diffsReview +
  SCENE_DURATIONS.ch05 +
  SCENE_DURATIONS.agentsHub +
  SCENE_DURATIONS.ecosystemMarquee +
  SCENE_DURATIONS.finale -
  TRANSITION_FRAMES * 12;

export type CaptureClipKey =
  | '01-antigravity-thread.mp4'
  | '02-swarm-live.mp4'
  | '03-mode-switch-code.mp4'
  | '04-code-diffs-wide.mp4'
  | '05-agents-hub.mp4';

export interface MeasuredRect {
  x: number;
  y: number;
  width: number;
  height: number;
  nx: number;
  ny: number;
}

export interface KeyframeMetrics {
  workModeToggle?: MeasuredRect | null;
  rightDock?: MeasuredRect | null;
  modelPicker?: MeasuredRect | null;
}

export const CAPTURE_MANIFEST = manifestJson as {
  clips: Record<string, { durationSec?: number; nbFrames?: number }>;
  keyframes: Record<string, KeyframeMetrics>;
};

interface ClipPlaybackOptions {
  startSec?: number;
  tailMarginSec?: number;
  maxRate?: number;
  minRate?: number;
}

/**
 * Computes natural ~1.0x <OffthreadVideo> startFrom and playbackRate from manifest.json
 * so every real desktop recording plays smoothly within its beat without stalling at EOF.
 */
export function computeClipPlayback(
  clipKey: CaptureClipKey,
  sceneFrames: number,
  {
    startSec = 0,
    tailMarginSec = 0.25,
    maxRate = 1.15,
    minRate = 0.9,
  }: ClipPlaybackOptions = {},
): { startFromFrame: number; playbackRate: number } {
  const clip = CAPTURE_MANIFEST.clips?.[clipKey];
  const durationSec = clip?.durationSec ?? sceneFrames / VIDEO_FPS + 1;
  const nbFrames = clip?.nbFrames ?? Math.round(durationSec * VIDEO_FPS);

  const safeStartSec = Math.max(0, Math.min(startSec, Math.max(0, durationSec - 2.2)));
  const usableSec = Math.max(1.8, durationSec - safeStartSec - tailMarginSec);
  const sceneSec = sceneFrames / VIDEO_FPS;

  const rawRate = usableSec / sceneSec;
  let playbackRate = Number(Math.min(maxRate, Math.max(minRate, rawRate)).toFixed(3));

  const startFromFrame = Math.round(safeStartSec * VIDEO_FPS);
  const maxAllowedRate = Math.max(
    0.5,
    (Math.max(1, nbFrames - 2) - startFromFrame) / Math.max(1, sceneFrames),
  );
  if (playbackRate > maxAllowedRate) {
    playbackRate = Number(Math.max(0.5, maxAllowedRate).toFixed(3));
  }

  return { startFromFrame, playbackRate };
}

export const AGENTS = [
  { name: 'Antigravity', logo: 'brand/logos/agent-antigravity.png' },
  { name: 'Claude', logo: 'brand/logos/agent-claude.png' },
  { name: 'Gemini', logo: 'brand/logos/agent-gemini-onDark.png' },
  { name: 'Codex', logo: 'brand/logos/agent-codex-onDark.png' },
  { name: 'Grok', logo: 'brand/logos/agent-grok-onDark.png' },
  { name: 'Cursor', logo: 'brand/logos/agent-cursor-onDark.png' },
  { name: 'OpenCode', logo: 'brand/logos/agent-opencode-onDark.png' },
  { name: 'Copilot', logo: 'brand/logos/agent-copilot-onDark.png' },
  { name: 'DeepSeek', logo: 'brand/logos/agent-deepseek.png' },
  { name: 'Kimi', logo: 'brand/logos/agent-kimi-onDark.png' },
  { name: 'Aider', logo: 'brand/logos/agent-aider-onDark.png' },
] as const;

export const PLUGINS = [
  { name: 'GitHub', logo: 'brand/logos/plugin-github-onDark.png' },
  { name: 'Supabase', logo: 'brand/logos/plugin-supabase-onDark.png' },
  { name: 'Linear', logo: 'brand/logos/plugin-linear-onDark.png' },
  { name: 'Vercel', logo: 'brand/logos/plugin-vercel-onDark.png' },
  { name: 'Sentry', logo: 'brand/logos/plugin-sentry-onDark.png' },
  { name: 'Stripe', logo: 'brand/logos/plugin-stripe-onDark.png' },
  { name: 'Slack', logo: 'brand/logos/plugin-slack.png' },
  { name: 'Notion', logo: 'brand/logos/plugin-notion-onDark.png' },
] as const;
