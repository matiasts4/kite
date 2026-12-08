import React, { useState } from 'react';
import { motion } from 'motion/react';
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
    if (pct >= 50) return '#10b981'; // Green
    if (pct >= 20) return '#f59e0b'; // Amber
    return '#ef4444'; // Red
  };

  return (
    <motion.div
      className="quota-handoff-banner"
      initial={{ opacity: 0, y: -6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={springs.toast}
      style={{
        margin: '12px 0',
        padding: '16px',
        borderRadius: 'var(--card-radius, 12px)',
        background: 'color-mix(in srgb, var(--warning, #f59e0b) 10%, var(--glass-elevated-bg, var(--composer, rgba(28, 20, 14, 0.75))))',
        border: '1px solid color-mix(in srgb, var(--warning, #f59e0b) 38%, var(--glass-border, rgba(245, 158, 11, 0.4)))',
        boxShadow: 'var(--glass-highlight, 0 8px 30px rgba(0, 0, 0, 0.4))',
        color: 'var(--text-primary, #f4f4f5)',
        fontSize: '13px',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '12px' }}>
        <div
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            backgroundColor: 'rgba(245, 158, 11, 0.15)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#fbbf24',
            flexShrink: 0,
            fontSize: '14px',
          }}
        >
          ⚡
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600, color: '#fbbf24', fontSize: '14px' }}>
              {t('quotaExhaustedOn', { provider: offer.failedProvider })}
            </span>
            <span
              style={{
                fontSize: '11px',
                padding: '2px 6px',
                borderRadius: '4px',
                backgroundColor: 'rgba(239, 68, 68, 0.2)',
                color: '#fca5a5',
                border: '1px solid rgba(239, 68, 68, 0.3)',
              }}
            >
              {t('quotaInterruptionBadge')}
            </span>
          </div>
          <p style={{ margin: '4px 0 0', color: 'var(--text-secondary, #d4d4d8)', fontSize: '12px', lineHeight: '1.4' }}>
            {offer.reason}
          </p>
          <p style={{ margin: '4px 0 0', color: 'var(--text-secondary, #a1a1aa)', fontSize: '12px' }}>
            {t('handoffTransferPrompt')}
          </p>
        </div>
      </div>

      {/* Suggestions List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' }}>
        <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary, #a1a1aa)' }}>
          {t('handoffSuggestedOptions')}
        </div>
        {offer.suggestions.length === 0 ? (
          <div style={{ padding: '10px', borderRadius: 'var(--control-radius, 8px)', backgroundColor: 'var(--glass-nested-bg, rgba(0,0,0,0.2))', color: 'var(--text-secondary, #a1a1aa)', fontSize: '12px' }}>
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
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  borderRadius: 'var(--control-radius, 8px)',
                  border: isSelected
                    ? '1px solid rgba(52, 211, 153, 0.7)'
                    : '1px solid var(--glass-border, rgba(255, 255, 255, 0.08))',
                  backgroundColor: isSelected
                    ? 'rgba(16, 185, 129, 0.12)'
                    : 'var(--glass-elevated-bg, rgba(255, 255, 255, 0.03))',
                  cursor: 'pointer',
                  transition: 'all 120ms ease',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontWeight: isSelected ? 600 : 500, color: isSelected ? '#34d399' : 'var(--text-primary, #f4f4f5)' }}>
                      {sug.title}
                    </span>
                    {sug.isRecommended && (
                      <span
                        style={{
                          fontSize: '10px',
                          fontWeight: 600,
                          padding: '1px 5px',
                          borderRadius: '4px',
                          backgroundColor: 'rgba(52, 211, 153, 0.25)',
                          color: '#6ee7b7',
                        }}
                      >
                        {t('handoffRecommendedBadge')}
                      </span>
                    )}
                    {sug.kind === 'account' && (
                      <span
                        style={{
                          fontSize: '10px',
                          padding: '1px 5px',
                          borderRadius: '4px',
                          backgroundColor: 'rgba(96, 165, 250, 0.2)',
                          color: '#93c5fd',
                        }}
                      >
                        {t('handoffSameToolBadge')}
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: '11px', color: '#a1a1aa' }}>
                    {sug.subtitle}
                  </span>
                </div>

                {/* Quota Indicator */}
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', marginLeft: '12px', flexShrink: 0 }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: barColor }}>
                    {Math.round(sug.remainingPercent)}%
                  </span>
                  <div
                    style={{
                      width: '60px',
                      height: '4px',
                      borderRadius: '2px',
                      backgroundColor: 'rgba(255, 255, 255, 0.1)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.min(100, Math.max(0, sug.remainingPercent))}%`,
                        height: '100%',
                        backgroundColor: barColor,
                        borderRadius: '2px',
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
      <div style={{ marginBottom: '14px' }}>
        <button
          type="button"
          onClick={() => setIsCustomizing((v) => !v)}
          style={{
            background: 'none',
            border: 'none',
            padding: '4px 0',
            color: '#93c5fd',
            fontSize: '12px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          <span>{isCustomizing ? t('handoffHideContext') : t('handoffViewEditContext')}</span>
        </button>

        {isCustomizing && (
          <div style={{ marginTop: '8px' }}>
            <p style={{ margin: '0 0 6px', fontSize: '11px', color: 'var(--text-secondary, #a1a1aa)' }}>
              {t('handoffContextHint')}
            </p>
            <textarea
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              rows={9}
              style={{
                width: '100%',
                padding: '10px',
                borderRadius: 'var(--control-radius, 8px)',
                backgroundColor: 'var(--glass-code-bg, var(--composer, rgba(0, 0, 0, 0.45)))',
                border: '1px solid var(--glass-border, rgba(255, 255, 255, 0.12))',
                color: 'var(--text-primary, #e4e4e7)',
                fontSize: '11px',
                fontFamily: 'monospace',
                resize: 'vertical',
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />
          </div>
        )}
      </div>

      {errorMsg && (
        <div style={{ color: '#f87171', fontSize: '12px', marginBottom: '10px' }}>
          {errorMsg}
        </div>
      )}

      {/* Actions */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '10px' }}>
        <button
          type="button"
          disabled={!selectedSuggestion || isSubmitting}
          onClick={handleContinue}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '8px 18px',
            borderRadius: '8px',
            backgroundColor: '#10b981',
            color: '#09090b',
            fontWeight: 600,
            fontSize: '13px',
            border: 'none',
            cursor: !selectedSuggestion || isSubmitting ? 'not-allowed' : 'pointer',
            opacity: !selectedSuggestion || isSubmitting ? 0.6 : 1,
            transition: 'all 120ms ease',
            boxShadow: '0 4px 14px rgba(16, 185, 129, 0.35)',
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
