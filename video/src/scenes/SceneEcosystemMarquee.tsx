import React from 'react';
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from '../components/MoonlightStage';
import { EXPO_OUT, IndexTag, MaskedHeadline } from '../components/EditorialCopy';
import { AGENTS, PLUGINS } from '../config';
import { KITE_THEME } from '../theme';

const METRICS = [
  { value: '29', label: 'SUPPORTED ENGINES' },
  { value: '100%', label: 'LOCAL-FIRST STORAGE' },
  { value: '1.2ms', label: 'FRAMED IPC DAEMON' },
] as const;

interface MarqueeRowProps {
  items: readonly { name: string; logo: string }[];
  direction: 'left' | 'right';
  frame: number;
  cardWidth: number;
  gap: number;
  speedPxPerFrame: number;
}

const MarqueeRow: React.FC<MarqueeRowProps> = ({
  items,
  direction,
  frame,
  cardWidth,
  gap,
  speedPxPerFrame,
}) => {
  const step = cardWidth + gap;
  const setWidth = items.length * step;
  const shift = (frame * speedPxPerFrame) % setWidth;
  const translateX = direction === 'left' ? -shift : -setWidth + shift;
  const repeated = [...items, ...items, ...items];

  return (
    <div style={{ overflow: 'hidden', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          gap,
          width: 'max-content',
          transform: `translateX(${translateX}px)`,
        }}
      >
        {repeated.map((item, idx) => (
          <div
            key={`${item.name}-${idx}`}
            style={{
              width: cardWidth,
              height: 62,
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              padding: '0 18px',
              borderRadius: KITE_THEME.radiusCard,
              backgroundColor: KITE_THEME.surfaceGlass,
              border: `1px solid ${KITE_THEME.borderBright}`,
              boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.1)',
            }}
          >
            <Img
              src={staticFile(item.logo)}
              style={{
                width: 24,
                height: 24,
                objectFit: 'contain',
                flexShrink: 0,
              }}
            />
            <span
              style={{
                fontSize: 15,
                fontWeight: 600,
                letterSpacing: '-0.01em',
                color: KITE_THEME.inkPrimary,
                whiteSpace: 'nowrap',
              }}
            >
              {item.name}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * Dual-row opposing studio marquee showcasing all bundled coding engines and MCP integrations.
 */
export const SceneEcosystemMarquee: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const isVertical = height > width;

  const marqueeReveal = interpolate(frame, [20, 56], [0, 1], {
    easing: Easing.inOut(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const metricsReveal = interpolate(frame, [46, 82], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <MoonlightStage
      wallpaperOpacity={0.28}
      overheadGlow="rgba(148, 197, 255, 0.14)"
      secondaryGlow="rgba(56, 232, 255, 0.06)"
      gridOpacity={0.036}
    >
      <AbsoluteFill
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: isVertical ? '0 40px' : '0 72px',
          gap: isVertical ? 48 : 42,
        }}
      >
        {/* Editorial headline */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <IndexTag label="OPEN ECOSYSTEM · ZERO LOCK-IN" delay={2} accent={KITE_THEME.accentCyan} />
          <MaskedHeadline
            lines={[
              { text: '29 engines. Full MCP stack.', gradient: true },
            ]}
            delay={8}
            fontSize={isVertical ? 60 : 68}
            align="center"
            subcopy="Orchestrate Antigravity alongside Claude, Codex, Grok, Gemini, Supabase, Linear, GitHub, and local servers."
            maxWidth={isVertical ? 900 : 940}
          />
        </div>

        {/* Opposing infinite dual marquee with smooth alpha edge mask */}
        <div
          style={{
            width: isVertical ? 960 : 1480,
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
            opacity: marqueeReveal,
            transform: `translateY(${interpolate(marqueeReveal, [0, 1], [18, 0])}px)`,
            maskImage:
              'linear-gradient(90deg, transparent 0%, rgba(0,0,0,1) 12%, rgba(0,0,0,1) 88%, transparent 100%)',
            WebkitMaskImage:
              'linear-gradient(90deg, transparent 0%, rgba(0,0,0,1) 12%, rgba(0,0,0,1) 88%, transparent 100%)',
          }}
        >
          <MarqueeRow
            items={AGENTS}
            direction="left"
            frame={frame}
            cardWidth={198}
            gap={16}
            speedPxPerFrame={1.65}
          />
          <MarqueeRow
            items={PLUGINS}
            direction="right"
            frame={frame}
            cardWidth={198}
            gap={16}
            speedPxPerFrame={1.45}
          />
        </div>

        {/* Architectural metrics bar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'stretch',
            justifyContent: 'center',
            gap: isVertical ? 16 : 22,
            opacity: metricsReveal,
            transform: `translateY(${interpolate(metricsReveal, [0, 1], [14, 0])}px)`,
          }}
        >
          {METRICS.map((item) => (
            <div
              key={item.label}
              style={{
                minWidth: isVertical ? 260 : 280,
                padding: '18px 28px',
                borderRadius: KITE_THEME.radiusCard,
                backgroundColor: KITE_THEME.surfaceGlassStrong,
                border: `1px solid ${KITE_THEME.borderHairline}`,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 32,
                  fontWeight: 700,
                  letterSpacing: '-0.03em',
                  color: KITE_THEME.inkPrimary,
                }}
              >
                {item.value}
              </span>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.16em',
                  color: KITE_THEME.inkSecondary,
                }}
              >
                {item.label}
              </span>
            </div>
          ))}
        </div>
      </AbsoluteFill>
    </MoonlightStage>
  );
};
