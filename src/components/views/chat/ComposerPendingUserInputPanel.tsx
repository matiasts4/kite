import { useEffect, useState } from 'react';
import { ArrowRight, Check, CornerDownLeft, Paperclip } from 'lucide-react';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import './styles/pending-user-input.css';

export interface PendingQuestion {
  id: string;
  header: string;
  options: string[];
  allowCustomAnswer?: boolean;
  allowAttachments?: boolean;
  multiSelect?: boolean;
}

export function ComposerPendingUserInputPanel({
  questions,
  onSubmit,
}: {
  questions: PendingQuestion[];
  onSubmit: (answers: Record<string, string>) => void;
}) {
  const { t } = useMessages(chatComposerToolsMessages);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [selectedMulti, setSelectedMulti] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState('');
  const question = questions[index];

  const advanceOrSubmit = (nextAnswers: Record<string, string>) => {
    setAnswers(nextAnswers);
    setCustom('');
    if (index + 1 < questions.length) {
      setIndex(index + 1);
      return;
    }
    onSubmit(nextAnswers);
  };

  const choose = (option: string) => {
    if (!question) return;
    if (question.multiSelect) {
      const current = selectedMulti[question.id] ?? [];
      const exists = current.includes(option);
      const nextList = exists ? current.filter((item) => item !== option) : [...current, option];
      setSelectedMulti((prev) => ({ ...prev, [question.id]: nextList }));
      setAnswers((prev) => ({ ...prev, [question.id]: nextList.join(', ') }));
      return;
    }
    const next = { ...answers, [question.id]: option };
    advanceOrSubmit(next);
  };

  const handleCustomSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = custom.trim();
    if (!question || !trimmed) return;
    const next = { ...answers, [question.id]: trimmed };
    advanceOrSubmit(next);
  };

  const handleMultiContinue = () => {
    if (!question) return;
    const currentList = selectedMulti[question.id] ?? [];
    const customTrimmed = custom.trim();
    const combined = customTrimmed ? [...currentList, customTrimmed] : currentList;
    const next = {
      ...answers,
      ...(combined.length > 0 ? { [question.id]: combined.join(', ') } : {}),
    };
    advanceOrSubmit(next);
  };

  useEffect(() => {
    if (!question || question.multiSelect) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const digit = Number(event.key);
      if (!Number.isInteger(digit) || digit < 1 || digit > 9) return;
      const option = question.options[digit - 1];
      if (!option) return;
      event.preventDefault();
      choose(option);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [question, index, answers, questions.length, onSubmit]);

  if (!question) return null;

  const activeMultiSelections = selectedMulti[question.id] ?? [];
  const hasFooter = Boolean(question.allowAttachments || question.multiSelect);
  const progressPct = questions.length > 0 ? Math.round(((index + 1) / questions.length) * 100) : 100;

  return (
    <section
      className="pending-input-card"
      data-testid="composer-pending-user-input"
      aria-label={t('agentQuestionAria')}
      style={{ '--question-progress': `${progressPct}%` } as React.CSSProperties}
    >
      <div className="pending-input-card__rail" aria-hidden="true">
        <span className="pending-input-card__rail-fill" />
      </div>

      <header className="pending-input-card__head">
        <div className="pending-input-card__meta-row">
          <div className="pending-input-card__progress">
            {questions.length > 1 ? (
              <span className="pending-input-card__bars" aria-hidden="true">
                {questions.map((q, qIdx) => (
                  <span
                    key={q.id}
                    className={`pending-input-card__bar${
                      qIdx < index
                        ? ' pending-input-card__bar--done'
                        : qIdx === index
                          ? ' pending-input-card__bar--current'
                          : ''
                    }`}
                  />
                ))}
              </span>
            ) : null}
            <p className="pending-input-card__step">
              {t('stepOfTotal', { current: index + 1, total: questions.length })}
            </p>
          </div>
          {!question.multiSelect ? (
            <span className="pending-input-card__hotkey-hint" aria-hidden="true">
              1–{question.options.length}
            </span>
          ) : null}
        </div>
        <h3 className="pending-input-card__heading">{question.header}</h3>
      </header>

      <ul className="pending-input-card__options">
        {question.options.map((option, optionIndex) => {
          const isSelected = question.multiSelect
            ? activeMultiSelections.includes(option)
            : answers[question.id] === option;
          return (
            <li key={option}>
              <button
                type="button"
                className={`pending-input-card__option${
                  isSelected ? ' pending-input-card__option--selected' : ''
                }`}
                aria-pressed={question.multiSelect ? isSelected : undefined}
                onClick={() => choose(option)}
              >
                <kbd className="pending-input-card__keycap" data-testid="pending-input-keycap">
                  {optionIndex + 1}
                </kbd>
                <span className="pending-input-card__option-label">{option}</span>
                <span className="pending-input-card__option-indicator" aria-hidden="true">
                  {isSelected ? (
                    <Check size={13} strokeWidth={2.5} className="pending-input-card__option-check" />
                  ) : (
                    <ArrowRight size={13} strokeWidth={1.9} className="pending-input-card__option-arrow" />
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {question.allowCustomAnswer ? (
        <form className="pending-input-card__custom-form" onSubmit={handleCustomSubmit}>
          <div className="pending-input-card__input-shell">
            <input
              type="text"
              className="pending-input-card__input"
              aria-label={t('customAnswerAria')}
              placeholder={t('customAnswerPlaceholder')}
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
            />
            {!question.multiSelect ? (
              <button
                type="submit"
                className="pending-input-card__btn pending-input-card__btn--primary pending-input-card__btn--inline"
                disabled={!custom.trim()}
              >
                <span>{t('sendAnswerLabel')}</span>
                <CornerDownLeft size={11} strokeWidth={2.2} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {hasFooter ? (
        <footer className="pending-input-card__footer">
          <div>
            {question.allowAttachments ? (
              <button type="button" className="pending-input-card__btn">
                <Paperclip size={13} aria-hidden="true" />
                <span>{t('attachFiles')}</span>
              </button>
            ) : null}
          </div>
          {question.multiSelect ? (
            <button
              type="button"
              className="pending-input-card__btn pending-input-card__btn--primary"
              onClick={handleMultiContinue}
            >
              {t('continueLabel')}
            </button>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}
