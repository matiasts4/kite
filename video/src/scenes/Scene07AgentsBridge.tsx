import React from 'react';
import { AbsoluteFill } from 'remotion';
import { AgentsBridgeHero } from '../components/AgentsBridgeHero';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS, TIMELINE_CUES } from '../config';

/**
 * Scene 07 — Act I · Bespoke Tactile Autonomous Specialists Bridge (`60.00s - 63.00s`, 180f)
 *
 * Pure `#090a0c` studio stage with cool steel key light showcasing Kite's machined
 * specialist agents chassis (`AgentsBridgeHero`). Beat 1 enters with the compact
 * `AGENTS · AUTONOMOUS SPECIALISTS` bar; Beat 2 (`f=72`, global `f=3672` = `61.20s`, Bar 25 Beat 3)
 * springs open into `Agents`, `Specialists · Work Items · Live Runs`, and the 3 specialist
 * role cards (`Project Guardian`, `PR Diff Reviewer`, `Release Auditor`).
 */
export const Scene07AgentsBridge: React.FC = () => {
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
