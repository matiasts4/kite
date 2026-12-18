import React from 'react';
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosVoiceStage } from '../components/ArgosVoiceStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { Spot06AudioTrack } from '../spotAudio';
import { SPOT_06_ARGOS_VOICE_PACKS } from '../spotsConfig';
import { EDITORIAL_STAGE, KITE_MOTION, KITE_THEME } from '../theme';

export interface Spot06ArgosVoicePacksProps {
  enableSpotAudio?: boolean;
  enableAudio?: boolean;
  sceneFrames?: number;
  disableTailFade?: boolean;
}

const PHASE_2_FRAME = 136;
const PHASE_3_FRAME = 276;

/**
 * Spot 06 — Argos Voice & Character Packs v1.2 (`7.00s`, `420f` @ 60fps)
 *
 * Unhurried 3-phase showcase (`Listening` -> `Surge · Cast` -> `Character Packs v1.2`)
 * built on the unified `EditorialStageCard`-based `ArgosVoiceStage`, with subtle
 * `0.985 -> 1.015` architectural drift, opening chapter whisper pill, and `20f` tail fade.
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
    [0.985, 1.015],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Subtle opening chapter whisper pill (0..2.4s = 0..144f)
  const slateOpacity = interpolate(frame, [8, 28, 114, 144], [0, 1, 1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Crisp 20f fade-to-black tail (disabled when TransitionSeries handles dissolve)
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
            phase2Sec: Number((PHASE_2_FRAME / fps).toFixed(3)),
            phase3Sec: Number((PHASE_3_FRAME / fps).toFixed(3)),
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
            phase2Frame={PHASE_2_FRAME}
            phase3Frame={PHASE_3_FRAME}
            sceneFrames={totalFrames}
          />
        </div>

        {slateOpacity > 0.005 ? (
          <div
            style={{
              position: 'absolute',
              left: 44,
              bottom: 36,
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
                    backgroundColor: EDITORIAL_STAGE.accents.cyan,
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
                  05 · ARGOS VOICE &amp; PACKS
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
