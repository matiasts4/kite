import React from 'react';
import { CloseIcon } from './codeIcons';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';

export interface WorkspaceNoticesProps {
  operationError: string | null;
  persistenceWarning: string | null;
  failedSaveAttempts: number;
  onDismissError: () => void;
  onRetrySave: () => void;
}

export const WorkspaceNotices: React.FC<WorkspaceNoticesProps> = ({
  operationError,
  persistenceWarning,
  failedSaveAttempts,
  onDismissError,
  onRetrySave,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  if (!operationError && !persistenceWarning) return null;

  return (
    <section className="workspace-notices" aria-label={t('workspaceNoticesAria')}>
      {operationError ? (
        <div className="workspace-notice workspace-notice--error" role="alert">
          <span>{operationError}</span>
          <button
            type="button"
            aria-label={t('dismissPaneErrorAria')}
            onClick={onDismissError}
          >
            <CloseIcon size={11} />
          </button>
        </div>
      ) : null}
      {persistenceWarning ? (
        <div className="workspace-notice workspace-notice--error" role="alert">
          <span>
            {persistenceWarning}
            {failedSaveAttempts > 1 ? (
              <small className="workspace-notice__attempts">
                {' '}
                {t('retrySaveFailedNote', { count: failedSaveAttempts - 1 })}
              </small>
            ) : null}
          </span>
          <button
            type="button"
            onClick={onRetrySave}
          >
            {t('retrySave')}
          </button>
        </div>
      ) : null}
    </section>
  );
};
