import React from 'react';
import { Audio, Sequence, interpolate, staticFile } from 'remotion';
import {
  TIMELINE_CUES,
  TOTAL_DURATION_FRAMES,
  TRANSITION_FRAMES,
  V15_SPOT_DURATIONS,
  VIDEO_FPS,
} from './config';

export const AUDIO_FPS = VIDEO_FPS;
export const AUDIO_TOTAL_FRAMES = TOTAL_DURATION_FRAMES; // Exact 4680f (78.00s @ 60fps, 39 bars @ 120 BPM)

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

// Exact v15.1 9-act global start frames (with 8 x 30f beat-locked downbeat cross-dissolves)
const SPOT_STARTS = {
  spot01: 0,
  spot04: TIMELINE_CUES.t1StartGlobal, // 240  (4.00s  · Ch 01 Threads & Subagents)
  spot05: TIMELINE_CUES.t2StartGlobal, // 840  (14.00s · Ch 02 KiteSwarm)
  spot03: TIMELINE_CUES.t3StartGlobal, // 1560 (26.00s · Ch 03 Agentic Browser)
  spot06: TIMELINE_CUES.t4StartGlobal, // 2160 (36.00s · Ch 04 Argos Voice & Living Cast)
  spot07: TIMELINE_CUES.t5StartGlobal, // 2520 (42.00s · Ch 05 Autonomous Agents)
  spot09: TIMELINE_CUES.t6StartGlobal, // 3120 (52.00s · Ch 06 Unified Workbench & Diffs)
  spot08: TIMELINE_CUES.t7StartGlobal, // 3720 (62.00s · Ch 07 Kite Mobile V2)
  spot10: TIMELINE_CUES.t8StartGlobal, // 4200 (70.00s · Ch 08 Open Ecosystem / Closing)
} as const;

export function resolveAudioCues(): ScheduledSfxCue[] {
  const cues: ScheduledSfxCue[] = [
    // Cold Open: Crisp opening harmonic bloom (0.30s)
    {
      id: 'open-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(SPOT_STARTS.spot01 + 18, 'audio/sfx/harmonic-bloom.wav'),
      durationInFrames: 84,
      volume: 0.14,
    },

    // Silky soft-breath swells aligned to all 8 downbeat 30f cross-dissolves (T1..T8)
    ...[
      TIMELINE_CUES.t1StartGlobal,
      TIMELINE_CUES.t2StartGlobal,
      TIMELINE_CUES.t3StartGlobal,
      TIMELINE_CUES.t4StartGlobal,
      TIMELINE_CUES.t5StartGlobal,
      TIMELINE_CUES.t6StartGlobal,
      TIMELINE_CUES.t7StartGlobal,
      TIMELINE_CUES.t8StartGlobal,
    ].map((anchorF, idx) => ({
      id: `breath-swell-t${idx + 1}`,
      src: 'audio/sfx/soft-breath-swell.wav',
      from: sfxFrom(anchorF + Math.round(TRANSITION_FRAMES * 0.5), 'audio/sfx/soft-breath-swell.wav'),
      durationInFrames: 72,
      volume: 0.13,
    })),

    // Ch 03 (Spot05): SwarmBridge Enter detent (local f=54) + dissolve bloom into La Manada (local f=126)
    {
      id: 'swarm-ignite-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot05 + TIMELINE_CUES.swarmBridgeSnapLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.20,
    },
    {
      id: 'manada-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(
        SPOT_STARTS.spot05 + TIMELINE_CUES.swarmDissolveLocal,
        'audio/sfx/harmonic-bloom.wav',
      ),
      durationInFrames: 84,
      volume: 0.13,
    },

    // Ch 04 (Spot06): Argos Voice surge (local f=114) + Bot Studio cast reveal (local f=222)
    {
      id: 'argos-orb-wake-1',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(
        SPOT_STARTS.spot06 + TIMELINE_CUES.argosVoicePhase2Local,
        'audio/sfx/harmonic-bloom.wav',
      ),
      durationInFrames: 84,
      volume: 0.13,
    },
    {
      id: 'argos-cast-reveal',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxFrom(
        SPOT_STARTS.spot06 + TIMELINE_CUES.argosVoicePhase3Local,
        'audio/sfx/mobile-sync-chime.wav',
      ),
      durationInFrames: 72,
      volume: 0.15,
    },

    // Ch 05 (Spot07): AgentsBridge rail lock detent (local f=54) + dissolve bloom (local f=126)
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
      from: sfxFrom(
        SPOT_STARTS.spot07 + TIMELINE_CUES.agentsDissolveLocal,
        'audio/sfx/harmonic-bloom.wav',
      ),
      durationInFrames: 84,
      volume: 0.13,
    },

    // Ch 06 (Spot09): WorkbenchBridge 3-pane split detent (local f=54) + dissolve bloom (local f=126)
    {
      id: 'workbench-split-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot09 + TIMELINE_CUES.workbenchBridgeSnapLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.21,
    },
    {
      id: 'workbench-dissolve-bloom',
      src: 'audio/sfx/harmonic-bloom.wav',
      from: sfxFrom(
        SPOT_STARTS.spot09 + TIMELINE_CUES.workbenchDissolveLocal,
        'audio/sfx/harmonic-bloom.wav',
      ),
      durationInFrames: 84,
      volume: 0.13,
    },

    // Ch 07 (Spot08): Kite Mobile V2 live sync chime (local f=120) + approve tap detent (local f=294)
    {
      id: 'mobile-sync-chime',
      src: 'audio/sfx/mobile-sync-chime.wav',
      from: sfxFrom(
        SPOT_STARTS.spot08 + TIMELINE_CUES.mobileSyncChimeLocal,
        'audio/sfx/mobile-sync-chime.wav',
      ),
      durationInFrames: 72,
      volume: 0.16,
    },
    {
      id: 'mobile-approve-detent',
      src: 'audio/sfx/warm-detent.wav',
      from: sfxFrom(
        SPOT_STARTS.spot08 + TIMELINE_CUES.mobileApproveLocal,
        'audio/sfx/warm-detent.wav',
      ),
      durationInFrames: 26,
      volume: 0.21,
    },

    // Ch 08 (Spot10): Warm open Dadd9 harmonic resolve on Bar 37 exact downbeat (local f=240, global f=4440)
    {
      id: 'chime-closing',
      src: 'audio/sfx/closing-resolve-warm.wav',
      from: sfxFrom(
        SPOT_STARTS.spot10 + TIMELINE_CUES.closingChimeLocal,
        'audio/sfx/closing-resolve-warm.wav',
      ),
      durationInFrames: 180,
      volume: 0.24,
    },
  ];

  void V15_SPOT_DURATIONS;

  return cues.filter((cue) => cue.from >= 0 && cue.from < AUDIO_TOTAL_FRAMES);
}

const SCHEDULED_CUES = resolveAudioCues();

export const TrailerAudioTrack: React.FC<{ bgm?: boolean }> = ({ bgm = true }) => {
  const children: React.ReactNode[] = [];

  if (bgm) {
    children.push(
      React.createElement(Audio, {
        key: 'v15-master-score',
        src: staticFile('audio/v15-master-score.wav'),
        volume: (frame: number) => {
          const fadeIn = interpolate(frame, [0, 24], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const fadeOut = interpolate(
            frame,
            [AUDIO_TOTAL_FRAMES - 48, AUDIO_TOTAL_FRAMES],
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
