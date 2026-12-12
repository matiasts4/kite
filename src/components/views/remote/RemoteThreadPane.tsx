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

function getItemCardClass(kind: NormalizedItemKind): string {
  switch (kind) {
    case 'user':
      return 'border-[var(--accent)]/35 bg-[var(--selected-fill)] ml-4';
    case 'tool':
      return 'border-[var(--block-stroke)] bg-[var(--chip-fill)] font-mono';
    case 'reasoning':
      return 'border-[var(--separator)] bg-[var(--block-fill)] opacity-85';
    case 'error':
      return 'border-rose-500/35 bg-rose-500/10 text-rose-300';
    case 'system':
      return 'border-[var(--separator)] bg-[var(--chip-fill)]';
    default:
      return 'border-[var(--block-stroke)] bg-[var(--block-fill)]';
  }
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
        className="flex-1 min-h-0 flex items-center justify-center p-6 text-xs text-[var(--text-secondary)]"
      >
        {t('threadLoading')}
      </div>
    );
  }

  if (!activeThread) {
    return (
      <div
        data-testid="remote-thread-empty"
        className="flex-1 min-h-0 flex flex-col items-center justify-center p-6 text-center gap-2"
      >
        <div className="w-10 h-10 rounded-card border border-[var(--block-stroke)] bg-[var(--block-fill)] flex items-center justify-center text-[var(--text-secondary)]">
          <MessageSquare size={18} aria-hidden="true" />
        </div>
        <div className="text-sm font-semibold text-[var(--text-primary)]">
          {t('threadEmptySelectionTitle')}
        </div>
        <div className="text-xs text-[var(--text-secondary)] max-w-sm">
          {t('threadEmptySelectionDesc')}
        </div>
      </div>
    );
  }

  const items = Array.isArray(activeThread.items) ? activeThread.items : [];
  const hasStream = streamingDelta.length > 0;

  return (
    <div data-testid="remote-thread-pane" className="flex-1 min-h-0 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[var(--separator)]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-semibold text-[var(--text-primary)] truncate">
            {activeThread.title || activeThread.id}
          </span>
          {activeThread.provider && (
            <span className="px-2 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[11px] font-medium text-[var(--text-secondary)]">
              {activeThread.provider}
            </span>
          )}
          {activeThread.model && (
            <span className="px-2 py-0.5 rounded-xs bg-[var(--chip-fill)] text-[11px] font-mono text-[var(--text-secondary)] truncate max-w-[200px]">
              {activeThread.model}
            </span>
          )}
        </div>
        {isRunning && (
          <span
            data-testid="remote-thread-live-badge"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 text-[11px] font-semibold"
          >
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            {t('threadLiveBadge')}
          </span>
        )}
      </div>

      <div
        data-testid="remote-thread-transcript"
        className="flex-1 min-h-0 overflow-y-auto scroll-quiet p-4 flex flex-col gap-3"
      >
        {items.length === 0 && !hasStream ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-secondary)] text-center py-8">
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
                className={`rounded-card border p-3 flex flex-col gap-1.5 ${getItemCardClass(kind)}`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                    {kind === 'user' ? (
                      <User size={12} aria-hidden="true" />
                    ) : kind === 'tool' ? (
                      <Terminal size={12} aria-hidden="true" />
                    ) : kind === 'error' ? (
                      <AlertTriangle size={12} aria-hidden="true" />
                    ) : (
                      <Bot size={12} aria-hidden="true" />
                    )}
                    <span className="truncate">{roleLabel}</span>
                  </span>
                  {item.status && (
                    <span className="text-[10px] font-medium uppercase tracking-wide opacity-80">
                      {item.status}
                    </span>
                  )}
                </div>
                {body && (
                  <div className="text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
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
            className="rounded-card border border-[var(--accent)]/40 bg-[var(--block-fill)] p-3 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--accent)]">
              <span className="inline-flex items-center gap-1.5">
                <Bot size={12} aria-hidden="true" />
                <span>{t('roleAssistant')}</span>
              </span>
              <span>{t('streamingIndicator')}</span>
            </div>
            <div className="text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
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
          className="mx-4 mb-3 rounded-card border border-amber-500/40 bg-amber-500/10 p-3 flex flex-col gap-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <ShieldAlert size={15} aria-hidden="true" className="text-amber-400 flex-none mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-amber-300">
                  {t('approvalBannerTitle')}
                </div>
                <div className="text-xs font-medium text-[var(--text-primary)] break-words">
                  {parsedApproval.title}
                </div>
                {parsedApproval.detail && (
                  <div className="mt-1 text-[11px] font-mono text-[var(--text-secondary)] break-all">
                    {parsedApproval.detail}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('allowOnce')}
              data-testid="inline-approval-allow-once"
              className="h-[var(--vl-control-sm)] px-3 rounded-control bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
            >
              {t('approvalAllowOnce')}
            </button>
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('allowForSession')}
              data-testid="inline-approval-allow-session"
              className="h-[var(--vl-control-sm)] px-3 rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--hover-fill)] disabled:opacity-50 cursor-pointer"
            >
              {t('approvalAllowSession')}
            </button>
            <button
              type="button"
              disabled={resolvingDecision !== null}
              onClick={() => void handleApprovalClick('deny')}
              data-testid="inline-approval-deny"
              className="h-[var(--vl-control-sm)] px-3 rounded-control border border-rose-500/40 bg-rose-500/15 text-rose-300 text-xs font-medium hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
            >
              {t('approvalDeny')}
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="border-t border-[var(--separator)] p-3 flex flex-col gap-2 bg-[var(--pane)]"
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('composerPlaceholder')}
          aria-label={t('composerPlaceholder')}
          data-testid="remote-thread-composer"
          rows={2}
          className="w-full min-w-0 resize-none rounded-control border border-[var(--control-stroke)] bg-[var(--control-fill)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="flex items-center justify-end gap-2">
          {isRunning && (
            <button
              type="button"
              onClick={() => void onCancelActiveRun()}
              data-testid="remote-thread-stop-btn"
              className="h-[var(--vl-control-md)] px-3 rounded-control border border-rose-500/40 bg-rose-500/15 text-rose-300 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-rose-500/25 cursor-pointer"
            >
              <Square size={12} aria-hidden="true" />
              <span>{t('composerStop')}</span>
            </button>
          )}
          <button
            type="submit"
            disabled={!draft.trim() || sending}
            data-testid="remote-thread-send-btn"
            className="h-[var(--vl-control-md)] px-3.5 rounded-control bg-[var(--accent)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            <Send size={12} aria-hidden="true" />
            <span>{sending ? t('composerSending') : t('composerSend')}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
