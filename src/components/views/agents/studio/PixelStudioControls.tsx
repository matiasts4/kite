import React, { useState } from 'react';
import { Palette, Sparkles, Store, User, Wand2 } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../../lib/i18n/messages/agentConfigSkills';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import {
  AURAS,
  AVATAR_CHARACTER_ARCHETYPES,
  AVATAR_PIXEL_TINT_MODES,
  DEFAULT_AVATAR_CHARACTER_STYLE,
  type AvatarAura,
  type AvatarCharacterArchetype,
  type AvatarCharacterStyle,
  type AvatarChoice,
  type AvatarPixelTintMode,
  type StudioBotPersonality,
} from '../../../AgentAvatar';
import {
  STUDIO3D_PERSONALITIES,
  STUDIO3D_SWATCHES,
} from '../../../agent-presence/studio3d/types';
import { PixelCharacterV2Sprite } from '../../../pixelfx/PixelFxCharacterStage';
import { getCharacterPackArchetypeMeta } from '../../../../lib/pack/characterPackRegistry';
import type { PixelFxBudgetMode } from '../../../pixelfx/PixelFxSprite';
import { openMarketplace } from '../../../../lib/marketplaceNav';
import { BotStudioColorPicker } from './BotStudioColorPicker';

export type PixelStudioTabId = 'character' | 'style' | 'effects' | 'motion';

interface PixelStarterLook {
  id: string;
  label: string;
  dotColor: string;
  packId: string;
  archetype: AvatarCharacterArchetype;
  aura: AvatarAura;
  auraColor?: string;
  style: AvatarCharacterStyle;
  personality: StudioBotPersonality;
}

const PIXEL_STARTER_LOOKS: readonly PixelStarterLook[] = [
  {
    id: 'argos-lead',
    label: 'Argos Lead',
    dotColor: '#38bdf8',
    packId: 'pack',
    archetype: 'coordinator',
    aura: 'pulse',
    auraColor: '#38bdf8',
    style: { ...DEFAULT_AVATAR_CHARACTER_STYLE },
    personality: 'neutral',
  },
  {
    id: 'neon-alpha',
    label: 'Neon Wolf',
    dotColor: '#22d3ee',
    packId: 'pack',
    archetype: 'alpha',
    aura: 'orbit',
    auraColor: '#22d3ee',
    style: { tintMode: 'neon', tintColor: '#22d3ee', flipX: false, scale: 1.05, powerAccent: '#22d3ee' },
    personality: 'energetic',
  },
  {
    id: 'crimson-hunter',
    label: 'Ember Prowl',
    dotColor: '#fb7185',
    packId: 'prowl',
    archetype: 'hunter',
    aura: 'matrix',
    auraColor: '#fb7185',
    style: { tintMode: 'tint', tintColor: '#fb7185', flipX: false, scale: 1.05, powerAccent: '#fb7185' },
    personality: 'playful',
  },
  {
    id: 'radar-tracker',
    label: 'Cyber Scout',
    dotColor: '#34d399',
    packId: 'pack',
    archetype: 'tracker',
    aura: 'scan',
    auraColor: '#34d399',
    style: { tintMode: 'hue', tintColor: '#34d399', flipX: false, scale: 1 },
    personality: 'focused',
  },
  {
    id: 'violet-sentinel',
    label: 'Aegis Violet',
    dotColor: '#a78bfa',
    packId: 'pack',
    archetype: 'sentinel',
    aura: 'pulse',
    auraColor: '#a78bfa',
    style: { tintMode: 'neon', tintColor: '#a78bfa', flipX: false, scale: 1, powerAccent: '#a78bfa' },
    personality: 'calm',
  },
  {
    id: 'retro-arctic',
    label: 'Mono Frost',
    dotColor: '#94a3b8',
    packId: 'pack',
    archetype: 'arctic',
    aura: 'matrix',
    auraColor: '#e2e8f0',
    style: { tintMode: 'monochrome', tintColor: '#38bdf8', flipX: false, scale: 1 },
    personality: 'calm',
  },
];

export interface PixelStudioControlsProps {
  availablePacks: ReadonlyArray<{ id: string; name: string }>;
  effectivePackId: string;
  activeArchetype: AvatarCharacterArchetype;
  isCharacterSaved: boolean;
  missingSelectedPackId: string | null;
  characterStyle: AvatarCharacterStyle;
  activeAura: AvatarAura;
  auraColor: string | undefined;
  personality: StudioBotPersonality;
  cardSpriteBudget: PixelFxBudgetMode;
  saving?: boolean;
  onSelectPack: (packId: string) => void;
  onSelectCharacter: (packId: string, archetype: AvatarCharacterArchetype) => void;
  onUpdateCharacterPatch: (patch: Partial<AvatarChoice>) => void;
  onLiveTintChange?: (nextHex: string | null) => void;
}

export const PixelStudioControls: React.FC<PixelStudioControlsProps> = ({
  availablePacks,
  effectivePackId,
  activeArchetype,
  isCharacterSaved,
  missingSelectedPackId,
  characterStyle,
  activeAura,
  auraColor,
  personality,
  cardSpriteBudget,
  saving = false,
  onSelectPack,
  onSelectCharacter,
  onUpdateCharacterPatch,
  onLiveTintChange,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const { t: tStudio } = useMessages(agentBotStudioMessages);
  const [activeTab, setActiveTab] = useState<PixelStudioTabId>('character');

  const tabs: ReadonlyArray<{
    id: PixelStudioTabId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'character', label: tStudio('pixelTabCharacter'), icon: <User size={14} aria-hidden="true" /> },
    { id: 'style', label: tStudio('pixelTabStyle'), icon: <Palette size={14} aria-hidden="true" /> },
    { id: 'effects', label: tStudio('pixelTabEffects'), icon: <Wand2 size={14} aria-hidden="true" /> },
    { id: 'motion', label: tStudio('pixelTabMotion'), icon: <Sparkles size={14} aria-hidden="true" /> },
  ];

  const updateStyle = (patch: Partial<AvatarCharacterStyle>) => {
    onUpdateCharacterPatch({
      kind: 'character',
      character: { packId: effectivePackId, archetype: activeArchetype },
      characterStyle: { ...characterStyle, ...patch },
    });
  };

  return (
    <div className="bot-studio__controls" data-testid="agent-avatar-character-studio">
      <div className="bot-studio__presets" data-testid="pixel-studio-presets">
        <span className="bot-studio__label">{tStudio('pixelPresetsLabel')}</span>
        <div
          className="bot-studio__preset-row"
          role="group"
          aria-label={tStudio('pixelPresetsAria')}
        >
          {PIXEL_STARTER_LOOKS.map((preset) => {
            const active =
              isCharacterSaved &&
              effectivePackId === preset.packId &&
              activeArchetype === preset.archetype &&
              activeAura === preset.aura &&
              characterStyle.tintMode === preset.style.tintMode;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                data-testid={`pixel-studio-preset-${preset.id}`}
                className={`bot-studio__preset-chip${
                  active ? ' bot-studio__preset-chip--active' : ''
                }`}
                disabled={saving}
                onClick={() => {
                  onSelectPack(preset.packId);
                  onUpdateCharacterPatch({
                    kind: 'character',
                    character: { packId: preset.packId, archetype: preset.archetype },
                    characterStyle: { ...preset.style },
                    aura: preset.aura,
                    auraColor: preset.auraColor,
                    personality: preset.personality,
                  });
                }}
              >
                <span
                  className="bot-studio__preset-dot"
                  aria-hidden="true"
                  style={{ '--bs-preset-color': preset.dotColor } as React.CSSProperties}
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
        aria-label={tStudio('pixelTabsAria')}
      >
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`pixel-studio-nav-${tab.id}`}
              className={`bot-studio__tab${active ? ' bot-studio__tab--active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeTab === 'character' && (
        <div className="bot-studio__panel" data-testid="pixel-studio-tab-character">
          {missingSelectedPackId && (
            <div className="ap-char-notice" role="status" data-testid="agent-avatar-missing-pack">
              <span>{t('avatarCharacterMissingPack', { packId: missingSelectedPackId })}</span>
            </div>
          )}

          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarPackRowLabel')}</span>
            <div
              className="bot-studio__chips"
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
                    className={`bot-studio__chip${isSelected ? ' bot-studio__chip--active' : ''}`}
                    data-testid={`agent-avatar-pack-${pack.id}`}
                    onClick={() => onSelectPack(pack.id)}
                    disabled={saving}
                  >
                    {pack.name}
                  </button>
                );
              })}
              <button
                type="button"
                className="bot-studio__chip bot-studio__chip--dashed"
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

          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarCharacterRowLabel')}</span>
            <div
              className="bot-studio__char-grid"
              role="group"
              aria-label={t('avatarCharacterRowLabel')}
              data-testid="agent-avatar-character-grid"
            >
              {AVATAR_CHARACTER_ARCHETYPES.map((archetype) => {
                const meta = getCharacterPackArchetypeMeta(effectivePackId, archetype);
                const isSelected = isCharacterSaved && activeArchetype === archetype;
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
                    onClick={() => onSelectCharacter(effectivePackId, archetype)}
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
      )}

      {activeTab === 'style' && (
        <div className="bot-studio__panel" data-testid="pixel-studio-tab-style">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('pixelTintModeLabel')}</span>
            <div className="bot-studio__chips" role="group" aria-label={tStudio('pixelTintModeLabel')}>
              {AVATAR_PIXEL_TINT_MODES.map((mode: AvatarPixelTintMode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={characterStyle.tintMode === mode}
                  data-testid={`pixel-studio-tint-${mode}`}
                  className={`bot-studio__chip${
                    characterStyle.tintMode === mode ? ' bot-studio__chip--active' : ''
                  }`}
                  disabled={saving}
                  onClick={() => updateStyle({ tintMode: mode })}
                >
                  {tStudio(`pixelTint_${mode}` as AgentBotStudioMessageKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('pixelTintColorLabel')}</span>
            <BotStudioColorPicker
              value={characterStyle.tintColor}
              disabled={saving}
              onLiveChange={(hex) => onLiveTintChange?.(hex)}
              onChange={(hex) => {
                onLiveTintChange?.(null);
                updateStyle({
                  tintColor: hex,
                  tintMode: characterStyle.tintMode === 'original' ? 'neon' : characterStyle.tintMode,
                });
              }}
              onDragStateChange={(dragging) => {
                if (!dragging) onLiveTintChange?.(null);
              }}
            />
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('pixelFacingLabel')}</span>
            <div className="bot-studio__chips" role="group" aria-label={tStudio('pixelFacingLabel')}>
              <button
                type="button"
                aria-pressed={!characterStyle.flipX}
                data-testid="pixel-studio-flip-normal"
                className={`bot-studio__chip${!characterStyle.flipX ? ' bot-studio__chip--active' : ''}`}
                disabled={saving}
                onClick={() => updateStyle({ flipX: false })}
              >
                {tStudio('pixelFacingNormal')}
              </button>
              <button
                type="button"
                aria-pressed={characterStyle.flipX}
                data-testid="pixel-studio-flip-mirrored"
                className={`bot-studio__chip${characterStyle.flipX ? ' bot-studio__chip--active' : ''}`}
                disabled={saving}
                onClick={() => updateStyle({ flipX: true })}
              >
                {tStudio('pixelFacingFlipped')}
              </button>
            </div>
          </div>

          <label className="bot-studio__section">
            <span className="bot-studio__label-row">
              <span className="bot-studio__label">{tStudio('pixelScaleLabel')}</span>
              <span className="bot-studio__value">{Math.round(characterStyle.scale * 100)}%</span>
            </span>
            <input
              type="range"
              className="bot-studio__slider"
              data-testid="pixel-studio-scale-slider"
              min={0.85}
              max={1.2}
              step={0.05}
              value={characterStyle.scale}
              disabled={saving}
              onChange={(e) => updateStyle({ scale: Number(e.currentTarget.value) })}
            />
          </label>
        </div>
      )}

      {activeTab === 'effects' && (
        <div className="bot-studio__panel" data-testid="pixel-studio-tab-effects">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{t('avatarRowAura')}</span>
            <div className="bot-studio__chips" role="group" aria-label={t('avatarRowAura')}>
              {AURAS.map((aura) => (
                <button
                  key={aura}
                  type="button"
                  aria-pressed={activeAura === aura}
                  data-testid={`pixel-studio-aura-${aura}`}
                  className={`bot-studio__chip${activeAura === aura ? ' bot-studio__chip--active' : ''}`}
                  disabled={saving}
                  onClick={() =>
                    onUpdateCharacterPatch({
                      kind: 'character',
                      character: { packId: effectivePackId, archetype: activeArchetype },
                      aura,
                    })
                  }
                >
                  {tStudio(`shapeAura_${aura}` as AgentBotStudioMessageKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('pixelAuraColorLabel')}</span>
            <div className="bot-studio__color-row" role="group" aria-label={tStudio('pixelAuraColorLabel')}>
              <button
                type="button"
                aria-pressed={!auraColor && !characterStyle.powerAccent}
                data-testid="pixel-studio-aura-color-auto"
                className={`bot-studio__chip${
                  !auraColor && !characterStyle.powerAccent ? ' bot-studio__chip--active' : ''
                }`}
                disabled={saving}
                onClick={() =>
                  onUpdateCharacterPatch({
                    kind: 'character',
                    character: { packId: effectivePackId, archetype: activeArchetype },
                    auraColor: undefined,
                    characterStyle: { ...characterStyle, powerAccent: undefined },
                  })
                }
              >
                {tStudio('pixelAuraAutoColor')}
              </button>
              {STUDIO3D_SWATCHES.map((swatch) => {
                const active = (auraColor || characterStyle.powerAccent)?.toLowerCase() === swatch.hex.toLowerCase();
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
                      onUpdateCharacterPatch({
                        kind: 'character',
                        character: { packId: effectivePackId, archetype: activeArchetype },
                        aura: activeAura === 'none' ? 'pulse' : activeAura,
                        auraColor: swatch.hex,
                        characterStyle: { ...characterStyle, powerAccent: swatch.hex },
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

      {activeTab === 'motion' && (
        <div className="bot-studio__panel" data-testid="pixel-studio-tab-motion">
          <div className="bot-studio__section">
            <span className="bot-studio__label">{tStudio('personalityLabel')}</span>
            <div
              className="bot-studio__personality-grid"
              role="group"
              aria-label={tStudio('personalityLabel')}
            >
              {STUDIO3D_PERSONALITIES.map((p) => {
                const active = personality === p;
                return (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={active}
                    data-testid={`pixel-studio-personality-${p}`}
                    className={`bot-studio__personality-card${
                      active ? ' bot-studio__personality-card--active' : ''
                    }`}
                    disabled={saving}
                    onClick={() =>
                      onUpdateCharacterPatch({
                        kind: 'character',
                        character: { packId: effectivePackId, archetype: activeArchetype },
                        personality: p,
                      })
                    }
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
