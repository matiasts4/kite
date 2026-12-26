import React from 'react';
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { CameraKeyframe } from './CinemaStage';
import { ObsidianCanvas } from './ObsidianCanvas';
import { EDITORIAL_STAGE, KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export type { CameraKeyframe };

export interface DesktopSpotFrameProps {
  videoSrc: string;
  firstFrameSrc?: string;
  tailImageSrc: string;
  bridgeFrames?: number;
  chapterLabel: string;
  /** Optional concise Linear-style technical subtitle rendered outside the top bezel margin. */
  chapterSubtitle?: string;
  accentColor?: string;
  pushStartSec: number;
  liveSec: number;
  startFromSec?: number;
  captureWidth?: number;
  captureHeight?: number;
  fadeInFrames?: number;
  suppressCanvas?: boolean;
  /** Explicit local sequence duration in frames (overrides `useVideoConfig().durationInFrames` inside `TransitionSeries`). */
  sceneFrames?: number;
  /** Skip the final 20f fade-to-black tail when `TransitionSeries` handles the cross-dissolve. */
  disableTailFade?: boolean;
  /**
   * Optional directed Linear-style HiDPI camera track operating inside the anchored bezel.
   * Zoom is strictly gated by `Math.min(1.42, Math.max(1.0, captureWidth / stageW))` so output
   * stays crisp with zero upscaling blur and zero black-edge gaps.
   */
  cameraTrack?: readonly CameraKeyframe[];
  children?: React.ReactNode;
}

function evaluateSpotCamera(
  frame: number,
  track: readonly CameraKeyframe[] | undefined,
  stageW: number,
  stageH: number,
  maxAllowedZoom: number,
): { zoom: number; tx: number; ty: number; rotX: number; rotY: number; rotZ: number; persp: number } {
  if (!track || track.length === 0) {
    return { zoom: 1, tx: 0, ty: 0, rotX: 0, rotY: 0, rotZ: 0, persp: 1600 };
  }

  const clampZoom = (z: number) => Math.max(1, Math.min(z, maxAllowedZoom));
  const keyToState = (k: CameraKeyframe) => {
    const z = clampZoom(k.zoom);
    const fx = Math.max(0, Math.min(1, k.focusX));
    const fy = Math.max(0, Math.min(1, k.focusY));
    return {
      zoom: z,
      tx: -fx * stageW * (z - 1),
      ty: -fy * stageH * (z - 1),
      rotX: k.rotX ?? 0,
      rotY: k.rotY ?? 0,
      rotZ: k.rotZ ?? 0,
      persp: k.persp ?? 1600,
    };
  };

  if (frame <= track[0].frame) return keyToState(track[0]);
  const last = track[track.length - 1];
  if (frame >= last.frame) return keyToState(last);

  let segIdx = 0;
  for (let i = 0; i < track.length - 1; i += 1) {
    if (frame >= track[i].frame && frame <= track[i + 1].frame) {
      segIdx = i;
      break;
    }
  }

  const k0 = track[segIdx];
  const k1 = track[segIdx + 1];
  const t0 = keyToState(k0);
  const t1 = keyToState(k1);
  const span = Math.max(1, k1.frame - k0.frame);
  const p = interpolate(frame, [k0.frame, k0.frame + span], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const zoom = t0.zoom + (t1.zoom - t0.zoom) * p;
  const rawTx = t0.tx + (t1.tx - t0.tx) * p;
  const rawTy = t0.ty + (t1.ty - t0.ty) * p;
  const minTx = -(zoom - 1) * stageW;
  const minTy = -(zoom - 1) * stageH;

  return {
    zoom,
    tx: Math.max(minTx, Math.min(0, rawTx)),
    ty: Math.max(minTy, Math.min(0, rawTy)),
    rotX: t0.rotX + (t1.rotX - t0.rotX) * p,
    rotY: t0.rotY + (t1.rotY - t0.rotY) * p,
    rotZ: t0.rotZ + (t1.rotZ - t0.rotZ) * p,
    persp: t0.persp + (t1.persp - t0.persp) * p,
  };
}

/**
 * Linear-grade machined warm-obsidian desktop bezel stage (`v15`).
 *
 * - Moves chapter identity strictly OUTSIDE the bezel into a clean Linear outer-margin header
 *   + live micro-progress hairline (zero overlap on sidebar avatars/settings icons).
 * - Supports native-HiDPI-gated focal `cameraTrack` push-ins & 2.5D architectural glides.
 * - Strictly `<= 1` `<OffthreadVideo>` decoder per frame (`0` during opening/closing bridges).
 */
export const DesktopSpotFrame: React.FC<DesktopSpotFrameProps> = ({
  videoSrc,
  firstFrameSrc,
  tailImageSrc,
  bridgeFrames = 30,
  chapterLabel,
  chapterSubtitle,
  accentColor = KITE_THEME.champagneGold,
  pushStartSec,
  liveSec,
  startFromSec = 0,
  captureWidth = 2160,
  captureHeight = 1350,
  fadeInFrames = 0,
  suppressCanvas = false,
  sceneFrames,
  disableTailFade = false,
  cameraTrack,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, width: canvasW, height: canvasH, durationInFrames } = useVideoConfig();
  const totalFrames = sceneFrames ?? durationInFrames;
  const isPortrait = canvasH > canvasW;

  const inBridgeFrames = firstFrameSrc ? Math.max(0, bridgeFrames) : 0;
  const outBridgeFrames = Math.max(0, bridgeFrames);

  const captureAspect = captureWidth / captureHeight;
  // Reserve clean 52px top outer-margin headroom for Linear header bar + balanced vertical poise
  const maxStageH = isPortrait ? Math.round(canvasH * 0.52) : Math.round(canvasH * 0.875);
  const maxStageW = isPortrait ? Math.round(canvasW * 0.94) : Math.round(canvasW * 0.89);

  let stageH = maxStageH;
  let stageW = Math.round(stageH * captureAspect);
  if (stageW > maxStageW) {
    stageW = maxStageW;
    stageH = Math.round(stageW / captureAspect);
  }

  const holdEndFrame = Math.max(
    1,
    Math.min(Math.round(pushStartSec * fps) + inBridgeFrames, Math.round(totalFrames * 0.45)),
  );
  const glideEndFrame = holdEndFrame + 90;
  const pullBackStartFrame = Math.min(
    Math.max(1, totalFrames - 20),
    Math.max(glideEndFrame + 60, totalFrames - 56),
  );
  const maxTailStart = Math.max(inBridgeFrames + 1, totalFrames - outBridgeFrames);
  const slotLiveFrames = Math.max(1, maxTailStart - inBridgeFrames);
  const slotLiveSec = slotLiveFrames / fps;
  const usableLiveSec = Math.max(0.5, liveSec - 0.04);
  const playbackRate =
    usableLiveSec > slotLiveSec
      ? Number(Math.min(2.05, usableLiveSec / slotLiveSec).toFixed(3))
      : 1.0;
  const liveEndFrame = Math.min(
    maxTailStart,
    Math.max(inBridgeFrames + 1, inBridgeFrames + Math.round((usableLiveSec / playbackRate) * fps)),
  );

  // Subtle architectural whole-bezel scale when no explicit cameraTrack is provided
  const bezelScale = cameraTrack
    ? interpolate(frame, [0, Math.max(1, totalFrames - 1)], [0.992, 1.006], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : (() => {
        if (frame <= holdEndFrame) {
          return interpolate(frame, [0, holdEndFrame], [0.978, 0.986], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
        }
        if (frame <= glideEndFrame) {
          return interpolate(frame, [holdEndFrame, glideEndFrame], [0.986, 1.018], {
            easing: KITE_MOTION.easeCinematic,
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
        }
        if (frame <= pullBackStartFrame) {
          return interpolate(frame, [glideEndFrame, pullBackStartFrame], [1.018, 1.024], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
        }
        return interpolate(frame, [pullBackStartFrame, totalFrames], [1.024, 0.996], {
          easing: KITE_MOTION.easeCinematic,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
      })();

  // Native HiDPI sharpness gate: never zoom beyond native capture pixel density (up to 1.42x)
  const nativeHeadroom = captureWidth > 0 ? captureWidth / stageW : 1.0;
  const maxAllowedZoom = Math.min(1.42, Math.max(1.0, nativeHeadroom));
  const camera = evaluateSpotCamera(frame, cameraTrack, stageW, stageH, maxAllowedZoom);
  const hasTilt =
    Math.abs(camera.rotX) > 0.01 ||
    Math.abs(camera.rotY) > 0.01 ||
    Math.abs(camera.rotZ) > 0.01;

  const bezelTransform = hasTilt
    ? `perspective(${Math.round(camera.persp)}px) rotateX(${camera.rotX.toFixed(3)}deg) rotateY(${camera.rotY.toFixed(3)}deg) rotateZ(${camera.rotZ.toFixed(3)}deg) scale(${bezelScale.toFixed(5)})`
    : `scale(${bezelScale.toFixed(5)})`;

  // Seamless hold on opening first-frame bridge & settled final frame
  const headHoldOpacity =
    firstFrameSrc && inBridgeFrames > 0
      ? interpolate(frame, [inBridgeFrames, inBridgeFrames + 3], [1, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0;
  const tailHoldOpacity = interpolate(frame, [liveEndFrame - 3, liveEndFrame], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Outer-margin Linear header entrance & subtle chapter progress hairline
  const headerOpacity = interpolate(frame, [4, 22], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const progressPct = Math.max(0, Math.min(100, (frame / Math.max(1, totalFrames - 1)) * 100));

  const enterOpacity =
    fadeInFrames > 0
      ? interpolate(frame, [0, fadeInFrames], [0, 1], {
          easing: KITE_MOTION.easeCinematic,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  const tailFadeOpacity = disableTailFade
    ? 1
    : interpolate(
        frame,
        [Math.max(0, totalFrames - 20), totalFrames],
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
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          paddingTop: isPortrait ? 0 : 18,
          opacity: enterOpacity * tailFadeOpacity,
        }}
      >
        {/* Wrapper holding outer-margin Linear header + machined hardware bezel */}
        <div
          style={{
            position: 'relative',
            width: stageW,
            height: stageH,
            transform: bezelTransform,
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
        >
          {/* Linear Outer-Margin Header Bar (strictly outside bezel — zero overlap on desktop UI) */}
          <div
            style={{
              position: 'absolute',
              bottom: '100%',
              left: 2,
              right: 2,
              marginBottom: isPortrait ? 14 : 11,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              opacity: headerOpacity,
              transform: `translate3d(0, ${interpolate(headerOpacity, [0, 1], [4, 0]).toFixed(2)}px, 0)`,
              pointerEvents: 'none',
              userSelect: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: accentColor,
                  boxShadow: `0 0 0 3px ${accentColor}26`,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: isPortrait ? 12 : 11.5,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  textTransform: 'uppercase',
                  color: '#e5e7eb',
                  lineHeight: 1,
                }}
              >
                {chapterLabel}
              </span>
              {chapterSubtitle ? (
                <>
                  <span style={{ color: 'rgba(255, 255, 255, 0.18)', fontFamily: KITE_THEME.fontMono, fontSize: 11 }}>/</span>
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: isPortrait ? 13 : 12.5,
                      fontWeight: 400,
                      color: LINEAR_STAGE.textInkMuted,
                      letterSpacing: '-0.005em',
                      lineHeight: 1,
                    }}
                  >
                    {chapterSubtitle}
                  </span>
                </>
              ) : null}
            </div>

            {/* Crisp Linear micro-progress hairline */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div
                style={{
                  width: isPortrait ? 90 : 126,
                  height: 2,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: 'rgba(255, 255, 255, 0.08)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${progressPct.toFixed(2)}%`,
                    height: '100%',
                    borderRadius: KITE_THEME.radiusPill,
                    background: `linear-gradient(90deg, ${accentColor}99 0%, ${accentColor} 100%)`,
                  }}
                />
              </div>
            </div>
          </div>

          {/* Machined Warm-Obsidian Hardware Bezel */}
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              borderRadius: EDITORIAL_STAGE.borderRadiusOuter,
              padding: 1,
              background: `linear-gradient(180deg, ${accentColor}38 0%, rgba(255, 255, 255, 0.14) 24%, rgba(255, 255, 255, 0.05) 100%)`,
              boxShadow: LINEAR_STAGE.shadowDeep,
              boxSizing: 'border-box',
            }}
          >
            {/* Top 1px specular glass edge */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '12%',
                right: '12%',
                top: 0,
                height: 1,
                background: LINEAR_STAGE.specularRim,
                opacity: 0.72,
                pointerEvents: 'none',
                zIndex: 4,
              }}
            />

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
              {/* HiDPI Internal Focal Camera Container (zero outer chrome clipping) */}
              <div
                style={{
                  position: 'relative',
                  width: stageW,
                  height: stageH,
                  transformOrigin: '0 0',
                  transform: `translate3d(${camera.tx.toFixed(2)}px, ${camera.ty.toFixed(2)}px, 0) scale(${camera.zoom.toFixed(5)})`,
                  willChange: 'transform',
                }}
              >
                {frame >= inBridgeFrames && frame <= liveEndFrame ? (
                  inBridgeFrames > 0 ? (
                    <Sequence
                      from={inBridgeFrames}
                      durationInFrames={Math.max(1, liveEndFrame - inBridgeFrames + 1)}
                      layout="none"
                    >
                      <OffthreadVideo
                        src={staticFile(videoSrc)}
                        startFrom={Math.max(0, Math.round(startFromSec * fps))}
                        playbackRate={playbackRate}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'contain',
                          display: 'block',
                        }}
                      />
                    </Sequence>
                  ) : (
                    <OffthreadVideo
                      src={staticFile(videoSrc)}
                      startFrom={Math.max(0, Math.round(startFromSec * fps))}
                      playbackRate={playbackRate}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        display: 'block',
                      }}
                    />
                  )
                ) : null}
                {firstFrameSrc && headHoldOpacity > 0.005 ? (
                  <Img
                    src={staticFile(firstFrameSrc)}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: '100%',
                      height: '100%',
                      objectFit: 'contain',
                      opacity: headHoldOpacity,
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

              {/* Concentric inset top specular sheen */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: EDITORIAL_STAGE.borderRadiusInner,
                  boxShadow: KITE_THEME.insetHighlight,
                  pointerEvents: 'none',
                }}
              />
            </div>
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
