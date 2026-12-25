import React from 'react';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import {
  HalftoneField,
  LogoTile,
  OsGlyphs,
  TeaserActor,
} from './HalftonePrimitives';
import {
  ArgosVoiceFlyBeat,
  SpotAndShipBeat,
} from './IsolatedUiComponents';
import { SwarmParallaxLanesBeat } from './SwarmLanesBeat';
import {
  BrowserLiveDragBeat,
  ExplodedBentoBeat,
} from './MobileAndBentoBeats';
import { KiteMobileHeroBeat } from './KiteMobileHeroBeat';
import {
  TEASER_AGENT_LOGOS,
  TEASER_BRAND_TEXT,
  TEASER_CUTS,
  TEASER_HYBRID_WAVE_ROWS,
  TEASER_PALETTE,
  TEASER_ROUTE_OUTPUTS,
  TeaserActorSpec,
} from './teaserConfig';

/**
 * Bars 3–8 (`240..945f`, 4.00–15.75s):
 *  - Dynamic Routing Hub (`240..300f`, 1.00s)
 *  - 4 Flagship Desktop UI Beats (`300..660f`, 1.50s each)
 *  - Dedicated Hero Kite Mobile V2-A Liquid Glass Spotlight (`660..810f`, 2.50s)
 *  - Real-Product 4-Corner Flying Exploded Bento (`810..900f`, 1.50s)
 *  - 35-Figure Living Hybrid Wave (`900..945f`, 0.75s — alternating Studio 3D & Original PixelFX packs)
 */
export const TeaserActThree: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // 1. Dynamic Kite Routing Hub (`240..300f`, 60f = 1.00s)
  if (frame < TEASER_CUTS.spotAndShipStart) {
    const local = frame - TEASER_CUTS.routingHubStart;
    const dashOffset = -local * 13;
    const agents = TEASER_AGENT_LOGOS.slice(0, 7);
    const activeOutput = Math.floor(interpolate(local, [12, 54], [0, 7], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }));
    const exitSweep = interpolate(local, [50, 60], [0, 1], {
      easing: Easing.in(Easing.cubic),
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });

    return (
      <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, overflow: 'hidden' }}>
        <HalftoneField polar="dark" dotSize={2.2} spacing={20} opacity={0.14} vignette="radial-edge" />

        <svg
          viewBox="0 0 1920 1080"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 1 - exitSweep * 0.7,
          }}
        >
          {agents.map((_, i) => {
            const y = 135 + i * 135;
            const highlighted = i === activeOutput;
            return (
              <g key={i}>
                <path
                  d={`M 300 ${y} C 640 ${y}, 680 540, 865 540`}
                  fill="none"
                  stroke={highlighted ? TEASER_PALETTE.brandBright : '#fafafa'}
                  strokeWidth={highlighted ? 8 : 6}
                  strokeLinecap="round"
                  strokeDasharray="2 22"
                  strokeDashoffset={dashOffset}
                  opacity={highlighted ? 1 : 0.72}
                />
                <path
                  d={`M 1055 540 C 1240 540, 1280 ${y}, 1560 ${y}`}
                  fill="none"
                  stroke={highlighted ? TEASER_PALETTE.brandBright : '#fafafa'}
                  strokeWidth={highlighted ? 8 : 6}
                  strokeLinecap="round"
                  strokeDasharray="2 22"
                  strokeDashoffset={dashOffset}
                  opacity={highlighted ? 1 : 0.72}
                />
              </g>
            );
          })}
        </svg>

        {agents.map((a, i) => {
          const p = spring({
            frame: Math.max(0, local - i * 2),
            fps,
            config: { stiffness: 260, damping: 22 },
          });
          const tx = interpolate(p, [0, 1], [-180, 0]) - exitSweep * 240;
          return (
            <div
              key={a.name}
              style={{
                position: 'absolute',
                left: 170,
                top: 135 + i * 135 - 48,
                transform: `translate3d(${tx.toFixed(1)}px, 0, 0)`,
              }}
            >
              <LogoTile src={a.src} polar="dark" size={96} iconScale={0.54} radius={22} />
            </div>
          );
        })}

        {TEASER_ROUTE_OUTPUTS.map((label, i) => {
          const p = spring({
            frame: Math.max(0, local - (6 + i * 2)),
            fps,
            config: { stiffness: 260, damping: 22 },
          });
          const tx = interpolate(p, [0, 1], [180, 0]) + exitSweep * 240;
          const highlighted = i === activeOutput;
          return (
            <div
              key={label}
              style={{
                position: 'absolute',
                left: 1595,
                top: 135 + i * 135 - 28,
                fontFamily: KITE_THEME.fontMono,
                fontSize: 44,
                fontWeight: highlighted ? 800 : 600,
                color: highlighted ? TEASER_PALETTE.brandBright : '#fafafa',
                letterSpacing: '-0.02em',
                transform: `translate3d(${tx.toFixed(1)}px, 0, 0)`,
              }}
            >
              {label}
            </div>
          );
        })}
      </div>
    );
  }

  if (frame < TEASER_CUTS.voiceFlyStart) {
    return <SpotAndShipBeat localFrame={frame - TEASER_CUTS.spotAndShipStart} />;
  }
  if (frame < TEASER_CUTS.swarmLanesStart) {
    return <ArgosVoiceFlyBeat localFrame={frame - TEASER_CUTS.voiceFlyStart} />;
  }
  if (frame < TEASER_CUTS.browserDragStart) {
    return <SwarmParallaxLanesBeat localFrame={frame - TEASER_CUTS.swarmLanesStart} />;
  }
  if (frame < TEASER_CUTS.mobileSyncStart) {
    return <BrowserLiveDragBeat localFrame={frame - TEASER_CUTS.browserDragStart} />;
  }
  if (frame < TEASER_CUTS.bentoStart) {
    return <KiteMobileHeroBeat localFrame={frame - TEASER_CUTS.mobileSyncStart} />;
  }
  if (frame < TEASER_CUTS.hybridWaveStart) {
    return <ExplodedBentoBeat localFrame={frame - TEASER_CUTS.bentoStart} />;
  }

  // 35-Figure Living Mixed Ecosystem Wave (`900..945f`, 45f = 0.75s)
  // Organically mixes native-60fps Studio 3D bots, Anime Legends, Astro Bots & Cozy Spirits INSIDE every row
  // over deep obsidian so translucent jelly/crystal shaders & PixelFX/Anime energy auras pop vividly.
  const local = frame - TEASER_CUTS.hybridWaveStart;
  const waveT = interpolate(local, [0, 45], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const wallScale = interpolate(local, [0, 45], [1.16, 0.99], {
    easing: Easing.out(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rowDrifts = [96, -118, 132, -114, 92];

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.obsidian, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, overflow: 'hidden' }}>
      <HalftoneField polar="dark" dotSize={2.4} spacing={20} opacity={0.18} vignette="radial-edge" />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: 'radial-gradient(ellipse 72% 58% at 50% 50%, rgba(37, 99, 235, 0.14) 0%, rgba(9, 10, 12, 0) 74%)',
          pointerEvents: 'none',
        }}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, transform: `scale(${wallScale.toFixed(3)})` }}>
        {TEASER_HYBRID_WAVE_ROWS.map((rowActors, r) => {
          const drift = rowDrifts[r] ?? 100;
          const rowX = interpolate(waveT, [0, 1], [-drift, drift]);
          const rowLeanDeg = drift > 0 ? 2.4 : -2.4;
          return (
            <div
              key={r}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 50,
                transform: `translate3d(${rowX.toFixed(1)}px, 0, 0)`,
              }}
            >
              {rowActors.map((actor, c) => {
                const phase = (r * 13 + c * 9) % 60;
                const itemSize = actor.kind === 'studio3d' ? 170 : 154;
                // Smooth 60fps traveling diagonal wave ripple across the mixed cast
                const waveAngle = local * 0.22 - c * 0.62 - r * 0.56;
                const waveY = Math.sin(waveAngle) * 12.5;
                const tiltDeg = rowLeanDeg * (1 - waveT * 0.45) + Math.cos(waveAngle) * 2.2;
                const depthScale = 0.96 + (Math.sin(waveAngle + 0.6) * 0.5 + 0.5) * 0.08;
                return (
                  <div
                    key={`${r}-${c}`}
                    style={{
                      transform: `translate3d(0, ${waveY.toFixed(2)}px, 0) rotate(${tiltDeg.toFixed(2)}deg) scale(${depthScale.toFixed(3)})`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <TeaserActor
                      actor={actor}
                      size={itemSize}
                      fps={actor.kind === 'studio3d' ? 60 : 15}
                      auraOpacity={0.86}
                      phaseOffsetFrames={phase}
                      liveMotion={false}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * Breath (`945..960f`) + Bar 9 (`960..1080f`, `16.00..18.00s` — Tight `2.00s` Kite Flight Finale)
 * Bare Kite mark swoops cleanly in beside `Kite Code|` rapid typewriter -> `Desktop & Mobile` +
 * platform glyphs + staggered 7-Hero Hybrid Curtain Call (5 Studio 3D flagship finishes crowning
 * center, framed symmetrically on outer edges by 2 glowing Original PixelFX `special`-aura heroes).
 */
export const TeaserActFour: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const charsTyped =
    frame < TEASER_CUTS.typeStart
      ? 0
      : Math.min(
          TEASER_BRAND_TEXT.length,
          Math.floor((frame - TEASER_CUTS.typeStart) / TEASER_CUTS.typeCharStep) + 1,
        );
  const shownText = TEASER_BRAND_TEXT.slice(0, charsTyped);
  const caretOn =
    frame >= TEASER_CUTS.typeStart &&
    (frame < TEASER_CUTS.curtainStart || Math.floor((frame - TEASER_CUTS.curtainStart) / 14) % 2 === 0);

  const sublineOpacity = interpolate(frame, [TEASER_CUTS.curtainStart, TEASER_CUTS.curtainStart + 12], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sublineY = interpolate(frame, [TEASER_CUTS.curtainStart, TEASER_CUTS.curtainStart + 12], [16, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const sweepProgress = interpolate(frame, [TEASER_CUTS.boomStart, TEASER_CUTS.boomStart + 20], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const curtainCast: Array<{
    key: string;
    actor: TeaserActorSpec;
    left: number;
    size: number;
    delay: number;
    yRest: number;
  }> = [
    {
      key: 'anime-arctic-left',
      actor: { kind: 'pixel', packId: 'anime', archetype: 'arctic', state: 'special', aura: 'surge' },
      left: 96,
      size: 222,
      delay: 9,
      yRest: 14,
    },
    {
      key: '3d-chrome-silver-left',
      actor: { kind: 'studio3d', packId: 'studio3d-chrome', archetype: 'arctic', emotion: 'working', tier: 'hero' },
      left: 342,
      size: 246,
      delay: 6,
      yRest: 16,
    },
    {
      key: '3d-plush-honey-left',
      actor: { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'alpha', emotion: 'happy', tier: 'hero' },
      left: 590,
      size: 256,
      delay: 3,
      yRest: 10,
    },
    {
      key: '3d-clover-center',
      actor: { kind: 'studio3d', packId: 'studio3d', archetype: 'coordinator', emotion: 'happy', tier: 'hero' },
      left: 816,
      size: 288,
      delay: 0,
      yRest: 0,
    },
    {
      key: '3d-crystal-frost-right',
      actor: { kind: 'studio3d', packId: 'studio3d-crystal', archetype: 'arctic', emotion: 'happy', tier: 'hero' },
      left: 1072,
      size: 274,
      delay: 3,
      yRest: 4,
    },
    {
      key: '3d-jelly-cherry-right',
      actor: { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'hunter', emotion: 'happy', tier: 'hero' },
      left: 1328,
      size: 246,
      delay: 6,
      yRest: 16,
    },
    {
      key: 'anime-coordinator-right',
      actor: { kind: 'pixel', packId: 'anime', archetype: 'coordinator', state: 'special', aura: 'surge' },
      left: 1586,
      size: 222,
      delay: 9,
      yRest: 14,
    },
  ];

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, overflow: 'hidden' }}>
      <HalftoneField polar="dark" dotSize={2.4} spacing={22} opacity={0.12} vignette="radial-center" />

      {sweepProgress > 0 && sweepProgress < 1 ? (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: `${Math.round(240 + sweepProgress * 1360)}px`,
            height: 2,
            transform: 'translate(-50%, -18px)',
            background: 'linear-gradient(90deg, transparent 0%, rgba(79,144,255,0.82) 50%, transparent 100%)',
            opacity: (1 - sweepProgress) * 0.9,
          }}
        />
      ) : null}

      {/* Typewriter `Kite Code|` aligned cleanly beside swooped-in bare Kite symbol */}
      {frame >= TEASER_CUTS.typeStart ? (
        <div
          style={{
            position: 'absolute',
            left: 728,
            top: '50%',
            transform: 'translateY(-64%)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            zIndex: 42,
          }}
        >
          <span
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: 138,
              fontWeight: 800,
              letterSpacing: '-0.045em',
              color: TEASER_PALETTE.inkLight,
              whiteSpace: 'pre',
            }}
          >
            {shownText}
          </span>
          {caretOn ? (
            <span style={{ width: 7, height: 124, background: TEASER_PALETTE.inkLight, display: 'inline-block', borderRadius: 2 }} />
          ) : null}
        </div>
      ) : null}

      {/* Subtitle `Desktop & Mobile` + OS/Mobile glyphs */}
      {frame >= TEASER_CUTS.curtainStart ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 590,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 28,
            opacity: sublineOpacity,
            transform: `translate3d(0, ${sublineY.toFixed(1)}px, 0)`,
            zIndex: 42,
          }}
        >
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 34, fontWeight: 500, color: TEASER_PALETTE.mutedOnDark, letterSpacing: '-0.015em' }}>
            Desktop &amp; Mobile
          </span>
          <OsGlyphs />
        </div>
      ) : null}

      {/* Staggered 7-Hero Hybrid Curtain Call (5 Studio 3D Finishes + 2 Original PixelFX Heroes) */}
      {frame >= TEASER_CUTS.curtainStart ? (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 340, zIndex: 35 }}>
          {curtainCast.map((member, idx) => {
            const p = spring({
              frame: Math.max(0, frame - (TEASER_CUTS.curtainStart + member.delay)),
              fps,
              config: { stiffness: 300, damping: 22, mass: 0.82 },
            });
            const bob = Math.sin((frame - TEASER_CUTS.curtainStart) * 0.16 + idx * 0.9) * 4;
            const translateY = interpolate(p, [0, 1], [320, member.yRest + bob]);

            return (
              <div
                key={member.key}
                style={{
                  position: 'absolute',
                  left: member.left,
                  bottom: 6,
                  transform: `translate3d(0, ${translateY.toFixed(1)}px, 0)`,
                }}
              >
                <TeaserActor
                  actor={member.actor}
                  size={member.size}
                  fps={member.actor.kind === 'studio3d' ? 60 : 15}
                  auraOpacity={0.82}
                  phaseOffsetFrames={idx === 4 ? 14 : idx * 9}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
