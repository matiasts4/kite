import React from 'react';
import {
  AvatarAccessory,
  AvatarAura,
  AvatarChoice,
  AvatarMood,
  AvatarState,
  AvatarVariant,
  FORM_CENTERS,
  getFormPath,
} from './types';
import { StudioPalette } from './palettes';

interface CompanionPresenceSvgProps {
  uid: string;
  avatar: AvatarChoice;
  palette: StudioPalette;
  state: AvatarState;
  mood: AvatarMood;
  variant: AvatarVariant;
  size: number;
  poked: boolean;
}

const EYE_LAYOUT = {
  oval: { width: 11.5, height: 21.5, spread: 26 },
  dot: { width: 15.5, height: 15.5, spread: 29 },
  squint: { width: 17, height: 7.5, spread: 31 },
} as const;

export const CompanionPresenceSvg: React.FC<CompanionPresenceSvgProps> = ({
  uid,
  avatar,
  palette,
  state,
  mood,
  variant,
  size,
  poked,
}) => {
  const isRich = size >= 38 || variant !== 'avatar';
  const showCatchlights = size >= 22;
  const center = FORM_CENTERS[avatar.form] ?? FORM_CENTERS.squircle;
  const formPath = getFormPath(avatar.form);

  const configuredAura: AvatarAura = avatar.aura ?? 'none';
  const effectiveAura: AvatarAura =
    configuredAura !== 'none'
      ? configuredAura
      : state === 'running' && isRich
        ? 'pulse'
        : 'none';
  const accessory: AvatarAccessory = avatar.accessory ?? 'none';
  const hasAccessory = accessory !== 'none' && size >= 24;

  const gradId = `ap-body-grad-${uid}`;
  const sheenId = `ap-sheen-grad-${uid}`;
  const rimBloomId = `ap-bloom-${uid}`;
  const orbitGradId = `ap-orbit-grad-${uid}`;
  const radarGradId = `ap-radar-grad-${uid}`;
  const clipId = `ap-body-clip-${uid}`;

  const bodyScale = isRich
    ? hasAccessory && effectiveAura !== 'none'
      ? 0.66
      : hasAccessory
        ? 0.72
        : effectiveAura !== 'none'
          ? 0.7
          : 0.84
    : hasAccessory
      ? 0.82
      : 1;
  const bodyOffsetY = hasAccessory ? (isRich ? 7 : 5) : 0;

  const renderBackAura = () => {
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
              stroke={palette.highlight}
              strokeWidth="1.4"
              strokeOpacity="0.35"
            />
            <circle
              className="ap-aura__wave ap-aura__wave--1"
              cx="50"
              cy="50"
              r="37"
              fill="none"
              stroke={palette.highlight}
              strokeWidth="2.6"
            />
            <circle
              className="ap-aura__wave ap-aura__wave--2"
              cx="50"
              cy="50"
              r="37"
              fill="none"
              stroke={palette.rim}
              strokeWidth="2"
            />
          </g>
        )}

        {isRich && effectiveAura === 'orbit' && (
          <g data-ap-aura="orbit" className="ap-aura ap-aura--orbit-back">
            {/* Back arc of tilted 3D orbital track behind the companion */}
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
            {/* Centered circular HUD track + precision cardinal ticks */}
            <circle
              cx="50"
              cy="50"
              r="45"
              fill="none"
              stroke={palette.rim}
              strokeWidth="1.4"
              strokeOpacity="0.34"
            />
            <circle
              cx="50"
              cy="50"
              r="39"
              fill="none"
              stroke={palette.highlight}
              strokeWidth="0.9"
              strokeOpacity="0.2"
              strokeDasharray="3 5"
            />
            <g stroke={palette.rim} strokeWidth="1.8" strokeLinecap="round" opacity="0.72">
              <line x1="50" y1="1.5" x2="50" y2="6.5" />
              <line x1="50" y1="93.5" x2="50" y2="98.5" />
              <line x1="1.5" y1="50" x2="6.5" y2="50" />
              <line x1="93.5" y1="50" x2="98.5" y2="50" />
            </g>
            {/* Symmetric centering anchor guarantees dead-center rotation at (50, 50) */}
            <g className="ap-aura__radar-sweep">
              <circle cx="50" cy="50" r="45" fill="none" stroke="transparent" strokeWidth="1" />
              <path
                d="M 50 5 A 45 45 0 0 1 92.3 65.4"
                fill="none"
                stroke={`url(#${radarGradId})`}
                strokeWidth="3.2"
                strokeLinecap="round"
              />
              <circle cx="92.3" cy="65.4" r="6.4" fill={palette.highlight} opacity="0.36" />
              <circle cx="92.3" cy="65.4" r="3.4" fill={palette.rim} />
              <circle cx="92.3" cy="65.4" r="1.4" fill="#FFFFFF" />
            </g>
          </g>
        )}
      </g>
    );
  };

  const renderFrontAura = () => {
    if (!isRich || effectiveAura === 'none') return null;

    if (effectiveAura === 'orbit') {
      return (
        <g className="ap-aura-layer ap-aura-layer--front" aria-hidden="true">
          {/* Front arc wrapping over the companion + true elliptical orbiting satellite */}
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
                <circle cx="0" cy="0" r="7.2" fill={palette.highlight} opacity="0.38" />
                <circle cx="0" cy="0" r="3.8" fill={palette.rim} />
                <circle cx="-0.9" cy="-0.9" r="1.5" fill="#FFFFFF" />
              </g>
              <g transform="translate(-48 0) scale(1 2.667)">
                <circle cx="0" cy="0" r="4.6" fill={palette.highlight} opacity="0.25" />
                <circle cx="0" cy="0" r="2.4" fill={palette.highlight} />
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
            <circle cx="11" cy="20" r="8" fill={palette.highlight} opacity="0.28" />
            <path d={star(11, 20, 6.8)} fill={palette.rim} />
            <circle cx="11" cy="20" r="1.8" fill="#FFFFFF" />
          </g>
          <g className="ap-spark ap-spark--2">
            <circle cx="89" cy="17" r="7" fill={palette.highlight} opacity="0.28" />
            <path d={star(89, 17, 5.8)} fill="#FFFFFF" />
          </g>
          <g className="ap-spark ap-spark--3">
            <circle cx="93" cy="52" r="5" fill={palette.highlight} opacity="0.24" />
            <circle cx="93" cy="52" r="2.8" fill={palette.rim} />
          </g>
          <g className="ap-spark ap-spark--4">
            <circle cx="7" cy="64" r="5" fill={palette.highlight} opacity="0.24" />
            <circle cx="7" cy="64" r="2.6" fill={palette.highlight} />
          </g>
          <g className="ap-spark ap-spark--5">
            <circle cx="86" cy="83" r="6" fill={palette.highlight} opacity="0.28" />
            <path d={star(86, 83, 4.8)} fill={palette.rim} />
          </g>
          <g className="ap-spark ap-spark--6">
            <circle cx="16" cy="86" r="4.5" fill={palette.highlight} opacity="0.22" />
            <circle cx="16" cy="86" r="2.3" fill="#FFFFFF" />
          </g>
        </g>
      );
    }

    return null;
  };

  const renderAccessory = () => {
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
      default:
        return null;
    }
  };

  const renderEyes = () => {
    const isHappy = poked || mood === 'greeting' || mood === 'excited';
    const isError = state === 'error';

    if (avatar.eyes === 'visor') {
      const visorW = 58;
      const visorH = 24;
      const vx = center.x - visorW / 2;
      const vy = center.y - visorH / 2;
      return (
        <g data-ap-eyes="visor" className="ap-eyes ap-eyes--visor">
          <rect
            x={vx}
            y={vy}
            width={visorW}
            height={visorH}
            rx={12}
            fill={palette.visorInk}
            stroke={palette.rim}
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <path
            d={`M ${vx + 8} ${vy + 3.5} L ${vx + 26} ${vy + 3.5}`}
            stroke="#FFFFFF"
            strokeWidth="1.6"
            strokeLinecap="round"
            opacity="0.24"
          />
          <g className="ap-eye-pupils">
            <g className="ap-eye-blink">
              {isHappy ? (
                <>
                  <path
                    d={`M ${center.x - 17} ${center.y + 1.5} Q ${center.x - 11.5} ${center.y - 6.5} ${center.x - 6} ${center.y + 1.5}`}
                    fill="none"
                    stroke={palette.rim}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                  <path
                    d={`M ${center.x + 6} ${center.y + 1.5} Q ${center.x + 11.5} ${center.y - 6.5} ${center.x + 17} ${center.y + 1.5}`}
                    fill="none"
                    stroke={palette.rim}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                </>
              ) : (
                <>
                  <rect
                    x={center.x - 16.5}
                    y={center.y - 5}
                    width="10"
                    height="10"
                    rx="4.8"
                    fill={isError ? 'var(--status-failed, #f85149)' : palette.rim}
                  />
                  <rect
                    x={center.x + 6.5}
                    y={center.y - 5}
                    width="10"
                    height="10"
                    rx="4.8"
                    fill={isError ? 'var(--status-failed, #f85149)' : palette.rim}
                  />
                  {showCatchlights && (
                    <>
                      <circle cx={center.x - 13.5} cy={center.y - 2} r="1.8" fill="#FFFFFF" />
                      <circle cx={center.x + 9.5} cy={center.y - 2} r="1.8" fill="#FFFFFF" />
                    </>
                  )}
                </>
              )}
            </g>
          </g>
          {state === 'running' && isRich && (
            <rect
              className="ap-visor-scan"
              x={vx + 6}
              y={center.y - 1.5}
              width="18"
              height="3"
              rx="1.5"
              fill={palette.highlight}
              opacity="0.78"
            />
          )}
        </g>
      );
    }

    if (avatar.eyes === 'spark') {
      const spread = 15;
      const starPath = (cx: number, cy: number, r: number) =>
        `M ${cx} ${cy - r} Q ${cx + 2.2} ${cy - 2.2} ${cx + r} ${cy} Q ${cx + 2.2} ${cy + 2.2} ${cx} ${cy + r} Q ${cx - 2.2} ${cy + 2.2} ${cx - r} ${cy} Q ${cx - 2.2} ${cy - 2.2} ${cx} ${cy - r} Z`;
      return (
        <g data-ap-eyes="spark" className="ap-eyes ap-eyes--spark ap-eye-blink">
          {[-1, 1].map((side) => {
            const cx = center.x + side * spread;
            const cy = center.y;
            return (
              <g key={side}>
                <path d={starPath(cx, cy, isHappy ? 11 : 9.4)} fill={palette.visorInk} />
                {showCatchlights && (
                  <circle className="ap-eye-pupils" cx={cx - 2} cy={cy - 2.2} r="2.2" fill="#FFFFFF" opacity="0.94" />
                )}
              </g>
            );
          })}
        </g>
      );
    }

    if (avatar.eyes === 'squint' || isHappy) {
      const spread = 15;
      return (
        <g data-ap-eyes={avatar.eyes} className="ap-eyes ap-eyes--squint ap-eye-blink">
          {[-1, 1].map((side) => {
            const cx = center.x + side * spread;
            if (isHappy) {
              return (
                <path
                  key={side}
                  d={`M ${cx - 7.5} ${center.y + 2} Q ${cx} ${center.y - 8} ${cx + 7.5} ${center.y + 2}`}
                  fill="none"
                  stroke={palette.visorInk}
                  strokeWidth="4.8"
                  strokeLinecap="round"
                />
              );
            }
            const m = EYE_LAYOUT.squint;
            return (
              <rect
                key={side}
                x={cx - m.width / 2}
                y={center.y - m.height / 2}
                width={m.width}
                height={m.height}
                rx={m.height / 2}
                fill={palette.visorInk}
              />
            );
          })}
        </g>
      );
    }

    const metrics = EYE_LAYOUT[avatar.eyes] ?? EYE_LAYOUT.oval;
    const halfSpread = metrics.spread / 2;

    return (
      <g data-ap-eyes={avatar.eyes} className="ap-eyes ap-eye-blink">
        {[-1, 1].map((side) => {
          const cx = center.x + side * halfSpread;
          const x = cx - metrics.width / 2;
          const y = center.y - metrics.height / 2;
          return (
            <g key={side}>
              <rect
                x={x}
                y={y}
                width={metrics.width}
                height={metrics.height}
                rx={Math.min(metrics.width, metrics.height) / 2}
                fill={palette.visorInk}
              />
              {showCatchlights && (
                <g className="ap-eye-pupils">
                  <circle
                    cx={cx - metrics.width * 0.16}
                    cy={center.y - metrics.height * 0.22}
                    r={isRich ? 2.7 : 2.1}
                    fill="#FFFFFF"
                    opacity="0.94"
                  />
                  {isRich && (
                    <circle
                      cx={cx + metrics.width * 0.16}
                      cy={center.y + metrics.height * 0.2}
                      r={1.35}
                      fill={palette.rim}
                      opacity="0.76"
                    />
                  )}
                </g>
              )}
              {isError && (
                <line
                  x1={x - 1}
                  y1={side < 0 ? y - 2 : y + 2}
                  x2={x + metrics.width + 1}
                  y2={side < 0 ? y + 2 : y - 2}
                  stroke={palette.visorInk}
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              )}
            </g>
          );
        })}
      </g>
    );
  };

  return (
    <>
      <defs>
        <linearGradient id={gradId} x1="16%" y1="8%" x2="86%" y2="94%">
          <stop offset="0%" stopColor={palette.highlight} />
          <stop offset="50%" stopColor={palette.base} />
          <stop offset="100%" stopColor={palette.deep} />
        </linearGradient>
        <radialGradient id={sheenId} cx="32%" cy="20%" r="62%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
          <stop offset="60%" stopColor="#FFFFFF" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={rimBloomId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={palette.highlight} stopOpacity="0.42" />
          <stop offset="52%" stopColor={palette.base} stopOpacity="0.18" />
          <stop offset="100%" stopColor={palette.base} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={orbitGradId} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor={palette.rim} stopOpacity="0.22" />
          <stop offset="48%" stopColor={palette.rim} stopOpacity="0.96" />
          <stop offset="100%" stopColor={palette.highlight} stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id={radarGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={palette.highlight} stopOpacity="0.05" />
          <stop offset="55%" stopColor={palette.highlight} stopOpacity="0.72" />
          <stop offset="100%" stopColor={palette.rim} stopOpacity="1" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={formPath} />
        </clipPath>
      </defs>

      {renderBackAura()}

      <g transform={`translate(50 ${50 + bodyOffsetY}) scale(${bodyScale}) translate(-50 -50)`}>
        <g className="ap-tilt">
          <g className="ap-body">
            <path data-ap-body="true" d={formPath} fill={`url(#${gradId})`} />

            <g clipPath={`url(#${clipId})`} aria-hidden="true">
              <ellipse className="ap-sheen" cx="34" cy="22" rx="35" ry="25" fill={`url(#${sheenId})`} />
              {isRich && (
                <path
                  d={formPath}
                  fill="none"
                  stroke={palette.rim}
                  strokeWidth="3.2"
                  strokeOpacity="0.44"
                />
              )}
            </g>

            <path
              d={formPath}
              fill="none"
              stroke={palette.rim}
              strokeWidth={isRich ? 1.6 : 1.8}
              strokeOpacity={isRich ? 0.56 : 0.42}
              aria-hidden="true"
            />

            <g className="ap-face">{renderEyes()}</g>
            {renderAccessory()}
          </g>
        </g>
      </g>

      {renderFrontAura()}
    </>
  );
};
