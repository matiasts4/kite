import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';
import { PixelFxMedallion, PixelStrip } from './PixelFxMedallion';

export interface KiteMobileStageProps {
  /** Total duration of the scene in frames (defaults to 600 = 10.00s @ 60fps). */
  sceneFrames?: number;
}

const DOCK_WAVE_HEIGHTS = [10, 16, 13, 8] as const;

const THREAD_MATRIX_CELLS = [
  { id: 'tl', x: 3, y: 3 },
  { id: 'tr', x: 11, y: 3 },
  { id: 'bl', x: 3, y: 11 },
  { id: 'br', x: 11, y: 11 },
] as const;

/**
 * Split Cinema Showcase for Kite Mobile v0.6.9 (`06 · KITE MOBILE`).
 *
 * Harmonized with `EditorialStageCard` warm-obsidian language and `kite-mobile/.stitch/DESIGN.md`
 * Atmospheric Frosted Glass surfaces (simulated via layered semi-opaque dark gradients +
 * 1px specular top bevels over `brand/mobile-backdrop.jpg` — zero CSS `blur()` or `backdrop-filter`).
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

  // --- Phase Timings (600f = 10.00s @ 60fps) ---
  // Phase 1: f=0..210 Threads Feed
  // Phase 2: f=210..420 Thread Detail + Tap Ring @ f=350 -> Approved
  // Phase 3: f=420..600 Calm Breathing Hold
  const detailTransition = interpolate(frame, [196, 228], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const feedOpacity = 1 - detailTransition;
  const detailOpacity = detailTransition;

  // Tap ring & Approve & Merge reaction at f=350
  const tapFrame = 350;
  const tapRingProgress = interpolate(frame, [tapFrame - 12, tapFrame + 16], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const tapRingScale = interpolate(tapRingProgress, [0, 0.45, 1], [0.65, 1.0, 1.48]);
  const tapRingOpacity =
    frame >= tapFrame - 12 && frame <= tapFrame + 18
      ? interpolate(tapRingProgress, [0, 0.3, 0.7, 1], [0, 0.9, 0.6, 0])
      : 0;

  const buttonPressScale = interpolate(
    frame,
    [tapFrame - 4, tapFrame, tapFrame + 8],
    [1, 0.955, 1],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  const isApproved = frame >= tapFrame + 4;
  const approvalSpring =
    frame >= tapFrame + 4
      ? spring({
          frame: frame - (tapFrame + 4),
          fps,
          config: KITE_MOTION.glide,
        })
      : 0;
  const approvalClamp = Math.max(0, Math.min(1, approvalSpring));

  // Subtle weighted 2.5D tilt on the machined titanium phone frame (rotY: -5deg -> -1.5deg)
  const phoneTiltY = interpolate(frame, [0, sceneFrames], [-5.0, -1.5], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneTiltX = interpolate(frame, [0, sceneFrames], [2.2, 0.6], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const phoneFloatY = interpolate(enterProgress, [0, 1], [18, 0]);
  const phoneScale = isPortrait ? 0.92 : 1.04;

  // Streaming progress inside Phase 2 Thread Detail
  const streamProgress = interpolate(frame, [220, 336], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Living La Manada cobalt progress bar
  const packProgress = interpolate(frame, [0, 210], [0.46, 0.84], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const leftRailReveal = interpolate(frame, [6, 42], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const phoneW = 380;
  const phoneH = 770;
  const phoneOuterR = 46;
  const phoneInnerR = 42;
  const screenR = 38;

  const telemetryPills = [
    { label: 'Desktop <-> Mobile · 38ms', dot: KITE_THEME.statusRunning },
    { label: 'Ubuntu VPS · Live', dot: KITE_THEME.accent },
    { label: 'Push Approvals', dot: KITE_THEME.champagneGold },
  ] as const;

  const detailSteps = [
    { label: 'Read src/runtime.ts', status: 'done', threshold: 0.05 },
    { label: 'vitest run · 48/48 passed', status: 'done', threshold: 0.35 },
    { label: 'Diff ready · +14 -2 lines', status: 'ready', threshold: 0.65 },
  ] as const;

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: isPortrait ? 'column' : 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isPortrait ? 38 : 88,
        padding: isPortrait ? '56px 52px' : '0 110px',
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
          {telemetryPills.map((pill) => (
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
              startFrame={isApproved ? tapFrame + 4 : 0}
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
                  ? 'Approved & merged to Desktop + Ubuntu VPS'
                  : 'Watching Webhook Idempotency v2 live'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Right Machined Titanium Handheld Smartphone Frame */}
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
              'linear-gradient(145deg, rgba(226, 232, 240, 0.36) 0%, rgba(148, 163, 184, 0.14) 38%, rgba(30, 41, 59, 0.45) 75%, rgba(226, 192, 134, 0.22) 100%)',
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
            {/* OLED Display Screen with Alpine Dusk Atmospheric Backdrop */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                borderRadius: screenR,
                overflow: 'hidden',
                backgroundColor: '#0a1224',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {/* Atmospheric Alpine Dusk Wallpaper + Dark Scrim (No CSS blur) */}
              <Img
                src={staticFile('brand/mobile-backdrop.jpg')}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transform: 'scale(1.06)',
                  opacity: 0.72,
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  background:
                    'linear-gradient(180deg, rgba(9, 12, 20, 0.46) 0%, rgba(10, 14, 24, 0.62) 55%, rgba(7, 9, 14, 0.82) 100%)',
                }}
              />

              {/* Dynamic Island + Status Bar */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '13px 24px 8px',
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: '#f3f4f6',
                    letterSpacing: '-0.01em',
                  }}
                >
                  9:41
                </span>

                {/* Hardware Camera Pill */}
                <div
                  style={{
                    width: 84,
                    height: 22,
                    borderRadius: 9999,
                    backgroundColor: '#050608',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    paddingRight: 8,
                    boxSizing: 'border-box',
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 9999,
                      backgroundColor: '#172554',
                      border: '1px solid rgba(92, 143, 255, 0.35)',
                    }}
                  />
                </div>

                {/* Signal + Battery Minimalist SVG */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <svg width="14" height="10" viewBox="0 0 14 10" fill="#f3f4f6">
                    <rect x="0" y="6" width="2.2" height="4" rx="0.8" opacity="0.6" />
                    <rect x="3.5" y="4" width="2.2" height="6" rx="0.8" opacity="0.8" />
                    <rect x="7" y="2" width="2.2" height="8" rx="0.8" opacity="0.95" />
                    <rect x="10.5" y="0" width="2.2" height="10" rx="0.8" />
                  </svg>
                  <div
                    style={{
                      width: 19,
                      height: 10,
                      borderRadius: 3,
                      border: '1px solid rgba(243, 244, 246, 0.6)',
                      padding: 1.5,
                      boxSizing: 'border-box',
                    }}
                  >
                    <div
                      style={{
                        width: '82%',
                        height: '100%',
                        borderRadius: 1.5,
                        backgroundColor: '#34d399',
                      }}
                    />
                  </div>
                </div>
              </div>

              {/* Translucent Frosted Header (`Threads` + `Ubuntu VPS · 38ms` + `+`) */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 4,
                  margin: '4px 14px 8px',
                  padding: '10px 12px',
                  borderRadius: 16,
                  background: 'linear-gradient(180deg, rgba(16, 20, 30, 0.68) 0%, rgba(11, 13, 18, 0.56) 100%)',
                  border: '1px solid rgba(255, 255, 255, 0.10)',
                  borderTop: '1px solid rgba(255, 255, 255, 0.18)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 20,
                    fontWeight: 600,
                    letterSpacing: '-0.03em',
                    color: '#f3f4f6',
                    lineHeight: 1,
                  }}
                >
                  Threads
                </span>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 9px',
                      borderRadius: 9999,
                      background: 'rgba(16, 24, 32, 0.72)',
                      border: '1px solid rgba(52, 211, 153, 0.28)',
                    }}
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 9999,
                        backgroundColor: '#34d399',
                      }}
                    />
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 10.5,
                        fontWeight: 500,
                        color: '#e5e7eb',
                        fontVariantNumeric: 'tabular-nums',
                        lineHeight: 1,
                      }}
                    >
                      Ubuntu VPS · 38ms
                    </span>
                  </div>

                  {/* Frosted `+` Glass Button */}
                  <div
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 9999,
                      background: 'linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.05) 100%)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#f3f4f6',
                      fontSize: 16,
                      fontWeight: 500,
                      lineHeight: 1,
                    }}
                  >
                    +
                  </div>
                </div>
              </div>

              {/* Segmented Filter Strip (`All · Running · Needs You`) */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 4,
                  margin: '0 14px 10px',
                  padding: 3,
                  borderRadius: 12,
                  background: 'rgba(12, 15, 22, 0.62)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1.15fr',
                  gap: 3,
                }}
              >
                {[
                  { label: 'All', active: detailOpacity < 0.5 },
                  { label: 'Running', active: false },
                  { label: 'Needs You', active: detailOpacity >= 0.5 },
                ].map((tab) => (
                  <div
                    key={tab.label}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 9,
                      textAlign: 'center',
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: 11.5,
                      fontWeight: tab.active ? 600 : 500,
                      color: tab.active ? '#f3f4f6' : '#8b95a8',
                      background: tab.active
                        ? 'linear-gradient(180deg, rgba(92, 143, 255, 0.24) 0%, rgba(92, 143, 255, 0.12) 100%)'
                        : 'transparent',
                      border: tab.active
                        ? '1px solid rgba(147, 197, 253, 0.28)'
                        : '1px solid transparent',
                    }}
                  >
                    {tab.label}
                  </div>
                ))}
              </div>

              {/* Main Screen Viewport (Cross-transitions Phase 1 Feed -> Phase 2/3 Detail) */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 3,
                  flex: 1,
                  margin: '0 14px',
                  overflow: 'hidden',
                }}
              >
                {/* PHASE 1: Threads Feed (`f=0..210`) */}
                {feedOpacity > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      opacity: feedOpacity,
                      transform: `translate3d(${interpolate(feedOpacity, [0, 1], [-18, 0]).toFixed(2)}px, 0, 0)`,
                    }}
                  >
                    {/* 1. Focal Attention Card */}
                    <div
                      style={{
                        borderRadius: 16,
                        padding: 13,
                        background:
                          'linear-gradient(180deg, rgba(22, 28, 42, 0.84) 0%, rgba(14, 17, 24, 0.82) 100%)',
                        border: '1px solid rgba(255, 255, 255, 0.12)',
                        borderTop: '1px solid rgba(251, 191, 36, 0.36)',
                        boxShadow: '0 12px 28px -12px rgba(0, 0, 0, 0.65)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 9,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 9999,
                              backgroundColor: '#fbbf24',
                            }}
                          />
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontMono,
                              fontSize: 10.5,
                              fontWeight: 600,
                              color: '#fbbf24',
                            }}
                          >
                            Needs approval
                          </span>
                        </div>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            color: '#7f8a9e',
                          }}
                        >
                          just now
                        </span>
                      </div>

                      <div
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 15,
                          fontWeight: 600,
                          letterSpacing: '-0.02em',
                          color: '#f3f4f6',
                        }}
                      >
                        Webhook Idempotency v2
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 11,
                            color: '#b4bccb',
                          }}
                        >
                          feat/retry-queue
                        </span>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 11,
                            fontWeight: 600,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <span style={{ color: '#34d399' }}>+412</span>{' '}
                          <span style={{ color: '#fb7185' }}>-38</span>
                        </span>
                      </div>

                      {/* Proportional Emerald / Rose Diff Bar */}
                      <div
                        style={{
                          height: 3,
                          width: '100%',
                          borderRadius: 9999,
                          backgroundColor: 'rgba(255, 255, 255, 0.08)',
                          display: 'flex',
                          overflow: 'hidden',
                        }}
                      >
                        <div style={{ width: '91%', backgroundColor: '#34d399' }} />
                        <div style={{ width: '9%', backgroundColor: '#fb7185' }} />
                      </div>

                      {/* Review + Crisp Off-White Approve CTA */}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 8, marginTop: 2 }}>
                        <div
                          style={{
                            padding: '8px 0',
                            borderRadius: 10,
                            textAlign: 'center',
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 12,
                            fontWeight: 500,
                            color: '#f3f4f6',
                            background: 'rgba(255, 255, 255, 0.07)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                          }}
                        >
                          Review
                        </div>
                        <div
                          style={{
                            padding: '8px 0',
                            borderRadius: 10,
                            textAlign: 'center',
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 12,
                            fontWeight: 600,
                            color: '#090a0c',
                            backgroundColor: '#f3f4f6',
                          }}
                        >
                          Approve
                        </div>
                      </div>
                    </div>

                    {/* 2. Live Card: La Manada · 4 wolves active with mini PixelFX sprites */}
                    <div
                      style={{
                        position: 'relative',
                        borderRadius: 16,
                        padding: '12px 13px 14px',
                        background:
                          'linear-gradient(180deg, rgba(16, 20, 30, 0.80) 0%, rgba(12, 15, 22, 0.78) 100%)',
                        border: '1px solid rgba(255, 255, 255, 0.10)',
                        borderTop: '1px solid rgba(255, 255, 255, 0.16)',
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 9999,
                              backgroundColor: '#34d399',
                            }}
                          />
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontSans,
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: '#f3f4f6',
                            }}
                          >
                            La Manada · 4 wolves active
                          </span>
                        </div>
                      </div>

                      {/* Mini Animated PixelFX Wolves + Live Ticker */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {[
                            'brand/pixelfx/pack/alpha-working.png',
                            'brand/pixelfx/pack/tracker-working.png',
                            'brand/pixelfx/pack/hunter-working.png',
                            'brand/pixelfx/pack/sentinel-working.png',
                          ].map((sprite, idx) => (
                            <div
                              key={sprite}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 9999,
                                backgroundColor: 'rgba(9, 10, 14, 0.85)',
                                border: '1px solid rgba(92, 143, 255, 0.30)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                overflow: 'hidden',
                              }}
                            >
                              <PixelStrip
                                src={sprite}
                                frames={8}
                                fps={8}
                                size={24}
                                phaseOffsetFrames={idx * 7}
                              />
                            </div>
                          ))}
                        </div>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            color: '#b4bccb',
                          }}
                        >
                          cargo test · 244 passed
                        </span>
                      </div>

                      {/* 2px Cobalt Progress Hairline */}
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          right: 0,
                          bottom: 0,
                          height: 2,
                          backgroundColor: 'rgba(92, 143, 255, 0.14)',
                        }}
                      >
                        <div
                          style={{
                            width: `${Math.round(packProgress * 100)}%`,
                            height: '100%',
                            backgroundColor: '#5c8fff',
                          }}
                        />
                      </div>
                    </div>

                    {/* 3. Recent Grouped Rows (Inset Frosted Glass List) */}
                    <div
                      style={{
                        borderRadius: 15,
                        background: 'rgba(15, 18, 26, 0.68)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        padding: '9px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: 11,
                          fontWeight: 500,
                          color: '#7f8a9e',
                        }}
                      >
                        Recent
                      </span>
                      {[
                        { name: 'acp-router · zero drift', meta: 'main · 4m ago' },
                        { name: 'kite-ctx · cache warm 94%', meta: 'ops/ctx · 11m ago' },
                      ].map((row, idx) => (
                        <div
                          key={row.name}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingTop: idx > 0 ? 7 : 0,
                            borderTop: idx > 0 ? '1px solid rgba(255, 255, 255, 0.06)' : 'none',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                            <span
                              style={{
                                width: 5.5,
                                height: 5.5,
                                borderRadius: 9999,
                                backgroundColor: '#34d399',
                              }}
                            />
                            <span
                              style={{
                                fontFamily: KITE_THEME.fontMono,
                                fontSize: 11,
                                color: '#e5e7eb',
                              }}
                            >
                              {row.name}
                            </span>
                          </div>
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontMono,
                              fontSize: 10,
                              color: '#7f8a9e',
                            }}
                          >
                            {row.meta}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* PHASE 2 & 3: Live Thread Detail View + Tap Ring Approval */}
                {detailOpacity > 0.005 ? (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      opacity: detailOpacity,
                      transform: `translate3d(${interpolate(detailOpacity, [0, 1], [20, 0]).toFixed(2)}px, 0, 0)`,
                    }}
                  >
                    {/* Thread Detail Header Card */}
                    <div
                      style={{
                        borderRadius: 16,
                        padding: '12px 13px',
                        background:
                          'linear-gradient(180deg, rgba(20, 25, 36, 0.86) 0%, rgba(13, 16, 24, 0.84) 100%)',
                        border: isApproved
                          ? '1px solid rgba(52, 211, 153, 0.36)'
                          : '1px solid rgba(92, 143, 255, 0.28)',
                        borderTop: isApproved
                          ? '1px solid rgba(52, 211, 153, 0.56)'
                          : '1px solid rgba(147, 197, 253, 0.38)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 15,
                            fontWeight: 600,
                            letterSpacing: '-0.02em',
                            color: '#f3f4f6',
                          }}
                        >
                          Webhook Idempotency v2
                        </span>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: isApproved ? '#34d399' : '#93c5fd',
                          }}
                        >
                          {isApproved ? 'Merged' : 'Live Stream'}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            color: '#b4bccb',
                          }}
                        >
                          feat/retry-queue · Desktop Node
                        </span>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontMono,
                            fontSize: 10.5,
                            color: '#34d399',
                          }}
                        >
                          +14 -2
                        </span>
                      </div>
                    </div>

                    {/* Streaming Agent Progress Steps */}
                    <div
                      style={{
                        borderRadius: 15,
                        padding: '11px 13px',
                        background: 'rgba(14, 17, 24, 0.78)',
                        border: '1px solid rgba(255, 255, 255, 0.10)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      {detailSteps.map((step) => {
                        const visible = streamProgress >= step.threshold;
                        const stepAlpha = visible ? 1 : 0.25;
                        return (
                          <div
                            key={step.label}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              opacity: stepAlpha,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 9999,
                                  backgroundColor: visible ? '#34d399' : '#7f8a9e',
                                }}
                              />
                              <span
                                style={{
                                  fontFamily: KITE_THEME.fontMono,
                                  fontSize: 11,
                                  color: '#f3f4f6',
                                }}
                              >
                                {step.label}
                              </span>
                            </div>
                            <span
                              style={{
                                fontFamily: KITE_THEME.fontMono,
                                fontSize: 10,
                                color: '#34d399',
                              }}
                            >
                              {visible ? 'ok' : '...'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Live Diff Preview Hunk */}
                    <div
                      style={{
                        borderRadius: 14,
                        padding: '10px 12px',
                        background: 'rgba(9, 11, 16, 0.88)',
                        border: '1px solid rgba(255, 255, 255, 0.09)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 10.5,
                        lineHeight: 1.45,
                      }}
                    >
                      <span style={{ color: '#7f8a9e', fontSize: 10 }}>
                        src/runtime.ts · lines 142-146
                      </span>
                      <span style={{ color: '#b4bccb' }}>
                        {'  const key = event.idempotencyKey;'}
                      </span>
                      <span
                        style={{
                          color: '#fb7185',
                          backgroundColor: 'rgba(251, 113, 133, 0.12)',
                          padding: '1px 4px',
                          borderRadius: 4,
                        }}
                      >
                        {'- await queue.enqueue(event);'}
                      </span>
                      <span
                        style={{
                          color: '#34d399',
                          backgroundColor: 'rgba(52, 211, 153, 0.14)',
                          padding: '1px 4px',
                          borderRadius: 4,
                        }}
                      >
                        {'+ await queue.dedupe(eventId);'}
                      </span>
                    </div>

                    {/* Tactile Approve & Merge CTA -> Emerald Synced Confirmation */}
                    <div
                      style={{
                        position: 'relative',
                        marginTop: 2,
                        transform: `scale(${buttonPressScale.toFixed(4)})`,
                      }}
                    >
                      {isApproved ? (
                        <div
                          style={{
                            borderRadius: 14,
                            padding: '12px 14px',
                            background:
                              'linear-gradient(180deg, rgba(16, 52, 42, 0.92) 0%, rgba(11, 36, 29, 0.95) 100%)',
                            border: '1px solid rgba(52, 211, 153, 0.52)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 9,
                            transform: `scale(${interpolate(approvalClamp, [0, 1], [0.96, 1]).toFixed(4)})`,
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                            <circle cx="8" cy="8" r="7" stroke="#34d399" strokeWidth="1.5" />
                            <path
                              d="M5 8.2L7 10.2L11.2 5.8"
                              stroke="#34d399"
                              strokeWidth="1.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                          <span
                            style={{
                              fontFamily: KITE_THEME.fontSans,
                              fontSize: 13,
                              fontWeight: 600,
                              color: '#ecfdf5',
                            }}
                          >
                            Approved · Synced to Desktop
                          </span>
                        </div>
                      ) : (
                        <div
                          style={{
                            borderRadius: 14,
                            padding: '12px 14px',
                            backgroundColor: '#f3f4f6',
                            color: '#090a0c',
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 13.5,
                            fontWeight: 600,
                            textAlign: 'center',
                            boxShadow: '0 8px 24px -6px rgba(243, 244, 246, 0.25)',
                          }}
                        >
                          Approve &amp; Merge
                        </div>
                      )}

                      {/* Smooth Visual Tap Ring */}
                      {tapRingOpacity > 0.005 ? (
                        <div
                          style={{
                            position: 'absolute',
                            left: '50%',
                            top: '50%',
                            width: 44,
                            height: 44,
                            marginLeft: -22,
                            marginTop: -22,
                            borderRadius: 9999,
                            border: '2px solid rgba(92, 143, 255, 0.92)',
                            backgroundColor: 'rgba(92, 143, 255, 0.22)',
                            opacity: tapRingOpacity,
                            transform: `scale(${tapRingScale.toFixed(3)})`,
                            pointerEvents: 'none',
                          }}
                        />
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Flagship Translucent Floating Bottom Navigation Dock (Exact DESIGN.md Minimalist SVGs) */}
              <div
                style={{
                  position: 'relative',
                  zIndex: 5,
                  margin: '8px 14px 14px',
                  padding: '9px 14px',
                  borderRadius: 22,
                  background:
                    'linear-gradient(180deg, rgba(20, 25, 36, 0.86) 0%, rgba(12, 15, 22, 0.92) 100%)',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  borderTop: '1px solid rgba(255, 255, 255, 0.20)',
                  boxShadow: '0 14px 32px -10px rgba(0, 0, 0, 0.85)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                {/* 1. Threads (2x2 rounded-square matrix) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <svg width="18" height="18" viewBox="0 0 18 18" fill="#5c8fff">
                    {THREAD_MATRIX_CELLS.map((c) => (
                      <rect key={c.id} x={c.x} y={c.y} width="4.5" height="4.5" rx="1.3" />
                    ))}
                  </svg>
                  <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 9.5, fontWeight: 600, color: '#f3f4f6' }}>
                    Threads
                  </span>
                </div>

                {/* 2. Agents (faceted hex crest) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="#b4bccb"
                    strokeWidth="1.65"
                    strokeLinejoin="round"
                  >
                    <polygon points="10,2 17,6 17,14 10,18 3,14 3,6" />
                    <circle cx="10" cy="10" r="2.2" fill="#b4bccb" stroke="none" />
                  </svg>
                  <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 9.5, fontWeight: 500, color: '#7f8a9e' }}>
                    Agents
                  </span>
                </div>

                {/* 3. Argos Voice Orb (4-bar waveform + living PixelFX spirit glow) */}
                <div
                  style={{
                    position: 'relative',
                    width: 40,
                    height: 40,
                    marginTop: -12,
                    borderRadius: 9999,
                    padding: 1.5,
                    background: isApproved
                      ? 'linear-gradient(180deg, rgba(52, 211, 153, 0.85) 0%, rgba(92, 143, 255, 0.55) 100%)'
                      : 'linear-gradient(180deg, rgba(147, 197, 253, 0.72) 0%, rgba(92, 143, 255, 0.35) 100%)',
                    boxShadow: '0 8px 20px -4px rgba(92, 143, 255, 0.45)',
                    boxSizing: 'border-box',
                  }}
                >
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      borderRadius: 9999,
                      background: 'radial-gradient(circle at 50% 35%, #1d2842 0%, #0b0e16 85%)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 2.5,
                    }}
                  >
                    {DOCK_WAVE_HEIGHTS.map((baseH, idx) => {
                      const wave = 0.65 + 0.35 * Math.sin(frame * 0.14 + idx * 0.9);
                      return (
                        <span
                          key={idx}
                          style={{
                            width: 2.2,
                            height: Math.max(5, Math.round(baseH * wave)),
                            borderRadius: 9999,
                            backgroundColor: isApproved ? '#34d399' : '#93c5fd',
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* 4. Diffs (git branch-merge node vector) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="#b4bccb"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                  >
                    <circle cx="6" cy="5" r="2.2" />
                    <circle cx="14" cy="15" r="2.2" />
                    <path d="M6 7.2V13C6 14.5 7.5 15 9.5 15H11.8" />
                  </svg>
                  <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 9.5, fontWeight: 500, color: '#7f8a9e' }}>
                    Diffs
                  </span>
                </div>

                {/* 5. Host (2-rail equalizer sliders) */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="#b4bccb"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                  >
                    <line x1="4" y1="6.5" x2="16" y2="6.5" />
                    <circle cx="8" cy="6.5" r="2" fill="#0c0f16" />
                    <line x1="4" y1="13.5" x2="16" y2="13.5" />
                    <circle cx="12.5" cy="13.5" r="2" fill="#0c0f16" />
                  </svg>
                  <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 9.5, fontWeight: 500, color: '#7f8a9e' }}>
                    Host
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
