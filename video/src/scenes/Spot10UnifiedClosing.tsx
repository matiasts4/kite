import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { ECOSYSTEM_AGENTS, ECOSYSTEM_TOOLS } from '../config';
import { Spot10AudioTrack } from '../spotAudio';
import { SPOT_10_UNIFIED_CLOSING } from '../spotsConfig';
import { PixelPackSprite, Studio3DSprite } from '../teasers/HalftonePrimitives';
import type { CharacterArchetype, Studio3DEmotion, Studio3DPackId } from '../teasers/teaserConfig';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';

export interface Spot10UnifiedClosingProps {
  enableSpotAudio?: boolean;
  sceneFrames?: number;
}

interface LogoTileProps {
  logo: string;
  name: string;
  delayFrames: number;
  tileSize: number;
  logoSize: number;
  isPortrait: boolean;
}

const LogoTile: React.FC<LogoTileProps> = ({
  logo,
  name,
  delayFrames,
  tileSize,
  logoSize,
  isPortrait,
}) => {
  const frame = useCurrentFrame();
  const enter = interpolate(frame, [delayFrames, delayFrames + 16], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const tileOuterR = KITE_THEME.radiusCard;
  const tileInnerR = innerRadius(tileOuterR);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: isPortrait ? 5 : 6,
        opacity: enter,
        transform: `translate3d(0, ${interpolate(enter, [0, 1], [10, 0]).toFixed(2)}px, 0) scale(${interpolate(enter, [0, 1], [0.93, 1]).toFixed(4)})`,
      }}
    >
      <div
        style={{
          width: tileSize,
          height: tileSize,
          borderRadius: tileOuterR,
          padding: 1,
          background:
            'linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.05) 100%)',
          boxShadow: KITE_THEME.shadowCard,
          boxSizing: 'border-box',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: '100%',
            height: '100%',
            borderRadius: tileInnerR,
            backgroundColor: KITE_THEME.surfacePane,
            boxShadow: KITE_THEME.insetHighlight,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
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
      </div>

      <span
        style={{
          fontFamily: KITE_THEME.fontSans,
          fontSize: 10.5,
          fontWeight: 500,
          letterSpacing: '-0.005em',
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

const HYBRID_CAST_STRIP: readonly HybridCastItem[] = [
  {
    kind: 'studio3d',
    name: 'Argos Prime',
    role: 'CLOVER-POD 3D',
    accent: KITE_THEME.champagneGold,
    packId: 'studio3d',
    archetype: 'coordinator',
    emotion: 'happy',
    phaseOffsetFrames: 0,
  },
  {
    kind: 'studio3d',
    name: 'Honey Bear',
    role: 'Plush Fleece',
    accent: '#fbbf24',
    packId: 'studio3d-plush',
    archetype: 'alpha',
    emotion: 'happy',
    phaseOffsetFrames: 12,
  },
  {
    kind: 'studio3d',
    name: 'Diamond Frost',
    role: 'Jewel Crystal',
    accent: KITE_THEME.opticalCyan,
    packId: 'studio3d-crystal',
    archetype: 'arctic',
    emotion: 'happy',
    phaseOffsetFrames: 24,
  },
  {
    kind: 'pixel',
    name: 'Anime Legends',
    role: 'PixelFX Aura',
    accent: '#818cf8',
    phaseOffsetFrames: 36,
  },
] as const;

const ARCHITECTURE_PILLARS = [
  'KiteSpace Isolation',
  'kite-ctx v1.0',
  'Multi-Host VPS',
  'Liquid Glass Mobile',
] as const;

/**
 * Spot 10 — Linear Spatial Architecture Matrix & Peak Closing (`480f` / `8.00s` @ 60fps).
 *
 *   - Phase A (`0..246f`, cross-morph `210..246f`):
 *     Symmetrical 8+8 Ecosystem Matrix (`ECOSYSTEM_AGENTS` + `ECOSYSTEM_TOOLS`) +
 *     Hybrid 60fps Studio 3D & Anime/PixelFX Cast Rail + Architectural Pillars strip.
 *   - Phase B (`222..480f`, chime @ `240f` Bar 37, crisp `36f` fade-to-zero `444..480f`):
 *     Standalone unclipped `512px` Kite mark + `Kite Code` lockup +
 *     `"One native workspace for every agent."` + `"Windows · Linux · Kite Mobile · Remote Nodes"`.
 *     Final frame lands cleanly at `0.0` opacity over pure warm-obsidian `#090a0c`.
 */
export const Spot10UnifiedClosing: React.FC<Spot10UnifiedClosingProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_10_UNIFIED_CLOSING.durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;
  const total = sceneFrames; // 480f

  // --- Phase A (`0..246f`, smooth cross-morph `210..246f`) ---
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
  const chassisDrift = interpolate(frame, [0, 246], [0.992, 1.01], {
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

  const sheenX = interpolate(frame, [46, 118], [-110, 145], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenOpacity = interpolate(frame, [46, 66, 100, 118], [0, 1, 0.72, 0], {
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

  const outerR = KITE_THEME.radiusDialog;
  const innerR = innerRadius(outerR);
  const tileSize = isPortrait ? 42 : 48;
  const logoSize = isPortrait ? 20 : 22;
  const colWidth = isPortrait ? 62 : 76;
  const colGap = isPortrait ? 12 : 18;
  const rowGap = isPortrait ? 14 : 16;

  const microLabelStyle: React.CSSProperties = {
    fontFamily: KITE_THEME.fontMono,
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: LINEAR_STAGE.textInkDim,
    lineHeight: 1,
    width: isPortrait ? 'auto' : 78,
    paddingBottom: isPortrait ? 0 : 16,
    flexShrink: 0,
  };

  const accelDelay = (base: number, index: number) =>
    base + Math.round(index * (2.6 - index * 0.14));

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot10AudioTrack /> : null}

      {/* Phase A: Linear Spatial Architecture Matrix + Hybrid 60fps 3D & Anime Cast */}
      {chassisOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isPortrait ? 18 : 22,
            padding: isPortrait ? '0 32px' : '0 72px',
            opacity: chassisOpacity,
            transform: `translate3d(0, ${chassisY.toFixed(2)}px, 0) scale(${chassisScale.toFixed(5)})`,
            willChange: 'transform, opacity',
          }}
        >
          {/* Linear Editorial Header */}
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
                fontSize: isPortrait ? 30 : 40,
                fontWeight: 600,
                letterSpacing: '-0.034em',
                lineHeight: 1.08,
                color: '#f8fafc',
                maxWidth: isPortrait ? 640 : 920,
              }}
            >
              Bring every agent. Keep one native workspace.
            </div>
          </div>

          {/* Machined 8+8 Obsidian Deck + Hybrid 60fps Cast */}
          <div
            style={{
              position: 'relative',
              borderRadius: outerR,
              padding: 1,
              background:
                'linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.06) 44%, rgba(255, 255, 255, 0.03) 100%)',
              boxShadow: LINEAR_STAGE.shadowDeep,
              maxWidth: '100%',
            }}
          >
            <div
              style={{
                position: 'relative',
                borderRadius: innerR,
                background: `linear-gradient(180deg, ${LINEAR_STAGE.surfaceGlassTop} 0%, ${LINEAR_STAGE.surfaceGlassBottom} 100%)`,
                boxShadow: KITE_THEME.insetHighlight,
                overflow: 'hidden',
                padding: isPortrait ? '22px 24px 20px' : '26px 40px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: isPortrait ? 16 : 18,
              }}
            >
              {/* Top 1px Specular Rim */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: '12%',
                  right: '12%',
                  top: 0,
                  height: 1.5,
                  background: LINEAR_STAGE.specularRim,
                  opacity: 0.72,
                }}
              />

              {sheenOpacity > 0.005 ? (
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '48%',
                    background:
                      'linear-gradient(108deg, transparent 0%, rgba(255, 255, 255, 0.05) 48%, transparent 100%)',
                    transform: `translate3d(${sheenX}%, 0, 0)`,
                    opacity: sheenOpacity,
                    pointerEvents: 'none',
                  }}
                />
              ) : null}

              {/* Row 1: AGENTS (8 verified marks) */}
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
                    <LogoTile
                      key={agent.name}
                      logo={agent.logo}
                      name={agent.name}
                      delayFrames={accelDelay(4, index)}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div style={{ height: 1, width: '100%', backgroundColor: KITE_THEME.shellSeam }} />

              {/* Row 2: MCP TOOLS (8 verified marks) */}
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
                    <LogoTile
                      key={tool.name}
                      logo={tool.logo}
                      name={tool.name}
                      delayFrames={accelDelay(12, index)}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div style={{ height: 1, width: '100%', backgroundColor: KITE_THEME.shellSeam }} />

              {/* Row 3: Hybrid Native 60fps Studio 3D + Anime/PixelFX Cast Rail */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: isPortrait ? 'column' : 'row',
                  alignItems: isPortrait ? 'flex-start' : 'center',
                  justifyContent: 'space-between',
                  gap: isPortrait ? 12 : 24,
                  opacity: castReveal,
                  transform: `translate3d(0, ${interpolate(castReveal, [0, 1], [8, 0]).toFixed(2)}px, 0)`,
                }}
              >
                <span style={{ ...microLabelStyle, paddingBottom: 0 }}>CAST</span>
                <div
                  style={{
                    flex: 1,
                    display: 'grid',
                    gridTemplateColumns: isPortrait ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
                    gap: isPortrait ? 12 : 14,
                    width: '100%',
                  }}
                >
                  {HYBRID_CAST_STRIP.map((cast) => (
                    <div
                      key={cast.name}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '6px 12px',
                        borderRadius: KITE_THEME.radiusControl,
                        backgroundColor: LINEAR_STAGE.surfaceRecessed,
                        border: `1px solid ${cast.accent}30`,
                      }}
                    >
                      <div
                        style={{
                          width: 48,
                          height: 48,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {cast.kind === 'studio3d' ? (
                          <Studio3DSprite
                            packId={cast.packId}
                            archetype={cast.archetype}
                            emotion={cast.emotion}
                            size={48}
                            phaseOffsetFrames={cast.phaseOffsetFrames}
                          />
                        ) : (
                          <PixelPackSprite
                            packId="anime"
                            archetype="coordinator"
                            state="special"
                            aura="surge"
                            size={42}
                            phaseOffsetFrames={cast.phaseOffsetFrames}
                          />
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span
                          style={{
                            fontFamily: KITE_THEME.fontSans,
                            fontSize: 12.5,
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
                            fontSize: 10,
                            color: cast.accent,
                            lineHeight: 1.1,
                          }}
                        >
                          {cast.role}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ height: 1, width: '100%', backgroundColor: KITE_THEME.shellSeam }} />

              {/* Architectural Pillar Pills */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  opacity: footerEnter,
                  transform: `translate3d(0, ${interpolate(footerEnter, [0, 1], [6, 0]).toFixed(2)}px, 0)`,
                }}
              >
                {ARCHITECTURE_PILLARS.map((pillar) => (
                  <span
                    key={pillar}
                    style={{
                      padding: '5px 11px',
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: 'rgba(255, 255, 255, 0.035)',
                      border: '1px solid rgba(255, 255, 255, 0.09)',
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 11,
                      fontWeight: 500,
                      letterSpacing: '0.04em',
                      color: '#cbd5e1',
                      lineHeight: 1,
                    }}
                  >
                    {pillar}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </AbsoluteFill>
      ) : null}

      {/* Phase B: Standalone Unclipped 512px Kite Mark + Kite Code Closing Lockup */}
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
                  fontSize: isPortrait ? 50 : 60,
                  fontWeight: 600,
                  letterSpacing: '-0.038em',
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
