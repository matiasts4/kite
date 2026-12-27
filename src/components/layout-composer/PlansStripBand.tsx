import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  FileText,
  FolderKanban,
  LayoutGrid,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import {
  buildPlansBoardColumns,
  filterPlansBoardColumns,
  usePlansBoardData,
  type PlanBoardColumnId,
  type PlanBoardItem,
  type PlanBoardSourceFilter,
  type RawOddTaskFile,
} from '../../lib/stages/plansBoardData';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { useLayoutOptions } from '../../lib/templates/useSurfaceSlot';
import {
  openLayoutsSettings,
  SELECT_LAYOUT_SPEC_EVENT,
  type LayoutBandBaseProps,
  type SelectLayoutSpecDetail,
} from './layoutComposerTypes';
import './plan-dag-surface.css';

export interface PlansStripBandProps extends LayoutBandBaseProps {
  orientation?: 'side' | 'top';
}

const PLAN_COLUMNS: ReadonlyArray<{ id: PlanBoardColumnId; title: string; tone: string }> = [
  { id: 'in-progress', title: 'In progress', tone: 'accent' },
  { id: 'pending', title: 'Pending', tone: 'neutral' },
  { id: 'done', title: 'Done', tone: 'ok' },
];

export const PlansStripBand: React.FC<PlansStripBandProps> = ({
  orientation = 'top',
  workspaces,
  selectedWorkspaceId,
  onSelectThread,
}) => {
  const layoutOptions = useLayoutOptions('plans');
  const defaultSource: PlanBoardSourceFilter =
    layoutOptions['source-default'] === 'spec' ? 'spec' : 'all';

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const { columns: baseColumns, loading, refresh } = usePlansBoardData(activeWorkspace?.id ?? null);
  const liveOddSpecs = useModHostSlice('oddSpecs');
  const columns = useMemo(() => {
    const hasSpecItems =
      baseColumns['in-progress'].some((item) => item.source === 'spec') ||
      baseColumns.pending.some((item) => item.source === 'spec') ||
      baseColumns.done.some((item) => item.source === 'spec');
    if (hasSpecItems || liveOddSpecs.length === 0) return baseColumns;
    const rawSpecs: RawOddTaskFile[] = liveOddSpecs.map((spec) => {
      const completed = spec.completedTasks ?? 0;
      const total = spec.totalTasks ?? 0;
      const derivedStatus =
        total > 0 && completed >= total
          ? 'completed'
          : completed > 0
            ? 'in_progress'
            : 'pending';
      return {
        slug: spec.slug,
        title: spec.title,
        status: derivedStatus,
        relative_path: spec.relativePath,
        completed_checks: completed,
        total_checks: total,
      };
    });
    const specCols = buildPlansBoardColumns(null, rawSpecs);
    return {
      'in-progress': [...specCols['in-progress'], ...baseColumns['in-progress']],
      pending: [...specCols.pending, ...baseColumns.pending],
      done: [...specCols.done, ...baseColumns.done],
    };
  }, [baseColumns, liveOddSpecs]);
  const totalCount =
    columns.pending.length + columns['in-progress'].length + columns.done.length;
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<PlanBoardSourceFilter>(defaultSource);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const autoSelectedRef = useRef<string | null>(null);

  useEffect(() => {
    setSourceFilter(defaultSource);
  }, [defaultSource]);

  const filtered = useMemo(
    () => filterPlansBoardColumns(columns, searchQuery, sourceFilter),
    [columns, searchQuery, sourceFilter]
  );

  const emitSpecSelection = (item: PlanBoardItem) => {
    if (typeof window === 'undefined') return;
    const detail: SelectLayoutSpecDetail = {
      id: item.id,
      title: item.title,
      path: item.path ?? null,
      threadId: item.threadId ?? null,
      source: item.source,
      completedChecks: item.completedChecks,
      totalChecks: item.totalChecks,
    };
    window.dispatchEvent(new CustomEvent<SelectLayoutSpecDetail>(SELECT_LAYOUT_SPEC_EVENT, { detail }));
  };

  // Seed initial spec preview selection cleanly once workspace specs load.
  useEffect(() => {
    const wsKey = activeWorkspace?.id ?? '__none__';
    if (autoSelectedRef.current === wsKey) return;
    const firstSpec =
      columns['in-progress'].find((i) => i.path) ??
      columns.pending.find((i) => i.path) ??
      columns.done.find((i) => i.path) ??
      null;
    if (firstSpec) {
      autoSelectedRef.current = wsKey;
      setSelectedItemId(firstSpec.id);
      emitSpecSelection(firstSpec);
    }
  }, [activeWorkspace?.id, columns]);

  const handleSelectItem = (item: PlanBoardItem) => {
    setSelectedItemId(item.id);
    emitSpecSelection(item);
    if (item.threadId) {
      onSelectThread(item.threadId);
    }
  };

  return (
    <section
      aria-label="Plans and tasks navigator"
      className={`lsc-plans lsc-plans--editorial${orientation === 'side' ? ' lsc-plans--side' : ''}`}
      data-orientation={orientation}
      data-testid="layout-band-plans-strip"
    >
      <header className="lsc-plans__bar">
        <div className="lsc-plans__identity">
          <FolderKanban size={14} strokeWidth={1.5} className="lsc-plans__icon" aria-hidden="true" />
          <span className="lsc-plans__title">Plans &amp; specs</span>
          <span className="lsc-plans__count">{totalCount}</span>
          {orientation === 'top' && activeWorkspace && (
            <span className="lsc-chip">{activeWorkspace.displayName}</span>
          )}
          {orientation === 'top' && (
            <div className="lsc-plans__filters" role="group" aria-label="Filter source">
              {(['all', 'spec', 'ticket'] as const).map((src) => (
                <button
                  key={src}
                  aria-pressed={sourceFilter === src}
                  className={`lsc-chip${sourceFilter === src ? ' lsc-chip--active' : ''}`}
                  onClick={() => setSourceFilter(src)}
                  type="button"
                >
                  {src === 'all' ? 'All' : src === 'spec' ? 'Specs' : 'Tasks'}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lsc-plans__actions">
          {orientation === 'top' && (
            <label className="lsc-search">
              <Search size={14} strokeWidth={1.5} aria-hidden="true" />
              <input
                aria-label="Filter plans and tasks"
                className="lsc-search__input"
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter specs..."
                type="search"
                value={searchQuery}
              />
            </label>
          )}
          <button
            aria-label="Refresh plans"
            className="lsc-icon-btn"
            disabled={loading}
            onClick={() => void refresh()}
            type="button"
          >
            <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            aria-label="Layouts & Mods"
            className="lsc-icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </header>

      {orientation === 'side' && (
        <div className="lsc-plans__toolbar">
          <label className="lsc-search lsc-search--full">
            <Search size={14} strokeWidth={1.5} aria-hidden="true" />
            <input
              aria-label="Filter plans and tasks"
              className="lsc-search__input"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter specs..."
              type="search"
              value={searchQuery}
            />
          </label>
          <div className="lsc-seg lsc-seg--full" role="group" aria-label="Filter source">
            {(['all', 'spec', 'ticket'] as const).map((src) => (
              <button
                key={src}
                aria-pressed={sourceFilter === src}
                className={`lsc-seg__btn${sourceFilter === src ? ' lsc-seg__btn--active' : ''}`}
                onClick={() => setSourceFilter(src)}
                type="button"
              >
                {src === 'all' ? 'All' : src === 'spec' ? 'Specs' : 'Tasks'}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="lsc-plans__cols">
        {PLAN_COLUMNS.map((col) => {
          const items = filtered[col.id];
          return (
            <div
              key={col.id}
              className={`lsc-plans__col lsc-plans__col--${col.tone}`}
              data-testid={`layout-plans-col-${col.id}`}
            >
              <div className="lsc-plans__col-head">
                <span className="lsc-plans__col-dot" aria-hidden="true" />
                <span className="lsc-plans__col-title">{col.title}</span>
                <span className="lsc-plans__col-count">{items.length}</span>
              </div>
              <div className="lsc-plans__col-list">
                {items.length === 0 ? (
                  <div className="lsc-board__empty">
                    <Sparkles size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span>Empty</span>
                  </div>
                ) : (
                  items.map((item) => {
                    const isSelected = selectedItemId === item.id;
                    const isDone = col.id === 'done';
                    const pct =
                      item.totalChecks > 0
                        ? Math.round((item.completedChecks / item.totalChecks) * 100)
                        : isDone
                          ? 100
                          : 0;
                    return (
                      <button
                        key={item.id}
                        className={`lsc-plans__card${isSelected ? ' lsc-plans__card--active' : ''}`}
                        data-plan-source={item.source}
                        data-testid={`layout-plans-card-${item.id}`}
                        onClick={() => handleSelectItem(item)}
                        type="button"
                      >
                        <div className="lsc-plans__card-top">
                          <span className="lsc-plans__source">
                            {item.source === 'ticket' ? (
                              <CheckSquare size={14} strokeWidth={1.5} aria-hidden="true" />
                            ) : (
                              <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
                            )}
                            <span>{item.source === 'ticket' ? 'Task' : 'Spec'}</span>
                          </span>
                          <span className={`pds-status-tag${isDone ? ' pds-status-tag--pass' : ''}`}>
                            {item.totalChecks > 0
                              ? `${item.completedChecks}/${item.totalChecks}`
                              : isDone
                                ? 'pass'
                                : 'next'}
                          </span>
                        </div>
                        <div className="lsc-plans__card-title" title={item.title}>
                          {item.title}
                        </div>
                        {item.totalChecks > 0 && (
                          <div className="lsc-plans__progress" aria-hidden="true">
                            <span
                              className="lsc-plans__progress-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
