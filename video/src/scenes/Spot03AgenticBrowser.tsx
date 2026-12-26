import React from 'react';
import { useVideoConfig } from 'remotion';
import spot03Manifest from '../../public/captures/spot-03-manifest.json';
import { type CameraKeyframe, DesktopSpotFrame } from '../components/DesktopSpotFrame';
import { BRIDGE_FRAMES } from '../config';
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

const LEAD_IN_TRIM_SEC = 0.12;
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
  typingStart: shiftSec(CAPTURED_CUES.typingStart ?? 0.5),
  typingEnd: shiftSec(CAPTURED_CUES.typingEnd ?? 1.8),
  enterSec: shiftSec(CAPTURED_CUES.enterSec ?? 2.2),
  browserOpenedSec: shiftSec(CAPTURED_CUES.browserOpenedSec ?? 3.6),
  browserActionSec: shiftSec(CAPTURED_CUES.browserActionSec ?? 4.4),
  liveSec: shiftSec(spot03Manifest.clip.bridges?.liveSec ?? spot03Manifest.clip.durationSec ?? 9.5),
};

/**
 * Spot 03 — Agentic Browser QA (`10.50s`, `630f` @ 60fps)
 *
 * Directed Linear RightDock push-in framing live DOM checkout & duplicate webhook replay
 * verification inside the outer-margin Linear bezel (`DesktopSpotFrame`).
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

  // Hold wide 1.0x strictly past prompt typing + send, then execute directed RightDock push-in
  const pushStartF = Math.min(
    Math.round(sceneFrames * 0.45),
    Math.max(BRIDGE_FRAMES + 90, BRIDGE_FRAMES + Math.round((resolvedManifest.enterSec + 0.5) * fps)),
  );
  const cameraTrack: readonly CameraKeyframe[] = [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: pushStartF, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: pushStartF + 72, zoom: 1.195, focusX: 1.0, focusY: 0.0, rotY: -1.4, rotX: 0.5 },
    { frame: Math.max(pushStartF + 120, sceneFrames - BRIDGE_FRAMES - 66), zoom: 1.195, focusX: 1.0, focusY: 0.0, rotY: -1.0, rotX: 0.4 },
    { frame: sceneFrames - BRIDGE_FRAMES - 10, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
    { frame: sceneFrames, zoom: 1.0, focusX: 0.5, focusY: 0.0, rotY: 0, rotX: 0 },
  ];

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
      bridgeFrames={BRIDGE_FRAMES}
      chapterLabel="03 · AGENTIC BROWSER"
      chapterSubtitle="Live DOM control & replay verification"
      accentColor={EDITORIAL_STAGE.accents.cyan}
      pushStartSec={resolvedManifest.browserOpenedSec}
      liveSec={resolvedManifest.liveSec}
      startFromSec={LEAD_IN_TRIM_SEC}
      captureWidth={spot03Manifest.clip.width}
      captureHeight={spot03Manifest.clip.height}
      sceneFrames={sceneFrames}
      disableTailFade={disableTailFade}
      cameraTrack={cameraTrack}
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
