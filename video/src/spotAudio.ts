import React from 'react';
import { Audio, Sequence, interpolate, staticFile } from 'remotion';
import { VIDEO_FPS } from './config';

// Remotion 4 + FFmpeg AAC 48 kHz @ 60fps priming compensation (~2.0 frames)
const OUTPUT_AUDIO_OFFSET_F = 2.0;

// Measured peak frame offset (at 60fps) within each verified 48 kHz organic SFX stem
const PEAK_F: Record<string, number> = {
  'audio/sfx/soft-breath-swell.wav': 30.11,
  'audio/sfx/harmonic-bloom.wav': 22.72,
  'audio/sfx/warm-detent.wav': 0.77,
  'audio/sfx/key-soft-1.wav': 0.35,
  'audio/sfx/key-soft-2.wav': 0.31,
  'audio/sfx/key-soft-3.wav': 0.30,
  'audio/sfx/key-soft-4.wav': 0.48,
  'audio/sfx/click-soft-1.wav': 0.53,
  'audio/sfx/click-soft-2.wav': 0.48,
  'audio/sfx/mobile-sync-chime.wav': 10.41,
  'audio/sfx/closing-resolve-warm.wav': 14.46,
};

const KEY_FILES = [
  'audio/sfx/key-soft-1.wav',
  'audio/sfx/key-soft-2.wav',
  'audio/sfx/key-soft-3.wav',
  'audio/sfx/key-soft-4.wav',
] as const;

const CLICK_FILES = [
  'audio/sfx/click-soft-1.wav',
  'audio/sfx/click-soft-2.wav',
] as const;

const KEY_CADENCE_SEC = [0.145, 0.175, 0.155, 0.190] as const;
const KEY_VELOCITIES = [0.85, 1.0, 0.78, 0.92] as const;

function secToFrame(sec: number): number {
  return Math.round(sec * VIDEO_FPS);
}

function sfxStartFrame(targetPeakSec: number, src: string, minFrame = 0): number {
  const targetPeakF = secToFrame(targetPeakSec);
  const peakLag = PEAK_F[src] ?? 0;
  return Math.max(minFrame, Math.round(targetPeakF - peakLag - OUTPUT_AUDIO_OFFSET_F));
}

interface ScheduledCue {
  id: string;
  src: string;
  from: number;
  durationInFrames: number;
  volume: number;
}

function pushCue(
  cues: ScheduledCue[],
  totalFrames: number,
  cue: ScheduledCue,
): void {
  if (cue.from < 0 || cue.from >= totalFrames) return;
  const clamped = Math.min(cue.durationInFrames, totalFrames - cue.from);
  if (clamped <= 0) return;
  cues.push({ ...cue, durationInFrames: clamped });
}

function pushKeystrokes(
  list: ScheduledCue[],
  totalFrames: number,
  prefix: string,
  typingStart: number,
  typingEnd: number,
): void {
  if (typingEnd <= typingStart) return;
  let t = typingStart;
  let keyIdx = 0;
  while (t <= typingEnd) {
    const src = KEY_FILES[keyIdx % KEY_FILES.length];
    const vel = KEY_VELOCITIES[keyIdx % KEY_VELOCITIES.length];
    pushCue(list, totalFrames, {
      id: `${prefix}-key-${keyIdx}`,
      src,
      from: sfxStartFrame(t, src),
      durationInFrames: 10,
      // Subtle warm murmur (0.09 - 0.125), never loud scripted typewriter bursts
      volume: Number((0.115 * vel).toFixed(3)),
    });
    t += KEY_CADENCE_SEC[keyIdx % KEY_CADENCE_SEC.length];
    keyIdx += 1;
  }
}

function pushExtraClicks(
  list: ScheduledCue[],
  totalFrames: number,
  prefix: string,
  clicks: number[],
): void {
  clicks.forEach((clickSec, idx) => {
    const src = CLICK_FILES[idx % CLICK_FILES.length];
    pushCue(list, totalFrames, {
      id: `${prefix}-extra-click-${idx}`,
      src,
      from: sfxStartFrame(clickSec, src),
      durationInFrames: 12,
      volume: 0.14,
    });
  });
}

function renderDuckingBedTrack(options: {
  bedKey: string;
  bedSrc: string;
  totalFrames: number;
  volume: number;
  bgm: boolean;
  typingStart: number;
  typingEnd: number;
  accentSec?: number;
  fadeInFrames?: number;
  fadeOutFrames?: number;
  scheduled: ScheduledCue[];
}): React.ReactElement {
  const {
    bedKey,
    bedSrc,
    totalFrames,
    volume,
    bgm,
    typingStart,
    typingEnd,
    accentSec,
    fadeInFrames = 36,
    fadeOutFrames = 54,
    scheduled,
  } = options;

  const typeStartF = secToFrame(typingStart);
  const typeEndF = secToFrame(typingEnd);
  const accentF = accentSec !== undefined ? secToFrame(accentSec) : undefined;
  const children: React.ReactNode[] = [];

  if (bgm) {
    const fadeOutStart = Math.max(fadeInFrames + 1, totalFrames - fadeOutFrames);
    children.push(
      React.createElement(Audio, {
        key: bedKey,
        src: staticFile(bedSrc),
        volume: (frame: number) => {
          const fadeIn = interpolate(frame, [0, fadeInFrames], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const fadeOut = interpolate(
            frame,
            [fadeOutStart, totalFrames],
            [1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          );

          let duck = 1.0;
          if (typeEndF > typeStartF) {
            const typingDuck = interpolate(
              frame,
              [typeStartF - 18, typeStartF, typeEndF, typeEndF + 24],
              [1.0, 0.88, 0.88, 1.0],
              { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
            );
            duck = Math.min(duck, typingDuck);
          }

          if (accentF !== undefined) {
            const accentDuck = interpolate(
              frame,
              [accentF - 16, accentF, accentF + 28],
              [1.0, 0.88, 1.0],
              { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
            );
            duck = Math.min(duck, accentDuck);
          }

          return volume * fadeIn * fadeOut * duck;
        },
      }),
    );
  }

  for (const cue of scheduled) {
    children.push(
      React.createElement(
        Sequence,
        {
          key: cue.id,
          from: cue.from,
          durationInFrames: cue.durationInFrames,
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
}

// ============================================================================
// Spot 01: Cold Open
// ============================================================================

export interface Spot01AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  durationSec?: number;
}

export const Spot01AudioTrack: React.FC<Spot01AudioTrackProps> = ({
  bgm = true,
  volume = 0.88,
  durationSec = 6.0,
}) => {
  const totalFrames = Math.max(1, secToFrame(durationSec));
  const scheduled: ScheduledCue[] = [];
  pushCue(scheduled, totalFrames, {
    id: 'spot-01-entrance-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(1.20, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.14,
  });

  return renderDuckingBedTrack({
    bedKey: 'spot-01-cold-open-bed',
    bedSrc: 'audio/spot-01-cold-open-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: 0,
    typingEnd: 0,
    fadeInFrames: 36,
    fadeOutFrames: 48,
    scheduled,
  });
};

// ============================================================================
// Spot 02: Thread + Real Interactive Show
// ============================================================================

export interface Spot02AudioCues {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  showOpenedSec?: number;
  showChoiceClickSec?: number;
  editSec?: number;
  blueprintAdvanceSec?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot02AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot02AudioCues;
}

export const Spot02AudioTrack: React.FC<Spot02AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    typingStart: cues?.typingStart ?? 0.65,
    typingEnd: cues?.typingEnd ?? 3.45,
    enterSec: cues?.enterSec ?? 3.65,
    showOpenedSec: cues?.showOpenedSec ?? 9.80,
    showChoiceClickSec: cues?.showChoiceClickSec ?? 15.10,
    editSec: cues?.editSec,
    blueprintAdvanceSec: cues?.blueprintAdvanceSec,
    clicks: cues?.clicks ?? [],
    durationSec: cues?.durationSec ?? 22.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushKeystrokes(list, totalFrames, 'spot02', c.typingStart, c.typingEnd);
  pushCue(list, totalFrames, {
    id: 'spot02-enter',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.enterSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-show-swell',
    src: 'audio/sfx/soft-breath-swell.wav',
    from: sfxStartFrame(c.showOpenedSec, 'audio/sfx/soft-breath-swell.wav'),
    durationInFrames: 84,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-show-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(c.showOpenedSec + 0.08, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.14,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-choice-click',
    src: 'audio/sfx/click-soft-1.wav',
    from: sfxStartFrame(c.showChoiceClickSec, 'audio/sfx/click-soft-1.wav'),
    durationInFrames: 12,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-choice-chime',
    src: 'audio/sfx/mobile-sync-chime.wav',
    from: sfxStartFrame(c.showChoiceClickSec + 0.10, 'audio/sfx/mobile-sync-chime.wav'),
    durationInFrames: 72,
    volume: 0.15,
  });
  if (c.editSec !== undefined) {
    pushCue(list, totalFrames, {
      id: 'spot02-edit-cue',
      src: 'audio/sfx/click-soft-2.wav',
      from: sfxStartFrame(c.editSec, 'audio/sfx/click-soft-2.wav'),
      durationInFrames: 12,
      volume: 0.12,
    });
  }
  if (c.blueprintAdvanceSec !== undefined) {
    pushCue(list, totalFrames, {
      id: 'spot02-blueprint-advance',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxStartFrame(c.blueprintAdvanceSec, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 84,
      volume: 0.13,
    });
  }
  pushExtraClicks(list, totalFrames, 'spot02', c.clicks);

  return renderDuckingBedTrack({
    bedKey: 'spot-02-thread-show-bed',
    bedSrc: 'audio/spot-02-thread-show-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.showChoiceClickSec,
    scheduled: list,
  });
};

// ============================================================================
// Spot 03: Agentic Browser QA
// ============================================================================

export interface Spot03AudioCues {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  browserOpenedSec?: number;
  browserActionSec?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot03AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot03AudioCues;
}

export const Spot03AudioTrack: React.FC<Spot03AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    typingStart: cues?.typingStart ?? 0.65,
    typingEnd: cues?.typingEnd ?? 3.45,
    enterSec: cues?.enterSec ?? 3.65,
    browserOpenedSec: cues?.browserOpenedSec ?? 5.00,
    browserActionSec: cues?.browserActionSec ?? 13.50,
    clicks: cues?.clicks ?? [],
    durationSec: cues?.durationSec ?? 20.5,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushKeystrokes(list, totalFrames, 'spot03', c.typingStart, c.typingEnd);
  pushCue(list, totalFrames, {
    id: 'spot03-enter',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.enterSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-swell',
    src: 'audio/sfx/soft-breath-swell.wav',
    from: sfxStartFrame(c.browserOpenedSec, 'audio/sfx/soft-breath-swell.wav'),
    durationInFrames: 84,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(c.browserOpenedSec + 0.06, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.13,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-action-click',
    src: 'audio/sfx/click-soft-1.wav',
    from: sfxStartFrame(c.browserActionSec, 'audio/sfx/click-soft-1.wav'),
    durationInFrames: 12,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-resolve',
    src: 'audio/sfx/mobile-sync-chime.wav',
    from: sfxStartFrame(c.browserActionSec + 0.10, 'audio/sfx/mobile-sync-chime.wav'),
    durationInFrames: 72,
    volume: 0.16,
  });
  pushExtraClicks(list, totalFrames, 'spot03', c.clicks);

  return renderDuckingBedTrack({
    bedKey: 'spot-03-browser-qa-bed',
    bedSrc: 'audio/spot-03-browser-qa-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.browserActionSec,
    scheduled: list,
  });
};

// ============================================================================
// Spot 04: Subagents & Context Isolation
// ============================================================================

export interface Spot04AudioCues {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  subagentsSpawnSec?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot04AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot04AudioCues;
}

export const Spot04AudioTrack: React.FC<Spot04AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    typingStart: cues?.typingStart ?? 0.65,
    typingEnd: cues?.typingEnd ?? 3.45,
    enterSec: cues?.enterSec ?? 3.65,
    subagentsSpawnSec: cues?.subagentsSpawnSec ?? 5.00,
    clicks: cues?.clicks ?? [],
    durationSec: cues?.durationSec ?? 20.5,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushKeystrokes(list, totalFrames, 'spot04', c.typingStart, c.typingEnd);
  pushCue(list, totalFrames, {
    id: 'spot04-enter',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.enterSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot04-subagents-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(c.subagentsSpawnSec, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.15,
  });
  const convergeSec = Math.min(c.durationSec - 4.0, 13.55);
  pushCue(list, totalFrames, {
    id: 'spot04-converge-chime',
    src: 'audio/sfx/mobile-sync-chime.wav',
    from: sfxStartFrame(convergeSec, 'audio/sfx/mobile-sync-chime.wav'),
    durationInFrames: 72,
    volume: 0.15,
  });
  pushExtraClicks(list, totalFrames, 'spot04', c.clicks);

  return renderDuckingBedTrack({
    bedKey: 'spot-04-subagents-bed',
    bedSrc: 'audio/spot-04-subagents-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.subagentsSpawnSec,
    scheduled: list,
  });
};

// ============================================================================
// Spot 05: Kite Swarm — La Manada
// ============================================================================

export interface Spot05AudioCues {
  bridgeSnapSec?: number;
  bridgeDissolveSec?: number;
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  swarmOpenedSec?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot05AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot05AudioCues;
}

export const Spot05AudioTrack: React.FC<Spot05AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    bridgeSnapSec: cues?.bridgeSnapSec ?? 1.60,
    bridgeDissolveSec: cues?.bridgeDissolveSec ?? 3.50,
    typingStart: cues?.typingStart ?? 4.10,
    typingEnd: cues?.typingEnd ?? 7.00,
    enterSec: cues?.enterSec ?? 7.20,
    swarmOpenedSec: cues?.swarmOpenedSec ?? 7.50,
    clicks: cues?.clicks ?? [],
    durationSec: cues?.durationSec ?? 26.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot05-bridge-detent',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.bridgeSnapSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.20,
  });
  pushCue(list, totalFrames, {
    id: 'spot05-bridge-dissolve',
    src: 'audio/sfx/soft-breath-swell.wav',
    from: sfxStartFrame(c.bridgeDissolveSec, 'audio/sfx/soft-breath-swell.wav'),
    durationInFrames: 84,
    volume: 0.16,
  });
  pushKeystrokes(list, totalFrames, 'spot05', c.typingStart, c.typingEnd);
  pushCue(list, totalFrames, {
    id: 'spot05-enter',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.enterSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot05-swarm-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(c.swarmOpenedSec, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot05-resolve-chime',
    src: 'audio/sfx/mobile-sync-chime.wav',
    from: sfxStartFrame(Math.max(0, c.durationSec - 4.0), 'audio/sfx/mobile-sync-chime.wav'),
    durationInFrames: 72,
    volume: 0.15,
  });
  pushExtraClicks(list, totalFrames, 'spot05', c.clicks);

  return renderDuckingBedTrack({
    bedKey: 'spot-05-swarm-bed',
    bedSrc: 'audio/spot-05-swarm-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.swarmOpenedSec,
    scheduled: list,
  });
};

// ============================================================================
// Spot 06: Argos Voice & Character Packs
// ============================================================================

export interface Spot06AudioCues {
  phase2Sec?: number;
  phase3Sec?: number;
  durationSec?: number;
}

export interface Spot06AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot06AudioCues;
}

export const Spot06AudioTrack: React.FC<Spot06AudioTrackProps> = ({
  bgm = true,
  volume = 0.88,
  cues,
}) => {
  const c = {
    phase2Sec: cues?.phase2Sec ?? 2.267,
    phase3Sec: cues?.phase3Sec ?? 4.600,
    durationSec: cues?.durationSec ?? 7.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [
    {
      id: 'spot06-phase1-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxStartFrame(0.35, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.13,
    },
    {
      id: 'spot06-phase2-swell',
      src: 'audio/sfx/soft-breath-swell.wav',
      from: sfxStartFrame(c.phase2Sec, 'audio/sfx/soft-breath-swell.wav'),
      durationInFrames: 84,
      volume: 0.15,
    },
    {
      id: 'spot06-phase3-chime',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxStartFrame(c.phase3Sec, 'audio/sfx/mobile-sync-chime.wav'),
      durationInFrames: 72,
      volume: 0.16,
    },
  ];

  return renderDuckingBedTrack({
    bedKey: 'spot-06-argos-voice-bed',
    bedSrc: 'audio/spot-06-argos-voice-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: 0,
    typingEnd: 0,
    accentSec: c.phase2Sec,
    fadeInFrames: 30,
    fadeOutFrames: 48,
    scheduled: list,
  });
};

// ============================================================================
// Spot 07: Autonomous Agents & Campaigns
// ============================================================================

export interface Spot07AudioCues {
  bridgeSnapSec?: number;
  bridgeDissolveSec?: number;
  guardianOpenedSec?: number;
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot07AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot07AudioCues;
}

export const Spot07AudioTrack: React.FC<Spot07AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    bridgeSnapSec: cues?.bridgeSnapSec ?? 1.60,
    bridgeDissolveSec: cues?.bridgeDissolveSec ?? 3.50,
    guardianOpenedSec: cues?.guardianOpenedSec ?? 5.00,
    typingStart: cues?.typingStart ?? 7.80,
    typingEnd: cues?.typingEnd ?? 10.40,
    enterSec: cues?.enterSec ?? 10.65,
    clicks: cues?.clicks ?? [],
    durationSec: cues?.durationSec ?? 21.5,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot07-bridge-detent',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.bridgeSnapSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.20,
  });
  pushCue(list, totalFrames, {
    id: 'spot07-bridge-dissolve',
    src: 'audio/sfx/soft-breath-swell.wav',
    from: sfxStartFrame(c.bridgeDissolveSec, 'audio/sfx/soft-breath-swell.wav'),
    durationInFrames: 84,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot07-guardian-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(c.guardianOpenedSec, 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.14,
  });
  pushKeystrokes(list, totalFrames, 'spot07', c.typingStart, c.typingEnd);
  pushCue(list, totalFrames, {
    id: 'spot07-enter',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.enterSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.16,
  });
  pushCue(list, totalFrames, {
    id: 'spot07-resolve-chime',
    src: 'audio/sfx/mobile-sync-chime.wav',
    from: sfxStartFrame(Math.max(0, c.durationSec - 4.0), 'audio/sfx/mobile-sync-chime.wav'),
    durationInFrames: 72,
    volume: 0.15,
  });
  pushExtraClicks(list, totalFrames, 'spot07', c.clicks);

  return renderDuckingBedTrack({
    bedKey: 'spot-07-agents-bed',
    bedSrc: 'audio/spot-07-agents-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.guardianOpenedSec,
    scheduled: list,
  });
};

// ============================================================================
// Spot 08: Kite Mobile Companion (10.00s / 600f)
// ============================================================================

export interface Spot08AudioCues {
  syncArriveSec?: number;
  approveTapSec?: number;
  durationSec?: number;
}

export interface Spot08AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot08AudioCues;
}

export const Spot08AudioTrack: React.FC<Spot08AudioTrackProps> = ({
  bgm = true,
  volume = 0.88,
  cues,
}) => {
  const c = {
    syncArriveSec: cues?.syncArriveSec ?? 2.40,
    approveTapSec: cues?.approveTapSec ?? 6.20,
    durationSec: cues?.durationSec ?? 10.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [
    {
      id: 'spot08-open-swell',
      src: 'audio/sfx/soft-breath-swell.wav',
      from: sfxStartFrame(0.65, 'audio/sfx/soft-breath-swell.wav'),
      durationInFrames: 84,
      volume: 0.14,
    },
    {
      id: 'spot08-sync-chime',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxStartFrame(c.syncArriveSec, 'audio/sfx/mobile-sync-chime.wav'),
      durationInFrames: 72,
      volume: 0.18,
    },
    {
      id: 'spot08-approve-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxStartFrame(c.approveTapSec, 'audio/sfx/warm-detent.wav'),
      durationInFrames: 26,
      volume: 0.24,
    },
    {
      id: 'spot08-approve-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxStartFrame(c.approveTapSec + 0.12, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.15,
    },
  ];

  return renderDuckingBedTrack({
    bedKey: 'spot-08-mobile-bed',
    bedSrc: 'audio/spot-08-mobile-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: 0,
    typingEnd: 0,
    accentSec: c.approveTapSec,
    fadeInFrames: 36,
    fadeOutFrames: 60,
    scheduled: list,
  });
};

// ============================================================================
// Spot 09: Code Mode & Live Diffs (19.00s / 1140f)
// ============================================================================

export interface Spot09AudioCues {
  modePillSnapSec?: number;
  dissolveToCodeSec?: number;
  typingStart?: number;
  typingEnd?: number;
  clicks?: number[];
  durationSec?: number;
}

export interface Spot09AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot09AudioCues;
}

export const Spot09AudioTrack: React.FC<Spot09AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const c = {
    modePillSnapSec: cues?.modePillSnapSec ?? 1.90,
    dissolveToCodeSec: cues?.dissolveToCodeSec ?? 4.00,
    typingStart: cues?.typingStart ?? 5.60,
    typingEnd: cues?.typingEnd ?? 8.20,
    clicks: cues?.clicks ?? [10.40, 13.80],
    durationSec: cues?.durationSec ?? 19.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot09-mode-pill-detent',
    src: 'audio/sfx/warm-detent.wav',
    from: sfxStartFrame(c.modePillSnapSec, 'audio/sfx/warm-detent.wav'),
    durationInFrames: 26,
    volume: 0.24,
  });
  pushCue(list, totalFrames, {
    id: 'spot09-dissolve-swell',
    src: 'audio/sfx/soft-breath-swell.wav',
    from: sfxStartFrame(c.dissolveToCodeSec, 'audio/sfx/soft-breath-swell.wav'),
    durationInFrames: 84,
    volume: 0.16,
  });
  pushKeystrokes(list, totalFrames, 'spot09', c.typingStart, c.typingEnd);
  pushExtraClicks(list, totalFrames, 'spot09', c.clicks);
  pushCue(list, totalFrames, {
    id: 'spot09-code-bloom',
    src: 'audio/sfx/harmonic-bloom.wav',
    from: sfxStartFrame(Math.max(0, c.durationSec - 4.2), 'audio/sfx/harmonic-bloom.wav'),
    durationInFrames: 96,
    volume: 0.15,
  });

  return renderDuckingBedTrack({
    bedKey: 'spot-09-code-diffs-bed',
    bedSrc: 'audio/spot-09-code-diffs-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: c.typingStart,
    typingEnd: c.typingEnd,
    accentSec: c.modePillSnapSec,
    fadeInFrames: 36,
    fadeOutFrames: 60,
    scheduled: list,
  });
};

// ============================================================================
// Spot 10: Unified Closing & PixelFX Ensemble (9.00s / 540f)
// ============================================================================

export interface Spot10AudioCues {
  dissolveToLockupSec?: number;
  resolveSec?: number;
  durationSec?: number;
}

export interface Spot10AudioTrackProps {
  bgm?: boolean;
  volume?: number;
  cues?: Spot10AudioCues;
}

export const Spot10AudioTrack: React.FC<Spot10AudioTrackProps> = ({
  bgm = true,
  volume = 0.88,
  cues,
}) => {
  const c = {
    dissolveToLockupSec: cues?.dissolveToLockupSec ?? 4.20,
    resolveSec: cues?.resolveSec ?? 4.80,
    durationSec: cues?.durationSec ?? 9.0,
  };
  const totalFrames = Math.max(1, secToFrame(c.durationSec));
  const list: ScheduledCue[] = [
    {
      id: 'spot10-dissolve-swell',
      src: 'audio/sfx/soft-breath-swell.wav',
      from: sfxStartFrame(c.dissolveToLockupSec, 'audio/sfx/soft-breath-swell.wav'),
      durationInFrames: 84,
      volume: 0.15,
    },
    {
      id: 'spot10-closing-resolve',
      src: 'audio/sfx/closing-resolve-warm.wav',
      from: sfxStartFrame(c.resolveSec, 'audio/sfx/closing-resolve-warm.wav'),
      durationInFrames: 192,
      volume: 0.24,
    },
  ];

  return renderDuckingBedTrack({
    bedKey: 'spot-10-closing-bed',
    bedSrc: 'audio/spot-10-closing-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: 0,
    typingEnd: 0,
    accentSec: c.resolveSec,
    fadeInFrames: 36,
    fadeOutFrames: 90, // Smooth 1.5s fade-to-zero over final 90 frames
    scheduled: list,
  });
};
