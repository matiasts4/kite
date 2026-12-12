import React, { useCallback, useEffect, useRef, useState } from 'react';
import { translate, useMessages } from '../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../lib/i18n/messages/modsSecondaryAndArgosUi';
import { runOperatorTurn } from '../lib/operator';
import { ttsNarrator } from '../lib/operator/ttsNarrator';
import {
  attachContextSnapshotToVoiceTurn,
  captureVisualContextSnapshot,
  COMPANION_GLOBAL_HOTKEY_EVENT,
  getCurrentCompanionWindowId,
  loadCompanionGlobalShortcut,
  matchesCompanionHotkey,
  releaseVoiceHostClaim,
  transferVoiceCallSurface,
  type CompanionHotkeyConfig,
  type VisualContextSnapshot,
} from '../lib/operator/voice/companionTransfer';
import {
  useVoiceSession,
  voiceSessionStore,
} from '../lib/operator/voice/voiceSessionStore';
import './argosCompanionBar.css';

export interface ArgosCompanionBarProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  enableGlobalHotkey?: boolean;
  hotkey?: CompanionHotkeyConfig | string;
  initialSnapshot?: VisualContextSnapshot | null;
  threadId?: string | null;
  workspaceId?: string | null;
  windowId?: string;
  onSendText?: (text: string, snapshot?: VisualContextSnapshot | null) => void | Promise<void>;
  onTransferToThread?: (threadId: string | null) => void;
  onEndSession?: () => void;
  className?: string;
}

const WAVE_BAR_FACTORS = [0.42, 0.78, 1.0, 0.72, 0.48];

export const ArgosCompanionBar: React.FC<ArgosCompanionBarProps> = ({
  open,
  defaultOpen = false,
  onOpenChange,
  enableGlobalHotkey = true,
  hotkey,
  initialSnapshot = null,
  threadId,
  workspaceId,
  windowId,
  onSendText,
  onTransferToThread,
  onEndSession,
  className = '',
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const voice = useVoiceSession();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const [inputText, setInputText] = useState('');
  const [attachedSnapshot, setAttachedSnapshot] = useState<VisualContextSnapshot | null>(
    () => initialSnapshot ?? null
  );
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : uncontrolledOpen;

  const setOpenState = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  useEffect(() => {
    if (isOpen && initialSnapshot) {
      setAttachedSnapshot(initialSnapshot);
    }
  }, [isOpen, initialSnapshot]);

  useEffect(() => {
    if (!isOpen) return;
    inputRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpenState(false);
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [isOpen, setOpenState]);

  useEffect(() => {
    if (!enableGlobalHotkey) return;

    const effectiveHotkey = hotkey ?? loadCompanionGlobalShortcut();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!matchesCompanionHotkey(event, effectiveHotkey)) return;
      event.preventDefault();
      setOpenState(!isOpen);
    };

    const handleGlobalSummon = () => {
      const effectiveThread = threadId ?? voiceSessionStore.getSnapshot().boundThreadId ?? null;
      const snap = captureVisualContextSnapshot({
        activeSurface: 'companion',
        boundThreadId: effectiveThread,
      });
      setAttachedSnapshot(snap);
      void attachContextSnapshotToVoiceTurn(snap, { threadId: effectiveThread });
      setOpenState(true);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleGlobalSummon);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(COMPANION_GLOBAL_HOTKEY_EVENT, handleGlobalSummon);
    };
  }, [enableGlobalHotkey, hotkey, isOpen, setOpenState, threadId]);

  if (!isOpen) return null;

  const effectiveThreadId = threadId ?? voice.boundThreadId ?? null;
  const effectiveWindowId = windowId ?? getCurrentCompanionWindowId();

  const statusText = voice.micMuted
    ? t('argosBarStatusMicPaused')
    : voice.draftProposal?.status === 'awaiting_confirmation'
      ? t('argosBarStatusAwaitingConfirm')
      : t('argosBarStatusLive');

  const handleAttachContext = async () => {
    const snapshot = captureVisualContextSnapshot({
      activeSurface: 'companion',
      boundThreadId: effectiveThreadId,
    });
    setAttachedSnapshot(snapshot);
    await attachContextSnapshotToVoiceTurn(snapshot, {
      threadId: effectiveThreadId,
    });
  };

  const handleClearContext = () => {
    setAttachedSnapshot(null);
  };

  const handleToggleSpeaker = () => {
    if (!voice.speakerMuted) {
      ttsNarrator.stop();
    }
    voice.toggleSpeakerMuted();
  };

  const handleTransferToThread = () => {
    const res = transferVoiceCallSurface('thread', {
      threadId: effectiveThreadId,
      windowId: effectiveWindowId,
    });
    onTransferToThread?.(res.threadId);
  };

  const handleEndSession = () => {
    ttsNarrator.stop();
    voiceSessionStore.stopSession();
    releaseVoiceHostClaim(effectiveWindowId);
    onEndSession?.();
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = inputText.trim();
    if (!clean || submitting) return;

    const currentSnapshot = attachedSnapshot;
    setInputText('');
    setSubmitFeedback(null);
    setSubmitting(true);

    try {
      if (onSendText) {
        await onSendText(clean, currentSnapshot);
        setAttachedSnapshot(null);
        return;
      }

      const hasExecutor = voiceSessionStore.hasTextTurnExecutor();
      if (currentSnapshot) {
        const attached = await attachContextSnapshotToVoiceTurn(currentSnapshot, {
          threadId: effectiveThreadId,
          promptText: clean,
          submit: Boolean(effectiveThreadId && hasExecutor),
        });
        setAttachedSnapshot(null);
        if (attached.submitted) {
          return;
        }
        const composedPrompt = `${attached.formattedContext}\n\n${clean}`;
        if (hasExecutor) {
          await voiceSessionStore.submitTextTurn(
            composedPrompt,
            effectiveThreadId ?? '',
            workspaceId ?? undefined
          );
          return;
        }
        const res = await runOperatorTurn(composedPrompt, {
          source: 'texto',
          workspaceId: workspaceId ?? undefined,
          mode: effectiveThreadId ? 'thread' : 'code',
          ttsEnabled: false,
        });
        if (effectiveThreadId) {
          const now = Date.now();
          voiceSessionStore.addThreadVoiceTurn(effectiveThreadId, {
            turnId: res.turnId,
            userPrompt: clean,
            source: 'texto',
            strategy: res.strategy,
            providerId: res.providerId,
            durationMs: res.durationMs,
            overallSuccess: res.overallSuccess,
            receipts: res.receipts,
            reply: res.reply,
            createdAt: now,
            completedAt: now + 1,
          });
        }
        if (res.reply?.trim()) {
          setSubmitFeedback({ text: res.reply.trim(), isError: !res.overallSuccess });
        }
        return;
      }

      if (hasExecutor) {
        await voiceSessionStore.submitTextTurn(
          clean,
          effectiveThreadId ?? '',
          workspaceId ?? undefined
        );
        return;
      }

      const res = await runOperatorTurn(clean, {
        source: 'texto',
        workspaceId: workspaceId ?? undefined,
        mode: effectiveThreadId ? 'thread' : 'code',
        ttsEnabled: false,
      });
      if (effectiveThreadId) {
        const now = Date.now();
        voiceSessionStore.addThreadVoiceTurn(effectiveThreadId, {
          turnId: res.turnId,
          userPrompt: clean,
          source: 'texto',
          strategy: res.strategy,
          providerId: res.providerId,
          durationMs: res.durationMs,
          overallSuccess: res.overallSuccess,
          receipts: res.receipts,
          reply: res.reply,
          createdAt: now,
          completedAt: now + 1,
        });
      }
      if (res.reply?.trim()) {
        setSubmitFeedback({ text: res.reply.trim(), isError: !res.overallSuccess });
      }
    } catch (err) {
      setAttachedSnapshot(null);
      setSubmitFeedback({
        text: err instanceof Error && err.message.trim()
          ? err.message
          : translate(modsSecondaryAndArgosUiMessages, 'argosBarSendError'),
        isError: true,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const liveLevel = Math.max(0.2, Math.min(1, voice.liveAudioLevel || (voice.isListening ? 0.55 : 0.28)));

  return (
    <aside
      data-testid="argos-companion-bar"
      role="dialog"
      aria-label={t('argosBarDialogAria')}
      className={`argos-companion-bar rounded-dialog ${className}`.trim()}
    >
      {/* Top row: Status + Live Waveform Pill, Visual Context Attachment Chip, and Close */}
      <div className="argos-companion-bar__header">
        <div
          data-testid="argos-companion-status-pill"
          role="status"
          aria-live="polite"
          className="argos-companion-bar__status-pill"
        >
          <span
            data-testid="argos-companion-waveform"
            aria-hidden="true"
            className="argos-companion-bar__waveform"
          >
            {WAVE_BAR_FACTORS.map((factor, idx) => {
              const barPct = voice.micMuted
                ? 25
                : Math.round(Math.max(25, Math.min(100, factor * liveLevel * 100)));
              return (
                <span
                  key={idx}
                  className={`argos-companion-bar__wave-bar${
                    voice.micMuted ? ' argos-companion-bar__wave-bar--muted' : ''
                  }`}
                  style={{ height: `${barPct}%` }}
                />
              );
            })}
          </span>
          <span data-testid="argos-companion-status">{statusText}</span>
        </div>

        <div className="argos-companion-bar__header-actions">
          <button
            type="button"
            data-testid="argos-companion-attach-context-btn"
            onClick={() => void handleAttachContext()}
            className="argos-companion-bar__chip-btn h-7 rounded-control"
          >
            <span>{t('argosBarAttachViewBtn')}</span>
          </button>

          {attachedSnapshot ? (
            <span
              data-testid="argos-companion-context-badge"
              className="argos-companion-bar__context-badge h-7 rounded-control"
              title={attachedSnapshot.summaryText}
            >
              <span className="argos-companion-bar__context-title">{attachedSnapshot.activeTitle}</span>
              <button
                type="button"
                onClick={handleClearContext}
                aria-label={t('argosBarRemoveViewAria')}
                className="argos-companion-bar__context-clear"
              >
                ×
              </button>
            </span>
          ) : null}

          <button
            type="button"
            data-testid="argos-companion-close-btn"
            onClick={() => setOpenState(false)}
            aria-label={t('argosBarCloseAria')}
            title={t('argosBarCloseTitle')}
            className="argos-companion-bar__close-btn"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {/* Bottom row: Quick Hybrid Text/Voice Input + Call Controls */}
      <div className="argos-companion-bar__body">
        <form onSubmit={(e) => void handleSubmit(e)} className="argos-companion-bar__form">
          <input
            ref={inputRef}
            type="text"
            data-testid="argos-companion-input"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={t('argosBarInputPlaceholder')}
            aria-label={t('argosBarInputAria')}
            className="argos-companion-bar__input h-8 rounded-control"
          />
          <button
            type="submit"
            data-testid="argos-companion-send-btn"
            disabled={!inputText.trim() || submitting}
            className="argos-companion-bar__send-btn h-8 rounded-control"
          >
            {submitting ? t('sending') : t('send')}
          </button>
        </form>

        <div className="argos-companion-bar__controls" data-testid="argos-companion-controls">
          <button
            type="button"
            data-testid="argos-companion-mic-btn"
            onClick={() => voice.toggleMicMuted()}
            aria-pressed={voice.micMuted}
            aria-label={voice.micMuted ? t('argosBarUnmuteMic') : t('argosBarMuteMic')}
            title={voice.micMuted ? t('argosBarUnmuteMic') : t('argosBarMuteMic')}
            className={`argos-companion-bar__icon-btn${
              voice.micMuted ? ' argos-companion-bar__icon-btn--mic-muted' : ''
            }`}
          >
            {voice.micMuted ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="2" y1="2" x2="22" y2="22" />
                <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
                <path d="M5 10v2a7 7 0 0 0 12 5" />
                <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            )}
          </button>

          <button
            type="button"
            data-testid="argos-companion-speaker-btn"
            onClick={handleToggleSpeaker}
            aria-pressed={voice.speakerMuted}
            aria-label={
              voice.speakerMuted ? t('argosBarUnmuteSpeaker') : t('argosBarMuteSpeaker')
            }
            title={voice.speakerMuted ? t('argosBarUnmuteSpeaker') : t('argosBarMuteSpeaker')}
            className={`argos-companion-bar__icon-btn${
              voice.speakerMuted ? ' argos-companion-bar__icon-btn--speaker-muted' : ''
            }`}
          >
            {voice.speakerMuted ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            )}
          </button>

          <button
            type="button"
            data-testid="argos-companion-transfer-btn"
            onClick={handleTransferToThread}
            className="argos-companion-bar__transfer-btn"
          >
            {t('argosBarTransferBtn')}
          </button>

          <button
            type="button"
            data-testid="argos-companion-end-btn"
            onClick={handleEndSession}
            aria-label={t('argosBarEndAria')}
            className="argos-companion-bar__end-btn h-8 rounded-pill"
          >
            {t('argosBarEndBtn')}
          </button>
        </div>
      </div>

      {submitFeedback ? (
        <div
          data-testid="argos-companion-feedback"
          role="status"
          className={`argos-companion-bar__feedback${
            submitFeedback.isError ? ' argos-companion-bar__feedback--error' : ''
          }`}
        >
          <span className="argos-companion-bar__feedback-text">{submitFeedback.text}</span>
          <button
            type="button"
            onClick={() => setSubmitFeedback(null)}
            aria-label={t('argosBarCloseFeedbackAria')}
            className="argos-companion-bar__feedback-close"
          >
            ×
          </button>
        </div>
      ) : null}
    </aside>
  );
};

export default ArgosCompanionBar;
