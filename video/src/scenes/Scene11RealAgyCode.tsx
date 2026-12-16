import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const CODE_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 0.0, focusY: 0.02, rotY: 0 },
  { frame: 220, zoom: 1.0, focusX: 0.0, focusY: 0.02, rotY: 0 },
  { frame: 296, zoom: 1.18, focusX: 0.0, focusY: 0.02, rotY: 1.4 },
  { frame: 380, zoom: 1.18, focusX: 0.0, focusY: 0.02, rotY: 1.0 },
  { frame: 460, zoom: 1.21, focusX: 1.0, focusY: 0.02, rotY: -1.8 },
  { frame: 528, zoom: 1.21, focusX: 1.0, focusY: 0.02, rotY: -1.2 },
  { frame: 616, zoom: 1.0, focusX: 0.5, focusY: 0.02, rotY: 0 },
  { frame: SCENE_DURATIONS.realAgyCode, zoom: 1.0, focusX: 0.5, focusY: 0.02, rotY: 0 },
];

/**
 * Scene 11 — Act II · Real `agy.exe` Engineering Task & Code Mode `Diffs` (`66.13s - 77.33s`, 672f; 608f / 10.13s live)
 *
 * Opens cleanly on `agy.exe` at `1.00` through real CLI typing + Enter (`0..220`), glides
 * onto terminal output (`1.22x`), pans smoothly across to Code Mode `Diffs` (`1.30x`),
 * then opens wide (`1.00`) for the final split prior to `outBridgeFrames` (`640..672`).
 */
export const Scene11RealAgyCode: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="02-real-agy-code.mp4"
        sceneFrames={SCENE_DURATIONS.realAgyCode}
        chapterTag="06 · CODE"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={CODE_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
