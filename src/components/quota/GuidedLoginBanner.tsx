import React from 'react';
import {
  guidedLoginCoordinator,
  useGuidedLoginState,
} from '../../lib/accounts/guidedLoginCoordinator';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import './GuidedLoginBanner.css';

export const GuidedLoginBanner: React.FC = () => {
  const { t } = useMessages(rightDockChromeMessages);
  const state = useGuidedLoginState(true);

  if (state.phase === 'idle') {
    return null;
  }

  let tone: 'info' | 'ok' | 'warn' | 'error' = 'info';
  let title = '';
  let sub: string | null = null;

  switch (state.phase) {
    case 'preparing':
      title = t('guidedLoginPreparing');
      break;
    case 'waiting':
      if (state.timedOut) {
        tone = 'warn';
        title = state.notice || t('guidedLoginTimeoutDefault');
      } else {
        title = t('waitingForSignIn', { cmd: state.loginCommand || 'agy acp --login' });
        sub = state.notice;
      }
      break;
    case 'saving':
      title = t('guidedLoginSaving');
      break;
    case 'done':
      tone = 'ok';
      title = state.notice || t('guidedLoginDoneDefault');
      break;
    case 'cancelled':
      tone = 'info';
      title = state.notice || t('guidedLoginCancelledDefault');
      break;
    case 'error':
      tone = 'error';
      title = state.error || t('guidedLoginErrorDefault');
      break;
  }

  return (
    <div
      className="guided-login-banner"
      data-tone={tone}
      role="status"
      aria-live="polite"
    >
      <div className="guided-login-banner__body">
        <div className="guided-login-banner__title">{title}</div>
        {sub ? <div className="guided-login-banner__sub">{sub}</div> : null}
      </div>

      <div className="guided-login-banner__actions">
        {state.phase === 'waiting' && state.timedOut && state.provider ? (
          <button
            type="button"
            className="guided-login-banner__btn guided-login-banner__btn--primary"
            onClick={() => void guidedLoginCoordinator.retryWaiting()}
          >
            {t('retry')}
          </button>
        ) : null}

        {state.phase === 'waiting' ? (
          <button
            type="button"
            className="guided-login-banner__btn"
            onClick={() => void guidedLoginCoordinator.cancelAndRestore()}
          >
            {t('cancelAndRestore')}
          </button>
        ) : null}

        {state.phase === 'error' && state.canCloseProcesses && state.provider ? (
          <button
            type="button"
            disabled={state.closingProcesses}
            className="guided-login-banner__btn guided-login-banner__btn--primary"
            onClick={() => void guidedLoginCoordinator.closeResidualProcessesAndRetry(state.provider!)}
          >
            {state.closingProcesses ? t('closingProcessesEllipsis') : t('closeAntigravityProcesses')}
          </button>
        ) : null}

        {state.phase === 'error' && state.canForceStart && state.provider ? (
          <button
            type="button"
            className="guided-login-banner__btn guided-login-banner__btn--primary"
            onClick={() => void guidedLoginCoordinator.start(state.provider!, { force: true })}
          >
            {t('forceAndContinue')}
          </button>
        ) : null}

        {state.phase === 'done' || state.phase === 'cancelled' || state.phase === 'error' ? (
          <button
            type="button"
            className="guided-login-banner__btn"
            onClick={() => guidedLoginCoordinator.dismiss()}
          >
            {t('close')}
          </button>
        ) : null}
      </div>
    </div>
  );
};
