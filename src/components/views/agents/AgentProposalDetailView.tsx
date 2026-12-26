import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  Maximize2,
  MessagesSquare,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  answerAgentWorkItem,
  isSensitiveApprovalItem,
  type AgentItemsRailSummary,
  type AgentWorkItem,
  type AgentWorkItemStatus,
} from '../../../lib/ipc/agentItems';
import {
  acceptAgentSuggestion,
  dismissAgentSuggestion,
  type AgentSuggestion,
} from '../../../lib/ipc/agentSuggestions';
import { openFileInRightDock } from '../../../lib/filePreviewNav';
import { useMessages, type MessageParams } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { MarkdownMessage } from '../chat/MarkdownMessage';
import './agent-proposal-detail.css';

export type InspectedAgentEntry =
  | { kind: 'suggestion'; suggestion: AgentSuggestion }
  | { kind: 'item'; item: AgentWorkItem };

export interface AgentProposalDetailViewProps {
  agentId: string;
  entry: InspectedAgentEntry;
  onBack: () => void;
  onStartSuggestionInChat?: (suggestion: AgentSuggestion) => void | Promise<void>;
  onSuggestionResolved?: (suggestionId: string, action: 'accepted' | 'dismissed') => void;
  onItemUpdated?: (item: AgentWorkItem, summary?: AgentItemsRailSummary) => void;
  onOpenThread?: (threadId: string) => void;
}

type AgentControlPanelMessageKey = keyof typeof agentControlPanelMessages.en;
type TranslateFn = (key: AgentControlPanelMessageKey, params?: MessageParams) => string;

const STATUS_LABEL_KEYS: Record<AgentWorkItemStatus, AgentControlPanelMessageKey> = {
  planned: 'statusPlanned',
  working: 'statusWorking',
  waiting: 'statusWaiting',
  needs_you: 'statusNeedsYou',
  done: 'statusDone',
  canceled: 'statusCanceled',
};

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

function formatGateLabel(gateKind: string | null | undefined, t: TranslateFn): string {
  if (gateKind === 'live_tool_approval') return t('gateLiveTool');
  if (gateKind === 'worktree_merge_approval') return t('gateWorktreeMerge');
  if (gateKind === 'commit_approval') return t('gateCommit');
  if (gateKind === 'campaign_launch_approval') return t('gateCampaignLaunch');
  return gateKind ? gateKind.replace(/_/g, ' ') : t('gateSensitiveFallback');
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

function formatActionError(err: unknown, t: TranslateFn): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return t('errorUnexpected');
}

export const AgentProposalDetailView: React.FC<AgentProposalDetailViewProps> = ({
  agentId,
  entry,
  onBack,
  onStartSuggestionInChat,
  onSuggestionResolved,
  onItemUpdated,
  onOpenThread,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [customReply, setCustomReply] = useState('');

  useEffect(() => {
    setError(null);
    setBusyAction(null);
    setCopied(false);
    setCustomReply('');
  }, [entry]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  const handleCopyPrompt = async (text: string) => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (err: unknown) {
      console.warn('[AgentProposalDetailView] Failed to copy prompt:', err);
      setError(t('detailCopyPromptError'));
    }
  };

  const handleAcceptSuggestion = async (suggestion: AgentSuggestion) => {
    if (busyAction) return;
    setBusyAction('accept');
    setError(null);
    try {
      await acceptAgentSuggestion(agentId, suggestion.id);
      onSuggestionResolved?.(suggestion.id, 'accepted');
      if (onStartSuggestionInChat) {
        await onStartSuggestionInChat(suggestion);
      }
      setModalOpen(false);
      onBack();
    } catch (err: unknown) {
      console.warn('[AgentProposalDetailView] Failed to accept suggestion:', err);
      setError(t('detailStartProposalError', { error: formatActionError(err, t) }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDismissSuggestion = async (suggestion: AgentSuggestion) => {
    if (busyAction) return;
    setBusyAction('dismiss');
    setError(null);
    try {
      await dismissAgentSuggestion(agentId, suggestion.id);
      onSuggestionResolved?.(suggestion.id, 'dismissed');
      setModalOpen(false);
      onBack();
    } catch (err: unknown) {
      console.warn('[AgentProposalDetailView] Failed to dismiss suggestion:', err);
      setError(t('detailDismissProposalError', { error: formatActionError(err, t) }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickReply = async (item: AgentWorkItem, optionId: string) => {
    if (busyAction) return;
    setBusyAction(`option:${optionId}`);
    setError(null);
    try {
      const res = await answerAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        optionId,
      });
      if (res?.item) {
        onItemUpdated?.(res.item, res.summary);
      }
    } catch (err: unknown) {
      console.warn('[AgentProposalDetailView] Failed to submit option:', err);
      setError(t('detailSubmitDecisionError', { error: formatActionError(err, t) }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCustomReply = async (item: AgentWorkItem) => {
    const trimmed = customReply.trim();
    if (!trimmed || busyAction) return;
    setBusyAction('custom');
    setError(null);
    try {
      const res = await answerAgentWorkItem({
        agentId,
        itemId: item.id,
        expectedVersion: item.version,
        answer: trimmed,
      });
      setCustomReply('');
      if (res?.item) {
        onItemUpdated?.(res.item, res.summary);
      }
    } catch (err: unknown) {
      console.warn('[AgentProposalDetailView] Failed to submit custom reply:', err);
      setError(t('detailSubmitReplyError', { error: formatActionError(err, t) }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleInspectThread = (threadId: string) => {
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

  const renderDetailBody = () => {
    if (entry.kind === 'suggestion') {
      const { suggestion } = entry;
      const isExternalLink = Boolean(
        suggestion.link &&
          (suggestion.link.startsWith('http://') || suggestion.link.startsWith('https://')),
      );
      const isBusy = busyAction !== null;

      const summaryText = suggestion.summary?.trim() ?? '';
      const technicalText =
        suggestion.technicalDetails?.trim() || suggestion.why?.trim() || '';
      const showTechnicalSection =
        Boolean(technicalText) && technicalText !== summaryText;
      const hasTwoLayerFields = Boolean(summaryText || suggestion.technicalDetails?.trim());
      const isHighImpact = suggestion.impact === 'high';

      return (
        <div className="agent-proposal-detail__content" data-testid="agent-proposal-detail-suggestion">
          <div className="agent-proposal-detail__hero agent-proposal-detail__hero--accent">
            <div className="agent-proposal-detail__meta-row">
              <span className="agent-proposal-detail__badge agent-proposal-detail__badge--accent">
                <Sparkles size={12} aria-hidden="true" />
                <span>{t('suggestionsProposalBadge')}</span>
              </span>
              {isHighImpact && (
                <span
                  className="agent-proposal-detail__badge"
                  data-testid="detail-suggestion-impact-high"
                >
                  {t('suggestionsImpactHigh')}
                </span>
              )}
              {suggestion.createdAtUnixMs > 0 && (
                <span className="agent-proposal-detail__time">
                  {formatCreatedAt(suggestion.createdAtUnixMs, t)}
                </span>
              )}
            </div>
            <h3 className="agent-proposal-detail__title">{suggestion.title}</h3>
          </div>

          {error && (
            <div className="agent-proposal-detail__error" role="alert">
              {error}
            </div>
          )}

          {summaryText && (
            <section
              className="agent-proposal-detail__section"
              aria-label={t('detailSummaryHeading')}
              data-testid="detail-suggestion-summary"
            >
              <h4 className="agent-proposal-detail__section-title">
                {t('detailSummaryHeading')}
              </h4>
              <div className="agent-proposal-detail__markdown">
                <MarkdownMessage
                  text={summaryText}
                  workspaceId={suggestion.workspaceId ?? null}
                />
              </div>
            </section>
          )}

          {showTechnicalSection && (
            <section
              className="agent-proposal-detail__section"
              aria-label={hasTwoLayerFields ? t('detailTechnicalHeading') : t('detailWhyHeading')}
              data-testid="detail-suggestion-technical"
            >
              <h4 className="agent-proposal-detail__section-title">
                {hasTwoLayerFields ? t('detailTechnicalHeading') : t('detailWhyHeading')}
              </h4>
              <div className="agent-proposal-detail__markdown">
                <MarkdownMessage
                  text={technicalText}
                  workspaceId={suggestion.workspaceId ?? null}
                />
              </div>
            </section>
          )}

          {suggestion.ask && (
            <section
              className="agent-proposal-detail__section"
              aria-label={hasTwoLayerFields ? t('detailSpecHeading') : t('detailKickoffHeading')}
            >
              <div className="agent-proposal-detail__section-head">
                <h4 className="agent-proposal-detail__section-title">
                  {hasTwoLayerFields ? t('detailSpecHeading') : t('detailKickoffHeading')}
                </h4>
                <button
                  type="button"
                  className="agent-proposal-detail__copy-btn"
                  onClick={() => void handleCopyPrompt(suggestion.ask)}
                >
                  {copied ? (
                    <>
                      <Check size={12} aria-hidden="true" />
                      <span>{t('detailCopied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy size={12} aria-hidden="true" />
                      <span>{t('detailCopyPrompt')}</span>
                    </>
                  )}
                </button>
              </div>
              <div className="agent-proposal-detail__markdown agent-proposal-detail__markdown--prompt">
                <MarkdownMessage
                  text={suggestion.ask}
                  workspaceId={suggestion.workspaceId ?? null}
                />
              </div>
            </section>
          )}

          {suggestion.link && (
            <section
              className="agent-proposal-detail__section"
              aria-label={t('detailReferenceHeading')}
            >
              <h4 className="agent-proposal-detail__section-title">
                {t('detailReferenceHeading')}
              </h4>
              {isExternalLink ? (
                <a
                  className="agent-proposal-detail__link"
                  href={suggestion.link}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>{suggestion.link}</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="agent-proposal-detail__link"
                  onClick={() =>
                    openFileInRightDock({
                      candidate: suggestion.link!,
                      workspaceId: suggestion.workspaceId ?? null,
                    })
                  }
                >
                  <FileCode2 size={12} aria-hidden="true" />
                  <span>{suggestion.link}</span>
                </button>
              )}
            </section>
          )}

          <div className="agent-proposal-detail__footer">
            <button
              type="button"
              className="agent-proposal-detail__btn agent-proposal-detail__btn--primary"
              disabled={isBusy}
              onClick={() => void handleAcceptSuggestion(suggestion)}
            >
              {t('suggestionsStartInChat')}
            </button>
            <button
              type="button"
              className="agent-proposal-detail__btn"
              disabled={isBusy}
              onClick={() => void handleDismissSuggestion(suggestion)}
            >
              {t('suggestionsDismiss')}
            </button>
          </div>
        </div>
      );
    }

    const { item } = entry;
    const isSensitive = isSensitiveApprovalItem(item);
    const isNeedsYou = item.status === 'needs_you';
    const sensitiveModules = (item.sensitiveModules ?? []).filter(Boolean);
    const targetPaths = (item.targetPaths ?? []).filter(Boolean);
    const statusLabelKey = STATUS_LABEL_KEYS[item.status as AgentWorkItemStatus];
    const statusLabel = statusLabelKey ? t(statusLabelKey) : item.status;
    const hasTechMeta =
      targetPaths.length > 0 ||
      Boolean(item.commandPreview) ||
      Boolean(item.diffStat) ||
      Boolean(item.worktreeBranch) ||
      Boolean(item.externalUrl);
    const isBusy = busyAction !== null;

    return (
      <div className="agent-proposal-detail__content" data-testid="agent-proposal-detail-item">
        <div
          className={`agent-proposal-detail__hero ${
            isSensitive
              ? 'agent-proposal-detail__hero--sensitive'
              : isNeedsYou
                ? 'agent-proposal-detail__hero--warning'
                : 'agent-proposal-detail__hero--neutral'
          }`}
        >
          <div className="agent-proposal-detail__meta-row">
            <span
              className={`agent-proposal-detail__badge agent-proposal-detail__badge--status-${item.status}`}
            >
              {isSensitive ? (
                <ShieldAlert size={12} aria-hidden="true" />
              ) : (
                <AlertCircle size={12} aria-hidden="true" />
              )}
              <span>{statusLabel}</span>
            </span>
            {isSensitive && (
              <span className="agent-proposal-detail__badge agent-proposal-detail__badge--sensitive">
                {formatGateLabel(item.gateKind, t)}
              </span>
            )}
            {sensitiveModules.map((mod) => (
              <span key={mod} className="agent-proposal-detail__module-pill">
                {t('sensitiveModuleTag', { module: mod })}
              </span>
            ))}
          </div>

          <h3 className="agent-proposal-detail__title">{item.title}</h3>
        </div>

        {error && (
          <div className="agent-proposal-detail__error" role="alert">
            {error}
          </div>
        )}

        {item.description && (
          <section
            className="agent-proposal-detail__section"
            aria-label={t('detailDetailsHeading')}
          >
            <h4 className="agent-proposal-detail__section-title">{t('detailDetailsHeading')}</h4>
            <div className="agent-proposal-detail__markdown">
              <MarkdownMessage text={item.description} />
            </div>
          </section>
        )}

        {item.question && (
          <section
            className="agent-proposal-detail__section"
            aria-label={t('detailQuestionHeading')}
          >
            <h4 className="agent-proposal-detail__section-title">
              {t('detailQuestionHeading')}
            </h4>
            <div className="agent-proposal-detail__markdown">
              <MarkdownMessage text={item.question} />
            </div>
          </section>
        )}

        {hasTechMeta && (
          <section
            className="agent-proposal-detail__section"
            aria-label={t('detailTechMetaAriaLabel')}
          >
            <h4 className="agent-proposal-detail__section-title">
              {t('detailTechContextHeading')}
            </h4>
            <div className="agent-proposal-detail__tech-meta">
              {targetPaths.length > 0 && (
                <div className="agent-proposal-detail__tech-line">
                  <strong>{t('detailTechPaths')}</strong>{' '}
                  <code>{targetPaths.join(', ')}</code>
                </div>
              )}
              {item.commandPreview && (
                <div className="agent-proposal-detail__tech-line">
                  <strong>{t('detailTechCommand')}</strong> <code>{item.commandPreview}</code>
                </div>
              )}
              {item.diffStat && (
                <div className="agent-proposal-detail__tech-line">
                  <strong>{t('detailTechDiff')}</strong> <span>{item.diffStat}</span>
                </div>
              )}
              {item.worktreeBranch && (
                <div className="agent-proposal-detail__tech-line">
                  <strong>{t('detailTechBranch')}</strong> <code>{item.worktreeBranch}</code>
                </div>
              )}
              {item.externalUrl && (
                <div className="agent-proposal-detail__tech-line">
                  <strong>{t('detailTechUrl')}</strong>{' '}
                  {item.externalUrl.startsWith('http://') ||
                  item.externalUrl.startsWith('https://') ? (
                    <a
                      className="agent-proposal-detail__link"
                      href={item.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {item.externalUrl}
                    </a>
                  ) : (
                    <code>{item.externalUrl}</code>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {isNeedsYou && Array.isArray(item.options) && item.options.length > 0 && (
          <section
            className="agent-proposal-detail__section"
            aria-label={t('detailOptionsAriaLabel')}
          >
            <h4 className="agent-proposal-detail__section-title">{t('detailOptionsHeading')}</h4>
            <div className="agent-proposal-detail__options">
              {item.options.map((opt) => {
                const isDeny = isSensitive && isDenyOptionId(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isBusy}
                    className={`agent-proposal-detail__option${
                      isDeny
                        ? ' agent-proposal-detail__option--danger'
                        : opt.recommended
                          ? ' agent-proposal-detail__option--recommended'
                          : ''
                    }`}
                    onClick={() => void handleQuickReply(item, opt.id)}
                  >
                    <span className="agent-proposal-detail__option-head">
                      <span className="agent-proposal-detail__option-dot" aria-hidden="true" />
                      <strong className="agent-proposal-detail__option-label">{opt.label}</strong>
                      {opt.recommended && (
                        <span className="agent-proposal-detail__option-tag">
                          {t('recommendedTag')}
                        </span>
                      )}
                    </span>
                    {opt.description && (
                      <span className="agent-proposal-detail__option-desc">{opt.description}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {isNeedsYou && !isSensitive && (
          <section
            className="agent-proposal-detail__section"
            aria-label={t('detailCustomReplyHeading')}
          >
            <h4 className="agent-proposal-detail__section-title">
              {t('detailCustomReplyHeading')}
            </h4>
            <div className="agent-proposal-detail__reply-box">
              <textarea
                className="agent-proposal-detail__textarea"
                rows={3}
                placeholder={t('detailCustomReplyPlaceholder')}
                aria-label={t('itemsCustomReplyAriaLabel', { title: item.title })}
                value={customReply}
                disabled={isBusy}
                onChange={(e) => setCustomReply(e.target.value)}
              />
              <button
                type="button"
                className="agent-proposal-detail__btn agent-proposal-detail__btn--primary"
                disabled={isBusy || !customReply.trim()}
                onClick={() => void handleCustomReply(item)}
              >
                {t('detailSendReply')}
              </button>
            </div>
          </section>
        )}

        {item.answer && (
          <div className="agent-proposal-detail__answer" data-testid="agent-proposal-detail-answer">
            <strong>{t('detailDecisionLabel')}</strong> {item.answer}
          </div>
        )}

        {(item.linkedCampaignId || item.linkedThreadId) && (
          <div className="agent-proposal-detail__footer">
            {item.linkedCampaignId && (
              <button
                type="button"
                className="agent-proposal-detail__btn"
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
                <Sparkles size={13} aria-hidden="true" />
                <span>{t('openInCampaigns')}</span>
              </button>
            )}
            {item.linkedThreadId && (
              <button
                type="button"
                className="agent-proposal-detail__btn"
                onClick={() => handleInspectThread(item.linkedThreadId!)}
              >
                <MessagesSquare size={13} aria-hidden="true" />
                <span>{t('itemsInspectThread')}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const modalTitle =
    entry.kind === 'suggestion' ? entry.suggestion.title : entry.item.title;

  return (
    <div className="agent-proposal-detail" data-testid="agent-proposal-detail">
      <div className="agent-proposal-detail__topbar">
        <button
          type="button"
          className="agent-proposal-detail__nav-btn"
          onClick={onBack}
          aria-label={t('detailBackAriaLabel')}
        >
          <ArrowLeft size={13} aria-hidden="true" />
          <span>{t('detailBack')}</span>
        </button>
        <button
          type="button"
          className="agent-proposal-detail__nav-btn"
          onClick={() => setModalOpen(true)}
          aria-label={t('detailExpandAriaLabel')}
        >
          <Maximize2 size={13} aria-hidden="true" />
          <span>{t('detailExpand')}</span>
        </button>
      </div>

      {renderDetailBody()}

      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="agent-proposal-modal-backdrop"
            data-testid="agent-proposal-modal-backdrop"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setModalOpen(false);
              }
            }}
          >
            <div
              className="agent-proposal-modal"
              role="dialog"
              aria-modal="true"
              aria-label={modalTitle}
              data-testid="agent-proposal-modal"
            >
              <header className="agent-proposal-modal__header">
                <span className="agent-proposal-modal__title">{modalTitle}</span>
                <button
                  type="button"
                  className="agent-control-panel__icon-btn"
                  aria-label={t('detailCloseModalAriaLabel')}
                  onClick={() => setModalOpen(false)}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </header>
              <div className="agent-proposal-modal__body">{renderDetailBody()}</div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};

export default AgentProposalDetailView;
