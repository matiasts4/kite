import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import {
  AgentAvatar,
  type AvatarChoice,
  type AvatarMood,
  type AvatarState,
} from '../../../AgentAvatar';
import type { StudioBotEmotion } from '../../../agent-presence/studio3d/types';
import './composer-bot-companion.css';

const VISIBILITY_STORAGE_KEY = 'kite.composerBotCompanion.visible';

function readStoredVisibility(): boolean {
  try {
    const raw = window.localStorage.getItem(VISIBILITY_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // localStorage may be blocked in restricted contexts
  }
  return true;
}

function writeStoredVisibility(visible: boolean): void {
  try {
    window.localStorage.setItem(VISIBILITY_STORAGE_KEY, visible ? '1' : '0');
  } catch {
    // Best-effort preference persistence
  }
}

export interface ComposerBotCompanionProps {
  agentId?: string | null;
  agentName?: string | null;
  agentAvatar?: AvatarChoice | string | null;
  running?: boolean;
  needsAttention?: boolean;
  hasError?: boolean;
  isTyping?: boolean;
  /** True when a top dock strip (approval, changed files, queued runs, or voice teleprompter) occupies the space directly above the card. */
  dockObstructed?: boolean;
  stateOverride?: AvatarState;
}

export const ComposerBotCompanion: React.FC<ComposerBotCompanionProps> = ({
  agentId,
  agentName,
  agentAvatar = null,
  running = false,
  needsAttention = false,
  hasError = false,
  isTyping = false,
  dockObstructed = false,
  stateOverride,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const [visible, setVisible] = useState<boolean>(() => readStoredVisibility());
  const [justFinished, setJustFinished] = useState(false);
  const [pokeSeq, setPokeSeq] = useState(0);
  const prevRunningRef = useRef(running);

  useEffect(() => {
    let timer: number | null = null;
    if (prevRunningRef.current && !running && !hasError) {
      setJustFinished(true);
      timer = window.setTimeout(() => {
        setJustFinished(false);
      }, 1800);
    }
    prevRunningRef.current = running;
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [running, hasError]);

  const effectiveId = agentId || agentName || null;
  if (!effectiveId) return null;

  // Hide cleanly when a top dock strip (approval/files/queue/voice) sits right above the composer card
  if (dockObstructed) return null;

  const displayName = agentName || 'Agent';

  const handleToggleVisibility = (next: boolean) => {
    setVisible(next);
    writeStoredVisibility(next);
  };

  if (!visible) {
    return (
      <button
        type="button"
        className="composer-bot-companion__restore"
        data-testid="composer-bot-companion-restore"
        aria-label={t('composerCompanionShow')}
        title={t('composerCompanionShow')}
        onClick={() => handleToggleVisibility(true)}
      >
        <Eye size={11} aria-hidden="true" />
        <span>{displayName}</span>
      </button>
    );
  }

  const avatarState: AvatarState =
    stateOverride ??
    (hasError
      ? 'error'
      : needsAttention
        ? 'needsYou'
        : running
          ? 'running'
          : 'idle');

  const avatarMood: AvatarMood = justFinished
    ? 'excited'
    : isTyping && avatarState === 'idle'
      ? 'curious'
      : 'idle';

  const emotion: StudioBotEmotion =
    avatarState === 'error'
      ? 'error'
      : avatarState === 'needsYou'
        ? 'alert'
        : avatarState === 'running'
          ? 'working'
          : justFinished
            ? 'happy'
            : isTyping
              ? 'curious'
              : 'neutral';

  const statusText =
    avatarState === 'running'
      ? t('composerCompanionStateRunning')
      : avatarState === 'needsYou'
        ? t('composerCompanionStateAlert')
        : avatarState === 'error'
          ? t('composerCompanionStateError')
          : t('composerCompanionStateIdle');

  return (
    <div
      className="composer-bot-companion"
      data-testid="composer-bot-companion"
      data-companion-state={avatarState}
      data-companion-emotion={emotion}
    >
      <div
        className="composer-bot-companion__stage"
        title={`${displayName} · ${statusText}`}
        onClick={() => setPokeSeq((seq) => seq + 1)}
      >
        <AgentAvatar
          id={effectiveId}
          name={displayName}
          choice={agentAvatar}
          size={64}
          variant="card"
          studioRenderMode="live"
          state={avatarState}
          mood={avatarMood}
          emotion={emotion}
          interactive
          triggerKey={pokeSeq}
          label={t('composerCompanionPoke', { name: displayName })}
        />
      </div>

      <button
        type="button"
        className="composer-bot-companion__toggle"
        data-testid="composer-bot-companion-hide"
        aria-label={t('composerCompanionHide')}
        title={t('composerCompanionHide')}
        onClick={() => handleToggleVisibility(false)}
      >
        <EyeOff size={11} aria-hidden="true" />
      </button>
    </div>
  );
};
