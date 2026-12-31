import React, { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  getStudio3DPackCustomizedCount,
  isStudio3DCharacterPack,
  useStudio3DPackOverridesVersion,
  type Studio3DPackArchetype,
} from '../../../lib/pack/studio3dCharacterPacks';
import {
  PIXELFX_BUDGET_OPTIONS,
  usePixelFxBudget,
  type PixelFxBudget,
} from '../../../lib/pixelfx/pixelFxPrefs';
import {
  STUDIO3D_QUALITY_MODES,
  setStudio3DPerfHudVisible,
  setStudio3DQualityMode,
  useStudio3DPrefs,
  type Studio3DQualityMode,
} from '../../agent-presence/studio3d/studio3dPrefs';
import { prewarmStudio3DEngine } from '../../agent-presence/studio3d/studio3dSnapshotPool';
import { Studio3DSwarmPackEditor } from './Studio3DSwarmPackEditor';
import './studio3d-appearance.css';

const PIXELFX_BUDGET_LABEL_KEYS: Record<PixelFxBudget, SettingsCustomizationMessageKey> = {
  balanced: 'pixelFxBudgetBalanced',
  eco: 'pixelFxBudgetEco',
  off: 'pixelFxBudgetOff',
};

const STUDIO3D_QUALITY_LABEL_KEYS: Record<Studio3DQualityMode, SettingsCustomizationMessageKey> = {
  off: 'studio3dQualityOff',
  auto: 'studio3dQualityAuto',
  balanced: 'studio3dQualityBalanced',
  eco: 'studio3dQualityEco',
};

export interface Studio3DAppearanceControlsProps {
  packPresetId: string;
  selectedArchetype: Studio3DPackArchetype;
  editorOpen: boolean;
  onToggleEditor: (open: boolean) => void;
}

export const Studio3DAppearanceControls: React.FC<Studio3DAppearanceControlsProps> = ({
  packPresetId,
  selectedArchetype,
  editorOpen,
  onToggleEditor,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const [pixelFxBudget, setPixelFxBudget] = usePixelFxBudget();
  const studioPrefs = useStudio3DPrefs();
  const [editingArchetype, setEditingArchetype] =
    useState<Studio3DPackArchetype>(selectedArchetype);
  useStudio3DPackOverridesVersion();

  useEffect(() => {
    if (!editorOpen) {
      setEditingArchetype(selectedArchetype);
    }
  }, [editorOpen, selectedArchetype]);

  const isStudio3D = isStudio3DCharacterPack(packPresetId);

  useEffect(() => {
    if (isStudio3D) {
      prewarmStudio3DEngine();
    }
  }, [isStudio3D]);

  if (!isStudio3D) {
    return (
      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">{t('pixelFxBudgetTitle')}</h3>
          <p>{t('pixelFxBudgetDesc')}</p>
        </div>
        <div
          aria-label={t('pixelFxBudgetAria')}
          className="customizations-lab__states"
          data-testid="customizations-pixelfx-budget-toggle"
          role="group"
        >
          {PIXELFX_BUDGET_OPTIONS.map((budgetId) => (
            <button
              key={budgetId}
              aria-pressed={pixelFxBudget === budgetId}
              className="customizations-lab__state-pill"
              data-testid={`customizations-pixelfx-budget-${budgetId}`}
              onClick={() => setPixelFxBudget(budgetId)}
              type="button"
            >
              {t(PIXELFX_BUDGET_LABEL_KEYS[budgetId])}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const customizedCount = getStudio3DPackCustomizedCount(packPresetId);

  return (
    <>
      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">{t('studio3dQualityTitle')}</h3>
          <p>{t('studio3dQualityDesc')}</p>
        </div>
        <div
          aria-label={t('studio3dQualityAria')}
          className="customizations-lab__states"
          data-testid="customizations-studio3d-quality-toggle"
          role="group"
        >
          {STUDIO3D_QUALITY_MODES.map((modeId) => (
            <button
              key={modeId}
              aria-pressed={studioPrefs.qualityMode === modeId}
              className="customizations-lab__state-pill"
              data-testid={`customizations-studio3d-quality-${modeId}`}
              onClick={() => setStudio3DQualityMode(modeId)}
              type="button"
            >
              {t(STUDIO3D_QUALITY_LABEL_KEYS[modeId])}
            </button>
          ))}
        </div>
      </div>

      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">{t('studio3dHudTitle')}</h3>
          <p>{t('studio3dHudDesc')}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={studioPrefs.perfHudVisible}
          aria-label={t('studio3dHudTitle')}
          className={`ui-switch ${studioPrefs.perfHudVisible ? 'ui-switch--on' : ''}`}
          data-testid="customizations-studio3d-hud-toggle"
          onClick={() => setStudio3DPerfHudVisible(!studioPrefs.perfHudVisible)}
        />
      </div>

      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">
            {t('studio3dSwarmEditorTitle')}
            {customizedCount > 0 && (
              <span className="studio3d-appearance__badge">
                {t('studio3dSwarmCustomizedCount', { count: customizedCount })}
              </span>
            )}
          </h3>
          <p>{t('studio3dSwarmEditorDesc')}</p>
        </div>
        <div className="studio3d-appearance__actions">
          <button
            type="button"
            className="secondary-button action-button--row"
            aria-expanded={editorOpen}
            data-testid="customizations-studio3d-edit-pack"
            onClick={() => onToggleEditor(!editorOpen)}
          >
            <Palette size={13} aria-hidden="true" />
            <span>{editorOpen ? t('studio3dSwarmDoneBtn') : t('studio3dSwarmEditBtn')}</span>
          </button>
        </div>
      </div>

      {editorOpen && (
        <Studio3DSwarmPackEditor
          packId={packPresetId}
          selectedArchetype={editingArchetype}
          onSelectArchetype={setEditingArchetype}
          onClose={() => onToggleEditor(false)}
        />
      )}
    </>
  );
};
