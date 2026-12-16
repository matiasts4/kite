import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const AGENTS_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 500, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: 556, zoom: 1.21, focusX: 1.0, focusY: 0.04, rotX: 0.8, rotY: -1.8 },
  { frame: 598, zoom: 1.21, focusX: 1.0, focusY: 0.04, rotX: 0.6, rotY: -1.4 },
  { frame: 634, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
  { frame: SCENE_DURATIONS.agentsExecute, zoom: 1.0, focusX: 1.0, focusY: 0.04, rotX: 0, rotY: 0 },
];

/**
 * Scene 09 — Act I · Agents Templates -> Project Guardian & Needs You Approval (`53.33s - 64.53s`, 672f; 608f / 10.13s live)
 *
 * Smooth browse of `Agents Workspace -> Templates` + organic typing at `1.00`, then pushes
 * (`1.38x`) onto live `Project Guardian` execution + `Needs You` Control Panel approval card,
 * settling back to `1.00` before `outBridgeFrames` (`640..672`).
 */
export const Scene09AgentsExecute: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="05-agents-execute.mp4"
        sceneFrames={SCENE_DURATIONS.agentsExecute}
        chapterTag="05 · AGENTS"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={AGENTS_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
