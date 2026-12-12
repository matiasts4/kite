import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  FileCode2,
  GitBranch,
  GitCompareArrows,
  Inbox,
  MessageSquare,
  MessagesSquare,
  MoreHorizontal,
  Plus,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import {
  answerAgentWorkItem,
  createAgentWorkItem,
  deleteAgentWorkItem,
  isSensitiveApprovalItem,
  isVersionConflictError,
  listAgentWorkItems,
  updateAgentWorkItem,
  type AgentItemsRailSummary,
  type AgentWorkItem,
  type AgentWorkItemStatus,
} from '../../../lib/ipc/agentItems';
import { translate, useMessages, type MessageParams } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import './agent-items.css';

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;
type TranslateFn = (key: AgentControlPanelMessageKey, params?: MessageParams) => string;

function formatGateLabel(gateKind: string | null | undefined, t: TranslateFn): string {
  if (gateKind === 'live_tool_approval') return t('gateLiveTool');
  if (gateKind === 'worktree_merge_approval') return t('gateWorktreeMerge');
  if (gateKind === 'commit_approval') return t('gateCommit');
  if (gateKind === 'campaign_launch_approval') return t('gateCampaignLaunch');
  return gateKind ? gateKind.replace(/_/g, ' ') : t('gateSensitiveFallback');
}

function isDenyOption(optionId: string): boolean {
  const lower = optionId.toLowerCase();
  return (
    lower === 'deny' ||
    lower === 'deny_and_stop' ||
    lower === 'discard' ||
    lower.startsWith('deny')
  );
}

export type ItemsFilterTab = 'needs_you' | 'active' | 'waiting' | 'done';

export interface AgentItemsPanelProps {
  agentId: string;
  embedded?: boolean;
  initialFilter?: ItemsFilterTab;
  filterRequest?: { filter: ItemsFilterTab; seq: number } | null;
  onOpenThread?: (threadId: string) => void;
  onSummaryChange?: (summary: AgentItemsRailSummary) => void;
  onActiveApprovalRequestIdsChange?: (approvalRequestIds: string[]) => void;
  onSelectItem?: (item: AgentWorkItem) => void;
}

const STATUS_LABEL_KEYS: Record<AgentWorkItemStatus, AgentControlPanelMessageKey> = {
  planned: 'statusPlanned',
  working: 'statusWorking',
  waiting: 'statusWaiting',
  needs_you: 'statusNeedsYou',
  done: 'statusDone',
  canceled: 'statusCanceled',
};

const CREATE_STATUS_IDS: ReadonlyArray<AgentWorkItemStatus> = [
  'planned',
  'working',
  'waiting',
  'needs_you',
];

const STATUS_ORDER: AgentWorkItemStatus[] = [
  'planned',
  'working',
  'waiting',
  'needs_you',
  'done',
  'canceled',
];

function formatItemError(err: unknown, t: TranslateFn): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return t('itemsUnexpectedError');
}

function formatUpdatedAt(ts: number, t: TranslateFn): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t('timeJustNow');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('timeMinutesAgo', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('timeHoursAgo', { count: diffHr });
  const diffDays = Math.floor(diffHr / 24);
  return t('timeDaysAgo', { count: diffDays });
}

export const AgentItemsPanel: React.FC<AgentItemsPanelProps> = ({
  agentId,
  embedded = false,
  initialFilter = 'active',
  filterRequest = null,
  onOpenThread,
  onSummaryChange,
  onActiveApprovalRequestIdsChange,
  onSelectItem,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const createStatusRows = useMemo<SelectMenuRow[]>(
    () =>
      CREATE_STATUS_IDS.map((id) => ({
        id,
        title: t(STATUS_LABEL_KEYS[id]),
      })),
    [t],
  );
  const [items, setItems] = useState<AgentWorkItem[]>([]);
  const [filter, setFilter] = useState<ItemsFilterTab>(initialFilter);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState<boolean>(false);
  const [newTitle, setNewTitle] = useState<string>('');
  const [newDescription, setNewDescription] = useState<string>('');
  const [newStatus, setNewStatus] = useState<AgentWorkItemStatus>('planned');
  const [newQuestion, setNewQuestion] = useState<string>('');
  const [creating, setCreating] = useState<boolean>(false);

  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [openReplyIds, setOpenReplyIds] = useState<Record<string, boolean>>({});
  const [openMenuItemId, setOpenMenuItemId] = useState<string | null>(null);
  const openMenuRef = useRef<HTMLDivElement | null>(null);
  const openMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [resumeNotice, setResumeNotice] = useState<{
    message: string;
    threadId: string | null;
  } | null>(null);

  useEffect(() => {
    if (filterRequest?.filter) {
      setFilter(filterRequest.filter);
    }
  }, [filterRequest?.filter, filterRequest?.seq]);

  useEffect(() => {
    if (!openMenuItemId) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (openMenuRef.current && !openMenuRef.current.contains(ev.target as Node)) {
        setOpenMenuItemId(null);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setOpenMenuItemId(null);
        openMenuTriggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuItemId]);

  const loadItems = useCallback(
    async (preserveError = false, silent = false) => {
      if (!agentId) return;
      if (!silent) {
        setLoading(true);
      }
      if (!preserveError) {
        setError(null);
      }
      try {
        const res = await listAgentWorkItems(agentId);
        setItems(Array.isArray(res?.items) ? res.items : []);
        if (res?.summary && onSummaryChange) {
          onSummaryChange(res.summary);
        }
      } catch (err: unknown) {
        console.warn('[AgentItemsPanel] Failed to load work items:', err);
        const msg = formatItemError(err, (k, p) => translate(agentControlPanelMessages, k, p));
        setError(translate(agentControlPanelMessages, 'itemsLoadError', { error: msg }));
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [agentId, onSummaryChange],
  );

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    if (!agentId) return;
    const onItemsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadItems(true, true);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (!target || target === agentId) {
        void loadItems(true, true);
      }
    };
    const onWindowFocus = () => {
      void loadItems(true, true);
    };
    window.addEventListener('kite:agent-items-changed', onItemsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('kite:agent-items-changed', onItemsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [agentId, loadItems]);

  useEffect(() => {
    if (!onActiveApprovalRequestIdsChange) return;
    const now = Date.now();
    const activeIds = Array.from(
      new Set(
        items
          .filter(
            (item) =>
              item.status === 'needs_you' &&
              !(item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now) &&
              Boolean(item.approvalRequestId),
          )
          .map((item) => item.approvalRequestId as string),
      ),
    );
    onActiveApprovalRequestIdsChange(activeIds);
  }, [items, onActiveApprovalRequestIdsChange]);

  const counts = useMemo(() => {
    const now = Date.now();
    let needsYou = 0;
    let sensitive = 0;
    let active = 0;
    let waiting = 0;
    let done = 0;
    for (const item of items) {
      if (item.status === 'needs_you') {
        const snoozed = item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now;
        if (!snoozed) {
          needsYou += 1;
          if (isSensitiveApprovalItem(item)) sensitive += 1;
        }
        active += 1;
      } else if (item.status === 'working' || item.status === 'planned') {
        active += 1;
      } else if (item.status === 'waiting') {
        waiting += 1;
        active += 1;
      } else if (item.status === 'done' || item.status === 'canceled') {
        done += 1;
      }
    }
    return { needsYou, sensitive, active, waiting, done };
  }, [items]);

  const filteredItems = useMemo(() => {
    const now = Date.now();
    const filtered = items.filter((item) => {
      if (filter === 'needs_you') {
        return (
          item.status === 'needs_you' &&
          !(item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now)
        );
      }
      if (filter === 'active') {
        return (
          item.status === 'needs_you' ||
          item.status === 'working' ||
          item.status === 'waiting' ||
          item.status === 'planned'
        );
      }
      if (filter === 'waiting') {
        return item.status === 'waiting';
      }
      return item.status === 'done' || item.status === 'canceled';
    });
    return filtered.slice().sort((a, b) => {
      const aSens = a.status === 'needs_you' && isSensitiveApprovalItem(a) ? 2 : a.status === 'needs_you' ? 1 : 0;
      const bSens = b.status === 'needs_you' && isSensitiveApprovalItem(b) ? 2 : b.status === 'needs_you' ? 1 : 0;
      if (bSens !== aSens) return bSens - aSens;
      return (b.updatedAtUnixMs ?? 0) - (a.updatedAtUnixMs ?? 0);
    });
  }, [items, filter]);

  const replaceItem = (updated: AgentWorkItem, summary?: AgentItemsRailSummary) => {
    setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
    if (summary && onSummaryChange) {
      onSummaryChange(summary);
    }
  };

  const handleMutationError = async (err: unknown, actionLabel: string) => {
    console.warn(`[AgentItemsPanel] ${actionLabel} failed:`, err);
    if (isVersionConflictError(err)) {
      setError(t('itemsVersionConflictError'));
      await loadItems(true);
      return;
    }
    setError(t('itemsActionError', { action: actionLabel, error: formatItemError(err, t) }));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await createAgentWorkItem({
        agentId,
        title,
        description: newDescription.trim() || null,
        status: newStatus,
        question: newStatus === 'needs_you' ? newQuestion.trim() || null : null,
      });
      if (res?.item) {
        setItems((prev) => [res.item, ...prev]);
      }
      if (res?.summary && onSummaryChange) {
        onSummaryChange(res.summary);
      }
      setNewTitle('');
      setNewDescription('');
      setNewQuestion('');
      setNewStatus('planned');
      setShowCreate(false);
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionCreate'));
    } finally {
      setCreating(false);
    }
  };

  const handleQuickReply = async (item: AgentWorkItem, optionId: string) => {
    if (busyId) return;
    setBusyId(item.id);
    setError(null);
    try {
      const res = await answerAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        optionId,
      });
      if (res?.item) {
        replaceItem(res.item, res.summary);
      }
      const answerRes = res as
        | (typeof res & { dispatched?: boolean; resumedThreadId?: string | null })
        | undefined;
      if (answerRes?.dispatched) {
        setResumeNotice({
          message: t('itemsResumeNotice'),
          threadId: answerRes.resumedThreadId ?? item.linkedThreadId ?? null,
        });
      }
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionSubmitDecision'));
    } finally {
      setBusyId(null);
    }
  };

  const handleCustomReply = async (item: AgentWorkItem) => {
    const answer = (replyDrafts[item.id] ?? '').trim();
    if (!answer || busyId) return;
    setBusyId(item.id);
    setError(null);
    try {
      const res = await answerAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        answer,
      });
      if (res?.item) {
        replaceItem(res.item, res.summary);
        setReplyDrafts((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setOpenReplyIds((prev) => ({ ...prev, [item.id]: false }));
      }
      const answerRes = res as
        | (typeof res & { dispatched?: boolean; resumedThreadId?: string | null })
        | undefined;
      if (answerRes?.dispatched) {
        setResumeNotice({
          message: t('itemsResumeNotice'),
          threadId: answerRes.resumedThreadId ?? item.linkedThreadId ?? null,
        });
      }
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionSubmitReply'));
    } finally {
      setBusyId(null);
    }
  };

  const handleSnooze = async (item: AgentWorkItem, durationMs: number) => {
    if (busyId) return;
    setOpenMenuItemId(null);
    setBusyId(item.id);
    setError(null);
    try {
      const res = await updateAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        snoozeUntilUnixMs: Date.now() + durationMs,
      });
      if (res?.item) {
        replaceItem(res.item, res.summary);
      }
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionSnooze'));
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (item: AgentWorkItem, status: AgentWorkItemStatus) => {
    if (busyId || item.status === status) return;
    setOpenMenuItemId(null);
    setBusyId(item.id);
    setError(null);
    try {
      const res = await updateAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        status,
      });
      if (res?.item) {
        replaceItem(res.item, res.summary);
      }
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionUpdateStatus'));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: AgentWorkItem) => {
    if (busyId) return;
    setOpenMenuItemId(null);
    setBusyId(item.id);
    setError(null);
    try {
      const res = await deleteAgentWorkItem(agentId, item.id);
      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      if (res?.summary && onSummaryChange) {
        onSummaryChange(res.summary);
      }
    } catch (err: unknown) {
      await handleMutationError(err, t('itemsActionDelete'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={`agent-items${embedded ? ' agent-items--embedded' : ''}`}>
      {!embedded ? (
        <div className="agent-items__header">
          <div className="agent-items__heading">
            <div className="agent-items__title-row">
              <h2 className="agent-items__title">{t('itemsHeaderTitle')}</h2>
              {counts.needsYou > 0 ? (
                <span
                  className={`agent-items__count${counts.sensitive > 0 ? ' agent-items__count--sensitive' : ''}`}
                >
                  {t('itemsHeaderPendingCount', { count: counts.needsYou })}
                </span>
              ) : null}
            </div>
            <p className="agent-items__subtitle">
              {t('itemsHeaderSubtitle')}
            </p>
          </div>

          <div className="agent-items__header-actions">
            <button
              type="button"
              className="agent-items__btn"
              onClick={() => setShowCreate((prev) => !prev)}
            >
              {showCreate ? <X size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}
              <span>{showCreate ? t('itemsCancel') : t('itemsNewItem')}</span>
            </button>
          </div>
        </div>
      ) : null}

      <div className="agent-items__toolbar">
        <div className="agent-items__filters" role="tablist" aria-label={t('itemsFiltersAriaLabel')}>
          {(
            [
              { id: 'needs_you', label: t('itemsFilterNeedsYou'), count: counts.needsYou, urgent: counts.needsYou > 0 },
              { id: 'active', label: t('itemsFilterActive'), count: counts.active, urgent: false },
              { id: 'waiting', label: t('itemsFilterWaiting'), count: counts.waiting, urgent: false },
              { id: 'done', label: t('itemsFilterDone'), count: counts.done, urgent: false },
            ] as Array<{ id: ItemsFilterTab; label: string; count: number; urgent: boolean }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={filter === tab.id}
              className={`agent-items__filter${filter === tab.id ? ' agent-items__filter--active' : ''}`}
              onClick={() => setFilter(tab.id)}
            >
              <span className="agent-items__filter-label">{tab.label}</span>
              {tab.count > 0 || !embedded ? (
                <span
                  className={`agent-items__filter-badge${
                    tab.urgent ? ' agent-items__filter-badge--urgent' : ''
                  }`}
                >
                  {tab.count}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {embedded ? (
          <button
            type="button"
            className={`agent-items__add-icon-btn${showCreate ? ' agent-items__add-icon-btn--active' : ''}`}
            aria-label={showCreate ? t('itemsCancel') : t('itemsNewItem')}
            title={showCreate ? t('itemsCancelNewItemTitle') : t('itemsNewItem')}
            onClick={() => setShowCreate((prev) => !prev)}
          >
            {showCreate ? <X size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
          </button>
        ) : null}
      </div>

      {showCreate ? (
        <form className="agent-items__create-form" onSubmit={(e) => void handleCreate(e)}>
          <div className="agent-items__create-row">
            <input
              type="text"
              className="agent-items__input agent-items__input--grow"
              placeholder={t('itemsCreateTitlePlaceholder')}
              aria-label={t('itemsCreateTitleAriaLabel')}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <SelectMenu
              label={t('itemsCreateInitialStatusLabel')}
              variant="toolbar"
              value={newStatus}
              rows={createStatusRows}
              onSelect={(id) => setNewStatus(id as AgentWorkItemStatus)}
            />
          </div>
          <input
            type="text"
            className="agent-items__input"
            placeholder={t('itemsCreateDescPlaceholder')}
            aria-label={t('itemsCreateDescAriaLabel')}
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
          />
          {newStatus === 'needs_you' ? (
            <input
              type="text"
              className="agent-items__input"
              placeholder={t('itemsCreateQuestionPlaceholder')}
              aria-label={t('itemsCreateQuestionAriaLabel')}
              value={newQuestion}
              onChange={(e) => setNewQuestion(e.target.value)}
            />
          ) : null}
          <div className="agent-items__create-row">
            <button
              type="submit"
              className="agent-items__btn agent-items__btn--primary"
              disabled={!newTitle.trim() || creating}
            >
              {creating ? t('itemsCreating') : t('itemsCreateSubmit')}
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <div className="agent-items__error" role="alert">
          {error}
        </div>
      ) : null}

      {resumeNotice ? (
        <div className="agent-items__notice" role="status">
          <span>{resumeNotice.message}</span>
          {resumeNotice.threadId && onOpenThread ? (
            <button
              type="button"
              className="agent-items__btn"
              onClick={() => onOpenThread(resumeNotice.threadId!)}
            >
              {t('itemsOpenThread')}
            </button>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="agent-items__empty">
          <strong>{t('itemsLoading')}</strong>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="agent-items__empty">
          <span className="agent-items__empty-icon" aria-hidden="true">
            {filter === 'needs_you' || filter === 'done' ? (
              <CheckCircle2 size={16} strokeWidth={1.8} />
            ) : (
              <Inbox size={16} strokeWidth={1.8} />
            )}
          </span>
          <strong>
            {filter === 'needs_you'
              ? t('itemsEmptyNeedsYouTitle')
              : filter === 'waiting'
                ? t('itemsEmptyWaitingTitle')
                : filter === 'done'
                  ? t('itemsEmptyDoneTitle')
                  : t('itemsEmptyActiveTitle')}
          </strong>
          <span>
            {filter === 'needs_you'
              ? t('itemsEmptyNeedsYouDesc')
              : filter === 'waiting'
                ? t('itemsEmptyWaitingDesc')
                : filter === 'done'
                  ? t('itemsEmptyDoneDesc')
                  : t('itemsEmptyActiveDesc')}
          </span>
        </div>
      ) : (
        <div className="agent-items__list">
          {filteredItems.map((item) => {
            const isNeedsYou = item.status === 'needs_you';
            const isSensitive = isSensitiveApprovalItem(item);
            const sensitiveModules = (item.sensitiveModules ?? []).filter(Boolean);
            const targetPaths = (item.targetPaths ?? []).filter(Boolean);
            const isBusy = busyId === item.id;
            const statusLabelKey = STATUS_LABEL_KEYS[item.status as AgentWorkItemStatus];
            const statusLabel = statusLabelKey ? t(statusLabelKey) : item.status;
            const isReplyOpen = Boolean(openReplyIds[item.id] || (replyDrafts[item.id] ?? '').length > 0);
            const isMenuOpen = openMenuItemId === item.id;

            return (
              <article
                key={item.id}
                data-testid={`agent-work-item-${item.id}`}
                className={`agent-items__card agent-items__card--status-${item.status}${
                  isNeedsYou ? ' agent-items__card--needs-you' : ''
                }${isSensitive ? ' agent-items__card--sensitive' : ''}${
                  onSelectItem ? ' agent-items__card--clickable' : ''
                }`}
                onClick={onSelectItem ? () => onSelectItem(item) : undefined}
              >
                <div className="agent-items__card-head">
                  <div className="agent-items__card-title-group">
                    <div className="agent-items__badge-row">
                      {isSensitive ? (
                        <span className="agent-items__gate-pill">
                          <ShieldAlert size={11} aria-hidden="true" />
                          <span>{formatGateLabel(item.gateKind, t)}</span>
                        </span>
                      ) : isNeedsYou ? (
                        <span className="agent-items__status-pill agent-items__status-pill--needs_you">
                          <AlertCircle size={11} aria-hidden="true" />
                          <span>{statusLabel}</span>
                        </span>
                      ) : (
                        <span
                          className={`agent-items__status-pill agent-items__status-pill--${item.status}`}
                        >
                          {statusLabel}
                        </span>
                      )}
                      {sensitiveModules.map((mod) => (
                        <span key={mod} className="agent-items__module-pill">
                          {t('sensitiveModuleTag', { module: mod })}
                        </span>
                      ))}
                    </div>
                    <h3 className="agent-items__card-title">{item.title}</h3>
                    {item.description ? (
                      <p className="agent-items__card-desc">{item.description}</p>
                    ) : null}
                  </div>
                </div>

                {isSensitive &&
                (targetPaths.length > 0 ||
                  item.commandPreview ||
                  item.diffStat ||
                  item.worktreeBranch) ? (
                  <div className="agent-items__gate-preview">
                    {targetPaths.length > 0 ? (
                      <div className="agent-items__gate-line">
                        <FileCode2 size={12} aria-hidden="true" className="agent-items__gate-icon" />
                        <code>
                          {targetPaths.slice(0, 4).join(', ')}
                          {targetPaths.length > 4 ? ` (+${targetPaths.length - 4})` : ''}
                        </code>
                      </div>
                    ) : null}
                    {item.commandPreview ? (
                      <div className="agent-items__gate-line">
                        <Terminal size={12} aria-hidden="true" className="agent-items__gate-icon" />
                        <code>{item.commandPreview}</code>
                      </div>
                    ) : null}
                    {item.diffStat ? (
                      <div className="agent-items__gate-line">
                        <GitCompareArrows size={12} aria-hidden="true" className="agent-items__gate-icon" />
                        <span>{item.diffStat}</span>
                      </div>
                    ) : null}
                    {item.worktreeBranch ? (
                      <div className="agent-items__gate-line">
                        <GitBranch size={12} aria-hidden="true" className="agent-items__gate-icon" />
                        <code>{item.worktreeBranch}</code>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isNeedsYou ? (
                  <div className="agent-items__decision-box">
                    {item.question ? (
                      <p className="agent-items__question">{item.question}</p>
                    ) : null}
                    {item.options && item.options.length > 0 ? (
                      <div className="agent-items__options">
                        {item.options.map((opt) => {
                          const isDeny = isSensitive && isDenyOption(opt.id);
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={isBusy}
                              className={`agent-items__option-pill${
                                isDeny
                                  ? ' agent-items__option-pill--danger'
                                  : opt.recommended
                                    ? ' agent-items__option-pill--recommended'
                                    : ''
                              }`}
                              title={opt.description ?? undefined}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleQuickReply(item, opt.id);
                              }}
                            >
                              <span className="agent-items__option-label">{opt.label}</span>
                              {opt.recommended ? (
                                <span className="agent-items__option-tag">
                                  {t('recommendedTag')}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    {!isSensitive ? (
                      isReplyOpen ? (
                        <div
                          className="agent-items__reply-row"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="text"
                            className="agent-items__input agent-items__input--grow"
                            placeholder={t('itemsCustomReplyPlaceholder')}
                            aria-label={t('itemsCustomReplyAriaLabel', { title: item.title })}
                            value={replyDrafts[item.id] ?? ''}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({
                                ...prev,
                                [item.id]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && (replyDrafts[item.id] ?? '').trim()) {
                                e.preventDefault();
                                void handleCustomReply(item);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="agent-items__btn agent-items__btn--primary"
                            disabled={isBusy || !(replyDrafts[item.id] ?? '').trim()}
                            onClick={() => void handleCustomReply(item)}
                          >
                            {t('itemsReplyButton')}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="agent-items__reply-toggle"
                          data-testid={`agent-item-custom-reply-toggle-${item.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenReplyIds((prev) => ({ ...prev, [item.id]: true }));
                          }}
                        >
                          <MessageSquare size={12} aria-hidden="true" />
                          <span>{t('itemsWriteCustomReply')}</span>
                        </button>
                      )
                    ) : null}
                  </div>
                ) : null}

                {item.waitNote ? (
                  <p className="agent-items__wait-note">
                    {t('itemsWaitingOn', { note: item.waitNote })}
                  </p>
                ) : null}

                {item.answer ? (
                  <p className="agent-items__answer-note">
                    {t('itemsDecisionAnswer', { answer: item.answer })}
                  </p>
                ) : null}

                <div className="agent-items__card-footer">
                  <div
                    className="agent-items__card-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {onSelectItem ? (
                      <button
                        type="button"
                        className="agent-items__btn agent-items__btn--ghost"
                        onClick={() => onSelectItem(item)}
                      >
                        {t('itemsDetails')}
                      </button>
                    ) : null}

                    {item.linkedCampaignId ? (
                      <button
                        type="button"
                        className="agent-items__btn agent-items__btn--ghost"
                        data-testid={`open-linked-campaign-${item.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          window.dispatchEvent(
                            new CustomEvent('kite:open-campaigns', {
                              detail: { campaignId: item.linkedCampaignId },
                            }),
                          );
                        }}
                      >
                        <Sparkles size={12} aria-hidden="true" />
                        <span>{t('openInCampaigns')}</span>
                      </button>
                    ) : null}

                    {item.linkedThreadId && (isSensitive || onOpenThread) ? (
                      <button
                        type="button"
                        className="agent-items__btn agent-items__btn--ghost"
                        onClick={() => {
                          if (onOpenThread) {
                            onOpenThread(item.linkedThreadId!);
                          } else {
                            window.dispatchEvent(
                              new CustomEvent('kite:select-thread', {
                                detail: { threadId: item.linkedThreadId!, mode: 'chat' },
                              }),
                            );
                          }
                        }}
                      >
                        <MessagesSquare size={12} aria-hidden="true" />
                        <span>
                          {isSensitive ? t('itemsInspectThread') : t('itemsJumpToThread')}
                        </span>
                      </button>
                    ) : null}
                  </div>

                  <div
                    className="agent-items__footer-right"
                    ref={isMenuOpen ? openMenuRef : undefined}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="agent-items__time">
                      {formatUpdatedAt(item.updatedAtUnixMs, t)}
                    </span>

                    <button
                      ref={isMenuOpen ? openMenuTriggerRef : undefined}
                      type="button"
                      className="agent-items__more-btn"
                      aria-label={t('itemsMoreActionsAriaLabel', { title: item.title })}
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      data-testid={`agent-item-more-${item.id}`}
                      disabled={isBusy}
                      onClick={() =>
                        setOpenMenuItemId((prev) => (prev === item.id ? null : item.id))
                      }
                    >
                      <MoreHorizontal size={13} aria-hidden="true" />
                    </button>

                    {isMenuOpen ? (
                      <div
                        className="agent-items__overflow-menu"
                        role="menu"
                        aria-label={t('itemsActionsMenuAriaLabel', { title: item.title })}
                        data-testid={`agent-item-menu-${item.id}`}
                      >
                        <div
                          className="agent-items__overflow-group"
                          role="group"
                          aria-label={t('itemsMenuStatusLabel')}
                        >
                          <span className="agent-items__overflow-label">
                            {t('itemsMenuStatusLabel')}
                          </span>
                          {STATUS_ORDER.map((statusOption) => {
                            const selected = item.status === statusOption;
                            return (
                              <button
                                key={statusOption}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selected}
                                className={`agent-items__overflow-item${
                                  selected ? ' agent-items__overflow-item--checked' : ''
                                }`}
                                disabled={isBusy}
                                onClick={() => void handleStatusChange(item, statusOption)}
                              >
                                <span className="agent-items__overflow-check" aria-hidden="true">
                                  {selected ? <Check size={12} /> : null}
                                </span>
                                <span>{t(STATUS_LABEL_KEYS[statusOption])}</span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="agent-items__overflow-divider" role="separator" />

                        {isNeedsYou ? (
                          <>
                            <button
                              type="button"
                              role="menuitem"
                              className="agent-items__overflow-item"
                              disabled={isBusy}
                              onClick={() => void handleSnooze(item, 3_600_000)}
                            >
                              <Clock size={12} aria-hidden="true" />
                              <span>{t('itemsSnooze1h')}</span>
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="agent-items__overflow-item"
                              disabled={isBusy}
                              onClick={() => void handleSnooze(item, 86_400_000)}
                            >
                              <Clock size={12} aria-hidden="true" />
                              <span>{t('itemsSnooze1d')}</span>
                            </button>
                          </>
                        ) : null}

                        <button
                          type="button"
                          role="menuitem"
                          className="agent-items__overflow-item agent-items__overflow-item--danger"
                          disabled={isBusy}
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          <span>{t('itemsDelete')}</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AgentItemsPanel;
