import React from 'react';
import { Audio, Sequence, staticFile } from 'remotion';
import manifestJson from '../public/captures/manifest.json';
import { computeClipPlayback, VIDEO_FPS } from './config';

export const AUDIO_FPS = VIDEO_FPS;
export const AUDIO_TOTAL_FRAMES = 5248; // Exact 87.467s @ 60fps (41 bars @ 112.5 BPM)
export const FREEZE_BRIDGE_FRAMES = 32; // 0.533s firstFrameSrc bridge before <OffthreadVideo> starts at t=0

// Remotion 4 + FFmpeg AAC 48 kHz @ 60fps priming compensation (~1024-2048 samples = ~2.0 frames)
const OUTPUT_AUDIO_OFFSET_F = 2.0;

// Measured peak frame offset (at 60fps) within each 48 kHz SFX stem
const PEAK_F: Record<string, number> = {
  'audio/sfx/sub-impact.wav': 0.13,
  'audio/sfx/air-wipe.wav': 13.24,
  'audio/sfx/pill-detent.wav': 0.94,
  'audio/sfx/orb-wake.wav': 2.48,
  'audio/sfx/click-1.wav': 0.04,
  'audio/sfx/click-2.wav': 0.01,
  'audio/sfx/click-3.wav': 0.04,
  'audio/sfx/key-1.wav': 0.05,
  'audio/sfx/key-2.wav': 0.03,
  'audio/sfx/key-3.wav': 0.04,
  'audio/sfx/key-4.wav': 0.04,
  'audio/sfx/chime-resolve.wav': 10.59,
};

function sfxFrom(targetPeakF: number, src: string, minFrame = 0): number {
  const peakLag = PEAK_F[src] ?? 0;
  return Math.max(minFrame, Math.round(targetPeakF - peakLag - OUTPUT_AUDIO_OFFSET_F));
}

type V11ClipKey =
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

const BURST_STAIRCASE = [0.92, 1.0, 0.85, 1.05, 0.9, 0.98] as const;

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
  clip: V11ClipKey;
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

// Locked v11 87.467s (41 bars @ 112.5 BPM) timeline windows: every cut lands on exact Bar Beat 1
const V11_SCENES = {
  complexThread: {
    clip: '01-complex-thread.mp4' as V11ClipKey,
    sceneStart: 256, // Bar 2 (4.267s)
    liveStart: 256 + FREEZE_BRIDGE_FRAMES, // 288
    liveEnd: 896, // Bar 7 (14.933s)
    liveFrames: 896 - (256 + FREEZE_BRIDGE_FRAMES), // 608 (10.133s)
  },
  agenticBrowser: {
    clip: '06-agentic-browser.mp4' as V11ClipKey,
    sceneStart: 896, // Bar 7 (14.933s)
    liveStart: 896 + FREEZE_BRIDGE_FRAMES, // 928
    liveEnd: 1536, // Bar 12 (25.600s)
    liveFrames: 1536 - (896 + FREEZE_BRIDGE_FRAMES), // 608 (10.133s)
  },
  subagentsExpanded: {
    clip: '03-subagents-expanded.mp4' as V11ClipKey,
    sceneStart: 1536, // Bar 12 (25.600s)
    liveStart: 1536 + FREEZE_BRIDGE_FRAMES, // 1568
    liveEnd: 2048, // Bar 16 (34.133s)
    liveFrames: 2048 - (1536 + FREEZE_BRIDGE_FRAMES), // 480 (8.000s)
  },
  kiteswarmManada: {
    clip: '04-kiteswarm-manada.mp4' as V11ClipKey,
    sceneStart: 2176, // Bar 17 (36.267s)
    liveStart: 2176 + FREEZE_BRIDGE_FRAMES, // 2208
    liveEnd: 2816, // Bar 22 (46.933s)
    liveFrames: 2816 - (2176 + FREEZE_BRIDGE_FRAMES), // 608 (10.133s)
  },
  agentsExecute: {
    clip: '05-agents-execute.mp4' as V11ClipKey,
    sceneStart: 3200, // Bar 25 (53.333s)
    liveStart: 3200 + FREEZE_BRIDGE_FRAMES, // 3232
    liveEnd: 3840, // Bar 30 (64.000s)
    liveFrames: 3840 - (3200 + FREEZE_BRIDGE_FRAMES), // 608 (10.133s)
  },
  realAgyCode: {
    clip: '02-real-agy-code.mp4' as V11ClipKey,
    sceneStart: 3968, // Bar 31 (66.133s)
    liveStart: 3968 + FREEZE_BRIDGE_FRAMES, // 4000
    liveEnd: 4608, // Bar 36 (76.800s)
    liveFrames: 4608 - (3968 + FREEZE_BRIDGE_FRAMES), // 608 (10.133s)
  },
} as const satisfies Record<string, SceneTimingSpec>;

const NATURAL_PLAYBACK_OPTIONS = {
  startSec: 0,
  minRate: 1.0,
  maxRate: 1.0,
} as const;

// Exact v11 112.5 BPM / 5248f macro visual & musical anchors (Beat 1 bar cuts + Beat 3 bridge detents)
const V11_ANCHORS = {
  openSubImpact: 0, // Bar 0 Beat 1 (0.000s)
  wipeT1: 256, // Bar 2 Beat 1 (4.267s) -> Scene02ComplexThread
  wipeT2: 896, // Bar 7 Beat 1 (14.933s) -> Scene03AgenticBrowser
  wipeT3: 1536, // Bar 12 Beat 1 (25.600s) -> Scene04SubagentsExpanded
  wipeT4: 2048, // Bar 16 Beat 1 (34.133s) -> Scene05SwarmBridge
  swarmIgnite: 2112, // Bar 16 Beat 3 (35.200s) -> Swarm tactile detent
  wipeT5: 2176, // Bar 17 Beat 1 (36.267s) -> Scene06KiteSwarmPack
  manadaSubImpact: 2176, // Bar 17 Beat 1 (36.267s) -> La Manada hero lift
  wipeT6: 2816, // Bar 22 Beat 1 (46.933s) -> Scene07ArgosVoiceAndPacks
  orbWake1: 2880, // Bar 22 Beat 3 (48.000s) -> Argos Voice Orb phase shift 1
  orbWake2: 3008, // Bar 23 Beat 3 (50.133s) -> Argos Voice Orb phase shift 2
  wipeT7: 3072, // Bar 24 Beat 1 (51.200s) -> Scene08AgentsBridge
  agentsIgnite: 3136, // Bar 24 Beat 3 (52.267s) -> Specialists tactile detent
  wipeT8: 3200, // Bar 25 Beat 1 (53.333s) -> Scene09AgentsExecute
  wipeT9: 3840, // Bar 30 Beat 1 (64.000s) -> Scene10ModeSwitch
  modePillSnap: 3904, // Bar 30 Beat 3 (65.067s) -> Signature Code | Thread detent snap
  wipeT10: 3968, // Bar 31 Beat 1 (66.133s) -> Scene11RealAgyCode
  wipeT11: 4608, // Bar 36 Beat 1 (76.800s) -> Scene12UnifiedClosing
  closingChime: 4992, // Bar 39 Beat 1 (83.200s) -> Luminous open Dadd9 resolution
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

function readClipCueTimes(clipKey: V11ClipKey): {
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
      const span = Math.min(3.8, typingEnd - typingStart);
      const count = Math.max(8, Math.min(20, Math.round(span / 0.14)));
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

function getSafePlayback(clipKey: V11ClipKey, liveFrames: number): PlaybackTiming {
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
 * (sceneStart + 32f Freeze-Frame Bridge) by inverting startFromFrame and playbackRate.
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
  const maxAllowedEnd = cfg.scene.liveEnd - 8;

  (clicks.length > 0 ? clicks : cfg.fallbackClicks).forEach((targetFrame, idx) => {
    const src = CLICK_FILES[(idx + clickOffset) % CLICK_FILES.length];
    const from = Math.min(maxAllowedEnd, sfxFrom(targetFrame, src, cfg.scene.liveStart));
    const dur = Math.min(8, cfg.scene.liveEnd - from);
    if (dur <= 0) return;
    cues.push({
      id: `click-${cfg.tag}-${idx}`,
      src,
      from,
      durationInFrames: dur,
      volume: Number((clickVolume * BURST_STAIRCASE[idx % BURST_STAIRCASE.length]).toFixed(3)),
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
    cfg.maxKeys ?? 20,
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

  resolvedKeys.forEach((targetFrame, idx) => {
    const isFallbackSend = explicitEnters.length === 0 && idx === resolvedKeys.length - 1;
    const src = KEY_FILES[(idx + (clickOffset % 2)) % KEY_FILES.length];
    const from = Math.min(maxAllowedEnd, sfxFrom(targetFrame, src, cfg.scene.liveStart));
    const dur = Math.min(8, cfg.scene.liveEnd - from);
    if (dur <= 0) return;
    const staircase = BURST_STAIRCASE[idx % BURST_STAIRCASE.length];
    cues.push({
      id: `key-${cfg.tag}-${idx}`,
      src,
      from,
      durationInFrames: dur,
      volume: isFallbackSend ? enterVol : Number((keyBaseVol * staircase).toFixed(3)),
    });
  });

  explicitEnters.forEach((targetFrame, idx) => {
    const src = KEY_FILES[(resolvedKeys.length + idx + 3) % KEY_FILES.length];
    const from = Math.min(maxAllowedEnd, sfxFrom(targetFrame, src, cfg.scene.liveStart));
    const dur = Math.min(8, cfg.scene.liveEnd - from);
    if (dur <= 0) return;
    cues.push({
      id: `enter-${cfg.tag}-${idx}`,
      src,
      from,
      durationInFrames: dur,
      volume: enterVol,
    });
  });
}

// Defensive fallbacks aligned to locked v11 87.467s live frame windows
const FALLBACK_THREAD_CLICKS = [312, 412];
const FALLBACK_THREAD_KEYS = [326, 334, 342, 350, 358, 366, 374, 382, 390, 398];
const FALLBACK_BROWSER_CLICKS = [956, 1020, 1180, 1340];
const FALLBACK_BROWSER_KEYS = [964, 972, 980, 988, 996, 1004, 1012];
const FALLBACK_SUBAGENTS_CLICKS = [1600, 1740, 1860, 1960];
const FALLBACK_MANADA_CLICKS = [2240, 2410, 2580, 2720];
const FALLBACK_AGENTS_CLICKS = [3268, 3330, 3390, 3440, 3530];
const FALLBACK_AGENTS_KEYS = [3452, 3460, 3468, 3476, 3484, 3492, 3500, 3508];
const FALLBACK_CODE_CLICKS = [4080, 4240, 4420];
const FALLBACK_CODE_KEYS = [4012, 4020, 4028, 4036, 4044, 4052, 4060, 4068];

export function resolveAudioCues(): ScheduledSfxCue[] {
  const cues: ScheduledSfxCue[] = [
    // Macro downbeat sub impacts with AAC priming compensation
    {
      id: 'sub-impact-open',
      src: 'audio/sfx/sub-impact.wav',
      from: sfxFrom(V11_ANCHORS.openSubImpact, 'audio/sfx/sub-impact.wav'),
      durationInFrames: 88,
      volume: 0.22,
    },
    {
      id: 'sub-impact-manada',
      src: 'audio/sfx/sub-impact.wav',
      from: sfxFrom(V11_ANCHORS.manadaSubImpact, 'audio/sfx/sub-impact.wav'),
      durationInFrames: 88,
      volume: 0.18,
    },

    // Silky 32f (0.533s) air wipes aligned to all 11 exact Beat-1 transitions (T1..T11)
    {
      id: 'air-wipe-t1',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT1 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t2',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT2 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t3',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT3 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t4',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT4 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t5',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT5 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.28,
    },
    {
      id: 'air-wipe-t6',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT6 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t7',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT7 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t8',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT8 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t9',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT9 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.25,
    },
    {
      id: 'air-wipe-t10',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT10 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.26,
    },
    {
      id: 'air-wipe-t11',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.wipeT11 + 16, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.24,
    },

    // Tactile Swarm capsule ignition on Bar 16 Beat 3 (35.200s / f=2112)
    {
      id: 'swarm-ignite-detent',
      src: 'audio/sfx/pill-detent.wav',
      from: sfxFrom(V11_ANCHORS.swarmIgnite, 'audio/sfx/pill-detent.wav'),
      durationInFrames: 18,
      volume: 0.78,
    },
    {
      id: 'swarm-ignite-air',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.swarmIgnite + 8, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.2,
    },

    // Argos Voice Orb & Character Packs v1.2.0 phase shifts (f=2880 & f=3008)
    {
      id: 'argos-orb-wake-1',
      src: 'audio/sfx/orb-wake.wav',
      from: sfxFrom(V11_ANCHORS.orbWake1, 'audio/sfx/orb-wake.wav'),
      durationInFrames: 52,
      volume: 0.48,
    },
    {
      id: 'argos-orb-wake-2',
      src: 'audio/sfx/orb-wake.wav',
      from: sfxFrom(V11_ANCHORS.orbWake2, 'audio/sfx/orb-wake.wav'),
      durationInFrames: 52,
      volume: 0.52,
    },

    // Tactile Agents Bridge ignition on Bar 24 Beat 3 (52.267s / f=3136)
    {
      id: 'agents-ignite-detent',
      src: 'audio/sfx/pill-detent.wav',
      from: sfxFrom(V11_ANCHORS.agentsIgnite, 'audio/sfx/pill-detent.wav'),
      durationInFrames: 18,
      volume: 0.76,
    },
    {
      id: 'agents-ignite-air',
      src: 'audio/sfx/air-wipe.wav',
      from: sfxFrom(V11_ANCHORS.agentsIgnite + 8, 'audio/sfx/air-wipe.wav'),
      durationInFrames: 32,
      volume: 0.2,
    },

    // Signature tactile Code | Thread detent snap on Bar 30 Beat 3 (65.067s / f=3904)
    {
      id: 'pill-detent-hero',
      src: 'audio/sfx/pill-detent.wav',
      from: sfxFrom(V11_ANCHORS.modePillSnap, 'audio/sfx/pill-detent.wav'),
      durationInFrames: 18,
      volume: 0.86,
    },

    // Warm open Dadd9 harmonic resolve synced to Bar 39 Beat 1 (83.200s / f=4992)
    {
      id: 'chime-closing',
      src: 'audio/sfx/chime-resolve.wav',
      from: sfxFrom(V11_ANCHORS.closingChime, 'audio/sfx/chime-resolve.wav'),
      durationInFrames: 228,
      volume: 0.74,
    },
  ];

  // Scene 02: Complex Thread (live 288..896)
  appendSceneInteractionCues(cues, {
    tag: 'thread',
    scene: V11_SCENES.complexThread,
    fallbackClicks: FALLBACK_THREAD_CLICKS,
    fallbackKeys: FALLBACK_THREAD_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.24,
    maxKeys: 20,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 03: Agentic Embedded Browser QA (live 928..1536)
  appendSceneInteractionCues(cues, {
    tag: 'browser',
    scene: V11_SCENES.agenticBrowser,
    fallbackClicks: FALLBACK_BROWSER_CLICKS,
    fallbackKeys: FALLBACK_BROWSER_KEYS,
    clickSpacing: 14,
    maxClicks: 6,
    clickOffset: 1,
    clickVolume: 0.23,
    maxKeys: 20,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 04: Expanded Subagents (live 1568..2048)
  appendSceneInteractionCues(cues, {
    tag: 'subagents',
    scene: V11_SCENES.subagentsExpanded,
    fallbackClicks: FALLBACK_SUBAGENTS_CLICKS,
    clickSpacing: 18,
    maxClicks: 5,
    clickOffset: 1,
    clickVolume: 0.23,
  });

  // Scene 06: KiteSwarm · La Manada (live 2208..2816)
  appendSceneInteractionCues(cues, {
    tag: 'manada',
    scene: V11_SCENES.kiteswarmManada,
    fallbackClicks: FALLBACK_MANADA_CLICKS,
    clickSpacing: 18,
    maxClicks: 5,
    clickOffset: 2,
    clickVolume: 0.25,
  });

  // Scene 09: Specialist Agents Execution (live 3232..3840)
  appendSceneInteractionCues(cues, {
    tag: 'agents',
    scene: V11_SCENES.agentsExecute,
    fallbackClicks: FALLBACK_AGENTS_CLICKS,
    fallbackKeys: FALLBACK_AGENTS_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.24,
    maxKeys: 20,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  // Scene 11: Real Antigravity CLI Code Mode (live 4000..4608)
  appendSceneInteractionCues(cues, {
    tag: 'code',
    scene: V11_SCENES.realAgyCode,
    fallbackClicks: FALLBACK_CODE_CLICKS,
    fallbackKeys: FALLBACK_CODE_KEYS,
    clickSpacing: 14,
    maxClicks: 5,
    clickVolume: 0.25,
    maxKeys: 20,
    keyBaseVolume: 0.16,
    enterVolume: 0.26,
  });

  return cues.filter((cue) => cue.from >= 0 && cue.from < AUDIO_TOTAL_FRAMES);
}

const SCHEDULED_CUES = resolveAudioCues();

export const TrailerAudioTrack: React.FC<{ bgm?: boolean }> = ({ bgm = true }) => {
  const children: React.ReactNode[] = [];

  if (bgm) {
    children.push(
      React.createElement(Audio, {
        key: 'v11-score-bed',
        src: staticFile('audio/v11-score-bed.wav'),
        volume: 0.9,
      }),
    );
  }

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
