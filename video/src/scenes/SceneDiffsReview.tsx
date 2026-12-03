import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { CinemaDesktop, evaluateCameraTrack } from '../components/CinemaDesktop';
import { EXPO_OUT, SceneCaption } from '../components/EditorialCopy';
import { computeClipPlayback, SCENE_DURATIONS } from '../config';
import { KITE_THEME } from '../theme';

export const SceneDiffsReview: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;
  const duration = SCENE_DURATIONS.diffsReview;

  const entry = interpolate(frame, [0, 24], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const cam = evaluateCameraTrack(frame, [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5 },
    { frame: 115, zoom: 1.0, focusX: 0.74, focusY: 0.46 },
    { frame: 205, zoom: 1.18, focusX: 1.0, focusY: 0.46 },
    { frame: 540, zoom: 1.18, focusX: 1.0, focusY: 0.48 },
    { frame: 645, zoom: 1.0, focusX: 0.64, focusY: 0.48 },
    { frame: duration, zoom: 1.0, focusX: 0.64, focusY: 0.48 },
  ]);

  const playback = computeClipPlayback('04-code-diffs-wide.mp4', duration, {
    startSec: 0,
    tailMarginSec: 0.25,
  });

  const frameH = isVertical ? 640 : 960;
  const frameW = Math.round(frameH * 1.6);

  return (
    <MoonlightStage
      wallpaperOpacity={0.18}
      overheadGlow="rgba(148, 197, 255, 0.12)"
      secondaryGlow="rgba(217, 188, 126, 0.05)"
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
          videoSrc="captures/04-code-diffs-wide.mp4"
          width={frameW}
          height={frameH}
          startFromFrame={playback.startFromFrame}
          playbackRate={playback.playbackRate}
          zoom={cam.zoom}
          focusX={cam.focusX}
          focusY={cam.focusY}
          rotateX={interpolate(entry, [0, 1], [3.5, 0.5])}
          rotateY={interpolate(frame, [0, duration], [-1.0, 1.0], {
            extrapolateRight: 'clamp',
          })}
          translateY={interpolate(entry, [0, 1], [20, 0])}
          opacity={entry}
          rimGlow="rgba(217, 188, 126, 0.12)"
        />
      </AbsoluteFill>

      <SceneCaption
        index="04"
        label="CODE & DIFFS"
        headline="Review every hunk without leaving flow."
        detail="Full-width unified Rust & TypeScript diffs docked beside live terminal verification."
        enterFrame={18}
        fadeOutFrame={210}
        accent={KITE_THEME.accentGold}
      />
    </MoonlightStage>
  );
};
