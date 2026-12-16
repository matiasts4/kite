import React from 'react';
import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { EDITORIAL_STAGE, type EditorialAccentKey, KITE_MOTION, KITE_THEME } from '../theme';

export interface EditorialStageCardProps {
  /** Subtle uppercase tracked chapter/step kicker (e.g. "01 · SWARM"). */
  kicker?: string;
  /** Primary display title in the unified header bar. */
  title: string;
  /** Right-side telemetry pill text (overridden if `telemetryContent` is provided). */
  telemetryLabel?: string;
  /** Optional rich JSX inside the right-side telemetry pill. */
  telemetryContent?: React.ReactNode;
  /** Optional subtle footer capability rail. */
  footerText?: string;
  /** Micro-accent color key (`amber` | `cyan` | `emerald` | `cobalt` | `gold`). */
  accent?: EditorialAccentKey;
  /** Optional dynamic hex override for phase-driven accents. */
  accentHex?: string;
  /** Explicit chassis width (defaults to `EDITORIAL_STAGE.widthLandscape` / `widthPortrait`). */
  width?: number;
  /** Explicit chassis height (optional; otherwise uses `minHeight`). */
  height?: number;
  /** Minimum chassis height (defaults to `EDITORIAL_STAGE.minHeightLandscape` / `minHeightPortrait`). */
  minHeight?: number;
  /** Total scene duration in frames for subtle optical drift and optional exit settle. */
  sceneFrames?: number;
  /** Weighted entrance settle duration in frames (default 32f). */
  enterDurationFrames?: number;
  /** Optional calm exit fade duration in frames at the end of `sceneFrames` (default 0). */
  exitFadeFrames?: number;
  /** Optional 0..1 specular sheen sweep progress across the chassis. */
  sheenProgress?: number;
  /** Optional 0..1 intensity for the top 1px specular rim highlight. */
  rimHighlight?: number;
  /** Optional extra 2.5D transform string applied to the outer stage wrapper. */
  outerTransform?: string;
  /** Optional opacity multiplier for header + body when cross-fading an alternate state. */
  contentOpacity?: number;
  /** Optional full-chassis overlay (e.g. standby capsule before ignition). */
  overlayContent?: React.ReactNode;
  children: React.ReactNode;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(226, 192, 134, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Unified machined warm-obsidian architectural stage card foundation.
 *
 * Shared across all Remotion editorial cards and chapter bridges so chassis geometry,
 * 1px specular top rim, hairline divider, typography, and weighted entrance choreography
 * remain 100% synchronized. Zero CSS blur filters or SVG turbulence.
 */
export const EditorialStageCard: React.FC<EditorialStageCardProps> = ({
  kicker,
  title,
  telemetryLabel,
  telemetryContent,
  footerText,
  accent = 'amber',
  accentHex,
  width: widthOverride,
  height: heightOverride,
  minHeight: minHeightOverride,
  sceneFrames = 180,
  enterDurationFrames = 32,
  exitFadeFrames = 0,
  sheenProgress = 0,
  rimHighlight = 0.55,
  outerTransform = '',
  contentOpacity = 1,
  overlayContent,
  children,
}) => {
  const frame = useCurrentFrame();
  const { width: stageWidth, height: stageHeight } = useVideoConfig();
  const isPortrait = stageHeight > stageWidth;

  const resolvedAccent = accentHex ?? EDITORIAL_STAGE.accents[accent];

  // Weighted architectural entrance (~32f calm opacity + 12px vertical settle)
  const enterProgress = interpolate(frame, [0, enterDurationFrames], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const exitOpacity =
    exitFadeFrames > 0
      ? interpolate(
          frame,
          [Math.max(0, sceneFrames - exitFadeFrames), sceneFrames],
          [1, 0],
          {
            easing: KITE_MOTION.easeCinematic,
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          },
        )
      : 1;

  const opticalDrift = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.994, 1.008], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const settleY = interpolate(enterProgress, [0, 1], [12, 0]);
  const chassisOpacity = enterProgress * exitOpacity;

  const boxW =
    widthOverride ?? (isPortrait ? EDITORIAL_STAGE.widthPortrait : EDITORIAL_STAGE.widthLandscape);
  const boxMinH =
    minHeightOverride ??
    (isPortrait ? EDITORIAL_STAGE.minHeightPortrait : EDITORIAL_STAGE.minHeightLandscape);

  // Specular 108deg sheen sweep
  const sheenX = interpolate(sheenProgress, [0, 1], [-125, 135]);
  const sheenOpacity =
    sheenProgress > 0 && sheenProgress < 1
      ? interpolate(sheenProgress, [0, 0.22, 0.72, 1], [0, 0.85, 0.45, 0])
      : 0;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: chassisOpacity,
        transform: `${outerTransform} translate3d(0, ${settleY.toFixed(2)}px, 0) scale(${opticalDrift.toFixed(5)})`.trim(),
        willChange: 'transform, opacity',
      }}
    >
      {/* Outer 1px Machined Perimeter Hairline (`rounded-dialog` 14px) */}
      <div
        style={{
          position: 'relative',
          width: boxW,
          height: heightOverride,
          minHeight: heightOverride ? undefined : boxMinH,
          borderRadius: EDITORIAL_STAGE.borderRadiusOuter,
          padding: 1,
          background: `linear-gradient(180deg, ${hexToRgba(resolvedAccent, 0.34)} 0%, ${EDITORIAL_STAGE.rimStrokeRest} 44%, rgba(255, 255, 255, 0.05) 100%)`,
          boxShadow: EDITORIAL_STAGE.shadowChassis,
          boxSizing: 'border-box',
        }}
      >
        {/* Inner Recessed Obsidian Surface (`13px` concentric) */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: heightOverride ? '100%' : undefined,
            minHeight: heightOverride ? undefined : boxMinH - 2,
            borderRadius: EDITORIAL_STAGE.borderRadiusInner,
            background: EDITORIAL_STAGE.surfaceGradient,
            boxShadow: EDITORIAL_STAGE.insetShadow,
            overflow: 'hidden',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {/* Subtle overhead accent reflection inside chassis */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: `radial-gradient(64% 52% at 50% 0%, ${hexToRgba(resolvedAccent, 0.075)} 0%, rgba(255, 255, 255, 0.012) 48%, transparent 78%)`,
              pointerEvents: 'none',
            }}
          />

          {/* Top 1px Specular Rim Highlight */}
          <div
            style={{
              position: 'absolute',
              left: '10%',
              right: '10%',
              top: 0,
              height: 1.5,
              background: `linear-gradient(90deg, transparent, ${hexToRgba(resolvedAccent, 0.72)} 50%, transparent)`,
              opacity: rimHighlight,
              pointerEvents: 'none',
            }}
          />

          {/* Optional 108deg Specular Sheen Sweep */}
          {sheenOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: -2,
                width: '56%',
                background: `linear-gradient(108deg, transparent 0%, ${hexToRgba(resolvedAccent, 0.16)} 42%, rgba(255, 255, 255, 0.18) 52%, transparent 100%)`,
                transform: `translate3d(${sheenX}%, 0, 0)`,
                opacity: sheenOpacity,
                pointerEvents: 'none',
              }}
            />
          ) : null}

          {/* Optional Overlay State (e.g., Standby Capsule) */}
          {overlayContent}

          {/* Unified Header + Body + Optional Footer */}
          <div
            style={{
              position: 'relative',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: isPortrait ? EDITORIAL_STAGE.paddingPortrait : EDITORIAL_STAGE.paddingLandscape,
              boxSizing: 'border-box',
              opacity: contentOpacity,
              gap: 18,
            }}
          >
            {/* Unified Header Bar */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                }}
              >
                {/* Left: Kicker Pill + Live Indicator Dot + Display Title */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: resolvedAccent,
                      boxShadow: `0 0 0 4px ${hexToRgba(resolvedAccent, 0.18)}`,
                      flexShrink: 0,
                    }}
                  />
                  {kicker ? (
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: EDITORIAL_STAGE.typography.kickerSize,
                        fontWeight: 600,
                        letterSpacing: EDITORIAL_STAGE.typography.kickerTracking,
                        textTransform: 'uppercase',
                        color: resolvedAccent,
                        backgroundColor: EDITORIAL_STAGE.surfaceRecessed,
                        border: `1px solid ${hexToRgba(resolvedAccent, 0.28)}`,
                        borderRadius: EDITORIAL_STAGE.pillRadiusOuter,
                        padding: '6px 11px',
                        lineHeight: 1,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}
                    >
                      {kicker}
                    </span>
                  ) : null}
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: isPortrait
                        ? EDITORIAL_STAGE.typography.titlePortrait
                        : EDITORIAL_STAGE.typography.titleLandscape,
                      fontWeight: 600,
                      letterSpacing: '-0.03em',
                      lineHeight: 1,
                      color: KITE_THEME.textPrimary,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {title}
                  </span>
                </div>

                {/* Right: Subtle Telemetry / Chapter Pill */}
                {telemetryContent || telemetryLabel ? (
                  <div
                    style={{
                      borderRadius: EDITORIAL_STAGE.pillRadiusOuter,
                      padding: 1,
                      background: `linear-gradient(180deg, ${hexToRgba(resolvedAccent, 0.34)} 0%, rgba(255, 255, 255, 0.08) 100%)`,
                      flexShrink: 0,
                    }}
                  >
                    <div
                      style={{
                        borderRadius: EDITORIAL_STAGE.pillRadiusInner,
                        backgroundColor: EDITORIAL_STAGE.surfaceRecessed,
                        padding: isPortrait ? '8px 13px' : '9px 15px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      {telemetryContent ?? (
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: EDITORIAL_STAGE.typography.telemetrySize,
                            fontWeight: 600,
                            letterSpacing: '0.08em',
                            color: resolvedAccent,
                            lineHeight: 1,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {telemetryLabel}
                        </span>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Crisp 1px Architectural Hairline Divider */}
              <div
                style={{
                  height: 1,
                  width: '100%',
                  background: EDITORIAL_STAGE.dividerGradient,
                }}
              />
            </div>

            {/* Stage Body */}
            <div
              style={{
                position: 'relative',
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
              }}
            >
              {children}
            </div>

            {/* Optional Footer Mono Rail */}
            {footerText ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  paddingTop: 2,
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: isPortrait ? 11 : 12,
                    fontWeight: 500,
                    letterSpacing: '0.08em',
                    color: KITE_THEME.textSecondary,
                    lineHeight: 1,
                    textAlign: 'center',
                  }}
                >
                  {footerText}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
