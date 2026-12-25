import React from 'react';
import { Img, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { KITE_THEME } from '../theme';
import { PixelStrip } from '../components/PixelFxMedallion';
import {
  CharacterArchetype,
  OriginalPixelPackId,
  PixelAuraPhase,
  PixelHeroState,
  STANDALONE_PIXELFX_META,
  StandalonePixelFxId,
  Studio3DEmotion,
  Studio3DPackId,
  TEASER_PALETTE,
  TeaserActorSpec,
  pixelPackAuraPaths,
  pixelPackSpritePath,
  pixelSpriteFrameCount,
  standalonePixelFxPaths,
  studio3dHeroSheetPath,
  studio3dWaveSheetPath,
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
 * Deterministic player for 2x SSAA native-60fps baked Three.js Studio 3D CLOVER-POD 10x6 sprite sheets.
 * Plays 1:1 at 60.00 fps with zero judder, zero CSS animations, and zero WebGL context limits.
 */
export const Studio3DSprite: React.FC<{
  packId: Studio3DPackId;
  archetype: CharacterArchetype;
  emotion?: Studio3DEmotion;
  tier?: 'hero' | 'wave';
  size?: number;
  fps?: number;
  phaseOffsetFrames?: number;
  startFrame?: number;
}> = ({
  packId,
  archetype,
  emotion = 'working',
  tier = 'hero',
  size = 240,
  fps = 60,
  phaseOffsetFrames = 0,
  startFrame = 0,
}) => {
  const globalFrame = useCurrentFrame();
  const cols = 10;
  const rows = 6;
  const totalFrames = cols * rows;
  const local = Math.max(0, globalFrame - startFrame + phaseOffsetFrames);
  const frameIdx =
    fps === 60
      ? local % totalFrames
      : Math.floor((local * fps) / 60) % totalFrames;
  const col = frameIdx % cols;
  const row = Math.floor(frameIdx / cols);
  const src =
    tier === 'wave'
      ? studio3dWaveSheetPath(packId, archetype)
      : studio3dHeroSheetPath(packId, archetype, emotion);

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <Img
        src={staticFile(src)}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: size * cols,
          height: size * rows,
          maxWidth: 'none',
          maxHeight: 'none',
          display: 'block',
          transform: `translate3d(${-col * size}px, ${-row * size}px, 0)`,
          userSelect: 'none',
        }}
      />
    </div>
  );
};

/**
 * Multi-state animated Pixel / Anime sprite player (`anime`, `bots`, `spirits`, `pack`, `kittens`, `owls`)
 * with depth-layered back/front phase auras or standalone PixelFX energy effects.
 * Uses exact integer divisors of 60fps (`12` or `15` fps) for zero judder plus continuous 60fps
 * organic container micro-physics (`liveMotion`) so crisp pixels feel silky and alive at 60fps.
 */
export const PixelPackSprite: React.FC<{
  packId: OriginalPixelPackId;
  archetype: CharacterArchetype;
  state?: PixelHeroState;
  size?: number;
  fps?: number;
  aura?: PixelAuraPhase | null;
  pixelFx?: StandalonePixelFxId | null;
  auraOpacity?: number;
  phaseOffsetFrames?: number;
  startFrame?: number;
  groundShadow?: boolean;
  liveMotion?: boolean;
}> = ({
  packId,
  archetype,
  state = 'working',
  size = 240,
  fps,
  aura = null,
  pixelFx = null,
  auraOpacity = 0.9,
  phaseOffsetFrames = 0,
  startFrame = 0,
  groundShadow = false,
  liveMotion = true,
}) => {
  const globalFrame = useCurrentFrame();
  const spriteFrames = pixelSpriteFrameCount(state);
  const spriteFps = fps ?? (state === 'special' ? 15 : 12);
  const auraSize = Math.round(size * (64 / 48));

  const localMotion = Math.max(0, globalFrame - startFrame + phaseOffsetFrames);
  const motionPhase = (localMotion / 60) * Math.PI * 2;
  const floatY = liveMotion ? Math.sin(motionPhase * 1.5) * Math.max(2.5, size * 0.022) : 0;
  const breatheScaleY = liveMotion ? 1 + Math.cos(motionPhase * 1.5) * 0.024 : 1;
  const breatheScaleX = liveMotion ? 1 / Math.sqrt(breatheScaleY) : 1;
  const swayDeg = liveMotion ? Math.sin(motionPhase * 0.75) * 1.45 : 0;

  const fxLayer = pixelFx
    ? {
        ...standalonePixelFxPaths(pixelFx),
        frames: STANDALONE_PIXELFX_META[pixelFx].frames,
        fps: STANDALONE_PIXELFX_META[pixelFx].fps,
      }
    : aura && packId !== 'pack'
      ? {
          ...pixelPackAuraPaths(packId, archetype, aura),
          frames: 12,
          fps: 15,
        }
      : null;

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
            transform: `translateX(-50%) scale(${(1 - floatY * 0.015).toFixed(3)})`,
            borderRadius: '50%',
            background: 'radial-gradient(ellipse, rgba(0,0,0,0.42) 0%, transparent 72%)',
            pointerEvents: 'none',
          }}
        />
      ) : null}

      <div
        style={{
          position: 'relative',
          width: size,
          height: size,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: liveMotion
            ? `translate3d(0, ${floatY.toFixed(2)}px, 0) rotate(${swayDeg.toFixed(2)}deg) scale(${breatheScaleX.toFixed(3)}, ${breatheScaleY.toFixed(3)})`
            : undefined,
          transformOrigin: '50% 82%',
        }}
      >
        {fxLayer ? (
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
              src={fxLayer.back}
              frames={fxLayer.frames}
              fps={fxLayer.fps}
              size={auraSize}
              startFrame={startFrame}
              phaseOffsetFrames={phaseOffsetFrames}
            />
          </div>
        ) : null}

        <div style={{ position: 'relative', zIndex: 2 }}>
          <PixelStrip
            src={pixelPackSpritePath(packId, archetype, state)}
            frames={spriteFrames}
            fps={spriteFps}
            size={size}
            startFrame={startFrame}
            phaseOffsetFrames={phaseOffsetFrames}
          />
        </div>

        {fxLayer ? (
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
              src={fxLayer.front}
              frames={fxLayer.frames}
              fps={fxLayer.fps}
              size={auraSize}
              startFrame={startFrame}
              phaseOffsetFrames={phaseOffsetFrames}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
};

/** Unified actor primitive supporting native-60fps Studio 3D bots and Anime/PixelFX packs. */
export const TeaserActor: React.FC<{
  actor: TeaserActorSpec;
  size?: number;
  fps?: number;
  auraOpacity?: number;
  phaseOffsetFrames?: number;
  startFrame?: number;
  groundShadow?: boolean;
  liveMotion?: boolean;
}> = ({
  actor,
  size = 240,
  fps,
  auraOpacity = 0.88,
  phaseOffsetFrames = 0,
  startFrame = 0,
  groundShadow = false,
  liveMotion = true,
}) => {
  if (actor.kind === 'studio3d') {
    return (
      <Studio3DSprite
        packId={actor.packId}
        archetype={actor.archetype}
        emotion={actor.emotion ?? 'working'}
        tier={actor.tier ?? 'hero'}
        size={size}
        fps={fps ?? 60}
        phaseOffsetFrames={phaseOffsetFrames}
        startFrame={startFrame}
      />
    );
  }
  return (
    <PixelPackSprite
      packId={actor.packId}
      archetype={actor.archetype}
      state={actor.state}
      size={size}
      fps={fps}
      aura={actor.aura ?? null}
      pixelFx={actor.pixelFx ?? null}
      auraOpacity={auraOpacity}
      phaseOffsetFrames={phaseOffsetFrames}
      startFrame={startFrame}
      groundShadow={groundShadow}
      liveMotion={liveMotion}
    />
  );
};

/**
 * Deterministic multi-harmonic SVG acoustic ribbon replicating Kite Desktop's real
 * `VoiceWaveRibbon.tsx` (3 harmonic silk layers tapered by `sin(pi * u)^1.45` with gradient fill).
 */
export const VoiceWaveRibbonSvg: React.FC<{
  localFrame: number;
  width: number;
  height: number;
  amplitude?: number;
  idSuffix?: string;
}> = ({ localFrame, width, height, amplitude = 0.82, idSuffix = 'main' }) => {
  const phase = localFrame * 0.085;
  const midY = height * 0.52;
  const maxAmp = height * 0.34 * amplitude;
  const steps = 64;

  const layers = [
    {
      key: 'deep',
      freqA: 2.1,
      freqB: 4.3,
      speedA: 1.55,
      speedB: -2.1,
      ampScale: 0.96,
      phaseOffset: 0.0,
      strokeWidth: 2.6,
      fill: true,
      stroke: `url(#voiceWaveDeep-${idSuffix})`,
    },
    {
      key: 'core',
      freqA: 3.15,
      freqB: 6.4,
      speedA: 2.4,
      speedB: 3.1,
      ampScale: 1.0,
      phaseOffset: 1.45,
      strokeWidth: 2.2,
      fill: false,
      stroke: `url(#voiceWaveCore-${idSuffix})`,
    },
    {
      key: 'glint',
      freqA: 4.9,
      freqB: 8.6,
      speedA: -3.25,
      speedB: 4.35,
      ampScale: 0.64,
      phaseOffset: 2.85,
      strokeWidth: 1.3,
      fill: false,
      stroke: `url(#voiceWaveGlint-${idSuffix})`,
    },
  ] as const;

  const buildPath = (layer: (typeof layers)[number]) => {
    const pts: string[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const u = i / steps;
      const x = u * width;
      const env = Math.pow(Math.sin(Math.PI * u), 1.45);
      const waveA = Math.sin(u * Math.PI * layer.freqA - phase * layer.speedA + layer.phaseOffset);
      const waveB = Math.cos(u * Math.PI * layer.freqB + phase * layer.speedB + layer.phaseOffset * 0.6);
      const y = midY + (waveA * 0.68 + waveB * 0.32) * maxAmp * layer.ampScale * env;
      pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    return pts.join(' ');
  };

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ display: 'block', width: '100%', height }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`voiceWaveArea-${idSuffix}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(92,143,255,0.22)" />
          <stop offset="100%" stopColor="rgba(37,99,235,0)" />
        </linearGradient>
        <linearGradient id={`voiceWaveDeep-${idSuffix}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="rgba(59,130,246,0)" />
          <stop offset="22%" stopColor="rgba(59,130,246,0.42)" />
          <stop offset="50%" stopColor="rgba(96,165,250,0.58)" />
          <stop offset="78%" stopColor="rgba(59,130,246,0.42)" />
          <stop offset="100%" stopColor="rgba(59,130,246,0)" />
        </linearGradient>
        <linearGradient id={`voiceWaveCore-${idSuffix}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="rgba(92,143,255,0)" />
          <stop offset="22%" stopColor="rgba(92,143,255,0.85)" />
          <stop offset="50%" stopColor="rgba(180,225,255,0.98)" />
          <stop offset="78%" stopColor="rgba(92,143,255,0.85)" />
          <stop offset="100%" stopColor="rgba(92,143,255,0)" />
        </linearGradient>
        <linearGradient id={`voiceWaveGlint-${idSuffix}`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="rgba(224,242,254,0)" />
          <stop offset="25%" stopColor="rgba(186,230,253,0.68)" />
          <stop offset="50%" stopColor="rgba(255,255,255,0.92)" />
          <stop offset="75%" stopColor="rgba(186,230,253,0.68)" />
          <stop offset="100%" stopColor="rgba(224,242,254,0)" />
        </linearGradient>
      </defs>
      {layers.map((layer) => {
        const d = buildPath(layer);
        return (
          <g key={layer.key}>
            {layer.fill ? (
              <path d={`${d} L${width} ${height} L0 ${height} Z`} fill={`url(#voiceWaveArea-${idSuffix})`} />
            ) : null}
            <path d={d} fill="none" stroke={layer.stroke} strokeWidth={layer.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        );
      })}
    </svg>
  );
};

/**
 * Pure Sculptural Kite Code Symbol (`public/assets/kite-symbol.svg`) — Royal Cobalt dual-facet
 * vector mark with ZERO circular background, ZERO disc, and ZERO rings.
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
