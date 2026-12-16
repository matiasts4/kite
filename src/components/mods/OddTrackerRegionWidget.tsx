import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import type { OddSpecItemDto } from '../../lib/ipc/oddTracker';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import {
  REGION_MODS_CHANGED_EVENT,
  getModConfig,
} from '../../lib/mods/modRuntime';
import {
  buildOddContinuePrompt,
  useOddTrackerData,
} from '../../lib/panels/oddTrackerData';
import { Icon } from '../ui/Icon';
import '../views/panels/odd-tracker-panel.css';

export interface OddTrackerRegionWidgetProps {
  region: 'sidebar' | 'status-bar' | 'right-dock';
  workspaceId?: string | null;
  onOpenFullPanel: () => void;
  onOpenFile?: (relativePath: string) => void;
}

const FEEDBACK_MS = 1600;

function useOddIncludeInternalConfig(workspaceId?: string | null): boolean {
  const readFlag = useCallback(
    () => Boolean(getModConfig('odd-tracker', undefined, workspaceId).includeInternal),
    [workspaceId]
  );
  const [includeInternal, setIncludeInternal] = useState<boolean>(readFlag);

  useEffect(() => {
    setIncludeInternal(readFlag());
    if (typeof window === 'undefined') return undefined;
    const onChanged = () => setIncludeInternal(readFlag());
    window.addEventListener(REGION_MODS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(REGION_MODS_CHANGED_EVENT, onChanged);
  }, [readFlag]);

  return includeInternal;
}

export const OddTrackerRegionWidget: React.FC<OddTrackerRegionWidgetProps> = ({
  region,
  workspaceId,
  onOpenFullPanel,
  onOpenFile,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const includeInternal = useOddIncludeInternalConfig(workspaceId);
  const { snapshot, error } = useOddTrackerData(workspaceId, includeInternal);
  const [insertedSlug, setInsertedSlug] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const overallPct = useMemo(() => {
    if (snapshot.totalTasks > 0) {
      return Math.round((snapshot.totalCompletedTasks / snapshot.totalTasks) * 100);
    }
    return snapshot.totalOddCount > 0 && snapshot.openCount === 0 ? 100 : 0;
  }, [
    snapshot.openCount,
    snapshot.totalCompletedTasks,
    snapshot.totalOddCount,
    snapshot.totalTasks,
  ]);

  const openSpecs = useMemo(
    () => snapshot.specs.filter((spec) => spec.status !== 'completed').slice(0, 4),
    [snapshot.specs]
  );

  const handleContinueSpec = useCallback((spec: OddSpecItemDto) => {
    const nextTask = spec.tasks.find((task) => !task.completed);
    const promptText = buildOddContinuePrompt(spec, nextTask);
    dispatchModIntent(
      { type: 'prompt.insert', text: promptText },
      { explicitUserGesture: true, sourceModId: 'odd-tracker' }
    );
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setInsertedSlug(spec.slug);
    timerRef.current = setTimeout(() => {
      setInsertedSlug((curr) => (curr === spec.slug ? null : curr));
      timerRef.current = null;
    }, FEEDBACK_MS);
  }, []);

  const overallStyle = { '--odd-progress-pct': `${overallPct}%` } as React.CSSProperties;

  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="odd-widget odd-statusbar-pill"
        data-testid="odd-tracker-statusbar-pill"
        onClick={onOpenFullPanel}
        title={t('openOddTracker')}
      >
        <Icon name="tasks" size="xs" />
        <span>
          {t('oddStatusBarSummary', {
            openCount: snapshot.openCount,
            pendingTasks: snapshot.totalPendingTasks,
          })}
        </span>
        <span className="odd-statusbar-pill__track" aria-hidden="true">
          <span className="odd-progress-fill" style={overallStyle} />
        </span>
      </button>
    );
  }

  if (region === 'right-dock') {
    const leadSpec = openSpecs[0] ?? null;
    return (
      <section
        className="odd-widget odd-widget-sidebar"
        data-testid="odd-tracker-rightdock-widget"
        aria-label="ODD Tracker"
      >
        <div className="odd-widget-row__top">
          <span className="odd-widget-row__title">ODD Tracker</span>
          <span className="odd-ratio-badge">
            {t('oddOpenAndTasks', {
              openCount: snapshot.openCount,
              pendingTasks: snapshot.totalPendingTasks,
            })}
          </span>
        </div>
        <div
          className="odd-progress-track odd-progress-track--thin"
          role="progressbar"
          aria-label={t('oddOverallProgressAria')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={overallPct}
        >
          <div className="odd-progress-fill" style={overallStyle} />
        </div>
        <div className="odd-card__actions">
          <button type="button" className="odd-action-btn" onClick={onOpenFullPanel}>
            <Icon name="tasks" size="xs" />
            <span>{t('openOddTracker')}</span>
          </button>
          {leadSpec && (
            <button
              type="button"
              className={`odd-action-btn odd-action-btn--pill ${insertedSlug === leadSpec.slug ? 'odd-action-btn--done' : ''}`}
              data-testid={`odd-widget-continue-${leadSpec.slug}`}
              onClick={() => handleContinueSpec(leadSpec)}
              title={t('oddContinueInThreadTitle', { title: leadSpec.title })}
            >
              {insertedSlug === leadSpec.slug ? <Icon name="check" size="xs" /> : <Icon icon={Play} size="xs" />}
              <span>{insertedSlug === leadSpec.slug ? t('oddInserted') : t('oddContinue')}</span>
            </button>
          )}
        </div>
      </section>
    );
  }

  return (
    <section
      className="odd-widget odd-widget-sidebar"
      data-testid="odd-tracker-sidebar-widget"
      aria-label="ODD Tracker"
    >
      <button
        type="button"
        className="odd-widget-sidebar__header"
        onClick={onOpenFullPanel}
        title={t('openOddTracker')}
      >
        <span className="odd-card__badges">
          <Icon name="tasks" size="xs" />
          <span>ODD Tracker</span>
        </span>
        <span className="odd-ratio-badge">{t('oddOpenCount', { count: snapshot.openCount })}</span>
      </button>

      {error && (
        <div className="odd-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {openSpecs.length === 0 ? (
        <div className="odd-card__footer">
          {snapshot.totalOddCount === 0 ? (
            <span className="odd-status-pill odd-status-pill--pending">{t('oddEmpty')}</span>
          ) : (
            <span className="odd-status-pill odd-status-pill--completed">{t('oddAllComplete')}</span>
          )}
          <span className="odd-card__meta">
            {snapshot.totalCompletedTasks}/{snapshot.totalTasks} T
          </span>
        </div>
      ) : (
        openSpecs.map((spec) => {
          const rowStyle = {
            '--odd-progress-pct': `${spec.progressPct}%`,
          } as React.CSSProperties;
          const isInserted = insertedSlug === spec.slug;

          return (
            <div key={spec.slug} className="odd-widget-row">
              <div className="odd-widget-row__top">
                <button
                  type="button"
                  className="odd-widget-sidebar__header odd-widget-row__link"
                  onClick={() =>
                    onOpenFile ? onOpenFile(spec.relativePath) : onOpenFullPanel()
                  }
                  title={`${spec.title} (${spec.completedTasks}/${spec.totalTasks} T)`}
                >
                  <span className="odd-widget-row__title">{spec.title}</span>
                  <span className="odd-ratio-badge">
                    {spec.completedTasks}/{spec.totalTasks} T
                  </span>
                </button>
                <button
                  type="button"
                  className={`odd-action-btn odd-action-btn--pill ${isInserted ? 'odd-action-btn--done' : ''}`}
                  data-testid={`odd-widget-continue-${spec.slug}`}
                  aria-label={t('oddContinueAria', { title: spec.title })}
                  title={t('oddContinueInThreadTitle', { title: spec.title })}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleContinueSpec(spec);
                  }}
                >
                  {isInserted ? <Icon name="check" size="xs" /> : <Icon icon={Play} size="xs" />}
                  <span>{isInserted ? t('oddDoneFeedback') : t('oddContinue')}</span>
                </button>
              </div>
              <div className="odd-progress-track odd-progress-track--thin">
                <div className="odd-progress-fill" style={rowStyle} />
              </div>
            </div>
          );
        })
      )}
    </section>
  );
};

export default OddTrackerRegionWidget;
