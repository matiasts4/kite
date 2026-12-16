import React from 'react';
import { AbsoluteFill } from 'remotion';
import { ArgosVoiceStage } from '../components/ArgosVoiceStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';

/**
 * Scene 07 — Act I · Argos Voice Orb & Character Packs v1.2.0 (`46.93s - 51.73s`, 288f)
 *
 * Authentic `v0.1.136` showcase featuring Kite Studio's real synced PixelFX v1.2.0
 * sprite sheets & depth-layered `back`/`front` Phase Auras across Listening (`f=0..63`),
 * Surge · Cast (`f=64..191`), and Character Packs v1.2 (`f=192..287`).
 */
export const Scene07ArgosVoiceAndPacks: React.FC = () => {
  return (
    <ObsidianCanvas mood="cyan">
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ArgosVoiceStage
          phase2Frame={TIMELINE_CUES.argosVoicePhase2Local}
          phase3Frame={TIMELINE_CUES.argosVoicePhase3Local}
          sceneFrames={SCENE_DURATIONS.argosVoicePacks}
        />
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
