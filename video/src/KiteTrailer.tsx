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
import { Scene07AgentsBridge } from './scenes/Scene07AgentsBridge';
import { Scene08AgentsExecute } from './scenes/Scene08AgentsExecute';
import { Scene09ModeSwitch } from './scenes/Scene09ModeSwitch';
import { Scene10RealAgyCode } from './scenes/Scene10RealAgyCode';
import { Scene11UnifiedClosing } from './scenes/Scene11UnifiedClosing';
import { KITE_MOTION, KITE_THEME } from './theme';

/**
 * Kite Code Launch Film v10 — 100.80s (`6048` exact frames @ 60fps, 42 bars @ 100 BPM).
 *
 * Contiguous Act Architecture:
 *   - Cold Open (`0..180`)
 *   - Act I · Thread Mode (`144..4500`):
 *       01 · THREAD (`144..1044`) -> 02 · BROWSER QA (`1008..1908`) ->
 *       03 · SUBAGENTS (`1872..2628`) ->
 *       Swarm Bridge (`2592..2772`, snap at `f=2664` / `44.40s`) ->
 *       04 · KITESWARM (`2736..3636`) ->
 *       Agents Bridge (`3600..3780`, snap at `f=3672` / `61.20s`) ->
 *       05 · AGENTS (`3744..4500`)
 *   - Act II · Code Mode (`4464..5508`):
 *       Mode Switch (`4464..4644`, pill snap at `f=4536` / `75.60s`) -> 06 · CODE (`4608..5508`)
 *   - Act III · Unified Closing (`5472..6048`, chime at `f=5760` / `96.00s`, fade to 0.0 over final 36f)
 *
 * Smooth Cinematic Freeze-Frame Bridge Transitions (`TRANSITION_FRAMES = 36`, 0.60s = 1 beat @ 100 BPM):
 *   - ZERO abrupt 0f hard cuts across all 11 scenes (10 S-curve 36f transitions = 360f overlap).
 *   - Hero bridges (`T4`, `T6`, `T8`) and `T10` closing use clean `fade()` dissolves so hardware
 *     bridges materialize without hard wipe edges; desktop entries (`T1, T2, T3, T5, T7, T9`) use
 *     silky `36f` S-curve `slide` / `wipe` transitions (`KITE_MOTION.easeCinematic`).
 *   - Every desktop scene (`02, 03, 04, 06, 08, 10`) renders crisp lossless `<Img>` bridges at `zoom: 1.0`
 *     across its first 36f and last 36f, guaranteeing 0 `<OffthreadVideo>` decoders during every
 *     transition and strictly <= 1 `<OffthreadVideo>` decoder active on any frame.
 */
export const KiteTrailer: React.FC = () => {
  const bridgeTiming = linearTiming({
    durationInFrames: TRANSITION_FRAMES,
    easing: KITE_MOTION.easeCinematic,
  });

  return (
    <AbsoluteFill style={{ backgroundColor: KITE_THEME.stageGround }}>
      <TrailerAudioTrack />

      <TransitionSeries>
        {/* 01. Side-Profile Argos + Optical Eye Ignition (0..180, 180f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.coldOpen}>
          <Scene01ColdOpen />
        </TransitionSeries.Sequence>

        {/* T1: 36f smooth vertical slide into Act I Thread Mode (144..180) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 02. Act I · 01 · THREAD — Extended Engineering Thread + Show Canvas (144..1044, 900f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.complexThread}>
          <Scene02ComplexThread />
        </TransitionSeries.Sequence>

        {/* T2: 36f horizontal optical wipe into Agentic Embedded Browser QA (1008..1044) */}
        <TransitionSeries.Transition
          presentation={wipe({ direction: 'from-right' })}
          timing={bridgeTiming}
        />

        {/* 03. Act I · 02 · BROWSER QA — Agentic Embedded Browser QA in RightDock (1008..1908, 900f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agenticBrowser}>
          <Scene03AgenticBrowser />
        </TransitionSeries.Sequence>

        {/* T3: 36f horizontal slide into Subagents (1872..1908) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-right' })}
          timing={bridgeTiming}
        />

        {/* 04. Act I · 03 · SUBAGENTS — Expanded Left Sidebar + RightDock Inspector (1872..2628, 756f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.subagentsExpanded}>
          <Scene04SubagentsExpanded />
        </TransitionSeries.Sequence>

        {/* T4: 36f smooth dissolve into bespoke Swarm Bridge (2592..2628) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 05. Act I · Tactile `/kite-swarm` Command Housing + Pack Fan-Out (2592..2772, 180f; snap at f=2664) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.swarmBridge}>
          <Scene05SwarmBridge />
        </TransitionSeries.Sequence>

        {/* T5: 36f vertical slide into La Manada Hero (2736..2772) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 06. Act I · 04 · KITESWARM — La Manada Live via `/kite-swarm` (2736..3636, 900f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.kiteSwarmPack}>
          <Scene06KiteSwarmPack />
        </TransitionSeries.Sequence>

        {/* T6: 36f smooth dissolve into bespoke Specialists Agents Bridge (3600..3636) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 07. Act I · Tactile Specialists Hardware Panel + Role Cards (3600..3780, 180f; snap at f=3672) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agentsBridge}>
          <Scene07AgentsBridge />
        </TransitionSeries.Sequence>

        {/* T7: 36f vertical slide into Specialist Agents Execution (3744..3780) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-bottom' })}
          timing={bridgeTiming}
        />

        {/* 08. Act I · 05 · AGENTS — Templates -> Project Guardian + Work Items (3744..4500, 756f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.agentsExecute}>
          <Scene08AgentsExecute />
        </TransitionSeries.Sequence>

        {/* T8: 36f smooth dissolve into protected Code | Thread Pill Macro (4464..4500) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 09. Act II · Protected 4.5x `Code | Thread` Stadium Pill Macro (4464..4644, 180f; snap at f=4536) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.modeSwitch}>
          <Scene09ModeSwitch />
        </TransitionSeries.Sequence>

        {/* T9: 36f directional match-slide into Code Mode Workbench (4608..4644) */}
        <TransitionSeries.Transition
          presentation={slide({ direction: 'from-left' })}
          timing={bridgeTiming}
        />

        {/* 10. Act II · 06 · CODE — Real `agy.exe` Engineering Task & Code Mode `Diffs` (4608..5508, 900f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.realAgyCode}>
          <Scene10RealAgyCode />
        </TransitionSeries.Sequence>

        {/* T10: 36f smooth dissolve into Unified Closing (5472..5508) */}
        <TransitionSeries.Transition presentation={fade()} timing={bridgeTiming} />

        {/* 11. Act III · Unified Closing — Enriched Ecosystem -> 512px Argos Squircle -> Fade to 0.0 (5472..6048, 576f) */}
        <TransitionSeries.Sequence durationInFrames={SCENE_DURATIONS.unifiedClosing}>
          <Scene11UnifiedClosing />
        </TransitionSeries.Sequence>
      </TransitionSeries>
    </AbsoluteFill>
  );
};
