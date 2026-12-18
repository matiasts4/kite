import React from 'react';
import { AbsoluteFill } from 'remotion';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';

import '@fontsource-variable/geist';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';

import { TrailerAudioTrack } from './audioCues';
import { TRANSITION_FRAMES, V13_SPOT_DURATIONS } from './config';
import { Scene01ColdOpen } from './scenes/Scene01ColdOpen';
import { Spot02ThreadShow } from './scenes/Spot02ThreadShow';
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
 * Kite Code Launch Film v13 — 148.30s (`8898` exact frames @ 60fps).
 *
 * Contiguous 10-Spot Narrative Arc with silky `48f` (`0.80s`) feathered `fade()`
 * cross-dissolves (`T1`–`T9`), zero double-audio (`enableSpotAudio={false}`),
 * and strictly `<= 1` `<OffthreadVideo>` decoder per frame (`0` during transitions):
 *
 *   1. `Scene01ColdOpen`        (360f  /  6.00s, global 0..360)
 *   2. `Spot02ThreadShow`       (1320f / 22.00s, global 312..1632)
 *   3. `Spot03AgenticBrowser`   (1170f / 19.50s, global 1584..2754)
 *   4. `Spot04Subagents`        (1230f / 20.50s, global 2706..3936)
 *   5. `Spot05SwarmLaManada`    (1560f / 26.00s, global 3888..5448)
 *   6. `Spot06ArgosVoicePacks`  (420f  /  7.00s, global 5400..5820)
 *   7. `Spot07AgentsCampaigns`  (1290f / 21.50s, global 5772..7062)
 *   8. `Spot08KiteMobile`       (600f  / 10.00s, global 7014..7614)
 *   9. `Spot09CodeModeDiffs`    (840f  / 14.00s, global 7566..8406)
 *  10. `Spot10UnifiedClosing`   (540f  /  9.00s, global 8358..8898)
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
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot01ColdOpen}>
          <Scene01ColdOpen
            showTagline={true}
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot01ColdOpen}
          />
        </TransitionSeries.Sequence>

        {/* T1: 48f feathered dissolve (312..360) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 02. Thread & Real Interactive Show (312..1632, 1320f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot02ThreadShow}>
          <Spot02ThreadShow
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot02ThreadShow}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T2: 48f feathered dissolve (1584..1632) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 03. Agentic Browser QA (1584..2754, 1170f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot03AgenticBrowser}>
          <Spot03AgenticBrowser
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot03AgenticBrowser}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T3: 48f feathered dissolve (2706..2754) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 04. Subagents & Isolation (2706..3936, 1230f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot04Subagents}>
          <Spot04Subagents
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot04Subagents}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T4: 48f feathered dissolve (3888..3936) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 05. KiteSwarm · La Manada (3888..5448, 1560f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot05SwarmLaManada}>
          <Spot05SwarmLaManada
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot05SwarmLaManada}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T5: 48f feathered dissolve (5400..5448) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 06. Argos Voice & Character Packs (5400..5820, 420f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot06ArgosVoicePacks}>
          <Spot06ArgosVoicePacks
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot06ArgosVoicePacks}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T6: 48f feathered dissolve (5772..5820) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 07. Autonomous Agents & Campaigns (5772..7062, 1290f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot07AgentsCampaigns}>
          <Spot07AgentsCampaigns
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot07AgentsCampaigns}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T7: 48f feathered dissolve (7014..7062) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 08. Kite Mobile Companion (7014..7614, 600f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot08KiteMobile}>
          <Spot08KiteMobile
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot08KiteMobile}
          />
        </TransitionSeries.Sequence>

        {/* T8: 48f feathered dissolve (7566..7614) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 09. Code Mode & Live Diffs (7566..8406, 840f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot09CodeModeDiffs}>
          <Spot09CodeModeDiffs
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot09CodeModeDiffs}
            disableTailFade
          />
        </TransitionSeries.Sequence>

        {/* T9: 48f feathered dissolve (8358..8406) */}
        <TransitionSeries.Transition presentation={fade()} timing={dissolveTiming} />

        {/* 10. Unified Closing & Ecosystem Matrix (8358..8898, 540f) */}
        <TransitionSeries.Sequence durationInFrames={V13_SPOT_DURATIONS.spot10UnifiedClosing}>
          <Spot10UnifiedClosing
            enableSpotAudio={false}
            sceneFrames={V13_SPOT_DURATIONS.spot10UnifiedClosing}
          />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
