import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  CloudOff,
  Copy,
  Radio,
  RotateCcw,
  WifiOff,
} from 'lucide-react';
import { useLocale } from '../../../lib/i18n/react';
import { translateChatError, type ChatErrorCategory } from './errorTranslator';
import './styles/chat-error-card.css';

export interface ChatErrorCardProps {
  message: string;
  title?: string | null;
  kind?: string | null;
  provider?: string | null;
  onRetry?: () => void;
  retryLabel?: string;
}

function renderCategoryIcon(category: ChatErrorCategory) {
  switch (category) {
    case 'network_lost':
      return <WifiOff size={14} strokeWidth={1.9} aria-hidden="true" />;
    case 'provider_unavailable':
      return <CloudOff size={14} strokeWidth={1.9} aria-hidden="true" />;
    case 'stream_interrupted':
      return <Radio size={14} strokeWidth={1.9} aria-hidden="true" />;
    default:
      return <AlertCircle size={14} strokeWidth={1.9} aria-hidden="true" />;
  }
}

export const ChatErrorCard: React.FC<ChatErrorCardProps> = ({
  message,
  title,
  kind,
  provider,
  onRetry,
  retryLabel,
}) => {
  const [locale] = useLocale();
  const isEs = locale === 'es';
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const translated = translateChatError({
    rawMessage: message,
    title,
    kind,
    provider,
    locale,
  });

  const hasCollapsibleDetails =
    Boolean(translated.rawDetail) &&
    (translated.isTranslated || translated.rawDetail !== translated.summary);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(translated.rawDetail);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch (err) {
      console.warn('[ChatErrorCard] Failed to copy error details:', err);
    }
  };

  return (
    <div
      className={`chat-turn chat-turn--error chat-error-row chat-error-card chat-error-card--${translated.tone}`}
      role="alert"
      data-testid="chat-error-card"
      data-error-category={translated.category}
    >
      <span className="chat-error-card__icon" aria-hidden="true">
        {renderCategoryIcon(translated.category)}
      </span>

      <div className="chat-error-card__content">
        <div className="chat-error-card__header">
          <div className="chat-error-card__copy">
            {(title || translated.isTranslated) ? (
              <strong className="chat-error-card__headline">{translated.headline}</strong>
            ) : null}
            <p className="chat-error-card__summary">{translated.summary}</p>
          </div>

          <div className="chat-error-card__actions">
            {onRetry && translated.canRetry ? (
              <button
                type="button"
                className="chat-error-card__btn chat-error-card__btn--primary"
                data-testid="chat-error-retry-btn"
                onClick={onRetry}
              >
                <RotateCcw size={11} strokeWidth={2} aria-hidden="true" />
                <span>{retryLabel || (isEs ? 'Reintentar' : 'Retry')}</span>
              </button>
            ) : null}

            {hasCollapsibleDetails ? (
              <button
                type="button"
                className="chat-error-card__btn"
                data-testid="chat-error-details-toggle"
                aria-expanded={detailsOpen}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                <span>
                  {detailsOpen
                    ? isEs
                      ? 'Ocultar detalles'
                      : 'Hide details'
                    : isEs
                      ? 'Detalles técnicos'
                      : 'Technical details'}
                </span>
                <ChevronDown
                  size={11}
                  className={`chat-error-card__chevron${detailsOpen ? ' chat-error-card__chevron--open' : ''}`}
                  aria-hidden="true"
                />
              </button>
            ) : null}
          </div>
        </div>

        {hasCollapsibleDetails && detailsOpen ? (
          <div className="chat-error-card__drawer" data-testid="chat-error-raw-details">
            <div className="chat-error-card__drawer-bar">
              <span>{provider ? `${provider} · raw log` : 'raw log'}</span>
              <button
                type="button"
                className="chat-error-card__copy-btn"
                onClick={() => void handleCopy()}
              >
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                <span>{copied ? (isEs ? 'Copiado' : 'Copied') : isEs ? 'Copiar' : 'Copy'}</span>
              </button>
            </div>
            <pre className="chat-error-card__raw">{translated.rawDetail}</pre>
          </div>
        ) : null}
      </div>
    </div>
  );
};
