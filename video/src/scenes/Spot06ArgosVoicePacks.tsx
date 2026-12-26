import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosVoiceStage } from '../components/ArgosVoiceStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { TIMELINE_CUES } from '../config';
import { Spot06AudioTrack } from '../spotAudio';
import { SPOT_06_ARGOS_VOICE_PACKS } from '../spotsConfig';
import { KITE_MOTION } from '../theme';

export interface Spot06ArgosVoicePacksProps {
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

/**
 * Spot 06 — Argos Voice & Bot Studio Living Cast (`6.50s`, `390f` @ 60fps)
 *
 * Linear spatial showcase: real frosted `VoiceTeleprompterDock` + `VoiceCallBar` + 3-layer
 * harmonic `VoiceWaveRibbonSvg` transitioning smoothly into the 5-pedestal 60fps Studio 3D
 * & Anime PixelFX Bot Studio gallery.
 */
export const Spot06ArgosVoicePacks: React.FC<Spot06ArgosVoicePacksProps> = ({
  enableSpotAudio = true,
  enableAudio = true,
  sceneFrames = SPOT_06_ARGOS_VOICE_PACKS.durationInFrames,
  disableTailFade = false,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const totalFrames = sceneFrames;
  const shouldPlayAudio = enableSpotAudio && enableAudio;

  const driftScale = interpolate(
    frame,
    [0, Math.max(1, totalFrames - 1)],
    [0.99, 1.014],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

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

  return (
    <ObsidianCanvas mood="neutral">
      {shouldPlayAudio ? (
        <Spot06AudioTrack
          cues={{
            phase2Sec: Number((TIMELINE_CUES.argosVoicePhase2Local / fps).toFixed(3)),
            phase3Sec: Number((TIMELINE_CUES.argosVoicePhase3Local / fps).toFixed(3)),
            durationSec: totalFrames / fps,
          }}
        />
      ) : null}
      <AbsoluteFill
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: tailFadeOpacity,
        }}
      >
        <div
          style={{
            transform: `scale(${driftScale.toFixed(5)})`,
            willChange: 'transform',
          }}
        >
          <ArgosVoiceStage
            phase2Frame={TIMELINE_CUES.argosVoicePhase2Local}
            phase3Frame={TIMELINE_CUES.argosVoicePhase3Local}
            sceneFrames={totalFrames}
          />
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
