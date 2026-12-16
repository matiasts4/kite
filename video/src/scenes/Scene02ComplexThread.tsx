import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const THREAD_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 320, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 416, zoom: 1.22, focusX: 1.0, focusY: 0.04, rotX: 1.2, rotY: -2.2 },
  { frame: 560, zoom: 1.22, focusX: 1.0, focusY: 0.04, rotX: 0.8, rotY: -1.6 },
  { frame: 632, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: SCENE_DURATIONS.complexThread, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
];

/**
 * Scene 02 — Act I · Extended Engineering Thread & Interactive Show Canvas (`2.40s - 17.40s`, 900f; 828f / 13.80s live)
 *
 * Full unclipped Claro de Luna Kite desktop showcasing an extended multi-turn ACP engineering
 * workflow with Interactive Show Canvas in RightDock and real live quotas in TitleBar.
 * Native HiDPI camera waits through organic typing, pushes `1.00 -> 1.12x` onto Show Canvas
 * + thread response, and settles back to `1.00` before `outBridgeFrames` (`864..900`).
 */
export const Scene02ComplexThread: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="01-complex-thread.mp4"
        sceneFrames={SCENE_DURATIONS.complexThread}
        chapterTag="01 · THREAD"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={THREAD_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
