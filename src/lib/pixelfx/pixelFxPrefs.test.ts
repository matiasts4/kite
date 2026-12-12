import { afterEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  DEFAULT_PIXELFX_BUDGET,
  PIXELFX_BUDGET_STORAGE_KEY,
  normalizePixelFxBudget,
  readStoredPixelFxBudget,
  toPixelFxSpriteBudgetMode,
  usePixelFxBudget,
  writeStoredPixelFxBudget,
} from './pixelFxPrefs';

describe('pixelFxPrefs', () => {
  afterEach(() => {
    window.localStorage.removeItem(PIXELFX_BUDGET_STORAGE_KEY);
  });

  it('normalizes stored values safely with balanced default', () => {
    expect(normalizePixelFxBudget(undefined)).toBe('balanced');
    expect(normalizePixelFxBudget('')).toBe('balanced');
    expect(normalizePixelFxBudget('eco')).toBe('eco');
    expect(normalizePixelFxBudget('OFF')).toBe('off');
    expect(normalizePixelFxBudget('reduced')).toBe('off');
    expect(normalizePixelFxBudget('unknown-value')).toBe(DEFAULT_PIXELFX_BUDGET);
  });

  it('maps user budget to PixelFxSprite budgetMode', () => {
    expect(toPixelFxSpriteBudgetMode('balanced')).toBe('balanced');
    expect(toPixelFxSpriteBudgetMode('eco')).toBe('eco');
    expect(toPixelFxSpriteBudgetMode('off')).toBe('reduced');
  });

  it('persists budget to localStorage and syncs subscribers via usePixelFxBudget', () => {
    expect(readStoredPixelFxBudget()).toBe('balanced');
    const { result } = renderHook(() => usePixelFxBudget());
    expect(result.current[0]).toBe('balanced');

    act(() => {
      result.current[1]('eco');
    });
    expect(result.current[0]).toBe('eco');
    expect(window.localStorage.getItem(PIXELFX_BUDGET_STORAGE_KEY)).toBe('eco');

    act(() => {
      writeStoredPixelFxBudget('off');
    });
    expect(result.current[0]).toBe('off');
  });
});
