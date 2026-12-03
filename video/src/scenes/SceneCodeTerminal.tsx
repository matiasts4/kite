import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { CinemaDesktop, evaluateCameraTrack } from '../components/CinemaDesktop';
import { EXPO_OUT, SceneCaption } from '../components/EditorialCopy';
import { CAPTURE_MANIFEST, computeClipPlayback, SCENE_DURATIONS } from '../config';
import { KITE_THEME } from '../theme';

export const SceneCodeTerminal: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;
  const duration = SCENE_DURATIONS.codeTerminal;

  const toggleFocus = CAPTURE_MANIFEST.keyframes?.['03-mode-switch-code-key.png']?.workModeToggle;
  const toggleX = toggleFocus?.nx ?? 0.5;
  const toggleY = toggleFocus?.ny ?? 0.024;

  const entry = interpolate(frame, [0, 22], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const cam = evaluateCameraTrack(frame, [
    { frame: 0, zoom: 1.0, focusX: toggleX, focusY: Math.max(0.025, toggleY) },
    { frame: 55, zoom: 1.38, focusX: toggleX, focusY: Math.max(0.025, toggleY) },
    { frame: 185, zoom: 1.38, focusX: toggleX, focusY: Math.max(0.025, toggleY) },
    { frame: 295, zoom: 1.0, focusX: 0.45, focusY: 0.38 },
    { frame: duration, zoom: 1.03, focusX: 0.45, focusY: 0.4 },
  ]);

  const playback = computeClipPlayback('03-mode-switch-code.mp4', duration, {
    startSec: 0,
    tailMarginSec: 0.25,
  });

  const frameH = isVertical ? 640 : 960;
  const frameW = Math.round(frameH * 1.6);

  return (
    <MoonlightStage
      wallpaperOpacity={0.18}
      overheadGlow="rgba(148, 197, 255, 0.12)"
      secondaryGlow="rgba(56, 232, 255, 0.055)"
      gridOpacity={0.025}
    >
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <CinemaDesktop
          videoSrc="captures/03-mode-switch-code.mp4"
          width={frameW}
          height={frameH}
          startFromFrame={playback.startFromFrame}
          playbackRate={playback.playbackRate}
          zoom={cam.zoom}
          focusX={cam.focusX}
          focusY={cam.focusY}
          rotateX={interpolate(entry, [0, 1], [3, 0.5])}
          rotateY={interpolate(frame, [0, duration], [-0.9, 0.9], {
            extrapolateRight: 'clamp',
          })}
          translateY={interpolate(entry, [0, 1], [20, 0])}
          opacity={entry}
          rimGlow="rgba(56, 232, 255, 0.14)"
        />
      </AbsoluteFill>

      <SceneCaption
        index="03"
        label="NATIVE CONPTY + KITE CTX"
        headline="Instant mode switch. Real context engine."
        detail="Translucent ConPTY canvas terminal executing lossless AST reads and 85.7% stream compression."
        enterFrame={220}
        fadeOutFrame={495}
        accent={KITE_THEME.accentCyan}
      />
    </MoonlightStage>
  );
};
