import React from 'react';
import { useMessages } from '../../../../lib/i18n';
import { codeTerminalMessages } from '../../../../lib/i18n/messages/codeTerminal';

export interface TerminalFindBarProps {
  isOpen: boolean;
  query: string;
  count: number;
  index: number;
  findInputRef: React.Ref<HTMLInputElement>;
  onChangeQuery: (query: string) => void;
  onStepFind: (delta: -1 | 1) => void;
  onClose: () => void;
}

export const TerminalFindBar: React.FC<TerminalFindBarProps> = ({
  isOpen,
  query,
  count,
  index,
  findInputRef,
  onChangeQuery,
  onStepFind,
  onClose,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  if (!isOpen) return null;

  return (
    <form
      className="terminal-canvas-find"
      onSubmit={(event) => {
        event.preventDefault();
        onStepFind(1);
      }}
    >
      <input
        ref={findInputRef}
        aria-label={t('findInTerminalAria')}
        placeholder={t('findPlaceholder')}
        value={query}
        onChange={(event) => onChangeQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            onStepFind(event.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="terminal-canvas-find__count">
        {count === 0 ? '0' : `${index + 1}/${count}`}
      </span>
      <button
        type="button"
        aria-label={t('findPreviousAria')}
        title={t('findPreviousAria')}
        onClick={() => onStepFind(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        aria-label={t('findNextAria')}
        title={t('findNextAria')}
        onClick={() => onStepFind(1)}
      >
        ↓
      </button>
      <button
        type="button"
        aria-label={t('findCloseAria')}
        title={t('findCloseAria')}
        onClick={onClose}
      >
        ×
      </button>
    </form>
  );
};
