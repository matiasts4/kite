import React, { useState } from 'react';
import { ArrowUpRight, ShieldCheck } from 'lucide-react';
import type {
  RemoteApprovalDecision,
  RemotePendingApprovalInfo,
} from '../../../lib/ipc/remote';
import { ChatApprovalCard, type ApprovalDecision } from '../chat/ChatApprovalCard';
import {
  toApprovalRequest,
  toRemoteApprovalDecision,
  type TranslateFn,
} from './remoteWorkspaceUtils';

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
          <ShieldCheck size={18} strokeWidth={1.6} aria-hidden="true" />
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
    entry: RemotePendingApprovalInfo,
    decision: ApprovalDecision,
    requestId: string
  ) => {
    const key = `${entry.threadId}:${requestId}`;
    if (resolvingKey) return;
    setResolvingKey(key);
    try {
      const hasExplicitId = Boolean(
        entry.approval &&
          (typeof entry.approval.id === 'string' ||
            typeof entry.approval.approvalId === 'string' ||
            typeof entry.approval.requestId === 'string')
      );
      await onResolveApproval(
        entry.threadId,
        toRemoteApprovalDecision(decision),
        hasExplicitId ? requestId : undefined
      );
    } finally {
      setResolvingKey(null);
    }
  };

  return (
    <div
      data-testid="remote-approvals-pane"
      className="remote-ws__approvals-scroll scroll-quiet"
    >
      <div className="remote-ws__approvals-col">
        {pendingApprovals.map((entry, idx) => {
          const fallbackId = `${entry.threadId}-${idx}`;
          const request = toApprovalRequest(
            entry.approval,
            t('approvalBannerTitle'),
            fallbackId
          );
          const itemKey = `${entry.threadId}:${request.id}`;

          return (
            <section
              key={itemKey}
              data-testid={`remote-approval-card-${entry.threadId}`}
              className="remote-ws__approval-group"
            >
              <div className="remote-ws__approval-group-head">
                <div className="remote-ws__approval-group-meta">
                  <span className="remote-ws__approval-group-thread">
                    {entry.title || entry.threadId}
                  </span>
                  {entry.profileId && (
                    <span className="remote-ws__approval-group-profile">
                      {entry.profileId}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onOpenThread(entry.threadId)}
                  data-testid={`approval-open-thread-${entry.threadId}`}
                  className="remote-ws__chrome-btn"
                >
                  <span>{t('approvalsOpenThread')}</span>
                  <ArrowUpRight size={13} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </div>

              <ChatApprovalCard
                approval={request}
                variant="panel"
                busy={resolvingKey !== null}
                onDecision={(decision, reqId) => void handleDecision(entry, decision, reqId)}
              />
            </section>
          );
        })}
      </div>
    </div>
  );
};
