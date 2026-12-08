import React, { useMemo, useState } from 'react';
import {
  ArgosPersonaConfig,
  OperatorConfig,
  ELEVENLABS_TTS_MODELS,
  ELEVENLABS_CURATED_VOICES,
  ARGOS_FIGURE_OPTIONS,
  sanitizeArgosFigure,
} from '../../../../lib/operator/operatorConfig';
import { getOrbModeThumbnails } from '../../../orbRenderer';
import { ArgosEmblemOrb } from '../../../ArgosEmblemOrb';
import { SegmentedIndicator } from '../../../ui/SegmentedIndicator';
import { SelectMenu, type SelectMenuRow } from '../../../ui/SelectMenu';
import { toast } from '../../../../lib/toast';
import { useMessages } from '../../../../lib/i18n';
import {
  ELEVEN_CURATED_VOICE_KEY_BY_ID,
  ELEVEN_TTS_MODEL_KEY_BY_ID,
  FIGURE_BLURB_KEY_BY_ID,
  FIGURE_LABEL_KEY_BY_ID,
  FIGURE_TIER_KEY_BY_ID,
  settingsVoiceArgosMessages,
  type SettingsVoiceArgosKey,
} from '../../../../lib/i18n/messages/settingsVoiceArgos';

export const VOICE_OPTIONS = [
  { id: 'Ara', label: 'Ara — Clara, ágil (recomendada)' },
  { id: 'Rex', label: 'Rex — Directo, técnico' },
  { id: 'Eve', label: 'Eve — Serena, analítica' },
  { id: 'Leo', label: 'Leo — Firme, conciso' },
  { id: 'Sal', label: 'Sal — Relajado, conversacional' },
];

const VOICE_OPTION_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  Ara: 'voiceOptionAra',
  Rex: 'voiceOptionRex',
  Eve: 'voiceOptionEve',
  Leo: 'voiceOptionLeo',
  Sal: 'voiceOptionSal',
};

export const LANGUAGE_OPTIONS = [
  { id: 'es-ES', label: 'Español (es-ES)' },
  { id: 'en-US', label: 'English (en-US)' },
  { id: 'pt-BR', label: 'Português (pt-BR)' },
];

const SPEED_ROWS: SelectMenuRow[] = Array.from({ length: 11 }, (_, index) => {
  const id = (0.8 + index * 0.05).toFixed(2);
  return { id, title: `${id}x` };
});

function menuTitle(rows: SelectMenuRow[], value: string, fallback: string): string {
  return rows.find((row) => row.id === value)?.title ?? fallback;
}

export type ArgosPreviewState = 'connected' | 'listening' | 'thinking' | 'speaking';

const PREVIEW_STATE_DEFS: readonly { id: ArgosPreviewState; labelKey: SettingsVoiceArgosKey }[] = [
  { id: 'connected', labelKey: 'argosPersonaStateConnected' },
  { id: 'listening', labelKey: 'argosPersonaStateListening' },
  { id: 'thinking', labelKey: 'argosPersonaStateThinking' },
  { id: 'speaking', labelKey: 'argosPersonaStateSpeaking' },
];

export interface ArgosPersonaSectionProps {
  config: OperatorConfig;
  persona: ArgosPersonaConfig;
  onPersonaChange: <K extends keyof ArgosPersonaConfig>(
    key: K,
    value: ArgosPersonaConfig[K]
  ) => void;
  onFieldChange: <K extends keyof OperatorConfig>(
    key: K,
    value: OperatorConfig[K]
  ) => void;
  systemVoices: SpeechSynthesisVoice[];
  testingVoice: boolean;
  onTestVoice: () => void;
  openingPreview: string;
  previewState?: ArgosPreviewState;
  onPreviewStateChange?: (state: ArgosPreviewState) => void;
}

export type ZedPersonaSectionProps = ArgosPersonaSectionProps;

export const ArgosPersonaSection: React.FC<ArgosPersonaSectionProps> = ({
  config,
  persona,
  onPersonaChange,
  onFieldChange,
  systemVoices,
  testingVoice,
  onTestVoice,
  openingPreview,
  previewState = 'connected',
  onPreviewStateChange,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const [showElevenKey, setShowElevenKey] = useState(false);
  const [savedElevenKey, setSavedElevenKey] = useState(false);
  const figureThumbnails = useMemo(
    () =>
      getOrbModeThumbnails(
        ARGOS_FIGURE_OPTIONS.filter((opt) => opt.renderer === 'webgl').map((opt) => opt.shaderMode),
        'listening'
      ),
    []
  );
  const isEleven = config.ttsEngine === 'elevenlabs';
  const isCuratedVoice = ELEVENLABS_CURATED_VOICES.some((v) => v.id === config.elevenlabsVoiceId);
  const [customVoiceActive, setCustomVoiceActive] = useState(!isCuratedVoice && Boolean(config.elevenlabsVoiceId));
  const systemVoiceRows: SelectMenuRow[] = [
    ...VOICE_OPTIONS.map((voice, index) => ({
      id: voice.id,
      title: VOICE_OPTION_KEY_BY_ID[voice.id] ? t(VOICE_OPTION_KEY_BY_ID[voice.id]) : voice.label,
      sectionTitle: index === 0 ? t('argosPersonaProfilesSection') : undefined,
    })),
    ...systemVoices.map((voice, index) => ({
      id: voice.name,
      title: `${voice.name} (${voice.lang})`,
      sectionTitle: index === 0 ? t('argosPersonaSystemVoicesSection') : undefined,
      ruleBefore: index === 0,
    })),
  ];
  if (
    persona.voice &&
    !systemVoiceRows.some((row) => row.id === persona.voice)
  ) {
    systemVoiceRows.push({
      id: persona.voice,
      title: t('argosPersonaVoiceCurrent', { voice: persona.voice }),
    });
  }
  const speedId = (config.ttsRate || 1).toFixed(2);
  const speedRows = SPEED_ROWS.some((row) => row.id === speedId)
    ? SPEED_ROWS
    : [...SPEED_ROWS, { id: speedId, title: `${speedId}x` }];

  const elevenTtsModelRows: SelectMenuRow[] = ELEVENLABS_TTS_MODELS.map((model) => ({
    id: model.id,
    title: ELEVEN_TTS_MODEL_KEY_BY_ID[model.id]
      ? t(ELEVEN_TTS_MODEL_KEY_BY_ID[model.id])
      : model.label,
  }));

  const elevenCuratedVoiceRows: SelectMenuRow[] = [
    ...ELEVENLABS_CURATED_VOICES.map((voice, index) => ({
      id: voice.id,
      title: ELEVEN_CURATED_VOICE_KEY_BY_ID[voice.id]
        ? t(ELEVEN_CURATED_VOICE_KEY_BY_ID[voice.id])
        : voice.label,
      sectionTitle: index === 0 ? t('argosPersonaCuratedVoicesSection') : undefined,
    })),
    {
      id: 'custom',
      title: t('argosPersonaCustomVoiceOption'),
      sectionTitle: t('argosPersonaCustomVoiceSection'),
      ruleBefore: true,
    },
  ];

  const toneOptions = [
    { id: 'direct', label: t('argosPersonaToneDirect') },
    { id: 'warm', label: t('argosPersonaToneWarm') },
    { id: 'chill', label: t('argosPersonaToneChill') },
  ] as const;

  const brevityOptions = [
    { id: 'tight', label: t('argosPersonaBrevityTight') },
    { id: 'normal', label: t('argosPersonaBrevityNormal') },
    { id: 'detailed', label: t('argosPersonaBrevityDetailed') },
  ] as const;

  return (
    <section className="settings-group">
      <h2 className="settings-group__title">{t('argosPersonaHeading')}</h2>
      <div className="ui-card">
        {/* Nombre del asistente */}
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaNameTitle')}</h3>
            <p>{t('argosPersonaNameDesc')}</p>
          </div>
          <div className="settings-row__control">
            <input
              type="text"
              className="zed-settings__input"
              value={persona.name}
              maxLength={32}
              onChange={(e) => onPersonaChange('name', e.target.value)}
              placeholder="Argos"
              style={{ width: 140 }}
              aria-label={t('argosPersonaNameAria')}
            />
          </div>
        </div>

        {/* Figura visual del asistente */}
        <div className="ui-card__row settings-row settings-row--stacked">
          <div className="argos-figure-header">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('argosPersonaFigureTitle')}</h3>
              <p>{t('argosPersonaFigureDesc')}</p>
            </div>
            {onPreviewStateChange ? (
              <div
                className="argos-figure-state-bar"
                role="group"
                aria-label={t('argosPersonaFigureStateAria')}
              >
                {PREVIEW_STATE_DEFS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={previewState === item.id}
                    data-testid={`argos-figure-preview-state-${item.id}`}
                    className="customizations-lab__state-pill"
                    onClick={() => onPreviewStateChange(item.id)}
                  >
                    {t(item.labelKey)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="customizations-figure-grid zed-figure-grid" role="group" aria-label={t('argosPersonaFigureTitle')}>
            {ARGOS_FIGURE_OPTIONS.map((option) => {
              const selectedFigure = sanitizeArgosFigure(persona.figure);
              const active = selectedFigure === option.id;
              const figLabel = FIGURE_LABEL_KEY_BY_ID[option.id]
                ? t(FIGURE_LABEL_KEY_BY_ID[option.id])
                : option.label;
              const figBlurb = FIGURE_BLURB_KEY_BY_ID[option.id]
                ? t(FIGURE_BLURB_KEY_BY_ID[option.id])
                : option.blurb;
              const figTier = FIGURE_TIER_KEY_BY_ID[option.id]
                ? t(FIGURE_TIER_KEY_BY_ID[option.id])
                : option.resourceLabel;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`zed-figure-option-${option.id}`}
                  className="customizations-figure-tile zed-figure-tile"
                  onClick={() => onPersonaChange('figure', option.id)}
                >
                  <span aria-hidden="true" className="customizations-figure-tile__art">
                    {option.renderer === 'emblem' ? (
                      <ArgosEmblemOrb state="listening" size={52} thumbnail />
                    ) : figureThumbnails[option.shaderMode] ? (
                      <img
                        src={figureThumbnails[option.shaderMode]}
                        alt=""
                        width={52}
                        height={52}
                        className="zed-figure-preview-img"
                        draggable={false}
                      />
                    ) : (
                      <span className={`zed-figure-preview zed-figure-preview--${option.id}`} />
                    )}
                  </span>
                  <span className="customizations-figure-tile__label">{figLabel}</span>
                  <span className="customizations-figure-tile__blurb">{figBlurb}</span>
                  <span
                    className={`zed-figure-tile__tier zed-figure-tile__tier--${option.resourceTier}`}
                  >
                    {figTier}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Motor de Síntesis (TTS Engine) */}
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaTtsTitle')}</h3>
            <p>{t('argosPersonaTtsDesc')}</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label={t('argosPersonaTtsAria')} className="ui-segmented">
              <button
                type="button"
                aria-pressed={!isEleven}
                className="ui-segmented__item"
                onClick={() => onFieldChange('ttsEngine', 'browser')}
              >
                {!isEleven && <SegmentedIndicator group="settings-zed-tts-engine" />}
                <span>{t('argosPersonaTtsNative')}</span>
              </button>
              <button
                type="button"
                aria-pressed={isEleven}
                className="ui-segmented__item"
                onClick={() => onFieldChange('ttsEngine', 'elevenlabs')}
              >
                {isEleven && <SegmentedIndicator group="settings-zed-tts-engine" />}
                <span>{t('argosPersonaTtsElevenLabs')}</span>
              </button>
            </fieldset>
          </div>
        </div>

        {/* Configuración de ElevenLabs */}
        {isEleven ? (
          <>
            <div className="ui-card__row settings-row settings-row--stacked">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('argosPersonaElevenKeyTitle')}</h3>
                <p>{t('argosPersonaElevenKeyDesc')}</p>
                {config.elevenlabsApiKey?.trim() ? (
                  <p style={{ marginTop: 4, color: 'var(--status-running, #4ade80)' }}>
                    {t('vaultProtected')}
                  </p>
                ) : null}
              </div>
              <div className="settings-row__control">
                <div className="settings-credential">
                  <input
                    type={showElevenKey ? 'text' : 'password'}
                    className="ui-field"
                    value={config.elevenlabsApiKey || ''}
                    onChange={(e) => onFieldChange('elevenlabsApiKey', e.target.value)}
                    placeholder="xi_..."
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={t('argosPersonaElevenKeyAria')}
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
                    onClick={() => {
                      onFieldChange('elevenlabsApiKey', (config.elevenlabsApiKey || '').trim());
                      setSavedElevenKey(true);
                      window.setTimeout(() => setSavedElevenKey(false), 1800);
                      toast.success(t('argosPersonaElevenKeyToast'));
                    }}
                  >
                    {savedElevenKey ? t('savedCheck') : t('save')}
                  </button>
                </div>
              </div>
            </div>

            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('argosPersonaElevenModelTitle')}</h3>
                <p>{t('argosPersonaElevenModelDesc')}</p>
              </div>
              <div className="settings-row__control" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <SelectMenu
                  label={t('argosPersonaElevenModelLabel')}
                  variant="field"
                  className="settings-select"
                  value={config.elevenlabsModel || 'eleven_flash_v2_5'}
                  rows={elevenTtsModelRows}
                  triggerLabel={menuTitle(
                    elevenTtsModelRows,
                    config.elevenlabsModel || 'eleven_flash_v2_5',
                    config.elevenlabsModel || 'eleven_flash_v2_5'
                  )}
                  onSelect={(id) => onFieldChange('elevenlabsModel', id)}
                />
                <SelectMenu
                  label={t('argosPersonaElevenVoiceLabel')}
                  variant="field"
                  className="settings-select"
                  value={customVoiceActive ? 'custom' : (config.elevenlabsVoiceId || '21m00Tcm4TlvDq8ikWAM')}
                  rows={elevenCuratedVoiceRows}
                  triggerLabel={
                    customVoiceActive
                      ? t('argosPersonaCustomVoiceOption')
                      : menuTitle(
                          elevenCuratedVoiceRows,
                          config.elevenlabsVoiceId || '',
                          config.elevenlabsVoiceId || t('argosPersonaVoiceFallback')
                        )
                  }
                  onSelect={(id) => {
                    if (id === 'custom') {
                      setCustomVoiceActive(true);
                      return;
                    }
                    setCustomVoiceActive(false);
                    onFieldChange('elevenlabsVoiceId', id);
                  }}
                />

                {customVoiceActive && (
                  <input
                    type="text"
                    className="zed-settings__input"
                    value={config.elevenlabsVoiceId || ''}
                    onChange={(e) => onFieldChange('elevenlabsVoiceId', e.target.value)}
                    placeholder={t('argosPersonaCustomVoicePlaceholder')}
                    style={{ width: 150, fontSize: 12, fontFamily: 'monospace' }}
                    aria-label={t('argosPersonaCustomVoiceAria')}
                  />
                )}

                {/* Botón de prueba */}
                <button
                  type="button"
                  className="secondary-button"
                  onClick={onTestVoice}
                  style={{
                    height: '32px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '0 12px',
                    fontSize: '12px',
                    whiteSpace: 'nowrap',
                  }}
                  title={t('argosPersonaTestElevenTitle')}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {testingVoice ? (
                      <rect x="6" y="6" width="12" height="12" />
                    ) : (
                      <polygon points="5 3 19 12 5 21 5 3" />
                    )}
                  </svg>
                  <span>{testingVoice ? t('stop') : t('argosPersonaTestVoiceBtn')}</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          /* Configuración Nativa del Sistema */
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('argosPersonaSystemVoiceTitle')}</h3>
              <p>{t('argosPersonaSystemVoiceDesc')}</p>
            </div>
            <div className="settings-row__control" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <SelectMenu
                label={t('argosPersonaSystemVoiceAria')}
                variant="field"
                className="settings-select"
                value={persona.voice}
                rows={systemVoiceRows}
                triggerLabel={menuTitle(systemVoiceRows, persona.voice, persona.voice)}
                onSelect={(id) => onPersonaChange('voice', id)}
              />
              <button
                type="button"
                className="secondary-button"
                onClick={onTestVoice}
                style={{
                  height: '32px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '0 12px',
                  fontSize: '12px',
                  whiteSpace: 'nowrap',
                }}
                title={t('argosPersonaTestSystemTitle')}
              >
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {testingVoice ? (
                    <rect x="6" y="6" width="12" height="12" />
                  ) : (
                    <polygon points="5 3 19 12 5 21 5 3" />
                  )}
                </svg>
                <span>{testingVoice ? t('stop') : t('argosPersonaTestVoiceBtn')}</span>
              </button>
            </div>
          </div>
        )}

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaSpeedTitle')}</h3>
            <p>{t('argosPersonaSpeedDesc', { rate: (config.ttsRate || 1.0).toFixed(2) })}</p>
          </div>
          <div className="settings-row__control settings-row__control--menu">
            <SelectMenu
              label={t('argosPersonaSpeedAria')}
              variant="field"
              className="settings-select"
              value={speedId}
              rows={speedRows}
              triggerLabel={menuTitle(speedRows, speedId, `${speedId}x`)}
              onSelect={(id) => onFieldChange('ttsRate', Number(id))}
            />
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaToneTitle')}</h3>
            <p>{t('argosPersonaToneDesc')}</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label={t('argosPersonaToneTitle')} className="ui-segmented">
              {toneOptions.map((toneOpt) => {
                const isSelected = persona.tone === toneOpt.id;
                return (
                  <button
                    key={toneOpt.id}
                    type="button"
                    aria-pressed={isSelected}
                    className="ui-segmented__item"
                    onClick={() => onPersonaChange('tone', toneOpt.id)}
                  >
                    {isSelected && <SegmentedIndicator group="settings-zed-tone" />}
                    <span>{toneOpt.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaBrevityTitle')}</h3>
            <p>{t('argosPersonaBrevityDesc')}</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label={t('argosPersonaBrevityTitle')} className="ui-segmented">
              {brevityOptions.map((brevityOpt) => {
                const isSelected = persona.brevity === brevityOpt.id;
                return (
                  <button
                    key={brevityOpt.id}
                    type="button"
                    aria-pressed={isSelected}
                    className="ui-segmented__item"
                    onClick={() => onPersonaChange('brevity', brevityOpt.id)}
                  >
                    {isSelected && <SegmentedIndicator group="settings-zed-brevity" />}
                    <span>{brevityOpt.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaCallMeTitle')}</h3>
            <p>{t('argosPersonaCallMeDesc')}</p>
          </div>
          <div className="settings-row__control" style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="zed-settings__input"
              value={persona.builderCallMe}
              maxLength={40}
              onChange={(e) => onPersonaChange('builderCallMe', e.target.value)}
              placeholder={t('argosPersonaCallMePlaceholder')}
              aria-label={t('argosPersonaCallMeAria')}
              style={{ width: 150 }}
            />
            <SelectMenu
              label={t('voiceTabLanguageTitle')}
              variant="field"
              className="settings-select"
              value={persona.language}
              rows={LANGUAGE_OPTIONS.map((lang) => ({ id: lang.id, title: lang.label }))}
              triggerLabel={menuTitle(
                LANGUAGE_OPTIONS.map((lang) => ({ id: lang.id, title: lang.label })),
                persona.language,
                persona.language
              )}
              onSelect={(id) => {
                onPersonaChange('language', id);
                onFieldChange('ttsLanguage', id);
              }}
            />
          </div>
        </div>

        <div
          className="ui-card__row"
          style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '14px 18px' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="settings-row__title" style={{ margin: 0 }}>
              {t('argosPersonaStandingTitle')}
            </h3>
            <span className="zed-settings__counter">
              {persona.standingInstructions.length} / 600
            </span>
          </div>
          <textarea
            className="zed-settings__textarea"
            rows={3}
            maxLength={600}
            value={persona.standingInstructions}
            onChange={(e) => onPersonaChange('standingInstructions', e.target.value)}
            placeholder={t('argosPersonaStandingPlaceholder')}
            aria-label={t('argosPersonaStandingAria')}
          />
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              padding: '8px 12px',
              borderRadius: 'var(--control-radius, 8px)',
              background: 'var(--glass-field-bg, var(--block-fill))',
              border: '1px solid var(--glass-inner-border, var(--block-stroke))',
              fontSize: 12,
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' }}>
              {t('argosPersonaOpeningPreviewLabel')}
            </span>
            <span style={{ color: 'var(--text-primary)' }}>&ldquo;{openingPreview}&rdquo;</span>
          </div>
        </div>

        {/* Voice synthesis controls */}
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosPersonaReadAloudTitle')}</h3>
            <p>{t('argosPersonaReadAloudDesc')}</p>
          </div>
          <div className="settings-row__control" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button
              type="button"
              role="switch"
              aria-checked={config.ttsEnabled}
              aria-label={t('argosPersonaReadAloudAria')}
              className={`ui-switch${config.ttsEnabled ? ' is-on' : ''}`}
              onClick={() => onFieldChange('ttsEnabled', !config.ttsEnabled)}
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

export const ZedPersonaSection = ArgosPersonaSection;
