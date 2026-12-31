import React from 'react';
import type { BrowserApprovalDecision, PendingBrowserApproval } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { ShieldAlertIcon } from './browserIcons';

export interface BrowserApprovalBannerProps {
  approvals: PendingBrowserApproval[];
  busy?: boolean;
  onResolve: (approvalId: string, decision: BrowserApprovalDecision) => void;
}

export const BrowserApprovalBanner: React.FC<BrowserApprovalBannerProps> = ({
  approvals,
  busy = false,
  onResolve,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const current = approvals[0];
  if (!current) return null;

  const isJsEval = current.kind === 'js_eval';
  const isDownload = current.kind === 'download';
  const isInlineDownload =
    isDownload &&
    (current.ruleHint.startsWith('blob:') ||
      current.ruleHint.startsWith('data:') ||
      current.url.startsWith('blob:') ||
      current.url.startsWith('data:'));
  const kindLabel = isJsEval
    ? t('browserApprovalJsEval')
    : isDownload
      ? t('browserApprovalDownload')
      : t('browserApprovalDomain');
  const remaining = approvals.length > 1 ? ` (+${approvals.length - 1})` : '';

  return (
    <div
      className="browser-approval-banner"
      data-browser-overlay="true"
      data-testid="browser-approval-banner"
      role="alert"
    >
      <div className="browser-approval-banner__info">
        <ShieldAlertIcon size={13} />
        <span className="browser-approval-banner__badge">
          {kindLabel}
          {remaining}
        </span>
        <span className="browser-approval-banner__target" title={current.url}>
          {current.ruleHint || current.url}
        </span>
        <span className="browser-approval-banner__reason" title={current.reason}>
          {current.reason}
        </span>
      </div>
      <div className="browser-approval-banner__actions">
        <button
          type="button"
          className="browser-approval-banner__btn browser-approval-banner__btn--primary"
          data-testid="browser-approval-allow-once"
          disabled={busy}
          onClick={() => onResolve(current.id, 'allow_once')}
        >
          {t('browserApprovalAllowOnce')}
        </button>
        {!isInlineDownload && (
          <button
            type="button"
            className="browser-approval-banner__btn"
            data-testid="browser-approval-allow-domain"
            disabled={busy}
            onClick={() => onResolve(current.id, 'allow_domain')}
          >
            {t('browserApprovalAllowDomain')}
          </button>
        )}
        <button
          type="button"
          className="browser-approval-banner__btn browser-approval-banner__btn--deny"
          data-testid="browser-approval-deny"
          disabled={busy}
          onClick={() => onResolve(current.id, 'deny')}
        >
          {t('commonDeny')}
        </button>
      </div>
    </div>
  );
};
