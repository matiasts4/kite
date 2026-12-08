import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getVoiceCallReceipt,
  listVoiceCallReceipts,
  type RealtimeVoiceProvider,
  type VoiceCallReceipt,
} from '../../../lib/operator/voice/voiceCallReceipts';
import { CheckIcon, ChevronRightIcon, CopyIcon, MicIcon } from '../chat/ChatIcons';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import './VoiceTranscriptPane.css';

export interface VoiceTranscriptPaneProps {
  callId?: string | null;
  threadId?: string | null;
  className?: string;
}

function formatTransportBadge(
  transport: 'cascaded' | 'realtime',
  realtimeProvider: RealtimeVoiceProvider | undefined,
  locale: AppLocale,
): string {
  if (transport === 'realtime') {
    const prefix = translate(
      browserMarketplacePanelsMessages,
      'vtTransportRealtimePrefix',
      undefined,
      locale,
    );
    if (realtimeProvider === 'gemini_live') return `${prefix} · Gemini Live`;
    if (realtimeProvider === 'xai') return `${prefix} · xAI`;
    if (realtimeProvider === 'openai') return `${prefix} · OpenAI`;
    if (realtimeProvider === 'elevenlabs') return `${prefix} · ElevenLabs`;
    return prefix;
  }
  return translate(browserMarketplacePanelsMessages, 'vtTransportCascaded', undefined, locale);
}

function formatDurationBadge(durationMs: number): string {
  const totalSec = Math.max(0, Math.round((Number.isFinite(durationMs) ? durationMs : 0) / 1000));
  if (totalSec < 60) return `${totalSec} s`;
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return rem > 0 ? `${mins} m ${rem} s` : `${mins} m`;
}

function formatTurnWorkedLabel(durationMs: number | undefined, locale: AppLocale): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  const roundedSec = Math.round((durationMs / 1000) * 10) / 10;
  const formatted = Number.isInteger(roundedSec) ? `${roundedSec} s` : `${roundedSec.toFixed(1)} s`;
  return translate(
    browserMarketplacePanelsMessages,
    'vtWorkedLabel',
    { duration: formatted },
    locale,
  );
}

function formatTurnTime(timestampMs: number, locale: AppLocale): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '';
  try {
    return new Intl.DateTimeFormat(locale === 'es' ? 'es' : 'en', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(timestampMs));
  } catch {
    return '';
  }
}

function buildClipboardTranscript(receipt: VoiceCallReceipt, locale: AppLocale): string {
  const lines: string[] = [
    translate(
      browserMarketplacePanelsMessages,
      'vtClipboardHeader',
      {
        transport: formatTransportBadge(receipt.transport, receipt.realtimeProvider, locale),
        duration: formatDurationBadge(receipt.durationMs),
      },
      locale,
    ),
  ];

  if (receipt.summaryLead) {
    lines.push('', receipt.summaryLead);
  }
  if (receipt.summaryPoints && receipt.summaryPoints.length > 0) {
    for (const point of receipt.summaryPoints) {
      lines.push(`- ${point}`);
    }
  }

  const turns = [...(receipt.turnsSnapshot ?? [])].sort((a, b) => a.createdAt - b.createdAt);
  if (turns.length > 0) {
    lines.push('');
    const speakerYou = translate(browserMarketplacePanelsMessages, 'vtSpeakerYou', undefined, locale);
    const speakerAssistant = translate(
      browserMarketplacePanelsMessages,
      'vtSpeakerAssistant',
      undefined,
      locale,
    );
    for (const turn of turns) {
      const timeLabel = formatTurnTime(turn.createdAt, locale);
      const prefix = timeLabel ? `[${timeLabel}] ` : '';
      if (turn.userPrompt) {
        lines.push(`${prefix}${speakerYou}: ${turn.userPrompt}`);
      }
      if (turn.tools && turn.tools.length > 0) {
        lines.push(
          translate(
            browserMarketplacePanelsMessages,
            'vtClipboardTools',
            { tools: turn.tools.join(', ') },
            locale,
          ),
        );
      }
      if (turn.reply) {
        lines.push(`${prefix}${speakerAssistant}: ${turn.reply}`);
      }
    }
  }

  return lines.join('\n');
}

export const VoiceTranscriptPane: React.FC<VoiceTranscriptPaneProps> = ({
  callId = null,
  threadId = null,
  className = '',
}) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const [targetCallId, setTargetCallId] = useState<string | null>(callId);
  const [targetThreadId, setTargetThreadId] = useState<string | null>(threadId);
  const [receipt, setReceipt] = useState<VoiceCallReceipt | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [copied, setCopied] = useState<boolean>(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setTargetCallId(callId ?? null);
  }, [callId]);

  useEffect(() => {
    setTargetThreadId(threadId ?? null);
  }, [threadId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const loadReceipt = useCallback(
    async (
      requestedCallId: string | null,
      requestedThreadId: string | null,
      isCancelled: () => boolean
    ) => {
      setLoading(true);
      try {
        if (requestedCallId) {
          const direct = await getVoiceCallReceipt(requestedCallId);
          if (isCancelled()) return;
          if (direct) {
            setReceipt(direct);
            return;
          }
        }

        if (requestedThreadId) {
          const all = await listVoiceCallReceipts(50);
          if (isCancelled()) return;
          const match = all.find((item) => item.boundThreadId === requestedThreadId) ?? null;
          setReceipt(match);
          return;
        }

        if (!requestedCallId && !requestedThreadId) {
          const latest = await listVoiceCallReceipts(1);
          if (isCancelled()) return;
          setReceipt(latest[0] ?? null);
          return;
        }

        if (!isCancelled()) {
          setReceipt(null);
        }
      } catch (err) {
        console.warn('[VoiceTranscriptPane] Failed to load voice receipt:', err);
        if (!isCancelled()) {
          setReceipt(null);
        }
      } finally {
        if (!isCancelled()) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    void loadReceipt(targetCallId, targetThreadId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [targetCallId, targetThreadId, loadReceipt]);

  useEffect(() => {
    const handleUpdated = (event: Event) => {
      const updated = (event as CustomEvent<VoiceCallReceipt | undefined>).detail;
      if (!updated || !updated.callId) return;

      const matchesCall = Boolean(targetCallId && updated.callId === targetCallId);
      const matchesThread = Boolean(
        !targetCallId && targetThreadId && updated.boundThreadId === targetThreadId
      );
      const matchesUnscoped = !targetCallId && !targetThreadId;

      if (matchesCall || matchesThread || matchesUnscoped || receipt?.callId === updated.callId) {
        setReceipt(updated);
        setLoading(false);
      }
    };

    const handleOpenTranscript = (event: Event) => {
      const detail = (
        event as CustomEvent<{ callId?: string | null; threadId?: string | null } | undefined>
      ).detail;
      if (!detail) return;
      if (detail.callId !== undefined) {
        setTargetCallId(detail.callId ?? null);
      }
      if (detail.threadId !== undefined) {
        setTargetThreadId(detail.threadId ?? null);
      }
    };

    window.addEventListener('kite:voice-receipt-updated', handleUpdated);
    window.addEventListener('kite:open-voice-transcript', handleOpenTranscript);
    return () => {
      window.removeEventListener('kite:voice-receipt-updated', handleUpdated);
      window.removeEventListener('kite:open-voice-transcript', handleOpenTranscript);
    };
  }, [targetCallId, targetThreadId, receipt?.callId]);

  const sortedTurns = useMemo(() => {
    if (!receipt?.turnsSnapshot) return [];
    return [...receipt.turnsSnapshot].sort((a, b) => a.createdAt - b.createdAt);
  }, [receipt?.turnsSnapshot]);

  const handleCopy = async () => {
    if (!receipt) return;
    const text = buildClipboardTranscript(receipt, locale);
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch (err) {
      console.warn('[VoiceTranscriptPane] Failed to copy transcript to clipboard:', err);
    }
  };

  const handleSelectThread = (delegatedThreadId: string) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId: delegatedThreadId },
        })
      );
    }
  };

  const rootClass = `kite-voice-transcript-pane${className ? ` ${className}` : ''}`;

  if (!loading && !receipt) {
    return (
      <section data-testid="voice-transcript-pane" className={rootClass}>
        <header className="kite-voice-transcript-pane__header">
          <div className="kite-voice-transcript-pane__header-info">
            <div className="kite-voice-transcript-pane__title-row">
              <MicIcon size={14} />
              <h2 className="kite-voice-transcript-pane__title">{t('vtTitle')}</h2>
            </div>
          </div>
        </header>
        <div data-testid="voice-transcript-empty" className="kite-voice-transcript-pane__empty">
          <span className="kite-voice-transcript-pane__empty-icon" aria-hidden="true">
            <MicIcon size={16} />
          </span>
          <p className="kite-voice-transcript-pane__empty-title">{t('vtEmptyTitle')}</p>
          <p className="kite-voice-transcript-pane__empty-detail">{t('vtEmptyDetail')}</p>
        </div>
      </section>
    );
  }

  const hasStructuredSummary = Boolean(
    receipt?.summaryLead || (receipt?.summaryPoints && receipt.summaryPoints.length > 0)
  );
  const showPendingSummary = Boolean(receipt?.summaryPending && !hasStructuredSummary);

  return (
    <section data-testid="voice-transcript-pane" className={rootClass}>
      <header className="kite-voice-transcript-pane__header">
        <div className="kite-voice-transcript-pane__header-info">
          <div className="kite-voice-transcript-pane__title-row">
            <MicIcon size={14} />
            <h2 className="kite-voice-transcript-pane__title">{t('vtTitle')}</h2>
          </div>
          {receipt && (
            <div className="kite-voice-transcript-pane__meta">
              <span className="kite-voice-transcript-pane__meta-pill">
                {formatTransportBadge(receipt.transport, receipt.realtimeProvider, locale)}
              </span>
              <span className="kite-voice-transcript-pane__meta-pill">
                {formatDurationBadge(receipt.durationMs)}
              </span>
            </div>
          )}
        </div>

        {receipt && (
          <button
            type="button"
            className="kite-voice-transcript-pane__copy-btn"
            data-copied={copied ? 'true' : undefined}
            onClick={() => void handleCopy()}
            aria-label={copied ? t('commonCopied') : t('vtCopyTranscript')}
          >
            {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
            <span>{copied ? t('commonCopied') : t('vtCopyTranscript')}</span>
          </button>
        )}
      </header>

      {receipt && (
        <div className="kite-voice-transcript-pane__scroll">
          {(showPendingSummary || hasStructuredSummary) && (
            <div className="kite-voice-transcript-pane__summary-card">
              {showPendingSummary ? (
                <span className="kite-voice-transcript-pane__shimmer">{t('vtSummarizingCall')}</span>
              ) : (
                <>
                  {receipt.summaryLead && (
                    <p className="kite-voice-transcript-pane__summary-lead">
                      {receipt.summaryLead}
                    </p>
                  )}
                  {receipt.summaryPoints && receipt.summaryPoints.length > 0 && (
                    <ul className="kite-voice-transcript-pane__summary-points">
                      {receipt.summaryPoints.map((point, idx) => (
                        <li key={`${receipt.callId}-pane-pt-${idx}`}>{point}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}

          {sortedTurns.length > 0 && (
            <div className="kite-voice-transcript-pane__turns">
              {sortedTurns.map((turn) => {
                const workedLabel = formatTurnWorkedLabel(turn.durationMs, locale);
                const turnTime = formatTurnTime(turn.createdAt, locale);
                return (
                  <article
                    key={turn.turnId}
                    data-testid="voice-transcript-turn"
                    className="kite-voice-transcript-pane__turn"
                  >
                    <div className="kite-voice-transcript-pane__turn-head">
                      <span className="kite-voice-transcript-pane__turn-time">{turnTime}</span>
                      {workedLabel && (
                        <span className="kite-voice-transcript-pane__worked">{workedLabel}</span>
                      )}
                    </div>

                    {turn.userPrompt && (
                      <div className="kite-voice-transcript-pane__speaker-block">
                        <span className="kite-voice-transcript-pane__speaker-label">
                          {t('vtSpeakerYou')}
                        </span>
                        <p className="kite-voice-transcript-pane__turn-text">{turn.userPrompt}</p>
                      </div>
                    )}

                    {((turn.tools && turn.tools.length > 0) || turn.delegatedThreadId) && (
                      <div className="kite-voice-transcript-pane__tools-row">
                        {(turn.tools ?? []).map((tool) => (
                          <span key={tool} className="kite-voice-transcript-pane__tool-badge">
                            {tool}
                          </span>
                        ))}
                        {turn.delegatedThreadId && (
                          <button
                            type="button"
                            className="kite-voice-transcript-pane__thread-btn"
                            onClick={() => handleSelectThread(turn.delegatedThreadId!)}
                          >
                            <span>{t('commonOpenThread')}</span>
                            <ChevronRightIcon size={11} />
                          </button>
                        )}
                      </div>
                    )}

                    {turn.reply && (
                      <div className="kite-voice-transcript-pane__speaker-block">
                        <span className="kite-voice-transcript-pane__speaker-label kite-voice-transcript-pane__speaker-label--assistant">
                          Argos
                        </span>
                        <p className="kite-voice-transcript-pane__turn-text">{turn.reply}</p>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
