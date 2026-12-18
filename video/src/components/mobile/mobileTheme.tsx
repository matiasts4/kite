import React from 'react';
import { KITE_THEME } from '../../theme';

/**
 * Exact calibrated `kite-dark` + `glassActive` palette derived verbatim from
 * `kite-mobile/src/theme/themePacks.ts` (`deriveThemeColors(VISUAL_THEME_PACKS[0], { translucent: true, hasWallpaper: true })`)
 * and `kite-mobile/src/theme/tokens.ts`.
 */
export const MOBILE_COLORS = {
  bg: '#090a0c',
  solidSurface: '#0d0f12',
  // Calibrated glass alphas from GLASS_SURFACE_ALPHA (dark mode)
  headerBg: 'rgba(11, 13, 16, 0.30)',
  fieldBg: 'rgba(9, 10, 12, 0.48)',
  codeBg: 'rgba(10, 11, 14, 0.62)',
  surface: 'rgba(13, 15, 18, 0.62)',
  surfaceElevated: 'rgba(30, 32, 36, 0.68)',
  chrome: 'rgba(11, 13, 16, 0.82)',
  composerBg: 'rgba(30, 32, 36, 0.82)',
  userBubbleBg: 'rgba(34, 36, 40, 0.76)',
  nestedCardBg: 'rgba(243, 244, 246, 0.06)',
  activeTabSlotBg: 'rgba(255, 255, 255, 0.09)',
  activeTabSlotBorder: 'rgba(255, 255, 255, 0.14)',

  stroke: 'rgba(243, 244, 246, 0.08)',
  strokeStrong: 'rgba(243, 244, 246, 0.15)',
  glassBorder: 'rgba(243, 244, 246, 0.11)',
  separator: 'rgba(243, 244, 246, 0.065)',
  shellSeam: 'rgba(243, 244, 246, 0.065)',
  bevelTop: 'rgba(255, 255, 255, 0.09)',

  textPrimary: '#f3f4f6',
  textSecondary: '#9ca3af',
  textMuted: '#727882',

  accent: '#5c8fff',
  accentMuted: 'rgba(92, 143, 255, 0.12)',
  accentSoft: 'rgba(92, 143, 255, 0.15)',
  accentBorder: 'rgba(92, 143, 255, 0.42)',
  accentInk: '#ffffff',

  primaryHeroBg: '#f3f4f6',
  primaryHeroInk: '#090a0c',

  success: '#22c55e',
  successSoft: 'rgba(34, 197, 94, 0.15)',
  successBorder: 'rgba(34, 197, 94, 0.38)',

  warning: '#f59e0b',
  warningSoft: 'rgba(245, 158, 11, 0.15)',
  warningBorder: 'rgba(245, 158, 11, 0.40)',
  warningInk: '#1a1204',

  danger: '#ef4444',
  dangerSoft: 'rgba(239, 68, 68, 0.15)',
  dangerBorder: 'rgba(239, 68, 68, 0.42)',

  diffAddBg: 'rgba(34, 197, 94, 0.18)',
  diffDelBg: 'rgba(239, 68, 68, 0.18)',

  orbIdleBg: 'rgba(24, 33, 52, 0.86)',
} as const;

export const MOBILE_RADII = {
  sm: 6,
  control: 8,
  card: 12,
  dialog: 14,
  xl: 16,
  sheet: 20,
  pill: 9999,
} as const;

export const MOBILE_FONT = {
  sans: KITE_THEME.fontSans,
  mono: KITE_THEME.fontMono,
} as const;

// Exact SVG dock icons lifted verbatim from `kite-mobile/src/components/navigation/FloatingGlassTabBar.tsx`

export const DockThreadsIcon: React.FC<{ size?: number; color: string; focused: boolean }> = ({
  size = 18,
  color,
  focused,
}) => {
  const sw = focused ? 1.85 : 1.6;
  const fill = focused ? color : 'none';
  const fillOpacity = focused ? 0.18 : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <rect x={3.5} y={3.5} width={7} height={7} rx={2.2} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <rect x={13.5} y={3.5} width={7} height={7} rx={2.2} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <rect x={3.5} y={13.5} width={7} height={7} rx={2.2} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <rect x={13.5} y={13.5} width={7} height={7} rx={2.2} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
    </svg>
  );
};

export const DockAgentsIcon: React.FC<{ size?: number; color: string; focused?: boolean }> = ({
  size = 18,
  color,
  focused = false,
}) => {
  const sw = focused ? 1.85 : 1.6;
  const fill = focused ? color : 'none';
  const fillOpacity = focused ? 0.18 : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <line x1={12} y1={5.4} x2={12} y2={7.9} stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <circle cx={12} cy={4.2} r={1.3} fill={color} />
      <rect x={3.8} y={7.9} width={16.4} height={12.4} rx={4.4} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <circle cx={9.3} cy={14.1} r={1.35} fill={color} />
      <circle cx={14.7} cy={14.1} r={1.35} fill={color} />
    </svg>
  );
};

export const DockChangesIcon: React.FC<{ size?: number; color: string; focused?: boolean }> = ({
  size = 18,
  color,
  focused = false,
}) => {
  const sw = focused ? 1.85 : 1.6;
  const fill = focused ? color : 'none';
  const fillOpacity = focused ? 0.18 : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx={7} cy={6.2} r={2.3} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <circle cx={17} cy={9.2} r={2.3} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <circle cx={7} cy={17.8} r={2.3} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <path d="M7 8.6V15.4" stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <path d="M17 11.6C17 14.7 14.3 16.9 9.4 17.5" stroke={color} strokeWidth={sw} strokeLinecap="round" />
    </svg>
  );
};

export const DockSettingsIcon: React.FC<{ size?: number; color: string; focused?: boolean }> = ({
  size = 18,
  color,
  focused = false,
}) => {
  const sw = focused ? 1.85 : 1.6;
  const fill = focused ? color : 'none';
  const fillOpacity = focused ? 0.2 : 0;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <line x1={4} y1={8.5} x2={8.6} y2={8.5} stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <line x1={13.6} y1={8.5} x2={20} y2={8.5} stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <circle cx={11.1} cy={8.5} r={2.3} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
      <line x1={4} y1={15.5} x2={12.4} y2={15.5} stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <line x1={17.4} y1={15.5} x2={20} y2={15.5} stroke={color} strokeWidth={sw} strokeLinecap="round" />
      <circle cx={14.9} cy={15.5} r={2.3} stroke={color} strokeWidth={sw} fill={fill} fillOpacity={fillOpacity} />
    </svg>
  );
};

export const DockVoiceWaveIcon: React.FC<{ size?: number; color: string; phase?: number }> = ({
  size = 21,
  color,
  phase = 0,
}) => {
  const pulse = (offset: number, halfSpan: number) => {
    const scale = 0.78 + 0.22 * Math.sin(phase + offset);
    const h = halfSpan * scale;
    return { y1: 12 - h, y2: 12 + h };
  };
  const b1 = pulse(0, 2.2);
  const b2 = pulse(0.8, 6.0);
  const b3 = pulse(1.6, 4.2);
  const b4 = pulse(2.4, 2.0);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <line x1={5.5} y1={b1.y1} x2={5.5} y2={b1.y2} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      <line x1={9.8} y1={b2.y1} x2={9.8} y2={b2.y2} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      <line x1={14.2} y1={b3.y1} x2={14.2} y2={b3.y2} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
      <line x1={18.5} y1={b4.y1} x2={18.5} y2={b4.y2} stroke={color} strokeWidth={2.2} strokeLinecap="round" />
    </svg>
  );
};

export const ChevronDownSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 12,
  color = MOBILE_COLORS.textMuted,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const ChevronRightSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 14,
  color = MOBILE_COLORS.textMuted,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 6l6 6-6 6" />
  </svg>
);

export const ChevronLeftSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 18,
  color = MOBILE_COLORS.textPrimary,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M15 18l-6-6 6-6" />
  </svg>
);

export const GaugeSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 15,
  color = MOBILE_COLORS.textPrimary,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round">
    <path d="m12 14 4-4" />
    <path d="M3.34 19a10 10 0 1 1 17.32 0" />
  </svg>
);

export const SearchSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 14,
  color = MOBILE_COLORS.textMuted,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <circle cx={11} cy={11} r={7.5} />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

export const ZapSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 12,
  color = MOBILE_COLORS.accent,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

export const CompassSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 11,
  color = MOBILE_COLORS.textSecondary,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <circle cx={12} cy={12} r={9.5} />
    <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
  </svg>
);

export const BrainSvg: React.FC<{ size?: number; color?: string }> = ({
  size = 11,
  color = MOBILE_COLORS.textSecondary,
}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z" />
    <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z" />
  </svg>
);
