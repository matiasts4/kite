import React from 'react';
import { Audio, Sequence, interpolate, staticFile } from 'remotion';
import {
  TIMELINE_CUES,
  TOTAL_DURATION_FRAMES,
  TRANSITION_FRAMES,
  V13_SPOT_DURATIONS,
  VIDEO_FPS,
} from './config';

export const AUDIO_FPS = VIDEO_FPS;
export const AUDIO_TOTAL_FRAMES = TOTAL_DURATION_FRAMES; // Exact 8898f (148.30s @ 60fps)

// Remotion 4 + FFmpeg AAC 48 kHz @ 60fps priming compensation (~1024-2048 samples = ~2.0 frames)
const OUTPUT_AUDIO_OFFSET_F = 2.0;

// Measured peak frame offset (at 60fps) within each 48 kHz organic SFX stem
const PEAK_F: Record<string, number> = {
  'audio/sfx/soft-breath-swell.wav': 30.11,
  'audio/sfx/harmonic-bloom.wav': 22.72,
  'audio/sfx/warm-detent.wav': 0.77,
  'audio/sfx/mobile-sync-chime.wav': 10.41,
  'audio/sfx/closing-resolve-warm.wav': 14.46,
};

function sfxFrom(targetPeakF: number, src: string, minFrame = 0): number {
  const peakLag = PEAK_F[src] ?? 0;
  return Math.max(minFrame, Math.round(targetPeakF - peakLag - OUTPUT_AUDIO_OFFSET_F));
}

export interface ScheduledSfxCue {
  id: string;
  src: string;
  from: number;
  durationInFrames: number;
  volume: number;
}

// Exact v13 10-spot global start frames (with 48f transitions)
const SPOT_STARTS = {
  spot01: 0,
  spot02: TIMELINE_CUES.t1StartGlobal, // 312
  spot03: TIMELINE_CUES.t2StartGlobal, // 1584
  spot04: TIMELINE_CUES.t3StartGlobal, // 2706
  spot05: TIMELINE_CUES.t4StartGlobal, // 3888
  spot06: TIMELINE_CUES.t5StartGlobal, // 5400
  spot07: TIMELINE_CUES.t6StartGlobal, // 5772
  spot08: TIMELINE_CUES.t7StartGlobal, // 7014
  spot09: TIMELINE_CUES.t8StartGlobal, // 7566
  spot10: TIMELINE_CUES.t9StartGlobal, // 8358
} as const;

export function resolveAudioCues(): ScheduledSfxCue[] {
  const cues: ScheduledSfxCue[] = [
    // Spot 01: Opening harmonic bloom (0.40s)
    {
      id: 'open-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(SPOT_STARTS.spot01 + 24, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.14,
    },

    // Silky soft-breath swells aligned to all 9 feathered 48f cross-dissolves (T1..T9)
    ...[
      TIMELINE_CUES.t1StartGlobal,
      TIMELINE_CUES.t2StartGlobal,
      TIMELINE_CUES.t3StartGlobal,
      TIMELINE_CUES.t4StartGlobal,
      TIMELINE_CUES.t5StartGlobal,
      TIMELINE_CUES.t6StartGlobal,
      TIMELINE_CUES.t7StartGlobal,
      TIMELINE_CUES.t8StartGlobal,
      TIMELINE_CUES.t9StartGlobal,
    ].map((anchorF, idx) => ({
      id: `breath-swell-t${idx + 1}`,
      src: 'audio/sfx/soft-breath-swell.wav',
      from: sfxFrom(anchorF + Math.round(TRANSITION_FRAMES * 0.5), 'audio/sfx/soft-breath-swell.wav'),
      durationInFrames: 84,
      volume: 0.14,
    })),

    // Spot 05: Swarm Bridge tactile detent (local f=96) + dissolve bloom into La Manada (local f=210)
    {
      id: 'swarm-ignite-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot05 + TIMELINE_CUES.swarmBridgeSnapLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.19,
    },
    {
      id: 'manada-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(SPOT_STARTS.spot05 + 210, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.14,
    },

    // Spot 06: Argos Voice & Character Packs phase shifts (local f=136 & f=276)
    {
      id: 'argos-orb-wake-1',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(
        SPOT_STARTS.spot06 + TIMELINE_CUES.argosVoicePhase2Local,
        'audio/sfx/harmonic-bloom.wav',
      ),
      durationInFrames: 96,
      volume: 0.13,
    },
    {
      id: 'argos-orb-wake-2',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxFrom(
        SPOT_STARTS.spot06 + TIMELINE_CUES.argosVoicePhase3Local,
        'audio/sfx/mobile-sync-chime.wav',
      ),
      durationInFrames: 72,
      volume: 0.15,
    },

    // Spot 07: Agents Bridge tactile detent (local f=96) + dissolve bloom (local f=210)
    {
      id: 'agents-ignite-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot07 + TIMELINE_CUES.agentsBridgeSnapLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.19,
    },
    {
      id: 'agents-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(SPOT_STARTS.spot07 + 210, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.13,
    },

    // Spot 08: Kite Mobile live sync chime (2.40s = 144f) + approve detent (6.20s = 372f)
    {
      id: 'mobile-sync-chime',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxFrom(SPOT_STARTS.spot08 + 144, 'audio/sfx/mobile-sync-chime.wav'),
      durationInFrames: 72,
      volume: 0.16,
    },
    {
      id: 'mobile-approve-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(SPOT_STARTS.spot08 + 372, 'audio/sfx/warm-detent.wav'),
      durationInFrames: 26,
      volume: 0.21,
    },

    // Spot 09: Signature warm Code | Thread detent snap (local f=90) + dissolve bloom (local f=192)
    {
      id: 'pill-detent-hero',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot09 + TIMELINE_CUES.modePillSnapLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.23,
    },
    {
      id: 'code-dissolve-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(SPOT_STARTS.spot09 + 192, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 96,
      volume: 0.13,
    },

    // Spot 10: Warm open Dadd9 harmonic resolve (local f=288 = 4.80s)
    {
      id: 'chime-closing',
      src: 'audio/sfx/closing-resolve-warm.wav',
      from: sfxFrom(
        SPOT_STARTS.spot10 + TIMELINE_CUES.closingChimeLocal,
        'audio/sfx/closing-resolve-warm.wav',
      ),
      durationInFrames: 192,
      volume: 0.24,
    },
  ];

  // Keep reference to V13_SPOT_DURATIONS to verify total alignment
  void V13_SPOT_DURATIONS;

  return cues.filter((cue) => cue.from >= 0 && cue.from < AUDIO_TOTAL_FRAMES);
}

const SCHEDULED_CUES = resolveAudioCues();

export const TrailerAudioTrack: React.FC<{ bgm?: boolean }> = ({ bgm = true }) => {
  const children: React.ReactNode[] = [];

  if (bgm) {
    children.push(
      React.createElement(Audio, {
        key: 'v13-master-score',
        src: staticFile('audio/v13-master-score.wav'),
        volume: (frame: number) => {
          const fadeIn = interpolate(frame, [0, 36], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const fadeOut = interpolate(
            frame,
            [AUDIO_TOTAL_FRAMES - 60, AUDIO_TOTAL_FRAMES],
            [1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          );
          return 0.88 * fadeIn * fadeOut;
        },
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
