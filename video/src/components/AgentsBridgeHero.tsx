import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface AgentsBridgeHeroProps {
  /** Local frame when the 3 specialist rows lock into crisp alignment (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"05 · AUTONOMOUS AGENTS"`). */
  kicker?: string;
}

interface SpecialistLedgerRow {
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

const SPECIALIST_ROWS: readonly SpecialistLedgerRow[] = [
  {
    name: 'Project Guardian',
    description: 'Contracts, IPC handler parity & pre-merge release gates',
    autonomyTier: 'Checkpoints',
    metric: '24/24 green',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d-plush',
    archetype: 'sentinel',
    emotion: 'happy',
    startShiftX: -52,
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
    startShiftX: 46,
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
    startShiftX: -36,
    phaseOffsetFrames: 32,
  },
] as const;

/**
 * Borderless Linear Architectural Ledger for Autonomous Agents (`05 · AUTONOMOUS AGENTS`).
 *
 * Eliminates heavy boxed rows, nested square avatar cages, and boxed telemetry widgets in favor
 * of an open warm-obsidian editorial ledger separated solely by feathered 1px hairlines,
 * free-standing 60fps Studio 3D specialists, and an open inline `kite-ctx` KPI readout.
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
  const sheenX = interpolate(sheenProgress, [0, 1], [-80, 140]);
  const sheenOpacity =
    sheenProgress > 0 && sheenProgress < 1
      ? interpolate(sheenProgress, [0, 0.25, 0.72, 1], [0, 0.65, 0.3, 0])
      : 0;

  const ctxPct = Math.round(
    interpolate(frame, [8, Math.max(40, snapFrame + 24)], [18, 72], {
      easing: KITE_MOTION.easeCinematic,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    }),
  );

  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.992, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const stageW = isPortrait ? 880 : 1240;

  return (
    <div
      style={{
        width: stageW,
        display: 'flex',
        flexDirection: 'column',
        gap: isPortrait ? 26 : 32,
        opacity: enterOpacity,
        transform: `scale(${driftScale.toFixed(5)})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Top Open Header + Borderless Sculptural `kite-ctx` KPI */}
      <div
        style={{
          display: 'flex',
          flexDirection: isPortrait ? 'column' : 'row',
          alignItems: isPortrait ? 'flex-start' : 'flex-end',
          justifyContent: 'space-between',
          gap: 24,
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
              fontSize: isPortrait ? 40 : 48,
              fontWeight: 600,
              letterSpacing: '-0.038em',
              lineHeight: 1.05,
              color: KITE_THEME.textPrimary,
            }}
          >
            Specialists that ship while you sleep.
          </div>
        </div>

        {/* Borderless Inline `kite-ctx v1.0` Sculptural Telemetry (zero outer box) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: isPortrait ? 'flex-start' : 'flex-end',
            gap: 8,
            minWidth: 260,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 34,
                fontWeight: 600,
                letterSpacing: '-0.04em',
                color: KITE_THEME.statusRunning,
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1,
              }}
            >
              −{ctxPct}%
            </span>
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 12,
                letterSpacing: '0.08em',
                color: LINEAR_STAGE.textInkMuted,
              }}
            >
              TOKENS · KITE-CTX
            </span>
          </div>

          <div
            style={{
              width: 240,
              height: 3,
              borderRadius: KITE_THEME.radiusPill,
              backgroundColor: 'rgba(255, 255, 255, 0.08)',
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

          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11, color: LINEAR_STAGE.textInkDim }}>
            Lossless CCR · Warm cache · 33 hits
          </span>
        </div>
      </div>

      {/* Borderless Hairline Specialist Ledger */}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {/* Top feathered rule */}
        <div
          style={{
            height: 1,
            width: '100%',
            background:
              'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.12) 12%, rgba(255,255,255,0.12) 88%, transparent 100%)',
          }}
        />

        {SPECIALIST_ROWS.map((rail, idx) => {
          const rowFade = isInstant
            ? 1
            : interpolate(frame, [idx * 6, idx * 6 + 22], [0, 1], {
                easing: KITE_MOTION.easeCinematic,
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              });
          const preX = interpolate(frame, [0, Math.max(1, snapFrame)], [rail.startShiftX, rail.startShiftX * 0.18], {
            easing: KITE_MOTION.easeCinematic,
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          const currentX = isPortrait ? 0 : interpolate(lock, [0, 1], [preX, 0]);

          return (
            <React.Fragment key={rail.name}>
              <div
                style={{
                  position: 'relative',
                  padding: isPortrait ? '20px 8px' : '22px 18px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 24,
                  opacity: rowFade,
                  transform: `translate3d(${currentX.toFixed(2)}px, 0, 0)`,
                  overflow: 'hidden',
                  willChange: 'transform, opacity',
                }}
              >
                {/* Soft lock light sweep across open hairline row */}
                {sheenOpacity > 0.005 ? (
                  <div
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '44%',
                      background: `linear-gradient(108deg, transparent 0%, ${rail.accent}1a 48%, transparent 100%)`,
                      transform: `translate3d(${sheenX}%, 0, 0)`,
                      opacity: sheenOpacity,
                      pointerEvents: 'none',
                    }}
                  />
                ) : null}

                {/* Left: Free-Standing 60fps Studio 3D Figurine + Open Typography */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 26, minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      position: 'relative',
                      width: 96,
                      height: 96,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        inset: -8,
                        borderRadius: 999,
                        background: `radial-gradient(circle at 50% 56%, ${rail.accent}22 0%, transparent 66%)`,
                      }}
                    />
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        bottom: 4,
                        width: 68,
                        height: 14,
                        borderRadius: 999,
                        background: `radial-gradient(ellipse at 50% 50%, ${rail.accent}2c 0%, transparent 74%)`,
                      }}
                    />
                    <Studio3DSprite
                      packId={rail.packId}
                      archetype={rail.archetype}
                      emotion={rail.emotion}
                      size={94}
                      phaseOffsetFrames={rail.phaseOffsetFrames}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 24,
                          fontWeight: 600,
                          letterSpacing: '-0.026em',
                          color: KITE_THEME.textPrimary,
                          lineHeight: 1.15,
                        }}
                      >
                        {rail.name}
                      </span>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 11.5,
                          fontWeight: 600,
                          letterSpacing: '0.08em',
                          textTransform: 'uppercase',
                          color: rail.accent,
                        }}
                      >
                        {rail.autonomyTier}
                      </span>
                    </div>
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontSans,
                        fontSize: 15.5,
                        color: LINEAR_STAGE.textInkMuted,
                        lineHeight: 1.38,
                      }}
                    >
                      {rail.description}
                    </span>
                  </div>
                </div>

                {/* Right: Minimal Inline Metric (zero rectangle badge!) */}
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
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
                      fontSize: 14,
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

              {/* Feathered 1px row hairline */}
              <div
                style={{
                  height: 1,
                  width: '100%',
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.10) 12%, rgba(255,255,255,0.10) 88%, transparent 100%)',
                }}
              />
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
