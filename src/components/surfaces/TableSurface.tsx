import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ExternalLink,
  FileCode2,
  Redo2,
  Search,
  Undo2,
  X,
} from 'lucide-react';
import { openFileInRightDock } from '../../lib/filePreviewNav';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { computeSurfaceDiff, HistoryStack } from '../../lib/surfaces/surfaceDiff';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import {
  formatCodeRef,
  type CodeRef,
  type SurfaceKind,
  type SurfaceSnapshot,
  type TableCellObject,
  type TableCellValue,
  type TableColumn,
  type TableSpec,
} from '../../lib/surfaces/types';
import { openTerminalWebLink } from '../../lib/terminalLinkNav';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import { resolveTintClass } from './surfaceIconMap';
import './surfaces-panels.css';

export interface InteractiveSurfaceProps<K extends SurfaceKind> {
  snapshot: SurfaceSnapshot<K>;
  workspaceId?: string | null;
  workspacePath?: string | null;
  pinned?: boolean;
  expanded?: boolean;
  presentation?: 'inline' | 'expanded' | 'pinned';
  onTogglePin?: () => void;
  onToggleExpand?: () => void;
  onSnapshotUpdated?: (next: SurfaceSnapshot<K>) => void;
}

type SortDir = 'asc' | 'desc';

interface SortState {
  key: string;
  dir: SortDir;
}

function isCellObject(val: TableCellValue): val is TableCellObject {
  return typeof val === 'object' && val !== null && 'label' in val;
}

function extractCellText(val: TableCellValue): string {
  if (val == null) return '';
  if (isCellObject(val)) return val.label ?? '';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  return String(val);
}

function inferStatusClass(val: TableCellValue): string {
  if (isCellObject(val) && val.color) {
    return `ksp-pill ${resolveTintClass(val.color)}`;
  }
  const lower = extractCellText(val).trim().toLowerCase();
  if (/^(ok|done|pass|passed|active|ready|healthy|success|merged|open)$/.test(lower)) {
    return 'ksp-pill ksp-pill--ok';
  }
  if (/^(warn|warning|pending|queued|running|in[_ -]?progress|review)$/.test(lower)) {
    return 'ksp-pill ksp-pill--warn';
  }
  if (/^(err|error|fail|failed|blocked|critical|rejected|closed)$/.test(lower)) {
    return 'ksp-pill ksp-pill--danger';
  }
  return 'ksp-pill ksp-pill--muted';
}

function compareCellValues(a: TableCellValue, b: TableCellValue, colType?: TableColumn['type']): number {
  const sa = extractCellText(a);
  const sb = extractCellText(b);
  if (colType === 'number') {
    const na = typeof a === 'number' ? a : Number.parseFloat(sa.replace(/,/g, ''));
    const nb = typeof b === 'number' ? b : Number.parseFloat(sb.replace(/,/g, ''));
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  }
  const na = Number(sa);
  const nb = Number(sb);
  if (sa.trim() !== '' && sb.trim() !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
    return na - nb;
  }
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

export const TableSurface: React.FC<InteractiveSurfaceProps<'table'>> = ({
  snapshot,
  workspaceId,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
  onSnapshotUpdated,
}) => {
  const { t } = useMessages(surfacesMessages);
  const [history, setHistory] = useState<HistoryStack<TableSpec>>(() =>
    HistoryStack.create(snapshot.spec)
  );
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowId: string; colKey: string; draft: string } | null>(
    null
  );
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });

  useEffect(() => {
    setHistory(HistoryStack.create(snapshot.spec));
    setEditingCell(null);
    setSendState({ status: 'idle' });
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const workingSpec = history.present;
  const selectable = workingSpec.selectable !== false;
  const searchable = workingSpec.searchable !== false;
  const editable = workingSpec.editable === true;

  const baseDiff = useMemo(
    () => computeSurfaceDiff('table', snapshot.spec, workingSpec),
    [snapshot.spec, workingSpec]
  );

  const selectionDiff = useMemo(() => {
    if (!selectable) return { changes: [] as Array<Record<string, unknown>>, summary: [] as string[] };
    const baseSelected = snapshot.spec.rows
      .filter((r) => Boolean(r.selected))
      .map((r) => r.id)
      .sort();
    const workSelected = workingSpec.rows
      .filter((r) => Boolean(r.selected))
      .map((r) => r.id)
      .sort();
    if (baseSelected.join('\0') === workSelected.join('\0')) {
      return { changes: [], summary: [] };
    }
    return {
      changes: [{ op: 'select_rows', rows: workSelected }],
      summary: [
        workSelected.length === 0
          ? 'Cleared row selection'
          : `Selected ${workSelected.length} row${workSelected.length === 1 ? '' : 's'}`,
      ],
    };
  }, [selectable, snapshot.spec.rows, workingSpec.rows]);

  const combinedChanges = useMemo(
    () => [...baseDiff.changes, ...selectionDiff.changes],
    [baseDiff.changes, selectionDiff.changes]
  );
  const combinedSummary = useMemo(
    () => [...baseDiff.summary, ...selectionDiff.summary],
    [baseDiff.summary, selectionDiff.summary]
  );

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? workingSpec.rows.filter((row) =>
          workingSpec.columns.some((col) =>
            extractCellText(row.cells[col.key]).toLowerCase().includes(q)
          )
        )
      : workingSpec.rows;

    if (!sort) return filtered;
    const col = workingSpec.columns.find((c) => c.key === sort.key);
    return [...filtered].sort((a, b) => {
      const cmp = compareCellValues(a.cells[sort.key], b.cells[sort.key], col?.type);
      return sort.dir === 'asc' ? cmp : -cmp;
    });
  }, [workingSpec.rows, workingSpec.columns, query, sort]);

  const selectedCount = useMemo(
    () => workingSpec.rows.filter((r) => Boolean(r.selected)).length,
    [workingSpec.rows]
  );

  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every((row) => Boolean(row.selected));

  const pushSpec = (next: TableSpec) => {
    setHistory((prev) => prev.push(next));
    setSendState({ status: 'idle' });
  };

  const toggleSort = (col: TableColumn) => {
    if (col.sortable === false) return;
    setSort((prev) => {
      if (!prev || prev.key !== col.key) return { key: col.key, dir: 'asc' };
      if (prev.dir === 'asc') return { key: col.key, dir: 'desc' };
      return null;
    });
  };

  const toggleRowSelection = (rowId: string) => {
    const nextRows = workingSpec.rows.map((r) =>
      r.id === rowId ? { ...r, selected: !r.selected } : r
    );
    pushSpec({ ...workingSpec, rows: nextRows });
  };

  const toggleAllVisible = () => {
    const visibleIds = new Set(visibleRows.map((r) => r.id));
    const target = !allVisibleSelected;
    const nextRows = workingSpec.rows.map((r) =>
      visibleIds.has(r.id) ? { ...r, selected: target } : r
    );
    pushSpec({ ...workingSpec, rows: nextRows });
  };

  const startEditing = (rowId: string, col: TableColumn, rawValue: TableCellValue) => {
    if (!editable || col.editable === false) return;
    setEditingCell({ rowId, colKey: col.key, draft: extractCellText(rawValue) });
  };

  const commitEditing = () => {
    if (!editingCell) return;
    const { rowId, colKey, draft } = editingCell;
    const col = workingSpec.columns.find((c) => c.key === colKey);
    const nextRows = workingSpec.rows.map((row) => {
      if (row.id !== rowId) return row;
      const prev = row.cells[colKey];
      let parsed: TableCellValue = draft;
      if (col?.type === 'number' && draft.trim() !== '' && Number.isFinite(Number(draft))) {
        parsed = Number(draft);
      } else if (isCellObject(prev)) {
        parsed = { ...prev, label: draft };
      }
      if (extractCellText(prev) === extractCellText(parsed)) return row;
      return { ...row, cells: { ...row.cells, [colKey]: parsed } };
    });
    setEditingCell(null);
    if (nextRows.some((r, idx) => r !== workingSpec.rows[idx])) {
      pushSpec({ ...workingSpec, rows: nextRows });
    }
  };

  const openCodeRef = (ref: CodeRef) => {
    openFileInRightDock({
      candidate: ref.path,
      line: ref.line ?? null,
      workspaceId,
    });
  };

  const handleSend = async (note?: string) => {
    if (combinedChanges.length === 0) return;
    setSendState({ status: 'sending' });
    try {
      const res = await submitSurfaceEvent(
        {
          threadId: snapshot.threadId,
          id: snapshot.id,
          baseVersion: snapshot.version,
          kind: 'edit',
          spec: workingSpec,
          changes: combinedChanges,
          summary: combinedSummary,
          note,
        },
        'table'
      );
      if (res.conflict) {
        setSendState({
          status: 'error',
          message: res.conflictMessage ?? 'Version conflict',
        });
        return;
      }
      setSendState({ status: 'sent' });
      onSnapshotUpdated?.(res.snapshot as SurfaceSnapshot<'table'>);
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : 'Failed to send edits',
      });
    }
  };

  const handleDiscard = () => {
    setHistory(HistoryStack.create(snapshot.spec));
    setEditingCell(null);
    setSendState({ status: 'idle' });
  };

  const metaText = [
    t('rowCount', { count: workingSpec.rows.length }),
    t('colCount', { count: workingSpec.columns.length }),
    selectedCount > 0 ? t('selectedCount', { count: selectedCount }) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const toolbarExtra = editable ? (
    <>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('undo')}
        aria-label={t('undo')}
        disabled={!history.canUndo()}
        onClick={() => setHistory((prev) => prev.undo())}
      >
        <Undo2 size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('redo')}
        aria-label={t('redo')}
        disabled={!history.canRedo()}
        onClick={() => setHistory((prev) => prev.redo())}
      >
        <Redo2 size={13} aria-hidden="true" />
      </button>
    </>
  ) : undefined;

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="table"
      title={snapshot.title}
      version={snapshot.version}
      spec={workingSpec}
      workspacePath={workspacePath}
      metaText={metaText}
      bodyVariant="panel"
      toolbarExtra={toolbarExtra}
      pendingCount={combinedChanges.length}
      sendState={sendState}
      guideText={
        editable
          ? 'Click column headers to sort · double-click cells to edit'
          : 'Click column headers to sort · filter rows above'
      }
      onDiscard={handleDiscard}
      onSend={handleSend}
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div className="ksp-panel">
        {searchable ? (
          <div className="ksp-toolbar">
            <div className="ksp-search-wrap">
              <Search size={13} className="ksp-search-wrap__icon" aria-hidden="true" />
              <input
                type="search"
                className="ksp-search-input"
                value={query}
                placeholder={t('searchPlaceholder')}
                aria-label={t('searchPlaceholder')}
                onChange={(ev) => setQuery(ev.target.value)}
              />
            </div>
            {selectedCount > 0 ? (
              <span className="ksp-pill">{t('selectedCount', { count: selectedCount })}</span>
            ) : null}
          </div>
        ) : null}

        <div className="ksp-table-wrap">
          <table className={`ksp-table${expanded ? ' ksp-table--expanded' : ''}`}>
            <thead>
              <tr>
                {selectable ? (
                  <th className="ksp-table__check-col">
                    <input
                      type="checkbox"
                      aria-label="Select all rows"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                    />
                  </th>
                ) : null}
                {workingSpec.columns.map((col) => {
                  const isSorted = sort?.key === col.key;
                  const canSort = col.sortable !== false;
                  return (
                    <th
                      key={col.key}
                      style={{
                        textAlign: col.align ?? (col.type === 'number' ? 'right' : 'left'),
                        width: col.width ? `${col.width}px` : undefined,
                      }}
                      aria-sort={
                        isSorted
                          ? sort.dir === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                      }
                    >
                      {canSort ? (
                        <button
                          type="button"
                          className="ksp-th-btn"
                          onClick={() => toggleSort(col)}
                        >
                          <span>{col.label}</span>
                          {isSorted ? (
                            sort.dir === 'asc' ? (
                              <ArrowUp size={12} aria-hidden="true" />
                            ) : (
                              <ArrowDown size={12} aria-hidden="true" />
                            )
                          ) : (
                            <ArrowUpDown size={11} aria-hidden="true" />
                          )}
                        </button>
                      ) : (
                        col.label
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={workingSpec.columns.length + (selectable ? 1 : 0)} className="ksp-empty">
                    No matching rows
                  </td>
                </tr>
              ) : (
                visibleRows.map((row) => (
                  <tr
                    key={row.id}
                    className={row.selected ? 'ksp-row--selected' : undefined}
                  >
                    {selectable ? (
                      <td className="ksp-table__check-col">
                        <input
                          type="checkbox"
                          aria-label={`Select row ${row.id}`}
                          checked={Boolean(row.selected)}
                          onChange={() => toggleRowSelection(row.id)}
                        />
                      </td>
                    ) : null}
                    {workingSpec.columns.map((col, colIdx) => {
                      const raw = row.cells[col.key];
                      const isEditing =
                        editingCell?.rowId === row.id && editingCell.colKey === col.key;
                      const cellRef = isCellObject(raw) ? raw.ref : colIdx === 0 ? row.ref : undefined;
                      const align = col.align ?? (col.type === 'number' ? 'right' : 'left');

                      return (
                        <td
                          key={col.key}
                          style={{ textAlign: align }}
                          className={
                            editable && col.editable !== false ? 'ksp-cell-editable' : undefined
                          }
                          onDoubleClick={() => startEditing(row.id, col, raw)}
                        >
                          {isEditing ? (
                            <input
                              type="text"
                              className="ksp-cell-input"
                              aria-label={`Edit ${col.label} for ${row.id}`}
                              value={editingCell.draft}
                              onChange={(ev) =>
                                setEditingCell((prev) =>
                                  prev ? { ...prev, draft: ev.target.value } : null
                                )
                              }
                              onBlur={commitEditing}
                              onKeyDown={(ev) => {
                                if (ev.key === 'Enter') commitEditing();
                                if (ev.key === 'Escape') setEditingCell(null);
                              }}
                              autoFocus
                            />
                          ) : col.type === 'status' ? (
                            <span className={inferStatusClass(raw)}>{extractCellText(raw)}</span>
                          ) : col.type === 'link' ? (
                            (() => {
                              const href = isCellObject(raw) ? raw.href ?? raw.label : extractCellText(raw);
                              const label = extractCellText(raw) || href;
                              return href ? (
                                <button
                                  type="button"
                                  className="ksp-cell-link"
                                  onClick={() => openTerminalWebLink(href, workspaceId)}
                                >
                                  <span>{label}</span>
                                  <ExternalLink size={11} aria-hidden="true" />
                                </button>
                              ) : (
                                '—'
                              );
                            })()
                          ) : col.type === 'code' ? (
                            <code className="ksp-cell-code">{extractCellText(raw)}</code>
                          ) : col.type === 'boolean' ? (
                            raw ? (
                              <Check size={13} aria-label="Yes" />
                            ) : (
                              <X size={13} aria-label="No" />
                            )
                          ) : (
                            <span>{extractCellText(raw)}</span>
                          )}
                          {cellRef ? (
                            <>
                              {' '}
                              <button
                                type="button"
                                className="ks-code-ref"
                                title={t('openCodeRef', { ref: formatCodeRef(cellRef) })}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  openCodeRef(cellRef);
                                }}
                              >
                                <FileCode2 size={11} aria-hidden="true" />
                                <span>{formatCodeRef(cellRef)}</span>
                              </button>
                            </>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {workingSpec.caption ? <p className="ksp-table-caption">{workingSpec.caption}</p> : null}
      </div>
    </SurfaceCardFrame>
  );
};
