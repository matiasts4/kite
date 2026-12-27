import React from 'react';
import { ArrowUpIcon, StopIcon } from '../ChatIcons';
import {
  resolvePrimaryAction,
  useDefaultFollowUp,
} from '../composerPrimaryAction';
import { composerGoalStop } from '../threadInteraction';
import type { ChatProvider } from '../types';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';

export interface ComposerPrimaryActionButtonProps {
  running: boolean;
  compacting?: boolean;
  prompt: string;
  attachmentsCount: number;
  paused: boolean;
  threadProvider: ChatProvider;
  followUpFlip: boolean;
  canSend: boolean;
  agentName?: string;
  goal?: string | null;
  onGoalStop?: (result: { goal: string | null; paused: boolean; turnEnded: boolean }) => void;
  onStop: () => void;
  onSend: () => void;
  deliverDraft: (mode: 'send' | 'queue' | 'steer') => void;
  hasQueueHandler: boolean;
  hasSteerHandler?: boolean;
  editingQueued?: boolean;
}

export const ComposerPrimaryActionButton: React.FC<ComposerPrimaryActionButtonProps> = ({
  running,
  compacting = false,
  prompt,
  attachmentsCount,
  paused,
  threadProvider,
  followUpFlip,
  canSend,
  agentName,
  goal,
  onGoalStop,
  onStop,
  onSend,
  deliverDraft,
  hasQueueHandler,
  hasSteerHandler = false,
  editingQueued = false,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const defaultFollowUp = useDefaultFollowUp();

  if (editingQueued && hasQueueHandler) {
    return (
      <button
        type="button"
        aria-label={t('save')}
        title={t('saveQueuedTitle')}
        disabled={!canSend}
        onClick={() => {
          if (canSend) deliverDraft('queue');
        }}
        className="kite-composer-action-btn kite-composer-action-btn--send"
      >
        <ArrowUpIcon size={16} />
      </button>
    );
  }
  const action = resolvePrimaryAction({
    running,
    compacting,
    draftEmpty: prompt.trim().length === 0 && attachmentsCount === 0,
    paused,
    steerSupported: hasSteerHandler && !compacting,
    defaultFollowUp,
    flip: followUpFlip,
  });

  if (action === 'interrupt') {
    return (
      <button
        type="button"
        aria-label={t('interrupt')}
        title={t('interrupt')}
        onClick={() => {
          const stopped = composerGoalStop(threadProvider, goal ?? null);
          onGoalStop?.(stopped);
          onStop();
        }}
        className="kite-composer-action-btn kite-composer-action-btn--stop"
      >
        <StopIcon size={11} className="fill-current" />
      </button>
    );
  }

  const label =
    action === 'queue'
      ? t('queueAction')
      : action === 'steer'
      ? t('steerAction')
      : action === 'resume'
      ? t('resumeAction')
      : t('sendMessageAction');

  return (
    <button
      type="button"
      aria-label={label}
      title={t('sendPromptTitle')}
      disabled={(action === 'send' || action === 'queue' || action === 'steer') && !canSend}
      data-testid={agentName ? 'agent-chat-send' : undefined}
      onClick={() => {
        if (action === 'resume') {
          onSend();
          return;
        }
        if (!canSend) return;
        if (action === 'steer' && (hasSteerHandler || hasQueueHandler)) {
          deliverDraft('steer');
          return;
        }
        if (action === 'queue' && hasQueueHandler) {
          deliverDraft('queue');
          return;
        }
        deliverDraft('send');
      }}
      className="kite-composer-action-btn kite-composer-action-btn--send"
    >
      <ArrowUpIcon size={16} />
    </button>
  );
};
