import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const CODE_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 0.0, focusY: 0.0 },
  { frame: 235, zoom: 1.0, focusX: 0.0, focusY: 0.0 },
  { frame: 335, zoom: 1.08, focusX: 0.0, focusY: 0.0 },
  { frame: 495, zoom: 1.08, focusX: 0.0, focusY: 0.0 },
  { frame: 590, zoom: 1.0, focusX: 0.0, focusY: 0.0 },
  { frame: SCENE_DURATIONS.realAgyCode, zoom: 1.0, focusX: 0.0, focusY: 0.0 },
];

/**
 * Scene 10 — Act II · Real `agy.exe` Engineering Task & Code Mode `Diffs` (`76.80s - 91.80s`, 900f; 828f / 13.80s live)
 *
 * Opens cleanly on `agy.exe` boot at `1.00`, pushes (`1.08x`) onto real `agy.exe` execution
 * with clean header chrome, then returns cleanly to `1.00` once Code Mode `Diffs` opens
 * side-by-side (`f=590..900`), preserving full framing through `outBridgeFrames` (`864..900`).
 */
export const Scene10RealAgyCode: React.FC = () => {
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
