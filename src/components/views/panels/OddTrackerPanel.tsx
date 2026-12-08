import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Circle, FileText, Play, Sparkles } from 'lucide-react';
import {
  REGION_MODS_CHANGED_EVENT,
  getModConfig,
} from '../../../lib/mods/modRuntime';
import {
  buildOddContinuePrompt,
  filterOddSpecs,
  isOddSpecArchived,
  useOddTrackerData,
  type OddSpecFilterMode,
} from '../../../lib/panels/oddTrackerData';
import type { OddSpecItemDto, OddSpecStatus, OddSpecTaskItemDto } from '../../../lib/ipc/oddTracker';
import { Icon } from '../../ui/Icon';
import { PanelCard, PanelHeader, PanelShell, PanelToolbar } from '../../ui/PanelPrimitives';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import './odd-tracker-panel.css';

export interface OddTrackerPanelProps {
  workspaceId?: string | null;
  onOpenFile?: (relativePath: string) => void;
  onInsertPrompt?: (promptText: string) => void;
}

const BASE_FILTER_OPTIONS: ReadonlyArray<{
  id: OddSpecFilterMode;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'open', labelKey: 'oddFilterOpen' },
  { id: 'completed', labelKey: 'oddFilterCompleted' },
  { id: 'archived', labelKey: 'oddFilterArchived' },
  { id: 'all', labelKey: 'oddFilterAll' },
];

const STATUS_LABEL_KEYS: Record<OddSpecStatus, BrowserMarketplacePanelsMessageKey> = {
  'in-progress': 'oddStatusInProgress',
  pending: 'oddStatusPending',
  completed: 'oddStatusCompleted',
};

const FEEDBACK_MS = 1800;

async function copyPromptWithWarn(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (!clipboard || typeof clipboard.writeText !== 'function') return;
  try {
    await clipboard.writeText(text);
  } catch (err) {
    console.warn('[OddTrackerPanel] Failed to copy prompt to clipboard:', err);
  }
}

export const OddTrackerPanel: React.FC<OddTrackerPanelProps> = ({
  workspaceId,
  onOpenFile,
  onInsertPrompt,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const readIncludeInternal = useCallback(
    () => Boolean(getModConfig('odd-tracker', undefined, workspaceId).includeInternal),
    [workspaceId]
  );
  const [includeInternal, setIncludeInternal] = useState<boolean>(readIncludeInternal);

  useEffect(() => {
    setIncludeInternal(readIncludeInternal());
    if (typeof window === 'undefined') return undefined;
    const onModConfigChanged = () => setIncludeInternal(readIncludeInternal());
    window.addEventListener(REGION_MODS_CHANGED_EVENT, onModConfigChanged);
    return () => window.removeEventListener(REGION_MODS_CHANGED_EVENT, onModConfigChanged);
  }, [readIncludeInternal]);

  const { snapshot, loading, error, refresh } = useOddTrackerData(workspaceId, includeInternal);
  const [filterMode, setFilterMode] = useState<OddSpecFilterMode>('open');
  const [query, setQuery] = useState('');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<{ key: string; kind: 'inserted' | 'copied' } | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabIdPrefix = useId();

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const filteredSpecs = useMemo(
    () => filterOddSpecs(snapshot.specs, { mode: filterMode, query }),
    [snapshot.specs, filterMode, query]
  );

  const firstOpenSlug = useMemo(
    () =>
      filteredSpecs.find((spec) => spec.status !== 'completed' && !isOddSpecArchived(spec))?.slug ??
      null,
    [filteredSpecs]
  );

  const archivedCount = useMemo(() => {
    if (snapshot.supersededCount !== undefined || snapshot.parkedCount !== undefined) {
      return (snapshot.supersededCount ?? 0) + (snapshot.parkedCount ?? 0);
    }
    return snapshot.specs.filter(isOddSpecArchived).length;
  }, [snapshot.parkedCount, snapshot.specs, snapshot.supersededCount]);

  const visibleFilterOptions = useMemo(
    () =>
      BASE_FILTER_OPTIONS.filter(
        (opt) => opt.id !== 'archived' || archivedCount > 0 || filterMode === 'archived'
      ),
    [archivedCount, filterMode]
  );

  const overallPct = useMemo(() => {
    if (snapshot.totalTasks > 0) {
      return Math.round((snapshot.totalCompletedTasks / snapshot.totalTasks) * 100);
    }
    return snapshot.totalOddCount > 0 && snapshot.openCount === 0 ? 100 : 0;
  }, [snapshot.openCount, snapshot.totalCompletedTasks, snapshot.totalOddCount, snapshot.totalTasks]);

  const tabCounts: Record<OddSpecFilterMode, number> = {
    open: snapshot.openCount,
    completed: snapshot.completedCount,
    archived: archivedCount,
    all: snapshot.totalOddCount,
  };

  const handleToggleCard = useCallback((slug: string, currentExpanded: boolean) => {
    setExpandedOverrides((prev) => ({ ...prev, [slug]: !currentExpanded }));
  }, []);

  const handleContinueTask = useCallback(
    (spec: OddSpecItemDto, task: OddSpecTaskItemDto) => {
      const promptText = buildOddContinuePrompt(spec, task);
      let wasInserted = false;
      if (onInsertPrompt) {
        onInsertPrompt(promptText);
        wasInserted = true;
      } else {
        const detail = {
          text: promptText,
          specPath: spec.relativePath,
          taskId: task.id,
          handled: false,
        };
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('kite:insert-prompt', { detail }));
        }
        wasInserted = detail.handled;
        if (!wasInserted) {
          void copyPromptWithWarn(promptText);
        }
      }

      const nextKey = `${spec.slug}:${task.id}`;
      const nextKind: 'inserted' | 'copied' = wasInserted ? 'inserted' : 'copied';
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setFeedback({ key: nextKey, kind: nextKind });
      timerRef.current = setTimeout(() => {
        setFeedback((curr) => (curr?.key === nextKey ? null : curr));
        timerRef.current = null;
      }, FEEDBACK_MS);
    },
    [onInsertPrompt]
  );

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setFilterMode(visibleFilterOptions[(index + 1) % visibleFilterOptions.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setFilterMode(
        visibleFilterOptions[(index - 1 + visibleFilterOptions.length) % visibleFilterOptions.length].id
      );
    }
  };

  const progressStyle = { '--odd-progress-pct': `${overallPct}%` } as React.CSSProperties;
  const showAllDone =
    !loading && filterMode === 'open' && !query.trim() && snapshot.totalOddCount > 0 && snapshot.openCount === 0;
  const showEmpty = !loading && !showAllDone && filteredSpecs.length === 0;

  return (
    <PanelShell surface="nested" padded className="odd-panel" data-testid="odd-tracker-panel" data-workspace-id={workspaceId ?? undefined}>
      <PanelHeader
        compact
        className="odd-panel__header"
        icon={<span className="odd-panel__brand-icon" aria-hidden="true"><Icon name="tasks" size="sm" /></span>}
        title={t('oddTitle')}
        subtitle={
          loading
            ? t('oddScanning')
            : t('oddSubtitleStats', {
                total: snapshot.totalOddCount,
                completed: snapshot.totalCompletedTasks,
                tasks: snapshot.totalTasks,
              })
        }
      />

      <section className="odd-summary" data-testid="odd-tracker-summary" aria-label={t('oddSummaryAria')}>
        <div className="odd-summary__grid">
          <div className="odd-summary__stat">
            <span className="odd-summary__label">{t('oddOpenCountLabel')}</span>
            <div className="odd-summary__value-row">
              <span className={`odd-summary__value ${snapshot.openCount > 0 ? 'odd-summary__value--accent' : 'odd-summary__value--ok'}`}>
                {snapshot.openCount}
              </span>
            </div>
          </div>
          <div className="odd-summary__stat">
            <span className="odd-summary__label">{t('oddPendingTasksLabel')}</span>
            <div className="odd-summary__value-row">
              <span className={`odd-summary__value ${snapshot.totalPendingTasks > 0 ? 'odd-summary__value--warn' : 'odd-summary__value--ok'}`}>
                {snapshot.totalPendingTasks}
              </span>
            </div>
          </div>
          <div className="odd-summary__stat">
            <span className="odd-summary__label">{t('oddProgressLabel')}</span>
            <div className="odd-summary__value-row">
              <span className="odd-summary__value">{snapshot.totalCompletedTasks}/{snapshot.totalTasks} T</span>
              <span className="odd-summary__pct-pill">{overallPct}%</span>
            </div>
          </div>
        </div>
        <div className="odd-progress-track" role="progressbar" aria-label={t('oddGlobalProgressAria')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={overallPct}>
          <div className="odd-progress-fill" style={progressStyle} />
        </div>
      </section>

      <div className="odd-panel__controls">
        <PanelToolbar align="between" size="sm" wrap={false} className="odd-panel__toolbar">
          <div className="odd-panel__tabs" role="tablist" aria-label={t('oddStatusTabsAria')}>
            {visibleFilterOptions.map((opt, idx) => {
              const selected = filterMode === opt.id;
              return (
                <button
                  key={opt.id}
                  id={`${tabIdPrefix}-tab-${opt.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${tabIdPrefix}-panel-${opt.id}`}
                  tabIndex={selected ? 0 : -1}
                  className="odd-panel__tab"
                  onClick={() => setFilterMode(opt.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  <span>{t(opt.labelKey)}</span>
                  <span className="odd-panel__tab-badge">{tabCounts[opt.id]}</span>
                </button>
              );
            })}
          </div>
        </PanelToolbar>

        <div className="odd-panel__search-row">
          <div className="odd-search-field">
            <Icon name="search" size="xs" className="odd-search-field__icon" />
            <input
              ref={searchRef}
              type="search"
              className="odd-search-field__input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); } }}
              placeholder={t('oddSearchPlaceholder')}
              aria-label={t('oddSearchAria')}
              spellCheck={false}
            />
            {query.length > 0 && (
              <button type="button" className="kite-field__clear" onClick={() => { setQuery(''); searchRef.current?.focus(); }} aria-label={t('commonClearSearch')}>
                <Icon name="close" size="xs" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="odd-panel__icon-btn"
            onClick={() => void refresh()}
            disabled={loading}
            aria-label={t('oddRefreshAria')}
            title={t('oddRefreshAria')}
            data-testid="odd-tracker-refresh-btn"
          >
            <Icon name="refresh" size="xs" className={loading ? 'odd-spin' : undefined} />
          </button>
        </div>
      </div>

      <div
        className="odd-panel__body"
        role="tabpanel"
        id={`${tabIdPrefix}-panel-${filterMode}`}
        aria-labelledby={`${tabIdPrefix}-tab-${filterMode}`}
      >
        {error && (
          <div className="odd-error" role="alert" data-testid="odd-tracker-error">
            <span>{error}</span>
            <button type="button" className="odd-action-btn" onClick={() => void refresh()} disabled={loading}>
              {t('commonRetry')}
            </button>
          </div>
        )}

        {loading && snapshot.specs.length === 0 && (
          <div className="odd-loading" aria-busy="true" data-testid="odd-tracker-loading">
            <div className="odd-skeleton" />
            <div className="odd-skeleton" />
          </div>
        )}

        {showAllDone && (
          <div className="odd-empty" data-testid="odd-tracker-all-done">
            <Icon icon={Sparkles} size="md" className="odd-empty__icon" />
            <h3 className="odd-empty__title">{t('oddAllDoneTitle')}</h3>
            <p className="odd-empty__desc">
              {t('oddAllDoneDesc', {
                completed: snapshot.completedCount,
                tasks: snapshot.totalCompletedTasks,
              })}
            </p>
            <button type="button" className="odd-action-btn" onClick={() => setFilterMode('completed')}>
              {t('oddViewCompleted')}
            </button>
          </div>
        )}

        {showEmpty && (
          <div className="odd-empty" data-testid="odd-tracker-empty">
            <h3 className="odd-empty__title">{t('oddEmptyTitle')}</h3>
            <p className="odd-empty__desc">
              {query.trim()
                ? t('oddEmptyQueryDesc', { query: query.trim() })
                : t('oddEmptyFilterDesc')}
            </p>
            {(query.trim() || filterMode !== 'open') && (
              <button
                type="button"
                className="odd-action-btn"
                onClick={() => { setQuery(''); setFilterMode('open'); }}
              >
                {t('oddResetFilter')}
              </button>
            )}
          </div>
        )}

        {filteredSpecs.map((spec) => {
          const defaultExpanded =
            filteredSpecs.length <= 3 && snapshot.openCount <= 3 && spec.slug === firstOpenSlug;
          const isExpanded = expandedOverrides[spec.slug] ?? defaultExpanded;

          return (
            <PanelCard key={spec.slug} surface="elevated" padding="sm" className="odd-card" data-testid={`odd-card-${spec.slug}`}>
              <div className="odd-card__header">
                <h3 className="odd-card__title" title={spec.title}>{spec.title}</h3>
                <div className="odd-card__badges">
                  <span className={`odd-status-pill odd-status-pill--${spec.status}`}>{t(STATUS_LABEL_KEYS[spec.status])}</span>
                  <span className="odd-ratio-badge">{spec.completedTasks} / {spec.totalTasks} T</span>
                </div>
              </div>

              {(spec.module || spec.lifecycleStatus === 'superseded' || spec.lifecycleStatus === 'parked') && (
                <div className="odd-card__tags">
                  {spec.module && <span className="odd-module-pill">{spec.module}</span>}
                  {spec.lifecycleStatus === 'superseded' && (
                    <span className="odd-lifecycle-pill odd-lifecycle-pill--superseded">
                      {t('oddLifecycleSuperseded')}
                    </span>
                  )}
                  {spec.lifecycleStatus === 'parked' && (
                    <span className="odd-lifecycle-pill odd-lifecycle-pill--parked">
                      {t('oddLifecycleParked')}
                    </span>
                  )}
                  {spec.supersededBy && spec.supersededBy.length > 0 && (
                    <span className="odd-micro-chip" title={spec.supersededBy.join(', ')}>
                      → {spec.supersededBy[0]}
                    </span>
                  )}
                </div>
              )}

              {spec.tasks.length > 0 && (
                <div className="odd-strip" data-testid={`odd-card-strip-${spec.slug}`} role="group" aria-label={t('oddMatrixAria', { title: spec.title })}>
                  {spec.tasks.map((task, taskIndex) => {
                    const tone = task.completed ? 'done' : task.highRisk ? 'risk' : 'pending';
                    const cellTitle = `${task.id} — ${task.completed ? t('oddCellCompleted') : t('oddCellPending')}`;
                    return <span key={`${task.id}-${taskIndex}`} className={`odd-strip__cell odd-strip__cell--${tone}`} title={cellTitle} aria-label={cellTitle} />;
                  })}
                </div>
              )}

              <div className="odd-card__footer">
                <span className="odd-card__meta">
                  {t(spec.pendingTasks === 1 ? 'oddPendingOne' : 'oddPendingMany', {
                    count: spec.pendingTasks,
                  })}{' '}
                  · {t('oddSpecsCount', { count: spec.specsCount })}
                </span>
                <div className="odd-card__actions">
                  <button type="button" className="odd-action-btn" onClick={() => onOpenFile?.(spec.relativePath)}>
                    <Icon icon={FileText} size="xs" />
                    <span>{t('commonOpenMd')}</span>
                  </button>
                  <button type="button" className="odd-action-btn" aria-expanded={isExpanded} onClick={() => handleToggleCard(spec.slug, isExpanded)}>
                    <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size="xs" />
                    <span>{isExpanded ? t('oddHideTasks') : t('oddViewTasks')}</span>
                  </button>
                </div>
              </div>

              {isExpanded && spec.tasks.length > 0 && (
                <div className="odd-tasks" role="list" aria-label={t('oddTasksListAria', { title: spec.title })}>
                  {spec.tasks.map((task, taskIndex) => {
                    const rowKey = `${spec.slug}:${task.id}`;
                    const activeFeedback = feedback?.key === rowKey ? feedback.kind : null;
                    const copiedTitle =
                      activeFeedback === 'copied'
                        ? t('oddCopiedNoChatTitle')
                        : undefined;
                    return (
                      <div key={`${task.id}-${taskIndex}`} className="odd-task-row" role="listitem">
                        <div className="odd-task-row__top">
                          <div className="odd-task-row__main">
                            <Icon
                              icon={task.completed ? CheckCircle2 : Circle}
                              size="xs"
                              className={`odd-task-row__icon ${task.completed ? 'odd-task-row__icon--done' : 'odd-task-row__icon--pending'}`}
                            />
                            <span className="odd-task-row__id">{task.id}</span>
                            <span className={`odd-task-row__desc ${task.completed ? 'odd-task-row__desc--done' : ''}`}>
                              {task.description}
                            </span>
                          </div>
                          {!task.completed && (
                            <button
                              type="button"
                              className={`odd-action-btn odd-action-btn--pill ${activeFeedback ? 'odd-action-btn--done' : ''}`}
                              aria-label={copiedTitle}
                              title={copiedTitle}
                              onClick={() => handleContinueTask(spec, task)}
                            >
                              {activeFeedback ? <Icon name="check" size="xs" /> : <Icon icon={Play} size="xs" />}
                              <span>
                                {activeFeedback === 'inserted'
                                  ? t('commonInserted')
                                  : activeFeedback === 'copied'
                                    ? t('commonCopied')
                                    : t('commonContinue')}
                              </span>
                            </button>
                          )}
                        </div>

                        {(task.specs.length > 0 || task.highRisk) && (
                          <div className="odd-task-row__chips">
                            {task.specs.map((specId, specIdx) => (
                              <span key={`${specId}-${specIdx}`} className="odd-micro-chip">{specId}</span>
                            ))}
                            {task.highRisk && <span className="odd-micro-chip odd-micro-chip--risk">Risk</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </PanelCard>
          );
        })}
      </div>
    </PanelShell>
  );
};

export default OddTrackerPanel;
