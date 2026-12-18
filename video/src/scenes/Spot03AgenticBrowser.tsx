import React from 'react';
import { useVideoConfig } from 'remotion';
import spot03Manifest from '../../public/captures/spot-03-manifest.json';
import { DesktopSpotFrame } from '../components/DesktopSpotFrame';
import { Spot03AudioTrack } from '../spotAudio';
import { SPOT_03_AGENTIC_BROWSER } from '../spotsConfig';
import { EDITORIAL_STAGE } from '../theme';

export interface Spot03AgenticBrowserManifest {
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  browserOpenedSec?: number;
  browserActionSec?: number;
  liveSec?: number;
}

export interface Spot03AgenticBrowserProps {
  manifest?: Spot03AgenticBrowserManifest;
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const LEAD_IN_TRIM_SEC = 0.25;
const shiftSec = (sec: number) => Math.max(0, Number((sec - LEAD_IN_TRIM_SEC).toFixed(3)));

const CAPTURED_CUES = spot03Manifest.clip.cueEvents as {
  clicks?: number[];
  enters?: number[];
  typingStart?: number;
  typingEnd?: number;
  enterSec?: number;
  browserOpenedSec?: number;
  browserActionSec?: number;
};

const DEFAULT_MANIFEST: Required<Spot03AgenticBrowserManifest> = {
  typingStart: shiftSec(CAPTURED_CUES.typingStart ?? 0.77),
  typingEnd: shiftSec(CAPTURED_CUES.typingEnd ?? 3.21),
  enterSec: shiftSec(CAPTURED_CUES.enterSec ?? 3.63),
  browserOpenedSec: shiftSec(CAPTURED_CUES.browserOpenedSec ?? 6.41),
  browserActionSec: shiftSec(CAPTURED_CUES.browserActionSec ?? 8.42),
  liveSec: shiftSec(spot03Manifest.clip.bridges?.liveSec ?? spot03Manifest.clip.durationSec ?? 19.0),
};

/**
 * Spot 03 — Agentic Browser QA (`19.50s`, `1170f` @ 60fps)
 *
 * Wide RightDock embedded browser (`700x760`, collapsed `$` cost strip) manipulating
 * Meridian Pay Checkout Studio with live cursor and zero DirectComposition tiling
 * inside the shared uncropped `16:10` warm-obsidian hardware bezel (`DesktopSpotFrame`).
 */
export const Spot03AgenticBrowser: React.FC<Spot03AgenticBrowserProps> = ({
  manifest,
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_03_AGENTIC_BROWSER.durationInFrames,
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
        Math.abs(c - resolvedManifest.browserActionSec) > 0.25,
    );

  return (
    <DesktopSpotFrame
      videoSrc="captures/spot-03-browser-qa.mp4"
      firstFrameSrc="captures/spot-03-browser-qa-first.png"
      tailImageSrc="captures/spot-03-browser-qa-last.png"
      chapterLabel="02 · AGENTIC BROWSER QA"
      accentColor={EDITORIAL_STAGE.accents.cyan}
      pushStartSec={resolvedManifest.browserOpenedSec - 0.6}
      liveSec={resolvedManifest.liveSec}
      startFromSec={LEAD_IN_TRIM_SEC}
      captureWidth={spot03Manifest.clip.width}
      captureHeight={spot03Manifest.clip.height}
      sceneFrames={sceneFrames}
      disableTailFade={disableTailFade}
    >
      {shouldPlayAudio ? (
        <Spot03AudioTrack
          cues={{
            typingStart: resolvedManifest.typingStart,
            typingEnd: resolvedManifest.typingEnd,
            enterSec: resolvedManifest.enterSec,
            browserOpenedSec: resolvedManifest.browserOpenedSec,
            browserActionSec: resolvedManifest.browserActionSec,
            clicks: extraClicks,
            durationSec: sceneFrames / fps,
          }}
        />
      ) : null}
    </DesktopSpotFrame>
  );
};
