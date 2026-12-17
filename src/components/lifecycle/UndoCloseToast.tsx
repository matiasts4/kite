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
      className="kite-lifecycle-toast"
      data-testid="undo-close-toast"
      role="status"
    >
      <div className="kite-lifecycle-toast__copy">
        <span className="kite-lifecycle-toast__title">Closed {entry.title}</span>
      </div>
      <div className="kite-lifecycle-toast__actions">
        <button
          className="primary-button kite-lifecycle-btn"
          data-testid="undo-close-reopen-btn"
          onClick={onReopen}
          type="button"
        >
          Reopen (Ctrl+Shift+T)
        </button>
        <button
          aria-label="Dismiss closed item notice"
          className="secondary-button kite-lifecycle-btn"
          data-testid="undo-close-dismiss-btn"
          onClick={onDismiss}
          type="button"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
};
