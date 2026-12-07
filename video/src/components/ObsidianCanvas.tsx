import React from 'react';
import { AbsoluteFill } from 'remotion';
import { KITE_THEME } from '../theme';

export interface ObsidianCanvasProps {
  children: React.ReactNode;
  /** Subtle tonal overhead reflection. Never neon washes, HUD grids, or stock space backdrops. */
  mood?: 'neutral' | 'steel' | 'gold';
}

const OVERHEAD_KEY_LIGHT: Record<NonNullable<ObsidianCanvasProps['mood']>, string> = {
  neutral:
    'radial-gradient(62% 44% at 50% 0%, rgba(255, 255, 255, 0.032) 0%, rgba(255, 255, 255, 0.008) 48%, transparent 76%)',
  steel:
    'radial-gradient(58% 46% at 50% 0%, rgba(92, 143, 255, 0.055) 0%, rgba(255, 255, 255, 0.014) 44%, transparent 74%)',
  gold:
    'radial-gradient(60% 48% at 50% 38%, rgba(226, 192, 134, 0.06) 0%, rgba(226, 192, 134, 0.015) 42%, transparent 72%)',
};

/**
 * Architectural warm-obsidian matte stage (`#090a0c`).
 * Zero HUD grids, zero corner brackets, zero cyan lasers, zero CSS blur filters.
 */
export const ObsidianCanvas: React.FC<ObsidianCanvasProps> = ({
  children,
  mood = 'neutral',
}) => {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: KITE_THEME.stageGround,
        overflow: 'hidden',
        fontFamily: KITE_THEME.fontSans,
        color: KITE_THEME.textPrimary,
      }}
    >
      {/* Restrained studio key light */}
      <AbsoluteFill
        style={{
          background: OVERHEAD_KEY_LIGHT[mood],
          pointerEvents: 'none',
        }}
      />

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
