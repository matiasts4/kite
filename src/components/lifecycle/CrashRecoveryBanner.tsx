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

  const summaryMessage =
    report.reason?.trim() ||
    (report.previousVersion?.trim()
      ? `Previous session (v${report.previousVersion.trim()}) ended unexpectedly. Your workspace state was restored safely.`
      : 'Your workspace state was restored safely.');

  return (
    <div
      aria-label="Crash recovery"
      className="kite-lifecycle-crash-banner"
      data-testid="crash-recovery-banner"
      role="region"
    >
      <div className="kite-lifecycle-crash-banner__row">
        <div className="kite-lifecycle-crash-banner__copy">
          <h3 className="kite-lifecycle-crash-banner__title">Recovered from unexpected exit</h3>
          <p className="kite-lifecycle-crash-banner__desc">{summaryMessage}</p>
        </div>
        <div className="kite-lifecycle-crash-banner__actions">
          <button
            aria-expanded={expanded}
            className="secondary-button kite-lifecycle-btn"
            data-testid="crash-recovery-toggle-btn"
            onClick={() => setExpanded((prev) => !prev)}
            type="button"
          >
            {expanded ? 'Hide details' : 'Show details'}
          </button>
          <button
            className="secondary-button kite-lifecycle-btn"
            data-testid="crash-recovery-copy-btn"
            onClick={() => void handleCopy()}
            type="button"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            className="secondary-button kite-lifecycle-btn"
            data-testid="crash-recovery-dismiss-btn"
            onClick={onDismiss}
            type="button"
          >
            Dismiss
          </button>
        </div>
      </div>

      {expanded && (
        <pre className="kite-lifecycle-crash-banner__log" data-testid="crash-recovery-log-tail">
          {report.crashLogTail || 'No crash log captured.'}
        </pre>
      )}
    </div>
  );
};
