import React from 'react';
import { useVideoConfig } from 'remotion';
import spot07Manifest from '../../public/captures/spot-07-manifest.json';
import { AgentsBridgeHero } from '../components/AgentsBridgeHero';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import { VIDEO_FPS } from '../config';
import { Spot07AudioTrack } from '../spotAudio';
import { SPOT_07_AGENTS_CAMPAIGNS } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot07AgentsManifest {
  guardianOpenedSec?: number;
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  liveSec?: number;
}

export interface Spot07AgentsCampaignsProps {
  manifest?: Spot07AgentsManifest;
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const BRIDGE_FRAMES = 240;
const OVERLAP_FRAMES = 30;
const BRIDGE_OFFSET_SEC = (BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const LEAD_IN_TRIM_SEC = 0.2;
const shiftDesktopSec = (sec: number) => Math.max(0, Number((sec - LEAD_IN_TRIM_SEC).toFixed(3)));

const CAPTURED_CUES = spot07Manifest.clip.cueEvents as {
  clicks?: number[];
  enters?: number[];
  guardianOpenedSec?: number;
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
};

const DEFAULT_MANIFEST: Required<Spot07AgentsManifest> = {
  guardianOpenedSec: shiftDesktopSec(CAPTURED_CUES.guardianOpenedSec ?? 2.53),
  typingStart: shiftDesktopSec(CAPTURED_CUES.typingStart ?? 4.49),
  typingEnd: shiftDesktopSec(CAPTURED_CUES.typingEnd ?? 7.08),
  enterSec: shiftDesktopSec(CAPTURED_CUES.enterSec ?? 7.51),
  liveSec: shiftDesktopSec(spot07Manifest.clip.bridges?.liveSec ?? spot07Manifest.clip.durationSec ?? 17.5),
};

/**
 * Spot 07 — Autonomous Agents & Campaigns (`21.50s`, `1290f` @ 60fps)
 *
 * Pairs the weighted `AgentsBridgeHero` editorial intro (`240f`, `snapFrame={96}`) with
 * a `30f` S-curve dissolve into the uncropped `16:10` Project Guardian desktop capture.
 */
export const Spot07AgentsCampaigns: React.FC<Spot07AgentsCampaignsProps> = ({
  manifest,
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_07_AGENTS_CAMPAIGNS.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();
  const shouldPlayAudio = enableSpotAudio && enableAudio;
  const resolvedManifest = { ...DEFAULT_MANIFEST, ...manifest };
  const pushStartSec = Math.max(0.8, resolvedManifest.enterSec + 0.6);

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftDesktopSec)
    .filter((c) => c > 0.1 && Math.abs(c - resolvedManifest.enterSec) > 0.25)
    .map((c) => Number((BRIDGE_OFFSET_SEC + c).toFixed(3)));

  return (
    <BridgeToDesktopSpot
      bridgeFrames={BRIDGE_FRAMES}
      overlapFrames={OVERLAP_FRAMES}
      sceneFrames={sceneFrames}
      bridgeNode={<AgentsBridgeHero snapFrame={96} sceneFrames={BRIDGE_FRAMES} />}
      desktopProps={{
        videoSrc: 'captures/spot-07-agents.mp4',
        tailImageSrc: 'captures/spot-07-agents-last.png',
        chapterLabel: '06 · AGENTS HUB & CAMPAIGNS',
        accentColor: EDITORIAL_STAGE.accents.cobalt,
        pushStartSec,
        liveSec: resolvedManifest.liveSec,
        startFromSec: LEAD_IN_TRIM_SEC,
        captureWidth: spot07Manifest.clip.width,
        captureHeight: spot07Manifest.clip.height,
        disableTailFade,
      }}
    >
      {shouldPlayAudio ? (
        <Spot07AudioTrack
          cues={{
            bridgeSnapSec: 96 / VIDEO_FPS,
            bridgeDissolveSec: BRIDGE_OFFSET_SEC,
            guardianOpenedSec: Number((BRIDGE_OFFSET_SEC + resolvedManifest.guardianOpenedSec).toFixed(3)),
            typingStart: Number((BRIDGE_OFFSET_SEC + resolvedManifest.typingStart).toFixed(3)),
            typingEnd: Number((BRIDGE_OFFSET_SEC + resolvedManifest.typingEnd).toFixed(3)),
            enterSec: Number((BRIDGE_OFFSET_SEC + resolvedManifest.enterSec).toFixed(3)),
            clicks: extraClicks,
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </BridgeToDesktopSpot>
  );
};
