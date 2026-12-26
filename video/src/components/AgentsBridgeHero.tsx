import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';

export interface AgentsBridgeHeroProps {
  /** Local frame when the 3 specialist autonomy rails lock into alignment (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"05 · AUTONOMOUS AGENTS"`). */
  kicker?: string;
}

interface SpecialistRail {
  name: string;
  description: string;
  autonomyTier: string;
  metric: string;
  accent: string;
  packId: Studio3DPackId;
  archetype: CharacterArchetype;
  emotion: Studio3DEmotion;
  startShiftX: number;
  phaseOffsetFrames: number;
}

const SPECIALIST_RAILS: readonly SpecialistRail[] = [
  {
    name: 'Project Guardian',
    description: 'Contracts, IPC handler parity & pre-merge release gates',
    autonomyTier: 'Checkpoints',
    metric: '24/24 green',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d-plush',
    archetype: 'sentinel',
    emotion: 'happy',
    startShiftX: -72,
    phaseOffsetFrames: 0,
  },
  {
    name: 'Evolution Architect',
    description: 'ODD specs, dependency boundaries & blast-radius checks',
    autonomyTier: 'Balanced',
    metric: 'Spec synced',
    accent: KITE_THEME.accent,
    packId: 'studio3d',
    archetype: 'alpha',
    emotion: 'working',
    startShiftX: 64,
    phaseOffsetFrames: 16,
  },
  {
    name: 'Release Auditor',
    description: 'Diff verification, latency benchmarks & rollback safety',
    autonomyTier: 'Auto-Verify',
    metric: '0 regressions',
    accent: KITE_THEME.statusRunning,
    packId: 'studio3d-jelly',
    archetype: 'hunter',
    emotion: 'happy',
    startShiftX: -48,
    phaseOffsetFrames: 32,
  },
] as const;

/**
 * Linear-Grade Layered Depth Autonomy Timeline & `kite-ctx` Telemetry Stage (`05 · AUTONOMOUS AGENTS`).
 *
 * Replaces boxed cards with 3 stepped machined horizontal specialist rails featuring native 60fps
 * Studio 3D portraits, authentic autonomy policy tiers, and live `kite-ctx v1.0` token-savings telemetry.
 */
export const AgentsBridgeHero: React.FC<AgentsBridgeHeroProps> = ({
  snapFrame = 54,
  sceneFrames = 150,
  kicker = '05 · AUTONOMOUS AGENTS',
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

  const lockSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: { stiffness: 185, damping: 24, mass: 1.05 },
        })
      : 0;
  const lock = Math.max(0, Math.min(1, lockSpring));

  const sheenProgress = isInstant
    ? 0
    : interpolate(frame, [snapFrame, snapFrame + 28], [0, 1], {
        easing: KITE_MOTION.easeOut,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
  const sheenX = interpolate(sheenProgress, [0, 1], [-110, 135]);
  const sheenOpacity =
    sheenProgress > 0 && sheenProgress < 1
      ? interpolate(sheenProgress, [0, 0.25, 0.72, 1], [0, 0.75, 0.35, 0])
      : 0;

  // Live `kite-ctx` token-savings meter filling smoothly across the beat
  const ctxPct = Math.round(
    interpolate(frame, [8, Math.max(40, snapFrame + 24)], [18, 72], {
      easing: KITE_MOTION.easeCinematic,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    }),
  );

  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.992, 1.01], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const stageW = isPortrait ? 880 : 1220;

  return (
    <div
      style={{
        width: stageW,
        display: 'flex',
        flexDirection: 'column',
        gap: isPortrait ? 24 : 28,
        opacity: enterOpacity,
        transform: `scale(${driftScale.toFixed(5)})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Top Architectural Header + Live `kite-ctx v1.0` Context Compression Card */}
      <div
        style={{
          display: 'flex',
          flexDirection: isPortrait ? 'column' : 'row',
          alignItems: isPortrait ? 'flex-start' : 'flex-end',
          justifyContent: 'space-between',
          gap: 20,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: KITE_THEME.radiusPill,
                backgroundColor: KITE_THEME.accent,
                boxShadow: '0 0 0 3px rgba(92, 143, 255, 0.20)',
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
          </div>

          <div
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: isPortrait ? 38 : 46,
              fontWeight: 600,
              letterSpacing: '-0.036em',
              lineHeight: 1.06,
              color: KITE_THEME.textPrimary,
            }}
          >
            Specialists that ship while you sleep.
          </div>
        </div>

        {/* Machined `kite-ctx v1.0` Telemetry Module */}
        <div
          style={{
            borderRadius: KITE_THEME.radiusCard,
            padding: 1,
            background:
              'linear-gradient(180deg, rgba(92, 143, 255, 0.38) 0%, rgba(255, 255, 255, 0.08) 100%)',
            boxShadow: LINEAR_STAGE.shadowFloatingCard,
            minWidth: 290,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              borderRadius: innerRadius(KITE_THEME.radiusCard),
              background: LINEAR_STAGE.surfaceRecessed,
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.08em',
                  color: LINEAR_STAGE.textInkMuted,
                }}
              >
                KITE-CTX v1.0
              </span>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  fontWeight: 600,
                  color: KITE_THEME.statusRunning,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                −{ctxPct}% tokens
              </span>
            </div>

            <div
              style={{
                width: '100%',
                height: 5,
                borderRadius: KITE_THEME.radiusPill,
                backgroundColor: 'rgba(255, 255, 255, 0.07)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${ctxPct}%`,
                  height: '100%',
                  borderRadius: KITE_THEME.radiusPill,
                  background: 'linear-gradient(90deg, #5c8fff 0%, #4ade80 100%)',
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, color: LINEAR_STAGE.textInkDim }}>
                Lossless CCR · Warm cache
              </span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, color: '#93c5fd' }}>
                33 hits
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 3 Stepped Linear Autonomy Specialist Rails */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {SPECIALIST_RAILS.map((rail, idx) => {
          const rowFade = isInstant
            ? 1
            : interpolate(frame, [idx * 6, idx * 6 + 22], [0, 1], {
                easing: KITE_MOTION.easeCinematic,
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              });
          const preX = interpolate(frame, [0, Math.max(1, snapFrame)], [rail.startShiftX, rail.startShiftX * 0.2], {
            easing: KITE_MOTION.easeCinematic,
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const currentX = isPortrait ? 0 : interpolate(lock, [0, 1], [preX, 0]);
          const rowScale = interpolate(lock, [0, 1], [0.975, 1]);

          return (
            <div
              key={rail.name}
              style={{
                borderRadius: KITE_THEME.radiusCard,
                padding: 1,
                background: `linear-gradient(180deg, ${lock > 0.35 ? `${rail.accent}48` : 'rgba(255,255,255,0.13)'} 0%, rgba(255, 255, 255, 0.05) 100%)`,
                boxShadow: LINEAR_STAGE.shadowFloatingCard,
                opacity: rowFade,
                transform: `translate3d(${currentX.toFixed(2)}px, 0, 0) scale(${rowScale.toFixed(4)})`,
                willChange: 'transform, opacity',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  borderRadius: innerRadius(KITE_THEME.radiusCard),
                  background: `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                  padding: isPortrait ? '16px 20px' : '16px 26px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 20,
                  overflow: 'hidden',
                }}
              >
                {/* Specular 108deg lock sheen */}
                {sheenOpacity > 0.005 ? (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: -2,
                      width: '48%',
                      background: `linear-gradient(108deg, transparent 0%, ${rail.accent}22 44%, rgba(255,255,255,0.16) 52%, transparent 100%)`,
                      transform: `translate3d(${sheenX}%, 0, 0)`,
                      opacity: sheenOpacity,
                      pointerEvents: 'none',
                    }}
                  />
                ) : null}

                {/* Left: 60fps Studio 3D Portrait + Name & Description */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 18, minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: 76,
                      height: 76,
                      borderRadius: KITE_THEME.radiusControl,
                      background: 'radial-gradient(circle at 50% 42%, #181d2b 0%, #080a0f 85%)',
                      border: `1px solid ${rail.accent}34`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      overflow: 'hidden',
                    }}
                  >
                    <Studio3DSprite
                      packId={rail.packId}
                      archetype={rail.archetype}
                      emotion={rail.emotion}
                      size={74}
                      phaseOffsetFrames={rail.phaseOffsetFrames}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 21,
                          fontWeight: 600,
                          letterSpacing: '-0.025em',
                          color: KITE_THEME.textPrimary,
                          lineHeight: 1.15,
                        }}
                      >
                        {rail.name}
                      </span>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: KITE_THEME.radiusPill,
                          backgroundColor: `${rail.accent}18`,
                          border: `1px solid ${rail.accent}42`,
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: rail.accent,
                          lineHeight: 1.1,
                        }}
                      >
                        {rail.autonomyTier}
                      </span>
                    </div>
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontSans,
                        fontSize: 14.5,
                        color: LINEAR_STAGE.textInkMuted,
                        lineHeight: 1.35,
                      }}
                    >
                      {rail.description}
                    </span>
                  </div>
                </div>

                {/* Right: Live Verification Telemetry */}
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '9px 14px',
                    borderRadius: KITE_THEME.radiusControl,
                    backgroundColor: LINEAR_STAGE.surfaceRecessed,
                    border: `1px solid ${lock > 0.5 ? `${rail.accent}44` : 'rgba(255,255,255,0.08)'}`,
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: rail.accent,
                      boxShadow: `0 0 0 3px ${rail.accent}24`,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: KITE_THEME.textPrimary,
                      fontVariantNumeric: 'tabular-nums',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {rail.metric}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
