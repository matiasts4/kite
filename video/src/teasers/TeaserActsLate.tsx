import React from 'react';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import {
  AnimeHeroSprite,
  HalftoneField,
  LogoTile,
  OsGlyphs,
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
  AnimeHeroState,
  TEASER_AGENT_LOGOS,
  TEASER_ALL_ANIME_HEROES,
  TEASER_BRAND_TEXT,
  TEASER_CUTS,
  TEASER_PALETTE,
  TEASER_ROUTE_OUTPUTS,
} from './teaserConfig';

/**
 * Bars 3–8 (`240..945f`, 4.00–15.75s):
 *  - Dynamic Routing Hub (`240..300f`, 1.00s)
 *  - 4 Flagship Desktop UI Beats (`300..660f`, 1.50s each)
 *  - Dedicated Hero Kite Mobile 2-Screen Spotlight (`660..810f`, 2.50s)
 *  - Flagship 4-Corner Flying Exploded Bento (`810..900f`, 1.50s)
 *  - 35-Hero Living Anime Legends Opposing-Row Wave (`900..945f`, 0.75s)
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
  if (frame < TEASER_CUTS.animeWallStart) {
    return <ExplodedBentoBeat localFrame={frame - TEASER_CUTS.bentoStart} />;
  }

  // 35-Character Multi-State Living Anime Legends Opposing-Row Wave (`900..945f`, 45f = 0.75s)
  const local = frame - TEASER_CUTS.animeWallStart;
  const wallScale = interpolate(local, [0, 45], [1.24, 0.98], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const cols = 7;
  const rows = 5;
  const wallStates: AnimeHeroState[] = ['working', 'special', 'done', 'needs_you', 'waiting'];

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 18, overflow: 'hidden' }}>
      <HalftoneField polar="light" dotSize={2.4} spacing={20} opacity={0.14} vignette="radial-edge" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, transform: `scale(${wallScale.toFixed(3)})` }}>
        {Array.from({ length: rows }, (_, r) => {
          const dir = r % 2 === 0 ? 1 : -1;
          const rowX = interpolate(local, [0, 45], [-110 * dir, 110 * dir]);
          return (
            <div
              key={r}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 56,
                transform: `translate3d(${rowX.toFixed(1)}px, 0, 0)`,
              }}
            >
              {Array.from({ length: cols }, (_, c) => {
                const hero = TEASER_ALL_ANIME_HEROES[(r * 3 + c) % TEASER_ALL_ANIME_HEROES.length];
                const state = wallStates[(r + c * 2) % wallStates.length];
                const phase = (r * 9 + c * 5) % 36;
                return (
                  <AnimeHeroSprite
                    key={`${r}-${c}`}
                    hero={hero}
                    state={state}
                    size={156}
                    fps={16}
                    phaseOffsetFrames={phase}
                  />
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
 * Breath (`945..960f`) + Bar 9 (`960..1080f`, `16.00..18.00s` — Tight `2.00s` Kite Flight Finale!)
 * Clean obsidian breath -> impact resolve at `960f` as the bare Kite mark swoops cleanly in from
 * top-left beside `Kite Code|` rapid typewriter -> `Desktop & Mobile` + platform glyphs +
 * staggered 7-hero Anime Legends curtain call -> crisp `16f` fade to `#050608`.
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

  // Sleek linear Royal Cobalt horizon sweep on impact f=720
  const sweepProgress = interpolate(frame, [TEASER_CUTS.boomStart, TEASER_CUTS.boomStart + 20], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const curtainCast = [
    { hero: 'tracker' as const, state: 'needs_you' as const, aura: 'active' as const, left: 108, size: 224, delay: 9, yRest: 16 },
    { hero: 'hunter' as const, state: 'working' as const, aura: 'active' as const, left: 360, size: 230, delay: 6, yRest: 12 },
    { hero: 'alpha' as const, state: 'special' as const, aura: 'surge' as const, left: 612, size: 242, delay: 3, yRest: 6 },
    { hero: 'coordinator' as const, state: 'working' as const, aura: 'surge' as const, left: 822, size: 276, delay: 0, yRest: -6 },
    { hero: 'arctic' as const, state: 'special' as const, aura: 'surge' as const, left: 1084, size: 242, delay: 3, yRest: 6 },
    { hero: 'sentinel' as const, state: 'done' as const, aura: 'active' as const, left: 1336, size: 230, delay: 6, yRest: 12 },
    { hero: 'watcher' as const, state: 'working' as const, aura: 'active' as const, left: 1588, size: 224, delay: 9, yRest: 16 },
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

      {/* Staggered Curtain Call of all 7 Animated Anime Legends */}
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
                key={member.hero}
                style={{
                  position: 'absolute',
                  left: member.left,
                  bottom: 10,
                  transform: `translate3d(0, ${translateY.toFixed(1)}px, 0)`,
                }}
              >
                <AnimeHeroSprite
                  hero={member.hero}
                  state={member.state}
                  size={member.size}
                  fps={member.state === 'special' ? 14 : 12}
                  aura={member.aura}
                  auraOpacity={0.68}
                  phaseOffsetFrames={idx * 4}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
