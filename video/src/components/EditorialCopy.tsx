import React from 'react';
import { Easing, interpolate, useCurrentFrame } from 'remotion';
import { KITE_THEME } from '../theme';

export const EXPO_OUT = Easing.bezier(0.16, 1, 0.3, 1);

interface IndexTagProps {
  index?: string;
  label: string;
  delay?: number;
  accent?: string;
}

export const IndexTag: React.FC<IndexTagProps> = ({
  index,
  label,
  delay = 0,
  accent = KITE_THEME.accentCyan,
}) => {
  const frame = useCurrentFrame();
  const t = interpolate(frame, [delay, delay + 20], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        fontFamily: KITE_THEME.fontMono,
        fontSize: 12,
        fontWeight: 600,
        letterSpacing: '0.16em',
        textTransform: 'uppercase',
        opacity: t,
        transform: `translateY(${interpolate(t, [0, 1], [8, 0])}px)`,
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          backgroundColor: accent,
          boxShadow: `0 0 10px ${accent}`,
          flexShrink: 0,
        }}
      />
      {index && <span style={{ color: KITE_THEME.inkPrimary }}>{index}</span>}
      {index && <span style={{ color: KITE_THEME.inkMuted }}>/</span>}
      <span style={{ color: KITE_THEME.moonSilver, opacity: 0.85 }}>{label}</span>
    </div>
  );
};

interface MaskedHeadlineProps {
  lines: { text: string; muted?: boolean; gradient?: boolean }[];
  delay?: number;
  fontSize?: number;
  align?: 'left' | 'center';
  subcopy?: string;
  maxWidth?: number;
  lineGap?: number;
}

export const MaskedHeadline: React.FC<MaskedHeadlineProps> = ({
  lines,
  delay = 4,
  fontSize = 56,
  align = 'center',
  subcopy,
  maxWidth = 1040,
  lineGap = 4,
}) => {
  const frame = useCurrentFrame();

  const subT = interpolate(
    frame,
    [delay + lines.length * 6 + 6, delay + lines.length * 6 + 26],
    [0, 1],
    {
      easing: EXPO_OUT,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: align === 'center' ? 'center' : 'flex-start',
        textAlign: align,
        maxWidth,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: lineGap }}>
        {lines.map((line, idx) => {
          const lineStart = delay + idx * 6;
          const p = interpolate(frame, [lineStart, lineStart + 26], [0, 1], {
            easing: EXPO_OUT,
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });

          const textStyle: React.CSSProperties = line.gradient
            ? {
                backgroundImage:
                  'linear-gradient(135deg, #FFFFFF 12%, #D4E4FF 56%, #8BC9FF 100%)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                color: '#FFFFFF',
              }
            : {
                color: line.muted ? KITE_THEME.inkSecondary : KITE_THEME.inkPrimary,
              };

          return (
            <div
              key={line.text}
              style={{
                overflow: 'hidden',
                paddingBottom: 6,
              }}
            >
              <div
                style={{
                  fontSize,
                  fontWeight: 700,
                  lineHeight: 1.06,
                  letterSpacing: '-0.036em',
                  opacity: interpolate(p, [0, 0.25, 1], [0, 1, 1]),
                  transform: `translateY(${interpolate(p, [0, 1], [Math.round(fontSize * 1.18), 0])}px)`,
                  ...textStyle,
                }}
              >
                {line.text}
              </div>
            </div>
          );
        })}
      </div>

      {subcopy && (
        <div
          style={{
            marginTop: 14,
            fontSize: Math.max(17, Math.round(fontSize * 0.34)),
            fontWeight: 450,
            lineHeight: 1.48,
            letterSpacing: '-0.01em',
            color: KITE_THEME.inkSecondary,
            maxWidth: align === 'center' ? 760 : 620,
            opacity: subT,
            transform: `translateY(${interpolate(subT, [0, 1], [10, 0])}px)`,
          }}
        >
          {subcopy}
        </div>
      )}
    </div>
  );
};

interface SceneCaptionProps {
  index: string;
  label: string;
  headline: string;
  detail: string;
  enterFrame?: number;
  fadeOutFrame?: number;
  accent?: string;
}

/**
 * Unobtrusive glass caption docked bottom-left that introduces each live desktop act
 * smoothly and recedes automatically so the full-bleed Kite app owns the viewport.
 */
export const SceneCaption: React.FC<SceneCaptionProps> = ({
  index,
  label,
  headline,
  detail,
  enterFrame = 18,
  fadeOutFrame = 250,
  accent = KITE_THEME.accentCyan,
}) => {
  const frame = useCurrentFrame();

  const inT = interpolate(frame, [enterFrame, enterFrame + 24], [0, 1], {
    easing: EXPO_OUT,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const outT = interpolate(frame, [fadeOutFrame, fadeOutFrame + 28], [1, 0], {
    easing: Easing.inOut(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const opacity = inT * outT;
  if (opacity <= 0.01) return null;

  return (
    <div
      style={{
        position: 'absolute',
        left: 60,
        bottom: 44,
        maxWidth: 540,
        padding: '16px 22px',
        borderRadius: KITE_THEME.radiusCard,
        backgroundColor: 'rgba(8, 12, 22, 0.86)',
        border: `1px solid ${KITE_THEME.borderBright}`,
        boxShadow:
          '0 24px 48px -12px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
        opacity,
        transform: `translateY(${interpolate(inT, [0, 1], [14, 0]) + interpolate(outT, [0, 1], [6, 0])}px)`,
        pointerEvents: 'none',
        zIndex: 40,
      }}
    >
      <IndexTag index={index} label={label} delay={enterFrame} accent={accent} />
      <div
        style={{
          marginTop: 8,
          fontSize: 22,
          fontWeight: 700,
          letterSpacing: '-0.025em',
          lineHeight: 1.2,
          color: KITE_THEME.inkPrimary,
        }}
      >
        {headline}
      </div>
      <div
        style={{
          marginTop: 5,
          fontSize: 14,
          fontWeight: 450,
          lineHeight: 1.4,
          color: KITE_THEME.inkSecondary,
        }}
      >
        {detail}
      </div>
    </div>
  );
};
