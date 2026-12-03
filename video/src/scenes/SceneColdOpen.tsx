import React from 'react';
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { EXPO_OUT, IndexTag, MaskedHeadline } from '../components/EditorialCopy';
import { KiteEmblem } from '../components/KiteEmblem';
import { KITE_THEME } from '../theme';

const CAPABILITY_CHIPS = [
  'RUST + TAURI 2',
  'ANTIGRAVITY + 29 ENGINES',
  'LOCAL-FIRST WORKSPACE',
] as const;

/**
 * Fragmentation -> Convergence kinetic cold open leading into the orbital emblem reveal.
 */
export const SceneColdOpen: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const isVertical = height > width;

  // Phase 1A fade out smoothly into 1B
  const phase1Opacity = interpolate(frame, [238, 274], [1, 0], {
    easing: Easing.inOut(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Moonlight vertical light-blade sweeping horizontally to unify scattered surfaces
  const bladeT = interpolate(frame, [132, 198], [0, 1], {
    easing: Easing.inOut(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const bladeX = interpolate(bladeT, [0, 1], [-width * 0.45, width * 0.45]);
  const bladeOpacity = interpolate(frame, [132, 146, 184, 206], [0, 0.92, 0.72, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Spring convergence snapping 3 detached wireframe cards into one unified workspace
  const snap = spring({
    frame: Math.max(0, frame - 152),
    fps,
    config: { damping: 21, stiffness: 145, mass: 1 },
  });

  const floatA = Math.sin(frame / 28) * 6 * (1 - snap);
  const floatB = Math.cos(frame / 32) * 5 * (1 - snap);

  const driftSpread = isVertical ? 145 : 275;
  const leftCardX = interpolate(snap, [0, 1], [-driftSpread, -92]);
  const leftCardY = interpolate(snap, [0, 1], [-64 + floatA, -6]);
  const centerCardY = interpolate(snap, [0, 1], [86 - floatB, 14]);
  const rightCardX = interpolate(snap, [0, 1], [driftSpread, 92]);
  const rightCardY = interpolate(snap, [0, 1], [-48 + floatB, -6]);

  const unifiedRim = interpolate(snap, [0.4, 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Phase 1B reveal (emblem + Meet Kite Code)
  const phase2Opacity = interpolate(frame, [264, 294], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <MoonlightStage
      wallpaperOpacity={frame >= 256 ? 0.3 : 0.22}
      overheadGlow="rgba(148, 197, 255, 0.14)"
      secondaryGlow="rgba(56, 232, 255, 0.065)"
      gridOpacity={0.036}
    >
      {/* Beat 1A: Scattered surfaces converging into one native desktop */}
      {frame < 280 && (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: isVertical ? '0 44px' : '0 96px',
            opacity: phase1Opacity,
          }}
        >
          <MaskedHeadline
            lines={[
              { text: "AI coding shouldn't live across" },
              { text: 'scattered windows.', muted: true },
            ]}
            delay={8}
            fontSize={isVertical ? 60 : 66}
            align="center"
            maxWidth={isVertical ? 900 : 1120}
          />

          {/* Spatial wireframe convergence stage */}
          <div
            style={{
              position: 'relative',
              marginTop: isVertical ? 64 : 52,
              width: isVertical ? 820 : 880,
              height: isVertical ? 320 : 280,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {/* Disconnected hairline links */}
            <svg
              width="880"
              height="280"
              viewBox="0 0 880 280"
              style={{
                position: 'absolute',
                inset: 0,
                opacity: (1 - snap) * 0.65,
                pointerEvents: 'none',
              }}
            >
              <line
                x1={190}
                y1={105}
                x2={440}
                y2={185}
                stroke={KITE_THEME.accentGold}
                strokeWidth={1.2}
                strokeDasharray="6 8"
              />
              <line
                x1={690}
                y1={110}
                x2={440}
                y2={185}
                stroke={KITE_THEME.accentRose}
                strokeWidth={1.2}
                strokeDasharray="6 8"
              />
            </svg>

            {/* Unified frame bounding brackets after convergence lock */}
            <div
              style={{
                position: 'absolute',
                width: isVertical ? 540 : 620,
                height: 224,
                borderRadius: KITE_THEME.radiusDialog,
                border: `1px solid rgba(56, 232, 255, ${0.42 * unifiedRim})`,
                backgroundColor: `rgba(8, 13, 24, ${0.52 * unifiedRim})`,
                boxShadow: `0 28px 80px -20px rgba(0, 0, 0, 0.9), inset 0 1px 0 rgba(255, 255, 255, ${0.2 * unifiedRim})`,
                transform: `scale(${interpolate(unifiedRim, [0, 1], [1.06, 1])})`,
                opacity: unifiedRim,
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 12,
                  left: 18,
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 10.5,
                  fontWeight: 600,
                  letterSpacing: '0.16em',
                  color: KITE_THEME.accentCyan,
                }}
              >
                UNIFIED NATIVE SHELL · CODE | THREAD
              </div>
            </div>

            {/* Card 1: Terminal */}
            <div
              style={{
                position: 'absolute',
                width: 240,
                height: 136,
                padding: 16,
                borderRadius: KITE_THEME.radiusCard,
                backgroundColor: KITE_THEME.surfaceGlassStrong,
                border: `1px solid ${KITE_THEME.borderBright}`,
                boxShadow: '0 24px 48px -14px rgba(0,0,0,0.85)',
                transform: `translate(${leftCardX}px, ${leftCardY}px) rotate(${interpolate(snap, [0, 1], [-4, 0])}deg)`,
              }}
            >
              <div
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 10,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.inkSecondary,
                }}
              >
                CONPTY · SHELL
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ width: '82%', height: 6, borderRadius: 3, backgroundColor: 'rgba(214,232,255,0.22)' }} />
                <div style={{ width: '64%', height: 6, borderRadius: 3, backgroundColor: 'rgba(56,232,255,0.45)' }} />
                <div style={{ width: '74%', height: 6, borderRadius: 3, backgroundColor: 'rgba(214,232,255,0.14)' }} />
              </div>
            </div>

            {/* Card 2: Agent Thread */}
            <div
              style={{
                position: 'absolute',
                width: 256,
                height: 144,
                padding: 16,
                borderRadius: KITE_THEME.radiusCard,
                backgroundColor: KITE_THEME.surfaceGlassStrong,
                border: `1px solid rgba(56, 232, 255, 0.35)`,
                boxShadow: '0 26px 52px -12px rgba(0,0,0,0.9)',
                transform: `translate(0px, ${centerCardY}px)`,
                zIndex: 2,
              }}
            >
              <div
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 10,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.accentCyan,
                }}
              >
                ANTIGRAVITY · THREAD
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ width: '88%', height: 7, borderRadius: 3, backgroundColor: 'rgba(244,247,252,0.72)' }} />
                <div style={{ width: '72%', height: 6, borderRadius: 3, backgroundColor: 'rgba(148,161,184,0.38)' }} />
                <div style={{ width: '52%', height: 6, borderRadius: 3, backgroundColor: 'rgba(52,211,153,0.55)' }} />
              </div>
            </div>

            {/* Card 3: Git Diffs */}
            <div
              style={{
                position: 'absolute',
                width: 240,
                height: 136,
                padding: 16,
                borderRadius: KITE_THEME.radiusCard,
                backgroundColor: KITE_THEME.surfaceGlassStrong,
                border: `1px solid ${KITE_THEME.borderBright}`,
                boxShadow: '0 24px 48px -14px rgba(0,0,0,0.85)',
                transform: `translate(${rightCardX}px, ${rightCardY}px) rotate(${interpolate(snap, [0, 1], [4, 0])}deg)`,
              }}
            >
              <div
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 10,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.accentGold,
                }}
              >
                RIGHTDOCK · DIFFS
              </div>
              <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ width: '76%', height: 6, borderRadius: 3, backgroundColor: 'rgba(251,113,133,0.45)' }} />
                <div style={{ width: '86%', height: 6, borderRadius: 3, backgroundColor: 'rgba(52,211,153,0.55)' }} />
                <div style={{ width: '68%', height: 6, borderRadius: 3, backgroundColor: 'rgba(52,211,153,0.40)' }} />
              </div>
            </div>

            {/* Moonlight vertical light-blade sweep */}
            {bladeOpacity > 0.01 && (
              <div
                style={{
                  position: 'absolute',
                  top: -40,
                  bottom: -40,
                  width: 3,
                  background:
                    'linear-gradient(180deg, transparent 0%, rgba(220,236,255,0.95) 35%, #38E8FF 50%, rgba(220,236,255,0.95) 65%, transparent 100%)',
                  boxShadow: '0 0 28px rgba(56, 232, 255, 0.72)',
                  transform: `translateX(${bladeX}px)`,
                  opacity: bladeOpacity,
                  zIndex: 5,
                }}
              />
            )}
          </div>
        </AbsoluteFill>
      )}

      {/* Beat 1B: Orbital Emblem Reveal + Meet Kite Code */}
      {frame >= 262 && (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: isVertical ? '0 48px' : '0 96px',
            opacity: phase2Opacity,
          }}
        >
          <KiteEmblem size={isVertical ? 176 : 164} delay={270} showOrbitalRing />

          <div style={{ marginTop: 42 }}>
            <IndexTag label="KITE CODE · DESKTOP" delay={282} accent={KITE_THEME.accentCyan} />
          </div>

          <div style={{ marginTop: 18 }}>
            <MaskedHeadline
              lines={[{ text: 'Meet Kite Code.', gradient: true }]}
              delay={290}
              fontSize={isVertical ? 80 : 82}
              align="center"
              subcopy="One native desktop for autonomous software engineering."
            />
          </div>

          {/* Staggered frosted capability chips */}
          <div
            style={{
              marginTop: 34,
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: 12,
            }}
          >
            {CAPABILITY_CHIPS.map((chip, idx) => {
              const chipDelay = 316 + idx * 8;
              const t = interpolate(frame, [chipDelay, chipDelay + 22], [0, 1], {
                easing: EXPO_OUT,
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              });
              return (
                <div
                  key={chip}
                  style={{
                    padding: '8px 15px',
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: KITE_THEME.surfaceGlass,
                    border: `1px solid ${KITE_THEME.borderBright}`,
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 11.5,
                    fontWeight: 600,
                    letterSpacing: '0.12em',
                    color: KITE_THEME.moonSilver,
                    opacity: t,
                    transform: `translateY(${interpolate(t, [0, 1], [10, 0])}px)`,
                  }}
                >
                  {chip}
                </div>
              );
            })}
          </div>
        </AbsoluteFill>
      )}
    </MoonlightStage>
  );
};
