import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { KITE_THEME } from '../theme';

export interface ObsidianCanvasProps {
  children: React.ReactNode;
  /** Subtle tonal overhead reflection. Never neon washes, HUD grids, or stock space backdrops. */
  mood?: 'neutral' | 'steel' | 'gold' | 'cyan';
  /** Optional 0..1 shift toward steel/cyan studio key light (used on mode/phase transitions). */
  accentShift?: number;
}

const OVERHEAD_KEY_LIGHT: Record<NonNullable<ObsidianCanvasProps['mood']>, string> = {
  neutral:
    'radial-gradient(62% 44% at 50% 0%, rgba(255, 255, 255, 0.036) 0%, rgba(255, 255, 255, 0.008) 48%, transparent 76%)',
  steel:
    'radial-gradient(58% 46% at 50% 0%, rgba(92, 143, 255, 0.062) 0%, rgba(255, 255, 255, 0.015) 44%, transparent 74%)',
  gold:
    'radial-gradient(60% 48% at 50% 38%, rgba(226, 192, 134, 0.065) 0%, rgba(226, 192, 134, 0.016) 42%, transparent 72%)',
  cyan:
    'radial-gradient(58% 46% at 50% 32%, rgba(56, 189, 248, 0.06) 0%, rgba(92, 143, 255, 0.018) 44%, transparent 74%)',
};

/**
 * Architectural warm-obsidian matte stage (`#090a0c`) with deterministic beat-breathing
 * studio key light (32f = 1 beat @ 112.5 BPM). Zero HUD grids, zero CSS blur filters.
 */
export const ObsidianCanvas: React.FC<ObsidianCanvasProps> = ({
  children,
  mood = 'neutral',
  accentShift = 0,
}) => {
  const frame = useCurrentFrame();
  // Subtle beat-locked studio light breath (1 bar = 128f, 1 beat = 32f)
  const beatPhase = (frame * Math.PI * 2) / 64;
  const keyLightOpacity = 0.88 + 0.12 * Math.sin(beatPhase);
  const driftX = Math.sin((frame * Math.PI * 2) / 256) * 2.5;
  const shiftAlpha = Math.max(0, Math.min(1, accentShift));

  return (
    <AbsoluteFill
      style={{
        backgroundColor: KITE_THEME.stageGround,
        overflow: 'hidden',
        fontFamily: KITE_THEME.fontSans,
        color: KITE_THEME.textPrimary,
      }}
    >
      {/* Restrained living studio key light */}
      <AbsoluteFill
        style={{
          background: OVERHEAD_KEY_LIGHT[mood],
          opacity: keyLightOpacity,
          transform: `translate3d(${driftX}%, 0, 0)`,
          pointerEvents: 'none',
        }}
      />

      {/* Optional directional accent shift overlay (e.g. Thread -> Code studio key-light shift) */}
      {shiftAlpha > 0.005 ? (
        <AbsoluteFill
          style={{
            background:
              'radial-gradient(62% 52% at 38% 12%, rgba(92, 143, 255, 0.075) 0%, rgba(56, 189, 248, 0.025) 46%, transparent 76%)',
            opacity: shiftAlpha,
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {/* Clean obsidian edge vignette */}
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(88% 82% at 50% 48%, transparent 44%, rgba(5, 6, 8, 0.78) 100%)',
          pointerEvents: 'none',
        }}
      />

      {children}
    </AbsoluteFill>
  );
};
