import React from 'react';
import { useVideoConfig } from 'remotion';
import manifestJson from '../../public/captures/manifest.json';
import { BridgeToDesktopSpot } from '../components/BridgeToDesktopSpot';
import { ModePillHero } from '../components/ModePillHero';
import { VIDEO_FPS } from '../config';
import { Spot09AudioTrack } from '../spotAudio';
import { SPOT_09_CODE_MODE_DIFFS } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot09CodeModeDiffsProps {
  enableSpotAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const BRIDGE_FRAMES = 240;
const OVERLAP_FRAMES = 48;
const BRIDGE_OFFSET_SEC = (BRIDGE_FRAMES - OVERLAP_FRAMES) / VIDEO_FPS;
const CODE_CLIP_META = manifestJson.clips['02-real-agy-code.mp4'];

/**
 * Spot 09 — Code Mode & Live Diffs (`840f` / `14.00s` @ 60fps)
 *
 * Opens with the protected 4.5x TitleBar `Code | Thread` stadium pill macro
 * (`ModePillHero`, `snapFrame={90}`) and executes a silky `48f` cross-dissolve
 * into the uncropped `16:10` native IDE capture (`02-real-agy-code.mp4`) with
 * `liveSec: 10.133` and lossless `02-real-agy-code-last.png` tail hold.
 */
export const Spot09CodeModeDiffs: React.FC<Spot09CodeModeDiffsProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_09_CODE_MODE_DIFFS.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();

  return (
    <BridgeToDesktopSpot
      bridgeFrames={BRIDGE_FRAMES}
      overlapFrames={OVERLAP_FRAMES}
      sceneFrames={sceneFrames}
      bridgeNode={<ModePillHero snapFrame={90} sceneFrames={BRIDGE_FRAMES} />}
      desktopProps={{
        videoSrc: 'captures/02-real-agy-code.mp4',
        tailImageSrc: 'captures/02-real-agy-code-last.png',
        chapterLabel: '07 · CODE MODE & LIVE DIFFS',
        accentColor: EDITORIAL_STAGE.accents.cobalt,
        pushStartSec: 2.2,
        liveSec: CODE_CLIP_META.bridges.liveSec,
        startFromSec: 0,
        captureWidth: CODE_CLIP_META.width,
        captureHeight: CODE_CLIP_META.height,
        fadeInFrames: OVERLAP_FRAMES,
        disableTailFade,
      }}
    >
      {enableSpotAudio ? (
        <Spot09AudioTrack
          cues={{
            modePillSnapSec: 90 / VIDEO_FPS,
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
