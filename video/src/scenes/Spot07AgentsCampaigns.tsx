import React from 'react';
import { useVideoConfig } from 'remotion';
import spot07Manifest from '../../public/captures/spot-07-manifest.json';
import { AgentsBridgeHero } from '../components/AgentsBridgeHero';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import type { CameraKeyframe } from '../components/DesktopSpotFrame';
import { BRIDGE_FRAMES as OUT_BRIDGE_FRAMES, TIMELINE_CUES, VIDEO_FPS } from '../config';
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

const HERO_BRIDGE_FRAMES = 150;
const OVERLAP_FRAMES = 24;
const BRIDGE_OFFSET_SEC = (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const LEAD_IN_TRIM_SEC = 0.12;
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
  guardianOpenedSec: shiftDesktopSec(CAPTURED_CUES.guardianOpenedSec ?? 1.2),
  typingStart: shiftDesktopSec(CAPTURED_CUES.typingStart ?? 2.2),
  typingEnd: shiftDesktopSec(CAPTURED_CUES.typingEnd ?? 3.6),
  enterSec: shiftDesktopSec(CAPTURED_CUES.enterSec ?? 3.9),
  liveSec: shiftDesktopSec(spot07Manifest.clip.bridges?.liveSec ?? spot07Manifest.clip.durationSec ?? 7.9),
};

/**
 * Spot 07 — Autonomous Agents & Campaigns (`10.50s`, `630f` @ 60fps)
 *
 * Pairs the Linear depth-autonomy + `kite-ctx` `AgentsBridgeHero` (`150f`, `snapFrame={54}`)
 * with a `24f` S-curve dissolve into the fresh `v0.1.157` Project Guardian release gate capture.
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
  const desktopFrames = Math.max(1, sceneFrames - (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES));

  const pushStartF = Math.min(
    Math.round(desktopFrames * 0.56),
    Math.max(130, Math.round((resolvedManifest.enterSec + 0.45) * fps)),
  );
  const cameraTrack: readonly CameraKeyframe[] = [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: pushStartF, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: pushStartF + 58, zoom: 1.24, focusX: 1.0, focusY: 0.10, rotY: -1.4, rotX: 0.5 },
    { frame: Math.max(pushStartF + 96, desktopFrames - OUT_BRIDGE_FRAMES - 52), zoom: 1.25, focusX: 1.0, focusY: 0.12, rotY: -1.0, rotX: 0.4 },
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
        <AgentsBridgeHero
          snapFrame={TIMELINE_CUES.agentsBridgeSnapLocal}
          sceneFrames={HERO_BRIDGE_FRAMES}
        />
      }
      desktopProps={{
        videoSrc: 'captures/spot-07-agents.mp4',
        tailImageSrc: 'captures/spot-07-agents-last.png',
        bridgeFrames: OUT_BRIDGE_FRAMES,
        chapterLabel: '05 · AUTONOMOUS AGENTS',
        chapterSubtitle: 'Specialists, campaigns & release gates',
        accentColor: EDITORIAL_STAGE.accents.cobalt,
        pushStartSec: resolvedManifest.enterSec + 0.45,
        liveSec: resolvedManifest.liveSec,
        startFromSec: LEAD_IN_TRIM_SEC,
        captureWidth: spot07Manifest.clip.width,
        captureHeight: spot07Manifest.clip.height,
        disableTailFade,
        cameraTrack,
      }}
    >
      {shouldPlayAudio ? (
        <Spot07AudioTrack
          cues={{
            bridgeSnapSec: TIMELINE_CUES.agentsBridgeSnapLocal / VIDEO_FPS,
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
