import React, { useEffect, useState } from 'react';
import { useMessages } from '../../../../lib/i18n';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import {
  MATERIAL_PREVIEW_THUMB_SIZE,
  buildSnapshotCacheKey,
  getCachedStudio3DSnapshot,
  renderMaterialPreviewSnapshots,
  resolveSnapshotBucket,
} from '../../../agent-presence/studio3d/studio3dSnapshotPool';
import {
  STUDIO3D_FEATURE_INKS,
  STUDIO3D_MATERIALS,
  serializeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotEmotion,
  type StudioBotMaterial,
} from '../../../agent-presence/studio3d/types';
import { BotStudioColorPicker } from './BotStudioColorPicker';

export interface BotStudioMaterialTabProps {
  config: StudioBot3DConfig;
  emotion: StudioBotEmotion;
  saving?: boolean;
  stageReady?: boolean;
  onChange: (next: StudioBot3DConfig) => void;
  onLiveColorChange?: (nextHex: string | null) => void;
}

export const BotStudioMaterialTab: React.FC<BotStudioMaterialTabProps> = ({
  config,
  emotion,
  saving = false,
  stageReady = true,
  onChange,
  onLiveColorChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const [draggingColor, setDraggingColor] = useState(false);
  const previewBaseKey = `${serializeStudioBot3DConfig({ ...config, material: 'plastic' })}::${emotion}`;

  const readCachedMap = () => {
    const bucket = resolveSnapshotBucket(MATERIAL_PREVIEW_THUMB_SIZE);
    const cached: Partial<Record<StudioBotMaterial, string>> = {};
    let hits = 0;
    for (const mat of STUDIO3D_MATERIALS) {
      const url = getCachedStudio3DSnapshot(
        buildSnapshotCacheKey({ ...config, material: mat }, bucket, emotion)
      );
      if (url) {
        cached[mat] = url;
        hits += 1;
      }
    }
    return { map: cached, complete: hits === STUDIO3D_MATERIALS.length };
  };

  const [thumbState, setThumbState] = useState<{
    key: string;
    map: Partial<Record<StudioBotMaterial, string>>;
  }>(() => {
    const initial = readCachedMap();
    return { key: initial.complete ? previewBaseKey : '', map: initial.map };
  });

  // Render all 8 material finishes in a single shared-rig batch and commit atomically
  // so tiles never pop/blink in one-by-one from flat ovals.
  useEffect(() => {
    if (draggingColor) return;
    const cached = readCachedMap();
    if (cached.complete) {
      setThumbState({ key: previewBaseKey, map: cached.map });
      return;
    }

    const controller = new AbortController();
    const delay = !stageReady ? 90 : thumbState.key === '' ? 0 : 48;
    const runBatch = () => {
      void renderMaterialPreviewSnapshots(config, emotion, {
        signal: controller.signal,
      }).then((map) => {
        if (!controller.signal.aborted && Object.keys(map).length > 0) {
          setThumbState({ key: previewBaseKey, map });
        }
      });
    };

    if (delay === 0) {
      runBatch();
      return () => {
        controller.abort();
      };
    }

    const timer = window.setTimeout(runBatch, delay);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewBaseKey, draggingColor, stageReady]);

  const thumbs = thumbState.map;
  const thumbsReady = thumbState.key === previewBaseKey;
  const hasAnyThumb = Object.keys(thumbs).length > 0;

  return (
    <div
      className="bot-studio__panel"
      data-testid="bot-studio-tab-material"
      data-thumbs-ready={thumbsReady ? 'true' : 'false'}
    >
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('finishLabel')}</span>
        <div
          className={`bot-studio__material-grid${
            hasAnyThumb && !thumbsReady ? ' bot-studio__material-grid--updating' : ''
          }`}
          role="group"
          aria-label={t('finishLabel')}
        >
          {STUDIO3D_MATERIALS.map((mat) => {
            const active = config.material === mat;
            const thumb = thumbs[mat];
            return (
              <button
                key={mat}
                type="button"
                aria-pressed={active}
                data-testid={`bot-studio-material-${mat}`}
                className={`bot-studio__material-card${
                  active ? ' bot-studio__material-card--active' : ''
                }`}
                disabled={saving}
                onClick={() => onChange({ ...config, material: mat })}
              >
                <span
                  className="bot-studio__material-thumb"
                  style={{ '--bs-mat-color': config.color } as React.CSSProperties}
                >
                  {thumb ? (
                    <img
                      src={thumb}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      className="bot-studio__material-thumb-img"
                    />
                  ) : (
                    <span className="bot-studio__material-skeleton" aria-hidden="true" />
                  )}
                </span>
                <span>{t(`material_${mat}` as AgentBotStudioMessageKey)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('bodyColorLabel')}</span>
        <BotStudioColorPicker
          value={config.color}
          disabled={saving}
          onLiveChange={(nextHex) => onLiveColorChange?.(nextHex)}
          onChange={(nextHex) => {
            onLiveColorChange?.(null);
            onChange({ ...config, color: nextHex });
          }}
          onDragStateChange={(dragging) => {
            setDraggingColor(dragging);
            if (!dragging) {
              onLiveColorChange?.(null);
            }
          }}
        />
      </div>

      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('featureInkLabel')}</span>
        <div className="bot-studio__chips" role="group" aria-label={t('featureInkLabel')}>
          {STUDIO3D_FEATURE_INKS.map((ink) => {
            const active = config.featureInk === ink;
            return (
              <button
                key={ink}
                type="button"
                aria-pressed={active}
                data-testid={`bot-studio-ink-${ink}`}
                className={`bot-studio__chip${active ? ' bot-studio__chip--active' : ''}`}
                disabled={saving}
                onClick={() => onChange({ ...config, featureInk: ink })}
              >
                {t(`ink_${ink}` as AgentBotStudioMessageKey)}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
