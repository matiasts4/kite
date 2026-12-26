import React, { useMemo } from 'react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import {
  STUDIO3D_BUILT_IN_PACK,
  STUDIO3D_PACK_ARCHETYPES,
} from '../../../../lib/pack/studio3dCharacterPacks';
import {
  serializeStudioBot3DConfig,
  type StudioBot3DConfig,
} from '../../../agent-presence/studio3d/types';

export interface BotStudioPresetsBarProps {
  currentConfig: StudioBot3DConfig;
  disabled?: boolean;
  onSelectPreset: (preset: StudioBot3DConfig) => void;
}

export const BotStudioPresetsBar: React.FC<BotStudioPresetsBarProps> = ({
  currentConfig,
  disabled = false,
  onSelectPreset,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const currentKey = useMemo(
    () => serializeStudioBot3DConfig(currentConfig),
    [currentConfig]
  );

  const presets = useMemo(
    () =>
      STUDIO3D_PACK_ARCHETYPES.map((arch) => ({
        id: arch,
        label: STUDIO3D_BUILT_IN_PACK.archetypes[arch].label,
        config: STUDIO3D_BUILT_IN_PACK.bots[arch],
        key: serializeStudioBot3DConfig(STUDIO3D_BUILT_IN_PACK.bots[arch]),
      })),
    []
  );

  return (
    <div className="bot-studio__presets" data-testid="bot-studio-presets">
      <span className="bot-studio__label">{t('presetsLabel')}</span>
      <div
        className="bot-studio__preset-row"
        role="group"
        aria-label={t('presetsAria')}
      >
        {presets.map((item) => {
          const active = item.key === currentKey;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              data-testid={`bot-studio-preset-${item.id}`}
              className={`bot-studio__preset-chip${
                active ? ' bot-studio__preset-chip--active' : ''
              }`}
              disabled={disabled}
              onClick={() => onSelectPreset({ ...item.config })}
            >
              <span
                className="bot-studio__preset-dot"
                aria-hidden="true"
                style={{ '--bs-preset-color': item.config.color } as React.CSSProperties}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
