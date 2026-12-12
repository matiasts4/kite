import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  MessageSquare,
  Send,
  ShieldAlert,
  Square,
  Terminal,
  User,
} from 'lucide-react';
import type {
  RemoteApprovalDecision,
  RemoteLiveRunInfo,
  RemotePendingApprovalInfo,
  RemoteThreadDetail,
  RemoteThreadItem,
} from '../../../lib/ipc/remote';
import { parseApprovalInfo, type TranslateFn } from './remoteWorkspaceUtils';

export interface RemoteThreadPaneProps {
  activeThread: RemoteThreadDetail | null;
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  streamingDelta: string;
  threadLoading: boolean;
  sending: boolean;
  isRunning: boolean;
  onSendPrompt: (prompt: string) => Promise<unknown>;
  onCancelActiveRun: () => Promise<boolean>;
  onResolveApproval: (
    threadId: string,
    decision: RemoteApprovalDecision,
    approvalId?: string
  ) => Promise<unknown>;
  t: TranslateFn;
}

type NormalizedItemKind = 'user' | 'assistant' | 'tool' | 'reasoning' | 'error' | 'system';

function normalizeItemKind(item: RemoteThreadItem): NormalizedItemKind {
  const raw = (item.role || item.kind || item.type || 'assistant').toLowerCase();
  if (raw === 'user') return 'user';
  if (raw === 'error' || item.status === 'error') return 'error';
  if (raw === 'reasoning' || raw === 'thinking') return 'reasoning';
  if (raw === 'system') return 'system';
  if (
    raw === 'tool' ||
    raw === 'command' ||
    raw === 'tool_call' ||
    raw === 'toolcall' ||
    raw === 'exec'
  ) {
    return 'tool';
  }
  return 'assistant';
}

function getItemText(item: RemoteThreadItem): string {
  if (typeof item.text === 'string' && item.text.length > 0) return item.text;
  if (typeof item.content === 'string' && item.content.length > 0) return item.content;
  if (typeof item.summary === 'string' && item.summary.length > 0) return item.summary;
  if (typeof item.command === 'string' && item.command.length > 0) return item.command;
  if (typeof item.detail === 'string' && item.detail.length > 0) return item.detail;
  if (typeof item.title === 'string' && item.title.length > 0) return item.title;
  return '';
}

export const RemoteThreadPane: React.FC<RemoteThreadPaneProps> = ({
  activeThread,
  pendingApprovals,
  streamingDelta,
  threadLoading,
  sending,
  isRunning,
  onSendPrompt,
  onCancelActiveRun,
  onResolveApproval,
  t,
}) => {
  const [draft, setDraft] = useState('');
  const [resolvingDecision, setResolvingDecision] = useState<RemoteApprovalDecision | null>(null);

  const activeApprovalRecord = useMemo(() => {
    if (!activeThread) return null;
    if (activeThread.pendingApproval && typeof activeThread.pendingApproval === 'object') {
      return activeThread.pendingApproval;
    }
    const matched = pendingApprovals.find((entry) => entry.threadId === activeThread.id);
    return matched?.approval ?? null;
  }, [activeThread, pendingApprovals]);

  const parsedApproval = useMemo(
    () =>
      activeApprovalRecord
        ? parseApprovalInfo(activeApprovalRecord, t('approvalBannerTitle'))
        : null,
    [activeApprovalRecord, t]
  );

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || !activeThread || sending) return;
    const result = await onSendPrompt(trimmed);
    if (result !== null) {
      setDraft('');
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const handleApprovalClick = async (decision: RemoteApprovalDecision) => {
    if (!activeThread || resolvingDecision) return;
    setResolvingDecision(decision);
    try {
      await onResolveApproval(activeThread.id, decision, parsedApproval?.approvalId);
    } finally {
      setResolvingDecision(null);
    }
  };

  if (threadLoading && !activeThread) {
    return (
      <div
        data-testid="remote-thread-loading"
        className="remote-ws__transcript-empty"
      >
        {t('threadLoading')}
      </div>
    );
  }

  if (!activeThread) {
    return (
      <div
        data-testid="remote-thread-empty"
        className="remote-ws remote-ws--empty"
      >
        <div className="remote-ws__empty-icon">
          <MessageSquare size={18} aria-hidden="true" />
        </div>
        <div className="remote-ws__empty-subtitle">
          {t('threadEmptySelectionTitle')}
        </div>
        <div className="remote-ws__empty-desc">
          {t('threadEmptySelectionDesc')}
        </div>
      </div>
    );
  }

  const items = Array.isArray(activeThread.items) ? activeThread.items : [];
  const hasStream = streamingDelta.length > 0;

  return (
    <div data-testid="remote-thread-pane" className="remote-ws__pane">
      <div className="remote-ws__pane-head">
        <div className="remote-ws__pane-title-group">
          <span className="remote-ws__pane-title">
            {activeThread.title || activeThread.id}
          </span>
          {activeThread.provider && (
            <span className="remote-ws__meta-pill">
              {activeThread.provider}
            </span>
          )}
          {activeThread.model && (
            <span className="remote-ws__meta-pill remote-ws__meta-pill--mono">
              {activeThread.model}
            </span>
          )}
        </div>
        {isRunning && (
          <span
            data-testid="remote-thread-live-badge"
            className="remote-ws__live-badge"
          >
            <span
              aria-hidden="true"
              data-status="connected"
              className="remote-ws__status-dot remote-ws__status-dot--sm"
            />
            {t('threadLiveBadge')}
          </span>
        )}
      </div>

      <div
        data-testid="remote-thread-transcript"
        className="remote-ws__transcript scroll-quiet"
      >
        {items.length === 0 && !hasStream ? (
          <div className="remote-ws__transcript-empty">
            {t('threadEmptyTranscript')}
          </div>
        ) : (
          items.map((item) => {
            const kind = normalizeItemKind(item);
            const body = getItemText(item);
            const roleLabel =
              kind === 'user'
                ? t('roleUser')
                : kind === 'tool'
                  ? item.toolName
                    ? `${t('roleTool')} · ${item.toolName}`
                    : t('roleTool')
                  : kind === 'reasoning'
                    ? t('roleReasoning')
                    : kind === 'error'
                      ? t('roleError')
                      : kind === 'system'
                        ? t('roleSystem')
                        : t('roleAssistant');

            return (
              <div
                key={item.id}
                data-testid={`remote-thread-item-${item.id}`}
                data-kind={kind}
                className="remote-ws__msg"
              >
                <div className="remote-ws__msg-head">
                  <span className="remote-ws__msg-role">
                    {kind === 'user' ? (
                      <User size={12} aria-hidden="true" />
                    ) : kind === 'tool' ? (
                      <Terminal size={12} aria-hidden="true" />
                    ) : kind === 'error' ? (
                      <AlertTriangle size={12} aria-hidden="true" />
                    ) : (
                      <Bot size={12} aria-hidden="true" />
                    )}
                    <span className="remote-ws__truncate">{roleLabel}</span>
                  </span>
                  {item.status && (
                    <span className="remote-ws__msg-status">
                      {item.status}
                    </span>
                  )}
                </div>
                {body && (
                  <div className="remote-ws__msg-body">
                    {body}
                  </div>
                )}
              </div>
            );
          })
        )}

        {hasStream && (
          <div
            data-testid="remote-thread-streaming-delta"
            className="remote-ws__msg remote-ws__msg--streaming"
          >
            <div className="remote-ws__msg-head">
              <span className="remote-ws__msg-role">
                <Bot size={12} aria-hidden="true" />
                <span>{t('roleAssistant')}</span>
              </span>
              <span className="remote-ws__streaming-status">
                <span aria-hidden="true" className="remote-ws__streaming-dot" />
                <span>{t('streamingIndicator')}</span>
              </span>
            </div>
            <div className="remote-ws__msg-body">
              {streamingDelta}
            </div>
          </div>
        )}
      </div>

      {parsedApproval && (
        <div
          role="region"
          aria-label={t('approvalBannerTitle')}
          data-testid="remote-thread-inline-approval"
          className="remote-ws__approval-banner"
        >
          <div className="remote-ws__approval-head">
            <div className="remote-ws__approval-info">
              <ShieldAlert size={15} aria-hidden="true" className="remote-ws__approval-icon" />
              <div className="remote-ws__approval-copy">
                <div className="remote-ws__approval-kicker">
                  {t('approvalBannerTitle')}
                </div>
                <div className="remote-ws__approval-title">
                  {parsedApproval.title}
                </div>
                {parsedApproval.detail && (
                  <div className="remote-ws__approval-detail">
                    {parsedApproval.detail}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="remote-ws__approval-actions">
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('allowOnce')}
              data-testid="inline-approval-allow-once"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--approve"
            >
              {t('approvalAllowOnce')}
            </button>
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('allowForSession')}
              data-testid="inline-approval-allow-session"
              className="remote-ws__btn remote-ws__btn--sm"
            >
              {t('approvalAllowSession')}
            </button>
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('deny')}
              data-testid="inline-approval-deny"
              className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--danger"
            >
              {t('approvalDeny')}
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="remote-ws__composer"
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('composerPlaceholder')}
          aria-label={t('composerPlaceholder')}
          data-testid="remote-thread-composer"
          rows={2}
          className="remote-ws__textarea"
        />
        <div className="remote-ws__composer-actions">
          {isRunning && (
            <button
              type="button"
              onClick={() => void onCancelActiveRun()}
              data-testid="remote-thread-stop-btn"
              className="remote-ws__btn remote-ws__btn--danger"
            >
              <Square size={12} aria-hidden="true" />
              <span>{t('composerStop')}</span>
            </button>
          )}
          <button
            type="submit"
            disabled={!draft.trim() || sending}
            data-testid="remote-thread-send-btn"
            className="remote-ws__btn remote-ws__btn--primary"
          >
            <Send size={12} aria-hidden="true" />
            <span>{sending ? t('composerSending') : t('composerSend')}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
