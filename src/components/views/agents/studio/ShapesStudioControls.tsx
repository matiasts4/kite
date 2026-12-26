import React, { useState } from 'react';
import { Palette, Shapes, Sparkles, Wand2 } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../../lib/i18n/messages/agentConfigSkills';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import {
  ACCESSORIES,
  AURAS,
  AVATAR_FEATURE_INKS,
  AVATAR_SHAPE_CHEEKS,
  AVATAR_SHAPE_FINISHES,
  AVATAR_SHAPE_MOUTHS,
  AgentAvatar,
  EYES,
  FORMS,
  getFormPath,
  resolveAvatarPalette,
  type AvatarAccessory,
  type AvatarAura,
  type AvatarChoice,
  type AvatarEyes,
  type AvatarForm,
  type AvatarShapeCheeks,
  type AvatarShapeFinish,
  type AvatarShapeMouth,
  type StudioBotPersonality,
} from '../../../AgentAvatar';
import {
  STUDIO3D_PERSONALITIES,
  STUDIO3D_SWATCHES,
} from '../../../agent-presence/studio3d/types';
import { BotStudioColorPicker } from './BotStudioColorPicker';

export type ShapesStudioTabId = 'face' | 'material' | 'effects' | 'personality';

interface ShapeStarterLook {
  id: string;
  label: string;
  choice: Partial<AvatarChoice> & { customColor: string };
}

const SHAPE_STARTER_LOOKS: readonly ShapeStarterLook[] = [
  {
    id: 'clover-gloss',
    label: 'Clover Gloss',
    choice: {
      form: 'clover',
      customColor: '#5f6caf',
      finish: 'glossy',
      eyes: 'oval',
      mouth: 'smile',
      cheeks: 'blush',
      accessory: 'none',
      aura: 'none',
      personality: 'playful',
    },
  },
  {
    id: 'neon-visor',
    label: 'Neon Visor',
    choice: {
      form: 'hex',
      customColor: '#38bdf8',
      finish: 'neon',
      eyes: 'visor',
      mouth: 'straight',
      cheeks: 'vents',
      accessory: 'headphones',
      aura: 'scan',
      auraColor: '#38bdf8',
      personality: 'focused',
    },
  },
  {
    id: 'glass-prism',
    label: 'Glass Prism',
    choice: {
      form: 'diamond',
      customColor: '#a78bfa',
      finish: 'glass',
      eyes: 'spark',
      mouth: 'smile',
      cheeks: 'none',
      accessory: 'halo',
      aura: 'orbit',
      auraColor: '#a78bfa',
      personality: 'calm',
    },
  },
  {
    id: 'royal-star',
    label: 'Royal Star',
    choice: {
      form: 'star',
      customColor: '#f59e0b',
      finish: 'gradient',
      eyes: 'happy',
      mouth: 'cat',
      cheeks: 'blush',
      accessory: 'crown',
      aura: 'matrix',
      auraColor: '#fbbf24',
      personality: 'energetic',
    },
  },
  {
    id: 'coral-matte',
    label: 'Coral Pod',
    choice: {
      form: 'capsule',
      customColor: '#ff6b5c',
      finish: 'matte',
      eyes: 'wink',
      mouth: 'smile',
      cheeks: 'freckles',
      accessory: 'cap',
      aura: 'pulse',
      personality: 'playful',
    },
  },
  {
    id: 'emerald-wire',
    label: 'Wire Signal',
    choice: {
      form: 'shield',
      customColor: '#34d399',
      finish: 'outlined',
      eyes: 'visor',
      mouth: 'wave',
      cheeks: 'vents',
      accessory: 'antennae',
      aura: 'scan',
      auraColor: '#34d399',
      personality: 'focused',
    },
  },
];

export interface ShapesStudioControlsProps {
  effectiveId: string;
  shapeChoice: AvatarChoice;
  isShapeSaved: boolean;
  saving?: boolean;
  onUpdateShape: (patch: Partial<AvatarChoice>) => void;
  onLiveColorChange?: (nextHex: string | null) => void;
}

export const ShapesStudioControls: React.FC<ShapesStudioControlsProps> = ({
  effectiveId,
  shapeChoice,
  isShapeSaved,
  saving = false,
  onUpdateShape,
  onLiveColorChange,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const { t: tStudio } = useMessages(agentBotStudioMessages);
  const [activeTab, setActiveTab] = useState<ShapesStudioTabId>('face');

  const palette = resolveAvatarPalette(
    shapeChoice.swatch,
    shapeChoice.customColor,
    shapeChoice.featureInk
  );
  const activeFinish: AvatarShapeFinish = shapeChoice.finish ?? 'glossy';
  const activeMouth: AvatarShapeMouth = shapeChoice.mouth ?? 'none';
  const activeCheeks: AvatarShapeCheeks = shapeChoice.cheeks ?? 'none';
  const activeAccessory: AvatarAccessory = shapeChoice.accessory ?? 'none';
  const activeAura: AvatarAura = shapeChoice.aura ?? 'none';
  const activePersonality: StudioBotPersonality = shapeChoice.personality ?? 'neutral';
  const eyeSize = shapeChoice.eyeSize ?? 1;
  const eyeSpacing = shapeChoice.eyeSpacing ?? 1;

  const tabs: ReadonlyArray<{
    id: ShapesStudioTabId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'face', label: tStudio('shapesTabFace'), icon: <Shapes size={14} aria-hidden="true" /> },
    { id: 'material', label: tStudio('shapesTabMaterial'), icon: <Palette size={14} aria-hidden="true" /> },
    { id: 'effects', label: tStudio('shapesTabEffects'), icon: <Wand2 size={14} aria-hidden="true" /> },
    { id: 'personality', label: tStudio('shapesTabPersonality'), icon: <Sparkles size={14} aria-hidden="true" /> },
  ];

  return (
    <div className="bot-studio__controls" data-testid="agent-avatar-shapes-studio">
      <div className="bot-studio__presets" data-testid="shapes-studio-presets">
        <span className="bot-studio__label">{tStudio('shapesPresetsLabel')}</span>
        <div
          className="bot-studio__preset-row"
          role="group"
          aria-label={tStudio('shapesPresetsAria')}
        >
          {SHAPE_STARTER_LOOKS.map((preset) => {
            const active =
              isShapeSaved &&
              shapeChoice.form === preset.choice.form &&
              activeFinish === (preset.choice.finish ?? 'glossy') &&
              palette.base.toLowerCase() === preset.choice.customColor.toLowerCase();
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                data-testid={`shapes-studio-preset-${preset.id}`}
                className={`bot-studio__preset-chip${
                  active ? ' bot-studio__preset-chip--active' : ''
                }`}
                disabled={saving}
                onClick={() => onUpdateShape(preset.choice)}
              >
                <span
                  className="bot-studio__preset-dot"
                  aria-hidden="true"
                  style={{ '--bs-preset-color': preset.choice.customColor } as React.CSSProperties}
                />
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div
        className="bot-studio__tabs"
        role="tablist"
        aria-label={tStudio('shapesTabsAria')}
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`shapes-studio-nav-${tab.id}`}
              className={`bot-studio__tab${active ? ' bot-studio__tab--active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'face' && (
        <div className="bot-studio__panel" data-testid="shapes-studio-tab-face">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarRowShape')}</span>
            <div className="bot-studio__shape-grid" role="group" aria-label={t('avatarRowShape')}>
              {FORMS.map((form: AvatarForm) => {
                const isSelected = isShapeSaved && shapeChoice.form === form;
                const label = tStudio(`shapeForm_${form}` as AgentBotStudioMessageKey);
                return (
                  <button
                    key={form}
                    type="button"
                    aria-label={label}
                    aria-pressed={isSelected}
                    data-testid={`shapes-studio-form-${form}`}
                    className={`bot-studio__shape-card${
                      isSelected ? ' bot-studio__shape-card--active' : ''
                    }`}
                    title={label}
                    disabled={saving}
                    onClick={() => onUpdateShape({ form })}
                  >
                    <svg aria-hidden="true" width={22} height={22} viewBox="0 0 100 100">
                      <path d={getFormPath(form)} fill={palette.base} />
                    </svg>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarRowEyes')}</span>
            <div className="bot-studio__chips" role="group" aria-label={t('avatarRowEyes')}>
              {EYES.map((eye: AvatarEyes) => {
                const isSelected = isShapeSaved && shapeChoice.eyes === eye;
                return (
                  <button
                    key={eye}
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`shapes-studio-eye-${eye}`}
                    className={`bot-studio__chip${isSelected ? ' bot-studio__chip--active' : ''}`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ eyes: eye })}
                  >
                    {tStudio(`shapeEye_${eye}` as AgentBotStudioMessageKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="bot-studio__section">
            <span className="bot-studio__label-row">
              <span className="bot-studio__label">{tStudio('sliderEyeSize')}</span>
              <span className="bot-studio__value">{Math.round(eyeSize * 100)}%</span>
            </span>
            <input
              type="range"
              className="bot-studio__slider"
              min={0.7}
              max={1.35}
              step={0.05}
              value={eyeSize}
              disabled={saving}
              onChange={(e) => onUpdateShape({ eyeSize: Number(e.currentTarget.value) })}
            />
          </label>

          <label className="bot-studio__section">
            <span className="bot-studio__label-row">
              <span className="bot-studio__label">{tStudio('sliderEyeSpacing')}</span>
              <span className="bot-studio__value">{Math.round(eyeSpacing * 100)}%</span>
            </span>
            <input
              type="range"
              className="bot-studio__slider"
              min={0.75}
              max={1.3}
              step={0.05}
              value={eyeSpacing}
              disabled={saving}
              onChange={(e) => onUpdateShape({ eyeSpacing: Number(e.currentTarget.value) })}
            />
          </label>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('mouthLabel')}</span>
            <div className="bot-studio__chips" role="group" aria-label={tStudio('mouthLabel')}>
              {AVATAR_SHAPE_MOUTHS.map((mouth) => (
                <button
                  key={mouth}
                  type="button"
                  aria-pressed={activeMouth === mouth}
                  data-testid={`shapes-studio-mouth-${mouth}`}
                  className={`bot-studio__chip${activeMouth === mouth ? ' bot-studio__chip--active' : ''}`}
                  disabled={saving}
                  onClick={() => onUpdateShape({ mouth })}
                >
                  {tStudio(`shapeMouth_${mouth}` as AgentBotStudioMessageKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('cheeksLabel')}</span>
            <div className="bot-studio__chips" role="group" aria-label={tStudio('cheeksLabel')}>
              {AVATAR_SHAPE_CHEEKS.map((cheek) => (
                <button
                  key={cheek}
                  type="button"
                  aria-pressed={activeCheeks === cheek}
                  data-testid={`shapes-studio-cheek-${cheek}`}
                  className={`bot-studio__chip${activeCheeks === cheek ? ' bot-studio__chip--active' : ''}`}
                  disabled={saving}
                  onClick={() => onUpdateShape({ cheeks: cheek })}
                >
                  {tStudio(`shapeCheek_${cheek}` as AgentBotStudioMessageKey)}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'material' && (
        <div className="bot-studio__panel" data-testid="shapes-studio-tab-material">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('shapesFinishLabel')}</span>
            <div
              className="bot-studio__finish-grid"
              role="group"
              aria-label={tStudio('shapesFinishLabel')}
            >
              {AVATAR_SHAPE_FINISHES.map((finish) => {
                const active = activeFinish === finish;
                return (
                  <button
                    key={finish}
                    type="button"
                    aria-pressed={active}
                    data-testid={`shapes-studio-finish-${finish}`}
                    className={`bot-studio__material-card${
                      active ? ' bot-studio__material-card--active' : ''
                    }`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ finish })}
                  >
                    <span className="bot-studio__finish-thumb" aria-hidden="true">
                      <AgentAvatar
                        id={`${effectiveId}-finish-${finish}`}
                        choice={{
                          ...shapeChoice,
                          kind: undefined,
                          character: undefined,
                          studio3d: undefined,
                          aura: 'none',
                          finish,
                        }}
                        size={42}
                        variant="avatar"
                        interactive={false}
                      />
                    </span>
                    <span>{tStudio(`shapeFinish_${finish}` as AgentBotStudioMessageKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('bodyColorLabel')}</span>
            <BotStudioColorPicker
              value={palette.base}
              disabled={saving}
              onLiveChange={(hex) => onLiveColorChange?.(hex)}
              onChange={(hex) => {
                onLiveColorChange?.(null);
                onUpdateShape({ customColor: hex });
              }}
              onDragStateChange={(dragging) => {
                if (!dragging) onLiveColorChange?.(null);
              }}
            />
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('featureInkLabel')}</span>
            <div className="bot-studio__chips" role="group" aria-label={tStudio('featureInkLabel')}>
              {AVATAR_FEATURE_INKS.map((ink) => {
                const active = (shapeChoice.featureInk ?? 'auto') === ink;
                return (
                  <button
                    key={ink}
                    type="button"
                    aria-pressed={active}
                    data-testid={`shapes-studio-ink-${ink}`}
                    className={`bot-studio__chip${active ? ' bot-studio__chip--active' : ''}`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ featureInk: ink })}
                  >
                    {tStudio(`ink_${ink}` as AgentBotStudioMessageKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'effects' && (
        <div className="bot-studio__panel" data-testid="shapes-studio-tab-effects">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarRowAccessory')}</span>
            <div className="bot-studio__chips" role="group" aria-label={t('avatarRowAccessory')}>
              {ACCESSORIES.map((accessory) => {
                const active = activeAccessory === accessory;
                return (
                  <button
                    key={accessory}
                    type="button"
                    aria-pressed={active}
                    data-testid={`shapes-studio-acc-${accessory}`}
                    className={`bot-studio__chip${active ? ' bot-studio__chip--active' : ''}`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ accessory })}
                  >
                    {tStudio(`shapeAcc_${accessory}` as AgentBotStudioMessageKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarRowAura')}</span>
            <div className="bot-studio__chips" role="group" aria-label={t('avatarRowAura')}>
              {AURAS.map((aura) => {
                const active = activeAura === aura;
                return (
                  <button
                    key={aura}
                    type="button"
                    aria-pressed={active}
                    data-testid={`shapes-studio-aura-${aura}`}
                    className={`bot-studio__chip${active ? ' bot-studio__chip--active' : ''}`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ aura })}
                  >
                    {tStudio(`shapeAura_${aura}` as AgentBotStudioMessageKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('shapesAuraColorLabel')}</span>
            <div className="bot-studio__color-row" role="group" aria-label={tStudio('shapesAuraColorLabel')}>
              <button
                type="button"
                aria-pressed={!shapeChoice.auraColor}
                data-testid="shapes-studio-aura-color-auto"
                className={`bot-studio__chip${!shapeChoice.auraColor ? ' bot-studio__chip--active' : ''}`}
                disabled={saving}
                onClick={() => onUpdateShape({ auraColor: undefined })}
              >
                {tStudio('pixelAuraAutoColor')}
              </button>
              {STUDIO3D_SWATCHES.map((swatch) => {
                const active = shapeChoice.auraColor?.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    aria-label={swatch.name}
                    aria-pressed={active}
                    title={swatch.name}
                    className={`bot-studio__swatch-btn${
                      active ? ' bot-studio__swatch-btn--active' : ''
                    }`}
                    disabled={saving}
                    onClick={() =>
                      onUpdateShape({
                        aura: activeAura === 'none' ? 'pulse' : activeAura,
                        auraColor: swatch.hex,
                      })
                    }
                  >
                    <span
                      className="bot-studio__swatch-dot"
                      style={{ '--bs-swatch': swatch.hex } as React.CSSProperties}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'personality' && (
        <div className="bot-studio__panel" data-testid="shapes-studio-tab-personality">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('personalityLabel')}</span>
            <div
              className="bot-studio__personality-grid"
              role="group"
              aria-label={tStudio('personalityLabel')}
            >
              {STUDIO3D_PERSONALITIES.map((p) => {
                const active = activePersonality === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    data-testid={`shapes-studio-personality-${p}`}
                    className={`bot-studio__personality-card${
                      active ? ' bot-studio__personality-card--active' : ''
                    }`}
                    disabled={saving}
                    onClick={() => onUpdateShape({ personality: p })}
                  >
                    <strong>{tStudio(`personality_${p}` as AgentBotStudioMessageKey)}</strong>
                    <small>{tStudio(`personalityDesc_${p}` as AgentBotStudioMessageKey)}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
