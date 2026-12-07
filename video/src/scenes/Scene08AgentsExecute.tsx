import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const AGENTS_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 1.0, focusY: 0.0 },
  { frame: 432, zoom: 1.0, focusX: 1.0, focusY: 0.0 },
  { frame: 525, zoom: 1.1, focusX: 1.0, focusY: 0.0 },
  { frame: 645, zoom: 1.1, focusX: 1.0, focusY: 0.0 },
  { frame: 710, zoom: 1.0, focusX: 1.0, focusY: 0.0 },
  { frame: SCENE_DURATIONS.agentsExecute, zoom: 1.0, focusX: 1.0, focusY: 0.0 },
];

/**
 * Scene 08 — Act I · Agents Templates -> Project Guardian & Populated Work Items (`62.40s - 75.00s`, 756f; 684f / 11.40s live)
 *
 * Smooth browse of `Agents Workspace -> Templates` at `1.00`, then pushes (`1.10x`) onto
 * `Project Guardian` executing live alongside populated Control Panel Work Items, settling
 * back to `1.00` before `outBridgeFrames` (`720..756`).
 */
export const Scene08AgentsExecute: React.FC = () => {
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
