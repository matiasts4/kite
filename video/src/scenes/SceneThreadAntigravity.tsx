import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { CinemaDesktop, evaluateCameraTrack } from '../components/CinemaDesktop';
import { EXPO_OUT, SceneCaption } from '../components/EditorialCopy';
import { CAPTURE_MANIFEST, computeClipPlayback, SCENE_DURATIONS } from '../config';
import { KITE_THEME } from '../theme';

export const SceneThreadAntigravity: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;
  const duration = SCENE_DURATIONS.threadAntigravity;

  const pickerFocus = CAPTURE_MANIFEST.keyframes?.['01b-model-picker-key.png']?.modelPicker;
  const pickerX = pickerFocus?.nx ?? 0.496;
  const pickerY = pickerFocus?.ny ?? 0.404;

  const entry = interpolate(frame, [0, 26], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const cam = evaluateCameraTrack(frame, [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5 },
    { frame: 75, zoom: 1.0, focusX: pickerX, focusY: 0.42 },
    { frame: 155, zoom: 1.26, focusX: pickerX, focusY: Math.max(0.28, pickerY - 0.03) },
    { frame: 410, zoom: 1.26, focusX: pickerX, focusY: Math.max(0.28, pickerY - 0.03) },
    { frame: 520, zoom: 1.02, focusX: 0.52, focusY: 0.36 },
    { frame: duration, zoom: 1.04, focusX: 0.52, focusY: 0.36 },
  ]);

  const playback = computeClipPlayback('01-antigravity-thread.mp4', duration, {
    startSec: 0.35,
    tailMarginSec: 0.3,
  });

  const frameH = isVertical ? 640 : 960;
  const frameW = Math.round(frameH * 1.6);

  return (
    <MoonlightStage
      wallpaperOpacity={0.18}
      overheadGlow="rgba(148, 197, 255, 0.12)"
      secondaryGlow="rgba(56, 232, 255, 0.05)"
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
          videoSrc="captures/01-antigravity-thread.mp4"
          width={frameW}
          height={frameH}
          startFromFrame={playback.startFromFrame}
          playbackRate={playback.playbackRate}
          zoom={cam.zoom}
          focusX={cam.focusX}
          focusY={cam.focusY}
          rotateX={interpolate(entry, [0, 1], [3.5, 0.6])}
          rotateY={interpolate(frame, [0, duration], [1.2, -1.0], {
            extrapolateRight: 'clamp',
          })}
          translateY={interpolate(entry, [0, 1], [22, 0])}
          opacity={entry}
          rimGlow="rgba(56, 232, 255, 0.14)"
        />
      </AbsoluteFill>

      <SceneCaption
        index="01"
        label="ANTIGRAVITY · GEMINI 4 NEON"
        headline="Connected out of the box."
        detail="Pick your model mid-thread and stream structured tool checks over frosted Claro de Luna glass."
        enterFrame={18}
        fadeOutFrame={235}
        accent={KITE_THEME.accentCyan}
      />
    </MoonlightStage>
  );
};
