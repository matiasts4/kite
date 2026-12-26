import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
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

const CAPABILITY_PILLS = [
  'Full-Height Workbench',
  'KiteSwarm',
  'Argos Voice',
  'Kite Mobile V2',
] as const;

/**
 * Scene 01 — Linear Architectural Cold Open (`270f` / `4.50s` @ 60fps).
 *
 * Magnetic, agile brand ignition:
 *   - Faint machined architectural drafting hairlines receding on warm-obsidian `#090a0c`
 *   - Overhead directional key-light sweep -> sculptural side-profile Argos + optical eye wake
 *   - Tight `Geist Variable 600` `Kite Code` lockup + horizon rule + value prop
 *   - Quiet bottom platform micro-rail settling cleanly into Bar 2 (`T1 @ 240f`)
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

  // Architectural drafting hairlines emerge first, then soften cleanly behind the hero
  const gridOpacity = interpolate(frame, [0, 26, 90, totalFrames], [0, 0.72, 0.42, 0.24], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Overhead Linear directional specular sweep
  const keySweepX = interpolate(frame, [0, Math.max(100, totalFrames - 30)], [-28, 28], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const keySweepOpacity = interpolate(frame, [0, 28, 120, totalFrames], [0, 0.92, 0.56, 0.28], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Sculptural weighted entrance (visible quickly by 0.35s, locked by 1.6s)
  const heroSpring = spring({
    frame: Math.max(0, frame - 8),
    fps,
    config: { stiffness: 155, damping: 24, mass: 1.15 },
  });
  const rotX = interpolate(heroSpring, [0, 1], [7, 0]);
  const riseY = interpolate(heroSpring, [0, 1], [18, 0]);
  const emblemOpacity = interpolate(frame, [6, 34], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const wordmarkReveal = interpolate(frame, [20, 62], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const horizonReveal = interpolate(frame, [42, 86], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const taglineReveal = interpolate(frame, [56, 98], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const railReveal = interpolate(frame, [82, 126], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const lockupDrift = interpolate(frame, [0, Math.max(1, totalFrames - 1)], [0.992, 1.016], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot01AudioTrack durationSec={totalFrames / 60} /> : null}

      {/* Faint Linear Architectural Drafting Lines (pure SVG 1px lines, zero blur/HUD clutter) */}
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
          <linearGradient id="v15-open-hline" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="28%" stopColor="#ffffff" stopOpacity="0.075" />
            <stop offset="50%" stopColor="#93c5fd" stopOpacity="0.14" />
            <stop offset="72%" stopColor="#ffffff" stopOpacity="0.075" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="v15-open-vline" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="50%" stopColor="#ffffff" stopOpacity="0.065" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="160" y1="312" x2="1760" y2="312" stroke="url(#v15-open-hline)" strokeWidth="1" />
        <line x1="160" y1="768" x2="1760" y2="768" stroke="url(#v15-open-hline)" strokeWidth="1" />
        <line x1="480" y1="120" x2="480" y2="960" stroke="url(#v15-open-vline)" strokeWidth="1" />
        <line x1="1440" y1="120" x2="1440" y2="960" stroke="url(#v15-open-vline)" strokeWidth="1" />
        {/* Precision corner registration ticks */}
        <path d="M472 312 H488 M480 304 V320" stroke="rgba(226,192,134,0.34)" strokeWidth="1" />
        <path d="M1432 312 H1448 M1440 304 V320" stroke="rgba(226,192,134,0.34)" strokeWidth="1" />
        <path d="M472 768 H488 M480 760 V776" stroke="rgba(92,143,255,0.30)" strokeWidth="1" />
        <path d="M1432 768 H1448 M1440 760 V776" stroke="rgba(92,143,255,0.30)" strokeWidth="1" />
      </svg>

      {/* Subtle overhead ambient key-light plane */}
      {keySweepOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            background:
              'radial-gradient(52% 40% at 50% 24%, rgba(92, 143, 255, 0.085) 0%, rgba(226, 192, 134, 0.04) 40%, transparent 74%)',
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
          transform: `perspective(1500px) rotateX(${rotX.toFixed(3)}deg) translate3d(0, ${riseY.toFixed(2)}px, 0) scale(${lockupDrift.toFixed(5)})`,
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
          {/* Side-profile Argos + Precision Hairline + Kite Code Wordmark */}
          <div
            style={{
              display: 'flex',
              flexDirection: isPortrait ? 'column' : 'row',
              alignItems: 'center',
              gap: isPortrait ? 18 : 30,
            }}
          >
            <div style={{ opacity: emblemOpacity }}>
              <ArgosEmblem variant="profile-intro" size={isPortrait ? 132 : 126} />
            </div>

            {!isPortrait ? (
              <div
                style={{
                  width: 1,
                  height: 60,
                  background:
                    'linear-gradient(180deg, transparent 0%, rgba(255, 255, 255, 0.22) 50%, transparent 100%)',
                  opacity: wordmarkReveal,
                  transform: `scaleY(${interpolate(wordmarkReveal, [0, 1], [0.2, 1])})`,
                }}
              />
            ) : null}

            <div style={{ overflow: 'hidden', paddingBlock: 4 }}>
              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 56 : 66,
                  fontWeight: 600,
                  letterSpacing: '-0.04em',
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

          {/* Razor-thin cobalt-to-champagne horizon rule */}
          <div
            style={{
              width: isPortrait ? 260 : 420,
              height: 1,
              background:
                'linear-gradient(90deg, transparent 0%, rgba(92, 143, 255, 0.55) 35%, rgba(226, 192, 134, 0.65) 65%, transparent 100%)',
              opacity: horizonReveal * 0.85,
              transform: `scaleX(${interpolate(horizonReveal, [0, 1], [0.12, 1])})`,
              transformOrigin: 'center',
            }}
          />

          {/* Primary editorial statement */}
          {showTagline ? (
            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 20 : 22,
                fontWeight: 500,
                letterSpacing: '-0.018em',
                color: '#d4d8e2',
                opacity: taglineReveal,
                transform: `translate3d(0, ${interpolate(taglineReveal, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
                whiteSpace: 'nowrap',
              }}
            >
              {tagline}
            </div>
          ) : null}

          {/* Quiet architectural capability micro-rail */}
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              marginTop: 6,
              opacity: railReveal,
              transform: `translate3d(0, ${interpolate(railReveal, [0, 1], [8, 0]).toFixed(2)}px, 0)`,
            }}
          >
            {CAPABILITY_PILLS.map((label, idx) => (
              <div
                key={label}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '6px 12px',
                  borderRadius: KITE_THEME.radiusPill,
                  background: LINEAR_STAGE.surfaceRecessed,
                  border: `1px solid ${LINEAR_STAGE.hairlineStrong}`,
                  boxShadow: KITE_THEME.insetHighlight,
                }}
              >
                <span
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor:
                      idx === 0
                        ? KITE_THEME.accent
                        : idx === 1
                          ? KITE_THEME.champagneGold
                          : idx === 2
                            ? KITE_THEME.opticalCyan
                            : KITE_THEME.statusRunning,
                  }}
                />
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 11,
                    fontWeight: 500,
                    letterSpacing: '0.05em',
                    color: LINEAR_STAGE.textInkMuted,
                    lineHeight: 1,
                  }}
                >
                  {label}
                </span>
              </div>
            ))}
          </div>
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
