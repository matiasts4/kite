import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { PixelFxMedallion } from '../components/PixelFxMedallion';
import { ECOSYSTEM_AGENTS, ECOSYSTEM_TOOLS } from '../config';
import { Spot10AudioTrack } from '../spotAudio';
import { SPOT_10_UNIFIED_CLOSING } from '../spotsConfig';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';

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
  const enter = interpolate(frame, [delayFrames, delayFrames + 18], [0, 1], {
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
        transform: `translate3d(0, ${interpolate(enter, [0, 1], [10, 0]).toFixed(2)}px, 0) scale(${interpolate(enter, [0, 1], [0.94, 1]).toFixed(4)})`,
      }}
    >
      <div
        style={{
          width: tileSize,
          height: tileSize,
          borderRadius: tileOuterR,
          padding: 1,
          background:
            'linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.06) 100%)',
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
          color: KITE_THEME.textSecondary,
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

const AGENT_CAST = [
  {
    name: 'Alpha',
    role: 'Swarm Lead',
    spriteSrc: 'brand/pixelfx/pack/coordinator-working.png',
    auraBackSrc: 'brand/pixelfx/pack/auras/pack-working-back.png',
    auraFrontSrc: 'brand/pixelfx/pack/auras/pack-working-front.png',
    auraFrames: 18,
    auraFps: 12,
    spriteFrames: 8,
    spriteFps: 8,
    accent: KITE_THEME.champagneGold,
    phaseOffsetFrames: 0,
  },
  {
    name: 'Kitsune',
    role: 'Argos Spirit',
    spriteSrc: 'brand/pixelfx/spirits/sprites/coordinator-working.png',
    auraBackSrc: 'brand/pixelfx/spirits/auras/coordinator-active-back.png',
    auraFrontSrc: 'brand/pixelfx/spirits/auras/coordinator-active-front.png',
    auraFrames: 12,
    auraFps: 14,
    spriteFrames: 8,
    spriteFps: 10,
    accent: KITE_THEME.opticalCyan,
    phaseOffsetFrames: 8,
  },
  {
    name: 'Astro Bot',
    role: 'Guardian',
    spriteSrc: 'brand/pixelfx/bots/sprites/coordinator-working.png',
    auraBackSrc: 'brand/pixelfx/bots/auras/coordinator-active-back.png',
    auraFrontSrc: 'brand/pixelfx/bots/auras/coordinator-active-front.png',
    auraFrames: 12,
    auraFps: 14,
    spriteFrames: 8,
    spriteFps: 10,
    accent: KITE_THEME.accent,
    phaseOffsetFrames: 16,
  },
  {
    name: 'Night Owl',
    role: 'Architect',
    spriteSrc: 'brand/pixelfx/owls/sprites/coordinator-working.png',
    auraBackSrc: 'brand/pixelfx/owls/auras/coordinator-active-back.png',
    auraFrontSrc: 'brand/pixelfx/owls/auras/coordinator-active-front.png',
    auraFrames: 12,
    auraFps: 14,
    spriteFrames: 8,
    spriteFps: 10,
    accent: KITE_THEME.statusRunning,
    phaseOffsetFrames: 24,
  },
] as const;

/**
 * Spot 10 — Unified Closing (`540f` / `9.00s` @ 60fps)
 *
 *   - Phase A (`0..300`, 48f cross-dissolve `252..300`):
 *     Symmetrical 8+8 Ecosystem Matrix (`ECOSYSTEM_AGENTS` + `ECOSYSTEM_TOOLS`) +
 *     Living PixelFX Agent Cast Showcase Strip (`Alpha`, `Kitsune`, `Astro Bot`, `Night Owl`) +
 *     `"Windows · Linux · Kite Mobile · Remote Nodes"` capability rail.
 *   - Phase B (`270..540`):
 *     48f cross-dissolve morph into standalone unclipped `512px` Kite mark + `Kite Code` lockup +
 *     `"One native workspace for every agent."` + gentle `48f` fade-to-zero tail (`492..540`).
 */
export const Spot10UnifiedClosing: React.FC<Spot10UnifiedClosingProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_10_UNIFIED_CLOSING.durationInFrames,
}) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;
  const total = sceneFrames; // 540

  // --- Phase A (`0..300`, 48f dissolve `252..300`) ---
  const chassisEnter = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisExit = interpolate(frame, [252, 300], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisOpacity = chassisEnter * (1 - chassisExit);
  const chassisDrift = interpolate(frame, [0, 300], [0.992, 1.01], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisScale = chassisDrift * interpolate(chassisExit, [0, 1], [1.0, 0.94]);
  const chassisY =
    interpolate(chassisEnter, [0, 1], [14, 0]) +
    interpolate(chassisExit, [0, 1], [0, -12]);

  const headerSubReveal = interpolate(frame, [8, 34], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const castReveal = interpolate(frame, [28, 60], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const footerEnter = interpolate(frame, [40, 72], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const sheenX = interpolate(frame, [64, 140], [-110, 145], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenOpacity = interpolate(frame, [64, 84, 120, 140], [0, 1, 0.8, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // --- Phase B (`270..540`, 48f dissolve in `270..318`, 48f fade-to-zero `492..540`) ---
  const iconEnter = interpolate(frame, [270, 318], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const wordmarkEnter = interpolate(frame, [284, 326], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const valuePropEnter = interpolate(frame, [300, 342], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const subEnter = interpolate(frame, [314, 356], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const finalePoiseScale = interpolate(frame, [318, total], [1.0, 1.014], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const closingFadeOut = interpolate(frame, [total - 48, total - 1], [1.0, 0.0], {
    easing: KITE_MOTION.easeSoft,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const outerR = KITE_THEME.radiusDialog;
  const innerR = innerRadius(outerR);
  const tileSize = isPortrait ? 42 : 48;
  const logoSize = isPortrait ? 20 : 22;
  const colWidth = isPortrait ? 62 : 66;
  const colGap = isPortrait ? 12 : 14;
  const rowGap = isPortrait ? 14 : 16;

  const microLabelStyle: React.CSSProperties = {
    fontFamily: KITE_THEME.fontSans,
    fontSize: 11,
    fontWeight: 500,
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: KITE_THEME.textMuted,
    lineHeight: 1,
    width: isPortrait ? 'auto' : 78,
    paddingBottom: isPortrait ? 0 : 16,
    flexShrink: 0,
  };

  const accelDelay = (base: number, index: number) =>
    base + Math.round(index * (3.0 - index * 0.16));

  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot10AudioTrack /> : null}

      {/* Phase A: Symmetrical 8+8 Ecosystem Matrix + Living PixelFX Agent Cast */}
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
          {/* Editorial Header Block */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              textAlign: 'center',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 14px',
                borderRadius: KITE_THEME.radiusPill,
                border: '1px solid rgba(226, 192, 134, 0.24)',
                backgroundColor: 'rgba(13, 15, 18, 0.92)',
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: KITE_THEME.radiusPill,
                  backgroundColor: KITE_THEME.champagneGold,
                }}
              />
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11,
                  fontWeight: 500,
                  letterSpacing: '0.18em',
                  textTransform: 'uppercase',
                  color: KITE_THEME.champagneGold,
                  lineHeight: 1,
                }}
              >
                08 · OPEN ECOSYSTEM
              </span>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 28 : 36,
                fontWeight: 600,
                letterSpacing: '-0.03em',
                lineHeight: 1.12,
                color: '#f8fafc',
                maxWidth: isPortrait ? 640 : 880,
              }}
            >
              Bring every agent. Keep one native workspace.
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 13 : 14.5,
                fontWeight: 400,
                lineHeight: 1.45,
                color: '#9ca3af',
                maxWidth: 820,
                opacity: headerSubReveal,
                transform: `translate3d(0, ${interpolate(headerSubReveal, [0, 1], [6, 0]).toFixed(2)}px, 0)`,
              }}
            >
              Run Antigravity, Claude, Codex, Gemini, Cursor &amp; more side by side — connected
              to your dev stack via MCP.
            </div>
          </div>

          {/* Recessed 8+8 Obsidian Chassis + Living Agent Cast */}
          <div
            style={{
              position: 'relative',
              borderRadius: outerR,
              padding: 1,
              background:
                'linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.06) 44%, rgba(255, 255, 255, 0.03) 100%)',
              boxShadow: KITE_THEME.shadowStage,
              maxWidth: '100%',
            }}
          >
            <div
              style={{
                position: 'relative',
                borderRadius: innerR,
                backgroundColor: KITE_THEME.surfaceChassis,
                boxShadow: KITE_THEME.insetHighlight,
                overflow: 'hidden',
                padding: isPortrait ? '22px 24px 20px' : '26px 40px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: isPortrait ? 16 : 18,
              }}
            >
              {sheenOpacity > 0.005 ? (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '48%',
                    background:
                      'linear-gradient(108deg, transparent 0%, rgba(255, 255, 255, 0.045) 48%, transparent 100%)',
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
                      delayFrames={accelDelay(6, index)}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div style={{ height: 1, width: '100%', backgroundColor: KITE_THEME.shellSeam }} />

              {/* Row 2: TOOLS (8 verified marks) */}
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
                      delayFrames={accelDelay(16, index)}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div style={{ height: 1, width: '100%', backgroundColor: KITE_THEME.shellSeam }} />

              {/* Row 3: Living PixelFX Agent Cast Showcase Strip */}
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
                    gap: isPortrait ? 12 : 16,
                    width: '100%',
                  }}
                >
                  {AGENT_CAST.map((cast) => (
                    <div
                      key={cast.name}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '7px 11px',
                        borderRadius: KITE_THEME.radiusControl,
                        backgroundColor: 'rgba(13, 15, 18, 0.92)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                      }}
                    >
                      <PixelFxMedallion
                        size={46}
                        spriteSize={34}
                        spriteSrc={cast.spriteSrc}
                        spriteFrames={cast.spriteFrames}
                        spriteFps={cast.spriteFps}
                        auraBackSrc={cast.auraBackSrc}
                        auraFrontSrc={cast.auraFrontSrc}
                        auraFrames={cast.auraFrames}
                        auraFps={cast.auraFps}
                        accent={cast.accent}
                        phaseOffsetFrames={cast.phaseOffsetFrames}
                      />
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

              {/* Footer capability rail */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: footerEnter,
                  transform: `translate3d(0, ${interpolate(footerEnter, [0, 1], [6, 0]).toFixed(2)}px, 0)`,
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: isPortrait ? 11 : 12,
                    fontWeight: 500,
                    letterSpacing: '0.08em',
                    color: KITE_THEME.textSecondary,
                    lineHeight: 1.35,
                    textAlign: 'center',
                  }}
                >
                  Windows · Linux · Kite Mobile · Remote Nodes
                </span>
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
            gap: isPortrait ? 24 : 28,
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
              size={isPortrait ? 138 : 148}
              sheenStartFrame={324}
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
                  fontSize: isPortrait ? 48 : 56,
                  fontWeight: 600,
                  letterSpacing: '-0.035em',
                  lineHeight: 1.06,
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
                letterSpacing: '0.08em',
                color: KITE_THEME.textSecondary,
                opacity: subEnter * 0.85,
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
