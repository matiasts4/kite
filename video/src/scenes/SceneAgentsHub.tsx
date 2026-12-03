import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { CinemaDesktop, evaluateCameraTrack } from '../components/CinemaDesktop';
import { EXPO_OUT, SceneCaption } from '../components/EditorialCopy';
import { computeClipPlayback, SCENE_DURATIONS } from '../config';
import { KITE_THEME } from '../theme';

export const SceneAgentsHub: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;
  const duration = SCENE_DURATIONS.agentsHub;

  const entry = interpolate(frame, [0, 24], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const cam = evaluateCameraTrack(frame, [
    { frame: 0, zoom: 1.0, focusX: 0.5, focusY: 0.5 },
    { frame: duration, zoom: 1.05, focusX: 0.54, focusY: 0.36 },
  ]);

  const playback = computeClipPlayback('05-agents-hub.mp4', duration, {
    startSec: 0,
    tailMarginSec: 0.25,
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
          videoSrc="captures/05-agents-hub.mp4"
          width={frameW}
          height={frameH}
          startFromFrame={playback.startFromFrame}
          playbackRate={playback.playbackRate}
          zoom={cam.zoom}
          focusX={cam.focusX}
          focusY={cam.focusY}
          rotateX={interpolate(entry, [0, 1], [3, 0.4])}
          rotateY={interpolate(frame, [0, duration], [0.9, -0.9], {
            extrapolateRight: 'clamp',
          })}
          translateY={interpolate(entry, [0, 1], [20, 0])}
          opacity={entry}
          rimGlow="rgba(56, 232, 255, 0.12)"
        />
      </AbsoluteFill>

      <SceneCaption
        index="05"
        label="AGENTS WORKSPACE HUB"
        headline="Agents, templates, and native runtimes."
        detail="Local-first playbooks, bundled specialists, and automated engine health detection."
        enterFrame={18}
        fadeOutFrame={210}
        accent={KITE_THEME.accentCyan}
      />
    </MoonlightStage>
  );
};
