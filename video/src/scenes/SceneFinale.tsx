import React from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { EXPO_OUT, MaskedHeadline } from '../components/EditorialCopy';
import { KiteEmblem } from '../components/KiteEmblem';
import { KITE_THEME } from '../theme';

const PILLARS = [
  'RUST + TAURI 2',
  'CONPTY TERMINAL',
  'ANTIGRAVITY + SWARMS',
  'KITE CTX',
] as const;

/**
 * Monumental nocturnal moonlight finale with multi-ring orbital emblem,
 * metallic wordmark, light-beam divider, and frosted architectural pillar dock.
 */
export const SceneFinale: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height, durationInFrames } = useVideoConfig();
  const isVertical = height > width;

  const lineScale = interpolate(frame, [46, 94], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const dockOpacity = interpolate(frame, [62, 92], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const dockY = interpolate(frame, [62, 92], [14, 0], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const closingFade = interpolate(
    frame,
    [Math.max(0, durationInFrames - 28), durationInFrames],
    [1, 0],
    {
      easing: Easing.inOut(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  return (
    <MoonlightStage
      wallpaperOpacity={0.34}
      overheadGlow="rgba(148, 197, 255, 0.16)"
      secondaryGlow="rgba(56, 232, 255, 0.08)"
      gridOpacity={0.04}
    >
      <AbsoluteFill
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: isVertical ? '0 44px' : '0 80px',
          opacity: closingFade,
        }}
      >
        <KiteEmblem size={isVertical ? 220 : 204} delay={6} showOrbitalRing />

        <div style={{ marginTop: 46 }}>
          <MaskedHeadline
            lines={[{ text: 'Kite Code', gradient: true }]}
            delay={22}
            fontSize={isVertical ? 96 : 92}
            align="center"
            subcopy="The native desktop for autonomous coding agents."
          />
        </div>

        {/* Light-beam divider */}
        <div
          style={{
            marginTop: 38,
            width: isVertical ? 540 : 620,
            height: 1.5,
            background:
              'linear-gradient(90deg, transparent 0%, rgba(214, 232, 255, 0.45) 30%, rgba(56, 232, 255, 0.72) 50%, rgba(214, 232, 255, 0.45) 70%, transparent 100%)',
            transform: `scaleX(${lineScale})`,
          }}
        />

        {/* Frosted 4-pillar architecture dock */}
        <div
          style={{
            marginTop: 28,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isVertical ? 10 : 14,
            padding: '10px 18px',
            borderRadius: KITE_THEME.radiusPill,
            backgroundColor: KITE_THEME.surfaceGlassStrong,
            border: `1px solid ${KITE_THEME.borderBright}`,
            boxShadow: '0 24px 56px -14px rgba(0, 0, 0, 0.85)',
            opacity: dockOpacity,
            transform: `translateY(${dockY}px)`,
          }}
        >
          {PILLARS.map((item, idx) => (
            <React.Fragment key={item}>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: isVertical ? 14 : 12.5,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.moonSilver,
                  padding: '4px 10px',
                }}
              >
                {item}
              </span>
              {idx < PILLARS.length - 1 && (
                <span style={{ color: KITE_THEME.inkMuted }}>·</span>
              )}
            </React.Fragment>
          ))}
        </div>
      </AbsoluteFill>
    </MoonlightStage>
  );
};
