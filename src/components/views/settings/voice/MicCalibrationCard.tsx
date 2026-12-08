import React, { useEffect, useRef, useState } from 'react';
import { SelectMenu } from '../../../ui/SelectMenu';
import type { DictationInputDevice } from '../types';
import {
  releaseOperatorCapture,
  startMicrophoneTest,
  startTranscriptionTestSession,
  type MicrophoneTester,
  type TranscriptionTestResult,
  type TranscriptionTestSession,
} from '../../../../lib/operator/voice/zedVoice';
import { useMessages } from '../../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../../lib/i18n/messages/settingsVoiceArgos';

interface MicCalibrationCardProps {
  devices: DictationInputDevice[];
  deviceId: string | null;
  onSelectDevice: (deviceId: string | null) => void;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export const MicCalibrationCard: React.FC<MicCalibrationCardProps> = ({
  devices,
  deviceId,
  onSelectDevice,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const selectedId = deviceId || 'automatic';
  const [isTestingMic, setIsTestingMic] = useState(false);
  const [testMicLevel, setTestMicLevel] = useState(0);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const micTesterRef = useRef<MicrophoneTester | null>(null);

  const [transcriptionTestState, setTranscriptionTestState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [transcriptionTestSeconds, setTranscriptionTestSeconds] = useState(0);
  const [transcriptionResult, setTranscriptionResult] = useState<TranscriptionTestResult | null>(null);
  const transcriptionSessionRef = useRef<TranscriptionTestSession | null>(null);
  const transcriptionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      micTesterRef.current?.stop();
      micTesterRef.current = null;
      transcriptionSessionRef.current?.cancel();
      transcriptionSessionRef.current = null;
      if (transcriptionTimerRef.current) {
        clearInterval(transcriptionTimerRef.current);
        transcriptionTimerRef.current = null;
      }
    };
  }, []);

  const captureDeviceId = selectedId === 'automatic' ? null : selectedId;

  const handleToggleMicTest = async () => {
    if (isTestingMic) {
      micTesterRef.current?.stop();
      micTesterRef.current = null;
      setIsTestingMic(false);
      setTestMicLevel(0);
      setMicTestError(null);
      return;
    }

    setMicTestError(null);
    try {
      await releaseOperatorCapture();
      const tester = await startMicrophoneTest(captureDeviceId, (level) => {
        setTestMicLevel(level);
      });
      micTesterRef.current = tester;
      setIsTestingMic(true);
    } catch (err) {
      setMicTestError(errorMessage(err, t('micCardMicErrorFallback')));
      setIsTestingMic(false);
      setTestMicLevel(0);
    }
  };

  const finishTranscription = async (session: TranscriptionTestSession | null, elapsed: number) => {
    if (!session) {
      setTranscriptionTestState('idle');
      return;
    }
    setTranscriptionTestState('transcribing');
    try {
      const result = await session.stopAndTranscribe();
      setTranscriptionResult(result);
    } catch (err) {
      setTranscriptionResult({
        success: false,
        error: errorMessage(err, t('micCardSttUnexpectedError')),
        engine: t('unknown'),
        latencyMs: 0,
        durationSecs: elapsed,
      });
    } finally {
      setTranscriptionTestState('idle');
    }
  };

  const handleToggleTranscriptionTest = async () => {
    if (transcriptionTestState === 'recording') {
      if (transcriptionTimerRef.current) {
        clearInterval(transcriptionTimerRef.current);
        transcriptionTimerRef.current = null;
      }
      const session = transcriptionSessionRef.current;
      transcriptionSessionRef.current = null;
      await finishTranscription(session, transcriptionTestSeconds);
      return;
    }

    if (transcriptionTestState !== 'idle') return;

    setTranscriptionResult(null);
    setTranscriptionTestSeconds(0);
    try {
      await releaseOperatorCapture();
      const session = await startTranscriptionTestSession(captureDeviceId);
      transcriptionSessionRef.current = session;
      setTranscriptionTestState('recording');

      let elapsed = 0;
      transcriptionTimerRef.current = setInterval(() => {
        elapsed += 1;
        setTranscriptionTestSeconds(elapsed);
        if (elapsed < 8 || !transcriptionSessionRef.current) return;
        if (transcriptionTimerRef.current) {
          clearInterval(transcriptionTimerRef.current);
          transcriptionTimerRef.current = null;
        }
        const currentSession = transcriptionSessionRef.current;
        transcriptionSessionRef.current = null;
        void finishTranscription(currentSession, elapsed);
      }, 1000);
    } catch (err) {
      setTranscriptionResult({
        success: false,
        error: errorMessage(err, t('micCardSttAccessError')),
        engine: t('unknown'),
        latencyMs: 0,
        durationSecs: 0,
      });
      setTranscriptionTestState('idle');
    }
  };

  const rows = [
    { id: 'automatic', title: t('micCardAutomatic') },
    ...devices.map((device) => ({ id: device.id, title: device.name })),
  ];
  if (!rows.some((row) => row.id === selectedId)) {
    rows.push({ id: selectedId, title: selectedId });
  }
  const selectedTitle = rows.find((row) => row.id === selectedId)?.title ?? t('micCardAutomatic');

  return (
    <section className="settings-group">
      <h2 className="settings-group__title">{t('micCardTitle')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('micCardMicTitle')}</h3>
            <p>{t('micCardMicDesc')}</p>
          </div>
          <div className="settings-row__control settings-row__control--menu">
            <SelectMenu
              label={t('micCardMicTitle')}
              variant="field"
              className="settings-select"
              value={selectedId}
              rows={rows}
              triggerLabel={selectedTitle}
              onSelect={(id) => onSelectDevice(id === 'automatic' ? null : id)}
            />
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('micCardVuTitle')}</h3>
            <p>
              {isTestingMic
                ? testMicLevel > 0.08
                  ? t('micCardVuDetected', { percent: Math.round(testMicLevel * 100) })
                  : t('micCardVuSilent')
                : t('micCardVuIdle')}
            </p>
          </div>
          <div className="settings-row__control settings-vu-row">
            <div className="settings-vu" aria-hidden="true">
              <div
                className={`settings-vu__fill${testMicLevel > 0.7 ? ' settings-vu__fill--hot' : ''}`}
                style={{ width: `${Math.round(testMicLevel * 100)}%` }}
              />
            </div>
            <button
              type="button"
              className={isTestingMic ? 'settings-control danger-button' : 'settings-control ui-button'}
              onClick={() => void handleToggleMicTest()}
            >
              {isTestingMic ? t('stop') : t('test')}
            </button>
          </div>
        </div>
        {micTestError ? <div className="settings-inline-error">{micTestError}</div> : null}

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('micCardSttTitle')}</h3>
            <p>
              {transcriptionTestState === 'idle'
                ? t('micCardSttIdle')
                : transcriptionTestState === 'recording'
                  ? t('micCardSttRecording', { seconds: transcriptionTestSeconds })
                  : t('micCardSttTranscribing')}
            </p>
          </div>
          <div className="settings-row__control">
            <button
              type="button"
              className={transcriptionTestState === 'recording' ? 'settings-control danger-button' : 'settings-control ui-button'}
              onClick={() => void handleToggleTranscriptionTest()}
              disabled={transcriptionTestState === 'transcribing'}
            >
              {transcriptionTestState === 'recording'
                ? t('micCardSttStopAndTranscribe')
                : transcriptionTestState === 'transcribing'
                  ? t('micCardSttTranscribingBtn')
                  : t('micCardSttStartBtn')}
            </button>
          </div>
        </div>
        {transcriptionResult ? (
          <div
            className={`settings-transcription-result${transcriptionResult.success ? ' is-ok' : ' is-error'}`}
          >
            <div className="settings-transcription-result__meta">
              <span className="settings-badge" data-tone={transcriptionResult.success ? 'running' : 'warning'}>
                {transcriptionResult.success ? `✓ ${transcriptionResult.engine}` : t('micCardSttFailedBadge')}
              </span>
              <span>
                {t('micCardSttMeta', {
                  duration: transcriptionResult.durationSecs.toFixed(1),
                  latency: transcriptionResult.latencyMs,
                })}
              </span>
            </div>
            {transcriptionResult.success ? (
              <div className="settings-transcription-result__text">
                {transcriptionResult.text
                  ? `"${transcriptionResult.text}"`
                  : t('micCardSttSilentText')}
              </div>
            ) : (
              <div className="settings-transcription-result__error">{transcriptionResult.error}</div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
};
