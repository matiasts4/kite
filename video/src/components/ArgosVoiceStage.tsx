import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  PixelPackSprite,
  Studio3DSprite,
  VoiceWaveRibbonSvg,
} from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface ArgosVoiceStageProps {
  /** Local frame when Phase 2 (`SURGE · DISPATCH`) ignites (default 114 inside 390f). */
  phase2Frame?: number;
  /** Local frame when Phase 3 (`BOT STUDIO · LIVING CAST`) opens (default 222 inside 390f). */
  phase3Frame?: number;
  /** Total duration of the scene in frames (default 390 = 6.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"04 · ARGOS VOICE"`). */
  kicker?: string;
}

const SPOKEN_WORDS = [
  'Audit',
  'webhook',
  'retries',
  'and',
  'verify',
  'checkout',
  'QA',
  'across',
  'kite-core.',
] as const;

type CastPedestal =
  | {
      kind: 'studio3d';
      title: string;
      material: string;
      accent: string;
      packId: Studio3DPackId;
      archetype: CharacterArchetype;
      emotion: Studio3DEmotion;
      elevated?: boolean;
      phaseOffsetFrames: number;
    }
  | {
      kind: 'pixel';
      title: string;
      material: string;
      accent: string;
      elevated?: boolean;
      phaseOffsetFrames: number;
    };

const LIVING_CAST_PEDESTALS: readonly CastPedestal[] = [
  {
    kind: 'studio3d',
    title: 'Honey Bear',
    material: 'Plush Fleece',
    accent: '#fbbf24',
    packId: 'studio3d-plush',
    archetype: 'alpha',
    emotion: 'happy',
    phaseOffsetFrames: 0,
  },
  {
    kind: 'studio3d',
    title: 'Silver Node',
    material: 'Liquid Chrome',
    accent: '#cbd5e1',
    packId: 'studio3d-chrome',
    archetype: 'arctic',
    emotion: 'working',
    phaseOffsetFrames: 12,
  },
  {
    kind: 'studio3d',
    title: 'Argos Prime',
    material: 'CLOVER-POD 3D',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d',
    archetype: 'coordinator',
    emotion: 'happy',
    elevated: true,
    phaseOffsetFrames: 24,
  },
  {
    kind: 'studio3d',
    title: 'Diamond Frost',
    material: 'Jewel Crystal',
    accent: KITE_THEME.opticalCyan,
    packId: 'studio3d-crystal',
    archetype: 'arctic',
    emotion: 'happy',
    phaseOffsetFrames: 36,
  },
  {
    kind: 'pixel',
    title: 'Anime Legends',
    material: 'PixelFX Aura',
    accent: '#818cf8',
    phaseOffsetFrames: 48,
  },
] as const;

const MicSvg: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#e2e8f0' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

const SpeakerSvg: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#e2e8f0' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

/**
 * Borderless Open-Stage Argos Voice Console & Bot Studio Living Cast Gallery (`04 · ARGOS VOICE`).
 *
 *   - Phases 1–2: Floating `VoiceCallBar` capsule -> free-standing 60fps Studio 3D `Argos Prime`
 *     paired with large open karaoke typography and an unobstructed full-width `VoiceWaveRibbonSvg`
 *     (zero heavy outer dock rectangle, zero square avatar box, zero waveform box).
 *   - Phase 3: 5 free-standing living figures on sculpted circular studio light pools (zero NFT-like square cards).
 */
export const ArgosVoiceStage: React.FC<ArgosVoiceStageProps> = ({
  phase2Frame: phase2Override,
  phase3Frame: phase3Override,
  sceneFrames: sceneFramesOverride,
  kicker = '04 · ARGOS VOICE',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const isPortrait = height > width;

  const totalFrames = sceneFramesOverride ?? durationInFrames;
  const phase2Frame = phase2Override ?? Math.round(totalFrames * 0.292);
  const phase3Frame = phase3Override ?? Math.round(totalFrames * 0.569);

  const isPhase3 = frame >= phase3Frame;
  const isPhase2 = frame >= phase2Frame && !isPhase3;

  const enterOpacity = interpolate(frame, [0, 22], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const surgeSpring =
    frame >= phase2Frame
      ? spring({ frame: frame - phase2Frame, fps, config: { stiffness: 190, damping: 24, mass: 1.0 } })
      : 0;
  const surge = Math.max(0, Math.min(1, surgeSpring));

  const castSpring =
    frame >= phase3Frame
      ? spring({ frame: frame - phase3Frame, fps, config: { stiffness: 165, damping: 24, mass: 1.1 } })
      : 0;
  const cast = Math.max(0, Math.min(1, castSpring));

  const voiceOpacity = interpolate(frame, [phase3Frame - 10, phase3Frame + 14], [1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const castOpacity = interpolate(frame, [phase3Frame + 4, phase3Frame + 24], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const spokenIndex = Math.min(
    SPOKEN_WORDS.length,
    Math.floor(
      interpolate(frame, [10, Math.max(60, phase2Frame + 42)], [1, SPOKEN_WORDS.length + 0.8], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      }),
    ),
  );

  const statusAccent = isPhase3
    ? KITE_THEME.champagneGold
    : isPhase2
      ? KITE_THEME.opticalCyan
      : KITE_THEME.statusRunning;

  const stageW = isPortrait ? 900 : 1420;
  const stageH = isPortrait ? 820 : 660;

  return (
    <div
      style={{
        position: 'relative',
        width: stageW,
        height: stageH,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: enterOpacity,
      }}
    >
      {/* Phases 1–2: Open Borderless Voice Stage */}
      {voiceOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 28,
            opacity: voiceOpacity,
            transform: `translate3d(0, ${interpolate(voiceOpacity, [0, 1], [-18, 0]).toFixed(2)}px, 0) scale(${interpolate(voiceOpacity, [0, 1], [0.96, 1]).toFixed(4)})`,
          }}
        >
          {/* Eyebrow + Editorial Headline */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: statusAccent,
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.15em',
                  color: statusAccent,
                }}
              >
                {kicker}
              </span>
              <span style={{ color: 'rgba(255,255,255,0.20)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: LINEAR_STAGE.textInkMuted }}>
                {isPhase2 ? 'DISPATCHING CROSS-PROJECT' : 'REALTIME VOICE TELEPROMPTER'}
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 40 : 50,
                fontWeight: 600,
                letterSpacing: '-0.038em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.05,
              }}
            >
              Speak once. Dispatch everywhere.
            </div>
          </div>

          {/* Authentic Minimal Floating `VoiceCallBar` Capsule */}
          <div
            style={{
              borderRadius: KITE_THEME.radiusPill,
              background: 'rgba(18, 22, 32, 0.78)',
              border: `1px solid ${statusAccent}44`,
              padding: '8px 16px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: statusAccent }} />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 13.5, fontWeight: 600, color: '#f8fafc' }}>
                Argos
              </span>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  color: LINEAR_STAGE.textInkMuted,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                00:0{Math.min(9, Math.floor(frame / 48) + 2)}
              </span>
            </div>
            <div style={{ width: 1, height: 14, backgroundColor: 'rgba(255,255,255,0.12)' }} />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: '#93c5fd', fontWeight: 600 }}>
              1.0×
            </span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <MicSvg size={14} color={statusAccent} />
              <SpeakerSvg size={14} color="#cbd5e1" />
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: 'rgba(239, 68, 68, 0.16)',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: '#fca5a5',
                  lineHeight: 1,
                }}
              >
                End
              </span>
            </div>
          </div>

          {/* Open Horizontal Voice Spotlight: Free-Standing Argos Prime + Open Karaoke Transcript */}
          <div
            style={{
              width: isPortrait ? '100%' : 1140,
              display: 'flex',
              flexDirection: isPortrait ? 'column' : 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: isPortrait ? 20 : 44,
              padding: '8px 0',
            }}
          >
            {/* Free-Standing 60fps Studio 3D Argos Prime (zero square avatar cage!) */}
            <div
              style={{
                position: 'relative',
                width: 168,
                height: 168,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                transform: `scale(${(1 + surge * 0.05).toFixed(4)})`,
              }}
            >
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  inset: -34,
                  borderRadius: 999,
                  background: `radial-gradient(circle at 50% 54%, ${statusAccent}28 0%, rgba(59,130,246,0.06) 44%, transparent 72%)`,
                }}
              />
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  bottom: 6,
                  width: 118,
                  height: 22,
                  borderRadius: 999,
                  background: `radial-gradient(ellipse at 50% 50%, ${statusAccent}32 0%, transparent 76%)`,
                }}
              />
              <Studio3DSprite
                packId="studio3d"
                archetype="coordinator"
                emotion={isPhase2 ? 'happy' : 'working'}
                size={162}
              />
            </div>

            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: isPortrait ? 'center' : 'flex-start',
                gap: 18,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: isPortrait ? 'center' : 'flex-start',
                  gap: '8px 11px',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 28 : 36,
                  fontWeight: 600,
                  letterSpacing: '-0.03em',
                  lineHeight: 1.22,
                }}
              >
                {SPOKEN_WORDS.map((word, idx) => {
                  const spoken = idx < spokenIndex;
                  const isCurrent = idx === spokenIndex - 1;
                  return (
                    <span
                      key={idx}
                      style={{
                        color: isCurrent
                          ? '#ffffff'
                          : spoken
                            ? '#e2e8f0'
                            : 'rgba(148, 163, 184, 0.30)',
                        borderBottom: isCurrent
                          ? `2px solid ${statusAccent}`
                          : '2px solid transparent',
                        paddingBottom: 2,
                      }}
                    >
                      {word}
                    </span>
                  );
                })}
              </div>

              {/* Quiet borderless inline dispatch readouts (zero dark pill boxes) */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 24,
                  opacity: isPhase2 ? 1 : 0.62,
                  transform: `translate3d(${interpolate(surge, [0, 1], [6, 0]).toFixed(1)}px, 0, 0)`,
                }}
              >
                {[
                  { repo: 'kite-core', status: isPhase2 ? 'Dispatched · Running' : 'Listening', accent: KITE_THEME.opticalCyan },
                  { repo: 'checkout-web', status: isPhase2 ? 'Browser QA Queued' : 'Standby', accent: KITE_THEME.statusRunning },
                ].map((target) => (
                  <div key={target.repo} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        width: 6.5,
                        height: 6.5,
                        borderRadius: KITE_THEME.radiusPill,
                        backgroundColor: isPhase2 ? target.accent : '#64748b',
                      }}
                    />
                    <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13, fontWeight: 600, color: '#f1f5f9' }}>
                      {target.repo}
                    </span>
                    <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: isPhase2 ? target.accent : LINEAR_STAGE.textInkDim }}>
                      {target.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Unobstructed Full-Width Multi-Harmonic Acoustic Wave Ribbon (zero bounding rectangle!) */}
          <div
            style={{
              width: isPortrait ? 860 : 1280,
              height: 86,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              WebkitMaskImage: 'linear-gradient(90deg, transparent 0%, black 12%, black 88%, transparent 100%)',
              maskImage: 'linear-gradient(90deg, transparent 0%, black 12%, black 88%, transparent 100%)',
            }}
          >
            <VoiceWaveRibbonSvg
              localFrame={frame}
              width={isPortrait ? 860 : 1280}
              height={86}
              amplitude={isPhase2 ? 1.0 : 0.72}
              idSuffix="v151voice"
            />
          </div>
        </div>
      ) : null}

      {/* Phase 3: Open Studio Turntable Living Cast (ZERO 5 square NFT boxes!) */}
      {castOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 38,
            opacity: castOpacity,
            transform: `translate3d(0, ${interpolate(cast, [0, 1], [18, 0]).toFixed(2)}px, 0) scale(${interpolate(cast, [0, 1], [0.96, 1]).toFixed(4)})`,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: KITE_THEME.champagneGold,
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.16em',
                  color: KITE_THEME.champagneGold,
                }}
              >
                BOT STUDIO · 60FPS 3D &amp; PIXELFX
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 40 : 50,
                fontWeight: 600,
                letterSpacing: '-0.038em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.05,
              }}
            >
              Give every agent a living presence.
            </div>
          </div>

          {/* 5 Free-Standing Living Figures Over Sculpted Elliptical Studio Light Pools */}
          <div
            style={{
              position: 'relative',
              display: 'grid',
              gridTemplateColumns: isPortrait ? 'repeat(3, 1fr)' : 'repeat(5, 1fr)',
              gap: isPortrait ? 20 : 28,
              width: '100%',
              alignItems: 'end',
              paddingTop: 12,
            }}
          >
            {/* Feathered stage horizon line running subtly behind the studio turntables */}
            {!isPortrait ? (
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '4%',
                  right: '4%',
                  bottom: 66,
                  height: 1,
                  background:
                    'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.10) 20%, rgba(226,192,134,0.22) 50%, rgba(255,255,255,0.10) 80%, transparent 100%)',
                  pointerEvents: 'none',
                }}
              />
            ) : null}

            {LIVING_CAST_PEDESTALS.map((item, idx) => {
              const pDelay = phase3Frame + idx * 4;
              const pop = spring({
                frame: Math.max(0, frame - pDelay),
                fps,
                config: { stiffness: 195, damping: 23, mass: 0.96 },
              });
              const p = Math.max(0, Math.min(1, pop));
              const arcLiftY = item.elevated ? -22 : idx === 1 || idx === 3 ? -8 : 4;

              return (
                <div
                  key={item.title}
                  style={{
                    position: 'relative',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 14,
                    opacity: p,
                    transform: `translate3d(0, ${(arcLiftY + interpolate(p, [0, 1], [24, 0])).toFixed(2)}px, 0) scale(${interpolate(p, [0, 1], [0.92, 1]).toFixed(4)})`,
                  }}
                >
                  {/* Free-standing figurine over glowing elliptical studio turntable disc */}
                  <div
                    style={{
                      position: 'relative',
                      width: item.elevated ? 204 : 172,
                      height: item.elevated ? 204 : 172,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {/* Atmospheric key halo */}
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        inset: -16,
                        borderRadius: 999,
                        background: `radial-gradient(circle at 50% 52%, ${item.accent}${item.elevated ? '26' : '18'} 0%, transparent 66%)`,
                      }}
                    />
                    {/* Sculpted studio floor disc + subtle concentric rim */}
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        bottom: 4,
                        width: item.elevated ? 156 : 128,
                        height: item.elevated ? 30 : 24,
                        borderRadius: 999,
                        background: `radial-gradient(ellipse at 50% 50%, ${item.accent}36 0%, ${item.accent}10 56%, transparent 78%)`,
                        border: `1px solid ${item.accent}34`,
                      }}
                    />

                    {item.kind === 'studio3d' ? (
                      <Studio3DSprite
                        packId={item.packId}
                        archetype={item.archetype}
                        emotion={item.emotion}
                        size={item.elevated ? 196 : 164}
                        phaseOffsetFrames={item.phaseOffsetFrames}
                      />
                    ) : (
                      <PixelPackSprite
                        packId="anime"
                        archetype="coordinator"
                        state="special"
                        aura="surge"
                        size={146}
                        phaseOffsetFrames={item.phaseOffsetFrames}
                        groundShadow
                      />
                    )}
                  </div>

                  {/* Clean floating title + colored material subtitle (zero pill/card borders) */}
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontSans,
                        fontSize: item.elevated ? 20 : 17.5,
                        fontWeight: 600,
                        letterSpacing: '-0.022em',
                        color: KITE_THEME.textPrimary,
                        lineHeight: 1.1,
                      }}
                    >
                      {item.title}
                    </span>
                    <span
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 11,
                        fontWeight: 500,
                        letterSpacing: '0.06em',
                        color: item.accent,
                        lineHeight: 1.1,
                      }}
                    >
                      {item.material}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
};
