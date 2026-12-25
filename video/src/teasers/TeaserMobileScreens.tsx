import React from 'react';
import { interpolate } from 'remotion';
import {
  BrainSvg,
  ChevronDownSvg,
  ChevronLeftSvg,
  ChevronRightSvg,
  CompassSvg,
  DockChangesIcon,
  DockSettingsIcon,
  DockThreadsIcon,
  GaugeSvg,
  MOBILE_COLORS,
  MOBILE_FONT,
  MOBILE_RADII,
  SearchSvg,
  ZapSvg,
} from '../components/mobile/mobileTheme';

const GLASS_CARD: React.CSSProperties = {
  background: 'linear-gradient(180deg, rgba(24, 34, 56, 0.56) 0%, rgba(13, 19, 34, 0.66) 100%)',
  border: '1px solid rgba(255, 255, 255, 0.11)',
  borderTopColor: 'rgba(255, 255, 255, 0.24)',
  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.11), 0 14px 30px -14px rgba(0,0,0,0.62)',
};

const GLASS_PILL: React.CSSProperties = {
  background: 'linear-gradient(180deg, rgba(26, 37, 60, 0.56) 0%, rgba(14, 21, 36, 0.64) 100%)',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  borderTopColor: 'rgba(255, 255, 255, 0.24)',
};

const GLASS_ACTIVE_PILL: React.CSSProperties = {
  background: 'rgba(255, 255, 255, 0.15)',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  borderTopColor: 'rgba(255, 255, 255, 0.28)',
};

const GlobeSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 12, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <circle cx={12} cy={12} r={9.5} />
    <line x1={2.5} y1={12} x2={21.5} y2={12} />
    <path d="M12 2.5a14 14 0 0 1 0 19M12 2.5a14 14 0 0 0 0 19" />
  </svg>
);

const RefreshSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 11, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

/** V2-A Faceted Diamond / Compass Crest SVG for the Agents dock tab (replacing legacy robot icon). */
export const V2ADockAgentsDiamondIcon: React.FC<{ size?: number; color: string }> = ({ size = 17, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2.5 21 12 12 21.5 3 12 12 2.5" />
    <line x1={12} y1={2.5} x2={12} y2={21.5} opacity={0.75} />
    <line x1={3} y1={12} x2={21} y2={12} opacity={0.75} />
  </svg>
);

/** V2-A 5-bar Vertical Acoustic Wave Icon for the unified capsule Voice tab. */
export const V2ADockVoiceBarsIcon: React.FC<{ size?: number; color: string }> = ({ size = 17, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round">
    <line x1={4} y1={10} x2={4} y2={14} />
    <line x1={8} y1={7} x2={8} y2={17} />
    <line x1={12} y1={4.5} x2={12} y2={19.5} />
    <line x1={16} y1={7.5} x2={16} y2={16.5} />
    <line x1={20} y1={10} x2={20} y2={14} />
  </svg>
);

const ShieldAlertSvg: React.FC<{ size?: number; color: string }> = ({ size = 15, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <line x1={12} y1={8} x2={12} y2={12} />
    <line x1={12} y1={16} x2={12.01} y2={16} />
  </svg>
);

const CheckSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 14, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const CloseSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round">
    <line x1={18} y1={6} x2={6} y2={18} />
    <line x1={6} y1={6} x2={18} y2={18} />
  </svg>
);

const FileCodeSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <path d="m10 13-2 2 2 2" />
    <path d="m14 17 2-2-2-2" />
  </svg>
);

const PencilSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const RECENT_ROWS = [
  {
    id: 'tail-pag',
    title: 'Tail pagination, unread sync…',
    meta: 'Kite Mobile Studio',
    diffBadge: '3f +142 -28',
    pill: 'New',
    pillTone: 'success' as const,
    dotColor: '#22c55e',
  },
  {
    id: 'stream-md',
    title: 'Mobile conversation stream…',
    meta: 'Kite Mobile Studio · Antigravity · 13m',
    dotColor: '#64748b',
  },
] as const;

const MOBILE_DIFF_LINES = [
  { oldNo: '84', newNo: '84', sign: ' ', text: 'export async function rotate(ev) {', kind: 'ctx' as const },
  { oldNo: '85', newNo: '', sign: '-', text: '  await session.write(ev.token);', kind: 'del' as const },
  { oldNo: '', newNo: '85', sign: '+', text: '  const key = signSession(ev);', kind: 'add' as const },
  { oldNo: '', newNo: '86', sign: '+', text: '  await relay.broadcast(key, 38);', kind: 'add' as const },
] as const;

/**
 * Screen 1 inside Kite Mobile v0.7.3 Liquid Glass V2-A Chassis:
 * Faithful to `kite-mobile/.qa-screenshots/round4-dark-threads-final.png` &
 * `odd/tasks/liquid-glass-v2a-overhaul.md` (`ApprovalHeroCard`, `LiveRunStripCard`,
 * translucent frosted `Recent` list, and Unified 5-Tab Floating Liquid Glass Capsule!).
 */
export const TeaserMobileThreadsView: React.FC<{
  localFrame: number;
  rowScale: number;
  rowTapP: number;
  rowTapOpacity: number;
}> = ({ rowScale, rowTapP, rowTapOpacity }) => (
  <div style={{ position: 'relative', flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    {/* V2-A Header: Threads + Gauge + Kite Studio (+1) + Preview (2) + Circular (+) */}
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 14px 8px' }}>
      <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 22, fontWeight: 700, letterSpacing: '-0.03em', color: MOBILE_COLORS.textPrimary }}>
        Threads
      </span>

      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
        <div
          style={{
            ...GLASS_PILL,
            width: 28,
            height: 28,
            borderRadius: MOBILE_RADII.pill,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <GaugeSvg size={13} color={MOBILE_COLORS.textPrimary} />
        </div>

        <div
          style={{
            ...GLASS_PILL,
            height: 28,
            padding: '0 8px',
            borderRadius: MOBILE_RADII.pill,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4.5,
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: MOBILE_RADII.pill, backgroundColor: '#22c55e' }} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>Kite Studio</span>
          <span
            style={{
              padding: '1px 4.5px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: 'rgba(92,143,255,0.22)',
              border: '1px solid rgba(92,143,255,0.40)',
              fontFamily: MOBILE_FONT.mono,
              fontSize: 8.5,
              color: '#93c5fd',
            }}
          >
            +1
          </span>
          <ChevronDownSvg size={10} color={MOBILE_COLORS.textMuted} />
        </div>

        <div
          style={{
            ...GLASS_PILL,
            height: 28,
            padding: '0 7px',
            borderRadius: MOBILE_RADII.pill,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <GlobeSmallSvg size={11} color="#93c5fd" />
          <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>2</span>
          <span style={{ width: 4.5, height: 4.5, borderRadius: 999, backgroundColor: '#5c8fff' }} />
        </div>

        <div
          style={{
            ...GLASS_PILL,
            width: 28,
            height: 28,
            borderRadius: MOBILE_RADII.pill,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: MOBILE_COLORS.textPrimary,
            fontFamily: MOBILE_FONT.sans,
            fontSize: 16,
            fontWeight: 500,
          }}
        >
          +
        </div>
      </div>
    </div>

    {/* Search + Projects Pill */}
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '0 14px 7px' }}>
      <div
        style={{
          ...GLASS_PILL,
          flex: 1,
          height: 32,
          padding: '0 11px',
          borderRadius: MOBILE_RADII.pill,
          display: 'flex',
          alignItems: 'center',
          gap: 7,
        }}
      >
        <SearchSvg size={12.5} color={MOBILE_COLORS.textMuted} />
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11.5, color: MOBILE_COLORS.textMuted }}>Search threads…</span>
      </div>
      <div
        style={{
          ...GLASS_PILL,
          height: 32,
          padding: '0 10px',
          borderRadius: MOBILE_RADII.pill,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        <span style={{ width: 5.5, height: 5.5, borderRadius: MOBILE_RADII.pill, backgroundColor: '#94a3b8' }} />
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11, fontWeight: 500, color: MOBILE_COLORS.textPrimary }}>Projects</span>
        <ChevronDownSvg size={10} color={MOBILE_COLORS.textMuted} />
      </div>
    </div>

    {/* Unified Frosted SlidingSegmentedControl */}
    <div style={{ padding: '0 14px 7px' }}>
      <div
        style={{
          ...GLASS_PILL,
          height: 31,
          padding: 3,
          borderRadius: MOBILE_RADII.pill,
          display: 'grid',
          gridTemplateColumns: '0.92fr 1.08fr 1.08fr 1.06fr',
          alignItems: 'center',
        }}
      >
        {[
          { label: 'All', active: true },
          { label: 'Agents', count: 3 },
          { label: 'Running', count: 1 },
          { label: 'Approval', count: 1, warn: true },
        ].map((s) => (
          <div
            key={s.label}
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              ...(s.active ? GLASS_ACTIVE_PILL : {}),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: s.active ? 600 : 500, color: s.active ? '#ffffff' : MOBILE_COLORS.textSecondary }}>
              {s.label}
            </span>
            {'count' in s ? (
              <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, fontWeight: 600, color: s.warn ? '#fbbf24' : MOBILE_COLORS.textMuted }}>
                {s.count}
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>

    {/* Scrollable V2-A Content Stack */}
    <div style={{ flex: 1, padding: '0 14px', display: 'flex', flexDirection: 'column', gap: 9, overflow: 'hidden' }}>
      {/* WorkspaceIntelCard */}
      <div
        style={{
          ...GLASS_PILL,
          borderRadius: MOBILE_RADII.pill,
          padding: '6px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 5.5 }}>
          <ZapSvg size={10.5} color="#60a5fa" />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>48.2k saved</span>
          <span style={{ padding: '1px 5.5px', borderRadius: MOBILE_RADII.pill, backgroundColor: 'rgba(34,197,94,0.18)', fontFamily: MOBILE_FONT.mono, fontSize: 9, fontWeight: 600, color: '#4ade80' }}>68%</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: MOBILE_FONT.sans, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            <CompassSvg size={9.5} color={MOBILE_COLORS.textSecondary} /> WIP 1/2
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: MOBILE_FONT.sans, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            <BrainSvg size={9.5} color={MOBILE_COLORS.textSecondary} /> 2 mem
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <RefreshSmallSvg size={10.5} color={MOBILE_COLORS.textMuted} />
          <ChevronRightSvg size={11} color={MOBILE_COLORS.textMuted} />
        </div>
      </div>

      {/* V2-A Focal `ApprovalHeroCard` */}
      <div
        style={{
          ...GLASS_CARD,
          borderRadius: 20,
          borderTopColor: 'rgba(251, 191, 36, 0.42)',
          borderLeftColor: 'rgba(251, 191, 36, 0.24)',
          padding: '12px 13px 13px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 7, height: 7, borderRadius: 999, backgroundColor: '#fbbf24' }} />
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11, fontWeight: 600, color: '#fbbf24' }}>
              Needs approval
            </span>
          </div>
          <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textMuted }}>
            12m ago
          </span>
        </div>

        <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 15.5, fontWeight: 700, lineHeight: 1.24, letterSpacing: '-0.02em', color: '#ffffff' }}>
          Refactor OAuth token rotation &amp; WS reconnect
        </div>

        <div style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, color: MOBILE_COLORS.textSecondary }}>
          Kite Code Desktop · Claude Code
        </div>

        {/* Proportional Emerald/Rose Diff Progress Bar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: MOBILE_FONT.mono, fontSize: 10 }}>
            <span style={{ color: MOBILE_COLORS.textSecondary }}>8 files</span>
            <div style={{ display: 'flex', gap: 6, fontWeight: 600 }}>
              <span style={{ color: '#4ade80' }}>+284</span>
              <span style={{ color: '#fb7185' }}>-41</span>
            </div>
          </div>
          <div style={{ height: 4.5, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.08)', display: 'flex', overflow: 'hidden' }}>
            <div style={{ width: '87%', height: '100%', backgroundColor: '#22c55e' }} />
            <div style={{ width: '13%', height: '100%', backgroundColor: '#fb7185' }} />
          </div>
        </div>

        {/* Dual Pill Action Row: Frosted `Review` (tapped!) + Luminous White `Approve` */}
        <div style={{ display: 'flex', gap: 8, marginTop: 3 }}>
          <div
            style={{
              position: 'relative',
              flex: 1,
              height: 36,
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: 'rgba(16, 22, 36, 0.62)',
              border: '1px solid rgba(255,255,255,0.16)',
              borderTopColor: 'rgba(255,255,255,0.26)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transform: `scale(${rowScale.toFixed(4)})`,
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: '#f4f4f5' }}>Review</span>

            {rowTapOpacity > 0.01 ? (
              <div
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 38,
                  height: 38,
                  marginLeft: -19,
                  marginTop: -19,
                  borderRadius: MOBILE_RADII.pill,
                  border: '2px solid rgba(92,143,255,0.95)',
                  backgroundColor: 'rgba(92,143,255,0.25)',
                  opacity: rowTapOpacity,
                  transform: `scale(${interpolate(rowTapP, [0, 1], [0.6, 1.48]).toFixed(3)})`,
                }}
              />
            ) : null}
          </div>

          <div
            style={{
              flex: 1,
              height: 36,
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: '#f3f4f6',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 700, color: '#090b10' }}>Approve</span>
          </div>
        </div>
      </div>

      {/* V2-A Compact `LiveRunStripCard` */}
      <div
        style={{
          ...GLASS_CARD,
          borderRadius: 18,
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '10px 12px 9px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
              <span style={{ width: 6.5, height: 6.5, borderRadius: 999, backgroundColor: '#22c55e', flexShrink: 0 }} />
              <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: '#f8fafc', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Optimize 60fps virtualized chat…
              </span>
            </div>
            <div style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary, paddingLeft: 12.5 }}>
              Kite Desktop · Claude Code
            </div>
          </div>

          <span
            style={{
              padding: '3.5px 9px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: 'rgba(92,143,255,0.16)',
              border: '1px solid rgba(92,143,255,0.38)',
              fontFamily: MOBILE_FONT.sans,
              fontSize: 10,
              fontWeight: 600,
              color: '#93c5fd',
              flexShrink: 0,
            }}
          >
            Live
          </span>
        </div>
        <div style={{ height: 2, backgroundColor: 'rgba(255,255,255,0.06)' }}>
          <div style={{ width: '64%', height: '100%', backgroundColor: '#5c8fff' }} />
        </div>
      </div>

      {/* V2-A `Recent` Section Header + Frosted Inset Container */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 2px 0' }}>
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11, fontWeight: 600, color: MOBILE_COLORS.textSecondary }}>Recent</span>
        <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, color: MOBILE_COLORS.textMuted }}>7</span>
      </div>

      <div style={{ ...GLASS_CARD, borderRadius: 18, overflow: 'hidden' }}>
        {RECENT_ROWS.map((row, idx) => (
          <div
            key={row.id}
            style={{
              padding: '9px 11px',
              borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.07)',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span style={{ width: 6.5, height: 6.5, borderRadius: 999, backgroundColor: row.dotColor, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11.5, fontWeight: 600, color: '#f4f4f5', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {row.title}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 1.5 }}>
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9.5, color: MOBILE_COLORS.textMuted }}>{row.meta}</span>
                {'diffBadge' in row ? (
                  <span style={{ padding: '1px 5px', borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.07)', fontFamily: MOBILE_FONT.mono, fontSize: 8.5, color: '#4ade80' }}>
                    {row.diffBadge}
                  </span>
                ) : null}
              </div>
            </div>
            {'pill' in row ? (
              <span
                style={{
                  padding: '2px 7px',
                  borderRadius: 999,
                  backgroundColor: 'rgba(34,197,94,0.16)',
                  border: '1px solid rgba(34,197,94,0.34)',
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 9.5,
                  fontWeight: 600,
                  color: '#4ade80',
                }}
              >
                • {row.pill}
              </span>
            ) : null}
            <ChevronRightSvg size={11.5} color={MOBILE_COLORS.textMuted} />
          </div>
        ))}
      </div>
    </div>

    {/* V2-A Bottom Vignette Scrim + Unified 5-Tab Floating Liquid Glass Capsule */}
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        padding: '16px 12px 10px',
        background: 'linear-gradient(180deg, rgba(8,12,24,0) 0%, rgba(8,12,24,0.82) 56%, rgba(8,12,24,0.96) 100%)',
      }}
    >
      <div
        style={{
          height: 58,
          padding: 4,
          borderRadius: MOBILE_RADII.pill,
          background: 'linear-gradient(180deg, rgba(24, 33, 52, 0.78) 0%, rgba(12, 17, 29, 0.88) 100%)',
          border: '1px solid rgba(255, 255, 255, 0.13)',
          borderTopColor: 'rgba(255, 255, 255, 0.28)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.16), 0 14px 32px rgba(0,0,0,0.72)',
          display: 'grid',
          gridTemplateColumns: 'repeat(5, 1fr)',
          alignItems: 'center',
        }}
      >
        {/* Tab 1: Threads (Active luminous frosted pill + translucent amber badge `1`) */}
        <div
          style={{
            ...GLASS_ACTIVE_PILL,
            height: '100%',
            borderRadius: MOBILE_RADII.pill,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 2,
            position: 'relative',
          }}
        >
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <DockThreadsIcon size={16} color="#ffffff" focused />
            <span
              style={{
                position: 'absolute',
                top: -4,
                right: -9,
                minWidth: 14,
                height: 14,
                borderRadius: 999,
                backgroundColor: 'rgba(251,191,36,0.28)',
                border: '1px solid rgba(251,191,36,0.75)',
                color: '#fde68a',
                fontFamily: MOBILE_FONT.mono,
                fontSize: 8.5,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              1
            </span>
          </div>
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 600, color: '#ffffff' }}>Threads</span>
        </div>

        {/* Tab 2: Agents (V2-A Faceted Diamond Crest) */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <V2ADockAgentsDiamondIcon size={16} color={MOBILE_COLORS.textSecondary} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>Agents</span>
        </div>

        {/* Tab 3: Voice (Unified Capsule 5-Bar Wave) */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <V2ADockVoiceBarsIcon size={16} color={MOBILE_COLORS.textSecondary} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>Voice</span>
        </div>

        {/* Tab 4: Changes */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <DockChangesIcon size={16} color={MOBILE_COLORS.textSecondary} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>Changes</span>
        </div>

        {/* Tab 5: Settings */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <DockSettingsIcon size={16} color={MOBILE_COLORS.textSecondary} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>Settings</span>
        </div>
      </div>
    </div>
  </div>
);

/** Screen 2 inside Kite Mobile v0.7.3 Liquid Glass V2-A Chassis: Thread Detail + Approval + Resolution. */
export const TeaserMobileDetailView: React.FC<{
  approvalOpacity: number;
  approvalMaxH: number;
  resolvedOpacity: number;
  resolvedY: number;
  allowBtnScale: number;
  allowTapP: number;
  allowTapOpacity: number;
}> = ({ approvalOpacity, approvalMaxH, resolvedOpacity, resolvedY, allowBtnScale, allowTapP, allowTapOpacity }) => (
  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    {/* Liquid Glass Detail Header */}
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 14px 9px', borderBottom: '1px solid rgba(255,255,255,0.09)' }}>
      <div
        style={{
          ...GLASS_PILL,
          width: 30,
          height: 30,
          borderRadius: MOBILE_RADII.pill,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ChevronLeftSvg size={15} color={MOBILE_COLORS.textPrimary} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13.5, fontWeight: 600, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          Refactor OAuth token rotation
        </div>
        <div style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
          Kite Code Desktop · Claude Code
        </div>
      </div>
    </div>

    {/* Thread Body */}
    <div style={{ flex: 1, padding: '12px 14px 8px', display: 'flex', flexDirection: 'column', gap: 11, overflow: 'hidden' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <div
          style={{
            ...GLASS_CARD,
            maxWidth: '88%',
            padding: '8px 11px',
            borderRadius: 15,
            fontFamily: MOBILE_FONT.sans,
            fontSize: 12,
            lineHeight: 1.4,
            color: '#f8fafc',
          }}
        >
          Rotate OAuth tokens &amp; sync relay state to mobile.
        </div>
      </div>

      {/* Left-railed Work Trace */}
      <div style={{ borderLeft: '1.5px solid rgba(255,255,255,0.18)', marginLeft: 5, paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 5.5 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: MOBILE_FONT.mono, fontSize: 10.5 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#f4f4f5' }}>
            <FileCodeSmallSvg size={12} color={MOBILE_COLORS.textSecondary} /> Read src/oauth.ts
          </span>
          <span style={{ color: MOBILE_COLORS.textMuted }}>L80-96</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: MOBILE_FONT.mono, fontSize: 10.5 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#f4f4f5' }}>
            <PencilSmallSvg size={12} color="#60a5fa" /> Edited src/oauth.ts
          </span>
          <span style={{ color: '#4ade80', fontWeight: 600 }}>
            +14 <span style={{ color: '#fb7185' }}>-2</span>
          </span>
        </div>
      </div>

      {/* V2-A Liquid Glass Amber ApprovalCard -> collapses cleanly after `✓ Allow` tap */}
      {approvalOpacity > 0.01 ? (
        <div style={{ maxHeight: approvalMaxH, opacity: approvalOpacity, overflow: 'hidden' }}>
          <div
            style={{
              ...GLASS_CARD,
              borderRadius: 18,
              borderTopColor: 'rgba(251,191,36,0.45)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 11px',
                backgroundColor: 'rgba(251,191,36,0.11)',
                borderBottom: '1px solid rgba(255,255,255,0.08)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlertSvg size={13.5} color="#fbbf24" />
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9.5, fontWeight: 700, letterSpacing: '0.06em', color: '#fbbf24' }}>
                  APPROVAL NEEDED
                </span>
              </div>
              <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.07)', fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
                edit_file
              </span>
            </div>

            <div style={{ padding: '9px 11px 11px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13, fontWeight: 600, color: '#ffffff' }}>
                Apply OAuth relay patch
              </span>

              <div style={{ borderRadius: 10, backgroundColor: 'rgba(7, 10, 18, 0.78)', border: '1px solid rgba(255,255,255,0.09)', padding: '4px 0' }}>
                {MOBILE_DIFF_LINES.map((line, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      padding: '1.5px 6px',
                      backgroundColor: line.kind === 'add' ? 'rgba(34,197,94,0.15)' : line.kind === 'del' ? 'rgba(244,63,94,0.16)' : 'transparent',
                      fontFamily: MOBILE_FONT.mono,
                      fontSize: 9.3,
                      lineHeight: 1.38,
                    }}
                  >
                    <span style={{ width: 18, textAlign: 'right', color: MOBILE_COLORS.textMuted, paddingRight: 4 }}>{line.oldNo}</span>
                    <span style={{ width: 18, textAlign: 'right', color: MOBILE_COLORS.textMuted, paddingRight: 6 }}>{line.newNo}</span>
                    <span style={{ width: 10, fontWeight: 700, color: line.kind === 'add' ? '#86efac' : line.kind === 'del' ? '#fca5a5' : MOBILE_COLORS.textSecondary }}>
                      {line.sign}
                    </span>
                    <span style={{ color: line.kind === 'add' ? '#86efac' : line.kind === 'del' ? '#fca5a5' : MOBILE_COLORS.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {line.text}
                    </span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 7 }}>
                <div
                  style={{
                    flex: 1,
                    height: 36,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: 'rgba(244,63,94,0.14)',
                    border: '1px solid rgba(244,63,94,0.34)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <CloseSmallSvg size={12} color="#fb7185" />
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: '#fb7185' }}>Deny</span>
                </div>

                <div
                  style={{
                    position: 'relative',
                    flex: 1.45,
                    height: 36,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: '#f3f4f6',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    transform: `scale(${allowBtnScale.toFixed(4)})`,
                  }}
                >
                  <CheckSmallSvg size={13} color="#090b10" />
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 700, color: '#090b10' }}>Allow</span>

                  {allowTapOpacity > 0.01 ? (
                    <div
                      style={{
                        position: 'absolute',
                        left: '50%',
                        top: '50%',
                        width: 40,
                        height: 40,
                        marginLeft: -20,
                        marginTop: -20,
                        borderRadius: MOBILE_RADII.pill,
                        border: '2.5px solid #059669',
                        backgroundColor: 'rgba(16, 185, 129, 0.26)',
                        opacity: allowTapOpacity,
                        transform: `scale(${interpolate(allowTapP, [0, 1], [0.6, 1.5]).toFixed(3)})`,
                      }}
                    />
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Post-Approval Unboxed Completion + ChangedFilesStrip */}
      {resolvedOpacity > 0.01 ? (
        <div
          style={{
            opacity: resolvedOpacity,
            transform: `translate3d(0, ${resolvedY.toFixed(2)}px, 0)`,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignSelf: 'flex-start',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: 'rgba(34,197,94,0.16)',
              border: '1px solid rgba(34,197,94,0.38)',
            }}
          >
            <CheckSmallSvg size={12} color="#4ade80" />
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, fontWeight: 600, color: '#4ade80' }}>
              Allowed · edit_file applied
            </span>
          </div>

          <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12.8, lineHeight: 1.48, color: '#f4f4f5' }}>
            OAuth token rotation is now live in{' '}
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11.5, padding: '1px 5px', borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.09)', color: '#bfdbfe' }}>
              src/oauth.ts
            </span>{' '}
            and synced cleanly with Desktop (<span style={{ fontFamily: MOBILE_FONT.mono, color: '#4ade80' }}>38ms</span>).
          </div>

          <div
            style={{
              ...GLASS_CARD,
              padding: '9px 12px',
              borderRadius: 14,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11.5, fontWeight: 500, color: '#f8fafc' }}>
              1 changed file <span style={{ fontFamily: MOBILE_FONT.mono, color: '#4ade80', marginLeft: 4 }}>+14</span>{' '}
              <span style={{ fontFamily: MOBILE_FONT.mono, color: '#fb7185' }}>-2</span>
            </span>
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, color: '#60a5fa' }}>Diff ›</span>
          </div>
        </div>
      ) : null}
    </div>

    {/* V2-A Liquid Glass ThreadComposer */}
    <div style={{ padding: '6px 12px 10px' }}>
      <div
        style={{
          ...GLASS_PILL,
          borderRadius: MOBILE_RADII.pill,
          padding: '8px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, color: MOBILE_COLORS.textMuted }}>Message Kite…</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ padding: '3px 8px', borderRadius: MOBILE_RADII.pill, backgroundColor: 'rgba(255,255,255,0.08)', fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            Claude Code
          </span>
          <div style={{ width: 26, height: 26, borderRadius: MOBILE_RADII.pill, backgroundColor: '#f3f4f6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13, fontWeight: 700, color: '#090b10' }}>↑</span>
          </div>
        </div>
      </div>
    </div>
  </div>
);
