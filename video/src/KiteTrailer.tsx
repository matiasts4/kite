import React from 'react';
import { AbsoluteFill } from 'remotion';
import { TransitionSeries, linearTiming } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { wipe } from '@remotion/transitions/wipe';

import '@fontsource-variable/geist';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';

import { TrailerAudioTrack } from './audioCues';
import { SCENE_DURATIONS, TRANSITION_FRAMES } from './config';
import { Scene01ColdOpen } from './scenes/Scene01ColdOpen';
import { Scene02ComplexThread } from './scenes/Scene02ComplexThread';
import { Scene03AgenticBrowser } from './scenes/Scene03AgenticBrowser';
import { Scene04SubagentsExpanded } from './scenes/Scene04SubagentsExpanded';
import { Scene05SwarmBridge } from './scenes/Scene05SwarmBridge';
import { Scene06KiteSwarmPack } from './scenes/Scene06KiteSwarmPack';
import { Scene07ArgosVoiceAndPacks } from './scenes/Scene07ArgosVoiceAndPacks';
import { Scene08AgentsBridge } from './scenes/Scene08AgentsBridge';
import { Scene09AgentsExecute } from './scenes/Scene09AgentsExecute';
import { Scene10ModeSwitch } from './scenes/Scene10ModeSwitch';
import { Scene11RealAgyCode } from './scenes/Scene11RealAgyCode';
import { Scene12UnifiedClosing } from './scenes/Scene12UnifiedClosing';
import { KITE_MOTION, KITE_THEME } from './theme';

export interface KiteTrailerProps {
  /** Toggle background musical score bed (default true). */
  bgm?: boolean;
}

/**
 * Kite Code Launch Film v11 — 87.47s (`5248` exact frames @ 60fps, 41 bars @ 112.5 BPM).
 *
 * Contiguous Act Architecture:
 *   - Cold Open (`0..288`)
 *   - Act I · Thread Mode (`256..3872`):
 *       01 · THREAD (`256..928`) -> 02 · BROWSER QA (`896..1568`) ->
 *       03 · SUBAGENTS (`1536..2080`) ->
 *       Swarm Bridge (`2048..2208`, snap at `f=2112` / Bar 16 Beat 3) ->
 *       04 · KITESWARM (`2176..2848`) ->
 *       Argos Voice & Character Packs v1.2 (`2816..3104`, phases `2880` & `3008`) ->
 *       Agents Bridge (`3072..3232`, snap at `f=3136` / Bar 24 Beat 3) ->
 *       05 · AGENTS (`3200..3872`)
 *   - Act II · Code Mode (`3840..4640`):
 *       Mode Switch (`3840..4000`, pill snap at `f=3904` / Bar 30 Beat 3) -> 06 · CODE (`3968..4640`)
 *   - Act III · Unified Closing (`4608..5248`, chime at `f=4992` / Bar 39 Beat 1, fade to 0.0 over final 32f)
 */
export const KiteTrailer: React.FC<KiteTrailerProps> = ({ bgm = true }) => {
  const bridgeTiming = linearTiming({
    durationInFrames: TRANSITION_FRAMES,
    easing: KITE_MOTION.easeCinematic,
  });

  return (
    <AbsoluteFill style={{ backgroundColor: KITE_THEME.stageGround }}>
      <TrailerAudioTrack bgm={bgm} />

      <TransitionSeries>
        {/* 01. Cold Open — 2.5D Argos Sculpture + Optical Ignition (0..288, 288f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.coldOpen}>
          <Scene01ColdOpen />
        </TransitionSeries.Sequence>

        {/* T1: 32f smooth vertical slide into Act I Thread Mode (256..288) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 02. Act I · 01 · THREAD — Extended Engineering Thread + Show Canvas (256..928, 672f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.complexThread}>
          <Scene02ComplexThread />
        </TransitionSeries.Sequence>

        {/* T2: 32f horizontal optical wipe into Agentic Embedded Browser QA (896..928) */}
        <TransitionSeries.Transition
          presentation={wipe({ direction: 'from-right' })}
          timing={bridgeTiming}
        />

        {/* 03. Act I · 02 · BROWSER QA — Directed RightDock Push-In (896..1568, 672f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agenticBrowser}>
          <Scene03AgenticBrowser />
        </TransitionSeries.Sequence>

        {/* T3: 32f horizontal slide into Subagents (1536..1568) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-right' })}
          timing={bridgeTiming}
        />

        {/* 04. Act I · 03 · SUBAGENTS — Two-Stage Spatial Pan (1536..2080, 544f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.subagentsExpanded}>
          <Scene04SubagentsExpanded />
        </TransitionSeries.Sequence>

        {/* T4: 32f smooth dissolve into Swarm Bridge (2048..2080) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 05. Act I · Oblique 2.5D `/kite-swarm` Command Housing + Pack Deal (2048..2208, 160f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.swarmBridge}>
          <Scene05SwarmBridge />
        </TransitionSeries.Sequence>

        {/* T5: 32f vertical slide into La Manada Hero (2176..2208) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 06. Act I · 04 · KITESWARM — Kinetic RightDock Hero Push (2176..2848, 672f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.kiteSwarmPack}>
          <Scene06KiteSwarmPack />
        </TransitionSeries.Sequence>

        {/* T6: 32f smooth dissolve into Argos Voice & Character Packs v1.2 (2816..2848) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 07. Act I · Argos Voice Orb & Character Packs v1.2.0 Phase Auras (2816..3104, 288f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.argosVoicePacks}>
          <Scene07ArgosVoiceAndPacks />
        </TransitionSeries.Sequence>

        {/* T7: 32f smooth dissolve into Agents Depth-Rail Bridge (3072..3104) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 08. Act I · Layered Depth-Deck-Lock Specialists Rail (3072..3232, 160f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agentsBridge}>
          <Scene08AgentsBridge />
        </TransitionSeries.Sequence>

        {/* T8: 32f vertical slide into Specialist Agents Execution (3200..3232) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 09. Act I · 05 · AGENTS — Hub -> Project Guardian & Needs You Approval (3200..3872, 672f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agentsExecute}>
          <Scene09AgentsExecute />
        </TransitionSeries.Sequence>

        {/* T9: 32f smooth dissolve into protected Code | Thread Pill Macro (3840..3872) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 10. Act II · Protected 4.5x `Code | Thread` Stadium Pill Macro (3840..4000, 160f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.modeSwitch}>
          <Scene10ModeSwitch />
        </TransitionSeries.Sequence>

        {/* T10: 32f directional match-slide into Code Mode Workbench (3968..4000) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-left' })}
          timing={bridgeTiming}
        />

        {/* 11. Act II · 06 · CODE — Real `agy.exe` & Code Mode `Diffs` Choreography (3968..4640, 672f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.realAgyCode}>
          <Scene11RealAgyCode />
        </TransitionSeries.Sequence>

        {/* T11: 32f smooth dissolve into Unified Closing (4608..4640) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 12. Act III · Unified Closing — Symmetrical 8+8 Matrix -> 512px Argos Squircle (4608..5248, 640f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.unifiedClosing}>
          <Scene12UnifiedClosing />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
