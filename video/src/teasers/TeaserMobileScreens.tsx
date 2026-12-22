import React from 'react';
import { interpolate } from 'remotion';
import {
  BrainSvg,
  ChevronDownSvg,
  ChevronLeftSvg,
  ChevronRightSvg,
  CompassSvg,
  DockAgentsIcon,
  DockChangesIcon,
  DockSettingsIcon,
  DockThreadsIcon,
  DockVoiceWaveIcon,
  GaugeSvg,
  MOBILE_COLORS,
  MOBILE_FONT,
  MOBILE_RADII,
  SearchSvg,
  ZapSvg,
} from '../components/mobile/mobileTheme';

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

const THREAD_ROWS = [
  {
    id: 'oauth-relay',
    title: 'OAuth Session Relay',
    meta: 'Antigravity · now',
    diff: { added: 14, removed: 2 },
    state: 'approval' as const,
    pillLabel: 'Approval',
  },
  {
    id: 'argos-voice',
    title: 'Argos Voice · Live Router',
    agentLabel: 'Argos',
    meta: 'kite-core · Claude · 2m',
    state: 'running' as const,
    pillLabel: 'Streaming',
  },
  {
    id: 'swarm-worktrees',
    title: 'worktree · parallel merge',
    meta: 'kite-core · Codex · 11m',
    state: 'idle' as const,
  },
  {
    id: 'rightdock-dom',
    title: 'RightDock · live inspector',
    meta: 'kite-core · Gemini · 38m',
    state: 'idle' as const,
  },
] as const;

const MOBILE_DIFF_LINES = [
  { oldNo: '84', newNo: '84', sign: ' ', text: 'export async function rotate(ev) {', kind: 'ctx' as const },
  { oldNo: '85', newNo: '', sign: '-', text: '  await session.write(ev.token);', kind: 'del' as const },
  { oldNo: '', newNo: '85', sign: '+', text: '  const key = signSession(ev);', kind: 'add' as const },
  { oldNo: '', newNo: '86', sign: '+', text: '  await relay.broadcast(key, 38);', kind: 'add' as const },
] as const;

/** Screen 1 inside the Kite Mobile Hero Chassis: Authentic Threads Feed + FloatingGlassTabBar. */
export const TeaserMobileThreadsView: React.FC<{
  localFrame: number;
  rowScale: number;
  rowTapP: number;
  rowTapOpacity: number;
}> = ({ localFrame, rowScale, rowTapP, rowTapOpacity }) => (
  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    {/* Header: Threads + Gauge + Desktop 38ms pill */}
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 16px 8px' }}>
      <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 22, fontWeight: 700, letterSpacing: '-0.03em', color: MOBILE_COLORS.textPrimary }}>
        Threads
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: MOBILE_RADII.control,
            backgroundColor: MOBILE_COLORS.surface,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <GaugeSvg size={14} color={MOBILE_COLORS.textPrimary} />
        </div>
        <div
          style={{
            height: 30,
            padding: '0 9px',
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.surfaceElevated,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.success }} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11, fontWeight: 500, color: MOBILE_COLORS.textPrimary }}>Desktop</span>
          <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, color: MOBILE_COLORS.textMuted }}>38ms</span>
          <span
            style={{
              padding: '1.5px 5px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: MOBILE_COLORS.accentMuted,
              border: `1px solid ${MOBILE_COLORS.accentBorder}`,
              fontFamily: MOBILE_FONT.mono,
              fontSize: 9,
              color: MOBILE_COLORS.accent,
            }}
          >
            +1 VPS
          </span>
        </div>
      </div>
    </div>

    {/* Search + Workspace pill */}
    <div style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '0 16px 8px' }}>
      <div
        style={{
          flex: 1,
          height: 33,
          padding: '0 11px',
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.fieldBg,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          display: 'flex',
          alignItems: 'center',
          gap: 7,
        }}
      >
        <SearchSvg size={13} color={MOBILE_COLORS.textMuted} />
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, color: MOBILE_COLORS.textMuted }}>Search threads…</span>
      </div>
      <div
        style={{
          height: 33,
          padding: '0 10px',
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.surfaceElevated,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        <span style={{ width: 5.5, height: 5.5, borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.accent }} />
        <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11, color: MOBILE_COLORS.textPrimary }}>kite-core</span>
        <ChevronDownSvg size={11} color={MOBILE_COLORS.textMuted} />
      </div>
    </div>

    {/* Segmented Filter */}
    <div style={{ padding: '0 16px 8px' }}>
      <div
        style={{
          height: 31,
          padding: 3,
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.surface,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          display: 'grid',
          gridTemplateColumns: '0.82fr 1.05fr 1.08fr 1.15fr',
          alignItems: 'center',
        }}
      >
        {[
          { label: 'All', active: true },
          { label: 'Agents', count: 2 },
          { label: 'Running', count: 1 },
          { label: 'Approval', count: 1, warn: true },
        ].map((s) => (
          <div
            key={s.label}
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: s.active ? MOBILE_COLORS.surfaceElevated : 'transparent',
              border: s.active ? `1px solid ${MOBILE_COLORS.glassBorder}` : '1px solid transparent',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: s.active ? 600 : 500, color: s.active ? MOBILE_COLORS.textPrimary : MOBILE_COLORS.textSecondary }}>
              {s.label}
            </span>
            {'count' in s ? (
              <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: s.warn ? MOBILE_COLORS.warning : MOBILE_COLORS.textMuted }}>
                {s.count}
              </span>
            ) : null}
          </div>
        ))}
      </div>
    </div>

    {/* WorkspaceIntelCard + Grouped Thread Rows */}
    <div style={{ position: 'relative', flex: 1, padding: '0 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          borderRadius: MOBILE_RADII.card,
          backgroundColor: MOBILE_COLORS.surface,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          padding: '7px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <ZapSvg size={11} color={MOBILE_COLORS.accent} />
          <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 500, color: MOBILE_COLORS.textPrimary }}>48.2k saved</span>
          <span style={{ padding: '1px 6px', borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.successSoft, fontFamily: MOBILE_FONT.sans, fontSize: 9.5, fontWeight: 600, color: MOBILE_COLORS.success }}>68%</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: MOBILE_FONT.sans, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            <CompassSvg size={10} color={MOBILE_COLORS.textSecondary} /> WIP 1/2
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontFamily: MOBILE_FONT.sans, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            <BrainSvg size={10} color={MOBILE_COLORS.textSecondary} /> 24 mem
          </span>
        </div>
        <ChevronRightSvg size={12} color={MOBILE_COLORS.textMuted} />
      </div>

      <div
        style={{
          borderRadius: MOBILE_RADII.xl,
          backgroundColor: MOBILE_COLORS.surface,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          borderTopColor: MOBILE_COLORS.bevelTop,
          overflow: 'hidden',
        }}
      >
        {THREAD_ROWS.map((row, idx) => {
          const isApproval = row.state === 'approval';
          const isRunning = row.state === 'running';
          const isFirst = idx === 0;
          return (
            <div
              key={row.id}
              style={{
                position: 'relative',
                backgroundColor: isApproval ? MOBILE_COLORS.warningSoft : isRunning ? MOBILE_COLORS.accentMuted : 'transparent',
                borderTop: idx === 0 ? 'none' : `1px solid ${MOBILE_COLORS.separator}`,
                padding: '11px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                transform: isFirst ? `scale(${rowScale.toFixed(4)})` : undefined,
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: MOBILE_RADII.pill,
                  backgroundColor: isApproval ? MOBILE_COLORS.warning : isRunning ? MOBILE_COLORS.accent : MOBILE_COLORS.textMuted,
                  opacity: row.state === 'idle' ? 0.45 : 1,
                  flexShrink: 0,
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13, fontWeight: 600, color: MOBILE_COLORS.textPrimary, marginBottom: 2 }}>
                  {row.title}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  {'agentLabel' in row ? (
                    <span style={{ padding: '1px 5px', borderRadius: 4, backgroundColor: MOBILE_COLORS.accentMuted, fontFamily: MOBILE_FONT.sans, fontSize: 9, fontWeight: 600, color: MOBILE_COLORS.accent }}>
                      {row.agentLabel}
                    </span>
                  ) : null}
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10, color: MOBILE_COLORS.textMuted }}>{row.meta}</span>
                  {'diff' in row ? (
                    <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.success }}>
                      +{row.diff.added} <span style={{ color: MOBILE_COLORS.danger }}>-{row.diff.removed}</span>
                    </span>
                  ) : null}
                </div>
              </div>
              {'pillLabel' in row ? (
                <span
                  style={{
                    padding: '2.5px 7px',
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: isApproval ? MOBILE_COLORS.warningSoft : MOBILE_COLORS.accentSoft,
                    border: `1px solid ${isApproval ? MOBILE_COLORS.warningBorder : MOBILE_COLORS.accentBorder}`,
                    fontFamily: MOBILE_FONT.sans,
                    fontSize: 10,
                    fontWeight: 500,
                    color: isApproval ? MOBILE_COLORS.warning : MOBILE_COLORS.accent,
                  }}
                >
                  {row.pillLabel}
                </span>
              ) : null}
              <ChevronRightSvg size={13} color={MOBILE_COLORS.textMuted} />

              {isFirst && rowTapOpacity > 0.01 ? (
                <div
                  style={{
                    position: 'absolute',
                    left: '58%',
                    top: '50%',
                    width: 36,
                    height: 36,
                    marginLeft: -18,
                    marginTop: -18,
                    borderRadius: MOBILE_RADII.pill,
                    border: '2px solid rgba(92,143,255,0.95)',
                    backgroundColor: 'rgba(92,143,255,0.22)',
                    opacity: rowTapOpacity,
                    transform: `scale(${interpolate(rowTapP, [0, 1], [0.6, 1.45]).toFixed(3)})`,
                  }}
                />
              ) : null}
            </div>
          );
        })}
      </div>

      {/* `+ New thread` FAB */}
      <div
        style={{
          position: 'absolute',
          right: 16,
          bottom: 10,
          height: 38,
          padding: '0 14px',
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.primaryHeroBg,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          boxShadow: '0 10px 24px -8px rgba(0,0,0,0.72)',
        }}
      >
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 15, fontWeight: 700, color: MOBILE_COLORS.primaryHeroInk }}>+</span>
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: MOBILE_COLORS.primaryHeroInk }}>New thread</span>
      </div>
    </div>

    {/* Split FloatingGlassTabBar + Detached Voice Orb */}
    <div style={{ padding: '6px 12px 10px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <div
        style={{
          flex: 1,
          height: 52,
          padding: 4,
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.chrome,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          borderTopColor: MOBILE_COLORS.bevelTop,
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          alignItems: 'center',
        }}
      >
        <div style={{ height: '100%', borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.activeTabSlotBg, border: `1px solid ${MOBILE_COLORS.activeTabSlotBorder}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <DockThreadsIcon size={17} color={MOBILE_COLORS.textPrimary} focused />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <DockAgentsIcon size={17} color={MOBILE_COLORS.textMuted} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <DockChangesIcon size={17} color={MOBILE_COLORS.textMuted} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <DockSettingsIcon size={17} color={MOBILE_COLORS.textMuted} />
        </div>
      </div>

      <div
        style={{
          width: 52,
          height: 52,
          borderRadius: MOBILE_RADII.pill,
          backgroundColor: MOBILE_COLORS.orbIdleBg,
          border: `1px solid ${MOBILE_COLORS.accentBorder}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <DockVoiceWaveIcon size={20} color="#93c5fd" phase={localFrame * 0.24} />
      </div>
    </div>
  </div>
);

/** Screen 2 inside the Kite Mobile Hero Chassis: Thread Detail + Amber ApprovalCard + Resolution. */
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
    {/* Header: `<` Back + OAuth Session Relay */}
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 14px 9px', borderBottom: `1px solid ${MOBILE_COLORS.shellSeam}` }}>
      <div
        style={{
          width: 30,
          height: 30,
          borderRadius: MOBILE_RADII.control,
          backgroundColor: MOBILE_COLORS.surface,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ChevronLeftSvg size={16} color={MOBILE_COLORS.textPrimary} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 14.5, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>
          OAuth Session Relay
        </div>
        <div style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, color: MOBILE_COLORS.textMuted }}>
          kite-core · Antigravity
        </div>
      </div>
    </div>

    {/* Thread Body */}
    <div style={{ flex: 1, padding: '12px 14px 8px', display: 'flex', flexDirection: 'column', gap: 11, overflow: 'hidden' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <div
          style={{
            maxWidth: '88%',
            padding: '8px 11px',
            borderRadius: MOBILE_RADII.card,
            backgroundColor: MOBILE_COLORS.userBubbleBg,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            fontFamily: MOBILE_FONT.sans,
            fontSize: 12,
            lineHeight: 1.4,
            color: MOBILE_COLORS.textPrimary,
          }}
        >
          Rotate OAuth tokens &amp; sync relay state to mobile.
        </div>
      </div>

      {/* Left-railed Work Trace (ZERO test-count strings!) */}
      <div style={{ borderLeft: `1.5px solid ${MOBILE_COLORS.strokeStrong}`, marginLeft: 5, paddingLeft: 10, display: 'flex', flexDirection: 'column', gap: 5.5 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: MOBILE_FONT.mono, fontSize: 10.5 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: MOBILE_COLORS.textPrimary }}>
            <FileCodeSmallSvg size={12} color={MOBILE_COLORS.textSecondary} /> Read src/oauth.ts
          </span>
          <span style={{ color: MOBILE_COLORS.textMuted }}>L80-96</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: MOBILE_FONT.mono, fontSize: 10.5 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: MOBILE_COLORS.textPrimary }}>
            <PencilSmallSvg size={12} color={MOBILE_COLORS.accent} /> Edited src/oauth.ts
          </span>
          <span style={{ color: MOBILE_COLORS.success, fontWeight: 600 }}>
            +14 <span style={{ color: MOBILE_COLORS.danger }}>-2</span>
          </span>
        </div>
      </div>

      {/* Amber ApprovalCard -> collapses cleanly after `✓ Allow` tap */}
      {approvalOpacity > 0.01 ? (
        <div style={{ maxHeight: approvalMaxH, opacity: approvalOpacity, overflow: 'hidden' }}>
          <div style={{ borderRadius: MOBILE_RADII.card, backgroundColor: MOBILE_COLORS.surfaceElevated, border: `1px solid ${MOBILE_COLORS.warningBorder}`, overflow: 'hidden' }}>
            <div style={{ height: 2, backgroundColor: MOBILE_COLORS.warning }} />
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 10px',
                backgroundColor: MOBILE_COLORS.warningSoft,
                borderBottom: `1px solid ${MOBILE_COLORS.glassBorder}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldAlertSvg size={14} color={MOBILE_COLORS.warning} />
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 9.5, fontWeight: 700, letterSpacing: '0.06em', color: MOBILE_COLORS.warning }}>
                  APPROVAL NEEDED
                </span>
              </div>
              <span style={{ padding: '2px 6px', borderRadius: 5, backgroundColor: MOBILE_COLORS.nestedCardBg, fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
                edit_file
              </span>
            </div>

            <div style={{ padding: '9px 10px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>
                Apply OAuth relay patch
              </span>

              <div style={{ borderRadius: 8, backgroundColor: MOBILE_COLORS.codeBg, border: `1px solid ${MOBILE_COLORS.stroke}`, padding: '4px 0' }}>
                {MOBILE_DIFF_LINES.map((line, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      padding: '1.5px 6px',
                      backgroundColor: line.kind === 'add' ? MOBILE_COLORS.diffAddBg : line.kind === 'del' ? MOBILE_COLORS.diffDelBg : 'transparent',
                      fontFamily: MOBILE_FONT.mono,
                      fontSize: 9.4,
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
                    borderRadius: MOBILE_RADII.control,
                    backgroundColor: MOBILE_COLORS.dangerSoft,
                    border: `1px solid ${MOBILE_COLORS.dangerBorder}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <CloseSmallSvg size={12} color={MOBILE_COLORS.danger} />
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: MOBILE_COLORS.danger }}>Deny</span>
                </div>

                <div
                  style={{
                    position: 'relative',
                    flex: 1.45,
                    height: 36,
                    borderRadius: MOBILE_RADII.control,
                    backgroundColor: MOBILE_COLORS.primaryHeroBg,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                    transform: `scale(${allowBtnScale.toFixed(4)})`,
                  }}
                >
                  <CheckSmallSvg size={13} color={MOBILE_COLORS.primaryHeroInk} />
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: MOBILE_COLORS.primaryHeroInk }}>Allow</span>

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
              padding: '4px 9px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: MOBILE_COLORS.successSoft,
              border: `1px solid ${MOBILE_COLORS.successBorder}`,
            }}
          >
            <CheckSmallSvg size={12} color={MOBILE_COLORS.success} />
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, fontWeight: 600, color: MOBILE_COLORS.success }}>
              Allowed · edit_file applied
            </span>
          </div>

          <div style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12.8, lineHeight: 1.48, color: MOBILE_COLORS.textPrimary }}>
            OAuth token rotation is now live in{' '}
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11.5, padding: '1px 5px', borderRadius: 4, backgroundColor: MOBILE_COLORS.nestedCardBg, color: '#bfdbfe' }}>
              src/oauth.ts
            </span>{' '}
            and synced cleanly with Desktop (<span style={{ fontFamily: MOBILE_FONT.mono, color: MOBILE_COLORS.success }}>38ms</span>).
          </div>

          <div
            style={{
              padding: '8px 11px',
              borderRadius: MOBILE_RADII.card,
              backgroundColor: MOBILE_COLORS.surfaceElevated,
              border: `1px solid ${MOBILE_COLORS.glassBorder}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 11.5, fontWeight: 500, color: MOBILE_COLORS.textPrimary }}>
              1 changed file <span style={{ fontFamily: MOBILE_FONT.mono, color: MOBILE_COLORS.success, marginLeft: 4 }}>+14</span>{' '}
              <span style={{ fontFamily: MOBILE_FONT.mono, color: MOBILE_COLORS.danger }}>-2</span>
            </span>
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, color: MOBILE_COLORS.accent }}>Diff ›</span>
          </div>
        </div>
      ) : null}
    </div>

    {/* Authentic ThreadComposer */}
    <div style={{ padding: '6px 12px 10px' }}>
      <div
        style={{
          borderRadius: MOBILE_RADII.sheet,
          backgroundColor: MOBILE_COLORS.composerBg,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          borderTopColor: MOBILE_COLORS.bevelTop,
          padding: '9px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, color: MOBILE_COLORS.textMuted }}>Message Kite…</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ padding: '3px 7px', borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.nestedCardBg, fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
            Claude 4
          </span>
          <div style={{ width: 26, height: 26, borderRadius: MOBILE_RADII.pill, backgroundColor: MOBILE_COLORS.primaryHeroBg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 13, fontWeight: 700, color: MOBILE_COLORS.primaryHeroInk }}>↑</span>
          </div>
        </div>
      </div>
    </div>
  </div>
);
