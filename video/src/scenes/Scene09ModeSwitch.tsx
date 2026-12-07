import React from 'react';
import { AbsoluteFill } from 'remotion';
import { ModePillHero } from '../components/ModePillHero';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';

/**
 * Scene 09 — Act II · Protected `Code | Thread` Stadium Pill Hardware Macro (`74.40s - 77.40s`, 180f)
 *
 * Pure `#090a0c` studio stage showcasing Kite's signature protected dual stadium pill at
 * 4.5x optical scale. Snaps crisply Thread -> Code after `1.20s` at local frame `72`
 * (global `f=4536`, `75.60s` exact, Bar 31 Beat 3) synchronized with `pill-detent.wav`,
 * entering Act II Code Mode without ever reverting back.
 *
 * Permitted text: native pill labels `Code` and `Thread` only.
 */
export const Scene09ModeSwitch: React.FC = () => {
  return (
    <ObsidianCanvas mood="steel">
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ModePillHero
          snapFrame={TIMELINE_CUES.modePillSnapLocal}
          sceneFrames={SCENE_DURATIONS.modeSwitch}
        />
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
