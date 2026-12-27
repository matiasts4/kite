import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  RefreshCw,
  Search,
  Server,
  Table2,
  X,
} from 'lucide-react';
import {
  discoverWorkspaceDatabases,
  getSqliteSchema,
  runSqliteQuery,
  type DbCellValue,
  type DbDiscoveryDto,
  type DbFileEntryDto,
  type DbQueryResultDto,
  type DbSchemaDto,
  type DbTableSchemaDto,
} from '../../../lib/ipc/dbExplorer';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { InstrumentEmpty, InstrumentShell } from '../kit/InstrumentPrimitives';
import './database-explorer-mod.css';

const DEFAULT_ROW_LIMIT = 50;
const ICON_SIZE = 14;
const ICON_STROKE = 1.5;

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

function resolveWorkspacePath(
  gitWorktrees: ReadonlyArray<{ path: string; isMain?: boolean }>
): string | null {
  const main = gitWorktrees.find((wt) => wt.isMain) ?? gitWorktrees[0];
  if (main?.path) return main.path;
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('kite.workspaces.v1');
    const selectedId = localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch (err) {
    console.warn('Database Explorer could not read workspace list from storage.', err);
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRowCount(count: number, capped: boolean): string {
  const formatted = Number.isFinite(count) ? count.toLocaleString('en-US') : '0';
  return `${formatted}${capped ? '+' : ''}`;
}

function escapeSqlIdent(identifier: string): string {
  return identifier.replace(/"/g, '""');
}

function formatCellValue(cell: DbCellValue): string {
  if (cell === null) return 'NULL';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  return String(cell);
}

function buildSchemaPrompt(dbPath: string, schema: DbSchemaDto | null): string {
  if (!schema || schema.tables.length === 0) {
    return `Inspect the workspace database at "${dbPath}" and explain its schema and key tables.`;
  }
  const summary = schema.tables
    .slice(0, 12)
    .map((table) => {
      const cols = table.columns
        .slice(0, 10)
        .map((col) => `${col.name}:${col.colType}${col.isPrimaryKey ? ' PK' : ''}`)
        .join(', ');
      return `- ${table.name} (${table.kind}, ${table.rowCount}${table.rowCountCapped ? '+' : ''} rows): ${cols}`;
    })
    .join('\n');
  return `Explain the database schema for "${dbPath}" and suggest useful diagnostic queries:\n${summary}`;
}

export const DatabaseExplorerMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  onAction,
  onOpenInDock,
}) => {
  const git = useModHostSlice('git');
  const session = useModHostSlice('session');
  const workspacePath = useMemo(() => resolveWorkspacePath(git.worktrees), [git.worktrees]);
  const workspaceLabel = session.workspaceName || git.workspaceName || 'Workspace';
  const shortcutLabel = useMemo(() => (isMacPlatform() ? '⌘↵' : 'Ctrl+↵'), []);

  const [discovery, setDiscovery] = useState<DbDiscoveryDto | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const [selectedDbPath, setSelectedDbPath] = useState<string | null>(null);
  const [dbMenuOpen, setDbMenuOpen] = useState(false);
  const [schema, setSchema] = useState<DbSchemaDto | null>(null);
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [showTableFilter, setShowTableFilter] = useState(false);
  const [tableFilter, setTableFilter] = useState('');

  const [sql, setSql] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [pendingWriteConfirm, setPendingWriteConfirm] = useState(false);
  const [runningQuery, setRunningQuery] = useState(false);
  const [queryResult, setQueryResult] = useState<DbQueryResultDto | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);

  const [copiedCellLabel, setCopiedCellLabel] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const dbPickerRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!dbMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (dbPickerRef.current && !dbPickerRef.current.contains(event.target as Node)) {
        setDbMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDbMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dbMenuOpen]);

  useEffect(() => {
    if (showTableFilter) {
      filterInputRef.current?.focus();
    }
  }, [showTableFilter]);

  const intentOpts = useMemo(
    () => ({
      explicitUserGesture: true,
      sourceModId: 'database-explorer',
      onLegacyAction: onAction,
    }),
    [onAction]
  );

  const loadDiscovery = useCallback(async () => {
    if (!workspacePath) {
      setDiscovery(null);
      setSelectedDbPath(null);
      setSchema(null);
      return;
    }
    setDiscovering(true);
    setDiscoverError(null);
    try {
      const next = await discoverWorkspaceDatabases(workspacePath);
      setDiscovery(next);
      setSelectedDbPath((current) => {
        if (current && next.files.some((f) => f.relativePath === current)) {
          return current;
        }
        const preferred =
          next.files.find((f) => f.engine === 'sqlite') ?? next.files[0] ?? null;
        return preferred ? preferred.relativePath : null;
      });
    } catch (err) {
      setDiscoverError(err instanceof Error ? err.message : 'Failed to discover databases');
      setDiscovery(null);
    } finally {
      setDiscovering(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadDiscovery();
  }, [loadDiscovery]);

  const selectedFile: DbFileEntryDto | null = useMemo(() => {
    if (!discovery || !selectedDbPath) return null;
    return discovery.files.find((f) => f.relativePath === selectedDbPath) ?? null;
  }, [discovery, selectedDbPath]);

  useEffect(() => {
    let cancelled = false;
    if (!workspacePath || !selectedFile || selectedFile.engine !== 'sqlite') {
      setSchema(null);
      setSchemaError(null);
      return;
    }
    setLoadingSchema(true);
    setSchemaError(null);
    void getSqliteSchema(workspacePath, selectedFile.relativePath)
      .then((dto) => {
        if (cancelled) return;
        setSchema(dto);
      })
      .catch((err) => {
        if (cancelled) return;
        setSchema(null);
        setSchemaError(err instanceof Error ? err.message : 'Failed to inspect SQLite schema');
      })
      .finally(() => {
        if (!cancelled) setLoadingSchema(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspacePath, selectedFile]);

  const selectDatabase = useCallback((relativePath: string) => {
    setSelectedDbPath(relativePath);
    setSelectedTable(null);
    setExpandedTables({});
    setTableFilter('');
    setQueryResult(null);
    setQueryError(null);
    setSelectedRowIdx(null);
    setDbMenuOpen(false);
  }, []);

  const executeQuery = useCallback(
    async (sqlText: string, overrideReadOnly?: boolean) => {
      if (!workspacePath || !selectedFile || selectedFile.engine !== 'sqlite') return;
      const trimmed = sqlText.trim();
      if (!trimmed) return;
      setRunningQuery(true);
      setQueryError(null);
      try {
        const effectiveReadOnly = overrideReadOnly ?? readOnly;
        const result = await runSqliteQuery(
          workspacePath,
          selectedFile.relativePath,
          trimmed,
          effectiveReadOnly,
          200
        );
        setQueryResult(result);
        setSelectedRowIdx(null);
      } catch (err) {
        setQueryError(err instanceof Error ? err.message : 'Query execution failed');
      } finally {
        setRunningQuery(false);
      }
    },
    [workspacePath, selectedFile, readOnly]
  );

  const handleSelectTable = useCallback(
    (table: DbTableSchemaDto) => {
      const nextSql = `SELECT * FROM "${escapeSqlIdent(table.name)}" LIMIT ${DEFAULT_ROW_LIMIT};`;
      setSelectedTable(table.name);
      setSql(nextSql);
      setExpandedTables((prev) => ({ ...prev, [table.name]: true }));
      void executeQuery(nextSql);
    },
    [executeQuery]
  );

  const handleToggleTableExpand = (tableName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedTables((prev) => ({ ...prev, [tableName]: !prev[tableName] }));
  };

  const handleReadOnlyToggle = () => {
    if (readOnly) {
      setPendingWriteConfirm(true);
    } else {
      setReadOnly(true);
      setPendingWriteConfirm(false);
    }
  };

  const handleConfirmWriteMode = () => {
    setReadOnly(false);
    setPendingWriteConfirm(false);
  };

  const handleToggleFilter = () => {
    setShowTableFilter((prev) => {
      const next = !prev;
      if (!next) setTableFilter('');
      return next;
    });
  };

  const handleCopyCell = async (cell: DbCellValue, rowIdx: number) => {
    setSelectedRowIdx(rowIdx);
    const text = formatCellValue(cell);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
      } catch (err) {
        console.warn('Database Explorer could not copy cell value.', err);
      }
    }
    setCopiedCellLabel('Copied cell');
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedCellLabel(null);
    }, 1500);
  };

  const handleExplainSchema = () => {
    const targetPath = selectedFile?.relativePath ?? workspaceLabel;
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: buildSchemaPrompt(targetPath, schema),
      },
      intentOpts
    );
  };

  const openDockOrOverlay = () => {
    if (onOpenInDock) {
      onOpenInDock();
      return;
    }
    dispatchModIntent({ type: 'mod.openDock', modId: 'database-explorer' }, intentOpts);
  };

  const files = discovery?.files ?? [];
  const hints = discovery?.connectionHints ?? [];
  const tables = schema?.tables ?? [];
  const visibleTables = useMemo(() => {
    const needle = tableFilter.trim().toLowerCase();
    if (!needle) return tables;
    return tables.filter((table) => table.name.toLowerCase().includes(needle));
  }, [tables, tableFilter]);

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section className="dbe-sidebar" data-testid="database-explorer-sidebar">
        <div className="dbe-sidebar__head">
          <span className="dbe-sidebar__title">
            <Database size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>Database Explorer</span>
          </span>
          <button type="button" className="dbe-btn" onClick={openDockOrOverlay}>
            Open
          </button>
        </div>
        <div className="dbe-sidebar__list">
          {files.length === 0 && hints.length === 0 ? (
            <span className="dbe-muted-note">No local databases discovered</span>
          ) : (
            files.slice(0, 3).map((file) => (
              <button
                key={file.relativePath}
                type="button"
                className="dbe-tree-row dbe-sidebar__row"
                title={file.relativePath}
                onClick={openDockOrOverlay}
              >
                <span className="dbe-tree-row__leading">
                  <Database size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </span>
                <span className="dbe-tree-row__label">{file.name}</span>
                <span className="dbe-engine-tag" data-engine={file.engine}>
                  {file.engine}
                </span>
              </button>
            ))
          )}
        </div>
      </section>
    );
  }

  const rowSummary = queryResult
    ? queryResult.columns.length > 0
      ? `${queryResult.rows.length} ${queryResult.rows.length === 1 ? 'row' : 'rows'}`
      : `${queryResult.affectedRows} affected`
    : null;

  return (
    <InstrumentShell className="dbe-shell" data-testid="database-explorer-dock">
      <header className="dbe-header">
        <div className="dbe-header__left">
          <div className="dbe-db-picker" ref={dbPickerRef}>
            <button
              type="button"
              className="dbe-db-select"
              data-testid="dbe-db-selector"
              aria-haspopup="listbox"
              aria-expanded={dbMenuOpen}
              aria-label="Select database"
              title={selectedFile ? selectedFile.relativePath : workspaceLabel}
              disabled={files.length === 0}
              onClick={() => setDbMenuOpen((prev) => !prev)}
            >
              <Database size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="dbe-db-select__label">
                {selectedFile
                  ? selectedFile.relativePath
                  : discovering
                    ? 'Scanning…'
                    : 'No database'}
              </span>
              <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </button>

            {dbMenuOpen && files.length > 0 ? (
              <div className="dbe-db-popover" role="listbox" aria-label="Workspace databases">
                {files.map((file) => {
                  const isCurrent = file.relativePath === selectedDbPath;
                  return (
                    <button
                      key={file.relativePath}
                      type="button"
                      role="option"
                      aria-selected={isCurrent}
                      className="dbe-tree-row dbe-db-popover__option"
                      data-active={isCurrent ? 'true' : undefined}
                      onClick={() => selectDatabase(file.relativePath)}
                    >
                      <span className="dbe-tree-row__leading">
                        <Database size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </span>
                      <span className="dbe-tree-row__label">{file.relativePath}</span>
                      <span className="dbe-tree-row__count">{formatBytes(file.sizeBytes)}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="dbe-mode-toggle"
            data-testid="dbe-readonly-toggle"
            data-mode={readOnly ? 'readonly' : 'write'}
            aria-pressed={readOnly}
            onClick={handleReadOnlyToggle}
          >
            <span className="dbe-mode-dot" aria-hidden="true" />
            <span>{readOnly ? 'Read-only' : 'Write unlocked'}</span>
          </button>
        </div>

        <div className="dbe-header__right">
          <button
            type="button"
            className="dbe-icon-btn"
            aria-label="Refresh databases"
            data-loading={discovering ? 'true' : undefined}
            disabled={discovering}
            onClick={() => void loadDiscovery()}
          >
            <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </button>
        </div>
      </header>

      {pendingWriteConfirm && readOnly ? (
        <div className="dbe-write-confirm" data-testid="dbe-write-confirm" role="alert">
          <div className="dbe-write-confirm__text">
            <AlertTriangle size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>Allow SQL writes for this session?</span>
          </div>
          <div className="dbe-write-confirm__actions">
            <button
              type="button"
              className="dbe-btn dbe-btn--warn"
              data-testid="dbe-confirm-write-btn"
              onClick={handleConfirmWriteMode}
            >
              Confirm write
            </button>
            <button
              type="button"
              className="dbe-btn"
              onClick={() => setPendingWriteConfirm(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {discoverError ? (
        <div className="dbe-error-banner" role="alert">
          <AlertTriangle size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          <span>{discoverError}</span>
        </div>
      ) : null}

      <div className="dbe-split">
        <aside className="dbe-tree-pane" aria-label="Databases and tables">
          <div className="dbe-rail-section">
            <div className="dbe-rail-head">
              <h3 className="dbe-rail-title">
                {loadingSchema ? 'Tables (loading…)' : 'Tables'}
              </h3>
              {selectedFile?.engine === 'sqlite' && tables.length > 0 ? (
                <button
                  type="button"
                  className="dbe-icon-btn"
                  aria-label="Filter tables"
                  aria-pressed={showTableFilter}
                  onClick={handleToggleFilter}
                >
                  {showTableFilter ? (
                    <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  ) : (
                    <Search size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  )}
                </button>
              ) : null}
            </div>

            {showTableFilter ? (
              <div className="dbe-rail-filter">
                <input
                  ref={filterInputRef}
                  type="text"
                  className="dbe-filter-input"
                  data-testid="dbe-table-filter"
                  aria-label="Filter tables by name"
                  placeholder="Filter tables…"
                  value={tableFilter}
                  onChange={(e) => setTableFilter(e.target.value)}
                />
              </div>
            ) : null}

            <div className="dbe-rail-list">
              {!selectedFile ? (
                <span className="dbe-muted-note">
                  {discovering ? 'Scanning workspace…' : 'No SQLite or DuckDB files found'}
                </span>
              ) : schemaError ? (
                <span className="dbe-muted-note dbe-muted-note--error" role="alert">
                  {schemaError}
                </span>
              ) : selectedFile.engine !== 'sqlite' ? (
                <span className="dbe-muted-note">
                  Detected {selectedFile.engine} file. Direct SQL queries run on SQLite databases.
                </span>
              ) : visibleTables.length === 0 && !loadingSchema ? (
                <span className="dbe-muted-note">
                  {tableFilter.trim() ? 'No matching tables' : 'No tables or views in database'}
                </span>
              ) : (
                visibleTables.map((table) => {
                  const isExpanded = Boolean(expandedTables[table.name]);
                  const isSelected = selectedTable === table.name;
                  const countLabel = formatRowCount(table.rowCount, table.rowCountCapped);
                  return (
                    <div key={table.name} className="dbe-table-group">
                      <div
                        className="dbe-tree-row dbe-table-row"
                        role="button"
                        tabIndex={0}
                        data-active={isSelected ? 'true' : undefined}
                        onClick={() => handleSelectTable(table)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectTable(table);
                          }
                        }}
                      >
                        <span className="dbe-tree-row__leading">
                          {table.kind === 'view' ? (
                            <Eye size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          ) : (
                            <Table2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          )}
                        </span>
                        <span className="dbe-tree-row__label" title={table.name}>
                          {table.name}
                        </span>
                        <span className="dbe-tree-row__count">{countLabel}</span>
                        <button
                          type="button"
                          className="dbe-chevron-btn"
                          aria-label={`Toggle columns for ${table.name}`}
                          aria-expanded={isExpanded}
                          onClick={(e) => handleToggleTableExpand(table.name, e)}
                        >
                          {isExpanded ? (
                            <ChevronDown
                              size={ICON_SIZE}
                              strokeWidth={ICON_STROKE}
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              size={ICON_SIZE}
                              strokeWidth={ICON_STROKE}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      </div>

                      {isExpanded && table.columns.length > 0 ? (
                        <div className="dbe-columns-list" data-testid={`dbe-columns-${table.name}`}>
                          {table.columns.map((col) => (
                            <div key={col.name} className="dbe-column-item">
                              <span className="dbe-column-name">
                                <span>{col.name}</span>
                                {col.isPrimaryKey ? <span className="dbe-pk-tag">PK</span> : null}
                              </span>
                              <span className="dbe-column-type">
                                {col.colType || 'ANY'}
                                {col.notNull ? '!' : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {files.length > 0 ? (
            <div className="dbe-rail-section dbe-rail-section--divided">
              <div className="dbe-rail-head">
                <h3 className="dbe-rail-title">Databases</h3>
                <span className="dbe-rail-count">{files.length}</span>
              </div>
              <div className="dbe-rail-list">
                {files.map((file) => {
                  const isActive = selectedDbPath === file.relativePath;
                  return (
                    <button
                      key={file.relativePath}
                      type="button"
                      className="dbe-tree-row"
                      data-active={isActive ? 'true' : undefined}
                      title={`${file.relativePath} · ${formatBytes(file.sizeBytes)}`}
                      onClick={() => selectDatabase(file.relativePath)}
                    >
                      <span className="dbe-tree-row__leading">
                        <Database size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </span>
                      <span className="dbe-tree-row__label">{file.name}</span>
                      <span className="dbe-engine-tag" data-engine={file.engine}>
                        {file.engine}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {hints.length > 0 ? (
            <div className="dbe-rail-section dbe-rail-section--divided">
              <div className="dbe-rail-head">
                <h3 className="dbe-rail-title">Connections</h3>
                <span className="dbe-rail-count">{hints.length}</span>
              </div>
              <div className="dbe-rail-list">
                {hints.map((hint) => (
                  <div
                    key={hint.id}
                    className="dbe-connection-row"
                    title={`${hint.redactedTarget} · ${hint.sourceFile}`}
                  >
                    <span className="dbe-tree-row__leading">
                      <Server size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </span>
                    <div className="dbe-connection-row__text">
                      <span className="dbe-tree-row__label">{hint.envKey}</span>
                      <span className="dbe-connection-row__meta">
                        {hint.redactedTarget} · {hint.sourceFile}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </aside>

        <div className="dbe-workbench">
          <div className="dbe-query-wrap">
            <div className="dbe-query-bar">
              <textarea
                aria-label="SQL query editor"
                className="dbe-sql-input"
                data-testid="dbe-sql-input"
                rows={2}
                placeholder='SELECT * FROM "table" LIMIT 50;'
                value={sql}
                onChange={(e) => setSql(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void executeQuery(sql);
                  }
                }}
              />
              <div className="dbe-query-actions">
                <button
                  type="button"
                  className="dbe-btn dbe-btn--secondary"
                  data-testid="dbe-explain-schema-btn"
                  title="Send schema summary to agent"
                  onClick={handleExplainSchema}
                >
                  Explain
                </button>
                <button
                  type="button"
                  className="dbe-btn dbe-btn--primary"
                  data-testid="dbe-run-btn"
                  disabled={
                    runningQuery ||
                    !selectedFile ||
                    selectedFile.engine !== 'sqlite' ||
                    sql.trim().length === 0
                  }
                  onClick={() => void executeQuery(sql)}
                >
                  <span>{runningQuery ? 'Running…' : 'Run'}</span>
                  {!runningQuery ? <kbd className="dbe-kbd">{shortcutLabel}</kbd> : null}
                </button>
              </div>
            </div>
          </div>

          {queryError ? (
            <div className="dbe-error-banner" role="alert" data-testid="dbe-query-error">
              <AlertTriangle size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span>{queryError}</span>
            </div>
          ) : null}

          {queryResult ? (
            <>
              {queryResult.columns.length > 0 ? (
                <div className="dbe-grid-scroll">
                  <table className="dbe-table" data-testid="dbe-results-grid">
                    <thead>
                      <tr>
                        {queryResult.columns.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {queryResult.rows.map((row, rowIdx) => (
                        <tr
                          key={rowIdx}
                          data-selected={selectedRowIdx === rowIdx ? 'true' : undefined}
                        >
                          {row.map((cell, colIdx) => (
                            <td key={colIdx}>
                              <button
                                type="button"
                                className="dbe-cell-btn"
                                title="Click to copy cell value"
                                onClick={() => void handleCopyCell(cell, rowIdx)}
                              >
                                {cell === null ? (
                                  <span className="dbe-null-chip">NULL</span>
                                ) : (
                                  formatCellValue(cell)
                                )}
                              </button>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <InstrumentEmpty
                  icon={<Check size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                  title="Statement completed"
                  hint={`${queryResult.affectedRows} row(s) affected in ${queryResult.elapsedMs} ms.`}
                />
              )}

              <footer className="dbe-result-footer" data-testid="dbe-result-meta">
                <div className="dbe-result-footer__left">
                  <span>
                    {rowSummary} · {queryResult.elapsedMs} ms ·{' '}
                    {queryResult.readOnly ? 'read-only' : 'write'}
                  </span>
                  {queryResult.truncated ? (
                    <span className="dbe-pill dbe-pill--warn" data-testid="dbe-truncated-badge">
                      Truncated
                    </span>
                  ) : null}
                </div>
                {copiedCellLabel ? (
                  <span className="dbe-pill dbe-pill--ok" data-testid="dbe-copied-badge">
                    <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    <span>{copiedCellLabel}</span>
                  </span>
                ) : null}
              </footer>
            </>
          ) : (
            <InstrumentEmpty
              icon={<Database size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
              title={
                selectedFile ? 'Select a table or run a query' : 'No local SQLite database selected'
              }
              hint={
                selectedFile
                  ? 'Click any table in the schema rail to preview 50 rows, or write SQL above and press Ctrl+Enter.'
                  : 'Place a .db or .sqlite file in your workspace or configure DATABASE_URL in .env.'
              }
            />
          )}
        </div>
      </div>
    </InstrumentShell>
  );
};

export default DatabaseExplorerMod;
