import React from 'react';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export interface SessionResumeBarProps {
  /** True only when a provider-issued handle exists. */
  available: boolean;
  onResume?: () => void;
  label?: string;
  newSessionMessage?: string;
}

/**
 * The truthful resume affordance of a recovered thread. Without a provider
 * handle it offers no action and says that the next turn starts a new session.
 */
export const SessionResumeBar: React.FC<SessionResumeBarProps> = ({
  available,
  onResume,
  label,
  newSessionMessage,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const resolvedLabel = label ?? t('resumeSession');
  const resolvedNewSessionMessage = newSessionMessage ?? t('newSessionWillStart');
  return (
    <div
      className="chat-session-resume"
      data-resume-available={available ? 'true' : 'false'}
    >
      {available ? (
        <button
          type="button"
          className="chat-session-resume__action"
          onClick={onResume}
        >
          {resolvedLabel}
        </button>
      ) : (
        <span className="chat-session-resume__notice">{resolvedNewSessionMessage}</span>
      )}
    </div>
  );
};
