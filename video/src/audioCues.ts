import React from 'react';
import { Audio, Sequence, staticFile } from 'remotion';
import manifestJson from '../public/captures/manifest.json';
import { computeClipPlayback, VIDEO_FPS } from './config';

export const AUDIO_FPS = VIDEO_FPS;
export const AUDIO_TOTAL_FRAMES = 6048; // Exact 100.80s @ 60fps (42 bars @ 100 BPM)
export const FREEZE_BRIDGE_FRAMES = 36; // 0.60s firstFrameSrc bridge before <OffthreadVideo> starts at t=0

type V10ClipKey =
  | '01-complex-thread.mp4'
  | '02-real-agy-code.mp4'
  | '03-subagents-expanded.mp4'
  | '04-kiteswarm-manada.mp4'
  | '05-agents-execute.mp4'
  | '06-agentic-browser.mp4';

const CLICK_FILES = [
  'audio/sfx/click-1.wav',
  'audio/sfx/click-2.wav',
  'audio/sfx/click-3.wav',
] as const;

const KEY_FILES = [
  'audio/sfx/key-1.wav',
  'audio/sfx/key-2.wav',
  'audio/sfx/key-3.wav',
  'audio/sfx/key-4.wav',
] as const;

interface CueEventRecord {
  type?: string;
  kind?: string;
  event?: string;
  label?: string;
  timeSec?: number;
  sec?: number;
  atSec?: number;
  t?: number;
  timeMs?: number;
  ms?: number;
}

interface CueEventsObject {
  clicks?: number[];
  keys?: number[];
  enters?: number[];
  enterSec?: number;
  enter?: number;
  typing?: number[];
  typingStart?: number;
  typingEnd?: number;
  typingStartSec?: number;
  typingEndSec?: number;
}

interface ManifestClipEntry {
  durationSec?: number;
  nbFrames?: number;
  cueEvents?: CueEventRecord[] | CueEventsObject;
}

interface SafeCaptureManifest {
  clips?: Record<string, ManifestClipEntry | undefined>;
}

interface PlaybackTiming {
  startFromFrame: number;
  playbackRate: number;
}

interface SceneTimingSpec {
  clip: V10ClipKey;
  sceneStart: number;
  liveStart: number;
  liveEnd: number;
  liveFrames: number;
}

export interface ScheduledSfxCue {
  id: string;
  src: string;
  from: number;
  durationInFrames: number;
  volume: number;
}

const SAFE_MANIFEST = (manifestJson ?? {}) as unknown as SafeCaptureManifest;

// Locked v10 100.80s (42 bars @ 100 BPM) timeline windows: every cut lands on exact Bar Beat 1
const V10_SCENES = {
  complexThread: {
    clip: '01-complex-thread.mp4' as V10ClipKey,
    sceneStart: 144, // Bar 1 (2.40s)
    liveStart: 144 + FREEZE_BRIDGE_FRAMES, // 180
    liveEnd: 1008, // Bar 7 (16.80s)
    liveFrames: 1008 - (144 + FREEZE_BRIDGE_FRAMES), // 828 (13.80s)
  },
  agenticBrowser: {
    clip: '06-agentic-browser.mp4' as V10ClipKey,
    sceneStart: 1008, // Bar 7 (16.80s)
    liveStart: 1008 + FREEZE_BRIDGE_FRAMES, // 1044
    liveEnd: 1872, // Bar 13 (31.20s)
    liveFrames: 1872 - (1008 + FREEZE_BRIDGE_FRAMES), // 828 (13.80s)
  },
  subagentsExpanded: {
    clip: '03-subagents-expanded.mp4' as V10ClipKey,
    sceneStart: 1872, // Bar 13 (31.20s)
    liveStart: 1872 + FREEZE_BRIDGE_FRAMES, // 1908
    liveEnd: 2592, // Bar 18 (43.20s)
    liveFrames: 2592 - (1872 + FREEZE_BRIDGE_FRAMES), // 684 (11.40s)
  },
  kiteswarmManada: {
    clip: '04-kiteswarm-manada.mp4' as V10ClipKey,
    sceneStart: 2736, // Bar 19 (45.60s)
    liveStart: 2736 + FREEZE_BRIDGE_FRAMES, // 2772
    liveEnd: 3600, // Bar 25 (60.00s)
    liveFrames: 3600 - (2736 + FREEZE_BRIDGE_FRAMES), // 828 (13.80s)
  },
  agentsExecute: {
    clip: '05-agents-execute.mp4' as V10ClipKey,
    sceneStart: 3744, // Bar 26 (62.40s)
    liveStart: 3744 + FREEZE_BRIDGE_FRAMES, // 3780
    liveEnd: 4464, // Bar 31 (74.40s)
    liveFrames: 4464 - (3744 + FREEZE_BRIDGE_FRAMES), // 684 (11.40s)
  },
  realAgyCode: {
    clip: '02-real-agy-code.mp4' as V10ClipKey,
    sceneStart: 4608, // Bar 32 (76.80s)
    liveStart: 4608 + FREEZE_BRIDGE_FRAMES, // 4644
    liveEnd: 5472, // Bar 38 (91.20s)
    liveFrames: 5472 - (4608 + FREEZE_BRIDGE_FRAMES), // 828 (13.80s)
  },
} as const satisfies Record<string, SceneTimingSpec>;

const NATURAL_PLAYBACK_OPTIONS = {
  startSec: 0,
  minRate: 1.0,
  maxRate: 1.0,
} as const;

// Exact v10 100 BPM / 6048f macro visual & musical anchors (Beat 1 bar cuts + Beat 3 bridge detents)
const V10_ANCHORS = {
  openSubImpact: 0, // Bar 0 Beat 1 (0.00s)
  wipeT1: 144, // Bar 1 Beat 1 (2.40s) -> Complex Thread
  wipeT2: 1008, // Bar 7 Beat 1 (16.80s) -> Agentic Embedded Browser QA
  wipeT3: 1872, // Bar 13 Beat 1 (31.20s) -> Subagents Expanded
  wipeT4: 2592, // Bar 18 Beat 1 (43.20s) -> Swarm Bridge Breath 1
  swarmIgnite: 2664, // Bar 18 Beat 3 (44.40s) -> Swarm tactile detent
  manadaSubImpact: 2736, // Bar 19 Beat 1 (45.60s) -> La Manada hero climax
  wipeT5: 2736, // Bar 19 Beat 1 (45.60s) -> KiteSwarm La Manada
  wipeT6: 3600, // Bar 25 Beat 1 (60.00s) -> Agents Bridge Breath 2
  agentsIgnite: 3672, // Bar 25 Beat 3 (61.20s) -> Specialists tactile detent
  wipeT7: 3744, // Bar 26 Beat 1 (62.40s) -> Specialist Agents Execute
  wipeT8: 4464, // Bar 31 Beat 1 (74.40s) -> Mode Switch Breath 3
  modePillSnap: 4536, // Bar 31 Beat 3 (75.60s) -> Signature Code | Thread detent snap
  wipeT9: 4608, // Bar 32 Beat 1 (76.80s) -> Code Mode
  wipeT10: 5472, // Bar 38 Beat 1 (91.20s) -> Unified Closing
  closingChime: 5760, // Bar 40 Beat 1 (96.00s) -> Warm open Dadd9 resolution
} as const;

function extractEventSeconds(ev: CueEventRecord): number | null {
  if (typeof ev.timeSec === 'number' && Number.isFinite(ev.timeSec)) return ev.timeSec;
  if (typeof ev.sec === 'number' && Number.isFinite(ev.sec)) return ev.sec;
  if (typeof ev.atSec === 'number' && Number.isFinite(ev.atSec)) return ev.atSec;
  if (typeof ev.t === 'number' && Number.isFinite(ev.t)) return ev.t;
  if (typeof ev.timeMs === 'number' && Number.isFinite(ev.timeMs)) return ev.timeMs / 1000;
  if (typeof ev.ms === 'number' && Number.isFinite(ev.ms)) return ev.ms / 1000;
  return null;
}

function classifyCueKind(ev: CueEventRecord): 'click' | 'key' | 'enter' | null {
  const raw = `${ev.type ?? ''} ${ev.kind ?? ''} ${ev.event ?? ''} ${ev.label ?? ''}`.toLowerCase();
  if (raw.includes('enter') || raw.includes('submit')) {
    return 'enter';
  }
  if (raw.includes('key') || raw.includes('type') || raw.includes('typing')) {
    return 'key';
  }
  if (raw.includes('click') || raw.includes('select') || raw.includes('open') || raw.includes('tab')) {
    return 'click';
  }
  return null;
}

function pushFiniteSeconds(target: number[], values?: number[]): void {
  if (!Array.isArray(values)) return;
  for (const s of values) {
    if (typeof s === 'number' && Number.isFinite(s) && s >= 0) target.push(s);
  }
}

function readClipCueTimes(clipKey: V10ClipKey): {
  clicks: number[];
  keys: number[];
  enters: number[];
} {
  const entry = SAFE_MANIFEST.clips?.[clipKey];
  const raw = entry?.cueEvents;
  const clicks: number[] = [];
  const keys: number[] = [];
  const enters: number[] = [];

  if (!raw) {
    return { clicks, keys, enters };
  }

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const sec = extractEventSeconds(item);
      if (sec === null || sec < 0) continue;
      const kind = classifyCueKind(item);
      if (kind === 'click') clicks.push(sec);
      else if (kind === 'enter') enters.push(sec);
      else if (kind === 'key') keys.push(sec);
    }
  } else if (typeof raw === 'object') {
    pushFiniteSeconds(clicks, raw.clicks);
    pushFiniteSeconds(keys, raw.keys);
    pushFiniteSeconds(keys, raw.typing);
    pushFiniteSeconds(enters, raw.enters);

    if (typeof raw.enterSec === 'number' && Number.isFinite(raw.enterSec) && raw.enterSec >= 0) {
      enters.push(raw.enterSec);
    }
    if (typeof raw.enter === 'number' && Number.isFinite(raw.enter) && raw.enter >= 0) {
      enters.push(raw.enter);
    }

    const typingStart =
      typeof raw.typingStart === 'number' && Number.isFinite(raw.typingStart)
        ? raw.typingStart
        : typeof raw.typingStartSec === 'number' && Number.isFinite(raw.typingStartSec)
          ? raw.typingStartSec
          : null;
    const typingEnd =
      typeof raw.typingEnd === 'number' && Number.isFinite(raw.typingEnd)
        ? raw.typingEnd
        : typeof raw.typingEndSec === 'number' && Number.isFinite(raw.typingEndSec)
          ? raw.typingEndSec
          : null;

    if (keys.length === 0 && typingStart !== null && typingEnd !== null && typingEnd > typingStart) {
      const span = Math.min(4.2, typingEnd - typingStart);
      const count = Math.max(10, Math.min(24, Math.round(span / 0.14)));
      for (let i = 0; i < count; i += 1) {
        const jitter = ((i * 37) % 5) * 0.008;
        keys.push(typingStart + (i / Math.max(1, count - 1)) * span + jitter);
      }
    }
  }

  clicks.sort((a, b) => a - b);
  keys.sort((a, b) => a - b);
  enters.sort((a, b) => a - b);
  return { clicks, keys, enters };
}

function getSafePlayback(clipKey: V10ClipKey, liveFrames: number): PlaybackTiming {
  const playback = computeClipPlayback(
    clipKey as Parameters<typeof computeClipPlayback>[0],
    liveFrames,
    NATURAL_PLAYBACK_OPTIONS,
  );
  return {
    startFromFrame: playback.startFromFrame,
    playbackRate: playback.playbackRate,
  };
}

/**
 * Maps clip-local event seconds into exact global composition frames relative to liveStartFrame
 * (sceneStart + 36f Freeze-Frame Bridge) by inverting startFromFrame and playbackRate.
 */
function mapClipTimesToFrames(
  seconds: number[],
  liveStartFrame: number,
  liveEndFrame: number,
  playback: PlaybackTiming,
  minSpacingFrames: number,
  maxCount: number,
  endPadFrames = 10,
): number[] {
  const result: number[] = [];
  const startFromSec = playback.startFromFrame / AUDIO_FPS;
  const safeRate = Math.max(0.25, playback.playbackRate);
  const minFrame = liveStartFrame + 4;
  const maxFrame = liveEndFrame - endPadFrames;

  for (const sec of seconds) {
    const relativeSec = sec - startFromSec;
    if (relativeSec < 0) continue;
    const f = liveStartFrame + Math.round((relativeSec / safeRate) * AUDIO_FPS);
    if (f < minFrame || f > maxFrame) continue;
    if (result.length > 0 && f - result[result.length - 1] < minSpacingFrames) continue;
    result.push(f);
    if (result.length >= maxCount) break;
  }
  return result;
}

interface SceneInteractionCueConfig {
  tag: string;
  scene: SceneTimingSpec;
  fallbackClicks: number[];
  fallbackKeys?: number[];
  clickSpacing: number;
  maxClicks: number;
  clickOffset?: number;
  clickVolume?: number;
  maxKeys?: number;
  keyBaseVolume?: number;
  enterVolume?: number;
}

function appendSceneInteractionCues(
  cues: ScheduledSfxCue[],
  cfg: SceneInteractionCueConfig,
): void {
  const playback = getSafePlayback(cfg.scene.clip, cfg.scene.liveFrames);
  const ev = readClipCueTimes(cfg.scene.clip);

  const clicks = mapClipTimesToFrames(
    ev.clicks,
    cfg.scene.liveStart,
    cfg.scene.liveEnd,
    playback,
    cfg.clickSpacing,
    cfg.maxClicks,
  );
  const clickOffset = cfg.clickOffset ?? 0;
  const clickVolume = cfg.clickVolume ?? 0.24;
  (clicks.length > 0 ? clicks : cfg.fallbackClicks).forEach((frame, idx) => {
    cues.push({
      id: `click-${cfg.tag}-${idx}`,
      src: CLICK_FILES[(idx + clickOffset) % CLICK_FILES.length],
      from: frame,
      durationInFrames: 10,
      volume: clickVolume,
    });
  });

  if (!cfg.fallbackKeys && ev.keys.length === 0 && ev.enters.length === 0) {
    return;
  }

  const rawKeys = mapClipTimesToFrames(
    ev.keys,
    cfg.scene.liveStart,
    cfg.scene.liveEnd,
    playback,
    6,
    cfg.maxKeys ?? 24,
  );
  const explicitEnters = mapClipTimesToFrames(
    ev.enters,
    cfg.scene.liveStart,
    cfg.scene.liveEnd,
    playback,
    6,
    4,
    4,
  );

  // Avoid double-triggering a typing tap right on top of an explicit Enter frame
  const filteredKeys =
    explicitEnters.length > 0
      ? rawKeys.filter((kf) => explicitEnters.every((ef) => Math.abs(kf - ef) >= 4))
      : rawKeys;

  const resolvedKeys =
    filteredKeys.length > 0
      ? filteredKeys
      : explicitEnters.length === 0
        ? (cfg.fallbackKeys ?? [])
        : [];

  const keyBaseVol = cfg.keyBaseVolume ?? 0.16;
  const enterVol = cfg.enterVolume ?? 0.26;

  resolvedKeys.forEach((frame, idx) => {
    const isFallbackSend = explicitEnters.length === 0 && idx === resolvedKeys.length - 1;
    cues.push({
      id: `key-${cfg.tag}-${idx}`,
      src: KEY_FILES[idx % KEY_FILES.length],
      from: frame,
      durationInFrames: 10,
      volume: isFallbackSend ? enterVol : keyBaseVol + (idx % 3) * 0.015,
    });
  });

  explicitEnters.forEach((frame, idx) => {
    cues.push({
      id: `enter-${cfg.tag}-${idx}`,
      src: KEY_FILES[(resolvedKeys.length + idx + 3) % KEY_FILES.length],
      from: frame,
      durationInFrames: 10,
      volume: enterVol,
    });
  });
}

// Defensive fallbacks aligned to locked v10 100.80s live frame windows
const FALLBACK_THREAD_CLICKS = [218, 310];
const FALLBACK_THREAD_KEYS = [232, 240, 248, 256, 264, 272, 280, 288, 296, 304];
const FALLBACK_BROWSER_CLICKS = [1078, 1148, 1340, 1520];
const FALLBACK_BROWSER_KEYS = [1088, 1096, 1104, 1112, 1120, 1128, 1136, 1144, 1152, 1160];
const FALLBACK_SUBAGENTS_CLICKS = [1954, 2201, 2263, 2413];
const FALLBACK_MANADA_CLICKS = [2836, 3055, 3249, 3418];
const FALLBACK_AGENTS_CLICKS = [3838, 3906, 3964, 4018, 4108];
const FALLBACK_AGENTS_KEYS = [4034, 4042, 4050, 4058, 4066, 4074, 4082, 4090, 4098, 4106];
const FALLBACK_CODE_CLICKS = [4714, 4920, 5140];
const FALLBACK_CODE_KEYS = [4649, 4657, 4665, 4673, 4681, 4689, 4697, 4705, 4713, 4721];

export function resolveAudioCues(): ScheduledSfxCue[] {
  const cues: ScheduledSfxCue[] = [
    // Macro downbeat sub impacts trimmed for warm true-peak headroom
    {
      id: 'sub-impact-open',
      src: 'audio/sfx/sub-impact.wav',
      from: V10_ANCHORS.openSubImpact,
      durationInFrames: 90,
      volume: 0.2,
    },
    {
      id: 'sub-impact-manada',
      src: 'audio/sfx/sub-impact.wav',
      from: V10_ANCHORS.manadaSubImpact,
      durationInFrames: 90,
      volume: 0.16,
    },

    // Silky 36f (0.60s) air wipes aligned to all 10 exact Beat-1 transitions (T1..T10)
    {
      id: 'air-wipe-t1',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT1,
      durationInFrames: 36,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t2',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT2,
      durationInFrames: 36,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t3',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT3,
      durationInFrames: 36,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t4',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT4,
      durationInFrames: 36,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t5',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT5,
      durationInFrames: 36,
      volume: 0.28,
    },
    {
      id: 'air-wipe-t6',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT6,
      durationInFrames: 36,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t7',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT7,
      durationInFrames: 36,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t8',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT8,
      durationInFrames: 36,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t9',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT9,
      durationInFrames: 36,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t10',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.wipeT10,
      durationInFrames: 36,
      volume: 0.24,
    },

    // Tactile Swarm capsule ignition on Bar 18 Beat 3 (44.40s / f=2664)
    {
      id: 'swarm-ignite-detent',
      src: 'audio/sfx/pill-detent.wav',
      from: V10_ANCHORS.swarmIgnite,
      durationInFrames: 20,
      volume: 0.78,
    },
    {
      id: 'swarm-ignite-air',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.swarmIgnite,
      durationInFrames: 36,
      volume: 0.2,
    },

    // Tactile Agents Bridge ignition on Bar 25 Beat 3 (61.20s / f=3672)
    {
      id: 'agents-ignite-detent',
      src: 'audio/sfx/pill-detent.wav',
      from: V10_ANCHORS.agentsIgnite,
      durationInFrames: 20,
      volume: 0.76,
    },
    {
      id: 'agents-ignite-air',
      src: 'audio/sfx/air-wipe.wav',
      from: V10_ANCHORS.agentsIgnite,
      durationInFrames: 36,
      volume: 0.2,
    },

    // Signature tactile Code | Thread detent snap on Bar 31 Beat 3 (75.60s / f=4536)
    {
      id: 'pill-detent-hero',
      src: 'audio/sfx/pill-detent.wav',
      from: V10_ANCHORS.modePillSnap,
      durationInFrames: 20,
      volume: 0.86,
    },

    // Warm open Dadd9 harmonic resolve synced to Bar 40 Beat 1 (96.00s / f=5760)
    {
      id: 'chime-closing',
      src: 'audio/sfx/chime-resolve.wav',
      from: V10_ANCHORS.closingChime,
      durationInFrames: 240,
      volume: 0.72,
    },
  ];

  // Scene 02: Complex Thread (live 180..1008)
  appendSceneInteractionCues(cues, {
    tag: 'thread',
    scene: V10_SCENES.complexThread,
    fallbackClicks: FALLBACK_THREAD_CLICKS,
    fallbackKeys: FALLBACK_THREAD_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.24,
    maxKeys: 24,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 03: Agentic Embedded Browser QA (live 1044..1872)
  appendSceneInteractionCues(cues, {
    tag: 'browser',
    scene: V10_SCENES.agenticBrowser,
    fallbackClicks: FALLBACK_BROWSER_CLICKS,
    fallbackKeys: FALLBACK_BROWSER_KEYS,
    clickSpacing: 14,
    maxClicks: 6,
    clickOffset: 1,
    clickVolume: 0.23,
    maxKeys: 24,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 04: Expanded Subagents (live 1908..2592)
  appendSceneInteractionCues(cues, {
    tag: 'subagents',
    scene: V10_SCENES.subagentsExpanded,
    fallbackClicks: FALLBACK_SUBAGENTS_CLICKS,
    clickSpacing: 18,
    maxClicks: 5,
    clickOffset: 1,
    clickVolume: 0.23,
  });

  // Scene 06: KiteSwarm · La Manada (live 2772..3600)
  appendSceneInteractionCues(cues, {
    tag: 'manada',
    scene: V10_SCENES.kiteswarmManada,
    fallbackClicks: FALLBACK_MANADA_CLICKS,
    clickSpacing: 18,
    maxClicks: 5,
    clickOffset: 2,
    clickVolume: 0.25,
  });

  // Scene 08: Specialist Agents Execution (live 3780..4464)
  appendSceneInteractionCues(cues, {
    tag: 'agents',
    scene: V10_SCENES.agentsExecute,
    fallbackClicks: FALLBACK_AGENTS_CLICKS,
    fallbackKeys: FALLBACK_AGENTS_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.24,
    maxKeys: 24,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 10: Real Antigravity CLI Code Mode (live 4644..5472)
  appendSceneInteractionCues(cues, {
    tag: 'code',
    scene: V10_SCENES.realAgyCode,
    fallbackClicks: FALLBACK_CODE_CLICKS,
    fallbackKeys: FALLBACK_CODE_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.25,
    maxKeys: 24,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  return cues.filter((cue) => cue.from >= 0 && cue.from < AUDIO_TOTAL_FRAMES);
}

const SCHEDULED_CUES = resolveAudioCues();

export const TrailerAudioTrack: React.FC = () => {
  const children: React.ReactNode[] = [
    React.createElement(Audio, {
      key: 'v10-score-bed',
      src: staticFile('audio/v10-score-bed.wav'),
      volume: 0.9,
    }),
  ];

  for (const cue of SCHEDULED_CUES) {
    const clampedDuration = Math.min(cue.durationInFrames, AUDIO_TOTAL_FRAMES - cue.from);
    if (clampedDuration <= 0) continue;
    children.push(
      React.createElement(
        Sequence,
        {
          key: cue.id,
          from: cue.from,
          durationInFrames: clampedDuration,
          layout: 'none',
        },
        React.createElement(Audio, {
          src: staticFile(cue.src),
          volume: cue.volume,
        }),
      ),
    );
  }

  return React.createElement(React.Fragment, null, ...children);
};
