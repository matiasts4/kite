import React from 'react';
import { CinemaStage, type CameraKeyframe } from '../components/CinemaStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { BRIDGE_FRAMES, SCENE_DURATIONS } from '../config';

const KITESWARM_CAMERA_TRACK: readonly CameraKeyframe[] = [
  { frame: 0, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotX: 0, rotY: 0 },
  { frame: 110, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotX: 0, rotY: 0 },
  { frame: 176, zoom: 1.21, focusX: 1.0, focusY: 0.02, rotX: 1.1, rotY: -2.6 },
  { frame: 248, zoom: 1.22, focusX: 1.0, focusY: 0.02, rotX: 0.7, rotY: -1.4 },
  { frame: 564, zoom: 1.22, focusX: 1.0, focusY: 0.02, rotX: 0.5, rotY: -1.0 },
  { frame: 632, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotX: 0, rotY: 0 },
  { frame: SCENE_DURATIONS.kiteSwarmPack, zoom: 1.0, focusX: 1.0, focusY: 0.02, rotX: 0, rotY: 0 },
];

/**
 * Scene 06 — Act I · KiteSwarm · La Manada via `/kite-swarm` (`45.60s - 60.60s`, 900f; 828f / 13.80s live)
 *
 * Opens cleanly on the visible `/kite-swarm` card (`zoom 1.0`), then pushes smoothly (`1.14x`)
 * into RightDock La Manada (`Overview` -> `Pack Field Open/Hex` -> `Constellation`) before
 * settling back to `1.00` prior to `outBridgeFrames` (`864..900`).
 */
export const Scene06KiteSwarmPack: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <CinemaStage
        clipKey="04-kiteswarm-manada.mp4"
        sceneFrames={SCENE_DURATIONS.kiteSwarmPack}
        chapterTag="04 · KITESWARM"
        inBridgeFrames={BRIDGE_FRAMES}
        outBridgeFrames={BRIDGE_FRAMES}
        startSec={0}
        minRate={1.0}
        maxRate={1.0}
        cameraTrack={KITESWARM_CAMERA_TRACK}
      />
    </ObsidianCanvas>
  );
};
