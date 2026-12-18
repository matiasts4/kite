import React from 'react';
import { Img, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { KITE_MOTION, KITE_THEME } from '../theme';

export interface ArgosEmblemProps {
  /**
   * - `profile-intro`: Kite Code's real 512x512 side-profile Argos sculpture
   *   (`brand/argos/argos-hound-profile.png`) paired with Kite's exact pixel-calibrated
   *   `HoundProfileOptics` optical eye wake-up (`src/components/theme/argosHeroFigures.tsx`).
   * - `icon-finale`: Standalone unclipped 512x512 `brand/kite-icon-512.png` Kite mark
   *   rendered directly on the obsidian canvas with zero enclosing container or border.
   */
  variant: 'profile-intro' | 'icon-finale';
  size?: number;
  /** Local frame when the finale ambient depth aura gently peaks (defaults to 26). */
  sheenStartFrame?: number;
}

/** Exact pixel-calibrated almond eye socket from `src/components/theme/argosHeroFigures.tsx` (viewBox 0 0 120 120). */
const HOUND_PROFILE_EYE_PATH = 'M56.2 48.0L65.4 45.2L73.6 49.6L65.0 50.8Z';

/**
 * Kite Code Brand Emblem — Real 512px Side-Profile Argos + Optical Ignition (Intro)
 * & Standalone Unclipped 512px Kite Mark (Finale).
 * Zero CSS blur filters, zero SVG feGaussianBlur, zero orbital rings.
 */
export const ArgosEmblem: React.FC<ArgosEmblemProps> = ({
  variant,
  size = variant === 'profile-intro' ? 124 : 148,
  sheenStartFrame = 26,
}) => {
  const frame = useCurrentFrame();

  if (variant === 'icon-finale') {
    const auraBreath = interpolate(
      frame,
      [sheenStartFrame - 12, sheenStartFrame + 18, sheenStartFrame + 56],
      [0.72, 1.0, 0.84],
      {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      },
    );

    return (
      <div
        style={{
          position: 'relative',
          width: size,
          height: size,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'visible',
          flexShrink: 0,
        }}
      >
        {/* Wide seamless ambient obsidian light falloff (zero container, zero disc edge) */}
        <div
          style={{
            position: 'absolute',
            inset: '-180%',
            background:
              'radial-gradient(circle at 50% 50%, rgba(59, 130, 246, 0.075) 0%, rgba(37, 99, 235, 0.02) 24%, transparent 44%)',
            opacity: auraBreath,
            pointerEvents: 'none',
          }}
        />

        {/* Standalone unclipped Kite mark rendered directly on the dark obsidian canvas */}
        <Img
          src={staticFile('brand/kite-icon-512.png')}
          alt="Kite Code"
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: 'block',
            userSelect: 'none',
          }}
        />
      </div>
    );
  }

  // Real 512x512 side-profile Argos sculpture emergence (`f=0..26`) + calibrated optical eye wake-up (`f=16..46`)
  const sculptureReveal = interpolate(frame, [0, 26], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sculptureScale = interpolate(sculptureReveal, [0, 1], [0.94, 1.0]);
  const sculptureY = interpolate(sculptureReveal, [0, 1], [10, 0]);

  const opticsAwake = interpolate(frame, [16, 42], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const ignitionFlash = interpolate(frame, [18, 26, 44], [0, 0.72, 0], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const irisScale = interpolate(opticsAwake, [0, 1], [0.68, 1.0]);

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: sculptureReveal,
        transform: `translate3d(0, ${sculptureY}px, 0) scale(${sculptureScale})`,
        willChange: 'transform, opacity',
        flexShrink: 0,
      }}
    >
      {/* Subtle obsidian-gold architectural rim aura (pure CSS radial gradient, zero blur) */}
      <div
        style={{
          position: 'absolute',
          inset: '-10%',
          borderRadius: KITE_THEME.radiusPill,
          background:
            'radial-gradient(circle at 52% 48%, rgba(226, 192, 134, 0.10) 0%, rgba(56, 189, 248, 0.05) 38%, transparent 70%)',
          opacity: sculptureReveal,
          pointerEvents: 'none',
        }}
      />

      {/* Real 512x512 alpha-matted side-profile Argos sculpture */}
      <Img
        src={staticFile('brand/argos/argos-hound-profile.png')}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          userSelect: 'none',
        }}
      />

      {/* Exact pixel-calibrated `HoundProfileOptics` optical eye wake-up (viewBox 0 0 120 120) */}
      {opticsAwake > 0.005 ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 120 120"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          <defs>
            <clipPath id="argos-v6-profile-eye-clip">
              <path d={HOUND_PROFILE_EYE_PATH} />
            </clipPath>
            <radialGradient id="argos-v6-ambient-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={KITE_THEME.opticalCyan} stopOpacity="0.44" />
              <stop offset="52%" stopColor={KITE_THEME.opticalCyan} stopOpacity="0.16" />
              <stop offset="100%" stopColor={KITE_THEME.opticalCyan} stopOpacity="0" />
            </radialGradient>
            <radialGradient id="argos-v6-iris-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
              <stop offset="42%" stopColor="#C4E9FE" stopOpacity="0.96" />
              <stop offset="82%" stopColor={KITE_THEME.opticalCyan} stopOpacity="0.72" />
              <stop offset="100%" stopColor={KITE_THEME.opticalCyan} stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Soft translucent optical halo strictly centered on the recessed socket */}
          <ellipse
            cx="65.2"
            cy="48.2"
            rx="12.4"
            ry="5.6"
            fill="url(#argos-v6-ambient-glow)"
            opacity={opticsAwake}
          />

          {/* Optical iris clipped cleanly inside Kite's exact HoundProfile eye socket */}
          <g clipPath="url(#argos-v6-profile-eye-clip)" opacity={opticsAwake}>
            <path d={HOUND_PROFILE_EYE_PATH} fill={KITE_THEME.opticalCyan} fillOpacity="0.86" />
            <g
              style={{
                transformOrigin: '65.2px 48.1px',
                transform: `scale(${irisScale})`,
              }}
            >
              <ellipse cx="65.2" cy="48.1" rx="6.2" ry="3.1" fill="url(#argos-v6-iris-glow)" />
              <path
                d="M65.2 46.3L68.2 48.1L65.2 49.9L62.2 48.1Z"
                fill="#FFFFFF"
                fillOpacity="0.96"
              />
            </g>

            {ignitionFlash > 0.005 ? (
              <path
                d={HOUND_PROFILE_EYE_PATH}
                fill="#FFFFFF"
                fillOpacity={ignitionFlash}
              />
            ) : null}
          </g>
        </svg>
      ) : null}
    </div>
  );
};
