import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME } from '../theme';
import { EditorialStageCard } from './EditorialStageCard';

export interface ArgosVoiceStageProps {
  /** Local frame when Phase 2 (`SURGE · CAST`) ignites. Calibrated to `durationInFrames` if omitted. */
  phase2Frame?: number;
  /** Local frame when Phase 3 (`CHARACTER PACKS v1.2`) opens. Calibrated to `durationInFrames` if omitted. */
  phase3Frame?: number;
  /** Total duration of the scene in frames (defaults to `useVideoConfig().durationInFrames`). */
  sceneFrames?: number;
  /** Optional chapter kicker pill override (defaults to `"04 · ARGOS VOICE"`). */
  kicker?: string;
}

interface PixelStripProps {
  src: string;
  frames: number;
  fps: number;
  size: number;
  startFrame?: number;
}

/**
 * Deterministic frame-pure horizontal sprite strip player.
 * Uses `useCurrentFrame()` + `translate3d` with `imageRendering: 'pixelated'`.
 * Zero CSS animations or transitions.
 */
const PixelStrip: React.FC<PixelStripProps> = ({
  src,
  frames,
  fps,
  size,
  startFrame = 0,
}) => {
  const globalFrame = useCurrentFrame();
  const local = Math.max(0, globalFrame - startFrame);
  const frameIdx = Math.floor((local * fps) / 60) % frames;

  return (
    <div
      style={{
        width: size,
        height: size,
        overflow: 'hidden',
        position: 'relative',
        flexShrink: 0,
      }}
    >
      <Img
        src={staticFile(src)}
        style={{
          width: frames * size,
          height: size,
          maxWidth: 'none',
          display: 'block',
          imageRendering: 'pixelated',
          transform: `translate3d(${-frameIdx * size}px, 0, 0)`,
        }}
      />
    </div>
  );
};

interface PackOrbProps {
  packId: 'spirits' | 'bots' | 'owls';
  title: string;
  subtitle: string;
  accent: string;
  auraState: 'idle' | 'active' | 'surge';
  spriteState: 'waiting' | 'working' | 'special';
  orbSize: number;
  spriteStartFrame?: number;
}

const PackOrb: React.FC<PackOrbProps> = ({
  packId,
  title,
  subtitle,
  accent,
  auraState,
  spriteState,
  orbSize,
  spriteStartFrame = 0,
}) => {
  const spriteSize = Math.round(orbSize * 0.75);
  const spriteFrames = spriteState === 'special' ? 12 : 8;
  const spriteFps = spriteState === 'special' ? 16 : 10;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div
        style={{
          position: 'relative',
          width: orbSize,
          height: orbSize,
          borderRadius: KITE_THEME.radiusPill,
          padding: 1.5,
          background: `linear-gradient(180deg, ${accent}88 0%, rgba(255, 255, 255, 0.14) 55%, ${accent}44 100%)`,
          boxShadow:
            '0 22px 48px -16px rgba(0, 0, 0, 0.90), 0 0 0 1px rgba(255, 255, 255, 0.04)',
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            borderRadius: KITE_THEME.radiusPill,
            background: 'radial-gradient(circle at 50% 42%, #131824 0%, #090a0d 82%)',
            boxShadow:
              'inset 0 1px 0 rgba(255, 255, 255, 0.12), inset 0 -10px 20px rgba(0, 0, 0, 0.72)',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <PixelStrip
              src={`brand/pixelfx/${packId}/auras/coordinator-${auraState}-back.png`}
              frames={12}
              fps={14}
              size={orbSize}
            />
          </div>

          <div
            style={{
              position: 'relative',
              zIndex: 2,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <PixelStrip
              src={`brand/pixelfx/${packId}/sprites/coordinator-${spriteState}.png`}
              frames={spriteFrames}
              fps={spriteFps}
              size={spriteSize}
              startFrame={spriteStartFrame}
            />
          </div>

          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 3,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
            }}
          >
            <PixelStrip
              src={`brand/pixelfx/${packId}/auras/coordinator-${auraState}-front.png`}
              frames={12}
              fps={14}
              size={orbSize}
            />
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
        <span
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: 15,
            fontWeight: 600,
            letterSpacing: '-0.015em',
            color: KITE_THEME.textPrimary,
            lineHeight: 1,
          }}
        >
          {title}
        </span>
        <span
          style={{
            fontFamily: KITE_THEME.fontMono,
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: '0.06em',
            color: accent,
            lineHeight: 1,
          }}
        >
          {subtitle}
        </span>
      </div>
    </div>
  );
};

const WAVE_BARS = [0.35, 0.72, 0.96, 0.58, 0.88, 0.44, 0.82, 0.64, 0.92, 0.48, 0.76, 0.4] as const;

/**
 * Unified Editorial Stage implementation for Argos Voice & Character Packs v1.2.
 *
 * Calibrated cleanly to `sceneFrames` / `durationInFrames` (supporting both existing
 * v11 288f timing and v12 420f / 7.0s calm breathing cadence).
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
  // Unhurried default phase calibration (~30% / ~64% of total duration, e.g. 126f / 268f at 420f)
  const phase2Frame = phase2Override ?? Math.round(totalFrames * 0.3);
  const phase3Frame = phase3Override ?? Math.round(totalFrames * 0.64);

  const isPhase3 = frame >= phase3Frame;
  const isPhase2 = frame >= phase2Frame && !isPhase3;

  const surgeSpring =
    frame >= phase2Frame
      ? spring({ frame: frame - phase2Frame, fps, config: KITE_MOTION.weighted })
      : 0;
  const packsSpring =
    frame >= phase3Frame
      ? spring({ frame: frame - phase3Frame, fps, config: KITE_MOTION.glide })
      : 0;

  const heroCapsuleOpacity = interpolate(frame, [phase3Frame - 8, phase3Frame + 18], [1, 0], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const packsShowcaseOpacity = interpolate(frame, [phase3Frame + 4, phase3Frame + 26], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const sheenProgress = interpolate(frame, [phase2Frame, phase2Frame + 30], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const orbSize = isPortrait ? 178 : 196;
  const heroAuraState = isPhase2 ? 'surge' : 'active';
  const heroSpriteState = isPhase2 ? 'special' : 'working';
  const heroSpriteFps = isPhase2 ? 16 : 10;
  const heroSpriteFrames = isPhase2 ? 12 : 8;

  const statusLabel = isPhase3
    ? 'CHARACTER PACKS v1.2'
    : isPhase2
      ? 'SURGE · CAST'
      : 'LISTENING';
  const statusAccent = isPhase3
    ? KITE_THEME.champagneGold
    : isPhase2
      ? KITE_THEME.opticalCyan
      : KITE_THEME.statusRunning;

  return (
    <EditorialStageCard
      kicker={kicker}
      title="Argos Voice"
      accentHex={statusAccent}
      telemetryLabel={statusLabel}
      footerText="On-Demand Packs · Phase Auras · Click-to-Cast"
      sceneFrames={totalFrames}
      sheenProgress={sheenProgress}
      rimHighlight={isPhase2 ? 0.8 : 0.55}
    >
      <div
        style={{
          position: 'relative',
          flex: 1,
          minHeight: isPortrait ? 300 : 216,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Phases 1 & 2: Hero Voice Orb + Spoken Intent + Cross-Project Dispatch */}
        {heroCapsuleOpacity > 0.005 ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: isPortrait ? 'column' : 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: isPortrait ? 24 : 40,
              opacity: heroCapsuleOpacity,
              transform: `scale(${interpolate(heroCapsuleOpacity, [0, 1], [0.96, 1])})`,
              padding: isPortrait ? '8px 0' : '0 8px',
            }}
          >
            <div
              style={{
                position: 'relative',
                width: orbSize,
                height: orbSize,
                borderRadius: KITE_THEME.radiusPill,
                padding: 1.5,
                background: isPhase2
                  ? 'linear-gradient(180deg, rgba(56, 189, 248, 0.85) 0%, rgba(226, 192, 134, 0.42) 60%, rgba(56, 189, 248, 0.45) 100%)'
                  : 'linear-gradient(180deg, rgba(74, 222, 128, 0.55) 0%, rgba(255, 255, 255, 0.14) 55%, rgba(56, 189, 248, 0.35) 100%)',
                boxShadow: '0 24px 56px -18px rgba(0, 0, 0, 0.90)',
                transform: `scale(${1 + surgeSpring * 0.035})`,
                flexShrink: 0,
                boxSizing: 'border-box',
              }}
            >
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: '100%',
                  borderRadius: KITE_THEME.radiusPill,
                  background: 'radial-gradient(circle at 50% 44%, #151c2c 0%, #090a0d 80%)',
                  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.14)',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <PixelStrip
                    src={`brand/pixelfx/spirits/auras/coordinator-${heroAuraState}-back.png`}
                    frames={12}
                    fps={isPhase2 ? 18 : 14}
                    size={orbSize}
                  />
                </div>
                <div
                  style={{
                    position: 'relative',
                    zIndex: 2,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <PixelStrip
                    src={`brand/pixelfx/spirits/sprites/coordinator-${heroSpriteState}.png`}
                    frames={heroSpriteFrames}
                    fps={heroSpriteFps}
                    size={Math.round(orbSize * 0.74)}
                    startFrame={isPhase2 ? phase2Frame : 0}
                  />
                </div>
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 3,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                  }}
                >
                  <PixelStrip
                    src={`brand/pixelfx/spirits/auras/coordinator-${heroAuraState}-front.png`}
                    frames={12}
                    fps={isPhase2 ? 18 : 14}
                    size={orbSize}
                  />
                </div>
              </div>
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
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 12,
                  fontWeight: 500,
                  letterSpacing: '0.08em',
                  color: isPhase2 ? KITE_THEME.opticalCyan : KITE_THEME.textSecondary,
                }}
              >
                {isPhase2 ? 'COZY SPIRITS · KITSUNE FOXFIRE' : 'COZY SPIRITS · KITSUNE SHRINE'}
              </span>

              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 24 : 28,
                  fontWeight: 600,
                  letterSpacing: '-0.025em',
                  lineHeight: 1.24,
                  color: KITE_THEME.textPrimary,
                  textAlign: isPortrait ? 'center' : 'left',
                }}
              >
                &ldquo;Audit webhook retries &amp; verify checkout QA&rdquo;
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: isPortrait ? 'center' : 'flex-start',
                  gap: 18,
                  width: '100%',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, height: 28 }}>
                  {WAVE_BARS.map((base, idx) => {
                    const wave = 0.45 + 0.55 * Math.abs(Math.sin(frame * 0.2 + idx * 0.7));
                    const amp = isPhase2 ? Math.min(1, base * 1.15 * wave) : base * wave;
                    const h = Math.max(6, Math.round(amp * 26));
                    return (
                      <span
                        key={idx}
                        style={{
                          width: 3.5,
                          height: h,
                          borderRadius: KITE_THEME.radiusPill,
                          backgroundColor: isPhase2
                            ? KITE_THEME.opticalCyan
                            : KITE_THEME.statusRunning,
                        }}
                      />
                    );
                  })}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    opacity: interpolate(surgeSpring, [0, 1], [0.45, 1]),
                    transform: `translate3d(${interpolate(surgeSpring, [0, 1], [8, 0])}px, 0, 0)`,
                  }}
                >
                  {(['kite-core', 'checkout-web'] as const).map((proj) => (
                    <span
                      key={proj}
                      style={{
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 12,
                        fontWeight: 500,
                        color: isPhase2 ? KITE_THEME.textPrimary : KITE_THEME.textSecondary,
                        backgroundColor: '#090a0d',
                        border: `1px solid ${isPhase2 ? 'rgba(56, 189, 248, 0.36)' : 'rgba(255, 255, 255, 0.12)'}`,
                        borderRadius: KITE_THEME.radiusControl,
                        padding: '6px 12px',
                        lineHeight: 1,
                      }}
                    >
                      {proj}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Phase 3: 3 Real Character Packs Side-by-Side */}
        {packsShowcaseOpacity > 0.005 ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              alignItems: 'center',
              justifyItems: 'center',
              gap: isPortrait ? 18 : 32,
              opacity: packsShowcaseOpacity,
              transform: `translate3d(0, ${interpolate(packsSpring, [0, 1], [12, 0])}px, 0) scale(${interpolate(packsSpring, [0, 1], [0.96, 1])})`,
            }}
          >
            <PackOrb
              packId="spirits"
              title="Cozy Spirits"
              subtitle="Kitsune Foxfire"
              accent={KITE_THEME.opticalCyan}
              auraState="active"
              spriteState="working"
              orbSize={isPortrait ? 136 : 156}
            />
            <PackOrb
              packId="bots"
              title="Astro Bots"
              subtitle="Ion Pulse"
              accent={KITE_THEME.accent}
              auraState="surge"
              spriteState="special"
              orbSize={isPortrait ? 136 : 156}
              spriteStartFrame={phase3Frame}
            />
            <PackOrb
              packId="owls"
              title="Night Owls"
              subtitle="Astral Plume"
              accent={KITE_THEME.champagneGold}
              auraState="active"
              spriteState="working"
              orbSize={isPortrait ? 136 : 156}
            />
          </div>
        ) : null}
      </div>
    </EditorialStageCard>
  );
};
