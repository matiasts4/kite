import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { Spot01AudioTrack } from '../spotAudio';
import { SPOT_01_COLD_OPEN } from '../spotsConfig';
import { KITE_MOTION, KITE_THEME } from '../theme';

export interface Scene01ColdOpenProps {
  /** Show the editorial tagline beneath the horizon hairline (auto-enabled on 360f+ standalone Spot 1). */
  showTagline?: boolean;
  /** Editorial tagline copy for standalone Spot 1. */
  tagline?: string;
  /** Play the dedicated Spot 1 studio audio bed (enabled only for standalone Spot01ColdOpen composition). */
  enableSpotAudio?: boolean;
  /** Explicit local sequence duration in frames (overrides `useVideoConfig().durationInFrames` inside `TransitionSeries`). */
  sceneFrames?: number;
}

/**
 * Scene 01 — Cold Open
 *
 * Supports both `KiteTrailer` (`288f`) and standalone Spot 1 (`360f` / `6.00s` @ 60fps):
 *   - `0..45f`   (scaled): Spacious dark obsidian opening breath
 *   - `45..165f` (scaled): Weighted Kite mark + `Kite Code` wordmark reveal
 *   - `165..270f`(scaled): Horizon hairline + clean editorial tagline settle
 *   - `270..360f`(scaled): Calm breathing hold
 */
export const Scene01ColdOpen: React.FC<Scene01ColdOpenProps> = ({
  showTagline,
  tagline = 'Autonomous Engineering Workspace',
  enableSpotAudio = false,
  sceneFrames = SPOT_01_COLD_OPEN.durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;
  const totalFrames = sceneFrames;

  // Scale keyframes smoothly to `totalFrames` (360f for Spot 1)
  const scaleF = (f360: number) => Math.round((f360 / 360) * totalFrames);
  const breathEnd = scaleF(45);
  const markStart = scaleF(45);
  const markEnd = scaleF(165);
  const taglineStart = scaleF(165);
  const taglineEnd = scaleF(270);

  const shouldShowTagline = showTagline ?? totalFrames >= 320;

  // Weighted 2.5D sculptural rise after the opening breath
  const riseProgress = interpolate(frame, [markStart * 0.4, markEnd], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rotX = interpolate(riseProgress, [0, 1], [6, 0]);
  const riseY = interpolate(riseProgress, [0, 1], [14, 0]);
  const emblemOpacity = interpolate(frame, [Math.max(0, breathEnd - 18), markStart + 36], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Weighted wordmark reveal
  const wordmarkReveal = interpolate(frame, [markStart + 18, markEnd], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Horizon hairline + editorial tagline settle
  const horizonReveal = interpolate(frame, [markEnd - 24, taglineStart + 42], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const taglineReveal = interpolate(frame, [taglineStart, taglineEnd], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Subtle architectural top key-light sweep
  const keySweepX = interpolate(frame, [0, Math.max(120, taglineStart)], [-30, 30], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const keySweepOpacity = interpolate(
    frame,
    [0, breathEnd + 15, taglineStart, Math.max(taglineStart + 45, totalFrames - 30)],
    [0, 0.78, 0.42, 0],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Calm breathing drift across the full duration
  const lockupDrift = interpolate(frame, [0, Math.max(1, totalFrames - 1)], [1.0, 1.016], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot01AudioTrack durationSec={totalFrames / 60} /> : null}
      {keySweepOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            background:
              'radial-gradient(48% 36% at 50% 18%, rgba(56, 189, 248, 0.05) 0%, rgba(226, 192, 134, 0.03) 42%, transparent 74%)',
            opacity: keySweepOpacity,
            transform: `translate3d(${keySweepX}%, 0, 0)`,
            pointerEvents: 'none',
          }}
        />
      ) : null}

      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: `perspective(1400px) rotateX(${rotX.toFixed(3)}deg) translate3d(0, ${riseY.toFixed(2)}px, 0) scale(${lockupDrift.toFixed(5)})`,
          willChange: 'transform',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: isPortrait ? 20 : 22,
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: isPortrait ? 'column' : 'row',
              alignItems: 'center',
              gap: isPortrait ? 20 : 28,
            }}
          >
            <div style={{ opacity: emblemOpacity }}>
              <ArgosEmblem variant="profile-intro" size={isPortrait ? 136 : 128} />
            </div>

            {!isPortrait ? (
              <div
                style={{
                  width: 1,
                  height: 54,
                  background:
                    'linear-gradient(180deg, transparent 0%, rgba(255, 255, 255, 0.16) 50%, transparent 100%)',
                  opacity: wordmarkReveal,
                  transform: `scaleY(${interpolate(wordmarkReveal, [0, 1], [0.25, 1])})`,
                }}
              />
            ) : null}

            <div style={{ overflow: 'hidden', paddingBlock: 6 }}>
              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 52 : 58,
                  fontWeight: 600,
                  letterSpacing: '-0.035em',
                  lineHeight: 1.04,
                  color: KITE_THEME.textPrimary,
                  opacity: wordmarkReveal,
                  transform: `translate3d(0, ${interpolate(wordmarkReveal, [0, 1], [20, 0]).toFixed(2)}px, 0)`,
                  whiteSpace: 'nowrap',
                }}
              >
                Kite Code
              </div>
            </div>
          </div>

          <div
            style={{
              width: isPortrait ? 220 : 340,
              height: 1,
              background:
                'linear-gradient(90deg, transparent 0%, rgba(226, 192, 134, 0.55) 50%, transparent 100%)',
              opacity: horizonReveal * 0.72,
              transform: `scaleX(${interpolate(horizonReveal, [0, 1], [0.18, 1])})`,
              transformOrigin: 'center',
            }}
          />

          {shouldShowTagline ? (
            <div
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: isPortrait ? 13 : 14,
                fontWeight: 500,
                letterSpacing: '0.16em',
                textTransform: 'uppercase',
                color: KITE_THEME.textSecondary,
                opacity: taglineReveal * 0.88,
                transform: `translate3d(0, ${interpolate(taglineReveal, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
                whiteSpace: 'nowrap',
              }}
            >
              {tagline}
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
