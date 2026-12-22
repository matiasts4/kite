import React from 'react';
import { useMessages } from '../../../../lib/i18n';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import {
  STUDIO3D_APPENDAGES,
  STUDIO3D_AUDIO,
  STUDIO3D_CHEEKS,
  STUDIO3D_EYE_SHAPES,
  STUDIO3D_GLASSES,
  STUDIO3D_HATS,
  STUDIO3D_MOUTHS,
  STUDIO3D_NOSES,
  STUDIO3D_OUTFITS,
  STUDIO3D_PERSONALITIES,
  type StudioBot3DConfig,
} from '../../../agent-presence/studio3d/types';

export interface BotStudioTabProps {
  config: StudioBot3DConfig;
  saving?: boolean;
  onChange: (next: StudioBot3DConfig) => void;
}

export const BotStudioEyesTab: React.FC<BotStudioTabProps> = ({
  config,
  saving = false,
  onChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const updateEyes = (patch: Partial<StudioBot3DConfig['eyes']>) =>
    onChange({ ...config, eyes: { ...config.eyes, ...patch } });

  return (
    <div className="bot-studio__panel" data-testid="bot-studio-tab-eyes">
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('eyesShapeLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('eyesShapeLabel')}>
          {STUDIO3D_EYE_SHAPES.map((shape) => (
            <button
              key={shape}
              type="button"
              aria-pressed={config.eyes.shape === shape}
              data-testid={`bot-studio-eye-${shape}`}
              className={`bot-studio__chip${
                config.eyes.shape === shape ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateEyes({ shape })}
            >
              {t(`eyeShape_${shape}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <label className="bot-studio__section">
        <span className="bot-studio__label-row">
          <span className="bot-studio__label">{t('sliderEyeSize')}</span>
          <span className="bot-studio__value">{Math.round(config.eyes.size * 100)}%</span>
        </span>
        <input
          type="range"
          className="bot-studio__slider"
          min={0.65}
          max={1.35}
          step={0.05}
          value={config.eyes.size}
          disabled={saving}
          onChange={(e) => updateEyes({ size: Number(e.currentTarget.value) })}
        />
      </label>

      <label className="bot-studio__section">
        <span className="bot-studio__label-row">
          <span className="bot-studio__label">{t('sliderEyeSpacing')}</span>
          <span className="bot-studio__value">{Math.round(config.eyes.spacing * 100)}%</span>
        </span>
        <input
          type="range"
          className="bot-studio__slider"
          min={0.75}
          max={1.3}
          step={0.05}
          value={config.eyes.spacing}
          disabled={saving}
          onChange={(e) => updateEyes({ spacing: Number(e.currentTarget.value) })}
        />
      </label>

      <label className="bot-studio__section">
        <span className="bot-studio__label-row">
          <span className="bot-studio__label">{t('sliderEyeTilt')}</span>
          <span className="bot-studio__value">{config.eyes.tilt}°</span>
        </span>
        <input
          type="range"
          className="bot-studio__slider"
          min={-20}
          max={20}
          step={2}
          value={config.eyes.tilt}
          disabled={saving}
          onChange={(e) => updateEyes({ tilt: Number(e.currentTarget.value) })}
        />
      </label>
    </div>
  );
};

export const BotStudioFaceTab: React.FC<BotStudioTabProps> = ({
  config,
  saving = false,
  onChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const updateFace = (patch: Partial<StudioBot3DConfig['face']>) =>
    onChange({ ...config, face: { ...config.face, ...patch } });

  return (
    <div className="bot-studio__panel" data-testid="bot-studio-tab-face">
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('appendageLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('appendageLabel')}>
          {STUDIO3D_APPENDAGES.map((app) => (
            <button
              key={app}
              type="button"
              aria-pressed={config.appendage === app}
              data-testid={`bot-studio-appendage-${app}`}
              className={`bot-studio__chip${
                config.appendage === app ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => onChange({ ...config, appendage: app })}
            >
              {t(`appendage_${app}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('mouthLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('mouthLabel')}>
          {STUDIO3D_MOUTHS.map((mouth) => (
            <button
              key={mouth}
              type="button"
              aria-pressed={config.face.mouth === mouth}
              data-testid={`bot-studio-mouth-${mouth}`}
              className={`bot-studio__chip${
                config.face.mouth === mouth ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateFace({ mouth })}
            >
              {t(`mouth_${mouth}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <label className="bot-studio__section">
        <span className="bot-studio__label-row">
          <span className="bot-studio__label">{t('sliderMouthWidth')}</span>
          <span className="bot-studio__value">{Math.round(config.face.mouthWidth * 100)}%</span>
        </span>
        <input
          type="range"
          className="bot-studio__slider"
          min={0.7}
          max={1.35}
          step={0.05}
          value={config.face.mouthWidth}
          disabled={saving}
          onChange={(e) => updateFace({ mouthWidth: Number(e.currentTarget.value) })}
        />
      </label>

      <label className="bot-studio__section">
        <span className="bot-studio__label-row">
          <span className="bot-studio__label">{t('sliderMouthHeight')}</span>
          <span className="bot-studio__value">{Math.round(config.face.mouthHeight * 100)}</span>
        </span>
        <input
          type="range"
          className="bot-studio__slider"
          min={-0.25}
          max={0.25}
          step={0.05}
          value={config.face.mouthHeight}
          disabled={saving}
          onChange={(e) => updateFace({ mouthHeight: Number(e.currentTarget.value) })}
        />
      </label>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('cheeksLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('cheeksLabel')}>
          {STUDIO3D_CHEEKS.map((cheek) => (
            <button
              key={cheek}
              type="button"
              aria-pressed={config.face.cheeks === cheek}
              data-testid={`bot-studio-cheek-${cheek}`}
              className={`bot-studio__chip${
                config.face.cheeks === cheek ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateFace({ cheeks: cheek })}
            >
              {t(`cheek_${cheek}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('noseLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('noseLabel')}>
          {STUDIO3D_NOSES.map((nose) => (
            <button
              key={nose}
              type="button"
              aria-pressed={config.face.nose === nose}
              data-testid={`bot-studio-nose-${nose}`}
              className={`bot-studio__chip${
                config.face.nose === nose ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateFace({ nose })}
            >
              {t(`nose_${nose}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export const BotStudioAccessoriesTab: React.FC<BotStudioTabProps> = ({
  config,
  saving = false,
  onChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const updateAcc = (patch: Partial<StudioBot3DConfig['accessories']>) =>
    onChange({ ...config, accessories: { ...config.accessories, ...patch } });

  return (
    <div className="bot-studio__panel" data-testid="bot-studio-tab-accessories">
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('hatLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('hatLabel')}>
          {STUDIO3D_HATS.map((hat) => (
            <button
              key={hat}
              type="button"
              aria-pressed={config.accessories.hat === hat}
              data-testid={`bot-studio-hat-${hat}`}
              className={`bot-studio__chip${
                config.accessories.hat === hat ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateAcc({ hat })}
            >
              {t(`hat_${hat}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('glassesLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('glassesLabel')}>
          {STUDIO3D_GLASSES.map((glasses) => (
            <button
              key={glasses}
              type="button"
              aria-pressed={config.accessories.glasses === glasses}
              data-testid={`bot-studio-glasses-${glasses}`}
              className={`bot-studio__chip${
                config.accessories.glasses === glasses ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateAcc({ glasses })}
            >
              {t(`glasses_${glasses}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('audioLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('audioLabel')}>
          {STUDIO3D_AUDIO.map((audio) => (
            <button
              key={audio}
              type="button"
              aria-pressed={config.accessories.audio === audio}
              data-testid={`bot-studio-audio-${audio}`}
              className={`bot-studio__chip${
                config.accessories.audio === audio ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateAcc({ audio })}
            >
              {t(`audio_${audio}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('outfitLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('outfitLabel')}>
          {STUDIO3D_OUTFITS.map((outfit) => (
            <button
              key={outfit}
              type="button"
              aria-pressed={config.accessories.outfit === outfit}
              data-testid={`bot-studio-outfit-${outfit}`}
              className={`bot-studio__chip${
                config.accessories.outfit === outfit ? ' bot-studio__chip--active' : ''
              }`}
              disabled={saving}
              onClick={() => updateAcc({ outfit })}
            >
              {t(`outfit_${outfit}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export const BotStudioPersonalityTab: React.FC<BotStudioTabProps> = ({
  config,
  saving = false,
  onChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);

  return (
    <div className="bot-studio__panel" data-testid="bot-studio-tab-personality">
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('personalityLabel')}</span>
        <div
          className="bot-studio__personality-grid"
          role="group"
          aria-label={t('personalityLabel')}
        >
          {STUDIO3D_PERSONALITIES.map((p) => {
            const active = config.personality === p;
            return (
              <button
                key={p}
                type="button"
                aria-pressed={active}
                data-testid={`bot-studio-personality-${p}`}
                className={`bot-studio__personality-card${
                  active ? ' bot-studio__personality-card--active' : ''
                }`}
                disabled={saving}
                onClick={() => onChange({ ...config, personality: p })}
              >
                <strong>{t(`personality_${p}` as AgentBotStudioMessageKey)}</strong>
                <small>{t(`personalityDesc_${p}` as AgentBotStudioMessageKey)}</small>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
