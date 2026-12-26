import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  GitBranch,
  MessagesSquare,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';
import type { DecisionInboxItem } from './types';

export interface DecisionsTabProps {
  items: DecisionInboxItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onChooseOption: (item: DecisionInboxItem, optionId: string) => Promise<void>;
  onSendCustomReply: (item: DecisionInboxItem, reply: string) => Promise<void>;
  onApproveMandate: (item: DecisionInboxItem) => Promise<void>;
  onRejectMandate: (item: DecisionInboxItem) => Promise<void>;
  onOpenThread: (agentId: string, threadId: string) => void;
}

export const DecisionsTab: React.FC<DecisionsTabProps> = ({
  items,
  selectedId,
  onSelect,
  onChooseOption,
  onSendCustomReply,
  onApproveMandate,
  onRejectMandate,
  onOpenThread,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [customReply, setCustomReply] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  );

  useEffect(() => {
    setCustomReply('');
  }, [selectedItem?.id]);

  if (items.length === 0) {
    return (
      <div className="agent-triage__empty" data-testid="triage-decisions-empty">
        <CheckCircle2 size={16} strokeWidth={1.6} aria-hidden="true" />
        <h2 className="agent-triage__empty-title">{t('triageDecisionsEmptyTitle')}</h2>
        <p className="agent-triage__empty-desc">{t('triageDecisionsEmptyDesc')}</p>
      </div>
    );
  }

  const handleOptionClick = async (optionId: string) => {
    if (!selectedItem || busyKey) return;
    setBusyKey(`opt:${optionId}`);
    try {
      await onChooseOption(selectedItem, optionId);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customReply.trim();
    if (!selectedItem || !trimmed || busyKey) return;
    setBusyKey('reply');
    try {
      await onSendCustomReply(selectedItem, trimmed);
      setCustomReply('');
    } finally {
      setBusyKey(null);
    }
  };

  const handleMandateDecision = async (approve: boolean) => {
    if (!selectedItem || busyKey) return;
    setBusyKey(approve ? 'mandate-approve' : 'mandate-reject');
    try {
      if (approve) {
        await onApproveMandate(selectedItem);
      } else {
        await onRejectMandate(selectedItem);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="agent-triage__split" data-testid="triage-decisions-tab">
      <div
        className="agent-triage__rail"
        role="listbox"
        aria-label={t('triageDecisionsListAria')}
      >
        {items.map((item) => {
          const isSelected = selectedItem?.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`agent-triage__queue-item${
                isSelected ? ' agent-triage__queue-item--selected' : ''
              }`}
              onClick={() => onSelect(item.id)}
            >
              <div className="agent-triage__queue-top">
                <span className="agent-triage__queue-title">{item.title}</span>
              </div>
              <div className="agent-triage__queue-meta">
                <span>{item.agentName}</span>
                <span>·</span>
                <span>
                  {item.source === 'mandate_proposal'
                    ? t('triageSourceMandateProposal')
                    : t('triageSourceNeedsYou')}
                </span>
                {item.sensitiveModules.length > 0 ? (
                  <>
                    <span>·</span>
                    <span className="agent-triage__mono">{item.sensitiveModules[0]}</span>
                  </>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      <div className="agent-triage__detail">
        {selectedItem ? (
          <div className="agent-triage__document">
            <div className="agent-triage__section">
              <div className="agent-triage__detail-header">
                <h2 className="agent-triage__detail-title">{selectedItem.title}</h2>
                {selectedItem.linkedThreadId ? (
                  <button
                    type="button"
                    className="agent-triage__btn agent-triage__btn--compact"
                    onClick={() =>
                      onOpenThread(selectedItem.agentId, selectedItem.linkedThreadId!)
                    }
                  >
                    <MessagesSquare size={13} aria-hidden="true" />
                    <span>{t('triageReadyOpenThread')}</span>
                  </button>
                ) : null}
              </div>

              <div className="agent-triage__meta-line">
                <span className="agent-triage__meta-agent">{selectedItem.agentName}</span>
                <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                <span>
                  {selectedItem.source === 'mandate_proposal'
                    ? t('triageSourceMandateProposal')
                    : t('triageSourceNeedsYou')}
                </span>
                {selectedItem.worktreeBranch ? (
                  <>
                    <span className="agent-triage__meta-sep" aria-hidden="true">·</span>
                    <span className="agent-triage__meta-token">
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{selectedItem.worktreeBranch}</span>
                    </span>
                  </>
                ) : null}
                {selectedItem.sensitiveModules.map((mod) => (
                  <span key={mod} className="agent-triage__tag agent-triage__tag--danger">
                    <ShieldAlert size={11} aria-hidden="true" />
                    <span>{t('sensitiveModuleTag', { module: mod })}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="agent-triage__section">
              <p className="agent-triage__section-label">{t('triageDecisionsContextHeading')}</p>
              {selectedItem.question ? (
                <p className="agent-triage__summary-text">{selectedItem.question}</p>
              ) : null}
              {selectedItem.description ? (
                <p className="agent-triage__summary-text">{selectedItem.description}</p>
              ) : null}
              {selectedItem.scope ? (
                <p className="agent-triage__summary-text">
                  <strong>{t('triageDecisionsScopeLabel')}:</strong> {selectedItem.scope}
                </p>
              ) : null}
              {selectedItem.source === 'mandate_proposal' &&
              (selectedItem.estimatedTokens || selectedItem.estimatedMinutes) ? (
                <p className="agent-triage__subtitle agent-triage__mono">
                  <strong>{t('triageDecisionsEstimateLabel')}:</strong>{' '}
                  {t('triageDecisionsEstimateTokens', {
                    tokens: selectedItem.estimatedTokens ?? 0,
                    minutes: selectedItem.estimatedMinutes ?? 0,
                    usd: (selectedItem.estimatedCostUsd ?? 0).toFixed(2),
                  })}
                </p>
              ) : null}
            </div>

            <div className="agent-triage__section">
              <p className="agent-triage__section-label">{t('triageDecisionsOptionsHeading')}</p>

              {selectedItem.source === 'mandate_proposal' ? (
                <div className="agent-triage__actions-row">
                  <button
                    type="button"
                    className="agent-triage__btn agent-triage__btn--danger"
                    onClick={() => handleMandateDecision(false)}
                    disabled={busyKey !== null}
                  >
                    <X size={13} aria-hidden="true" />
                    <span>{t('triageDecisionsRejectMandate')}</span>
                  </button>
                  <button
                    type="button"
                    className="agent-triage__btn agent-triage__btn--primary"
                    onClick={() => handleMandateDecision(true)}
                    disabled={busyKey !== null}
                  >
                    <Check size={13} aria-hidden="true" />
                    <span>{t('triageDecisionsApproveMandate')}</span>
                  </button>
                </div>
              ) : (
                <>
                  {selectedItem.options.length > 0 ? (
                    <div className="agent-triage__options-grid">
                      {selectedItem.options.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className={`agent-triage__option-card${
                            opt.recommended ? ' agent-triage__option-card--recommended' : ''
                          }`}
                          onClick={() => handleOptionClick(opt.id)}
                          disabled={busyKey !== null}
                        >
                          <span className="agent-triage__option-label">
                            <span>{opt.label}</span>
                            {opt.recommended ? (
                              <span className="agent-triage__tag agent-triage__tag--accent">
                                {t('recommendedTag')}
                              </span>
                            ) : null}
                          </span>
                          {opt.description ? (
                            <span className="agent-triage__option-desc">{opt.description}</span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  <form className="agent-triage__steer-row" onSubmit={handleCustomSubmit}>
                    <input
                      type="text"
                      className="agent-triage__input"
                      value={customReply}
                      onChange={(e) => setCustomReply(e.target.value)}
                      placeholder={t('triageDecisionsCustomPlaceholder')}
                      aria-label={t('triageDecisionsCustomPlaceholder')}
                      disabled={busyKey !== null}
                    />
                    <button
                      type="submit"
                      className="agent-triage__btn agent-triage__btn--primary"
                      disabled={!customReply.trim() || busyKey !== null}
                    >
                      <Send size={13} aria-hidden="true" />
                      <span>
                        {busyKey === 'reply'
                          ? t('triageDecisionsSending')
                          : t('triageDecisionsSendReply')}
                      </span>
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="agent-triage__empty">
            <AlertCircle size={16} strokeWidth={1.6} aria-hidden="true" />
            <p className="agent-triage__empty-desc">{t('triageDecisionsSelectPrompt')}</p>
          </div>
        )}
      </div>
    </div>
  );
};
