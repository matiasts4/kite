import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { SWARM_PACK_MEDALLIONS } from '../config';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';

export interface SwarmBridgeHeroProps {
  /** Local frame inside Scene05SwarmBridge when `/kite-swarm` ignites (72 = global f=2664 / 44.40s). */
  snapFrame: number;
  /** Total duration of Scene05SwarmBridge in frames (defaults to 180). */
  sceneFrames?: number;
}

/**
 * Bespoke Tactile Hardware Command Housing for KiteSwarm (`/kite-swarm · La Manada`).
 *
 * Sibling industrial craft to `ModePillHero.tsx` — NOT a duplicate of the `Code | Thread`
 * stadium pill:
 *   - Machined warm-obsidian command housing (`rounded-dialog` 14px outer / 13px concentric
 *     inner hairline, `#0b0c0f -> #12141a` recessed chassis, champagne-gold `#E2C086` +
 *     emerald-live `#4ade80` accents, zero CSS `blur()`, zero SVG `feTurbulence`).
 *   - Beat 1 (`f=0..71`): Enters smoothly showing the crisp `/kite-swarm` command pill
 *     (`#E2C086` slash + subtle caret) and standby indicator dot.
 *   - Beat 2 (`f=72`, synced to `TIMELINE_CUES.swarmBridgeSnapLocal`): Spring ignition
 *     (`KITE_MOTION.modePillSpring`) + `108deg` champagne specular sheen sweep — igniting the
 *     emerald live indicator, revealing `Swarm` (`Geist Variable` 600, `-0.03em`) alongside
 *     `/kite-swarm · La Manada`, and fanning out the 4 official Matte Editorial Pack medallions
 *     (`Alpha`, `Tracker`, `Hunter`, `Sentinel`).
 */
export const SwarmBridgeHero: React.FC<SwarmBridgeHeroProps> = ({
  snapFrame,
  sceneFrames = 180,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  // Smooth entrance settling gracefully during incoming 36f dissolve before Beat 1 holds to f=72
  const enterProgress = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opticalDrift = interpolate(frame, [0, sceneFrames], [0.986, 1.014], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Micro tactile press compression right before `/kite-swarm` ignition
  const triggerPress = interpolate(
    frame,
    [snapFrame - 6, snapFrame - 1, snapFrame + 5],
    [1, 0.978, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Spring ignition matching Kite's hardware detent physics (`{ stiffness: 420, damping: 28, mass: 0.72 }`)
  const igniteSpring =
    frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: KITE_MOTION.modePillSpring,
        })
      : 0;
  const igniteClamp = Math.max(0, Math.min(1, igniteSpring));

  // Caret subtle breath during Beat 1 standby
  const caretOpacity = interpolate(frame, [12, 26, 40, 54, snapFrame], [0.88, 0.35, 0.92, 0.42, 0.95], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Beat 1 -> Beat 2 content cross-dissolve inside the expanding chassis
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

  // 108deg champagne specular sheen sweeping across the chassis on ignition
  const sheenProgress = interpolate(frame, [snapFrame, snapFrame + 28], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenX = interpolate(sheenProgress, [0, 1], [-125, 135]);
  const sheenOpacity = interpolate(sheenProgress, [0, 0.22, 0.72, 1], [0, 0.95, 0.55, 0]);

  // Top 1px champagne-gold rim pulse on ignition
  const rimPulseScaleX =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 10, snapFrame + 24], [0.52, 1.04, 1], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0.45;
  const rimPulseOpacity =
    frame >= snapFrame
      ? interpolate(frame, [snapFrame, snapFrame + 8, snapFrame + 24], [0.35, 1, 0.78], {
          easing: KITE_MOTION.easeOut,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0.24;

  // Machined housing dimensions (responsive 16:9 & 9:16)
  const compactW = isPortrait ? 420 : 448;
  const compactH = isPortrait ? 104 : 112;
  const expandedW = isPortrait ? 760 : 880;
  const expandedH = isPortrait ? 496 : 336;

  const boxW = interpolate(igniteSpring, [0, 1], [compactW, expandedW]);
  const boxH = interpolate(igniteSpring, [0, 1], [compactH, expandedH]);

  const outerR = KITE_THEME.radiusDialog; // 14px
  const innerR = innerRadius(outerR); // 13px concentric
  const capsuleOuterR = KITE_THEME.radiusControl; // 8px
  const capsuleInnerR = innerRadius(capsuleOuterR); // 7px concentric

  const medallionSize = isPortrait ? 108 : 114;

  const borderGoldMix = interpolate(igniteClamp, [0, 1], [0.18, 0.44]);
  const borderEmeraldMix = interpolate(igniteClamp, [0, 1], [0.0, 0.20]);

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
          background: `linear-gradient(180deg, rgba(226, 192, 134, ${borderGoldMix}) 0%, rgba(255, 255, 255, 0.12) 42%, rgba(74, 222, 128, ${borderEmeraldMix}) 100%)`,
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
          {/* Ambient champagne + emerald overhead reflection inside chassis */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background:
                'radial-gradient(64% 58% at 50% 0%, rgba(226, 192, 134, 0.09) 0%, rgba(74, 222, 128, 0.04) 48%, transparent 78%)',
              opacity: igniteClamp,
              pointerEvents: 'none',
            }}
          />

          {/* Top 1px champagne-gold specular rim highlight */}
          <div
            style={{
              position: 'absolute',
              left: '12%',
              right: '12%',
              top: 0,
              height: 1.5,
              background:
                'linear-gradient(90deg, transparent, rgba(226, 192, 134, 0.75) 50%, transparent)',
              opacity: rimPulseOpacity,
              transform: `scaleX(${rimPulseScaleX})`,
              transformOrigin: 'center',
              pointerEvents: 'none',
            }}
          />

          {/* 108deg Champagne Specular Sheen Sweep on Ignition */}
          {sheenOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: -2,
                width: '58%',
                background:
                  'linear-gradient(108deg, transparent 0%, rgba(226, 192, 134, 0.20) 40%, rgba(255, 248, 232, 0.24) 52%, transparent 100%)',
                transform: `translate3d(${sheenX}%, 0, 0)`,
                opacity: sheenOpacity,
                pointerEvents: 'none',
              }}
            />
          ) : null}

          {/* Beat 1: Centered `/kite-swarm` Standby Command Capsule */}
          {standbyOpacity > 0.005 ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: standbyOpacity,
                transform: `scale(${interpolate(standbyOpacity, [0, 1], [0.94, 1])})`,
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  borderRadius: capsuleOuterR,
                  padding: 1,
                  background:
                    'linear-gradient(180deg, rgba(226, 192, 134, 0.28) 0%, rgba(255, 255, 255, 0.08) 100%)',
                  boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.55)',
                }}
              >
                <div
                  style={{
                    borderRadius: capsuleInnerR,
                    backgroundColor: '#090a0d',
                    padding: isPortrait ? '14px 24px' : '16px 28px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                  }}
                >
                  {/* Standby status dot */}
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: 'rgba(226, 192, 134, 0.65)',
                      boxShadow: '0 0 0 3px rgba(226, 192, 134, 0.14)',
                      flexShrink: 0,
                    }}
                  />

                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: isPortrait ? 24 : 28,
                      fontWeight: 500,
                      letterSpacing: '-0.02em',
                      lineHeight: 1,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span style={{ color: KITE_THEME.champagneGold }}>/</span>
                    <span style={{ color: KITE_THEME.textPrimary }}>kite-swarm</span>
                  </span>

                  {/* Subtle terminal caret */}
                  <span
                    style={{
                      width: 2.5,
                      height: isPortrait ? 22 : 26,
                      borderRadius: 1,
                      backgroundColor: KITE_THEME.champagneGold,
                      opacity: caretOpacity,
                      flexShrink: 0,
                    }}
                  />
                </div>
              </div>
            </div>
          ) : null}

          {/* Beat 2: Ignited `Swarm` Header + 4 Matte Editorial Pack Medallions */}
          {liveHeaderReveal > 0.005 ? (
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                padding: isPortrait ? '28px 32px 26px' : '28px 42px 28px',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                opacity: liveHeaderReveal,
              }}
            >
              {/* Top Header Row: Emerald Live + `Swarm` Display Wordmark + `/kite-swarm · La Manada` Badge */}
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
                  {/* Live emerald indicator with concentric ring */}
                  <span
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: KITE_THEME.statusRunning,
                      boxShadow: '0 0 0 4px rgba(74, 222, 128, 0.18)',
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: isPortrait ? 40 : 46,
                      fontWeight: 600,
                      letterSpacing: '-0.03em',
                      lineHeight: 1,
                      color: KITE_THEME.textPrimary,
                    }}
                  >
                    Swarm
                  </span>
                </div>

                {/* `/kite-swarm · La Manada` mono badge (`rounded-control` 8px / 7px concentric) */}
                <div
                  style={{
                    borderRadius: capsuleOuterR,
                    padding: 1,
                    background:
                      'linear-gradient(180deg, rgba(226, 192, 134, 0.34) 0%, rgba(255, 255, 255, 0.09) 100%)',
                    flexShrink: 0,
                  }}
                >
                  <div
                    style={{
                      borderRadius: capsuleInnerR,
                      backgroundColor: '#090a0d',
                      padding: isPortrait ? '8px 14px' : '9px 16px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: isPortrait ? 12 : 13,
                        fontWeight: 500,
                        letterSpacing: '0.01em',
                        lineHeight: 1,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span style={{ color: KITE_THEME.champagneGold }}>/</span>
                      <span style={{ color: KITE_THEME.textPrimary }}>kite-swarm</span>
                      <span style={{ color: 'rgba(156, 163, 175, 0.55)' }}>{' · '}</span>
                      <span style={{ color: KITE_THEME.champagneGold }}>La Manada</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Architectural obsidian hairline divider */}
              <div
                style={{
                  height: 1,
                  width: '100%',
                  background:
                    'linear-gradient(90deg, rgba(226, 192, 134, 0.24) 0%, rgba(255, 255, 255, 0.08) 50%, rgba(74, 222, 128, 0.22) 100%)',
                }}
              />

              {/* Pack Medallion Fan-Out (`Alpha`, `Tracker`, `Hunter`, `Sentinel`) */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isPortrait
                    ? `repeat(2, ${medallionSize + 36}px)`
                    : `repeat(4, 1fr)`,
                  justifyContent: 'center',
                  justifyItems: 'center',
                  gap: isPortrait ? '22px 48px' : 24,
                  paddingTop: 2,
                }}
              >
                {SWARM_PACK_MEDALLIONS.map((member, index) => {
                  const memberDelay = snapFrame + 6 + index * 4;
                  const memberReveal = interpolate(frame, [memberDelay, memberDelay + 22], [0, 1], {
                    easing: KITE_MOTION.easeCinematic,
                    extrapolateLeft: 'clamp',
                    extrapolateRight: 'clamp',
                  });
                  // Symmetric fan-out spread from center on 16:9
                  const fanOriginShift = (index - 1.5) * -28;
                  const fanX = isPortrait
                    ? 0
                    : interpolate(memberReveal, [0, 1], [fanOriginShift, 0]);
                  const fanY = interpolate(memberReveal, [0, 1], [12, 0]);
                  const memberScale = interpolate(memberReveal, [0, 1], [0.86, 1]);
                  const isAlpha = member.name === 'Alpha';

                  return (
                    <div
                      key={member.name}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 10,
                        opacity: memberReveal,
                        transform: `translate3d(${fanX}px, ${fanY}px, 0) scale(${memberScale})`,
                        willChange: 'transform, opacity',
                      }}
                    >
                      {/* Circular Concentric Obsidian Medallion Frame */}
                      <div
                        style={{
                          width: medallionSize,
                          height: medallionSize,
                          borderRadius: KITE_THEME.radiusPill,
                          padding: 1.5,
                          background: isAlpha
                            ? 'linear-gradient(180deg, rgba(226, 192, 134, 0.72) 0%, rgba(226, 192, 134, 0.24) 55%, rgba(74, 222, 128, 0.34) 100%)'
                            : `linear-gradient(180deg, rgba(226, 192, 134, 0.36) 0%, rgba(255, 255, 255, 0.14) 48%, rgba(74, 222, 128, 0.38) 100%)`,
                          boxShadow: isAlpha
                            ? '0 14px 32px -12px rgba(226, 192, 134, 0.22), 0 10px 24px -10px rgba(0, 0, 0, 0.85)'
                            : '0 12px 26px -12px rgba(0, 0, 0, 0.85)',
                          boxSizing: 'border-box',
                        }}
                      >
                        <div
                          style={{
                            position: 'relative',
                            width: '100%',
                            height: '100%',
                            borderRadius: KITE_THEME.radiusPill,
                            background: isAlpha
                              ? 'radial-gradient(circle at 50% 34%, #1e1b16 0%, #0a0b0e 78%)'
                              : 'radial-gradient(circle at 50% 34%, #161922 0%, #0a0b0e 78%)',
                            boxShadow:
                              'inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -8px 16px rgba(0, 0, 0, 0.72)',
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <Img
                            src={staticFile(member.asset)}
                            alt={member.name}
                            style={{
                              width: '86%',
                              height: '86%',
                              marginTop: '6%',
                              objectFit: 'contain',
                              display: 'block',
                              userSelect: 'none',
                            }}
                          />
                        </div>
                      </div>

                      {/* Clean Name + Live Role Micro-Row */}
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 14,
                            fontWeight: 600,
                            letterSpacing: '-0.012em',
                            color: KITE_THEME.textPrimary,
                            lineHeight: 1,
                          }}
                        >
                          {member.name}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span
                            style={{
                              width: 5,
                              height: 5,
                              borderRadius: KITE_THEME.radiusPill,
                              backgroundColor: isAlpha
                                ? KITE_THEME.champagneGold
                                : KITE_THEME.statusRunning,
                            }}
                          />
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontMono,
                              fontSize: 10.5,
                              fontWeight: 500,
                              letterSpacing: '0.08em',
                              textTransform: 'uppercase',
                              color: isAlpha ? KITE_THEME.champagneGold : '#9ca3af',
                              lineHeight: 1,
                            }}
                          >
                            {member.role}
                          </span>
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
