import {
  hexToRgb,
  normalizeHexColor,
  resolveFeatureInkColor,
  type StudioBotFeatureInk,
} from './studio3d/types';

export interface StudioPalette {
  name: string;
  swatch: string;
  base: string;
  highlight: string;
  deep: string;
  rim: string;
  glow: string;
  visorInk: string;
}

export const SWATCHES: string[] = [
  '#FF6B5C',
  '#F59E0B',
  '#C08457',
  '#34D399',
  '#2DD4BF',
  '#38BDF8',
  '#818CF8',
  '#A78BFA',
  '#E879C7',
  '#FB7185',
  '#F97316',
  '#94A3B8',
];

export const PALETTES: StudioPalette[] = [
  {
    name: 'Coral',
    swatch: SWATCHES[0],
    base: '#FF6B5C',
    highlight: '#FFA59B',
    deep: '#C93A2D',
    rim: '#FFD2CC',
    glow: 'rgba(255, 107, 92, 0.34)',
    visorInk: '#1A0B0B',
  },
  {
    name: 'Amber',
    swatch: SWATCHES[1],
    base: '#F59E0B',
    highlight: '#FCD34D',
    deep: '#B45309',
    rim: '#FEF08A',
    glow: 'rgba(245, 158, 11, 0.34)',
    visorInk: '#1A1105',
  },
  {
    name: 'Copper',
    swatch: SWATCHES[2],
    base: '#C08457',
    highlight: '#E5B893',
    deep: '#7D4C29',
    rim: '#F5D8BF',
    glow: 'rgba(192, 132, 87, 0.32)',
    visorInk: '#160E09',
  },
  {
    name: 'Emerald',
    swatch: SWATCHES[3],
    base: '#34D399',
    highlight: '#86EFAC',
    deep: '#059669',
    rim: '#D1FAE5',
    glow: 'rgba(52, 211, 153, 0.34)',
    visorInk: '#061711',
  },
  {
    name: 'Teal',
    swatch: SWATCHES[4],
    base: '#2DD4BF',
    highlight: '#7CEEE0',
    deep: '#0D9488',
    rim: '#CCFBF1',
    glow: 'rgba(45, 212, 191, 0.34)',
    visorInk: '#061515',
  },
  {
    name: 'Sky',
    swatch: SWATCHES[5],
    base: '#38BDF8',
    highlight: '#8CE0FF',
    deep: '#0284C7',
    rim: '#E0F2FE',
    glow: 'rgba(56, 189, 248, 0.36)',
    visorInk: '#07131E',
  },
  {
    name: 'Indigo',
    swatch: SWATCHES[6],
    base: '#818CF8',
    highlight: '#BAC2FF',
    deep: '#4F46E5',
    rim: '#E0E7FF',
    glow: 'rgba(129, 140, 248, 0.36)',
    visorInk: '#0B0D20',
  },
  {
    name: 'Violet',
    swatch: SWATCHES[7],
    base: '#A78BFA',
    highlight: '#D0BFFF',
    deep: '#6D28D9',
    rim: '#EDE9FE',
    glow: 'rgba(167, 139, 250, 0.36)',
    visorInk: '#120A22',
  },
  {
    name: 'Orchid',
    swatch: SWATCHES[8],
    base: '#E879C7',
    highlight: '#F9B4E5',
    deep: '#A21CAF',
    rim: '#FCE7F3',
    glow: 'rgba(232, 121, 199, 0.34)',
    visorInk: '#1D0919',
  },
  {
    name: 'Rose',
    swatch: SWATCHES[9],
    base: '#FB7185',
    highlight: '#FDA4AF',
    deep: '#BE123C',
    rim: '#FFE4E6',
    glow: 'rgba(251, 113, 133, 0.34)',
    visorInk: '#1D090E',
  },
  {
    name: 'Tangerine',
    swatch: SWATCHES[10],
    base: '#F97316',
    highlight: '#FDBA74',
    deep: '#C2410C',
    rim: '#FFEDD5',
    glow: 'rgba(249, 115, 22, 0.34)',
    visorInk: '#1B0D05',
  },
  {
    name: 'Slate',
    swatch: SWATCHES[11],
    base: '#94A3B8',
    highlight: '#CBD5E1',
    deep: '#475569',
    rim: '#F1F5F9',
    glow: 'rgba(148, 163, 184, 0.3)',
    visorInk: '#0C1118',
  },
];

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h / 6) * 360, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hue < 60) [r1, g1, b1] = [c, x, 0];
  else if (hue < 120) [r1, g1, b1] = [x, c, 0];
  else if (hue < 180) [r1, g1, b1] = [0, c, x];
  else if (hue < 240) [r1, g1, b1] = [0, x, c];
  else if (hue < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`;
}

export function hexToHueDegrees(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return Math.round(rgbToHsl(r, g, b).h);
}

export function shiftHexHue(hex: string, deltaDeg: number, satBoost = 1, lightShift = 0): string {
  const { r, g, b } = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(r, g, b);
  return hslToHex(
    h + deltaDeg,
    Math.min(1, s * satBoost),
    Math.max(0.08, Math.min(0.94, l + lightShift))
  );
}

export function derivePaletteFromHex(
  hex: string,
  featureInk: StudioBotFeatureInk = 'auto'
): StudioPalette {
  const base = normalizeHexColor(hex);
  const { r, g, b } = hexToRgb(base);
  const { h, s, l } = rgbToHsl(r, g, b);
  const highlight = hslToHex(h, Math.min(1, s * 0.92), Math.min(0.92, l + 0.17));
  const deep = hslToHex(h, Math.min(1, s * 1.12), Math.max(0.08, l * 0.6));
  const rim = hslToHex(h, Math.min(1, s * 0.85), Math.min(0.96, l + 0.28));
  const visorInk = resolveFeatureInkColor(base, featureInk);
  return {
    name: base,
    swatch: base,
    base,
    highlight,
    deep,
    rim,
    glow: `rgba(${r}, ${g}, ${b}, 0.36)`,
    visorInk,
  };
}

export function getAvatarPalette(swatchIndex: number): StudioPalette {
  const safe = Number.isFinite(swatchIndex)
    ? ((Math.trunc(swatchIndex) % PALETTES.length) + PALETTES.length) % PALETTES.length
    : 0;
  return PALETTES[safe] ?? PALETTES[0];
}

export function resolveAvatarPalette(
  swatchIndex: number,
  customColor?: string,
  featureInk: StudioBotFeatureInk = 'auto'
): StudioPalette {
  if (customColor && customColor.trim()) {
    return derivePaletteFromHex(customColor, featureInk);
  }
  const basePalette = getAvatarPalette(swatchIndex);
  if (featureInk === 'auto') {
    return basePalette;
  }
  return {
    ...basePalette,
    visorInk: resolveFeatureInkColor(basePalette.base, featureInk),
  };
}
