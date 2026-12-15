import React, { useEffect, useState } from 'react';
import {
  DEFAULT_REALTIME_ENDPOINTS,
  ELEVENLABS_REALTIME_MODELS,
  OperatorConfig,
  RealtimeProviderId,
  loadOperatorConfig,
  sanitizeRealtimeProvider,
  sanitizeVoiceIdleTimeoutSec,
  saveOperatorConfig,
} from '../../../../lib/operator/operatorConfig';
import { invokeCommand, isTauriEnvironment } from '../../../../lib/ipc';
import { SegmentedIndicator } from '../../../ui/SegmentedIndicator';
import { SelectMenu, type SelectMenuRow } from '../../../ui/SelectMenu';
import { Badge } from '../../../ui/Badge';
import { Card } from '../../../ui/Card';
import { toast } from '../../../../lib/toast';
import {
  listAudioInputDevices,
  listAudioOutputDevices,
  type AudioInputDeviceInfo,
  type AudioOutputDeviceInfo,
} from '../../../../lib/operator/voice/audioDevices';
import {
  readUnifiedAudioSettings,
  subscribeUnifiedAudioSettings,
  updateUnifiedAudioSettings,
  type UnifiedAudioSettings,
} from '../../../../lib/operator/voice/audioSettingsSync';
import {
  listVoiceCallReceipts,
  type VoiceCallReceipt,
} from '../../../../lib/operator/voice/voiceCallReceipts';
import { getVoicePalette, isKnownVoicePreset } from '../../../../lib/operator/config/voicePalettes';
import { VoicePickerModal } from './VoicePickerModal';
import { useSettingsNavigation } from '../settingsNavigation';
import { useMessages } from '../../../../lib/i18n';
import {
  ELEVEN_REALTIME_MODEL_KEY_BY_ID,
  VOICE_PRESET_TONE_KEY_BY_ID,
  settingsVoiceArgosMessages,
} from '../../../../lib/i18n/messages/settingsVoiceArgos';

const GROK_TRANSCRIPTION_KEY_STORAGE_KEY = 'kite_grok_transcription_api_key';

interface LocalSttEngineInfo {
  id: string;
  label: string;
  available: boolean;
  detail?: string;
}

interface DictationAvailabilityPayload {
  state?: string;
  guidance?: string;
  localEngines?: LocalSttEngineInfo[];
}

export interface ArgosAudioSectionProps {
  config?: OperatorConfig;
  onFieldChange?: <K extends keyof OperatorConfig>(
    key: K,
    value: OperatorConfig[K]
  ) => void;
}

export type ZedAudioSectionProps = ArgosAudioSectionProps;

const KNOWN_DEFAULT_ENDPOINTS = new Set<string>([
  DEFAULT_REALTIME_ENDPOINTS.xai,
  DEFAULT_REALTIME_ENDPOINTS.gemini_live,
  DEFAULT_REALTIME_ENDPOINTS.openai,
  'wss://api.openai.com/v1/realtime',
  DEFAULT_REALTIME_ENDPOINTS.elevenlabs,
  'wss://api.elevenlabs.io/v1/convai/realtime',
  'wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_mini',
  'wss://api.elevenlabs.io/v1/convai/realtime?model=eleven_realtime_v1_max',
]);

function isDefaultOrEmptyRealtimeEndpoint(endpoint?: string): boolean {
  const trimmed = (endpoint ?? '').trim();
  return trimmed.length === 0 || KNOWN_DEFAULT_ENDPOINTS.has(trimmed);
}

function formatDurationSeconds(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${m}m ${rem}s`;
}

export const ArgosAudioSection: React.FC<ArgosAudioSectionProps> = ({
  config: externalConfig,
  onFieldChange,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const [unifiedAudio, setUnifiedAudio] = useState<UnifiedAudioSettings>(() =>
    readUnifiedAudioSettings()
  );
  const [inputDevices, setInputDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = useState<AudioOutputDeviceInfo[]>([]);
  const [receipts, setReceipts] = useState<VoiceCallReceipt[]>([]);
  const [expandedReceiptId, setExpandedReceiptId] = useState<string | null>(null);
  const [showSttKey, setShowSttKey] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showOpenaiKey, setShowOpenaiKey] = useState(false);
  const [showElevenRealtimeKey, setShowElevenRealtimeKey] = useState(false);
  const [savedSttKey, setSavedSttKey] = useState(false);
  const [savedModel, setSavedModel] = useState(false);
  const settingsNav = useSettingsNavigation();
  const [localVoicePickerOpen, setLocalVoicePickerOpen] = useState(false);
  const voicePickerOpen = settingsNav.isInSettings
    ? settingsNav.activeSubviewKey === 'voice-picker'
    : localVoicePickerOpen;
  const [availability, setAvailability] = useState<DictationAvailabilityPayload | null>(null);

  const effectiveConfig = externalConfig ?? loadOperatorConfig();
  const [modelPathInput, setModelPathInput] = useState(
    () => effectiveConfig.offlineSttModelPath || ''
  );
  const [idleTimeoutValue, setIdleTimeoutValue] = useState<number>(() =>
    sanitizeVoiceIdleTimeoutSec(
      externalConfig?.voiceIdleTimeoutSec ?? unifiedAudio.voiceIdleTimeoutSec
    )
  );
  const [selectedVoiceOverride, setSelectedVoiceOverride] = useState<string | null>(null);

  useEffect(() => {
    if (effectiveConfig.offlineSttModelPath !== undefined) {
      setModelPathInput(effectiveConfig.offlineSttModelPath);
    }
  }, [effectiveConfig.offlineSttModelPath]);

  useEffect(() => {
    if (externalConfig?.voiceIdleTimeoutSec !== undefined) {
      setIdleTimeoutValue(sanitizeVoiceIdleTimeoutSec(externalConfig.voiceIdleTimeoutSec));
    }
  }, [externalConfig?.voiceIdleTimeoutSec]);

  useEffect(() => {
    setSelectedVoiceOverride(null);
  }, [effectiveConfig.persona?.voice]);

  const sttKeyValue =
    effectiveConfig.grokTranscriptionApiKey ||
    effectiveConfig.grokApiKey ||
    '';

  useEffect(() => {
    let active = true;
    void listAudioInputDevices().then((devs) => {
      if (active) setInputDevices(devs);
    });
    void listAudioOutputDevices().then((devs) => {
      if (active) setOutputDevices(devs);
    });
    void listVoiceCallReceipts(10).then((items) => {
      if (active) setReceipts(items);
    });
    const unsub = subscribeUnifiedAudioSettings((next) => {
      if (active) {
        setUnifiedAudio(next);
        setIdleTimeoutValue(sanitizeVoiceIdleTimeoutSec(next.voiceIdleTimeoutSec));
      }
    });
    if (isTauriEnvironment()) {
      void invokeCommand<DictationAvailabilityPayload>('read_dictation_availability')
        .then((res) => {
          if (active && res) setAvailability(res);
        })
        .catch((err) => {
          console.warn('[ArgosAudioSection] Failed to read dictation availability:', err);
        });
    }
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const updateField = <K extends keyof OperatorConfig>(key: K, value: OperatorConfig[K]) => {
    if (onFieldChange) {
      onFieldChange(key, value);
    } else {
      saveOperatorConfig({ [key]: value } as Partial<OperatorConfig>);
    }
  };

  const handleSttKeyChange = (value: string) => {
    const trimmed = value.trim();
    try {
      if (trimmed) {
        localStorage.setItem(GROK_TRANSCRIPTION_KEY_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(GROK_TRANSCRIPTION_KEY_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
    updateField('grokTranscriptionApiKey', value);
  };

  const handleSaveOfflineModel = async () => {
    const modelPath = modelPathInput.trim();
    updateField('offlineSttModelPath', modelPath);
    if (isTauriEnvironment()) {
      try {
        const nextAvail = await invokeCommand<DictationAvailabilityPayload>(
          'select_dictation_whisper_model',
          { modelPath: modelPath || null }
        );
        if (nextAvail) setAvailability(nextAvail);
      } catch (err) {
        console.warn('[ArgosAudioSection] Failed to select offline dictation Whisper model:', err);
      }
    }
    setSavedModel(true);
    window.setTimeout(() => setSavedModel(false), 1800);
    toast.success(t('argosAudioOfflineSavedToast'));
  };

  const activeRealtimeProvider: RealtimeProviderId = sanitizeRealtimeProvider(
    effectiveConfig.realtimeProvider ?? unifiedAudio.realtimeProvider
  );

  const handleRealtimeProviderSelect = (id: string) => {
    const nextProvider = sanitizeRealtimeProvider(id);
    updateField('realtimeProvider', nextProvider);
    if (isDefaultOrEmptyRealtimeEndpoint(effectiveConfig.realtimeEndpoint)) {
      if (nextProvider === 'elevenlabs') {
        const model =
          effectiveConfig.elevenlabsRealtimeModel?.trim() || 'eleven_realtime_v1_mini';
        updateField(
          'realtimeEndpoint',
          `wss://api.elevenlabs.io/v1/convai/realtime?model=${model}`
        );
      } else {
        updateField('realtimeEndpoint', DEFAULT_REALTIME_ENDPOINTS[nextProvider]);
      }
    }
    void updateUnifiedAudioSettings({ realtimeProvider: nextProvider });
  };

  const handleIdleTimeoutSelect = (id: string) => {
    const nextSec = sanitizeVoiceIdleTimeoutSec(Number(id));
    setIdleTimeoutValue(nextSec);
    updateField('voiceIdleTimeoutSec', nextSec);
    void updateUnifiedAudioSettings({ voiceIdleTimeoutSec: nextSec });
  };

  const offlineEngineRows: SelectMenuRow[] = [
    {
      id: 'auto',
      title: t('argosAudioOfflineAutoTitle'),
      detail: t('argosAudioOfflineAutoDetail'),
    },
    {
      id: 'whisper',
      title: t('argosAudioOfflineWhisperTitle'),
      detail: t('argosAudioOfflineWhisperDetail'),
    },
    {
      id: 'parakeet',
      title: t('argosAudioOfflineParakeetTitle'),
      detail: t('argosAudioOfflineParakeetDetail'),
    },
    {
      id: 'disabled',
      title: t('argosAudioOfflineDisabledTitle'),
      detail: t('argosAudioOfflineDisabledDetail'),
    },
  ];

  const transportModeRows: SelectMenuRow[] = [
    {
      id: 'cascaded',
      title: t('argosAudioTransportCascadedTitle'),
      detail: t('argosAudioTransportCascadedDetail'),
    },
    {
      id: 'realtime',
      title: t('argosAudioTransportRealtimeTitle'),
      detail: t('argosAudioTransportRealtimeDetail'),
    },
  ];

  const realtimeProviderRows: SelectMenuRow[] = [
    {
      id: 'xai',
      title: 'xAI Realtime (24 kHz)',
      detail: t('argosAudioRealtimeXaiDetail'),
    },
    {
      id: 'gemini_live',
      title: 'Google Gemini Live API (16/24 kHz)',
      detail: t('argosAudioRealtimeGeminiDetail'),
    },
    {
      id: 'openai',
      title: 'OpenAI Realtime (24 kHz)',
      detail: t('argosAudioRealtimeOpenaiDetail'),
    },
    {
      id: 'elevenlabs',
      title: 'ElevenLabs Realtime (24 kHz)',
      detail: t('argosAudioRealtimeElevenDetail'),
    },
  ];

  const idleTimeoutRows: SelectMenuRow[] = [
    {
      id: '60',
      title: t('argosAudioIdle1MinTitle'),
      detail: t('argosAudioIdle1MinDetail'),
    },
    {
      id: '180',
      title: t('argosAudioIdle3MinTitle'),
      detail: t('argosAudioIdle3MinDetail'),
    },
    {
      id: '300',
      title: t('argosAudioIdle5MinTitle'),
      detail: t('argosAudioIdle5MinDetail'),
    },
    {
      id: '0',
      title: t('argosAudioIdleOffTitle'),
      detail: t('argosAudioIdleOffDetail'),
    },
  ];

  const languageRows: SelectMenuRow[] = [
    { id: 'es-AR', title: t('argosAudioLangEsAr') },
    { id: 'es-ES', title: t('argosAudioLangEsEs') },
    { id: 'en-US', title: t('argosAudioLangEnUs') },
  ];

  const elevenRealtimeModelRows: SelectMenuRow[] = ELEVENLABS_REALTIME_MODELS.map((m) => ({
    id: m.id,
    title: ELEVEN_REALTIME_MODEL_KEY_BY_ID[m.id]
      ? t(ELEVEN_REALTIME_MODEL_KEY_BY_ID[m.id])
      : m.label,
  }));

  const localEngines = availability?.localEngines ?? [
    { id: 'whisper', label: 'Whisper', available: false, detail: t('argosAudioEngineUnverified') },
    { id: 'parakeet', label: 'Parakeet', available: false, detail: t('argosAudioEngineUnverified') },
  ];

  const micRows: SelectMenuRow[] = [
    { id: 'automatic', title: t('argosAudioMicAuto') },
    ...inputDevices.map((d) => ({ id: d.deviceId, title: d.label })),
  ];
  const speakerRows: SelectMenuRow[] = [
    { id: 'automatic', title: t('argosAudioSpeakerAuto') },
    ...outputDevices.map((d) => ({ id: d.deviceId, title: d.label })),
  ];

  const currentVoiceName =
    selectedVoiceOverride ?? effectiveConfig.persona?.voice ?? 'Ara';
  const voicePreset = getVoicePalette(currentVoiceName);
  const voiceToneKey = VOICE_PRESET_TONE_KEY_BY_ID[voicePreset.id];
  const voiceToneLabel = isKnownVoicePreset(currentVoiceName)
    ? voiceToneKey
      ? t(voiceToneKey)
      : voicePreset.toneEs
    : t('argosAudioCustomVoice');

  return (
    <section className="settings-group">
      <h2 className="settings-group__title">{t('argosAudioHeading')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row settings-row--stacked">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioUnifiedTitle')}</h3>
            <p>{t('argosAudioUnifiedDesc')}</p>
          </div>
          <div
            className="settings-row__control"
            style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
          >
            <div data-testid="unified-mic-select">
              <SelectMenu
                label={t('argosAudioMicLabel')}
                value={unifiedAudio.micDeviceId}
                triggerLabel={
                  micRows.find((r) => r.id === unifiedAudio.micDeviceId)?.title ||
                  unifiedAudio.micDeviceId
                }
                rows={micRows}
                variant="field"
                onSelect={(id) => {
                  void updateUnifiedAudioSettings({ micDeviceId: id });
                }}
              />
            </div>
            <div data-testid="unified-speaker-select">
              <SelectMenu
                label={t('argosAudioSpeakerLabel')}
                value={unifiedAudio.outputDeviceId}
                triggerLabel={
                  speakerRows.find((r) => r.id === unifiedAudio.outputDeviceId)?.title ||
                  unifiedAudio.outputDeviceId
                }
                rows={speakerRows}
                variant="field"
                onSelect={(id) => {
                  void updateUnifiedAudioSettings({ outputDeviceId: id });
                }}
              />
            </div>
            <div data-testid="unified-language-select">
              <SelectMenu
                label={t('argosAudioLanguageLabel')}
                value={unifiedAudio.language}
                triggerLabel={
                  languageRows.find((r) => r.id === unifiedAudio.language)?.title ||
                  unifiedAudio.language
                }
                rows={languageRows}
                variant="field"
                onSelect={(id) => {
                  updateField('ttsLanguage', id);
                  void updateUnifiedAudioSettings({ language: id });
                }}
              />
            </div>
          </div>
        </div>

        <div className="ui-card__row settings-row settings-row--stacked">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioGrokSttTitle')}</h3>
            <p>{t('argosAudioGrokSttDesc')}</p>
            {sttKeyValue.trim() ? (
              <p className="customizations-status customizations-status--ok">
                {t('vaultProtected')}
              </p>
            ) : null}
          </div>
          <div className="settings-row__control">
            <div className="settings-credential">
              <input
                type={showSttKey ? 'text' : 'password'}
                className="ui-field"
                value={effectiveConfig.grokTranscriptionApiKey || ''}
                onChange={(e) => handleSttKeyChange(e.target.value)}
                placeholder={
                  effectiveConfig.grokApiKey?.trim()
                    ? t('argosAudioGrokSttPlaceholderMain')
                    : t('argosAudioGrokSttPlaceholderEmpty')
                }
                autoComplete="off"
                spellCheck={false}
                aria-label={t('argosAudioGrokSttAria')}
              />
              <button
                type="button"
                className="settings-control ui-button"
                onClick={() => setShowSttKey((v) => !v)}
              >
                {showSttKey ? t('hide') : t('show')}
              </button>
              <button
                type="button"
                className="settings-control ui-button ui-button--primary"
                onClick={() => {
                  handleSttKeyChange((effectiveConfig.grokTranscriptionApiKey || '').trim());
                  setSavedSttKey(true);
                  window.setTimeout(() => setSavedSttKey(false), 1800);
                  toast.success(t('argosAudioGrokSttSavedToast'));
                }}
              >
                {savedSttKey ? t('saved') : t('save')}
              </button>
            </div>
          </div>
        </div>

        <div className="ui-card__row settings-row settings-row--stacked">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioOfflineTitle')}</h3>
            <p>{t('argosAudioOfflineDesc')}</p>
            <div className="customizations-inline-actions" style={{ marginTop: 6 }}>
              {localEngines.map((eng) => (
                <Badge
                  key={eng.id}
                  tone={eng.available ? 'success' : 'neutral'}
                  shape="chip"
                  data-testid={`offline-stt-badge-${eng.id}`}
                >
                  {eng.label}: {eng.available ? t('argosAudioEngineAvailable') : t('argosAudioEngineNotInstalled')}
                </Badge>
              ))}
            </div>
          </div>
          <div
            className="settings-row__control"
            style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
          >
            <SelectMenu
              label={t('argosAudioOfflineModeLabel')}
              value={effectiveConfig.offlineSttEngine || 'auto'}
              triggerLabel={
                offlineEngineRows.find(
                  (r) => r.id === (effectiveConfig.offlineSttEngine || 'auto')
                )?.title || t('micCardAutomatic')
              }
              rows={offlineEngineRows}
              variant="field"
              onSelect={(id) => {
                const engine = id as NonNullable<OperatorConfig['offlineSttEngine']>;
                updateField('offlineSttEngine', engine);
                if (isTauriEnvironment()) {
                  void invokeCommand('update_dictation_settings', {
                    settings: { offlineSttEngine: engine },
                  }).catch((err) => {
                    console.warn('[ArgosAudioSection] Failed to update offlineSttEngine:', err);
                  });
                }
              }}
            />
            <div className="settings-credential">
              <input
                type="text"
                className="ui-field"
                value={modelPathInput}
                onChange={(e) => {
                  setModelPathInput(e.target.value);
                  updateField('offlineSttModelPath', e.target.value);
                }}
                placeholder={t('argosAudioOfflinePathPlaceholder')}
                aria-label={t('argosAudioOfflinePathAria')}
                spellCheck={false}
              />
              <button
                type="button"
                data-testid="save-offline-stt-model-btn"
                className="settings-control ui-button ui-button--primary"
                onClick={() => void handleSaveOfflineModel()}
              >
                {savedModel ? t('saved') : t('save')}
              </button>
            </div>
          </div>
        </div>

        <div className="ui-card__row settings-row settings-row--stacked">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioTransportTitle')}</h3>
            <p>{t('argosAudioTransportDesc')}</p>
          </div>
          <div
            className="settings-row__control"
            data-testid="voice-transport-select"
            style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
          >
            <SelectMenu
              label={t('argosAudioTransportTitle')}
              value={effectiveConfig.voiceTransportMode ?? 'cascaded'}
              triggerLabel={
                transportModeRows.find(
                  (r) => r.id === (effectiveConfig.voiceTransportMode ?? 'cascaded')
                )?.title || 'Cascaded'
              }
              rows={transportModeRows}
              variant="field"
              onSelect={(id) => {
                const mode = id as 'cascaded' | 'realtime';
                updateField('voiceTransportMode', mode);
                void updateUnifiedAudioSettings({ voiceTransportMode: mode });
              }}
            />
            {(effectiveConfig.voiceTransportMode ?? 'cascaded') === 'realtime' && (
              <>
                <div className="subagent-settings__field-group" data-testid="realtime-provider-select">
                  <span className="subagent-settings__label">{t('argosAudioRealtimeProviderLabel')}</span>
                  <SelectMenu
                    label={t('argosAudioRealtimeProviderLabel')}
                    value={activeRealtimeProvider}
                    triggerLabel={
                      realtimeProviderRows.find((r) => r.id === activeRealtimeProvider)?.title ||
                      'xAI Realtime (24 kHz)'
                    }
                    rows={realtimeProviderRows}
                    variant="field"
                    onSelect={handleRealtimeProviderSelect}
                  />
                </div>
                <input
                  type="text"
                  className="ui-field"
                  value={effectiveConfig.realtimeEndpoint ?? ''}
                  onChange={(e) => {
                    updateField('realtimeEndpoint', e.target.value);
                  }}
                  placeholder={DEFAULT_REALTIME_ENDPOINTS[activeRealtimeProvider]}
                  aria-label={t('argosAudioRealtimeEndpointAria')}
                  spellCheck={false}
                />
                {activeRealtimeProvider === 'gemini_live' && (
                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">Google Gemini Live API Key</span>
                    <div className="settings-credential">
                      <input
                        type={showGeminiKey ? 'text' : 'password'}
                        className="ui-field"
                        data-testid="gemini-live-api-key-input"
                        value={effectiveConfig.geminiLiveApiKey || ''}
                        onChange={(e) => updateField('geminiLiveApiKey', e.target.value)}
                        placeholder={t('argosAudioGeminiKeyPlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label="Google Gemini Live API Key"
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => setShowGeminiKey((v) => !v)}
                      >
                        {showGeminiKey ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                )}
                {activeRealtimeProvider === 'openai' && (
                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">OpenAI Realtime API Key</span>
                    <div className="settings-credential">
                      <input
                        type={showOpenaiKey ? 'text' : 'password'}
                        className="ui-field"
                        data-testid="openai-realtime-api-key-input"
                        value={effectiveConfig.openaiRealtimeApiKey || ''}
                        onChange={(e) => updateField('openaiRealtimeApiKey', e.target.value)}
                        placeholder={t('argosAudioOpenaiKeyPlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label="OpenAI Realtime API Key"
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => setShowOpenaiKey((v) => !v)}
                      >
                        {showOpenaiKey ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                )}
                {activeRealtimeProvider === 'elevenlabs' && (
                  <>
                    <div
                      className="subagent-settings__field-group"
                      data-testid="elevenlabs-realtime-model-select"
                    >
                      <span className="subagent-settings__label">{t('argosAudioElevenModelLabel')}</span>
                      <SelectMenu
                        label={t('argosAudioElevenModelLabel')}
                        value={effectiveConfig.elevenlabsRealtimeModel || 'eleven_realtime_v1_mini'}
                        triggerLabel={
                          elevenRealtimeModelRows.find(
                            (m) =>
                              m.id ===
                              (effectiveConfig.elevenlabsRealtimeModel ||
                                'eleven_realtime_v1_mini')
                          )?.title ||
                          effectiveConfig.elevenlabsRealtimeModel ||
                          t('elevenRtMini')
                        }
                        rows={elevenRealtimeModelRows}
                        variant="field"
                        onSelect={(id) => {
                          updateField('elevenlabsRealtimeModel', id);
                          if (isDefaultOrEmptyRealtimeEndpoint(effectiveConfig.realtimeEndpoint)) {
                            updateField(
                              'realtimeEndpoint',
                              `wss://api.elevenlabs.io/v1/convai/realtime?model=${id}`
                            );
                          }
                        }}
                      />
                    </div>
                    <div className="subagent-settings__field-group">
                      <span className="subagent-settings__label">ElevenLabs API Key</span>
                      {effectiveConfig.elevenlabsApiKey?.trim() ? (
                        <p className="customizations-status customizations-status--ok">
                          {t('vaultProtected')}
                        </p>
                      ) : null}
                      <div className="settings-credential">
                        <input
                          type={showElevenRealtimeKey ? 'text' : 'password'}
                          className="ui-field"
                          data-testid="elevenlabs-realtime-api-key-input"
                          value={effectiveConfig.elevenlabsApiKey || ''}
                          onChange={(e) => updateField('elevenlabsApiKey', e.target.value)}
                          placeholder={t('argosAudioElevenKeyPlaceholder')}
                          autoComplete="off"
                          spellCheck={false}
                          aria-label={t('argosAudioElevenRealtimeKeyAria')}
                        />
                        <button
                          type="button"
                          className="settings-control ui-button"
                          onClick={() => setShowElevenRealtimeKey((v) => !v)}
                        >
                          {showElevenRealtimeKey ? t('hide') : t('show')}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioDuckingTitle')}</h3>
            <p>{t('argosAudioDuckingDesc')}</p>
          </div>
          <div className="settings-row__control" data-testid="audio-ducking-toggle">
            <fieldset aria-label={t('argosAudioDuckingTitle')} className="ui-segmented">
              <button
                type="button"
                aria-pressed={effectiveConfig.audioDuckingEnabled !== false}
                className="ui-segmented__item"
                onClick={() => updateField('audioDuckingEnabled', true)}
              >
                {effectiveConfig.audioDuckingEnabled !== false && (
                  <SegmentedIndicator group="settings-argos-audio-ducking" />
                )}
                <span>{t('enabled')}</span>
              </button>
              <button
                type="button"
                aria-pressed={effectiveConfig.audioDuckingEnabled === false}
                className="ui-segmented__item"
                onClick={() => updateField('audioDuckingEnabled', false)}
              >
                {effectiveConfig.audioDuckingEnabled === false && (
                  <SegmentedIndicator group="settings-argos-audio-ducking" />
                )}
                <span>{t('disabled')}</span>
              </button>
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioIdleTimeoutTitle')}</h3>
            <p>{t('argosAudioIdleTimeoutDesc')}</p>
          </div>
          <div
            className="settings-row__control settings-row__control--menu"
            data-testid="voice-idle-timeout-select"
          >
            <SelectMenu
              label={t('argosAudioIdleTimeoutTitle')}
              value={String(idleTimeoutValue)}
              triggerLabel={
                idleTimeoutRows.find((r) => r.id === String(idleTimeoutValue))?.title ||
                t('argosAudioIdle3MinTitle')
              }
              rows={idleTimeoutRows}
              variant="field"
              onSelect={handleIdleTimeoutSelect}
            />
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioVoicePaletteTitle')}</h3>
            <p>{t('argosAudioVoicePaletteDesc')}</p>
            <p className="settings-note" data-testid="current-voice-summary">
              {t('argosAudioCurrentVoice')} <strong>{currentVoiceName}</strong> · {voiceToneLabel}
            </p>
          </div>
          <div className="settings-row__control">
            <button
              type="button"
              className="secondary-button"
              data-testid="open-voice-picker-btn"
              onClick={() => {
                if (settingsNav.isInSettings) {
                  settingsNav.pushSubview('voice-picker', t('argosAudioChooseVoiceBtn'));
                } else {
                  setLocalVoicePickerOpen(true);
                }
              }}
            >
              {t('argosAudioChooseVoiceBtn')}
            </button>
          </div>
        </div>

        <div
          className="ui-card__row settings-row settings-row--stacked"
          data-testid="voice-call-receipts-section"
        >
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosAudioReceiptsTitle')}</h3>
            <p>{t('argosAudioReceiptsDesc')}</p>
          </div>
          <div
            className="settings-row__control"
            style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}
          >
            {receipts.length === 0 ? (
              <span className="settings-note">{t('argosAudioReceiptsEmpty')}</span>
            ) : (
              receipts.map((rec) => {
                const isExpanded = expandedReceiptId === rec.callId;
                return (
                  <Card key={rec.callId} padding="sm">
                    <button
                      type="button"
                      className="settings-choice-row"
                      data-testid={`voice-call-receipt-${rec.callId}`}
                      onClick={() =>
                        setExpandedReceiptId((prev) => (prev === rec.callId ? null : rec.callId))
                      }
                    >
                      <span className="subagent-settings__section-head">
                        <span>
                          {rec.turnCount}{' '}
                          {rec.turnCount === 1
                            ? t('argosAudioReceiptTurnSingle')
                            : t('argosAudioReceiptTurnPlural')}{' '}
                          · {formatDurationSeconds(rec.durationMs)} · {rec.transport}
                        </span>
                        <span className="settings-note">
                          {rec.ttfaP50Ms != null
                            ? `TTFA ${Math.round(rec.ttfaP50Ms)}ms`
                            : t('argosAudioReceiptNoTtfa')}
                          {rec.cacheHitRatio != null
                            ? ` · ${t('argosAudioReceiptCache', {
                                pct: Math.round(rec.cacheHitRatio * 100),
                              })}`
                            : ''}
                        </span>
                      </span>
                    </button>
                    {isExpanded && (
                      <div className="settings-transcription-result__meta">
                        {rec.boundThreadId && (
                          <span>{t('argosAudioReceiptThread', { id: rec.boundThreadId })}</span>
                        )}
                        {rec.toolsExecuted.length > 0 && (
                          <span>
                            {t('argosAudioReceiptTools', {
                              tools: rec.toolsExecuted.join(', '),
                            })}
                          </span>
                        )}
                        {rec.summary && (
                          <span>{t('argosAudioReceiptSummary', { summary: rec.summary })}</span>
                        )}
                      </div>
                    )}
                  </Card>
                );
              })
            )}
          </div>
        </div>
      </div>

      <VoicePickerModal
        isOpen={voicePickerOpen}
        presentation={settingsNav.isInSettings ? 'inline' : 'modal'}
        initialVoice={currentVoiceName}
        volume={effectiveConfig.voiceVolume ?? 100}
        onClose={() => {
          if (settingsNav.isInSettings) {
            settingsNav.exitSubview();
          } else {
            setLocalVoicePickerOpen(false);
          }
        }}
        onSelectVoice={(voiceName) => {
          setSelectedVoiceOverride(voiceName);
          updateField('persona', {
            ...effectiveConfig.persona,
            voice: voiceName,
          });
        }}
      />
    </section>
  );
};

export const ZedAudioSection = ArgosAudioSection;
