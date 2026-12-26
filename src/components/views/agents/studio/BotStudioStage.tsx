import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Dices, Download, RotateCcw } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import { AgentAvatar, type AvatarChoice } from '../../../AgentAvatar';
import { SelectMenu } from '../../../ui/SelectMenu';
import {
  STUDIO3D_CAMERA_PRESETS,
  STUDIO3D_EMOTIONS,
  exportStudioBot3DJson,
  parseStudioBot3DJson,
  type StudioBot3DConfig,
  type StudioBotAction,
  type StudioBotCameraPreset,
  type StudioBotEmotion,
} from '../../../agent-presence/studio3d/types';

const STAGE_ACTIONS: readonly StudioBotAction[] = [
  'hop',
  'wave',
  'spin',
  'celebrate',
  'pulse',
];

export interface BotStudioStageProps {
  effectiveId: string;
  derivedAvatar: AvatarChoice;
  config: StudioBot3DConfig;
  emotion: StudioBotEmotion;
  saving?: boolean;
  canReset: boolean;
  onEmotionChange: (emotion: StudioBotEmotion) => void;
  onRandomize: () => void;
  onImportConfig: (config: StudioBot3DConfig) => void;
  onReset: () => void;
  onStageReady?: () => void;
}

export const BotStudioStage: React.FC<BotStudioStageProps> = ({
  effectiveId,
  derivedAvatar,
  config,
  emotion,
  saving = false,
  canReset,
  onEmotionChange,
  onRandomize,
  onImportConfig,
  onReset,
  onStageReady,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const [pokeSeq, setPokeSeq] = useState(0);
  const [cameraPreset, setCameraPreset] = useState<StudioBotCameraPreset>('threeQuarter');
  const [actionRequest, setActionRequest] = useState<{
    action: StudioBotAction;
    seq: number;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const emotionRows = useMemo(
    () =>
      STUDIO3D_EMOTIONS.map((emo) => ({
        id: emo,
        title: t(`emotion_${emo}` as AgentBotStudioMessageKey),
      })),
    [t]
  );

  const triggerStageAction = (action: StudioBotAction) => {
    setActionRequest((prev) => ({ action, seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleCopyJson = async () => {
    const json = exportStudioBot3DJson(config);
    try {
      await navigator.clipboard?.writeText(json);
    } catch {
      // Clipboard API may be unavailable in headless tests
    }
    setCopiedJson(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedJson(false);
      copyTimerRef.current = null;
    }, 1800);
  };

  const handleApplyImport = () => {
    const parsed = parseStudioBot3DJson(importDraft);
    if (!parsed.ok) {
      setImportError(t('importInvalidError'));
      return;
    }
    setImportError(null);
    setImportOpen(false);
    setImportDraft('');
    onImportConfig(parsed.config);
    setPokeSeq((seq) => seq + 1);
  };

  return (
    <div className="bot-studio__stage" data-testid="bot-studio-stage">
      <div className="bot-studio__viewport">
        <div
          className="bot-studio__camera-bar"
          role="group"
          aria-label={t('cameraAria')}
          data-testid="bot-studio-camera-bar"
        >
          {STUDIO3D_CAMERA_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={cameraPreset === preset}
              data-testid={`bot-studio-camera-${preset}`}
              className={`bot-studio__mini-pill${
                cameraPreset === preset ? ' bot-studio__mini-pill--active' : ''
              }`}
              onClick={() => setCameraPreset(preset)}
            >
              {t(`camera_${preset}` as AgentBotStudioMessageKey)}
            </button>
          ))}
        </div>

        <AgentAvatar
          id={effectiveId}
          choice={{ ...derivedAvatar, kind: 'studio3d', studio3d: config }}
          size={296}
          variant="hero"
          studioRenderMode="live"
          livePriority="studio"
          cameraPreset={cameraPreset}
          actionRequest={actionRequest}
          onStudioReady={onStageReady}
          emotion={emotion}
          interactive
          allowOrbit
          triggerKey={pokeSeq}
        />
        <span className="bot-studio__stage-hint">{t('stageInteractHint')}</span>
      </div>

      <div
        className="bot-studio__action-pad"
        role="group"
        aria-label={t('actionPadAria')}
        data-testid="bot-studio-action-pad"
      >
        {STAGE_ACTIONS.map((act) => (
          <button
            key={act}
            type="button"
            data-testid={`bot-studio-action-${act}`}
            className="bot-studio__mini-pill"
            disabled={saving}
            onClick={() => triggerStageAction(act)}
          >
            {t(`action_${act}` as AgentBotStudioMessageKey)}
          </button>
        ))}
      </div>

      <div className="bot-studio__stage-row">
        <div className="bot-studio__stage-emotion">
          <SelectMenu
            variant="toolbar"
            label={t('emotionLabel')}
            value={emotion}
            rows={emotionRows}
            minWidth={176}
            disabled={saving}
            onSelect={(nextId) => onEmotionChange(nextId as StudioBotEmotion)}
          />
        </div>

        <div className="bot-studio__stage-actions">
          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="bot-studio-randomize"
            disabled={saving}
            onClick={() => {
              onRandomize();
              setPokeSeq((seq) => seq + 1);
            }}
          >
            <Dices size={13} aria-hidden="true" />
            <span>{t('randomizeBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="bot-studio-import-toggle"
            disabled={saving}
            onClick={() => {
              setImportError(null);
              setImportOpen((prev) => !prev);
            }}
          >
            <Download size={13} aria-hidden="true" />
            <span>{t('importJsonBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="bot-studio-export"
            disabled={saving}
            onClick={() => void handleCopyJson()}
          >
            <Copy size={13} aria-hidden="true" />
            <span>{t('exportJsonBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="bot-studio-reset"
            disabled={saving || !canReset}
            onClick={onReset}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {copiedJson && (
        <span className="bot-studio__copied" role="status">
          {t('copiedJsonNotice')}
        </span>
      )}

      {importOpen && (
        <div className="bot-studio__import-box" data-testid="bot-studio-import-drawer">
          <textarea
            className="ui-field bot-studio__import-area"
            aria-label={t('importJsonBtn')}
            placeholder={t('importPlaceholder')}
            value={importDraft}
            onChange={(e) => {
              setImportDraft(e.currentTarget.value);
              setImportError(null);
            }}
          />
          {importError && (
            <span className="bot-studio__import-err" role="alert">
              {importError}
            </span>
          )}
          <div className="bot-studio__stage-actions">
            <button
              type="button"
              className="primary-button action-button--row"
              data-testid="bot-studio-import-apply"
              onClick={handleApplyImport}
            >
              {t('importApplyBtn')}
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              onClick={() => {
                setImportOpen(false);
                setImportError(null);
              }}
            >
              {t('importCancelBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
