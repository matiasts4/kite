import React, { useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Ban, Check, Link2 } from 'lucide-react';
import {
  judgeProjectMemoryConflict,
  type ProjectMemoryPendingJudgmentDto,
  type ProjectMemoryRelationKind,
} from '../../../lib/ipc/projectMemory';
import { extractErrorMessage } from '../../../lib/panels/projectRoadmapData';
import { Icon } from '../../ui/Icon';
import { PanelCard } from '../../ui/PanelPrimitives';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

const VERDICT_OPTIONS: ReadonlyArray<{
  relation: ProjectMemoryRelationKind;
  labelKey: BrowserMarketplacePanelsMessageKey;
  icon: typeof Check;
  toneClass?: string;
}> = [
  {
    relation: 'supersedes',
    labelKey: 'pmConflictVerdictSupersedes',
    icon: ArrowRightLeft,
    toneClass: 'prm-action-btn--primary',
  },
  {
    relation: 'compatible',
    labelKey: 'pmConflictVerdictCompatible',
    icon: Check,
    toneClass: 'prm-action-btn--done',
  },
  {
    relation: 'conflicts_with',
    labelKey: 'pmConflictVerdictConflicts',
    icon: AlertTriangle,
    toneClass: 'pm-action-btn--warn',
  },
  {
    relation: 'related',
    labelKey: 'pmConflictVerdictRelated',
    icon: Link2,
  },
  {
    relation: 'not_conflict',
    labelKey: 'pmConflictVerdictNotConflict',
    icon: Ban,
  },
];

export interface ProjectMemoryConflictQueueProps {
  cwd?: string | null;
  conflicts: ProjectMemoryPendingJudgmentDto[];
  loading: boolean;
  onJudged: (verdictLabel: string) => Promise<void>;
  onError: (message: string) => void;
}

export const ProjectMemoryConflictQueue: React.FC<ProjectMemoryConflictQueueProps> = ({
  cwd,
  conflicts,
  loading,
  onJudged,
  onError,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleVerdict = async (
    item: ProjectMemoryPendingJudgmentDto,
    relation: ProjectMemoryRelationKind,
    verdictLabel: string
  ) => {
    const key = item.syncId || String(item.id);
    setBusyId(key);
    try {
      await judgeProjectMemoryConflict({
        judgmentId: key,
        relation,
        reason: item.reason,
        cwd,
        actor: 'user',
      });
      await onJudged(verdictLabel);
    } catch (err) {
      console.warn('[ProjectMemoryConflictQueue] Failed to judge conflict:', err);
      onError(extractErrorMessage(err, t('pmConflictJudgeError')));
    } finally {
      setBusyId(null);
    }
  };

  if (loading && conflicts.length === 0) {
    return (
      <div className="prm-card__meta" aria-busy="true" data-testid="pm-conflict-queue">
        {t('pmConflictsLoading')}
      </div>
    );
  }

  if (conflicts.length === 0) {
    return (
      <div className="prm-empty" data-testid="pm-conflict-queue">
        <h3 className="prm-empty__title">{t('pmConflictsEmptyTitle')}</h3>
        <p className="prm-empty__desc">{t('pmConflictsEmptyDesc')}</p>
      </div>
    );
  }

  return (
    <div
      className="pm-conflict-queue"
      role="list"
      aria-label={t('pmConflictsAria')}
      data-testid="pm-conflict-queue"
    >
      {conflicts.map((item) => {
        const key = item.syncId || String(item.id);
        const isBusy = busyId === key;
        const pct = Math.round((item.confidence ?? 0) * 100);
        return (
          <PanelCard
            key={key}
            surface="elevated"
            padding="sm"
            className="pm-conflict-card"
            role="listitem"
            data-testid={`pm-conflict-card-${item.id}`}
          >
            <div className="pm-conflict-card__header">
              <span className="prm-pill prm-pill--warn">{item.relation}</span>
              <span className="prm-ratio-badge">
                {t('pmConflictConfidence', { pct })}
              </span>
            </div>

            <div className="pm-conflict-pair">
              <div className="pm-conflict-side">
                <span className="prm-detail-block__label">{t('pmConflictSourceLabel')}</span>
                <span className="pm-conflict-side__title">
                  {item.sourceTitle || `#${item.sourceId}`}
                </span>
              </div>
              <div className="pm-conflict-side">
                <span className="prm-detail-block__label">{t('pmConflictTargetLabel')}</span>
                <span className="pm-conflict-side__title">
                  {item.targetTitle || `#${item.targetId}`}
                </span>
                {item.targetSummary && (
                  <p className="pm-conflict-side__snippet">{item.targetSummary}</p>
                )}
              </div>
            </div>

            {item.reason && <p className="pm-obs-card__content">{item.reason}</p>}

            <div className="pm-conflict-verdicts">
              {VERDICT_OPTIONS.map((opt) => {
                const label = t(opt.labelKey);
                return (
                  <button
                    key={opt.relation}
                    type="button"
                    className={`prm-action-btn ${opt.toneClass ?? ''}`}
                    data-testid={`pm-judge-${opt.relation}-${item.id}`}
                    disabled={isBusy}
                    onClick={() => void handleVerdict(item, opt.relation, label)}
                  >
                    <Icon icon={opt.icon} size="xs" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </PanelCard>
        );
      })}
    </div>
  );
};

export default ProjectMemoryConflictQueue;
