import React, { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';
import { VoiceSpeedPopover } from './VoiceSpeedPopover';

export interface VoiceCallBarProps {
  activeSpeaker?: 'you' | 'agent';
  speakerLevel?: number;
  getSpeakerLevel?: () => number;
  subscribeAudioLevels?: (cb: () => void) => () => void;
  startedAt?: number;
  linkPhase?: 'connecting' | 'reconnecting';
  isThinking?: boolean;
  isListening?: boolean;
  playbackSpeed: number;
  onChangePlaybackSpeed: (speed: number) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  micMuted?: boolean;
  speakerMuted?: boolean;
  onToggleMicMuted?: () => void;
  onToggleSpeakerMuted?: () => void;
  onEndSession?: () => void;
  showCallActions?: boolean;
  className?: string;
}

export function formatCallDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const iconProps = {
  width: 14,
  height: 14,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

const EQUALIZER_WEIGHTS = [0.62, 1.0, 0.72] as const;

export const VoiceCallBar: React.FC<VoiceCallBarProps> = ({
  activeSpeaker = 'agent',
  speakerLevel = 0,
  getSpeakerLevel,
  subscribeAudioLevels,
  startedAt,
  linkPhase,
  isThinking = false,
  isListening = false,
  playbackSpeed,
  onChangePlaybackSpeed,
  collapsed,
  onToggleCollapse,
  micMuted = false,
  speakerMuted = false,
  onToggleMicMuted,
  onToggleSpeakerMuted,
  onEndSession,
  showCallActions = false,
  className = '',
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || linkPhase) {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, linkPhase]);

  const speakerBadgeRef = useRef<HTMLSpanElement>(null);
  const orbDotRef = useRef<HTMLSpanElement>(null);
  const eqContainerRef = useRef<HTMLSpanElement>(null);
  const eqBarRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const getSpeakerLevelRef = useRef(getSpeakerLevel);
  getSpeakerLevelRef.current = getSpeakerLevel;

  useEffect(() => {
    if (!subscribeAudioLevels || !getSpeakerLevelRef.current) return;
    let lastUpdatedAt = 0;

    const applySpeakerLevel = (force = false) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!force && now - lastUpdatedAt < 50) return;
      lastUpdatedAt = now;
      const raw = getSpeakerLevelRef.current ? getSpeakerLevelRef.current() : speakerLevel;
      const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
      const isLive = clamped > 0.04 || isListening || isThinking;
      if (speakerBadgeRef.current) {
        if (isLive) speakerBadgeRef.current.setAttribute('data-live', 'true');
        else speakerBadgeRef.current.removeAttribute('data-live');
      }
      orbDotRef.current?.classList.toggle('kite-voice-callbar__orb-dot--live', isLive);
      eqContainerRef.current?.classList.toggle('kite-voice-eq--active', clamped > 0.04);
      const base = isThinking ? 0.42 : 0.28;
      EQUALIZER_WEIGHTS.forEach((weight, idx) => {
        const barEl = eqBarRefs.current[idx];
        if (!barEl) return;
        const scale = Math.min(1, Math.max(0.24, base + clamped * weight * 0.72));
        barEl.style.setProperty('--eq-scale', scale.toFixed(3));
      });
    };

    applySpeakerLevel(true);
    return subscribeAudioLevels(() => {
      applySpeakerLevel(false);
    });
  }, [subscribeAudioLevels, isListening, isThinking, speakerLevel, activeSpeaker]);

  const clampedLevel = Number.isFinite(speakerLevel)
    ? Math.max(0, Math.min(1, speakerLevel))
    : 0;
  const elapsedMs =
    typeof startedAt === 'number' && Number.isFinite(startedAt)
      ? Math.max(0, nowMs - startedAt)
      : 0;

  return (
    <header
      data-testid="voice-teleprompter-call-bar"
      className={`kite-voice-callbar ${className}`.trim()}
    >
      <div className="kite-voice-callbar__left">
        <span
          ref={speakerBadgeRef}
          data-testid="live-turn-speaker"
          data-speaker={activeSpeaker}
          data-live={clampedLevel > 0.04 || isListening || isThinking ? 'true' : undefined}
          className="kite-voice-callbar__speaker"
        >
          <span
            ref={orbDotRef}
            className={`kite-voice-callbar__orb-dot${
              clampedLevel > 0.04 || isListening || isThinking
                ? ' kite-voice-callbar__orb-dot--live'
                : ''
            }`}
            aria-hidden="true"
          />
          {activeSpeaker === 'you' ? (
            <svg {...iconProps} className="kite-voice-callbar__mic-icon">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
            </svg>
          ) : (
            <span
              ref={eqContainerRef}
              className={`kite-voice-eq${clampedLevel > 0.04 ? ' kite-voice-eq--active' : ''}`}
              aria-hidden="true"
            >
              {EQUALIZER_WEIGHTS.map((weight, idx) => {
                const base = isThinking ? 0.42 : 0.28;
                const scale = Math.min(1, Math.max(0.24, base + clampedLevel * weight * 0.72));
                return (
                  <span
                    key={idx}
                    ref={(el) => {
                      eqBarRefs.current[idx] = el;
                    }}
                    className="kite-voice-eq-bar"
                    style={{ '--eq-scale': scale.toFixed(3) } as React.CSSProperties}
                  />
                );
              })}
            </span>
          )}
          <span className="kite-voice-callbar__speaker-label">
            {activeSpeaker === 'you' ? t('voiceSpeakerYou') : t('voiceSpeakerArgos')}
          </span>
        </span>

        {linkPhase ? (
          <span
            data-testid="voice-call-timer"
            data-link-phase={linkPhase}
            className="kite-voice-callbar__link-status"
          >
            {linkPhase === 'connecting' ? t('connectingEllipsis') : t('reconnectingEllipsis')}
          </span>
        ) : (
          <span data-testid="voice-call-timer" className="kite-voice-callbar__timer">
            {formatCallDuration(elapsedMs)}
          </span>
        )}
      </div>

      <div className="kite-voice-callbar__right">
        <VoiceSpeedPopover
          playbackSpeed={playbackSpeed}
          onChangePlaybackSpeed={onChangePlaybackSpeed}
        />

        <button
          type="button"
          data-testid="voice-teleprompter-collapse"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('expandTeleprompter') : t('minimizeTeleprompter')}
          title={collapsed ? t('expandTeleprompter') : t('minimizeTeleprompter')}
          onClick={onToggleCollapse}
          className="kite-voice-callbar__collapse-btn rounded-control"
        >
          <svg
            width={13}
            height={13}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={`kite-voice-callbar__chevron${collapsed ? ' kite-voice-callbar__chevron--collapsed' : ''}`}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>

        {showCallActions ? (
          <>
            <button
              type="button"
              data-testid="voice-call-mic-toggle"
              aria-pressed={Boolean(micMuted)}
              aria-label={micMuted ? t('unmuteMic') : t('muteMic')}
              title={micMuted ? t('unmuteMic') : t('muteMic')}
              data-muted={micMuted ? 'true' : undefined}
              onClick={onToggleMicMuted}
              className="kite-voice-callbar__action-btn rounded-control"
            >
              {micMuted ? (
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
              data-testid="voice-call-speaker-toggle"
              aria-pressed={Boolean(speakerMuted)}
              aria-label={speakerMuted ? t('unmuteSpeaker') : t('muteSpeaker')}
              title={speakerMuted ? t('unmuteSpeaker') : t('muteSpeaker')}
              data-muted={speakerMuted ? 'true' : undefined}
              onClick={onToggleSpeakerMuted}
              className="kite-voice-callbar__action-btn rounded-control"
            >
              {speakerMuted ? (
                <svg {...iconProps}>
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="22" y1="9" x2="16" y2="15" />
                  <line x1="16" y1="9" x2="22" y2="15" />
                </svg>
              ) : (
                <svg {...iconProps}>
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                </svg>
              )}
            </button>

            <span className="kite-voice-callbar__divider" aria-hidden="true" />

            <button
              type="button"
              data-testid="voice-call-end"
              aria-label={t('endVoiceSession')}
              title={t('endVoiceSession')}
              onClick={onEndSession}
              className="kite-voice-callbar__end-btn rounded-pill"
            >
              <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
              <span className="kite-voice-callbar__end-label">{t('end')}</span>
            </button>
          </>
        ) : null}
      </div>
    </header>
  );
};
