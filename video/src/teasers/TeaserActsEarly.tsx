import React from 'react';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import {
  HalftoneDisplayText,
  HalftoneField,
  LogoTile,
  PixelPackSprite,
  Studio3DSprite,
} from './HalftonePrimitives';
import {
  TEASER_AGENT_LOGOS,
  TEASER_CUTS,
  TEASER_PALETTE,
  TEASER_SPECIALIST_ROLES,
  TEASER_TOOL_LOGOS_LEFT,
  TEASER_TOOL_LOGOS_RIGHT,
} from './teaserConfig';

/**
 * Bar 1 (`0..120f`, 0.00–2.00s) — Readable Kinetic Opener
 *  - `0..15f`: Architectural Drafting Ignition (Kite mark centered)
 *  - `15..30f`: Opposing Horizontal Crossing Keycap Rows (Kite mark centered)
 *  - `30..45f`: Kite mark LAUNCHES up-right + `$ kite swarm --run` sweeps cleanly across
 *  - `45..60f`: 3D Perspective Sweeping 14-Logo Matrix
 *  - `60..90f`: Authentic 3D Diagonal Flying Kite Thread Card + opposing Worktree Pill crossover
 *  - `90..120f`: Crossing `Code` <-> `Thread` pills + Studio 3D Argos Prime & PixelFX Astro Bot
 */
export const TeaserActOne: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // 1. Drafting Blueprint Ignition (`0..15f`, Light)
  if (frame < TEASER_CUTS.keycapsStart) {
    const local = frame;
    const zoom = interpolate(local, [0, 15], [1.08, 1.0], {
      easing: Easing.out(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const bracketSpread = interpolate(local, [0, 12], [68, 0], {
      easing: Easing.out(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });

    return (
      <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
        <svg viewBox="0 0 1920 1080" style={{ width: '100%', height: '100%', transform: `scale(${zoom.toFixed(3)})` }}>
          {Array.from({ length: 12 }, (_, i) => (
            <line key={`h${i}`} x1="0" y1={i * 96} x2="1920" y2={i * 96} stroke="rgba(11,12,15,0.08)" strokeWidth="1.5" />
          ))}
          {Array.from({ length: 20 }, (_, i) => (
            <line key={`v${i}`} x1={i * 96} y1="0" x2={i * 96} y2="1080" stroke="rgba(11,12,15,0.08)" strokeWidth="1.5" />
          ))}
          <rect
            x={740 - bracketSpread}
            y={320 - bracketSpread}
            width={440 + bracketSpread * 2}
            height={440 + bracketSpread * 2}
            rx="28"
            fill="none"
            stroke="rgba(11,12,15,0.20)"
            strokeWidth="1.5"
          />
          <rect x={732 - bracketSpread} y={312 - bracketSpread} width="16" height="16" fill="#0b0c0f" />
          <rect x={1172 + bracketSpread} y={312 - bracketSpread} width="16" height="16" fill="#0b0c0f" />
          <rect x={732 - bracketSpread} y={752 + bracketSpread} width="16" height="16" fill="#0b0c0f" />
          <rect x={1172 + bracketSpread} y={752 + bracketSpread} width="16" height="16" fill="#0b0c0f" />
        </svg>
        <div style={{ position: 'absolute', top: 44, left: 56, fontFamily: KITE_THEME.fontMono, fontSize: 22, color: TEASER_PALETTE.inkDark, fontWeight: 600 }}>
          Kite Code
        </div>
        <div style={{ position: 'absolute', bottom: 44, right: 56, fontFamily: KITE_THEME.fontMono, fontSize: 22, color: TEASER_PALETTE.mutedOnLight }}>
          workspace / ready
        </div>
      </div>
    );
  }

  // 2. Opposing Horizontal Crossing Keycap Rows (`15..30f`, Light)
  if (frame < TEASER_CUTS.cliLaunchStart) {
    const local = frame - TEASER_CUTS.keycapsStart;
    const keys = [
      ['Tab', 'Q', 'W', 'E', 'R', 'T', 'Y'],
      ['Ctrl', 'A', 'S', '', 'F', 'K', 'Enter'],
      ['Alt', 'Z', 'X', 'C', 'V', 'N', '/'],
    ];
    const rowShift = interpolate(local, [0, 15], [-96, 96], {
      easing: Easing.bezier(0.22, 1, 0.36, 1),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });

    return (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: TEASER_PALETTE.paperSurface,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 32,
          overflow: 'hidden',
        }}
      >
        {keys.map((row, r) => {
          const dx = r === 1 ? 0 : r === 0 ? rowShift : -rowShift;
          return (
            <div key={r} style={{ display: 'flex', gap: 32, transform: `translate3d(${dx.toFixed(1)}px, 0, 0)` }}>
              {row.map((k, c) => (
                <div
                  key={`${r}-${c}`}
                  style={{
                    width: 230,
                    height: 230,
                    borderRadius: 28,
                    background: k ? '#fbfaf7' : 'transparent',
                    border: k ? '2px solid rgba(11,12,15,0.09)' : 'none',
                    boxShadow: k ? '0 10px 26px -14px rgba(0,0,0,0.2)' : 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 44,
                    fontWeight: 600,
                    color: TEASER_PALETTE.inkDark,
                  }}
                >
                  {k}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  // 3. Kite Launch + `$ kite swarm --run` Sweep (`30..45f`, Dark)
  if (frame < TEASER_CUTS.logoSweepStart) {
    const local = frame - TEASER_CUTS.cliLaunchStart;
    const sweepX = interpolate(local, [0, 12], [-260, 0], {
      easing: Easing.out(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const streakLen = interpolate(local, [0, 14], [120, 960]);

    return (
      <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        <HalftoneField polar="dark" dotSize={2.2} spacing={16} opacity={0.24} vignette="radial-edge" />
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: streakLen,
            height: 3,
            background: 'linear-gradient(90deg, transparent 0%, rgba(79,144,255,0.75) 55%, transparent 100%)',
            transform: 'translate(-15%, -50%) rotate(-28deg)',
            opacity: interpolate(local, [0, 14], [0.9, 0.1]),
          }}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            fontFamily: KITE_THEME.fontMono,
            fontSize: 94,
            fontWeight: 700,
            color: '#fafafa',
            letterSpacing: '-0.03em',
            transform: `translate3d(${sweepX.toFixed(1)}px, 0, 0)`,
          }}
        >
          <span style={{ color: TEASER_PALETTE.brandBright, marginRight: 28 }}>$</span>
          <span>kite swarm --run</span>
          <span style={{ width: 42, height: 88, background: '#fafafa', display: 'inline-block', marginLeft: 22 }} />
        </div>
      </div>
    );
  }

  // 4. 3D Perspective Sweeping 14-Logo Matrix (`45..60f`, Dark)
  if (frame < TEASER_CUTS.threadFlyStart) {
    const local = frame - TEASER_CUTS.logoSweepStart;
    const allLogos = [
      ...TEASER_AGENT_LOGOS.slice(0, 11),
      ...TEASER_TOOL_LOGOS_LEFT.slice(0, 2),
      ...TEASER_TOOL_LOGOS_RIGHT.slice(0, 2),
    ];
    const sweepX = interpolate(local, [0, 15], [160, -160]);
    const sweepY = interpolate(local, [0, 15], [70, -70]);

    return (
      <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.obsidian, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        <HalftoneField polar="dark" dotSize={2.2} spacing={18} opacity={0.18} vignette="radial-edge" />
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, 224px)',
            gap: 34,
            transform: `perspective(1350px) rotateX(22deg) rotateY(-14deg) rotateZ(-8deg) translate3d(${sweepX.toFixed(1)}px, ${sweepY.toFixed(1)}px, 0) scale(1.12)`,
          }}
        >
          {allLogos.map((item, idx) => (
            <LogoTile key={`${item.name}-${idx}`} src={item.src} polar="dark" size={224} iconScale={0.46} radius={32} />
          ))}
        </div>
      </div>
    );
  }

  // 5. Authentic Kite Desktop Thread Window + Opposing Worktree Pill (`60..90f`, Light — 0.50s)
  if (frame < TEASER_CUTS.modeCrossStart) {
    const local = frame - TEASER_CUTS.threadFlyStart;
    const cardX = interpolate(local, [0, 30], [-190, 140], {
      easing: Easing.bezier(0.22, 1, 0.36, 1),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const cardY = interpolate(local, [0, 30], [96, -54]);
    const pillX = interpolate(local, [0, 30], [400, -250]);
    const pillY = interpolate(local, [0, 30], [-70, 48]);
    const stepsVisible = Math.min(3, Math.floor(local / 6.5) + 1);

    const traceSteps = [
      { verb: 'Created', target: 'worktree · feat/oauth-sync', meta: 'isolated', color: TEASER_PALETTE.brandBright },
      { verb: 'Edited', target: 'src/oauth.ts · src/mobileRelay.ts', meta: '+42 −11', color: '#4ade80' },
      { verb: 'Synced', target: 'RightDock preview + Kite Mobile (38ms)', meta: 'live', color: '#93c5fd' },
    ];

    return (
      <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
        <HalftoneField polar="light" dotSize={2.2} spacing={18} opacity={0.14} vignette="radial-edge" />

        {/* Real Kite Warm-Obsidian Thread Window */}
        <div
          style={{
            position: 'absolute',
            left: 340,
            top: 192,
            width: 1180,
            borderRadius: 18,
            background: 'linear-gradient(180deg, #13161f 0%, #0b0d12 100%)',
            border: '1px solid rgba(255,255,255,0.13)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14), 0 46px 104px -26px rgba(11,12,15,0.34)',
            overflow: 'hidden',
            transform: `perspective(1450px) translate3d(${cardX.toFixed(1)}px, ${cardY.toFixed(1)}px, 0) rotateX(14deg) rotateY(-12deg) rotateZ(-5.5deg)`,
          }}
        >
          {/* Authentic SingleThreadHeader Chrome */}
          <div
            style={{
              height: 58,
              padding: '0 28px',
              background: 'rgba(255,255,255,0.03)',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: TEASER_PALETTE.emerald }} />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 21, fontWeight: 600, color: '#f4f4f5', letterSpacing: '-0.015em' }}>
                OAuth Session Relay
              </span>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.09)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 15,
                  color: '#94a3b8',
                }}
              >
                kite-core
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  padding: '4px 11px',
                  borderRadius: 8,
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.09)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 15,
                  color: '#cbd5e1',
                }}
              >
                feat/oauth-sync
              </span>
              <span
                style={{
                  padding: '4px 12px',
                  borderRadius: 999,
                  background: 'rgba(79,144,255,0.16)',
                  border: '1px solid rgba(79,144,255,0.34)',
                  color: '#93c5fd',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                Streaming
              </span>
            </div>
          </div>

          <div style={{ padding: '28px 34px 32px', display: 'flex', flexDirection: 'column', gap: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <div
                style={{
                  padding: '14px 22px',
                  borderRadius: 14,
                  background: 'rgba(255,255,255,0.07)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  color: '#fafafa',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 25,
                  fontWeight: 500,
                  letterSpacing: '-0.015em',
                }}
              >
                Build realtime sync &amp; wire mobile approvals
              </div>
            </div>

            <div
              style={{
                borderLeft: '2px solid rgba(255,255,255,0.14)',
                marginLeft: 8,
                paddingLeft: 22,
                display: 'flex',
                flexDirection: 'column',
                gap: 15,
              }}
            >
              {traceSteps.slice(0, stepsVisible).map((step) => (
                <div key={step.verb} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 18 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: step.color, flexShrink: 0 }} />
                    <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 23, fontWeight: 600, color: '#94a3b8' }}>
                      {step.verb}
                    </span>
                    <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 22, fontWeight: 500, color: '#f1f5f9' }}>
                      {step.target}
                    </span>
                  </div>
                  <span
                    style={{
                      padding: '4px 11px',
                      borderRadius: 8,
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid rgba(255,255,255,0.09)',
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 17,
                      fontWeight: 600,
                      color: step.verb === 'Edited' ? '#4ade80' : '#94a3b8',
                    }}
                  >
                    {step.meta}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Opposing Foreground Worktree Pill Crossing in Counter-Vector Parallax */}
        <div
          style={{
            position: 'absolute',
            left: 600,
            top: 726,
            padding: '16px 28px',
            borderRadius: 14,
            background: '#ffffff',
            border: '1.5px solid rgba(11,12,15,0.14)',
            boxShadow: '0 28px 64px -16px rgba(11,12,15,0.22)',
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            transform: `perspective(1450px) translate3d(${pillX.toFixed(1)}px, ${pillY.toFixed(1)}px, 0) rotateZ(-2.5deg)`,
          }}
        >
          <div style={{ width: 10, height: 10, borderRadius: '50%', background: TEASER_PALETTE.emerald }} />
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 23, fontWeight: 600, color: TEASER_PALETTE.inkDark }}>
            feat/oauth-sync
          </span>
          <span style={{ width: 1, height: 22, background: 'rgba(11,12,15,0.14)' }} />
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 21, fontWeight: 600, color: '#16a34a' }}>+42</span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 21, fontWeight: 600, color: '#dc2626' }}>−11</span>
        </div>
      </div>
    );
  }

  // 6. Crossing `Code` <-> `Thread` Pills + Hybrid Studio 3D Argos Prime & PixelFX Astro Bot (`90..120f`, Dark)
  const local = frame - TEASER_CUTS.modeCrossStart;
  const cross = spring({
    frame: local,
    fps,
    config: { stiffness: 250, damping: 21, mass: 0.85 },
  });
  const threadActive = local >= 15;
  const leftPillX = interpolate(cross, [0, 1], [-460, 0]);
  const rightPillX = interpolate(cross, [0, 1], [460, 0]);
  const heroDrift = interpolate(local, [0, 30], [46, -46]);

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <HalftoneField polar="dark" dotSize={2.8} spacing={16} opacity={0.22} vignette="radial-edge" />

      {/* Left: Flagship Studio 3D CLOVER-POD Argos Prime (native 60fps) */}
      <div style={{ position: 'absolute', left: 96, top: '50%', transform: `translate3d(${heroDrift.toFixed(1)}px, -50%, 0)` }}>
        <Studio3DSprite packId="studio3d" archetype="coordinator" emotion="happy" size={400} fps={60} />
      </div>

      {/* Right: Anime Legends Kamehameha Hero with surge aura (zero-judder 15fps + 60fps float) */}
      <div style={{ position: 'absolute', right: 108, top: '50%', transform: `translate3d(${(-heroDrift).toFixed(1)}px, -50%, 0)` }}>
        <PixelPackSprite packId="anime" archetype="coordinator" state="special" size={370} fps={15} aura="surge" auraOpacity={0.95} />
      </div>

      {/* Opposing Crossing `Code` / `Thread` Mode Pills */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 36, zIndex: 20 }}>
        <div
          style={{
            padding: '32px 74px',
            borderRadius: 999,
            background: threadActive ? '#151821' : '#fafafa',
            border: '2px solid rgba(255,255,255,0.18)',
            color: threadActive ? '#9aa0aa' : '#0b0c0f',
            fontFamily: KITE_THEME.fontSans,
            fontSize: 82,
            fontWeight: 800,
            letterSpacing: '-0.03em',
            transform: `translate3d(${leftPillX.toFixed(1)}px, 0, 0) scale(${threadActive ? 0.94 : 1.04})`,
          }}
        >
          Code
        </div>
        <div
          style={{
            padding: '32px 74px',
            borderRadius: 999,
            background: threadActive ? TEASER_PALETTE.brandBlue : '#151821',
            border: '2px solid rgba(255,255,255,0.18)',
            color: threadActive ? '#fafafa' : '#9aa0aa',
            fontFamily: KITE_THEME.fontSans,
            fontSize: 82,
            fontWeight: 800,
            letterSpacing: '-0.03em',
            boxShadow: threadActive ? '0 24px 64px -16px rgba(37,99,235,0.65)' : 'none',
            transform: `translate3d(${rightPillX.toFixed(1)}px, 0, 0) scale(${threadActive ? 1.04 : 0.94})`,
          }}
        >
          Thread
        </div>
      </div>
    </div>
  );
};

/**
 * Bar 2 (`120..240f`, 2.00–4.00s) — 3 Readable `30f` (0.50s) Studio 3D Flagship Material Reveals
 * (Plush Fleece · Brushed Chrome · Translucent Bubbly Jelly) + `Any model.` dual high-speed rails.
 */
export const TeaserActTwo: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // 3 Specialist Studio 3D Hero Close-ups (`120..210f`, 30f = 0.50s each)
  if (frame < TEASER_CUTS.anyModelStart) {
    const idx = Math.min(2, Math.floor((frame - TEASER_CUTS.heroArchitectStart) / 30));
    const local = (frame - TEASER_CUTS.heroArchitectStart) % 30;
    const role = TEASER_SPECIALIST_ROLES[idx];
    const isDark = role.polar === 'dark';

    const heroSpring = spring({
      frame: local,
      fps,
      config: { stiffness: 250, damping: 22, mass: 0.85 },
    });
    const heroX =
      interpolate(heroSpring, [0, 1], [-220 * role.direction, 0]) +
      interpolate(local, [0, 30], [-28 * role.direction, 44 * role.direction]);
    const textX = interpolate(local, [0, 30], [120 * role.direction, -90 * role.direction]);

    return (
      <div style={{ position: 'absolute', inset: 0, background: isDark ? TEASER_PALETTE.pitch : TEASER_PALETTE.paper, overflow: 'hidden' }}>
        <HalftoneField polar={role.polar} dotSize={2.8} spacing={18} opacity={isDark ? 0.2 : 0.14} vignette="radial-edge" />

        {/* Unobstructed Native-60fps Studio 3D CLOVER-POD Hero showcasing tactile material shader */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: 72,
            transform: `translate3d(calc(-50% + ${heroX.toFixed(1)}px), 0, 0) scale(${interpolate(heroSpring, [0, 1], [0.88, 1.0]).toFixed(3)})`,
          }}
        >
          <Studio3DSprite
            packId={role.packId}
            archetype={role.archetype}
            emotion={role.emotion}
            tier="hero"
            size={490}
            fps={60}
            startFrame={TEASER_CUTS.heroArchitectStart + idx * 30}
          />
        </div>

        <div
          style={{
            position: 'absolute',
            top: 56,
            right: 68,
            fontFamily: KITE_THEME.fontMono,
            fontSize: 22,
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
            color: isDark ? '#9aa0aa' : '#5a5d64',
          }}
        >
          0{idx + 1} · {role.subtitle}
        </div>

        {/* Opposing Parallax Halftone Headline */}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 66,
            textAlign: 'center',
            transform: `translate3d(${textX.toFixed(1)}px, 0, 0)`,
          }}
        >
          <HalftoneDisplayText text={role.label} polar={role.polar} fontSize={236} />
        </div>
      </div>
    );
  }

  // `Any model.` (`210..240f`, 30f = 0.50s) — Dual opposing high-speed 3D rails
  const local = frame - TEASER_CUTS.anyModelStart;
  const shift = local * 20;
  const row = [...TEASER_AGENT_LOGOS, ...TEASER_AGENT_LOGOS];
  const headlineScale = interpolate(local, [0, 30], [0.92, 1.04]);

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: TEASER_PALETTE.pitch,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '84px 0',
      }}
    >
      <div style={{ display: 'flex', gap: 38, transform: `perspective(1200px) rotateX(10deg) translate3d(${(-shift).toFixed(1)}px, 0, 0)` }}>
        {row.map((l, i) => (
          <LogoTile key={`t${i}`} src={l.src} polar="dark" size={146} iconScale={0.52} radius={26} />
        ))}
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 18,
          transform: `scale(${headlineScale.toFixed(3)})`,
        }}
      >
        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: 164,
            fontWeight: 800,
            letterSpacing: '-0.05em',
            color: '#fafafa',
            lineHeight: 0.96,
          }}
        >
          Any model.
        </div>
        <div
          style={{
            width: interpolate(local, [0, 20], [80, 420], { extrapolateRight: 'clamp' }),
            height: 5,
            borderRadius: 999,
            background: TEASER_PALETTE.brandBright,
          }}
        />
      </div>

      <div style={{ display: 'flex', gap: 38, transform: `perspective(1200px) rotateX(-10deg) translate3d(${(-520 + shift).toFixed(1)}px, 0, 0)` }}>
        {row.map((l, i) => (
          <LogoTile key={`b${i}`} src={l.src} polar="dark" size={146} iconScale={0.52} radius={26} />
        ))}
      </div>
    </div>
  );
};
