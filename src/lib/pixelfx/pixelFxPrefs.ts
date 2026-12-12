import { useCallback, useSyncExternalStore } from 'react';
import type { PixelFxBudgetMode } from '../../components/pixelfx/PixelFxSprite';

export type PixelFxBudget = 'balanced' | 'eco' | 'off';

export const PIXELFX_BUDGET_OPTIONS: readonly PixelFxBudget[] = ['balanced', 'eco', 'off'] as const;
export const DEFAULT_PIXELFX_BUDGET: PixelFxBudget = 'balanced';
export const PIXELFX_BUDGET_STORAGE_KEY = 'kite:pixelfx-budget';
export const PIXELFX_BUDGET_CHANGE_EVENT = 'kite:pixelfx-budget-changed';

export function normalizePixelFxBudget(value?: string | null): PixelFxBudget {
  const normalized = (value ?? '').trim().toLowerCase();
  if (normalized === 'eco') return 'eco';
  if (normalized === 'off' || normalized === 'reduced' || normalized === 'none') return 'off';
  return 'balanced';
}

export function toPixelFxSpriteBudgetMode(budget: PixelFxBudget): PixelFxBudgetMode {
  return budget === 'off' ? 'reduced' : budget;
}

export function readStoredPixelFxBudget(): PixelFxBudget {
  if (typeof window === 'undefined') return DEFAULT_PIXELFX_BUDGET;
  try {
    return normalizePixelFxBudget(window.localStorage.getItem(PIXELFX_BUDGET_STORAGE_KEY));
  } catch {
    return DEFAULT_PIXELFX_BUDGET;
  }
}

export function writeStoredPixelFxBudget(next: PixelFxBudget | string): void {
  if (typeof window === 'undefined') return;
  const normalized = normalizePixelFxBudget(next);
  try {
    window.localStorage.setItem(PIXELFX_BUDGET_STORAGE_KEY, normalized);
    window.dispatchEvent(
      new CustomEvent<PixelFxBudget>(PIXELFX_BUDGET_CHANGE_EVENT, { detail: normalized }),
    );
  } catch {
    // Ignore storage quota or restricted-sandbox write failures.
  }
}

function subscribePixelFxBudget(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => onStoreChange();
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === PIXELFX_BUDGET_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener(PIXELFX_BUDGET_CHANGE_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PIXELFX_BUDGET_CHANGE_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

function getDefaultBudget(): PixelFxBudget {
  return DEFAULT_PIXELFX_BUDGET;
}

export function usePixelFxBudget(): readonly [
  PixelFxBudget,
  (next: PixelFxBudget | string) => void,
] {
  const budget = useSyncExternalStore(
    subscribePixelFxBudget,
    readStoredPixelFxBudget,
    getDefaultBudget,
  );
  const setBudget = useCallback((next: PixelFxBudget | string) => {
    writeStoredPixelFxBudget(next);
  }, []);
  return [budget, setBudget] as const;
}
