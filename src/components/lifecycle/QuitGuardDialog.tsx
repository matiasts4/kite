import React, { useEffect } from 'react';
import type { QuitSummary } from '../../lib/ipc/appLifecycle';

export interface QuitGuardDialogProps {
  open: boolean;
  summary: QuitSummary | null;
  busy?: boolean;
  onHideToTray: () => void;
  onConfirmQuit: () => void;
  onCancel: () => void;
}

export const QuitGuardDialog: React.FC<QuitGuardDialogProps> = ({
  open,
  summary,
  busy = false,
  onHideToTray,
  onConfirmQuit,
  onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  if (!open || !summary) return null;

  return (
    <div
      aria-labelledby="quit-guard-dialog-title"
      aria-modal="true"
      className="kite-lifecycle-overlay legal-notice"
      data-testid="quit-guard-dialog"
      role="dialog"
    >
      <div
        className="kite-lifecycle-dialog legal-notice__panel"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="kite-lifecycle-dialog__title legal-notice__title" id="quit-guard-dialog-title">
          Active sessions running
        </h3>
        <div className="kite-lifecycle-dialog__body legal-notice__body">
          {summary.continuesInDaemonLabels.length > 0 && (
            <div className="kite-lifecycle-dialog__section" data-testid="quit-guard-daemon-list">
              <p className="kite-lifecycle-dialog__section-title">
                Continues in background daemon ({summary.continuesInDaemonCount})
              </p>
              <ul className="kite-lifecycle-dialog__list">
                {summary.continuesInDaemonLabels.map((label, idx) => (
                  <li key={`${label}-${idx}`}>{label}</li>
                ))}
              </ul>
            </div>
          )}

          {summary.stopsLocallyLabels.length > 0 && (
            <div
              className="kite-lifecycle-dialog__section kite-lifecycle-dialog__section--warn"
              data-testid="quit-guard-local-list"
              role="alert"
            >
              <p className="kite-lifecycle-dialog__section-title">
                Stops when window closes ({summary.stopsLocallyCount})
              </p>
              <ul className="kite-lifecycle-dialog__list">
                {summary.stopsLocallyLabels.map((label, idx) => (
                  <li key={`${label}-${idx}`}>{label}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="kite-lifecycle-dialog__actions legal-notice__actions">
          <button
            className="primary-button kite-lifecycle-btn"
            data-testid="quit-guard-hide-btn"
            disabled={busy}
            onClick={onHideToTray}
            type="button"
          >
            Hide to Tray
          </button>
          <button
            className="secondary-button kite-lifecycle-btn"
            data-testid="quit-guard-confirm-btn"
            disabled={busy}
            onClick={onConfirmQuit}
            type="button"
          >
            Quit (Keep Daemon)
          </button>
          <button
            className="secondary-button kite-lifecycle-btn"
            data-testid="quit-guard-cancel-btn"
            disabled={busy}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};
