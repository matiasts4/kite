import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION } from '../../theme';
import {
  ChevronDownSvg,
  ChevronLeftSvg,
  ChevronRightSvg,
  MOBILE_COLORS,
  MOBILE_FONT,
  MOBILE_RADII,
} from './mobileTheme';

export interface MobileThreadDetailScreenProps {
  /** Global local frame when the user taps `✓ Allow` inside `ApprovalCard`. */
  approveTapFrame: number;
  /** Frame when Thread Detail becomes visible (starts work-log reveal). */
  enterFrame: number;
}

const WORK_STEPS = [
  {
    id: 'read',
    verb: 'Read',
    target: 'src/runtime.ts',
    meta: 'L138-154',
    kind: 'file' as const,
    revealOffset: 8,
  },
  {
    id: 'edit',
    verb: 'Edited',
    target: 'src/runtime.ts',
    added: 14,
    removed: 2,
    kind: 'edit' as const,
    revealOffset: 34,
  },
  {
    id: 'test',
    verb: 'Ran',
    target: 'vitest run · 48/48 passed',
    meta: '1.4s',
    kind: 'cmd' as const,
    revealOffset: 62,
  },
] as const;

const DIFF_LINES = [
  { oldNo: '141', newNo: '141', sign: ' ', text: 'export async function handleHook(ev) {', kind: 'ctx' as const },
  { oldNo: '142', newNo: '', sign: '-', text: '  await queue.enqueue(ev);', kind: 'del' as const },
  { oldNo: '', newNo: '142', sign: '+', text: '  const key = makeIdempotencyKey(ev);', kind: 'add' as const },
  { oldNo: '', newNo: '143', sign: '+', text: '  await queue.dedupe(key, ev);', kind: 'add' as const },
  { oldNo: '143', newNo: '144', sign: ' ', text: '  return { status: "accepted" };', kind: 'ctx' as const },
] as const;

const ShieldAlertSvg: React.FC<{ size?: number; color: string }> = ({ size = 16, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <line x1={12} y1={8} x2={12} y2={12} />
    <line x1={12} y1={16} x2={12.01} y2={16} />
  </svg>
);

const ShieldCheckSvg: React.FC<{ size?: number; color: string }> = ({ size = 13.5, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const FileCodeSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <path d="m10 13-2 2 2 2" />
    <path d="m14 17 2-2-2-2" />
  </svg>
);

const TerminalSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="4 17 10 11 4 5" />
    <line x1={12} y1={19} x2={20} y2={19} />
  </svg>
);

const PencilSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const CloseSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 13, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round">
    <line x1={18} y1={6} x2={6} y2={18} />
    <line x1={6} y1={6} x2={18} y2={18} />
  </svg>
);

const CheckSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 14, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const MicSmallSvg: React.FC<{ size?: number; color: string }> = ({ size = 15, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1={12} y1={19} x2={12} y2={22} />
  </svg>
);

const ArrowUpSvg: React.FC<{ size?: number; color: string }> = ({ size = 15, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <line x1={12} y1={19} x2={12} y2={5} />
    <polyline points="5 12 12 5 19 12" />
  </svg>
);

const CopyMicroSvg: React.FC<{ size?: number; color: string }> = ({ size = 11.5, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <rect x={9} y={9} width={13} height={13} rx={2} />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);

const ShareMicroSvg: React.FC<{ size?: number; color: string }> = ({ size = 11.5, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <circle cx={18} cy={5} r={3} />
    <circle cx={6} cy={12} r={3} />
    <circle cx={18} cy={19} r={3} />
    <line x1={8.59} y1={13.51} x2={15.42} y2={17.49} />
    <line x1={15.41} y1={6.51} x2={8.59} y2={10.49} />
  </svg>
);

const VolumeMicroSvg: React.FC<{ size?: number; color: string }> = ({ size = 11.5, color }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
  </svg>
);

/**
 * Pixel-faithful Remotion reconstruction of Kite Mobile v0.6.9 `app/thread/[id].tsx`:
 *   - Transparent `ScreenHeader` (`borderBottom`, `<` 32x32 Back button, `Webhook Idempotency v2`)
 *   - Right-aligned user bubble (`userBubbleBg`, `borderRadius: 12`, `maxWidth: 88%`)
 *   - Left-railed `ChatWorkGroup` (`3 actions · 8s ▾`, progressive trace items)
 *   - Real `ApprovalCard` (`2px` amber hairline, `warningSoft` header strip, shield badge,
 *     `APPROVAL NEEDED` pill, `edit_file` pill, dual-line-number `DiffViewer`, `✕ Deny` + `✓ Allow`
 *     with tactile tap ring at `approveTapFrame`, and ghost row `Allow session · Always allow · Deny & stop`)
 *   - Smooth post-approval resolution into unboxed clean assistant completion text + `Copy · Share · Speak`
 *     row + docked `ChangedFilesStrip` (`1 changed file  +14  -2  [Diff ›]`)
 *   - Real `<ThreadComposer />` replacing the bottom tab bar (`borderRadius: 20`, `"Message Kite…"`,
 *     `+` attach, provider logo + `Gemini 4` model pill, shield permissions circle, `Mic` + `Send`)
 */
export const MobileThreadDetailScreen: React.FC<MobileThreadDetailScreenProps> = ({
  approveTapFrame,
  enterFrame,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Tap ring & press detent on `✓ Allow` button at `approveTapFrame`
  const tapProgress = interpolate(frame, [approveTapFrame - 12, approveTapFrame + 16], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const tapRingOpacity =
    frame >= approveTapFrame - 12 && frame <= approveTapFrame + 18
      ? interpolate(tapProgress, [0, 0.3, 0.7, 1], [0, 0.92, 0.58, 0])
      : 0;
  const tapRingScale = interpolate(tapProgress, [0, 0.45, 1], [0.62, 1.0, 1.48]);
  const allowBtnScale = interpolate(
    frame,
    [approveTapFrame - 4, approveTapFrame, approveTapFrame + 8],
    [1, 0.95, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  // Smooth transition from ApprovalCard -> Resolved Assistant Reply + ChangedFilesStrip
  const resolvedFrame = approveTapFrame + 4;
  const resolveSpring =
    frame >= resolvedFrame
      ? spring({
          frame: frame - resolvedFrame,
          fps,
          config: KITE_MOTION.glide,
        })
      : 0;
  const resolveProgress = Math.max(0, Math.min(1, resolveSpring));

  const approvalCardOpacity = interpolate(resolveProgress, [0, 0.55], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const approvalCardMaxH = interpolate(resolveProgress, [0, 0.72], [320, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const resolvedReplyOpacity = interpolate(resolveProgress, [0.35, 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const resolvedReplyY = interpolate(resolveProgress, [0.35, 1], [10, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const changedStripOpacity = interpolate(resolveProgress, [0.42, 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const changedStripY = interpolate(resolveProgress, [0.42, 1], [8, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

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
      {/* 1. Transparent ScreenHeader with borderBottom (`<` Back + `Webhook Idempotency v2`) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '6px 14px 9px',
          borderBottom: `1px solid ${MOBILE_COLORS.shellSeam}`,
          flexShrink: 0,
        }}
      >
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
            flexShrink: 0,
            boxSizing: 'border-box',
          }}
        >
          <ChevronLeftSvg size={18} color={MOBILE_COLORS.textPrimary} />
        </div>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span
            style={{
              fontFamily: MOBILE_FONT.sans,
              fontSize: 15.5,
              fontWeight: 600,
              letterSpacing: '-0.02em',
              color: MOBILE_COLORS.textPrimary,
              lineHeight: 1.2,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            Webhook Idempotency v2
          </span>
          <span
            style={{
              fontFamily: MOBILE_FONT.mono,
              fontSize: 10.5,
              color: MOBILE_COLORS.textMuted,
              lineHeight: 1.15,
            }}
          >
            kite-core · Antigravity
          </span>
        </div>
      </div>

      {/* 2. Scrollable Transcript Area */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          padding: '12px 14px 8px',
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
          overflow: 'hidden',
        }}
      >
        {/* User Prompt Bubble (right-aligned, userBubbleBg, borderRadius: 12) */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <div
            style={{
              maxWidth: '88%',
              padding: '9px 12px',
              borderRadius: MOBILE_RADII.card,
              backgroundColor: MOBILE_COLORS.userBubbleBg,
              border: `1px solid ${MOBILE_COLORS.glassBorder}`,
              borderTopColor: MOBILE_COLORS.bevelTop,
            }}
          >
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 12.5,
                lineHeight: 1.42,
                color: MOBILE_COLORS.textPrimary,
              }}
            >
              Dedupe retries in <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11.5, color: '#bfdbfe' }}>src/runtime.ts</span> and verify the webhook suite passes.
            </span>
          </div>
        </div>

        {/* Left-Railed ChatWorkGroup (`3 actions · 8s ▾`) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 11.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textSecondary,
                letterSpacing: '-0.01em',
              }}
            >
              Worked for 8s · 3 actions
            </span>
            <ChevronDownSvg size={12} color={MOBILE_COLORS.textMuted} />
          </div>

          <div
            style={{
              borderLeft: `1.5px solid ${MOBILE_COLORS.strokeStrong}`,
              marginLeft: 5,
              paddingLeft: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {WORK_STEPS.map((step) => {
              const stepReveal = interpolate(
                frame,
                [enterFrame + step.revealOffset, enterFrame + step.revealOffset + 14],
                [0, 1],
                { easing: KITE_MOTION.easeCinematic, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
              );
              return (
                <div
                  key={step.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    opacity: stepReveal,
                    transform: `translate3d(0, ${interpolate(stepReveal, [0, 1], [5, 0]).toFixed(2)}px, 0)`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6.5, minWidth: 0, flex: 1 }}>
                    <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                      {step.kind === 'file' ? (
                        <FileCodeSvg size={12.5} color={MOBILE_COLORS.textSecondary} />
                      ) : step.kind === 'edit' ? (
                        <PencilSmallSvg size={12.5} color={MOBILE_COLORS.accent} />
                      ) : (
                        <TerminalSmallSvg size={12.5} color={MOBILE_COLORS.success} />
                      )}
                    </div>
                    <span
                      style={{
                        fontFamily: MOBILE_FONT.sans,
                        fontSize: 11.5,
                        color: MOBILE_COLORS.textPrimary,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      <span style={{ fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>{step.verb}</span>{' '}
                      <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11 }}>{step.target}</span>
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    {'added' in step ? (
                      <>
                        <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, fontWeight: 600, color: MOBILE_COLORS.success }}>
                          +{step.added}
                        </span>
                        <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, fontWeight: 600, color: MOBILE_COLORS.danger }}>
                          -{step.removed}
                        </span>
                      </>
                    ) : (
                      <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10, color: MOBILE_COLORS.textMuted }}>
                        {step.meta}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 3A. REAL ApprovalCard (visible before approveTapFrame, collapses smoothly after tap) */}
        {approvalCardOpacity > 0.01 ? (
          <div
            style={{
              maxHeight: approvalCardMaxH,
              opacity: approvalCardOpacity,
              overflow: 'hidden',
              flexShrink: 0,
            }}
          >
            <div
              style={{
                borderRadius: MOBILE_RADII.card,
                backgroundColor: MOBILE_COLORS.surfaceElevated,
                border: `1px solid ${MOBILE_COLORS.warningBorder}`,
                overflow: 'hidden',
              }}
            >
              {/* 2px Amber Top Hairline */}
              <div style={{ height: 2, width: '100%', backgroundColor: MOBILE_COLORS.warning }} />

              {/* warningSoft Header Strip */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '8px 11px',
                  backgroundColor: MOBILE_COLORS.warningSoft,
                  borderBottom: `1px solid ${MOBILE_COLORS.glassBorder}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <div
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: MOBILE_RADII.control,
                      backgroundColor: MOBILE_COLORS.surfaceElevated,
                      border: `1px solid ${MOBILE_COLORS.warningBorder}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <ShieldAlertSvg size={15} color={MOBILE_COLORS.warning} />
                  </div>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4.5,
                      padding: '3px 7px',
                      borderRadius: MOBILE_RADII.pill,
                      backgroundColor: MOBILE_COLORS.surfaceElevated,
                      border: `1px solid ${MOBILE_COLORS.warningBorder}`,
                    }}
                  >
                    <span
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: MOBILE_RADII.pill,
                        backgroundColor: MOBILE_COLORS.warning,
                      }}
                    />
                    <span
                      style={{
                        fontFamily: MOBILE_FONT.sans,
                        fontSize: 9.5,
                        fontWeight: 700,
                        letterSpacing: '0.07em',
                        color: MOBILE_COLORS.warning,
                        lineHeight: 1,
                      }}
                    >
                      APPROVAL NEEDED
                    </span>
                  </div>
                </div>

                {/* toolPill (`edit_file`) */}
                <div
                  style={{
                    padding: '2.5px 7px',
                    borderRadius: MOBILE_RADII.sm,
                    backgroundColor: MOBILE_COLORS.nestedCardBg,
                    border: `1px solid ${MOBILE_COLORS.glassBorder}`,
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      fontFamily: MOBILE_FONT.mono,
                      fontSize: 10,
                      fontWeight: 500,
                      color: MOBILE_COLORS.textSecondary,
                      lineHeight: 1,
                    }}
                  >
                    edit_file
                  </span>
                </div>
              </div>

              {/* ApprovalCard Body */}
              <div style={{ padding: '10px 11px 10px', display: 'flex', flexDirection: 'column', gap: 8.5 }}>
                <span
                  style={{
                    fontFamily: MOBILE_FONT.sans,
                    fontSize: 13.5,
                    fontWeight: 600,
                    letterSpacing: '-0.015em',
                    color: MOBILE_COLORS.textPrimary,
                    lineHeight: 1.25,
                  }}
                >
                  Apply idempotency dedupe patch
                </span>

                {/* Dual-Line-Number DiffViewer inside codeBg */}
                <div
                  style={{
                    borderRadius: MOBILE_RADII.control,
                    backgroundColor: MOBILE_COLORS.codeBg,
                    border: `1px solid ${MOBILE_COLORS.stroke}`,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      padding: '4px 8px',
                      borderBottom: `1px solid ${MOBILE_COLORS.separator}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textSecondary }}>
                      src/runtime.ts
                    </span>
                    <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 9.5, color: MOBILE_COLORS.textMuted }}>
                      @@ -141,3 +141,4 @@
                    </span>
                  </div>
                  <div style={{ padding: '4px 0' }}>
                    {DIFF_LINES.map((line, i) => {
                      const bg =
                        line.kind === 'add'
                          ? MOBILE_COLORS.diffAddBg
                          : line.kind === 'del'
                            ? MOBILE_COLORS.diffDelBg
                            : 'transparent';
                      const textColor =
                        line.kind === 'add'
                          ? '#86efac'
                          : line.kind === 'del'
                            ? '#fca5a5'
                            : MOBILE_COLORS.textSecondary;
                      return (
                        <div
                          key={i}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            backgroundColor: bg,
                            padding: '1.5px 6px',
                            fontFamily: MOBILE_FONT.mono,
                            fontSize: 9.8,
                            lineHeight: 1.38,
                          }}
                        >
                          <span style={{ width: 22, textAlign: 'right', color: MOBILE_COLORS.textMuted, paddingRight: 4, flexShrink: 0 }}>
                            {line.oldNo}
                          </span>
                          <span style={{ width: 22, textAlign: 'right', color: MOBILE_COLORS.textMuted, paddingRight: 6, flexShrink: 0 }}>
                            {line.newNo}
                          </span>
                          <span style={{ width: 10, color: textColor, fontWeight: 700, flexShrink: 0 }}>
                            {line.sign}
                          </span>
                          <span
                            style={{
                              color: textColor,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {line.text}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Primary CTA Row (`✕ Deny` flex:1 + `✓ Allow` flex:1.45) */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 1 }}>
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
                      boxSizing: 'border-box',
                    }}
                  >
                    <CloseSmallSvg size={13} color={MOBILE_COLORS.danger} />
                    <span
                      style={{
                        fontFamily: MOBILE_FONT.sans,
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: MOBILE_COLORS.danger,
                        lineHeight: 1,
                      }}
                    >
                      Deny
                    </span>
                  </div>

                  {/* PrimaryHero `✓ Allow` button + Tap Ring */}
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
                      boxSizing: 'border-box',
                      transform: `scale(${allowBtnScale.toFixed(4)})`,
                    }}
                  >
                    <CheckSmallSvg size={14} color={MOBILE_COLORS.primaryHeroInk} />
                    <span
                      style={{
                        fontFamily: MOBILE_FONT.sans,
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: MOBILE_COLORS.primaryHeroInk,
                        lineHeight: 1,
                      }}
                    >
                      Allow
                    </span>

                    {tapRingOpacity > 0.005 ? (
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
                          backgroundColor: 'rgba(16, 185, 129, 0.24)',
                          opacity: tapRingOpacity,
                          transform: `scale(${tapRingScale.toFixed(3)})`,
                          pointerEvents: 'none',
                        }}
                      />
                    ) : null}
                  </div>
                </div>

                {/* Secondary Ghost Action Row (`Allow session · Always allow · Deny & stop`) */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingTop: 2,
                  }}
                >
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>
                    Allow session
                  </span>
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 500, color: MOBILE_COLORS.textSecondary }}>
                    Always allow
                  </span>
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 500, color: MOBILE_COLORS.danger }}>
                    Deny &amp; stop
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* 3B. Post-Approval Unboxed Clean Assistant Completion Message (real ThreadItemRow pattern) */}
        {resolvedReplyOpacity > 0.01 ? (
          <div
            style={{
              opacity: resolvedReplyOpacity,
              transform: `translate3d(0, ${resolvedReplyY.toFixed(2)}px, 0)`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {/* Compact inline approved confirmation badge */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                alignSelf: 'flex-start',
                gap: 6,
                padding: '4px 9px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.successSoft,
                border: `1px solid ${MOBILE_COLORS.successBorder}`,
              }}
            >
              <CheckSmallSvg size={12} color={MOBILE_COLORS.success} />
              <span
                style={{
                  fontFamily: MOBILE_FONT.mono,
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: MOBILE_COLORS.success,
                  lineHeight: 1,
                }}
              >
                Allowed · edit_file applied
              </span>
            </div>

            {/* Unboxed Assistant Markdown Response directly over atmospheric canvas */}
            <div
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 13.2,
                lineHeight: 1.5,
                color: MOBILE_COLORS.textPrimary,
                letterSpacing: '-0.005em',
              }}
            >
              Idempotency deduplication is live in{' '}
              <span
                style={{
                  fontFamily: MOBILE_FONT.mono,
                  fontSize: 11.8,
                  padding: '1px 5px',
                  borderRadius: 4,
                  backgroundColor: MOBILE_COLORS.nestedCardBg,
                  color: '#bfdbfe',
                }}
              >
                src/runtime.ts
              </span>
              . Re-ran the webhook test suite — all{' '}
              <span style={{ fontWeight: 600, color: MOBILE_COLORS.success }}>48/48 tests pass</span>{' '}
              with zero duplicate deliveries.
            </div>

            <div
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 12.6,
                lineHeight: 1.48,
                color: MOBILE_COLORS.textSecondary,
              }}
            >
              Synced across Desktop and Ubuntu VPS (
              <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11.4, color: MOBILE_COLORS.textPrimary }}>
                38ms
              </span>{' '}
              RTT). Ready to merge whenever you are.
            </div>

            {/* Subtle Assistant Action Footer (`Copy · Share · Speak`) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, paddingTop: 2 }}>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <CopyMicroSvg size={11.5} color={MOBILE_COLORS.textMuted} />
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, color: MOBILE_COLORS.textMuted }}>
                  Copy
                </span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ShareMicroSvg size={11.5} color={MOBILE_COLORS.textMuted} />
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, color: MOBILE_COLORS.textMuted }}>
                  Share
                </span>
              </div>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <VolumeMicroSvg size={11.5} color={MOBILE_COLORS.textMuted} />
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, color: MOBILE_COLORS.textMuted }}>
                  Speak
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* 4. REAL ChangedFilesStrip docked above ThreadComposer (appears after approval) */}
      {changedStripOpacity > 0.01 ? (
        <div
          style={{
            margin: '0 14px 6px',
            padding: '7px 10px',
            borderRadius: MOBILE_RADII.card,
            backgroundColor: MOBILE_COLORS.surface,
            border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            borderTopColor: MOBILE_COLORS.bevelTop,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            opacity: changedStripOpacity,
            transform: `translate3d(0, ${changedStripY.toFixed(2)}px, 0)`,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <FileCodeSvg size={13} color={MOBILE_COLORS.textSecondary} />
            <span
              style={{
                fontFamily: MOBILE_FONT.sans,
                fontSize: 11.5,
                fontWeight: 500,
                color: MOBILE_COLORS.textPrimary,
              }}
            >
              1 changed file
            </span>
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11, fontWeight: 600, color: MOBILE_COLORS.success }}>
              +14
            </span>
            <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 11, fontWeight: 600, color: MOBILE_COLORS.danger }}>
              -2
            </span>
          </div>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: '3px 7px',
              borderRadius: MOBILE_RADII.sm,
              backgroundColor: MOBILE_COLORS.nestedCardBg,
              border: `1px solid ${MOBILE_COLORS.glassBorder}`,
            }}
          >
            <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10.5, fontWeight: 500, color: MOBILE_COLORS.textPrimary }}>
              Diff
            </span>
            <ChevronRightSvg size={11} color={MOBILE_COLORS.textSecondary} />
          </div>
        </div>
      ) : null}

      {/* 5. REAL ThreadComposer (replaces FloatingGlassTabBar inside Stack `/thread/[id]`) */}
      <div
        style={{
          margin: '0 12px 10px',
          padding: '10px 11px 9px',
          borderRadius: MOBILE_RADII.sheet,
          backgroundColor: MOBILE_COLORS.composerBg,
          border: `1px solid ${MOBILE_COLORS.glassBorder}`,
          borderTopColor: MOBILE_COLORS.bevelTop,
          display: 'flex',
          flexDirection: 'column',
          gap: 9,
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontFamily: MOBILE_FONT.sans,
            fontSize: 13,
            color: MOBILE_COLORS.textMuted,
            lineHeight: 1.3,
            paddingLeft: 2,
          }}
        >
          Message Kite…
        </span>

        {/* Bottom Toolbar Row: [+][Model Pill][Shield Mode] ... [Mic][Send] */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5.5, minWidth: 0 }}>
            {/* + Attach Circle */}
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.nestedCardBg,
                border: `1px solid ${MOBILE_COLORS.glassBorder}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxSizing: 'border-box',
              }}
            >
              <svg width={13.5} height={13.5} viewBox="0 0 24 24" fill="none" stroke={MOBILE_COLORS.textSecondary} strokeWidth={2.1} strokeLinecap="round">
                <line x1={12} y1={5} x2={12} y2={19} />
                <line x1={5} y1={12} x2={19} y2={12} />
              </svg>
            </div>

            {/* Model Pill (`ProviderLogo` + `Gemini 4` + chevron) */}
            <div
              style={{
                height: 28,
                padding: '0 9px 0 7px',
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.nestedCardBg,
                border: `1px solid ${MOBILE_COLORS.glassBorder}`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5.5,
                boxSizing: 'border-box',
              }}
            >
              <Img
                src={staticFile('brand/logos/agent-antigravity.png')}
                style={{ width: 14, height: 14, objectFit: 'contain', flexShrink: 0 }}
              />
              <span
                style={{
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 11,
                  fontWeight: 500,
                  color: MOBILE_COLORS.textPrimary,
                  lineHeight: 1,
                }}
              >
                Antigravity
              </span>
              <ChevronDownSvg size={11.5} color={MOBILE_COLORS.textMuted} />
            </div>

            {/* Mode Shield Icon Button with effort dot badge */}
            <div
              style={{
                position: 'relative',
                width: 28,
                height: 28,
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.accentMuted,
                border: `1px solid ${MOBILE_COLORS.accentBorder}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                boxSizing: 'border-box',
              }}
            >
              <ShieldCheckSvg size={13.5} color={MOBILE_COLORS.accent} />
              <span
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  width: 5,
                  height: 5,
                  borderRadius: MOBILE_RADII.pill,
                  backgroundColor: MOBILE_COLORS.accent,
                }}
              />
            </div>
          </div>

          {/* Right Actions: Mic + Send */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.nestedCardBg,
                border: `1px solid ${MOBILE_COLORS.glassBorder}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxSizing: 'border-box',
              }}
            >
              <MicSmallSvg size={14.5} color={MOBILE_COLORS.textSecondary} />
            </div>

            <div
              style={{
                width: 30,
                height: 30,
                borderRadius: MOBILE_RADII.pill,
                backgroundColor: MOBILE_COLORS.surfaceElevated,
                border: `1px solid ${MOBILE_COLORS.glassBorder}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxSizing: 'border-box',
              }}
            >
              <ArrowUpSvg size={14.5} color={MOBILE_COLORS.textMuted} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
