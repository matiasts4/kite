import React, { useId } from 'react';

export type SwarmPedestalKind = 'alpha' | 'primary' | 'secondary';
export type SwarmPedestalAccent = 'mint' | 'ochre' | 'cobalt' | 'lilac' | 'slate';

export const SWARM_PEDESTAL_ASPECT = 1.62;

export const PEDESTAL_ACCENT_HEX: Readonly<Record<SwarmPedestalAccent, string>> = {
  mint: '#5de0b2',
  ochre: '#e8b55d',
  cobalt: '#6da8ff',
  lilac: '#a792f6',
  slate: '#64748b',
};

export function resolvePedestalHeightForWidth(width: number): number {
  return Math.round(width / SWARM_PEDESTAL_ASPECT);
}

export interface SwarmPedestalProps {
  kind: SwarmPedestalKind;
  accent: SwarmPedestalAccent;
  active?: boolean;
  width: number;
  className?: string;
}

/**
 * Pure vector isometric SVG pedestal for the Swarm spatial stage (0 WebGL contexts, 0 GPU bake cost).
 */
export const SwarmPedestal: React.FC<SwarmPedestalProps> = React.memo(
  ({ kind, accent, active = false, width, className = '' }) => {
    const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const height = resolvePedestalHeightForWidth(width);
    const hex = PEDESTAL_ACCENT_HEX[accent];

    return (
      <span
        className={`swarm-pedestal-3d swarm-pedestal-3d--${kind}${className ? ` ${className}` : ''}`}
        data-pedestal-kind={kind}
        data-pedestal-accent={accent}
        data-pedestal-active={active ? 'true' : 'false'}
        data-pedestal-render="svg"
        style={{ width, height }}
        aria-hidden="true"
      >
        {kind === 'alpha' ? (
          <svg
            width={width}
            height={height}
            viewBox="0 0 240 148"
            aria-hidden="true"
            focusable="false"
            className="swarm-pedestal-3d__fallback"
          >
            <defs>
              <radialGradient id={`${uid}-sh`} cx="50%" cy="56%" r="48%">
                <stop offset="0%" stopColor="#000000" stopOpacity="0.72" />
                <stop offset="65%" stopColor="#000000" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0" />
              </radialGradient>
              <linearGradient id={`${uid}-top`} x1="15%" y1="10%" x2="85%" y2="90%">
                <stop offset="0%" stopColor="#353f52" />
                <stop offset="52%" stopColor="#232a38" />
                <stop offset="100%" stopColor="#161b25" />
              </linearGradient>
            </defs>
            <ellipse cx="120" cy="108" rx="94" ry="30" fill={`url(#${uid}-sh)`} />
            <path
              d="M 46 86 C 46 66, 80 56, 120 56 C 160 56, 194 66, 194 86 L 194 100 C 194 118, 160 128, 120 128 C 80 128, 46 118, 46 100 Z"
              fill="#141923"
              stroke="rgba(255,255,255,0.10)"
              strokeWidth="1"
            />
            <path
              d="M 36 74 C 36 52, 74 42, 120 42 C 166 42, 204 52, 204 74 L 204 84 C 204 104, 166 114, 120 114 C 74 114, 36 104, 36 84 Z"
              fill={hex}
              fillOpacity={active ? 0.56 : 0.34}
            />
            <path
              d="M 32 64 C 32 42, 72 32, 120 32 C 168 32, 208 42, 208 64 L 208 75 C 208 95, 168 105, 120 105 C 72 105, 32 95, 32 75 Z"
              fill={`url(#${uid}-top)`}
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1.2"
            />
            <ellipse
              cx="120"
              cy="66"
              rx="62"
              ry="24"
              fill="#161b25"
              stroke={hex}
              strokeOpacity={active ? 0.65 : 0.36}
              strokeWidth="1.4"
            />
          </svg>
        ) : (
          <svg
            width={width}
            height={height}
            viewBox="0 0 180 111"
            aria-hidden="true"
            focusable="false"
            className="swarm-pedestal-3d__fallback"
          >
            <defs>
              <radialGradient id={`${uid}-csh`} cx="50%" cy="54%" r="48%">
                <stop offset="0%" stopColor="#000000" stopOpacity={kind === 'secondary' ? 0.52 : 0.68} />
                <stop offset="68%" stopColor="#000000" stopOpacity="0.16" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0" />
              </radialGradient>
              <radialGradient id={`${uid}-ctop`} cx="45%" cy="32%" r="68%">
                <stop offset="0%" stopColor={kind === 'secondary' ? '#293140' : '#354054'} />
                <stop offset="65%" stopColor={kind === 'secondary' ? '#1c222d' : '#232b3a'} />
                <stop offset="100%" stopColor="#141822" />
              </radialGradient>
            </defs>
            <ellipse cx="90" cy="78" rx="68" ry="23" fill={`url(#${uid}-csh)`} />
            <ellipse cx="90" cy="66" rx="56" ry="21" fill="#141923" />
            <ellipse
              cx="90"
              cy="60"
              rx="61"
              ry="23"
              fill="none"
              stroke={hex}
              strokeOpacity={kind === 'secondary' ? 0.32 : active ? 0.85 : 0.52}
              strokeWidth="3.5"
            />
            <ellipse
              cx="90"
              cy="54"
              rx="62"
              ry="24"
              fill={`url(#${uid}-ctop)`}
              stroke="rgba(255,255,255,0.20)"
              strokeWidth="1.1"
            />
            <ellipse
              cx="90"
              cy="53"
              rx="44"
              ry="16"
              fill="none"
              stroke="rgba(255,255,255,0.14)"
              strokeWidth="1"
            />
          </svg>
        )}
      </span>
    );
  },
);
SwarmPedestal.displayName = 'SwarmPedestal';
