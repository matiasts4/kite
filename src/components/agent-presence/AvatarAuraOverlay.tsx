import React from 'react';
import { derivePaletteFromHex, hexToHueDegrees } from './palettes';
import type { AvatarAura, AvatarCharacterStyle, AvatarState } from './types';

export interface PixelCharacterVisualEffect {
  filter?: string;
  transform?: string;
}

/**
 * Computes crisp GPU-accelerated filter & transform overrides for PixelFX characters
 * without blurring pixel edges or running JS rAF loops.
 */
export function computePixelCharacterVisualEffect(
  style: AvatarCharacterStyle | undefined
): PixelCharacterVisualEffect {
  if (!style) return {};
  const { tintMode, tintColor, flipX, scale } = style;
  const hueDeg = hexToHueDegrees(tintColor);

  let filter: string | undefined;
  switch (tintMode) {
    case 'hue':
      filter = `hue-rotate(${hueDeg}deg) saturate(1.14)`;
      break;
    case 'tint': {
      const shifted = ((hueDeg - 38) % 360 + 360) % 360;
      filter = `sepia(0.58) hue-rotate(${shifted}deg) saturate(2.15) contrast(1.06)`;
      break;
    }
    case 'neon':
      filter = `contrast(1.08) saturate(1.25) drop-shadow(0 0 2px ${tintColor}) drop-shadow(0 0 8px ${tintColor})`;
      break;
    case 'monochrome': {
      const shifted = ((hueDeg - 42) % 360 + 360) % 360;
      filter = `grayscale(1) sepia(0.95) hue-rotate(${shifted}deg) saturate(2.55) contrast(1.12)`;
      break;
    }
    case 'original':
    default:
      filter = undefined;
      break;
  }

  const transforms: string[] = [];
  if (flipX) transforms.push('scaleX(-1)');
  if (scale !== 1) transforms.push(`scale(${scale.toFixed(2)})`);

  return {
    ...(filter ? { filter } : {}),
    ...(transforms.length > 0 ? { transform: transforms.join(' ') } : {}),
  };
}

export interface AvatarAuraOverlayProps {
  uid: string;
  aura: AvatarAura;
  color: string;
  state: AvatarState;
  layer: 'back' | 'front';
}

/**
 * Shared compositor-safe SVG aura overlay for Pixel Characters (`pulse`, `orbit`, `matrix`, `scan`).
 * Mirrors CompanionPresenceSvg auras so Pixel Characters gain full visual effect parity.
 */
export const AvatarAuraOverlay: React.FC<AvatarAuraOverlayProps> = ({
  uid,
  aura,
  color,
  state,
  layer,
}) => {
  if (aura === 'none') return null;

  const palette = derivePaletteFromHex(color);
  const rimBloomId = `ap-char-bloom-${uid}`;
  const orbitGradId = `ap-char-orbit-${uid}`;
  const radarGradId = `ap-char-radar-${uid}`;

  if (layer === 'back') {
    return (
      <svg
        aria-hidden="true"
        className="ap-char-aura ap-char-aura--back"
        data-ap-aura={aura}
        data-state={state}
        viewBox="0 0 100 100"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient id={rimBloomId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={palette.highlight} stopOpacity="0.4" />
            <stop offset="56%" stopColor={palette.base} stopOpacity="0.18" />
            <stop offset="100%" stopColor={palette.base} stopOpacity="0" />
          </radialGradient>
          <linearGradient id={orbitGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={palette.rim} stopOpacity="0.22" />
            <stop offset="50%" stopColor={palette.rim} stopOpacity="0.96" />
            <stop offset="100%" stopColor={palette.highlight} stopOpacity="0.45" />
          </linearGradient>
          <linearGradient id={radarGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={palette.highlight} stopOpacity="0.06" />
            <stop offset="55%" stopColor={palette.highlight} stopOpacity="0.72" />
            <stop offset="100%" stopColor={palette.rim} stopOpacity="1" />
          </linearGradient>
        </defs>

        <circle
          className="ap-ambient-bloom"
          cx="50"
          cy="50"
          r="48"
          fill={`url(#${rimBloomId})`}
        />

        {aura === 'pulse' && (
          <g className="ap-aura ap-aura--pulse">
            <circle
              cx="50"
              cy="50"
              r="42"
              fill="none"
              stroke={palette.highlight}
              strokeWidth="1.5"
              strokeOpacity="0.38"
            />
            <circle
              className="ap-aura__wave ap-aura__wave--1"
              cx="50"
              cy="50"
              r="38"
              fill="none"
              stroke={palette.highlight}
              strokeWidth="2.6"
            />
            <circle
              className="ap-aura__wave ap-aura__wave--2"
              cx="50"
              cy="50"
              r="38"
              fill="none"
              stroke={palette.rim}
              strokeWidth="2"
            />
          </g>
        )}

        {aura === 'orbit' && (
          <g className="ap-aura ap-aura--orbit-back">
            <g transform="rotate(-20 50 54)">
              <path
                d="M 2 54 A 48 18 0 0 1 98 54"
                fill="none"
                stroke={`url(#${orbitGradId})`}
                strokeWidth="2.4"
                strokeLinecap="round"
                opacity="0.62"
              />
            </g>
          </g>
        )}

        {aura === 'scan' && (
          <g className="ap-aura ap-aura--scan">
            <circle
              cx="50"
              cy="50"
              r="45"
              fill="none"
              stroke={palette.rim}
              strokeWidth="1.5"
              strokeOpacity="0.4"
            />
            <circle
              cx="50"
              cy="50"
              r="39"
              fill="none"
              stroke={palette.highlight}
              strokeWidth="1"
              strokeOpacity="0.24"
              strokeDasharray="3 5"
            />
            <g className="ap-aura__radar-sweep">
              <path
                d="M 50 5 A 45 45 0 0 1 92.3 65.4"
                fill="none"
                stroke={`url(#${radarGradId})`}
                strokeWidth="3.2"
                strokeLinecap="round"
              />
              <circle cx="92.3" cy="65.4" r="3.4" fill={palette.rim} />
            </g>
          </g>
        )}
      </svg>
    );
  }

  if (aura !== 'orbit' && aura !== 'matrix') return null;

  const star = (cx: number, cy: number, r: number) =>
    `M ${cx} ${cy - r} Q ${cx + r * 0.24} ${cy - r * 0.24} ${cx + r} ${cy} Q ${cx + r * 0.24} ${cy + r * 0.24} ${cx} ${cy + r} Q ${cx - r * 0.24} ${cy + r * 0.24} ${cx - r} ${cy} Q ${cx - r * 0.24} ${cy - r * 0.24} ${cx} ${cy - r} Z`;

  return (
    <svg
      aria-hidden="true"
      className="ap-char-aura ap-char-aura--front"
      data-ap-aura-front={aura}
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={`${orbitGradId}-f`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor={palette.rim} stopOpacity="0.22" />
          <stop offset="50%" stopColor={palette.rim} stopOpacity="0.96" />
          <stop offset="100%" stopColor={palette.highlight} stopOpacity="0.45" />
        </linearGradient>
      </defs>

      {aura === 'orbit' && (
        <g>
          <g transform="rotate(-20 50 54)">
            <path
              className="ap-orbit-ribbon"
              d="M 98 54 A 48 18 0 0 1 2 54"
              fill="none"
              stroke={`url(#${orbitGradId}-f)`}
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </g>
          <circle cx="88" cy="40" r="3.6" fill={palette.rim} />
          <circle cx="13" cy="67" r="2.6" fill={palette.highlight} />
        </g>
      )}

      {aura === 'matrix' && (
        <g className="ap-aura ap-aura--matrix">
          <g className="ap-spark ap-spark--1">
            <path d={star(12, 20, 6.2)} fill={palette.rim} />
          </g>
          <g className="ap-spark ap-spark--2">
            <path d={star(88, 18, 5.4)} fill={palette.highlight} />
          </g>
          <g className="ap-spark ap-spark--3">
            <circle cx="92" cy="52" r="2.8" fill={palette.rim} />
          </g>
          <g className="ap-spark ap-spark--4">
            <circle cx="8" cy="64" r="2.6" fill={palette.highlight} />
          </g>
          <g className="ap-spark ap-spark--5">
            <path d={star(85, 82, 4.8)} fill={palette.rim} />
          </g>
        </g>
      )}
    </svg>
  );
};
