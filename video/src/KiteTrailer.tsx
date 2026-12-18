import React from 'react';
import { AbsoluteFill } from 'remotion';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';

import '@fontsource-variable/geist';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';

import { TrailerAudioTrack } from './audioCues';
import { TRANSITION_FRAMES, V14_SPOT_DURATIONS } from './config';
import { Scene01ColdOpen } from './scenes/Scene01ColdOpen';
import { Spot03AgenticBrowser } from './scenes/Spot03AgenticBrowser';
import { Spot04Subagents } from './scenes/Spot04Subagents';
import { Spot05SwarmLaManada } from './scenes/Spot05SwarmLaManada';
import { Spot06ArgosVoicePacks } from './scenes/Spot06ArgosVoicePacks';
import { Spot07AgentsCampaigns } from './scenes/Spot07AgentsCampaigns';
import { Spot08KiteMobile } from './scenes/Spot08KiteMobile';
import { Spot09CodeModeDiffs } from './scenes/Spot09CodeModeDiffs';
import { Spot10UnifiedClosing } from './scenes/Spot10UnifiedClosing';
import { KITE_MOTION, KITE_THEME } from './theme';

export interface KiteTrailerProps {
  /** Toggle background musical score bed (default true). */
  bgm?: boolean;
}

/**
 * Kite Code Launch Film v14 — 127.10s (`7626` exact frames @ 60fps).
 *
 * Contiguous 9-Spot Narrative Arc with silky `48f` (`0.80s`) feathered `fade()`
 * cross-dissolves (`T1`–`T8`), zero double-audio (`enableSpotAudio={false}`),
 * and strictly `<= 1` `<OffthreadVideo>` decoder per frame (`0` during transitions):
 *
 *   1. `Scene01ColdOpen`        (360f  /  6.00s, global 0..360)
 *   2. `Spot03AgenticBrowser`   (1170f / 19.50s, global 312..1482)   [01 · AGENTIC BROWSER]
 *   3. `Spot04Subagents`        (1230f / 20.50s, global 1434..2664)  [02 · SUBAGENTS]
 *   4. `Spot05SwarmLaManada`    (1560f / 26.00s, global 2616..4176)  [03 · KITESWARM]
 *   5. `Spot06ArgosVoicePacks`  (420f  /  7.00s, global 4128..4548)  [04 · ARGOS VOICE]
 *   6. `Spot07AgentsCampaigns`  (1290f / 21.50s, global 4500..5790)  [05 · AUTONOMOUS AGENTS]
 *   7. `Spot08KiteMobile`       (600f  / 10.00s, global 5742..6342)  [06 · KITE MOBILE]
 *   8. `Spot09CodeModeDiffs`    (840f  / 14.00s, global 6294..7134)  [07 · CODE MODE & DIFFS]
 *   9. `Spot10UnifiedClosing`   (540f  /  9.00s, global 7086..7626)  [08 · OPEN ECOSYSTEM]
 */
export const KiteTrailer: React.FC<KiteTrailerProps> = ({ bgm = true }) => {
  const dissolveTiming = linearTiming({
    durationInFrames: TRANSITION_FRAMES,
    easing: KITE_MOTION.easeCinematic,
  });

  return (
    <AbsoluteFill style={{ backgroundColor: KITE_THEME.stageGround }}>
      <TrailerAudioTrack bgm={bgm} />

      <TransitionSeries>
        {/* 01. Cold Open (0..360, 360f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot01ColdOpen}>
          <Scene01ColdOpen
            showTagline={true}
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot01ColdOpen}
          />
        </TransitionSeries.Sequence>

        {/* T1: 48f feathered dissolve (312..360) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 01. Agentic Browser (312..1482, 1170f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot03AgenticBrowser}>
          <Spot03AgenticBrowser
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot03AgenticBrowser}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T2: 48f feathered dissolve (1434..1482) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 02. Subagents (1434..2664, 1230f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot04Subagents}>
          <Spot04Subagents
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot04Subagents}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T3: 48f feathered dissolve (2616..2664) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 03. KiteSwarm · La Manada (2616..4176, 1560f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot05SwarmLaManada}>
          <Spot05SwarmLaManada
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot05SwarmLaManada}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T4: 48f feathered dissolve (4128..4176) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 04. Argos Voice & Character Packs (4128..4548, 420f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot06ArgosVoicePacks}>
          <Spot06ArgosVoicePacks
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot06ArgosVoicePacks}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T5: 48f feathered dissolve (4500..4548) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 05. Autonomous Agents & Campaigns (4500..5790, 1290f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot07AgentsCampaigns}>
          <Spot07AgentsCampaigns
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot07AgentsCampaigns}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T6: 48f feathered dissolve (5742..5790) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 06. Kite Mobile Companion (5742..6342, 600f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot08KiteMobile}>
          <Spot08KiteMobile
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot08KiteMobile}
          />
        </TransitionSeries.Sequence>

        {/* T7: 48f feathered dissolve (6294..6342) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 07. Code Mode & Diffs (6294..7134, 840f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot09CodeModeDiffs}>
          <Spot09CodeModeDiffs
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot09CodeModeDiffs}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T8: 48f feathered dissolve (7086..7134) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 08. Open Ecosystem & Unified Closing (7086..7626, 540f) */}
        <TransitionSeries.Sequence durationInFrames={V14_SPOT_DURATIONS.spot10UnifiedClosing}>
          <Spot10UnifiedClosing
            enableSpotAudio={false}
            sceneFrames={V14_SPOT_DURATIONS.spot10UnifiedClosing}
          />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
