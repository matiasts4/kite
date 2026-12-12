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
  filterPlansBoardColumns,
  usePlansBoardData,
  type PlanBoardColumnId,
  type PlanBoardItem,
  type PlanBoardSourceFilter,
} from '../../lib/stages/plansBoardData';
import {
  openLayoutsSettings,
  SELECT_LAYOUT_SPEC_EVENT,
  type LayoutBandBaseProps,
  type SelectLayoutSpecDetail,
} from './layoutComposerTypes';

const PLAN_COLUMNS: ReadonlyArray<{ id: PlanBoardColumnId; title: string; tone: string }> = [
  { id: 'pending', title: 'Pending', tone: 'neutral' },
  { id: 'in-progress', title: 'In Progress', tone: 'accent' },
  { id: 'done', title: 'Done', tone: 'ok' },
];

export const PlansStripBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  selectedWorkspaceId,
  onSelectThread,
}) => {
  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );

  const { columns, totalCount, loading, refresh } = usePlansBoardData(activeWorkspace?.id ?? null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<PlanBoardSourceFilter>('all');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const autoSelectedRef = useRef<string | null>(null);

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
      aria-label="Plans and tasks strip"
      className="lsc-plans"
      data-testid="layout-band-plans-strip"
    >
      <header className="lsc-plans__bar">
        <div className="lsc-plans__identity">
          <span className="lsc-plans__emblem" aria-hidden="true">
            <FolderKanban size={13} />
          </span>
          <span className="lsc-plans__title">Plans &amp; Specs</span>
          {activeWorkspace && <span className="lsc-chip">{activeWorkspace.displayName}</span>}
          <span className="lsc-plans__count">{totalCount} items</span>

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
        </div>

        <div className="lsc-plans__actions">
          <label className="lsc-search">
            <Search size={12} aria-hidden="true" />
            <input
              aria-label="Filter plans and tasks"
              className="lsc-search__input"
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter specs..."
              type="search"
              value={searchQuery}
            />
          </label>
          <button
            aria-label="Refresh plans"
            className="lsc-icon-btn"
            disabled={loading}
            onClick={() => void refresh()}
            type="button"
          >
            <RefreshCw size={12} />
          </button>
          <button
            aria-label="Layouts & Mods"
            className="lsc-icon-btn"
            data-testid="layout-open-settings-btn"
            onClick={openLayoutsSettings}
            title="Switch layout or open Layouts & Mods"
            type="button"
          >
            <LayoutGrid size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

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
                    <Sparkles size={11} aria-hidden="true" />
                    <span>Empty</span>
                  </div>
                ) : (
                  items.map((item) => {
                    const isSelected = selectedItemId === item.id;
                    const pct =
                      item.totalChecks > 0
                        ? Math.round((item.completedChecks / item.totalChecks) * 100)
                        : 0;
                    return (
                      <button
                        key={item.id}
                        className={`lsc-plans__card${isSelected ? ' lsc-plans__card--active' : ''}`}
                        data-testid={`layout-plans-card-${item.id}`}
                        onClick={() => handleSelectItem(item)}
                        type="button"
                      >
                        <div className="lsc-plans__card-top">
                          <span className="lsc-plans__source">
                            {item.source === 'ticket' ? (
                              <CheckSquare size={10} aria-hidden="true" />
                            ) : (
                              <FileText size={10} aria-hidden="true" />
                            )}
                            <span>{item.source === 'ticket' ? 'Task' : 'Spec'}</span>
                          </span>
                          {item.totalChecks > 0 && (
                            <span className="lsc-plans__checks">
                              {item.completedChecks}/{item.totalChecks}
                            </span>
                          )}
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
