import React from 'react';
import { AbsoluteFill } from 'remotion';
import { AgentsBridgeHero } from '../components/AgentsBridgeHero';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';

/**
 * Scene 08 — Act I · Bespoke Tactile Autonomous Specialists Depth-Rail Bridge (`51.20s - 53.87s`, 160f)
 *
 * Distinct `layered-depth-deck-lock` horizontal parallax rail where 3 tall machined specialist
 * pillars (`Project Guardian`, `Evolution Architect`, `Release Auditor`) glide along staggered
 * tracks (`0.7x / 1.0x / 1.3x`) and snap into aligned concentric slots on `f=64` (Bar 24 Beat 3).
 */
export const Scene08AgentsBridge: React.FC = () => {
  return (
    <ObsidianCanvas mood="steel">
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <AgentsBridgeHero
          snapFrame={TIMELINE_CUES.agentsBridgeSnapLocal}
          sceneFrames={SCENE_DURATIONS.agentsBridge}
        />
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
