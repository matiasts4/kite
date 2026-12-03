import React from 'react';
import { Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';

interface KiteEmblemProps {
  size?: number;
  delay?: number;
  showOrbitalRing?: boolean;
}

/**
 * Renders Kite Code's official obsidian/gold/cyan squircle emblem (`brand/kite-symbol.png`)
 * framed inside a counter-rotating SVG precision orbital compass and concentric sheen.
 */
export const KiteEmblem: React.FC<KiteEmblemProps> = ({
  size = 188,
  delay = 0,
  showOrbitalRing = true,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const f = Math.max(0, frame - delay);
  const reveal = spring({
    frame: f,
    fps,
    config: { damping: 20, stiffness: 155, mass: 0.92 },
  });

  const sheenX = interpolate(f, [18, 62], [-140, 160], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const haloPulse = 0.78 + 0.14 * Math.sin((f / fps) * 2.0);
  const scale = interpolate(reveal, [0, 1], [0.84, 1]);
  const outerRot = interpolate(frame, [0, 600], [0, 48]);
  const innerRot = interpolate(frame, [0, 600], [0, -72]);

  const svgSize = Math.round(size * 1.72);
  const half = svgSize / 2;
  const rOuter = svgSize * 0.46;
  const rInner = svgSize * 0.38;

  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: reveal,
        transform: `scale(${scale})`,
      }}
    >
      {/* Layered radial moonlight + cyan aura (zero CSS blur filters) */}
      <div
        style={{
          position: 'absolute',
          inset: -size * 0.62,
          borderRadius: '50%',
          background:
            'radial-gradient(circle, rgba(56, 232, 255, 0.16) 0%, rgba(139, 184, 255, 0.10) 32%, rgba(217, 188, 126, 0.06) 52%, transparent 74%)',
          opacity: haloPulse * reveal,
          pointerEvents: 'none',
        }}
      />

      {/* Counter-rotating precision SVG compass + orbital arcs */}
      {showOrbitalRing && (
        <svg
          width={svgSize}
          height={svgSize}
          viewBox={`0 0 ${svgSize} ${svgSize}`}
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
            overflow: 'visible',
          }}
        >
          {/* Outer precision tick compass */}
          <g style={{ transformOrigin: `${half}px ${half}px`, transform: `rotate(${outerRot}deg)` }}>
            <circle
              cx={half}
              cy={half}
              r={rOuter}
              fill="none"
              stroke="rgba(214, 232, 255, 0.13)"
              strokeWidth={1.1}
              strokeDasharray="1.5 11.5"
            />
            <circle
              cx={half}
              cy={half}
              r={rOuter}
              fill="none"
              stroke={KITE_THEME.accentGold}
              strokeOpacity={0.36}
              strokeWidth={1.25}
              strokeDasharray={`${Math.round(rOuter * 0.65)} ${Math.round(rOuter * 5.65)}`}
              strokeLinecap="round"
            />
          </g>

          {/* Inner counter-rotating cyan & silver orbital ring with luminous node */}
          <g style={{ transformOrigin: `${half}px ${half}px`, transform: `rotate(${innerRot}deg)` }}>
            <circle
              cx={half}
              cy={half}
              r={rInner}
              fill="none"
              stroke="rgba(255, 255, 255, 0.08)"
              strokeWidth={1}
            />
            <circle
              cx={half}
              cy={half}
              r={rInner}
              fill="none"
              stroke={KITE_THEME.accentCyan}
              strokeOpacity={0.55}
              strokeWidth={1.5}
              strokeDasharray={`${Math.round(rInner * 0.9)} ${Math.round(rInner * 5.4)}`}
              strokeLinecap="round"
            />
            <circle
              cx={half + rInner}
              cy={half}
              r={3.2}
              fill={KITE_THEME.accentCyan}
            />
            <circle
              cx={half - rInner}
              cy={half}
              r={2.5}
              fill={KITE_THEME.accentGold}
            />
          </g>
        </svg>
      )}

      {/* Masked squircle emblem frame */}
      <div
        style={{
          position: 'relative',
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.23),
          overflow: 'hidden',
          boxShadow:
            '0 32px 72px -18px rgba(0, 0, 0, 0.96), 0 0 0 1px rgba(217, 188, 126, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.22)',
        }}
      >
        <Img
          src={staticFile('brand/kite-symbol.png')}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: 'block',
          }}
        />

        {/* Specular light sweep */}
        {f >= 16 && f <= 66 && (
          <div
            style={{
              position: 'absolute',
              inset: -24,
              background:
                'linear-gradient(112deg, transparent 36%, rgba(255, 255, 255, 0.30) 50%, transparent 64%)',
              transform: `translateX(${sheenX}%)`,
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
    </div>
  );
};
