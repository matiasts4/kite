import React from 'react';
import { ExternalLink, Presentation } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { requestOpenShowPane } from '../../../lib/ipc/showCanvas';
import type { ShowBlockType } from '../../../lib/show/types';
import { getLocalizedBlockTypeLabel } from './ShowBlockRenderer';
import './show-panel.css';

export interface ShowInlineCardProps {
  pane: string;
  title: string;
  blockTypes?: ShowBlockType[];
  blockCount?: number;
  hasPendingQuestion?: boolean;
  threadId?: string | null;
  onOpen?: () => void;
}

export const ShowInlineCard: React.FC<ShowInlineCardProps> = ({
  pane,
  title,
  blockTypes = [],
  blockCount,
  hasPendingQuestion = false,
  threadId,
  onOpen,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const uniqueTypes = Array.from(new Set(blockTypes));

  const handleOpen = () => {
    requestOpenShowPane({
      threadId: threadId?.trim() || undefined,
      pane,
    });
    onOpen?.();
  };

  return (
    <article className="show-inline-card" data-testid="show-inline-card">
      <div className="show-inline-card__left">
        <span className="show-panel__brand-icon">
          <Presentation size={13} aria-hidden="true" />
        </span>

        <div className="show-panel__title-wrap">
          <div className="show-row show-row--wrap">
            <h4 className="show-inline-card__title" title={title}>
              {title}
            </h4>
            <span className="show-panel__pane-chip">{pane}</span>
            {hasPendingQuestion ? (
              <span className="show-micro-chip show-micro-chip--warn">
                {t('showNeedsResponse')}
              </span>
            ) : null}
          </div>

          <div className="show-inline-card__chips">
            {typeof blockCount === 'number' && blockCount > 0 ? (
              <span className="show-micro-chip">
                {t(blockCount === 1 ? 'showBlockCountOne' : 'showBlockCountMany', {
                  count: blockCount,
                })}
              </span>
            ) : null}
            {uniqueTypes.slice(0, 4).map((blockType) => (
              <span key={blockType} className="show-micro-chip">
                {getLocalizedBlockTypeLabel(blockType, locale)}
              </span>
            ))}
          </div>
        </div>
      </div>

      <button
        type="button"
        className="show-btn show-btn--primary"
        onClick={handleOpen}
        data-testid="show-inline-open-btn"
      >
        <ExternalLink size={12} aria-hidden="true" />
        <span>{t('showOpenInShow')}</span>
      </button>
    </article>
  );
};
