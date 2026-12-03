import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import {
  answerAgentWorkItem,
  createAgentWorkItem,
  deleteAgentWorkItem,
  isVersionConflictError,
  listAgentWorkItems,
  updateAgentWorkItem,
  type AgentItemsRailSummary,
  type AgentWorkItem,
  type AgentWorkItemStatus,
} from '../../../lib/ipc/agentItems';
import './agent-items.css';

export type ItemsFilterTab = 'needs_you' | 'active' | 'waiting' | 'done';

export interface AgentItemsPanelProps {
  agentId: string;
  onOpenThread?: (threadId: string) => void;
  onSummaryChange?: (summary: AgentItemsRailSummary) => void;
}

const STATUS_LABELS: Record<AgentWorkItemStatus, string> = {
  planned: 'Planned',
  working: 'Working',
  waiting: 'Waiting',
  needs_you: 'Needs You',
  done: 'Done',
  canceled: 'Canceled',
};

const CREATE_STATUS_ROWS: SelectMenuRow[] = [
  { id: 'planned', title: 'Planned' },
  { id: 'working', title: 'Working' },
  { id: 'waiting', title: 'Waiting' },
  { id: 'needs_you', title: 'Needs You' },
];

const ALL_STATUS_ROWS: SelectMenuRow[] = [
  ...CREATE_STATUS_ROWS,
  { id: 'done', title: 'Done' },
  { id: 'canceled', title: 'Canceled' },
];

function formatItemError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return 'Unexpected work items error';
}

function formatUpdatedAt(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export const AgentItemsPanel: React.FC<AgentItemsPanelProps> = ({
  agentId,
  onOpenThread,
  onSummaryChange,
}) => {
  const [items, setItems] = useState<AgentWorkItem[]>([]);
  const [filter, setFilter] = useState<ItemsFilterTab>('active');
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
  const [resumeNotice, setResumeNotice] = useState<{
    message: string;
    threadId: string | null;
  } | null>(null);

  const loadItems = useCallback(async (preserveError = false, silent = false) => {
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
      setError(`Unable to load work items: ${formatItemError(err)}`);
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [agentId, onSummaryChange]);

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

  const counts = useMemo(() => {
    const now = Date.now();
    let needsYou = 0;
    let active = 0;
    let waiting = 0;
    let done = 0;
    for (const item of items) {
      if (item.status === 'needs_you') {
        const snoozed = item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now;
        if (!snoozed) needsYou += 1;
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
    return { needsYou, active, waiting, done };
  }, [items]);

  const filteredItems = useMemo(() => {
    const now = Date.now();
    return items.filter((item) => {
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
      setError('Version conflict: this item was updated elsewhere. Reloaded latest state.');
      await loadItems(true);
      return;
    }
    setError(`${actionLabel}: ${formatItemError(err)}`);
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
      await handleMutationError(err, 'Could not create work item');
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
          message: 'Decision recorded — resumed linked thread.',
          threadId: answerRes.resumedThreadId ?? item.linkedThreadId ?? null,
        });
      }
    } catch (err: unknown) {
      await handleMutationError(err, 'Could not submit decision');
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
      }
      const answerRes = res as
        | (typeof res & { dispatched?: boolean; resumedThreadId?: string | null })
        | undefined;
      if (answerRes?.dispatched) {
        setResumeNotice({
          message: 'Decision recorded — resumed linked thread.',
          threadId: answerRes.resumedThreadId ?? item.linkedThreadId ?? null,
        });
      }
    } catch (err: unknown) {
      await handleMutationError(err, 'Could not submit reply');
    } finally {
      setBusyId(null);
    }
  };

  const handleSnooze = async (item: AgentWorkItem, durationMs: number) => {
    if (busyId) return;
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
      await handleMutationError(err, 'Could not snooze item');
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (item: AgentWorkItem, status: AgentWorkItemStatus) => {
    if (busyId || item.status === status) return;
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
      await handleMutationError(err, 'Could not update status');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: AgentWorkItem) => {
    if (busyId) return;
    setBusyId(item.id);
    setError(null);
    try {
      const res = await deleteAgentWorkItem(agentId, item.id);
      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
      if (res?.summary && onSummaryChange) {
        onSummaryChange(res.summary);
      }
    } catch (err: unknown) {
      await handleMutationError(err, 'Could not delete item');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="agent-items">
      <div className="agent-items__header">
        <div className="agent-items__heading">
          <div className="agent-items__title-row">
            <h2 className="agent-items__title">Work Items</h2>
            {counts.needsYou > 0 ? (
              <span className="agent-items__count">{counts.needsYou} needs you</span>
            ) : null}
          </div>
          <p className="agent-items__subtitle">
            Track deliverables, resolve structured decisions, and jump back to linked runs.
          </p>
        </div>

        <div className="agent-items__header-actions">
          <button
            type="button"
            className="agent-items__btn agent-items__btn--primary"
            onClick={() => setShowCreate((prev) => !prev)}
          >
            {showCreate ? 'Cancel' : 'New Item'}
          </button>
        </div>
      </div>

      <div className="agent-items__filters" role="tablist" aria-label="Work item filters">
        {(
          [
            { id: 'needs_you', label: 'Needs You', count: counts.needsYou },
            { id: 'active', label: 'Active', count: counts.active },
            { id: 'waiting', label: 'Waiting', count: counts.waiting },
            { id: 'done', label: 'Done', count: counts.done },
          ] as Array<{ id: ItemsFilterTab; label: string; count: number }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            className={`agent-items__filter${filter === tab.id ? ' agent-items__filter--active' : ''}`}
            onClick={() => setFilter(tab.id)}
          >
            <span>{tab.label}</span>
            <span className="agent-items__filter-badge">{tab.count}</span>
          </button>
        ))}
      </div>

      {showCreate ? (
        <form className="agent-items__create-form" onSubmit={(e) => void handleCreate(e)}>
          <div className="agent-items__create-row">
            <input
              type="text"
              className="agent-items__input agent-items__input--grow"
              placeholder="Work item title..."
              aria-label="Work item title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <SelectMenu
              label="Initial status"
              variant="toolbar"
              value={newStatus}
              rows={CREATE_STATUS_ROWS}
              onSelect={(id) => setNewStatus(id as AgentWorkItemStatus)}
            />
          </div>
          <input
            type="text"
            className="agent-items__input"
            placeholder="Optional description or context..."
            aria-label="Work item description"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
          />
          {newStatus === 'needs_you' ? (
            <input
              type="text"
              className="agent-items__input"
              placeholder="Decision question for owner..."
              aria-label="Decision question"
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
              {creating ? 'Creating…' : 'Create Item'}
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
              Open thread
            </button>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="agent-items__empty">
          <strong>Loading work items…</strong>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="agent-items__empty">
          <strong>
            {filter === 'needs_you'
              ? 'No decisions waiting on you'
              : filter === 'waiting'
                ? 'No waiting items'
                : filter === 'done'
                  ? 'No completed items yet'
                  : 'No active work items'}
          </strong>
          <span>
            {filter === 'needs_you'
              ? 'When this agent reaches a choice or approval gate, structured Needs You prompts appear here and resume its thread once answered.'
              : filter === 'waiting'
                ? 'Items paused on external blockers or follow-ups appear here.'
                : filter === 'done'
                  ? 'Finished and canceled deliverables are archived here for reference.'
                  : 'Agents log deliverables and Needs You decision gates here as they work, or you can add one above.'}
          </span>
        </div>
      ) : (
        <div className="agent-items__list">
          {filteredItems.map((item) => {
            const isNeedsYou = item.status === 'needs_you';
            const isBusy = busyId === item.id;
            const statusLabel =
              STATUS_LABELS[item.status as AgentWorkItemStatus] ?? item.status;

            return (
              <article
                key={item.id}
                className={`agent-items__card${isNeedsYou ? ' agent-items__card--needs-you' : ''}`}
              >
                <div className="agent-items__card-head">
                  <div className="agent-items__card-title-group">
                    <h3 className="agent-items__card-title">{item.title}</h3>
                    {item.description ? (
                      <p className="agent-items__card-desc">{item.description}</p>
                    ) : null}
                  </div>
                  <div className="agent-items__card-meta">
                    <span className={`agent-items__status-pill agent-items__status-pill--${item.status}`}>
                      {statusLabel}
                    </span>
                  </div>
                </div>

                {isNeedsYou ? (
                  <div className="agent-items__decision-box">
                    {item.question ? (
                      <p className="agent-items__question">{item.question}</p>
                    ) : null}
                    {item.options && item.options.length > 0 ? (
                      <div className="agent-items__options">
                        {item.options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isBusy}
                            className={`agent-items__option-pill${
                              opt.recommended ? ' agent-items__option-pill--recommended' : ''
                            }`}
                            title={opt.description ?? undefined}
                            onClick={() => void handleQuickReply(item, opt.id)}
                          >
                            <span>{opt.label}</span>
                            {opt.recommended ? (
                              <span className="agent-items__option-tag">Recommended</span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <div className="agent-items__reply-row">
                      <input
                        type="text"
                        className="agent-items__input agent-items__input--grow"
                        placeholder="Custom reply..."
                        aria-label={`Custom reply for ${item.title}`}
                        value={replyDrafts[item.id] ?? ''}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="agent-items__btn agent-items__btn--primary"
                        disabled={isBusy || !(replyDrafts[item.id] ?? '').trim()}
                        onClick={() => void handleCustomReply(item)}
                      >
                        Reply
                      </button>
                    </div>
                  </div>
                ) : null}

                {item.waitNote ? (
                  <p className="agent-items__wait-note">Waiting on: {item.waitNote}</p>
                ) : null}

                {item.answer ? (
                  <p className="agent-items__answer-note">Decision: {item.answer}</p>
                ) : null}

                <div className="agent-items__card-footer">
                  <div className="agent-items__card-actions">
                    <SelectMenu
                      label={`Status for ${item.title}`}
                      variant="toolbar"
                      value={item.status}
                      disabled={isBusy}
                      rows={ALL_STATUS_ROWS}
                      onSelect={(id) => void handleStatusChange(item, id as AgentWorkItemStatus)}
                    />

                    {isNeedsYou ? (
                      <>
                        <button
                          type="button"
                          className="agent-items__btn"
                          disabled={isBusy}
                          onClick={() => void handleSnooze(item, 3_600_000)}
                        >
                          Snooze 1h
                        </button>
                        <button
                          type="button"
                          className="agent-items__btn"
                          disabled={isBusy}
                          onClick={() => void handleSnooze(item, 86_400_000)}
                        >
                          Snooze 1d
                        </button>
                      </>
                    ) : null}

                    {item.linkedThreadId && onOpenThread ? (
                      <button
                        type="button"
                        className="agent-items__btn"
                        onClick={() => onOpenThread(item.linkedThreadId!)}
                      >
                        Jump to thread
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="agent-items__btn"
                      disabled={isBusy}
                      onClick={() => void handleDelete(item)}
                    >
                      Delete
                    </button>
                  </div>

                  <span className="agent-items__time">
                    v{item.version} · {formatUpdatedAt(item.updatedAtUnixMs)}
                  </span>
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
