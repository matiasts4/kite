import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { CinemaDesktop, evaluateCameraTrack } from '../components/CinemaDesktop';
import { EXPO_OUT, SceneCaption } from '../components/EditorialCopy';
import { computeClipPlayback, SCENE_DURATIONS } from '../config';
import { KITE_THEME } from '../theme';

export const SceneSwarmLive: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;
  const duration = SCENE_DURATIONS.swarmLive;

  const entry = interpolate(frame, [0, 26], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const cam = evaluateCameraTrack(frame, [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5 },
    { frame: 175, zoom: 1.0, focusX: 0.72, focusY: 0.44 },
    { frame: 270, zoom: 1.22, focusX: 1.0, focusY: 0.44 },
    { frame: 760, zoom: 1.22, focusX: 1.0, focusY: 0.46 },
    { frame: 870, zoom: 1.0, focusX: 0.65, focusY: 0.48 },
    { frame: duration, zoom: 1.02, focusX: 0.65, focusY: 0.48 },
  ]);

  const playback = computeClipPlayback('02-swarm-live.mp4', duration, {
    startSec: 1.1,
    tailMarginSec: 0.3,
  });

  const frameH = isVertical ? 640 : 960;
  const frameW = Math.round(frameH * 1.6);

  return (
    <MoonlightStage
      wallpaperOpacity={0.18}
      overheadGlow="rgba(148, 197, 255, 0.12)"
      secondaryGlow="rgba(52, 211, 153, 0.05)"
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
          videoSrc="captures/02-swarm-live.mp4"
          width={frameW}
          height={frameH}
          startFromFrame={playback.startFromFrame}
          playbackRate={playback.playbackRate}
          zoom={cam.zoom}
          focusX={cam.focusX}
          focusY={cam.focusY}
          rotateX={interpolate(entry, [0, 1], [3.5, 0.6])}
          rotateY={interpolate(frame, [0, duration], [1.0, -1.2], {
            extrapolateRight: 'clamp',
          })}
          translateY={interpolate(entry, [0, 1], [22, 0])}
          opacity={entry}
          rimGlow="rgba(52, 211, 153, 0.14)"
        />
      </AbsoluteFill>

      <SceneCaption
        index="02"
        label="PARALLEL SWARMS"
        headline="Specialists working in concert."
        detail="Real RightDock Swarm Board, cascading posts, live SVG topology graph, and roster state."
        enterFrame={18}
        fadeOutFrame={240}
        accent={KITE_THEME.accentEmerald}
      />
    </MoonlightStage>
  );
};
