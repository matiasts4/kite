import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react';
import './pro-editor.css';

export type CsvSortDirection = 'asc' | 'desc';

export interface ParsedDelimitedTable {
  delimiter: string;
  headers: string[];
  rows: string[][];
}

export interface CsvTableViewerProps {
  content: string;
  filePath?: string;
  delimiter?: string;
  hasHeader?: boolean;
  rowHeight?: number;
  maxVisibleRows?: number;
  className?: string;
}

export function detectDelimiter(content: string, filePath?: string): string {
  if (filePath && /\.tsv$/i.test(filePath)) return '\t';
  const firstLine = content.split(/\r?\n/, 1)[0] ?? '';
  let inQuotes = false;
  let commas = 0;
  let tabs = 0;
  let semicolons = 0;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas += 1;
      else if (ch === '\t') tabs += 1;
      else if (ch === ';') semicolons += 1;
    }
  }
  if (tabs > commas && tabs >= semicolons) return '\t';
  if (semicolons > commas && semicolons > tabs) return ';';
  return ',';
}

/**
 * RFC-4180 compliant CSV/TSV parser supporting quoted fields, escaped quotes (""),
 * embedded delimiters/newlines, CRLF/LF endings, and ragged row normalization.
 */
export function parseDelimitedText(
  content: string,
  options?: { delimiter?: string; filePath?: string; hasHeader?: boolean }
): ParsedDelimitedTable {
  const delimiter = options?.delimiter ?? detectDelimiter(content, options?.filePath);
  const hasHeader = options?.hasHeader ?? true;

  if (!content) {
    return { delimiter, headers: [], rows: [] };
  }

  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    const next = content[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  // Drop trailing blank record created by final newline.
  while (
    records.length > 0 &&
    records[records.length - 1].length === 1 &&
    records[records.length - 1][0] === ''
  ) {
    records.pop();
  }

  if (records.length === 0) {
    return { delimiter, headers: [], rows: [] };
  }

  const rawHeaders = hasHeader ? records[0] : records[0].map((_, idx) => `Column ${idx + 1}`);
  const dataRecords = hasHeader ? records.slice(1) : records;
  const maxCols = records.reduce((max, rec) => Math.max(max, rec.length), rawHeaders.length);

  const headers = Array.from({ length: maxCols }, (_, idx) => rawHeaders[idx] ?? `Column ${idx + 1}`);
  const rows = dataRecords.map((rec) =>
    Array.from({ length: maxCols }, (_, idx) => rec[idx] ?? '')
  );

  return { delimiter, headers, rows };
}

function compareCellValues(a: string, b: string): number {
  const trimA = a.trim();
  const trimB = b.trim();
  if (trimA === '' && trimB === '') return 0;
  if (trimA === '') return 1;
  if (trimB === '') return -1;
  const numA = Number(trimA);
  const numB = Number(trimB);
  if (Number.isFinite(numA) && Number.isFinite(numB)) {
    return numA - numB;
  }
  return trimA.localeCompare(trimB, undefined, { numeric: true, sensitivity: 'base' });
}

export const CsvTableViewer = React.forwardRef<HTMLDivElement, CsvTableViewerProps>(
  (
    {
      content,
      filePath,
      delimiter,
      hasHeader = true,
      rowHeight = 30,
      maxVisibleRows = 60,
      className,
    },
    ref
  ) => {
    const [filterQuery, setFilterQuery] = useState('');
    const [sortState, setSortState] = useState<{ column: number; direction: CsvSortDirection } | null>(
      null
    );
    const [scrollTop, setScrollTop] = useState(0);

    const parsed = useMemo(
      () => parseDelimitedText(content, { delimiter, filePath, hasHeader }),
      [content, delimiter, filePath, hasHeader]
    );

    const filteredRows = useMemo(() => {
      const q = filterQuery.trim().toLowerCase();
      if (!q) return parsed.rows;
      return parsed.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(q)));
    }, [parsed.rows, filterQuery]);

    const displayRows = useMemo(() => {
      if (!sortState) return filteredRows;
      const { column, direction } = sortState;
      const factor = direction === 'asc' ? 1 : -1;
      return [...filteredRows].sort((a, b) => compareCellValues(a[column] ?? '', b[column] ?? '') * factor);
    }, [filteredRows, sortState]);

    const safeRowHeight = Math.max(20, rowHeight);
    const safeWindow = Math.max(10, maxVisibleRows);
    const startIndex = Math.max(0, Math.floor(scrollTop / safeRowHeight));
    const endIndex = Math.min(displayRows.length, startIndex + safeWindow);
    const visibleRows = displayRows.slice(startIndex, endIndex);
    const topSpacerHeight = startIndex * safeRowHeight;
    const bottomSpacerHeight = Math.max(0, (displayRows.length - endIndex) * safeRowHeight);

    const toggleSort = (colIndex: number) => {
      setSortState((prev) => {
        if (!prev || prev.column !== colIndex) return { column: colIndex, direction: 'asc' };
        if (prev.direction === 'asc') return { column: colIndex, direction: 'desc' };
        return null;
      });
    };

    const delimiterLabel = parsed.delimiter === '\t' ? 'TSV' : 'CSV';

    return (
      <div ref={ref} className={`pro-csv-viewer${className ? ` ${className}` : ''}`}>
        <div className="pro-csv-toolbar">
          <div className="pro-csv-search">
            <Search size={13} aria-hidden="true" />
            <input
              type="search"
              className="pro-csv-search__input"
              aria-label="Filter table rows"
              placeholder="Filter rows..."
              value={filterQuery}
              onChange={(e) => {
                setFilterQuery(e.target.value);
                setScrollTop(0);
              }}
            />
          </div>
          <span className="pro-csv-meta">
            {delimiterLabel} · {displayRows.length} / {parsed.rows.length} rows
          </span>
        </div>

        <div
          className="pro-csv-scroll"
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        >
          {parsed.headers.length === 0 ? (
            <div className="pro-csv-empty">No rows to display.</div>
          ) : (
            <table className="pro-csv-table">
              <thead>
                <tr>
                  <th className="pro-csv-th pro-csv-th--index">#</th>
                  {parsed.headers.map((header, idx) => {
                    const activeDir = sortState?.column === idx ? sortState.direction : null;
                    const ariaSort =
                      activeDir === 'asc'
                        ? 'ascending'
                        : activeDir === 'desc'
                        ? 'descending'
                        : 'none';
                    return (
                      <th key={idx} className="pro-csv-th" aria-sort={ariaSort}>
                        <button
                          type="button"
                          className="pro-csv-sort-btn"
                          onClick={() => toggleSort(idx)}
                        >
                          <span>{header}</span>
                          {activeDir === 'asc' ? (
                            <ArrowUp size={12} aria-hidden="true" />
                          ) : activeDir === 'desc' ? (
                            <ArrowDown size={12} aria-hidden="true" />
                          ) : (
                            <ArrowUpDown size={12} aria-hidden="true" />
                          )}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {topSpacerHeight > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={parsed.headers.length + 1} style={{ height: `${topSpacerHeight}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
                {visibleRows.map((row, offset) => {
                  const rowIndex = startIndex + offset;
                  return (
                    <tr key={rowIndex} className="pro-csv-row" style={{ height: `${safeRowHeight}px` }}>
                      <td className="pro-csv-td pro-csv-td--index">{rowIndex + 1}</td>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="pro-csv-td" title={cell}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {bottomSpacerHeight > 0 && (
                  <tr aria-hidden="true">
                    <td colSpan={parsed.headers.length + 1} style={{ height: `${bottomSpacerHeight}px`, padding: 0, border: 0 }} />
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }
);

CsvTableViewer.displayName = 'CsvTableViewer';
