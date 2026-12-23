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

  // Stream 8 dynamic material thumbnails progressively via the single shared offscreen pool
  // (gated until the live stage completes its first paint so two WebGL contexts never race cold start)
  useEffect(() => {
    if (draggingColor) return;
    const cached = readCachedMap();
    if (cached.complete) {
      setThumbState({ key: previewBaseKey, map: cached.map });
      return;
    }
    if (Object.keys(cached.map).length > 0) {
      setThumbState((prev) => ({
        key: prev.key === previewBaseKey ? previewBaseKey : '',
        map: { ...prev.map, ...cached.map },
      }));
    }
    const controller = new AbortController();
    // Wait for the live stage to finish painting (or a bounded 360ms fallback) before warming the offscreen pool
    const delay = !stageReady ? 360 : thumbState.key === '' ? 48 : 110;
    const timer = window.setTimeout(() => {
      void renderMaterialPreviewSnapshots(config, emotion, {
        signal: controller.signal,
        onProgress: (mat, url) => {
          if (controller.signal.aborted) return;
          setThumbState((prev) => ({
            key: prev.key,
            map: { ...prev.map, [mat]: url },
          }));
        },
      }).then((map) => {
        if (!controller.signal.aborted) {
          setThumbState({ key: previewBaseKey, map });
        }
      });
    }, delay);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewBaseKey, draggingColor, stageReady]);

  const thumbs = thumbState.map;
  const thumbsReady = thumbState.key === previewBaseKey;

  return (
    <div
      className="bot-studio__panel"
      data-testid="bot-studio-tab-material"
      data-thumbs-ready={thumbsReady ? 'true' : 'false'}
    >
      <div className="bot-studio__section">
        <span className="bot-studio__label">{t('finishLabel')}</span>
        <div className="bot-studio__material-grid" role="group" aria-label={t('finishLabel')}>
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
                    <img src={thumb} alt="" aria-hidden="true" draggable={false} />
                  ) : (
                    <span className="bot-studio__material-orb" aria-hidden="true" />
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
