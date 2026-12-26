import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface SwarmBridgeHeroProps {
  /** Local frame when `/kite-swarm` ignites into the borderless orbital constellation (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"02 · KITESWARM"`). */
  kicker?: string;
}

interface MissionOrbitNode {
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

const MISSION_ORBIT_NODES: readonly MissionOrbitNode[] = [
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
 * Borderless Linear Orbital Constellation Stage for KiteSwarm (`/kite-swarm · La Manada`).
 *
 * Zero card walls, zero square avatar cages: free-standing native 60fps Studio 3D bots
 * float over sculpted ambient light pools connected to the central Alpha orbital ring by
 * luminous bezier filaments and traveling light packets.
 */
export const SwarmBridgeHero: React.FC<SwarmBridgeHeroProps> = ({
  snapFrame = 54,
  sceneFrames = 150,
  kicker = '02 · KITESWARM',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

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

  const enterPress = isInstant
    ? 1
    : interpolate(frame, [snapFrame - 6, snapFrame - 1, snapFrame + 5], [1, 0.97, 1], {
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

  const cmdText = '/kite-swarm';
  const typedCount = isInstant
    ? cmdText.length
    : Math.min(cmdText.length, Math.max(1, Math.floor(interpolate(frame, [4, 34], [1, cmdText.length + 0.9]))));
  const visibleCmd = cmdText.slice(0, typedCount);

  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.992, 1.014], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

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

  // Smooth curved filaments radiating from center circular aperture (740, 250) to free-standing bot stations
  const conduits = [
    { x0: 636, y0: 218, cx: 540, cy: 158, x1: 454, y1: 122, color: KITE_THEME.champagneGold, offset: 0 },
    { x0: 844, y0: 218, cx: 940, cy: 158, x1: 1026, y1: 122, color: KITE_THEME.accent, offset: 0.25 },
    { x0: 636, y0: 292, cx: 540, cy: 342, x1: 454, y1: 382, color: KITE_THEME.statusRunning, offset: 0.5 },
    { x0: 844, y0: 292, cx: 940, cy: 342, x1: 1026, y1: 382, color: KITE_THEME.opticalCyan, offset: 0.75 },
  ] as const;

  const stageW = isPortrait ? 920 : 1480;
  const stageH = isPortrait ? 920 : 640;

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
        transform: `scale(${(driftScale * enterPress).toFixed(4)})`,
        willChange: 'transform',
      }}
    >
      {/* Beat 1: Pure Typographic Command Invocation (zero heavy box walls) */}
      {standbyOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 20,
            opacity: standbyOpacity,
            transform: `scale(${interpolate(standbyOpacity, [0, 1], [0.94, 1]).toFixed(4)})`,
            pointerEvents: 'none',
            zIndex: 20,
          }}
        >
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.18em',
              color: KITE_THEME.champagneGold,
            }}
          >
            {kicker} · LA MANADA
          </span>

          <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: isPortrait ? 44 : 56,
                fontWeight: 600,
                letterSpacing: '-0.03em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1,
              }}
            >
              <span style={{ color: KITE_THEME.champagneGold }}>{visibleCmd.slice(0, 1)}</span>
              <span>{visibleCmd.slice(1)}</span>
            </span>
            <span
              style={{
                width: 3,
                height: isPortrait ? 40 : 48,
                backgroundColor: KITE_THEME.champagneGold,
                opacity: caretOpacity,
              }}
            />
          </div>

          <div
            style={{
              width: 380,
              height: 1,
              background:
                'linear-gradient(90deg, transparent 0%, rgba(226, 192, 134, 0.55) 50%, transparent 100%)',
            }}
          />

          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              letterSpacing: '0.14em',
              color: frame >= snapFrame - 5 ? KITE_THEME.champagneGold : LINEAR_STAGE.textInkMuted,
            }}
          >
            PRESS ENTER ↵ TO SPAWN PACK
          </span>
        </div>
      ) : null}

      {/* Beat 2: Open Borderless Orbital Constellation */}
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
          {/* Editorial Header */}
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
              <span style={{ color: 'rgba(255,255,255,0.20)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: KITE_THEME.statusRunning }}>
                4 ACTIVE WORKTREES · 0 CONFLICTS
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 38 : 48,
                fontWeight: 600,
                letterSpacing: '-0.038em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.06,
                textAlign: 'center',
              }}
            >
              One command. Four autonomous worktrees.
            </div>
          </div>

          {/* Open Orbital Stage (zero rectangular boxes anywhere!) */}
          <div style={{ position: 'relative', width: stageW, height: isPortrait ? 720 : 510 }}>
            {!isPortrait ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 1480 510"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
              >
                <defs>
                  <radialGradient id="swarm-hub-glow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#E2C086" stopOpacity="0.16" />
                    <stop offset="48%" stopColor="#5c8fff" stopOpacity="0.06" />
                    <stop offset="100%" stopColor="#090a0c" stopOpacity="0" />
                  </radialGradient>
                </defs>

                {/* Soft concentric circular orbital hairlines around Alpha Hub */}
                <circle cx="740" cy="254" r="196" fill="url(#swarm-hub-glow)" opacity={ignite} />
                <circle
                  cx="740"
                  cy="254"
                  r="116"
                  fill="none"
                  stroke="rgba(226, 192, 134, 0.24)"
                  strokeWidth="1"
                  strokeDasharray="3 7"
                  opacity={ignite}
                />
                <circle
                  cx="740"
                  cy="254"
                  r="208"
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.055)"
                  strokeWidth="1"
                  opacity={ignite}
                />

                {/* Luminous tapered filaments + traveling packets */}
                {conduits.map((c, idx) => {
                  const t = (packetT + c.offset) % 1;
                  const pt = quadPt(c.x0, c.y0, c.cx, c.cy, c.x1, c.y1, t);
                  const d = `M ${c.x0} ${c.y0} Q ${c.cx} ${c.cy} ${c.x1} ${c.y1}`;
                  return (
                    <g key={idx}>
                      <path d={d} fill="none" stroke="rgba(255, 255, 255, 0.08)" strokeWidth="1.2" />
                      <path
                        d={d}
                        fill="none"
                        stroke={c.color}
                        strokeWidth="1.5"
                        strokeDasharray="4 11"
                        strokeDashoffset={-frame * 1.6}
                        opacity={0.62 * ignite}
                      />
                      {ignite > 0.4 ? (
                        <>
                          <circle cx={pt.x} cy={pt.y} r="7" fill={c.color} opacity={0.24} />
                          <circle cx={pt.x} cy={pt.y} r="3.4" fill={c.color} opacity={0.96} />
                        </>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            ) : null}

            {/* Free-Standing Central Alpha Orchestrator (zero bounding box) */}
            <div
              style={{
                position: isPortrait ? 'relative' : 'absolute',
                left: isPortrait ? undefined : 636,
                top: isPortrait ? undefined : 158,
                width: isPortrait ? '100%' : 208,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
                transform: `scale(${interpolate(ignite, [0, 1], [0.88, 1]).toFixed(4)})`,
                zIndex: 8,
                marginBottom: isPortrait ? 18 : 0,
              }}
            >
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {/* Elliptical studio floor contact shadow */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    bottom: 4,
                    width: 112,
                    height: 22,
                    borderRadius: 999,
                    background:
                      'radial-gradient(ellipse at 50% 50%, rgba(226, 192, 134, 0.30) 0%, rgba(226, 192, 134, 0.06) 58%, transparent 78%)',
                  }}
                />
                <Studio3DSprite
                  packId="studio3d"
                  archetype="coordinator"
                  emotion="working"
                  size={132}
                />
              </div>

              <span
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 18,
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
                  letterSpacing: '0.12em',
                  color: KITE_THEME.champagneGold,
                  textTransform: 'uppercase',
                }}
              >
                /kite-swarm · live
              </span>
            </div>

            {/* 4 Free-Standing Mission Stations (zero dark card boxes, zero square bot cages!) */}
            {MISSION_ORBIT_NODES.map((worker, idx) => {
              const dealDelay = snapFrame + 4 + idx * 5;
              const reveal = isInstant
                ? 1
                : spring({
                    frame: Math.max(0, frame - dealDelay),
                    fps,
                    config: { stiffness: 195, damping: 24, mass: 0.95 },
                  });
              const r = Math.max(0, Math.min(1, reveal));

              const isLeft = worker.side === 'left';
              const posLeft = isLeft ? 48 : 1030;
              const posTop = worker.row === 'top' ? 66 : 326;
              const slideX = isLeft ? interpolate(r, [0, 1], [54, 0]) : interpolate(r, [0, 1], [-54, 0]);

              return (
                <div
                  key={worker.mission}
                  style={{
                    position: isPortrait ? 'relative' : 'absolute',
                    left: isPortrait ? undefined : posLeft,
                    top: isPortrait ? undefined : posTop,
                    width: isPortrait ? '100%' : 400,
                    display: 'flex',
                    flexDirection: isLeft && !isPortrait ? 'row-reverse' : 'row',
                    alignItems: 'center',
                    gap: 18,
                    opacity: r,
                    transform: `translate3d(${isPortrait ? 0 : slideX.toFixed(2)}px, ${interpolate(r, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
                    marginBottom: isPortrait ? 14 : 0,
                    zIndex: 6,
                  }}
                >
                  {/* Free-Standing 60fps Studio 3D Bot on Ambient Radial Pool */}
                  <div
                    style={{
                      position: 'relative',
                      width: 106,
                      height: 106,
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
                        inset: -12,
                        borderRadius: 999,
                        background: `radial-gradient(circle at 50% 56%, ${worker.accent}24 0%, transparent 66%)`,
                      }}
                    />
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        bottom: 4,
                        width: 78,
                        height: 16,
                        borderRadius: 999,
                        background: `radial-gradient(ellipse at 50% 50%, ${worker.accent}30 0%, transparent 75%)`,
                      }}
                    />
                    <Studio3DSprite
                      packId={worker.packId}
                      archetype={worker.archetype}
                      emotion={worker.emotion}
                      size={104}
                      phaseOffsetFrames={worker.phaseOffsetFrames}
                    />
                  </div>

                  {/* Delicate 2px vertical accent hair-tick (replaces clunky card borders) */}
                  <div
                    style={{
                      width: 2,
                      height: 54,
                      borderRadius: 999,
                      background: `linear-gradient(180deg, transparent 0%, ${worker.accent} 50%, transparent 100%)`,
                      flexShrink: 0,
                    }}
                  />

                  {/* Crisp Borderless Editorial Telemetry */}
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: isLeft && !isPortrait ? 'flex-end' : 'flex-start',
                      textAlign: isLeft && !isPortrait ? 'right' : 'left',
                      gap: 5,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontSans,
                        fontSize: 19,
                        fontWeight: 600,
                        letterSpacing: '-0.024em',
                        color: KITE_THEME.textPrimary,
                        lineHeight: 1.15,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {worker.mission}
                    </span>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: worker.accent,
                        }}
                      >
                        {worker.role}
                      </span>
                      <span style={{ color: 'rgba(255,255,255,0.22)', fontFamily: KITE_THEME.fontMono, fontSize: 11 }}>
                        ·
                      </span>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 11.5,
                          color: LINEAR_STAGE.textInkMuted,
                        }}
                      >
                        {worker.branch}
                      </span>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 11,
                          color: KITE_THEME.textSecondary,
                        }}
                      >
                        ● Isolated
                      </span>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 12,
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
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};
