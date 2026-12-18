import React from 'react';
import { useVideoConfig } from 'remotion';
import spot02Manifest from '../../public/captures/spot-02-manifest.json';
import { DesktopSpotFrame } from '../components/DesktopSpotFrame';
import { Spot02AudioTrack } from '../spotAudio';
import { SPOT_02_THREAD_SHOW } from '../spotsConfig';
import { KITE_THEME } from '../theme';

export interface Spot02ThreadShowManifest {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  showOpenedSec?: number;
  showChoiceClickSec?: number;
  liveSec?: number;
}

export interface Spot02ThreadShowProps {
  manifest?: Spot02ThreadShowManifest;
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const CAPTURED_CUES = spot02Manifest.clip.cueEvents as {
  clicks?: number[];
  enters?: number[];
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  showOpenedSec?: number;
  showChoiceClickSec?: number;
};

const LEAD_IN_TRIM_SEC = 0.2;
const shiftSec = (sec: number) => Math.max(0, Number((sec - LEAD_IN_TRIM_SEC).toFixed(3)));

const DEFAULT_MANIFEST: Required<Spot02ThreadShowManifest> = {
  typingStart: shiftSec(CAPTURED_CUES.typingStart ?? 0.61),
  typingEnd: shiftSec(CAPTURED_CUES.typingEnd ?? 3.32),
  enterSec: shiftSec(CAPTURED_CUES.enterSec ?? 3.75),
  showOpenedSec: shiftSec(
    CAPTURED_CUES.showOpenedSec ?? Number(((CAPTURED_CUES.enterSec ?? 3.75) + 6.4).toFixed(3)),
  ),
  showChoiceClickSec: shiftSec(CAPTURED_CUES.showChoiceClickSec ?? 14.54),
  liveSec: shiftSec(spot02Manifest.clip.bridges?.liveSec ?? spot02Manifest.clip.durationSec ?? 21.5),
};

/**
 * Spot 02 — Thread + Real Interactive Show (`22.00s`, `1320f` @ 60fps)
 *
 * Causal pre-Show code audit -> `kite_show` -> live interactive Choice click -> `Edit` -> Blueprint `60%` advance
 * inside the shared uncropped `16:10` warm-obsidian hardware bezel (`DesktopSpotFrame`).
 */
export const Spot02ThreadShow: React.FC<Spot02ThreadShowProps> = ({
  manifest,
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_02_THREAD_SHOW.durationInFrames,
  disableTailFade = false,
}) => {
  const { fps } = useVideoConfig();
  const shouldPlayAudio = enableSpotAudio && enableAudio;
  const resolvedManifest = { ...DEFAULT_MANIFEST, ...manifest };

  const extraClicks = (CAPTURED_CUES.clicks ?? [])
    .map(shiftSec)
    .filter(
      (c) =>
        c > 0.1 &&
        Math.abs(c - resolvedManifest.enterSec) > 0.25 &&
        Math.abs(c - resolvedManifest.showChoiceClickSec) > 0.25,
    );

  return (
    <DesktopSpotFrame
      videoSrc="captures/spot-02-thread-show.mp4"
      firstFrameSrc="captures/spot-02-thread-show-first.png"
      tailImageSrc="captures/spot-02-thread-show-last.png"
      chapterLabel="01 · THREAD & INTERACTIVE SHOW"
      accentColor={KITE_THEME.champagneGold}
      pushStartSec={resolvedManifest.showOpenedSec - 0.5}
      liveSec={resolvedManifest.liveSec}
      startFromSec={LEAD_IN_TRIM_SEC}
      captureWidth={spot02Manifest.clip.width}
      captureHeight={spot02Manifest.clip.height}
      sceneFrames={sceneFrames}
      disableTailFade={disableTailFade}
    >
      {shouldPlayAudio ? (
        <Spot02AudioTrack
          cues={{
            typingStart: resolvedManifest.typingStart,
            typingEnd: resolvedManifest.typingEnd,
            enterSec: resolvedManifest.enterSec,
            showOpenedSec: resolvedManifest.showOpenedSec,
            showChoiceClickSec: resolvedManifest.showChoiceClickSec,
            clicks: extraClicks,
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </DesktopSpotFrame>
  );
};
