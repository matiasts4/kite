import React, { useEffect, useMemo, useState } from 'react';
import { Dices, RotateCcw, Store } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../lib/i18n/messages/agentConfigSkills';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../lib/i18n/messages/agentBotStudio';
import {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  AVATAR_CHARACTER_ARCHETYPES,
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
  type AvatarCharacterArchetype,
  type AvatarChoice,
  type AvatarMood,
  type AvatarState,
  type StudioBot3DConfig,
} from '../../AgentAvatar';
import { deriveStudioBot3DConfig } from '../../agent-presence/studio3d/types';
import { BotStudioPanel } from './studio/BotStudioPanel';
import {
  PixelCharacterV2Sprite,
  getBakedCharacterSpecial,
  isBakedPixelCharacterPreset,
} from '../../pixelfx/PixelFxCharacterStage';
import {
  getCharacterPackArchetypeMeta,
  useAvailableCharacterPresets,
} from '../../../lib/pack/characterPackRegistry';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../../../lib/pixelfx/pixelFxPrefs';
import { openMarketplace } from '../../../lib/marketplaceNav';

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

type CustomizerMode = 'studio3d' | 'character' | 'companion';

export interface AgentAvatarCustomizerProps {
  effectiveId: string;
  customAvatar: AvatarChoice | null;
  saving?: boolean;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onUpdateAvatar: (choice: AvatarChoice) => void;
  onResetAvatar: () => void;
}

export const AgentAvatarCustomizer: React.FC<AgentAvatarCustomizerProps> = ({
  effectiveId,
  customAvatar,
  saving = false,
  defaultExpanded = false,
  expanded,
  onExpandedChange,
  onUpdateAvatar,
  onResetAvatar,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const { t: tStudio } = useMessages(agentBotStudioMessages);
  const [pixelFxBudget] = usePixelFxBudget();
  const availablePacks = useAvailableCharacterPresets(
    {
      pack: t('avatarPackBuiltinPack'),
      prowl: t('avatarPackBuiltinProwl'),
    },
    { includeStudio3D: false }
  );

  const [uncontrolledExpanded, setUncontrolledExpanded] = useState<boolean>(defaultExpanded);
  useEffect(() => {
    try {
      const target = window.sessionStorage.getItem('kite.autoExpandAvatarStudio');
      if (target && target === effectiveId) {
        window.sessionStorage.removeItem('kite.autoExpandAvatarStudio');
        setUncontrolledExpanded(true);
        onExpandedChange?.(true);
      }
    } catch {
      // Ignore restricted storage contexts
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveId]);
  const isCustomizingAvatar = expanded ?? uncontrolledExpanded;
  const setIsCustomizingAvatar = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(isCustomizingAvatar) : next;
    setUncontrolledExpanded(resolved);
    onExpandedChange?.(resolved);
  };
  const [previewState, setPreviewState] = useState<AvatarState>('idle');
  const [previewMood, setPreviewMood] = useState<AvatarMood>('idle');
  const [pokeSeq, setPokeSeq] = useState<number>(0);

  const derivedAvatar = useMemo(
    () => deriveAvatarChoice(effectiveId, customAvatar),
    [effectiveId, customAvatar]
  );

  const hasCharacterSelection =
    derivedAvatar.kind === 'character' && Boolean(derivedAvatar.character);
  const selectedCharacter = hasCharacterSelection ? derivedAvatar.character! : null;
  const activeStudio3DConfig = useMemo<StudioBot3DConfig>(
    () => derivedAvatar.studio3d ?? deriveStudioBot3DConfig(effectiveId),
    [derivedAvatar.studio3d, effectiveId]
  );

  const [studioMode, setStudioMode] = useState<CustomizerMode>(() =>
    hasCharacterSelection
      ? 'character'
      : derivedAvatar.kind === 'studio3d'
        ? 'studio3d'
        : 'companion'
  );
  const [selectedPackId, setSelectedPackId] = useState<string>(() =>
    selectedCharacter && isBakedPixelCharacterPreset(selectedCharacter.packId)
      ? selectedCharacter.packId
      : 'pack'
  );

  useEffect(() => {
    if (selectedCharacter) {
      setStudioMode('character');
      if (isBakedPixelCharacterPreset(selectedCharacter.packId)) {
        setSelectedPackId(selectedCharacter.packId);
      }
    }
  }, [selectedCharacter?.packId, selectedCharacter?.archetype]);

  const effectivePackId = useMemo(() => {
    if (availablePacks.some((p) => p.id === selectedPackId)) {
      return selectedPackId;
    }
    return availablePacks[0]?.id ?? 'pack';
  }, [availablePacks, selectedPackId]);

  const missingSelectedPackId =
    selectedCharacter && !isBakedPixelCharacterPreset(selectedCharacter.packId)
      ? selectedCharacter.packId
      : null;

  const activeAura: AvatarAura = derivedAvatar.aura ?? 'none';
  const activeAccessory: AvatarAccessory = derivedAvatar.accessory ?? 'none';
  const palette = getAvatarPalette(derivedAvatar.swatch);

  const pickRandom = <T,>(items: readonly T[]): T =>
    items[Math.floor(Math.random() * items.length)] ?? items[0];

  const updateStudio3DAvatar = (nextConfig: StudioBot3DConfig) => {
    const next: AvatarChoice = {
      form: derivedAvatar.form,
      swatch: derivedAvatar.swatch,
      eyes: derivedAvatar.eyes,
      ...(activeAura !== 'none' || derivedAvatar.aura === 'none' ? { aura: activeAura } : {}),
      ...(activeAccessory !== 'none' ? { accessory: activeAccessory } : {}),
      kind: 'studio3d',
      studio3d: nextConfig,
    };
    onUpdateAvatar(next);
  };

  const updateCompanionAvatar = (patch: Partial<AvatarChoice>) => {
    const next: AvatarChoice = {
      form: derivedAvatar.form,
      swatch: derivedAvatar.swatch,
      eyes: derivedAvatar.eyes,
      ...(activeAura !== 'none' || derivedAvatar.aura === 'none' ? { aura: activeAura } : {}),
      ...(activeAccessory !== 'none' ? { accessory: activeAccessory } : {}),
      ...patch,
    };
    delete next.character;
    delete next.studio3d;
    delete next.kind;
    onUpdateAvatar(next);
  };

  const selectCharacter = (packId: string, archetype: AvatarCharacterArchetype) => {
    onUpdateAvatar({
      form: derivedAvatar.form,
      swatch: derivedAvatar.swatch,
      eyes: derivedAvatar.eyes,
      ...(activeAura !== 'none' || derivedAvatar.aura === 'none' ? { aura: activeAura } : {}),
      ...(activeAccessory !== 'none' ? { accessory: activeAccessory } : {}),
      kind: 'character',
      character: { packId, archetype },
    });
    setPokeSeq((seq) => seq + 1);
  };

  const handleShuffleAvatar = () => {
    if (studioMode === 'character') {
      const packIds = availablePacks.map((p) => p.id);
      let nextPack = pickRandom(packIds);
      let nextArchetype = pickRandom(AVATAR_CHARACTER_ARCHETYPES);
      if (
        selectedCharacter &&
        packIds.length * AVATAR_CHARACTER_ARCHETYPES.length > 1
      ) {
        let guard = 0;
        while (
          guard < 16 &&
          nextPack === selectedCharacter.packId &&
          nextArchetype === selectedCharacter.archetype
        ) {
          nextPack = pickRandom(packIds);
          nextArchetype = pickRandom(AVATAR_CHARACTER_ARCHETYPES);
          guard += 1;
        }
      }
      setSelectedPackId(nextPack);
      selectCharacter(nextPack, nextArchetype);
      return;
    }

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

  const getFormLabel = (form: typeof FORMS[number]) => t(`avatarForm_${form}`);
  const getEyeLabel = (eye: typeof EYES[number]) => t(`avatarEye_${eye}`);
  const getAuraLabel = (aura: AvatarAura) => t(`avatarAura_${aura}`);
  const getAccessoryLabel = (accessory: AvatarAccessory) => t(`avatarAcc_${accessory}`);

  const summaryTitle = useMemo(() => {
    if (customAvatar === null) return t('avatarGeneratedTitle');
    if (selectedCharacter) {
      const charMeta = getCharacterPackArchetypeMeta(
        selectedCharacter.packId,
        selectedCharacter.archetype
      );
      const packName =
        availablePacks.find((p) => p.id === selectedCharacter.packId)?.name ??
        selectedCharacter.packId;
      return `${charMeta.label} · ${packName}`;
    }
    if (derivedAvatar.kind === 'studio3d' && derivedAvatar.studio3d) {
      const matLabel = tStudio(
        `material_${derivedAvatar.studio3d.material}` as AgentBotStudioMessageKey
      );
      return `${tStudio('modeStudio3D')} · ${matLabel}`;
    }
    return `${getFormLabel(derivedAvatar.form)} · ${getEyeLabel(derivedAvatar.eyes)}`;
  }, [
    availablePacks,
    customAvatar,
    derivedAvatar.eyes,
    derivedAvatar.form,
    derivedAvatar.kind,
    derivedAvatar.studio3d,
    selectedCharacter,
    t,
    tStudio,
  ]);

  const selectedPowerMeta = useMemo(() => {
    if (!selectedCharacter || !isBakedPixelCharacterPreset(selectedCharacter.packId)) {
      return null;
    }
    return getBakedCharacterSpecial(selectedCharacter.packId, selectedCharacter.archetype);
  }, [selectedCharacter]);

  const cardSpriteBudget = toPixelFxSpriteBudgetMode(pixelFxBudget);

  return (
    <fieldset className="form-field agent-face-picker agent-setting-group">
      <legend className="agent-setting-label">{t('avatarLegend')}</legend>
      <div className="agent-face-picker__summary">
        <AgentAvatar
          id={effectiveId}
          choice={customAvatar}
          size={44}
          variant="card"
          studioRenderMode="snapshot"
          interactive
        />
        <div className="agent-face-picker__copy">
          <strong>{summaryTitle}</strong>
          <small>
            {customAvatar === null
              ? t('avatarGeneratedDesc')
              : t('avatarCustomDesc')}
          </small>
        </div>
        <button
          type="button"
          className="secondary-button action-button--row"
          aria-expanded={isCustomizingAvatar}
          onClick={() => setIsCustomizingAvatar((prev) => !prev)}
          disabled={saving}
        >
          {isCustomizingAvatar ? t('avatarDoneBtn') : t('avatarCustomizeBtn')}
        </button>
      </div>

      {isCustomizingAvatar && (
        <div className="agent-face-picker__controls">
          <div className="ap-studio__toolbar">
            <div
              className="ap-state-bar"
              role="group"
              aria-label={t('avatarModeAria')}
              data-testid="agent-avatar-mode-toggle"
            >
              <button
                type="button"
                aria-pressed={studioMode === 'studio3d'}
                className={`ap-studio__pill-btn ${
                  studioMode === 'studio3d' ? 'ap-studio__pill-btn--active' : ''
                }`}
                data-testid="agent-avatar-mode-studio3d"
                onClick={() => setStudioMode('studio3d')}
                disabled={saving}
              >
                {tStudio('modeStudio3D')}
              </button>
              <button
                type="button"
                aria-pressed={studioMode === 'character'}
                className={`ap-studio__pill-btn ${
                  studioMode === 'character' ? 'ap-studio__pill-btn--active' : ''
                }`}
                data-testid="agent-avatar-mode-character"
                onClick={() => setStudioMode('character')}
                disabled={saving}
              >
                {tStudio('modePixelCharacters')}
              </button>
              <button
                type="button"
                aria-pressed={studioMode === 'companion'}
                className={`ap-studio__pill-btn ${
                  studioMode === 'companion' ? 'ap-studio__pill-btn--active' : ''
                }`}
                data-testid="agent-avatar-mode-companion"
                onClick={() => setStudioMode('companion')}
                disabled={saving}
              >
                {tStudio('modeShapes2D')}
              </button>
            </div>
          </div>

          {studioMode === 'studio3d' ? (
            <BotStudioPanel
              effectiveId={effectiveId}
              derivedAvatar={derivedAvatar}
              config={activeStudio3DConfig}
              saving={saving}
              canReset={customAvatar !== null}
              onChangeConfig={updateStudio3DAvatar}
              onReset={onResetAvatar}
            />
          ) : (
            <>
              <div className="ap-studio__stage">
                <div className="ap-studio__toolbar">
                  <div className="ap-state-bar" role="group" aria-label={t('avatarPreviewStateAria')}>
                    <button
                      type="button"
                      aria-pressed={previewState === 'idle' && previewMood === 'idle'}
                      className={`ap-studio__pill-btn ${
                        previewState === 'idle' ? 'ap-studio__pill-btn--active' : ''
                      }`}
                      onClick={() => handlePreviewState('idle')}
                    >
                      {t('avatarStateIdle')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewState === 'running'}
                      className={`ap-studio__pill-btn ${
                        previewState === 'running' ? 'ap-studio__pill-btn--active' : ''
                      }`}
                      onClick={() => handlePreviewState('running')}
                    >
                      {t('avatarStateWorking')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={previewState === 'needsYou'}
                      className={`ap-studio__pill-btn ${
                        previewState === 'needsYou' ? 'ap-studio__pill-btn--active' : ''
                      }`}
                      onClick={() => handlePreviewState('needsYou')}
                    >
                      {t('avatarStateAlert')}
                    </button>
                    <button
                      type="button"
                      className="ap-studio__pill-btn"
                      data-testid="agent-avatar-cast-power-btn"
                      onClick={handlePokePreview}
                    >
                      {selectedPowerMeta ? selectedPowerMeta.powerName : t('avatarStatePoke')}
                    </button>
                  </div>
                </div>

                <div className="ap-studio__preview-well">
                  <AgentAvatar
                    id={effectiveId}
                    choice={
                      studioMode === 'companion'
                        ? {
                            form: derivedAvatar.form,
                            swatch: derivedAvatar.swatch,
                            eyes: derivedAvatar.eyes,
                            aura: activeAura,
                            accessory: activeAccessory,
                          }
                        : derivedAvatar
                    }
                    size={84}
                    variant="card"
                    interactive
                    state={previewState}
                    mood={previewMood}
                    triggerKey={pokeSeq}
                  />
                </div>

                <span className="ap-studio__hint">{t('avatarHint')}</span>
              </div>

          {studioMode === 'character' ? (
            <div className="ap-char-studio" data-testid="agent-avatar-character-studio">
              {missingSelectedPackId && (
                <div className="ap-char-notice" role="status" data-testid="agent-avatar-missing-pack">
                  <span>{t('avatarCharacterMissingPack', { packId: missingSelectedPackId })}</span>
                </div>
              )}

              <div className="agent-face-picker__row">
                <span className="agent-face-picker__row-label">{t('avatarPackRowLabel')}</span>
                <div
                  className="ap-char-packs"
                  role="group"
                  aria-label={t('avatarPackRowLabel')}
                  data-testid="agent-avatar-pack-selector"
                >
                  {availablePacks.map((pack) => {
                    const isSelected = effectivePackId === pack.id;
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        aria-pressed={isSelected}
                        className={`agent-face-option agent-face-option--wide ${
                          isSelected ? 'agent-face-option--selected' : ''
                        }`}
                        data-testid={`agent-avatar-pack-${pack.id}`}
                        onClick={() => setSelectedPackId(pack.id)}
                        disabled={saving}
                      >
                        {pack.name}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="agent-face-option agent-face-option--wide ap-char-marketplace-btn"
                    data-testid="agent-avatar-browse-marketplace"
                    title={t('avatarBrowseMarketplaceTitle')}
                    onClick={() => openMarketplace({ pillar: 'characters', subTab: 'gallery' })}
                    disabled={saving}
                  >
                    <Store size={13} aria-hidden="true" />
                    <span>{t('avatarBrowseMarketplaceBtn')}</span>
                  </button>
                </div>
              </div>

              <div className="agent-face-picker__row agent-face-picker__row--stack">
                <span className="agent-face-picker__row-label">{t('avatarCharacterRowLabel')}</span>
                <div
                  className="ap-char-grid"
                  role="group"
                  aria-label={t('avatarCharacterRowLabel')}
                  data-testid="agent-avatar-character-grid"
                >
                  {AVATAR_CHARACTER_ARCHETYPES.map((archetype) => {
                    const meta = getCharacterPackArchetypeMeta(effectivePackId, archetype);
                    const isSelected =
                      selectedCharacter?.packId === effectivePackId &&
                      selectedCharacter?.archetype === archetype;
                    const isProwl = effectivePackId === 'prowl';
                    const spriteW = isProwl ? 48 : 40;
                    const spriteH = isProwl ? 36 : 40;
                    return (
                      <button
                        key={`${effectivePackId}-${archetype}`}
                        type="button"
                        aria-pressed={isSelected}
                        className={`ap-char-card ${isSelected ? 'ap-char-card--selected' : ''}`}
                        data-testid={`agent-avatar-char-${effectivePackId}-${archetype}`}
                        title={`${meta.label} — ${meta.subtitle}`}
                        onClick={() => selectCharacter(effectivePackId, archetype)}
                        disabled={saving}
                      >
                        <span className="ap-char-card__sprite" aria-hidden="true">
                          <PixelCharacterV2Sprite
                            archetype={archetype}
                            budgetMode={isSelected ? cardSpriteBudget : 'reduced'}
                            height={spriteH}
                            preset={effectivePackId}
                            size={spriteH}
                            state={isSelected ? 'working' : 'waiting'}
                            width={spriteW}
                          />
                        </span>
                        <span className="ap-char-card__label">{meta.label}</span>
                        <span className="ap-char-card__sub">{meta.subtitle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="agent-face-picker__row">
                <span className="agent-face-picker__row-label">{t('avatarRowShape')}</span>
                <div className="agent-face-picker__options agent-face-picker__options--wrap">
                  {FORMS.map((form) => {
                    const isSelected = !hasCharacterSelection && derivedAvatar.form === form;
                    const label = getFormLabel(form);
                    return (
                      <button
                        key={form}
                        type="button"
                        aria-label={label}
                        aria-pressed={isSelected}
                        className={`agent-face-option ${isSelected ? 'agent-face-option--selected' : ''}`}
                        onClick={() => updateCompanionAvatar({ form })}
                        title={label}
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
                <span className="agent-face-picker__row-label">{t('avatarRowEyes')}</span>
                <div className="agent-face-picker__options agent-face-picker__options--wrap">
                  {EYES.map((eye) => {
                    const isSelected = !hasCharacterSelection && derivedAvatar.eyes === eye;
                    return (
                      <button
                        key={eye}
                        type="button"
                        aria-pressed={isSelected}
                        className={`agent-face-option agent-face-option--wide ${
                          isSelected ? 'agent-face-option--selected' : ''
                        }`}
                        onClick={() => updateCompanionAvatar({ eyes: eye })}
                        disabled={saving}
                      >
                        {getEyeLabel(eye)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="agent-face-picker__row">
                <span className="agent-face-picker__row-label">{t('avatarRowAccessory')}</span>
                <div className="agent-face-picker__options agent-face-picker__options--wrap">
                  {ACCESSORIES.map((accessory) => {
                    const isSelected = !hasCharacterSelection && activeAccessory === accessory;
                    return (
                      <button
                        key={accessory}
                        type="button"
                        aria-pressed={isSelected}
                        className={`agent-face-option agent-face-option--wide ${
                          isSelected ? 'agent-face-option--selected' : ''
                        }`}
                        onClick={() => updateCompanionAvatar({ accessory })}
                        disabled={saving}
                      >
                        {getAccessoryLabel(accessory)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="agent-face-picker__row">
                <span className="agent-face-picker__row-label">{t('avatarRowAura')}</span>
                <div className="agent-face-picker__options agent-face-picker__options--wrap">
                  {AURAS.map((aura) => {
                    const isSelected = !hasCharacterSelection && activeAura === aura;
                    return (
                      <button
                        key={aura}
                        type="button"
                        aria-pressed={isSelected}
                        className={`agent-face-option agent-face-option--wide ${
                          isSelected ? 'agent-face-option--selected' : ''
                        }`}
                        onClick={() => updateCompanionAvatar({ aura })}
                        disabled={saving}
                      >
                        {getAuraLabel(aura)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="agent-face-picker__row">
                <span className="agent-face-picker__row-label">{t('avatarRowColour')}</span>
                <div className="agent-face-picker__options agent-face-picker__options--wrap">
                  {SWATCHES.map((color, idx) => {
                    const isSelected = !hasCharacterSelection && derivedAvatar.swatch === idx;
                    return (
                      <button
                        key={color}
                        type="button"
                        aria-label={t('avatarColourAria', { index: idx + 1 })}
                        aria-pressed={isSelected}
                        className={`agent-face-option ${isSelected ? 'agent-face-option--selected' : ''}`}
                        onClick={() => updateCompanionAvatar({ swatch: idx })}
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
            </>
          )}

          <div className="agent-face-picker__actions">
            <button
              type="button"
              className="secondary-button action-button--row"
              onClick={handleShuffleAvatar}
              disabled={saving}
              title={
                studioMode === 'character'
                  ? t('avatarShuffleCharacterTitle')
                  : t('avatarShuffleTitle')
              }
            >
              <span aria-hidden="true" className="action-button__icon">
                <Dices size={14} />
              </span>
              {t('avatarShuffleBtn')}
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              disabled={saving || customAvatar === null}
              onClick={onResetAvatar}
              title={t('avatarResetTitle')}
            >
              <span aria-hidden="true" className="action-button__icon">
                <RotateCcw size={14} />
              </span>
              {t('reset')}
            </button>
          </div>
            </>
          )}
        </div>
      )}
    </fieldset>
  );
};
