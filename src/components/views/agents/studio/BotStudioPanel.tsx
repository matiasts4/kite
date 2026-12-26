import React, { useMemo, useState } from 'react';
import { Eye, Palette, Smile, Sparkles, Wand2 } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import type { AvatarChoice } from '../../../AgentAvatar';
import {
  randomizeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from '../../../agent-presence/studio3d/types';
import { BotStudioMaterialTab } from './BotStudioMaterialTab';
import { BotStudioPresetsBar } from './BotStudioPresetsBar';
import { BotStudioStage } from './BotStudioStage';
import {
  BotStudioAccessoriesTab,
  BotStudioEyesTab,
  BotStudioFaceTab,
  BotStudioPersonalityTab,
} from './BotStudioTabs';
import './bot-studio.css';

export type BotStudioTabId =
  | 'eyes'
  | 'face'
  | 'material'
  | 'accessories'
  | 'personality';

export interface BotStudioPanelProps {
  effectiveId: string;
  derivedAvatar: AvatarChoice;
  config: StudioBot3DConfig;
  saving?: boolean;
  canReset: boolean;
  hidePresets?: boolean;
  onChangeConfig: (next: StudioBot3DConfig) => void;
  onReset: () => void;
}

export const BotStudioPanel: React.FC<BotStudioPanelProps> = ({
  effectiveId,
  derivedAvatar,
  config,
  saving = false,
  canReset,
  hidePresets = false,
  onChangeConfig,
  onReset,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const [activeTab, setActiveTab] = useState<BotStudioTabId>('material');
  const [previewEmotion, setPreviewEmotion] = useState<StudioBotEmotion>('neutral');
  const [liveDragColor, setLiveDragColor] = useState<string | null>(null);
  const [stageReady, setStageReady] = useState<boolean>(false);

  const stageConfig = useMemo<StudioBot3DConfig>(
    () => (liveDragColor ? { ...config, color: liveDragColor } : config),
    [config, liveDragColor]
  );

  const tabs: ReadonlyArray<{
    id: BotStudioTabId;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'eyes', label: t('tabEyes'), icon: <Eye size={14} aria-hidden="true" /> },
    { id: 'face', label: t('tabFace'), icon: <Smile size={14} aria-hidden="true" /> },
    { id: 'material', label: t('tabMaterial'), icon: <Palette size={14} aria-hidden="true" /> },
    { id: 'accessories', label: t('tabAccessories'), icon: <Wand2 size={14} aria-hidden="true" /> },
    { id: 'personality', label: t('tabPersonality'), icon: <Sparkles size={14} aria-hidden="true" /> },
  ];

  return (
    <div className="bot-studio" data-testid="agent-avatar-studio3d">
      <div className="bot-studio__controls">
        {!hidePresets && (
          <BotStudioPresetsBar
            currentConfig={stageConfig}
            disabled={saving}
            onSelectPreset={(preset) => {
              setLiveDragColor(null);
              onChangeConfig(preset);
            }}
          />
        )}

        <div
          className="bot-studio__tabs"
          role="tablist"
          aria-label={t('tabsAria')}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`bot-studio-nav-${tab.id}`}
                className={`bot-studio__tab${active ? ' bot-studio__tab--active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {activeTab === 'eyes' && (
          <BotStudioEyesTab config={config} saving={saving} onChange={onChangeConfig} />
        )}
        {activeTab === 'face' && (
          <BotStudioFaceTab config={config} saving={saving} onChange={onChangeConfig} />
        )}
        {activeTab === 'material' && (
          <BotStudioMaterialTab
            config={stageConfig}
            emotion={previewEmotion}
            saving={saving}
            stageReady={stageReady}
            onChange={onChangeConfig}
            onLiveColorChange={setLiveDragColor}
          />
        )}
        {activeTab === 'accessories' && (
          <BotStudioAccessoriesTab config={config} saving={saving} onChange={onChangeConfig} />
        )}
        {activeTab === 'personality' && (
          <BotStudioPersonalityTab config={config} saving={saving} onChange={onChangeConfig} />
        )}
      </div>

      <BotStudioStage
        effectiveId={effectiveId}
        derivedAvatar={derivedAvatar}
        config={stageConfig}
        emotion={previewEmotion}
        saving={saving}
        canReset={canReset}
        onEmotionChange={setPreviewEmotion}
        onRandomize={() => onChangeConfig(randomizeStudioBot3DConfig(config))}
        onImportConfig={onChangeConfig}
        onReset={onReset}
        onStageReady={() => setStageReady(true)}
      />
    </div>
  );
};
