import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Database, FileText, Pin, RefreshCw } from 'lucide-react';
import {
  importProjectMemoryDb,
  listProjectMemoryReviewQueue,
  markProjectMemoryReviewed,
  pinProjectMemoryObservation,
  searchProjectMemory,
  syncProjectMemoryOdds,
  type ProjectMemoryObservationDto,
} from '../../../lib/ipc/projectMemory';
import type { ProjectMemoryStatsDto } from '../../../lib/ipc/projectRoadmap';
import {
  extractErrorMessage,
  loadProjectMemoryDetail,
  type ExpandedObsDetailState,
} from '../../../lib/panels/projectRoadmapData';
import { Icon } from '../../ui/Icon';
import { PanelCard } from '../../ui/PanelPrimitives';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

export type MemoryCategoryFilter = 'all' | 'decision' | 'lesson' | 'architecture' | 'review';

const CATEGORY_FILTERS: ReadonlyArray<{
  id: MemoryCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'pmFilterAll' },
  { id: 'decision', labelKey: 'pmFilterDecision' },
  { id: 'lesson', labelKey: 'pmFilterLesson' },
  { id: 'architecture', labelKey: 'pmFilterArchitecture' },
  { id: 'review', labelKey: 'pmFilterReview' },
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
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState<MemoryCategoryFilter>('all');
  const [observations, setObservations] = useState<ProjectMemoryObservationDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [dbPath, setDbPath] = useState('');
  const [sourceProject, setSourceProject] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [detailsById, setDetailsById] = useState<Record<string, ExpandedObsDetailState>>({});

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (query === debouncedQuery) return undefined;
    const timer = setTimeout(() => setDebouncedQuery(query), 180);
    return () => clearTimeout(timer);
  }, [debouncedQuery, query]);

  const loadObservations = useCallback(async (queryOverride?: string) => {
    const activeQuery = queryOverride ?? debouncedQuery;
    const seq = ++seqRef.current;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const rows =
        category === 'review'
          ? await listProjectMemoryReviewQueue(cwd, 50)
          : await searchProjectMemory({ cwd, query: activeQuery, obsType: category === 'all' ? null : category, limit: 50 });
      if (!mountedRef.current || seq !== seqRef.current) return;
      const trimmed = activeQuery.trim().toLowerCase();
      const filtered =
        category === 'review' && trimmed
          ? rows.filter((item) => [item.title, item.content, item.topicKey ?? ''].some((v) => v.toLowerCase().includes(trimmed)))
          : rows;
      setObservations(filtered);
    } catch (err) {
      console.warn('[ProjectMemoryTab] Failed to load project memory:', err);
      if (mountedRef.current && seq === seqRef.current) {
        setError(extractErrorMessage(err, t('pmQueryError')));
      }
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }, [category, cwd, debouncedQuery, t]);

  useEffect(() => { void loadObservations(); }, [loadObservations]);

  const handleToggleDetail = useCallback(async (obs: ProjectMemoryObservationDto) => {
    const key = String(obs.id);
    const nextOpen = !expandedIds[key];
    setExpandedIds((prev) => ({ ...prev, [key]: nextOpen }));
    if (!nextOpen) return;

    const existing = detailsById[key];
    if (existing && !existing.error && (existing.observation || existing.loading)) return;

    setDetailsById((prev) => ({ ...prev, [key]: { loading: true, versions: [], relations: [] } }));
    try {
      const detail = await loadProjectMemoryDetail(obs);
      if (!mountedRef.current) return;
      setDetailsById((prev) => ({ ...prev, [key]: { loading: false, ...detail } }));
    } catch (err) {
      console.warn('[ProjectMemoryTab] Failed to load observation detail:', err);
      if (!mountedRef.current) return;
      setDetailsById((prev) => ({
        ...prev,
        [key]: { loading: false, error: extractErrorMessage(err, t('pmDetailError')), versions: [], relations: [] },
      }));
    }
  }, [detailsById, expandedIds, t]);

  const runObsAction = useCallback(
    async (id: string | number, fallback: string, fn: () => Promise<void>, refreshRoadmap = false) => {
      setBusyId(String(id));
      setError(null);
      try {
        await fn();
        await loadObservations();
        if (refreshRoadmap) onSynced?.();
      } catch (err) {
        console.warn('[ProjectMemoryTab] Action failed:', err);
        if (mountedRef.current) setError(extractErrorMessage(err, fallback));
      } finally {
        if (mountedRef.current) setBusyId(null);
      }
    },
    [loadObservations, onSynced]
  );

  const handleSyncOdds = useCallback(async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await syncProjectMemoryOdds(cwd, false);
      if (mountedRef.current) {
        const changed = (res.addedCount ?? 0) + (res.updatedCount ?? 0);
        const skippedFiles = res.skippedFiles ?? 0;
        const count = res.syncedFiles ?? res.syncedCount ?? res.observationCount ?? changed;
        if (changed > 0) {
          setNotice(t('pmSyncCompletedWithChanges', { count, changed }));
        } else if (skippedFiles > 0) {
          setNotice(t('pmSyncUpToDate', { skipped: skippedFiles }));
        } else {
          setNotice(t('pmSyncCompletedCount', { count }));
        }
      }
      setDebouncedQuery(query);
      await loadObservations(query);
      onSynced?.();
    } catch (err) {
      console.warn('[ProjectMemoryTab] Failed to sync ODDs:', err);
      if (mountedRef.current) setError(extractErrorMessage(err, t('pmSyncError')));
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }, [cwd, loadObservations, onSynced, query, t]);

  const handleImportDb = useCallback(async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dbPath.trim()) {
      setError(t('pmImportMissingPath'));
      return;
    }
    setImporting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await importProjectMemoryDb({ dbPath, cwd, sourceProject: sourceProject.trim() || null });
      if (mountedRef.current) {
        const imported = res.importedObservations ?? res.importedCount ?? 0;
        const skipped = res.skippedObservations ?? res.skippedCount ?? 0;
        setNotice(t('pmImportSuccess', { imported, skipped }));
        setDbPath('');
        setShowImport(false);
      }
      await loadObservations();
      onSynced?.();
    } catch (err) {
      console.warn('[ProjectMemoryTab] Failed to import SQLite DB:', err);
      if (mountedRef.current) setError(extractErrorMessage(err, t('pmImportError')));
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }, [cwd, dbPath, loadObservations, onSynced, sourceProject, t]);

  return (
    <div className="pm-tab" data-testid="project-memory-tab">
      <div className="pm-controls">
        <div className="pm-search-row">
          <div className="pm-search-field">
            <Icon name="search" size="xs" />
            <input
              ref={searchRef}
              type="search"
              className="pm-search-field__input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); setDebouncedQuery(''); }
              }}
              placeholder={t('pmSearchPlaceholder')}
              aria-label={t('pmSearchAria')}
              spellCheck={false}
            />
            {query.length > 0 && (
              <button
                type="button"
                className="kite-field__clear"
                onClick={() => { setQuery(''); setDebouncedQuery(''); searchRef.current?.focus(); }}
                aria-label={t('commonClearSearch')}
              >
                <Icon name="close" size="xs" />
              </button>
            )}
          </div>
          <button
            type="button"
            className="prm-panel__icon-btn prm-panel__icon-btn--md"
            onClick={() => { setDebouncedQuery(query); void loadObservations(query); }}
            disabled={loading}
            aria-label={t('pmRefreshAria')}
            title={t('pmRefreshAria')}
          >
            <Icon icon={RefreshCw} size="xs" className={loading ? 'prm-spin' : undefined} />
          </button>
        </div>

        <div className="pm-filter-pills" role="group" aria-label={t('pmCategoryAria')}>
          {CATEGORY_FILTERS.map((opt) => (
            <button key={opt.id} type="button" className="pm-filter-pill" aria-pressed={category === opt.id} onClick={() => setCategory(opt.id)}>
              {t(opt.labelKey)}
              {opt.id === 'review' && (memoryStats?.reviewDueCount ?? 0) > 0 ? ` (${memoryStats?.reviewDueCount})` : ''}
            </button>
          ))}
        </div>

        <div className="pm-actions-bar">
          <button type="button" className="prm-action-btn prm-action-btn--primary" data-testid="pm-sync-odds-btn" onClick={() => void handleSyncOdds()} disabled={syncing}>
            <Icon icon={RefreshCw} size="xs" className={syncing ? 'prm-spin' : undefined} />
            <span>{syncing ? t('pmSyncing') : t('pmSyncOdds')}</span>
          </button>
          <button type="button" className="prm-action-btn" data-testid="pm-import-toggle" aria-expanded={showImport} onClick={() => setShowImport((prev) => !prev)}>
            <Icon icon={Database} size="xs" />
            <span>{t('pmImportSqlite')}</span>
          </button>
        </div>

        {showImport && (
          <form className="pm-import-box" data-testid="pm-import-panel" onSubmit={handleImportDb}>
            <div className="pm-import-box__row">
              <input type="text" className="pm-text-input" value={dbPath} onChange={(e) => setDbPath(e.target.value)} placeholder={t('pmDbPathPlaceholder')} aria-label={t('pmDbPathAria')} />
            </div>
            <div className="pm-import-box__row">
              <input type="text" className="pm-text-input" value={sourceProject} onChange={(e) => setSourceProject(e.target.value)} placeholder={t('pmSourceProjectPlaceholder')} aria-label={t('pmSourceProjectPlaceholder')} />
              <button type="submit" className="prm-action-btn prm-action-btn--primary" disabled={importing}>
                <span>{importing ? t('pmImporting') : t('pmImportBtn')}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {notice && <div className="prm-notice" role="status" data-testid="pm-notice">{notice}</div>}

      {error && (
        <div className="prm-error" role="alert" data-testid="pm-error">
          <span>{error}</span>
          <button type="button" className="prm-action-btn" onClick={() => void loadObservations()}>{t('commonRetry')}</button>
        </div>
      )}

      {loading && observations.length === 0 && <div aria-busy="true"><div className="prm-skeleton" /></div>}

      {!loading && observations.length === 0 && (
        <div className="prm-empty" data-testid="pm-empty">
          <h3 className="prm-empty__title">{t('pmEmptyTitle')}</h3>
          <p className="prm-empty__desc">{t('pmEmptyDesc')}</p>
        </div>
      )}

      {observations.map((obs) => {
        const needsReview = obs.status === 'needs_review' || Boolean(obs.needsReview);
        const isBusy = busyId === String(obs.id);
        const key = String(obs.id);
        const isExpanded = Boolean(expandedIds[key]);
        const detail = detailsById[key];
        const detailObs = detail?.observation ?? obs;
        const sourceMdRef = detailObs.sourceRef?.endsWith('.md') ? detailObs.sourceRef : null;
        return (
          <PanelCard key={key} surface="elevated" padding="sm" className="pm-obs-card" data-testid={`pm-obs-card-${obs.id}`}>
            <div className="pm-obs-card__header">
              <h4 className="pm-obs-card__title">{obs.title}</h4>
              <span className="prm-pill">{obs.obsType}</span>
            </div>
            <div className="pm-obs-card__meta">
              {obs.topicKey && <span className="pm-topic-chip">{obs.topicKey}</span>}
              <span className="prm-ratio-badge">{t('pmRevCount', { count: obs.revisionCount })}</span>
              {needsReview && <span className="prm-pill prm-pill--warn">{t('pmNeedsReview')}</span>}
            </div>
            <p className="pm-obs-card__content">{obs.content}</p>
            <div className="pm-obs-card__actions">
              <button type="button" className="prm-action-btn" aria-expanded={isExpanded} onClick={() => void handleToggleDetail(obs)}>
                <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size="xs" />
                <span>{t('pmViewDetailGraph')}</span>
              </button>
              <button
                type="button"
                className={`prm-action-btn prm-action-btn--pill ${obs.pinned ? 'prm-action-btn--primary' : ''}`}
                disabled={isBusy}
                aria-pressed={obs.pinned}
                onClick={() => void runObsAction(obs.id, t('pmPinError'), async () => { await pinProjectMemoryObservation(obs.id, !obs.pinned); })}
              >
                <Icon icon={Pin} size="xs" />
                <span>{obs.pinned ? t('pmPinned') : t('pmPin')}</span>
              </button>
              {needsReview && (
                <button
                  type="button"
                  className="prm-action-btn prm-action-btn--pill prm-action-btn--done"
                  disabled={isBusy}
                  onClick={() => void runObsAction(obs.id, t('pmReviewError'), async () => { await markProjectMemoryReviewed(obs.id); }, true)}
                >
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
                      <span>
                        {t('pmDetailMeta', {
                          revs: detailObs.revisionCount,
                          history: detail?.versions.length ?? 0,
                        })}
                      </span>
                      {sourceMdRef && (
                        <button type="button" className="prm-action-btn" onClick={() => onOpenFile?.(sourceMdRef)}>
                          <Icon icon={FileText} size="xs" />
                          <span>{t('commonOpenMd')}</span>
                        </button>
                      )}
                    </div>
                    {detail && detail.relations.length > 0 ? (
                      <div className="pm-obs-relations" role="list" aria-label={t('pmGraphRelationsAria')}>
                        {detail.relations.map((rel) => {
                          const targetLabel = String(rel.sourceId) === key ? (rel.targetTitle ?? `#${rel.targetId}`) : (rel.sourceTitle ?? `#${rel.sourceId}`);
                          return (
                            <div key={String(rel.id)} className="pm-obs-relation" role="listitem">
                              <span className="prm-pill">{rel.relation}</span>
                              <span className="pm-obs-relation__target">{targetLabel}</span>
                              {rel.reason && <span>· {rel.reason}</span>}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span className="prm-card__meta">{t('pmNoGraphRelations')}</span>
                    )}
                  </>
                )}
              </div>
            )}
          </PanelCard>
        );
      })}
    </div>
  );
};

export default ProjectMemoryTab;
