import React from 'react';
import { AbsoluteFill, Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { MoonlightStage } from './MoonlightStage';
import { EXPO_OUT, IndexTag, MaskedHeadline } from './EditorialCopy';
import { KITE_THEME } from '../theme';

export type ChapterSchematicKind = 'antigravity' | 'swarm' | 'terminal' | 'diffs' | 'agents';

interface ChapterInterstitialProps {
  index: string;
  label: string;
  headlineLines: { text: string; muted?: boolean; gradient?: boolean }[];
  detail: string;
  accent?: string;
  schematic: ChapterSchematicKind;
}

const AntigravitySchematic: React.FC<{ progress: number; frame: number; accent: string }> = ({
  progress,
  frame,
  accent,
}) => {
  const pulse = 0.5 + 0.5 * Math.sin(frame / 10);
  const models = [
    { name: 'Gemini 4 Neon', active: true },
    { name: 'Gemini 4 Carbon', active: false },
    { name: 'Gemini 4 Hydrogen', active: false },
  ];

  return (
    <svg width="440" height="360" viewBox="0 0 440 360" style={{ overflow: 'visible' }}>
      {[148, 108, 70].map((r, idx) => (
        <circle
          key={r}
          cx={220}
          cy={170}
          r={r * interpolate(progress, [0, 1], [0.76, 1])}
          fill="none"
          stroke={idx === 2 ? accent : KITE_THEME.moonSilver}
          strokeOpacity={idx === 2 ? 0.45 : 0.14 - idx * 0.02}
          strokeWidth={1.25}
          strokeDasharray={idx === 0 ? '4 10' : undefined}
        />
      ))}

      {/* Central luminous prism hub */}
      <polygon
        points="220,126 258,170 220,214 182,170"
        fill="rgba(56, 232, 255, 0.12)"
        stroke={accent}
        strokeWidth={1.8}
        opacity={progress}
      />
      <circle cx={220} cy={170} r={6 + pulse * 2} fill={accent} opacity={progress} />

      {/* Crisp connected Antigravity pills */}
      {models.map((m, idx) => {
        const y = 252 + idx * 34;
        const slide = interpolate(progress, [idx * 0.12, 1], [20, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        return (
          <g key={m.name} transform={`translate(${slide}, 0)`} opacity={progress}>
            <rect
              x={95}
              y={y}
              width={250}
              height={26}
              rx={KITE_THEME.radiusControl}
              fill={m.active ? 'rgba(56, 232, 255, 0.14)' : 'rgba(12, 17, 29, 0.85)'}
              stroke={m.active ? accent : 'rgba(214, 232, 255, 0.14)'}
              strokeWidth={1}
            />
            <circle
              cx={112}
              cy={y + 13}
              r={3.5}
              fill={m.active ? accent : KITE_THEME.inkMuted}
            />
            <text
              x={126}
              y={y + 17}
              fill={m.active ? KITE_THEME.inkPrimary : KITE_THEME.inkSecondary}
              fontFamily={KITE_THEME.fontMono}
              fontSize={11.5}
              fontWeight={m.active ? 700 : 500}
            >
              {m.name}
            </text>
            {m.active && (
              <text
                x={330}
                y={y + 17}
                textAnchor="end"
                fill={accent}
                fontFamily={KITE_THEME.fontMono}
                fontSize={10}
                fontWeight={600}
              >
                ACTIVE
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};

const SwarmSchematic: React.FC<{ progress: number; frame: number; accent: string }> = ({
  progress,
  frame,
  accent,
}) => {
  const targets = [
    { x: 96, y: 266, label: 'SCOUT' },
    { x: 220, y: 286, label: 'OPTIMIZER' },
    { x: 344, y: 266, label: 'VERIFIER' },
  ];
  const dashOffset = -(frame * 2.2);

  return (
    <svg width="440" height="360" viewBox="0 0 440 360" style={{ overflow: 'visible' }}>
      {targets.map((node, idx) => {
        const d = `M 220 96 C 220 176, ${node.x} 182, ${node.x} ${node.y - 26}`;
        return (
          <g key={node.label} opacity={progress}>
            <path
              d={d}
              fill="none"
              stroke="rgba(214, 232, 255, 0.18)"
              strokeWidth={1.5}
            />
            <path
              d={d}
              fill="none"
              stroke={accent}
              strokeWidth={2}
              strokeDasharray="10 42"
              strokeDashoffset={dashOffset - idx * 16}
              strokeLinecap="round"
            />
          </g>
        );
      })}

      {/* Coordinator node */}
      <g opacity={progress}>
        <rect
          x={145}
          y={58}
          width={150}
          height={38}
          rx={KITE_THEME.radiusControl}
          fill="rgba(52, 211, 153, 0.14)"
          stroke={accent}
          strokeWidth={1.5}
        />
        <text
          x={220}
          y={81}
          textAnchor="middle"
          fill={KITE_THEME.inkPrimary}
          fontFamily={KITE_THEME.fontMono}
          fontSize={12}
          fontWeight={700}
          letterSpacing={1.4}
        >
          COORDINATOR
        </text>
      </g>

      {/* Specialist nodes */}
      {targets.map((node) => (
        <g key={node.label} opacity={progress}>
          <rect
            x={node.x - 54}
            y={node.y - 24}
            width={108}
            height={36}
            rx={KITE_THEME.radiusControl}
            fill="rgba(12, 17, 29, 0.9)"
            stroke="rgba(214, 232, 255, 0.2)"
            strokeWidth={1.2}
          />
          <circle cx={node.x - 36} cy={node.y - 6} r={3.2} fill={accent} />
          <text
            x={node.x - 24}
            y={node.y - 2}
            fill={KITE_THEME.moonSilver}
            fontFamily={KITE_THEME.fontMono}
            fontSize={10.5}
            fontWeight={600}
          >
            {node.label}
          </text>
        </g>
      ))}
    </svg>
  );
};

const TerminalSchematic: React.FC<{ progress: number; frame: number; accent: string }> = ({
  progress,
  frame,
  accent,
}) => {
  const pillShift = interpolate(frame, [24, 58], [0, 1], {
    easing: Easing.inOut(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const compressWidth = interpolate(progress, [0.15, 0.9], [312, 54], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <svg width="440" height="360" viewBox="0 0 440 360" style={{ overflow: 'visible' }}>
      {/* Mini stylized stadium Code | Thread pill */}
      <g opacity={progress}>
        <rect
          x={132}
          y={58}
          width={176}
          height={36}
          rx={18}
          fill="rgba(12, 17, 29, 0.92)"
          stroke="rgba(214, 232, 255, 0.2)"
          strokeWidth={1.2}
        />
        <rect
          x={136 + pillShift * 84}
          y={62}
          width={84}
          height={28}
          rx={14}
          fill="rgba(56, 232, 255, 0.22)"
          stroke={accent}
          strokeWidth={1}
        />
        <text
          x={178}
          y={80}
          textAnchor="middle"
          fill={pillShift < 0.5 ? KITE_THEME.inkPrimary : KITE_THEME.inkSecondary}
          fontFamily={KITE_THEME.fontSans}
          fontSize={12}
          fontWeight={600}
        >
          Thread
        </text>
        <text
          x={262}
          y={80}
          textAnchor="middle"
          fill={pillShift >= 0.5 ? KITE_THEME.inkPrimary : KITE_THEME.inkSecondary}
          fontFamily={KITE_THEME.fontSans}
          fontSize={12}
          fontWeight={600}
        >
          Code
        </text>
      </g>

      {/* Token compression meter */}
      <g opacity={progress}>
        <rect
          x={48}
          y={136}
          width={344}
          height={150}
          rx={KITE_THEME.radiusCard}
          fill="rgba(10, 15, 26, 0.88)"
          stroke="rgba(214, 232, 255, 0.14)"
          strokeWidth={1.2}
        />
        <text
          x={72}
          y={168}
          fill={KITE_THEME.inkSecondary}
          fontFamily={KITE_THEME.fontMono}
          fontSize={11}
          fontWeight={600}
        >
          RAW STREAM · 48.2K TOKENS
        </text>
        <rect
          x={72}
          y={180}
          width={296}
          height={14}
          rx={4}
          fill="rgba(214, 232, 255, 0.12)"
        />
        <rect
          x={72}
          y={180}
          width={compressWidth}
          height={14}
          rx={4}
          fill={accent}
        />
        <text
          x={72}
          y={236}
          fill={KITE_THEME.inkPrimary}
          fontFamily={KITE_THEME.fontMono}
          fontSize={26}
          fontWeight={700}
        >
          85.7% SAVED
        </text>
        <text
          x={72}
          y={262}
          fill={accent}
          fontFamily={KITE_THEME.fontMono}
          fontSize={11.5}
          fontWeight={500}
        >
          kite ctx lossless AST + error retention
        </text>
      </g>
    </svg>
  );
};

const DiffsSchematic: React.FC<{ progress: number }> = ({ progress }) => {
  const rows = [
    { w: 230, type: 'neutral' },
    { w: 190, type: 'del' },
    { w: 268, type: 'add' },
    { w: 254, type: 'add' },
    { w: 210, type: 'neutral' },
    { w: 244, type: 'add' },
  ];

  return (
    <svg width="440" height="360" viewBox="0 0 440 360" style={{ overflow: 'visible' }}>
      <rect
        x={44}
        y={66}
        width={352}
        height={224}
        rx={KITE_THEME.radiusCard}
        fill="rgba(10, 15, 26, 0.9)"
        stroke="rgba(214, 232, 255, 0.16)"
        strokeWidth={1.2}
        opacity={progress}
      />
      <text
        x={68}
        y={98}
        fill={KITE_THEME.accentGold}
        fontFamily={KITE_THEME.fontMono}
        fontSize={11.5}
        fontWeight={600}
        opacity={progress}
      >
        src/ctx/crusher.rs · +8 −2
      </text>

      {rows.map((r, idx) => {
        const slide = interpolate(progress, [idx * 0.08, 1], [18, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        const y = 118 + idx * 26;
        const fill =
          r.type === 'add'
            ? 'rgba(52, 211, 153, 0.26)'
            : r.type === 'del'
              ? 'rgba(251, 113, 133, 0.24)'
              : 'rgba(214, 232, 255, 0.11)';
        const bar =
          r.type === 'add'
            ? KITE_THEME.accentEmerald
            : r.type === 'del'
              ? KITE_THEME.accentRose
              : 'rgba(214, 232, 255, 0.28)';

        return (
          <g key={idx} transform={`translate(${slide}, 0)`} opacity={progress}>
            <rect x={64} y={y} width={312} height={18} rx={4} fill={fill} />
            <rect x={68} y={y + 6} width={r.w} height={6} rx={3} fill={bar} />
          </g>
        );
      })}
    </svg>
  );
};

const AgentsSchematic: React.FC<{ progress: number; frame: number; accent: string }> = ({
  progress,
  frame,
  accent,
}) => {
  const wave = (frame / 12) % 9;
  const cells = Array.from({ length: 9 }, (_, i) => i);

  return (
    <svg width="440" height="360" viewBox="0 0 440 360" style={{ overflow: 'visible' }}>
      {cells.map((idx) => {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        const x = 96 + col * 86;
        const y = 78 + row * 72;
        const active = Math.abs(idx - wave) < 1.35;
        return (
          <g key={idx} opacity={progress}>
            <rect
              x={x}
              y={y}
              width={68}
              height={54}
              rx={KITE_THEME.radiusControl}
              fill={active ? 'rgba(56, 232, 255, 0.16)' : 'rgba(12, 17, 29, 0.88)'}
              stroke={active ? accent : 'rgba(214, 232, 255, 0.16)'}
              strokeWidth={1.3}
            />
            <circle
              cx={x + 34}
              cy={y + 27}
              r={active ? 8 : 5}
              fill={active ? accent : KITE_THEME.moonSilver}
              fillOpacity={active ? 0.92 : 0.3}
            />
          </g>
        );
      })}
      <text
        x={220}
        y={318}
        textAnchor="middle"
        fill={KITE_THEME.inkSecondary}
        fontFamily={KITE_THEME.fontMono}
        fontSize={12}
        fontWeight={600}
        letterSpacing={1.8}
        opacity={progress}
      >
        29 LOCAL + CLOUD ENGINES
      </text>
    </svg>
  );
};

/**
 * Architectural chapter divider with oversized ghosted numeral, horizon beam reveal,
 * editorial copy, and a bespoke animated vector schematic.
 */
export const ChapterInterstitial: React.FC<ChapterInterstitialProps> = ({
  index,
  label,
  headlineLines,
  detail,
  accent = KITE_THEME.accentCyan,
  schematic,
}) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const isVertical = height > width;

  const progress = spring({
    frame: Math.max(0, frame - 6),
    fps,
    config: { damping: 22, stiffness: 150, mass: 0.95 },
  });

  const beamScale = interpolate(frame, [4, 42], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const numY = interpolate(frame, [0, 48], [26, 0], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <MoonlightStage
      wallpaperOpacity={0.28}
      overheadGlow="rgba(148, 197, 255, 0.14)"
      secondaryGlow={`${accent}14`}
      gridOpacity={0.036}
    >
      <AbsoluteFill
        style={{
          display: 'flex',
          flexDirection: isVertical ? 'column' : 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: isVertical ? '120px 64px' : '0 132px',
          gap: isVertical ? 56 : 72,
        }}
      >
        {/* Left editorial column */}
        <div
          style={{
            position: 'relative',
            flex: isVertical ? '0 0 auto' : '1 1 56%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
          }}
        >
          {/* Ghosted oversized architectural numeral */}
          <div
            style={{
              position: 'absolute',
              top: isVertical ? -102 : -132,
              left: -14,
              fontFamily: KITE_THEME.fontMono,
              fontSize: isVertical ? 180 : 224,
              fontWeight: 800,
              lineHeight: 0.9,
              letterSpacing: '-0.06em',
              color: KITE_THEME.moonSilver,
              opacity: 0.07 * progress,
              transform: `translateY(${numY}px)`,
              userSelect: 'none',
              pointerEvents: 'none',
            }}
          >
            {index}
          </div>

          <IndexTag index={index} label={label} delay={4} accent={accent} />

          {/* Horizon light-beam underline */}
          <div
            style={{
              marginTop: 18,
              marginBottom: 24,
              width: isVertical ? 420 : 480,
              height: 1.5,
              transformOrigin: 'left center',
              transform: `scaleX(${beamScale})`,
              background: `linear-gradient(90deg, ${accent} 0%, rgba(214, 232, 255, 0.35) 55%, transparent 100%)`,
            }}
          />

          <MaskedHeadline
            lines={headlineLines}
            delay={10}
            fontSize={isVertical ? 58 : 60}
            align="left"
            subcopy={detail}
            maxWidth={isVertical ? 900 : 720}
          />
        </div>

        {/* Right vector schematic card */}
        <div
          style={{
            flex: isVertical ? '0 0 auto' : '0 0 460px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
            borderRadius: KITE_THEME.radiusDialog,
            backgroundColor: 'rgba(8, 12, 22, 0.56)',
            border: `1px solid ${KITE_THEME.borderHairline}`,
            boxShadow: '0 32px 72px -20px rgba(0, 0, 0, 0.85)',
            transform: `scale(${interpolate(progress, [0, 1], [0.94, 1])})`,
            opacity: progress,
          }}
        >
          {schematic === 'antigravity' && (
            <AntigravitySchematic progress={progress} frame={frame} accent={accent} />
          )}
          {schematic === 'swarm' && (
            <SwarmSchematic progress={progress} frame={frame} accent={accent} />
          )}
          {schematic === 'terminal' && (
            <TerminalSchematic progress={progress} frame={frame} accent={accent} />
          )}
          {schematic === 'diffs' && <DiffsSchematic progress={progress} />}
          {schematic === 'agents' && (
            <AgentsSchematic progress={progress} frame={frame} accent={accent} />
          )}
        </div>
      </AbsoluteFill>
    </MoonlightStage>
  );
};
