import React, { useState, useEffect, useRef } from 'react';
import type { DictationAvailability, DictationInputDevice, DictationSettings } from './types';
import {
  loadOperatorConfig,
  saveOperatorConfig,
  syncNativeCredentialsWithVault,
  type OperatorConfig,
} from '../../../lib/operator/operatorConfig';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { toast } from '../../../lib/toast';
import { MicCalibrationCard } from './voice/MicCalibrationCard';
import { useMessages } from '../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../lib/i18n/messages/settingsVoiceArgos';

interface VoiceTabProps {
  dictationSettings: DictationSettings;
  dictationAvailability: DictationAvailability;
  dictationDevices: DictationInputDevice[];
  onUpdateDictationMode: (mode: 'cloud' | 'local') => void;
  onToggleCues: () => void;
  onResetShortcut: () => void;
  onSelectDevice: (deviceId: string | null) => void;
  onChooseWhisperModel: () => void;
  onRequestMicrophone: () => void;
}

let vaultSyncDone = false;
let vaultSyncInFlight: Promise<OperatorConfig> | null = null;

function ensureVaultSyncedOnce(): Promise<OperatorConfig> | null {
  if (vaultSyncDone) return null;
  if (!vaultSyncInFlight) {
    vaultSyncInFlight = syncNativeCredentialsWithVault()
      .then((synced) => {
        vaultSyncDone = true;
        return synced;
      })
      .finally(() => {
        vaultSyncInFlight = null;
      });
  }
  return vaultSyncInFlight;
}

function readGrokKeyFromConfig(cfg: OperatorConfig): string {
  try {
    return (
      cfg.grokTranscriptionApiKey ||
      localStorage.getItem('kite_grok_transcription_api_key') ||
      cfg.grokApiKey ||
      ''
    );
  } catch {
    return cfg.grokTranscriptionApiKey || cfg.grokApiKey || '';
  }
}

export const VoiceTab: React.FC<VoiceTabProps> = ({
  dictationSettings,
  dictationAvailability,
  dictationDevices,
  onUpdateDictationMode,
  onToggleCues,
  onResetShortcut,
  onSelectDevice,
  onChooseWhisperModel,
  onRequestMicrophone,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const initialCfgRef = useRef<OperatorConfig | null>(null);
  if (initialCfgRef.current === null) {
    initialCfgRef.current = loadOperatorConfig();
  }
  const [operatorCfg, setOperatorCfg] = useState<OperatorConfig>(initialCfgRef.current);
  const [grokKeyInput, setGrokKeyInput] = useState<string>(() =>
    readGrokKeyFromConfig(initialCfgRef.current!)
  );
  const [showKey, setShowKey] = useState(false);
  const [savedBadge, setSavedBadge] = useState(false);
  const [elevenKeyInput, setElevenKeyInput] = useState<string>(
    () => initialCfgRef.current!.elevenlabsApiKey || ''
  );
  const [showElevenKey, setShowElevenKey] = useState(false);
  const [savedElevenBadge, setSavedElevenBadge] = useState(false);
  const [autoExecute, setAutoExecute] = useState<boolean>(() => {
    try {
      return localStorage.getItem('kite_zed_auto_execute') !== 'false';
    } catch {
      return true;
    }
  });
  const [ttsFeedback, setTtsFeedback] = useState<boolean>(() => {
    try {
      return localStorage.getItem('kite_zed_tts_enabled') !== 'false';
    } catch {
      return true;
    }
  });
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedElevenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let mounted = true;
    const syncPromise = ensureVaultSyncedOnce();
    if (syncPromise) {
      void syncPromise.then((synced) => {
        if (!mounted) return;
        setOperatorCfg(synced);
        const nextGrok = readGrokKeyFromConfig(synced);
        setGrokKeyInput((prev) => (prev.trim() ? prev : nextGrok));
        setElevenKeyInput((prev) => (prev.trim() ? prev : synced.elevenlabsApiKey || ''));
      });
    }

    const handleConfigUpdated = (e: Event) => {
      const detail = (e as CustomEvent<OperatorConfig>).detail ?? loadOperatorConfig();
      setOperatorCfg(detail);
      if (detail.grokTranscriptionApiKey) {
        setGrokKeyInput(detail.grokTranscriptionApiKey);
      }
      if (detail.elevenlabsApiKey !== undefined) {
        setElevenKeyInput(detail.elevenlabsApiKey);
      }
    };
    window.addEventListener('kite:operator-config-updated', handleConfigUpdated);
    return () => {
      mounted = false;
      window.removeEventListener('kite:operator-config-updated', handleConfigUpdated);
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      if (savedElevenTimerRef.current) clearTimeout(savedElevenTimerRef.current);
    };
  }, []);

  const handleSaveGrokKey = () => {
    const trimmed = grokKeyInput.trim();
    try {
      localStorage.setItem('kite_grok_transcription_api_key', trimmed);
      const updated = saveOperatorConfig({ grokTranscriptionApiKey: trimmed });
      setOperatorCfg(updated);
      setSavedBadge(true);
      toast.success(t('voiceTabGrokToastTitle'), t('voiceTabGrokToastBody'));
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      savedBadgeTimerRef.current = setTimeout(() => setSavedBadge(false), 2000);
    } catch {
      toast.error(t('saveErrorTitle'), t('voiceTabGrokErrorBody'));
    }
  };

  const handleToggleTtsEngine = (engine: 'browser' | 'elevenlabs') => {
    const updated = saveOperatorConfig({ ttsEngine: engine });
    setOperatorCfg(updated);
  };

  const handleSaveElevenKey = () => {
    const trimmed = elevenKeyInput.trim();
    try {
      const updated = saveOperatorConfig({
        elevenlabsApiKey: trimmed,
        ttsEngine: trimmed ? 'elevenlabs' : operatorCfg.ttsEngine,
      });
      setOperatorCfg(updated);
      setSavedElevenBadge(true);
      toast.success(t('voiceTabElevenToastTitle'), t('voiceTabElevenToastBody'));
      if (savedElevenTimerRef.current) clearTimeout(savedElevenTimerRef.current);
      savedElevenTimerRef.current = setTimeout(() => setSavedElevenBadge(false), 2000);
    } catch {
      toast.error(t('saveErrorTitle'), t('voiceTabElevenErrorBody'));
    }
  };

  return (
    <>
      <section className="settings-group">
        <h2 className="settings-group__title">{t('voiceTabSttHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabTranscriptionTitle')}</h3>
              <p>{t('voiceTabTranscriptionDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('voiceTabTranscriptionTitle')} className="ui-segmented">
                <button
                  aria-pressed={dictationSettings.mode === 'local'}
                  className="ui-segmented__item"
                  onClick={() => onUpdateDictationMode('local')}
                  type="button"
                >
                  {dictationSettings.mode === 'local' && (
                    <SegmentedIndicator group="settings-voice-transcription" />
                  )}
                  <span>{t('voiceTabTranscriptionOnPc')}</span>
                </button>
                <button
                  aria-pressed={dictationSettings.mode === 'cloud'}
                  className="ui-segmented__item"
                  onClick={() => onUpdateDictationMode('cloud')}
                  type="button"
                >
                  {dictationSettings.mode === 'cloud' && (
                    <SegmentedIndicator group="settings-voice-transcription" />
                  )}
                  <span>{t('voiceTabTranscriptionCloud')}</span>
                </button>
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabPrivacyTitle')}</h3>
              <p>
                {dictationAvailability.guidance ||
                  (dictationSettings.mode === 'cloud'
                    ? t('voiceTabPrivacyCloudUnavailable')
                    : t('voiceTabPrivacyLocalMissing'))}
              </p>
            </div>
            <div className="settings-row__control">
              <span
                className="settings-badge"
                data-tone={dictationSettings.mode === 'local' ? 'running' : 'accent'}
              >
                {dictationSettings.mode === 'local'
                  ? t('voiceTabBadgeLocal')
                  : t('voiceTabBadgeCloud')}
              </span>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                {dictationSettings.mode === 'local'
                  ? t('voiceTabLocalEngineTitle')
                  : t('voiceTabCloudModelTitle')}
              </h3>
              <p>
                {dictationSettings.mode === 'local'
                  ? t('voiceTabLocalEngineDesc')
                  : t('voiceTabCloudModelDesc')}
              </p>
            </div>
            <div className="settings-row__control">
              {dictationSettings.mode === 'local' ? (
                <button
                  className="settings-control ui-button"
                  onClick={onChooseWhisperModel}
                  type="button"
                >
                  {t('voiceTabChooseWhisper')}
                </button>
              ) : (
                <span className="settings-badge" data-tone="warning">
                  {t('unavailable')}
                </span>
              )}
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabLanguageTitle')}</h3>
              <p>{t('voiceTabLanguageDesc')}</p>
            </div>
            <div className="settings-row__control">
              <span className="settings-badge">{t('voiceTabLanguageAuto')}</span>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group__title">{t('voiceTabDictationHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabShortcutTitle')}</h3>
              <p>{t('voiceTabShortcutDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-label={t('voiceTabShortcutAria')}
                className="settings-control dictation-shortcut__recorder ui-button"
                type="button"
              >
                <kbd>Ctrl+Shift+D</kbd>
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabCuesTitle')}</h3>
              <p>{t('voiceTabCuesDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={dictationSettings.cuesEnabled}
                aria-label={t('voiceTabCuesAria')}
                className="ui-switch"
                onClick={onToggleCues}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabMicAccessTitle')}</h3>
              <p>{dictationAvailability.guidance || t('voiceTabMicAccessChecking')}</p>
            </div>
            <div className="settings-row__control">
              <button className="settings-control ui-button" onClick={onRequestMicrophone} type="button">
                {t('voiceTabMicAccessAllow')}
              </button>
              <span
                className="settings-badge"
                data-tone={dictationAvailability.canStart ? 'running' : 'warning'}
              >
                {dictationAvailability.canStart ? t('ready') : t('unavailable')}
              </span>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabResetShortcutTitle')}</h3>
              <p>{t('voiceTabResetShortcutDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button className="settings-control ui-button" onClick={onResetShortcut} type="button">
                {t('reset')}
              </button>
            </div>
          </div>
        </div>
      </section>

      <MicCalibrationCard
        devices={dictationDevices}
        deviceId={dictationSettings.deviceId ?? null}
        onSelectDevice={onSelectDevice}
      />

      <section className="settings-group">
        <h2 className="settings-group__title">{t('voiceTabZedHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabZedModeTitle')}</h3>
              <p>{t('voiceTabZedModeDesc')}</p>
            </div>
            <div className="settings-row__control">
              <span className="settings-badge" data-tone={grokKeyInput.trim() ? 'running' : 'idle'}>
                {grokKeyInput.trim() ? t('voiceTabZedBadgeCloud') : t('voiceTabZedBadgeBrowser')}
              </span>
            </div>
          </div>

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabGrokKeyTitle')}</h3>
              <p>{t('voiceTabGrokKeyDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="settings-credential">
                <input
                  type={showKey ? 'text' : 'password'}
                  className="ui-field"
                  placeholder="xai-..."
                  value={grokKeyInput}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t('voiceTabGrokKeyTitle')}
                  onChange={(e) => setGrokKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="settings-control ui-button"
                  onClick={() => setShowKey(!showKey)}
                  title={showKey ? t('hideKey') : t('showKey')}
                >
                  {showKey ? t('hide') : t('show')}
                </button>
                <button
                  type="button"
                  className="settings-control ui-button ui-button--primary"
                  onClick={handleSaveGrokKey}
                >
                  {savedBadge ? t('savedCheck') : t('save')}
                </button>
              </div>
              {grokKeyInput.trim() ? (
                <span
                  style={{
                    fontSize: '11px',
                    color: 'var(--status-running, #4ade80)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    marginTop: '4px',
                  }}
                >
                  {t('voiceTabGrokKeyVault')}
                </span>
              ) : null}
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabAutoExecuteTitle')}</h3>
              <p>{t('voiceTabAutoExecuteDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={autoExecute}
                aria-label={t('voiceTabAutoExecuteAria')}
                className="ui-switch"
                role="switch"
                type="button"
                onClick={() => {
                  const next = !autoExecute;
                  setAutoExecute(next);
                  localStorage.setItem('kite_zed_auto_execute', String(next));
                }}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabTtsResponseTitle')}</h3>
              <p>{t('voiceTabTtsResponseDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                aria-checked={ttsFeedback}
                aria-label={t('voiceTabTtsResponseAria')}
                className="ui-switch"
                role="switch"
                type="button"
                onClick={() => {
                  const next = !ttsFeedback;
                  setTtsFeedback(next);
                  localStorage.setItem('kite_zed_tts_enabled', String(next));
                }}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabTtsEngineTitle')}</h3>
              <p>{t('voiceTabTtsEngineDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('voiceTabTtsEngineAria')} className="ui-segmented">
                <button
                  type="button"
                  aria-pressed={operatorCfg.ttsEngine !== 'elevenlabs'}
                  className="ui-segmented__item"
                  onClick={() => handleToggleTtsEngine('browser')}
                >
                  {operatorCfg.ttsEngine !== 'elevenlabs' && (
                    <SegmentedIndicator group="voice-tab-tts-engine" />
                  )}
                  <span>{t('voiceTabTtsEngineNative')}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={operatorCfg.ttsEngine === 'elevenlabs'}
                  className="ui-segmented__item"
                  onClick={() => handleToggleTtsEngine('elevenlabs')}
                >
                  {operatorCfg.ttsEngine === 'elevenlabs' && (
                    <SegmentedIndicator group="voice-tab-tts-engine" />
                  )}
                  <span>{t('voiceTabTtsEngineElevenLabs')}</span>
                </button>
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('voiceTabElevenKeyTitle')}</h3>
              <p>{t('voiceTabElevenKeyDesc')}</p>
            </div>
            <div className="settings-row__control">
              <div className="settings-credential">
                <input
                  type={showElevenKey ? 'text' : 'password'}
                  className="ui-field"
                  placeholder="xi_..."
                  value={elevenKeyInput}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t('voiceTabElevenKeyAria')}
                  onChange={(e) => setElevenKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="settings-control ui-button"
                  onClick={() => setShowElevenKey(!showElevenKey)}
                  title={showElevenKey ? t('hideKey') : t('showKey')}
                >
                  {showElevenKey ? t('hide') : t('show')}
                </button>
                <button
                  type="button"
                  className="settings-control ui-button ui-button--primary"
                  onClick={handleSaveElevenKey}
                >
                  {savedElevenBadge ? t('savedCheck') : t('save')}
                </button>
              </div>
              {elevenKeyInput.trim() ? (
                <span
                  style={{
                    fontSize: '11px',
                    color: 'var(--status-running, #4ade80)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    marginTop: '4px',
                  }}
                >
                  {t('voiceTabElevenKeyVault')}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </>
  );
};
