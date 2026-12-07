import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME } from '../theme';

export interface ModePillHeroProps {
  /** Local frame inside Scene09ModeSwitch when the stadium pill snaps Thread -> Code (72 = global f=4536 = 75.60s). */
  snapFrame: number;
  /** Total duration of Scene09ModeSwitch in frames (defaults to 180). */
  sceneFrames?: number;
}

const THREAD_MATRIX_CELLS = [
  { id: 'tl', x: 2.5, y: 2.5 },
  { id: 'tr', x: 9, y: 2.5 },
  { id: 'br', x: 9, y: 9 },
  { id: 'bl', x: 2.5, y: 9 },
] as const;

/**
 * 4.5x Hyper-Tactile Hardware Macro of Kite Code's protected TitleBar `Code | Thread` stadium pill.
 *
 * Exact geometry, iconography, and physics from `src/components/TitleBar.tsx` and
 * `src/visual-language.css` (`32px` track, `26px` thumb, `9999px` pill radius,
 * spring `{ stiffness: 420, damping: 28, mass: 0.72 }`, `108deg` sheen sweep).
 */
export const ModePillHero: React.FC<ModePillHeroProps> = ({
  snapFrame,
  sceneFrames = 180,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  // Exact proportional scaling of Kite's 196x32px native stadium pill (4.5x on 16:9)
  const S = isPortrait ? 2.65 : 4.5;
  const trackW = Math.round(196 * S); // 882px @ 4.5x
  const trackH = Math.round(32 * S);  // 144px @ 4.5x
  const trackPad = Math.round(2 * S); // 9px @ 4.5x
  const colGap = Math.round(2 * S);   // 9px @ 4.5x
  const thumbH = Math.round(26 * S);  // 117px @ 4.5x
  const slotW = (trackW - trackPad * 2 - colGap - 2) / 2;

  // Smooth entrance settling gracefully during incoming 36f dissolve before Beat 1 holds to f=72
  const enterProgress = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opticalDrift = interpolate(frame, [0, sceneFrames], [0.98, 1.016], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Micro tactile press anticipation on `Code` slot right before detent snap
  const codePressScale = interpolate(
    frame,
    [snapFrame - 6, snapFrame - 1, snapFrame + 5],
    [1, 0.975, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Exact TitleBar MODE_PILL_SPRING (`{ stiffness: 420, damping: 28, mass: 0.72 }`)
  // 0 = resting on Thread (right slot), 1 = snapped to Code (left slot)
  const snapSpring =
    frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: KITE_MOTION.modePillSpring,
        })
      : 0;

  // Thumb horizontal translation from right slot (`Thread`) to left slot (`Code`)
  const rightSlotX = slotW + colGap;
  const thumbX = interpolate(snapSpring, [0, 1], [rightSlotX, 0]);

  // Ambient track glow follows the thumb smoothly (`translateX(90%)` -> `translateX(-4%)`)
  const glowShiftPct = interpolate(snapSpring, [0, 1], [90, -4]);

  // Authentic 108deg directional specular sheen sweeping across the active thumb (`460ms` = ~28f)
  const sheenProgress = interpolate(frame, [snapFrame, snapFrame + 28], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenX = interpolate(sheenProgress, [0, 1], [135, -135]);
  const sheenOpacity = interpolate(sheenProgress, [0, 0.25, 0.72, 1], [0, 0.95, 0.55, 0]);

  // Top 1px specular rim edge pulse on snap (`scaleX: 0.62 -> 1.06 -> 1`)
  const edgeScaleX =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 10, snapFrame + 22], [0.62, 1.06, 1], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;
  const edgeOpacity =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 8, snapFrame + 22], [0.45, 1, 0.82], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0.72;

  // Kinetic icon reactivity (`CodeModeIcon` chevron slide + terminal underscore pulse)
  const codeActiveFactor = interpolate(snapSpring, [0.25, 0.85], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const threadActiveFactor = 1 - codeActiveFactor;

  const codeChevronX =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 17], [-1.4, 0], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0;
  const codeBarOpacity =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 7, snapFrame + 14, snapFrame + 21], [0.28, 1, 0.7, 1], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  const codeIconScale = interpolate(codeActiveFactor, [0, 1], [0.93, 1.04]);
  const threadIconScale = interpolate(threadActiveFactor, [0, 1], [0.93, 1.04]);

  const codeInkColor = codeActiveFactor > 0.5 ? KITE_THEME.textPrimary : KITE_THEME.textSecondary;
  const threadInkColor = threadActiveFactor > 0.5 ? KITE_THEME.textPrimary : KITE_THEME.textSecondary;
  const codeIconColor = codeActiveFactor > 0.5 ? '#84abff' : KITE_THEME.textSecondary;
  const threadIconColor = threadActiveFactor > 0.5 ? '#84abff' : KITE_THEME.textSecondary;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: enterProgress,
        transform: `translate3d(0, ${interpolate(enterProgress, [0, 1], [16, 0])}px, 0) scale(${opticalDrift})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Recessed Stadium Track */}
      <div
        style={{
          position: 'relative',
          width: trackW,
          height: trackH,
          borderRadius: KITE_THEME.radiusPill,
          padding: trackPad,
          background:
            'linear-gradient(180deg, #0b0c0f 0%, #101216 100%)',
          border: '1px solid rgba(255, 255, 255, 0.13)',
          boxShadow:
            'inset 0 3px 10px rgba(0, 0, 0, 0.68), 0 1px 0 rgba(255, 255, 255, 0.05), 0 36px 84px -22px rgba(0, 0, 0, 0.90)',
          boxSizing: 'border-box',
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          alignItems: 'center',
          gap: colGap,
          overflow: 'hidden',
        }}
      >
        {/* Subtle Internal Track Ambient Glow */}
        <div
          style={{
            position: 'absolute',
            inset: 1,
            borderRadius: KITE_THEME.radiusPill,
            overflow: 'hidden',
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: 0,
              width: '54%',
              borderRadius: KITE_THEME.radiusPill,
              background:
                'radial-gradient(78% 115% at 50% 50%, rgba(92, 143, 255, 0.11), transparent 74%)',
              transform: `translate3d(${glowShiftPct}%, 0, 0)`,
            }}
          />
        </div>

        {/* Sliding Stadium Indicator Thumb */}
        <div
          style={{
            position: 'absolute',
            top: Math.round((trackH - 2 - thumbH) / 2),
            left: trackPad,
            width: slotW,
            height: thumbH,
            borderRadius: KITE_THEME.radiusPill,
            transform: `translate3d(${thumbX}px, 0, 0)`,
            overflow: 'hidden',
            background:
              'linear-gradient(180deg, rgba(35, 41, 56, 0.96) 0%, rgba(21, 23, 28, 0.98) 100%)',
            border: '1px solid rgba(92, 143, 255, 0.28)',
            boxShadow:
              '0 6px 18px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.15), inset 0 -1px 0 rgba(0, 0, 0, 0.42)',
            boxSizing: 'border-box',
            pointerEvents: 'none',
          }}
        >
          {/* Soft top radial aura inside active thumb */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: KITE_THEME.radiusPill,
              background:
                'radial-gradient(70% 82% at 50% 0%, rgba(92, 143, 255, 0.14) 0%, transparent 72%)',
            }}
          />

          {/* 1px specular top edge rim highlight */}
          <div
            style={{
              position: 'absolute',
              left: '14%',
              right: '14%',
              top: 0,
              height: Math.max(1, Math.round(S * 0.45)),
              background:
                'linear-gradient(90deg, transparent, rgba(219, 235, 255, 0.56), transparent)',
              opacity: edgeOpacity,
              transform: `scaleX(${edgeScaleX})`,
              transformOrigin: 'center',
            }}
          />

          {/* 108deg directional sheen sweep on snap */}
          {sheenOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: -2,
                width: '62%',
                background:
                  'linear-gradient(108deg, transparent 0%, rgba(92, 143, 255, 0.18) 40%, rgba(250, 250, 250, 0.22) 52%, transparent 100%)',
                transform: `translate3d(${sheenX}%, 0, 0)`,
                opacity: sheenOpacity,
              }}
            />
          ) : null}
        </div>

        {/* Left Item: Code */}
        <div
          style={{
            position: 'relative',
            zIndex: 2,
            height: thumbH,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: Math.round(6 * S),
            transform: `scale(${codePressScale})`,
            userSelect: 'none',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: codeIconColor,
              opacity: interpolate(codeActiveFactor, [0, 1], [0.64, 1]),
              transform: `scale(${codeIconScale})`,
            }}
          >
            <svg
              width={Math.round(14 * S)}
              height={Math.round(14 * S)}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.95}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline
                points="4 17 10 11 4 5"
                transform={`translate(${codeChevronX}, 0)`}
              />
              <line x1="12" x2="20" y1="19" y2="19" opacity={codeBarOpacity} />
            </svg>
          </span>
          <span
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: Math.round(12.5 * S),
              fontWeight: codeActiveFactor > 0.5 ? 600 : 500,
              letterSpacing: '-0.014em',
              lineHeight: 1,
              color: codeInkColor,
            }}
          >
            Code
          </span>
        </div>

        {/* Right Item: Thread */}
        <div
          style={{
            position: 'relative',
            zIndex: 2,
            height: thumbH,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: Math.round(6 * S),
            userSelect: 'none',
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: threadIconColor,
              opacity: interpolate(threadActiveFactor, [0, 1], [0.64, 1]),
              transform: `scale(${threadIconScale})`,
            }}
          >
            <svg
              width={Math.round(13 * S)}
              height={Math.round(13 * S)}
              viewBox="0 0 16 16"
              fill="currentColor"
            >
              {THREAD_MATRIX_CELLS.map((cell) => (
                <rect
                  key={cell.id}
                  x={cell.x}
                  y={cell.y}
                  width={4.5}
                  height={4.5}
                  rx={1.35}
                />
              ))}
            </svg>
          </span>
          <span
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: Math.round(12.5 * S),
              fontWeight: threadActiveFactor > 0.5 ? 600 : 500,
              letterSpacing: '-0.014em',
              lineHeight: 1,
              color: threadInkColor,
            }}
          >
            Thread
          </span>
        </div>
      </div>
    </div>
  );
};
