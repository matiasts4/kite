import React, { useEffect, useMemo, useState } from 'react';
import type { ModelPricingRowView } from '../../../types';
import { getBrowserCostMetrics, saveModelPricing } from '../../../lib/ipc/browser';
import { isTauriEnvironment } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

const DEFAULT_MODEL_PRESETS = [
  'flash',
  'haiku',
  'mini',
  'sonnet',
  'pro',
  'opus',
  'gpt-5',
  'default',
] as const;

export type ModelPricingRowWithCache = ModelPricingRowView & {
  cacheWrite5mUsdPer1m?: number;
  cacheWrite1hUsdPer1m?: number;
};

export interface ModelPricingSectionProps {
  initialPricing?: ModelPricingRowWithCache[];
  loadPricing?: () => Promise<{ pricing?: ModelPricingRowWithCache[] }>;
  onSaveModelPricing?: (input: {
    modelPattern: string;
    inputUsdPer1m: number;
    cachedInputUsdPer1m: number;
    outputUsdPer1m: number;
    imageTokensPerShot: number;
    cacheWrite5mUsdPer1m?: number;
    cacheWrite1hUsdPer1m?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
}

type PricingStatusState =
  | null
  | { kind: 'validation' }
  | { kind: 'saveError'; custom?: string }
  | { kind: 'saved'; pattern: string };

export const ModelPricingSection: React.FC<ModelPricingSectionProps> = ({
  initialPricing,
  loadPricing,
  onSaveModelPricing = saveModelPricing,
}) => {
  const { t } = useMessages(settingsRuntimeMessages);
  const [pricingRows, setPricingRows] = useState<ModelPricingRowWithCache[]>(
    () => initialPricing ?? []
  );

  const patterns = useMemo(() => {
    const merged = new Set<string>(DEFAULT_MODEL_PRESETS);
    for (const row of pricingRows) {
      if (row.modelPattern) merged.add(row.modelPattern);
    }
    return Array.from(merged);
  }, [pricingRows]);

  const [selectedPattern, setSelectedPattern] = useState<string>(
    () => initialPricing?.[0]?.modelPattern || 'flash'
  );
  const [modelPatternInput, setModelPatternInput] = useState<string>(
    () => initialPricing?.[0]?.modelPattern || 'flash'
  );
  const [inputUsd, setInputUsd] = useState<string>(() =>
    initialPricing?.[0] ? String(initialPricing[0].inputUsdPer1m) : '0.30'
  );
  const [cachedUsd, setCachedUsd] = useState<string>(() =>
    initialPricing?.[0] ? String(initialPricing[0].cachedInputUsdPer1m) : '0.03'
  );
  const [outputUsd, setOutputUsd] = useState<string>(() =>
    initialPricing?.[0] ? String(initialPricing[0].outputUsdPer1m) : '1.20'
  );
  const [imageTokens, setImageTokens] = useState<string>(() =>
    initialPricing?.[0] ? String(initialPricing[0].imageTokensPerShot) : '800'
  );
  const [cacheWrite5mUsd, setCacheWrite5mUsd] = useState<string>(() =>
    initialPricing?.[0]?.cacheWrite5mUsdPer1m !== undefined
      ? String(initialPricing[0].cacheWrite5mUsdPer1m)
      : '0'
  );
  const [cacheWrite1hUsd, setCacheWrite1hUsd] = useState<string>(() =>
    initialPricing?.[0]?.cacheWrite1hUsdPer1m !== undefined
      ? String(initialPricing[0].cacheWrite1hUsdPer1m)
      : '0'
  );
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<PricingStatusState>(null);

  const loadPatternIntoForm = (pattern: string, rows: ModelPricingRowWithCache[]) => {
    const lower = pattern.trim().toLowerCase();
    const matched =
      rows.find((r) => r.modelPattern.toLowerCase() === lower) ??
      rows.find((r) => lower.includes(r.modelPattern.toLowerCase())) ??
      rows.find((r) => r.modelPattern.toLowerCase() === 'default');
    setSelectedPattern(pattern);
    setModelPatternInput(pattern);
    if (matched) {
      setInputUsd(String(matched.inputUsdPer1m));
      setCachedUsd(String(matched.cachedInputUsdPer1m));
      setOutputUsd(String(matched.outputUsdPer1m));
      setImageTokens(String(matched.imageTokensPerShot));
      setCacheWrite5mUsd(String(matched.cacheWrite5mUsdPer1m ?? 0));
      setCacheWrite1hUsd(String(matched.cacheWrite1hUsdPer1m ?? 0));
    }
  };

  useEffect(() => {
    if (initialPricing) return;
    if (!loadPricing && !isTauriEnvironment()) return;
    let active = true;
    const fetcher = loadPricing ?? (() => getBrowserCostMetrics({ limit: 5 }));
    void fetcher()
      .then((res) => {
        if (!active || !res?.pricing?.length) return;
        setPricingRows(res.pricing);
        loadPatternIntoForm(selectedPattern, res.pricing);
      })
      .catch((err) => {
        console.warn('[ModelPricingSection] Failed to load model pricing:', err);
      });
    return () => {
      active = false;
    };
    // Run once on mount when uncontrolled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async () => {
    if (saving) return;
    const cleanPattern = modelPatternInput.trim();
    const parsedInput = Number(inputUsd);
    const parsedCached = Number(cachedUsd);
    const parsedOutput = Number(outputUsd);
    const parsedImage = Math.round(Number(imageTokens));
    const parsedCacheWrite5m = Number(cacheWrite5mUsd === '' ? '0' : cacheWrite5mUsd);
    const parsedCacheWrite1h = Number(cacheWrite1hUsd === '' ? '0' : cacheWrite1hUsd);

    if (
      !cleanPattern ||
      !Number.isFinite(parsedInput) ||
      parsedInput < 0 ||
      !Number.isFinite(parsedCached) ||
      parsedCached < 0 ||
      !Number.isFinite(parsedOutput) ||
      parsedOutput < 0 ||
      !Number.isFinite(parsedImage) ||
      parsedImage < 0 ||
      !Number.isFinite(parsedCacheWrite5m) ||
      parsedCacheWrite5m < 0 ||
      !Number.isFinite(parsedCacheWrite1h) ||
      parsedCacheWrite1h < 0
    ) {
      setStatusMessage({ kind: 'validation' });
      return;
    }

    setSaving(true);
    setStatusMessage(null);
    try {
      const res = await onSaveModelPricing({
        modelPattern: cleanPattern,
        inputUsdPer1m: parsedInput,
        cachedInputUsdPer1m: parsedCached,
        outputUsdPer1m: parsedOutput,
        imageTokensPerShot: parsedImage,
        cacheWrite5mUsdPer1m: parsedCacheWrite5m,
        cacheWrite1hUsdPer1m: parsedCacheWrite1h,
      });
      if (!res?.ok) {
        setStatusMessage({ kind: 'saveError', custom: res?.error });
        return;
      }
      setPricingRows((prev) => {
        const nextRow: ModelPricingRowWithCache = {
          modelPattern: cleanPattern,
          inputUsdPer1m: parsedInput,
          cachedInputUsdPer1m: parsedCached,
          outputUsdPer1m: parsedOutput,
          imageTokensPerShot: parsedImage,
          cacheWrite5mUsdPer1m: parsedCacheWrite5m,
          cacheWrite1hUsdPer1m: parsedCacheWrite1h,
          updatedAt: Date.now(),
        };
        const idx = prev.findIndex(
          (r) => r.modelPattern.toLowerCase() === cleanPattern.toLowerCase()
        );
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = nextRow;
          return copy;
        }
        return [...prev, nextRow];
      });
      setStatusMessage({ kind: 'saved', pattern: cleanPattern });
    } catch (err) {
      console.warn('[ModelPricingSection] Failed to save model pricing:', err);
      setStatusMessage({ kind: 'saveError' });
    } finally {
      setSaving(false);
    }
  };

  const renderedStatus =
    statusMessage == null
      ? t('modelPricingRetroactiveNote')
      : statusMessage.kind === 'validation'
        ? t('modelPricingValidationError')
        : statusMessage.kind === 'saveError'
          ? statusMessage.custom || t('modelPricingSaveError')
          : t('modelPricingSavedSuccess', { pattern: statusMessage.pattern });

  return (
    <section className="settings-group" data-testid="settings-model-pricing">
      <h2 className="settings-group__title">{t('modelPricingSectionTitle')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row flex-col items-stretch gap-3">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('modelPricingCardTitle')}</h3>
            <p>{t('modelPricingCardDesc')}</p>
          </div>

          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={t('modelPricingPresetsAria')}
          >
            {patterns.map((pattern) => {
              const active = selectedPattern === pattern;
              return (
                <button
                  key={pattern}
                  type="button"
                  data-testid={`settings-pricing-preset-${pattern}`}
                  onClick={() => loadPatternIntoForm(pattern, pricingRows)}
                  className={
                    active
                      ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                      : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                  }
                >
                  {pattern}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingPatternLabel')}</span>
              <input
                type="text"
                className="ui-field"
                data-testid="settings-pricing-pattern-input"
                value={modelPatternInput}
                onChange={(e) => setModelPatternInput(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingImageTokensLabel')}</span>
              <input
                type="number"
                min={0}
                step={50}
                className="ui-field"
                data-testid="settings-pricing-image-tokens-input"
                value={imageTokens}
                onChange={(e) => setImageTokens(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingInputUsdLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.01}
                className="ui-field"
                data-testid="settings-pricing-input-usd"
                value={inputUsd}
                onChange={(e) => setInputUsd(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingCachedUsdLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.01}
                className="ui-field"
                data-testid="settings-pricing-cached-usd"
                value={cachedUsd}
                onChange={(e) => setCachedUsd(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingOutputUsdLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.01}
                className="ui-field"
                data-testid="settings-pricing-output-usd"
                value={outputUsd}
                onChange={(e) => setOutputUsd(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingCacheWrite5mLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.01}
                className="ui-field"
                data-testid="settings-pricing-cache-write-5m"
                value={cacheWrite5mUsd}
                onChange={(e) => setCacheWrite5mUsd(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--text-secondary)]">
              <span>{t('modelPricingCacheWrite1hLabel')}</span>
              <input
                type="number"
                min={0}
                step={0.01}
                className="ui-field"
                data-testid="settings-pricing-cache-write-1h"
                value={cacheWrite1hUsd}
                onChange={(e) => setCacheWrite1hUsd(e.target.value)}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-xs text-[var(--text-secondary)]" role="status">
              {renderedStatus}
            </span>
            <button
              type="button"
              className="primary-button"
              data-testid="settings-save-pricing-btn"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? t('modelPricingSaving') : t('modelPricingSaveBtn')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
