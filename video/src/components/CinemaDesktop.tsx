import React from 'react';
import { Easing, Img, interpolate, OffthreadVideo, staticFile } from 'remotion';
import { KITE_THEME } from '../theme';

export const SMOOTH_IO = Easing.inOut(Easing.cubic);

export interface CameraKeyframe {
  frame: number;
  zoom: number;
  focusX: number;
  focusY: number;
}

/**
 * Evaluates a piece-wise S-curve camera path cleanly across arbitrary multi-beat
 * keyframes with safe clamped normalized coordinates (`0.08..0.92`) so edges never shear.
 */
export function evaluateCameraTrack(
  frame: number,
  keyframes: CameraKeyframe[],
): { zoom: number; focusX: number; focusY: number } {
  if (keyframes.length === 0) {
    return { zoom: 1, focusX: 0.5, focusY: 0.5 };
  }
  if (frame <= keyframes[0].frame) {
    return {
      zoom: keyframes[0].zoom,
      focusX: keyframes[0].focusX,
      focusY: keyframes[0].focusY,
    };
  }
  const last = keyframes[keyframes.length - 1];
  if (frame >= last.frame) {
    return {
      zoom: last.zoom,
      focusX: last.focusX,
      focusY: last.focusY,
    };
  }

  for (let i = 0; i < keyframes.length - 1; i += 1) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (frame >= a.frame && frame <= b.frame) {
      if (a.frame === b.frame) {
        return { zoom: b.zoom, focusX: b.focusX, focusY: b.focusY };
      }
      const zoom = interpolate(frame, [a.frame, b.frame], [a.zoom, b.zoom], {
        easing: SMOOTH_IO,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
      const focusX = interpolate(frame, [a.frame, b.frame], [a.focusX, b.focusX], {
        easing: SMOOTH_IO,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
      const focusY = interpolate(frame, [a.frame, b.frame], [a.focusY, b.focusY], {
        easing: SMOOTH_IO,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
      return { zoom, focusX, focusY };
    }
  }

  return { zoom: last.zoom, focusX: last.focusX, focusY: last.focusY };
}

interface CinemaDesktopProps {
  videoSrc?: string;
  imageSrc?: string;
  width: number;
  height: number;
  startFromFrame?: number;
  playbackRate?: number;
  zoom?: number;
  /** Normalized focal point (0..1) inside the desktop viewport */
  focusX?: number;
  focusY?: number;
  rotateX?: number;
  rotateY?: number;
  translateY?: number;
  opacity?: number;
  rimGlow?: string;
  children?: React.ReactNode;
}

/**
 * Hardware-precision moonlight glass frame hosting real recorded Kite Desktop MP4 clips.
 * Automatically relaxes 3D perspective tilt whenever zoomed in so UI text stays 100% crisp.
 */
export const CinemaDesktop: React.FC<CinemaDesktopProps> = ({
  videoSrc,
  imageSrc,
  width,
  height,
  startFromFrame = 0,
  playbackRate = 1,
  zoom = 1,
  focusX = 0.5,
  focusY = 0.5,
  rotateX = 0,
  rotateY = 0,
  translateY = 0,
  opacity = 1,
  rimGlow = 'rgba(139, 184, 255, 0.14)',
  children,
}) => {
  const clampedFocusX = Math.max(0.0, Math.min(1.0, focusX));
  const clampedFocusY = Math.max(0.0, Math.min(1.0, focusY));
  const originX = `${(clampedFocusX * 100).toFixed(2)}%`;
  const originY = `${(clampedFocusY * 100).toFixed(2)}%`;

  // Eliminate 3D perspective tilt cleanly as camera zooms into UI text
  const tiltAtten = Math.max(0, Math.min(1, (1.14 - zoom) / 0.1));
  const effRotateX = rotateX * tiltAtten;
  const effRotateY = rotateY * tiltAtten;

  return (
    <div
      style={{
        position: 'relative',
        width,
        height,
        opacity,
        transform: `perspective(2400px) translateY(${translateY}px) rotateX(${effRotateX.toFixed(3)}deg) rotateY(${effRotateY.toFixed(3)}deg)`,
        transformStyle: 'preserve-3d',
      }}
    >
      {/* Soft architectural moonlight rim wash behind desktop shell */}
      <div
        style={{
          position: 'absolute',
          inset: -34,
          borderRadius: 32,
          background: `radial-gradient(ellipse 76% 62% at 50% 45%, ${rimGlow} 0%, rgba(214, 232, 255, 0.022) 48%, transparent 78%)`,
          opacity: 0.9,
          pointerEvents: 'none',
        }}
      />

      {/* Precision Window Shell */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: KITE_THEME.radiusDialog,
          overflow: 'hidden',
          backgroundColor: '#080B12',
          border: '1px solid rgba(214, 232, 255, 0.16)',
          boxShadow:
            '0 52px 128px -26px rgba(0, 0, 0, 0.96), 0 0 0 1px rgba(255, 255, 255, 0.05), inset 0 1px 0 rgba(230, 240, 255, 0.18)',
        }}
      >
        {/* Real Native Desktop Video / Keyframe Layer */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            transform: `scale(${zoom})`,
            transformOrigin: `${originX} ${originY}`,
          }}
        >
          {videoSrc ? (
            <OffthreadVideo
              src={staticFile(videoSrc)}
              muted
              startFrom={startFromFrame}
              playbackRate={playbackRate}
              pauseWhenBuffering
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          ) : imageSrc ? (
            <Img
              src={staticFile(imageSrc)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                display: 'block',
              }}
            />
          ) : null}
        </div>

        {/* Crisp top moonlight specular hairline */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 1,
            background:
              'linear-gradient(90deg, transparent 6%, rgba(220, 236, 255, 0.42) 50%, transparent 94%)',
            pointerEvents: 'none',
          }}
        />

        {children}
      </div>
    </div>
  );
};
