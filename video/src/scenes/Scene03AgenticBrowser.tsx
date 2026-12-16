import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const BROWSER_QA_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 280, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 376, zoom: 1.22, focusX: 1.0, focusY: 0.04, rotX: 0.9, rotY: -2.0 },
  { frame: 560, zoom: 1.22, focusX: 1.0, focusY: 0.04, rotX: 0.6, rotY: -1.4 },
  { frame: 632, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: SCENE_DURATIONS.agenticBrowser, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
];

/**
 * Scene 03 — Act I · Agentic Embedded Browser QA (`16.80s - 31.80s`, 900f; 828f / 13.80s live)
 *
 * Thread Mode agent testing a real local web app inside Kite's RightDock Browser (`localhost`,
 * live animated cursor, `Agent controlling` indicator, delivery log & `200 OK` verification,
 * plus `BrowserCostStrip`). Edge-pinned HiDPI camera waits until after typing, pushes `1.00 -> 1.12x`
 * onto the live RightDock Browser + Thread, and settles back to `1.00` before `outBridgeFrames` (`864..900`).
 */
export const Scene03AgenticBrowser: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="06-agentic-browser.mp4"
        sceneFrames={SCENE_DURATIONS.agenticBrowser}
        chapterTag="02 · BROWSER QA"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={BROWSER_QA_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
