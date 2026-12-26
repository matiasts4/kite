import React from 'react';
import type { StudioPalette } from './palettes';
import type { AvatarAccessory, AvatarAura, AvatarState } from './types';

export function renderCompanionBackAura(params: {
  isRich: boolean;
  state: AvatarState;
  effectiveAura: AvatarAura;
  bodyOffsetY: number;
  rimBloomId: string;
  orbitGradId: string;
  radarGradId: string;
  auraPalette: StudioPalette;
}): React.ReactNode {
  const {
    isRich,
    state,
    effectiveAura,
    bodyOffsetY,
    rimBloomId,
    orbitGradId,
    radarGradId,
    auraPalette,
  } = params;
  if (!isRich && state !== 'needsYou' && state !== 'error') return null;

  return (
    <g className="ap-aura-layer ap-aura-layer--back" aria-hidden="true">
      {isRich && (
        <circle
          className="ap-ambient-bloom"
          cx="50"
          cy={50 + bodyOffsetY * 0.4}
          r={effectiveAura !== 'none' ? 50 : 44}
          fill={`url(#${rimBloomId})`}
        />
      )}

      {state === 'needsYou' && (
        <>
          <circle
            className="ap-needs-you-ring ap-needs-you-ring--a"
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="var(--warning, #f59e0b)"
            strokeWidth="2.6"
          />
          <circle
            className="ap-needs-you-ring ap-needs-you-ring--b"
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="var(--warning, #f59e0b)"
            strokeWidth="1.8"
          />
        </>
      )}

      {state === 'error' && (
        <circle
          className="ap-error-ring"
          cx="50"
          cy="50"
          r="44"
          fill="none"
          stroke="var(--status-failed, #f85149)"
          strokeWidth="2.4"
        />
      )}

      {isRich && effectiveAura === 'pulse' && (
        <g data-ap-aura="pulse" className="ap-aura ap-aura--pulse">
          <circle
            cx="50"
            cy="50"
            r="41"
            fill="none"
            stroke={auraPalette.highlight}
            strokeWidth="1.4"
            strokeOpacity="0.35"
          />
          <circle
            className="ap-aura__wave ap-aura__wave--1"
            cx="50"
            cy="50"
            r="37"
            fill="none"
            stroke={auraPalette.highlight}
            strokeWidth="2.6"
          />
          <circle
            className="ap-aura__wave ap-aura__wave--2"
            cx="50"
            cy="50"
            r="37"
            fill="none"
            stroke={auraPalette.rim}
            strokeWidth="2"
          />
        </g>
      )}

      {isRich && effectiveAura === 'orbit' && (
        <g data-ap-aura="orbit" className="ap-aura ap-aura--orbit-back">
          <g transform="rotate(-22 50 52)">
            <path
              d="M 2 52 A 48 18 0 0 1 98 52"
              fill="none"
              stroke={`url(#${orbitGradId})`}
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.58"
            />
          </g>
        </g>
      )}

      {isRich && effectiveAura === 'scan' && (
        <g data-ap-aura="scan" className="ap-aura ap-aura--scan">
          <circle
            cx="50"
            cy="50"
            r="45"
            fill="none"
            stroke={auraPalette.rim}
            strokeWidth="1.4"
            strokeOpacity="0.34"
          />
          <circle
            cx="50"
            cy="50"
            r="39"
            fill="none"
            stroke={auraPalette.highlight}
            strokeWidth="0.9"
            strokeOpacity="0.2"
            strokeDasharray="3 5"
          />
          <g stroke={auraPalette.rim} strokeWidth="1.8" strokeLinecap="round" opacity="0.72">
            <line x1="50" y1="1.5" x2="50" y2="6.5" />
            <line x1="50" y1="93.5" x2="50" y2="98.5" />
            <line x1="1.5" y1="50" x2="6.5" y2="50" />
            <line x1="93.5" y1="50" x2="98.5" y2="50" />
          </g>
          <g className="ap-aura__radar-sweep">
            <circle cx="50" cy="50" r="45" fill="none" stroke="transparent" strokeWidth="1" />
            <path
              d="M 50 5 A 45 45 0 0 1 92.3 65.4"
              fill="none"
              stroke={`url(#${radarGradId})`}
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle cx="92.3" cy="65.4" r="6.4" fill={auraPalette.highlight} opacity="0.36" />
            <circle cx="92.3" cy="65.4" r="3.4" fill={auraPalette.rim} />
            <circle cx="92.3" cy="65.4" r="1.4" fill="#FFFFFF" />
          </g>
        </g>
      )}
    </g>
  );
}

export function renderCompanionFrontAura(params: {
  isRich: boolean;
  effectiveAura: AvatarAura;
  orbitGradId: string;
  auraPalette: StudioPalette;
}): React.ReactNode {
  const { isRich, effectiveAura, orbitGradId, auraPalette } = params;
  if (!isRich || effectiveAura === 'none') return null;

  if (effectiveAura === 'orbit') {
    return (
      <g className="ap-aura-layer ap-aura-layer--front" aria-hidden="true">
        <g transform="rotate(-22 50 52)">
          <path
            className="ap-orbit-ribbon"
            d="M 98 52 A 48 18 0 0 1 2 52"
            fill="none"
            stroke={`url(#${orbitGradId})`}
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </g>
        <g transform="translate(50 52) rotate(-22) scale(1 0.375)">
          <g className="ap-orbit-spin">
            <circle cx="0" cy="0" r="48" fill="none" stroke="transparent" strokeWidth="1" />
            <g transform="translate(48 0) scale(1 2.667)">
              <circle cx="0" cy="0" r="7.2" fill={auraPalette.highlight} opacity="0.38" />
              <circle cx="0" cy="0" r="3.8" fill={auraPalette.rim} />
              <circle cx="-0.9" cy="-0.9" r="1.5" fill="#FFFFFF" />
            </g>
            <g transform="translate(-48 0) scale(1 2.667)">
              <circle cx="0" cy="0" r="4.6" fill={auraPalette.highlight} opacity="0.25" />
              <circle cx="0" cy="0" r="2.4" fill={auraPalette.highlight} />
            </g>
          </g>
        </g>
      </g>
    );
  }

  if (effectiveAura === 'matrix') {
    const star = (cx: number, cy: number, r: number) =>
      `M ${cx} ${cy - r} Q ${cx + r * 0.24} ${cy - r * 0.24} ${cx + r} ${cy} Q ${cx + r * 0.24} ${cy + r * 0.24} ${cx} ${cy + r} Q ${cx - r * 0.24} ${cy + r * 0.24} ${cx - r} ${cy} Q ${cx - r * 0.24} ${cy - r * 0.24} ${cx} ${cy - r} Z`;
    return (
      <g
        data-ap-aura="matrix"
        className="ap-aura-layer ap-aura-layer--front ap-aura ap-aura--matrix"
        aria-hidden="true"
      >
        <g className="ap-spark ap-spark--1">
          <circle cx="11" cy="20" r="8" fill={auraPalette.highlight} opacity="0.28" />
          <path d={star(11, 20, 6.8)} fill={auraPalette.rim} />
          <circle cx="11" cy="20" r="1.8" fill="#FFFFFF" />
        </g>
        <g className="ap-spark ap-spark--2">
          <circle cx="89" cy="17" r="7" fill={auraPalette.highlight} opacity="0.28" />
          <path d={star(89, 17, 5.8)} fill="#FFFFFF" />
        </g>
        <g className="ap-spark ap-spark--3">
          <circle cx="93" cy="52" r="5" fill={auraPalette.highlight} opacity="0.24" />
          <circle cx="93" cy="52" r="2.8" fill={auraPalette.rim} />
        </g>
        <g className="ap-spark ap-spark--4">
          <circle cx="7" cy="64" r="5" fill={auraPalette.highlight} opacity="0.24" />
          <circle cx="7" cy="64" r="2.6" fill={auraPalette.highlight} />
        </g>
        <g className="ap-spark ap-spark--5">
          <circle cx="86" cy="83" r="6" fill={auraPalette.highlight} opacity="0.28" />
          <path d={star(86, 83, 4.8)} fill={auraPalette.rim} />
        </g>
        <g className="ap-spark ap-spark--6">
          <circle cx="16" cy="86" r="4.5" fill={auraPalette.highlight} opacity="0.22" />
          <circle cx="16" cy="86" r="2.3" fill="#FFFFFF" />
        </g>
      </g>
    );
  }

  return null;
}

export function renderCompanionAccessory(
  accessory: AvatarAccessory,
  hasAccessory: boolean,
  palette: StudioPalette
): React.ReactNode {
  if (!hasAccessory) return null;

  switch (accessory) {
    case 'crown':
      return (
        <g className="ap-accessory ap-accessory--crown" data-ap-accessory="crown" aria-hidden="true">
          <path
            d="M 30 16 L 34 -3 L 44 7 L 50 -7 L 56 7 L 66 -3 L 70 16 Z"
            fill="#FBBF24"
            stroke="#78350F"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <rect x="30" y="13" width="40" height="5.5" rx="2.75" fill="#FDE68A" />
          <circle cx="50" cy="6.5" r="2.8" fill="#FFFFFF" />
        </g>
      );
    case 'wizard':
      return (
        <g className="ap-accessory ap-accessory--wizard" data-ap-accessory="wizard" aria-hidden="true">
          <ellipse cx="50" cy="14" rx="35" ry="7.8" fill="#312E81" stroke="#A5B4FC" strokeWidth="1.6" />
          <path
            d="M 27 13 L 47 -18 C 49 -21 53 -20 56 -14 L 73 13 Z"
            fill="#312E81"
            stroke="#A5B4FC"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M 32 8 Q 50 13 68 8" fill="none" stroke="#FBBF24" strokeWidth="3.4" strokeLinecap="round" />
          <circle cx="50" cy="-1.5" r="2.8" fill="#FDE68A" />
        </g>
      );
    case 'cap':
      return (
        <g className="ap-accessory ap-accessory--cap" data-ap-accessory="cap" aria-hidden="true">
          <path
            d="M 22 18 C 22 1 35 -4 50 -4 C 65 -4 78 1 78 18 Z"
            fill={palette.visorInk}
            stroke={palette.rim}
            strokeWidth="1.6"
          />
          <path d="M 68 12 L 92 15 C 94 18 90 22 82 21 L 64 18 Z" fill={palette.highlight} />
          <circle cx="50" cy="-4" r="3" fill={palette.rim} />
        </g>
      );
    case 'headphones':
      return (
        <g className="ap-accessory ap-accessory--headphones" data-ap-accessory="headphones" aria-hidden="true">
          <path
            d="M 9 50 C 9 14 25 -2 50 -2 C 75 -2 91 14 91 50"
            fill="none"
            stroke={palette.visorInk}
            strokeWidth="6"
            strokeLinecap="round"
          />
          <path
            d="M 11 48 C 11 16 26 0 50 0 C 74 0 89 16 89 48"
            fill="none"
            stroke={palette.rim}
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.72"
          />
          <rect x="2" y="38" width="12" height="24" rx="6" fill={palette.visorInk} stroke={palette.rim} strokeWidth="1.6" />
          <rect x="86" y="38" width="12" height="24" rx="6" fill={palette.visorInk} stroke={palette.rim} strokeWidth="1.6" />
          <rect x="5" y="45" width="3" height="10" rx="1.5" fill={palette.highlight} />
          <rect x="92" y="45" width="3" height="10" rx="1.5" fill={palette.highlight} />
        </g>
      );
    case 'glasses':
      return (
        <g className="ap-accessory ap-accessory--glasses" data-ap-accessory="glasses" aria-hidden="true">
          <line x1="18" y1="22" x2="82" y2="22" stroke="#92400E" strokeWidth="4" strokeLinecap="round" />
          <circle cx="37" cy="22" r="10.5" fill="#1E293B" stroke="#FBBF24" strokeWidth="2.4" />
          <circle cx="63" cy="22" r="10.5" fill="#1E293B" stroke="#FBBF24" strokeWidth="2.4" />
          <circle cx="37" cy="22" r="7" fill="#38BDF8" opacity="0.45" />
          <circle cx="63" cy="22" r="7" fill="#38BDF8" opacity="0.45" />
          <path d="M 33 18 L 38 18" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" opacity="0.85" />
          <path d="M 59 18 L 64 18" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" opacity="0.85" />
        </g>
      );
    case 'halo':
      return (
        <g className="ap-accessory ap-accessory--halo" data-ap-accessory="halo" aria-hidden="true">
          <ellipse cx="50" cy="-6" rx="25" ry="7" fill="none" stroke="#FDE68A" strokeWidth="4.5" opacity="0.45" />
          <ellipse cx="50" cy="-6" rx="25" ry="7" fill="none" stroke="#FBBF24" strokeWidth="2.6" />
        </g>
      );
    case 'antennae':
      return (
        <g className="ap-accessory ap-accessory--antennae" data-ap-accessory="antennae" aria-hidden="true">
          <path d="M 35 12 Q 28 -4 23 -10" fill="none" stroke={palette.rim} strokeWidth="3.2" strokeLinecap="round" />
          <path d="M 65 12 Q 72 -4 77 -10" fill="none" stroke={palette.rim} strokeWidth="3.2" strokeLinecap="round" />
          <circle cx="23" cy="-11" r="5" fill={palette.highlight} stroke={palette.rim} strokeWidth="1.5" />
          <circle cx="77" cy="-11" r="5" fill={palette.highlight} stroke={palette.rim} strokeWidth="1.5" />
        </g>
      );
    default:
      return null;
  }
}
