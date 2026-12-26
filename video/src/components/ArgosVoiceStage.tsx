import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  PixelPackSprite,
  Studio3DSprite,
  VoiceWaveRibbonSvg,
} from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';

export interface ArgosVoiceStageProps {
  /** Local frame when Phase 2 (`SURGE · DISPATCH`) ignites (default 114 inside 390f). */
  phase2Frame?: number;
  /** Local frame when Phase 3 (`BOT STUDIO · LIVING CAST`) opens (default 222 inside 390f). */
  phase3Frame?: number;
  /** Total duration of the scene in frames (default 390 = 6.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker pill override (default `"04 · ARGOS VOICE"`). */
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

const MicSvg: React.FC<{ size?: number; color?: string }> = ({ size = 15, color = '#e2e8f0' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

const SpeakerSvg: React.FC<{ size?: number; color?: string }> = ({ size = 15, color = '#e2e8f0' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

/**
 * Linear-Grade Spatial Argos Voice Console & Bot Studio Living Cast Showcase (`04 · ARGOS VOICE`).
 *
 *   - Phases 1–2 (`0..phase3Frame`): Authentic frosted-obsidian `VoiceCallBar` + `VoiceTeleprompterDock`
 *     with word-by-word karaoke spoken cursor, full-width 3-layer multi-harmonic `VoiceWaveRibbonSvg`,
 *     native 60fps Studio 3D `Argos Prime`, and cross-project dispatch pills.
 *   - Phase 3 (`phase3Frame..sceneFrames`): Smooth 2.5D spatial reveal into the 5-pedestal **Bot Studio**
 *     material & PixelFX showcase (`Plush Fleece`, `Liquid Chrome`, `CLOVER-POD`, `Jewel Crystal`, `Anime PixelFX`).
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

  // Crossfade between Voice Console (`0..phase3Frame`) and Bot Studio Gallery (`phase3Frame..end`)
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

  // Word-by-word karaoke cursor progress across Phases 1–2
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

  const stageW = isPortrait ? 900 : 1340;
  const stageH = isPortrait ? 780 : 620;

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
      {/* Phases 1–2: Real Frosted-Obsidian VoiceCallBar + VoiceTeleprompterDock */}
      {voiceOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 24,
            opacity: voiceOpacity,
            transform: `translate3d(0, ${interpolate(voiceOpacity, [0, 1], [-18, 0]).toFixed(2)}px, 0) scale(${interpolate(voiceOpacity, [0, 1], [0.95, 1]).toFixed(4)})`,
          }}
        >
          {/* Linear Section Eyebrow + Headline */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: statusAccent,
                  boxShadow: `0 0 0 3px ${statusAccent}28`,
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
              <span style={{ color: 'rgba(255,255,255,0.18)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: LINEAR_STAGE.textInkMuted }}>
                {isPhase2 ? 'DISPATCHING CROSS-PROJECT' : 'REALTIME VOICE TELEPROMPTER'}
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 38 : 48,
                fontWeight: 600,
                letterSpacing: '-0.036em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.06,
              }}
            >
              Speak once. Dispatch everywhere.
            </div>
          </div>

          {/* Authentic Frosted `VoiceCallBar` Pill */}
          <div
            style={{
              borderRadius: KITE_THEME.radiusPill,
              padding: 1,
              background: `linear-gradient(180deg, ${statusAccent}55 0%, rgba(255, 255, 255, 0.10) 100%)`,
              boxShadow: LINEAR_STAGE.shadowFloatingCard,
            }}
          >
            <div
              style={{
                borderRadius: KITE_THEME.radiusPill,
                background: 'linear-gradient(180deg, #141823 0%, #0b0d13 100%)',
                padding: '9px 18px',
                display: 'flex',
                alignItems: 'center',
                gap: 16,
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: statusAccent,
                  }}
                />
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

              <div style={{ width: 1, height: 16, backgroundColor: 'rgba(255,255,255,0.10)' }} />

              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: '#93c5fd', fontWeight: 600 }}>
                1.0×
              </span>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.10)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <MicSvg size={14} color={statusAccent} />
                </div>
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(255,255,255,0.10)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <SpeakerSvg size={14} color="#cbd5e1" />
                </div>
                <div
                  style={{
                    padding: '6px 12px',
                    borderRadius: KITE_THEME.radiusPill,
                    backgroundColor: 'rgba(239, 68, 68, 0.14)',
                    border: '1px solid rgba(239, 68, 68, 0.34)',
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 12,
                    fontWeight: 600,
                    color: '#fca5a5',
                    lineHeight: 1,
                  }}
                >
                  End
                </div>
              </div>
            </div>
          </div>

          {/* Machined `VoiceTeleprompterDock` Surface */}
          <div
            style={{
              width: isPortrait ? '100%' : 1080,
              borderRadius: KITE_THEME.radiusDialog,
              padding: 1,
              background: `linear-gradient(180deg, ${isPhase2 ? 'rgba(56,189,248,0.48)' : 'rgba(255,255,255,0.16)'} 0%, rgba(255,255,255,0.05) 100%)`,
              boxShadow: LINEAR_STAGE.shadowDeep,
              boxSizing: 'border-box',
            }}
          >
            <div
              style={{
                position: 'relative',
                borderRadius: innerRadius(KITE_THEME.radiusDialog),
                background: `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                padding: isPortrait ? '24px 24px 18px' : '28px 34px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: 20,
                overflow: 'hidden',
              }}
            >
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '12%',
                  right: '12%',
                  top: 0,
                  height: 1.5,
                  background: isPhase2 ? LINEAR_STAGE.cobaltRim : LINEAR_STAGE.specularRim,
                  opacity: 0.78,
                }}
              />

              {/* Top Row: Studio 3D Argos Prime + Word-by-Word Karaoke Transcript */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: isPortrait ? 'column' : 'row',
                  alignItems: 'center',
                  gap: isPortrait ? 18 : 28,
                }}
              >
                <div
                  style={{
                    width: 132,
                    height: 132,
                    borderRadius: KITE_THEME.radiusCard,
                    background: 'radial-gradient(circle at 50% 42%, #192136 0%, #090b10 86%)',
                    border: `1px solid ${statusAccent}44`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    transform: `scale(${(1 + surge * 0.04).toFixed(4)})`,
                  }}
                >
                  <Studio3DSprite
                    packId="studio3d"
                    archetype="coordinator"
                    emotion={isPhase2 ? 'happy' : 'working'}
                    size={126}
                  />
                </div>

                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {/* Word-by-word karaoke spoken line */}
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px 9px',
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: isPortrait ? 24 : 30,
                      fontWeight: 600,
                      letterSpacing: '-0.028em',
                      lineHeight: 1.24,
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
                                : 'rgba(148, 163, 184, 0.34)',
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

                  {/* Cross-Project Dispatch Targets */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    {[
                      { repo: 'kite-core', status: isPhase2 ? 'Dispatched · Running' : 'Listening', accent: KITE_THEME.opticalCyan },
                      { repo: 'checkout-web', status: isPhase2 ? 'Browser QA Queued' : 'Standby', accent: KITE_THEME.statusRunning },
                    ].map((target) => (
                      <div
                        key={target.repo}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '7px 13px',
                          borderRadius: KITE_THEME.radiusControl,
                          backgroundColor: LINEAR_STAGE.surfaceRecessed,
                          border: `1px solid ${isPhase2 ? `${target.accent}48` : 'rgba(255,255,255,0.09)'}`,
                          opacity: isPhase2 ? 1 : 0.65,
                          transform: `translate3d(${interpolate(surge, [0, 1], [6, 0]).toFixed(1)}px, 0, 0)`,
                        }}
                      >
                        <span
                          style={{
                            width: 6.5,
                            height: 6.5,
                            borderRadius: KITE_THEME.radiusPill,
                            backgroundColor: isPhase2 ? target.accent : '#64748b',
                          }}
                        />
                        <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, fontWeight: 600, color: '#f1f5f9' }}>
                          {target.repo}
                        </span>
                        <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11, color: isPhase2 ? target.accent : LINEAR_STAGE.textInkDim }}>
                          {target.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Real 3-Layer Multi-Harmonic Acoustic Wave Ribbon */}
              <div
                style={{
                  borderRadius: KITE_THEME.radiusControl,
                  backgroundColor: LINEAR_STAGE.surfaceRecessed,
                  border: '1px solid rgba(255,255,255,0.07)',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  height: 76,
                }}
              >
                <VoiceWaveRibbonSvg
                  localFrame={frame}
                  width={isPortrait ? 820 : 1008}
                  height={76}
                  amplitude={isPhase2 ? 1.0 : 0.72}
                  idSuffix="v15voice"
                />
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Phase 3: Bot Studio & Living Cast Gallery (60fps Studio 3D Materials + Anime PixelFX) */}
      {castOpacity > 0.005 ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 32,
            opacity: castOpacity,
            transform: `translate3d(0, ${interpolate(cast, [0, 1], [20, 0]).toFixed(2)}px, 0) scale(${interpolate(cast, [0, 1], [0.96, 1]).toFixed(4)})`,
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
                  boxShadow: '0 0 0 3px rgba(226, 192, 134, 0.20)',
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 600,
                  letterSpacing: '0.15em',
                  color: KITE_THEME.champagneGold,
                }}
              >
                BOT STUDIO · 60FPS 3D &amp; PIXELFX
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 38 : 48,
                fontWeight: 600,
                letterSpacing: '-0.036em',
                color: KITE_THEME.textPrimary,
                lineHeight: 1.06,
              }}
            >
              Give every agent a living presence.
            </div>
          </div>

          {/* 5 Machined Floating Obsidian Glass Pedestals */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: isPortrait ? 'repeat(3, 1fr)' : 'repeat(5, 1fr)',
              gap: isPortrait ? 16 : 20,
              width: '100%',
              alignItems: 'end',
            }}
          >
            {LIVING_CAST_PEDESTALS.map((item, idx) => {
              const pDelay = phase3Frame + idx * 4;
              const pop = spring({
                frame: Math.max(0, frame - pDelay),
                fps,
                config: { stiffness: 195, damping: 23, mass: 0.96 },
              });
              const p = Math.max(0, Math.min(1, pop));
              const liftY = item.elevated ? -18 : 0;

              return (
                <div
                  key={item.title}
                  style={{
                    borderRadius: KITE_THEME.radiusDialog,
                    padding: 1,
                    background: item.elevated
                      ? `linear-gradient(180deg, ${item.accent}78 0%, rgba(255,255,255,0.12) 50%, rgba(255,255,255,0.04) 100%)`
                      : `linear-gradient(180deg, ${item.accent}42 0%, rgba(255,255,255,0.08) 50%, rgba(255,255,255,0.03) 100%)`,
                    boxShadow: LINEAR_STAGE.shadowFloatingCard,
                    opacity: p,
                    transform: `translate3d(0, ${(liftY + interpolate(p, [0, 1], [22, 0])).toFixed(2)}px, 0) scale(${interpolate(p, [0, 1], [0.92, 1]).toFixed(4)})`,
                  }}
                >
                  <div
                    style={{
                      position: 'relative',
                      borderRadius: innerRadius(KITE_THEME.radiusDialog),
                      background: item.elevated
                        ? 'linear-gradient(180deg, #171a24 0%, #0a0c12 100%)'
                        : `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                      padding: item.elevated ? '22px 16px 20px' : '18px 14px 18px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 12,
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        left: '16%',
                        right: '16%',
                        top: 0,
                        height: 1.5,
                        background: `linear-gradient(90deg, transparent, ${item.accent}88 50%, transparent)`,
                      }}
                    />

                    <div
                      style={{
                        width: item.elevated ? 164 : 142,
                        height: item.elevated ? 164 : 142,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {item.kind === 'studio3d' ? (
                        <Studio3DSprite
                          packId={item.packId}
                          archetype={item.archetype}
                          emotion={item.emotion}
                          size={item.elevated ? 162 : 140}
                          phaseOffsetFrames={item.phaseOffsetFrames}
                        />
                      ) : (
                        <PixelPackSprite
                          packId="anime"
                          archetype="coordinator"
                          state="special"
                          aura="surge"
                          size={124}
                          phaseOffsetFrames={item.phaseOffsetFrames}
                          groundShadow
                        />
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5 }}>
                      <span
                        style={{
                          fontFamily: KITE_THEME.fontSans,
                          fontSize: item.elevated ? 18 : 16,
                          fontWeight: 600,
                          letterSpacing: '-0.02em',
                          color: KITE_THEME.textPrimary,
                          lineHeight: 1.1,
                        }}
                      >
                        {item.title}
                      </span>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: KITE_THEME.radiusPill,
                          backgroundColor: `${item.accent}18`,
                          border: `1px solid ${item.accent}3c`,
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 10.5,
                          fontWeight: 600,
                          color: item.accent,
                          lineHeight: 1.1,
                        }}
                      >
                        {item.material}
                      </span>
                    </div>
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
