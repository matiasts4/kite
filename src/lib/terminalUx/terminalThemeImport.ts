export type TerminalThemeFormat = 'ghostty' | 'warp';
export type RgbTuple = [number, number, number];

export interface ContrastAdjustmentResult {
  color: string;
  original: string;
  ratio: number;
  adjusted: boolean;
}

export interface ImportedTerminalTheme {
  format: TerminalThemeFormat;
  name: string;
  mode: 'dark' | 'light';
  background: string;
  foreground: string;
  cursor: string;
  selectionBackground: string;
  selectionForeground: string;
  ansi: string[];
  contrastRatio: number;
  contrastAdjusted: boolean;
}

const DEFAULT_DARK_ANSI: readonly string[] = [
  '#171717', '#e06c75', '#7fd99a', '#e8c87a',
  '#5c8fff', '#c678dd', '#5ec8c5', '#d4d4d4',
  '#767c8a', '#ff8a8a', '#a8f0b8', '#ffe08a',
  '#8ab0ff', '#dca8f0', '#8ae8e4', '#fafafa',
];

const DEFAULT_LIGHT_ANSI: readonly string[] = [
  '#24292f', '#cf222e', '#1a7f37', '#9a6700',
  '#0969da', '#8250df', '#1b7c83', '#6e7781',
  '#57606a', '#a40e26', '#2da44e', '#bf8700',
  '#218bff', '#a475f9', '#3192aa', '#f6f8fa',
];

const WARP_COLOR_NAMES = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
] as const;

export function normalizeHexColor(input: string | undefined | null): string | null {
  if (typeof input !== 'string') return null;
  let clean = input.trim().replace(/^['"]|['"]$/g, '').trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    clean = clean
      .split('')
      .map((ch) => ch + ch)
      .join('');
    return `#${clean.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean) || /^[0-9a-fA-F]{8}$/.test(clean)) {
    return `#${clean.slice(0, 6).toLowerCase()}`;
  }
  return null;
}

export function hexToRgb(hex: string): RgbTuple | null {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return null;
  const h = normalized.slice(1);
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(rgb: readonly [number, number, number]): string {
  const toHex = (value: number) => clampByte(value).toString(16).padStart(2, '0');
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

export function getRelativeLuminance(rgb: readonly [number, number, number]): number {
  const channel = (value: number) => {
    const s = clampByte(value) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

export function getContrastRatio(fgHex: string, bgHex: string): number {
  const fgRgb = hexToRgb(fgHex);
  const bgRgb = hexToRgb(bgHex);
  if (!fgRgb || !bgRgb) return 1;
  const l1 = getRelativeLuminance(fgRgb);
  const l2 = getRelativeLuminance(bgRgb);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(from: RgbTuple, to: RgbTuple, t: number): RgbTuple {
  return [
    clampByte(from[0] + (to[0] - from[0]) * t),
    clampByte(from[1] + (to[1] - from[1]) * t),
    clampByte(from[2] + (to[2] - from[2]) * t),
  ];
}

function findContrastingMix(fgRgb: RgbTuple, bgHex: string, targetRgb: RgbTuple, minRatio: number): {
  color: string;
  ratio: number;
} {
  let bestColor = rgbToHex(targetRgb);
  let bestRatio = getContrastRatio(bestColor, bgHex);
  if (bestRatio < minRatio) {
    return { color: bestColor, ratio: bestRatio };
  }
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 12; step += 1) {
    const mid = (lo + hi) * 0.5;
    const candidate = rgbToHex(mixRgb(fgRgb, targetRgb, mid));
    const ratio = getContrastRatio(candidate, bgHex);
    if (ratio >= minRatio) {
      bestColor = candidate;
      bestRatio = ratio;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return { color: bestColor, ratio: bestRatio };
}

export function ensureReadableContrast(
  fgHex: string,
  bgHex: string,
  minRatio = 4.5,
): ContrastAdjustmentResult {
  const original = normalizeHexColor(fgHex) ?? '#fafafa';
  const background = normalizeHexColor(bgHex) ?? '#0a0a0a';
  const initialRatio = getContrastRatio(original, background);

  if (initialRatio >= minRatio) {
    return { color: original, original, ratio: initialRatio, adjusted: false };
  }

  const fgRgb = hexToRgb(original) ?? [250, 250, 250];
  const bgRgb = hexToRgb(background) ?? [10, 10, 10];
  const bgIsDark = getRelativeLuminance(bgRgb) < 0.5;

  const primaryTarget: RgbTuple = bgIsDark ? [255, 255, 255] : [0, 0, 0];
  const secondaryTarget: RgbTuple = bgIsDark ? [0, 0, 0] : [255, 255, 255];

  const primary = findContrastingMix(fgRgb, background, primaryTarget, minRatio);
  if (primary.ratio >= minRatio) {
    return { color: primary.color, original, ratio: primary.ratio, adjusted: true };
  }

  const secondary = findContrastingMix(fgRgb, background, secondaryTarget, minRatio);
  if (secondary.ratio > primary.ratio) {
    return { color: secondary.color, original, ratio: secondary.ratio, adjusted: true };
  }

  return { color: primary.color, original, ratio: primary.ratio, adjusted: true };
}

function finalizeTheme(
  format: TerminalThemeFormat,
  name: string,
  rawBg: string | null,
  rawFg: string | null,
  rawCursor: string | null,
  rawSelBg: string | null,
  rawSelFg: string | null,
  ansiSlots: Array<string | null>,
  declaredMode?: 'dark' | 'light',
): ImportedTerminalTheme {
  const background = rawBg ?? (declaredMode === 'light' ? '#f8fafc' : '#0f1115');
  const bgRgb = hexToRgb(background) ?? [15, 17, 21];
  const mode: 'dark' | 'light' =
    declaredMode ?? (getRelativeLuminance(bgRgb) < 0.5 ? 'dark' : 'light');

  const defaultFg = mode === 'dark' ? '#e6edf3' : '#1f2328';
  const contrast = ensureReadableContrast(rawFg ?? defaultFg, background, 4.5);
  const defaults = mode === 'dark' ? DEFAULT_DARK_ANSI : DEFAULT_LIGHT_ANSI;

  const ansi = Array.from({ length: 16 }, (_, idx) => ansiSlots[idx] ?? defaults[idx]);
  const cursor = rawCursor ?? contrast.color;
  const selectionBackground = rawSelBg ?? (mode === 'dark' ? '#264f78' : '#b6d4fe');
  const selectionForeground = rawSelFg ?? contrast.color;

  return {
    format,
    name: name.trim() || `Imported ${format === 'ghostty' ? 'Ghostty' : 'Warp'} Theme`,
    mode,
    background,
    foreground: contrast.color,
    cursor,
    selectionBackground,
    selectionForeground,
    ansi,
    contrastRatio: contrast.ratio,
    contrastAdjusted: contrast.adjusted,
  };
}

export function parseGhosttyTheme(config: string, name = 'Ghostty Theme'): ImportedTerminalTheme {
  let background: string | null = null;
  let foreground: string | null = null;
  let cursor: string | null = null;
  let selectionBackground: string | null = null;
  let selectionForeground: string | null = null;
  const ansiSlots: Array<string | null> = Array.from({ length: 16 }, () => null);

  for (const rawLine of config.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim().toLowerCase();
    let value = trimmed.slice(eqIndex + 1).trim();
    // Strip inline comments only outside hex prefix (e.g. "value # comment")
    value = value.replace(/\s+#.*$/, '').trim();

    if (key === 'palette') {
      const pMatch = /^(\d{1,2})\s*=\s*(.+)$/.exec(value);
      if (!pMatch) continue;
      const index = Number.parseInt(pMatch[1], 10);
      const color = normalizeHexColor(pMatch[2]);
      if (index >= 0 && index < 16 && color) ansiSlots[index] = color;
    } else if (key === 'background') {
      background = normalizeHexColor(value) ?? background;
    } else if (key === 'foreground') {
      foreground = normalizeHexColor(value) ?? foreground;
    } else if (key === 'cursor-color' || key === 'cursor') {
      cursor = normalizeHexColor(value) ?? cursor;
    } else if (key === 'selection-background') {
      selectionBackground = normalizeHexColor(value) ?? selectionBackground;
    } else if (key === 'selection-foreground') {
      selectionForeground = normalizeHexColor(value) ?? selectionForeground;
    }
  }

  return finalizeTheme(
    'ghostty',
    name,
    background,
    foreground,
    cursor,
    selectionBackground,
    selectionForeground,
    ansiSlots,
  );
}

export function parseWarpTheme(yaml: string, fallbackName = 'Warp Theme'): ImportedTerminalTheme {
  let name = fallbackName;
  let background: string | null = null;
  let foreground: string | null = null;
  let cursor: string | null = null;
  let accent: string | null = null;
  let declaredMode: 'dark' | 'light' | undefined;
  const ansiSlots: Array<string | null> = Array.from({ length: 16 }, () => null);

  let inTerminalColors = false;
  let paletteGroup: 'normal' | 'bright' | null = null;

  const rawLines = yaml.split(/\r?\n/);
  let baseIndent = Number.POSITIVE_INFINITY;
  for (const rawLine of rawLines) {
    const uncommented = rawLine.replace(/\s+#.*$/, '');
    if (!uncommented.trim() || uncommented.trim().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent < baseIndent) baseIndent = indent;
  }
  if (!Number.isFinite(baseIndent)) baseIndent = 0;

  for (const rawLine of rawLines) {
    const uncommented = rawLine.replace(/\s+#.*$/, '');
    if (!uncommented.trim() || uncommented.trim().startsWith('#')) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    const kvMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(uncommented.trim());
    if (!kvMatch) continue;

    const key = kvMatch[1].toLowerCase();
    const rawVal = kvMatch[2].trim().replace(/^['"]|['"]$/g, '');

    if (indent === baseIndent) {
      inTerminalColors = key === 'terminal_colors';
      paletteGroup = null;
      if (inTerminalColors) continue;

      if (key === 'name' && rawVal) name = rawVal;
      else if (key === 'background') background = normalizeHexColor(rawVal) ?? background;
      else if (key === 'foreground') foreground = normalizeHexColor(rawVal) ?? foreground;
      else if (key === 'cursor') cursor = normalizeHexColor(rawVal) ?? cursor;
      else if (key === 'accent') accent = normalizeHexColor(rawVal) ?? accent;
      else if (key === 'details') {
        const lower = rawVal.toLowerCase();
        if (lower === 'darker' || lower === 'dark') declaredMode = 'dark';
        else if (lower === 'lighter' || lower === 'light') declaredMode = 'light';
      }
      continue;
    }

    if (inTerminalColors) {
      if ((key === 'normal' || key === 'bright') && !rawVal) {
        paletteGroup = key;
        continue;
      }
      if (paletteGroup) {
        const colorIdx = WARP_COLOR_NAMES.indexOf(key as (typeof WARP_COLOR_NAMES)[number]);
        if (colorIdx !== -1) {
          const hex = normalizeHexColor(rawVal);
          if (hex) {
            ansiSlots[paletteGroup === 'bright' ? colorIdx + 8 : colorIdx] = hex;
          }
        }
      }
    }
  }

  return finalizeTheme(
    'warp',
    name,
    background,
    foreground,
    cursor ?? accent,
    accent,
    null,
    ansiSlots,
    declaredMode,
  );
}

export function importTerminalTheme(
  content: string,
  formatHint?: TerminalThemeFormat,
  name?: string,
): ImportedTerminalTheme {
  const format: TerminalThemeFormat =
    formatHint ??
    (/^\s*terminal_colors\s*:/m.test(content) || /^\s*details\s*:/m.test(content)
      ? 'warp'
      : 'ghostty');

  if (format === 'warp') {
    return parseWarpTheme(content, name);
  }
  return parseGhosttyTheme(content, name);
}
