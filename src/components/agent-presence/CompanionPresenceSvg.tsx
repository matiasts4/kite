import React from 'react';
import {
  AvatarAccessory,
  AvatarAura,
  AvatarChoice,
  AvatarMood,
  AvatarShapeCheeks,
  AvatarShapeFinish,
  AvatarShapeMouth,
  AvatarState,
  AvatarVariant,
  FORM_CENTERS,
  getFormPath,
} from './types';
import {
  StudioPalette,
  derivePaletteFromHex,
  shiftHexHue,
} from './palettes';
import {
  renderCompanionAccessory,
  renderCompanionBackAura,
  renderCompanionFrontAura,
} from './CompanionAccessoriesAndAuras';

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

  const finish: AvatarShapeFinish = avatar.finish ?? 'glossy';
  const mouth: AvatarShapeMouth = avatar.mouth ?? 'none';
  const cheeks: AvatarShapeCheeks = avatar.cheeks ?? 'none';
  const eyeSize = avatar.eyeSize ?? 1;
  const eyeSpacing = avatar.eyeSpacing ?? 1;

  const auraPalette = avatar.auraColor
    ? derivePaletteFromHex(avatar.auraColor)
    : palette;

  const configuredAura: AvatarAura = avatar.aura ?? 'none';
  const effectiveAura: AvatarAura =
    configuredAura !== 'none'
      ? configuredAura
      : state === 'running' && isRich
        ? 'pulse'
        : 'none';
  const accessory: AvatarAccessory = avatar.accessory ?? 'none';
  const hasAccessory = accessory !== 'none' && size >= 24;

  const featureInk =
    avatar.featureInk === 'dark' || avatar.featureInk === 'light'
      ? palette.visorInk
      : finish === 'neon'
        ? palette.rim
        : finish === 'outlined'
          ? palette.highlight
          : palette.visorInk;

  const gradId = `ap-body-grad-${uid}`;
  const vividGradId = `ap-vivid-grad-${uid}`;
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

  const gradientStart = shiftHexHue(palette.base, -26, 1.08, 0.08);
  const gradientEnd = shiftHexHue(palette.base, 36, 1.15, -0.04);

  const renderEyes = () => {
    const isHappy = poked || mood === 'greeting' || mood === 'excited' || avatar.eyes === 'happy';
    const isError = state === 'error';
    const eyeY = mouth !== 'none' ? center.y - 4.5 : center.y;

    if (avatar.eyes === 'visor') {
      const visorW = Math.min(68, 58 * eyeSize * (0.65 + eyeSpacing * 0.35));
      const visorH = Math.min(30, 24 * eyeSize);
      const vx = center.x - visorW / 2;
      const vy = eyeY - visorH / 2;
      const pupilSpread = 11.5 * eyeSpacing;
      return (
        <g data-ap-eyes="visor" className="ap-eyes ap-eyes--visor">
          <rect
            x={vx}
            y={vy}
            width={visorW}
            height={visorH}
            rx={visorH / 2}
            fill={palette.visorInk}
            stroke={palette.rim}
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <path
            d={`M ${vx + 8} ${vy + 3.5} L ${vx + Math.min(visorW - 8, 26)} ${vy + 3.5}`}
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
                    d={`M ${center.x - pupilSpread - 5.5} ${eyeY + 1.5} Q ${center.x - pupilSpread} ${eyeY - 6.5} ${center.x - pupilSpread + 5.5} ${eyeY + 1.5}`}
                    fill="none"
                    stroke={palette.rim}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                  <path
                    d={`M ${center.x + pupilSpread - 5.5} ${eyeY + 1.5} Q ${center.x + pupilSpread} ${eyeY - 6.5} ${center.x + pupilSpread + 5.5} ${eyeY + 1.5}`}
                    fill="none"
                    stroke={palette.rim}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                </>
              ) : (
                <>
                  <rect
                    x={center.x - pupilSpread - 5}
                    y={eyeY - 5}
                    width="10"
                    height="10"
                    rx="4.8"
                    fill={isError ? 'var(--status-failed, #f85149)' : palette.rim}
                  />
                  <rect
                    x={center.x + pupilSpread - 5}
                    y={eyeY - 5}
                    width="10"
                    height="10"
                    rx="4.8"
                    fill={isError ? 'var(--status-failed, #f85149)' : palette.rim}
                  />
                  {showCatchlights && (
                    <>
                      <circle cx={center.x - pupilSpread - 2} cy={eyeY - 2} r="1.8" fill="#FFFFFF" />
                      <circle cx={center.x + pupilSpread - 2} cy={eyeY - 2} r="1.8" fill="#FFFFFF" />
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
              y={eyeY - 1.5}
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
      const spread = 15 * eyeSpacing;
      const r = (isHappy ? 11 : 9.4) * eyeSize;
      const starPath = (cx: number, cy: number, rad: number) =>
        `M ${cx} ${cy - rad} Q ${cx + 2.2 * eyeSize} ${cy - 2.2 * eyeSize} ${cx + rad} ${cy} Q ${cx + 2.2 * eyeSize} ${cy + 2.2 * eyeSize} ${cx} ${cy + rad} Q ${cx - 2.2 * eyeSize} ${cy + 2.2 * eyeSize} ${cx - rad} ${cy} Q ${cx - 2.2 * eyeSize} ${cy - 2.2 * eyeSize} ${cx} ${cy - rad} Z`;
      return (
        <g data-ap-eyes="spark" className="ap-eyes ap-eyes--spark ap-eye-blink">
          {[-1, 1].map((side) => {
            const cx = center.x + side * spread;
            return (
              <g key={side}>
                <path d={starPath(cx, eyeY, r)} fill={featureInk} />
                {showCatchlights && (
                  <circle
                    className="ap-eye-pupils"
                    cx={cx - 2}
                    cy={eyeY - 2.2}
                    r={2.2 * eyeSize}
                    fill="#FFFFFF"
                    opacity="0.94"
                  />
                )}
              </g>
            );
          })}
        </g>
      );
    }

    if (avatar.eyes === 'wink') {
      const spread = 14.5 * eyeSpacing;
      const leftX = center.x - spread;
      const rightX = center.x + spread;
      const w = 11.5 * eyeSize;
      const h = 18 * eyeSize;
      return (
        <g data-ap-eyes="wink" className="ap-eyes ap-eyes--wink ap-eye-blink">
          <rect
            x={leftX - w / 2}
            y={eyeY - h / 2}
            width={w}
            height={h}
            rx={Math.min(w, h) / 2}
            fill={featureInk}
          />
          {showCatchlights && (
            <circle
              className="ap-eye-pupils"
              cx={leftX - w * 0.16}
              cy={eyeY - h * 0.22}
              r={2.4 * eyeSize}
              fill="#FFFFFF"
              opacity="0.94"
            />
          )}
          <path
            d={`M ${rightX - 7.5 * eyeSize} ${eyeY + 1.5} Q ${rightX} ${eyeY - 7.5 * eyeSize} ${rightX + 7.5 * eyeSize} ${eyeY + 1.5}`}
            fill="none"
            stroke={featureInk}
            strokeWidth={4.4 * Math.min(1.2, eyeSize)}
            strokeLinecap="round"
          />
        </g>
      );
    }

    if (avatar.eyes === 'squint' || isHappy) {
      const spread = 15 * eyeSpacing;
      return (
        <g data-ap-eyes={avatar.eyes} className="ap-eyes ap-eyes--squint ap-eye-blink">
          {[-1, 1].map((side) => {
            const cx = center.x + side * spread;
            if (isHappy) {
              const span = 7.5 * eyeSize;
              return (
                <path
                  key={side}
                  d={`M ${cx - span} ${eyeY + 2} Q ${cx} ${eyeY - 8 * eyeSize} ${cx + span} ${eyeY + 2}`}
                  fill="none"
                  stroke={featureInk}
                  strokeWidth={4.6 * Math.min(1.2, eyeSize)}
                  strokeLinecap="round"
                />
              );
            }
            const m = EYE_LAYOUT.squint;
            const w = m.width * eyeSize;
            const h = m.height * eyeSize;
            return (
              <rect
                key={side}
                x={cx - w / 2}
                y={eyeY - h / 2}
                width={w}
                height={h}
                rx={h / 2}
                fill={featureInk}
              />
            );
          })}
        </g>
      );
    }

    const metrics = avatar.eyes === 'dot' ? EYE_LAYOUT.dot : EYE_LAYOUT.oval;
    const halfSpread = (metrics.spread / 2) * eyeSpacing;
    const w = metrics.width * eyeSize;
    const h = metrics.height * eyeSize;

    return (
      <g data-ap-eyes={avatar.eyes} className="ap-eyes ap-eye-blink">
        {[-1, 1].map((side) => {
          const cx = center.x + side * halfSpread;
          const x = cx - w / 2;
          const y = eyeY - h / 2;
          return (
            <g key={side}>
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={Math.min(w, h) / 2}
                fill={featureInk}
              />
              {showCatchlights && (
                <g className="ap-eye-pupils">
                  <circle
                    cx={cx - w * 0.16}
                    cy={eyeY - h * 0.22}
                    r={(isRich ? 2.7 : 2.1) * Math.min(1.2, eyeSize)}
                    fill="#FFFFFF"
                    opacity="0.94"
                  />
                  {isRich && (
                    <circle
                      cx={cx + w * 0.16}
                      cy={eyeY + h * 0.2}
                      r={1.35 * Math.min(1.2, eyeSize)}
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
                  x2={x + w + 1}
                  y2={side < 0 ? y + 2 : y - 2}
                  stroke={featureInk}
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

  const renderMouthAndCheeks = () => {
    const my = center.y + 13.5;
    const cheekY = center.y + 8.5;
    const cheekSpread = 23 * Math.min(1.15, Math.max(0.9, eyeSpacing));

    return (
      <>
        {cheeks !== 'none' && size >= 24 && (
          <g data-ap-cheeks={cheeks} className="ap-cheeks" aria-hidden="true">
            {cheeks === 'blush' && (
              <>
                <ellipse cx={center.x - cheekSpread} cy={cheekY} rx="6.2" ry="3.4" fill="#FB7185" opacity="0.48" />
                <ellipse cx={center.x + cheekSpread} cy={cheekY} rx="6.2" ry="3.4" fill="#FB7185" opacity="0.48" />
              </>
            )}
            {cheeks === 'freckles' && (
              <>
                {[-1, 1].map((side) => {
                  const bx = center.x + side * cheekSpread;
                  return (
                    <g key={side} fill={featureInk} opacity="0.42">
                      <circle cx={bx - 2.6} cy={cheekY - 1} r="1.35" />
                      <circle cx={bx + 2.4} cy={cheekY - 0.6} r="1.35" />
                      <circle cx={bx} cy={cheekY + 2.2} r="1.25" />
                    </g>
                  );
                })}
              </>
            )}
            {cheeks === 'vents' && (
              <>
                {[-1, 1].map((side) => {
                  const bx = center.x + side * (cheekSpread + 1);
                  return (
                    <g key={side} stroke={featureInk} strokeWidth="1.9" strokeLinecap="round" opacity="0.52">
                      <line x1={bx - 4} y1={cheekY - 2.6} x2={bx + 4} y2={cheekY - 2.6} />
                      <line x1={bx - 3.2} y1={cheekY + 1.4} x2={bx + 3.2} y2={cheekY + 1.4} />
                    </g>
                  );
                })}
              </>
            )}
          </g>
        )}

        {mouth !== 'none' && (
          <g data-ap-mouth={mouth} className="ap-mouth" aria-hidden="true">
            {mouth === 'smile' && (
              <path
                d={`M ${center.x - 9.5} ${my - 1.5} Q ${center.x} ${my + 8} ${center.x + 9.5} ${my - 1.5}`}
                fill="none"
                stroke={featureInk}
                strokeWidth="3.4"
                strokeLinecap="round"
              />
            )}
            {mouth === 'cat' && (
              <path
                d={`M ${center.x - 10} ${my - 1} Q ${center.x - 5} ${my + 5.5} ${center.x} ${my - 0.5} Q ${center.x + 5} ${my + 5.5} ${center.x + 10} ${my - 1}`}
                fill="none"
                stroke={featureInk}
                strokeWidth="3.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {mouth === 'straight' && (
              <line
                x1={center.x - 8}
                y1={my + 1.5}
                x2={center.x + 8}
                y2={my + 1.5}
                stroke={featureInk}
                strokeWidth="3.4"
                strokeLinecap="round"
              />
            )}
            {mouth === 'wave' && (
              <path
                d={`M ${center.x - 11} ${my + 1} Q ${center.x - 5.5} ${my - 4} ${center.x} ${my + 1} T ${center.x + 11} ${my + 1}`}
                fill="none"
                stroke={featureInk}
                strokeWidth="3.1"
                strokeLinecap="round"
              />
            )}
          </g>
        )}
      </>
    );
  };

  const renderBodySurface = () => {
    switch (finish) {
      case 'matte':
        return (
          <>
            <path data-ap-body="true" data-ap-finish="matte" d={formPath} fill={palette.base} />
            <path
              d={formPath}
              fill="none"
              stroke={palette.deep}
              strokeWidth={isRich ? 1.8 : 2}
              strokeOpacity="0.45"
              aria-hidden="true"
            />
          </>
        );
      case 'glass':
        return (
          <>
            <path
              data-ap-body="true"
              data-ap-finish="glass"
              d={formPath}
              fill={`url(#${gradId})`}
              fillOpacity="0.62"
            />
            <g clipPath={`url(#${clipId})`} aria-hidden="true">
              <path d="M 8 18 L 62 -10 L 82 6 L 20 42 Z" fill="#FFFFFF" opacity="0.28" />
              <ellipse className="ap-sheen" cx="32" cy="20" rx="30" ry="18" fill={`url(#${sheenId})`} />
              <path d={formPath} fill="none" stroke="#FFFFFF" strokeWidth="3.4" strokeOpacity="0.52" />
            </g>
            <path d={formPath} fill="none" stroke={palette.rim} strokeWidth="2.1" strokeOpacity="0.86" aria-hidden="true" />
          </>
        );
      case 'neon':
        return (
          <>
            <path data-ap-body="true" data-ap-finish="neon" d={formPath} fill="#0d111a" />
            <g clipPath={`url(#${clipId})`} aria-hidden="true">
              <path d={formPath} fill={palette.base} fillOpacity="0.2" />
              <path d={formPath} fill="none" stroke={palette.base} strokeWidth="7" strokeOpacity="0.46" />
            </g>
            <path d={formPath} fill="none" stroke={palette.highlight} strokeWidth="3" aria-hidden="true" />
          </>
        );
      case 'gradient':
        return (
          <>
            <path data-ap-body="true" data-ap-finish="gradient" d={formPath} fill={`url(#${vividGradId})`} />
            <g clipPath={`url(#${clipId})`} aria-hidden="true">
              <ellipse className="ap-sheen" cx="34" cy="22" rx="35" ry="25" fill={`url(#${sheenId})`} />
            </g>
            <path d={formPath} fill="none" stroke={palette.rim} strokeWidth={isRich ? 1.8 : 2} strokeOpacity="0.65" aria-hidden="true" />
          </>
        );
      case 'outlined':
        return (
          <>
            <path data-ap-body="true" data-ap-finish="outlined" d={formPath} fill={palette.base} fillOpacity="0.16" />
            <path d={formPath} fill="none" stroke={palette.base} strokeWidth="4.6" strokeLinejoin="round" aria-hidden="true" />
            <path d={formPath} fill="none" stroke={palette.rim} strokeWidth="1.5" strokeOpacity="0.82" aria-hidden="true" />
          </>
        );
      case 'glossy':
      default:
        return (
          <>
            <path data-ap-body="true" data-ap-finish="glossy" d={formPath} fill={`url(#${gradId})`} />
            <g clipPath={`url(#${clipId})`} aria-hidden="true">
              <ellipse className="ap-sheen" cx="34" cy="22" rx="35" ry="25" fill={`url(#${sheenId})`} />
              {isRich && (
                <path d={formPath} fill="none" stroke={palette.rim} strokeWidth="3.2" strokeOpacity="0.44" />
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
          </>
        );
    }
  };

  return (
    <>
      <defs>
        <linearGradient id={gradId} x1="16%" y1="8%" x2="86%" y2="94%">
          <stop offset="0%" stopColor={palette.highlight} />
          <stop offset="50%" stopColor={palette.base} />
          <stop offset="100%" stopColor={palette.deep} />
        </linearGradient>
        <linearGradient id={vividGradId} x1="8%" y1="4%" x2="94%" y2="96%">
          <stop offset="0%" stopColor={gradientStart} />
          <stop offset="50%" stopColor={palette.base} />
          <stop offset="100%" stopColor={gradientEnd} />
        </linearGradient>
        <radialGradient id={sheenId} cx="32%" cy="20%" r="62%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.48" />
          <stop offset="60%" stopColor="#FFFFFF" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={rimBloomId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={auraPalette.highlight} stopOpacity="0.42" />
          <stop offset="52%" stopColor={auraPalette.base} stopOpacity="0.18" />
          <stop offset="100%" stopColor={auraPalette.base} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={orbitGradId} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor={auraPalette.rim} stopOpacity="0.22" />
          <stop offset="48%" stopColor={auraPalette.rim} stopOpacity="0.96" />
          <stop offset="100%" stopColor={auraPalette.highlight} stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id={radarGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={auraPalette.highlight} stopOpacity="0.05" />
          <stop offset="55%" stopColor={auraPalette.highlight} stopOpacity="0.72" />
          <stop offset="100%" stopColor={auraPalette.rim} stopOpacity="1" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={formPath} />
        </clipPath>
      </defs>

      {renderCompanionBackAura({
        isRich,
        state,
        effectiveAura,
        bodyOffsetY,
        rimBloomId,
        orbitGradId,
        radarGradId,
        auraPalette,
      })}

      <g transform={`translate(50 ${50 + bodyOffsetY}) scale(${bodyScale}) translate(-50 -50)`}>
        <g className="ap-tilt">
          <g className="ap-body">
            {renderBodySurface()}
            <g className="ap-face">
              {renderEyes()}
              {renderMouthAndCheeks()}
            </g>
            {renderCompanionAccessory(accessory, hasAccessory, palette)}
          </g>
        </g>
      </g>

      {renderCompanionFrontAura({
        isRich,
        effectiveAura,
        orbitGradId,
        auraPalette,
      })}
    </>
  );
};
