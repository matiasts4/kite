import React from 'react';
import { Easing, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Studio3DSprite } from '../teasers/HalftonePrimitives';
import { TeaserMobileDetailView, TeaserMobileThreadsView } from '../teasers/TeaserMobileScreens';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';
import { MOBILE_COLORS, MOBILE_FONT, MOBILE_RADII } from './mobile/mobileTheme';

export interface KiteMobileStageProps {
  /** Total duration of the scene in frames (default 510 = 8.50s @ 60fps). */
  sceneFrames?: number;
}

const TELEMETRY_CHIPS = [
  { label: 'Desktop <-> Mobile · 38ms', dot: KITE_THEME.statusRunning },
  { label: 'Liquid Glass V2', dot: KITE_THEME.accent },
  { label: 'Ubuntu VPS · Live', dot: KITE_THEME.champagneGold },
] as const;

/**
 * Linear-Grade Split Cinema Showcase for Kite Mobile `v0.7.3` Liquid Glass V2-A (`07 · KITE MOBILE V2`).
 *
 * Left rail: Linear editorial header + compact 2.5D Live Desktop Thread Sync Card + native 60fps
 * Studio 3D `Blueberry Pop` reacting `alert -> happy` when the approval resolves.
 * Center: Animated dashed `38ms` trajectory arc with traveling cobalt/emerald packet.
 * Right rail: Machined 2.5D titanium Android flagship frame rendering authentic Kite Mobile v0.7.3
 * Liquid Glass V2-A (`ApprovalHeroCard` -> Expo Router `slide_from_right` -> Thread Detail `✓ Allow` -> synced).
 */
export const KiteMobileStage: React.FC<KiteMobileStageProps> = ({
  sceneFrames = 510,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  const enterProgress = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const exitOpacity = interpolate(frame, [sceneFrames - 28, sceneFrames], [1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const stageOpacity = enterProgress * exitOpacity;

  // Exact v15 510f (8.50s) interaction beats matching `TIMELINE_CUES`:
  //   - `mobileSyncChimeLocal`: 120f
  //   - `mobileRowTapLocal`: 150f (tap Review -> slide_from_right 156..182f)
  //   - `mobileApproveLocal`: 294f (tap ✓ Allow -> resolves Phone + Desktop + Blueberry Pop at 297f)
  const rowTapLocal = 150;
  const pushStart = 156;
  const pushEnd = 182;
  const approveTapLocal = 294;

  const stackPush = interpolate(frame, [pushStart, pushEnd], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const approved = frame >= approveTapLocal + 3;
  const resolveSpring = approved
    ? spring({
        frame: frame - (approveTapLocal + 3),
        fps,
        config: KITE_MOTION.glide,
      })
    : 0;
  const resolveProgress = Math.max(0, Math.min(1, resolveSpring));

  // Tactile row tap ripple & press
  const rowTapP = interpolate(frame, [rowTapLocal - 5, rowTapLocal + 12], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rowTapOpacity =
    frame >= rowTapLocal - 5 && frame <= rowTapLocal + 14
      ? interpolate(rowTapP, [0, 0.35, 0.72, 1], [0, 0.92, 0.52, 0])
      : 0;
  const rowScale = interpolate(frame, [rowTapLocal - 3, rowTapLocal, rowTapLocal + 5], [1, 0.95, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Tactile ✓ Allow tap ripple & press
  const allowTapP = interpolate(frame, [approveTapLocal - 5, approveTapLocal + 14], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const allowTapOpacity =
    frame >= approveTapLocal - 5 && frame <= approveTapLocal + 16
      ? interpolate(allowTapP, [0, 0.3, 0.72, 1], [0, 0.95, 0.55, 0])
      : 0;
  const allowBtnScale = interpolate(
    frame,
    [approveTapLocal - 3, approveTapLocal, approveTapLocal + 6],
    [1, 0.94, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
  );

  // Sync packet trajectory (Desktop -> Phone at 90..146, Phone -> Desktop at 294..332)
  const outPacketT = interpolate(frame, [88, 146], [0, 1], {
    easing: Easing.bezier(0.35, 0, 0.25, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const backPacketT = interpolate(frame, [approveTapLocal, approveTapLocal + 34], [0, 1], {
    easing: Easing.bezier(0.35, 0, 0.25, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const quadPoint = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * 994 + 2 * u * t * 1076 + t * t * 1152,
      y: u * u * 690 + 2 * u * t * 576 + t * t * 586,
    };
  };
  const sendDot = quadPoint(outPacketT);
  const returnDot = quadPoint(1 - backPacketT);

  // Phone machined 2.5D gentle poise
  const phoneW = 382;
  const phoneH = 786;
  const phoneRotY = interpolate(frame, [0, sceneFrames], [-6.0, -1.6], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneRotX = interpolate(frame, [0, sceneFrames], [2.2, 0.4], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneFloatY = interpolate(enterProgress, [0, 1], [24, 0]);

  const threadsShiftX = interpolate(stackPush, [0, 1], [0, -86]);
  const threadsOpacity = interpolate(stackPush, [0, 0.92, 1], [1, 0.2, 0]);
  const detailShiftX = interpolate(stackPush, [0, 1], [phoneW, 0]);

  const approvalOpacity = interpolate(resolveProgress, [0, 0.52], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const approvalMaxH = interpolate(resolveProgress, [0, 0.72], [310, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const resolvedOpacity = interpolate(resolveProgress, [0.35, 1], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const resolvedY = interpolate(resolveProgress, [0.35, 1], [10, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: isPortrait ? 'column' : 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isPortrait ? 32 : 112,
        padding: isPortrait ? '44px 44px' : '0 100px',
        boxSizing: 'border-box',
        opacity: stageOpacity,
      }}
    >
      {/* Subtle 38ms Sync Trajectory Arc between Desktop Sync Card & Titanium Phone (landscape) */}
      {!isPortrait ? (
        <svg
          aria-hidden="true"
          viewBox="0 0 1920 1080"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 10 }}
        >
          <path
            d="M 994 690 Q 1076 576 1152 586"
            fill="none"
            stroke={approved ? KITE_THEME.statusRunning : KITE_THEME.accent}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="5 12"
            strokeDashoffset={-frame * 2.2}
            opacity={0.72}
          />
          {outPacketT > 0.02 && outPacketT < 0.98 ? (
            <>
              <circle cx={sendDot.x} cy={sendDot.y} r="10" fill={KITE_THEME.accent} opacity={0.25} />
              <circle cx={sendDot.x} cy={sendDot.y} r="5.5" fill="#93c5fd" />
            </>
          ) : null}
          {backPacketT > 0.02 && backPacketT < 0.98 ? (
            <>
              <circle cx={returnDot.x} cy={returnDot.y} r="11" fill={KITE_THEME.statusRunning} opacity={0.28} />
              <circle cx={returnDot.x} cy={returnDot.y} r="6" fill="#4ade80" />
            </>
          ) : null}
        </svg>
      ) : null}

      {/* Left Rail: Linear Editorial Lockup + Live Desktop Sync Card + 60fps Studio 3D Blueberry Pop */}
      <div
        style={{
          flex: isPortrait ? '0 0 auto' : '0 1 680px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: isPortrait ? 'center' : 'flex-start',
          textAlign: isPortrait ? 'center' : 'left',
          gap: 20,
          zIndex: 14,
          transform: `translate3d(0, ${interpolate(enterProgress, [0, 1], [16, 0]).toFixed(2)}px, 0)`,
        }}
      >
        {/* Chapter Eyebrow */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: KITE_THEME.radiusPill,
              backgroundColor: approved ? KITE_THEME.statusRunning : KITE_THEME.accent,
              boxShadow: `0 0 0 3px ${approved ? 'rgba(74,222,128,0.22)' : 'rgba(92,143,255,0.22)'}`,
            }}
          />
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.15em',
              color: approved ? '#4ade80' : '#93c5fd',
            }}
          >
            07 · KITE MOBILE V2
          </span>
        </div>

        {/* Display Headline */}
        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 48 : 58,
            fontWeight: 600,
            letterSpacing: '-0.038em',
            lineHeight: 1.04,
            color: KITE_THEME.textPrimary,
          }}
        >
          Your threads.
          <br />
          <span style={{ color: '#9ca3b5' }}>Everywhere.</span>
        </div>

        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 17 : 18.5,
            lineHeight: 1.48,
            color: LINEAR_STAGE.textInkMuted,
            maxWidth: 540,
          }}
        >
          Stream live runs, inspect real diffs, and approve worktrees in one tap — synced to Desktop and VPS in 38ms.
        </div>

        {/* Telemetry Chips */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: isPortrait ? 'center' : 'flex-start',
            gap: 8,
          }}
        >
          {TELEMETRY_CHIPS.map((chip) => (
            <div
              key={chip.label}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '7px 12px',
                borderRadius: KITE_THEME.radiusControl,
                backgroundColor: LINEAR_STAGE.surfaceRecessed,
                border: '1px solid rgba(255,255,255,0.10)',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 999, backgroundColor: chip.dot }} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: KITE_THEME.textPrimary }}>
                {chip.label}
              </span>
            </div>
          ))}
        </div>

        {/* Floating 2.5D Live Desktop Sync Card + Studio 3D Blueberry Pop */}
        <div style={{ position: 'relative', width: '100%', maxWidth: 620, marginTop: 4 }}>
          <div
            style={{
              borderRadius: KITE_THEME.radiusCard,
              padding: 1,
              background: approved
                ? 'linear-gradient(180deg, rgba(74, 222, 128, 0.45) 0%, rgba(255, 255, 255, 0.08) 100%)'
                : 'linear-gradient(180deg, rgba(92, 143, 255, 0.36) 0%, rgba(255, 255, 255, 0.08) 100%)',
              boxShadow: LINEAR_STAGE.shadowFloatingCard,
            }}
          >
            <div
              style={{
                borderRadius: innerRadius(KITE_THEME.radiusCard),
                background: `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                padding: '16px 20px',
                display: 'flex',
                alignItems: 'center',
                gap: 16,
              }}
            >
              {/* Native 60fps Studio 3D `Blueberry Pop` reacting `alert -> happy` */}
              <div
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: KITE_THEME.radiusControl,
                  background: 'radial-gradient(circle at 50% 42%, #192136 0%, #080a0f 85%)',
                  border: `1px solid ${approved ? 'rgba(74,222,128,0.42)' : 'rgba(251,191,36,0.34)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  overflow: 'hidden',
                }}
              >
                <Studio3DSprite
                  packId="studio3d-jelly"
                  archetype="coordinator"
                  emotion={approved ? 'happy' : 'alert'}
                  size={82}
                />
              </div>

              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7, textAlign: 'left' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: LINEAR_STAGE.textInkMuted }}>
                    Kite Code Desktop · feat/oauth-sync
                  </span>
                  <span
                    style={{
                      padding: '3px 9px',
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: approved ? 'rgba(34,197,94,0.16)' : 'rgba(245,158,11,0.16)',
                      border: `1px solid ${approved ? 'rgba(34,197,94,0.40)' : 'rgba(245,158,11,0.40)'}`,
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: approved ? '#4ade80' : '#fbbf24',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {approved ? 'Synced & Merged ✓' : 'Awaiting Mobile'}
                  </span>
                </div>

                <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 16, fontWeight: 600, color: '#fafafa' }}>
                  Refactor OAuth token rotation
                </div>

                <div
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 12,
                    color: approved ? '#86efac' : '#93c5fd',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>{approved ? '+ const key = signSession(ev); // applied' : 'src/oauth.ts · +284 −41 · 8 files'}</span>
                  <span style={{ color: approved ? '#4ade80' : LINEAR_STAGE.textInkMuted }}>38ms</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Rail: Machined 2.5D Titanium Android Flagship Frame (Kite Mobile v0.7.3 Liquid Glass V2-A) */}
      <div
        style={{
          position: 'relative',
          transform: `perspective(1600px) translate3d(0, ${phoneFloatY.toFixed(2)}px, 0) rotateY(${phoneRotY.toFixed(2)}deg) rotateX(${phoneRotX.toFixed(2)}deg) scale(${isPortrait ? 0.88 : 1.04})`,
          transformOrigin: 'center center',
          zIndex: 18,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: phoneW,
            height: phoneH,
            borderRadius: 44,
            padding: 3,
            background:
              'linear-gradient(145deg, rgba(226, 232, 240, 0.36) 0%, rgba(148, 163, 184, 0.14) 38%, rgba(30, 41, 59, 0.48) 76%, rgba(226, 192, 134, 0.24) 100%)',
            boxShadow: LINEAR_STAGE.shadowDeep,
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              borderRadius: 41,
              backgroundColor: '#05070c',
              padding: 7,
              boxSizing: 'border-box',
            }}
          >
            {/* OLED Screen Viewport */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRadius: 34,
                overflow: 'hidden',
                backgroundColor: MOBILE_COLORS.bg,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {/* Wallpaper backdrop (zero CSS blur per Remotion rules) */}
              <Img
                src={staticFile('brand/mobile-backdrop.jpg')}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  filter: 'brightness(0.46) contrast(1.12) saturate(0.88)',
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'linear-gradient(180deg, rgba(6, 10, 19, 0.56) 0%, rgba(8, 13, 24, 0.42) 48%, rgba(5, 8, 16, 0.78) 100%)',
                }}
              />

              {/* Android Status Bar + Punch-Hole Camera */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 30,
                  height: 36,
                  padding: '0 22px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontFamily: MOBILE_FONT.sans,
                  fontSize: 12,
                  fontWeight: 600,
                  color: MOBILE_COLORS.textPrimary,
                  flexShrink: 0,
                }}
              >
                <span>9:41</span>
                <div
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: '#040507',
                    border: '1px solid rgba(255,255,255,0.08)',
                  }}
                />
                <span style={{ fontFamily: MOBILE_FONT.mono, fontSize: 10.5, color: '#cbd5e1' }}>5G · 98%</span>
              </div>

              {/* Native Expo Router Stack Container (`Threads` -> `slide_from_right` -> `Thread Detail`) */}
              <div style={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden', zIndex: 10 }}>
                {/* Screen 1: Kite Mobile v0.7.3 Liquid Glass V2-A Threads */}
                {threadsOpacity > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      opacity: threadsOpacity,
                      transform: `translate3d(${threadsShiftX.toFixed(2)}px, 0, 0)`,
                    }}
                  >
                    <TeaserMobileThreadsView
                      localFrame={frame}
                      rowScale={rowScale}
                      rowTapP={rowTapP}
                      rowTapOpacity={rowTapOpacity}
                    />
                  </div>
                ) : null}

                {/* Screen 2: Kite Mobile v0.7.3 Liquid Glass Thread Detail + Approval */}
                {stackPush > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      backgroundColor: 'rgba(8, 12, 22, 0.94)',
                      transform: `translate3d(${detailShiftX.toFixed(2)}px, 0, 0)`,
                      boxShadow: stackPush < 0.98 ? '-18px 0 38px rgba(0, 0, 0, 0.65)' : undefined,
                    }}
                  >
                    <TeaserMobileDetailView
                      approvalOpacity={approvalOpacity}
                      approvalMaxH={approvalMaxH}
                      resolvedOpacity={resolvedOpacity}
                      resolvedY={resolvedY}
                      allowBtnScale={allowBtnScale}
                      allowTapP={allowTapP}
                      allowTapOpacity={allowTapOpacity}
                    />
                  </div>
                ) : null}
              </div>

              {/* Android Gesture Navigation Pill */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 30,
                  height: 18,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    width: 112,
                    height: 4,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: 'rgba(255, 255, 255, 0.34)',
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
