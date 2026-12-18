import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';
import { PixelFxMedallion } from './PixelFxMedallion';
import { MobileThreadDetailScreen } from './mobile/MobileThreadDetailScreen';
import { MobileThreadsScreen } from './mobile/MobileThreadsScreen';
import { MOBILE_COLORS, MOBILE_FONT, MOBILE_RADII } from './mobile/mobileTheme';

export interface KiteMobileStageProps {
  /** Total duration of the scene in frames (defaults to 600 = 10.00s @ 60fps). */
  sceneFrames?: number;
}

const TELEMETRY_PILLS = [
  { label: 'Desktop <-> Mobile · 38ms', dot: KITE_THEME.statusRunning },
  { label: 'Ubuntu VPS · Live', dot: KITE_THEME.accent },
  { label: 'Push Approvals', dot: KITE_THEME.champagneGold },
] as const;

/**
 * Split Cinema Showcase for Kite Mobile v0.6.9 (`06 · KITE MOBILE`).
 *
 * Left rail: Editorial narrative + telemetry + living PixelFX `Argos Companion` medallion.
 * Right rail: Android flagship frame rendering the real `kite-mobile` v0.6.9 UI:
 *   - Phase 1 (`f=0..196`): Real `app/(tabs)/index.tsx` Threads feed + split `FloatingGlassTabBar` & detached Voice Orb.
 *   - Stack push (`f=196..226`): Native Expo Router `slide_from_right` transition on row tap (`f=186`).
 *   - Phase 2 (`f=226..350`): Real `app/thread/[id].tsx` Thread Detail + `ChatWorkGroup` + amber `ApprovalCard` + `ThreadComposer`.
 *   - Phase 3 (`f=354..600`): Tactile tap on `✓ Allow` (`f=350`) resolves cleanly into unboxed assistant confirmation + `ChangedFilesStrip`.
 *
 * Uses calibrated semi-opaque dark gradients + 1px specular bevels over `brand/mobile-backdrop.jpg`
 * (zero CSS `blur()` or `backdrop-filter` per Remotion render rules).
 */
export const KiteMobileStage: React.FC<KiteMobileStageProps> = ({
  sceneFrames = 600,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;

  // --- Global Entrance & Calm Exit ---
  const enterProgress = interpolate(frame, [0, 36], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const exitOpacity = interpolate(frame, [sceneFrames - 32, sceneFrames], [1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const stageOpacity = enterProgress * exitOpacity;

  // --- Phase Timings (600f = 10.00s @ 60fps; locked to v14 audio cues) ---
  // `mobile-sync-chime` hits at f=144; user taps row 1 at f=186; Stack pushes f=196..226;
  // `mobile-approve-detent` hits at f=350 on `✓ Allow`; resolved state holds f=354..600.
  const rowTapFrame = 186;
  const pushStartFrame = 196;
  const pushEndFrame = 226;
  const approveTapFrame = 350;

  const stackPush = interpolate(frame, [pushStartFrame, pushEndFrame], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const isApproved = frame >= approveTapFrame + 4;
  const approvalSpring =
    frame >= approveTapFrame + 4
      ? spring({
          frame: frame - (approveTapFrame + 4),
          fps,
          config: KITE_MOTION.glide,
        })
      : 0;
  const approvalClamp = Math.max(0, Math.min(1, approvalSpring));

  // Subtle weighted 2.5D tilt on the machined Android flagship frame
  const phoneTiltY = interpolate(frame, [0, sceneFrames], [-4.8, -1.4], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneTiltX = interpolate(frame, [0, sceneFrames], [2.0, 0.5], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneFloatY = interpolate(enterProgress, [0, 1], [18, 0]);
  const phoneScale = isPortrait ? 0.9 : 1.04;

  const leftRailReveal = interpolate(frame, [6, 42], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Android flagship geometry (`kite_pixel8` aspect proportion; fits cleanly within 1080p at 1.04x)
  const phoneW = 392;
  const phoneH = 824;
  const phoneOuterR = 44;
  const phoneInnerR = 40;
  const screenR = 34;

  // Native Stack `slide_from_right` parallax transforms
  const threadsShiftX = interpolate(stackPush, [0, 1], [0, -88]);
  const threadsOpacity = interpolate(stackPush, [0, 0.92, 1], [1, 0.25, 0]);
  const detailShiftX = interpolate(stackPush, [0, 1], [phoneW, 0]);
  const detailShadowOpacity = interpolate(stackPush, [0, 0.15, 0.92, 1], [0, 0.65, 0.45, 0]);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: isPortrait ? 'column' : 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isPortrait ? 36 : 86,
        padding: isPortrait ? '52px 48px' : '0 106px',
        boxSizing: 'border-box',
        opacity: stageOpacity,
      }}
    >
      {/* Left Editorial Rail */}
      <div
        style={{
          flex: isPortrait ? '0 0 auto' : '0 1 600px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: isPortrait ? 'center' : 'flex-start',
          textAlign: isPortrait ? 'center' : 'left',
          gap: isPortrait ? 18 : 24,
          opacity: leftRailReveal,
          transform: `translate3d(0, ${interpolate(leftRailReveal, [0, 1], [14, 0]).toFixed(2)}px, 0)`,
        }}
      >
        {/* Chapter Kicker Pill */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 9,
            padding: '7px 14px',
            borderRadius: KITE_THEME.radiusPill,
            border: '1px solid rgba(92, 143, 255, 0.32)',
            backgroundColor: 'rgba(13, 16, 24, 0.92)',
            boxShadow: KITE_THEME.insetHighlight,
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: KITE_THEME.radiusPill,
              backgroundColor: KITE_THEME.accent,
              boxShadow: '0 0 0 3px rgba(92, 143, 255, 0.22)',
            }}
          />
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 11.5,
              fontWeight: 600,
              letterSpacing: '0.14em',
              color: '#93c5fd',
              lineHeight: 1,
            }}
          >
            06 · KITE MOBILE
          </span>
        </div>

        {/* Display Headline */}
        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 52 : 62,
            fontWeight: 600,
            letterSpacing: '-0.035em',
            lineHeight: 1.05,
            color: KITE_THEME.textPrimary,
          }}
        >
          Your threads.
          <br />
          <span style={{ color: '#b4bccb' }}>Everywhere.</span>
        </div>

        {/* Calm Subtitle */}
        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 18 : 20,
            fontWeight: 400,
            lineHeight: 1.48,
            color: KITE_THEME.textSecondary,
            maxWidth: 520,
          }}
        >
          Stream active agent threads, review diffs, and approve work right from your phone.
        </div>

        {/* Live Sync Telemetry Pills */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: isPortrait ? 'center' : 'flex-start',
            gap: 10,
          }}
        >
          {TELEMETRY_PILLS.map((pill) => (
            <div
              key={pill.label}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 13px',
                borderRadius: KITE_THEME.radiusControl,
                background: 'linear-gradient(180deg, rgba(20, 24, 34, 0.92) 0%, rgba(11, 13, 18, 0.96) 100%)',
                border: '1px solid rgba(255, 255, 255, 0.11)',
                boxShadow: KITE_THEME.insetHighlight,
              }}
            >
              <span
                style={{
                  width: 6.5,
                  height: 6.5,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: pill.dot,
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 500,
                  color: KITE_THEME.textPrimary,
                  letterSpacing: '0.01em',
                  lineHeight: 1,
                }}
              >
                {pill.label}
              </span>
            </div>
          ))}
        </div>

        {/* Living PixelFX Argos Companion Medallion */}
        <div
          style={{
            marginTop: isPortrait ? 2 : 6,
            borderRadius: KITE_THEME.radiusCard,
            padding: 1,
            background: isApproved
              ? 'linear-gradient(180deg, rgba(52, 211, 153, 0.44) 0%, rgba(255, 255, 255, 0.08) 100%)'
              : 'linear-gradient(180deg, rgba(92, 143, 255, 0.34) 0%, rgba(255, 255, 255, 0.07) 100%)',
            boxShadow: KITE_THEME.shadowCard,
            transform: `scale(${(1 + approvalClamp * 0.018).toFixed(4)})`,
          }}
        >
          <div
            style={{
              borderRadius: innerRadius(KITE_THEME.radiusCard),
              background: 'linear-gradient(180deg, #10141f 0%, #090b0f 100%)',
              boxShadow: KITE_THEME.insetHighlightStrong,
              padding: '12px 18px',
              display: 'flex',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <PixelFxMedallion
              size={58}
              spriteSize={44}
              spriteSrc={`brand/pixelfx/spirits/sprites/coordinator-${isApproved ? 'special' : 'working'}.png`}
              spriteFrames={isApproved ? 12 : 8}
              spriteFps={isApproved ? 14 : 10}
              auraBackSrc={`brand/pixelfx/spirits/auras/coordinator-${isApproved ? 'surge' : 'active'}-back.png`}
              auraFrontSrc={`brand/pixelfx/spirits/auras/coordinator-${isApproved ? 'surge' : 'active'}-front.png`}
              auraFrames={12}
              auraFps={isApproved ? 18 : 14}
              accent={isApproved ? '#34d399' : KITE_THEME.accent}
              startFrame={isApproved ? approveTapFrame + 4 : 0}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'left' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 14.5,
                    fontWeight: 600,
                    color: KITE_THEME.textPrimary,
                    letterSpacing: '-0.015em',
                  }}
                >
                  Argos Companion
                </span>
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: 10.5,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    color: isApproved ? '#34d399' : '#93c5fd',
                    textTransform: 'uppercase',
                  }}
                >
                  {isApproved ? '· Synced' : '· Streaming'}
                </span>
              </div>
              <span
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 12.5,
                  color: KITE_THEME.textSecondary,
                }}
              >
                {isApproved
                  ? 'Approved & synced across Desktop + Ubuntu VPS'
                  : 'Watching Webhook Idempotency v2 live'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Right Android Flagship Frame (Real Kite Mobile v0.6.9) */}
      <div
        style={{
          position: 'relative',
          transform: `perspective(1600px) rotateY(${phoneTiltY.toFixed(3)}deg) rotateX(${phoneTiltX.toFixed(3)}deg) translate3d(0, ${phoneFloatY.toFixed(2)}px, 0) scale(${phoneScale})`,
          willChange: 'transform',
          flexShrink: 0,
        }}
      >
        {/* Outer Machined Titanium Bezel */}
        <div
          style={{
            width: phoneW,
            height: phoneH,
            borderRadius: phoneOuterR,
            padding: 3,
            background:
              'linear-gradient(145deg, rgba(226, 232, 240, 0.34) 0%, rgba(148, 163, 184, 0.14) 38%, rgba(30, 41, 59, 0.44) 75%, rgba(226, 192, 134, 0.2) 100%)',
            boxShadow:
              '0 44px 100px -24px rgba(0, 0, 0, 0.94), 0 16px 36px -14px rgba(0, 0, 0, 0.82)',
            boxSizing: 'border-box',
          }}
        >
          {/* Inner Obsidian Hardware Chassis */}
          <div
            style={{
              width: '100%',
              height: '100%',
              borderRadius: phoneInnerR,
              padding: 7,
              background: '#08090c',
              boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.18)',
              boxSizing: 'border-box',
            }}
          >
            {/* OLED Display Screen (`WallpaperBackdrop` + `CanvasGlow`) */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRadius: screenR,
                overflow: 'hidden',
                backgroundColor: MOBILE_COLORS.bg,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {/* Atmospheric Alpine Dusk Wallpaper (`WallpaperBackdrop` — zero CSS blur) */}
              <Img
                src={staticFile('brand/mobile-backdrop.jpg')}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  opacity: 0.72,
                }}
              />

              {/* Calibrated Dark Scrim (`0.32 -> 0.46 -> 0.62`, matching real `WallpaperBackdrop`) */}
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'linear-gradient(180deg, rgba(9, 10, 12, 0.32) 0%, rgba(9, 10, 12, 0.46) 48%, rgba(9, 10, 12, 0.66) 100%)',
                }}
              />

              {/* Subtle Top Cobalt `CanvasGlow` */}
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'radial-gradient(ellipse 85% 32% at 50% 0%, rgba(92, 143, 255, 0.14) 0%, rgba(92, 143, 255, 0) 70%)',
                }}
              />

              {/* Android Status Bar + Center Punch-Hole Camera */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 20,
                  height: 34,
                  padding: '0 22px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    fontFamily: MOBILE_FONT.sans,
                    fontSize: 12,
                    fontWeight: 600,
                    color: MOBILE_COLORS.textPrimary,
                    fontVariantNumeric: 'tabular-nums',
                    letterSpacing: '0.01em',
                  }}
                >
                  9:41
                </span>

                {/* Android Center Punch-Hole Front Camera */}
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: 11,
                    width: 12,
                    height: 12,
                    marginLeft: -6,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: '#050608',
                    border: '1px solid rgba(255, 255, 255, 0.1)',
                    boxShadow: 'inset 0 0 2px rgba(92, 143, 255, 0.25)',
                  }}
                />

                {/* Right Status Icons (5G + Wi-Fi + Battery) */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      fontFamily: MOBILE_FONT.sans,
                      fontSize: 10,
                      fontWeight: 600,
                      color: MOBILE_COLORS.textPrimary,
                      letterSpacing: '0.02em',
                    }}
                  >
                    5G
                  </span>
                  <svg width={13} height={11} viewBox="0 0 16 12" fill="none">
                    <rect x={1} y={7} width={2.3} height={4} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={5} y={5} width={2.3} height={6} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={9} y={3} width={2.3} height={8} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={13} y={1} width={2.3} height={10} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                  </svg>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1.5,
                    }}
                  >
                    <div
                      style={{
                        width: 18,
                        height: 9.5,
                        borderRadius: 2.5,
                        border: '1.2px solid rgba(243, 244, 246, 0.78)',
                        padding: 1.2,
                        boxSizing: 'border-box',
                      }}
                    >
                      <div
                        style={{
                          width: '86%',
                          height: '100%',
                          borderRadius: 1,
                          backgroundColor: MOBILE_COLORS.textPrimary,
                        }}
                      />
                    </div>
                    <div
                      style={{
                        width: 1.6,
                        height: 4,
                        borderRadius: '0 1px 1px 0',
                        backgroundColor: 'rgba(243, 244, 246, 0.7)',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Navigation Stack Viewport (Tabs -> slide_from_right -> Thread Detail) */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 10,
                  flex: 1,
                  minHeight: 0,
                  overflow: 'hidden',
                }}
              >
                {/* Screen 1: Real Threads Tab (`app/(tabs)/index.tsx`) */}
                {threadsOpacity > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      opacity: threadsOpacity,
                      transform: `translate3d(${threadsShiftX.toFixed(2)}px, 0, 0)`,
                      willChange: 'transform, opacity',
                    }}
                  >
                    <MobileThreadsScreen rowTapFrame={rowTapFrame} />
                  </div>
                ) : null}

                {/* Screen 2: Real Thread Detail (`app/thread/[id].tsx`) pushing via `slide_from_right` */}
                {stackPush > 0.002 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      transform: `translate3d(${detailShiftX.toFixed(2)}px, 0, 0)`,
                      boxShadow:
                        detailShadowOpacity > 0.01
                          ? `-18px 0 36px rgba(0, 0, 0, ${detailShadowOpacity.toFixed(3)})`
                          : 'none',
                      willChange: 'transform',
                    }}
                  >
                    {/* Subtle tinted backdrop on pushing card so parallax edge reads cleanly */}
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        backgroundColor: 'rgba(9, 10, 12, 0.22)',
                        pointerEvents: 'none',
                      }}
                    />
                    <div style={{ position: 'relative', zIndex: 1, flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                      <MobileThreadDetailScreen
                        approveTapFrame={approveTapFrame}
                        enterFrame={pushStartFrame}
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Thin Android Gesture Pill */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 20,
                  height: 16,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    width: 108,
                    height: 3.5,
                    borderRadius: MOBILE_RADII.pill,
                    backgroundColor: 'rgba(243, 244, 246, 0.34)',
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
