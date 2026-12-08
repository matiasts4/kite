// Thread Voice Mode footer bar: displays live voice status on the left without assistant/model pills,
// and keeps 32px call controls (or Send when typed draft exists) on the right.

import React, { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';
import { ArrowUpIcon } from '../ChatIcons';
import { useVoiceSession } from '../../../../lib/operator/voice/voiceSessionStore';
import { ttsNarrator } from '../../../../lib/operator/ttsNarrator';
import { formatVoicePlaybackSpeed } from '../../../../lib/operator/voice/callResilience';
import { loadOperatorConfig } from '../../../../lib/operator/operatorConfig';
import { VoiceSpeedPopover } from './VoiceSpeedPopover';

export interface VoiceModeFooterBarProps {
  threadId?: string | null;
  hasDraftText?: boolean;
  onSendDraft?: () => void;
  onEndSession?: () => void;
  startedAt?: number;
  playbackSpeed?: number;
  onCyclePlaybackSpeed?: () => void;
  onChangePlaybackSpeed?: (speed: number) => void;
  micFlatlined?: boolean;
  onReconnectMic?: () => void;
  className?: string;
}

function formatCallDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const iconProps = {
  width: 15,
  height: 15,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export const VoiceModeFooterBar: React.FC<VoiceModeFooterBarProps> = ({
  threadId,
  hasDraftText = false,
  onSendDraft,
  onEndSession,
  startedAt,
  playbackSpeed,
  onCyclePlaybackSpeed,
  onChangePlaybackSpeed,
  micFlatlined = false,
  onReconnectMic,
  className = '',
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const voice = useVoiceSession();
  const hasObservedListeningRef = useRef(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [transportMode, setTransportMode] = useState<'cascaded' | 'realtime'>(
    () => loadOperatorConfig().voiceTransportMode ?? 'cascaded'
  );

  useEffect(() => {
    setNowMs(Date.now());
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || voice.phase === 'starting') {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, voice.phase]);

  useEffect(() => {
    const syncTransport = () => {
      setTransportMode(loadOperatorConfig().voiceTransportMode ?? 'cascaded');
    };
    window.addEventListener('kite:operator-config-updated', syncTransport);
    return () => window.removeEventListener('kite:operator-config-updated', syncTransport);
  }, []);

  if (voice.phase === 'inactive') {
    hasObservedListeningRef.current = false;
  } else if (voice.isListening) {
    hasObservedListeningRef.current = true;
  }

  const isThinking =
    voice.activeTurnStage === 'planning' ||
    voice.activeTurnStage === 'executing' ||
    voice.activeTurnStage === 'verifying';
  const isSpeaking = Boolean(voice.isSpeaking) || voice.activeTurnStage === 'speaking';
  const isTransitioningMic =
    voice.phase === 'starting' ||
    voice.activeTurnStage === 'post_tts_guard' ||
    (!voice.isListening &&
      !voice.isTranscribing &&
      !isSpeaking &&
      !isThinking &&
      (voice.activeTurnStage === 'done' || hasObservedListeningRef.current));
  const isAwaitingConfirmation =
    voice.draftProposal?.status === 'awaiting_confirmation' &&
    !isTransitioningMic;
  const isInHandsFreeWindow =
    typeof voice.handsFreeReplyUntilMs === 'number' &&
    voice.handsFreeReplyUntilMs > Date.now() &&
    Boolean(voice.isListening);
  const hasVoiceError = Boolean(voice.voiceError?.message) && !voice.micMuted;
  const showFlatlineWarning = Boolean(
    micFlatlined && !voice.micMuted && !voice.isPausedForDictation && !hasVoiceError
  );
  const showTimer =
    typeof startedAt === 'number' && Number.isFinite(startedAt) && voice.phase !== 'starting';
  const durationLabel = showTimer ? formatCallDuration(nowMs - startedAt) : null;
  const showSpeedControl =
    playbackSpeed !== undefined || Boolean(onCyclePlaybackSpeed) || Boolean(onChangePlaybackSpeed);
  const formattedSpeed = formatVoicePlaybackSpeed(playbackSpeed ?? 1);
  const effectiveTransport = voice.activeTransport ?? transportMode;

  const statusText = (() => {
    if (voice.micMuted) return t('voiceStatusMicPaused');
    if (voice.isPausedForDictation) return t('voiceStatusPausedForDictation');
    if (hasVoiceError) return voice.voiceError!.message;
    if (showFlatlineWarning) return t('voiceStatusNoMicSignal');
    if (isThinking) return voice.activeTurnDetail || t('voiceStatusExecutingWorkspace');
    if (isSpeaking) return t('voiceStatusSpeakingAloud');
    if (voice.isTranscribing) return t('voiceStatusTranscribingOrder');
    if (isTransitioningMic) return t('voiceStatusPreparingMic');
    if (isAwaitingConfirmation) return t('voiceStatusAwaitingConfirmation');
    if (isInHandsFreeWindow) return t('voiceStatusAwaitingReply');
    return t('voiceStatusListeningLive');
  })();

  const statusTone = voice.micMuted
    ? 'muted'
    : hasVoiceError
    ? 'error'
    : voice.isPausedForDictation || showFlatlineWarning
    ? 'paused'
    : isThinking
    ? 'thinking'
    : isSpeaking
    ? 'speaking'
    : voice.isTranscribing || isTransitioningMic
    ? 'transcribing'
    : 'listening';

  const voiceState = hasVoiceError
    ? 'error'
    : isThinking
    ? 'thinking'
    : isSpeaking
    ? 'speaking'
    : voice.micMuted
    ? 'muted'
    : voice.isPausedForDictation || showFlatlineWarning
    ? 'paused'
    : voice.isTranscribing || isTransitioningMic
    ? 'transcribing'
    : 'listening';

  const handleToggleSpeaker = () => {
    if (!voice.speakerMuted) {
      if (typeof ttsNarrator.stopWithRamp === 'function') {
        ttsNarrator.stopWithRamp(20);
      } else {
        ttsNarrator.stop();
      }
    }
    voice.toggleSpeakerMuted();
  };

  const handleEnd = () => {
    if (typeof ttsNarrator.stopWithRamp === 'function') {
      ttsNarrator.stopWithRamp(20);
    } else {
      ttsNarrator.stop();
    }
    ttsNarrator.closePersistentTtsSocket?.();
    voice.stopSession();
    onEndSession?.();
  };

  return (
    <div
      data-testid="voice-mode-footer-bar"
      data-thread-id={threadId || undefined}
      data-transport={effectiveTransport}
      data-voice-state={voiceState}
      className={`kite-composer-footer kite-voice-footer ${className}`.trim()}
    >
      {/* Left cluster — tactile live voice status capsule */}
      <div className="kite-composer-footer-left flex items-center gap-1.5 min-w-0">
        <span
          data-testid="voice-live-status-pill"
          className="kite-voice-status min-w-0"
          data-tone={statusTone}
          data-voice-state={voiceState}
          data-error={hasVoiceError || undefined}
          data-flatlined={showFlatlineWarning || undefined}
          role="status"
          aria-live={hasVoiceError ? 'assertive' : 'polite'}
          aria-atomic="true"
        >
          <span className="kite-voice-status__dot shrink-0" aria-hidden="true" />
          <span className="kite-voice-status__text truncate">{statusText}</span>
        </span>
        {showFlatlineWarning && onReconnectMic ? (
          <button
            type="button"
            onClick={onReconnectMic}
            data-testid="voice-reconnect-mic-btn"
            aria-label={t('reconnectMicrophone')}
            title={t('reconnectMicrophone')}
            className="kite-voice-reconnect-btn h-8 rounded-control px-2.5 text-xs font-medium inline-flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            {t('reconnect')}
          </button>
        ) : null}
      </div>

      {/* Right cluster — 32px call controls, with Send alongside when a draft is typed */}
      <div className="kite-composer-footer-right">
        <div className="kite-voice-call-controls" data-testid="voice-call-controls">
          <button
            type="button"
            onClick={() => voice.toggleMicMuted()}
            title={voice.micMuted ? t('unmuteMic') : t('muteMic')}
            aria-label={voice.micMuted ? t('unmuteMic') : t('muteMic')}
            aria-pressed={voice.micMuted}
            className="kite-voice-ctrl-btn"
            data-muted={voice.micMuted || undefined}
          >
            {voice.micMuted ? (
              <svg {...iconProps}>
                <line x1="2" y1="2" x2="22" y2="22" />
                <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
                <path d="M5 10v2a7 7 0 0 0 12 5" />
                <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            ) : (
              <svg {...iconProps}>
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={handleToggleSpeaker}
            title={voice.speakerMuted ? t('unmuteSpeaker') : t('muteSpeaker')}
            aria-label={voice.speakerMuted ? t('unmuteSpeaker') : t('muteSpeaker')}
            aria-pressed={voice.speakerMuted}
            className="kite-voice-ctrl-btn"
            data-muted={voice.speakerMuted || undefined}
          >
            {voice.speakerMuted ? (
              <svg {...iconProps}>
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
              </svg>
            ) : (
              <svg {...iconProps}>
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            )}
          </button>

          {durationLabel ? (
            <span
              data-testid="voice-footer-timer"
              className="kite-voice-footer-timer tabular-nums"
              aria-label={t('callDurationAria', { duration: durationLabel })}
            >
              {durationLabel}
            </span>
          ) : null}

          {showSpeedControl ? (
            onChangePlaybackSpeed ? (
              <VoiceSpeedPopover
                playbackSpeed={playbackSpeed ?? 1}
                onChangePlaybackSpeed={onChangePlaybackSpeed}
              />
            ) : (
              <button
                type="button"
                onClick={onCyclePlaybackSpeed}
                disabled={!onCyclePlaybackSpeed}
                data-testid="voice-playback-speed-btn"
                title={t('playbackSpeedTitle', { speed: formattedSpeed })}
                aria-label={t('playbackSpeedAria', { speed: formattedSpeed })}
                className="kite-voice-ctrl-btn kite-voice-speed-btn h-8 rounded-control text-xs font-medium tabular-nums"
              >
                {formattedSpeed}
              </button>
            )
          ) : null}

          <span className="kite-voice-call-controls__divider" aria-hidden="true" />

          <button
            type="button"
            onClick={handleEnd}
            title={t('endVoiceSession')}
            aria-label={t('endVoiceSession')}
            className="kite-voice-end-pill"
          >
            <svg
              width={14}
              height={14}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="kite-voice-end-pill__icon"
              aria-hidden="true"
            >
              <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
              <line x1="22" y1="2" x2="2" y2="22" />
            </svg>
            <span>{t('end')}</span>
          </button>
        </div>

        {hasDraftText ? (
          <button
            type="button"
            onClick={onSendDraft}
            aria-label={t('sendToVoiceSession')}
            title={t('sendToVoiceSessionTitle')}
            className="kite-composer-action-btn kite-composer-action-btn--send"
          >
            <ArrowUpIcon size={16} />
          </button>
        ) : null}
      </div>
    </div>
  );
};
