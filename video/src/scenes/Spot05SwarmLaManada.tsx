import React from 'react';
import { useVideoConfig } from 'remotion';
import spot05Manifest from '../../public/captures/spot-05-manifest.json';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import { SwarmBridgeHero } from '../components/SwarmBridgeHero';
import { VIDEO_FPS } from '../config';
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

const BRIDGE_FRAMES = 240;
const OVERLAP_FRAMES = 30;
const BRIDGE_OFFSET_SEC = (BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const LEAD_IN_TRIM_SEC = 0.25;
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
  typingStart: shiftDesktopSec(CAPTURED_CUES.typingStart ?? 0.8),
  typingEnd: shiftDesktopSec(CAPTURED_CUES.typingEnd ?? 3.37),
  enterSec: shiftDesktopSec(CAPTURED_CUES.enterSec ?? 3.79),
  swarmOpenedSec: shiftDesktopSec(CAPTURED_CUES.swarmOpenedSec ?? 7.22),
  liveSec: shiftDesktopSec(spot05Manifest.clip.bridges?.liveSec ?? spot05Manifest.clip.durationSec ?? 21.96),
};

/**
 * Spot 05 — KiteSwarm · La Manada (`26.00s`, `1560f` @ 60fps)
 *
 * Pairs the weighted `SwarmBridgeHero` editorial intro (`240f`, `snapFrame={96}`) with
 * a `30f` S-curve dissolve into the uncropped `16:10` desktop La Manada Swarm capture.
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
  const pushStartSec = Math.max(
    0.8,
    (resolvedManifest.swarmOpenedSec ?? resolvedManifest.enterSec + 1.8) - 0.6,
  );

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftDesktopSec)
    .filter((c) => c > 0.1 && Math.abs(c - resolvedManifest.enterSec) > 0.25)
    .map((c) => Number((BRIDGE_OFFSET_SEC + c).toFixed(3)));

  return (
    <BridgeToDesktopSpot
      bridgeFrames={BRIDGE_FRAMES}
      overlapFrames={OVERLAP_FRAMES}
      sceneFrames={sceneFrames}
      bridgeNode={<SwarmBridgeHero snapFrame={96} sceneFrames={BRIDGE_FRAMES} />}
      desktopProps={{
        videoSrc: 'captures/spot-05-swarm.mp4',
        tailImageSrc: 'captures/spot-05-swarm-last.png',
        chapterLabel: '04 · KITESWARM · LA MANADA',
        accentColor: EDITORIAL_STAGE.accents.emerald,
        pushStartSec,
        liveSec: resolvedManifest.liveSec,
        startFromSec: LEAD_IN_TRIM_SEC,
        captureWidth: spot05Manifest.clip.width,
        captureHeight: spot05Manifest.clip.height,
        disableTailFade,
      }}
    >
      {shouldPlayAudio ? (
        <Spot05AudioTrack
          cues={{
            bridgeSnapSec: 96 / VIDEO_FPS,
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
