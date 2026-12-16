import React from 'react';
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { ObsidianCanvas } from './ObsidianCanvas';
import { EDITORIAL_STAGE, KITE_MOTION, KITE_THEME } from '../theme';

export interface DesktopSpotFrameProps {
  videoSrc: string;
  tailImageSrc: string;
  chapterLabel: string;
  accentColor?: string;
  pushStartSec: number;
  liveSec: number;
  startFromSec?: number;
  captureWidth?: number;
  captureHeight?: number;
  fadeInFrames?: number;
  suppressCanvas?: boolean;
  children?: React.ReactNode;
}

/**
 * Shared uncropped 16:10 machined warm-obsidian hardware bezel for all desktop spots.
 *
 * Guarantees 100% visual synchronization across spots:
 *   - Exact `16:10` containment (`1607x1004` on 1080p) with `objectFit: 'contain'` (0% inner crop)
 *   - Whole-bezel scale choreography (`0.965x -> 0.975x -> 1.025x -> 1.032x -> 0.995x`)
 *   - Subtle opening chapter whisper pill (`0..2.4s`)
 *   - Seamless 4-frame crossfade onto `tailImageSrc` + `20f` fade-to-black tail
 */
export const DesktopSpotFrame: React.FC<DesktopSpotFrameProps> = ({
  videoSrc,
  tailImageSrc,
  chapterLabel,
  accentColor = KITE_THEME.champagneGold,
  pushStartSec,
  liveSec,
  startFromSec = 0,
  captureWidth = 2520,
  captureHeight = 1574,
  fadeInFrames = 0,
  suppressCanvas = false,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, height, durationInFrames } = useVideoConfig();

  const captureAspect = captureWidth / captureHeight;
  const stageH = Math.round(height * 0.93); // 1004px on 1080p
  const stageW = Math.round(stageH * captureAspect); // 1607px on 1080p

  const holdEndFrame = Math.max(
    1,
    Math.min(Math.round(pushStartSec * fps), Math.round(durationInFrames * 0.45)),
  );
  const glideEndFrame = holdEndFrame + 120; // 2.00s ultra-smooth push
  const pullBackStartFrame = Math.min(
    Math.max(1, durationInFrames - 20),
    Math.max(glideEndFrame + 120, durationInFrames - 78),
  );
  const liveEndFrame = Math.min(
    durationInFrames,
    Math.max(1, Math.round((liveSec - 0.05) * fps)),
  );

  // Architectural whole-bezel push (never slices sidebar labels, TitleBar chrome, or RightDock cards)
  const bezelScale = (() => {
    if (frame <= holdEndFrame) {
      return interpolate(frame, [0, holdEndFrame], [0.965, 0.975], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
    }
    if (frame <= glideEndFrame) {
      return interpolate(frame, [holdEndFrame, glideEndFrame], [0.975, 1.025], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
    }
    if (frame <= pullBackStartFrame) {
      return interpolate(frame, [glideEndFrame, pullBackStartFrame], [1.025, 1.032], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
    }
    return interpolate(frame, [pullBackStartFrame, durationInFrames], [1.032, 0.995], {
      easing: KITE_MOTION.easeCinematic,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
  })();

  // Seamless hold on settled final frame after live capture completes
  const tailHoldOpacity = interpolate(frame, [liveEndFrame - 4, liveEndFrame], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Subtle opening chapter whisper pill (0..2.4s = 0..144f)
  const slateOpacity = interpolate(frame, [8, 28, 114, 144], [0, 1, 1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Optional smooth entrance fade (used by BridgeToDesktopSpot during S-curve dissolve)
  const enterOpacity =
    fadeInFrames > 0
      ? interpolate(frame, [0, fadeInFrames], [0, 1], {
          easing: KITE_MOTION.easeCinematic,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  // Clean fade-to-black tail on final 20 frames
  const tailFadeOpacity = interpolate(
    frame,
    [Math.max(0, durationInFrames - 20), durationInFrames],
    [1, 0],
    {
      easing: KITE_MOTION.easeCinematic,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  const stageContent = (
    <>
      {children}
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: enterOpacity * tailFadeOpacity,
        }}
      >
        {/* Machined Warm-Obsidian Hardware Bezel */}
        <div
          style={{
            width: stageW,
            height: stageH,
            borderRadius: EDITORIAL_STAGE.borderRadiusOuter,
            padding: 1,
            background: `linear-gradient(180deg, rgba(226, 192, 134, 0.24) 0%, ${EDITORIAL_STAGE.rimStrokeRest} 48%, rgba(255, 255, 255, 0.05) 100%)`,
            boxShadow: EDITORIAL_STAGE.shadowChassis,
            boxSizing: 'border-box',
            transform: `scale(${bezelScale.toFixed(5)})`,
            willChange: 'transform',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              borderRadius: EDITORIAL_STAGE.borderRadiusInner,
              backgroundColor: KITE_THEME.surfaceChassis,
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            {/* Unclipped HiDPI Video Layer */}
            <div
              style={{
                position: 'relative',
                width: stageW,
                height: stageH,
              }}
            >
              {frame <= liveEndFrame + 6 ? (
                <OffthreadVideo
                  src={staticFile(videoSrc)}
                  startFrom={Math.max(0, Math.round(startFromSec * fps))}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    display: 'block',
                  }}
                />
              ) : null}
              {tailHoldOpacity > 0.005 ? (
                <Img
                  src={staticFile(tailImageSrc)}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    opacity: tailHoldOpacity,
                    display: 'block',
                  }}
                />
              ) : null}
            </div>

            {/* Minimal Opening Chapter Whisper Pill (fades out completely by 2.4s) */}
            {slateOpacity > 0.005 ? (
              <div
                style={{
                  position: 'absolute',
                  left: 24,
                  bottom: 22,
                  opacity: slateOpacity,
                  transform: `translate3d(0, ${interpolate(slateOpacity, [0, 1], [6, 0]).toFixed(2)}px, 0)`,
                  pointerEvents: 'none',
                }}
              >
                <div
                  style={{
                    borderRadius: EDITORIAL_STAGE.pillRadiusOuter,
                    padding: 1,
                    background:
                      'linear-gradient(180deg, rgba(226, 192, 134, 0.34) 0%, rgba(255, 255, 255, 0.08) 100%)',
                    boxShadow: KITE_THEME.shadowCard,
                  }}
                >
                  <div
                    style={{
                      borderRadius: EDITORIAL_STAGE.pillRadiusInner,
                      backgroundColor: 'rgba(9, 10, 13, 0.94)',
                      padding: '8px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: KITE_THEME.radiusPill,
                        backgroundColor: accentColor,
                      }}
                    />
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 11.5,
                        fontWeight: 600,
                        letterSpacing: '0.1em',
                        textTransform: 'uppercase',
                        color: KITE_THEME.textPrimary,
                        lineHeight: 1,
                      }}
                    >
                      {chapterLabel}
                    </span>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </AbsoluteFill>
    </>
  );

  if (suppressCanvas) {
    return stageContent;
  }

  return <ObsidianCanvas mood="neutral">{stageContent}</ObsidianCanvas>;
};
