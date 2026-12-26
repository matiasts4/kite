import React, { useEffect, useMemo, useState } from 'react';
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
  AVATAR_PIXEL_TINT_MODES,
  AVATAR_SHAPE_CHEEKS,
  AVATAR_SHAPE_FINISHES,
  AVATAR_SHAPE_MOUTHS,
  AgentAvatar,
  DEFAULT_AVATAR_CHARACTER_STYLE,
  EYES,
  EYE_NAMES,
  FORMS,
  FORM_NAMES,
  SWATCHES,
  deriveAvatarChoice,
  getFormPath,
  type AvatarAccessory,
  type AvatarAura,
  type AvatarCharacterArchetype,
  type AvatarCharacterStyle,
  type AvatarChoice,
  type StudioBot3DConfig,
  type StudioBotPersonality,
} from '../../AgentAvatar';
import {
  STUDIO3D_PERSONALITIES,
  STUDIO3D_SWATCHES,
  deriveStudioBot3DConfig,
} from '../../agent-presence/studio3d/types';
import { prewarmStudio3DEngine } from '../../agent-presence/studio3d/studio3dSnapshotPool';
import { BotStudioPanel } from './studio/BotStudioPanel';
import { AvatarPreviewStage } from './studio/AvatarPreviewStage';
import { PixelStudioControls } from './studio/PixelStudioControls';
import { ShapesStudioControls } from './studio/ShapesStudioControls';
import {
  getBakedCharacterSpecial,
  isBakedPixelCharacterPreset,
} from '../../pixelfx/PixelFxCharacterStage';
import {
  getCharacterPackArchetypeMeta,
  useAvailableCharacterPresets,
} from '../../../lib/pack/characterPackRegistry';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../../../lib/pixelfx/pixelFxPrefs';
import './studio/bot-studio.css';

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

  // Gently prewarm Three.js + persisted snapshot cache before the user even clicks Customize
  useEffect(() => {
    prewarmStudio3DEngine();
  }, []);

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

  const [pokeSeq, setPokeSeq] = useState<number>(0);
  const [liveShapeColor, setLiveShapeColor] = useState<string | null>(null);
  const [livePixelTint, setLivePixelTint] = useState<string | null>(null);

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
  const [draftArchetype, setDraftArchetype] = useState<AvatarCharacterArchetype>(
    () => selectedCharacter?.archetype ?? 'coordinator'
  );

  useEffect(() => {
    if (selectedCharacter) {
      setStudioMode('character');
      setDraftArchetype(selectedCharacter.archetype);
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

  const activeArchetype: AvatarCharacterArchetype =
    selectedCharacter?.packId === effectivePackId
      ? selectedCharacter.archetype
      : draftArchetype;

  const missingSelectedPackId =
    selectedCharacter && !isBakedPixelCharacterPreset(selectedCharacter.packId)
      ? selectedCharacter.packId
      : null;

  const activeAura: AvatarAura = derivedAvatar.aura ?? 'none';
  const activeAccessory: AvatarAccessory = derivedAvatar.accessory ?? 'none';
  const activePersonality: StudioBotPersonality = derivedAvatar.personality ?? 'neutral';

  const activeCharacterStyle: AvatarCharacterStyle = useMemo(
    () => ({
      ...DEFAULT_AVATAR_CHARACTER_STYLE,
      ...(derivedAvatar.characterStyle ?? {}),
      ...(livePixelTint
        ? {
            tintColor: livePixelTint,
            tintMode:
              (derivedAvatar.characterStyle?.tintMode ?? 'original') === 'original'
                ? 'neon'
                : derivedAvatar.characterStyle!.tintMode,
          }
        : {}),
    }),
    [derivedAvatar.characterStyle, livePixelTint]
  );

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
    setLiveShapeColor(null);
    const next: AvatarChoice = {
      form: derivedAvatar.form,
      swatch: derivedAvatar.swatch,
      eyes: derivedAvatar.eyes,
      ...(derivedAvatar.customColor ? { customColor: derivedAvatar.customColor } : {}),
      ...(derivedAvatar.finish ? { finish: derivedAvatar.finish } : {}),
      ...(derivedAvatar.featureInk ? { featureInk: derivedAvatar.featureInk } : {}),
      ...(derivedAvatar.mouth ? { mouth: derivedAvatar.mouth } : {}),
      ...(derivedAvatar.cheeks ? { cheeks: derivedAvatar.cheeks } : {}),
      ...(derivedAvatar.eyeSize !== undefined ? { eyeSize: derivedAvatar.eyeSize } : {}),
      ...(derivedAvatar.eyeSpacing !== undefined ? { eyeSpacing: derivedAvatar.eyeSpacing } : {}),
      ...(activeAura !== 'none' || derivedAvatar.aura === 'none' ? { aura: activeAura } : {}),
      ...(derivedAvatar.auraColor ? { auraColor: derivedAvatar.auraColor } : {}),
      ...(activeAccessory !== 'none' ? { accessory: activeAccessory } : {}),
      ...(activePersonality !== 'neutral' ? { personality: activePersonality } : {}),
      ...patch,
    };
    delete next.character;
    delete next.characterStyle;
    delete next.studio3d;
    delete next.kind;
    onUpdateAvatar(next);
  };

  const updateCharacterAvatar = (patch: Partial<AvatarChoice>) => {
    setLivePixelTint(null);
    const nextChar = patch.character ?? { packId: effectivePackId, archetype: activeArchetype };
    setDraftArchetype(nextChar.archetype);
    const next: AvatarChoice = {
      form: derivedAvatar.form,
      swatch: derivedAvatar.swatch,
      eyes: derivedAvatar.eyes,
      ...(activeAura !== 'none' || derivedAvatar.aura === 'none' ? { aura: activeAura } : {}),
      ...(derivedAvatar.auraColor ? { auraColor: derivedAvatar.auraColor } : {}),
      ...(activeAccessory !== 'none' ? { accessory: activeAccessory } : {}),
      ...(activePersonality !== 'neutral' ? { personality: activePersonality } : {}),
      ...(derivedAvatar.characterStyle ? { characterStyle: derivedAvatar.characterStyle } : {}),
      ...patch,
      kind: 'character',
      character: nextChar,
    };
    delete next.studio3d;
    onUpdateAvatar(next);
  };

  const selectCharacter = (packId: string, archetype: AvatarCharacterArchetype) => {
    setSelectedPackId(packId);
    setDraftArchetype(archetype);
    updateCharacterAvatar({
      character: { packId, archetype },
    });
    setPokeSeq((seq) => seq + 1);
  };

  const handleRandomizeCharacter = () => {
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
    const nextTintMode = Math.random() < 0.55 ? 'original' : pickRandom(AVATAR_PIXEL_TINT_MODES);
    const nextAccent = pickRandom(STUDIO3D_SWATCHES).hex;
    const nextAura = Math.random() < 0.65 ? pickRandom(AURAS.filter((a) => a !== 'none')) : 'none';
    setSelectedPackId(nextPack);
    setDraftArchetype(nextArchetype);
    updateCharacterAvatar({
      character: { packId: nextPack, archetype: nextArchetype },
      characterStyle: {
        tintMode: nextTintMode,
        tintColor: nextAccent,
        flipX: Math.random() < 0.2,
        scale: 1,
        ...(nextAura !== 'none' ? { powerAccent: nextAccent } : {}),
      },
      aura: nextAura,
      auraColor: nextAura !== 'none' ? nextAccent : undefined,
      personality: pickRandom(STUDIO3D_PERSONALITIES),
    });
    setPokeSeq((seq) => seq + 1);
  };

  const handleRandomizeShape = () => {
    const nextForm = pickRandom(FORMS);
    const nextSwatch = Math.floor(Math.random() * SWATCHES.length);
    const nextEyes = pickRandom(EYES);
    const nextAura = pickRandom(AURAS);
    const nextAccessory = Math.random() < 0.55 ? pickRandom(ACCESSORIES) : 'none';
    const nextFinish = pickRandom(AVATAR_SHAPE_FINISHES);
    const nextMouth = pickRandom(AVATAR_SHAPE_MOUTHS);
    const nextCheeks = Math.random() < 0.5 ? pickRandom(AVATAR_SHAPE_CHEEKS) : 'none';
    const nextColor = pickRandom(STUDIO3D_SWATCHES).hex;

    updateCompanionAvatar({
      form: nextForm,
      swatch: nextSwatch,
      customColor: nextColor,
      finish: nextFinish,
      eyes: nextEyes,
      mouth: nextMouth,
      cheeks: nextCheeks,
      eyeSize: 1,
      eyeSpacing: 1,
      aura: nextAura,
      auraColor: nextAura !== 'none' ? nextColor : undefined,
      accessory: nextAccessory,
      personality: pickRandom(STUDIO3D_PERSONALITIES),
    });
  };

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
    const formLabel = tStudio(`shapeForm_${derivedAvatar.form}` as AgentBotStudioMessageKey);
    const eyeLabel = tStudio(`shapeEye_${derivedAvatar.eyes}` as AgentBotStudioMessageKey);
    return `${formLabel} · ${eyeLabel}`;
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

  const previewPixelChoice = useMemo<AvatarChoice>(
    () => ({
      ...derivedAvatar,
      kind: 'character',
      character: { packId: effectivePackId, archetype: activeArchetype },
      characterStyle: activeCharacterStyle,
    }),
    [activeArchetype, activeCharacterStyle, derivedAvatar, effectivePackId]
  );

  const previewShapeChoice = useMemo<AvatarChoice>(() => {
    const next: AvatarChoice = {
      ...derivedAvatar,
      ...(liveShapeColor ? { customColor: liveShapeColor } : {}),
    };
    delete next.kind;
    delete next.character;
    delete next.characterStyle;
    delete next.studio3d;
    return next;
  }, [derivedAvatar, liveShapeColor]);

  const activePowerMeta = useMemo(() => {
    if (!isBakedPixelCharacterPreset(effectivePackId)) return null;
    return getBakedCharacterSpecial(effectivePackId, activeArchetype);
  }, [activeArchetype, effectivePackId]);

  const cardSpriteBudget = toPixelFxSpriteBudgetMode(pixelFxBudget);
  const isShapeSaved = !hasCharacterSelection && derivedAvatar.kind !== 'studio3d';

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
        <div className="agent-face-picker__controls" data-studio-active-mode={studioMode}>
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
          ) : studioMode === 'character' ? (
            <div className="bot-studio" data-testid="agent-avatar-pixel-shell">
              <PixelStudioControls
                availablePacks={availablePacks}
                effectivePackId={effectivePackId}
                activeArchetype={activeArchetype}
                isCharacterSaved={hasCharacterSelection}
                missingSelectedPackId={missingSelectedPackId}
                characterStyle={activeCharacterStyle}
                activeAura={activeAura}
                auraColor={derivedAvatar.auraColor}
                personality={activePersonality}
                cardSpriteBudget={cardSpriteBudget}
                saving={saving}
                onSelectPack={setSelectedPackId}
                onSelectCharacter={selectCharacter}
                onUpdateCharacterPatch={updateCharacterAvatar}
                onLiveTintChange={setLivePixelTint}
              />
              <AvatarPreviewStage
                mode="character"
                effectiveId={effectiveId}
                previewChoice={previewPixelChoice}
                powerName={activePowerMeta?.powerName ?? t('avatarStatePoke')}
                saving={saving}
                canReset={customAvatar !== null}
                onRandomize={handleRandomizeCharacter}
                onImportChoice={(choice) => onUpdateAvatar(choice)}
                onReset={onResetAvatar}
                pokeSeq={pokeSeq}
              />
            </div>
          ) : (
            <div className="bot-studio" data-testid="agent-avatar-shapes-shell">
              <ShapesStudioControls
                effectiveId={effectiveId}
                shapeChoice={previewShapeChoice}
                isShapeSaved={isShapeSaved}
                saving={saving}
                onUpdateShape={updateCompanionAvatar}
                onLiveColorChange={setLiveShapeColor}
              />
              <AvatarPreviewStage
                mode="companion"
                effectiveId={effectiveId}
                previewChoice={previewShapeChoice}
                saving={saving}
                canReset={customAvatar !== null}
                onRandomize={handleRandomizeShape}
                onImportChoice={(choice) => onUpdateAvatar(choice)}
                onReset={onResetAvatar}
                pokeSeq={pokeSeq}
              />
            </div>
          )}
        </div>
      )}
    </fieldset>
  );
};
