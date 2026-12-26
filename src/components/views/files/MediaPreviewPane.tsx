import React, { useEffect, useState } from 'react';
import type { FilesMediaKind } from '../../../types';
import {
  ExternalLinkIcon,
  FileTextIcon,
  FileVideoIcon,
  FolderSearchIcon,
  GridIcon,
  MaximizeIcon,
  MusicIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './FileIcons';
import { CsvTableViewer, type CsvTableViewerProps } from '../../editor-pro/CsvTableViewer';
import {
  ImageDiffViewer,
  type ImageDiffMode,
  type ImageDiffViewerProps,
} from '../../editor-pro/ImageDiffViewer';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import { FilePathCopyTrigger } from './FilePathCopyTrigger';
import '../files.css';

export { CsvTableViewer, ImageDiffViewer };
export type { CsvTableViewerProps, ImageDiffMode, ImageDiffViewerProps };

export function isDelimitedTableFile(nameOrPath: string, mime?: string): boolean {
  if (/\.(?:csv|tsv)$/i.test(nameOrPath.trim())) return true;
  if (!mime) return false;
  const normalized = mime.split(';')[0].trim().toLowerCase();
  return normalized === 'text/csv' || normalized === 'text/tab-separated-values';
}

export interface MediaTelemetry {
  width?: number;
  height?: number;
  duration?: number;
}

export interface MediaSourceInfo {
  kind: FilesMediaKind;
  mime: string;
  src: string;
  byteSize?: number;
}

export const IMAGE_ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 300, 400] as const;

export function formatByteSize(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export function formatMediaFormatLabel(name: string, mime: string, kind: FilesMediaKind): string {
  const ext = name.includes('.') ? name.split('.').pop()?.toUpperCase() : '';
  if (ext && ext.length <= 6) {
    return ext === 'JPEG' ? 'JPG' : ext;
  }
  if (kind === 'pdf') return 'PDF';
  const subtype = mime.split('/')[1]?.replace('+xml', '').replace(/^x-/, '').toUpperCase();
  return subtype || kind.toUpperCase();
}

export interface MediaPreviewPaneProps {
  name: string;
  relativePath: string;
  media: MediaSourceInfo;
  revealTitle: string;
  onTelemetryChange?: (telemetry: MediaTelemetry) => void;
  onRevealInExplorer?: (relativePath: string) => void;
  onOpenInDefaultApp?: (relativePath: string) => void;
  /** Optional raw CSV/TSV text content rendered with CsvTableViewer. */
  textContent?: string | null;
  /** Optional previous image source for side-by-side / swipe / onion-skin diff comparison. */
  compareBeforeSrc?: string | null;
  compareBeforeLabel?: string;
  compareAfterLabel?: string;
}

export const MediaPreviewPane: React.FC<MediaPreviewPaneProps> = ({
  name,
  relativePath,
  media,
  revealTitle,
  onTelemetryChange,
  onRevealInExplorer,
  onOpenInDefaultApp,
  textContent = null,
  compareBeforeSrc = null,
  compareBeforeLabel = 'Before',
  compareAfterLabel = 'After',
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const [decodeError, setDecodeError] = useState<boolean>(false);
  const [telemetry, setTelemetry] = useState<MediaTelemetry>({});
  const [zoomMode, setZoomMode] = useState<'fit' | number>('fit');
  const [showCheckerboard, setShowCheckerboard] = useState<boolean>(false);
  const [showImageDiff, setShowImageDiff] = useState<boolean>(Boolean(compareBeforeSrc));

  useEffect(() => {
    setDecodeError(false);
    setTelemetry({});
    setZoomMode('fit');
  }, [media.src, media.kind]);

  useEffect(() => {
    setShowImageDiff(Boolean(compareBeforeSrc));
  }, [compareBeforeSrc, media.src]);

  const formatLabel = formatMediaFormatLabel(name, media.mime, media.kind);
  const sizeLabel = formatByteSize(media.byteSize);
  const durationLabel = formatDuration(telemetry.duration);
  const resolutionLabel =
    telemetry.width && telemetry.height ? `${telemetry.width}×${telemetry.height}` : '';

  const reportTelemetry = (next: MediaTelemetry) => {
    setTelemetry(next);
    onTelemetryChange?.(next);
  };

  if (typeof textContent === 'string' && isDelimitedTableFile(relativePath || name, media.mime)) {
    return (
      <div className="files-media-surface files-media-surface--table" data-testid="files-csv-preview">
        <CsvTableViewer content={textContent} filePath={relativePath || name} />
      </div>
    );
  }

  if (decodeError) {
    return (
      <div className="files-unsupported-surface" data-testid="files-media-fallback">
        <div className="files-unsupported-card">
          <div className="files-unsupported-icon-wrap">
            {media.kind === 'video' ? (
              <FileVideoIcon size={40} />
            ) : media.kind === 'audio' ? (
              <MusicIcon size={40} />
            ) : (
              <FileTextIcon size={40} />
            )}
          </div>
          <h3 className="files-unsupported-title">{name}</h3>
          <FilePathCopyTrigger
            path={relativePath}
            className="files-unsupported-path"
            onRevealInExplorer={onRevealInExplorer}
          />
          <p className="files-unsupported-desc">
            {t('mediaCodecErrorDesc', { format: formatLabel })}
          </p>
          <div className="files-unsupported-actions">
            {onOpenInDefaultApp && (
              <button
                type="button"
                onClick={() => onOpenInDefaultApp(relativePath)}
                className="files-unsupported-btn primary-button"
                title={t('openWithSystemDefaultApp')}
              >
                <ExternalLinkIcon size={14} />
                <span>{t('openInDefaultApp')}</span>
              </button>
            )}
            {onRevealInExplorer && (
              <button
                type="button"
                onClick={() => onRevealInExplorer(relativePath)}
                className="files-unsupported-btn chrome-button"
                title={revealTitle}
              >
                <FolderSearchIcon size={14} />
                <span>{revealTitle}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (media.kind === 'video') {
    return (
      <div className="files-media-surface files-media-surface--video" data-testid="files-video-preview">
        <div className="files-video-stage">
          <video
            key={media.src}
            src={media.src}
            controls
            playsInline
            preload="metadata"
            className="files-preview-video"
            aria-label={t('videoPreviewAria', { name })}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              reportTelemetry({
                width: el.videoWidth || undefined,
                height: el.videoHeight || undefined,
                duration: Number.isFinite(el.duration) ? el.duration : undefined,
              });
            }}
            onError={() => setDecodeError(true)}
          />
        </div>
        <div className="files-media-caption">
          <span className="files-media-pill">{formatLabel}</span>
          {resolutionLabel && <span className="files-media-pill">{resolutionLabel}</span>}
          {durationLabel && <span className="files-media-pill">{durationLabel}</span>}
          {sizeLabel && <span className="files-media-pill">{sizeLabel}</span>}
        </div>
      </div>
    );
  }

  if (media.kind === 'audio') {
    return (
      <div className="files-media-surface files-media-surface--audio" data-testid="files-audio-preview">
        <div className="files-audio-card">
          <div className="files-audio-artwork" aria-hidden="true">
            <MusicIcon size={34} />
          </div>
          <h3 className="files-audio-title">{name}</h3>
          <FilePathCopyTrigger
            path={relativePath}
            className="files-audio-path"
            onRevealInExplorer={onRevealInExplorer}
          />
          <div className="files-media-caption">
            <span className="files-media-pill">{formatLabel}</span>
            {durationLabel && <span className="files-media-pill">{durationLabel}</span>}
            {sizeLabel && <span className="files-media-pill">{sizeLabel}</span>}
          </div>
          <audio
            key={media.src}
            src={media.src}
            controls
            preload="metadata"
            className="files-preview-audio"
            aria-label={t('audioPlayerAria', { name })}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              reportTelemetry({
                duration: Number.isFinite(el.duration) ? el.duration : undefined,
              });
            }}
            onError={() => setDecodeError(true)}
          />
        </div>
      </div>
    );
  }

  if (media.kind === 'image') {
    if (compareBeforeSrc && showImageDiff) {
      return (
        <div
          className="files-media-surface files-media-surface--image"
          data-testid="files-image-diff-preview"
        >
          <ImageDiffViewer
            beforeSrc={compareBeforeSrc}
            afterSrc={media.src}
            beforeLabel={compareBeforeLabel}
            afterLabel={compareAfterLabel}
            alt={name}
          />
          <div className="files-image-controls" role="toolbar" aria-label={t('imageViewControlsAria')}>
            <button
              type="button"
              className="files-image-ctrl-btn files-image-ctrl-btn--label active"
              onClick={() => setShowImageDiff(false)}
              aria-pressed={true}
            >
              <span>Single view</span>
            </button>
          </div>
        </div>
      );
    }

    const currentPercent = zoomMode === 'fit' ? 100 : zoomMode;

    const handleZoomOut = () => {
      const idx = IMAGE_ZOOM_STEPS.findIndex((step) => step >= currentPercent);
      const nextIdx = Math.max(0, (idx === -1 ? IMAGE_ZOOM_STEPS.length : idx) - 1);
      setZoomMode(IMAGE_ZOOM_STEPS[nextIdx]);
    };

    const handleZoomIn = () => {
      const next = IMAGE_ZOOM_STEPS.find((step) => step > currentPercent);
      setZoomMode(next ?? IMAGE_ZOOM_STEPS[IMAGE_ZOOM_STEPS.length - 1]);
    };

    const handleImageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY < 0) {
        handleZoomIn();
      } else {
        handleZoomOut();
      }
    };

    const scaledStyle: React.CSSProperties | undefined =
      zoomMode === 'fit'
        ? undefined
        : telemetry.width
        ? { width: `${Math.max(16, Math.round((telemetry.width * zoomMode) / 100))}px` }
        : { transform: `scale(${zoomMode / 100})` };

    return (
      <div
        className={`files-media-surface files-media-surface--image${
          showCheckerboard ? ' files-media-surface--checker' : ''
        }`}
        data-testid="files-image-preview"
        onWheel={handleImageWheel}
      >
        <div
          className={`files-image-scroll${zoomMode === 'fit' ? ' files-image-scroll--fit' : ''}`}
        >
          <img
            src={media.src}
            alt={name}
            className={`files-preview-image${
              zoomMode === 'fit' ? ' files-preview-image--fit' : ' files-preview-image--zoomed'
            }`}
            style={scaledStyle}
            onLoad={(e) => {
              const el = e.currentTarget;
              if (el.naturalWidth && el.naturalHeight) {
                reportTelemetry({ width: el.naturalWidth, height: el.naturalHeight });
              }
            }}
            onDoubleClick={() => setZoomMode((prev) => (prev === 'fit' ? 100 : 'fit'))}
            onError={() => setDecodeError(true)}
          />
        </div>

        <div className="files-image-controls" role="toolbar" aria-label={t('imageViewControlsAria')}>
          <button
            type="button"
            className="files-image-ctrl-btn"
            onClick={handleZoomOut}
            disabled={zoomMode !== 'fit' && zoomMode <= IMAGE_ZOOM_STEPS[0]}
            aria-label={t('zoomOut')}
            title={t('zoomOut')}
          >
            <ZoomOutIcon size={12} />
          </button>
          <button
            type="button"
            className={`files-image-ctrl-btn files-image-ctrl-btn--label${
              zoomMode === 100 ? ' active' : ''
            }`}
            onClick={() => setZoomMode(100)}
            aria-label={t('actualSize100Aria')}
            title={t('actualSize100Title')}
          >
            <span>{zoomMode === 'fit' ? t('fitLabel') : `${zoomMode}%`}</span>
          </button>
          <button
            type="button"
            className="files-image-ctrl-btn"
            onClick={handleZoomIn}
            disabled={zoomMode !== 'fit' && zoomMode >= IMAGE_ZOOM_STEPS[IMAGE_ZOOM_STEPS.length - 1]}
            aria-label={t('zoomIn')}
            title={t('zoomIn')}
          >
            <ZoomInIcon size={12} />
          </button>
          <span className="files-image-ctrl-sep" aria-hidden="true" />
          <button
            type="button"
            className={`files-image-ctrl-btn${zoomMode === 'fit' ? ' active' : ''}`}
            onClick={() => setZoomMode('fit')}
            aria-label={t('fitImageToPane')}
            aria-pressed={zoomMode === 'fit'}
            title={t('fitToPane')}
          >
            <MaximizeIcon size={12} />
          </button>
          <button
            type="button"
            className={`files-image-ctrl-btn${showCheckerboard ? ' active' : ''}`}
            onClick={() => setShowCheckerboard((prev) => !prev)}
            aria-label={t('toggleTransparencyGrid')}
            aria-pressed={showCheckerboard}
            title={t('toggleTransparencyCheckerboard')}
          >
            <GridIcon size={12} />
          </button>
          {compareBeforeSrc && (
            <>
              <span className="files-image-ctrl-sep" aria-hidden="true" />
              <button
                type="button"
                className="files-image-ctrl-btn files-image-ctrl-btn--label"
                onClick={() => setShowImageDiff(true)}
                aria-pressed={false}
              >
                <span>Compare</span>
              </button>
            </>
          )}
          {(resolutionLabel || sizeLabel) && (
            <>
              <span className="files-image-ctrl-sep files-image-ctrl-sep--meta" aria-hidden="true" />
              <span className="files-image-ctrl-meta">
                {[resolutionLabel, sizeLabel].filter(Boolean).join(' · ')}
              </span>
            </>
          )}
        </div>
      </div>
    );
  }

  if (media.kind === 'pdf') {
    return (
      <div className="files-binary-preview" data-testid="files-pdf-preview">
        <iframe src={media.src} title={name} className="files-preview-pdf" />
      </div>
    );
  }

  return (
    <div className="files-binary-preview">
      <div className="files-preview-generic">
        <FileTextIcon size={48} className="files-empty-icon" />
        <p>{t('previewAvailableMime', { mime: media.mime })}</p>
      </div>
    </div>
  );
};
