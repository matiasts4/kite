import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Copy, Dices, Download, RotateCcw } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import { AgentAvatar, type AvatarChoice } from '../../../AgentAvatar';
import { SelectMenu } from '../../../ui/SelectMenu';
import {
  STUDIO3D_EMOTIONS,
  exportStudioBot3DJson,
  parseStudioBot3DJson,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from '../../../agent-presence/studio3d/types';
import {
  getStudio3DMetrics,
  subscribeStudio3DMetrics,
} from '../../../agent-presence/studio3d/studio3dTelemetry';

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
  const metrics = useSyncExternalStore(subscribeStudio3DMetrics, getStudio3DMetrics);
  const [pokeSeq, setPokeSeq] = useState(0);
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

  const cacheKb = Math.round(metrics.cachedSnapshotBytes / 1024);
  const telemetryText =
    metrics.webglAvailable === false
      ? t('telemetryFallback')
      : metrics.jsHeapMb !== null
        ? t('telemetrySummaryWithHeap', {
            contexts: metrics.activeWebGLContexts,
            fps: metrics.avgFps || 60,
            cacheKb,
            heapMb: metrics.jsHeapMb,
          })
        : t('telemetrySummary', {
            contexts: metrics.activeWebGLContexts,
            fps: metrics.avgFps || 60,
            cacheKb,
          });

  return (
    <div className="bot-studio__stage" data-testid="bot-studio-stage">
      <div className="bot-studio__viewport">
        <AgentAvatar
          id={effectiveId}
          choice={{ ...derivedAvatar, kind: 'studio3d', studio3d: config }}
          size={296}
          variant="hero"
          studioRenderMode="live"
          onStudioReady={onStageReady}
          emotion={emotion}
          interactive
          allowOrbit
          triggerKey={pokeSeq}
        />
        <span className="bot-studio__stage-hint">{t('stageInteractHint')}</span>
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

      <div
        className="bot-studio__telemetry"
        aria-label={t('telemetryAria')}
        data-testid="bot-studio-telemetry"
      >
        {telemetryText}
      </div>
    </div>
  );
};
