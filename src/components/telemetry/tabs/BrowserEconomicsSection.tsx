import React, { useEffect, useMemo, useState } from 'react';
import type { BrowserCostSummaryView, ModelPricingRowView } from '../../../types';
import {
  emptyBrowserCostSummary,
  formatPercent,
  formatTokenCount,
  formatUsdCompact,
} from '../../../lib/contextMonitor';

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

export const BrowserEconomicsSection: React.FC<BrowserEconomicsSectionProps> = ({
  browserCost,
  onSaveModelPricing,
  onAfterSave,
}) => {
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
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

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
      setStatusMessage('Enter a model pattern and non-negative numbers.');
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
        setStatusMessage(res?.error || 'Could not save pricing.');
        return;
      }
      setStatusMessage(`Saved pricing for "${cleanPattern}".`);
      onAfterSave?.();
    } catch (err) {
      console.warn('[ContextTab] Failed to save model pricing:', err);
      setStatusMessage('Could not save pricing.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="ctx-section ctx-section--divided" data-testid="ctx-browser-economics">
        <div className="ctx-section-title">Browser Economics</div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">Lifetime spend (actual / baseline)</span>
          <span className="ctx-metric-value">
            {formatUsdCompact(summary.lifetime.actualUsd)} / {formatUsdCompact(summary.lifetime.baselineUsd)} (-
            {formatPercent(summary.lifetime.costReductionPct)})
          </span>
        </div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">Active session (actual · saved)</span>
          <span className="ctx-metric-value">
            {formatUsdCompact(summary.session.actualUsd)} · saved {formatUsdCompact(summary.session.savedUsd)}
          </span>
        </div>
        <div className="ctx-metric-row">
          <span className="ctx-metric-label">Savings mechanisms</span>
          <span className="ctx-metric-value">
            {formatTokenCount(summary.lifetime.actionCount)} ops · {summary.lifetime.axDiffs} diffs ·{' '}
            {summary.lifetime.axStubs} stubs · {summary.lifetime.recipeReplays} replays ·{' '}
            {summary.lifetime.screenshotDedupHits} dedups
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
        <div className="ctx-section-title">Model Pricing ($ / 1M tokens)</div>
        <div className="ctx-pricing-pills" role="group" aria-label="Model pricing presets">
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
            <span>Model pattern</span>
            <input
              type="text"
              className="ctx-pricing-input"
              data-testid="ctx-pricing-pattern-input"
              value={modelPatternInput}
              onChange={(e) => setModelPatternInput(e.target.value)}
            />
          </label>
          <label className="ctx-pricing-field">
            <span>Image tokens / shot</span>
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
            <span>Input $/1M</span>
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
            <span>Cached $/1M</span>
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
            <span>Output $/1M</span>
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
            {statusMessage ?? 'Applies retroactively to USD totals.'}
          </span>
          <button
            type="button"
            className="ctx-tab-btn"
            data-testid="ctx-save-pricing-btn"
            disabled={saving || !onSaveModelPricing}
            onClick={() => void handleSave()}
          >
            {saving ? 'Saving...' : 'Save Pricing'}
          </button>
        </div>
      </div>
    </>
  );
};
