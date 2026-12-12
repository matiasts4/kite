import React, { useState } from 'react';
import { motion } from 'motion/react';
import { ZapIcon } from '@canto-ui/icons';
import type { QuotaHandoffOffer, ContinuationSuggestion } from '../../types';
import { continueTurnWithHandoff } from '../../lib/ipc';
import { springs } from '../../motion/standard/tokens';
import { useMessages } from '../../lib/i18n';
import { chatViewCoreMessages } from '../../lib/i18n/messages/chatViewCore';

export interface QuotaHandoffBannerProps {
  offer: QuotaHandoffOffer;
  threadId: string;
  onContinueSuccess?: () => void;
}

const BANNER_TOKEN_VARS = {
  '--qh-bg':
    'color-mix(in srgb, var(--warning-text) 10%, var(--glass-elevated-bg, var(--pane)))',
  '--qh-border':
    'color-mix(in srgb, var(--warning-text) 36%, var(--glass-border, var(--vl-stroke)))',
  '--qh-icon-bg': 'color-mix(in srgb, var(--warning-text) 15%, transparent)',
  '--qh-icon-border': 'color-mix(in srgb, var(--warning-text) 32%, transparent)',
  '--qh-badge-bg': 'color-mix(in srgb, var(--status-failed) 16%, transparent)',
  '--qh-badge-border': 'color-mix(in srgb, var(--status-failed) 32%, transparent)',
  '--qh-sel-border': 'color-mix(in srgb, var(--status-running) 68%, transparent)',
  '--qh-sel-bg': 'color-mix(in srgb, var(--status-running) 12%, transparent)',
  '--qh-row-bg': 'var(--glass-elevated-bg, var(--vl-surface-raised))',
  '--qh-row-border': 'var(--glass-border, var(--vl-stroke))',
  '--qh-rec-bg': 'color-mix(in srgb, var(--status-running) 20%, transparent)',
  '--qh-tool-bg': 'color-mix(in srgb, var(--accent) 18%, transparent)',
  '--qh-track-bg': 'color-mix(in srgb, var(--text-primary) 10%, transparent)',
  '--qh-cta-shadow':
    '0 4px 14px color-mix(in srgb, var(--status-running) 30%, transparent)',
} as React.CSSProperties;

export const QuotaHandoffBanner: React.FC<QuotaHandoffBannerProps> = ({
  offer,
  threadId,
  onContinueSuccess,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [selectedSuggestion, setSelectedSuggestion] = useState<ContinuationSuggestion | null>(() => {
    return offer.suggestions.find((s) => s.isRecommended) || offer.suggestions[0] || null;
  });
  const [isCustomizing, setIsCustomizing] = useState(false);
  const [customPrompt, setCustomPrompt] = useState(offer.handoffPrompt);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleContinue = async () => {
    if (!selectedSuggestion || isSubmitting) return;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const targetAccountId = selectedSuggestion.kind === 'account' ? selectedSuggestion.id : undefined;
      await continueTurnWithHandoff(
        threadId,
        selectedSuggestion.provider,
        targetAccountId,
        customPrompt.trim() !== offer.handoffPrompt.trim() ? customPrompt : undefined
      );
      if (onContinueSuccess) {
        onContinueSuccess();
      }
    } catch (err: any) {
      console.error('[QuotaHandoffBanner] Failed to continue turn:', err);
      setErrorMsg(typeof err === 'string' ? err : err?.message || t('handoffLaunchError'));
      setIsSubmitting(false);
    }
  };

  const getPercentageColor = (pct: number) => {
    if (pct >= 50) return 'var(--status-running)';
    if (pct >= 20) return 'var(--warning-text)';
    return 'var(--status-failed)';
  };

  return (
    <motion.div
      className="quota-handoff-banner my-3 p-4 rounded-card text-[13px]"
      initial={{ opacity: 0, y: -6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={springs.toast}
      style={{
        ...BANNER_TOKEN_VARS,
        borderRadius: 'var(--card-radius)',
        background: 'var(--qh-bg)',
        borderColor: 'var(--qh-border)',
        borderWidth: '1px',
        borderStyle: 'solid',
        boxShadow: 'var(--glass-highlight, var(--vl-shadow-card))',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header */}
      <div className="flex items-start gap-2.5 mb-3">
        <div
          className="w-7 h-7 rounded-control flex items-center justify-center shrink-0 border"
          style={{
            borderRadius: 'var(--control-radius)',
            backgroundColor: 'var(--qh-icon-bg)',
            borderColor: 'var(--qh-icon-border)',
            color: 'var(--warning-text)',
          }}
        >
          <ZapIcon size={15} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="font-semibold text-sm"
              style={{ color: 'var(--warning-text)' }}
            >
              {t('quotaExhaustedOn', { provider: offer.failedProvider })}
            </span>
            <span
              className="text-[11px] px-1.5 py-0.5 rounded-xs border"
              style={{
                borderRadius: 'var(--vl-radius-xs)',
                backgroundColor: 'var(--qh-badge-bg)',
                color: 'var(--danger-ink, var(--status-failed))',
                borderColor: 'var(--qh-badge-border)',
              }}
            >
              {t('quotaInterruptionBadge')}
            </span>
          </div>
          <p
            className="mt-1 mb-0 text-xs leading-snug"
            style={{ color: 'var(--text-secondary)' }}
          >
            {offer.reason}
          </p>
          <p
            className="mt-1 mb-0 text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            {t('handoffTransferPrompt')}
          </p>
        </div>
      </div>

      {/* Suggestions List */}
      <div className="flex flex-col gap-2 mb-3.5">
        <div
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--text-secondary)' }}
        >
          {t('handoffSuggestedOptions')}
        </div>
        {offer.suggestions.length === 0 ? (
          <div
            className="p-2.5 rounded-control text-xs"
            style={{
              borderRadius: 'var(--control-radius)',
              backgroundColor: 'var(--glass-nested-bg)',
              color: 'var(--text-secondary)',
            }}
          >
            {t('handoffNoOtherAccounts')}
          </div>
        ) : (
          offer.suggestions.map((sug) => {
            const isSelected = selectedSuggestion?.id === sug.id && selectedSuggestion?.kind === sug.kind;
            const barColor = getPercentageColor(sug.remainingPercent);

            return (
              <div
                key={`${sug.kind}-${sug.id}`}
                onClick={() => setSelectedSuggestion(sug)}
                className="flex items-center justify-between px-3.5 py-2.5 rounded-control cursor-pointer transition-all duration-150 border"
                style={{
                  borderRadius: 'var(--control-radius)',
                  borderColor: isSelected ? 'var(--qh-sel-border)' : 'var(--qh-row-border)',
                  backgroundColor: isSelected ? 'var(--qh-sel-bg)' : 'var(--qh-row-bg)',
                }}
              >
                <div className="flex flex-col gap-0.5 min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={isSelected ? 'font-semibold' : 'font-medium'}
                      style={{ color: isSelected ? 'var(--status-running)' : 'var(--text-primary)' }}
                    >
                      {sug.title}
                    </span>
                    {sug.isRecommended && (
                      <span
                        className="text-[10px] font-semibold px-1.5 py-px rounded-xs"
                        style={{
                          borderRadius: 'var(--vl-radius-xs)',
                          backgroundColor: 'var(--qh-rec-bg)',
                          color: 'var(--status-running)',
                        }}
                      >
                        {t('handoffRecommendedBadge')}
                      </span>
                    )}
                    {sug.kind === 'account' && (
                      <span
                        className="text-[10px] px-1.5 py-px rounded-xs"
                        style={{
                          borderRadius: 'var(--vl-radius-xs)',
                          backgroundColor: 'var(--qh-tool-bg)',
                          color: 'var(--accent)',
                        }}
                      >
                        {t('handoffSameToolBadge')}
                      </span>
                    )}
                  </div>
                  <span
                    className="text-[11px]"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {sug.subtitle}
                  </span>
                </div>

                {/* Quota Indicator */}
                <div className="flex flex-col items-end gap-1 ml-3 shrink-0">
                  <span
                    className="text-xs font-semibold tabular-nums"
                    style={{ color: barColor }}
                  >
                    {Math.round(sug.remainingPercent)}%
                  </span>
                  <div
                    className="w-[60px] h-1 overflow-hidden"
                    style={{
                      borderRadius: 'var(--vl-radius-xs)',
                      backgroundColor: 'var(--qh-track-bg)',
                    }}
                  >
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, sug.remainingPercent))}%`,
                        backgroundColor: barColor,
                        borderRadius: 'var(--vl-radius-xs)',
                      }}
                    />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Accordion: Context Handoff Preview */}
      <div className="mb-3.5">
        <button
          type="button"
          onClick={() => setIsCustomizing((v) => !v)}
          className="bg-transparent border-0 py-1 px-0 text-xs cursor-pointer inline-flex items-center gap-1"
          style={{ color: 'var(--accent)' }}
        >
          <span>{isCustomizing ? t('handoffHideContext') : t('handoffViewEditContext')}</span>
        </button>

        {isCustomizing && (
          <div className="mt-2">
            <p
              className="mt-0 mb-1.5 text-[11px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {t('handoffContextHint')}
            </p>
            <textarea
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              rows={9}
              className="w-full p-2.5 rounded-control text-[11px] font-mono resize-y outline-none box-border border"
              style={{
                borderRadius: 'var(--control-radius)',
                backgroundColor: 'var(--glass-code-bg)',
                borderColor: 'var(--glass-border)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        )}
      </div>

      {errorMsg && (
        <div
          className="text-xs mb-2.5"
          style={{ color: 'var(--danger-ink, var(--status-failed))' }}
        >
          {errorMsg}
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center justify-end gap-2.5">
        <button
          type="button"
          disabled={!selectedSuggestion || isSubmitting}
          onClick={handleContinue}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-control font-semibold text-[13px] border-0 transition-all duration-150"
          style={{
            borderRadius: 'var(--control-radius)',
            backgroundColor: 'var(--status-running)',
            color: 'var(--accent-ink, var(--background))',
            cursor: !selectedSuggestion || isSubmitting ? 'not-allowed' : 'pointer',
            opacity: !selectedSuggestion || isSubmitting ? 0.6 : 1,
            boxShadow: 'var(--qh-cta-shadow)',
          }}
        >
          {isSubmitting ? (
            <span>{t('handoffTransferring')}</span>
          ) : (
            <span>
              {t('handoffContinueWith', {
                target: selectedSuggestion
                  ? selectedSuggestion.title
                      .replace(/^(Cambiar a |Continuar con |Switch to |Continue with )/i, '')
                  : t('handoffAgentFallback'),
              })}
            </span>
          )}
        </button>
      </div>
    </motion.div>
  );
};
