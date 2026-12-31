import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, CloudOff, KeyRound, RotateCcw, WifiOff, X } from 'lucide-react';
import { openSettingsTab } from '../../../lib/settingsNav';
import { toast } from '../../../lib/toast';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n/core';
import { useMessages } from '../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../lib/i18n/messages/chatComposerTools';
import { isNetworkRelatedError, translateChatError } from './errorTranslator';
import './styles/chat-error-card.css';

export interface TurnFailureView {
  kind: 'usageLimit' | 'authRequired' | 'networkError' | 'cliUsageError' | 'processError';
  message: string;
  resetAtUnixMs?: number | null;
  provider?: string;
}

/**
 * Failures that block the thread or offer direct recovery (quota exhausted,
 * sign-in needed, or connection drop) stay docked above the composer.
 */
export function isDockedFailure(failure: TurnFailureView): boolean {
  return (
    failure.kind === 'usageLimit' ||
    failure.kind === 'authRequired' ||
    failure.kind === 'networkError' ||
    isNetworkRelatedError(failure.message, failure.kind)
  );
}

const toastedTransientFailures = new Set<string>();
const MAX_TOASTED_TRANSIENT_FAILURES = 200;

export function clearToastedTransientFailuresForTest(): void {
  toastedTransientFailures.clear();
}

/**
 * Surfaces non-blocking (`processError` / `cliUsageError`) failures as a one-time
 * human-readable toast per failure occurrence so switching threads never replays stale alerts.
 */
export function useTransientFailureToast(
  thread:
    | {
        id: string;
        updatedAtUnixMs?: number;
        turnFailure?: TurnFailureView | null;
      }
    | null
    | undefined,
  suppressed = false
): void {
  const threadId = thread?.id;
  const updatedAtUnixMs = thread?.updatedAtUnixMs;
  const failure = thread?.turnFailure;
  const failureKind = failure?.kind;
  const failureMessage = failure?.message;

  useEffect(() => {
    if (!threadId || !failure || !failureKind || !failureMessage || suppressed || isDockedFailure(failure)) {
      return;
    }
    const signature = `${threadId}|${updatedAtUnixMs ?? 0}|${failureKind}|${failureMessage}`;
    if (toastedTransientFailures.has(signature)) return;
    if (toastedTransientFailures.size >= MAX_TOASTED_TRANSIENT_FAILURES) {
      const oldest = toastedTransientFailures.values().next().value;
      if (oldest !== undefined) toastedTransientFailures.delete(oldest);
    }
    toastedTransientFailures.add(signature);
    const translated = translateChatError({
      rawMessage: failureMessage,
      kind: failureKind,
      provider: failure.provider,
    });
    const detailSource = translated.isTranslated ? translated.summary : failureMessage;
    const detail =
      detailSource.length > 280
        ? `${detailSource.slice(0, 280).trimEnd()}…`
        : detailSource;
    toast.error(
      translated.isTranslated ? translated.headline : translate(chatComposerToolsMessages, 'threadErrorTitle'),
      detail,
    );
  }, [threadId, updatedAtUnixMs, failure, failureKind, failureMessage, suppressed]);
}

/**
 * Shared thread-failure UI controller across Thread and Agent Chat surfaces:
 * resets dismissal across thread/failure transitions, shows one-time toasts for
 * transient failures, and returns a docked `ThreadErrorBanner` for `usageLimit`,
 * `authRequired`, and `networkError`.
 */
export function useThreadFailureBanner(
  thread:
    | {
        id: string;
        provider?: string;
        updatedAtUnixMs?: number;
        turnFailure?: TurnFailureView | null;
      }
    | null
    | undefined,
  onResume: () => void
) {
  const [failureDismissed, setFailureDismissed] = useState(false);
  const threadId = thread?.id;
  const failure = thread?.turnFailure;
  const failureKind = failure?.kind;
  const failureMessage = failure?.message;

  useEffect(() => {
    setFailureDismissed(false);
  }, [threadId, failureKind, failureMessage]);

  useTransientFailureToast(thread, failureDismissed);

  const failureBanner =
    thread && failure && !failureDismissed && isDockedFailure(failure) ? (
      <ThreadErrorBanner
        failure={failure}
        onDismiss={() => setFailureDismissed(true)}
        onResume={onResume}
        onResumeAtReset={(resetAtUnixMs) => {
          const delay = Math.max(0, resetAtUnixMs - Date.now());
          window.setTimeout(() => onResume(), delay);
        }}
        onSignIn={() => {
          openSettingsTab('quotas', thread.provider);
        }}
      />
    ) : null;

  return { failureDismissed, setFailureDismissed, failureBanner };
}

export function formatResetTime(
  resetAtUnixMs: number | null | undefined,
  locale: AppLocale = getAppLocale(),
): string | null {
  if (!resetAtUnixMs) return null;
  const date = new Date(resetAtUnixMs);
  const time = date.toLocaleTimeString(locale === 'es' ? 'es' : [], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return translate(chatComposerToolsMessages, 'resetsAtTime', { time }, locale);
}

function failureTitleKey(kind: TurnFailureView['kind']): ChatComposerToolsKey {
  if (kind === 'usageLimit') return 'usageLimitReached';
  if (kind === 'authRequired') return 'signInRequired';
  return 'threadErrorTitle';
}

export function ThreadErrorBanner({
  failure,
  onDismiss,
  onResume,
  onResumeAtReset,
  onSignIn,
}: {
  failure: TurnFailureView;
  onDismiss: () => void;
  onResume?: () => void;
  onResumeAtReset?: (resetAtUnixMs: number) => void;
  onSignIn?: () => void;
}) {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const [open, setOpen] = useState(false);
  const lastDispatchedRef = useRef<string | null>(null);
  const reset = formatResetTime(failure.resetAtUnixMs, locale);
  const isEs = locale === 'es';

  const translated = translateChatError({
    rawMessage: failure.message,
    kind: failure.kind,
    provider: failure.provider,
    locale,
  });
  const isNetwork =
    failure.kind === 'networkError' || isNetworkRelatedError(failure.message, failure.kind);

  useEffect(() => {
    if (failure.kind !== 'usageLimit') return;
    const signature = `${failure.provider ?? ''}|${failure.message}|${failure.resetAtUnixMs ?? ''}`;
    if (lastDispatchedRef.current === signature) return;
    lastDispatchedRef.current = signature;
    window.dispatchEvent(
      new CustomEvent('kite:usage-limit-detected', {
        detail: {
          provider: failure.provider ?? null,
          message: failure.message,
          resetAtUnixMs: failure.resetAtUnixMs ?? null,
        },
      })
    );
  }, [failure.kind, failure.provider, failure.message, failure.resetAtUnixMs]);

  const titleText = isNetwork ? translated.headline : t(failureTitleKey(failure.kind));
  const summaryText = isNetwork
    ? translated.summary
    : open
      ? failure.message
      : failure.message.slice(0, 140);
  const canToggleDetails = isNetwork
    ? Boolean(translated.rawDetail)
    : failure.message.length > 140;

  return (
    <section
      className={`thread-error-banner thread-error-banner--${isNetwork ? 'networkError' : failure.kind} rounded-card`}
      role="alert"
      data-testid="thread-error-banner"
    >
      <div className="thread-error-banner__main">
        <span className="thread-error-banner__icon" aria-hidden="true">
          {translated.category === 'provider_unavailable' ? (
            <CloudOff size={14} strokeWidth={1.9} />
          ) : isNetwork ? (
            <WifiOff size={14} strokeWidth={1.9} />
          ) : failure.kind === 'authRequired' ? (
            <KeyRound size={14} strokeWidth={1.9} />
          ) : (
            <AlertCircle size={14} strokeWidth={1.9} />
          )}
        </span>

        <div className="thread-error-banner__body">
          <strong className="thread-error-banner__title">{titleText}</strong>
          <p className="thread-error-banner__message">{summaryText}</p>
          {reset ? <span className="thread-error-banner__reset">{reset}</span> : null}
        </div>

        <div className="thread-error-banner__actions">
          {canToggleDetails ? (
            <button
              type="button"
              className="thread-error-banner__btn"
              onClick={() => setOpen((value) => !value)}
            >
              <span>
                {isNetwork
                  ? open
                    ? isEs
                      ? 'Ocultar detalles'
                      : 'Hide details'
                    : isEs
                      ? 'Detalles técnicos'
                      : 'Details'
                  : open
                    ? t('showLess')
                    : t('showMore')}
              </span>
              {isNetwork ? (
                <ChevronDown
                  size={12}
                  className={`thread-error-banner__chevron${open ? ' thread-error-banner__chevron--open' : ''}`}
                  aria-hidden="true"
                />
              ) : null}
            </button>
          ) : null}
          {isNetwork && onResume ? (
            <button
              type="button"
              className="thread-error-banner__btn thread-error-banner__btn--primary"
              onClick={onResume}
            >
              <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
              <span>{isEs ? 'Reintentar' : 'Retry'}</span>
            </button>
          ) : null}
          {failure.kind === 'usageLimit' ? (
            <>
              <button
                type="button"
                className="thread-error-banner__btn thread-error-banner__btn--primary"
                onClick={onResume}
              >
                {t('resumeNow')}
              </button>
              {failure.resetAtUnixMs ? (
                <button
                  type="button"
                  className="thread-error-banner__btn"
                  onClick={() => onResumeAtReset?.(failure.resetAtUnixMs!)}
                >
                  {t('resumeAtReset')}
                </button>
              ) : null}
            </>
          ) : null}
          {failure.kind === 'authRequired' ? (
            <button
              type="button"
              className="thread-error-banner__btn thread-error-banner__btn--primary"
              onClick={onSignIn}
            >
              {t('signIn')}
            </button>
          ) : null}
          <button
            type="button"
            className="thread-error-banner__dismiss"
            aria-label={t('dismiss')}
            onClick={onDismiss}
          >
            <X size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      </div>

      {isNetwork && open && translated.rawDetail ? (
        <pre className="thread-error-banner__raw">{translated.rawDetail}</pre>
      ) : null}
    </section>
  );
}
