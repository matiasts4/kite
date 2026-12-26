import React, { useMemo } from 'react';
import { RotateCcw } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import {
  STUDIO3D_PACK_ARCHETYPES,
  getStudio3DCharacterPackById,
  getStudio3DPackCustomizedCount,
  isStudio3DPackArchetypeCustomized,
  resetStudio3DPackArchetypeOverride,
  resetStudio3DPackOverrides,
  resolveStudio3DPackBot,
  saveStudio3DPackArchetypeOverride,
  useStudio3DPackOverridesVersion,
  type Studio3DPackArchetype,
} from '../../../lib/pack/studio3dCharacterPacks';
import { deriveAvatarChoice } from '../../agent-presence/types';
import { BotStudioPanel } from '../agents/studio/BotStudioPanel';
import './studio3d-appearance.css';

export interface Studio3DSwarmPackEditorProps {
  packId: string;
  selectedArchetype: Studio3DPackArchetype;
  onSelectArchetype: (archetype: Studio3DPackArchetype) => void;
  onClose: () => void;
}

export const Studio3DSwarmPackEditor: React.FC<Studio3DSwarmPackEditorProps> = ({
  packId,
  selectedArchetype,
  onSelectArchetype,
  onClose,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const overridesVersion = useStudio3DPackOverridesVersion();
  const pack = getStudio3DCharacterPackById(packId);

  const activeConfig = useMemo(
    () => resolveStudio3DPackBot(packId, selectedArchetype),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [packId, selectedArchetype, overridesVersion]
  );

  if (!pack || !activeConfig) return null;

  const effectiveId = `swarm-pack:${packId}:${selectedArchetype}`;
  const derivedAvatar = deriveAvatarChoice(effectiveId, null);
  const isCurrentCustomized = isStudio3DPackArchetypeCustomized(packId, selectedArchetype);
  const customizedCount = getStudio3DPackCustomizedCount(packId);
  const activeMeta = pack.archetypes[selectedArchetype];

  return (
    <div
      className="studio3d-swarm-editor"
      data-testid="studio3d-swarm-pack-editor"
      data-pack-id={packId}
      data-archetype={selectedArchetype}
    >
      <div className="studio3d-swarm-editor__header">
        <div className="studio3d-swarm-editor__title-group">
          <span className="studio3d-swarm-editor__title">
            {pack.name} · {activeMeta.label}
          </span>
          <span className="studio3d-swarm-editor__subtitle">
            {activeMeta.subtitle}
          </span>
        </div>

        <div className="studio3d-swarm-editor__header-actions">
          {isCurrentCustomized && (
            <button
              type="button"
              className="secondary-button action-button--row"
              data-testid="studio3d-swarm-reset-char"
              onClick={() => resetStudio3DPackArchetypeOverride(packId, selectedArchetype)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{t('studio3dSwarmResetCharBtn')}</span>
            </button>
          )}
          {customizedCount > 0 && (
            <button
              type="button"
              className="secondary-button action-button--row"
              data-testid="studio3d-swarm-reset-pack"
              onClick={() => resetStudio3DPackOverrides(packId)}
            >
              <span>{t('studio3dSwarmResetPackBtn', { count: customizedCount })}</span>
            </button>
          )}
          <button
            type="button"
            className="primary-button action-button--row"
            data-testid="studio3d-swarm-editor-done"
            onClick={onClose}
          >
            {t('studio3dSwarmDoneBtn')}
          </button>
        </div>
      </div>

      <div
        className="studio3d-swarm-editor__archetypes"
        role="tablist"
        aria-label={t('studio3dSwarmEditorTitle')}
      >
        {STUDIO3D_PACK_ARCHETYPES.map((arch) => {
          const active = arch === selectedArchetype;
          const meta = pack.archetypes[arch];
          const bot = resolveStudio3DPackBot(packId, arch);
          const customized = isStudio3DPackArchetypeCustomized(packId, arch);
          return (
            <button
              key={arch}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`studio3d-swarm-arch-${arch}`}
              className={`studio3d-swarm-editor__arch-btn${
                active ? ' studio3d-swarm-editor__arch-btn--active' : ''
              }`}
              onClick={() => onSelectArchetype(arch)}
            >
              <span
                className="studio3d-swarm-editor__arch-dot"
                aria-hidden="true"
                style={{ '--editor-arch-color': bot?.color ?? '#5f6caf' } as React.CSSProperties}
              />
              <span>{meta.label}</span>
              {customized && (
                <span
                  className="studio3d-swarm-editor__arch-custom"
                  title={t('studio3dSwarmCustomizedBadge')}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      <BotStudioPanel
        effectiveId={effectiveId}
        derivedAvatar={derivedAvatar}
        config={activeConfig}
        canReset={isCurrentCustomized}
        hidePresets
        onChangeConfig={(next) =>
          saveStudio3DPackArchetypeOverride(packId, selectedArchetype, next)
        }
        onReset={() => resetStudio3DPackArchetypeOverride(packId, selectedArchetype)}
      />
    </div>
  );
};
