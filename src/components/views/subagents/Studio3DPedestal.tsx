import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  buildPedestalSnapshotCacheKey,
  PEDESTAL_ACCENT_HEX,
  resolvePedestalHeightForWidth,
  resolvePedestalWidthBucket,
  type Studio3DPedestalAccent,
  type Studio3DPedestalKind,
  type Studio3DPedestalSpec,
} from '../../agent-presence/studio3d/studio3dPedestalBuilder';
import { isWebGLSupported } from '../../agent-presence/studio3d/studio3dRenderer';
import {
  getCachedStudio3DPedestalSnapshot,
  requestStudio3DPedestalSnapshot,
} from '../../agent-presence/studio3d/studio3dSnapshotPool';

export interface Studio3DPedestalProps {
  kind: Studio3DPedestalKind;
  accent: Studio3DPedestalAccent;
  active?: boolean;
  width: number;
  className?: string;
}

/**
 * Clean isometric SVG fallback used during the brief first offscreen Three.js bake
 * or when WebGL is disabled (e.g., jsdom tests / software fallback hosts).
 */
const PedestalFallbackSvg: React.FC<{
  kind: Studio3DPedestalKind;
  accent: Studio3DPedestalAccent;
  active: boolean;
  width: number;
  height: number;
}> = ({ kind, accent, active, width, height }) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const hex = PEDESTAL_ACCENT_HEX[accent];

  if (kind === 'alpha') {
    return (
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
    );
  }

  const isSecondary = kind === 'secondary';
  return (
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
          <stop offset="0%" stopColor="#000000" stopOpacity={isSecondary ? 0.52 : 0.68} />
          <stop offset="68%" stopColor="#000000" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-ctop`} cx="45%" cy="32%" r="68%">
          <stop offset="0%" stopColor={isSecondary ? '#293140' : '#354054'} />
          <stop offset="65%" stopColor={isSecondary ? '#1c222d' : '#232b3a'} />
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
        strokeOpacity={isSecondary ? 0.32 : active ? 0.85 : 0.52}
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
  );
};

/**
 * Renders a real Three.js 3D sculpted platform via Kite's shared offscreen `studio3dSnapshotPool`
 * (0 extra live WebGL contexts, LRU + IndexedDB cached, matching CLOVER-POD studio lighting).
 */
export const Studio3DPedestal: React.FC<Studio3DPedestalProps> = React.memo(
  ({ kind, accent, active = false, width, className = '' }) => {
    const webglSupported = useMemo(() => isWebGLSupported(), []);
    const spec = useMemo<Studio3DPedestalSpec>(
      () => ({ kind, accent, active }),
      [kind, accent, active],
    );
    const height = resolvePedestalHeightForWidth(width);
    const bucket = resolvePedestalWidthBucket(width);
    const cacheKey = useMemo(
      () => buildPedestalSnapshotCacheKey(spec, bucket),
      [spec, bucket],
    );

    const [snapshotUrl, setSnapshotUrl] = useState<string | null>(() =>
      getCachedStudio3DPedestalSnapshot(spec, width),
    );

    useEffect(() => {
      const cached = getCachedStudio3DPedestalSnapshot(spec, width);
      if (cached) {
        setSnapshotUrl((prev) => (prev === cached ? prev : cached));
        return undefined;
      }
      if (!webglSupported) {
        setSnapshotUrl(null);
        return undefined;
      }

      const controller = new AbortController();
      void requestStudio3DPedestalSnapshot(spec, width, {
        signal: controller.signal,
      }).then((url) => {
        if (!controller.signal.aborted && url) {
          setSnapshotUrl((prev) => (prev === url ? prev : url));
        }
      });
      return () => {
        controller.abort();
      };
    }, [cacheKey, spec, webglSupported, width]);

    return (
      <span
        className={`swarm-pedestal-3d swarm-pedestal-3d--${kind}${className ? ` ${className}` : ''}`}
        data-pedestal-kind={kind}
        data-pedestal-accent={accent}
        data-pedestal-active={active ? 'true' : 'false'}
        data-pedestal-render={snapshotUrl ? 'studio3d' : 'fallback'}
        style={{ width, height }}
        aria-hidden="true"
      >
        {snapshotUrl ? (
          <img
            src={snapshotUrl}
            alt=""
            width={width}
            height={height}
            draggable={false}
            className="swarm-pedestal-3d__img"
          />
        ) : (
          <PedestalFallbackSvg
            kind={kind}
            accent={accent}
            active={active}
            width={width}
            height={height}
          />
        )}
      </span>
    );
  },
);
Studio3DPedestal.displayName = 'Studio3DPedestal';
