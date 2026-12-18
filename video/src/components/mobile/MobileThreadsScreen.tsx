import React from 'react';
import { interpolate, useCurrentFrame } from 'remotion';
import { KITE_MOTION } from '../../theme';
import {
  BrainSvg,
  ChevronDownSvg,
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
} from './mobileTheme';

export interface MobileThreadsScreenProps {
  /** Frame when the user taps the first thread (`Webhook Idempotency v2`) to push Thread Detail. */
  rowTapFrame: number;
}

interface ThreadRowSpec {
  id: string;
  title: string;
  agentLabel?: string;
  isArgos?: boolean;
  meta: string;
  diff?: { files: number; added: number; removed: number };
  state: 'approval' | 'running' | 'idle';
  pillLabel?: string;
}

const THREAD_ROWS: readonly ThreadRowSpec[] = [
  {
    id: 'webhook-idempotency',
    title: 'Webhook Idempotency v2',
    meta: 'Antigravity · now',
    diff: { files: 2, added: 14, removed: 2 },
    state: 'approval',
    pillLabel: 'Approval',
  },
  {
    id: 'la-manada-qa',
    title: 'La Manada · Checkout QA',
    agentLabel: 'Argos',
    isArgos: true,
    meta: 'kite-core · Claude · 2m',
    state: 'running',
    pillLabel: 'Streaming',
  },
  {
    id: 'acp-router',
    title: 'acp-router · zero drift',
    meta: 'kite-core · Codex · 14m',
    state: 'idle',
  },
  {
    id: 'kite-ctx-cache',
    title: 'kite-ctx · cache warm 94%',
    meta: 'kite-core · Gemini · 1h',
    state: 'idle',
  },
] as const;

interface FilterSegmentSpec {
  id: string;
  label: string;
  active?: boolean;
  count?: number;
  tone?: 'muted' | 'warning';
}

const FILTER_SEGMENTS: readonly FilterSegmentSpec[] = [
  { id: 'all', label: 'All', active: true },
  { id: 'agents', label: 'Agents', count: 2, tone: 'muted' },
  { id: 'running', label: 'Running', count: 1, tone: 'muted' },
  { id: 'approval', label: 'Approval', count: 1, tone: 'warning' },
] as const;

/**
 * Pixel-faithful Remotion reconstruction of Kite Mobile v0.6.9 `app/(tabs)/index.tsx`:
 *   - Transparent `ScreenHeader` (`Threads` + Quotas gauge button + `HostSwitcherPill` `Desktop · 38ms · +1 VPS`)
 *   - Pill `Search threads…` + `WorkspaceSelector` (`kite-core`)
 *   - 4-option `SlidingSegmentedControl` (`All | Agents 2 | Running 1 | Approval 1`)
 *   - Collapsed `WorkspaceIntelCard` (`48.2k saved · 68% · WIP 1/2 · 24 mem`)
 *   - Unified grouped glass list of `ThreadCard` rows (`rowFrameFirst`..`rowFrameLast`)
 *   - Floating `+ New thread` primaryHero pill FAB
 *   - Split `FloatingGlassTabBar` (4-tab glass capsule `Threads · Agents · Changes · Settings` + separate circular Voice Orb)
 */
export const MobileThreadsScreen: React.FC<MobileThreadsScreenProps> = ({ rowTapFrame }) => {
  const frame = useCurrentFrame();

  // Tactile row press + cobalt tap ring right before Stack slide_from_right push
  const tapProgress = interpolate(frame, [rowTapFrame - 10, rowTapFrame + 14], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const tapRingOpacity =
    frame >= rowTapFrame - 10 && frame <= rowTapFrame + 16
      ? interpolate(tapProgress, [0, 0.35, 0.72, 1], [0, 0.85, 0.55, 0])
      : 0;
  const tapRingScale = interpolate(tapProgress, [0, 0.45, 1], [0.6, 1.0, 1.45]);
  const firstRowScale = interpolate(
    frame,
    [rowTapFrame - 4, rowTapFrame, rowTapFrame + 7],
    [1, 0.985, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  return (
    <div
      style={{
        position: 'relative',
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
    >
      {/* 1. Transparent ScreenHeader (`Threads` + Gauge Icon + HostSwitcherPill) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 16px 8px',
          gap: 8,
        }}
      >
        <span
          style={{
            fontFamily: MOBILE_FONT.sans,
            fontSize: 23,
            fontWeight: 700,
            letterSpacing: '-0.03em',
            lineHeight: 1.15,
            color: MOBILE_COLORS.textPrimary,
          }}
        >
          Threads
        </span>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Quotas Gauge Icon Button (32x32 rounded-8 glassSurface) */}
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: MOBILE_RADII.control,
              backgroundColor: MOBILE_COLORS.surface,
              border: `1px solid ${MOBILE_COLORS.glassBorder}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxSizing: 'border-box',
            }}
          >
            <GaugeSvg size={15} color={MOBILE_COLORS.textPrimary} />
          </div>

          {/* HostSwitcherPill (`Desktop · 38ms · +1 VPS ▾`) */}
          <div
            style={{
              height: 32,
              padding: '0 9px',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: MOBILE_COLORS.surfaceElevated,
              border: `1px solid ${MOBILE_COLORS.glassBorder}`,
              borderTopColor: MOBILE_COLORS.bevelTop,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              boxSizing: 'border-box',
            }}
          >
            <span
              style={{
                width: 6.5,
                height: 6.5,
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.success,
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 11.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textPrimary,
                lineHeight: 1,
              }}
            >
              Desktop
            </span>
            <span
              style={{
                fontFamily: MOBILE_FONT.mono,
                fontSize: 10.5,
                color: MOBILE_COLORS.textMuted,
                fontVariantNumeric: 'tabular-nums',
                lineHeight: 1,
              }}
            >
              38ms
            </span>
            <span
              style={{
                padding: '2px 5px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.accentMuted,
                border: `1px solid ${MOBILE_COLORS.accentBorder}`,
                fontFamily: MOBILE_FONT.mono,
                fontSize: 9.5,
                fontWeight: 500,
                color: MOBILE_COLORS.accent,
                lineHeight: 1,
              }}
            >
              +1 VPS
            </span>
            <ChevronDownSvg size={12} color={MOBILE_COLORS.textMuted} />
          </div>
        </div>
      </div>

      {/* 2. Search Pill + WorkspaceSelector Pill */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 7,
          padding: '0 16px 8px',
        }}
      >
        <div
          style={{
            flex: 1,
            height: 34,
            padding: '0 11px',
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.fieldBg,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            boxSizing: 'border-box',
          }}
        >
          <SearchSvg size={13.5} color={MOBILE_COLORS.textMuted} />
          <span
            style={{
              fontFamily: MOBILE_FONT.sans,
              fontSize: 12.5,
              color: MOBILE_COLORS.textMuted,
              lineHeight: 1,
            }}
          >
            Search threads…
          </span>
        </div>

        {/* WorkspaceSelector variant="pill" */}
        <div
          style={{
            height: 34,
            padding: '0 10px',
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.surfaceElevated,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            boxSizing: 'border-box',
            flexShrink: 0,
          }}
        >
          <span
            style={{
              width: 5.5,
              height: 5.5,
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: MOBILE_COLORS.accent,
            }}
          />
          <span
            style={{
              fontFamily: MOBILE_FONT.mono,
              fontSize: 11.5,
              fontWeight: 500,
              color: MOBILE_COLORS.textPrimary,
              lineHeight: 1,
            }}
          >
            kite-core
          </span>
          <ChevronDownSvg size={12} color={MOBILE_COLORS.textMuted} />
        </div>
      </div>

      {/* 3. ThreadsFilterBar -> 4-option SlidingSegmentedControl (compact pill) */}
      <div style={{ padding: '0 16px 9px' }}>
        <div
          style={{
            height: 32,
            padding: 3,
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.surface,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'grid',
            gridTemplateColumns: '0.82fr 1.05fr 1.08fr 1.15fr',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          {FILTER_SEGMENTS.map((seg) => (
            <div
              key={seg.id}
              style={{
                height: '100%',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: seg.active ? MOBILE_COLORS.surfaceElevated : 'transparent',
                border: seg.active ? `1px solid ${MOBILE_COLORS.glassBorder}` : '1px solid transparent',
                borderTopColor: seg.active ? MOBILE_COLORS.bevelTop : 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 3,
                boxSizing: 'border-box',
              }}
            >
              <span
                style={{
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 11,
                  fontWeight: seg.active ? 600 : 500,
                  color: seg.active ? MOBILE_COLORS.textPrimary : MOBILE_COLORS.textSecondary,
                  letterSpacing: '-0.01em',
                  lineHeight: 1,
                }}
              >
                {seg.label}
              </span>
              {'count' in seg ? (
                <span
                  style={{
                    fontFamily: MOBILE_FONT.mono,
                    fontSize: 10,
                    fontWeight: 500,
                    color: seg.tone === 'warning' ? MOBILE_COLORS.warning : MOBILE_COLORS.textMuted,
                    fontVariantNumeric: 'tabular-nums',
                    lineHeight: 1,
                  }}
                >
                  {seg.count}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </div>

      {/* 4. Scrollable Content Area: WorkspaceIntelCard + Unified Grouped ThreadCard List */}
      <div
        style={{
          position: 'relative',
          flex: 1,
          padding: '0 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          overflow: 'hidden',
        }}
      >
        {/* Compact WorkspaceIntelCard (collapsed 1-row summary bar) */}
        <div
          style={{
            borderRadius: MOBILE_RADII.card,
            backgroundColor: MOBILE_COLORS.surface,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            padding: '8px 10px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', minWidth: 0 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ZapSvg size={11.5} color={MOBILE_COLORS.accent} />
              <span
                style={{
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 11,
                  fontWeight: 500,
                  color: MOBILE_COLORS.textPrimary,
                  whiteSpace: 'nowrap',
                }}
              >
                48.2k saved
              </span>
            </div>
            <span
              style={{
                padding: '1.5px 6px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.successSoft,
                fontFamily: MOBILE_FONT.sans,
                fontSize: 10,
                fontWeight: 600,
                color: MOBILE_COLORS.success,
              }}
            >
              68%
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '1.5px 6px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.nestedCardBg,
                fontFamily: MOBILE_FONT.sans,
                fontSize: 10,
                fontWeight: 500,
                color: MOBILE_COLORS.textSecondary,
                whiteSpace: 'nowrap',
              }}
            >
              <CompassSvg size={10} color={MOBILE_COLORS.textSecondary} />
              WIP 1/2
            </span>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
                padding: '1.5px 6px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.nestedCardBg,
                fontFamily: MOBILE_FONT.sans,
                fontSize: 10,
                fontWeight: 500,
                color: MOBILE_COLORS.textSecondary,
                whiteSpace: 'nowrap',
              }}
            >
              <BrainSvg size={10} color={MOBILE_COLORS.textSecondary} />
              24 mem
            </span>
          </div>
          <ChevronRightSvg size={13} color={MOBILE_COLORS.textMuted} />
        </div>

        {/* Unified Grouped ThreadCard Container (radii.xl = 16px, hairline dividers) */}
        <div
          style={{
            borderRadius: MOBILE_RADII.xl,
            backgroundColor: MOBILE_COLORS.surface,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {THREAD_ROWS.map((row, idx) => {
            const isApproval = row.state === 'approval';
            const isRunning = row.state === 'running';
            const rowBg = isApproval
              ? MOBILE_COLORS.warningSoft
              : isRunning
                ? MOBILE_COLORS.accentMuted
                : 'transparent';
            const rowTopBorder =
              idx === 0
                ? 'none'
                : isApproval
                  ? `1px solid ${MOBILE_COLORS.warningBorder}`
                  : isRunning
                    ? `1px solid ${MOBILE_COLORS.accentBorder}`
                    : 'none';
            const dotColor = isApproval
              ? MOBILE_COLORS.warning
              : isRunning
                ? MOBILE_COLORS.accent
                : MOBILE_COLORS.textMuted;
            const haloBg = isApproval
              ? MOBILE_COLORS.warningSoft
              : isRunning
                ? MOBILE_COLORS.accentSoft
                : 'transparent';
            const haloBorder = isApproval
              ? MOBILE_COLORS.warningBorder
              : isRunning
                ? MOBILE_COLORS.accentBorder
                : 'transparent';
            const isFirst = idx === 0;

            return (
              <div
                key={row.id}
                style={{
                  position: 'relative',
                  backgroundColor: rowBg,
                  borderTop: rowTopBorder,
                  transform: isFirst ? `scale(${firstRowScale.toFixed(4)})` : undefined,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    padding: '11px 12px',
                    gap: 10,
                  }}
                >
                  {/* Status Dot Slot */}
                  <div
                    style={{
                      width: 15,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {isApproval || isRunning ? (
                      <div
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: MOBILE_RADII.pill,
                          backgroundColor: haloBg,
                          border: `1px solid ${haloBorder}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          boxSizing: 'border-box',
                        }}
                      >
                        <span
                          style={{
                            width: 6.5,
                            height: 6.5,
                            borderRadius: MOBILE_RADII.pill,
                            backgroundColor: dotColor,
                          }}
                        />
                      </div>
                    ) : (
                      <span
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: MOBILE_RADII.pill,
                          backgroundColor: dotColor,
                          opacity: 0.42,
                        }}
                      />
                    )}
                  </div>

                  {/* Content Column: Title + Meta Row */}
                  <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <span
                      style={{
                        fontFamily: MOBILE_FONT.sans,
                        fontSize: 13.5,
                        fontWeight: isApproval || isRunning ? 600 : 500,
                        letterSpacing: '-0.015em',
                        color: MOBILE_COLORS.textPrimary,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        lineHeight: 1.25,
                      }}
                    >
                      {row.title}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'nowrap', minWidth: 0 }}>
                      {row.agentLabel ? (
                        <span
                          style={{
                            padding: '1px 5.5px',
                            borderRadius: MOBILE_RADII.sm,
                            backgroundColor: row.isArgos
                              ? MOBILE_COLORS.accentMuted
                              : MOBILE_COLORS.nestedCardBg,
                            border: `1px solid ${row.isArgos ? MOBILE_COLORS.accentBorder : MOBILE_COLORS.stroke}`,
                            fontFamily: MOBILE_FONT.sans,
                            fontSize: 9.5,
                            fontWeight: 600,
                            color: row.isArgos ? MOBILE_COLORS.accent : MOBILE_COLORS.textSecondary,
                            lineHeight: 1.25,
                            flexShrink: 0,
                          }}
                        >
                          {row.agentLabel}
                        </span>
                      ) : null}

                      <span
                        style={{
                          fontFamily: MOBILE_FONT.sans,
                          fontSize: 10.5,
                          color: MOBILE_COLORS.textMuted,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          lineHeight: 1.2,
                        }}
                      >
                        {row.meta}
                      </span>

                      {row.diff ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3.5,
                            padding: '1px 5.5px',
                            borderRadius: MOBILE_RADII.sm,
                            backgroundColor: MOBILE_COLORS.surfaceElevated,
                            border: `1px solid ${MOBILE_COLORS.strokeStrong}`,
                            fontFamily: MOBILE_FONT.mono,
                            fontSize: 9.5,
                            fontWeight: 500,
                            lineHeight: 1.25,
                            flexShrink: 0,
                          }}
                        >
                          <span style={{ color: MOBILE_COLORS.textPrimary }}>{row.diff.files}f</span>
                          <span style={{ color: MOBILE_COLORS.success }}>+{row.diff.added}</span>
                          <span style={{ color: MOBILE_COLORS.danger }}>-{row.diff.removed}</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Trailing StatusPill + ChevronRight */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {row.pillLabel ? (
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4.5,
                          padding: '3px 7.5px',
                          borderRadius: MOBILE_RADII.pill,
                          backgroundColor: isApproval
                            ? MOBILE_COLORS.warningSoft
                            : MOBILE_COLORS.accentSoft,
                          border: `1px solid ${isApproval ? MOBILE_COLORS.warningBorder : MOBILE_COLORS.accentBorder}`,
                        }}
                      >
                        <span
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: MOBILE_RADII.pill,
                            backgroundColor: isApproval ? MOBILE_COLORS.warning : MOBILE_COLORS.accent,
                          }}
                        />
                        <span
                          style={{
                            fontFamily: MOBILE_FONT.sans,
                            fontSize: 10.5,
                            fontWeight: 500,
                            color: isApproval ? MOBILE_COLORS.warning : MOBILE_COLORS.accent,
                            lineHeight: 1.1,
                          }}
                        >
                          {row.pillLabel}
                        </span>
                      </div>
                    ) : null}
                    <ChevronRightSvg
                      size={14}
                      color={isApproval || isRunning ? MOBILE_COLORS.textSecondary : MOBILE_COLORS.textMuted}
                    />
                  </div>
                </div>

                {/* Hairline divider (marginLeft: 38 matching real ThreadCard) */}
                {idx < THREAD_ROWS.length - 1 && !isApproval ? (
                  <div
                    style={{
                      height: 1,
                      marginLeft: 37,
                      backgroundColor: MOBILE_COLORS.separator,
                    }}
                  />
                ) : null}

                {/* Subtle Tap Ring on first row before pushing Thread Detail */}
                {isFirst && tapRingOpacity > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      left: '58%',
                      top: '50%',
                      width: 38,
                      height: 38,
                      marginLeft: -19,
                      marginTop: -19,
                      borderRadius: MOBILE_RADII.pill,
                      border: '2px solid rgba(92, 143, 255, 0.92)',
                      backgroundColor: 'rgba(92, 143, 255, 0.22)',
                      opacity: tapRingOpacity,
                      transform: `scale(${tapRingScale.toFixed(3)})`,
                      pointerEvents: 'none',
                    }}
                  />
                ) : null}
              </div>
            );
          })}
        </div>

        {/* Floating Action Button (`+ New thread` primaryHero pill, bottom-right) */}
        <div
          style={{
            position: 'absolute',
            right: 16,
            bottom: 10,
            height: 40,
            padding: '0 14px',
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.primaryHeroBg,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            boxShadow: '0 10px 26px -8px rgba(0, 0, 0, 0.72)',
          }}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke={MOBILE_COLORS.primaryHeroInk} strokeWidth={2.4} strokeLinecap="round">
            <line x1={12} y1={5} x2={12} y2={19} />
            <line x1={5} y1={12} x2={19} y2={12} />
          </svg>
          <span
            style={{
              fontFamily: MOBILE_FONT.sans,
              fontSize: 12.5,
              fontWeight: 600,
              color: MOBILE_COLORS.primaryHeroInk,
              letterSpacing: '-0.01em',
              lineHeight: 1,
            }}
          >
            New thread
          </span>
        </div>
      </div>

      {/* 5. REAL Split FloatingGlassTabBar (4-tab glass capsule + detached circular Voice Orb) */}
      <div
        style={{
          padding: '6px 12px 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {/* Left: 4-tab glass pill capsule (`Threads · Agents · Changes · Settings`) */}
        <div
          style={{
            flex: 1,
            height: 54,
            padding: 4,
            borderRadius: MOBILE_RADII.pill,
            backgroundColor: MOBILE_COLORS.chrome,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: 2,
            boxSizing: 'border-box',
          }}
        >
          {/* Tab 1: Threads (Active with pill slot + amber badge `1`) */}
          <div
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              backgroundColor: MOBILE_COLORS.activeTabSlotBg,
              border: `1px solid ${MOBILE_COLORS.activeTabSlotBorder}`,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2.5,
              boxSizing: 'border-box',
            }}
          >
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <DockThreadsIcon size={17} color={MOBILE_COLORS.accent} focused />
              <span
                style={{
                  position: 'absolute',
                  top: -4,
                  right: -9,
                  minWidth: 14,
                  height: 14,
                  padding: '0 3px',
                  borderRadius: MOBILE_RADII.pill,
                  backgroundColor: MOBILE_COLORS.warning,
                  color: MOBILE_COLORS.warningInk,
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 9,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxSizing: 'border-box',
                  lineHeight: 1,
                }}
              >
                1
              </span>
            </div>
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 9.5,
                fontWeight: 600,
                color: MOBILE_COLORS.textPrimary,
                lineHeight: 1.1,
              }}
            >
              Threads
            </span>
          </div>

          {/* Tab 2: Agents */}
          <div
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2.5,
            }}
          >
            <DockAgentsIcon size={17} color={MOBILE_COLORS.textMuted} />
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 9.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textMuted,
                lineHeight: 1.1,
              }}
            >
              Agents
            </span>
          </div>

          {/* Tab 3: Changes */}
          <div
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2.5,
            }}
          >
            <DockChangesIcon size={17} color={MOBILE_COLORS.textMuted} />
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 9.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textMuted,
                lineHeight: 1.1,
              }}
            >
              Changes
            </span>
          </div>

          {/* Tab 4: Settings */}
          <div
            style={{
              height: '100%',
              borderRadius: MOBILE_RADII.pill,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 2.5,
            }}
          >
            <DockSettingsIcon size={17} color={MOBILE_COLORS.textMuted} />
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 9.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textMuted,
                lineHeight: 1.1,
              }}
            >
              Settings
            </span>
          </div>
        </div>

        {/* Right: Detached Circular Voice Orb (54x54) */}
        <div
          style={{
            position: 'relative',
            width: 54,
            height: 54,
            borderRadius: MOBILE_RADII.pill,
            background: `radial-gradient(circle at 35% 26%, rgba(92, 143, 255, 0.28) 0%, rgba(92, 143, 255, 0.08) 62%, ${MOBILE_COLORS.orbIdleBg} 100%)`,
            border: `1px solid ${MOBILE_COLORS.accentBorder}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            boxSizing: 'border-box',
          }}
        >
          <DockVoiceWaveIcon size={21} color={MOBILE_COLORS.accent} phase={frame * 0.12} />
        </div>
      </div>
    </div>
  );
};
