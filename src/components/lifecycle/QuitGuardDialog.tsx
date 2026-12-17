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
      className="legal-notice"
      data-testid="quit-guard-dialog"
      role="dialog"
    >
      <div
        className="legal-notice__panel ui-card"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="legal-notice__title" id="quit-guard-dialog-title">
          Active sessions running
        </h3>
        <div className="legal-notice__body">
          {summary.continuesInDaemonLabels.length > 0 && (
            <div className="ui-card__row" data-testid="quit-guard-daemon-list">
              <p className="settings-row__title">
                Continues in background daemon ({summary.continuesInDaemonCount})
              </p>
              <ul>
                {summary.continuesInDaemonLabels.map((label, idx) => (
                  <li key={`${label}-${idx}`}>{label}</li>
                ))}
              </ul>
            </div>
          )}

          {summary.stopsLocallyLabels.length > 0 && (
            <div
              className="remote-ws__alert"
              data-testid="quit-guard-local-list"
              role="alert"
            >
              <p className="settings-row__title">
                Stops when window closes ({summary.stopsLocallyCount})
              </p>
              <ul>
                {summary.stopsLocallyLabels.map((label, idx) => (
                  <li key={`${label}-${idx}`}>{label}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="legal-notice__actions settings-row__control--actions">
          <button
            className="primary-button settings-action-btn"
            data-testid="quit-guard-hide-btn"
            disabled={busy}
            onClick={onHideToTray}
            type="button"
          >
            Hide to Tray
          </button>
          <button
            className="secondary-button settings-action-btn"
            data-testid="quit-guard-confirm-btn"
            disabled={busy}
            onClick={onConfirmQuit}
            type="button"
          >
            Quit (Keep Daemon)
          </button>
          <button
            className="secondary-button settings-action-btn"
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
