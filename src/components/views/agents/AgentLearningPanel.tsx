import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  ExternalLink,
  MessageSquare,
  Pin,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  listAgentLearnings,
  reviewAgentLearning,
  syncAgentOddLearnings,
  type AgentLearningCategory,
  type AgentLearningRecord,
  type AgentLearningReviewAction,
  type AgentLearningSourceKind,
  type AgentLearningSummary,
} from '../../../lib/ipc/agentLearning';
import {
  getAppLocale,
  translate,
  useMessages,
  type AppLocale,
} from '../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../lib/i18n/messages/agentMemoryAutopilot';
import './agent-home.css';

export type LearningFilterKey =
  | 'all'
  | 'pending_review'
  | 'odd'
  | 'prompt'
  | 'preference'
  | 'dislike'
  | 'convention';

export interface AgentLearningPanelProps {
  agentId: string;
  agentName?: string;
  workspaceId?: string | null;
  readOnly?: boolean;
  onOpenThread?: (threadId: string) => void;
  onMindChanged?: () => void;
}

const CATEGORY_MESSAGE_KEYS: Record<
  AgentLearningCategory,
  keyof typeof agentMemoryAutopilotMessages.en
> = {
  preference: 'learningCategoryPreference',
  dislike: 'learningCategoryDislike',
  convention: 'learningCategoryConvention',
  constraint: 'learningCategoryConstraint',
  decision: 'learningCategoryDecision',
  open_odd: 'learningCategoryOpenOdd',
};

export function formatLearningCategoryLabel(
  category: AgentLearningCategory | string,
  locale: AppLocale = getAppLocale(),
): string {
  const key = CATEGORY_MESSAGE_KEYS[category as AgentLearningCategory];
  if (key) {
    return translate(agentMemoryAutopilotMessages, key, undefined, locale);
  }
  return category;
}

export function extractOddSlug(sourceRef: string): string {
  const normalized = sourceRef.replace(/\\/g, '/').trim();
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

export function formatLearningSourceLabel(
  entry: Pick<AgentLearningRecord, 'sourceKind' | 'sourceRef'>,
  locale: AppLocale = getAppLocale(),
): string {
  if (entry.sourceKind === 'odd') {
    const slug = extractOddSlug(entry.sourceRef || '');
    return slug
      ? translate(agentMemoryAutopilotMessages, 'learningSourceOddWithSlug', { slug }, locale)
      : translate(agentMemoryAutopilotMessages, 'learningSourceOdd', undefined, locale);
  }
  if (entry.sourceKind === 'prompt') {
    return translate(agentMemoryAutopilotMessages, 'learningSourcePrompt', undefined, locale);
  }
  if (entry.sourceKind === 'manual') {
    return translate(agentMemoryAutopilotMessages, 'learningSourceManual', undefined, locale);
  }
  return translate(agentMemoryAutopilotMessages, 'learningSourceAgent', undefined, locale);
}

export function resolveLearningThreadId(
  entry: Pick<AgentLearningRecord, 'linkedThreadId' | 'sourceRef'>,
): string | null {
  if (entry.linkedThreadId && entry.linkedThreadId.trim()) {
    return entry.linkedThreadId.trim();
  }
  if (entry.sourceRef && entry.sourceRef.startsWith('thread:')) {
    const tid = entry.sourceRef.slice('thread:'.length).trim();
    return tid || null;
  }
  return null;
}

export function formatRelativeLearningTime(
  tsUnixMs: number,
  locale: AppLocale = getAppLocale(),
): string {
  if (!tsUnixMs || tsUnixMs <= 0) {
    return translate(agentMemoryAutopilotMessages, 'learningTimeRecently', undefined, locale);
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - tsUnixMs) / 1000));
  if (diffSec < 60) {
    return translate(agentMemoryAutopilotMessages, 'learningTimeJustNow', undefined, locale);
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return translate(
      agentMemoryAutopilotMessages,
      'learningTimeMinsAgo',
      { count: diffMin },
      locale,
    );
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return translate(
      agentMemoryAutopilotMessages,
      'learningTimeHoursAgo',
      { count: diffHr },
      locale,
    );
  }
  const diffDays = Math.floor(diffHr / 24);
  return translate(
    agentMemoryAutopilotMessages,
    'learningTimeDaysAgo',
    { count: diffDays },
    locale,
  );
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function computeLocalSummary(
  agentId: string,
  entries: AgentLearningRecord[],
  previous?: AgentLearningSummary | null,
): AgentLearningSummary {
  const active = entries.filter((e) => e.status === 'active');
  const pending = entries.filter((e) => e.status === 'pending_review');
  const dismissed = entries.filter((e) => e.status === 'dismissed');
  const visible = entries.filter((e) => e.status !== 'dismissed');
  return {
    agentId,
    activeCount: active.length,
    pendingReviewCount: pending.length,
    dismissedCount: dismissed.length,
    fromOddCount: visible.filter((e) => e.sourceKind === 'odd').length,
    fromPromptCount: visible.filter((e) => e.sourceKind === 'prompt').length,
    fromManualCount: visible.filter((e) => e.sourceKind === 'manual').length,
    pinnedCount: active.filter((e) => e.pinned).length,
    lastOddSyncUnixMs: previous?.lastOddSyncUnixMs ?? null,
    recentEntries: active.slice(0, 3),
  };
}

export const AgentLearningPanel: React.FC<AgentLearningPanelProps> = ({
  agentId,
  agentName,
  workspaceId = null,
  readOnly = false,
  onOpenThread,
  onMindChanged,
}) => {
  const { locale, t } = useMessages(agentMemoryAutopilotMessages);
  const [entries, setEntries] = useState<AgentLearningRecord[]>([]);
  const [summary, setSummary] = useState<AgentLearningSummary | null>(null);
  const [filter, setFilter] = useState<LearningFilterKey>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLearnings = useCallback(
    async (silent = false) => {
      if (!agentId) return;
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await listAgentLearnings({
          agentId,
          includeWorkspacePending: true,
        });
        const nextEntries = Array.isArray(res?.entries) ? res.entries : [];
        setEntries(nextEntries);
        setSummary(res?.summary ?? computeLocalSummary(agentId, nextEntries));
      } catch (err: unknown) {
        console.warn('[AgentLearningPanel] Failed to load agent learnings:', err);
        setError(
          formatErrorMessage(
            err,
            translate(agentMemoryAutopilotMessages, 'learningLoadError'),
          ),
        );
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [agentId],
  );

  useEffect(() => {
    void loadLearnings();
  }, [loadLearnings]);

  useEffect(() => {
    if (!agentId) return;
    const onLearningUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadLearnings(true);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (!target || target === agentId) {
        void loadLearnings(true);
      }
    };
    window.addEventListener('kite:agent-learning-updated', onLearningUpdated);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    return () => {
      window.removeEventListener('kite:agent-learning-updated', onLearningUpdated);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
    };
  }, [agentId, loadLearnings]);

  const handleSyncOdds = async () => {
    if (!agentId || syncing || readOnly) return;
    setSyncing(true);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await syncAgentOddLearnings({
        agentId,
        ...(workspaceId ? { workspaceId } : {}),
        force: true,
      });
      if (Array.isArray(res?.entries)) {
        setEntries(res.entries);
      }
      if (res?.summary) {
        setSummary(res.summary);
      }
      setStatusMessage(
        t('learningSyncSuccess', {
          syncedFiles: res?.syncedFiles ?? 0,
          addedCount: res?.addedCount ?? 0,
          updatedCount: res?.updatedCount ?? 0,
        }),
      );
      window.dispatchEvent(
        new CustomEvent('kite:agent-learning-updated', { detail: { agentId } }),
      );
    } catch (err: unknown) {
      console.warn('[AgentLearningPanel] Failed to sync ODD learnings:', err);
      setError(formatErrorMessage(err, t('learningSyncError')));
    } finally {
      setSyncing(false);
    }
  };

  const handleReviewAction = async (
    entry: AgentLearningRecord,
    action: AgentLearningReviewAction,
  ) => {
    if (!agentId || busyId || readOnly) return;
    setBusyId(entry.id);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await reviewAgentLearning({
        agentId,
        learningId: entry.id,
        action,
        confirmedByBuilder: true,
      });
      let updatedEntries = entries;
      if (action === 'forget' || action === 'dismiss') {
        updatedEntries = entries.filter((item) => item.id !== entry.id);
      } else if (res?.entry) {
        updatedEntries = entries.map((item) =>
          item.id === entry.id ? res.entry! : item,
        );
      }
      setEntries(updatedEntries);
      setSummary(res?.summary ?? computeLocalSummary(agentId, updatedEntries, summary));

      if (action === 'approve') {
        setStatusMessage(t('learningApproveSuccess'));
      } else if (action === 'promote_to_shared') {
        setStatusMessage(t('learningPromoteSuccess'));
      } else if (action === 'forget') {
        setStatusMessage(t('learningForgetSuccess'));
      } else if (action === 'dismiss') {
        setStatusMessage(t('learningDismissSuccess'));
      }

      if (
        action === 'approve' ||
        action === 'forget' ||
        action === 'promote_to_shared'
      ) {
        onMindChanged?.();
      }
      window.dispatchEvent(
        new CustomEvent('kite:agent-learning-updated', {
          detail: { agentId, learningId: entry.id, action },
        }),
      );
    } catch (err: unknown) {
      console.warn(`[AgentLearningPanel] Review action '${action}' failed:`, err);
      setError(formatErrorMessage(err, t('learningReviewError', { action })));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenLinkedThread = (threadId: string) => {
    if (onOpenThread) {
      onOpenThread(threadId);
      return;
    }
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: { threadId, mode: 'chat' },
      }),
    );
  };

  const visibleEntries = useMemo(
    () => entries.filter((entry) => entry.status !== 'dismissed'),
    [entries],
  );

  const counts = useMemo(() => {
    const pendingReview =
      summary?.pendingReviewCount ??
      visibleEntries.filter((e) => e.status === 'pending_review').length;
    const fromOdd =
      summary?.fromOddCount ??
      visibleEntries.filter((e) => e.sourceKind === 'odd').length;
    const fromPrompt =
      summary?.fromPromptCount ??
      visibleEntries.filter((e) => e.sourceKind === 'prompt').length;
    const active =
      summary?.activeCount ??
      visibleEntries.filter((e) => e.status === 'active').length;
    return {
      all: visibleEntries.length,
      pendingReview,
      fromOdd,
      fromPrompt,
      active,
    };
  }, [summary, visibleEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return visibleEntries
      .filter((entry) => {
        if (filter === 'pending_review' && entry.status !== 'pending_review') return false;
        if (filter === 'odd' && entry.sourceKind !== 'odd') return false;
        if (filter === 'prompt' && entry.sourceKind !== 'prompt') return false;
        if (filter === 'preference' && entry.category !== 'preference') return false;
        if (filter === 'dislike' && entry.category !== 'dislike') return false;
        if (filter === 'convention' && entry.category !== 'convention') return false;
        if (!q) return true;
        return (
          entry.text.toLowerCase().includes(q) ||
          entry.summary.toLowerCase().includes(q) ||
          entry.sourceRef.toLowerCase().includes(q) ||
          entry.category.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.status === 'pending_review' && b.status !== 'pending_review') return -1;
        if (a.status !== 'pending_review' && b.status === 'pending_review') return 1;
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.lastSeenAtUnixMs || b.learnedAtUnixMs) - (a.lastSeenAtUnixMs || a.learnedAtUnixMs);
      });
  }, [visibleEntries, filter, searchQuery]);

  const filterChips: Array<{ key: LearningFilterKey; label: string; count?: number }> = [
    { key: 'all', label: t('learningFilterAll'), count: counts.all },
    { key: 'pending_review', label: t('learningFilterPending'), count: counts.pendingReview },
    { key: 'odd', label: t('learningFilterOdd'), count: counts.fromOdd },
    { key: 'prompt', label: t('learningFilterPrompt'), count: counts.fromPrompt },
    { key: 'preference', label: t('learningFilterPreference') },
    { key: 'dislike', label: t('learningFilterDislike') },
    { key: 'convention', label: t('learningFilterConvention') },
  ];

  const sourceIcon = (sourceKind: AgentLearningSourceKind) => {
    if (sourceKind === 'odd') return <BookOpen size={11} aria-hidden="true" />;
    if (sourceKind === 'prompt') return <MessageSquare size={11} aria-hidden="true" />;
    return <Sparkles size={11} aria-hidden="true" />;
  };

  if (!agentId) {
    return (
      <div className="agent-mind-column">
        <p className="agent-mind-lede">{t('learningSelectAgent')}</p>
      </div>
    );
  }

  return (
    <div className="agent-mind-column agent-learning" data-testid="agent-learning-panel">
      <div className="agent-learning__header">
        <div className="agent-learning__heading">
          <h2 className="agent-learning__title">
            {agentName
              ? t('learningTitleWithName', { agent: agentName })
              : t('learningTitleUnnamed')}
          </h2>
          <p className="agent-learning__summary-line" data-testid="agent-learning-summary">
            {t('learningSummaryLine', {
              fromOdd: counts.fromOdd,
              fromPrompt: counts.fromPrompt,
              pendingReview: counts.pendingReview,
            })}
          </p>
        </div>

        <div className="agent-learning__controls">
          <input
            type="search"
            className="ui-field agent-learning__search"
            aria-label={t('learningSearchAria')}
            placeholder={t('learningSearchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
          />
          <button
            type="button"
            className="primary-button agent-learning__sync-btn"
            disabled={syncing || readOnly}
            onClick={() => void handleSyncOdds()}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{syncing ? t('learningSyncing') : t('learningSyncOdds')}</span>
          </button>
        </div>
      </div>

      <div className="agent-learning__filters" role="group" aria-label={t('learningFiltersAria')}>
        {filterChips.map((chip) => {
          const isActive = filter === chip.key;
          return (
            <button
              key={chip.key}
              type="button"
              aria-pressed={isActive}
              className={`agent-learning__filter-chip${isActive ? ' agent-learning__filter-chip--active' : ''}`}
              onClick={() => setFilter(chip.key)}
            >
              <span>{chip.label}</span>
              {typeof chip.count === 'number' && chip.count > 0 ? (
                <span className="agent-learning__filter-count">{chip.count}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {statusMessage ? (
        <p className="agent-home__status" role="status">
          {statusMessage}
        </p>
      ) : null}

      {error ? (
        <p className="agent-home__status agent-home__status--error" role="alert">
          {error}
        </p>
      ) : null}

      {loading && visibleEntries.length === 0 ? (
        <div className="ui-card agent-learning__empty">{t('learningLoading')}</div>
      ) : filteredEntries.length === 0 ? (
        <div className="ui-card agent-learning__empty">
          <strong>
            {visibleEntries.length === 0
              ? t('learningEmptyTitle')
              : t('learningFilteredEmptyTitle')}
          </strong>
          <p className="agent-learning__empty-copy">
            {visibleEntries.length === 0
              ? t('learningEmptyCopy')
              : t('learningFilteredEmptyCopy')}
          </p>
        </div>
      ) : (
        <ul className="agent-learning__list">
          {filteredEntries.map((entry) => {
            const isPending = entry.status === 'pending_review';
            const isBusy = busyId === entry.id;
            const threadId = resolveLearningThreadId(entry);
            const sourceLabel = formatLearningSourceLabel(entry, locale);
            const categoryLabel = formatLearningCategoryLabel(entry.category, locale);
            const relativeTime = formatRelativeLearningTime(
              entry.lastSeenAtUnixMs || entry.learnedAtUnixMs,
              locale,
            );
            return (
              <li
                key={entry.id}
                className={`ui-card agent-learning__item${isPending ? ' agent-learning__item--pending' : ''}`}
                data-testid={`learning-item-${entry.id}`}
              >
                <div className="agent-learning__item-top">
                  <div className="agent-learning__badges">
                    <span
                      className={`agent-learning__badge agent-learning__badge--source-${entry.sourceKind}`}
                      title={entry.sourceRef}
                    >
                      {sourceIcon(entry.sourceKind)}
                      <span>{sourceLabel}</span>
                    </span>
                    <span className={`agent-learning__badge agent-learning__badge--category-${entry.category}`}>
                      {categoryLabel}
                    </span>
                    <span
                      className={`agent-learning__badge ${
                        isPending
                          ? 'agent-learning__badge--pending'
                          : 'agent-learning__badge--active'
                      }`}
                    >
                      {isPending ? t('learningStatusPending') : t('learningStatusActive')}
                    </span>
                    {entry.pinned ? (
                      <span className="agent-learning__badge agent-learning__badge--pinned">
                        <Pin size={10} aria-hidden="true" />
                        <span>{t('badgePinned')}</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="agent-learning__meta">
                    <span>{relativeTime}</span>
                    <span>·</span>
                    <span>{t('learningSeenCount', { count: Math.max(1, entry.seenCount) })}</span>
                  </div>
                </div>

                <p className="agent-learning__text">{entry.summary || entry.text}</p>
                {entry.summary && entry.text && entry.summary !== entry.text ? (
                  <p className="agent-learning__detail">{entry.text}</p>
                ) : null}

                <div className="agent-learning__item-footer">
                  <div className="agent-learning__provenance">
                    {entry.sourceKind === 'prompt' && threadId ? (
                      <button
                        type="button"
                        className="agent-learning__thread-link"
                        onClick={() => handleOpenLinkedThread(threadId)}
                      >
                        <ExternalLink size={11} aria-hidden="true" />
                        <span>{t('learningJumpToThread')}</span>
                      </button>
                    ) : entry.sourceRef ? (
                      <span className="agent-learning__source-ref" title={entry.sourceRef}>
                        {entry.sourceRef}
                      </span>
                    ) : null}
                  </div>

                  {!readOnly ? (
                    <div className="agent-learning__actions">
                      {isPending ? (
                        <button
                          type="button"
                          className="primary-button agent-learning__action-btn"
                          disabled={isBusy}
                          onClick={() => void handleReviewAction(entry, 'approve')}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>{t('learningConfirm')}</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="chrome-button agent-learning__action-btn"
                        disabled={isBusy}
                        onClick={() =>
                          void handleReviewAction(entry, entry.pinned ? 'unpin' : 'pin')
                        }
                      >
                        <Pin size={12} aria-hidden="true" />
                        <span>{entry.pinned ? t('unpin') : t('pin')}</span>
                      </button>
                      <button
                        type="button"
                        className="chrome-button agent-learning__action-btn"
                        disabled={isBusy}
                        onClick={() => void handleReviewAction(entry, 'promote_to_shared')}
                      >
                        <Share2 size={12} aria-hidden="true" />
                        <span>{t('learningPromoteToShared')}</span>
                      </button>
                      <button
                        type="button"
                        className="chrome-button agent-learning__action-btn agent-learning__action-btn--danger"
                        disabled={isBusy}
                        onClick={() => void handleReviewAction(entry, 'forget')}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>{t('learningForget')}</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

export default AgentLearningPanel;
