import React from 'react';
import type { ClosedEntry } from '../../lib/lifecycle/undoCloseStore';

export interface UndoCloseToastProps {
  entry: ClosedEntry | null;
  onReopen: () => void;
  onDismiss: () => void;
}

export const UndoCloseToast: React.FC<UndoCloseToastProps> = ({
  entry,
  onReopen,
  onDismiss,
}) => {
  if (!entry) return null;

  return (
    <div
      aria-live="polite"
      className="ui-card"
      data-testid="undo-close-toast"
      role="status"
    >
      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <span className="settings-row__title">Closed {entry.title}</span>
        </div>
        <div className="settings-row__control settings-row__control--actions">
          <button
            className="primary-button settings-action-btn"
            data-testid="undo-close-reopen-btn"
            onClick={onReopen}
            type="button"
          >
            Reopen (Ctrl+Shift+T)
          </button>
          <button
            aria-label="Dismiss closed item notice"
            className="secondary-button settings-action-btn"
            data-testid="undo-close-dismiss-btn"
            onClick={onDismiss}
            type="button"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
};
