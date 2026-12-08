import React, { useState, useId } from 'react';
import { FileCodeIcon, ChevronRightIcon, CloseIcon } from './ChatIcons';
import { MarkdownMessage } from './MarkdownMessage';
import {
  dispatchPlanToSubagentTerminal,
  parseMarkdownPlanToOdd,
  buildVerificationPrompt,
} from '../../../lib/subagentDispatcher';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export type PlanStatus = 'ready' | 'revising' | 'implementing' | 'completed' | 'interrupted' | 'failed';

export interface ProposedPlan {
  id: string;
  revision: number;
  sourceTurnId?: string;
  markdown: string;
  status: PlanStatus;
}

export interface PlanActionPayload {
  kind: 'new' | 'revise' | 'implement';
  planId?: string;
  revision?: number;
}

export interface ChatPlanPanelProps {
  plan: ProposedPlan;
  disabled?: boolean;
  onSend: (text: string, planAction?: PlanActionPayload) => Promise<boolean | void> | void;
  onDismiss?: () => void;
}

const PLAN_STATUS_KEYS: Record<
  PlanStatus,
  | 'planStatusReady'
  | 'planStatusRevising'
  | 'planStatusImplementing'
  | 'planStatusCompleted'
  | 'planStatusInterrupted'
  | 'planStatusFailed'
> = {
  ready: 'planStatusReady',
  revising: 'planStatusRevising',
  implementing: 'planStatusImplementing',
  completed: 'planStatusCompleted',
  interrupted: 'planStatusInterrupted',
  failed: 'planStatusFailed',
};

function extractPlanTitle(markdown: string, locale: AppLocale): string {
  const fallback = translate(chatViewCoreMessages, 'proposedPlanTitle', undefined, locale);
  const line = markdown.split('\n').find((l) => l.trim().length > 0);
  if (!line) return fallback;
  const match = line.match(/^#+\s*(.+)$/);
  return match ? match[1].trim() : fallback;
}

export const ChatPlanPanel: React.FC<ChatPlanPanelProps> = ({
  plan,
  disabled = false,
  onSend,
  onDismiss,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const [expanded, setExpanded] = useState(false);
  const [formMode, setFormMode] = useState<'revise' | 'new' | null>(null);
  const [inputText, setInputText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [showSubagentMenu, setShowSubagentMenu] = useState(false);
  const [delegatedTask, setDelegatedTask] = useState<{ slug: string; relativePath: string } | null>(null);

  const contentId = useId();
  const inputId = useId();
  const isBusy = disabled || isSubmitting;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(plan.markdown);
      setStatusMessage(t('copied'));
      setTimeout(() => setStatusMessage(''), 2000);
    } catch {
      setStatusMessage(t('planCopyError'));
    }
  };

  const executeSend = async (text: string, action: PlanActionPayload) => {
    if (isBusy) return;
    setIsSubmitting(true);
    try {
      await onSend(text, action);
      setFormMode(null);
      setInputText('');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim()) return;
    const action: PlanActionPayload =
      formMode === 'new'
        ? { kind: 'new' }
        : { kind: 'revise', planId: plan.id, revision: plan.revision };
    void executeSend(inputText.trim(), action);
  };

  return (
    <section className="chat-plan-panel" aria-label={t('proposedPlanAria')}>
      <div className="chat-plan-panel__head">
        <button
          type="button"
          className="chat-plan-panel__title"
          aria-controls={expanded ? contentId : undefined}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? t('minimizeArtifact') : t('expandArtifact')}
        >
          <ChevronRightIcon
            size={10}
            strokeWidth={2.5}
            className={`chat-chevron chat-chevron--flip ${expanded ? 'chat-chevron--open' : ''}`}
          />
          <FileCodeIcon size={12} strokeWidth={2} />
          <span>{extractPlanTitle(plan.markdown, locale)}</span>
        </button>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span className="chat-plan-panel__status">
            v{plan.revision} · {PLAN_STATUS_KEYS[plan.status] ? t(PLAN_STATUS_KEYS[plan.status]) : plan.status}
          </span>
          {onDismiss && (
            <button
              type="button"
              className="chat-plan-panel__icon-btn chat-plan-panel__icon-btn--close"
              onClick={onDismiss}
              title={t('closeHideArtifact')}
              aria-label={t('closeHideArtifact')}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '3px',
                borderRadius: 'var(--vl-radius-xs, 4px)',
                transition: 'color 0.15s ease, background-color 0.15s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.color = 'var(--text-primary)';
                e.currentTarget.style.background = 'var(--hover-fill, rgba(255,255,255,0.08))';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.color = 'var(--text-secondary)';
                e.currentTarget.style.background = 'none';
              }}
            >
              <CloseIcon size={12} strokeWidth={2} />
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="chat-plan-panel__markdown" id={contentId}>
          <MarkdownMessage text={plan.markdown} />
        </div>
      )}

      {expanded && (
        <div className="chat-plan-panel__actions" style={{ position: 'relative' }}>
        <button
          type="button"
          className="secondary-button action-button--row chat-plan-panel__action"
          disabled={isBusy}
          onClick={() => setFormMode('revise')}
        >
          {t('revise')}
        </button>
        <button
          type="button"
          className="secondary-button action-button--row chat-plan-panel__action"
          onClick={handleCopy}
        >
          {t('copy')}
        </button>
        <button
          type="button"
          className="secondary-button action-button--row chat-plan-panel__action"
          disabled={isBusy}
          onClick={() => setFormMode('new')}
        >
          {t('newPlan')}
        </button>

        {/* ODD Subagent Delegation Dropdown */}
        <div style={{ position: 'relative', display: 'inline-block' }}>
          <button
            type="button"
            className="secondary-button action-button--row chat-plan-panel__action"
            disabled={isBusy}
            title={t('delegateOddTitle')}
            onClick={() => setShowSubagentMenu((v) => !v)}
          >
            {t('delegateOddBtn')}
          </button>
          {showSubagentMenu && (
            <div
              style={{
                position: 'absolute',
                right: 0,
                bottom: '100%',
                marginBottom: '4px',
                width: '180px',
                background: 'var(--glass-overlay-bg, var(--menu-plate, #1e1e1e))',
                border: '1px solid var(--glass-border, var(--panel-stroke, #333))',
                borderRadius: 'var(--control-radius, 8px)',
                boxShadow: 'var(--glass-shadow, 0 8px 24px rgba(0,0,0,0.5))',
                zIndex: 100,
                padding: '4px 0',
                fontSize: '12px',
              }}
            >
              <div
                style={{
                  padding: '4px 10px',
                  fontWeight: 600,
                  color: 'var(--text-secondary, #888)',
                  borderBottom: '1px solid var(--glass-border, var(--separator, #333))',
                }}
              >
                {t('chooseSubagent')}
              </div>
              {[
                { id: 'grok', name: 'Grok Build' },
                { id: 'codex', name: 'Codex' },
                { id: 'claude-code', name: 'Claude Code' },
                { id: 'antigravity', name: 'Antigravity' },
                { id: 'open-code', name: 'OpenCode' },
              ].map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '6px 10px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: 'transparent',
                    border: 'none',
                    color: 'inherit',
                    cursor: 'pointer',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--hover-fill, rgba(255,255,255,0.06))')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                  onClick={async () => {
                    setShowSubagentMenu(false);
                    const parsed = parseMarkdownPlanToOdd(plan.markdown);
                    const res = await dispatchPlanToSubagentTerminal({
                      title: parsed.title,
                      engine: agent.id,
                      objective: parsed.objective,
                      spec: parsed.spec,
                      constraints: parsed.constraints,
                      verificationSteps: parsed.verificationSteps,
                      acceptanceCriteria: parsed.acceptanceCriteria,
                      autoApprove: true,
                    });
                    if (res.success) {
                      setDelegatedTask({ slug: res.slug, relativePath: res.relativePath });
                      setStatusMessage(
                        t('delegatedToAgent', { name: agent.name, path: res.relativePath }),
                      );
                    }
                  }}
                >
                  <span>{agent.name}</span>
                  <span style={{ fontSize: '10px', opacity: 0.6, fontFamily: 'monospace' }}>{agent.id}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          className="secondary-button action-button--row chat-plan-panel__action"
          disabled={isBusy || plan.status !== 'ready'}
          title={t('implementPlanTitle')}
          onClick={() =>
            void executeSend('Implement the reviewed plan.', {
              kind: 'implement',
              planId: plan.id,
              revision: plan.revision,
            })
          }
        >
          {isSubmitting ? t('startingEllipsis') : t('implement')}
        </button>
      </div>
      )}

      {delegatedTask && (
        <div
          style={{
            margin: '8px 0 4px 0',
            padding: '6px 10px',
            background: 'var(--glass-elevated-bg, var(--block-fill, rgba(255,255,255,0.04)))',
            borderRadius: 'var(--control-radius, 8px)',
            border: '1px solid var(--glass-border, var(--block-stroke, #333))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '12px',
          }}
        >
          <span>
            {t('oddTaskLabel')} <code>{delegatedTask.relativePath}</code>
          </span>
          <button
            type="button"
            className="primary-button action-button--row"
            style={{ fontSize: '11px', padding: '3px 8px' }}
            onClick={() => {
              const prompt = buildVerificationPrompt(delegatedTask.relativePath);
              void executeSend(prompt, { kind: 'new' });
            }}
          >
            {t('verifyWithOrchestrator')}
          </button>
        </div>
      )}

      <span role="status" className="sr-only">
        {statusMessage}
      </span>

      {formMode ? (
        <form className="chat-plan-panel__form" onSubmit={handleFormSubmit}>
          <label htmlFor={inputId}>
            {formMode === 'new'
              ? t('newPlanPromptLabel')
              : t('revisePlanPromptLabel')}
          </label>
          <textarea
            id={inputId}
            className="ui-field ui-field--area"
            rows={3}
            maxLength={32000}
            disabled={isBusy}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={t('planInstructionsPlaceholder')}
          />
          <div className="chat-plan-panel__form-actions">
            <button
              type="button"
              className="ghost-button action-button--row"
              disabled={isSubmitting}
              onClick={() => setFormMode(null)}
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              className="primary-button action-button--row"
              disabled={isBusy || !inputText.trim()}
            >
              {formMode === 'new' ? t('createPlan') : t('revisePlan')}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
};
