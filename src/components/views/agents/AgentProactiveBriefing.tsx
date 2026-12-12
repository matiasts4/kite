import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  FileCode2,
  GitBranch,
  Layers,
  PanelRight,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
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
import {
  batchAnswerArgosNeedsYou,
  cancelArgosReminder,
  createArgosReminder,
  getArgosBrief,
  isArgosPrimaryAgentId,
  type ArgosBriefPeriod,
  type ArgosBriefSnapshot,
  type ArgosNeedsYouDecision,
  type BatchDecisionInput,
  type NotificationTier,
  type ReminderKind,
} from '../../../lib/ipc/argosBrief';
import { listMandates, type MandateRecord } from '../../../lib/ipc/mandates';
import { undoAutonomousAction } from '../../../lib/ipc/chat';
import { useMessages, type MessageParams } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { MandateApprovalCard } from './MandateApprovalCard';
import './agent-hub.css';
import './agent-briefing.css';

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
  const { t, locale } = useMessages(agentControlPanelMessages);
  const isEs = locale === 'es';
  const isArgos = isArgosPrimaryAgentId(agentId) || agentName.trim().toLowerCase() === 'argos';
  const [needsYouItems, setNeedsYouItems] = useState<AgentWorkItem[]>([]);
  const [suggestions, setSuggestions] = useState<AgentSuggestion[]>([]);
  const [argosBrief, setArgosBrief] = useState<ArgosBriefSnapshot | null>(null);
  const [pendingMandates, setPendingMandates] = useState<MandateRecord[]>([]);
  const [briefPeriod, setBriefPeriod] = useState<ArgosBriefPeriod>('on_demand');
  const [batchSelections, setBatchSelections] = useState<Record<string, string>>({});
  const [reminderKind, setReminderKind] = useState<ReminderKind>('time');
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderWhen, setReminderWhen] = useState('');
  const [reminderTargetThread, setReminderTargetThread] = useState('');
  const [reminderTier, setReminderTier] = useState<NotificationTier>('now');
  const [showReminderComposer, setShowReminderComposer] = useState(false);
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
    async (silent = false, periodOverride?: ArgosBriefPeriod) => {
      if (!agentId) return;
      if (!silent) {
        setError(null);
      }
      const activePeriod = periodOverride ?? briefPeriod;
      try {
        const [itemsRes, suggestionsRes, briefRes, mandatesRes] = await Promise.all([
          listAgentWorkItems(agentId, 'needs_you'),
          listAgentSuggestions(agentId, 'pending'),
          isArgos
            ? getArgosBrief({ period: activePeriod }).catch((err: unknown) => {
                console.warn('[AgentProactiveBriefing] Failed to load Argos brief:', err);
                return null;
              })
            : Promise.resolve(null),
          isArgos
            ? listMandates().catch((err: unknown) => {
                console.warn('[AgentProactiveBriefing] Failed to load mandates:', err);
                return null;
              })
            : Promise.resolve(null),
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
        const nextPendingMandates =
          isArgos && Array.isArray(mandatesRes?.mandates)
            ? mandatesRes.mandates.filter(
                (m) => m.status === 'proposed' || m.status === 'paused_budget',
              )
            : [];
        setNeedsYouItems(nextItems);
        setSuggestions(nextSuggestions);
        setPendingMandates(nextPendingMandates);
        if (isArgos && briefRes && typeof briefRes === 'object' && 'donePerAgent' in briefRes) {
          setArgosBrief(briefRes);
          setBatchSelections((prev) => {
            const next: Record<string, string> = {};
            for (const dec of briefRes.needsYouBatch ?? []) {
              const existing = prev[dec.id];
              const fallbackOpt =
                dec.options.find((o) => o.recommended)?.id ?? dec.options[0]?.id ?? '';
              if (existing || fallbackOpt) {
                next[dec.id] = existing || fallbackOpt;
              }
            }
            return next;
          });
        } else {
          setArgosBrief(null);
        }
      } catch (err: unknown) {
        console.warn('[AgentProactiveBriefing] Failed to load briefing:', err);
      }
    },
    [agentId, briefPeriod, isArgos],
  );

  useEffect(() => {
    setNeedsYouItems([]);
    setSuggestions([]);
    setArgosBrief(null);
    setPendingMandates([]);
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

  const hasArgosBriefContent = Boolean(
    isArgos && (argosBrief || pendingMandates.length > 0),
  );

  if (
    inspectorVisible ||
    (needsYouItems.length === 0 && suggestions.length === 0 && !hasArgosBriefContent)
  ) {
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
  if (isArgos && pendingMandates.length > 0) {
    summaryParts.push(
      isEs
        ? `${pendingMandates.length} mandato${pendingMandates.length === 1 ? '' : 's'} pendiente${pendingMandates.length === 1 ? '' : 's'}`
        : `${pendingMandates.length} pending mandate${pendingMandates.length === 1 ? '' : 's'}`,
    );
  }
  if (summaryParts.length === 0 && isArgos && argosBrief) {
    const doneTotal = argosBrief.donePerAgent.reduce((acc, g) => acc + g.totalDoneCount, 0);
    const pendingTotal = argosBrief.pendingItems.totalCount;
    summaryParts.push(isEs ? 'Resumen de Argos' : 'Argos brief');
    if (doneTotal > 0) {
      summaryParts.push(isEs ? `${doneTotal} completadas` : `${doneTotal} done`);
    }
    if (argosBrief.readyToReview.length > 0) {
      summaryParts.push(
        isEs
          ? `${argosBrief.readyToReview.length} listas`
          : `${argosBrief.readyToReview.length} ready`,
      );
    }
    if (pendingTotal > 0) {
      summaryParts.push(isEs ? `${pendingTotal} pendientes` : `${pendingTotal} pending`);
    }
  }
  const summaryLabel = summaryParts.join(' · ');

  const handlePeriodChange = (nextPeriod: ArgosBriefPeriod) => {
    setBriefPeriod(nextPeriod);
    void loadBriefing(true, nextPeriod);
  };

  const handleUndoAction = async (
    threadId: string,
    entryId: string,
    checkpointRef?: string | null,
  ) => {
    if (busyKey) return;
    setBusyKey(`undo:${entryId}`);
    setError(null);
    try {
      const res = await undoAutonomousAction(threadId, entryId, checkpointRef);
      if (res && res.restored === false && res.error) {
        setError(res.error);
      }
      await loadBriefing(true);
    } catch (err: unknown) {
      setError(formatBriefingError(err, t));
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchApply = async () => {
    if (busyKey || !argosBrief || argosBrief.needsYouBatch.length === 0) return;
    const decisions: BatchDecisionInput[] = argosBrief.needsYouBatch
      .map((dec: ArgosNeedsYouDecision) => {
        const selectedOption = batchSelections[dec.id];
        if (!selectedOption) return null;
        return {
          agentId: dec.agentId,
          itemId: dec.id,
          expectedVersion: dec.version,
          optionId: selectedOption,
          resumeThread: true,
        };
      })
      .filter((d): d is NonNullable<typeof d> => d !== null);

    if (decisions.length === 0) return;
    setBusyKey('batch-needs-you');
    setError(null);
    try {
      const res = await batchAnswerArgosNeedsYou(decisions);
      if (res.brief) {
        setArgosBrief(res.brief);
      } else {
        await loadBriefing(true);
      }
      if (res.failedCount > 0) {
        setError(
          isEs
            ? `${res.failedCount} decisiones no pudieron aplicarse.`
            : `${res.failedCount} decision(s) could not be applied.`,
        );
      }
    } catch (err: unknown) {
      setError(formatBriefingError(err, t));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = reminderTitle.trim();
    if (!cleanTitle || busyKey) return;
    setBusyKey('create-reminder');
    setError(null);
    try {
      await createArgosReminder({
        ownerThreadId: agentId || 'argos-brief',
        agentId,
        kind: reminderKind,
        title: cleanTitle,
        message: cleanTitle,
        tier: reminderTier,
        when: reminderKind === 'time' ? reminderWhen.trim() || 'en 30 minutos' : undefined,
        tzOffsetMinutes: -new Date().getTimezoneOffset(),
        targetThreadId:
          reminderKind === 'condition' ? reminderTargetThread.trim() || undefined : undefined,
        conditionLabel: reminderKind === 'condition' ? cleanTitle : undefined,
      });
      setReminderTitle('');
      setReminderWhen('');
      setReminderTargetThread('');
      setShowReminderComposer(false);
      await loadBriefing(true);
    } catch (err: unknown) {
      setError(formatBriefingError(err, t));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelReminder = async (reminderId: string) => {
    if (busyKey) return;
    setBusyKey(`cancel-rem:${reminderId}`);
    setError(null);
    try {
      await cancelArgosReminder(reminderId);
      await loadBriefing(true);
    } catch (err: unknown) {
      setError(formatBriefingError(err, t));
    } finally {
      setBusyKey(null);
    }
  };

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

          {isArgos && hasArgosBriefContent && (
            <div className="argos-brief" data-testid="argos-brief-panel">
              {argosBrief && (
                <div className="argos-brief__header">
                  <div
                    className="argos-brief__periods"
                    role="group"
                    aria-label={isEs ? 'Período del resumen' : 'Brief period'}
                  >
                    {(
                      [
                        ['morning', isEs ? 'Mañana' : 'Morning'],
                        ['evening', isEs ? 'Tarde/Noche' : 'Evening'],
                        ['on_demand', isEs ? 'Ahora' : 'On demand'],
                      ] as const
                    ).map(([periodKey, label]) => (
                      <button
                        key={periodKey}
                        type="button"
                        data-testid={`argos-brief-period-${periodKey}`}
                        className={`argos-brief__period-btn${
                          briefPeriod === periodKey ? ' argos-brief__period-btn--active' : ''
                        }`}
                        onClick={() => handlePeriodChange(periodKey)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="argos-brief__cost-pill" data-testid="argos-brief-cost">
                    <Coins size={12} aria-hidden="true" />
                    <span>
                      {isEs ? 'Costo:' : 'Spent:'}{' '}
                      <strong>${argosBrief.costSpent.totalUsd.toFixed(2)}</strong>
                    </span>
                    <span>·</span>
                    <span>
                      {argosBrief.costSpent.totalTokens.toLocaleString()}{' '}
                      {isEs ? 'tokens' : 'tokens'}
                    </span>
                  </div>
                </div>
              )}

              <div className="argos-brief__grid">
                {pendingMandates.length > 0 && (
                  <article
                    className="argos-brief__card argos-brief__card--wide"
                    data-testid="argos-brief-mandates"
                  >
                    <div className="argos-brief__card-head">
                      <h3 className="argos-brief__card-title">
                        <ShieldAlert size={13} aria-hidden="true" />
                        <span>{isEs ? 'Mandatos por autorizar' : 'Pending mandates'}</span>
                      </h3>
                      <span className="argos-brief__count-badge">{pendingMandates.length}</span>
                    </div>
                    <div className="argos-brief__list">
                      {pendingMandates.map((mandate) => (
                        <MandateApprovalCard
                          key={mandate.id}
                          mandate={mandate}
                          onAuthorized={(updated) => {
                            setPendingMandates((prev) =>
                              prev.filter((m) => m.id !== updated.id),
                            );
                            void loadBriefing(true);
                          }}
                          onDeclined={(updated) => {
                            setPendingMandates((prev) =>
                              prev.filter((m) => m.id !== updated.id),
                            );
                            void loadBriefing(true);
                          }}
                          onError={(msg) => setError(msg)}
                        />
                      ))}
                    </div>
                  </article>
                )}

                {argosBrief && (
                  <>
                <article className="argos-brief__card" data-testid="argos-brief-done-per-agent">
                  <div className="argos-brief__card-head">
                    <h3 className="argos-brief__card-title">
                      <CheckCircle2 size={13} aria-hidden="true" />
                      <span>{isEs ? 'Qué hizo cada agente' : 'What each agent did'}</span>
                    </h3>
                    <span className="argos-brief__count-badge">
                      {argosBrief.donePerAgent.reduce((acc, g) => acc + g.totalDoneCount, 0)}
                    </span>
                  </div>
                  {argosBrief.donePerAgent.length === 0 ? (
                    <p className="argos-brief__muted">
                      {isEs
                        ? 'Sin acciones completadas registradas.'
                        : 'No completed actions recorded yet.'}
                    </p>
                  ) : (
                    <div className="argos-brief__list">
                      {argosBrief.donePerAgent.map((group) => (
                        <div
                          key={group.agentId}
                          className="argos-brief__agent-group"
                          data-testid={`argos-brief-agent-group-${group.agentId}`}
                        >
                          <div className="argos-brief__agent-head">
                            <span>{group.agentName}</span>
                            <span className="argos-brief__count-badge">{group.totalDoneCount}</span>
                          </div>
                          {group.completedItems.slice(0, 3).map((doneItem) => (
                            <div key={doneItem.id} className="argos-brief__action-row">
                              <span className="argos-brief__action-summary">{doneItem.title}</span>
                            </div>
                          ))}
                          {group.autonomousActions.slice(0, 3).map((act) => (
                            <div key={act.entryId} className="argos-brief__action-row">
                              <div className="argos-brief__action-meta">
                                <span className="argos-brief__action-summary">
                                  {act.actionSummary}
                                </span>
                                <span className="argos-brief__action-why">
                                  {act.why.decidingLabel}: {act.why.reason}
                                </span>
                              </div>
                              {act.undoable && !act.undone && (
                                <button
                                  type="button"
                                  className="argos-brief__mini-btn"
                                  data-testid={`argos-brief-undo-${act.entryId}`}
                                  disabled={busyKey === `undo:${act.entryId}`}
                                  onClick={() =>
                                    void handleUndoAction(
                                      act.threadId,
                                      act.entryId,
                                      act.checkpointRef,
                                    )
                                  }
                                >
                                  <RotateCcw size={11} aria-hidden="true" />
                                  <span>{isEs ? 'Deshacer' : 'Undo'}</span>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </article>

                <article className="argos-brief__card" data-testid="argos-brief-ready-review">
                  <div className="argos-brief__card-head">
                    <h3 className="argos-brief__card-title">
                      <GitBranch size={13} aria-hidden="true" />
                      <span>{isEs ? 'Listo para revisar' : 'Ready to review'}</span>
                    </h3>
                    <span className="argos-brief__count-badge">
                      {argosBrief.readyToReview.length}
                    </span>
                  </div>
                  {argosBrief.readyToReview.length === 0 ? (
                    <p className="argos-brief__muted">
                      {isEs
                        ? 'No hay ramas o mandatos listos para revisar.'
                        : 'No branches or mandates ready for review.'}
                    </p>
                  ) : (
                    <ul className="argos-brief__list">
                      {argosBrief.readyToReview.map((m) => (
                        <li key={m.id} className="argos-brief__action-row">
                          <div className="argos-brief__action-meta">
                            <span className="argos-brief__action-summary">{m.title}</span>
                            {m.worktreeBranch && (
                              <code className="argos-brief__branch-tag">{m.worktreeBranch}</code>
                            )}
                          </div>
                          <span className="argos-brief__muted">${m.spentUsd.toFixed(2)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </article>

                <article className="argos-brief__card" data-testid="argos-brief-pending">
                  <div className="argos-brief__card-head">
                    <h3 className="argos-brief__card-title">
                      <Layers size={13} aria-hidden="true" />
                      <span>{isEs ? 'Pendientes consolidados' : 'Pending consolidated'}</span>
                    </h3>
                    <span className="argos-brief__count-badge">
                      {argosBrief.pendingItems.totalCount}
                    </span>
                  </div>
                  <div className="argos-brief__pending-pills">
                    <span className="argos-brief__pending-chip">
                      {isEs ? 'Tareas ODD:' : 'ODD tasks:'}{' '}
                      {argosBrief.pendingItems.openOddTasks.length}
                    </span>
                    <span className="argos-brief__pending-chip">
                      {isEs ? 'Requiere tu atención:' : 'Needs You:'}{' '}
                      {argosBrief.pendingItems.openNeedsYouCount}
                    </span>
                    <span className="argos-brief__pending-chip">
                      {isEs ? 'Ramas sin fusionar:' : 'Unmerged branches:'}{' '}
                      {argosBrief.pendingItems.unmergedMandateBranches.length}
                    </span>
                    <span className="argos-brief__pending-chip">
                      {isEs ? 'Repos con cambios:' : 'Dirty repos:'}{' '}
                      {argosBrief.pendingItems.dirtyGitWorkspaces.length}
                    </span>
                  </div>
                </article>

                {argosBrief.needsYouBatch.length > 0 && (
                  <article
                    className="argos-brief__card argos-brief__card--wide"
                    data-testid="argos-brief-batch-decisions"
                  >
                    <div className="argos-brief__card-head">
                      <h3 className="argos-brief__card-title">
                        <AlertCircle size={13} aria-hidden="true" />
                        <span>
                          {isEs ? 'Decisiones en lote (Needs You)' : 'Batch decisions (Needs You)'}
                        </span>
                      </h3>
                      <button
                        type="button"
                        className="argos-brief__primary-btn"
                        data-testid="argos-brief-batch-apply"
                        disabled={busyKey === 'batch-needs-you'}
                        onClick={() => void handleBatchApply()}
                      >
                        <span>
                          {isEs
                            ? `Aplicar decisiones (${argosBrief.needsYouBatch.length})`
                            : `Apply decisions (${argosBrief.needsYouBatch.length})`}
                        </span>
                      </button>
                    </div>
                    <div className="argos-brief__list">
                      {argosBrief.needsYouBatch.map((dec) => {
                        const selectedOpt = batchSelections[dec.id] ?? '';
                        return (
                          <div
                            key={dec.id}
                            className="argos-brief__batch-row"
                            data-testid={`argos-brief-batch-item-${dec.id}`}
                          >
                            <div className="argos-brief__batch-top">
                              <span className="argos-brief__batch-title">{dec.title}</span>
                              <span className="argos-brief__batch-agent">{dec.agentName}</span>
                            </div>
                            {dec.question && (
                              <p className="argos-brief__muted">{dec.question}</p>
                            )}
                            {dec.options.length > 0 && (
                              <div className="argos-brief__batch-options">
                                {dec.options.map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    className={`argos-brief__option-chip${
                                      selectedOpt === opt.id
                                        ? ' argos-brief__option-chip--selected'
                                        : ''
                                    }`}
                                    onClick={() =>
                                      setBatchSelections((prev) => ({
                                        ...prev,
                                        [dec.id]: opt.id,
                                      }))
                                    }
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </article>
                )}

                <article
                  className="argos-brief__card argos-brief__card--wide"
                  data-testid="argos-brief-reminders"
                >
                  <div className="argos-brief__card-head">
                    <h3 className="argos-brief__card-title">
                      <BellRing size={13} aria-hidden="true" />
                      <span>{isEs ? 'Recordatorios' : 'Reminders'}</span>
                    </h3>
                    <button
                      type="button"
                      className="argos-brief__mini-btn"
                      data-testid="argos-brief-reminder-toggle"
                      onClick={() => setShowReminderComposer((prev) => !prev)}
                    >
                      <Clock size={11} aria-hidden="true" />
                      <span>
                        {showReminderComposer
                          ? isEs
                            ? 'Cerrar'
                            : 'Close'
                          : isEs
                            ? 'Nuevo recordatorio'
                            : 'New reminder'}
                      </span>
                    </button>
                  </div>

                  {showReminderComposer && (
                    <form
                      className="argos-brief__reminder-form"
                      data-testid="argos-brief-reminder-form"
                      onSubmit={(e) => void handleCreateReminder(e)}
                    >
                      <div className="argos-brief__reminder-row">
                        <button
                          type="button"
                          data-testid="argos-reminder-kind-time"
                          className={`argos-brief__option-chip${
                            reminderKind === 'time' ? ' argos-brief__option-chip--selected' : ''
                          }`}
                          onClick={() => setReminderKind('time')}
                        >
                          {isEs ? 'Por tiempo' : 'Time-based'}
                        </button>
                        <button
                          type="button"
                          data-testid="argos-reminder-kind-condition"
                          className={`argos-brief__option-chip${
                            reminderKind === 'condition'
                              ? ' argos-brief__option-chip--selected'
                              : ''
                          }`}
                          onClick={() => setReminderKind('condition')}
                        >
                          {isEs ? 'Cuando termine hilo' : 'When thread finishes'}
                        </button>
                        {(
                          [
                            ['now', isEs ? 'Ahora' : 'Now'],
                            ['digest', isEs ? 'Resumen' : 'Digest'],
                            ['silent', isEs ? 'Silencioso' : 'Silent'],
                          ] as const
                        ).map(([tierVal, tierLabel]) => (
                          <button
                            key={tierVal}
                            type="button"
                            data-testid={`argos-reminder-tier-${tierVal}`}
                            className={`argos-brief__option-chip${
                              reminderTier === tierVal ? ' argos-brief__option-chip--selected' : ''
                            }`}
                            onClick={() => setReminderTier(tierVal)}
                          >
                            {tierLabel}
                          </button>
                        ))}
                      </div>

                      <div className="argos-brief__reminder-row">
                        <input
                          type="text"
                          className="argos-brief__input"
                          data-testid="argos-reminder-title-input"
                          placeholder={
                            isEs
                              ? '¿Qué quieres que te recuerde?'
                              : 'What should Argos remind you about?'
                          }
                          value={reminderTitle}
                          onChange={(e) => setReminderTitle(e.target.value)}
                        />
                        {reminderKind === 'time' ? (
                          <input
                            type="text"
                            className="argos-brief__input"
                            data-testid="argos-reminder-when-input"
                            placeholder={
                              isEs ? 'Ej: mañana a las 10 / en 30 min' : 'e.g. tomorrow at 10 / in 30m'
                            }
                            value={reminderWhen}
                            onChange={(e) => setReminderWhen(e.target.value)}
                          />
                        ) : (
                          <input
                            type="text"
                            className="argos-brief__input"
                            data-testid="argos-reminder-thread-input"
                            placeholder={
                              isEs ? 'ID del hilo objetivo' : 'Target thread ID (e.g. thread-1)'
                            }
                            value={reminderTargetThread}
                            onChange={(e) => setReminderTargetThread(e.target.value)}
                          />
                        )}
                        <button
                          type="submit"
                          className="argos-brief__primary-btn"
                          data-testid="argos-reminder-submit"
                          disabled={!reminderTitle.trim() || busyKey === 'create-reminder'}
                        >
                          <span>{isEs ? 'Guardar' : 'Save'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {argosBrief.reminders.length === 0 ? (
                    <p className="argos-brief__muted">
                      {isEs ? 'No hay recordatorios activos.' : 'No active reminders.'}
                    </p>
                  ) : (
                    <ul className="argos-brief__list">
                      {argosBrief.reminders.map((rem) => (
                        <li
                          key={rem.id}
                          className="argos-brief__action-row"
                          data-testid={`argos-reminder-row-${rem.id}`}
                        >
                          <div className="argos-brief__action-meta">
                            <span className="argos-brief__action-summary">{rem.title}</span>
                            <span className="argos-brief__action-why">
                              {rem.kind} · {rem.status} · {rem.tier}
                              {rem.conditionLabel ? ` · ${rem.conditionLabel}` : ''}
                            </span>
                          </div>
                          {rem.status === 'pending' && (
                            <button
                              type="button"
                              className="argos-brief__mini-btn"
                              data-testid={`argos-reminder-cancel-${rem.id}`}
                              disabled={busyKey === `cancel-rem:${rem.id}`}
                              onClick={() => void handleCancelReminder(rem.id)}
                            >
                              <Trash2 size={11} aria-hidden="true" />
                              <span>{isEs ? 'Cancelar' : 'Cancel'}</span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </article>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export default AgentProactiveBriefing;
