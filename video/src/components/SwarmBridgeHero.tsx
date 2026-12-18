import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { SWARM_PACK_MEDALLIONS } from '../config';
import { EDITORIAL_STAGE, KITE_MOTION, KITE_THEME, innerRadius } from '../theme';
import { EditorialStageCard } from './EditorialStageCard';

export interface SwarmBridgeHeroProps {
  /** Local frame inside Scene05SwarmBridge when `/kite-swarm` ignites (e.g. 64). */
  snapFrame?: number;
  /** Total duration of Scene05SwarmBridge in frames (defaults to 160). */
  sceneFrames?: number;
  /** Optional chapter kicker pill override (defaults to `"03 · KITESWARM"`). */
  kicker?: string;
}

interface PackPixelStripProps {
  src: string;
  frames: number;
  fps: number;
  size: number;
  phaseOffsetFrames?: number;
}

/**
 * Deterministic frame-pure horizontal PixelFX strip player matching `ArgosVoiceStage`
 * and Kite's live `PixelFxCharacterStage` (`imageRendering: 'pixelated'`, zero CSS animations).
 */
const PackPixelStrip: React.FC<PackPixelStripProps> = ({
  src,
  frames,
  fps,
  size,
  phaseOffsetFrames = 0,
}) => {
  const frame = useCurrentFrame();
  const frameIdx = Math.floor(((frame + phaseOffsetFrames) * fps) / 60) % frames;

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
          userSelect: 'none',
        }}
      />
    </div>
  );
};

/**
 * Unified Editorial Stage implementation for KiteSwarm (`/kite-swarm · La Manada`).
 *
 * Built directly on `EditorialStageCard` so chassis geometry, 1px specular rim,
 * hairline divider, and typography stay 100% synchronized across all chapters.
 */
export const SwarmBridgeHero: React.FC<SwarmBridgeHeroProps> = ({
  snapFrame = 64,
  sceneFrames = 160,
  kicker = '03 · KITESWARM',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

  // Weighted architectural spring for ignition
  const igniteSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: KITE_MOTION.weighted,
        })
      : 0;
  const igniteClamp = Math.max(0, Math.min(1, igniteSpring));

  // Oblique 2.5D machined tilt settling gently to 0deg on ignition
  const rotX = isInstant ? 0 : interpolate(igniteClamp, [0, 1], [6, 0]);
  const rotY = isInstant ? 0 : interpolate(igniteClamp, [0, 1], [-2.5, 0]);

  // Subtle tactile detent right before ignition
  const triggerPress = isInstant
    ? 1
    : interpolate(frame, [snapFrame - 6, snapFrame - 1, snapFrame + 6], [1, 0.985, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  // Caret breath during Beat 1 standby
  const caretOpacity = interpolate(
    frame,
    [10, 26, 42, 58, Math.max(64, snapFrame)],
    [0.88, 0.35, 0.92, 0.42, 0.95],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Beat 1 -> Beat 2 content cross-dissolve inside the unified chassis
  const standbyOpacity = isInstant
    ? 0
    : interpolate(frame, [snapFrame - 2, snapFrame + 12], [1, 0], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const liveContentOpacity = isInstant
    ? 1
    : interpolate(frame, [snapFrame + 4, snapFrame + 24], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const sheenProgress = isInstant
    ? 0
    : interpolate(frame, [snapFrame, snapFrame + 30], [0, 1], {
        easing: KITE_MOTION.easeOut,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  // Smoothly expand from standby capsule to the exact unified EditorialStageCard dimensions
  const compactW = isPortrait ? 430 : 460;
  const compactH = isPortrait ? 108 : 116;
  const expandedW = isPortrait ? EDITORIAL_STAGE.widthPortrait : EDITORIAL_STAGE.widthLandscape;
  const expandedH = isPortrait
    ? EDITORIAL_STAGE.minHeightPortrait
    : EDITORIAL_STAGE.minHeightLandscape;

  const boxW = isInstant ? expandedW : interpolate(igniteSpring, [0, 1], [compactW, expandedW]);
  const boxH = isInstant ? expandedH : interpolate(igniteSpring, [0, 1], [compactH, expandedH]);

  const capsuleOuterR = KITE_THEME.radiusControl;
  const capsuleInnerR = innerRadius(capsuleOuterR);
  const medallionSize = isPortrait ? 96 : 112;
  const spriteSize = Math.round(medallionSize * 0.76);

  const standbyOverlay =
    standbyOpacity > 0.005 ? (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: standbyOpacity,
          transform: `scale(${interpolate(standbyOpacity, [0, 1], [0.95, 1])})`,
          pointerEvents: 'none',
          zIndex: 3,
        }}
      >
        <div
          style={{
            borderRadius: capsuleOuterR,
            padding: 1,
            background:
              'linear-gradient(180deg, rgba(226, 192, 134, 0.28) 0%, rgba(255, 255, 255, 0.08) 100%)',
            boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.55)',
          }}
        >
          <div
            style={{
              borderRadius: capsuleInnerR,
              backgroundColor: EDITORIAL_STAGE.surfaceRecessed,
              padding: isPortrait ? '14px 24px' : '16px 28px',
              display: 'flex',
              alignItems: 'center',
              gap: 14,
            }}
          >
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: KITE_THEME.radiusPill,
                backgroundColor: 'rgba(226, 192, 134, 0.7)',
                boxShadow: '0 0 0 3px rgba(226, 192, 134, 0.14)',
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: isPortrait ? 24 : 28,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                lineHeight: 1,
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ color: KITE_THEME.champagneGold }}>/</span>
              <span style={{ color: KITE_THEME.textPrimary }}>kite-swarm</span>
            </span>
            <span
              style={{
                width: 2.5,
                height: isPortrait ? 22 : 26,
                borderRadius: 1,
                backgroundColor: KITE_THEME.champagneGold,
                opacity: caretOpacity,
                flexShrink: 0,
              }}
            />
          </div>
        </div>
      </div>
    ) : null;

  return (
    <EditorialStageCard
      kicker={kicker}
      title="Swarm"
      accent={igniteClamp > 0.5 ? 'emerald' : 'amber'}
      accentHex={igniteClamp > 0.5 ? KITE_THEME.statusRunning : KITE_THEME.champagneGold}
      width={boxW}
      height={boxH}
      sceneFrames={sceneFrames}
      sheenProgress={sheenProgress}
      rimHighlight={0.35 + igniteClamp * 0.45}
      outerTransform={`perspective(1500px) rotateX(${rotX.toFixed(3)}deg) rotateY(${rotY.toFixed(3)}deg) scale(${triggerPress.toFixed(4)})`}
      contentOpacity={liveContentOpacity}
      overlayContent={standbyOverlay}
      footerText="Parallel Workers · Shared Board · Role-Scoped Workspaces"
      telemetryContent={
        <span
          style={{
            fontFamily: KITE_THEME.fontMono,
            fontSize: isPortrait ? 11.5 : 12.5,
            fontWeight: 500,
            letterSpacing: '0.02em',
            lineHeight: 1,
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ color: KITE_THEME.champagneGold }}>/</span>
          <span style={{ color: KITE_THEME.textPrimary }}>kite-swarm</span>
          <span style={{ color: 'rgba(156, 163, 175, 0.55)' }}>{' · '}</span>
          <span style={{ color: KITE_THEME.champagneGold }}>La Manada</span>
        </span>
      }
    >
      {/* Pack Medallion Fan-Out (`Alpha`, `Tracker`, `Hunter`, `Sentinel`, `Scout`) — live PixelFX v2 sprites */}
      <div
        style={{
          display: isPortrait ? 'flex' : 'grid',
          flexWrap: isPortrait ? 'wrap' : undefined,
          gridTemplateColumns: isPortrait ? undefined : 'repeat(5, 1fr)',
          justifyContent: 'center',
          justifyItems: 'center',
          gap: isPortrait ? '18px 28px' : 20,
        }}
      >
        {SWARM_PACK_MEDALLIONS.map((member, index) => {
          const dealOffsets = [0, 4, 8, 12, 15] as const;
          const memberDelay = snapFrame + 4 + (dealOffsets[index] ?? index * 4);
          const memberReveal = isInstant
            ? 1
            : interpolate(frame, [memberDelay, memberDelay + 22], [0, 1], {
                easing: KITE_MOTION.easeCinematic,
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              });
          const fanOriginShift = (index - 2) * -18;
          const fanX = isPortrait
            ? 0
            : interpolate(memberReveal, [0, 1], [fanOriginShift, 0]);
          const fanY = interpolate(memberReveal, [0, 1], [10, 0]);
          const memberScale = interpolate(memberReveal, [0, 1], [0.9, 1]);
          const isAlpha = member.name === 'Alpha';

          return (
            <div
              key={member.name}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10,
                opacity: memberReveal,
                transform: `translate3d(${fanX.toFixed(2)}px, ${fanY.toFixed(2)}px, 0) scale(${memberScale.toFixed(4)})`,
                willChange: 'transform, opacity',
              }}
            >
              <div
                style={{
                  width: medallionSize,
                  height: medallionSize,
                  borderRadius: KITE_THEME.radiusPill,
                  padding: 1.5,
                  background: isAlpha
                    ? 'linear-gradient(180deg, rgba(226, 192, 134, 0.78) 0%, rgba(226, 192, 134, 0.24) 55%, rgba(74, 222, 128, 0.38) 100%)'
                    : `linear-gradient(180deg, ${member.accent}66 0%, rgba(255, 255, 255, 0.14) 50%, rgba(74, 222, 128, 0.34) 100%)`,
                  boxShadow: isAlpha
                    ? '0 14px 32px -12px rgba(226, 192, 134, 0.24), 0 10px 24px -10px rgba(0, 0, 0, 0.85)'
                    : '0 12px 26px -12px rgba(0, 0, 0, 0.85)',
                  boxSizing: 'border-box',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    borderRadius: KITE_THEME.radiusPill,
                    background: isAlpha
                      ? 'radial-gradient(circle at 50% 42%, #1d1a15 0%, #090a0d 82%)'
                      : 'radial-gradient(circle at 50% 42%, #131824 0%, #090a0d 82%)',
                    boxShadow:
                      'inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -10px 18px rgba(0, 0, 0, 0.72)',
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
                      opacity: isAlpha ? 0.92 : 0.72,
                    }}
                  >
                    <PackPixelStrip
                      src={member.auraBackSrc}
                      frames={member.auraFrames}
                      fps={member.auraFps}
                      size={medallionSize}
                      phaseOffsetFrames={member.phaseOffsetFrames}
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
                    <PackPixelStrip
                      src={member.spriteSrc}
                      frames={member.spriteFrames}
                      fps={member.spriteFps}
                      size={spriteSize}
                      phaseOffsetFrames={member.phaseOffsetFrames}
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
                      opacity: isAlpha ? 0.92 : 0.72,
                      pointerEvents: 'none',
                    }}
                  >
                    <PackPixelStrip
                      src={member.auraFrontSrc}
                      frames={member.auraFrames}
                      fps={member.auraFps}
                      size={medallionSize}
                      phaseOffsetFrames={member.phaseOffsetFrames}
                    />
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 14,
                    fontWeight: 600,
                    letterSpacing: '-0.012em',
                    color: KITE_THEME.textPrimary,
                    lineHeight: 1,
                  }}
                >
                  {member.name}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span
                    style={{
                      width: 5,
                      height: 5,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: member.accent,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 10.5,
                      fontWeight: 500,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: isAlpha ? KITE_THEME.champagneGold : '#9ca3af',
                      lineHeight: 1,
                    }}
                  >
                    {member.role}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </EditorialStageCard>
  );
};
