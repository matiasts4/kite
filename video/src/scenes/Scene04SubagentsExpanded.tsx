import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const SUBAGENTS_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 0.0, focusY: 0.02, rotY: 0 },
  { frame: 112, zoom: 1.0, focusX: 0.0, focusY: 0.02, rotY: 0 },
  { frame: 184, zoom: 1.21, focusX: 0.0, focusY: 0.02, rotY: 1.6 },
  { frame: 280, zoom: 1.21, focusX: 0.0, focusY: 0.02, rotY: 1.2 },
  { frame: 368, zoom: 1.22, focusX: 1.0, focusY: 0.02, rotY: -1.8 },
  { frame: 448, zoom: 1.22, focusX: 1.0, focusY: 0.02, rotY: -1.2 },
  { frame: 506, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotY: 0 },
  { frame: SCENE_DURATIONS.subagentsExpanded, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotY: 0 },
];

/**
 * Scene 04 — Act I · Subagents Expanded in Left Sidebar + RightDock Inspector (`31.20s - 43.80s`, 756f; 684f / 11.40s live)
 *
 * Active Thread delegating to parallel subagents with left-sidebar subagent rows expanded live
 * alongside the RightDock Subagent Inspector through full completion. Native HiDPI camera pushes
 * left onto sidebar expansion (`1.12x`) then glides right onto the RightDock inspector (`1.10x`),
 * returning cleanly to `1.00` before `outBridgeFrames` (`720..756`).
 */
export const Scene04SubagentsExpanded: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="03-subagents-expanded.mp4"
        sceneFrames={SCENE_DURATIONS.subagentsExpanded}
        chapterTag="03 · SUBAGENTS"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={SUBAGENTS_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
