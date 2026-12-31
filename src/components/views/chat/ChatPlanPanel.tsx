import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Copy,
  FileText,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { MarkdownMessage } from './MarkdownMessage';
import {
  dispatchPlanToSubagentTerminal,
  parseMarkdownPlanToOdd,
  buildVerificationPrompt,
} from '../../../lib/subagentDispatcher';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import './styles/chat-plan-panel.css';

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
  defaultExpanded?: boolean;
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

const DELEGATION_AGENTS = [
  { id: 'grok', name: 'Grok Build' },
  { id: 'codex', name: 'Codex' },
  { id: 'claude-code', name: 'Claude Code' },
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'open-code', name: 'OpenCode' },
] as const;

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
  defaultExpanded = false,
  onSend,
  onDismiss,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [formMode, setFormMode] = useState<'revise' | 'new' | null>(null);
  const [inputText, setInputText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [showSubagentMenu, setShowSubagentMenu] = useState(false);
  const [delegatedTask, setDelegatedTask] = useState<{ slug: string; relativePath: string } | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const subagentWrapRef = useRef<HTMLDivElement | null>(null);
  const contentId = useId();
  const inputId = useId();
  const isBusy = disabled || isSubmitting;

  useEffect(() => {
    if (!showSubagentMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (subagentWrapRef.current && !subagentWrapRef.current.contains(event.target as Node)) {
        setShowSubagentMenu(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowSubagentMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showSubagentMenu]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(plan.markdown);
      setCopied(true);
      setStatusMessage(t('copied'));
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
        setStatusMessage('');
      }, 1800);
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

  const statusText = PLAN_STATUS_KEYS[plan.status] ? t(PLAN_STATUS_KEYS[plan.status]) : plan.status;

  return (
    <section
      className={`chat-plan-panel chat-plan-panel--${plan.status}${
        expanded ? ' chat-plan-panel--expanded' : ''
      }`}
      data-testid="chat-plan-panel"
      aria-label={t('proposedPlanAria')}
    >
      <header className="chat-plan-panel__head">
        <button
          type="button"
          className="chat-plan-panel__title"
          aria-controls={expanded ? contentId : undefined}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? t('minimizeArtifact') : t('expandArtifact')}
        >
          <span className="chat-plan-panel__icon-tile" aria-hidden="true">
            <FileText size={13} strokeWidth={1.85} />
          </span>
          <span className="chat-plan-panel__title-text">
            {extractPlanTitle(plan.markdown, locale)}
          </span>
          <ChevronRight
            size={13}
            strokeWidth={2}
            className={`chat-plan-panel__chevron${expanded ? ' chat-plan-panel__chevron--open' : ''}`}
            aria-hidden="true"
          />
        </button>

        <div className="chat-plan-panel__meta">
          <span className="chat-plan-panel__rev">v{plan.revision}</span>
          <span className={`chat-plan-panel__status chat-plan-panel__status--${plan.status}`}>
            <i className="chat-plan-panel__status-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </span>
          {onDismiss ? (
            <button
              type="button"
              className="chat-plan-panel__close-btn"
              onClick={onDismiss}
              title={t('closeHideArtifact')}
              aria-label={t('closeHideArtifact')}
            >
              <X size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </header>

      {expanded ? (
        <>
          <div className="chat-plan-panel__markdown scroll-quiet" id={contentId}>
            <MarkdownMessage text={plan.markdown} />
          </div>

          <footer className="chat-plan-panel__actions">
            <div className="chat-plan-panel__secondary-actions">
              <button
                type="button"
                className="chat-plan-panel__btn"
                disabled={isBusy}
                onClick={() => setFormMode((m) => (m === 'revise' ? null : 'revise'))}
              >
                <RefreshCw size={11} aria-hidden="true" />
                <span>{t('revise')}</span>
              </button>

              <div className="chat-plan-panel__delegate" ref={subagentWrapRef}>
                <button
                  type="button"
                  className="chat-plan-panel__btn"
                  disabled={isBusy}
                  aria-haspopup="menu"
                  aria-expanded={showSubagentMenu}
                  title={t('delegateOddTitle')}
                  onClick={() => setShowSubagentMenu((v) => !v)}
                >
                  <Sparkles size={11} aria-hidden="true" />
                  <span>{t('delegateOddBtn')}</span>
                </button>
                {showSubagentMenu ? (
                  <div className="chat-plan-panel__delegate-menu" role="menu">
                    <div className="chat-plan-panel__delegate-header">
                      {t('chooseSubagent')}
                    </div>
                    {DELEGATION_AGENTS.map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        role="menuitem"
                        className="chat-plan-panel__delegate-item"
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
                        <span className="chat-plan-panel__delegate-id">{agent.id}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <span className="chat-plan-panel__divider" aria-hidden="true" />

              <button
                type="button"
                className="chat-plan-panel__btn chat-plan-panel__btn--ghost"
                onClick={handleCopy}
                title={copied ? t('copied') : t('copy')}
              >
                {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                <span>{copied ? t('copied') : t('copy')}</span>
              </button>
              <button
                type="button"
                className="chat-plan-panel__btn chat-plan-panel__btn--ghost"
                disabled={isBusy}
                onClick={() => setFormMode((m) => (m === 'new' ? null : 'new'))}
              >
                <span>{t('newPlan')}</span>
              </button>
            </div>

            <button
              type="button"
              className="chat-plan-panel__btn chat-plan-panel__btn--primary"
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
              <Play size={11} strokeWidth={2.4} aria-hidden="true" />
              <span>{isSubmitting ? t('startingEllipsis') : t('implement')}</span>
            </button>
          </footer>
        </>
      ) : null}

      {delegatedTask ? (
        <div className="chat-plan-panel__delegated">
          <span className="chat-plan-panel__delegated-path">
            {t('oddTaskLabel')} <code>{delegatedTask.relativePath}</code>
          </span>
          <button
            type="button"
            className="chat-plan-panel__btn chat-plan-panel__btn--primary"
            onClick={() => {
              const prompt = buildVerificationPrompt(delegatedTask.relativePath);
              void executeSend(prompt, { kind: 'new' });
            }}
          >
            {t('verifyWithOrchestrator')}
          </button>
        </div>
      ) : null}

      <span role="status" className="sr-only">
        {statusMessage}
      </span>

      {formMode ? (
        <form className="chat-plan-panel__form" onSubmit={handleFormSubmit}>
          <label className="chat-plan-panel__form-label" htmlFor={inputId}>
            {formMode === 'new'
              ? t('newPlanPromptLabel')
              : t('revisePlanPromptLabel')}
          </label>
          <textarea
            id={inputId}
            className="chat-plan-panel__textarea"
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
              className="chat-plan-panel__btn"
              disabled={isSubmitting}
              onClick={() => setFormMode(null)}
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              className="chat-plan-panel__btn chat-plan-panel__btn--primary"
              disabled={isBusy || !inputText.trim()}
            >
              <Send size={12} aria-hidden="true" />
              <span>{formMode === 'new' ? t('createPlan') : t('revisePlan')}</span>
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
};
