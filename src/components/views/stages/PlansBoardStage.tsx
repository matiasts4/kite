import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  CheckSquare,
  CircleDashed,
  FileCode2,
  FileText,
  Folder,
  FolderKanban,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  filterPlansBoardColumns,
  usePlansBoardData,
  type PlanBoardColumnId,
  type PlanBoardItem,
  type PlanBoardSourceFilter,
} from '../../../lib/stages/plansBoardData';
import { openPanelInRegion } from '../../../lib/panels/panelCommands';
import { OPEN_RIGHT_DOCK_FILE_EVENT } from '../../../lib/filePreviewNav';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import './plans-board-stage.css';

export interface PlansBoardStageProps {
  workspacePath?: string | null;
  workspaceName?: string | null;
  onOpenThread?: (threadId: string) => void;
  onOpenCommandCenter?: () => void;
  onCloseStage: () => void;
}

interface ColumnConfig {
  id: PlanBoardColumnId;
  titleKey: BrowserMarketplacePanelsMessageKey;
  emptyTitleKey: BrowserMarketplacePanelsMessageKey;
  emptyHintKey: BrowserMarketplacePanelsMessageKey;
}

const COLUMNS: readonly ColumnConfig[] = [
  {
    id: 'pending',
    titleKey: 'pbColPendingTitle',
    emptyTitleKey: 'pbColPendingEmptyTitle',
    emptyHintKey: 'pbColPendingEmptyHint',
  },
  {
    id: 'in-progress',
    titleKey: 'pbColInProgressTitle',
    emptyTitleKey: 'pbColInProgressEmptyTitle',
    emptyHintKey: 'pbColInProgressEmptyHint',
  },
  {
    id: 'done',
    titleKey: 'pbColDoneTitle',
    emptyTitleKey: 'pbColDoneEmptyTitle',
    emptyHintKey: 'pbColDoneEmptyHint',
  },
];

const SOURCE_OPTIONS: ReadonlyArray<{
  id: PlanBoardSourceFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'pbSourceAll' },
  { id: 'ticket', labelKey: 'pbSourceTasks' },
  { id: 'spec', labelKey: 'pbSourceSpecs' },
];

function deriveWorkspaceLabel(
  workspaceName?: string | null,
  workspacePath?: string | null
): string | null {
  const trimmedName = workspaceName?.trim();
  if (trimmedName) return trimmedName;
  const trimmedPath = workspacePath?.trim();
  if (!trimmedPath) return null;
  const segments = trimmedPath.replace(/[\\/]+$/, '').split(/[\\/]/);
  return segments[segments.length - 1] || trimmedPath;
}

function clampProgressPercent(completed: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
}

function ColumnEmptyIcon({ columnId }: { columnId: PlanBoardColumnId }) {
  if (columnId === 'done') {
    return <CheckCircle2 size={18} aria-hidden="true" />;
  }
  if (columnId === 'in-progress') {
    return <Sparkles size={18} aria-hidden="true" />;
  }
  return <CircleDashed size={18} aria-hidden="true" />;
}

interface PlanCardProps {
  item: PlanBoardItem;
  isSelected: boolean;
  onSelectCard: (item: PlanBoardItem) => void;
  onOpenThread?: (threadId: string) => void;
}

function PlanBoardCard({ item, isSelected, onSelectCard, onOpenThread }: PlanCardProps) {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const hasChecks = item.totalChecks > 0;
  const pct = clampProgressPercent(item.completedChecks, item.totalChecks);
  const isComplete = hasChecks && item.completedChecks >= item.totalChecks;
  const threadId = item.threadId;

  return (
    <article
      className={`plans-board__card plans-board__card--interactive${
        isSelected ? ' plans-board__card--selected' : ''
      }`}
      data-testid={`plan-card-${item.id}`}
      data-source={item.source}
      data-selected={isSelected ? 'true' : undefined}
      tabIndex={0}
      onClick={() => onSelectCard(item)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelectCard(item);
        }
      }}
    >
      <div className="plans-board__card-top">
        <span
          className={`plans-board__source-badge plans-board__source-badge--${item.source}`}
        >
          {item.source === 'ticket' ? (
            <>
              <CheckSquare size={11} aria-hidden="true" />
              {t('pbBadgeTask')}
            </>
          ) : (
            <>
              <FileText size={11} aria-hidden="true" />
              {t('pbBadgeSpec')}
            </>
          )}
        </span>

        <span
          className={`plans-board__status-pill plans-board__status-pill--${item.column}`}
          title={item.statusLabel}
        >
          {item.statusLabel}
        </span>
      </div>

      <h3 className="plans-board__card-title" title={item.title}>
        {item.title}
      </h3>

      {hasChecks && (
        <div className="plans-board__progress">
          <div className="plans-board__progress-header">
            <span>
              {t('pbChecksCount', {
                done: item.completedChecks,
                total: item.totalChecks,
              })}
            </span>
            <span>{pct}%</span>
          </div>
          <div className="plans-board__progress-track">
            <div
              className={`plans-board__progress-fill${
                isComplete ? ' plans-board__progress-fill--done' : ''
              }`}
              role="progressbar"
              aria-label={t('pbChecklistProgressAria', { title: item.title })}
              aria-valuemin={0}
              aria-valuemax={item.totalChecks}
              aria-valuenow={Math.min(item.completedChecks, item.totalChecks)}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {(item.engine || item.path) && (
        <div className="plans-board__card-meta">
          {item.engine && (
            <div className="plans-board__meta-row" title={item.engine}>
              <Bot size={12} className="plans-board__meta-icon" aria-hidden="true" />
              <span className="plans-board__meta-engine">{item.engine}</span>
            </div>
          )}
          {item.path && (
            <div className="plans-board__meta-row" title={item.path}>
              <FileCode2 size={12} className="plans-board__meta-icon" aria-hidden="true" />
              <span className="plans-board__meta-code">{item.path}</span>
            </div>
          )}
        </div>
      )}

      {threadId && (
        <div className="plans-board__card-footer">
          <button
            type="button"
            className="plans-board__thread-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpenThread?.(threadId);
            }}
            disabled={!onOpenThread}
          >
            <MessageSquare size={12} aria-hidden="true" />
            {t('commonOpenThread')}
          </button>
        </div>
      )}
    </article>
  );
}

export function PlansBoardStage({
  workspacePath,
  workspaceName,
  onOpenThread,
  onOpenCommandCenter,
  onCloseStage,
}: PlansBoardStageProps) {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { columns, totalCount, loading, error, refresh } = usePlansBoardData(workspacePath);
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<PlanBoardSourceFilter>('all');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);

  const handleSelectCard = (item: PlanBoardItem) => {
    setSelectedItemId(item.id);
    const trimmedPath = item.path?.trim() || null;

    if (item.source === 'spec') {
      openPanelInRegion('odd-tracker', 'bottom-drawer', {
        source: 'plans-board',
        payload: {
          itemId: item.id,
          title: item.title,
          path: trimmedPath,
          workspacePath: workspacePath ?? null,
        },
      });
      if (trimmedPath && /\.md$/i.test(trimmedPath)) {
        const filePayload = {
          candidate: trimmedPath,
          filePath: trimmedPath,
          workspaceId: workspacePath ?? null,
          preferRendered: true,
          collapseTree: true,
          region: 'bottom-drawer' as const,
        };
        openPanelInRegion('files', 'bottom-drawer', {
          source: 'plans-board',
          payload: filePayload,
        });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(OPEN_RIGHT_DOCK_FILE_EVENT, {
              detail: filePayload,
            })
          );
        }
      }
      return;
    }

    if (trimmedPath) {
      const filePayload = {
        candidate: trimmedPath,
        filePath: trimmedPath,
        taskId: item.id,
        threadId: item.threadId,
        workspaceId: workspacePath ?? null,
        preferRendered: true,
        collapseTree: true,
        region: 'bottom-drawer' as const,
      };
      openPanelInRegion('files', 'bottom-drawer', {
        source: 'plans-board',
        payload: filePayload,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(OPEN_RIGHT_DOCK_FILE_EVENT, {
            detail: filePayload,
          })
        );
      }
      return;
    }

    openPanelInRegion('diffs', 'bottom-drawer', {
      source: 'plans-board',
      payload: {
        taskId: item.id,
        title: item.title,
        threadId: item.threadId,
        workspaceId: workspacePath ?? null,
        workspaceName: workspaceName ?? null,
      },
    });
  };

  const workspaceLabel = useMemo(
    () => deriveWorkspaceLabel(workspaceName, workspacePath),
    [workspaceName, workspacePath]
  );

  const sourceCounts = useMemo(() => {
    const allItems = [...columns.pending, ...columns['in-progress'], ...columns.done];
    let ticket = 0;
    let spec = 0;
    for (const item of allItems) {
      if (item.source === 'ticket') ticket += 1;
      else spec += 1;
    }
    return {
      all: allItems.length,
      ticket,
      spec,
    };
  }, [columns]);

  const filteredColumns = useMemo(
    () => filterPlansBoardColumns(columns, searchQuery, sourceFilter),
    [columns, searchQuery, sourceFilter]
  );

  const filteredCount = useMemo(
    () =>
      filteredColumns.pending.length +
      filteredColumns['in-progress'].length +
      filteredColumns.done.length,
    [filteredColumns]
  );

  const hasActiveFilters = searchQuery.trim().length > 0 || sourceFilter !== 'all';
  const showInitialSkeleton = loading && totalCount === 0;

  const handleResetFilters = () => {
    setSearchQuery('');
    setSourceFilter('all');
  };

  return (
    <div
      className="plans-board-stage"
      data-testid="plans-board-stage"
      aria-busy={loading ? 'true' : 'false'}
    >
      <header className="plans-board__header">
        <div className="plans-board__identity">
          <span className="plans-board__emblem" aria-hidden="true">
            <FolderKanban size={15} />
          </span>
          <h1 className="plans-board__title">{t('pbTitle')}</h1>
          {workspaceLabel && (
            <span
              className="plans-board__workspace-pill"
              title={workspacePath || workspaceLabel}
              data-testid="plans-board-workspace-pill"
            >
              <Folder size={12} aria-hidden="true" />
              <span className="plans-board__workspace-pill-text">{workspaceLabel}</span>
            </span>
          )}
          <span
            className="plans-board__total-badge"
            data-testid="plans-board-total-badge"
          >
            {hasActiveFilters
              ? `${filteredCount} / ${totalCount} ${t(totalCount === 1 ? 'pbItemOne' : 'pbItemMany')}`
              : `${totalCount} ${t(totalCount === 1 ? 'pbItemOne' : 'pbItemMany')}`}
          </span>
        </div>

        <div className="plans-board__actions">
          {onOpenCommandCenter && (
            <button
              type="button"
              className="plans-board__action-btn"
              onClick={onOpenCommandCenter}
            >
              <Activity size={13} aria-hidden="true" />
              {t('commonCommandCenter')}
            </button>
          )}

          <button
            type="button"
            className="plans-board__action-btn"
            onClick={() => void refresh()}
            disabled={loading}
            aria-label={t('pbRefreshAria')}
          >
            <RefreshCw
              size={13}
              className={loading ? 'plans-board__spin' : undefined}
              aria-hidden="true"
            />
            {t('commonRefresh')}
          </button>

          <button
            type="button"
            className="plans-board__action-btn plans-board__action-btn--back"
            onClick={onCloseStage}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            {t('commonBackToWorkspace')}
          </button>
        </div>
      </header>

      <div className="plans-board__toolbar">
        <div className="plans-board__toolbar-left">
          <div className="plans-board__search">
            <Search size={13} className="plans-board__search-icon" aria-hidden="true" />
            <input
              type="search"
              className="plans-board__search-input"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t('pbSearchPlaceholder')}
              aria-label={t('pbSearchAria')}
            />
            {searchQuery.length > 0 && (
              <button
                type="button"
                className="plans-board__search-clear"
                onClick={() => setSearchQuery('')}
                aria-label={t('commonClearSearch')}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            className="plans-board__segmented"
            role="group"
            aria-label={t('pbSourceFilterAria')}
          >
            {SOURCE_OPTIONS.map((option) => {
              const active = sourceFilter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  className="plans-board__segment-btn"
                  aria-pressed={active}
                  onClick={() => setSourceFilter(option.id)}
                >
                  <span>{t(option.labelKey)}</span>
                  <span className="plans-board__segment-count">
                    {sourceCounts[option.id]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {hasActiveFilters && (
          <div className="plans-board__toolbar-summary">
            <span>{t('pbShowingOfTotal', { filtered: filteredCount, total: totalCount })}</span>
            <button
              type="button"
              className="plans-board__reset-btn"
              onClick={handleResetFilters}
            >
              {t('commonResetFilters')}
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="plans-board__banner" role="alert" data-testid="plans-board-error">
          <div className="plans-board__banner-body">
            <AlertTriangle
              size={15}
              className="plans-board__banner-icon"
              aria-hidden="true"
            />
            <span className="plans-board__banner-text">{error}</span>
          </div>
          <button
            type="button"
            className="plans-board__banner-retry"
            onClick={() => void refresh()}
            disabled={loading}
          >
            <RefreshCw size={12} aria-hidden="true" />
            {t('commonRetry')}
          </button>
        </div>
      )}

      <div className="plans-board__scroll">
        {showInitialSkeleton ? (
          <>
            <div className="plans-board__loading-status" role="status">
              <Loader2 size={14} className="plans-board__spin" aria-hidden="true" />
              <span>{t('pbLoadingStatus')}</span>
            </div>
            <div className="plans-board__grid" aria-hidden="true">
              {COLUMNS.map((col) => (
                <div
                  key={col.id}
                  className={`plans-board__column plans-board__column--${col.id}`}
                >
                  <div className="plans-board__column-header">
                    <div className="plans-board__column-heading">
                      <span className="plans-board__column-dot" />
                      <span className="plans-board__column-title">{t(col.titleKey)}</span>
                    </div>
                    <span className="plans-board__column-count">—</span>
                  </div>
                  <div className="plans-board__column-body">
                    <div className="plans-board__skeleton-card">
                      <div className="plans-board__skeleton-bar plans-board__skeleton-bar--short" />
                      <div className="plans-board__skeleton-bar plans-board__skeleton-bar--wide" />
                      <div className="plans-board__skeleton-bar plans-board__skeleton-bar--mid" />
                    </div>
                    <div className="plans-board__skeleton-card">
                      <div className="plans-board__skeleton-bar plans-board__skeleton-bar--short" />
                      <div className="plans-board__skeleton-bar plans-board__skeleton-bar--wide" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="plans-board__grid">
            {COLUMNS.map((col) => {
              const items = filteredColumns[col.id];
              const colTitle = t(col.titleKey);
              return (
                <section
                  key={col.id}
                  className={`plans-board__column plans-board__column--${col.id}`}
                  aria-label={colTitle}
                  data-testid={`plans-column-${col.id}`}
                >
                  <div className="plans-board__column-header">
                    <div className="plans-board__column-heading">
                      <span className="plans-board__column-dot" aria-hidden="true" />
                      <h2 className="plans-board__column-title">{colTitle}</h2>
                    </div>
                    <span
                      className="plans-board__column-count"
                      data-testid={`plans-column-count-${col.id}`}
                    >
                      {items.length}
                    </span>
                  </div>

                  <div className="plans-board__column-body">
                    {items.length === 0 ? (
                      <div className="plans-board__column-empty">
                        <ColumnEmptyIcon columnId={col.id} />
                        <span className="plans-board__column-empty-title">
                          {hasActiveFilters
                            ? t('pbColFilteredEmptyTitle')
                            : t(col.emptyTitleKey)}
                        </span>
                        <span className="plans-board__column-empty-hint">
                          {hasActiveFilters
                            ? t('pbColFilteredEmptyHint')
                            : t(col.emptyHintKey)}
                        </span>
                      </div>
                    ) : (
                      items.map((item) => (
                        <PlanBoardCard
                          key={item.id}
                          item={item}
                          isSelected={selectedItemId === item.id}
                          onSelectCard={handleSelectCard}
                          onOpenThread={onOpenThread}
                        />
                      ))
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default PlansBoardStage;
