import React from 'react';
import { interpolate, spring, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import { AnimeHeroSprite, HalftoneField } from './HalftonePrimitives';
import { AnimeHeroId, AnimeHeroState, TEASER_ALL_ANIME_HEROES, TEASER_PALETTE } from './teaserConfig';

const GitBranchIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

interface SwarmLaneCard {
  hero: AnimeHeroId;
  state: AnimeHeroState;
  name: string;
  model: string;
  branch: string;
  task: string;
  delta: string;
  dark: boolean;
  pct: number;
  accent: string;
}

/**
 * Kinetic UI Beat 3 — `Your swarm.` (`480..570f`, 90f = 1.50s)
 * 4 flagship Kite Worktree Agent Cards (branch path, model chip, diff delta, quiet live dot,
 * hairline 4px progress track) gliding continuously across 2 opposing horizontal 2.5D parallax lanes
 * above all 7 Anime Legends marching cleanly along the bottom rail.
 */
export const SwarmParallaxLanesBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();
  const enter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 210, damping: 24, mass: 0.92 },
  });

  const topLaneX = interpolate(localFrame, [0, 90], [-160, 140]) + interpolate(enter, [0, 1], [-150, 0]);
  const botLaneX = interpolate(localFrame, [0, 90], [160, -140]) + interpolate(enter, [0, 1], [150, 0]);
  const paradeX = interpolate(localFrame, [0, 90], [84, -84]);

  const topLane: SwarmLaneCard[] = [
    {
      hero: 'coordinator',
      state: 'working',
      name: 'Coordinator',
      model: 'Claude Opus',
      branch: 'wt/main-orch',
      task: 'Orchestrating 4 isolated worktrees',
      delta: '4 active',
      dark: true,
      pct: Math.min(96, 48 + localFrame * 0.54),
      accent: TEASER_PALETTE.emerald,
    },
    {
      hero: 'alpha',
      state: 'special',
      name: 'Builder',
      model: 'Codex',
      branch: 'wt/retry-queue',
      task: 'Patching exponential retry backoff',
      delta: '+38 −9',
      dark: false,
      pct: Math.min(94, 34 + localFrame * 0.66),
      accent: TEASER_PALETTE.brandBlue,
    },
  ];

  const botLane: SwarmLaneCard[] = [
    {
      hero: 'sentinel',
      state: 'special',
      name: 'Sentinel',
      model: 'Gemini Pro',
      branch: 'wt/auth-audit',
      task: 'Auditing token rotation & guards',
      delta: '0 issues',
      dark: false,
      pct: Math.min(92, 52 + localFrame * 0.45),
      accent: '#0f172a',
    },
    {
      hero: 'arctic',
      state: 'special',
      name: 'Scout',
      model: 'Claude Sonnet',
      branch: 'wt/live-dom',
      task: 'Verifying checkout layout in RightDock',
      delta: '60fps',
      dark: true,
      pct: Math.min(98, 42 + localFrame * 0.62),
      accent: TEASER_PALETTE.brandBright,
    },
  ];

  const renderCard = (card: SwarmLaneCard, tiltDeg: number, idx: number) => (
    <div
      key={card.name}
      style={{
        width: 740,
        borderRadius: 20,
        background: card.dark
          ? 'linear-gradient(180deg, #151822 0%, #0d0f15 100%)'
          : '#ffffff',
        border: `1px solid ${card.dark ? 'rgba(255,255,255,0.13)' : 'rgba(11,12,15,0.11)'}`,
        boxShadow: card.dark
          ? 'inset 0 1px 0 rgba(255,255,255,0.10), 0 32px 74px -24px rgba(0,0,0,0.48)'
          : '0 28px 66px -26px rgba(11,12,15,0.16), 0 4px 14px -8px rgba(11,12,15,0.08)',
        padding: '22px 28px',
        display: 'flex',
        alignItems: 'center',
        gap: 24,
        transform: `rotateZ(${tiltDeg}deg)`,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          width: 112,
          height: 112,
          borderRadius: 14,
          background: card.dark ? 'rgba(255,255,255,0.04)' : '#f5f4f0',
          border: `1px solid ${card.dark ? 'rgba(255,255,255,0.08)' : 'rgba(11,12,15,0.07)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <AnimeHeroSprite
          hero={card.hero}
          state={card.state}
          size={104}
          fps={16}
          aura={card.dark ? 'surge' : 'active'}
          auraOpacity={0.56}
          phaseOffsetFrames={idx * 4}
        />
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: 27,
                fontWeight: 700,
                letterSpacing: '-0.025em',
                color: card.dark ? '#fafafa' : TEASER_PALETTE.inkDark,
              }}
            >
              {card.name}
            </span>
            <span
              style={{
                padding: '3px 10px',
                borderRadius: 6,
                background: card.dark ? 'rgba(255,255,255,0.07)' : 'rgba(11,12,15,0.05)',
                color: card.dark ? '#94a3b8' : '#525866',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 14,
                fontWeight: 500,
              }}
            >
              {card.model}
            </span>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: card.accent }} />
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 16,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                color: card.dark ? '#cbd5e1' : '#334155',
              }}
            >
              {card.delta}
            </span>
          </div>
        </div>

        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: 19,
            color: card.dark ? '#9aa0aa' : TEASER_PALETTE.mutedOnLight,
            marginBottom: 14,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {card.task}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <GitBranchIcon size={14} color={card.dark ? '#64748b' : '#94a3b8'} />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14.5, color: card.dark ? '#94a3b8' : '#64748b' }}>
              {card.branch}
            </span>
          </div>
          <div
            style={{
              flex: 1,
              height: 4,
              borderRadius: 999,
              background: card.dark ? 'rgba(255,255,255,0.09)' : 'rgba(11,12,15,0.08)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${Math.round(card.pct)}%`,
                height: '100%',
                borderRadius: 999,
                background: card.accent,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
      <HalftoneField polar="light" dotSize={2.2} spacing={18} opacity={0.13} vignette="radial-edge" />

      <div
        style={{
          position: 'absolute',
          top: 56,
          left: 0,
          right: 0,
          textAlign: 'center',
          fontFamily: KITE_THEME.fontSans,
          fontSize: 96,
          fontWeight: 700,
          letterSpacing: '-0.045em',
          color: TEASER_PALETTE.inkDark,
        }}
      >
        Your swarm.
      </div>

      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 222,
          display: 'flex',
          justifyContent: 'center',
          gap: 36,
          transform: `perspective(1500px) translate3d(${topLaneX.toFixed(1)}px, 0, 0) rotateY(-3.5deg)`,
        }}
      >
        {topLane.map((c, i) => renderCard(c, -0.9, i))}
      </div>

      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 472,
          display: 'flex',
          justifyContent: 'center',
          gap: 36,
          transform: `perspective(1500px) translate3d(${botLaneX.toFixed(1)}px, 0, 0) rotateY(3.5deg)`,
        }}
      >
        {botLane.map((c, i) => renderCard(c, 0.9, i + 2))}
      </div>

      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 24,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          gap: 44,
          transform: `translate3d(${paradeX.toFixed(1)}px, 0, 0)`,
        }}
      >
        {TEASER_ALL_ANIME_HEROES.map((hero, idx) => (
          <div
            key={hero}
            style={{
              transform: `translate3d(0, ${Math.sin(localFrame * 0.28 + idx * 0.9) * 8}px, 0)`,
            }}
          >
            <AnimeHeroSprite hero={hero} state="working" size={140} fps={15} phaseOffsetFrames={idx * 3} />
          </div>
        ))}
      </div>
    </div>
  );
};
