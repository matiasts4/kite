import React from 'react';
import { useVideoConfig } from 'remotion';
import spot04Manifest from '../../public/captures/spot-04-manifest.json';
import { type CameraKeyframe, DesktopSpotFrame } from '../components/DesktopSpotFrame';
import { BRIDGE_FRAMES } from '../config';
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

const LEAD_IN_TRIM_SEC = 16.0;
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
  typingStart: shiftSec(CAPTURED_CUES.typingStart ?? 0.5),
  typingEnd: shiftSec(CAPTURED_CUES.typingEnd ?? 2.0),
  enterSec: shiftSec(CAPTURED_CUES.enterSec ?? 2.3),
  subagentsSpawnSec: shiftSec(CAPTURED_CUES.subagentsSpawnSec ?? 3.8),
  liveSec: shiftSec(spot04Manifest.clip.bridges?.liveSec ?? spot04Manifest.clip.durationSec ?? 9.5),
};

/**
 * Spot 04 — Subagents & Isolation (`10.50s`, `630f` @ 60fps)
 *
 * Two-stage spatial pan: holds 1.0x past typing + send -> glides onto expanded sidebar
 * subagent tree -> pans continuously onto RightDock Inspector -> returns wide cleanly.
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

  const leftStartF = Math.min(
    Math.round(sceneFrames * 0.42),
    Math.max(BRIDGE_FRAMES + 96, BRIDGE_FRAMES + Math.round((resolvedManifest.enterSec + 0.55) * fps)),
  );
  const panRightF = Math.min(sceneFrames - BRIDGE_FRAMES - 130, leftStartF + 115);

  const cameraTrack: readonly CameraKeyframe[] = [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: leftStartF, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: leftStartF + 56, zoom: 1.16, focusX: 0.0, focusY: 0.0, rotY: 1.2, rotX: 0.4 },
    { frame: panRightF, zoom: 1.16, focusX: 0.0, focusY: 0.0, rotY: 1.0, rotX: 0.3 },
    { frame: panRightF + 64, zoom: 1.195, focusX: 1.0, focusY: 0.0, rotY: -1.3, rotX: 0.5 },
    { frame: sceneFrames - BRIDGE_FRAMES - 52, zoom: 1.195, focusX: 1.0, focusY: 0.0, rotY: -1.0, rotX: 0.3 },
    { frame: sceneFrames - BRIDGE_FRAMES - 8, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: sceneFrames, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
  ];

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftSec)
    .filter((c) => c > 0.1 && Math.abs(c - resolvedManifest.enterSec) > 0.25);

  return (
    <DesktopSpotFrame
      videoSrc="captures/spot-04-subagents.mp4"
      firstFrameSrc="captures/spot-04-subagents-first.png"
      tailImageSrc="captures/spot-04-subagents-last.png"
      bridgeFrames={BRIDGE_FRAMES}
      chapterLabel="01 · THREADS & SUBAGENTS"
      chapterSubtitle="Parallel delegation & isolated transcripts"
      accentColor={EDITORIAL_STAGE.accents.cobalt}
      pushStartSec={resolvedManifest.subagentsSpawnSec}
      liveSec={resolvedManifest.liveSec}
      startFromSec={LEAD_IN_TRIM_SEC}
      captureWidth={spot04Manifest.clip.width}
      captureHeight={spot04Manifest.clip.height}
      sceneFrames={sceneFrames}
      disableTailFade={disableTailFade}
      cameraTrack={cameraTrack}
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
