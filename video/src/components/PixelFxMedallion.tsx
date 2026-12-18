import React from 'react';
import { Img, staticFile, useCurrentFrame } from 'remotion';
import { KITE_THEME } from '../theme';

export interface PixelStripProps {
  src: string;
  frames: number;
  fps: number;
  size: number;
  startFrame?: number;
  phaseOffsetFrames?: number;
}

/**
 * Deterministic frame-pure horizontal PixelFX sprite strip player.
 * Uses `useCurrentFrame()` + `translate3d` with `imageRendering: 'pixelated'`.
 */
export const PixelStrip: React.FC<PixelStripProps> = ({
  src,
  frames,
  fps,
  size,
  startFrame = 0,
  phaseOffsetFrames = 0,
}) => {
  const globalFrame = useCurrentFrame();
  const local = Math.max(0, globalFrame - startFrame + phaseOffsetFrames);
  const frameIdx = Math.floor((local * fps) / 60) % frames;

  return (
    <div
      style={{
        width: size,
        height: size,
        overflow: 'hidden',
        position: 'relative',
        flexShrink: 0,
      }}
    >
      <Img
        src={staticFile(src)}
        style={{
          width: frames * size,
          height: size,
          maxWidth: 'none',
          display: 'block',
          imageRendering: 'pixelated',
          transform: `translate3d(${-frameIdx * size}px, 0, 0)`,
          userSelect: 'none',
        }}
      />
    </div>
  );
};

export interface PixelFxMedallionProps {
  spriteSrc: string;
  spriteFrames?: number;
  spriteFps?: number;
  spriteSize?: number;
  auraBackSrc: string;
  auraFrontSrc: string;
  auraFrames?: number;
  auraFps?: number;
  size?: number;
  accent?: string;
  auraOpacity?: number;
  phaseOffsetFrames?: number;
  startFrame?: number;
}

/**
 * Circular warm-obsidian medallion housing an animated PixelFX character strip
 * sandwiched between depth-layered back and front phase auras.
 */
export const PixelFxMedallion: React.FC<PixelFxMedallionProps> = ({
  spriteSrc,
  spriteFrames = 8,
  spriteFps = 10,
  spriteSize,
  auraBackSrc,
  auraFrontSrc,
  auraFrames = 12,
  auraFps = 14,
  size = 64,
  accent = KITE_THEME.accent,
  auraOpacity = 0.88,
  phaseOffsetFrames = 0,
  startFrame = 0,
}) => {
  const resolvedSpriteSize = spriteSize ?? Math.round(size * 0.75);

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        borderRadius: KITE_THEME.radiusPill,
        padding: 1.5,
        background: `linear-gradient(180deg, ${accent}7a 0%, rgba(255, 255, 255, 0.14) 55%, ${accent}38 100%)`,
        boxShadow: '0 14px 32px -12px rgba(0, 0, 0, 0.88), 0 0 0 1px rgba(255, 255, 255, 0.04)',
        boxSizing: 'border-box',
        flexShrink: 0,
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: KITE_THEME.radiusPill,
          background: 'radial-gradient(circle at 50% 42%, #151b28 0%, #090a0d 84%)',
          boxShadow:
            'inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -8px 16px rgba(0, 0, 0, 0.75)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: auraOpacity,
          }}
        >
          <PixelStrip
            src={auraBackSrc}
            frames={auraFrames}
            fps={auraFps}
            size={size}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>
        <div
          style={{
            position: 'relative',
            zIndex: 2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <PixelStrip
            src={spriteSrc}
            frames={spriteFrames}
            fps={spriteFps}
            size={resolvedSpriteSize}
            startFrame={startFrame}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 3,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: auraOpacity,
            pointerEvents: 'none',
          }}
        >
          <PixelStrip
            src={auraFrontSrc}
            frames={auraFrames}
            fps={auraFps}
            size={size}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>
      </div>
    </div>
  );
};
