import React from 'react';
import { Img, interpolate, staticFile } from 'remotion';
import { KITE_THEME } from '../theme';
import { PixelStrip } from '../components/PixelFxMedallion';
import {
  AnimeAuraPhase,
  AnimeHeroId,
  AnimeHeroState,
  TEASER_PALETTE,
  animeAuraPaths,
  animeSpriteFrameCount,
  animeSpritePath,
} from './teaserConfig';

/**
 * Deterministic polar halftone dot background (pure CSS radial-gradient, zero blur/SVG filter).
 */
export const HalftoneField: React.FC<{
  polar: 'dark' | 'light';
  dotSize?: number;
  spacing?: number;
  opacity?: number;
  vignette?: 'none' | 'radial-edge' | 'radial-center';
}> = ({ polar, dotSize = 2.2, spacing = 18, opacity = 0.2, vignette = 'radial-edge' }) => {
  const dotColor = polar === 'dark' ? '#ffffff' : '#0b0c0f';
  const maskImage =
    vignette === 'radial-edge'
      ? 'radial-gradient(circle at 50% 50%, rgba(0,0,0,0.16) 0%, rgba(0,0,0,0.72) 56%, rgba(0,0,0,1) 100%)'
      : vignette === 'radial-center'
        ? 'radial-gradient(circle at 50% 50%, rgba(0,0,0,1) 0%, rgba(0,0,0,0.48) 48%, rgba(0,0,0,0.06) 84%)'
        : undefined;

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        backgroundImage: `radial-gradient(${dotColor} ${dotSize}px, transparent ${dotSize}px)`,
        backgroundSize: `${spacing}px ${spacing}px`,
        opacity,
        WebkitMaskImage: maskImage,
        maskImage,
        pointerEvents: 'none',
      }}
    />
  );
};

/**
 * Multi-state animated Anime Legends sprite player with optional depth-layered
 * back & front pixel phase auras (`48x48` hero + `64x64` aura = `1.333x` ratio).
 * Strictly frame-pure (`imageRendering: 'pixelated'`).
 */
export const AnimeHeroSprite: React.FC<{
  hero: AnimeHeroId;
  state?: AnimeHeroState;
  size?: number;
  fps?: number;
  aura?: AnimeAuraPhase | null;
  auraOpacity?: number;
  phaseOffsetFrames?: number;
  startFrame?: number;
  groundShadow?: boolean;
}> = ({
  hero,
  state = 'working',
  size = 240,
  fps,
  aura = null,
  auraOpacity = 0.9,
  phaseOffsetFrames = 0,
  startFrame = 0,
  groundShadow = false,
}) => {
  const spriteFrames = animeSpriteFrameCount(state);
  const spriteFps = fps ?? (state === 'special' ? 16 : 12);
  const auraSize = Math.round(size * (64 / 48));
  const auraFiles = aura ? animeAuraPaths(hero, aura) : null;

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {groundShadow ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            bottom: Math.round(size * 0.02),
            left: '50%',
            width: Math.round(size * 0.68),
            height: Math.round(size * 0.14),
            transform: 'translateX(-50%)',
            borderRadius: '50%',
            background: 'radial-gradient(ellipse, rgba(0,0,0,0.42) 0%, transparent 72%)',
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {auraFiles ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%, -50%)',
            opacity: auraOpacity,
            pointerEvents: 'none',
            zIndex: 1,
          }}
        >
          <PixelStrip
            src={auraFiles.back}
            frames={12}
            fps={14}
            size={auraSize}
            startFrame={startFrame}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>
      ) : null}

      <div style={{ position: 'relative', zIndex: 2 }}>
        <PixelStrip
          src={animeSpritePath(hero, state)}
          frames={spriteFrames}
          fps={spriteFps}
          size={size}
          startFrame={startFrame}
          phaseOffsetFrames={phaseOffsetFrames}
        />
      </div>

      {auraFiles ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%, -50%)',
            opacity: auraOpacity,
            pointerEvents: 'none',
            zIndex: 3,
          }}
        >
          <PixelStrip
            src={auraFiles.front}
            frames={12}
            fps={14}
            size={auraSize}
            startFrame={startFrame}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>
      ) : null}
    </div>
  );
};

/**
 * Pure Sculptural Kite Code Symbol (`public/assets/kite-symbol.svg`) — Royal Cobalt dual-facet
 * vector mark with ZERO circular background, ZERO disc, and ZERO rings.
 * Supports full dynamic flight transforms (`offsetX`, `offsetY`, `rotateDeg`, `scale`, `opacity`)
 * so the mark launches, banks, anchors the Routing Hub, and swoops cleanly into the finale.
 */
export const TeaserAnchor: React.FC<{
  polar: 'dark' | 'light';
  size?: number;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  rotateDeg?: number;
  opacity?: number;
}> = ({ polar, size = 136, offsetX = 0, offsetY = 0, scale = 1, rotateDeg = 0, opacity = 1 }) => {
  const upperWing = polar === 'dark' ? TEASER_PALETTE.brandBright : TEASER_PALETTE.brandLight;
  const lowerWing = polar === 'dark' ? TEASER_PALETTE.brandBlue : TEASER_PALETTE.brandDeep;
  const shadow =
    polar === 'dark'
      ? 'drop-shadow(0 18px 34px rgba(37, 99, 235, 0.38))'
      : 'drop-shadow(0 14px 24px rgba(11, 12, 15, 0.16))';

  return (
    <div
      style={{
        position: 'absolute',
        left: '50%',
        top: '50%',
        width: size,
        height: size,
        opacity,
        transform: `translate3d(calc(-50% + ${offsetX.toFixed(1)}px), calc(-50% + ${offsetY.toFixed(1)}px), 0) rotate(${rotateDeg.toFixed(2)}deg) scale(${scale.toFixed(3)})`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 40,
        pointerEvents: 'none',
      }}
    >
      <svg
        viewBox="0 0 256 256"
        width={size}
        height={size}
        role="img"
        aria-label="Kite Code"
        style={{
          display: 'block',
          overflow: 'visible',
          filter: shadow,
        }}
      >
        <path
          fill={upperWing}
          d="M224 32 C146 32 76 62 28 120 C58 118 80 124 98 134 C114 126 132 116 146 110 L224 32 Z"
        />
        <path
          fill={lowerWing}
          d="M224 32 L146 110 C140 124 130 142 122 158 C132 176 138 198 136 228 C194 180 224 110 224 32 Z"
        />
      </svg>
    </div>
  );
};

/** Giant halftone-textured editorial display word (pure CSS radial-gradient clip, zero blur). */
export const HalftoneDisplayText: React.FC<{
  text: string;
  polar: 'dark' | 'light';
  fontSize?: number;
  letterSpacing?: string;
  style?: React.CSSProperties;
}> = ({ text, polar, fontSize = 196, letterSpacing = '-0.055em', style }) => {
  const fillDot = polar === 'dark' ? '#fafafa' : '#0b0c0f';
  const fillBase = polar === 'dark' ? '#3a3f4a' : '#737882';
  return (
    <div
      style={{
        fontFamily: KITE_THEME.fontSans,
        fontWeight: 800,
        fontSize,
        lineHeight: 0.94,
        letterSpacing,
        backgroundImage: `radial-gradient(${fillDot} 1.65px, ${fillBase} 1.75px)`,
        backgroundSize: '5px 5px',
        WebkitBackgroundClip: 'text',
        backgroundClip: 'text',
        color: 'transparent',
        userSelect: 'none',
        ...style,
      }}
    >
      {text}
    </div>
  );
};

/** Oversized crisp high-contrast arrow cursor with animated click ripple and optional drag indicator. */
export const TeaserCursor: React.FC<{
  x: number;
  y: number;
  pressed?: boolean;
  dragging?: boolean;
  rippleProgress?: number;
  rippleColor?: string;
}> = ({ x, y, pressed = false, dragging = false, rippleProgress = 0, rippleColor = TEASER_PALETTE.emerald }) => {
  const cursorScale = pressed ? 0.84 : dragging ? 0.92 : 1;
  const ringScale = interpolate(rippleProgress, [0, 1], [0.25, 2.3], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const ringOpacity = interpolate(rippleProgress, [0, 0.25, 1], [0, 0.92, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: x,
        top: y,
        zIndex: 60,
        pointerEvents: 'none',
      }}
    >
      {rippleProgress > 0 && rippleProgress < 1 ? (
        <div
          style={{
            position: 'absolute',
            left: -34,
            top: -34,
            width: 68,
            height: 68,
            borderRadius: '50%',
            border: `3.5px solid ${rippleColor}`,
            transform: `scale(${ringScale})`,
            opacity: ringOpacity,
          }}
        />
      ) : null}
      <svg
        width="72"
        height="86"
        viewBox="0 0 36 44"
        style={{
          transform: `scale(${cursorScale})`,
          transformOrigin: '4px 4px',
          filter: 'drop-shadow(0 10px 18px rgba(0,0,0,0.42))',
        }}
      >
        <path
          d="M4 3L31 23L19 25L24 38L18 40L13 27L5 34L4 3Z"
          fill="#0b0c0f"
          stroke="#fafafa"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
};

/** Tactile mobile touch-tap ring (clean concentric expanding feedback for Kite Mobile). */
export const TouchRipple: React.FC<{
  x: number;
  y: number;
  progress: number;
  color?: string;
}> = ({ x, y, progress, color = TEASER_PALETTE.emerald }) => {
  if (progress <= 0 || progress >= 1) return null;
  const dotScale = interpolate(progress, [0, 0.22, 1], [0.55, 1.0, 0.72], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const dotOpacity = interpolate(progress, [0, 0.18, 0.75, 1], [0, 0.92, 0.55, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const ringScale = interpolate(progress, [0, 1], [0.5, 2.45], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const ringOpacity = interpolate(progress, [0, 0.2, 1], [0, 0.95, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        left: x,
        top: y,
        zIndex: 65,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: -26,
          top: -26,
          width: 52,
          height: 52,
          borderRadius: '50%',
          border: `3px solid ${color}`,
          transform: `scale(${ringScale})`,
          opacity: ringOpacity,
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: -18,
          top: -18,
          width: 36,
          height: 36,
          borderRadius: '50%',
          background: 'rgba(255,255,255,0.88)',
          border: `2.5px solid ${color}`,
          transform: `scale(${dotScale})`,
          opacity: dotOpacity,
          boxShadow: '0 8px 20px rgba(0,0,0,0.45)',
        }}
      />
    </div>
  );
};

/** Monochrome-normalized real brand logo tile (crisp on both dark & light polar frames). */
export const LogoTile: React.FC<{
  src: string;
  polar: 'dark' | 'light';
  size?: number;
  iconScale?: number;
  radius?: number;
}> = ({ src, polar, size = 96, iconScale = 0.52, radius = 22 }) => {
  const needsInvert = polar === 'light' && src.includes('-onDark');

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: polar === 'dark' ? '#111318' : '#ffffff',
        border: `1.5px solid ${polar === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(9,10,12,0.12)'}`,
        boxShadow:
          polar === 'dark'
            ? '0 10px 28px -12px rgba(0,0,0,0.75)'
            : '0 10px 24px -14px rgba(0,0,0,0.16)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Img
        src={staticFile(src)}
        style={{
          width: Math.round(size * iconScale),
          height: Math.round(size * iconScale),
          objectFit: 'contain',
          filter: needsInvert ? 'invert(1) grayscale(1)' : 'grayscale(1) contrast(1.18)',
          opacity: 0.94,
        }}
      />
    </div>
  );
};

/** Monochrome platform vector glyphs (Windows, macOS, Linux, Mobile). */
export const OsGlyphs: React.FC = () => (
  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 18, color: '#cbd2dc' }}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-label="Windows">
      <rect x="2" y="2" width="9" height="9" rx="1.2" />
      <rect x="13" y="2" width="9" height="9" rx="1.2" />
      <rect x="2" y="13" width="9" height="9" rx="1.2" />
      <rect x="13" y="13" width="9" height="9" rx="1.2" />
    </svg>
    <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-label="macOS">
      <path d="M16.36 12.76c-.02-2.08 1.7-3.08 1.78-3.13-.97-1.42-2.48-1.61-3.02-1.63-1.28-.13-2.51.76-3.16.76-.66 0-1.67-.74-2.75-.72-1.41.02-2.72.82-3.44 2.09-1.47 2.55-.38 6.32 1.05 8.39.7 1.01 1.53 2.15 2.63 2.11 1.06-.04 1.46-.68 2.74-.68 1.27 0 1.64.68 2.76.66 1.14-.02 1.86-1.03 2.55-2.05.81-1.18 1.14-2.32 1.16-2.38-.03-.01-2.28-.88-2.3-3.45zM14.28 6.62c.58-.7.97-1.67.86-2.64-.83.03-1.84.55-2.43 1.25-.53.61-.99 1.6-.87 2.55.93.07 1.87-.47 2.44-1.16z" />
    </svg>
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Linux"
    >
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="M7 9.5L10 12L7 14.5" />
      <path d="M12.5 14.5H16.5" />
    </svg>
    <svg
      width="18"
      height="22"
      viewBox="0 0 20 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Mobile"
    >
      <rect x="3.5" y="1.8" width="13" height="20.4" rx="3.2" />
      <line x1="8" y1="18.6" x2="12" y2="18.6" />
    </svg>
  </div>
);
