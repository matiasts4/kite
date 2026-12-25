import React from 'react';
import { interpolate, spring, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import { HalftoneField, PixelPackSprite, Studio3DSprite } from './HalftonePrimitives';
import {
  CharacterArchetype,
  Studio3DPackId,
  TEASER_PALETTE,
  TEASER_SWARM_PARADE,
} from './teaserConfig';

const GitBranchIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

interface SwarmMissionCard {
  packId: Studio3DPackId;
  archetype: CharacterArchetype;
  missionTitle: string;
  roleChip: string;
  channel: string;
  branch: string;
  activity: string;
  delta: string;
  dark: boolean;
  pct: number;
  accent: string;
}

/**
 * Kinetic UI Beat 3 — `Your swarm.` (`480..570f`, 90f = 1.50s)
 * Mirrors Kite's real `subagentRoleLabels.ts` + `SwarmRosterTab.tsx` mission-first hierarchy:
 * Every card leads with the **mission / topic** being built (zero literal agent names as primary headers!),
 * paired with subtle functional chips, isolated worktrees, Studio 3D CLOVER-POD bots, and the
 * 7-hero Original PixelFX packs parade marching across the bottom rail.
 */
export const SwarmParallaxLanesBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();
  const enter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 210, damping: 24, mass: 0.92 },
  });

  const topLaneX = interpolate(localFrame, [0, 90], [-150, 130]) + interpolate(enter, [0, 1], [-140, 0]);
  const botLaneX = interpolate(localFrame, [0, 90], [150, -130]) + interpolate(enter, [0, 1], [140, 0]);
  const paradeX = interpolate(localFrame, [0, 90], [84, -84]);

  const topLane: SwarmMissionCard[] = [
    {
      packId: 'studio3d',
      archetype: 'coordinator',
      missionTitle: 'OAuth Session Relay',
      roleChip: 'Orchestrator',
      channel: '#auth',
      branch: 'wt/oauth-sync',
      activity: 'Coordinating 4 worktrees · 14 steps',
      delta: '+42 −11',
      dark: true,
      pct: Math.min(96, 48 + localFrame * 0.54),
      accent: TEASER_PALETTE.emerald,
    },
    {
      packId: 'studio3d',
      archetype: 'alpha',
      missionTitle: 'Retry Backoff Queue',
      roleChip: 'Implementer',
      channel: '#runtime',
      branch: 'wt/retry-queue',
      activity: 'Patching lock-free ring buffer · 9 steps',
      delta: '+38 −9',
      dark: false,
      pct: Math.min(94, 34 + localFrame * 0.66),
      accent: TEASER_PALETTE.brandBlue,
    },
  ];

  const botLane: SwarmMissionCard[] = [
    {
      packId: 'studio3d-plush',
      archetype: 'tracker',
      missionTitle: 'Token Rotation Audit',
      roleChip: 'Reviewer',
      channel: '#security',
      branch: 'wt/auth-audit',
      activity: 'Verifying rotation guards & signing keys',
      delta: '0 issues',
      dark: false,
      pct: Math.min(92, 52 + localFrame * 0.45),
      accent: '#10b981',
    },
    {
      packId: 'studio3d-plush',
      archetype: 'arctic',
      missionTitle: 'Checkout Layout QA',
      roleChip: 'UI QA',
      channel: '#browser',
      branch: 'wt/live-dom',
      activity: 'Inspecting RightDock CTA bounds at 60fps',
      delta: '1366×840',
      dark: true,
      pct: Math.min(98, 42 + localFrame * 0.62),
      accent: TEASER_PALETTE.brandBright,
    },
  ];

  const renderCard = (card: SwarmMissionCard, tiltDeg: number, idx: number) => (
    <div
      key={card.missionTitle}
      style={{
        width: 756,
        borderRadius: 18,
        background: card.dark
          ? 'linear-gradient(180deg, #151822 0%, #0d0f15 100%)'
          : '#ffffff',
        border: `1px solid ${card.dark ? 'rgba(255,255,255,0.13)' : 'rgba(11,12,15,0.11)'}`,
        boxShadow: card.dark
          ? 'inset 0 1px 0 rgba(255,255,255,0.10), 0 32px 74px -24px rgba(0,0,0,0.48)'
          : '0 28px 66px -26px rgba(11,12,15,0.16), 0 4px 14px -8px rgba(11,12,15,0.08)',
        padding: '20px 26px',
        display: 'flex',
        alignItems: 'center',
        gap: 22,
        transform: `rotateZ(${tiltDeg}deg)`,
        flexShrink: 0,
      }}
    >
      <div
        style={{
          width: 118,
          height: 118,
          borderRadius: 14,
          background: card.dark ? 'rgba(255,255,255,0.04)' : '#f5f4f0',
          border: `1px solid ${card.dark ? 'rgba(255,255,255,0.08)' : 'rgba(11,12,15,0.07)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Studio3DSprite
          packId={card.packId}
          archetype={card.archetype}
          emotion="working"
          tier="hero"
          size={112}
          fps={60}
          phaseOffsetFrames={idx * 12}
        />
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: 25,
                fontWeight: 700,
                letterSpacing: '-0.025em',
                color: card.dark ? '#fafafa' : TEASER_PALETTE.inkDark,
                whiteSpace: 'nowrap',
              }}
            >
              {card.missionTitle}
            </span>
            <span
              style={{
                padding: '3px 9px',
                borderRadius: 6,
                background: card.dark ? 'rgba(255,255,255,0.07)' : 'rgba(11,12,15,0.06)',
                color: card.dark ? '#94a3b8' : '#475569',
                fontFamily: KITE_THEME.fontSans,
                fontSize: 13.5,
                fontWeight: 600,
                flexShrink: 0,
              }}
            >
              {card.roleChip}
            </span>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: card.accent }} />
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 15.5,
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
            fontSize: 18,
            color: card.dark ? '#9aa0aa' : TEASER_PALETTE.mutedOnLight,
            marginBottom: 14,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {card.activity}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span
            style={{
              padding: '2px 8px',
              borderRadius: 6,
              background: card.dark ? 'rgba(79,144,255,0.12)' : 'rgba(37,99,235,0.08)',
              color: card.dark ? '#93c5fd' : '#2563EB',
              fontFamily: KITE_THEME.fontMono,
              fontSize: 13.5,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            {card.channel}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <GitBranchIcon size={14} color={card.dark ? '#64748b' : '#94a3b8'} />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14, color: card.dark ? '#94a3b8' : '#64748b' }}>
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
          gap: 34,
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
          gap: 34,
          transform: `perspective(1500px) translate3d(${botLaneX.toFixed(1)}px, 0, 0) rotateY(3.5deg)`,
        }}
      >
        {botLane.map((c, i) => renderCard(c, 0.9, i + 2))}
      </div>

      {/* Bottom Marching Parade of Anime Legends + Astro Bots + Cozy Spirits (zero-judder 15fps + 60fps wave) */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 20,
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'center',
          gap: 44,
          transform: `translate3d(${paradeX.toFixed(1)}px, 0, 0)`,
        }}
      >
        {TEASER_SWARM_PARADE.map((member, idx) => (
          <div
            key={`${member.packId}-${member.archetype}-${idx}`}
            style={{
              transform: `translate3d(0, ${(Math.sin(localFrame * 0.19 - idx * 0.78) * 7).toFixed(2)}px, 0) rotate(${(Math.cos(localFrame * 0.14 + idx * 0.6) * 2.2).toFixed(2)}deg)`,
            }}
          >
            <PixelPackSprite
              packId={member.packId}
              archetype={member.archetype}
              state={member.state}
              size={144}
              fps={15}
              aura={member.aura ?? null}
              pixelFx={member.pixelFx ?? null}
              auraOpacity={0.82}
              phaseOffsetFrames={idx * 8}
              liveMotion={false}
            />
          </div>
        ))}
      </div>
    </div>
  );
};
