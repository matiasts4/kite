import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  FileCode2,
  PanelRight,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  answerAgentWorkItem,
  isSensitiveApprovalItem,
  listAgentWorkItems,
  type AgentWorkItem,
} from '../../../lib/ipc/agentItems';
import {
  acceptAgentSuggestion,
  dismissAgentSuggestion,
  listAgentSuggestions,
  type AgentSuggestion,
} from '../../../lib/ipc/agentSuggestions';
import { useMessages, type MessageParams } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import './agent-hub.css';

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;
type TranslateFn = (key: AgentControlPanelMessageKey, params?: MessageParams) => string;

export interface AgentProactiveBriefingProps {
  agentId: string;
  agentName: string;
  isDraft: boolean;
  inspectorVisible?: boolean;
  onStartPrompt: (promptText: string, suggestion?: AgentSuggestion) => void | Promise<void>;
  onInspectThread?: (threadId: string) => void;
}

function formatGateKindLabel(gateKind: string | null | undefined, t: TranslateFn): string | null {
  if (!gateKind) return null;
  if (gateKind === 'live_tool_approval') return t('gateLiveTool');
  if (gateKind === 'worktree_merge_approval') return t('gateWorktreeMerge');
  if (gateKind === 'commit_approval') return t('gateCommit');
  return gateKind.replace(/_/g, ' ');
}

function isDenyOptionId(optionId: string): boolean {
  const lower = optionId.toLowerCase();
  return (
    lower === 'deny' ||
    lower === 'deny_and_stop' ||
    lower === 'discard' ||
    lower.startsWith('deny')
  );
}

function formatBriefingError(err: unknown, t: TranslateFn): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return t('errorUnexpected');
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

export const AgentProactiveBriefing: React.FC<AgentProactiveBriefingProps> = ({
  agentId,
  agentName,
  isDraft,
  inspectorVisible = false,
  onStartPrompt,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [needsYouItems, setNeedsYouItems] = useState<AgentWorkItem[]>([]);
  const [suggestions, setSuggestions] = useState<AgentSuggestion[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Active conversations stay non-obstructive by default (sleek 1-line micro-bar);
  // only empty draft canvases auto-expand briefing cards.
  const [expanded, setExpanded] = useState<boolean>(() => isDraft);
  const [hasChecked, setHasChecked] = useState<boolean>(false);

  useEffect(() => {
    setHasChecked(false);
    setExpanded(isDraft);
  }, [agentId]);

  useEffect(() => {
    if (!hasChecked) {
      setExpanded(isDraft);
    }
  }, [hasChecked, isDraft]);

  const loadBriefing = useCallback(
    async (silent = false) => {
      if (!agentId) return;
      if (!silent) {
        setError(null);
      }
      try {
        const [itemsRes, suggestionsRes] = await Promise.all([
          listAgentWorkItems(agentId, 'needs_you'),
          listAgentSuggestions(agentId, 'pending'),
        ]);
        const nextItems = Array.isArray(itemsRes?.items)
          ? itemsRes.items.filter((item) => item.status === 'needs_you')
          : [];
        const nextSuggestions = Array.isArray(suggestionsRes?.suggestions)
          ? suggestionsRes.suggestions
              .filter((s) => s.status === 'pending')
              .slice()
              .sort(
                (a, b) =>
                  (b.updatedAtUnixMs ?? b.createdAtUnixMs ?? 0) -
                  (a.updatedAtUnixMs ?? a.createdAtUnixMs ?? 0),
              )
          : [];
        setNeedsYouItems(nextItems);
        setSuggestions(nextSuggestions);
      } catch (err: unknown) {
        console.warn('[AgentProactiveBriefing] Failed to load briefing:', err);
      }
    },
    [agentId],
  );

  useEffect(() => {
    setNeedsYouItems([]);
    setSuggestions([]);
    setError(null);
    void loadBriefing();
  }, [loadBriefing]);

  useEffect(() => {
    if (!agentId) return;
    const onItemsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadBriefing(true);
      }
    };
    const onSuggestionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadBriefing(true);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (!target || target === agentId) {
        void loadBriefing(true);
      }
    };
    window.addEventListener('kite:agent-items-changed', onItemsChanged);
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    return () => {
      window.removeEventListener('kite:agent-items-changed', onItemsChanged);
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
    };
  }, [agentId, loadBriefing]);

  const sortedNeedsYou = useMemo(
    () =>
      needsYouItems.slice().sort((a, b) => {
        const aSens = isSensitiveApprovalItem(a) ? 1 : 0;
        const bSens = isSensitiveApprovalItem(b) ? 1 : 0;
        if (bSens !== aSens) return bSens - aSens;
        return (b.updatedAtUnixMs ?? 0) - (a.updatedAtUnixMs ?? 0);
      }),
    [needsYouItems],
  );

  const MAX_INLINE_BRIEFING_CARDS = 3;
  const proposalsOverflowToPanel =
    sortedNeedsYou.length === 0 && suggestions.length > MAX_INLINE_BRIEFING_CARDS;
  const isExpanded = !proposalsOverflowToPanel && expanded;

  const priorityCards = useMemo(() => {
    const sensitiveCount = sortedNeedsYou.filter((item) => isSensitiveApprovalItem(item)).length;
    const maxNeedsYouCards = Math.max(MAX_INLINE_BRIEFING_CARDS, sensitiveCount);
    const cards: Array<
      | { kind: 'needsYou'; item: AgentWorkItem }
      | { kind: 'suggestion'; suggestion: AgentSuggestion }
    > = [];
    for (const item of sortedNeedsYou) {
      if (cards.length >= maxNeedsYouCards) break;
      cards.push({ kind: 'needsYou', item });
    }
    if (sortedNeedsYou.length + suggestions.length <= MAX_INLINE_BRIEFING_CARDS) {
      for (const suggestion of suggestions) {
        if (cards.length >= MAX_INLINE_BRIEFING_CARDS) break;
        cards.push({ kind: 'suggestion', suggestion });
      }
    }
    return cards;
  }, [sortedNeedsYou, suggestions]);

  if (inspectorVisible || (needsYouItems.length === 0 && suggestions.length === 0)) {
    return null;
  }

  const sensitiveCount = sortedNeedsYou.filter((item) => isSensitiveApprovalItem(item)).length;
  const standardNeedsYouCount = sortedNeedsYou.length - sensitiveCount;
  const summaryParts: string[] = [];
  if (sensitiveCount > 0) {
    summaryParts.push(
      t(sensitiveCount === 1 ? 'briefingSensitiveOne' : 'briefingSensitiveMany', {
        count: sensitiveCount,
      }),
    );
  }
  if (standardNeedsYouCount > 0) {
    summaryParts.push(
      t(standardNeedsYouCount === 1 ? 'briefingNeedsYouOne' : 'briefingNeedsYouMany', {
        count: standardNeedsYouCount,
      }),
    );
  }
  if (suggestions.length > 0) {
    summaryParts.push(
      t(suggestions.length === 1 ? 'briefingProposalOne' : 'briefingProposalMany', {
        count: suggestions.length,
      }),
    );
  }
  const summaryLabel = summaryParts.join(' · ');

  const topNeedsYou = sortedNeedsYou[0] ?? null;
  const topSuggestion = suggestions[0] ?? null;
  const previewTitle = topNeedsYou?.title || topSuggestion?.title || null;
  const attentionTone =
    sensitiveCount > 0 ? 'sensitive' : sortedNeedsYou.length > 0 ? 'warning' : 'accent';

  const handleQuickReply = async (item: AgentWorkItem, optionId: string) => {
    if (busyKey) return;
    setBusyKey(`item:${item.id}`);
    setError(null);
    try {
      await answerAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        optionId,
      });
      setNeedsYouItems((prev) => prev.filter((entry) => entry.id !== item.id));
    } catch (err: unknown) {
      setError(t('detailSubmitDecisionError', { error: formatBriefingError(err, t) }));
      void loadBriefing(true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleReviewInPanel = () => {
    if (topNeedsYou) {
      window.dispatchEvent(
        new CustomEvent('kite:open-agent-inspector', {
          detail: {
            tab: 'items',
            filter: 'needs_you',
            item: sortedNeedsYou.length === 1 ? topNeedsYou : undefined,
          },
        }),
      );
      return;
    }
    window.dispatchEvent(
      new CustomEvent('kite:open-agent-inspector', {
        detail: {
          tab: 'suggestions',
          suggestion: suggestions.length === 1 ? topSuggestion ?? undefined : undefined,
        },
      }),
    );
  };

  const handleInspectItem = (item: AgentWorkItem) => {
    window.dispatchEvent(
      new CustomEvent('kite:open-agent-inspector', {
        detail: { tab: 'items', filter: 'needs_you', item },
      }),
    );
  };

  const handleInspectSuggestion = (suggestion: AgentSuggestion) => {
    window.dispatchEvent(
      new CustomEvent('kite:open-agent-inspector', {
        detail: { tab: 'suggestions', suggestion },
      }),
    );
  };

  const handleStartSuggestion = async (suggestion: AgentSuggestion) => {
    if (busyKey) return;
    setBusyKey(`suggestion:${suggestion.id}`);
    setError(null);
    try {
      await acceptAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((entry) => entry.id !== suggestion.id));
      await onStartPrompt((suggestion.ask || suggestion.title || '').trim(), suggestion);
    } catch (err: unknown) {
      setError(t('detailStartProposalError', { error: formatBriefingError(err, t) }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissSuggestion = async (suggestion: AgentSuggestion) => {
    if (busyKey) return;
    setBusyKey(`suggestion:${suggestion.id}`);
    setError(null);
    try {
      await dismissAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((entry) => entry.id !== suggestion.id));
    } catch (err: unknown) {
      setError(t('detailDismissProposalError', { error: formatBriefingError(err, t) }));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      className={`agent-proactive-briefing agent-proactive-briefing--${attentionTone}${
        inspectorVisible && !isDraft ? ' agent-proactive-briefing--quiet' : ''
      }`}
      aria-label={t('briefingAriaLabel', { agentName })}
      data-testid="agent-proactive-briefing"
    >
      <div className="agent-proactive-briefing__bar">
        <button
          type="button"
          className="agent-proactive-briefing__toggle"
          aria-expanded={proposalsOverflowToPanel ? undefined : isExpanded}
          data-testid="agent-proactive-briefing-toggle"
          title={proposalsOverflowToPanel ? t('briefingOverflowTitle') : undefined}
          onClick={() => {
            if (proposalsOverflowToPanel) {
              handleReviewInPanel();
              return;
            }
            setHasChecked(true);
            setExpanded((prev) => !prev);
          }}
        >
          <span
            className={`agent-proactive-briefing__orb agent-proactive-briefing__orb--${attentionTone}`}
            aria-hidden="true"
          >
            {attentionTone === 'accent' ? (
              <Sparkles size={11} className="agent-proactive-briefing__icon" />
            ) : (
              <span
                className={`agent-proactive-briefing__dot agent-proactive-briefing__dot--${attentionTone}`}
              />
            )}
          </span>
          <span className="agent-proactive-briefing__summary">{summaryLabel}</span>
          {!isExpanded && previewTitle ? (
            <>
              <span className="agent-proactive-briefing__sep" aria-hidden="true">
                ·
              </span>
              <span className="agent-proactive-briefing__preview" title={previewTitle}>
                {previewTitle}
              </span>
            </>
          ) : null}
          {!proposalsOverflowToPanel && (
            <span className="agent-proactive-briefing__chevron-label" aria-hidden="true">
              {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </span>
          )}
        </button>

        <span className="agent-proactive-briefing__divider" aria-hidden="true" />

        <button
          type="button"
          className="agent-proactive-briefing__panel-cta"
          data-testid="agent-proactive-review-in-panel"
          title={t('briefingReviewInPanelTitle')}
          onClick={handleReviewInPanel}
        >
          <PanelRight size={12} aria-hidden="true" />
          <span>{t('briefingReviewInPanel')}</span>
        </button>
      </div>

      {isExpanded && (
        <div className="agent-proactive-briefing__cards">
          {error && (
            <div className="agent-proactive-briefing__error" role="alert">
              {error}
            </div>
          )}

          {priorityCards.map((entry) => {
            if (entry.kind === 'needsYou') {
              const { item } = entry;
              const isBusy = busyKey === `item:${item.id}`;
              const isSensitive = isSensitiveApprovalItem(item);
              const modules = (item.sensitiveModules ?? []).filter(Boolean);
              const targetPaths = (item.targetPaths ?? []).filter(Boolean);
              const gateLabel = formatGateKindLabel(item.gateKind, t);
              return (
                <article
                  key={`needs-you-${item.id}`}
                  className={`agent-proactive-card agent-proactive-card--needs-you agent-proactive-card--clickable${
                    isSensitive ? ' agent-proactive-card--sensitive' : ''
                  }`}
                  data-testid={`briefing-needs-you-${item.id}`}
                  onClick={() => handleInspectItem(item)}
                >
                  <div className="agent-proactive-card__main">
                    <div className="agent-proactive-card__head">
                      <span className="agent-proactive-card__eyebrow-group">
                        <span
                          className={`agent-proactive-card__emblem ${
                            isSensitive
                              ? 'agent-proactive-card__emblem--sensitive'
                              : 'agent-proactive-card__emblem--warning'
                          }`}
                          aria-hidden="true"
                        >
                          {isSensitive ? <ShieldAlert size={12} /> : <AlertCircle size={12} />}
                        </span>
                        <span
                          className={`agent-proactive-card__eyebrow ${
                            isSensitive
                              ? 'agent-proactive-card__eyebrow--sensitive'
                              : 'agent-proactive-card__eyebrow--warning'
                          }`}
                        >
                          {isSensitive
                            ? gateLabel || t('gateSensitiveFallback')
                            : t('briefingNeedsYouEyebrow')}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="agent-proactive-card__link"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleInspectItem(item);
                        }}
                      >
                        <span>{t('briefingInspect')}</span>
                        <ArrowUpRight size={11} aria-hidden="true" />
                      </button>
                    </div>
                    {isSensitive && modules.length > 0 && (
                      <div className="agent-proactive-card__modules">
                        {modules.map((mod) => (
                          <span key={mod} className="agent-proactive-card__module-pill">
                            {t('sensitiveModuleTag', { module: mod })}
                          </span>
                        ))}
                      </div>
                    )}
                    <h3 className="agent-proactive-card__title">{item.title}</h3>
                    {(item.question || item.description) && (
                      <p className="agent-proactive-card__body">
                        {item.question || item.description}
                      </p>
                    )}
                    {(targetPaths.length > 0 || item.commandPreview || item.diffStat) && (
                      <div className="agent-proactive-card__gate-meta">
                        {targetPaths.length > 0 && (
                          <div className="agent-proactive-card__gate-line">
                            <code>
                              {targetPaths.slice(0, 3).join(', ')}
                              {targetPaths.length > 3 ? ` (+${targetPaths.length - 3})` : ''}
                            </code>
                          </div>
                        )}
                        {item.commandPreview && (
                          <div className="agent-proactive-card__gate-line">
                            <code>{item.commandPreview}</code>
                          </div>
                        )}
                        {item.diffStat && (
                          <div className="agent-proactive-card__gate-line">
                            <span>{item.diffStat}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {Array.isArray(item.options) && item.options.length > 0 && (
                    <div className="agent-proactive-card__actions">
                      {item.options.map((opt) => {
                        const isDeny = isSensitive && isDenyOptionId(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isBusy}
                            className={`agent-proactive-card__pill${
                              isDeny
                                ? ' agent-proactive-card__pill--danger'
                                : opt.recommended
                                  ? ' agent-proactive-card__pill--recommended'
                                  : ''
                            }`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleQuickReply(item, opt.id);
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            }

            const { suggestion } = entry;
            const isBusy = busyKey === `suggestion:${suggestion.id}`;
            return (
              <article
                key={`suggestion-${suggestion.id}`}
                className="agent-proactive-card agent-proactive-card--suggestion agent-proactive-card--clickable"
                data-testid={`briefing-suggestion-${suggestion.id}`}
                onClick={() => handleInspectSuggestion(suggestion)}
              >
                <div className="agent-proactive-card__main">
                  <div className="agent-proactive-card__head">
                    <span className="agent-proactive-card__eyebrow-group">
                      <span
                        className="agent-proactive-card__emblem agent-proactive-card__emblem--accent"
                        aria-hidden="true"
                      >
                        <Sparkles size={12} />
                      </span>
                      <span className="agent-proactive-card__eyebrow">
                        {t('suggestionsProposalBadge')}
                      </span>
                      {suggestion.updatedAtUnixMs &&
                      suggestion.updatedAtUnixMs > suggestion.createdAtUnixMs ? (
                        <span
                          className="agent-proactive-card__eyebrow"
                          data-testid={`briefing-suggestion-updated-${suggestion.id}`}
                        >
                          · {formatUpdatedAt(suggestion.updatedAtUnixMs, t)}
                        </span>
                      ) : null}
                    </span>
                    <div className="agent-proactive-card__head-links">
                      <button
                        type="button"
                        className="agent-proactive-card__link"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleInspectSuggestion(suggestion);
                        }}
                      >
                        <span>{t('briefingInspect')}</span>
                        <ArrowUpRight size={11} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="agent-proactive-card__dismiss"
                        aria-label={t('briefingDismissAriaLabel', { title: suggestion.title })}
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDismissSuggestion(suggestion);
                        }}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <h3 className="agent-proactive-card__title">{suggestion.title}</h3>
                  {suggestion.why && (
                    <p className="agent-proactive-card__body">{suggestion.why}</p>
                  )}
                  {suggestion.link && (
                    <div className="agent-proactive-card__ref">
                      <FileCode2 size={11} aria-hidden="true" />
                      <code>{suggestion.link}</code>
                    </div>
                  )}
                </div>
                <div className="agent-proactive-card__actions">
                  <button
                    type="button"
                    disabled={isBusy}
                    className="agent-proactive-card__primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleStartSuggestion(suggestion);
                    }}
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    <span>{t('suggestionsStartInChat')}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

export default AgentProactiveBriefing;
