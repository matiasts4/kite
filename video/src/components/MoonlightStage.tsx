import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';

interface MoonlightStageProps {
  /** 0..0.42 opacity for the underlying lunar-eclipse photographic layer */
  wallpaperOpacity?: number;
  overheadGlow?: string;
  secondaryGlow?: string;
  gridOpacity?: number;
  showRegistrationMarks?: boolean;
  children: React.ReactNode;
}

/**
 * Nocturnal architectural stage anchored in Kite's Claro de Luna moonlight palette.
 * Avoids heavy per-frame SVG turbulence or CSS blur filters to keep render memory low.
 */
export const MoonlightStage: React.FC<MoonlightStageProps> = ({
  wallpaperOpacity = 0.22,
  overheadGlow = 'rgba(148, 197, 255, 0.12)',
  secondaryGlow = 'rgba(56, 232, 255, 0.055)',
  gridOpacity = 0.032,
  showRegistrationMarks = true,
  children,
}) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();

  const slowScale = interpolate(frame, [0, Math.max(120, durationInFrames)], [1.03, 1.085], {
    extrapolateRight: 'clamp',
  });
  const driftX = Math.sin(frame / 140) * 14;
  const lightOpacity = interpolate(frame, [0, 36], [0.68, 1], {
    extrapolateRight: 'clamp',
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: KITE_THEME.bgVoid,
        fontFamily: KITE_THEME.fontSans,
        color: KITE_THEME.inkPrimary,
        overflow: 'hidden',
      }}
    >
      {/* Pre-composed Claro de Luna moonlight backdrop with subtle cinema drift */}
      {wallpaperOpacity > 0.005 && (
        <AbsoluteFill
          style={{
            opacity: wallpaperOpacity,
            transform: `scale(${slowScale}) translateX(${driftX * 0.45}px)`,
            pointerEvents: 'none',
          }}
        >
          <Img
            src={staticFile('brand/wallpapers/lunar-eclipse.jpg')}
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: 'block',
            }}
          />
          {/* Deep midnight color-grade veil matching Claro de Luna 31%+ atmospheric dimming */}
          <AbsoluteFill
            style={{
              background:
                'radial-gradient(ellipse 85% 75% at 50% 38%, rgba(4, 6, 11, 0.34) 0%, rgba(4, 6, 11, 0.86) 72%, rgba(4, 6, 11, 0.98) 100%)',
            }}
          />
        </AbsoluteFill>
      )}

      {/* Overhead moonlight architectural key dome */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: -260,
          width: 1680,
          height: 760,
          transform: `translateX(calc(-50% + ${driftX}px))`,
          background: `radial-gradient(ellipse 68% 58% at 50% 34%, ${overheadGlow} 0%, ${secondaryGlow} 42%, transparent 74%)`,
          opacity: lightOpacity,
          pointerEvents: 'none',
        }}
      />

      {/* Precision 72px masked architectural hairline grid */}
      {gridOpacity > 0 && (
        <AbsoluteFill
          style={{
            opacity: gridOpacity,
            backgroundImage:
              'linear-gradient(to right, rgba(214,232,255,0.65) 1px, transparent 1px), linear-gradient(to bottom, rgba(214,232,255,0.65) 1px, transparent 1px)',
            backgroundSize: '72px 72px',
            maskImage:
              'radial-gradient(ellipse 76% 68% at 50% 45%, rgba(0,0,0,0.92) 20%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 76% 68% at 50% 45%, rgba(0,0,0,0.92) 20%, transparent 100%)',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* Subtle architectural corner calibration hairlines */}
      {showRegistrationMarks && (
        <AbsoluteFill style={{ pointerEvents: 'none' }}>
          {[
            { top: 26, left: 26, borderTop: '1px solid rgba(214,232,255,0.18)', borderLeft: '1px solid rgba(214,232,255,0.18)' },
            { top: 26, right: 26, borderTop: '1px solid rgba(214,232,255,0.18)', borderRight: '1px solid rgba(214,232,255,0.18)' },
            { bottom: 26, left: 26, borderBottom: '1px solid rgba(214,232,255,0.18)', borderLeft: '1px solid rgba(214,232,255,0.18)' },
            { bottom: 26, right: 26, borderBottom: '1px solid rgba(214,232,255,0.18)', borderRight: '1px solid rgba(214,232,255,0.18)' },
          ].map((pos, idx) => (
            <div
              key={idx}
              style={{
                position: 'absolute',
                width: 14,
                height: 14,
                ...pos,
              }}
            />
          ))}
        </AbsoluteFill>
      )}

      {/* Deep cinema edge vignette */}
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(ellipse 92% 90% at 50% 48%, transparent 56%, rgba(2, 3, 7, 0.84) 100%)',
          pointerEvents: 'none',
        }}
      />

      <AbsoluteFill>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
};
