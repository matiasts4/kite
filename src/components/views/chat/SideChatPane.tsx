import { bringBackAllowed } from './childApprovals';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export function SideChatPane({
  question,
  parentRunning = false,
  onBringBack,
  onClose,
}: {
  question: string;
  parentRunning?: boolean;
  onBringBack: (text: string) => void;
  onClose: () => void;
}) {
  const { t } = useMessages(chatComposerToolsMessages);
  const allowBringBack = bringBackAllowed(parentRunning);
  return (
    <aside className="side-chat-pane rounded-card" aria-label={t('sideChatAria')}>
      <header>
        <strong>{t('sideHeading')}</strong>
        <button type="button" onClick={onClose}>
          {t('close')}
        </button>
      </header>
      <p>{question}</p>
      <button
        type="button"
        disabled={!allowBringBack}
        onClick={() => {
          if (!allowBringBack) return;
          onBringBack(question);
        }}
      >
        {t('bringBack')}
      </button>
    </aside>
  );
}
