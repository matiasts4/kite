import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame } from 'remotion';
import { ModePillHero } from '../components/ModePillHero';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';
import { KITE_MOTION } from '../theme';

/**
 * Scene 10 — Act II · Protected `Code | Thread` Stadium Pill Hardware Macro (`64.00s - 66.67s`, 160f)
 *
 * Pure `#090a0c` studio stage showcasing Kite's signature protected dual stadium pill at
 * 4.5x optical scale. Snaps crisply Thread -> Code at local frame `64` (global `f=3904`,
 * Bar 30 Beat 3) synchronized with `pill-detent.wav`, shifting stage ambient key light from
 * warm-Thread to crisp-Code without ever reverting back.
 *
 * Permitted text: native pill labels `Code` and `Thread` only.
 */
export const Scene10ModeSwitch: React.FC = () => {
  const frame = useCurrentFrame();
  const snapFrame = TIMELINE_CUES.modePillSnapLocal;
  const accentShift = interpolate(frame, [snapFrame - 2, snapFrame + 22], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <ObsidianCanvas mood="gold" accentShift={accentShift}>
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ModePillHero
          snapFrame={snapFrame}
          sceneFrames={SCENE_DURATIONS.modeSwitch}
        />
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
