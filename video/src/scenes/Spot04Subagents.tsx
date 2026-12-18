import React from 'react';
import { useVideoConfig } from 'remotion';
import spot04Manifest from '../../public/captures/spot-04-manifest.json';
import { DesktopSpotFrame } from '../components/DesktopSpotFrame';
import { Spot04AudioTrack } from '../spotAudio';
import { SPOT_04_SUBAGENTS } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot04SubagentsManifest {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  subagentsSpawnSec?: number;
  liveSec?: number;
}

export interface Spot04SubagentsProps {
  manifest?: Spot04SubagentsManifest;
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const LEAD_IN_TRIM_SEC = 0.25;
const shiftSec = (sec: number) => Math.max(0, Number((sec - LEAD_IN_TRIM_SEC).toFixed(3)));

const CAPTURED_CUES = spot04Manifest.clip.cueEvents as {
  clicks?: number[];
  enters?: number[];
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  subagentsSpawnSec?: number;
};

const DEFAULT_MANIFEST: Required<Spot04SubagentsManifest> = {
  typingStart: shiftSec(CAPTURED_CUES.typingStart ?? 0.87),
  typingEnd: shiftSec(CAPTURED_CUES.typingEnd ?? 3.67),
  enterSec: shiftSec(CAPTURED_CUES.enterSec ?? 4.10),
  subagentsSpawnSec: shiftSec(CAPTURED_CUES.subagentsSpawnSec ?? 6.74),
  liveSec: shiftSec(spot04Manifest.clip.bridges?.liveSec ?? spot04Manifest.clip.durationSec ?? 20.0),
};

/**
 * Spot 04 — Subagents & Isolation (`20.50s`, `1230f` @ 60fps)
 *
 * Multi-agent delegation and isolated workspace handoffs inside the shared
 * uncropped `16:10` warm-obsidian hardware bezel (`DesktopSpotFrame`).
 */
export const Spot04Subagents: React.FC<Spot04SubagentsProps> = ({
  manifest,
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_04_SUBAGENTS.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();
  const shouldPlayAudio = enableSpotAudio && enableAudio;
  const resolvedManifest = { ...DEFAULT_MANIFEST, ...manifest };

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftSec)
    .filter((c) => c > 0.1 && Math.abs(c - resolvedManifest.enterSec) > 0.25);

  return (
    <DesktopSpotFrame
      videoSrc="captures/spot-04-subagents.mp4"
      firstFrameSrc="captures/spot-04-subagents-first.png"
      tailImageSrc="captures/spot-04-subagents-last.png"
      chapterLabel="03 · SUBAGENTS & ISOLATION"
      accentColor={EDITORIAL_STAGE.accents.cobalt}
      pushStartSec={resolvedManifest.subagentsSpawnSec - 0.8}
      liveSec={resolvedManifest.liveSec}
      startFromSec={LEAD_IN_TRIM_SEC}
      captureWidth={spot04Manifest.clip.width}
      captureHeight={spot04Manifest.clip.height}
      sceneFrames={sceneFrames}
      disableTailFade={disableTailFade}
    >
      {shouldPlayAudio ? (
        <Spot04AudioTrack
          cues={{
            typingStart: resolvedManifest.typingStart,
            typingEnd: resolvedManifest.typingEnd,
            enterSec: resolvedManifest.enterSec,
            subagentsSpawnSec: resolvedManifest.subagentsSpawnSec,
            clicks: extraClicks,
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </DesktopSpotFrame>
  );
};
