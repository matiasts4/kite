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
        className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center gap-2"
      >
        <div className="w-10 h-10 rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] flex items-center justify-center text-emerald-400">
          <ShieldCheck size={18} aria-hidden="true" />
        </div>
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {t('approvalsEmptyTitle')}
        </div>
        <div className="text-xs text-[var(--text-secondary)] max-w-sm">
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
      className="flex-1 min-h-0 overflow-y-auto scroll-quiet p-4 flex flex-col gap-3"
    >
      {pendingApprovals.map((entry, idx) => {
        const parsed = parseApprovalInfo(entry.approval, t('approvalBannerTitle'));
        const itemKey = `${entry.threadId}:${parsed.approvalId ?? idx}`;
        const anyResolving = resolvingKey !== null;

        return (
          <div
            key={itemKey}
            data-testid={`remote-approval-card-${entry.threadId}`}
            className="rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] p-3.5 flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <ShieldAlert
                  size={15}
                  aria-hidden="true"
                  className="text-amber-400 flex-none mt-0.5"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                      {entry.title || entry.threadId}
                    </span>
                    {entry.profileId && (
                      <span className="px-1.5 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[10px] font-medium text-[var(--text-secondary)]">
                        {entry.profileId}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs font-medium text-amber-300 break-words">
                    {parsed.title}
                  </div>
                  {parsed.detail && (
                    <div className="mt-1 text-[11px] font-mono text-[var(--text-secondary)] break-all">
                      {parsed.detail}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenThread(entry.threadId)}
                data-testid={`approval-open-thread-${entry.threadId}`}
                className="h-[var(--vl-control-sm)] px-2.5 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1 hover:bg-[var(--hover-fill)] cursor-pointer flex-none"
              >
                <span>{t('approvalsOpenThread')}</span>
                <ArrowUpRight size={12} aria-hidden="true" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={anyResolving}
                onClick={() =>
                  void handleDecision(entry.threadId, 'allowOnce', parsed.approvalId)
                }
                data-testid={`approval-allow-once-${entry.threadId}`}
                className="h-[var(--vl-control-sm)] px-3 rounded-control bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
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
                className="h-[var(--vl-control-sm)] px-3 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--hover-fill)] disabled:opacity-50 cursor-pointer"
              >
                {t('approvalAllowSession')}
              </button>
              <button
                type="button"
                disabled={anyResolving}
                onClick={() => void handleDecision(entry.threadId, 'deny', parsed.approvalId)}
                data-testid={`approval-deny-${entry.threadId}`}
                className="h-[var(--vl-control-sm)] px-3 rounded-control border border-rose-500/40 bg-rose-500/15 text-rose-300 text-xs font-medium hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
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
