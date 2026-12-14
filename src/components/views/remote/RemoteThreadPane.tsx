import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  History,
  LayoutGrid,
  MessageSquare,
  Pencil,
  Plus,
  Square,
  X,
} from 'lucide-react';
import type {
  RemoteApprovalDecision,
  RemoteLiveRunInfo,
  RemotePendingApprovalInfo,
  RemoteThreadDetail,
  RemoteThreadPullBackResult,
} from '../../../lib/ipc/remote';
import type { ChatItem } from '../../../types';
import { BrandLogo } from '../../ui/BrandLogo';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { ChatApprovalCard, type ApprovalDecision } from '../chat/ChatApprovalCard';
import { ChatWorkGroup } from '../chat/ChatWorkLog';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import { liveThoughtLine } from '../chat/activityPresentation';
import '../chat/styles/chat-markdown-actions.css';
import '../chat/styles/chat-work.css';
import {
  extractProviderModelOptions,
  groupRemoteTranscriptRows,
  toApprovalRequest,
  toRemoteApprovalDecision,
  type TranslateFn,
} from './remoteWorkspaceUtils';

export interface RemoteThreadPaneProps {
  activeThread: RemoteThreadDetail | null;
  workspaceName?: string | null;
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  providerModels?: Record<string, unknown[]>;
  streamingDelta: string;
  threadLoading: boolean;
  loadingOlder?: boolean;
  sending: boolean;
  isRunning: boolean;
  onSendPrompt: (prompt: string) => Promise<unknown>;
  onCancelActiveRun: () => Promise<boolean>;
  onResolveApproval: (
    threadId: string,
    decision: RemoteApprovalDecision,
    approvalId?: string
  ) => Promise<unknown>;
  onLoadEarlierMessages?: () => Promise<unknown>;
  onConfigureThread?: (patch: {
    provider?: string;
    model?: string;
    mode?: string;
  }) => Promise<unknown>;
  onPullBackThread?: (opts?: {
    localWorkspaceId?: string;
    includeDirty?: boolean;
    createWorktree?: boolean;
  }) => Promise<RemoteThreadPullBackResult | null>;
  onRenameThread?: (
    threadId: string,
    title: string
  ) => Promise<{ ok: boolean; threadId: string; title: string } | null>;
  onOpenOverview?: () => void;
  onOpenNewThread?: () => void;
  t: TranslateFn;
}

const USER_FOLD_CHAR_LIMIT = 520;
const USER_FOLD_LINE_LIMIT = 8;

const RemoteUserMessage: React.FC<{
  item: ChatItem;
  t: TranslateFn;
}> = ({ item, t }) => {
  const shouldFold =
    item.text.length > USER_FOLD_CHAR_LIMIT ||
    item.text.split('\n').length > USER_FOLD_LINE_LIMIT;
  const [folded, setFolded] = useState(shouldFold);

  return (
    <div
      data-testid={`remote-thread-item-${item.id}`}
      data-kind="user"
      className={folded ? 'chat-user-row chat-user-row--folded' : 'chat-user-row'}
    >
      <p>{item.text}</p>
      {shouldFold && (
        <button type="button" onClick={() => setFolded((prev) => !prev)}>
          {folded ? t('showMoreMessage') : t('showLessMessage')}
        </button>
      )}
    </div>
  );
};

const RemoteReasoningRow: React.FC<{
  item: ChatItem;
  t: TranslateFn;
}> = ({ item, t }) => {
  const [expanded, setExpanded] = useState(false);
  if (!item.text.trim()) return null;
  const summary = liveThoughtLine(item.text);

  return (
    <div
      data-testid={`remote-thread-item-${item.id}`}
      data-kind="reasoning"
      className="chat-reasoning-row remote-ws__reasoning-row"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="remote-ws__reasoning-toggle"
      >
        {expanded ? (
          <ChevronDown size={13} aria-hidden="true" />
        ) : (
          <ChevronRight size={13} aria-hidden="true" />
        )}
        <span className="remote-ws__reasoning-label">
          {item.streaming ? t('thinkingLabel') : t('thoughtLabel')}
        </span>
        {summary && !expanded && (
          <span className="remote-ws__reasoning-preview">{summary}</span>
        )}
      </button>
      {expanded && <p>{item.text}</p>}
    </div>
  );
};

export const RemoteThreadPane: React.FC<RemoteThreadPaneProps> = ({
  activeThread,
  workspaceName,
  pendingApprovals,
  providerModels,
  streamingDelta,
  threadLoading,
  loadingOlder = false,
  sending,
  isRunning,
  onSendPrompt,
  onCancelActiveRun,
  onResolveApproval,
  onLoadEarlierMessages,
  onConfigureThread,
  onPullBackThread,
  onRenameThread,
  onOpenOverview,
  onOpenNewThread,
  t,
}) => {
  const [draft, setDraft] = useState('');
  const [resolvingApproval, setResolvingApproval] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [configuringModel, setConfiguringModel] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [portDetailsOpen, setPortDetailsOpen] = useState(false);
  const [pullBackOpen, setPullBackOpen] = useState(false);
  const [pullBackIncludeDirty, setPullBackIncludeDirty] = useState(true);
  const [pullBackCreateWorktree, setPullBackCreateWorktree] = useState(true);
  const [pullingBack, setPullingBack] = useState(false);
  const [pullBackSuccess, setPullBackSuccess] = useState<RemoteThreadPullBackResult | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const pullBackRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const prevThreadIdRef = useRef<string | null>(null);
  const prevFirstItemIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef<number>(0);

  const activeApprovalRecord = useMemo(() => {
    if (!activeThread) return null;
    if (activeThread.pendingApproval && typeof activeThread.pendingApproval === 'object') {
      return activeThread.pendingApproval;
    }
    const matched = pendingApprovals.find((entry) => entry.threadId === activeThread.id);
    return matched?.approval ?? null;
  }, [activeThread, pendingApprovals]);

  const approvalRequest = useMemo(
    () =>
      activeApprovalRecord && activeThread
        ? toApprovalRequest(
            activeApprovalRecord,
            t('approvalBannerTitle'),
            `${activeThread.id}-approval`
          )
        : null,
    [activeApprovalRecord, activeThread, t]
  );

  const availableModels = useMemo(
    () => extractProviderModelOptions(providerModels, activeThread?.provider),
    [activeThread?.provider, providerModels]
  );

  const activeModelLabel = useMemo(() => {
    const modelId = activeThread?.model?.trim();
    if (!modelId) return activeThread?.provider || t('composerModelDefault');
    const matched = availableModels.find((m) => m.id === modelId);
    return (matched?.label ?? modelId).replace(/^Claude /u, '');
  }, [activeThread?.model, activeThread?.provider, availableModels, t]);

  const rows = useMemo(
    () => groupRemoteTranscriptRows(Array.isArray(activeThread?.items) ? activeThread.items : []),
    [activeThread?.items]
  );

  useEffect(() => {
    if (!modelMenuOpen && !pullBackOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (modelMenuOpen && !modelMenuRef.current?.contains(target)) {
        setModelMenuOpen(false);
      }
      if (pullBackOpen && !pullBackRef.current?.contains(target)) {
        setPullBackOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setModelMenuOpen(false);
        setPullBackOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [modelMenuOpen, pullBackOpen]);

  useEffect(() => {
    setModelMenuOpen(false);
    setRenaming(false);
    setRenameDraft('');
    setPortDetailsOpen(false);
    setPullBackOpen(false);
    setPullBackSuccess(null);
  }, [activeThread?.id]);

  useEffect(() => {
    if (renaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renaming]);

  // Auto-resize composer textarea cleanly up to max height.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  // Preserve reading position when earlier messages prepend; auto-scroll on thread switch or live tail.
  const firstItemId =
    Array.isArray(activeThread?.items) && activeThread.items.length > 0
      ? activeThread.items[0].id
      : null;

  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;

    const currentThreadId = activeThread?.id ?? null;
    const threadChanged = currentThreadId !== prevThreadIdRef.current;
    const prependedEarlier =
      !threadChanged &&
      prevFirstItemIdRef.current !== null &&
      firstItemId !== null &&
      firstItemId !== prevFirstItemIdRef.current &&
      el.scrollHeight > prevScrollHeightRef.current;

    if (threadChanged) {
      el.scrollTop = el.scrollHeight;
    } else if (prependedEarlier) {
      el.scrollTop += el.scrollHeight - prevScrollHeightRef.current;
    } else {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom < 120) {
        el.scrollTop = el.scrollHeight;
      }
    }

    prevThreadIdRef.current = currentThreadId;
    prevFirstItemIdRef.current = firstItemId;
    prevScrollHeightRef.current = el.scrollHeight;
  }, [rows.length, streamingDelta, activeThread?.id, firstItemId]);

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
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleSubmit();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const handleApprovalDecision = async (decision: ApprovalDecision, requestId: string) => {
    if (!activeThread || resolvingApproval) return;
    setResolvingApproval(true);
    try {
      const hasExplicitId = Boolean(
        activeApprovalRecord &&
          (typeof activeApprovalRecord.id === 'string' ||
            typeof activeApprovalRecord.approvalId === 'string' ||
            typeof activeApprovalRecord.requestId === 'string')
      );
      await onResolveApproval(
        activeThread.id,
        toRemoteApprovalDecision(decision),
        hasExplicitId ? requestId : undefined
      );
    } finally {
      setResolvingApproval(false);
    }
  };

  const handleSelectModel = async (modelId: string) => {
    if (!onConfigureThread || !activeThread?.provider || configuringModel) return;
    setModelMenuOpen(false);
    if (modelId === activeThread.model) return;
    setConfiguringModel(true);
    try {
      await onConfigureThread({ provider: activeThread.provider, model: modelId });
    } finally {
      setConfiguringModel(false);
    }
  };

  const handleStartRename = () => {
    if (!activeThread || !onRenameThread) return;
    setRenameDraft(activeThread.title || activeThread.id);
    setRenaming(true);
  };

  const handleSubmitRename = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!activeThread || !onRenameThread || renamingBusy) return;
    const nextTitle = renameDraft.trim();
    if (!nextTitle || nextTitle === (activeThread.title || '').trim()) {
      setRenaming(false);
      return;
    }
    setRenamingBusy(true);
    try {
      const res = await onRenameThread(activeThread.id, nextTitle);
      if (res) {
        setRenaming(false);
      }
    } finally {
      setRenamingBusy(false);
    }
  };

  const handlePullBackSubmit = async () => {
    if (!onPullBackThread || pullingBack) return;
    setPullingBack(true);
    try {
      const res = await onPullBackThread({
        includeDirty: pullBackIncludeDirty,
        createWorktree: pullBackCreateWorktree,
      });
      if (res) {
        setPullBackSuccess(res);
        setPullBackOpen(false);
      }
    } finally {
      setPullingBack(false);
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
          <MessageSquare size={18} strokeWidth={1.6} aria-hidden="true" />
        </div>
        <div className="remote-ws__empty-subtitle">
          {t('threadEmptySelectionTitle')}
        </div>
        <div className="remote-ws__empty-desc">
          {t('threadEmptySelectionDesc')}
        </div>
        {(onOpenNewThread || onOpenOverview) && (
          <div className="remote-ws__empty-actions">
            {onOpenNewThread && (
              <button
                type="button"
                onClick={onOpenNewThread}
                data-testid="remote-thread-empty-new-btn"
                className="remote-ws__btn remote-ws__btn--tactile"
              >
                <Plus size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{t('threadEmptyStartNew')}</span>
              </button>
            )}
            {onOpenOverview && (
              <button
                type="button"
                onClick={onOpenOverview}
                data-testid="remote-thread-empty-overview-btn"
                className="remote-ws__btn"
              >
                <LayoutGrid size={13} strokeWidth={1.6} aria-hidden="true" />
                <span>{t('threadEmptyOpenOverview')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const items = Array.isArray(activeThread.items) ? activeThread.items : [];
  const hasStream = streamingDelta.length > 0;
  const hiddenItemsCount =
    typeof activeThread.totalItems === 'number' && activeThread.totalItems > items.length
      ? activeThread.totalItems - items.length
      : 0;
  const canSwitchModel = Boolean(onConfigureThread && availableModels.length > 0);
  const transfer = activeThread.remoteTransfer ?? null;
  const originOs = transfer?.originOs?.trim() || transfer?.portReport?.sourceOs?.trim() || '';
  const targetOs = transfer?.targetOs?.trim() || transfer?.portReport?.targetOs?.trim() || '';
  const deferredChecks = transfer?.portReport?.deferredChecks ?? [];
  const portWarnings = transfer?.portReport?.warnings ?? [];
  const hasPortNotes = deferredChecks.length > 0 || portWarnings.length > 0;

  return (
    <div data-testid="remote-thread-pane" className="remote-ws__pane">
      <div className="remote-ws__thread-bar">
        <div className="remote-ws__thread-bar-lead">
          {workspaceName && (
            <>
              <span className="remote-ws__thread-ws-crumb">
                <Folder size={12} strokeWidth={1.6} aria-hidden="true" />
                <span className="remote-ws__truncate">{workspaceName}</span>
              </span>
              <span className="remote-ws__thread-crumb-sep" aria-hidden="true">/</span>
            </>
          )}
          {renaming ? (
            <form
              onSubmit={(e) => void handleSubmitRename(e)}
              data-testid="remote-thread-rename-form"
              className="remote-ws__rename-form"
            >
              <input
                ref={renameInputRef}
                type="text"
                value={renameDraft}
                disabled={renamingBusy}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setRenaming(false);
                  }
                }}
                placeholder={t('renameThreadPlaceholder')}
                aria-label={t('renameThreadLabel')}
                data-testid="remote-thread-rename-input"
                className="remote-ws__rename-input"
              />
              <button
                type="submit"
                disabled={renamingBusy || !renameDraft.trim()}
                data-testid="remote-thread-rename-save"
                aria-label={t('renameThreadSave')}
                title={t('renameThreadSave')}
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
              >
                <Check size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={renamingBusy}
                onClick={() => setRenaming(false)}
                data-testid="remote-thread-rename-cancel"
                aria-label={t('renameThreadCancel')}
                title={t('renameThreadCancel')}
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <div className="remote-ws__thread-title-group">
              <span className="remote-ws__thread-bar-title">
                {activeThread.title || activeThread.id}
              </span>
              {onRenameThread && (
                <button
                  type="button"
                  onClick={handleStartRename}
                  data-testid="remote-thread-rename-btn"
                  aria-label={t('renameThreadLabel')}
                  title={t('renameThreadLabel')}
                  className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                >
                  <Pencil size={11} strokeWidth={1.6} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {transfer && originOs && (
            <span
              data-testid="remote-thread-provenance-badge"
              className="remote-ws__provenance-pill"
            >
              {targetOs
                ? t('threadPortedFromTo', { origin: originOs, target: targetOs })
                : t('threadPortedFrom', { origin: originOs })}
            </span>
          )}

          {hasPortNotes && (
            <button
              type="button"
              aria-expanded={portDetailsOpen}
              onClick={() => setPortDetailsOpen((prev) => !prev)}
              data-testid="remote-thread-port-details-toggle"
              className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
            >
              {portDetailsOpen ? (
                <ChevronDown size={11} aria-hidden="true" />
              ) : (
                <ChevronRight size={11} aria-hidden="true" />
              )}
              <span>{t('threadPortDetailsToggle')}</span>
              <span className="remote-ws__seg-count remote-ws__seg-count--amber">
                {deferredChecks.length + portWarnings.length}
              </span>
            </button>
          )}
        </div>
        <div className="remote-ws__thread-bar-trail">
          {isRunning && (
            <span
              data-testid="remote-thread-live-badge"
              className="remote-ws__live-indicator"
              role="status"
            >
              <AgentStatusIndicator status="running" size={12} />
              <span>{t('threadLiveBadge')}</span>
            </span>
          )}

          {onPullBackThread && (
            <div className="remote-ws__menu-anchor" ref={pullBackRef}>
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={pullBackOpen}
                onClick={() => setPullBackOpen((prev) => !prev)}
                data-testid="remote-thread-pull-back-btn"
                className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
              >
                <ArrowDownToLine size={12} strokeWidth={1.6} aria-hidden="true" />
                <span>{t('pullBackButton')}</span>
              </button>

              {pullBackOpen && (
                <div
                  role="dialog"
                  aria-label={t('pullBackTitle')}
                  data-testid="remote-thread-pull-back-popover"
                  className="remote-ws__popover-menu remote-ws__popover-menu--right remote-ws__pull-back-popover"
                >
                  <div className="remote-ws__popover-head">{t('pullBackTitle')}</div>

                  <label className="remote-ws__popover-check-row">
                    <input
                      type="checkbox"
                      checked={pullBackIncludeDirty}
                      onChange={(e) => setPullBackIncludeDirty(e.target.checked)}
                      data-testid="pull-back-include-dirty"
                    />
                    <span>{t('pullBackIncludeDirty')}</span>
                  </label>

                  <label className="remote-ws__popover-check-row">
                    <input
                      type="checkbox"
                      checked={pullBackCreateWorktree}
                      onChange={(e) => setPullBackCreateWorktree(e.target.checked)}
                      data-testid="pull-back-create-worktree"
                    />
                    <span>{t('pullBackCreateWorktree')}</span>
                  </label>

                  <div className="remote-ws__popover-actions">
                    <button
                      type="button"
                      disabled={pullingBack}
                      onClick={() => setPullBackOpen(false)}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      {t('newThreadCancel')}
                    </button>
                    <button
                      type="button"
                      disabled={pullingBack}
                      onClick={() => void handlePullBackSubmit()}
                      data-testid="pull-back-confirm-btn"
                      className="remote-ws__btn remote-ws__btn--sm remote-ws__btn--primary"
                    >
                      {pullingBack ? t('pullBackWorking') : t('pullBackConfirm')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {hasPortNotes && portDetailsOpen && (
        <div
          data-testid="remote-thread-port-details"
          className="remote-ws__port-details"
        >
          {deferredChecks.length > 0 && (
            <div className="remote-ws__port-details-section">
              <strong className="remote-ws__port-details-heading">
                {t('threadPortDeferredChecksTitle')}
              </strong>
              <ul className="remote-ws__port-details-list">
                {deferredChecks.map((item, idx) => (
                  <li key={`deferred-${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {portWarnings.length > 0 && (
            <div className="remote-ws__port-details-section">
              <strong className="remote-ws__port-details-heading">
                {t('threadPortWarningsTitle')}
              </strong>
              <ul className="remote-ws__port-details-list">
                {portWarnings.map((item, idx) => (
                  <li key={`warn-${idx}`}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {pullBackSuccess && (
        <div
          role="status"
          data-testid="remote-thread-pull-back-success"
          className="remote-ws__pull-back-banner"
        >
          <span>
            {pullBackSuccess.worktreeBranch
              ? t('pullBackSuccessBranch', { branch: pullBackSuccess.worktreeBranch })
              : t('pullBackSuccess')}
          </span>
          <button
            type="button"
            onClick={() => setPullBackSuccess(null)}
            aria-label={t('dismissError')}
            className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      <div
        ref={transcriptRef}
        data-testid="remote-thread-transcript"
        className="remote-ws__transcript scroll-quiet"
      >
        <div className="remote-ws__transcript-col">
          {activeThread.truncated && onLoadEarlierMessages && (
            <div className="remote-ws__earlier-wrap">
              <button
                type="button"
                disabled={loadingOlder}
                onClick={() => void onLoadEarlierMessages()}
                data-testid="remote-thread-load-earlier"
                className="remote-ws__earlier-btn"
              >
                <History size={13} strokeWidth={1.6} aria-hidden="true" />
                <span>
                  {loadingOlder
                    ? t('loadingEarlierMessages')
                    : hiddenItemsCount > 0
                      ? t('loadEarlierMessagesCount', { count: hiddenItemsCount })
                      : t('loadEarlierMessages')}
                </span>
              </button>
            </div>
          )}

          {rows.length === 0 && !hasStream ? (
            <div className="remote-ws__transcript-empty">
              {t('threadEmptyTranscript')}
            </div>
          ) : (
            rows.map((row, rowIndex) => {
              const isLastRow = rowIndex === rows.length - 1;
              if (row.kind === 'work') {
                return (
                  <div
                    key={row.id}
                    data-testid={`remote-thread-work-${row.items[0].id}`}
                    className="remote-ws__work-wrap"
                  >
                    <ChatWorkGroup
                      items={row.items}
                      running={Boolean(isRunning && isLastRow && !hasStream)}
                    />
                  </div>
                );
              }

              const { item } = row;
              if (item.kind === 'user') {
                return <RemoteUserMessage key={item.id} item={item} t={t} />;
              }

              if (item.kind === 'reasoning') {
                return <RemoteReasoningRow key={item.id} item={item} t={t} />;
              }

              if (item.kind === 'error') {
                return (
                  <div
                    key={item.id}
                    role="alert"
                    data-testid={`remote-thread-item-${item.id}`}
                    data-kind="error"
                    className="chat-error-row"
                  >
                    <AlertTriangle size={14} aria-hidden="true" />
                    <div className="remote-ws__error-body">
                      {item.title && <strong>{item.title}</strong>}
                      {item.text && <p>{item.text}</p>}
                    </div>
                  </div>
                );
              }

              if (item.kind === 'note') {
                return (
                  <p
                    key={item.id}
                    data-testid={`remote-thread-item-${item.id}`}
                    data-kind="note"
                    className="chat-note-row"
                  >
                    {item.text}
                  </p>
                );
              }

              return (
                <div
                  key={item.id}
                  data-testid={`remote-thread-item-${item.id}`}
                  data-kind="assistant"
                  className="chat-assistant-row remote-ws__assistant-row"
                >
                  {item.text ? <MarkdownMessage text={item.text} /> : null}
                </div>
              );
            })
          )}

          {hasStream && (
            <div
              data-testid="remote-thread-streaming-delta"
              className="chat-assistant-row remote-ws__assistant-row remote-ws__assistant-row--streaming"
            >
              <MarkdownMessage text={streamingDelta} />
            </div>
          )}

          {(isRunning || hasStream) && !approvalRequest && (
            <div className="remote-ws__working-row" role="status">
              <AgentStatusIndicator status="running" size={13} />
              <span>{t('streamingIndicator')}</span>
            </div>
          )}
        </div>
      </div>

      <div className="remote-ws__composer-dock">
        {approvalRequest && (
          <div
            data-testid="remote-thread-inline-approval"
            className="remote-ws__inline-approval-slot"
          >
            <ChatApprovalCard
              approval={approvalRequest}
              variant="docked"
              busy={resolvingApproval}
              onDecision={(decision, requestId) =>
                void handleApprovalDecision(decision, requestId)
              }
            />
          </div>
        )}

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="remote-ws__composer-card"
        >
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('composerPlaceholder')}
            aria-label={t('composerPlaceholder')}
            data-testid="remote-thread-composer"
            rows={1}
            className="remote-ws__composer-input"
          />

          <div className="remote-ws__composer-footer">
            <div className="remote-ws__composer-controls">
              {(activeThread.provider || availableModels.length > 0) && (
                <div className="remote-ws__menu-anchor" ref={modelMenuRef}>
                  <button
                    type="button"
                    disabled={!canSwitchModel || configuringModel}
                    aria-haspopup={canSwitchModel ? 'menu' : undefined}
                    aria-expanded={canSwitchModel ? modelMenuOpen : undefined}
                    onClick={() => setModelMenuOpen((prev) => !prev)}
                    data-testid="remote-composer-model-btn"
                    className="remote-ws__composer-model-btn"
                  >
                    {activeThread.provider && (
                      <BrandLogo engine={activeThread.provider} size={13} />
                    )}
                    <span className="remote-ws__truncate">{activeModelLabel}</span>
                    {canSwitchModel && (
                      <ChevronDown size={11} aria-hidden="true" />
                    )}
                  </button>

                  {modelMenuOpen && availableModels.length > 0 && (
                    <div
                      role="menu"
                      aria-label={t('composerModelLabel')}
                      data-testid="remote-composer-model-menu"
                      className="remote-ws__popover-menu remote-ws__popover-menu--up"
                    >
                      {availableModels.map((model) => {
                        const selected = model.id === activeThread.model;
                        return (
                          <button
                            key={model.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            onClick={() => void handleSelectModel(model.id)}
                            data-testid={`remote-composer-model-option-${model.id}`}
                            className={
                              selected
                                ? 'remote-ws__popover-item is-selected'
                                : 'remote-ws__popover-item'
                            }
                          >
                            <span className="remote-ws__truncate">{model.label}</span>
                            {selected && (
                              <Check size={12} aria-hidden="true" className="remote-ws__popover-check" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <span className="remote-ws__composer-hint">
                {t('composerSendHint')}
              </span>
            </div>

            <div className="remote-ws__composer-actions">
              {isRunning && (
                <button
                  type="button"
                  onClick={() => void onCancelActiveRun()}
                  data-testid="remote-thread-stop-btn"
                  aria-label={t('composerStop')}
                  title={t('composerStop')}
                  className="remote-ws__composer-stop"
                >
                  <Square size={12} fill="currentColor" aria-hidden="true" />
                </button>
              )}

              <button
                type="submit"
                disabled={!draft.trim() || sending}
                data-testid="remote-thread-send-btn"
                aria-label={sending ? t('composerSending') : t('composerSend')}
                title={sending ? t('composerSending') : t('composerSend')}
                className="remote-ws__composer-send"
              >
                <ArrowUp size={15} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
