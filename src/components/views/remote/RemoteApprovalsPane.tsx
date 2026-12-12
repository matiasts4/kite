import React, { useState } from 'react';
import { ArrowUpRight, ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  RemoteApprovalDecision,
  RemotePendingApprovalInfo,
} from '../../../lib/ipc/remote';
import { parseApprovalInfo, type TranslateFn } from './remoteWorkspaceUtils';

export interface RemoteApprovalsPaneProps {
  pendingApprovals: RemotePendingApprovalInfo[];
  onOpenThread: (threadId: string) => void;
  onResolveApproval: (
    threadId: string,
    decision: RemoteApprovalDecision,
    approvalId?: string
  ) => Promise<unknown>;
  t: TranslateFn;
}

export const RemoteApprovalsPane: React.FC<RemoteApprovalsPaneProps> = ({
  pendingApprovals,
  onOpenThread,
  onResolveApproval,
  t,
}) => {
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);

  if (pendingApprovals.length === 0) {
    return (
      <div
        data-testid="remote-approvals-empty"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon remote-ws__empty-icon--success">
          <ShieldCheck size={18} aria-hidden="true" />
        </div>
        <div className="remote-ws__empty-subtitle">
          {t('approvalsEmptyTitle')}
        </div>
        <div className="remote-ws__empty-desc">
          {t('approvalsEmptyDesc')}
        </div>
      </div>
    );
  }

  const handleDecision = async (
    threadId: string,
    decision: RemoteApprovalDecision,
    approvalId?: string
  ) => {
    const key = `${threadId}:${approvalId ?? 'default'}`;
    if (resolvingKey) return;
    setResolvingKey(key);
    try {
      await onResolveApproval(threadId, decision, approvalId);
    } finally {
      setResolvingKey(null);
    }
  };

  return (
    <div
      data-testid="remote-approvals-pane"
      className="remote-ws__approvals-list scroll-quiet"
    >
      {pendingApprovals.map((entry, idx) => {
        const parsed = parseApprovalInfo(entry.approval, t('approvalBannerTitle'));
        const itemKey = `${entry.threadId}:${parsed.approvalId ?? idx}`;
        const anyResolving = resolvingKey !== null;

        return (
          <div
            key={itemKey}
            data-testid={`remote-approval-card-${entry.threadId}`}
            className="remote-ws__approval-card"
          >
            <div className="remote-ws__approval-head">
              <div className="remote-ws__approval-info">
                <ShieldAlert
                  size={15}
                  aria-hidden="true"
                  className="remote-ws__approval-icon"
                />
                <div className="remote-ws__approval-copy">
                  <div className="remote-ws__approval-card-meta">
                    <span className="remote-ws__approval-card-thread">
                      {entry.title || entry.threadId}
                    </span>
                    {entry.profileId && (
                      <span className="remote-ws__meta-pill">
                        {entry.profileId}
                      </span>
                    )}
                  </div>
                  <div className="remote-ws__approval-kicker">
                    {parsed.title}
                  </div>
                  {parsed.detail && (
                    <div className="remote-ws__approval-detail">
                      {parsed.detail}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenThread(entry.threadId)}
                data-testid={`approval-open-thread-${entry.threadId}`}
                className="remote-ws__btn remote-ws__btn--sm"
              >
                <span>{t('approvalsOpenThread')}</span>
                <ArrowUpRight size={12} aria-hidden="true" />
              </button>
            </div>

            <div className="remote-ws__approval-actions">
              <button
                type="button"
                disabled={anyResolving}
                onClick={() =>
                  void handleDecision(entry.threadId, 'allowOnce', parsed.approvalId)
                }
                data-testid={`approval-allow-once-${entry.threadId}`}
                className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--approve"
              >
                {t('approvalAllowOnce')}
              </button>
              <button
                type="button"
                disabled={anyResolving}
                onClick={() =>
                  void handleDecision(entry.threadId, 'allowForSession', parsed.approvalId)
                }
                data-testid={`approval-allow-session-${entry.threadId}`}
                className="remote-ws__btn remote-ws__btn--sm"
              >
                {t('approvalAllowSession')}
              </button>
              <button
                type="button"
                disabled={anyResolving}
                onClick={() => void handleDecision(entry.threadId, 'deny', parsed.approvalId)}
                data-testid={`approval-deny-${entry.threadId}`}
                className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--danger"
              >
                {t('approvalDeny')}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
