import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Check, Clock, Cloud, Database, Download, FileText, Layers, Pin, RefreshCw, Upload,
} from 'lucide-react';
import { markProjectMemoryReviewed, pinProjectMemoryObservation, type ProjectMemoryConsolidateResultDto } from '../../../lib/ipc/projectMemory';
import type { ProjectMemoryStatsDto } from '../../../lib/ipc/projectRoadmap';
import { getMemoryDoctorIssues, summarizeVpsMemorySync, useProjectMemoryData, type ProjectMemoryCategoryFilter, type ProjectMemoryScopeTab } from '../../../lib/panels/projectRoadmapData';
import { useRemoteMirrorStateIsolated } from '../../../lib/remote/remoteNodeStore';
import { Icon } from '../../ui/Icon';
import { PanelCard } from '../../ui/PanelPrimitives';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages, type BrowserMarketplacePanelsMessageKey } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { ProjectMemoryConflictQueue } from './ProjectMemoryConflictQueue';
import { ProjectMemoryConsolidateModal } from './ProjectMemoryConsolidateModal';
import { ProjectMemoryTimelineDrawer } from './ProjectMemoryTimelineDrawer';

export type MemoryScopeTab = ProjectMemoryScopeTab;
export type MemoryCategoryFilter = ProjectMemoryCategoryFilter;

const SCOPE_TABS: ReadonlyArray<{
  id: MemoryScopeTab;
  testId: string;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'project', testId: 'pm-scope-project', labelKey: 'pmScopeProject' },
  { id: 'personal', testId: 'pm-scope-personal', labelKey: 'pmScopePersonal' },
  { id: 'all', testId: 'pm-scope-all', labelKey: 'pmScopeAll' },
];

const CATEGORY_FILTERS: ReadonlyArray<{
  id: MemoryCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
  testId?: string;
}> = [
  { id: 'all', labelKey: 'pmFilterAll' },
  { id: 'decision', labelKey: 'pmFilterDecision' },
  { id: 'lesson', labelKey: 'pmFilterLesson' },
  { id: 'architecture', labelKey: 'pmFilterArchitecture' },
  { id: 'review', labelKey: 'pmFilterReview' },
  { id: 'conflicts', labelKey: 'pmFilterConflicts', testId: 'pm-filter-conflicts' },
];

export interface ProjectMemoryTabProps {
  cwd?: string | null;
  memoryStats?: ProjectMemoryStatsDto;
  onSynced?: () => void;
  onOpenFile?: (relativePath: string) => void;
}

export const ProjectMemoryTab: React.FC<ProjectMemoryTabProps> = ({
  cwd,
  memoryStats,
  onSynced,
  onOpenFile,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [scopeTab, setScopeTab] = useState<MemoryScopeTab>('project');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState<MemoryCategoryFilter>('all');
  const [showImport, setShowImport] = useState(false);
  const [dbPath, setDbPath] = useState('');
  const [sourceProject, setSourceProject] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [timelineObsId, setTimelineObsId] = useState<number | null>(null);
  const [showConsolidate, setShowConsolidate] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (query === debouncedQuery) return undefined;
    const timer = setTimeout(() => setDebouncedQuery(query), 180);
    return () => clearTimeout(timer);
  }, [debouncedQuery, query]);

  useEffect(() => {
    setSelectedIds([]);
    setShowConsolidate(false);
  }, [scopeTab, category, cwd]);

  const data = useProjectMemoryData({
    cwd,
    scopeTab,
    category,
    debouncedQuery,
    queryErrorFallback: t('pmQueryError'),
    detailErrorFallback: t('pmDetailError'),
    onSynced,
  });

  const mirrorState = useRemoteMirrorStateIsolated();
  const vpsSync = useMemo(() => summarizeVpsMemorySync(mirrorState), [mirrorState]);
  const selectedObservations = useMemo(
    () => data.observations.filter((obs) => selectedIds.includes(String(obs.id))),
    [data.observations, selectedIds]
  );
  const doctorIssues = useMemo(() => getMemoryDoctorIssues(data.doctorReport), [data.doctorReport]);
  const doctorIssueCount = Math.max(doctorIssues.length, 1);
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));

  const handleSyncOdds = useCallback(() => {
    setDebouncedQuery(query);
    return data.runSyncOdds(
      query,
      (res) => {
        const changed = (res.addedCount ?? 0) + (res.updatedCount ?? 0);
        const skippedFiles = res.skippedFiles ?? 0;
        const count = res.syncedFiles ?? res.syncedCount ?? res.observationCount ?? changed;
        if (changed > 0) return t('pmSyncCompletedWithChanges', { count, changed });
        if (skippedFiles > 0) return t('pmSyncUpToDate', { skipped: skippedFiles });
        return t('pmSyncCompletedCount', { count });
      },
      t('pmSyncError')
    );
  }, [data, query, t]);

  const handleGitSync = useCallback(
    (mode: 'export' | 'import') =>
      data.runGitSync(mode, {
        missingCwd: t('pmGitSyncMissingCwd'),
        exportNotice: (exp) => {
          const obsCount = exp.exportedObservations ?? 0;
          const relsCount = exp.exportedRelations ?? 0;
          return t('pmGitExportSuccess', {
            obs: t(obsCount === 1 ? 'pmObservationOne' : 'pmObservationMany', { count: obsCount }),
            rels: t(relsCount === 1 ? 'pmRelationOne' : 'pmRelationMany', { count: relsCount }),
          });
        },
        importNotice: (imp) =>
          t('pmGitImportSuccess', {
            imported: imp.importedObservations ?? 0,
            updated: imp.updatedObservations ?? 0,
            skipped: imp.skippedObservations ?? 0,
          }),
        errorFallback: t('pmGitSyncError'),
      }),
    [data, t]
  );

  const handleImportDb = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      const ok = await data.runImportDb(dbPath, sourceProject, {
        missingPath: t('pmImportMissingPath'),
        successNotice: (imported, skipped) => t('pmImportSuccess', { imported, skipped }),
        errorFallback: t('pmImportError'),
      });
      if (ok) {
        setDbPath('');
        setShowImport(false);
      }
    },
    [data, dbPath, sourceProject, t]
  );

  const handleConsolidated = useCallback(
    async (res: ProjectMemoryConsolidateResultDto) => {
      setShowConsolidate(false);
      setSelectedIds([]);
      data.setNotice(t('pmConsolidateSuccess', { count: res.sourceIds.length, id: res.survivorId ?? '' }));
      await Promise.all([data.loadObservations(), data.loadConflictsAndHealth()]);
      onSynced?.();
    },
    [data, onSynced, t]
  );

  const handleJudged = useCallback(
    async (verdictLabel: string) => {
      data.setNotice(t('pmConflictJudgeSuccess', { verdict: verdictLabel }));
      await Promise.all([data.loadConflictsAndHealth(), data.loadObservations()]);
      onSynced?.();
    },
    [data, onSynced, t]
  );

  return (
    <div className="pm-tab" data-testid="project-memory-tab">
      <div className="pm-controls">
        <div className="pm-scope-bar" role="tablist" aria-label={t('pmScopeAria')}>
          {SCOPE_TABS.map((tab) => (
            <button key={tab.id} type="button" role="tab" className="pm-scope-tab" data-testid={tab.testId} aria-selected={scopeTab === tab.id} onClick={() => setScopeTab(tab.id)}>
              {t(tab.labelKey)}
            </button>
          ))}
        </div>

        <div className="pm-search-row">
          <div className="pm-search-field">
            <Icon name="search" size="xs" />
            <input ref={searchRef} type="search" className="pm-search-field__input" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); setDebouncedQuery(''); } }} placeholder={t('pmSearchPlaceholder')} aria-label={t('pmSearchAria')} spellCheck={false} />
            {query.length > 0 && (
              <button type="button" className="kite-field__clear" onClick={() => { setQuery(''); setDebouncedQuery(''); searchRef.current?.focus(); }} aria-label={t('commonClearSearch')}>
                <Icon name="close" size="xs" />
              </button>
            )}
          </div>
          <button type="button" className="prm-panel__icon-btn prm-panel__icon-btn--md" onClick={() => { setDebouncedQuery(query); void data.loadObservations(query); void data.loadConflictsAndHealth(); }} disabled={data.loading || data.conflictsLoading} aria-label={t('pmRefreshAria')} title={t('pmRefreshAria')}>
            <Icon icon={RefreshCw} size="xs" className={data.loading || data.conflictsLoading ? 'prm-spin' : undefined} />
          </button>
        </div>

        <div className="pm-filter-pills" role="group" aria-label={t('pmCategoryAria')}>
          {CATEGORY_FILTERS.map((opt) => (
            <button key={opt.id} type="button" className="pm-filter-pill" data-testid={opt.testId} aria-pressed={category === opt.id} onClick={() => setCategory(opt.id)}>
              {t(opt.labelKey)}
              {opt.id === 'review' && (memoryStats?.reviewDueCount ?? 0) > 0 ? ` (${memoryStats?.reviewDueCount})` : ''}
              {opt.id === 'conflicts' && data.conflicts.length > 0 ? ` (${data.conflicts.length})` : ''}
            </button>
          ))}
        </div>

        <div className="pm-actions-bar">
          <button type="button" className="prm-action-btn prm-action-btn--primary" data-testid="pm-sync-odds-btn" onClick={() => void handleSyncOdds()} disabled={data.syncing}>
            <Icon icon={RefreshCw} size="xs" className={data.syncing ? 'prm-spin' : undefined} />
            <span>{data.syncing ? t('pmSyncing') : t('pmSyncOdds')}</span>
          </button>
          <button type="button" className="prm-action-btn" data-testid="pm-git-export-btn" onClick={() => void handleGitSync('export')} disabled={data.gitSyncing !== null}>
            <Icon icon={Upload} size="xs" />
            <span>{data.gitSyncing === 'export' ? t('pmGitSyncing') : t('pmGitExport')}</span>
          </button>
          <button type="button" className="prm-action-btn" data-testid="pm-git-import-btn" onClick={() => void handleGitSync('import')} disabled={data.gitSyncing !== null}>
            <Icon icon={Download} size="xs" />
            <span>{data.gitSyncing === 'import' ? t('pmGitSyncing') : t('pmGitImport')}</span>
          </button>
          <button type="button" className="prm-action-btn" data-testid="pm-import-toggle" aria-expanded={showImport} onClick={() => setShowImport((prev) => !prev)}>
            <Icon icon={Database} size="xs" />
            <span>{t('pmImportExternalDb')}</span>
          </button>
          {vpsSync.active && (
            <span className={`pm-doctor-badge ${vpsSync.hasError ? 'pm-doctor-badge--warn' : ''}`} data-testid="pm-vps-sync-badge" title={`${t('pmVpsSyncTooltip', { pushed: vpsSync.pushed, pulled: vpsSync.pulled })}${vpsSync.errorMessage ? ` — ${vpsSync.errorMessage}` : ''}`}>
              <Icon icon={Cloud} size="xs" />
              <span>{t('pmVpsSyncActiveBadge')}</span>
            </span>
          )}
          {data.doctorReport && (!data.doctorReport.healthy || doctorIssues.length > 0) && (
            <span className="pm-doctor-badge pm-doctor-badge--warn" data-testid="pm-doctor-badge" title={doctorIssues.map((c) => `${c.name}: ${c.detail}`).join('\n') || t('pmDoctorIssuesTitle')}>
              <Icon icon={AlertTriangle} size="xs" />
              <span>{t(doctorIssueCount === 1 ? 'pmDoctorIssuesBadgeOne' : 'pmDoctorIssuesBadge', { count: doctorIssueCount })}</span>
            </span>
          )}
        </div>

        {selectedObservations.length > 0 && category !== 'conflicts' && (
          <div className="pm-consolidate-bar" data-testid="pm-consolidate-bar">
            <button type="button" className="prm-action-btn prm-action-btn--primary" data-testid="pm-consolidate-open-btn" disabled={selectedObservations.length < 2} onClick={() => setShowConsolidate(true)}>
              <Icon icon={Layers} size="xs" />
              <span>{t('pmConsolidateAction', { count: selectedObservations.length })}</span>
            </button>
            <button type="button" className="prm-action-btn" onClick={() => setSelectedIds([])}>{t('pmConsolidateClear')}</button>
          </div>
        )}

        {showImport && (
          <form className="pm-import-box" data-testid="pm-import-panel" onSubmit={handleImportDb}>
            <div className="pm-import-box__row">
              <input type="text" className="pm-text-input" value={dbPath} onChange={(e) => setDbPath(e.target.value)} placeholder={t('pmDbPathPlaceholder')} aria-label={t('pmDbPathAria')} />
            </div>
            <div className="pm-import-box__row">
              <input type="text" className="pm-text-input" value={sourceProject} onChange={(e) => setSourceProject(e.target.value)} placeholder={t('pmSourceProjectPlaceholder')} aria-label={t('pmSourceProjectPlaceholder')} />
              <button type="submit" className="prm-action-btn prm-action-btn--primary" disabled={data.importing}>
                <span>{data.importing ? t('pmImporting') : t('pmImportBtn')}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {data.notice && <div className="prm-notice" role="status" data-testid="pm-notice">{data.notice}</div>}
      {data.error && (
        <div className="prm-error" role="alert" data-testid="pm-error">
          <span>{data.error}</span>
          <button type="button" className="prm-action-btn" onClick={() => void data.loadObservations()}>{t('commonRetry')}</button>
        </div>
      )}

      {timelineObsId !== null && (
        <ProjectMemoryTimelineDrawer cwd={scopeTab === 'project' ? cwd : ''} allowCrossProject={scopeTab !== 'project'} observationId={timelineObsId} onSelectObservation={setTimelineObsId} onClose={() => setTimelineObsId(null)} />
      )}

      {category === 'conflicts' ? (
        <ProjectMemoryConflictQueue cwd={cwd} conflicts={data.conflicts} loading={data.conflictsLoading} onJudged={handleJudged} onError={data.setError} />
      ) : (
        <>
          {data.loading && data.observations.length === 0 && <div aria-busy="true"><div className="prm-skeleton" /></div>}
          {!data.loading && data.observations.length === 0 && (
            <div className="prm-empty" data-testid="pm-empty">
              <h3 className="prm-empty__title">{t('pmEmptyTitle')}</h3>
              <p className="prm-empty__desc">{t('pmEmptyDesc')}</p>
            </div>
          )}

          {data.observations.map((obs) => {
            const needsReview = obs.status === 'needs_review' || Boolean(obs.needsReview);
            const key = String(obs.id);
            const isBusy = data.busyId === key;
            const isExpanded = Boolean(data.expandedIds[key]);
            const detail = data.detailsById[key];
            const detailObs = detail?.observation ?? obs;
            const sourceMdRef = detailObs.sourceRef?.endsWith('.md') ? detailObs.sourceRef : null;
            const isSelected = selectedIds.includes(key);
            return (
              <PanelCard key={key} surface="elevated" padding="sm" className={`pm-obs-card ${isSelected ? 'pm-obs-card--selected' : ''}`} data-testid={`pm-obs-card-${obs.id}`}>
                <div className="pm-obs-card__header">
                  <div className="pm-obs-card__title-row">
                    <input type="checkbox" className="pm-obs-checkbox" data-testid={`pm-select-obs-${obs.id}`} checked={isSelected} onChange={() => toggleSelected(key)} aria-label={t('pmSelectForConsolidateAria', { title: obs.title })} />
                    <h4 className="pm-obs-card__title">{obs.title}</h4>
                  </div>
                  <span className="prm-pill">{obs.obsType}</span>
                </div>
                <div className="pm-obs-card__meta">
                  {obs.topicKey && <span className="pm-topic-chip">{obs.topicKey}</span>}
                  {obs.scope && obs.scope !== 'project' && <span className="prm-pill">{obs.scope}</span>}
                  <span className="prm-ratio-badge">{t('pmRevCount', { count: obs.revisionCount })}</span>
                  {needsReview && <span className="prm-pill prm-pill--warn">{t('pmNeedsReview')}</span>}
                </div>
                <p className="pm-obs-card__content">{obs.content}</p>
                <div className="pm-obs-card__actions">
                  <button type="button" className="prm-action-btn" data-testid={`pm-timeline-btn-${obs.id}`} onClick={() => setTimelineObsId(Number(obs.id))}>
                    <Icon icon={Clock} size="xs" />
                    <span>{t('pmTimelineBtn')}</span>
                  </button>
                  <button type="button" className="prm-action-btn" aria-expanded={isExpanded} onClick={() => void data.toggleDetail(obs)}>
                    <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size="xs" />
                    <span>{t('pmViewDetailGraph')}</span>
                  </button>
                  <button type="button" className={`prm-action-btn prm-action-btn--pill ${obs.pinned ? 'prm-action-btn--primary' : ''}`} disabled={isBusy} aria-pressed={obs.pinned} onClick={() => void data.runObsAction(obs.id, t('pmPinError'), async () => { await pinProjectMemoryObservation(obs.id, !obs.pinned); })}>
                    <Icon icon={Pin} size="xs" />
                    <span>{obs.pinned ? t('pmPinned') : t('pmPin')}</span>
                  </button>
                  {needsReview && (
                    <button type="button" className="prm-action-btn prm-action-btn--pill prm-action-btn--done" disabled={isBusy} onClick={() => void data.runObsAction(obs.id, t('pmReviewError'), async () => { await markProjectMemoryReviewed(obs.id); }, true)}>
                      <Icon icon={Check} size="xs" />
                      <span>{t('pmMarkReviewed')}</span>
                    </button>
                  )}
                </div>
                {isExpanded && (
                  <div className="pm-obs-detail" data-testid={`pm-obs-detail-${obs.id}`}>
                    {detail?.loading && <span className="prm-card__meta">{t('pmLoadingDetail')}</span>}
                    {detail?.error && <span className="prm-card__meta">{detail.error}</span>}
                    {!detail?.loading && (
                      <>
                        <div className="pm-obs-detail__meta">
                          <span>{t('pmDetailMeta', { revs: detailObs.revisionCount, history: detail?.versions.length ?? 0 })}</span>
                          {sourceMdRef && (
                            <button type="button" className="prm-action-btn" onClick={() => onOpenFile?.(sourceMdRef)}>
                              <Icon icon={FileText} size="xs" />
                              <span>{t('commonOpenMd')}</span>
                            </button>
                          )}
                        </div>
                        {detail && detail.relations.length > 0 ? (
                          <div className="pm-obs-relations" role="list" aria-label={t('pmGraphRelationsAria')}>
                            {detail.relations.map((rel) => (
                              <div key={String(rel.id)} className="pm-obs-relation" role="listitem">
                                <span className="prm-pill">{rel.relation}</span>
                                <span className="pm-obs-relation__target">{String(rel.sourceId) === key ? (rel.targetTitle ?? `#${rel.targetId}`) : (rel.sourceTitle ?? `#${rel.sourceId}`)}</span>
                                {rel.reason && <span>· {rel.reason}</span>}
                              </div>
                            ))}
                          </div>
                        ) : <span className="prm-card__meta">{t('pmNoGraphRelations')}</span>}
                      </>
                    )}
                  </div>
                )}
              </PanelCard>
            );
          })}
        </>
      )}

      {showConsolidate && selectedObservations.length >= 2 && (
        <ProjectMemoryConsolidateModal cwd={cwd} scope={scopeTab === 'all' ? 'project' : scopeTab} selectedObservations={selectedObservations} onConsolidated={handleConsolidated} onClose={() => setShowConsolidate(false)} />
      )}
    </div>
  );
};

export default ProjectMemoryTab;
