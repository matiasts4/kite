import React from 'react';
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { ArgosEmblem } from '../components/ArgosEmblem';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import {
  ECOSYSTEM_AGENTS,
  ECOSYSTEM_TOOLS,
  SCENE_DURATIONS,
  TIMELINE_CUES,
} from '../config';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';

interface LogoTileProps {
  logo: string;
  name: string;
  delayFrames: number;
  tileSize: number;
  logoSize: number;
  isPortrait: boolean;
}

/**
 * Tactile dark-obsidian tile (`rounded-card` 12px) housing a verified mark with >=50% margin,
 * paired with a crisp `10.5px` `Geist Variable` caption label directly beneath the tile.
 * 16:9 uses 52x52px tiles with 24x24px marks (53.8% margin); 9:16 uses 44x44px with 22x22px.
 */
const LogoTile: React.FC<LogoTileProps> = ({
  logo,
  name,
  delayFrames,
  tileSize,
  logoSize,
  isPortrait,
}) => {
  const frame = useCurrentFrame();
  const enter = interpolate(frame, [delayFrames, delayFrames + 22], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const tileOuterR = KITE_THEME.radiusCard; // 12px
  const tileInnerR = innerRadius(tileOuterR); // 11px concentric

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: isPortrait ? 6 : 7,
        opacity: enter,
        transform: `translate3d(0, ${interpolate(enter, [0, 1], [10, 0])}px, 0) scale(${interpolate(enter, [0, 1], [0.94, 1])})`,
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

/**
 * Scene 11 — Act III · Unified Closing (`91.20s - 100.80s`, 576f)
 *
 * Pure clean warm obsidian (`#090a0c`) throughout:
 *   - Phase A (`f=0..250`, exit morph `244..288`):
 *     1. Editorial header block above the chassis (`OPEN ECOSYSTEM` eyebrow, `"Bring every agent.
 *        Keep one native workspace."` headline, and concise MCP/multi-agent subline).
 *     2. Recessed obsidian 14-logo Ecosystem chassis (`AGENTS`, `TOOLS`) with `10.5px`
 *        `Geist Variable` captions beneath every tile and the capability strip
 *        (`Native Desktop · Rust · Tauri 2 · ACP · ConPTY · MCP`).
 *   - Morph (`f=244..298`): Seamless single continuous in-place morph into the official
 *     `512x512` `kite-icon-512.png` Argos squircle + `Kite Code` / `Native Desktop · Windows`
 *     (sheen starting at `280`, synced to `chime-resolve.wav` at local `f=288` / global `f=5760` = `96.00s` Bar 40 Beat 1).
 *   - Phase B Hold & Clean Tail Fade (`f=256..576`): Holds crisp at `1.0` opacity and fades
 *     cleanly to `0.0` over the final `36f` (`[total - 36, total] -> [1.0, 0.0]`) so frame `6047`
 *     closes cleanly onto pure obsidian `#090a0c` with zero ghost opacity.
 */
export const Scene11UnifiedClosing: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isPortrait = height > width;
  const total = SCENE_DURATIONS.unifiedClosing;

  // --- Phase A: Enriched Editorial Header + Ecosystem Matrix (`f=0..250`, morph exit `244..288`) ---
  const chassisEnter = interpolate(frame, [0, 28], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisExit = interpolate(frame, [244, 288], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisOpacity = chassisEnter * (1 - chassisExit);
  const chassisDrift = interpolate(frame, [0, 250], [0.992, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const chassisScale = chassisDrift * interpolate(chassisExit, [0, 1], [1.0, 0.92]);
  const chassisY =
    interpolate(chassisEnter, [0, 1], [16, 0]) +
    interpolate(chassisExit, [0, 1], [0, -14]);

  const headerSubReveal = interpolate(frame, [8, 34], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const footerEnter = interpolate(frame, [36, 68], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Single subtle architectural specular sheen sweeping across the obsidian plate
  const sheenX = interpolate(frame, [68, 148], [-110, 145], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const sheenOpacity = interpolate(frame, [68, 88, 128, 148], [0, 1, 0.8, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // --- Phase B: Continuous In-Place Hardware Mark Finale (`f=256..576`) ---
  const iconEnter = interpolate(frame, [256, 298], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const wordmarkEnter = interpolate(frame, [270, 308], [0, 1], {
    easing: KITE_MOTION.easeExpo,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const subEnter = interpolate(frame, [284, 320], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const finalePoiseScale = interpolate(frame, [298, total], [1.0, 1.014], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Clean fade-to-zero over the final 36f so frame 6047 lands on pure obsidian #090a0c with zero ghosting
  const closingFadeOut = interpolate(frame, [total - 36, total], [1.0, 0.0], {
    easing: KITE_MOTION.easeSoft,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const outerR = KITE_THEME.radiusDialog; // 14px
  const innerR = innerRadius(outerR); // 13px concentric
  const tileSize = isPortrait ? 44 : 52;
  const logoSize = isPortrait ? 22 : 24;
  const colWidth = isPortrait ? 66 : 68;
  const colGap = isPortrait ? 14 : 16;
  const rowGap = isPortrait ? 16 : 20;

  const microLabelStyle: React.CSSProperties = {
    fontFamily: KITE_THEME.fontSans,
    fontSize: 11,
    fontWeight: 500,
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: KITE_THEME.textMuted,
    lineHeight: 1,
    width: isPortrait ? 'auto' : 84,
    paddingBottom: isPortrait ? 0 : 18,
    flexShrink: 0,
  };

  return (
    <ObsidianCanvas mood="neutral">
      {/* Phase A: Editorial Header + Recessed Hairline Obsidian 14-Logo Ecosystem Chassis */}
      {chassisOpacity > 0.005 ? (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isPortrait ? 24 : 28,
            padding: isPortrait ? '0 36px' : '0 80px',
            opacity: chassisOpacity,
            transform: `translate3d(0, ${chassisY}px, 0) scale(${chassisScale})`,
            willChange: 'transform, opacity',
          }}
        >
          {/* Editorial Header Block */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
              textAlign: 'center',
            }}
          >
            {/* Eyebrow mono pill */}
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
                  flexShrink: 0,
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
                OPEN ECOSYSTEM
              </span>
            </div>

            {/* Hero headline */}
            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 28 : 38,
                fontWeight: 600,
                letterSpacing: '-0.03em',
                lineHeight: 1.12,
                color: '#f8fafc',
                maxWidth: isPortrait ? 640 : 880,
              }}
            >
              Bring every agent. Keep one native workspace.
            </div>

            {/* Concise subline */}
            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: isPortrait ? 13 : 15,
                fontWeight: 400,
                lineHeight: 1.48,
                color: '#9ca3af',
                maxWidth: 680,
                opacity: headerSubReveal,
                transform: `translate3d(0, ${interpolate(headerSubReveal, [0, 1], [6, 0])}px, 0)`,
              }}
            >
              Run Antigravity, Claude, Codex, Gemini, Cursor &amp; more side by side — connected
              to your dev stack via MCP.
            </div>
          </div>

          {/* Recessed 14-Logo Obsidian Chassis */}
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
                padding: isPortrait ? '28px 26px 24px' : '34px 46px 28px',
                display: 'flex',
                flexDirection: 'column',
                gap: isPortrait ? 20 : 22,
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

              {/* Row 1: AGENTS (8 verified marks + captions) */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: isPortrait ? 'column' : 'row',
                  alignItems: isPortrait ? 'flex-start' : 'center',
                  gap: isPortrait ? 14 : 28,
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
                      delayFrames={8 + index * 3}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div
                style={{
                  height: 1,
                  width: '100%',
                  backgroundColor: KITE_THEME.shellSeam,
                }}
              />

              {/* Row 2: TOOLS (6 verified marks + captions) */}
              <div
                style={{
                  display: 'flex',
                  flexDirection: isPortrait ? 'column' : 'row',
                  alignItems: isPortrait ? 'flex-start' : 'center',
                  gap: isPortrait ? 14 : 28,
                }}
              >
                <span style={microLabelStyle}>TOOLS</span>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: isPortrait
                      ? `repeat(3, ${colWidth}px)`
                      : `repeat(6, ${colWidth}px)`,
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
                      delayFrames={24 + index * 3}
                      tileSize={tileSize}
                      logoSize={logoSize}
                      isPortrait={isPortrait}
                    />
                  ))}
                </div>
              </div>

              <div
                style={{
                  height: 1,
                  width: '100%',
                  backgroundColor: KITE_THEME.shellSeam,
                }}
              />

              {/* Footer capability strip */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: footerEnter,
                  transform: `translate3d(0, ${interpolate(footerEnter, [0, 1], [6, 0])}px, 0)`,
                }}
              >
                <span
                  style={{
                    fontFamily: KITE_THEME.fontMono,
                    fontSize: isPortrait ? 11 : 12,
                    fontWeight: 500,
                    letterSpacing: '0.08em',
                    color: KITE_THEME.textMuted,
                    fontVariantNumeric: 'tabular-nums',
                    lineHeight: 1,
                    textAlign: 'center',
                  }}
                >
                  Native Desktop · Rust · Tauri 2 · ACP · ConPTY · MCP
                </span>
              </div>
            </div>
          </div>
        </AbsoluteFill>
      ) : null}

      {/* Phase B: Continuous In-Place Official 512px Argos Squircle Closing Lockup */}
      {iconEnter > 0.005 ? (
        <AbsoluteFill
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: isPortrait ? 24 : 26,
            opacity: closingFadeOut,
            transform: `scale(${finalePoiseScale})`,
            willChange: 'transform, opacity',
          }}
        >
          <div
            style={{
              opacity: iconEnter,
              transform: `translate3d(0, ${interpolate(iconEnter, [0, 1], [16, 0])}px, 0) scale(${interpolate(iconEnter, [0, 1], [0.92, 1])})`,
              willChange: 'transform, opacity',
            }}
          >
            <ArgosEmblem
              variant="icon-finale"
              size={isPortrait ? 136 : 148}
              sheenStartFrame={TIMELINE_CUES.closingChimeLocal - 8}
            />
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <div style={{ overflow: 'hidden', paddingBlock: 2 }}>
              <div
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: isPortrait ? 48 : 54,
                  fontWeight: 600,
                  letterSpacing: '-0.035em',
                  lineHeight: 1.06,
                  color: KITE_THEME.textPrimary,
                  opacity: wordmarkEnter,
                  transform: `translate3d(0, ${interpolate(wordmarkEnter, [0, 1], [18, 0])}px, 0)`,
                }}
              >
                Kite Code
              </div>
            </div>

            <div
              style={{
                fontFamily: KITE_THEME.fontSans,
                fontSize: 13.5,
                fontWeight: 400,
                letterSpacing: '0.06em',
                color: KITE_THEME.textSecondary,
                opacity: subEnter * 0.78,
                transform: `translate3d(0, ${interpolate(subEnter, [0, 1], [8, 0])}px, 0)`,
              }}
            >
              Native Desktop · Windows
            </div>
          </div>
        </AbsoluteFill>
      ) : null}
    </ObsidianCanvas>
  );
};
