import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Pause,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { runShowLogCommand } from '../../../lib/ipc/showCanvas';
import type {
  ShowChoiceBlock as ShowChoiceBlockType,
  ShowConfirmBlock as ShowConfirmBlockType,
  ShowLogBlock as ShowLogBlockType,
  ShowLogOutput,
} from '../../../lib/show/types';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './show-blocks-data.css';
import './show-panel.css';

export interface ShowChoiceAnswerPayload {
  optionIndex?: number;
  optionId?: string;
  optionLabel: string;
  freeText?: string;
}

export const ShowChoiceBlockView: React.FC<{
  block: ShowChoiceBlockType;
  onAnswer: (payload: ShowChoiceAnswerPayload) => Promise<void> | void;
  submitting?: boolean;
}> = ({ block, onAnswer, submitting = false }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const [freeOpen, setFreeOpen] = useState(false);
  const [freeText, setFreeText] = useState('');

  const answered = block.answered ?? null;
  const allowFreeText = block.allowFreeText !== false;

  const handleSendFree = async () => {
    const trimmed = freeText.trim();
    if (!trimmed) return;
    await onAnswer({
      optionLabel: trimmed,
      freeText: trimmed,
    });
    setFreeText('');
    setFreeOpen(false);
  };

  return (
    <section className="show-block show-choice" data-testid="show-choice-block">
      <p className="show-choice__prompt">{block.prompt}</p>

      <div className="show-choice__options">
        {block.options.map((opt, idx) => {
          const isSelected = Boolean(
            answered &&
              ((opt.id && answered.optionId === opt.id) || answered.label === opt.label)
          );
          const desc = opt.description ?? opt.preview;
          return (
            <button
              key={opt.id ?? `${opt.label}-${idx}`}
              type="button"
              className={`show-choice__option ${
                isSelected ? 'show-choice__option--selected' : ''
              }`}
              disabled={Boolean(answered) || submitting}
              onClick={() =>
                void onAnswer({
                  optionIndex: idx,
                  optionId: opt.id,
                  optionLabel: opt.label,
                })
              }
            >
              <span className="show-choice__keycap">{idx + 1}</span>
              <span>
                <span className="show-choice__label">{opt.label}</span>
                {desc ? <span className="show-choice__desc">{desc}</span> : null}
              </span>
            </button>
          );
        })}
      </div>

      {!answered && allowFreeText ? (
        freeOpen ? (
          <div className="show-choice__free-row">
            <input
              type="text"
              className="show-input"
              aria-label={t('showChoiceOtherAria')}
              placeholder={t('showChoiceOtherPlaceholder')}
              value={freeText}
              onChange={(e) => setFreeText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && freeText.trim()) {
                  e.preventDefault();
                  void handleSendFree();
                }
              }}
              disabled={submitting}
            />
            <button
              type="button"
              className="show-btn show-btn--md show-btn--primary"
              disabled={submitting || !freeText.trim()}
              onClick={() => void handleSendFree()}
            >
              <Send size={12} aria-hidden="true" />
              <span>{t('send')}</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="show-btn"
            disabled={submitting}
            onClick={() => setFreeOpen(true)}
          >
            {t('showChoiceOtherButton')}
          </button>
        )
      ) : null}

      {answered ? (
        <div className="show-receipt" data-testid="show-choice-receipt">
          <Check size={13} aria-hidden="true" />
          <span>{t('showChoiceAnswered', { label: answered.label })}</span>
        </div>
      ) : null}
    </section>
  );
};

export const ShowConfirmBlockView: React.FC<{
  block: ShowConfirmBlockType;
  onAnswer: (confirmed: boolean, note?: string) => Promise<void> | void;
  submitting?: boolean;
}> = ({ block, onAnswer, submitting = false }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const extended = block as ShowConfirmBlockType & {
    confirm_label?: string;
    decline_label?: string;
  };
  const confirmLabel = block.confirmLabel ?? extended.confirm_label ?? t('confirm');
  const declineLabel = block.declineLabel ?? extended.decline_label ?? t('cancel');
  const answered = block.answered ?? null;

  return (
    <section className="show-block show-confirm" data-testid="show-confirm-block">
      <p className="show-choice__prompt">{block.summary}</p>

      {block.consequence ? (
        <div className="show-confirm__consequence" data-testid="show-confirm-consequence">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{block.consequence}</span>
        </div>
      ) : null}

      {answered ? (
        <div
          className={`show-receipt ${answered.confirmed ? '' : 'show-receipt--declined'}`}
          data-testid="show-confirm-receipt"
        >
          {answered.confirmed ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <X size={13} aria-hidden="true" />
          )}
          <span>{answered.confirmed ? t('showConfirmConfirmed') : t('showConfirmDeclined')}</span>
        </div>
      ) : (
        <div className="show-row show-row--wrap">
          <button
            type="button"
            className="show-btn show-btn--md show-btn--primary"
            disabled={submitting}
            onClick={() => void onAnswer(true)}
          >
            <Check size={13} aria-hidden="true" />
            <span>{confirmLabel}</span>
          </button>
          <button
            type="button"
            className="show-btn show-btn--md show-btn--danger"
            disabled={submitting}
            onClick={() => void onAnswer(false)}
          >
            <X size={13} aria-hidden="true" />
            <span>{declineLabel}</span>
          </button>
        </div>
      )}
    </section>
  );
};

export const ShowLogBlockView: React.FC<{
  block: ShowLogBlockType;
  threadId: string;
  pane: string;
  blockIndex: number;
  readOnly?: boolean;
}> = ({ block, threadId, pane, blockIndex, readOnly = false }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const [approved, setApproved] = useState<boolean>(Boolean(block.approved));
  const [running, setRunning] = useState<boolean>(false);
  const [paused, setPaused] = useState<boolean>(false);
  const [output, setOutput] = useState<ShowLogOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);

  const runningRef = useRef(false);

  useEffect(() => {
    if (block.approved) {
      setApproved(true);
    }
  }, [block.approved]);

  const executeCommand = useCallback(async () => {
    if (readOnly || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    try {
      const result = await runShowLogCommand({
        threadId,
        pane,
        blockIndex,
        command: block.command,
        cwd: block.cwd,
        lines: block.lines,
        approved: true,
      });
      setApproved(true);
      setOutput(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ShowLogBlock] Failed executing log command:', err);
      setError(msg);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [block.command, block.cwd, block.lines, blockIndex, pane, threadId]);

  const refreshEverySec = typeof block.every === 'number' && block.every > 0 ? block.every : 0;

  useEffect(() => {
    if (readOnly || !approved || paused || refreshEverySec <= 0) return undefined;
    const poll = () => {
      if (!isWindowVisiblyActive()) return;
      void executeCommand();
    };
    const id = window.setInterval(poll, refreshEverySec * 1000);
    const unsubResume = subscribeWindowResume(poll);
    return () => {
      window.clearInterval(id);
      unsubResume();
    };
  }, [approved, executeCommand, paused, readOnly, refreshEverySec]);

  const streamText = output
    ? output.lines.length > 0
      ? output.lines.join('\n')
      : [output.stdout, output.stderr].filter(Boolean).join('\n') || t('showLogNoOutput')
    : '';

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(streamText);
      setCopied(true);
    } catch (err) {
      console.warn('[ShowLogBlock] Failed copying log output:', err);
      setCopied(true);
    }
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <section className="show-block show-log" data-testid="show-log-block">
      <div className="show-row--between">
        <div className="show-row show-row--wrap">
          <Terminal size={13} aria-hidden="true" />
          <code className="show-log__cmd">{block.command}</code>
          {refreshEverySec > 0 ? (
            <span className="show-block__badge">{t('showLogEverySec', { seconds: refreshEverySec })}</span>
          ) : null}
        </div>

        {approved ? (
          <div className="show-row show-row--wrap">
            {output ? (
              <span className="show-block__badge">
                {output.timedOut ? t('showLogTimedOut') : t('showLogExitCode', { code: output.exitCode ?? 0 })}
              </span>
            ) : null}
            {refreshEverySec > 0 ? (
              <button
                type="button"
                className="show-btn"
                onClick={() => setPaused((p) => !p)}
              >
                {paused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
                <span>{paused ? t('resume') : t('pause')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="show-btn"
              disabled={running || readOnly}
              onClick={() => void executeCommand()}
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>{t('refresh')}</span>
            </button>
            <button
              type="button"
              className="show-btn"
              disabled={!streamText}
              onClick={() => void handleCopy()}
            >
              {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              <span>{copied ? t('copied') : t('copy')}</span>
            </button>
          </div>
        ) : null}
      </div>

      {!approved ? (
        <div className="show-log__gate" data-testid="show-log-approval-gate">
          <div className="show-row">
            <ShieldAlert size={15} aria-hidden="true" />
            <p className="show-log__gate-title">
              {t('showLogGateTitle')}
            </p>
          </div>
          <p className="show-muted-note">
            {t('showLogGateDesc')}
          </p>
          <div>
            <button
              type="button"
              className="show-btn show-btn--md show-btn--primary"
              disabled={running || readOnly}
              onClick={() => void executeCommand()}
              data-testid="show-log-approve-btn"
            >
              <Play size={12} aria-hidden="true" />
              <span>{running ? t('showLogRunningBtn') : t('showLogApproveAndRun')}</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {error ? <div className="show-toast show-toast--error">{error}</div> : null}
          <pre className="show-log__terminal" data-testid="show-log-terminal">
            {running && !output ? t('showLogRunningOutput') : streamText}
          </pre>
        </>
      )}
    </section>
  );
};
