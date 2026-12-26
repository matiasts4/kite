import React from 'react';
import { useVideoConfig } from 'remotion';
import manifestJson from '../../public/captures/manifest.json';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import type { CameraKeyframe } from '../components/DesktopSpotFrame';
import { WorkbenchBridgeHero } from '../components/WorkbenchBridgeHero';
import { BRIDGE_FRAMES as OUT_BRIDGE_FRAMES, TIMELINE_CUES, VIDEO_FPS } from '../config';
import { Spot09AudioTrack } from '../spotAudio';
import { SPOT_09_CODE_MODE_DIFFS } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot09CodeModeDiffsProps {
  enableSpotAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const HERO_BRIDGE_FRAMES = 150;
const OVERLAP_FRAMES = 24;
const BRIDGE_OFFSET_SEC = (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const CODE_CLIP_META = manifestJson.clips['02-real-agy-code.mp4'];

/**
 * Spot 09 — Unified Workbench, Splits & Diffs (`10.50s`, `630f` @ 60fps)
 *
 * Replaces retired ModePillHero with `WorkbenchBridgeHero` (`150f`, `snapFrame={54}`),
 * dissolving cleanly (`24f`) into the fresh `v0.1.157` native IDE split (`02-real-agy-code.mp4`)
 * with terminal-to-diffs camera choreography.
 */
export const Spot09CodeModeDiffs: React.FC<Spot09CodeModeDiffsProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_09_CODE_MODE_DIFFS.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();
  const desktopFrames = Math.max(1, sceneFrames - (HERO_BRIDGE_FRAMES - OVERLAP_FRAMES));

  // Hold wide 1.0x past real agy.exe prompt typing & Enter, glide left onto CLI review, pan right to Diffs
  const cameraTrack: readonly CameraKeyframe[] = [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: 132, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: 196, zoom: 1.18, focusX: 0.16, focusY: 0.10, rotY: 1.2, rotX: 0.4 },
    { frame: 266, zoom: 1.18, focusX: 0.16, focusY: 0.10, rotY: 0.8, rotX: 0.3 },
    { frame: 336, zoom: 1.22, focusX: 1.0, focusY: 0.08, rotY: -1.4, rotX: 0.5 },
    { frame: desktopFrames - OUT_BRIDGE_FRAMES - 44, zoom: 1.22, focusX: 1.0, focusY: 0.08, rotY: -1.0, rotX: 0.3 },
    { frame: desktopFrames - OUT_BRIDGE_FRAMES - 6, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
    { frame: desktopFrames, zoom: 1.0, focusX: 0.5, focusY: 0.5, rotY: 0, rotX: 0 },
  ];

  return (
    <BridgeToDesktopSpot
      bridgeFrames={HERO_BRIDGE_FRAMES}
      overlapFrames={OVERLAP_FRAMES}
      sceneFrames={sceneFrames}
      bridgeNode={
        <WorkbenchBridgeHero
          snapFrame={TIMELINE_CUES.workbenchBridgeSnapLocal}
          sceneFrames={HERO_BRIDGE_FRAMES}
        />
      }
      desktopProps={{
        videoSrc: 'captures/02-real-agy-code.mp4',
        tailImageSrc: 'captures/02-real-agy-code-last.png',
        bridgeFrames: OUT_BRIDGE_FRAMES,
        chapterLabel: '06 · WORKBENCH & DIFFS',
        chapterSubtitle: 'Unified splits, live agy CLI & focused diffs',
        accentColor: EDITORIAL_STAGE.accents.cobalt,
        pushStartSec: 2.0,
        liveSec: CODE_CLIP_META.bridges.liveSec,
        startFromSec: 0,
        captureWidth: CODE_CLIP_META.width,
        captureHeight: CODE_CLIP_META.height,
        fadeInFrames: OVERLAP_FRAMES,
        disableTailFade,
        cameraTrack,
      }}
    >
      {enableSpotAudio ? (
        <Spot09AudioTrack
          cues={{
            modePillSnapSec: TIMELINE_CUES.workbenchBridgeSnapLocal / VIDEO_FPS,
            dissolveToCodeSec: BRIDGE_OFFSET_SEC,
            typingStart: Number((BRIDGE_OFFSET_SEC + 0.086).toFixed(3)),
            typingEnd: Number((BRIDGE_OFFSET_SEC + 1.342).toFixed(3)),
            clicks: [Number((BRIDGE_OFFSET_SEC + 1.893).toFixed(3))],
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </BridgeToDesktopSpot>
  );
};
