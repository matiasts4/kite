import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';

export interface SwarmBridgeHeroProps {
  /** Local frame when `/kite-swarm` ignites into the 4-node mission topology (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"03 · KITESWARM"`). */
  kicker?: string;
}

interface MissionWorkerNode {
  mission: string;
  role: string;
  branch: string;
  delta: string;
  accent: string;
  packId: Studio3DPackId;
  archetype: CharacterArchetype;
  emotion: Studio3DEmotion;
  side: 'left' | 'right';
  row: 'top' | 'bottom';
  phaseOffsetFrames: number;
}

const MISSION_WORKERS: readonly MissionWorkerNode[] = [
  {
    mission: 'OAuth Session Relay',
    role: 'Orchestrator',
    branch: 'wt/oauth-relay',
    delta: '+42 −8',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d-plush',
    archetype: 'coordinator',
    emotion: 'working',
    side: 'left',
    row: 'top',
    phaseOffsetFrames: 0,
  },
  {
    mission: 'Retry Backoff Queue',
    role: 'Implementer',
    branch: 'wt/retry-queue',
    delta: '+28 −4',
    accent: KITE_THEME.accent,
    packId: 'studio3d-plush',
    archetype: 'alpha',
    emotion: 'happy',
    side: 'right',
    row: 'top',
    phaseOffsetFrames: 12,
  },
  {
    mission: 'Token Rotation Audit',
    role: 'Reviewer',
    branch: 'wt/token-audit',
    delta: '0 issues',
    accent: KITE_THEME.statusRunning,
    packId: 'studio3d-chrome',
    archetype: 'arctic',
    emotion: 'working',
    side: 'left',
    row: 'bottom',
    phaseOffsetFrames: 24,
  },
  {
    mission: 'Checkout Layout QA',
    role: 'UI QA',
    branch: 'wt/checkout-qa',
    delta: '200 OK',
    accent: KITE_THEME.opticalCyan,
    packId: 'studio3d-crystal',
    archetype: 'watcher',
    emotion: 'working',
    side: 'right',
    row: 'bottom',
    phaseOffsetFrames: 36,
  },
] as const;

/**
 * Linear-Grade 2.5D Orchestration Topology Stage for KiteSwarm (`/kite-swarm · La Manada`).
 *
 * Replaces boxed medallion rows with an architectural mission-titled worker graph orbiting
 * a central Alpha Orchestrator hub, connected by animated SVG bezier conduits with traveling
 * light packets and starring native 60fps Studio 3D CLOVER-POD bots.
 */
export const SwarmBridgeHero: React.FC<SwarmBridgeHeroProps> = ({
  snapFrame = 54,
  sceneFrames = 150,
  kicker = '03 · KITESWARM',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

  // Beat 1 -> Beat 2 ignition spring at snapFrame
  const igniteSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: { stiffness: 175, damping: 23, mass: 1.05 },
        })
      : 0;
  const ignite = Math.max(0, Math.min(1, igniteSpring));

  // Tactile Enter keycap press right before snapFrame
  const enterPress = isInstant
    ? 1
    : interpolate(frame, [snapFrame - 6, snapFrame - 1, snapFrame + 5], [1, 0.965, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const standbyOpacity = isInstant
    ? 0
    : interpolate(frame, [snapFrame - 3, snapFrame + 10], [1, 0], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const graphOpacity = isInstant
    ? 1
    : interpolate(frame, [snapFrame + 2, snapFrame + 20], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const caretOpacity = interpolate(
    frame,
    [0, 14, 28, 42, Math.max(54, snapFrame)],
    [0.95, 0.25, 0.95, 0.25, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  // Typed command reveal during Beat 1 (`0..36f`)
  const cmdText = '/kite-swarm';
  const typedCount = isInstant
    ? cmdText.length
    : Math.min(cmdText.length, Math.max(1, Math.floor(interpolate(frame, [4, 34], [1, cmdText.length + 0.9]))));
  const visibleCmd = cmdText.slice(0, typedCount);

  // Subtle architectural drift + oblique 2.5D settle
  const rotX = isInstant ? 0 : interpolate(ignite, [0, 1], [6.5, 0]);
  const rotY = isInstant ? 0 : interpolate(ignite, [0, 1], [-2.5, 0]);
  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.99, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Animated conduit packet progress (0..1 looping smoothly post-ignition)
  const packetT = isInstant
    ? (frame % 48) / 48
    : ((Math.max(0, frame - snapFrame) * 0.028) % 1);

  const quadPt = (x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, t: number) => {
    const u = 1 - t;
    return {
      x: u * u * x0 + 2 * u * t * cx + t * t * x1,
      y: u * u * y0 + 2 * u * t * cy + t * t * y1,
    };
  };

  const conduits = [
    { x0: 660, y0: 278, cx: 520, cy: 205, x1: 422, y1: 158, color: KITE_THEME.champagneGold, offset: 0 },
    { x0: 820, y0: 278, cx: 960, cy: 205, x1: 1058, y1: 158, color: KITE_THEME.accent, offset: 0.25 },
    { x0: 660, y0: 312, cx: 520, cy: 385, x1: 422, y1: 432, color: KITE_THEME.statusRunning, offset: 0.5 },
    { x0: 820, y0: 312, cx: 960, cy: 385, x1: 1058, y1: 432, color: KITE_THEME.opticalCyan, offset: 0.75 },
  ] as const;

  const stageW = isPortrait ? 920 : 1480;
  const stageH = isPortrait ? 920 : 620;

  return (
    <div
      style={{
        position: 'relative',
        width: stageW,
        height: stageH,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        transform: `perspective(1600px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) scale(${(driftScale * enterPress).toFixed(4)})`,
        willChange: 'transform',
      }}
    >
      {/* Beat 1: Sleek Linear Command Capsule (`/kite-swarm` + tactile Enter keycap) */}
      {standbyOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 18,
            opacity: standbyOpacity,
            transform: `scale(${interpolate(standbyOpacity, [0, 1], [0.92, 1]).toFixed(4)})`,
            pointerEvents: 'none',
            zIndex: 20,
          }}
        >
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 11.5,
              fontWeight: 600,
              letterSpacing: '0.16em',
              color: KITE_THEME.champagneGold,
            }}
          >
            {kicker} · LA MANADA
          </span>

          <div
            style={{
              borderRadius: KITE_THEME.radiusDialog,
              padding: 1,
              background:
                'linear-gradient(180deg, rgba(226, 192, 134, 0.45) 0%, rgba(255, 255, 255, 0.10) 100%)',
              boxShadow: LINEAR_STAGE.shadowDeep,
            }}
          >
            <div
              style={{
                borderRadius: innerRadius(KITE_THEME.radiusDialog),
                background: 'linear-gradient(180deg, #12151e 0%, #090a0f 100%)',
                padding: '20px 28px',
                display: 'flex',
                alignItems: 'center',
                gap: 20,
                minWidth: 460,
                justifyContent: 'space-between',
                boxShadow: KITE_THEME.insetHighlightStrong,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: KITE_THEME.champagneGold,
                    boxShadow: '0 0 0 4px rgba(226, 192, 134, 0.16)',
                  }}
                />
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 30,
                    fontWeight: 600,
                    letterSpacing: '-0.025em',
                    color: KITE_THEME.textPrimary,
                    lineHeight: 1,
                  }}
                >
                  <span style={{ color: KITE_THEME.champagneGold }}>{visibleCmd.slice(0, 1)}</span>
                  <span>{visibleCmd.slice(1)}</span>
                </span>
                <span
                  style={{
                    width: 2.5,
                    height: 28,
                    backgroundColor: KITE_THEME.champagneGold,
                    opacity: caretOpacity,
                  }}
                />
              </div>

              {/* Tactile Enter Keycap */}
              <div
                style={{
                  padding: '7px 14px',
                  borderRadius: KITE_THEME.radiusSm,
                  backgroundColor: frame >= snapFrame - 5 ? 'rgba(226, 192, 134, 0.20)' : '#141720',
                  border: `1px solid ${frame >= snapFrame - 5 ? 'rgba(226, 192, 134, 0.55)' : 'rgba(255, 255, 255, 0.14)'}`,
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 600,
                  color: frame >= snapFrame - 5 ? KITE_THEME.champagneGold : KITE_THEME.textSecondary,
                  lineHeight: 1,
                }}
              >
                ENTER ↵
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Beat 2: Full Linear 2.5D Orchestration Topology Graph */}
      {graphOpacity > 0.005 ? (
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            opacity: graphOpacity,
          }}
        >
          {/* Architectural Header */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              marginBottom: 14,
              transform: `translate3d(0, ${interpolate(ignite, [0, 1], [14, 0]).toFixed(2)}px, 0)`,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: KITE_THEME.statusRunning,
                  boxShadow: '0 0 0 3px rgba(74, 222, 128, 0.18)',
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.15em',
                  color: KITE_THEME.champagneGold,
                }}
              >
                {kicker} · LA MANADA
              </span>
              <span style={{ color: 'rgba(255,255,255,0.18)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: KITE_THEME.statusRunning }}>
                4 ACTIVE WORKTREES · 0 CONFLICTS
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 36 : 46,
                fontWeight: 600,
                letterSpacing: '-0.036em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.06,
                textAlign: 'center',
              }}
            >
              One command. Four autonomous worktrees.
            </div>
          </div>

          {/* Topology Stage Surface (1480x500 landscape) */}
          <div style={{ position: 'relative', width: stageW, height: isPortrait ? 720 : 500 }}>
            {/* Animated SVG Routing Conduits + Traveling Light Packets */}
            {!isPortrait ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 1480 500"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
              >
                {conduits.map((c, idx) => {
                  const t = (packetT + c.offset) % 1;
                  const pt = quadPt(c.x0, c.y0, c.cx, c.cy, c.x1, c.y1, t);
                  const d = `M ${c.x0} ${c.y0} Q ${c.cx} ${c.cy} ${c.x1} ${c.y1}`;
                  return (
                    <g key={idx}>
                      <path
                        d={d}
                        fill="none"
                        stroke="rgba(255, 255, 255, 0.10)"
                        strokeWidth="1.5"
                      />
                      <path
                        d={d}
                        fill="none"
                        stroke={c.color}
                        strokeWidth="1.5"
                        strokeDasharray="6 10"
                        strokeDashoffset={-frame * 1.6}
                        opacity={0.55 * ignite}
                      />
                      {ignite > 0.45 ? (
                        <>
                          <circle cx={pt.x} cy={pt.y} r="6" fill={c.color} opacity={0.25} />
                          <circle cx={pt.x} cy={pt.y} r="3.2" fill={c.color} opacity={0.95} />
                        </>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            ) : null}

            {/* Central Alpha Orchestrator Hub */}
            <div
              style={{
                position: isPortrait ? 'relative' : 'absolute',
                left: isPortrait ? undefined : 624,
                top: isPortrait ? undefined : 186,
                width: isPortrait ? '100%' : 232,
                borderRadius: KITE_THEME.radiusDialog,
                padding: 1,
                background:
                  'linear-gradient(180deg, rgba(226, 192, 134, 0.58) 0%, rgba(92, 143, 255, 0.22) 60%, rgba(255, 255, 255, 0.08) 100%)',
                boxShadow: LINEAR_STAGE.shadowDeep,
                transform: `scale(${interpolate(ignite, [0, 1], [0.88, 1]).toFixed(4)})`,
                zIndex: 8,
                marginBottom: isPortrait ? 18 : 0,
              }}
            >
              <div
                style={{
                  position: 'relative',
                  borderRadius: innerRadius(KITE_THEME.radiusDialog),
                  background: 'linear-gradient(180deg, #161923 0%, #0a0c12 100%)',
                  padding: '16px 18px 18px',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 10,
                  overflow: 'hidden',
                }}
              >
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '14%',
                    right: '14%',
                    top: 0,
                    height: 1.5,
                    background: LINEAR_STAGE.goldRim,
                  }}
                />
                <Studio3DSprite
                  packId="studio3d"
                  archetype="coordinator"
                  emotion="working"
                  size={104}
                />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: 17,
                      fontWeight: 600,
                      letterSpacing: '-0.02em',
                      color: KITE_THEME.textPrimary,
                      lineHeight: 1.1,
                    }}
                  >
                    Alpha Hub
                  </span>
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 10.5,
                      fontWeight: 600,
                      letterSpacing: '0.1em',
                      color: KITE_THEME.champagneGold,
                      textTransform: 'uppercase',
                    }}
                  >
                    /kite-swarm · live
                  </span>
                </div>
              </div>
            </div>

            {/* 4 Mission-Titled Worker Cards (60fps Studio 3D CLOVER-POD Cast) */}
            {MISSION_WORKERS.map((worker, idx) => {
              const dealDelay = snapFrame + 4 + idx * 5;
              const reveal = isInstant
                ? 1
                : spring({
                    frame: Math.max(0, frame - dealDelay),
                    fps,
                    config: { stiffness: 195, damping: 24, mass: 0.95 },
                  });
              const r = Math.max(0, Math.min(1, reveal));

              const posLeft = worker.side === 'left' ? 56 : 1034;
              const posTop = worker.row === 'top' ? 68 : 318;
              const slideX = worker.side === 'left' ? interpolate(r, [0, 1], [64, 0]) : interpolate(r, [0, 1], [-64, 0]);

              return (
                <div
                  key={worker.mission}
                  style={{
                    position: isPortrait ? 'relative' : 'absolute',
                    left: isPortrait ? undefined : posLeft,
                    top: isPortrait ? undefined : posTop,
                    width: isPortrait ? '100%' : 390,
                    borderRadius: KITE_THEME.radiusCard,
                    padding: 1,
                    background: `linear-gradient(180deg, ${worker.accent}48 0%, rgba(255, 255, 255, 0.08) 48%, rgba(255, 255, 255, 0.04) 100%)`,
                    boxShadow: LINEAR_STAGE.shadowFloatingCard,
                    opacity: r,
                    transform: `translate3d(${isPortrait ? 0 : slideX.toFixed(2)}px, ${interpolate(r, [0, 1], [12, 0]).toFixed(2)}px, 0) scale(${interpolate(r, [0, 1], [0.95, 1]).toFixed(4)})`,
                    marginBottom: isPortrait ? 12 : 0,
                    zIndex: 6,
                  }}
                >
                  <div
                    style={{
                      position: 'relative',
                      borderRadius: innerRadius(KITE_THEME.radiusCard),
                      background: `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                      padding: '14px 18px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 14,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: '12%',
                        right: '12%',
                        top: 0,
                        height: 1,
                        background: `linear-gradient(90deg, transparent, ${worker.accent}70 50%, transparent)`,
                      }}
                    />

                    {/* Native 60fps Studio 3D Portrait Pod */}
                    <div
                      style={{
                        width: 76,
                        height: 76,
                        borderRadius: KITE_THEME.radiusControl,
                        background: 'radial-gradient(circle at 50% 42%, #181d2b 0%, #080a0f 85%)',
                        border: `1px solid ${worker.accent}34`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        overflow: 'hidden',
                      }}
                    >
                      <Studio3DSprite
                        packId={worker.packId}
                        archetype={worker.archetype}
                        emotion={worker.emotion}
                        size={74}
                        phaseOffsetFrames={worker.phaseOffsetFrames}
                      />
                    </div>

                    {/* Mission Info */}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 16.5,
                            fontWeight: 600,
                            letterSpacing: '-0.02em',
                            color: KITE_THEME.textPrimary,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {worker.mission}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: KITE_THEME.radiusXs,
                            backgroundColor: `${worker.accent}18`,
                            border: `1px solid ${worker.accent}3c`,
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: worker.accent,
                            lineHeight: 1.1,
                          }}
                        >
                          {worker.role}
                        </span>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 11,
                            color: LINEAR_STAGE.textInkMuted,
                          }}
                        >
                          {worker.branch}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: KITE_THEME.radiusPill,
                              backgroundColor: KITE_THEME.statusRunning,
                            }}
                          />
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontMono,
                              fontSize: 10.5,
                              color: KITE_THEME.textSecondary,
                            }}
                          >
                            Isolated · Running
                          </span>
                        </div>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: worker.delta.startsWith('+') ? KITE_THEME.statusRunning : worker.accent,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {worker.delta}
                        </span>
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
  );
};
