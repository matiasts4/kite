import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';
import { EditorialStageCard } from './EditorialStageCard';
import { PixelFxMedallion } from './PixelFxMedallion';

export interface AgentsBridgeHeroProps {
  /** Local frame inside Scene08AgentsBridge when specialist pillars lock (e.g. 64). */
  snapFrame?: number;
  /** Total duration of Scene08AgentsBridge in frames (defaults to 160). */
  sceneFrames?: number;
  /** Optional chapter kicker pill override (defaults to `"05 · AUTONOMOUS AGENTS"`). */
  kicker?: string;
}

interface SpecialistPillar {
  name: string;
  tag: string;
  subtitle: string;
  metric: string;
  dotColor: string;
  borderMix: string;
  parallaxSpeed: number;
  initialOffsetX: number;
  packId: 'bots' | 'owls' | 'spirits';
  phaseOffsetFrames: number;
}

const SPECIALIST_PILLARS: readonly SpecialistPillar[] = [
  {
    name: 'Project Guardian',
    tag: 'AUDIT',
    subtitle: 'Contracts & release gates',
    metric: 'Gate · Active',
    dotColor: KITE_THEME.champagneGold,
    borderMix: 'rgba(226, 192, 134, 0.36)',
    parallaxSpeed: 0.75,
    initialOffsetX: -56,
    packId: 'bots',
    phaseOffsetFrames: 0,
  },
  {
    name: 'Evolution Architect',
    tag: 'DESIGN',
    subtitle: 'Architecture & ODD specs',
    metric: 'Spec · Synced',
    dotColor: KITE_THEME.accent,
    borderMix: 'rgba(92, 143, 255, 0.40)',
    parallaxSpeed: 1.0,
    initialOffsetX: 64,
    packId: 'owls',
    phaseOffsetFrames: 12,
  },
  {
    name: 'Release Auditor',
    tag: 'SHIP',
    subtitle: 'Checklists & rollback safety',
    metric: 'Ship · Ready',
    dotColor: KITE_THEME.statusRunning,
    borderMix: 'rgba(74, 222, 128, 0.34)',
    parallaxSpeed: 1.2,
    initialOffsetX: 108,
    packId: 'spirits',
    phaseOffsetFrames: 24,
  },
] as const;

/**
 * Unified Editorial Stage implementation for Kite Autonomous Specialist Agents.
 *
 * Houses the 3 machined specialist pillars (`Project Guardian`, `Evolution Architect`,
 * `Release Auditor`) inside the exact `EditorialStageCard` chassis so visual continuity
 * holds 100% across Swarm, Argos Voice, and Agents & Tools.
 */
export const AgentsBridgeHero: React.FC<AgentsBridgeHeroProps> = ({
  snapFrame = 64,
  sceneFrames = 160,
  kicker = '05 · AUTONOMOUS AGENTS',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

  const lockSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: KITE_MOTION.glide,
        })
      : 0;
  const lockClamp = Math.max(0, Math.min(1, lockSpring));

  const entryOpacity = isInstant
    ? 1
    : interpolate(frame, [0, 32], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const glideProgress = isInstant
    ? 1
    : interpolate(frame, [0, snapFrame], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const sheenProgress = isInstant
    ? 0
    : interpolate(frame, [snapFrame, snapFrame + 28], [0, 1], {
        easing: KITE_MOTION.easeOut,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const sheenX = interpolate(sheenProgress, [0, 1], [-120, 140]);
  const sheenOpacity =
    sheenProgress > 0 && sheenProgress < 1
      ? interpolate(sheenProgress, [0, 0.25, 0.75, 1], [0, 0.85, 0.45, 0])
      : 0;

  const cardOuterR = KITE_THEME.radiusCard; // 12px
  const cardInnerR = innerRadius(cardOuterR); // 11px

  return (
    <EditorialStageCard
      kicker={kicker}
      title="Agents"
      accent="cobalt"
      sceneFrames={sceneFrames}
      sheenProgress={sheenProgress}
      rimHighlight={0.4 + lockClamp * 0.4}
      footerText="Autonomous Specialists · Campaigns · Release Gates"
      telemetryContent={
        <span
          style={{
            fontFamily: KITE_THEME.fontMono,
            fontSize: isPortrait ? 11.5 : 12.5,
            fontWeight: 500,
            letterSpacing: '0.02em',
            lineHeight: 1,
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ color: '#84abff' }}>Hub</span>
          <span style={{ color: 'rgba(156, 163, 175, 0.5)' }}>{' · '}</span>
          <span style={{ color: KITE_THEME.textPrimary }}>Campaigns</span>
          <span style={{ color: 'rgba(156, 163, 175, 0.5)' }}>{' · '}</span>
          <span style={{ color: KITE_THEME.statusRunning }}>Triage Inbox</span>
        </span>
      }
    >
      <div style={{ position: 'relative', paddingBlock: isPortrait ? 4 : 6 }}>
        {/* Subtle horizontal machined rail track behind pillars */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: '50%',
            height: 1,
            background:
              'linear-gradient(90deg, transparent 0%, rgba(92, 143, 255, 0.24) 18%, rgba(255, 255, 255, 0.10) 50%, rgba(74, 222, 128, 0.24) 82%, transparent 100%)',
            transform: 'translateY(-50%)',
            pointerEvents: 'none',
          }}
        />

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isPortrait ? '1fr' : 'repeat(3, 1fr)',
            gap: isPortrait ? 14 : 18,
            position: 'relative',
            zIndex: 1,
          }}
        >
          {SPECIALIST_PILLARS.map((pillar, idx) => {
            const preLockX = interpolate(
              glideProgress,
              [0, 1],
              [pillar.initialOffsetX * pillar.parallaxSpeed, pillar.initialOffsetX * 0.14],
            );
            const currentX = isPortrait ? 0 : interpolate(lockSpring, [0, 1], [preLockX, 0]);
            const currentY = isPortrait
              ? interpolate(lockSpring, [0, 1], [12 * pillar.parallaxSpeed, 0])
              : 0;
            const slotScale = interpolate(lockSpring, [0, 1], [0.96, 1.0]);
            const cardFade = isInstant
              ? 1
              : interpolate(frame, [idx * 6, idx * 6 + 26], [0, 1], {
                  easing: KITE_MOTION.easeCinematic,
                  extrapolateLeft: 'clamp',
                  extrapolateRight: 'clamp',
                });

            return (
              <div
                key={pillar.name}
                style={{
                  borderRadius: cardOuterR,
                  padding: 1,
                  background: `linear-gradient(180deg, ${lockClamp > 0.35 ? pillar.borderMix : 'rgba(255, 255, 255, 0.14)'} 0%, rgba(255, 255, 255, 0.05) 100%)`,
                  boxShadow: KITE_THEME.shadowCard,
                  opacity: entryOpacity * cardFade,
                  transform: `translate3d(${currentX.toFixed(2)}px, ${currentY.toFixed(2)}px, 0) scale(${slotScale.toFixed(4)})`,
                  willChange: 'transform, opacity',
                  boxSizing: 'border-box',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    borderRadius: cardInnerR,
                    background: 'linear-gradient(180deg, #10131a 0%, #090b0f 100%)',
                    boxShadow: KITE_THEME.insetHighlightStrong,
                    padding: isPortrait ? '16px 20px' : '18px 20px',
                    minHeight: isPortrait ? 98 : 220,
                    display: 'flex',
                    flexDirection: isPortrait ? 'row' : 'column',
                    alignItems: isPortrait ? 'center' : 'flex-start',
                    justifyContent: 'space-between',
                    gap: 14,
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                  }}
                >
                  {sheenOpacity > 0.005 ? (
                    <div
                      style={{
                        position: 'absolute',
                        inset: -2,
                        width: '55%',
                        background:
                          'linear-gradient(108deg, transparent 0%, rgba(92, 143, 255, 0.14) 44%, rgba(255, 255, 255, 0.16) 52%, transparent 100%)',
                        transform: `translate3d(${sheenX}%, 0, 0)`,
                        opacity: sheenOpacity,
                        pointerEvents: 'none',
                      }}
                    />
                  ) : null}

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      width: isPortrait ? 'auto' : '100%',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: KITE_THEME.radiusPill,
                          backgroundColor: pillar.dotColor,
                          boxShadow: `0 0 0 3px ${pillar.dotColor}28`,
                        }}
                      />
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 11,
                          fontWeight: 600,
                          letterSpacing: '0.14em',
                          color: pillar.dotColor,
                          lineHeight: 1,
                        }}
                      >
                        {pillar.tag}
                      </span>
                    </div>

                    {!isPortrait ? (
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 10.5,
                          fontWeight: 500,
                          color: lockClamp > 0.5 ? KITE_THEME.textSecondary : KITE_THEME.textMuted,
                          opacity: 0.45 + lockClamp * 0.55,
                        }}
                      >
                        {pillar.metric}
                      </span>
                    ) : null}
                  </div>

                  {/* Animated PixelFX v2 Character + Depth-Layered Phase Aura Medallion */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 14,
                      width: '100%',
                    }}
                  >
                    <PixelFxMedallion
                      size={64}
                      spriteSize={48}
                      spriteSrc={`brand/pixelfx/${pillar.packId}/sprites/coordinator-working.png`}
                      auraBackSrc={`brand/pixelfx/${pillar.packId}/auras/coordinator-active-back.png`}
                      auraFrontSrc={`brand/pixelfx/${pillar.packId}/auras/coordinator-active-front.png`}
                      accent={pillar.dotColor}
                      phaseOffsetFrames={pillar.phaseOffsetFrames}
                    />
                    {isPortrait ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 19,
                            fontWeight: 600,
                            letterSpacing: '-0.025em',
                            color: KITE_THEME.textPrimary,
                            lineHeight: 1.15,
                          }}
                        >
                          {pillar.name}
                        </div>
                        <div
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 13,
                            fontWeight: 400,
                            color: KITE_THEME.textSecondary,
                            lineHeight: 1.35,
                          }}
                        >
                          {pillar.subtitle}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {!isPortrait ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 20,
                          fontWeight: 600,
                          letterSpacing: '-0.025em',
                          color: KITE_THEME.textPrimary,
                          lineHeight: 1.15,
                        }}
                      >
                        {pillar.name}
                      </div>
                      <div
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 13,
                          fontWeight: 400,
                          color: KITE_THEME.textSecondary,
                          lineHeight: 1.4,
                        }}
                      >
                        {pillar.subtitle}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </EditorialStageCard>
  );
};
