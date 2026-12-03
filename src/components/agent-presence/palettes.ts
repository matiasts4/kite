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

export function getAvatarPalette(swatchIndex: number): StudioPalette {
  const safe = Number.isFinite(swatchIndex)
    ? ((Math.trunc(swatchIndex) % PALETTES.length) + PALETTES.length) % PALETTES.length
    : 0;
  return PALETTES[safe] ?? PALETTES[0];
}
