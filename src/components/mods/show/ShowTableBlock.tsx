import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Copy, Search } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { tableToCsv } from '../../../lib/show/chartUtils';
import type { ShowTableBlock as ShowTableBlockType, ShowTableCell } from '../../../lib/show/types';
import './show-blocks-data.css';

export interface ShowTableBlockProps {
  block: ShowTableBlockType;
}

type SortDirection = 'asc' | 'desc' | 'none';

interface SortState {
  colIdx: number | null;
  dir: SortDirection;
}

const PAGE_SIZE = 100;
const MIN_COL_WIDTH = 64;

function toNumericValue(cell: ShowTableCell | undefined): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  if (typeof cell === 'string') {
    const trimmed = cell.trim();
    if (!trimmed) return null;
    const cleaned = trimmed.replace(/,/g, '');
    if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }
  return null;
}

function compareCells(a: ShowTableCell | undefined, b: ShowTableCell | undefined): number {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const numA = toNumericValue(a);
  const numB = toNumericValue(b);
  if (numA !== null && numB !== null) {
    return numA - numB;
  }

  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

function formatCell(cell: ShowTableCell | undefined): string {
  if (cell === null || cell === undefined) return '—';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  return String(cell);
}

export const ShowTableBlock: React.FC<ShowTableBlockProps> = ({ block }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const columns = Array.isArray(block.columns) ? block.columns : [];
  const allRows = Array.isArray(block.rows) ? block.rows : [];

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>({ colIdx: null, dir: 'none' });
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [copied, setCopied] = useState(false);
  const [colWidths, setColWidths] = useState<Record<number, number>>({});

  const thRefs = useRef<Array<HTMLTableCellElement | null>>([]);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [block]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const showSearch = block.searchable === true || (block.searchable !== false && allRows.length > 8);

  const numericColumns = useMemo(() => {
    return columns.map((_, colIdx) => {
      let seen = 0;
      let numeric = 0;
      const sampleCount = Math.min(allRows.length, 40);
      for (let r = 0; r < sampleCount; r += 1) {
        const cell = allRows[r]?.[colIdx];
        if (cell === null || cell === undefined || cell === '') continue;
        seen += 1;
        if (toNumericValue(cell) !== null) numeric += 1;
      }
      return seen > 0 && numeric === seen;
    });
  }, [columns, allRows]);

  const filteredRows = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return allRows;
    return allRows.filter((row) =>
      columns.some((_, colIdx) => formatCell(row[colIdx]).toLowerCase().includes(trimmed))
    );
  }, [allRows, columns, query]);

  const sortedRows = useMemo(() => {
    if (sort.colIdx === null || sort.dir === 'none') return filteredRows;
    const idx = sort.colIdx;
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...filteredRows].sort((a, b) => compareCells(a[idx], b[idx]) * factor);
  }, [filteredRows, sort]);

  const visibleRows = useMemo(() => sortedRows.slice(0, visibleLimit), [sortedRows, visibleLimit]);
  const remaining = Math.max(0, sortedRows.length - visibleRows.length);

  const handleSortClick = (colIdx: number) => {
    setSort((prev) => {
      if (prev.colIdx !== colIdx) return { colIdx, dir: 'asc' };
      if (prev.dir === 'asc') return { colIdx, dir: 'desc' };
      return { colIdx: null, dir: 'none' };
    });
  };

  const handleCopyCsv = async () => {
    const csv = tableToCsv(columns, sortedRows);
    try {
      await navigator.clipboard?.writeText(csv);
      setCopied(true);
    } catch (err) {
      console.warn('No se pudo copiar el CSV al portapapeles:', err);
      setCopied(true);
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
  };

  const startResize = (colIdx: number, event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const thEl = thRefs.current[colIdx];
    const startWidth = colWidths[colIdx] ?? Math.max(MIN_COL_WIDTH, thEl?.getBoundingClientRect().width || 120);
    const startX = event.clientX;

    const onMove = (moveEvent: PointerEvent) => {
      const nextWidth = Math.max(MIN_COL_WIDTH, Math.round(startWidth + (moveEvent.clientX - startX)));
      setColWidths((prev) => ({ ...prev, [colIdx]: nextWidth }));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <section className="show-block show-table" data-testid="show-table-block">
      <header className="show-table__toolbar">
        <div className="show-block__title-row">
          {block.title ? <h3 className="show-block__title">{block.title}</h3> : null}
          <span className="show-block__badge" data-testid="show-table-count">
            {query.trim()
              ? `${sortedRows.length} / ${allRows.length}`
              : t(allRows.length === 1 ? 'showTableRowCountOne' : 'showTableRowCountMany', {
                  count: allRows.length,
                })}
          </span>
        </div>

        <div className="show-table__actions">
          {showSearch ? (
            <label className="show-table__search">
              <Search size={13} aria-hidden="true" />
              <input
                type="search"
                className="show-table__search-input"
                placeholder={t('showTableFilterPlaceholder')}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setVisibleLimit(PAGE_SIZE);
                }}
                aria-label={t('showTableFilterAria')}
              />
            </label>
          ) : null}

          <button
            type="button"
            className={`show-table__btn${copied ? ' show-table__btn--ok' : ''}`}
            onClick={() => void handleCopyCsv()}
            data-testid="show-table-copy-csv"
          >
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            <span>{copied ? t('copied') : t('copyCsv')}</span>
          </button>
        </div>
      </header>

      <div className="show-table__scroll">
        <table className="show-table__table">
          <colgroup>
            {columns.map((col, idx) => (
              <col
                key={`${col}-${idx}`}
                className="show-table__col"
                style={
                  colWidths[idx]
                    ? ({ '--show-col-w': `${colWidths[idx]}px` } as React.CSSProperties)
                    : undefined
                }
              />
            ))}
          </colgroup>
          <thead>
            <tr>
              {columns.map((col, colIdx) => {
                const isActive = sort.colIdx === colIdx && sort.dir !== 'none';
                const isNum = numericColumns[colIdx];
                return (
                  <th
                    key={`${col}-${colIdx}`}
                    ref={(el) => {
                      thRefs.current[colIdx] = el;
                    }}
                    className="show-table__th"
                    aria-sort={
                      isActive ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <div className="show-table__th-inner">
                      <button
                        type="button"
                        className={`show-table__sort-btn${isActive ? ' show-table__sort-btn--active' : ''}${isNum ? ' show-table__sort-btn--num' : ''}`}
                        onClick={() => handleSortClick(colIdx)}
                        data-testid={`show-table-sort-${colIdx}`}
                      >
                        <span className="show-table__th-label">{col}</span>
                        {isActive && sort.dir === 'asc' ? (
                          <ArrowUp size={12} aria-hidden="true" />
                        ) : isActive && sort.dir === 'desc' ? (
                          <ArrowDown size={12} aria-hidden="true" />
                        ) : (
                          <ArrowUpDown size={11} aria-hidden="true" />
                        )}
                      </button>
                      <div
                        className="show-table__resizer"
                        onPointerDown={(e) => startResize(colIdx, e)}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t('showTableResizeColAria', { column: col })}
                      />
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr className="show-table__tr">
                <td className="show-table__td" colSpan={Math.max(1, columns.length)}>
                  {t('showTableNoMatches', { query: query.trim() })}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, rIdx) => (
                <tr key={rIdx} className="show-table__tr" data-testid="show-table-row">
                  {columns.map((_, colIdx) => {
                    const cell = row[colIdx];
                    const isNum = numericColumns[colIdx] || typeof cell === 'number';
                    const text = formatCell(cell);
                    return (
                      <td
                        key={colIdx}
                        className={`show-table__td${isNum ? ' show-table__td--num' : ''}`}
                        title={text}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {remaining > 0 || block.caption ? (
        <footer className="show-table__footer">
          <span>
            {remaining > 0
              ? t('showTableShowingOf', {
                  visible: visibleRows.length,
                  total: sortedRows.length,
                })
              : block.caption}
          </span>
          {remaining > 0 ? (
            <button
              type="button"
              className="show-table__btn"
              onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}
              data-testid="show-table-show-more"
            >
              {t('showTableShowMore', { count: Math.min(PAGE_SIZE, remaining) })}
            </button>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
};
