import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n/core';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export const EFFORT_BAR_PITCH = 4;
export const EFFORT_BAR_WIDTH = 2;
export const EFFORT_GLYPH_HEIGHT = 14;

export type EffortIntensityTone = 'off' | 'low' | 'medium' | 'high' | 'peak' | 'overdrive';

const NAMED = new Set(['max', 'ultra', 'overthinking', 'overthink']);
const OFF_IDS = new Set(['none', 'off']);

export function effortBarHeights(levelCount: number): number[] {
  const count = Math.max(0, levelCount);
  return Array.from({ length: count }, (_, index) => {
    if (count === 1) return 8;
    const step = (EFFORT_GLYPH_HEIGHT - 4) / (count - 1);
    return Math.round(4 + step * index);
  });
}

export function resolveEffortTone(
  levelId: string | null | undefined,
  index = 0,
  total = 1,
): EffortIntensityTone {
  const lower = (levelId ?? '').trim().toLowerCase();
  if (OFF_IDS.has(lower)) return 'off';
  if (lower === 'minimal' || lower === 'min' || lower === 'low') return 'low';
  if (lower === 'medium' || lower === 'med' || lower === 'default' || lower === 'normal') {
    return 'medium';
  }
  if (lower === 'high') return 'high';
  if (
    lower === 'xhigh' ||
    lower === 'x-high' ||
    lower === 'extra-high' ||
    lower === 'extra_high' ||
    lower === 'extra high' ||
    lower === 'very-high' ||
    lower === 'very high' ||
    lower === 'extra'
  ) {
    return 'peak';
  }
  if (
    lower === 'overthinking' ||
    lower === 'overthink' ||
    lower === 'max' ||
    lower === 'maximum' ||
    lower === 'ultra'
  ) {
    return 'overdrive';
  }

  if (total <= 1) return 'medium';
  const ratio = Math.max(0, Math.min(1, index / (total - 1)));
  if (ratio <= 0.25) return 'low';
  if (ratio <= 0.55) return 'medium';
  if (ratio <= 0.8) return 'high';
  return 'peak';
}

export function resolveEffortGlyph(
  levels: string[],
  selected: string | null,
  locale: AppLocale = getAppLocale(),
) {
  const selectedLower = (selected ?? '').trim().toLowerCase();
  const ordinary = levels.filter((level) => !NAMED.has(level.toLowerCase()));
  const bars = ordinary.length >= 2 ? ordinary : levels;
  const named = levels.find(
    (level) => NAMED.has(level.toLowerCase()) && level.toLowerCase() === selectedLower,
  );
  let filledUntil: number;
  if (OFF_IDS.has(selectedLower)) {
    filledUntil = -1;
  } else if (named) {
    filledUntil = Math.max(0, bars.length - 1);
  } else {
    filledUntil = Math.max(
      0,
      bars.findIndex((level) => level.toLowerCase() === selectedLower),
    );
  }
  const selectedIndex = Math.max(
    0,
    levels.findIndex((level) => level.toLowerCase() === selectedLower),
  );
  return {
    disabled: levels.length < 2,
    reason:
      levels.length < 2
        ? translate(chatComposerToolsMessages, 'doesNotAdvertiseEffort', undefined, locale)
        : null,
    heights: effortBarHeights(bars.length),
    filledUntil,
    namedLabel: named ?? null,
    tone: resolveEffortTone(selected, selectedIndex, levels.length),
  };
}
