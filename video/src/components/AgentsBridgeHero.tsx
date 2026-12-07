import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';

export interface AgentsBridgeHeroProps {
  /** Local frame inside Scene07AgentsBridge when Specialists ignite (72 = global f=3672 / 61.20s). */
  snapFrame: number;
  /** Total duration of Scene07AgentsBridge in frames (defaults to 180). */
  sceneFrames?: number;
}

interface SpecialistRoleCard {
  name: string;
  tag: string;
  subtitle: string;
  dotColor: string;
  ringBg: string;
  borderMix: string;
}

const SPECIALIST_CARDS: readonly SpecialistRoleCard[] = [
  {
    name: 'Project Guardian',
    tag: 'AUDIT',
    subtitle: 'Contracts & release gates',
    dotColor: KITE_THEME.champagneGold,
    ringBg: 'rgba(226, 192, 134, 0.18)',
    borderMix: 'rgba(226, 192, 134, 0.34)',
  },
  {
    name: 'PR Diff Reviewer',
    tag: 'REVIEW',
    subtitle: 'Security & regression checks',
    dotColor: KITE_THEME.accent,
    ringBg: 'rgba(92, 143, 255, 0.20)',
    borderMix: 'rgba(92, 143, 255, 0.36)',
  },
  {
    name: 'Release Auditor',
    tag: 'SHIP',
    subtitle: 'Checklists & rollback safety',
    dotColor: KITE_THEME.statusRunning,
    ringBg: 'rgba(74, 222, 128, 0.18)',
    borderMix: 'rgba(74, 222, 128, 0.32)',
  },
] as const;

/**
 * Bespoke Tactile Hardware Panel for Kite Autonomous Specialist Agents.
 *
 * Sibling industrial craft to `SwarmBridgeHero.tsx` & `ModePillHero.tsx` — distinct cool
 * focus-blue (`#5c8fff`) + emerald-live (`#4ade80`) identity (`14px` outer / `13px` concentric
 * obsidian chassis, zero CSS `blur()`, zero SVG `feTurbulence`):
 *   - Beat 1 (`f=0..71`): Enters smoothly as a compact machined obsidian header bar showing
 *     mono chip `AGENTS · AUTONOMOUS SPECIALISTS` with a standby `#5c8fff` status dot.
 *   - Beat 2 (`f=72`, synced to `TIMELINE_CUES.agentsBridgeSnapLocal`): Spring ignition
 *     (`KITE_MOTION.modePillSpring`) + `108deg` indigo-white specular sheen sweep — expanding
 *     cleanly to display `Agents` (`Geist Variable` 600, `-0.03em`), right-side mono pill
 *     `Specialists · Work Items · Live Runs`, hairline divider, and 3 concentric `rounded-card`
 *     (`12px` / `11px`) specialist role cards fanning in cleanly across 16:9 and 9:16.
 */
export const AgentsBridgeHero: React.FC<AgentsBridgeHeroProps> = ({
  snapFrame,
  sceneFrames = 180,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  // Smooth initial entrance settling gracefully during incoming 36f dissolve before Beat 1 holds to f=72
  const enterProgress = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opticalDrift = interpolate(frame, [0, sceneFrames], [0.986, 1.014], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Subtle tactile detent press anticipation right before expansion
  const triggerPress = interpolate(
    frame,
    [snapFrame - 6, snapFrame - 1, snapFrame + 5],
    [1, 0.98, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Exact Kite spring physics (`{ stiffness: 420, damping: 28, mass: 0.72 }`)
  const igniteSpring =
    frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: KITE_MOTION.modePillSpring,
        })
      : 0;
  const igniteClamp = Math.max(0, Math.min(1, igniteSpring));

  // Standby dot subtle breath during Beat 1
  const standbyDotOpacity = interpolate(
    frame,
    [10, 24, 38, 54, snapFrame],
    [0.9, 0.45, 0.94, 0.52, 1.0],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Beat 1 -> Beat 2 content crossfade inside the expanding chassis
  const standbyOpacity = interpolate(frame, [snapFrame - 2, snapFrame + 10], [1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const liveHeaderReveal = interpolate(frame, [snapFrame + 4, snapFrame + 22], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // 108deg indigo-white specular sheen sweep on Beat 2 ignition
  const sheenProgress = interpolate(frame, [snapFrame, snapFrame + 28], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenX = interpolate(sheenProgress, [0, 1], [-125, 135]);
  const sheenOpacity = interpolate(sheenProgress, [0, 0.22, 0.72, 1], [0, 0.95, 0.55, 0]);

  // Top 1px focus-blue specular rim pulse on ignition
  const rimPulseScaleX =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 10, snapFrame + 24], [0.5, 1.04, 1], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0.46;
  const rimPulseOpacity =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 8, snapFrame + 24], [0.35, 1, 0.8], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0.24;

  // Machined housing dimensions (responsive 16:9 & 9:16)
  const compactW = isPortrait ? 520 : 548;
  const compactH = isPortrait ? 92 : 96;
  const expandedW = isPortrait ? 820 : 940;
  const expandedH = isPortrait ? 520 : 322;

  const boxW = interpolate(igniteSpring, [0, 1], [compactW, expandedW]);
  const boxH = interpolate(igniteSpring, [0, 1], [compactH, expandedH]);

  const outerR = KITE_THEME.radiusDialog; // 14px
  const innerR = innerRadius(outerR); // 13px concentric
  const chipOuterR = KITE_THEME.radiusControl; // 8px
  const chipInnerR = innerRadius(chipOuterR); // 7px concentric
  const cardOuterR = KITE_THEME.radiusCard; // 12px
  const cardInnerR = innerRadius(cardOuterR); // 11px concentric

  const borderBlueMix = interpolate(igniteClamp, [0, 1], [0.22, 0.44]);
  const borderEmeraldMix = interpolate(igniteClamp, [0, 1], [0.06, 0.22]);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: enterProgress,
        transform: `translate3d(0, ${interpolate(enterProgress, [0, 1], [16, 0])}px, 0) scale(${opticalDrift * triggerPress})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Outer Machined Housing (`rounded-dialog` 14px) */}
      <div
        style={{
          position: 'relative',
          width: boxW,
          height: boxH,
          borderRadius: outerR,
          padding: 1,
          background: `linear-gradient(180deg, rgba(92, 143, 255, ${borderBlueMix}) 0%, rgba(255, 255, 255, 0.12) 44%, rgba(74, 222, 128, ${borderEmeraldMix}) 100%)`,
          boxShadow:
            '0 36px 88px -22px rgba(0, 0, 0, 0.92), 0 12px 32px -12px rgba(0, 0, 0, 0.78)',
          boxSizing: 'border-box',
        }}
      >
        {/* Inner Recessed Chassis (`13px` concentric) */}
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            borderRadius: innerR,
            background: 'linear-gradient(180deg, #0b0c0f 0%, #12141a 100%)',
            boxShadow:
              'inset 0 2px 10px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
            overflow: 'hidden',
            boxSizing: 'border-box',
          }}
        >
          {/* Ambient focus-blue + emerald overhead reflection inside chassis */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background:
                'radial-gradient(66% 58% at 50% 0%, rgba(92, 143, 255, 0.11) 0%, rgba(74, 222, 128, 0.04) 50%, transparent 78%)',
              opacity: igniteClamp,
              pointerEvents: 'none',
            }}
          />

          {/* Top 1px focus-blue specular rim highlight */}
          <div
            style={{
              position: 'absolute',
              left: '12%',
              right: '12%',
              top: 0,
              height: 1.5,
              background:
                'linear-gradient(90deg, transparent, rgba(132, 171, 255, 0.8) 50%, transparent)',
              opacity: rimPulseOpacity,
              transform: `scaleX(${rimPulseScaleX})`,
              transformOrigin: 'center',
              pointerEvents: 'none',
            }}
          />

          {/* 108deg Indigo-White Specular Sheen Sweep on Ignition */}
          {sheenOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: -2,
                width: '58%',
                background:
                  'linear-gradient(108deg, transparent 0%, rgba(92, 143, 255, 0.22) 38%, rgba(240, 246, 255, 0.24) 52%, transparent 100%)',
                transform: `translate3d(${sheenX}%, 0, 0)`,
                opacity: sheenOpacity,
                pointerEvents: 'none',
              }}
            />
          ) : null}

          {/* Beat 1: Compact Machined Header Bar (`AGENTS · AUTONOMOUS SPECIALISTS`) */}
          {standbyOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: standbyOpacity,
                transform: `scale(${interpolate(standbyOpacity, [0, 1], [0.95, 1])})`,
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  borderRadius: chipOuterR,
                  padding: 1,
                  background:
                    'linear-gradient(180deg, rgba(92, 143, 255, 0.34) 0%, rgba(255, 255, 255, 0.08) 100%)',
                  boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.55)',
                }}
              >
                <div
                  style={{
                    borderRadius: chipInnerR,
                    backgroundColor: '#090a0d',
                    padding: isPortrait ? '13px 22px' : '14px 26px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                  }}
                >
                  <span
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: KITE_THEME.accent,
                      boxShadow: '0 0 0 3px rgba(92, 143, 255, 0.18)',
                      opacity: standbyDotOpacity,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: isPortrait ? 14 : 15,
                      fontWeight: 500,
                      letterSpacing: '0.12em',
                      color: KITE_THEME.textPrimary,
                      lineHeight: 1,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span style={{ color: '#84abff' }}>AGENTS</span>
                    <span style={{ color: 'rgba(156, 163, 175, 0.52)' }}>{' · '}</span>
                    <span style={{ color: KITE_THEME.textSecondary }}>AUTONOMOUS SPECIALISTS</span>
                  </span>
                </div>
              </div>
            </div>
          ) : null}

          {/* Beat 2: Expanded `Agents` Wordmark + Right Pill + 3 Specialist Role Cards */}
          {liveHeaderReveal > 0.005 ? (
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                padding: isPortrait ? '28px 30px 28px' : '28px 40px 30px',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                opacity: liveHeaderReveal,
              }}
            >
              {/* Top Header Row */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                  transform: `translate3d(0, ${interpolate(liveHeaderReveal, [0, 1], [8, 0])}px, 0)`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  {/* Glowing focus-blue / emerald live indicator */}
                  <span
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: KITE_THEME.radiusPill,
                      background: `linear-gradient(135deg, ${KITE_THEME.accent} 0%, ${KITE_THEME.statusRunning} 100%)`,
                      boxShadow:
                        '0 0 0 4px rgba(92, 143, 255, 0.18), 0 0 12px rgba(74, 222, 128, 0.25)',
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: isPortrait ? 38 : 44,
                      fontWeight: 600,
                      letterSpacing: '-0.03em',
                      lineHeight: 1,
                      color: KITE_THEME.textPrimary,
                    }}
                  >
                    Agents
                  </span>
                </div>

                {/* Right-side mono pill (`rounded-control` 8px / 7px concentric) */}
                <div
                  style={{
                    borderRadius: chipOuterR,
                    padding: 1,
                    background:
                      'linear-gradient(180deg, rgba(92, 143, 255, 0.34) 0%, rgba(255, 255, 255, 0.08) 100%)',
                    flexShrink: 0,
                  }}
                >
                  <div
                    style={{
                      borderRadius: chipInnerR,
                      backgroundColor: '#090a0d',
                      padding: isPortrait ? '8px 13px' : '9px 16px',
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: isPortrait ? 11.5 : 12.5,
                        fontWeight: 500,
                        letterSpacing: '0.01em',
                        lineHeight: 1,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span style={{ color: '#84abff' }}>Specialists</span>
                      <span style={{ color: 'rgba(156, 163, 175, 0.5)' }}>{' · '}</span>
                      <span style={{ color: KITE_THEME.textPrimary }}>Work Items</span>
                      <span style={{ color: 'rgba(156, 163, 175, 0.5)' }}>{' · '}</span>
                      <span style={{ color: KITE_THEME.statusRunning }}>Live Runs</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Cool focus-blue -> emerald hairline separator */}
              <div
                style={{
                  height: 1,
                  width: '100%',
                  background:
                    'linear-gradient(90deg, rgba(92, 143, 255, 0.32) 0%, rgba(255, 255, 255, 0.08) 50%, rgba(74, 222, 128, 0.28) 100%)',
                }}
              />

              {/* 3 Machined Obsidian Specialist Role Cards (`rounded-card` 12px / 11px concentric) */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isPortrait ? '1fr' : 'repeat(3, 1fr)',
                  gap: isPortrait ? 14 : 18,
                  width: '100%',
                }}
              >
                {SPECIALIST_CARDS.map((card, index) => {
                  const cardDelay = snapFrame + 6 + index * 4;
                  const cardReveal = interpolate(frame, [cardDelay, cardDelay + 22], [0, 1], {
                    easing: KITE_MOTION.easeCinematic,
                    extrapolateLeft: 'clamp',
                    extrapolateRight: 'clamp',
                  });
                  const fanShiftX = isPortrait
                    ? 0
                    : interpolate(cardReveal, [0, 1], [(1 - index) * 20, 0]);
                  const fanShiftY = interpolate(cardReveal, [0, 1], [12, 0]);
                  const cardScale = interpolate(cardReveal, [0, 1], [0.92, 1]);

                  return (
                    <div
                      key={card.name}
                      style={{
                        borderRadius: cardOuterR,
                        padding: 1,
                        background: `linear-gradient(180deg, ${card.borderMix} 0%, rgba(255, 255, 255, 0.06) 100%)`,
                        boxShadow: KITE_THEME.shadowCard,
                        opacity: cardReveal,
                        transform: `translate3d(${fanShiftX}px, ${fanShiftY}px, 0) scale(${cardScale})`,
                        willChange: 'transform, opacity',
                        boxSizing: 'border-box',
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          borderRadius: cardInnerR,
                          background: 'linear-gradient(180deg, #101319 0%, #0a0b0e 100%)',
                          boxShadow: KITE_THEME.insetHighlightStrong,
                          padding: isPortrait ? '18px 22px' : '22px 20px',
                          display: 'flex',
                          flexDirection: isPortrait ? 'row' : 'column',
                          alignItems: isPortrait ? 'center' : 'flex-start',
                          justifyContent: 'space-between',
                          gap: isPortrait ? 16 : 16,
                          minHeight: isPortrait ? 84 : 138,
                          boxSizing: 'border-box',
                        }}
                      >
                        {/* Tag chip + status dot */}
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            order: isPortrait ? 2 : 1,
                            flexShrink: 0,
                          }}
                        >
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: KITE_THEME.radiusPill,
                              backgroundColor: card.dotColor,
                              boxShadow: `0 0 0 3px ${card.ringBg}`,
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontMono,
                              fontSize: 11,
                              fontWeight: 600,
                              letterSpacing: '0.12em',
                              color: card.dotColor,
                              lineHeight: 1,
                            }}
                          >
                            {card.tag}
                          </span>
                        </div>

                        {/* Title + concise subtitle */}
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            order: isPortrait ? 1 : 2,
                          }}
                        >
                          <div
                            style={{
                              fontFamily: KITE_THEME.fontSans,
                              fontSize: isPortrait ? 18 : 17.5,
                              fontWeight: 600,
                              letterSpacing: '-0.02em',
                              color: KITE_THEME.textPrimary,
                              lineHeight: 1.15,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {card.name}
                          </div>
                          <div
                            style={{
                              fontFamily: KITE_THEME.fontSans,
                              fontSize: isPortrait ? 13.5 : 13,
                              fontWeight: 400,
                              color: '#9ca3af',
                              lineHeight: 1.35,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {card.subtitle}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};
