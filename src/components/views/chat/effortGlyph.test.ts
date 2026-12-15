import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { effortBarHeights, resolveEffortGlyph, resolveEffortTone } from './effortGlyph';

describe('resolveEffortGlyph', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('fills rising bars up to the selected ordinary level', () => {
    const glyph = resolveEffortGlyph(['low', 'medium', 'high', 'max'], 'medium');
    expect(glyph.disabled).toBe(false);
    expect(glyph.heights).toEqual(effortBarHeights(3));
    expect(glyph.filledUntil).toBe(1);
    expect(glyph.namedLabel).toBeNull();
  });

  it('shows the named label beside a fully filled scale for max, ultra, and overthinking', () => {
    const ultra = resolveEffortGlyph(['low', 'high', 'ultra'], 'ultra');
    expect(ultra.namedLabel).toBe('ultra');
    expect(ultra.filledUntil).toBe(ultra.heights.length - 1);

    const max = resolveEffortGlyph(['low', 'medium', 'high', 'max'], 'max');
    expect(max.namedLabel).toBe('max');
    expect(max.filledUntil).toBe(max.heights.length - 1);

    const overthinking = resolveEffortGlyph(
      ['low', 'medium', 'high', 'xhigh', 'overthinking'],
      'overthinking',
    );
    expect(overthinking.namedLabel).toBe('overthinking');
    expect(overthinking.filledUntil).toBe(overthinking.heights.length - 1);
  });

  it('maps effort levels to progressive semantic tones', () => {
    expect(resolveEffortTone('none', 0, 4)).toBe('off');
    expect(resolveEffortTone('off', 0, 4)).toBe('off');
    expect(resolveEffortTone('minimal', 0, 4)).toBe('low');
    expect(resolveEffortTone('low', 0, 4)).toBe('low');
    expect(resolveEffortTone('medium', 1, 4)).toBe('medium');
    expect(resolveEffortTone('high', 2, 4)).toBe('high');
    expect(resolveEffortTone('xhigh', 3, 4)).toBe('peak');
    expect(resolveEffortTone('very-high', 3, 4)).toBe('peak');
    expect(resolveEffortTone('overthinking', 4, 5)).toBe('overdrive');
    expect(resolveEffortTone('max', 3, 4)).toBe('overdrive');
    expect(resolveEffortTone('ultra', 4, 5)).toBe('overdrive');
  });

  it('disables a model that advertises fewer than two levels', () => {
    const glyph = resolveEffortGlyph(['low'], 'low');
    expect(glyph.disabled).toBe(true);
    expect(glyph.reason).toContain('does not advertise reasoning effort levels.');
  });
});
