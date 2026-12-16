import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clock, RefreshCw } from 'lucide-react';
import {
  getProjectMemoryTimeline,
  type ProjectMemoryObservationDto,
  type ProjectMemoryTimelineDto,
} from '../../../lib/ipc/projectMemory';
import { extractErrorMessage } from '../../../lib/panels/projectRoadmapData';
import { Icon } from '../../ui/Icon';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

export interface ProjectMemoryTimelineDrawerProps {
  cwd?: string | null;
  allowCrossProject?: boolean;
  observationId: number;
  onSelectObservation: (id: number) => void;
  onClose: () => void;
}

export const ProjectMemoryTimelineDrawer: React.FC<ProjectMemoryTimelineDrawerProps> = ({
  cwd,
  allowCrossProject = false,
  observationId,
  onSelectObservation,
  onClose,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [timeline, setTimeline] = useState<ProjectMemoryTimelineDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadTimeline = useCallback(async () => {
    const seq = ++seqRef.current;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const effectiveCwd = allowCrossProject ? '' : (cwd?.trim() ?? '');
      const res = await getProjectMemoryTimeline(effectiveCwd, observationId, 5, 5);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setTimeline(res);
    } catch (err) {
      console.warn('[ProjectMemoryTimelineDrawer] Failed to load timeline:', err);
      if (mountedRef.current && seq === seqRef.current) {
        setError(extractErrorMessage(err, t('pmTimelineError')));
      }
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [allowCrossProject, cwd, observationId, t]);

  useEffect(() => {
    void loadTimeline();
  }, [loadTimeline]);

  const renderNeighborItem = (item: ProjectMemoryObservationDto) => {
    const numericId = Number(item.id);
    return (
      <button
        key={String(item.id)}
        type="button"
        className="pm-timeline-item"
        data-testid={`pm-timeline-item-${item.id}`}
        onClick={() => {
          if (Number.isFinite(numericId) && numericId > 0) {
            onSelectObservation(numericId);
          }
        }}
      >
        <div className="pm-timeline-item__top">
          <span className="pm-timeline-item__title">{item.title}</span>
          <span className="prm-pill">{item.obsType}</span>
        </div>
        {item.topicKey && <span className="pm-topic-chip">{item.topicKey}</span>}
        {(item.summary || item.content) && (
          <span className="pm-timeline-item__snippet">{item.summary || item.content}</span>
        )}
      </button>
    );
  };

  return (
    <section
      className="pm-timeline-drawer"
      data-testid="pm-timeline-drawer"
      aria-label={t('pmTimelineTitle')}
    >
      <div className="pm-timeline-drawer__header">
        <div className="pm-timeline-drawer__heading">
          <Icon icon={Clock} size="xs" />
          <h4 className="pm-timeline-drawer__title">{t('pmTimelineTitle')}</h4>
          {timeline && (
            <span className="prm-card__meta">
              {t('pmTimelineProjectTotal', {
                total: timeline.totalInProject,
                project: timeline.projectKey,
              })}
            </span>
          )}
        </div>
        <div className="pm-timeline-drawer__actions">
          <button
            type="button"
            className="prm-panel__icon-btn"
            onClick={() => void loadTimeline()}
            disabled={loading}
            aria-label={t('commonRefresh')}
            title={t('commonRefresh')}
          >
            <Icon icon={RefreshCw} size="xs" className={loading ? 'prm-spin' : undefined} />
          </button>
          <button
            type="button"
            className="prm-panel__icon-btn"
            data-testid="pm-timeline-close-btn"
            onClick={onClose}
            aria-label={t('commonClose')}
            title={t('commonClose')}
          >
            <Icon name="close" size="xs" />
          </button>
        </div>
      </div>

      {loading && !timeline && (
        <div className="prm-card__meta" aria-busy="true">
          {t('pmTimelineLoading')}
        </div>
      )}

      {error && (
        <div className="prm-error" role="alert">
          <span>{error}</span>
          <button type="button" className="prm-action-btn" onClick={() => void loadTimeline()}>
            {t('commonRetry')}
          </button>
        </div>
      )}

      {timeline && (
        <div className="pm-timeline-drawer__body">
          <div className="pm-timeline-section">
            <span className="prm-detail-block__label">
              {t('pmTimelineBefore', { count: timeline.before.length })}
            </span>
            {timeline.before.length > 0 ? (
              <div className="pm-timeline-list">{timeline.before.map(renderNeighborItem)}</div>
            ) : (
              <span className="prm-card__meta">{t('pmTimelineEmptyNeighbor')}</span>
            )}
          </div>

          <div className="pm-timeline-section">
            <span className="prm-detail-block__label">{t('pmTimelineFocus')}</span>
            <div
              className="pm-timeline-item pm-timeline-item--focus"
              data-testid={`pm-timeline-focus-${timeline.focus.id}`}
            >
              <div className="pm-timeline-item__top">
                <span className="pm-timeline-item__title">{timeline.focus.title}</span>
                <span className="prm-pill prm-pill--active">{timeline.focus.obsType}</span>
              </div>
              <div className="pm-obs-card__meta">
                {timeline.focus.topicKey && (
                  <span className="pm-topic-chip">{timeline.focus.topicKey}</span>
                )}
                <span className="prm-ratio-badge">
                  {t('pmRevCount', { count: timeline.focus.revisionCount })}
                </span>
              </div>
              <p className="pm-obs-card__content">
                {timeline.focus.content || timeline.focus.summary}
              </p>
            </div>
          </div>

          <div className="pm-timeline-section">
            <span className="prm-detail-block__label">
              {t('pmTimelineAfter', { count: timeline.after.length })}
            </span>
            {timeline.after.length > 0 ? (
              <div className="pm-timeline-list">{timeline.after.map(renderNeighborItem)}</div>
            ) : (
              <span className="prm-card__meta">{t('pmTimelineEmptyNeighbor')}</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
};

export default ProjectMemoryTimelineDrawer;
