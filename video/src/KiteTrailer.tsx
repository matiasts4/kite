import React from 'react';
import { AbsoluteFill, Audio, staticFile } from 'remotion';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';

import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import '@fontsource/jetbrains-mono/700.css';

import { SCENE_DURATIONS, TRANSITION_FRAMES } from './config';
import { ChapterInterstitial } from './components/ChapterInterstitial';
import { SceneColdOpen } from './scenes/SceneColdOpen';
import { SceneThreadAntigravity } from './scenes/SceneThreadAntigravity';
import { SceneSwarmLive } from './scenes/SceneSwarmLive';
import { SceneCodeTerminal } from './scenes/SceneCodeTerminal';
import { SceneDiffsReview } from './scenes/SceneDiffsReview';
import { SceneAgentsHub } from './scenes/SceneAgentsHub';
import { SceneEcosystemMarquee } from './scenes/SceneEcosystemMarquee';
import { SceneFinale } from './scenes/SceneFinale';
import { KITE_THEME } from './theme';

export const KiteTrailer: React.FC = () => {
  const transition = linearTiming({ durationInFrames: TRANSITION_FRAMES });

  return (
    <AbsoluteFill style={{ backgroundColor: KITE_THEME.bgVoid }}>
      <Audio src={staticFile('audio/trailer-score.wav')} volume={0.86} />

      <TransitionSeries>
        {/* Opening Fragmentation -> Convergence + Emblem */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.coldOpen}>
          <SceneColdOpen />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Act 01: Antigravity Thread */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ch01}>
          <ChapterInterstitial
            index="01"
            label="DIRECT MODEL ORCHESTRATION"
            headlineLines={[
              { text: 'Antigravity ready.' },
              { text: 'Switch models in flight.', muted: true },
            ]}
            detail="Connect directly to Gemini 4 Neon and your preferred models without leaving the active thread."
            accent={KITE_THEME.accentCyan}
            schematic="antigravity"
          />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.threadAntigravity}>
          <SceneThreadAntigravity />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Act 02: Parallel Swarms */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ch02}>
          <ChapterInterstitial
            index="02"
            label="COORDINATED SWARMS"
            headlineLines={[
              { text: 'One prompt.' },
              { text: 'Specialists in parallel.', muted: true },
            ]}
            detail="Dispatch isolated threads onto the RightDock Swarm Board with a live SVG topology graph."
            accent={KITE_THEME.accentEmerald}
            schematic="swarm"
          />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.swarmLive}>
          <SceneSwarmLive />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Act 03: Code Mode + ConPTY + kite ctx */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ch03}>
          <ChapterInterstitial
            index="03"
            label="CODE WORKSPACE · KITE CTX"
            headlineLines={[
              { text: 'Native ConPTY.' },
              { text: 'Context stays compact.', muted: true },
            ]}
            detail="Flip cleanly between Thread and Code modes with lossless signature caching and test filtering."
            accent={KITE_THEME.accentCyan}
            schematic="terminal"
          />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.codeTerminal}>
          <SceneCodeTerminal />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Act 04: Diffs Review */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ch04}>
          <ChapterInterstitial
            index="04"
            label="RESILIENT GIT DIFFS"
            headlineLines={[
              { text: 'Inspect every hunk.' },
              { text: 'Zero context switching.', muted: true },
            ]}
            detail="Wide side-by-side Rust and TypeScript diffs rendered directly inside RightDock."
            accent={KITE_THEME.accentGold}
            schematic="diffs"
          />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.diffsReview}>
          <SceneDiffsReview />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Act 05: Agents Workspace Hub */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ch05}>
          <ChapterInterstitial
            index="05"
            label="AGENTS WORKSPACE HUB"
            headlineLines={[
              { text: '29 engines.' },
              { text: 'Local-first playbooks.', muted: true },
            ]}
            detail="Curated specialist templates, environment diagnostics, and local storage under your control."
            accent={KITE_THEME.accentCyan}
            schematic="agents"
          />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agentsHub}>
          <SceneAgentsHub />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Dual-Row Ecosystem Marquee */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.ecosystemMarquee}>
          <SceneEcosystemMarquee />
        </TransitionSeries.Sequence>

        <TransitionSeries.Transition presentation={fade()} timing={transition} />

        {/* Monumental Moonlight Finale */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.finale}>
          <SceneFinale />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
