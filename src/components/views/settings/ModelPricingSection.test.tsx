import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ModelPricingSection,
  resetModelPricingCacheForTest,
} from './ModelPricingSection';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const samplePricing = [
  {
    modelPattern: 'flash',
    inputUsdPer1m: 0.3,
    cachedInputUsdPer1m: 0.03,
    outputUsdPer1m: 1.2,
    imageTokensPerShot: 800,
    updatedAt: 100,
  },
  {
    modelPattern: 'pro',
    inputUsdPer1m: 1.25,
    cachedInputUsdPer1m: 0.31,
    outputUsdPer1m: 10.0,
    imageTokensPerShot: 1100,
    updatedAt: 100,
  },
];

describe('ModelPricingSection', () => {
  beforeEach(() => {
    resetModelPricingCacheForTest();
  });

  afterEach(() => {
    resetModelPricingCacheForTest();
  });

  it('loads preset values and saves updated model pricing', async () => {
    const user = userEvent.setup();
    const onSaveModelPricing = vi.fn().mockResolvedValue({ ok: true });

    render(
      <ModelPricingSection
        initialPricing={samplePricing}
        onSaveModelPricing={onSaveModelPricing}
      />
    );

    await user.click(screen.getByTestId('settings-pricing-preset-pro'));
    expect((screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement).value).toBe('1.25');
    expect((screen.getByTestId('settings-pricing-image-tokens-input') as HTMLInputElement).value).toBe('1100');

    const inputEl = screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement;
    await user.clear(inputEl);
    await user.type(inputEl, '0.95');

    const cache5mEl = screen.getByTestId('settings-pricing-cache-write-5m') as HTMLInputElement;
    await user.clear(cache5mEl);
    await user.type(cache5mEl, '1.56');

    await user.click(screen.getByTestId('settings-save-pricing-btn'));

    expect(onSaveModelPricing).toHaveBeenCalledWith({
      modelPattern: 'pro',
      inputUsdPer1m: 0.95,
      cachedInputUsdPer1m: 0.31,
      outputUsdPer1m: 10,
      imageTokensPerShot: 1100,
      cacheWrite5mUsdPer1m: 1.56,
      cacheWrite1hUsdPer1m: 0,
    });
    expect(await screen.findByText('Saved pricing for "pro".')).toBeInTheDocument();
  });

  it('shows validation error when pattern is empty or numbers are negative', async () => {
    const user = userEvent.setup();
    const onSaveModelPricing = vi.fn().mockResolvedValue({ ok: true });

    render(
      <ModelPricingSection
        initialPricing={samplePricing}
        onSaveModelPricing={onSaveModelPricing}
      />
    );

    const patternEl = screen.getByTestId('settings-pricing-pattern-input') as HTMLInputElement;
    await user.clear(patternEl);
    await user.click(screen.getByTestId('settings-save-pricing-btn'));

    expect(onSaveModelPricing).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Enter a model pattern and non-negative numbers.'
    );
  });

  it('supports live ES/EN language switching', async () => {
    resetAppLocaleForTests('en');
    try {
      render(
        <ModelPricingSection
          initialPricing={samplePricing}
          onSaveModelPricing={vi.fn().mockResolvedValue({ ok: true })}
        />
      );

      expect(screen.getByText('Context & QA Model Pricing')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save Pricing' })).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Precios por modelo (Contexto y QA)')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Guardar precios' })).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('hydrates from module cache on remount without overwriting user edits', async () => {
    const user = userEvent.setup();
    const loadPricing = vi.fn().mockResolvedValue({ pricing: samplePricing });

    const { unmount } = render(<ModelPricingSection loadPricing={loadPricing} />);
    await waitFor(() => {
      expect(loadPricing).toHaveBeenCalledTimes(1);
    });
    expect((screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement).value).toBe('0.3');

    unmount();

    let resolveRefresh!: (val: { pricing: typeof samplePricing }) => void;
    const delayedRefresh = new Promise<{ pricing: typeof samplePricing }>((resolve) => {
      resolveRefresh = resolve;
    });
    const refreshMock = vi.fn().mockReturnValue(delayedRefresh);

    render(<ModelPricingSection loadPricing={refreshMock} />);
    // Synchronously hydrated from cache
    expect((screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement).value).toBe('0.3');

    const inputEl = screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement;
    await user.clear(inputEl);
    await user.type(inputEl, '0.77');

    await act(async () => {
      resolveRefresh({
        pricing: [{ ...samplePricing[0], inputUsdPer1m: 0.45 }],
      });
      await delayedRefresh;
    });

    // User edit must be preserved
    expect((screen.getByTestId('settings-pricing-input-usd') as HTMLInputElement).value).toBe('0.77');
  });
});
