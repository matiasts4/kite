import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface WorkbenchBridgeHeroProps {
  /** Local frame when the two luminous split dividers glide apart across the open canvas (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"06 · UNIFIED WORKBENCH"`). */
  kicker?: string;
}

const SPLIT_ZONES = [
  {
    index: '01',
    label: 'THREAD',
    headline: 'Agent Context',
    detail: 'Structured tool calls, streaming plans & zero-drift handoffs',
    meta: 'y = 0 full-height',
    accent: '#93c5fd',
  },
  {
    index: '02',
    label: 'TERMINAL',
    headline: 'Native ConPTY',
    detail: 'Live interactive CLI sessions with 0.4ms native PTY input',
    meta: 'agy CLI · live',
    accent: '#4ade80',
  },
  {
    index: '03',
    label: 'DIFFS',
    headline: 'Focused Review',
    detail: 'Line-exact hunks inside isolated KiteSpace git worktrees',
    meta: 'wt/idempotency-v2',
    accent: KITE_THEME.champagneGold,
  },
] as const;

/**
 * Borderless Linear Architectural Split-Plane Choreography (`06 · WORKBENCH & DIFFS`).
 *
 * Replaces the fake miniature 3-pane wireframe mockup with pure open-canvas Linear typography
 * and two luminous 1px vertical split planes gliding apart at `snapFrame`, carving the viewport
 * into three atmospheric columns (`THREAD | TERMINAL | DIFFS`) before dissolving seamlessly into
 * Kite `v0.1.157`'s real desktop Workbench capture.
 */
export const WorkbenchBridgeHero: React.FC<WorkbenchBridgeHeroProps> = ({
  snapFrame = 54,
  sceneFrames = 150,
  kicker = '06 · UNIFIED WORKBENCH',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

  const enterOpacity = isInstant
    ? 1
    : interpolate(frame, [0, 22], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const splitSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: { stiffness: 170, damping: 24, mass: 1.05 },
        })
      : 0;
  const split = Math.max(0, Math.min(1, splitSpring));

  const dividerGlow = isInstant
    ? 0.35
    : interpolate(frame, [snapFrame - 2, snapFrame + 10, snapFrame + 38], [0, 1, 0.32], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.992, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const secondaryReveal = interpolate(split, [0.16, 0.78], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Two split planes glide outward from center (50% -> 33.3% & 66.6%)
  const leftSplitPct = interpolate(split, [0, 1], [50, 33.33]);
  const rightSplitPct = interpolate(split, [0, 1], [50, 66.67]);

  const stageW = isPortrait ? 880 : 1320;

  return (
    <div
      style={{
        width: stageW,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: isPortrait ? 28 : 36,
        opacity: enterOpacity,
        transform: `scale(${driftScale.toFixed(5)})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Open Architectural Header */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: KITE_THEME.radiusPill,
              backgroundColor: KITE_THEME.accent,
            }}
          />
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.15em',
              color: '#93c5fd',
            }}
          >
            {kicker}
          </span>
          <span style={{ color: 'rgba(255,255,255,0.20)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: KITE_THEME.champagneGold }}>
            FULL-HEIGHT SPLITS · KITESPACE
          </span>
        </div>

        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 38 : 50,
            fontWeight: 600,
            letterSpacing: '-0.038em',
            lineHeight: 1.05,
            color: KITE_THEME.textPrimary,
          }}
        >
          Threads, terminals &amp; diffs. One native surface.
        </div>
      </div>

      {/* Borderless Architectural Split-Plane Stage (zero window box, zero fake code mockup!) */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          minHeight: isPortrait ? 380 : 286,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        {/* Top Feathered Horizon Hairline */}
        <div
          style={{
            height: 1,
            width: '100%',
            background:
              'linear-gradient(90deg, transparent 0%, rgba(92,143,255,0.34) 22%, rgba(255,255,255,0.16) 50%, rgba(226,192,134,0.32) 78%, transparent 100%)',
          }}
        />

        {/* Luminous Vertical Split Planes Gliding Apart (landscape) */}
        {!isPortrait ? (
          <>
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${leftSplitPct.toFixed(2)}%`,
                width: 1,
                background: `linear-gradient(180deg, transparent 0%, rgba(92,143,255,${(0.24 + dividerGlow * 0.72).toFixed(2)}) 50%, transparent 100%)`,
                opacity: Math.max(0.22, split),
                pointerEvents: 'none',
              }}
            />
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                left: `${rightSplitPct.toFixed(2)}%`,
                width: 1,
                background: `linear-gradient(180deg, transparent 0%, rgba(226,192,134,${(0.22 + dividerGlow * 0.72).toFixed(2)}) 50%, transparent 100%)`,
                opacity: Math.max(0.22, split),
                pointerEvents: 'none',
              }}
            />
          </>
        ) : null}

        {/* Three Open Spatial Columns */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isPortrait ? '1fr' : 'repeat(3, 1fr)',
            gap: isPortrait ? 24 : 0,
            padding: isPortrait ? '28px 16px' : '44px 0',
          }}
        >
          {SPLIT_ZONES.map((zone, idx) => {
            const colOpacity = idx === 0 ? 1 : secondaryReveal;
            const colShiftX =
              idx === 0
                ? interpolate(split, [0, 1], [isPortrait ? 0 : 120, 0])
                : idx === 1
                  ? 0
                  : interpolate(split, [0, 1], [isPortrait ? 0 : -40, 0]);
            const colShiftY = idx === 0 ? 0 : interpolate(secondaryReveal, [0, 1], [14, 0]);

            return (
              <div
                key={zone.label}
                style={{
                  position: 'relative',
                  padding: isPortrait ? '0 12px' : '0 44px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  opacity: colOpacity,
                  transform: `translate3d(${colShiftX.toFixed(2)}px, ${colShiftY.toFixed(2)}px, 0)`,
                }}
              >
                {/* Soft localized overhead key-pool behind each column */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: '-24px 12px',
                    background: `radial-gradient(ellipse 68% 60% at 30% 24%, ${zone.accent}12 0%, transparent 72%)`,
                    pointerEvents: 'none',
                  }}
                />

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, position: 'relative' }}>
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: zone.accent,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 12,
                      fontWeight: 600,
                      letterSpacing: '0.16em',
                      color: zone.accent,
                    }}
                  >
                    {zone.index} · {zone.label}
                  </span>
                </div>

                <div
                  style={{
                    position: 'relative',
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: isPortrait ? 26 : 30,
                    fontWeight: 600,
                    letterSpacing: '-0.03em',
                    color: KITE_THEME.textPrimary,
                    lineHeight: 1.12,
                  }}
                >
                  {zone.headline}
                </div>

                <div
                  style={{
                    position: 'relative',
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 15.5,
                    lineHeight: 1.48,
                    color: LINEAR_STAGE.textInkMuted,
                    maxWidth: 320,
                  }}
                >
                  {zone.detail}
                </div>

                <span
                  style={{
                    position: 'relative',
                    marginTop: 6,
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 12,
                    fontWeight: 500,
                    color: zone.accent,
                    opacity: 0.9,
                  }}
                >
                  {zone.meta}
                </span>
              </div>
            );
          })}
        </div>

        {/* Bottom Feathered Horizon Hairline */}
        <div
          style={{
            height: 1,
            width: '100%',
            background:
              'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.12) 18%, rgba(255,255,255,0.12) 82%, transparent 100%)',
          }}
        />
      </div>

      {/* Quiet Borderless Telemetry Footer */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 22,
          fontFamily: KITE_THEME.fontMono,
          fontSize: 12,
          color: LINEAR_STAGE.textInkMuted,
          opacity: Math.max(0.35, secondaryReveal),
        }}
      >
        <span style={{ color: '#4ade80' }}>● KiteSpace: isolated worktree</span>
        <span style={{ color: 'rgba(255,255,255,0.18)' }}>·</span>
        <span>kite-ctx · 86% saved</span>
        <span style={{ color: 'rgba(255,255,255,0.18)' }}>·</span>
        <span style={{ color: '#93c5fd' }}>Full-Height y=0 Chrome</span>
      </div>
    </div>
  );
};
