import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { ECOSYSTEM_AGENTS, ECOSYSTEM_TOOLS } from '../config';
import { Spot10AudioTrack } from '../spotAudio';
import { SPOT_10_UNIFIED_CLOSING } from '../spotsConfig';
import { PixelPackSprite, Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE } from '../theme';

export interface Spot10UnifiedClosingProps {
  enableSpotAudio?: boolean;
  sceneFrames?: number;
}

interface EcosystemGlyphProps {
  logo: string;
  name: string;
  delayFrames: number;
  logoSize: number;
  isPortrait: boolean;
}

/** Frameless floating ecosystem mark over a subtle circular ambient halo (zero harsh square tile walls!). */
const EcosystemGlyph: React.FC<EcosystemGlyphProps> = ({
  logo,
  name,
  delayFrames,
  logoSize,
  isPortrait,
}) => {
  const frame = useCurrentFrame();
  const enter = interpolate(frame, [delayFrames, delayFrames + 16], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: isPortrait ? 6 : 8,
        opacity: enter,
        transform: `translate3d(0, ${interpolate(enter, [0, 1], [10, 0]).toFixed(2)}px, 0) scale(${interpolate(enter, [0, 1], [0.92, 1]).toFixed(4)})`,
      }}
    >
      <div
        style={{
          position: 'relative',
          width: isPortrait ? 44 : 52,
          height: isPortrait ? 44 : 52,
          borderRadius: 999,
          background:
            'radial-gradient(circle at 50% 42%, rgba(255, 255, 255, 0.065) 0%, rgba(255, 255, 255, 0.015) 68%, transparent 100%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Img
          src={staticFile(logo)}
          alt={name}
          style={{
            width: logoSize,
            height: logoSize,
            objectFit: 'contain',
            display: 'block',
          }}
        />
      </div>

      <span
        style={{
          fontFamily: KITE_THEME.fontSans,
          fontSize: 11.5,
          fontWeight: 500,
          letterSpacing: '-0.008em',
          color: LINEAR_STAGE.textInkMuted,
          lineHeight: 1.1,
          whiteSpace: 'nowrap',
          textAlign: 'center',
        }}
      >
        {name}
      </span>
    </div>
  );
};

type HybridCastItem =
  | {
      kind: 'studio3d';
      name: string;
      role: string;
      accent: string;
      packId: Studio3DPackId;
      archetype: CharacterArchetype;
      emotion: Studio3DEmotion;
      phaseOffsetFrames: number;
    }
  | {
      kind: 'pixel';
      name: string;
      role: string;
      accent: string;
      phaseOffsetFrames: number;
    };

const HYBRID_CAST_LINEUP: readonly HybridCastItem[] = [
  {
    kind: 'studio3d',
    name: 'Honey Bear',
    role: 'Plush Fleece',
    accent: '#fbbf24',
    packId: 'studio3d-plush',
    archetype: 'alpha',
    emotion: 'happy',
    phaseOffsetFrames: 0,
  },
  {
    kind: 'studio3d',
    name: 'Silver Node',
    role: 'Liquid Chrome',
    accent: '#cbd5e1',
    packId: 'studio3d-chrome',
    archetype: 'arctic',
    emotion: 'working',
    phaseOffsetFrames: 12,
  },
  {
    kind: 'studio3d',
    name: 'Argos Prime',
    role: 'CLOVER-POD 3D',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d',
    archetype: 'coordinator',
    emotion: 'happy',
    phaseOffsetFrames: 24,
  },
  {
    kind: 'studio3d',
    name: 'Diamond Frost',
    role: 'Jewel Crystal',
    accent: KITE_THEME.opticalCyan,
    packId: 'studio3d-crystal',
    archetype: 'arctic',
    emotion: 'happy',
    phaseOffsetFrames: 36,
  },
  {
    kind: 'pixel',
    name: 'Anime Legends',
    role: 'PixelFX Aura',
    accent: '#818cf8',
    phaseOffsetFrames: 48,
  },
] as const;

const ARCHITECTURE_PILLARS = [
  'KiteSpace Isolation',
  'kite-ctx v1.0',
  'Multi-Host VPS',
  'Liquid Glass Mobile',
] as const;

/**
 * Spot 10 — Borderless Open Ecosystem Matrix & Peak Closing (`480f` / `8.00s` @ 60fps).
 *
 *   - Phase A (`0..246f`, cross-morph `210..246f`):
 *     Zero giant outer card, zero 16 square tiles, zero 4 cast boxes:
 *     Frameless 8+8 ecosystem marks separated by feathered 1px rules + 5 free-standing
 *     60fps Studio 3D & Anime PixelFX figures over sculpted floor pools + borderless pillar line.
 *   - Phase B (`222..480f`, chime @ `240f` Bar 37, crisp `36f` fade-to-zero `444..480f`):
 *     Standalone unclipped Royal Cobalt `512px` Kite mark + `Kite Code` lockup -> pure `#090a0c`.
 */
export const Spot10UnifiedClosing: React.FC<Spot10UnifiedClosingProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_10_UNIFIED_CLOSING.durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;
  const total = sceneFrames;

  const chassisEnter = interpolate(frame, [0, 22], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisExit = interpolate(frame, [210, 246], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisOpacity = chassisEnter * (1 - chassisExit);
  const chassisDrift = interpolate(frame, [0, 246], [0.992, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisScale = chassisDrift * interpolate(chassisExit, [0, 1], [1.0, 0.94]);
  const chassisY =
    interpolate(chassisEnter, [0, 1], [14, 0]) +
    interpolate(chassisExit, [0, 1], [0, -14]);

  const castReveal = interpolate(frame, [20, 48], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const footerEnter = interpolate(frame, [32, 60], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // --- Phase B (`222..480f`, chime @ `240f` Bar 37, crisp `36f` fade-to-zero `444..480f`) ---
  const iconEnter = interpolate(frame, [222, 260], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const wordmarkEnter = interpolate(frame, [234, 272], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const valuePropEnter = interpolate(frame, [248, 286], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const subEnter = interpolate(frame, [262, 300], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const finalePoiseScale = interpolate(frame, [260, total], [1.0, 1.016], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const closingFadeOut = interpolate(frame, [total - 36, total - 1], [1.0, 0.0], {
    easing: KITE_MOTION.easeSoft,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const logoSize = isPortrait ? 24 : 28;
  const colWidth = isPortrait ? 82 : 108;
  const colGap = isPortrait ? 12 : 18;
  const rowGap = isPortrait ? 14 : 16;

  const microLabelStyle: React.CSSProperties = {
    fontFamily: KITE_THEME.fontMono,
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.16em',
    textTransform: 'uppercase',
    color: LINEAR_STAGE.textInkDim,
    lineHeight: 1,
    width: isPortrait ? 'auto' : 88,
    paddingBottom: isPortrait ? 0 : 18,
    flexShrink: 0,
  };

  const accelDelay = (base: number, index: number) =>
    base + Math.round(index * (2.6 - index * 0.14));

  const featheredRule = (
    <div
      style={{
        height: 1,
        width: '100%',
        background:
          'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.10) 14%, rgba(255,255,255,0.10) 86%, transparent 100%)',
      }}
    />
  );

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot10AudioTrack /> : null}

      {/* Phase A: Borderless Open Ecosystem & Free-Standing Living Cast */}
      {chassisOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isPortrait ? 20 : 26,
            padding: isPortrait ? '0 36px' : '0 84px',
            opacity: chassisOpacity,
            transform: `translate3d(0, ${chassisY.toFixed(2)}px, 0) scale(${chassisScale.toFixed(5)})`,
            willChange: 'transform, opacity',
          }}
        >
          {/* Editorial Header */}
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
                08 · OPEN ECOSYSTEM
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 34 : 46,
                fontWeight: 600,
                letterSpacing: '-0.036em',
                lineHeight: 1.06,
                color: '#f8fafc',
                maxWidth: isPortrait ? 640 : 960,
              }}
            >
              Bring every agent. Keep one native workspace.
            </div>
          </div>

          {/* Open Borderless Architectural Matrix (ZERO giant outer rectangle!) */}
          <div
            style={{
              width: isPortrait ? '100%' : 1120,
              display: 'flex',
              flexDirection: 'column',
              gap: isPortrait ? 18 : 22,
            }}
          >
            {featheredRule}

            {/* Row 1: AGENTS */}
            <div
              style={{
                display: 'flex',
                flexDirection: isPortrait ? 'column' : 'row',
                alignItems: isPortrait ? 'flex-start' : 'center',
                gap: isPortrait ? 12 : 24,
              }}
            >
              <span style={microLabelStyle}>AGENTS</span>
              <div
                style={{
                  flex: 1,
                  display: 'grid',
                  gridTemplateColumns: isPortrait
                    ? `repeat(4, ${colWidth}px)`
                    : `repeat(8, ${colWidth}px)`,
                  columnGap: colGap,
                  rowGap,
                  justifyItems: 'center',
                }}
              >
                {ECOSYSTEM_AGENTS.map((agent, index) => (
                  <EcosystemGlyph
                    key={agent.name}
                    logo={agent.logo}
                    name={agent.name}
                    delayFrames={accelDelay(4, index)}
                    logoSize={logoSize}
                    isPortrait={isPortrait}
                  />
                ))}
              </div>
            </div>

            {featheredRule}

            {/* Row 2: MCP TOOLS */}
            <div
              style={{
                display: 'flex',
                flexDirection: isPortrait ? 'column' : 'row',
                alignItems: isPortrait ? 'flex-start' : 'center',
                gap: isPortrait ? 12 : 24,
              }}
            >
              <span style={microLabelStyle}>TOOLS</span>
              <div
                style={{
                  flex: 1,
                  display: 'grid',
                  gridTemplateColumns: isPortrait
                    ? `repeat(4, ${colWidth}px)`
                    : `repeat(8, ${colWidth}px)`,
                  columnGap: colGap,
                  rowGap,
                  justifyItems: 'center',
                }}
              >
                {ECOSYSTEM_TOOLS.map((tool, index) => (
                  <EcosystemGlyph
                    key={tool.name}
                    logo={tool.logo}
                    name={tool.name}
                    delayFrames={accelDelay(12, index)}
                    logoSize={logoSize}
                    isPortrait={isPortrait}
                  />
                ))}
              </div>
            </div>

            {featheredRule}

            {/* Row 3: 5 Free-Standing Hybrid Studio 3D + Anime PixelFX Cast (ZERO boxes!) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-around',
                gap: isPortrait ? 12 : 28,
                padding: '6px 12px',
                opacity: castReveal,
                transform: `translate3d(0, ${interpolate(castReveal, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
              }}
            >
              {HYBRID_CAST_LINEUP.map((cast) => (
                <div
                  key={cast.name}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      position: 'relative',
                      width: isPortrait ? 78 : 96,
                      height: isPortrait ? 78 : 96,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        bottom: 4,
                        width: isPortrait ? 58 : 74,
                        height: 14,
                        borderRadius: 999,
                        background: `radial-gradient(ellipse at 50% 50%, ${cast.accent}34 0%, transparent 74%)`,
                      }}
                    />
                    {cast.kind === 'studio3d' ? (
                      <Studio3DSprite
                        packId={cast.packId}
                        archetype={cast.archetype}
                        emotion={cast.emotion}
                        size={isPortrait ? 76 : 94}
                        phaseOffsetFrames={cast.phaseOffsetFrames}
                      />
                    ) : (
                      <PixelPackSprite
                        packId="anime"
                        archetype="coordinator"
                        state="special"
                        aura="surge"
                        size={isPortrait ? 68 : 82}
                        phaseOffsetFrames={cast.phaseOffsetFrames}
                        groundShadow
                      />
                    )}
                  </div>
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: 13,
                      fontWeight: 600,
                      color: KITE_THEME.textPrimary,
                      lineHeight: 1.1,
                    }}
                  >
                    {cast.name}
                  </span>
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 10.5,
                      color: cast.accent,
                      lineHeight: 1.1,
                    }}
                  >
                    {cast.role}
                  </span>
                </div>
              ))}
            </div>

            {featheredRule}

            {/* Quiet Borderless Architecture Pillars Line (zero pill boxes) */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 16,
                opacity: footerEnter * 0.88,
                transform: `translate3d(0, ${interpolate(footerEnter, [0, 1], [6, 0]).toFixed(2)}px, 0)`,
              }}
            >
              {ARCHITECTURE_PILLARS.map((pillar, idx) => (
                <React.Fragment key={pillar}>
                  {idx > 0 ? (
                    <span style={{ color: 'rgba(255, 255, 255, 0.22)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>
                      ·
                    </span>
                  ) : null}
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 12,
                      fontWeight: 500,
                      letterSpacing: '0.06em',
                      color: '#cbd5e1',
                      lineHeight: 1,
                    }}
                  >
                    {pillar}
                  </span>
                </React.Fragment>
              ))}
            </div>
          </div>
        </AbsoluteFill>
      ) : null}

      {/* Phase B: Standalone Unclipped 512px Royal Cobalt Kite Mark + Kite Code Closing Lockup */}
      {iconEnter > 0.005 ? (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isPortrait ? 22 : 26,
            opacity: closingFadeOut,
            transform: `scale(${finalePoiseScale.toFixed(5)})`,
            willChange: 'transform, opacity',
          }}
        >
          <div
            style={{
              opacity: iconEnter,
              transform: `translate3d(0, ${interpolate(iconEnter, [0, 1], [16, 0]).toFixed(2)}px, 0) scale(${interpolate(iconEnter, [0, 1], [0.92, 1]).toFixed(4)})`,
              willChange: 'transform, opacity',
            }}
          >
            <ArgosEmblem
              variant="icon-finale"
              size={isPortrait ? 138 : 150}
              sheenStartFrame={240}
            />
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
              textAlign: 'center',
              paddingInline: 32,
            }}
          >
            <div style={{ overflow: 'hidden', paddingBlock: 2 }}>
              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 52 : 62,
                  fontWeight: 600,
                  letterSpacing: '-0.04em',
                  lineHeight: 1.04,
                  color: KITE_THEME.textPrimary,
                  opacity: wordmarkEnter,
                  transform: `translate3d(0, ${interpolate(wordmarkEnter, [0, 1], [18, 0]).toFixed(2)}px, 0)`,
                }}
              >
                Kite Code
              </div>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 22 : 24,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                color: '#e5e7eb',
                opacity: valuePropEnter,
                transform: `translate3d(0, ${interpolate(valuePropEnter, [0, 1], [10, 0]).toFixed(2)}px, 0)`,
              }}
            >
              One native workspace for every agent.
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 12.5,
                fontWeight: 500,
                letterSpacing: '0.09em',
                color: LINEAR_STAGE.textInkMuted,
                opacity: subEnter * 0.88,
                transform: `translate3d(0, ${interpolate(subEnter, [0, 1], [8, 0]).toFixed(2)}px, 0)`,
              }}
            >
              Windows · Linux · Kite Mobile · Remote Nodes
            </div>
          </div>
        </AbsoluteFill>
      ) : null}
    </ObsidianCanvas>
  );
};
