import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import {
  listAgentCampaigns,
  resumeAgentCampaign,
  saveAgentCampaign,
  startAgentCampaign,
  upsertCampaignFocus,
} from '../../../lib/ipc/agentCampaigns';
import {
  acceptAgentSuggestion,
  clearDismissedSuggestions,
  dismissAgentSuggestion,
  listAgentSuggestions,
  type AgentSuggestion,
} from '../../../lib/ipc/agentSuggestions';
import { translate, useMessages, type MessageParams } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import './agent-suggestions.css';

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;
type TranslateFn = (key: AgentControlPanelMessageKey, params?: MessageParams) => string;

export interface AgentSuggestionsPanelProps {
  agentId: string;
  activeWorkspaceId?: string | null;
  embedded?: boolean;
  onStartInChat?: (suggestion: AgentSuggestion) => void | Promise<void>;
  onOpenRoutines?: () => void;
  onSelectSuggestion?: (suggestion: AgentSuggestion) => void;
}

export function resolveSuggestionCardSummary(item: AgentSuggestion): string {
  const explicitSummary = item.summary?.trim();
  if (explicitSummary) return explicitSummary;
  const fallback = item.why?.trim() ?? '';
  if (!fallback) return '';
  return fallback
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatSuggestionError(err: unknown, t: TranslateFn): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return t('suggestionsUnexpectedError');
}

function formatCreatedAt(ts: number, t: TranslateFn): string {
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

function formatUpdatedAt(ts: number, t: TranslateFn): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t('suggestionsUpdatedJustNow');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('suggestionsUpdatedMinutesAgo', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('suggestionsUpdatedHoursAgo', { count: diffHr });
  const diffDays = Math.floor(diffHr / 24);
  return t('suggestionsUpdatedDaysAgo', { count: diffDays });
}

export const AgentSuggestionsPanel: React.FC<AgentSuggestionsPanelProps> = ({
  agentId,
  activeWorkspaceId = null,
  embedded = false,
  onStartInChat,
  onOpenRoutines,
  onSelectSuggestion,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [suggestions, setSuggestions] = useState<AgentSuggestion[]>([]);
  const [dismissedTitles, setDismissedTitles] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [queuedCampaignId, setQueuedCampaignId] = useState<string | null>(null);
  const queuedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [clearingMemory, setClearingMemory] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      if (queuedTimerRef.current !== null) clearTimeout(queuedTimerRef.current);
    },
    [],
  );

  const loadSuggestions = useCallback(async (silent = false) => {
    if (!agentId) return;
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await listAgentSuggestions(agentId, 'pending');
      setSuggestions(Array.isArray(res?.suggestions) ? res.suggestions : []);
      setDismissedTitles(Array.isArray(res?.dismissedTitles) ? res.dismissedTitles : []);
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to load suggestions:', err);
      const msg = formatSuggestionError(err, (k, p) =>
        translate(agentControlPanelMessages, k, p),
      );
      setError(translate(agentControlPanelMessages, 'suggestionsLoadError', { error: msg }));
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [agentId]);

  useEffect(() => {
    void loadSuggestions();
  }, [loadSuggestions]);

  useEffect(() => {
    if (!agentId) return;
    const onSuggestionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadSuggestions(true);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (!target || target === agentId) {
        void loadSuggestions(true);
      }
    };
    const onWindowFocus = () => {
      void loadSuggestions(true);
    };
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [agentId, loadSuggestions]);

  const handleAccept = async (suggestion: AgentSuggestion) => {
    if (busyId || clearingMemory) return;
    setBusyId(suggestion.id);
    setError(null);
    try {
      await acceptAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      if (onStartInChat) {
        await onStartInChat(suggestion);
      }
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to accept suggestion:', err);
      setError(t('suggestionsStartError', { error: formatSuggestionError(err, t) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleSendToCampaign = async (suggestion: AgentSuggestion) => {
    if (busyId || clearingMemory) return;
    setBusyId(suggestion.id);
    setError(null);
    try {
      const listRes = await listAgentCampaigns(agentId);
      const campaigns = Array.isArray(listRes?.campaigns) ? listRes.campaigns : [];
      const target = campaigns.find((c) => c.status !== 'completed');
      const resolvedWorkspaceId = suggestion.workspaceId ?? activeWorkspaceId ?? null;
      const goal =
        suggestion.technicalDetails ||
        suggestion.why ||
        suggestion.ask ||
        suggestion.summary ||
        suggestion.title;
      let targetCampaignId: string | null = target?.id ?? null;
      if (target) {
        await upsertCampaignFocus(target.id, {
          title: suggestion.title,
          goal,
          oddFilters: [],
          scopePaths: [],
        });
      } else {
        const saved = await saveAgentCampaign({
          name: suggestion.title,
          goal,
          agentId,
          workspaceId: resolvedWorkspaceId,
          executionMode: 'autonomous',
          debateMode: 'adaptive',
        });
        targetCampaignId = saved?.campaign?.id ?? null;
      }
      if (targetCampaignId) {
        if (!target || target.status === 'idle') {
          await startAgentCampaign(targetCampaignId);
        } else if (target.status === 'paused') {
          await resumeAgentCampaign(targetCampaignId);
        }
      }
      await acceptAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      setQueuedCampaignId(suggestion.id);
      if (queuedTimerRef.current !== null) clearTimeout(queuedTimerRef.current);
      queuedTimerRef.current = setTimeout(() => {
        setQueuedCampaignId((curr) => (curr === suggestion.id ? null : curr));
        queuedTimerRef.current = null;
      }, 2200);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kite:agent-campaigns-changed', {
            detail: { agentId, campaignId: targetCampaignId },
          }),
        );
        window.dispatchEvent(
          new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId } }),
        );
      }
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to queue suggestion to campaign:', err);
      setError(
        t('suggestionsSendToCampaignError', { error: formatSuggestionError(err, t) }),
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (suggestion: AgentSuggestion) => {
    if (busyId || clearingMemory) return;
    setBusyId(suggestion.id);
    setError(null);
    try {
      const res = await dismissAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      if (Array.isArray(res?.dismissedTitles)) {
        setDismissedTitles(res.dismissedTitles);
      } else {
        setDismissedTitles((prev) =>
          prev.includes(suggestion.title) ? prev : [...prev, suggestion.title],
        );
      }
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to dismiss suggestion:', err);
      setError(t('suggestionsDismissError', { error: formatSuggestionError(err, t) }));
    } finally {
      setBusyId(null);
    }
  };

  const handleClearDismissed = async () => {
    if (clearingMemory || busyId) return;
    setClearingMemory(true);
    setError(null);
    try {
      await clearDismissedSuggestions(agentId);
      setDismissedTitles([]);
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to clear dismissed memory:', err);
      setError(t('suggestionsClearDismissedError', { error: formatSuggestionError(err, t) }));
    } finally {
      setClearingMemory(false);
    }
  };

  const pendingSuggestions = suggestions
    .filter((s) => s.status === 'pending')
    .slice()
    .sort(
      (a, b) =>
        (b.updatedAtUnixMs ?? b.createdAtUnixMs ?? 0) -
        (a.updatedAtUnixMs ?? a.createdAtUnixMs ?? 0),
    );

  return (
    <section
      className={`agent-suggestions${embedded ? ' agent-suggestions--embedded' : ''}`}
      aria-label={t('suggestionsSectionAriaLabel')}
    >
      {embedded ? (
        <div className="agent-suggestions__toolbar">
          <div className="agent-suggestions__toolbar-lead">
            <span className="agent-suggestions__toolbar-label">
              {t('suggestionsToolbarLabel')}
            </span>
            {pendingSuggestions.length > 0 && (
              <span
                className="agent-suggestions__count"
                aria-label={t('suggestionsPendingCountAriaLabel')}
              >
                {pendingSuggestions.length}
              </span>
            )}
          </div>
          <div className="agent-suggestions__toolbar-actions">
            {dismissedTitles.length > 0 && (
              <button
                type="button"
                className="agent-suggestions__btn agent-suggestions__btn--ghost"
                onClick={() => void handleClearDismissed()}
                disabled={clearingMemory || Boolean(busyId)}
                title={t('suggestionsClearDismissedTitle', { count: dismissedTitles.length })}
                aria-label={t('suggestionsClearDismissedTitle', { count: dismissedTitles.length })}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t('suggestionsClearCount', { count: dismissedTitles.length })}</span>
              </button>
            )}
            <button
              type="button"
              className="agent-suggestions__icon-btn"
              onClick={() => void loadSuggestions()}
              disabled={loading || Boolean(busyId) || clearingMemory}
              aria-label={t('suggestionsRefreshAriaLabel')}
              title={t('suggestionsRefreshTitle')}
            >
              <RefreshCw size={12} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <header className="agent-suggestions__header">
          <div className="agent-suggestions__heading">
            <div className="agent-suggestions__title-row">
              <h2 className="agent-suggestions__title">{t('suggestionsHeaderTitle')}</h2>
              <span
                className="agent-suggestions__count"
                aria-label={t('suggestionsPendingCountAriaLabel')}
              >
                {pendingSuggestions.length}
              </span>
            </div>
            <p className="agent-suggestions__subtitle">
              {t('suggestionsHeaderSubtitle')}
            </p>
          </div>

          <div className="agent-suggestions__header-actions">
            <button
              type="button"
              className="agent-suggestions__btn"
              onClick={() => void loadSuggestions()}
              disabled={loading || Boolean(busyId) || clearingMemory}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>{t('suggestionsRefreshAriaLabel')}</span>
            </button>
            <button
              type="button"
              className="agent-suggestions__btn"
              onClick={() => void handleClearDismissed()}
              disabled={clearingMemory || Boolean(busyId) || dismissedTitles.length === 0}
            >
              {dismissedTitles.length > 0
                ? t('suggestionsClearDismissedWithCount', { count: dismissedTitles.length })
                : t('suggestionsClearDismissed')}
            </button>
          </div>
        </header>
      )}

      {error && (
        <div className="agent-suggestions__error" role="alert">
          {error}
        </div>
      )}

      {loading && pendingSuggestions.length === 0 ? (
        <div className="agent-suggestions__empty">{t('suggestionsLoading')}</div>
      ) : pendingSuggestions.length === 0 ? (
        <div className="agent-suggestions__empty">
          <span className="agent-suggestions__empty-icon" aria-hidden="true">
            <Sparkles size={17} />
          </span>
          <p className="agent-suggestions__empty-title">{t('suggestionsEmptyTitle')}</p>
          <p className="agent-suggestions__empty-copy">
            {t('suggestionsEmptyDesc')}
          </p>
          {onOpenRoutines ? (
            <button
              type="button"
              className="agent-suggestions__btn agent-suggestions__btn--primary agent-suggestions__empty-cta"
              onClick={onOpenRoutines}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>{t('suggestionsConfigureRoutine')}</span>
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="agent-suggestions__list">
          {pendingSuggestions.map((item) => {
            const itemBusy = busyId === item.id;
            const cardSummary = resolveSuggestionCardSummary(item);
            const isHighImpact = item.impact === 'high';
            return (
              <li
                key={item.id}
                className={`agent-suggestions__card${onSelectSuggestion ? ' agent-suggestions__card--clickable' : ''}`}
                onClick={onSelectSuggestion ? () => onSelectSuggestion(item) : undefined}
              >
                <div className="agent-suggestions__card-main">
                  <div className="agent-suggestions__card-top">
                    <span className="agent-suggestions__card-eyebrow">
                      <span className="agent-suggestions__card-emblem" aria-hidden="true">
                        <Sparkles size={11} />
                      </span>
                      <span>{t('suggestionsProposalBadge')}</span>
                      {isHighImpact && (
                        <span
                          className="agent-suggestions__impact-pill"
                          data-testid="suggestion-impact-high"
                        >
                          {t('suggestionsImpactHigh')}
                        </span>
                      )}
                    </span>
                    {item.updatedAtUnixMs && item.updatedAtUnixMs > item.createdAtUnixMs ? (
                      <span
                        className="agent-suggestions__card-time"
                        data-testid={`suggestion-updated-${item.id}`}
                      >
                        {formatUpdatedAt(item.updatedAtUnixMs, t)}
                      </span>
                    ) : item.createdAtUnixMs > 0 ? (
                      <span className="agent-suggestions__card-time">
                        {formatCreatedAt(item.createdAtUnixMs, t)}
                      </span>
                    ) : null}
                  </div>

                  <h3 className="agent-suggestions__card-title">{item.title}</h3>

                  {cardSummary && (
                    <p
                      className="agent-suggestions__why"
                      data-testid={`suggestion-summary-${item.id}`}
                    >
                      {cardSummary}
                    </p>
                  )}
                </div>

                <div className="agent-suggestions__card-actions">
                  <button
                    type="button"
                    className="agent-suggestions__btn agent-suggestions__btn--primary"
                    disabled={itemBusy || clearingMemory}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleAccept(item);
                    }}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{t('suggestionsStartInChat')}</span>
                  </button>
                  <div className="agent-suggestions__card-secondary">
                    <button
                      type="button"
                      className="agent-suggestions__btn agent-suggestions__btn--ghost"
                      data-testid={`suggestion-to-campaign-${item.id}`}
                      disabled={itemBusy || clearingMemory}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSendToCampaign(item);
                      }}
                    >
                      {queuedCampaignId === item.id ? (
                        <>
                          <Check size={11} aria-hidden="true" />
                          <span>{t('suggestionsQueuedToCampaign')}</span>
                        </>
                      ) : (
                        <span>{t('suggestionsSendToCampaign')}</span>
                      )}
                    </button>
                    {onSelectSuggestion ? (
                      <button
                        type="button"
                        className="agent-suggestions__btn agent-suggestions__btn--ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectSuggestion(item);
                        }}
                      >
                        <span>{t('suggestionsDetails')}</span>
                        <ArrowUpRight size={11} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="agent-suggestions__btn agent-suggestions__btn--ghost"
                      disabled={itemBusy || clearingMemory}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDismiss(item);
                      }}
                    >
                      {t('suggestionsDismiss')}
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

export default AgentSuggestionsPanel;
