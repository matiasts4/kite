import { Easing } from 'remotion';

/**
 * Kite Code Launch Film v5.1 — Authentic Design Tokens
 *
 * Sourced directly from the real Kite Code desktop application:
 * - AGENTS.md (4-tier semantic radius & control height contracts)
 * - src/bundle.css & src/visual-language.css ([data-theme=dark] & 4-tier glass)
 * - src/lib/themeCustomizations.ts (kite-dark house obsidian palette)
 * - src/motion/standard/tokens.ts (exact motion curves & spring physics)
 * - src/components/theme/argosPrototypeFigures.tsx (Argos obsidian-gold metalwork)
 */
export const KITE_THEME = {
  // Warm-neutral obsidian grounds & surfaces (never cyber-navy)
  stageGround: '#090a0c',
  bgCanvas: '#0a0a0a',
  bgDeepVignette: '#050608',
  surfaceChassis: '#0b0c0f',
  surfacePane: '#0d0f12',
  surfacePaneAlt: '#141414',
  surfaceElevated: '#1c1c1c',
  surfaceOverlay: '#202020',
  surfaceTerminal: '#0a0b0e',

  // Typography ink hierarchy
  textPrimary: '#fafafa',
  textSecondary: '#a1a1a1',
  textTertiary: '#6e6e6e',
  textMuted: '#737373',

  // Restrained functional accents (focus, active mode tint, semantic telemetry only)
  accent: '#5c8fff',
  accentFill: '#2a62ea',
  accentBlueCore: '#dbebff',
  opticalCyan: '#38bdf8',

  // Argos sculptural metalwork palette
  champagneGold: '#E2C086',
  titaniumLight: '#CBD5E1',
  titaniumMid: '#94A3B8',
  obsidianFacetHi: '#1E2B42',
  obsidianFacetMid: '#121A2B',
  obsidianFacetLo: '#090E18',

  // Semantic status & diff colors
  statusRunning: '#4ade80',
  diffAdd: '#22c55e',
  diffDel: '#ef4444',
  warning: '#fbbf24',

  // Architectural hairlines & tactile depth
  strokeRest: 'rgba(255, 255, 255, 0.10)',
  strokeStrong: 'rgba(255, 255, 255, 0.20)',
  shellSeam: 'rgba(255, 255, 255, 0.055)',
  insetHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)',
  insetHighlightStrong: 'inset 0 1px 0 rgba(255, 255, 255, 0.10)',
  shadowCard: '0 14px 28px -18px rgba(0, 0, 0, 0.8)',
  shadowOverlay: '0 18px 40px -24px rgba(0, 0, 0, 0.85)',
  shadowStage:
    '0 32px 80px -24px rgba(0, 0, 0, 0.88), 0 10px 28px -12px rgba(0, 0, 0, 0.72)',

  // Strict 4-tier semantic radius contract (AGENTS.md)
  radiusXs: 4,
  radiusSm: 6,
  radiusControl: 8,
  radiusCard: 12,
  radiusDialog: 14,
  radiusPill: 9999,

  // Exact real font stacks
  fontSans:
    '"Geist Variable", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  fontMono:
    '"JetBrains Mono", "Cascadia Mono", "Cascadia Code", ui-monospace, "SFMono-Regular", Consolas, monospace',
} as const;

/** Concentric nested radius contract (`calc(r - 1px)`). */
export const innerRadius = (outerRadius: number): number => Math.max(0, outerRadius - 1);

/** Exact motion curves & springs from `src/motion/standard/tokens.ts` and `TitleBar.tsx`. */
export const KITE_MOTION = {
  easeOut: Easing.bezier(0.23, 1, 0.32, 1),
  easeMode: Easing.bezier(0.22, 1, 0.36, 1),
  easeCinematic: Easing.bezier(0.42, 0, 0.22, 1),
  easeExpo: Easing.bezier(0.19, 1, 0.22, 1),
  easeSoft: Easing.bezier(0.215, 0.61, 0.355, 1),
  modePillSpring: {
    stiffness: 420,
    damping: 28,
    mass: 0.72,
  },
  popSpring: {
    stiffness: 400,
    damping: 29,
    mass: 1,
  },
  selectionSpring: {
    stiffness: 300,
    damping: 30,
    mass: 1,
  },
  /** Slower, architectural weighted springs for unhurried editorial motion. */
  weighted: {
    stiffness: 140,
    damping: 24,
    mass: 1.35,
  },
  glide: {
    stiffness: 110,
    damping: 26,
    mass: 1.45,
  },
  calm: {
    stiffness: 90,
    damping: 28,
    mass: 1.6,
  },
} as const;

export type EditorialAccentKey = 'amber' | 'cyan' | 'emerald' | 'cobalt' | 'gold';

/**
 * Unified Editorial Stage Design Tokens for Remotion cards, chapter bridges,
 * and contact-sheet previews. Zero CSS blur filters or SVG turbulence.
 */
export const EDITORIAL_STAGE = {
  widthLandscape: 980,
  widthPortrait: 860,
  minHeightLandscape: 410,
  minHeightPortrait: 540,
  borderRadiusOuter: KITE_THEME.radiusDialog, // 14px
  borderRadiusInner: innerRadius(KITE_THEME.radiusDialog), // 13px concentric
  pillRadiusOuter: KITE_THEME.radiusControl, // 8px
  pillRadiusInner: innerRadius(KITE_THEME.radiusControl), // 7px concentric
  headerHeight: 68,
  paddingLandscape: '26px 38px 28px',
  paddingPortrait: '26px 28px 26px',
  surfaceGradient: 'linear-gradient(180deg, #0b0c0f 0%, #12141a 100%)',
  surfaceRecessed: '#090a0d',
  rimStrokeRest: 'rgba(255, 255, 255, 0.11)',
  dividerGradient:
    'linear-gradient(90deg, rgba(255, 255, 255, 0.04) 0%, rgba(255, 255, 255, 0.12) 50%, rgba(255, 255, 255, 0.04) 100%)',
  shadowChassis:
    '0 36px 88px -22px rgba(0, 0, 0, 0.92), 0 12px 32px -12px rgba(0, 0, 0, 0.78)',
  insetShadow:
    'inset 0 2px 10px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
  accents: {
    amber: '#E2C086',
    cyan: '#38bdf8',
    emerald: '#4ade80',
    cobalt: '#5c8fff',
    gold: '#E2C086',
  } satisfies Record<EditorialAccentKey, string>,
  typography: {
    kickerSize: 11.5,
    kickerTracking: '0.12em',
    titleLandscape: 38,
    titlePortrait: 32,
    subtitleSize: 14,
    telemetrySize: 12,
  },
} as const;

/**
 * Linear-Inspired Architectural Stage Design Tokens (Launch Film v15).
 *
 * Precision 1px specular borders, layered deep-obsidian glass cards, subtle drafting hairlines,
 * and tight Geist Variable display typography — zero CSS blur() or SVG turbulence.
 */
export const LINEAR_STAGE = {
  surfaceGlassTop: 'rgba(20, 23, 31, 0.96)',
  surfaceGlassBottom: 'rgba(10, 12, 17, 0.98)',
  surfaceRecessed: '#07080c',
  surfaceElevated: '#12151e',
  hairlineGrid: 'rgba(255, 255, 255, 0.042)',
  hairlineStrong: 'rgba(255, 255, 255, 0.12)',
  specularRim: 'linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.28) 50%, transparent 100%)',
  cobaltRim: 'linear-gradient(90deg, transparent 0%, rgba(92, 143, 255, 0.65) 50%, transparent 100%)',
  goldRim: 'linear-gradient(90deg, transparent 0%, rgba(226, 192, 134, 0.62) 50%, transparent 100%)',
  emeraldRim: 'linear-gradient(90deg, transparent 0%, rgba(74, 222, 128, 0.58) 50%, transparent 100%)',
  borderLinear: 'linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.06) 45%, rgba(255, 255, 255, 0.03) 100%)',
  shadowDeep: '0 40px 96px -24px rgba(0, 0, 0, 0.92), 0 14px 34px -14px rgba(0, 0, 0, 0.82)',
  shadowFloatingCard: '0 24px 60px -20px rgba(0, 0, 0, 0.88), inset 0 1px 0 rgba(255, 255, 255, 0.11)',
  textInkMuted: '#8b92a1',
  textInkDim: '#646b78',
} as const;
