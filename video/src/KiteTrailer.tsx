import React from 'react';
import { AbsoluteFill } from 'remotion';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';

import '@fontsource-variable/geist';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';

import { TrailerAudioTrack } from './audioCues';
import { TRANSITION_FRAMES, V15_SPOT_DURATIONS } from './config';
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
 * Kite Code Launch Film v15 — Agile Linear Edition (`78.00s` / `4680` exact frames @ 60fps, `39` bars @ `120 BPM`).
 *
 * Contiguous 9-Act Narrative Arc with crisp `30f` (`0.50s` = 1 beat) downbeat-locked `fade()`
 * cross-dissolves (`T1`–`T8`), zero double-audio (`enableSpotAudio={false}`), and strictly
 * `<= 1` `<OffthreadVideo>` decoder per frame (`0` during transitions):
 *
 *   1. `Scene01ColdOpen`        (270f /  4.50s, global    0..270)   [COLD OPEN]
 *   2. `Spot04Subagents`        (630f / 10.50s, global  240..870)   [01 · THREADS & SUBAGENTS]
 *   3. `Spot05SwarmLaManada`    (750f / 12.50s, global  840..1590)  [02 · KITESWARM]
 *   4. `Spot03AgenticBrowser`   (630f / 10.50s, global 1560..2190)  [03 · AGENTIC BROWSER]
 *   5. `Spot06ArgosVoicePacks`  (390f /  6.50s, global 2160..2550)  [04 · ARGOS VOICE]
 *   6. `Spot07AgentsCampaigns`  (630f / 10.50s, global 2520..3150)  [05 · AUTONOMOUS AGENTS]
 *   7. `Spot09CodeModeDiffs`    (630f / 10.50s, global 3120..3750)  [06 · WORKBENCH & DIFFS]
 *   8. `Spot08KiteMobile`       (510f /  8.50s, global 3720..4230)  [07 · KITE MOBILE V2]
 *   9. `Spot10UnifiedClosing`   (480f /  8.00s, global 4200..4680)  [08 · OPEN ECOSYSTEM]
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
        {/* 01. Linear Cold Open (0..270, 270f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot01ColdOpen}>
          <Scene01ColdOpen
            showTagline={true}
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot01ColdOpen}
          />
        </TransitionSeries.Sequence>

        {/* T1: 30f downbeat dissolve (240..270, Bar 2) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 01. Threads & Subagents (240..870, 630f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot04Subagents}>
          <Spot04Subagents
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot04Subagents}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T2: 30f downbeat dissolve (840..870, Bar 7) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 02. KiteSwarm · La Manada (840..1590, 750f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot05SwarmLaManada}>
          <Spot05SwarmLaManada
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot05SwarmLaManada}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T3: 30f downbeat dissolve (1560..1590, Bar 13) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 03. Agentic Browser QA (1560..2190, 630f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot03AgenticBrowser}>
          <Spot03AgenticBrowser
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot03AgenticBrowser}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T4: 30f downbeat dissolve (2160..2190, Bar 18) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 04. Argos Voice & Bot Studio Living Cast (2160..2550, 390f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot06ArgosVoicePacks}>
          <Spot06ArgosVoicePacks
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot06ArgosVoicePacks}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T5: 30f downbeat dissolve (2520..2550, Bar 21) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 05. Autonomous Agents & Campaigns (2520..3150, 630f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot07AgentsCampaigns}>
          <Spot07AgentsCampaigns
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot07AgentsCampaigns}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T6: 30f downbeat dissolve (3120..3150, Bar 26) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 06. Unified Workbench, Splits & Diffs (3120..3750, 630f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot09CodeModeDiffs}>
          <Spot09CodeModeDiffs
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot09CodeModeDiffs}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T7: 30f downbeat dissolve (3720..3750, Bar 31) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 07. Kite Mobile V2 Liquid Glass (3720..4230, 510f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot08KiteMobile}>
          <Spot08KiteMobile
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot08KiteMobile}
          />
        </TransitionSeries.Sequence>

        {/* T8: 30f downbeat dissolve (4200..4230, Bar 35) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* Ch 08. Open Ecosystem & Unified Closing (4200..4680, 480f) */}
        <TransitionSeries.Sequence durationInFrames={V15_SPOT_DURATIONS.spot10UnifiedClosing}>
          <Spot10UnifiedClosing
            enableSpotAudio={false}
            sceneFrames={V15_SPOT_DURATIONS.spot10UnifiedClosing}
          />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
