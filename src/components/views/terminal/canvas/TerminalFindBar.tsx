import React from 'react';
import { useMessages } from '../../../../lib/i18n';
import { codeTerminalMessages } from '../../../../lib/i18n/messages/codeTerminal';

export interface TerminalFindBarProps {
  isOpen: boolean;
  query: string;
  count: number;
  index: number;
  findInputRef: React.Ref<HTMLInputElement>;
  caseSensitive?: boolean;
  useRegex?: boolean;
  onToggleCaseSensitive?: () => void;
  onToggleRegex?: () => void;
  onChangeQuery: (query: string) => void;
  onStepFind: (delta: -1 | 1) => void;
  onClose: () => void;
}

const toggleButtonStyle = (pressed: boolean): React.CSSProperties | undefined =>
  pressed
    ? {
        background: 'var(--hover-fill, rgba(255, 255, 255, 0.14))',
        color: 'var(--accent, inherit)',
        fontWeight: 600,
      }
    : undefined;

export const TerminalFindBar: React.FC<TerminalFindBarProps> = ({
  isOpen,
  query,
  count,
  index,
  findInputRef,
  caseSensitive = false,
  useRegex = false,
  onToggleCaseSensitive,
  onToggleRegex,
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
      {onToggleCaseSensitive ? (
        <button
          type="button"
          aria-label="Case sensitive"
          title="Case sensitive"
          aria-pressed={Boolean(caseSensitive)}
          style={toggleButtonStyle(Boolean(caseSensitive))}
          onClick={onToggleCaseSensitive}
        >
          Aa
        </button>
      ) : null}
      {onToggleRegex ? (
        <button
          type="button"
          aria-label="Use regular expression"
          title="Use regular expression"
          aria-pressed={Boolean(useRegex)}
          style={toggleButtonStyle(Boolean(useRegex))}
          onClick={onToggleRegex}
        >
          .*
        </button>
      ) : null}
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
