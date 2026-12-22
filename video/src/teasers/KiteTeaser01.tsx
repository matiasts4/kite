import React from 'react';
import { Audio, Easing, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { TeaserAnchor } from './HalftonePrimitives';
import { TeaserActOne, TeaserActTwo } from './TeaserActsEarly';
import { TeaserActFour, TeaserActThree } from './TeaserActsLate';
import { TEASER_AUDIO_SRC, TEASER_CUTS, TEASER_PALETTE } from './teaserConfig';

export interface KiteTeaser01Props {
  enableAudio?: boolean;
}

interface AnchorFlightState {
  visible: boolean;
  polar: 'dark' | 'light';
  size: number;
  offsetX: number;
  offsetY: number;
  rotateDeg: number;
  scale: number;
  opacity: number;
}

/**
 * Choreographs the bare Kite symbol ONLY in purposeful dynamic flight windows
 * (never parked statically in the middle for 4–5 seconds):
 *  1. `0..45f`: Opening ignition -> launches diagonally up-right on `30..45f`.
 *  2. `240..300f`: Swoops in from left to anchor Routing Hub -> banks & launches out right on `290..300f`.
 *  3. `960..1080f`: Swoops cleanly in from top-left to lock beside `Kite Code|` in the finale.
 */
function resolveAnchorFlight(frame: number, fps: number): AnchorFlightState {
  const hidden: AnchorFlightState = {
    visible: false,
    polar: 'dark',
    size: 136,
    offsetX: 0,
    offsetY: 0,
    rotateDeg: 0,
    scale: 1,
    opacity: 0,
  };

  // Window 1: Opening ignition (`0..30f`) -> dynamic diagonal launch (`30..45f`)
  if (frame < TEASER_CUTS.logoSweepStart) {
    if (frame < TEASER_CUTS.cliLaunchStart) {
      const pop = spring({ frame, fps, config: { stiffness: 320, damping: 22 } });
      return {
        visible: true,
        polar: 'light',
        size: 136,
        offsetX: 0,
        offsetY: 0,
        rotateDeg: interpolate(pop, [0, 1], [-12, 0]),
        scale: interpolate(pop, [0, 1], [0.76, 1.0]),
        opacity: 1,
      };
    }
    const local = frame - TEASER_CUTS.cliLaunchStart;
    const launch = interpolate(local, [0, 14], [0, 1], {
      easing: Easing.in(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return {
      visible: true,
      polar: 'dark',
      size: 136,
      offsetX: interpolate(launch, [0, 1], [0, 1180]),
      offsetY: interpolate(launch, [0, 1], [0, -640]),
      rotateDeg: interpolate(launch, [0, 1], [0, -18]),
      scale: interpolate(launch, [0, 1], [1.0, 0.72]),
      opacity: interpolate(launch, [0, 0.75, 1], [1, 1, 0]),
    };
  }

  // Window 2: Routing Hub (`240..300f`) — flies in from left, anchors routing energy, banks out right
  if (frame >= TEASER_CUTS.routingHubStart && frame < TEASER_CUTS.spotAndShipStart) {
    const local = frame - TEASER_CUTS.routingHubStart;
    if (local < 14) {
      const flyIn = spring({ frame: local, fps, config: { stiffness: 260, damping: 22 } });
      return {
        visible: true,
        polar: 'dark',
        size: 136,
        offsetX: interpolate(flyIn, [0, 1], [-580, 0]),
        offsetY: interpolate(flyIn, [0, 1], [-220, 0]),
        rotateDeg: interpolate(flyIn, [0, 1], [-18, 0]),
        scale: interpolate(flyIn, [0, 1], [0.85, 1.0]),
        opacity: Math.min(1, local / 4),
      };
    }
    if (local >= 50) {
      const flyOut = interpolate(local, [50, 60], [0, 1], {
        easing: Easing.in(Easing.cubic),
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
      return {
        visible: true,
        polar: 'dark',
        size: 136,
        offsetX: interpolate(flyOut, [0, 1], [0, 1160]),
        offsetY: interpolate(flyOut, [0, 1], [0, -480]),
        rotateDeg: interpolate(flyOut, [0, 1], [0, -16]),
        scale: interpolate(flyOut, [0, 1], [1.0, 0.78]),
        opacity: interpolate(flyOut, [0, 0.78, 1], [1, 1, 0]),
      };
    }
    return {
      visible: true,
      polar: 'dark',
      size: 136,
      offsetX: 0,
      offsetY: Math.sin((local - 14) * 0.2) * 5,
      rotateDeg: Math.sin((local - 14) * 0.16) * 2.2,
      scale: 1.0,
      opacity: 1,
    };
  }

  // Window 3: Grand Finale (`960..1080f`) — banks & swoops cleanly in from top-left beside `Kite Code|`
  if (frame >= TEASER_CUTS.boomStart) {
    const local = frame - TEASER_CUTS.boomStart;
    const swoop = spring({
      frame: local,
      fps,
      config: { stiffness: 250, damping: 22, mass: 0.88 },
    });
    return {
      visible: true,
      polar: 'dark',
      size: 148,
      offsetX: interpolate(swoop, [0, 1], [-760, -332]),
      offsetY: interpolate(swoop, [0, 1], [-300, -18]),
      rotateDeg: interpolate(swoop, [0, 1], [-22, 0]),
      scale: interpolate(swoop, [0, 1], [0.84, 1.0]),
      opacity: Math.min(1, local / 4 + 0.25),
    };
  }

  return hidden;
}

/**
 * Kite Code Short Promo Teaser 01 (v5) — `1080f = 18.000s @ 60fps` locked to `120.00 BPM`.
 * Decelerating musical pacing curve: fast kinetic opener (`0..4.00s`) -> polished flagship UI
 * & dedicated `2.50s` Kite Mobile 2-screen spotlight (`4.00..15.00s`) -> tight `2.00s` finale.
 * Strictly standalone — does not touch `KiteTrailer`, `config.ts`, or `Spot01..10`.
 */
export const KiteTeaser01: React.FC<KiteTeaser01Props> = ({ enableAudio = true }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const flight = resolveAnchorFlight(frame, fps);
  const fadeOutOverlay = interpolate(frame, [TEASER_CUTS.fadeOutStart, TEASER_CUTS.end - 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', background: TEASER_PALETTE.pitch, overflow: 'hidden' }}>
      {enableAudio ? <Audio src={staticFile(TEASER_AUDIO_SRC)} volume={1.0} /> : null}

      {frame < TEASER_CUTS.act1End ? <TeaserActOne /> : null}
      {frame >= TEASER_CUTS.act1End && frame < TEASER_CUTS.act2End ? <TeaserActTwo /> : null}
      {frame >= TEASER_CUTS.act2End && frame < TEASER_CUTS.breathStart ? <TeaserActThree /> : null}
      {frame >= TEASER_CUTS.breathStart ? <TeaserActFour /> : null}

      {flight.visible ? (
        <TeaserAnchor
          polar={flight.polar}
          size={flight.size}
          offsetX={flight.offsetX}
          offsetY={flight.offsetY}
          rotateDeg={flight.rotateDeg}
          scale={flight.scale}
          opacity={flight.opacity}
        />
      ) : null}

      {fadeOutOverlay > 0 ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            background: TEASER_PALETTE.pitch,
            opacity: fadeOutOverlay,
            zIndex: 80,
            pointerEvents: 'none',
          }}
        />
      ) : null}
    </div>
  );
};
