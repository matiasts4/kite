import React from 'react';
import { useVideoConfig } from 'remotion';
import spot05Manifest from '../../public/captures/spot-05-manifest.json';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import type { CameraKeyframe } from '../components/DesktopSpotFrame';
import { SwarmBridgeHero } from '../components/SwarmBridgeHero';
import { BRIDGE_FRAMES as OUT_BRIDGE_FRAMES, TIMELINE_CUES, VIDEO_FPS } from '../config';
import { Spot05AudioTrack } from '../spotAudio';
import { SPOT_05_SWARM_LA_MANADA } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot05SwarmManifest {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  swarmOpenedSec?: number;
  liveSec?: number;
}

export interface Spot05SwarmLaManadaProps {
  manifest?: Spot05SwarmManifest;
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const HERO_BRIDGE_FRAMES = 150;
const OVERLAP_FRAMES = 24;
const BRIDGE_OFFSET_SEC = (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const LEAD_IN_TRIM_SEC = 0.12;
const shiftDesktopSec = (sec: number) => Math.max(0, Number((sec - LEAD_IN_TRIM_SEC).toFixed(3)));

const CAPTURED_CUES = spot05Manifest.clip.cueEvents as {
  clicks?: number[];
  enters?: number[];
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  swarmOpenedSec?: number;
};

const DEFAULT_MANIFEST: Required<Spot05SwarmManifest> = {
  typingStart: shiftDesktopSec(CAPTURED_CUES.typingStart ?? 0.4),
  typingEnd: shiftDesktopSec(CAPTURED_CUES.typingEnd ?? 1.7),
  enterSec: shiftDesktopSec(CAPTURED_CUES.enterSec ?? 2.1),
  swarmOpenedSec: shiftDesktopSec(CAPTURED_CUES.swarmOpenedSec ?? 3.6),
  liveSec: shiftDesktopSec(spot05Manifest.clip.bridges?.liveSec ?? spot05Manifest.clip.durationSec ?? 9.9),
};

/**
 * Spot 05 — KiteSwarm · La Manada (`12.50s`, `750f` @ 60fps)
 *
 * Pairs the Linear 2.5D mission-titled 60fps Studio 3D `SwarmBridgeHero` (`150f`, `snapFrame={54}`)
 * with a `24f` S-curve dissolve into the fresh `v0.1.157` La Manada desktop capture using
 * kinetic RightDock push-in choreography.
 */
export const Spot05SwarmLaManada: React.FC<Spot05SwarmLaManadaProps> = ({
  manifest,
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_05_SWARM_LA_MANADA.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();
  const shouldPlayAudio = enableSpotAudio && enableAudio;
  const resolvedManifest = { ...DEFAULT_MANIFEST, ...manifest };
  const desktopFrames = Math.max(1, sceneFrames - (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES));

  const pushStartF = Math.min(
    Math.round(desktopFrames * 0.44),
    Math.max(100, Math.round((resolvedManifest.enterSec + 0.55) * fps)),
  );
  const cameraTrack: readonly CameraKeyframe[] = [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: pushStartF, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: pushStartF + 64, zoom: 1.28, focusX: 1.0, focusY: 0.06, rotY: -2.0, rotX: 0.6 },
    { frame: Math.max(pushStartF + 120, desktopFrames - OUT_BRIDGE_FRAMES - 64), zoom: 1.30, focusX: 1.0, focusY: 0.08, rotY: -0.6, rotX: 0.3 },
    { frame: desktopFrames - OUT_BRIDGE_FRAMES - 8, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: desktopFrames, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
  ];

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftDesktopSec)
    .filter((c) => c > 0.1 && Math.abs(c - resolvedManifest.enterSec) > 0.25)
    .map((c) => Number((BRIDGE_OFFSET_SEC + c).toFixed(3)));

  return (
    <BridgeToDesktopSpot
      bridgeFrames={HERO_BRIDGE_FRAMES}
      overlapFrames={OVERLAP_FRAMES}
      sceneFrames={sceneFrames}
      bridgeNode={
        <SwarmBridgeHero
          snapFrame={TIMELINE_CUES.swarmBridgeSnapLocal}
          sceneFrames={HERO_BRIDGE_FRAMES}
        />
      }
      desktopProps={{
        videoSrc: 'captures/spot-05-swarm.mp4',
        tailImageSrc: 'captures/spot-05-swarm-last.png',
        bridgeFrames: OUT_BRIDGE_FRAMES,
        chapterLabel: '03 · KITESWARM',
        chapterSubtitle: 'Cross-provider pack, Hex Field & Constellation',
        accentColor: EDITORIAL_STAGE.accents.emerald,
        pushStartSec: resolvedManifest.swarmOpenedSec,
        liveSec: resolvedManifest.liveSec,
        startFromSec: LEAD_IN_TRIM_SEC,
        captureWidth: spot05Manifest.clip.width,
        captureHeight: spot05Manifest.clip.height,
        disableTailFade,
        cameraTrack,
      }}
    >
      {shouldPlayAudio ? (
        <Spot05AudioTrack
          cues={{
            bridgeSnapSec: TIMELINE_CUES.swarmBridgeSnapLocal / VIDEO_FPS,
            bridgeDissolveSec: BRIDGE_OFFSET_SEC,
            typingStart: Number((BRIDGE_OFFSET_SEC + resolvedManifest.typingStart).toFixed(3)),
            typingEnd: Number((BRIDGE_OFFSET_SEC + resolvedManifest.typingEnd).toFixed(3)),
            enterSec: Number((BRIDGE_OFFSET_SEC + resolvedManifest.enterSec).toFixed(3)),
            swarmOpenedSec: Number((BRIDGE_OFFSET_SEC + resolvedManifest.swarmOpenedSec).toFixed(3)),
            clicks: extraClicks,
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </BridgeToDesktopSpot>
  );
};
