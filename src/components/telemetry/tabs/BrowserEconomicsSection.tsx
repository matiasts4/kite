import React, { useEffect, useMemo, useState } from 'react';
import type { BrowserCostSummaryView, ModelPricingRowView } from '../../../types';
import {
  emptyBrowserCostSummary,
  formatPercent,
  formatTokenCount,
  formatUsdCompact,
} from '../../../lib/contextMonitor';
import { useMessages } from '../../../lib/i18n';
import { rightDockChromeMessages } from '../../../lib/i18n/messages/rightDockChrome';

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

export interface BrowserEconomicsSectionProps {
  browserCost?: BrowserCostSummaryView;
  onSaveModelPricing?: (input: {
    modelPattern: string;
    inputUsdPer1m: number;
    cachedInputUsdPer1m: number;
    outputUsdPer1m: number;
    imageTokensPerShot: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  onAfterSave?: () => void;
}

type PricingStatusState =
  | null
  | { kind: 'validation' }
  | { kind: 'saveError'; custom?: string }
  | { kind: 'saved'; pattern: string };

export const BrowserEconomicsSection: React.FC<BrowserEconomicsSectionProps> = ({
  browserCost,
  onSaveModelPricing,
  onAfterSave,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const summary = browserCost ?? emptyBrowserCostSummary();
  const patterns = useMemo(() => {
    const merged = new Set<string>(DEFAULT_MODEL_PRESETS);
    for (const row of summary.pricing) {
      if (row.modelPattern) merged.add(row.modelPattern);
    }
    return Array.from(merged);
  }, [summary.pricing]);

  const [selectedPattern, setSelectedPattern] = useState<string>(
    () => summary.recentRuns[0]?.model || summary.pricing[0]?.modelPattern || 'flash'
  );
  const [modelPatternInput, setModelPatternInput] = useState<string>(selectedPattern);
  const [inputUsd, setInputUsd] = useState<string>('0.30');
  const [cachedUsd, setCachedUsd] = useState<string>('0.03');
  const [outputUsd, setOutputUsd] = useState<string>('1.20');
  const [imageTokens, setImageTokens] = useState<string>('800');
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<PricingStatusState>(null);

  const loadPatternIntoForm = (pattern: string, pricingRows: ModelPricingRowView[]) => {
    const lower = pattern.trim().toLowerCase();
    const matched =
      pricingRows.find((r) => r.modelPattern.toLowerCase() === lower) ??
      pricingRows.find((r) => lower.includes(r.modelPattern.toLowerCase())) ??
      pricingRows.find((r) => r.modelPattern.toLowerCase() === 'default');
    setSelectedPattern(pattern);
    setModelPatternInput(pattern);
    if (matched) {
      setInputUsd(String(matched.inputUsdPer1m));
      setCachedUsd(String(matched.cachedInputUsdPer1m));
      setOutputUsd(String(matched.outputUsdPer1m));
      setImageTokens(String(matched.imageTokensPerShot));
    }
  };

  useEffect(() => {
    if (summary.pricing.length > 0 && !statusMessage) {
      loadPatternIntoForm(selectedPattern, summary.pricing);
    }
    // Sync only when pricing profiles arrive initially or refresh cleanly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary.pricing]);

  const handleSave = async () => {
    if (!onSaveModelPricing || saving) return;
    const cleanPattern = modelPatternInput.trim();
    const parsedInput = Number(inputUsd);
    const parsedCached = Number(cachedUsd);
    const parsedOutput = Number(outputUsd);
    const parsedImage = Math.round(Number(imageTokens));
    if (
      !cleanPattern ||
      !Number.isFinite(parsedInput) ||
      parsedInput < 0 ||
      !Number.isFinite(parsedCached) ||
      parsedCached < 0 ||
      !Number.isFinite(parsedOutput) ||
      parsedOutput < 0 ||
      !Number.isFinite(parsedImage) ||
      parsedImage < 0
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
      });
      if (!res?.ok) {
        setStatusMessage({ kind: 'saveError', custom: res?.error });
        return;
      }
      setStatusMessage({ kind: 'saved', pattern: cleanPattern });
      onAfterSave?.();
    } catch (err) {
      console.warn('[ContextTab] Failed to save model pricing:', err);
      setStatusMessage({ kind: 'saveError' });
    } finally {
      setSaving(false);
    }
  };

  const renderedStatus =
    statusMessage == null
      ? t('ctxPricingRetroactiveNote')
      : statusMessage.kind === 'validation'
        ? t('ctxPricingValidationError')
        : statusMessage.kind === 'saveError'
          ? statusMessage.custom || t('ctxPricingSaveError')
          : t('ctxPricingSavedSuccess', { pattern: statusMessage.pattern });

  return (
    <>
      <div className="ctx-section ctx-section--divided" data-testid="ctx-browser-economics">
        <div className="ctx-section-title">{t('ctxBrowserEconomics')}</div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">{t('ctxLifetimeSpend')}</span>
          <span className="ctx-metric-value">
            {formatUsdCompact(summary.lifetime.actualUsd)} / {formatUsdCompact(summary.lifetime.baselineUsd)} (-
            {formatPercent(summary.lifetime.costReductionPct)})
          </span>
        </div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">{t('ctxActiveSessionSpend')}</span>
          <span className="ctx-metric-value">
            {formatUsdCompact(summary.session.actualUsd)} ·{' '}
            {t('ctxSavedAmount', { usd: formatUsdCompact(summary.session.savedUsd) })}
          </span>
        </div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">{t('ctxSavingsMechanisms')}</span>
          <span className="ctx-metric-value">
            {t('ctxSavingsMechanismsVal', {
              ops: formatTokenCount(summary.lifetime.actionCount),
              diffs: summary.lifetime.axDiffs,
              stubs: summary.lifetime.axStubs,
              replays: summary.lifetime.recipeReplays,
              dedups: summary.lifetime.screenshotDedupHits,
            })}
          </span>
        </div>
        {summary.recentRuns.slice(0, 3).map((run) => (
          <div className="ctx-metric-row" key={run.sessionId}>
            <span className="ctx-metric-label" title={run.lastOrigin || run.sessionId}>
              ↳ {run.model} · {run.lastOrigin || run.sessionId}
            </span>
            <span className="ctx-metric-value">
              {formatUsdCompact(run.actualUsd)} / {formatUsdCompact(run.baselineUsd)} (-
              {formatPercent(run.costReductionPct)})
            </span>
          </div>
        ))}
      </div>

      <div className="ctx-section ctx-section--divided" data-testid="ctx-model-pricing">
        <div className="ctx-section-title">{t('ctxModelPricingTitle')}</div>
        <div className="ctx-pricing-pills" role="group" aria-label={t('ctxModelPricingPresetsAria')}>
          {patterns.map((pattern) => (
            <button
              key={pattern}
              type="button"
              className={`ctx-pricing-pill${selectedPattern === pattern ? ' ctx-pricing-pill--active' : ''}`}
              data-testid={`ctx-pricing-preset-${pattern}`}
              onClick={() => loadPatternIntoForm(pattern, summary.pricing)}
            >
              {pattern}
            </button>
          ))}
        </div>
        <div className="ctx-pricing-grid">
          <label className="ctx-pricing-field">
            <span>{t('ctxModelPatternLabel')}</span>
            <input
              type="text"
              className="ctx-pricing-input"
              data-testid="ctx-pricing-pattern-input"
              value={modelPatternInput}
              onChange={(e) => setModelPatternInput(e.target.value)}
            />
          </label>
          <label className="ctx-pricing-field">
            <span>{t('ctxImageTokensPerShot')}</span>
            <input
              type="number"
              min={0}
              step={50}
              className="ctx-pricing-input"
              data-testid="ctx-pricing-image-tokens-input"
              value={imageTokens}
              onChange={(e) => setImageTokens(e.target.value)}
            />
          </label>
          <label className="ctx-pricing-field">
            <span>{t('ctxInputUsd1m')}</span>
            <input
              type="number"
              min={0}
              step={0.01}
              className="ctx-pricing-input"
              data-testid="ctx-pricing-input-usd"
              value={inputUsd}
              onChange={(e) => setInputUsd(e.target.value)}
            />
          </label>
          <label className="ctx-pricing-field">
            <span>{t('ctxCachedUsd1m')}</span>
            <input
              type="number"
              min={0}
              step={0.01}
              className="ctx-pricing-input"
              data-testid="ctx-pricing-cached-usd"
              value={cachedUsd}
              onChange={(e) => setCachedUsd(e.target.value)}
            />
          </label>
          <label className="ctx-pricing-field">
            <span>{t('ctxOutputUsd1m')}</span>
            <input
              type="number"
              min={0}
              step={0.01}
              className="ctx-pricing-input"
              data-testid="ctx-pricing-output-usd"
              value={outputUsd}
              onChange={(e) => setOutputUsd(e.target.value)}
            />
          </label>
        </div>
        <div className="ctx-pricing-actions">
          <span className="ctx-pricing-status" role="status">
            {renderedStatus}
          </span>
          <button
            type="button"
            className="ctx-tab-btn"
            data-testid="ctx-save-pricing-btn"
            disabled={saving || !onSaveModelPricing}
            onClick={() => void handleSave()}
          >
            {saving ? t('savingShort') : t('ctxSavePricing')}
          </button>
        </div>
      </div>
    </>
  );
};
