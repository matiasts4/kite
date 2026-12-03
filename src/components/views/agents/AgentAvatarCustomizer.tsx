import React, { useMemo, useState } from 'react';
import {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  AgentAvatar,
  EYES,
  EYE_NAMES,
  FORMS,
  FORM_NAMES,
  SWATCHES,
  deriveAvatarChoice,
  getAvatarPalette,
  getFormPath,
  type AvatarAccessory,
  type AvatarAura,
  type AvatarChoice,
  type AvatarMood,
  type AvatarState,
} from '../../AgentAvatar';

export {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  EYES,
  EYE_NAMES,
  FORMS,
  FORM_NAMES,
  SWATCHES,
  getFormPath,
};

const DicesIcon: React.FC<{ size?: number; className?: string }> = ({ size = 14, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <rect width="12" height="12" x="2" y="10" rx="2" ry="2" />
    <path d="m17.92 14 3.5-3.5a2.24 2.24 0 0 0 0-3l-5-4.92a2.24 2.24 0 0 0-3 0L10 6" />
    <path d="M6 18h.01" />
    <path d="M10 14h.01" />
    <path d="M15 6h.01" />
    <path d="M18 9h.01" />
  </svg>
);

const RotateCcwIcon: React.FC<{ size?: number; className?: string }> = ({ size = 14, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

export interface AgentAvatarCustomizerProps {
  effectiveId: string;
  customAvatar: AvatarChoice | null;
  saving?: boolean;
  onUpdateAvatar: (choice: AvatarChoice) => void;
  onResetAvatar: () => void;
}

export const AgentAvatarCustomizer: React.FC<AgentAvatarCustomizerProps> = ({
  effectiveId,
  customAvatar,
  saving = false,
  onUpdateAvatar,
  onResetAvatar,
}) => {
  const [isCustomizingAvatar, setIsCustomizingAvatar] = useState<boolean>(false);
  const [previewState, setPreviewState] = useState<AvatarState>('idle');
  const [previewMood, setPreviewMood] = useState<AvatarMood>('idle');
  const [pokeSeq, setPokeSeq] = useState<number>(0);

  const derivedAvatar = useMemo(
    () => deriveAvatarChoice(effectiveId, customAvatar),
    [effectiveId, customAvatar]
  );

  const activeAura: AvatarAura = derivedAvatar.aura ?? 'none';
  const activeAccessory: AvatarAccessory = derivedAvatar.accessory ?? 'none';
  const palette = getAvatarPalette(derivedAvatar.swatch);

  const pickRandom = <T,>(items: readonly T[]): T =>
    items[Math.floor(Math.random() * items.length)] ?? items[0];

  const handleShuffleAvatar = () => {
    const current = derivedAvatar;
    let nextForm = pickRandom(FORMS);
    let nextSwatch = Math.floor(Math.random() * SWATCHES.length);
    let nextEyes = pickRandom(EYES);
    let nextAura = pickRandom(AURAS);
    let nextAccessory = pickRandom(ACCESSORIES);

    while (
      nextForm === current.form &&
      nextSwatch === current.swatch &&
      nextEyes === current.eyes &&
      nextAura === activeAura &&
      nextAccessory === activeAccessory
    ) {
      nextForm = pickRandom(FORMS);
      nextSwatch = Math.floor(Math.random() * SWATCHES.length);
      nextEyes = pickRandom(EYES);
      nextAura = pickRandom(AURAS);
      nextAccessory = pickRandom(ACCESSORIES);
    }

    onUpdateAvatar({
      form: nextForm,
      swatch: nextSwatch,
      eyes: nextEyes,
      aura: nextAura,
      accessory: nextAccessory,
    });
  };

  const handlePreviewState = (nextState: AvatarState) => {
    setPreviewState(nextState);
    setPreviewMood('idle');
  };

  const handlePokePreview = () => {
    setPreviewMood('greeting');
    setPokeSeq((seq) => seq + 1);
  };

  const summaryTitle =
    customAvatar === null
      ? 'Generated'
      : `${FORM_NAMES[derivedAvatar.form]} · ${EYE_NAMES[derivedAvatar.eyes]}`;

  return (
    <fieldset className="form-field agent-face-picker agent-setting-group">
      <legend className="agent-setting-label">Face</legend>
      <div className="agent-face-picker__summary">
        <AgentAvatar id={effectiveId} choice={customAvatar} size={44} variant="card" interactive />
        <div className="agent-face-picker__copy">
          <strong>{summaryTitle}</strong>
          <small>
            {customAvatar === null
              ? "Made from this agent's id — it never changes on its own."
              : 'Yours. Reset to go back to the generated one.'}
          </small>
        </div>
        <button
          type="button"
          className="secondary-button action-button--row"
          aria-expanded={isCustomizingAvatar}
          onClick={() => setIsCustomizingAvatar((prev) => !prev)}
          disabled={saving}
        >
          {isCustomizingAvatar ? 'Done' : 'Customize'}
        </button>
      </div>

      {isCustomizingAvatar && (
        <div className="agent-face-picker__controls">
          <div className="ap-studio__stage">
            <div className="ap-studio__toolbar">
              <div className="ap-state-bar" role="group" aria-label="Preview state">
                <button
                  type="button"
                  aria-pressed={previewState === 'idle' && previewMood === 'idle'}
                  className={`ap-studio__pill-btn ${
                    previewState === 'idle' ? 'ap-studio__pill-btn--active' : ''
                  }`}
                  onClick={() => handlePreviewState('idle')}
                >
                  Idle
                </button>
                <button
                  type="button"
                  aria-pressed={previewState === 'running'}
                  className={`ap-studio__pill-btn ${
                    previewState === 'running' ? 'ap-studio__pill-btn--active' : ''
                  }`}
                  onClick={() => handlePreviewState('running')}
                >
                  Working
                </button>
                <button
                  type="button"
                  aria-pressed={previewState === 'needsYou'}
                  className={`ap-studio__pill-btn ${
                    previewState === 'needsYou' ? 'ap-studio__pill-btn--active' : ''
                  }`}
                  onClick={() => handlePreviewState('needsYou')}
                >
                  Alert
                </button>
                <button
                  type="button"
                  className="ap-studio__pill-btn"
                  onClick={handlePokePreview}
                >
                  Poke
                </button>
              </div>
            </div>

            <div className="ap-studio__preview-well">
              <AgentAvatar
                id={effectiveId}
                choice={derivedAvatar}
                size={84}
                variant="card"
                interactive
                state={previewState}
                mood={previewMood}
                triggerKey={pokeSeq}
              />
            </div>

            <span className="ap-studio__hint">Move cursor around or click to poke</span>
          </div>

          <div className="agent-face-picker__row">
            <span className="agent-face-picker__row-label">Shape</span>
            <div className="agent-face-picker__options agent-face-picker__options--wrap">
              {FORMS.map((form) => {
                const isSelected = derivedAvatar.form === form;
                return (
                  <button
                    key={form}
                    type="button"
                    aria-label={FORM_NAMES[form]}
                    aria-pressed={isSelected}
                    className={`agent-face-option ${isSelected ? 'agent-face-option--selected' : ''}`}
                    onClick={() => onUpdateAvatar({ ...derivedAvatar, form })}
                    title={FORM_NAMES[form]}
                    disabled={saving}
                  >
                    <svg aria-hidden="true" width={20} height={20} viewBox="0 0 100 100">
                      <path d={getFormPath(form)} fill={palette.base} />
                    </svg>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="agent-face-picker__row">
            <span className="agent-face-picker__row-label">Eyes</span>
            <div className="agent-face-picker__options agent-face-picker__options--wrap">
              {EYES.map((eye) => {
                const isSelected = derivedAvatar.eyes === eye;
                return (
                  <button
                    key={eye}
                    type="button"
                    aria-pressed={isSelected}
                    className={`agent-face-option agent-face-option--wide ${
                      isSelected ? 'agent-face-option--selected' : ''
                    }`}
                    onClick={() => onUpdateAvatar({ ...derivedAvatar, eyes: eye })}
                    disabled={saving}
                  >
                    {EYE_NAMES[eye]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="agent-face-picker__row">
            <span className="agent-face-picker__row-label">Accessory</span>
            <div className="agent-face-picker__options agent-face-picker__options--wrap">
              {ACCESSORIES.map((accessory) => {
                const isSelected = activeAccessory === accessory;
                return (
                  <button
                    key={accessory}
                    type="button"
                    aria-pressed={isSelected}
                    className={`agent-face-option agent-face-option--wide ${
                      isSelected ? 'agent-face-option--selected' : ''
                    }`}
                    onClick={() => onUpdateAvatar({ ...derivedAvatar, accessory })}
                    disabled={saving}
                  >
                    {ACCESSORY_NAMES[accessory]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="agent-face-picker__row">
            <span className="agent-face-picker__row-label">Aura</span>
            <div className="agent-face-picker__options agent-face-picker__options--wrap">
              {AURAS.map((aura) => {
                const isSelected = activeAura === aura;
                return (
                  <button
                    key={aura}
                    type="button"
                    aria-pressed={isSelected}
                    className={`agent-face-option agent-face-option--wide ${
                      isSelected ? 'agent-face-option--selected' : ''
                    }`}
                    onClick={() => onUpdateAvatar({ ...derivedAvatar, aura })}
                    disabled={saving}
                  >
                    {AURA_NAMES[aura]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="agent-face-picker__row">
            <span className="agent-face-picker__row-label">Colour</span>
            <div className="agent-face-picker__options agent-face-picker__options--wrap">
              {SWATCHES.map((color, idx) => {
                const isSelected = derivedAvatar.swatch === idx;
                return (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Colour ${idx + 1}`}
                    aria-pressed={isSelected}
                    className={`agent-face-option ${isSelected ? 'agent-face-option--selected' : ''}`}
                    onClick={() => onUpdateAvatar({ ...derivedAvatar, swatch: idx })}
                    disabled={saving}
                  >
                    <span
                      className="agent-face-option__swatch"
                      style={{ '--ap-swatch-color': color } as React.CSSProperties}
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="agent-face-picker__actions">
            <button
              type="button"
              className="secondary-button action-button--row"
              onClick={handleShuffleAvatar}
              disabled={saving}
              title="A different companion at random"
            >
              <span aria-hidden="true" className="action-button__icon">
                <DicesIcon size={14} />
              </span>
              Shuffle
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              disabled={saving || customAvatar === null}
              onClick={onResetAvatar}
              title="Go back to the face generated from this agent's id"
            >
              <span aria-hidden="true" className="action-button__icon">
                <RotateCcwIcon size={14} />
              </span>
              Reset
            </button>
          </div>
        </div>
      )}
    </fieldset>
  );
};
