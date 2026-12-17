import React, { useState } from 'react';
import type { CrashRecoveryReport } from '../../lib/ipc/appLifecycle';

export interface CrashRecoveryBannerProps {
  report: CrashRecoveryReport | null;
  onDismiss: () => void;
}

export const CrashRecoveryBanner: React.FC<CrashRecoveryBannerProps> = ({
  report,
  onDismiss,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!report) return null;

  const handleCopy = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report.crashLogTail);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      // Clipboard write may be unavailable in headless tests.
    }
  };

  return (
    <div
      aria-label="Crash recovery"
      className="remote-ws__alert ui-card"
      data-testid="crash-recovery-banner"
      role="region"
    >
      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">Recovered from unexpected exit</h3>
          <p>{report.reason || 'Your workspace state was restored safely.'}</p>
        </div>
        <div className="settings-row__control settings-row__control--actions">
          <button
            aria-expanded={expanded}
            className="secondary-button settings-action-btn"
            data-testid="crash-recovery-toggle-btn"
            onClick={() => setExpanded((prev) => !prev)}
            type="button"
          >
            {expanded ? 'Hide details' : 'Show details'}
          </button>
          <button
            className="secondary-button settings-action-btn"
            data-testid="crash-recovery-copy-btn"
            onClick={() => void handleCopy()}
            type="button"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            className="secondary-button settings-action-btn"
            data-testid="crash-recovery-dismiss-btn"
            onClick={onDismiss}
            type="button"
          >
            Dismiss
          </button>
        </div>
      </div>

      {expanded && (
        <pre className="ui-card__row" data-testid="crash-recovery-log-tail">
          {report.crashLogTail}
        </pre>
      )}
    </div>
  );
};
