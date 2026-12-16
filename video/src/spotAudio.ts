import React from 'react';
import { Audio, Sequence, interpolate, staticFile } from 'remotion';
import { VIDEO_FPS } from './config';

// Remotion 4 + FFmpeg AAC 48 kHz @ 60fps priming compensation (~2.0 frames)
const OUTPUT_AUDIO_OFFSET_F = 2.0;

// Measured peak frame offset (at 60fps) within each verified 48 kHz SFX stem
const PEAK_F: Record<string, number> = {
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

const KEY_FILES = [
  'audio/sfx/key-1.wav',
  'audio/sfx/key-2.wav',
  'audio/sfx/key-3.wav',
  'audio/sfx/key-4.wav',
] as const;

const CLICK_FILES = [
  'audio/sfx/click-2.wav',
  'audio/sfx/click-3.wav',
] as const;

const KEY_CADENCE_SEC = [0.125, 0.145, 0.130, 0.155] as const;
const KEY_VELOCITIES = [0.92, 1.0, 0.86, 0.96] as const;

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
      volume: Number((0.19 * vel).toFixed(3)),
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
      durationInFrames: 8,
      volume: 0.22,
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
    scheduled,
  } = options;

  const typeStartF = secToFrame(typingStart);
  const typeEndF = secToFrame(typingEnd);
  const accentF = accentSec !== undefined ? secToFrame(accentSec) : undefined;
  const children: React.ReactNode[] = [];

  if (bgm) {
    children.push(
      React.createElement(Audio, {
        key: bedKey,
        src: staticFile(bedSrc),
        volume: (frame: number) => {
          const fadeIn = interpolate(frame, [0, 10], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const fadeOut = interpolate(
            frame,
            [Math.max(11, totalFrames - 18), totalFrames],
            [1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          );

          let duck = 1.0;
          if (typeEndF > typeStartF) {
            const typingDuck = interpolate(
              frame,
              [typeStartF - 12, typeStartF, typeEndF, typeEndF + 18],
              [1.0, 0.82, 0.82, 1.0],
              { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
            );
            duck = Math.min(duck, typingDuck);
          }

          if (accentF !== undefined) {
            const accentDuck = interpolate(
              frame,
              [accentF - 10, accentF, accentF + 18],
              [1.0, 0.84, 1.0],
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
  const children: React.ReactNode[] = [];

  if (bgm) {
    children.push(
      React.createElement(Audio, {
        key: 'spot-01-cold-open-bed',
        src: staticFile('audio/spot-01-cold-open-bed.wav'),
        volume: (frame: number) => {
          const fadeIn = interpolate(frame, [0, 10], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const fadeOut = interpolate(
            frame,
            [Math.max(11, totalFrames - 16), totalFrames],
            [1, 0],
            { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
          );
          return volume * fadeIn * fadeOut;
        },
      }),
    );
  }

  // Subtle warm entrance resonance as the Kite mark & wordmark arrive (~1.20s)
  const wakeFrom = sfxStartFrame(1.20, 'audio/sfx/orb-wake.wav');
  const wakeDur = Math.min(52, totalFrames - wakeFrom);
  if (wakeFrom >= 0 && wakeDur > 0) {
    children.push(
      React.createElement(
        Sequence,
        {
          key: 'spot-01-entrance-wake',
          from: wakeFrom,
          durationInFrames: wakeDur,
          layout: 'none',
        },
        React.createElement(Audio, {
          src: staticFile('audio/sfx/orb-wake.wav'),
          volume: 0.12,
        }),
      ),
    );
  }

  return React.createElement(React.Fragment, null, ...children);
};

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

interface ResolvedSpot02Cues {
  typingStart: number;
  typingEnd: number;
  enterSec: number;
  showOpenedSec: number;
  showChoiceClickSec: number;
  editSec?: number;
  blueprintAdvanceSec?: number;
  clicks: number[];
  durationSec: number;
}

const DEFAULT_SPOT02_CUES: ResolvedSpot02Cues = {
  typingStart: 0.65,
  typingEnd: 3.45,
  enterSec: 3.65,
  showOpenedSec: 9.80,
  showChoiceClickSec: 15.10,
  clicks: [],
  durationSec: 22.0,
};

function resolveSpot02Cues(cues: ResolvedSpot02Cues, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  // 1. Calm human mechanical keystrokes during [typingStart, typingEnd] (~125-155ms spacing)
  pushKeystrokes(list, totalFrames, 'spot02', cues.typingStart, cues.typingEnd);

  // 2. Deliberate Enter / submit detent
  pushCue(list, totalFrames, {
    id: 'spot02-enter',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.enterSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.24,
  });

  // 3. RightDock Show opens with living blueprint
  pushCue(list, totalFrames, {
    id: 'spot02-show-air',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.showOpenedSec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.15,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-show-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(cues.showOpenedSec + 0.04, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 50,
    volume: 0.13,
  });

  // 4. Developer clicks live choice & plan advances
  pushCue(list, totalFrames, {
    id: 'spot02-choice-click',
    src: 'audio/sfx/click-1.wav',
    from: sfxStartFrame(cues.showChoiceClickSec, 'audio/sfx/click-1.wav'),
    durationInFrames: 8,
    volume: 0.28,
  });
  pushCue(list, totalFrames, {
    id: 'spot02-choice-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(cues.showChoiceClickSec + 0.08, 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 180,
    volume: 0.20,
  });

  // 5. Optional subtle cues for live file edit and blueprint progress advance
  if (cues.editSec !== undefined) {
    pushCue(list, totalFrames, {
      id: 'spot02-edit-cue',
      src: 'audio/sfx/click-2.wav',
      from: sfxStartFrame(cues.editSec, 'audio/sfx/click-2.wav'),
      durationInFrames: 8,
      volume: 0.16,
    });
  }
  if (cues.blueprintAdvanceSec !== undefined) {
    pushCue(list, totalFrames, {
      id: 'spot02-blueprint-advance',
      src: 'audio/sfx/orb-wake.wav',
      from: sfxStartFrame(cues.blueprintAdvanceSec, 'audio/sfx/orb-wake.wav'),
      durationInFrames: 42,
      volume: 0.13,
    });
  }

  // 6. Optional extra UI clicks
  pushExtraClicks(list, totalFrames, 'spot02', cues.clicks);

  return list;
}

export const Spot02AudioTrack: React.FC<Spot02AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const resolvedCues: ResolvedSpot02Cues = {
    typingStart: cues?.typingStart ?? DEFAULT_SPOT02_CUES.typingStart,
    typingEnd: cues?.typingEnd ?? DEFAULT_SPOT02_CUES.typingEnd,
    enterSec: cues?.enterSec ?? DEFAULT_SPOT02_CUES.enterSec,
    showOpenedSec: cues?.showOpenedSec ?? DEFAULT_SPOT02_CUES.showOpenedSec,
    showChoiceClickSec: cues?.showChoiceClickSec ?? DEFAULT_SPOT02_CUES.showChoiceClickSec,
    editSec: cues?.editSec,
    blueprintAdvanceSec: cues?.blueprintAdvanceSec,
    clicks: cues?.clicks ?? DEFAULT_SPOT02_CUES.clicks,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT02_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot02Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-02-thread-show-bed',
    bedSrc: 'audio/spot-02-thread-show-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: resolvedCues.typingStart,
    typingEnd: resolvedCues.typingEnd,
    accentSec: resolvedCues.showChoiceClickSec,
    scheduled,
  });
};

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

const DEFAULT_SPOT03_CUES: Required<Spot03AudioCues> = {
  typingStart: 0.65,
  typingEnd: 3.45,
  enterSec: 3.65,
  browserOpenedSec: 5.00,
  browserActionSec: 13.50,
  clicks: [],
  durationSec: 20.5,
};

function resolveSpot03Cues(cues: Required<Spot03AudioCues>, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  pushKeystrokes(list, totalFrames, 'spot03', cues.typingStart, cues.typingEnd);

  pushCue(list, totalFrames, {
    id: 'spot03-enter',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.enterSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.24,
  });

  // Embedded RightDock browser opens
  pushCue(list, totalFrames, {
    id: 'spot03-browser-air',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.browserOpenedSec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.15,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(cues.browserOpenedSec + 0.04, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 48,
    volume: 0.12,
  });

  // Live browser QA action & verification resolve chime
  pushCue(list, totalFrames, {
    id: 'spot03-browser-action-click',
    src: 'audio/sfx/click-1.wav',
    from: sfxStartFrame(cues.browserActionSec, 'audio/sfx/click-1.wav'),
    durationInFrames: 8,
    volume: 0.26,
  });
  pushCue(list, totalFrames, {
    id: 'spot03-browser-resolve-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(cues.browserActionSec + 0.08, 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 180,
    volume: 0.20,
  });

  pushExtraClicks(list, totalFrames, 'spot03', cues.clicks);

  return list;
}

export const Spot03AudioTrack: React.FC<Spot03AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const resolvedCues: Required<Spot03AudioCues> = {
    typingStart: cues?.typingStart ?? DEFAULT_SPOT03_CUES.typingStart,
    typingEnd: cues?.typingEnd ?? DEFAULT_SPOT03_CUES.typingEnd,
    enterSec: cues?.enterSec ?? DEFAULT_SPOT03_CUES.enterSec,
    browserOpenedSec: cues?.browserOpenedSec ?? DEFAULT_SPOT03_CUES.browserOpenedSec,
    browserActionSec: cues?.browserActionSec ?? DEFAULT_SPOT03_CUES.browserActionSec,
    clicks: cues?.clicks ?? DEFAULT_SPOT03_CUES.clicks,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT03_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot03Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-03-browser-qa-bed',
    bedSrc: 'audio/spot-03-browser-qa-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: resolvedCues.typingStart,
    typingEnd: resolvedCues.typingEnd,
    accentSec: resolvedCues.browserActionSec,
    scheduled,
  });
};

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

const DEFAULT_SPOT04_CUES: Required<Spot04AudioCues> = {
  typingStart: 0.65,
  typingEnd: 3.45,
  enterSec: 3.65,
  subagentsSpawnSec: 5.00,
  clicks: [],
  durationSec: 20.5,
};

function resolveSpot04Cues(cues: Required<Spot04AudioCues>, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  pushKeystrokes(list, totalFrames, 'spot04', cues.typingStart, cues.typingEnd);

  pushCue(list, totalFrames, {
    id: 'spot04-enter',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.enterSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.24,
  });

  // Subtle staggered soft wakes as the 3 parallel subagents spawn in isolation
  const spawnOffsets = [
    { offset: 0.0, volume: 0.11 },
    { offset: 0.18, volume: 0.10 },
    { offset: 0.36, volume: 0.09 },
  ];
  spawnOffsets.forEach(({ offset, volume }, idx) => {
    pushCue(list, totalFrames, {
      id: `spot04-subagent-wake-${idx}`,
      src: 'audio/sfx/orb-wake.wav',
      from: sfxStartFrame(cues.subagentsSpawnSec + offset, 'audio/sfx/orb-wake.wav'),
      durationInFrames: 46,
      volume,
    });
  });

  // Gentle convergence chime as all 3 subagents synthesize into one green report
  const convergeSec = Math.min(cues.durationSec - 4.0, 13.55);
  pushCue(list, totalFrames, {
    id: 'spot04-converge-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(convergeSec, 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 180,
    volume: 0.19,
  });

  pushExtraClicks(list, totalFrames, 'spot04', cues.clicks);

  return list;
}

export const Spot04AudioTrack: React.FC<Spot04AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const resolvedCues: Required<Spot04AudioCues> = {
    typingStart: cues?.typingStart ?? DEFAULT_SPOT04_CUES.typingStart,
    typingEnd: cues?.typingEnd ?? DEFAULT_SPOT04_CUES.typingEnd,
    enterSec: cues?.enterSec ?? DEFAULT_SPOT04_CUES.enterSec,
    subagentsSpawnSec: cues?.subagentsSpawnSec ?? DEFAULT_SPOT04_CUES.subagentsSpawnSec,
    clicks: cues?.clicks ?? DEFAULT_SPOT04_CUES.clicks,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT04_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot04Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-04-subagents-bed',
    bedSrc: 'audio/spot-04-subagents-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: resolvedCues.typingStart,
    typingEnd: resolvedCues.typingEnd,
    accentSec: resolvedCues.subagentsSpawnSec,
    scheduled,
  });
};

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

const DEFAULT_SPOT05_CUES: Required<Spot05AudioCues> = {
  bridgeSnapSec: 1.60,
  bridgeDissolveSec: 3.50,
  typingStart: 4.10,
  typingEnd: 7.00,
  enterSec: 7.20,
  swarmOpenedSec: 7.50,
  clicks: [],
  durationSec: 26.0,
};

function resolveSpot05Cues(cues: Required<Spot05AudioCues>, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot05-bridge-snap',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.bridgeSnapSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.16,
  });

  pushCue(list, totalFrames, {
    id: 'spot05-bridge-dissolve',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.bridgeDissolveSec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.13,
  });

  pushKeystrokes(list, totalFrames, 'spot05', cues.typingStart, cues.typingEnd);

  pushCue(list, totalFrames, {
    id: 'spot05-enter',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.enterSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.24,
  });

  pushCue(list, totalFrames, {
    id: 'spot05-swarm-air',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.swarmOpenedSec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.14,
  });

  pushCue(list, totalFrames, {
    id: 'spot05-swarm-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(cues.swarmOpenedSec + 0.04, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 48,
    volume: 0.12,
  });

  pushCue(list, totalFrames, {
    id: 'spot05-resolve-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(Math.max(0, cues.durationSec - 4.0), 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 180,
    volume: 0.18,
  });

  pushExtraClicks(list, totalFrames, 'spot05', cues.clicks);

  return list;
}

export const Spot05AudioTrack: React.FC<Spot05AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const resolvedCues: Required<Spot05AudioCues> = {
    bridgeSnapSec: cues?.bridgeSnapSec ?? DEFAULT_SPOT05_CUES.bridgeSnapSec,
    bridgeDissolveSec: cues?.bridgeDissolveSec ?? DEFAULT_SPOT05_CUES.bridgeDissolveSec,
    typingStart: cues?.typingStart ?? DEFAULT_SPOT05_CUES.typingStart,
    typingEnd: cues?.typingEnd ?? DEFAULT_SPOT05_CUES.typingEnd,
    enterSec: cues?.enterSec ?? DEFAULT_SPOT05_CUES.enterSec,
    swarmOpenedSec: cues?.swarmOpenedSec ?? DEFAULT_SPOT05_CUES.swarmOpenedSec,
    clicks: cues?.clicks ?? DEFAULT_SPOT05_CUES.clicks,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT05_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot05Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-05-swarm-bed',
    bedSrc: 'audio/spot-05-swarm-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: resolvedCues.typingStart,
    typingEnd: resolvedCues.typingEnd,
    accentSec: resolvedCues.swarmOpenedSec,
    scheduled,
  });
};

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

const DEFAULT_SPOT06_CUES: Required<Spot06AudioCues> = {
  phase2Sec: 2.267,
  phase3Sec: 4.600,
  durationSec: 7.0,
};

function resolveSpot06Cues(cues: Required<Spot06AudioCues>, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot06-phase1-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(0.35, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 48,
    volume: 0.11,
  });

  pushCue(list, totalFrames, {
    id: 'spot06-phase2-air',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.phase2Sec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.11,
  });

  pushCue(list, totalFrames, {
    id: 'spot06-phase2-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(cues.phase2Sec + 0.04, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 48,
    volume: 0.13,
  });

  pushCue(list, totalFrames, {
    id: 'spot06-phase3-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(cues.phase3Sec, 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 140,
    volume: 0.16,
  });

  return list;
}

export const Spot06AudioTrack: React.FC<Spot06AudioTrackProps> = ({
  bgm = true,
  volume = 0.88,
  cues,
}) => {
  const resolvedCues: Required<Spot06AudioCues> = {
    phase2Sec: cues?.phase2Sec ?? DEFAULT_SPOT06_CUES.phase2Sec,
    phase3Sec: cues?.phase3Sec ?? DEFAULT_SPOT06_CUES.phase3Sec,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT06_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot06Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-06-argos-voice-bed',
    bedSrc: 'audio/spot-06-argos-voice-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: 0,
    typingEnd: 0,
    accentSec: resolvedCues.phase2Sec,
    scheduled,
  });
};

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

const DEFAULT_SPOT07_CUES: Required<Spot07AudioCues> = {
  bridgeSnapSec: 1.60,
  bridgeDissolveSec: 3.50,
  guardianOpenedSec: 5.00,
  typingStart: 7.80,
  typingEnd: 10.40,
  enterSec: 10.65,
  clicks: [],
  durationSec: 21.5,
};

function resolveSpot07Cues(cues: Required<Spot07AudioCues>, totalFrames: number): ScheduledCue[] {
  const list: ScheduledCue[] = [];

  pushCue(list, totalFrames, {
    id: 'spot07-bridge-snap',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.bridgeSnapSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.16,
  });

  pushCue(list, totalFrames, {
    id: 'spot07-bridge-dissolve',
    src: 'audio/sfx/air-wipe.wav',
    from: sfxStartFrame(cues.bridgeDissolveSec, 'audio/sfx/air-wipe.wav'),
    durationInFrames: 42,
    volume: 0.13,
  });

  pushCue(list, totalFrames, {
    id: 'spot07-guardian-wake',
    src: 'audio/sfx/orb-wake.wav',
    from: sfxStartFrame(cues.guardianOpenedSec, 'audio/sfx/orb-wake.wav'),
    durationInFrames: 48,
    volume: 0.11,
  });

  pushKeystrokes(list, totalFrames, 'spot07', cues.typingStart, cues.typingEnd);

  pushCue(list, totalFrames, {
    id: 'spot07-enter',
    src: 'audio/sfx/pill-detent.wav',
    from: sfxStartFrame(cues.enterSec, 'audio/sfx/pill-detent.wav'),
    durationInFrames: 18,
    volume: 0.24,
  });

  pushCue(list, totalFrames, {
    id: 'spot07-resolve-chime',
    src: 'audio/sfx/chime-resolve.wav',
    from: sfxStartFrame(Math.max(0, cues.durationSec - 4.0), 'audio/sfx/chime-resolve.wav'),
    durationInFrames: 180,
    volume: 0.18,
  });

  pushExtraClicks(list, totalFrames, 'spot07', cues.clicks);

  return list;
}

export const Spot07AudioTrack: React.FC<Spot07AudioTrackProps> = ({
  bgm = true,
  volume = 0.86,
  cues,
}) => {
  const resolvedCues: Required<Spot07AudioCues> = {
    bridgeSnapSec: cues?.bridgeSnapSec ?? DEFAULT_SPOT07_CUES.bridgeSnapSec,
    bridgeDissolveSec: cues?.bridgeDissolveSec ?? DEFAULT_SPOT07_CUES.bridgeDissolveSec,
    guardianOpenedSec: cues?.guardianOpenedSec ?? DEFAULT_SPOT07_CUES.guardianOpenedSec,
    typingStart: cues?.typingStart ?? DEFAULT_SPOT07_CUES.typingStart,
    typingEnd: cues?.typingEnd ?? DEFAULT_SPOT07_CUES.typingEnd,
    enterSec: cues?.enterSec ?? DEFAULT_SPOT07_CUES.enterSec,
    clicks: cues?.clicks ?? DEFAULT_SPOT07_CUES.clicks,
    durationSec: cues?.durationSec ?? DEFAULT_SPOT07_CUES.durationSec,
  };

  const totalFrames = Math.max(1, secToFrame(resolvedCues.durationSec));
  const scheduled = resolveSpot07Cues(resolvedCues, totalFrames);

  return renderDuckingBedTrack({
    bedKey: 'spot-07-agents-bed',
    bedSrc: 'audio/spot-07-agents-bed.wav',
    totalFrames,
    volume,
    bgm,
    typingStart: resolvedCues.typingStart,
    typingEnd: resolvedCues.typingEnd,
    accentSec: resolvedCues.guardianOpenedSec,
    scheduled,
  });
};
