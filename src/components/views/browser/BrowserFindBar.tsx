import React, { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

export interface BrowserFindBarProps {
  open: boolean;
  query: string;
  activeIndex: number;
  totalMatches: number;
  onChangeQuery: (query: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

export const BrowserFindBar: React.FC<BrowserFindBarProps> = ({
  open,
  query,
  activeIndex,
  totalMatches,
  onChangeQuery,
  onNext,
  onPrev,
  onClose,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;

  const counterText =
    totalMatches > 0
      ? t('browserFindCount', { active: activeIndex, total: totalMatches })
      : t('browserFindNoMatches');

  return (
    <div
      className="browser-find-bar"
      role="search"
      aria-label={t('browserFindAria')}
      data-browser-overlay="true"
      data-testid="browser-find-bar"
    >
      <div className="browser-find-bar__input-wrap">
        <Search size={12} className="browser-find-bar__icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          className="browser-find-bar__input"
          data-testid="browser-find-input"
          value={query}
          placeholder={t('browserFindPlaceholder')}
          aria-label={t('browserFindPlaceholder')}
          onChange={(e) => onChangeQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) {
                onPrev();
              } else {
                onNext();
              }
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
        <span className="browser-find-bar__count" data-testid="browser-find-count">
          {counterText}
        </span>
      </div>
      <div className="browser-find-bar__actions">
        <button
          type="button"
          className="browser-find-bar__btn"
          data-testid="browser-find-prev-btn"
          aria-label={t('browserFindPrev')}
          title={t('browserFindPrev')}
          disabled={totalMatches === 0}
          onClick={onPrev}
        >
          <ChevronUp size={13} />
        </button>
        <button
          type="button"
          className="browser-find-bar__btn"
          data-testid="browser-find-next-btn"
          aria-label={t('browserFindNext')}
          title={t('browserFindNext')}
          disabled={totalMatches === 0}
          onClick={onNext}
        >
          <ChevronDown size={13} />
        </button>
        <button
          type="button"
          className="browser-find-bar__btn"
          data-testid="browser-find-close-btn"
          aria-label={t('browserFindClose')}
          title={t('browserFindClose')}
          onClick={onClose}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
};
