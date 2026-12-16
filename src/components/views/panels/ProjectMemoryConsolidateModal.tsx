import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Layers, ShieldCheck } from 'lucide-react';
import {
  consolidateProjectMemoryObservations,
  type ProjectMemoryConsolidateResultDto,
  type ProjectMemoryObservationDto,
  type ProjectMemoryScope,
} from '../../../lib/ipc/projectMemory';
import {
  buildConsolidationSeed,
  extractErrorMessage,
} from '../../../lib/panels/projectRoadmapData';
import { Icon } from '../../ui/Icon';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

export interface ProjectMemoryConsolidateModalProps {
  cwd?: string | null;
  scope?: ProjectMemoryScope | null;
  selectedObservations: ProjectMemoryObservationDto[];
  onConsolidated: (result: ProjectMemoryConsolidateResultDto) => Promise<void>;
  onClose: () => void;
}

export const ProjectMemoryConsolidateModal: React.FC<ProjectMemoryConsolidateModalProps> = ({
  cwd,
  scope,
  selectedObservations,
  onConsolidated,
  onClose,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const seed = useMemo(() => buildConsolidationSeed(selectedObservations), [selectedObservations]);
  const [title, setTitle] = useState(seed.title);
  const [content, setContent] = useState(seed.content);
  const [preview, setPreview] = useState<ProjectMemoryConsolidateResultDto | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sourceIds = useMemo(
    () =>
      selectedObservations
        .map((obs) => Number(obs.id))
        .filter((id) => Number.isFinite(id) && id > 0),
    [selectedObservations]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !confirming) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirming, onClose]);

  const handlePreview = async () => {
    if (!title.trim() || !content.trim()) {
      setError(t('pmConsolidateValidationError'));
      return;
    }
    setPreviewing(true);
    setError(null);
    try {
      const res = await consolidateProjectMemoryObservations({
        cwd,
        sourceIds,
        title: title.trim(),
        content: content.trim(),
        obsType: seed.obsType,
        topicKey: seed.topicKey,
        scope: scope ?? 'project',
        confirm: false,
      });
      setPreview(res);
    } catch (err) {
      console.warn('[ProjectMemoryConsolidateModal] Failed to preview consolidation:', err);
      setError(extractErrorMessage(err, t('pmConsolidateError')));
    } finally {
      setPreviewing(false);
    }
  };

  const handleConfirm = async () => {
    if (!preview || !preview.fingerprint) return;
    setConfirming(true);
    setError(null);
    try {
      const res = await consolidateProjectMemoryObservations({
        cwd,
        sourceIds,
        title: title.trim(),
        content: content.trim(),
        obsType: seed.obsType,
        topicKey: seed.topicKey,
        scope: scope ?? 'project',
        confirm: true,
        fingerprint: preview.fingerprint,
      });
      if (res.driftDetected || !res.applied) {
        setPreview(res);
        setError(res.message || t('pmConsolidateDriftWarning'));
        return;
      }
      await onConsolidated(res);
    } catch (err) {
      console.warn('[ProjectMemoryConsolidateModal] Failed to confirm consolidation:', err);
      setError(extractErrorMessage(err, t('pmConsolidateError')));
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div
      className="pm-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !confirming) {
          onClose();
        }
      }}
    >
      <div
        className="pm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pm-consolidate-modal-title"
        data-testid="pm-consolidate-modal"
      >
        <div className="pm-modal__header">
          <div className="pm-modal__heading">
            <Icon icon={Layers} size="xs" />
            <h3 id="pm-consolidate-modal-title" className="pm-modal__title">
              {t('pmConsolidateTitle')}
            </h3>
          </div>
          <button
            type="button"
            className="prm-panel__icon-btn"
            onClick={onClose}
            disabled={confirming}
            aria-label={t('commonClose')}
          >
            <Icon name="close" size="xs" />
          </button>
        </div>

        <p className="pm-modal__subtitle">
          {t('pmConsolidateSubtitle', { count: sourceIds.length })}
        </p>

        <div className="pm-modal__body">
          <div className="pm-modal__field">
            <label htmlFor="pm-consolidate-title" className="prm-detail-block__label">
              {t('pmConsolidateTitleLabel')}
            </label>
            <input
              id="pm-consolidate-title"
              type="text"
              className="pm-text-input pm-text-input--md"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setPreview(null);
              }}
              placeholder={t('pmConsolidateTitlePlaceholder')}
            />
          </div>

          <div className="pm-modal__field">
            <label htmlFor="pm-consolidate-content" className="prm-detail-block__label">
              {t('pmConsolidateContentLabel')}
            </label>
            <textarea
              id="pm-consolidate-content"
              className="pm-modal__textarea"
              rows={5}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                setPreview(null);
              }}
              placeholder={t('pmConsolidateContentPlaceholder')}
            />
          </div>

          <div className="pm-modal__sources">
            <span className="prm-detail-block__label">
              {t('pmConsolidateSourcesLabel', { count: selectedObservations.length })}
            </span>
            <ul className="pm-modal__source-list">
              {selectedObservations.map((obs) => (
                <li key={String(obs.id)} className="pm-modal__source-item">
                  <span className="prm-ratio-badge">#{obs.id}</span>
                  <span>{obs.title}</span>
                </li>
              ))}
            </ul>
          </div>

          {preview && (
            <div className="pm-modal__preview" data-testid="pm-consolidate-preview">
              <div className="pm-modal__preview-row">
                <Icon icon={preview.driftDetected ? AlertTriangle : ShieldCheck} size="xs" />
                <span className="prm-detail-block__label">{t('pmConsolidateFingerprintLabel')}</span>
                <code className="pm-modal__fingerprint">{preview.fingerprint}</code>
              </div>
              {preview.driftDetected && (
                <p className="prm-card__meta">{t('pmConsolidateDriftWarning')}</p>
              )}
              {preview.previewContent && (
                <p className="pm-obs-card__content">{preview.previewContent}</p>
              )}
            </div>
          )}

          {error && (
            <div className="prm-error" role="alert" data-testid="pm-consolidate-error">
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="pm-modal__footer">
          <button
            type="button"
            className="prm-action-btn"
            onClick={onClose}
            disabled={confirming}
          >
            {t('commonClose')}
          </button>
          <button
            type="button"
            className="prm-action-btn prm-action-btn--primary"
            data-testid="pm-consolidate-preview-btn"
            onClick={() => void handlePreview()}
            disabled={previewing || confirming || sourceIds.length < 2}
          >
            <span>{previewing ? t('pmConsolidatePreviewing') : t('pmConsolidatePreviewBtn')}</span>
          </button>
          <button
            type="button"
            className="prm-action-btn prm-action-btn--done"
            data-testid="pm-consolidate-confirm-btn"
            onClick={() => void handleConfirm()}
            disabled={confirming || previewing || !preview || preview.driftDetected}
          >
            <Icon icon={Check} size="xs" />
            <span>{confirming ? t('pmConsolidateConfirming') : t('pmConsolidateConfirmBtn')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ProjectMemoryConsolidateModal;
