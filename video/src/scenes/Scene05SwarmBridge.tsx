import React from 'react';
import { AbsoluteFill } from 'remotion';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SwarmBridgeHero } from '../components/SwarmBridgeHero';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';

/**
 * Scene 05 — Act I · Bespoke Tactile `/kite-swarm` Ignition Bridge (`43.20s - 46.20s`, 180f)
 *
 * Pure `#090a0c` studio stage with restrained champagne-gold key light showcasing Kite's
 * machined `/kite-swarm` command housing. Beat 1 enters with `/kite-swarm` standby pill;
 * Beat 2 (`f=72`, global `f=2664` = `44.40s`, Bar 18 Beat 3) springs open into `Swarm`,
 * `/kite-swarm · La Manada`, emerald live dot, and the 4 official Matte Editorial Pack
 * medallions (`Alpha`, `Tracker`, `Hunter`, `Sentinel`).
 */
export const Scene05SwarmBridge: React.FC = () => {
  return (
    <ObsidianCanvas mood="gold">
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <SwarmBridgeHero
          snapFrame={TIMELINE_CUES.swarmBridgeSnapLocal}
          sceneFrames={SCENE_DURATIONS.swarmBridge}
        />
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
