import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SCENE_DURATIONS } from '../config';
import { KITE_MOTION, KITE_THEME } from '../theme';

/**
 * Scene 01 — Cold Open (`0.00s - 3.00s`, 180f)
 *
 * Clean warm obsidian (`#090a0c`) studio open: Kite Code's real 512x512 side-profile Argos
 * sculpture (`brand/argos/argos-hound-profile.png`) wakes with optical eye ignition (`f=16..42`)
 * beside the crisp `Geist Variable` `Kite Code` lockup, holding with subtle optical breathing
 * (`1.00 -> 1.018`) across `0..144f` until `T1` (`36f` `slide from-bottom`, `f=144..180`) enters `01 · THREAD`.
 *
 * Permitted text: `Kite Code` only.
 */
export const Scene01ColdOpen: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;

  // Smooth cinematic wordmark reveal (`f=12..46`) settling cleanly ahead of T1 (f=144)
  const wordmarkReveal = interpolate(frame, [12, 46], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Subtle living optical breathing across the 180f hold (`1.00 -> 1.018`)
  const lockupDrift = interpolate(frame, [0, SCENE_DURATIONS.coldOpen - 1], [1.0, 1.018], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <ObsidianCanvas mood="neutral">
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: `scale(${lockupDrift})`,
          willChange: 'transform',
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
          <ArgosEmblem variant="profile-intro" size={isPortrait ? 132 : 124} />

          {/* Subtle vertical architectural hairline separator */}
          {!isPortrait ? (
            <div
              style={{
                width: 1,
                height: 54,
                background:
                  'linear-gradient(180deg, transparent 0%, rgba(255, 255, 255, 0.14) 50%, transparent 100%)',
                opacity: wordmarkReveal,
                transform: `scaleY(${interpolate(wordmarkReveal, [0, 1], [0.25, 1])})`,
              }}
            />
          ) : null}

          <div
            style={{
              overflow: 'hidden',
              paddingBlock: 6,
            }}
          >
            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 52 : 58,
                fontWeight: 600,
                letterSpacing: '-0.035em',
                lineHeight: 1.04,
                color: KITE_THEME.textPrimary,
                opacity: wordmarkReveal,
                transform: `translate3d(0, ${interpolate(wordmarkReveal, [0, 1], [22, 0])}px, 0)`,
                whiteSpace: 'nowrap',
              }}
            >
              Kite Code
            </div>
          </div>
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
