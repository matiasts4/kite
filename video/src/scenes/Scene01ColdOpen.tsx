import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { Spot01AudioTrack } from '../spotAudio';
import { SPOT_01_COLD_OPEN } from '../spotsConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface Scene01ColdOpenProps {
  /** Show the editorial tagline beneath the horizon hairline (default true). */
  showTagline?: boolean;
  /** Editorial tagline copy. */
  tagline?: string;
  /** Play the dedicated Spot 1 studio audio bed (enabled only for standalone Spot01ColdOpen composition). */
  enableSpotAudio?: boolean;
  /** Explicit local sequence duration in frames (overrides `useVideoConfig().durationInFrames` inside `TransitionSeries`). */
  sceneFrames?: number;
}

const CAPABILITY_ITEMS = [
  'Threads & Subagents',
  'KiteSwarm',
  'Agentic Browser',
  'Kite Mobile V2',
] as const;

/**
 * Scene 01 — Linear Architectural Cold Open (`270f` / `4.50s` @ 60fps).
 *
 * Features Kite Code's current Royal Cobalt two-facet geometric brand mark (`public/assets/kite-symbol.svg`)
 * unfolding cleanly over pure warm-obsidian space, paired with razor-sharp `Geist Variable 600`
 * typography and borderless capability metadata (zero legacy wolf/hound mark, zero boxed pills).
 */
export const Scene01ColdOpen: React.FC<Scene01ColdOpenProps> = ({
  showTagline = true,
  tagline = 'Autonomous Engineering Workspace',
  enableSpotAudio = false,
  sceneFrames = SPOT_01_COLD_OPEN.durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const totalFrames = sceneFrames;

  // Ultra-subtle feathered architectural horizon lines
  const gridOpacity = interpolate(frame, [0, 28, 100, totalFrames], [0, 0.58, 0.34, 0.18], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Overhead directional Royal Cobalt key-light sweep
  const keySweepX = interpolate(frame, [0, Math.max(100, totalFrames - 30)], [-24, 24], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const keySweepOpacity = interpolate(frame, [0, 26, 120, totalFrames], [0, 0.92, 0.58, 0.28], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Crisp Royal Cobalt Kite mark origami unfold (upper + lower facets lock with tactile poise)
  const markSpring = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { stiffness: 175, damping: 24, mass: 1.05 },
  });
  const lowerFacetSpring = spring({
    frame: Math.max(0, frame - 12),
    fps,
    config: { stiffness: 165, damping: 23, mass: 1.08 },
  });
  const markOpacity = interpolate(frame, [4, 24], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const markScale = interpolate(markSpring, [0, 1], [0.84, 1.0]);
  const markRotate = interpolate(markSpring, [0, 1], [-10, 0]);
  const upperShift = interpolate(markSpring, [0, 1], [-12, 0]);
  const lowerShift = interpolate(lowerFacetSpring, [0, 1], [14, 0]);

  const wordmarkReveal = interpolate(frame, [20, 58], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const horizonReveal = interpolate(frame, [40, 82], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const taglineReveal = interpolate(frame, [52, 92], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const railReveal = interpolate(frame, [74, 114], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const lockupDrift = interpolate(frame, [0, Math.max(1, totalFrames - 1)], [0.992, 1.016], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const markSize = isPortrait ? 112 : 108;

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot01AudioTrack durationSec={totalFrames / 60} /> : null}

      {/* Minimal feathered architectural horizon axis (pure 1px lines, zero boxed HUD) */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1920 1080"
        preserveAspectRatio="xMidYMid slice"
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          opacity: gridOpacity,
          pointerEvents: 'none',
        }}
      >
        <defs>
          <linearGradient id="v151-open-hline" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="28%" stopColor="#3B82F6" stopOpacity="0.10" />
            <stop offset="50%" stopColor="#93c5fd" stopOpacity="0.18" />
            <stop offset="72%" stopColor="#3B82F6" stopOpacity="0.10" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="180" y1="316" x2="1740" y2="316" stroke="url(#v151-open-hline)" strokeWidth="1" />
        <line x1="180" y1="764" x2="1740" y2="764" stroke="url(#v151-open-hline)" strokeWidth="1" />
      </svg>

      {/* Atmospheric Royal Cobalt overhead key-light plane */}
      {keySweepOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            background:
              'radial-gradient(50% 42% at 50% 34%, rgba(59, 130, 246, 0.12) 0%, rgba(29, 78, 216, 0.04) 44%, transparent 74%)',
            opacity: keySweepOpacity,
            transform: `translate3d(${keySweepX}%, 0, 0)`,
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {/* Hero Center Lockup */}
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: `scale(${lockupDrift.toFixed(5)})`,
          willChange: 'transform',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: isPortrait ? 20 : 24,
          }}
        >
          {/* Current Royal Cobalt Kite Brand Mark + Precision Hairline + Kite Code Wordmark */}
          <div
            style={{
              display: 'flex',
              flexDirection: isPortrait ? 'column' : 'row',
              alignItems: 'center',
              gap: isPortrait ? 18 : 30,
            }}
          >
            <div
              style={{
                position: 'relative',
                width: markSize,
                height: markSize,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: markOpacity,
                transform: `scale(${markScale.toFixed(4)}) rotate(${markRotate.toFixed(2)}deg)`,
                willChange: 'transform, opacity',
              }}
            >
              {/* Soft unclipped Royal Cobalt light falloff behind the bare Kite mark */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: '-120%',
                  background:
                    'radial-gradient(circle at 52% 48%, rgba(59, 130, 246, 0.16) 0%, rgba(29, 78, 216, 0.05) 32%, transparent 62%)',
                  pointerEvents: 'none',
                }}
              />
              {/* Exact official Royal Cobalt Kite geometry (`public/assets/kite-symbol.svg`) */}
              <svg
                viewBox="0 0 256 256"
                width={markSize}
                height={markSize}
                role="img"
                aria-label="Kite Code"
                style={{ position: 'relative', display: 'block', overflow: 'visible' }}
              >
                <defs>
                  <linearGradient id="kite-intro-upper" x1="15%" y1="55%" x2="90%" y2="12%">
                    <stop offset="0%" stopColor="#60A5FA" />
                    <stop offset="55%" stopColor="#3B82F6" />
                    <stop offset="100%" stopColor="#2563EB" />
                  </linearGradient>
                  <linearGradient id="kite-intro-lower" x1="88%" y1="14%" x2="50%" y2="92%">
                    <stop offset="0%" stopColor="#2563EB" />
                    <stop offset="100%" stopColor="#1D4ED8" />
                  </linearGradient>
                </defs>
                <path
                  fill="url(#kite-intro-upper)"
                  d="M224 32 C146 32 76 62 28 120 C58 118 80 124 98 134 C114 126 132 116 146 110 L224 32 Z"
                  transform={`translate(${upperShift.toFixed(2)}, ${(-upperShift * 0.45).toFixed(2)})`}
                />
                <path
                  fill="url(#kite-intro-lower)"
                  d="M224 32 L146 110 C140 124 130 142 122 158 C132 176 138 198 136 228 C194 180 224 110 224 32 Z"
                  transform={`translate(${(lowerShift * 0.45).toFixed(2)}, ${lowerShift.toFixed(2)})`}
                />
              </svg>
            </div>

            {!isPortrait ? (
              <div
                style={{
                  width: 1,
                  height: 62,
                  background:
                    'linear-gradient(180deg, transparent 0%, rgba(255, 255, 255, 0.24) 50%, transparent 100%)',
                  opacity: wordmarkReveal,
                  transform: `scaleY(${interpolate(wordmarkReveal, [0, 1], [0.2, 1])})`,
                }}
              />
            ) : null}

            <div style={{ overflow: 'hidden', paddingBlock: 4 }}>
              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 58 : 70,
                  fontWeight: 600,
                  letterSpacing: '-0.042em',
                  lineHeight: 1.02,
                  color: KITE_THEME.textPrimary,
                  opacity: wordmarkReveal,
                  transform: `translate3d(0, ${interpolate(wordmarkReveal, [0, 1], [24, 0]).toFixed(2)}px, 0)`,
                  whiteSpace: 'nowrap',
                }}
              >
                Kite Code
              </div>
            </div>
          </div>

          {/* Razor-thin cobalt-to-ice feathered horizon rule */}
          <div
            style={{
              width: isPortrait ? 260 : 440,
              height: 1,
              background:
                'linear-gradient(90deg, transparent 0%, rgba(59, 130, 246, 0.62) 36%, rgba(147, 197, 253, 0.72) 52%, rgba(226, 192, 134, 0.52) 68%, transparent 100%)',
              opacity: horizonReveal * 0.88,
              transform: `scaleX(${interpolate(horizonReveal, [0, 1], [0.12, 1])})`,
              transformOrigin: 'center',
            }}
          />

          {/* Primary editorial statement */}
          {showTagline ? (
            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 20 : 23,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                color: '#dce2ee',
                opacity: taglineReveal,
                transform: `translate3d(0, ${interpolate(taglineReveal, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
                whiteSpace: 'nowrap',
              }}
            >
              {tagline}
            </div>
          ) : null}

          {/* Clean borderless typographic capability metadata (zero boxy pill clutter) */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 16,
              marginTop: 4,
              opacity: railReveal * 0.85,
              transform: `translate3d(0, ${interpolate(railReveal, [0, 1], [8, 0]).toFixed(2)}px, 0)`,
            }}
          >
            {CAPABILITY_ITEMS.map((label, idx) => (
              <React.Fragment key={label}>
                {idx > 0 ? (
                  <span style={{ color: 'rgba(255, 255, 255, 0.22)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>
                    ·
                  </span>
                ) : null}
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 12,
                    fontWeight: 500,
                    letterSpacing: '0.07em',
                    color: LINEAR_STAGE.textInkMuted,
                    lineHeight: 1,
                  }}
                >
                  {label}
                </span>
              </React.Fragment>
            ))}
          </div>
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
