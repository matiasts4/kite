import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  Lock,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Server,
  Table2,
  Unlock,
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
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentRow,
  InstrumentSection,
  InstrumentShell,
  InstrumentTelemetryStrip,
} from '../kit/InstrumentPrimitives';
import './database-explorer-mod.css';

const DEFAULT_ROW_LIMIT = 50;

function resolveWorkspacePath(
  gitWorktrees: ReadonlyArray<{ path: string; isMain?: boolean }>
): string | null {
  const main = gitWorktrees.find((wt) => wt.isMain) ?? gitWorktrees[0];
  if (main?.path) return main.path;
  try {
    const raw = localStorage.getItem('kite.workspaces.v1');
    const selectedId = localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch {
    // Ignore restricted storage access in tests or sandboxed contexts.
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

  const [discovery, setDiscovery] = useState<DbDiscoveryDto | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  const [selectedDbPath, setSelectedDbPath] = useState<string | null>(null);
  const [schema, setSchema] = useState<DbSchemaDto | null>(null);
  const [loadingSchema, setLoadingSchema] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [selectedTable, setSelectedTable] = useState<string | null>(null);

  const [sql, setSql] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [pendingWriteConfirm, setPendingWriteConfirm] = useState(false);
  const [runningQuery, setRunningQuery] = useState(false);
  const [queryResult, setQueryResult] = useState<DbQueryResultDto | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  const [copiedCellLabel, setCopiedCellLabel] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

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
    if (!workspacePath || !selectedFile) {
      setSchema(null);
      setSchemaError(null);
      return;
    }
    if (selectedFile.engine !== 'sqlite') {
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

  const handleCopyCell = async (cell: DbCellValue) => {
    const text = formatCellValue(cell);
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch {
      // Clipboard may be unavailable in headless or restricted environments.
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

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section className="dbe-sidebar" data-testid="database-explorer-sidebar">
        <div className="dbe-sidebar__head">
          <span className="dbe-sidebar__title">
            <Database size={13} aria-hidden="true" />
            <span>Database Explorer</span>
          </span>
          <button type="button" className="dbe-btn" onClick={openDockOrOverlay}>
            Open
          </button>
        </div>
        <div className="dbe-sidebar__list">
          {files.length === 0 && hints.length === 0 ? (
            <span className="instrument-row__secondary">No local databases discovered</span>
          ) : (
            files.slice(0, 3).map((file) => (
              <InstrumentRow
                key={file.relativePath}
                leading={<Database size={12} aria-hidden="true" />}
                primary={file.name}
                secondary={file.relativePath}
                trailing={
                  <span className="dbe-engine-badge" data-engine={file.engine}>
                    {file.engine}
                  </span>
                }
                onClick={openDockOrOverlay}
              />
            ))
          )}
        </div>
      </section>
    );
  }

  return (
    <InstrumentShell className="dbe-shell" data-testid="database-explorer-dock">
      <InstrumentHeader
        icon={<Database size={14} />}
        title="Database Explorer"
        subtitle={selectedFile ? selectedFile.relativePath : workspaceLabel}
        count={files.length + hints.length}
        tone={files.length > 0 ? 'accent' : 'neutral'}
        actions={
          <>
            <button
              type="button"
              className="dbe-btn"
              data-testid="dbe-explain-schema-btn"
              onClick={handleExplainSchema}
              title="Send schema summary to agent"
            >
              <MessageSquarePlus size={12} aria-hidden="true" />
              <span>Explain schema</span>
            </button>
            <button
              type="button"
              className="dbe-btn dbe-btn--icon"
              aria-label="Refresh databases"
              disabled={discovering}
              onClick={() => void loadDiscovery()}
            >
              <RefreshCw size={12} aria-hidden="true" />
            </button>
          </>
        }
      />

      <InstrumentTelemetryStrip
        ariaLabel="Database explorer telemetry"
        items={[
          { id: 'dbs', label: 'DBs', value: files.length, tone: files.length > 0 ? 'accent' : 'neutral' },
          { id: 'tables', label: 'Tables', value: tables.length, tone: 'neutral' },
          {
            id: 'mode',
            label: 'Mode',
            value: readOnly ? 'Read-Only' : 'Write',
            tone: readOnly ? 'ok' : 'warn',
          },
          {
            id: 'latency',
            label: 'Latency',
            value: queryResult ? `${queryResult.elapsedMs} ms` : '—',
            tone: queryResult ? 'ok' : 'neutral',
          },
        ]}
      />

      {discoverError ? (
        <div className="dbe-error-banner" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{discoverError}</span>
        </div>
      ) : null}

      <div className="dbe-split">
        <aside className="dbe-tree-pane" aria-label="Databases and tables">
          <InstrumentSection title="Local Databases" divider>
            {files.length === 0 ? (
              <span className="instrument-row__secondary">
                {discovering ? 'Scanning workspace…' : 'No SQLite or DuckDB files found'}
              </span>
            ) : (
              files.map((file) => (
                <InstrumentRow
                  key={file.relativePath}
                  selected={selectedDbPath === file.relativePath}
                  leading={<Database size={12} aria-hidden="true" />}
                  primary={file.name}
                  secondary={`${file.relativePath} · ${formatBytes(file.sizeBytes)}`}
                  trailing={
                    <span className="dbe-engine-badge" data-engine={file.engine}>
                      {file.engine}
                    </span>
                  }
                  onClick={() => {
                    setSelectedDbPath(file.relativePath);
                    setSelectedTable(null);
                    setQueryResult(null);
                    setQueryError(null);
                  }}
                />
              ))
            )}
          </InstrumentSection>

          {selectedFile ? (
            <InstrumentSection
              title={loadingSchema ? 'Tables (loading…)' : `Tables & Views (${tables.length})`}
              divider
            >
              {schemaError ? (
                <span className="instrument-row__secondary" role="alert">
                  {schemaError}
                </span>
              ) : selectedFile.engine !== 'sqlite' ? (
                <span className="instrument-row__secondary">
                  Detected {selectedFile.engine} file. Direct SQL queries run on SQLite databases.
                </span>
              ) : tables.length === 0 && !loadingSchema ? (
                <span className="instrument-row__secondary">No tables or views in database</span>
              ) : (
                tables.map((table) => {
                  const isExpanded = Boolean(expandedTables[table.name]);
                  const isSelected = selectedTable === table.name;
                  const countLabel = `${table.rowCount}${table.rowCountCapped ? '+' : ''}`;
                  return (
                    <div key={table.name} className="dbe-table-group">
                      <InstrumentRow
                        selected={isSelected}
                        leading={
                          table.kind === 'view' ? (
                            <Eye size={12} aria-hidden="true" />
                          ) : (
                            <Table2 size={12} aria-hidden="true" />
                          )
                        }
                        primary={table.name}
                        secondary={`${table.kind} · ${table.columns.length} cols`}
                        trailing={<span className="dbe-row-count">{countLabel}</span>}
                        actions={
                          <button
                            type="button"
                            className="dbe-btn dbe-btn--icon"
                            aria-label={`Toggle columns for ${table.name}`}
                            onClick={(e) => handleToggleTableExpand(table.name, e)}
                          >
                            {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                          </button>
                        }
                        onClick={() => handleSelectTable(table)}
                      />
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
            </InstrumentSection>
          ) : null}

          {hints.length > 0 ? (
            <InstrumentSection title={`Config Connections (${hints.length})`} divider={false}>
              {hints.map((hint) => (
                <InstrumentRow
                  key={hint.id}
                  leading={<Server size={12} aria-hidden="true" />}
                  primary={hint.envKey}
                  secondary={`${hint.redactedTarget} · ${hint.sourceFile}`}
                  trailing={
                    <span className="dbe-engine-badge" data-engine={hint.engine}>
                      {hint.engine}
                    </span>
                  }
                />
              ))}
            </InstrumentSection>
          ) : null}
        </aside>

        <div className="dbe-workbench">
          <div className="dbe-query-bar">
            <textarea
              aria-label="SQL query editor"
              className="dbe-sql-input"
              data-testid="dbe-sql-input"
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
            <div className="dbe-query-controls">
              <div className="dbe-query-controls__group">
                <button
                  type="button"
                  className={`dbe-btn ${readOnly ? 'dbe-btn--safe' : 'dbe-btn--danger'}`}
                  data-testid="dbe-readonly-toggle"
                  aria-pressed={readOnly}
                  onClick={handleReadOnlyToggle}
                >
                  {readOnly ? (
                    <>
                      <Lock size={11} aria-hidden="true" />
                      <span>Read-Only</span>
                    </>
                  ) : (
                    <>
                      <Unlock size={11} aria-hidden="true" />
                      <span>Write Unlocked</span>
                    </>
                  )}
                </button>

                {pendingWriteConfirm && readOnly ? (
                  <div className="dbe-write-confirm" data-testid="dbe-write-confirm">
                    <AlertTriangle size={12} aria-hidden="true" />
                    <span>Allow SQL writes?</span>
                    <button
                      type="button"
                      className="dbe-btn dbe-btn--warn"
                      data-testid="dbe-confirm-write-btn"
                      onClick={handleConfirmWriteMode}
                    >
                      Confirm Write
                    </button>
                    <button
                      type="button"
                      className="dbe-btn"
                      onClick={() => setPendingWriteConfirm(false)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="dbe-query-controls__group">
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
                  <Play size={11} aria-hidden="true" />
                  <span>{runningQuery ? 'Running…' : 'Run (Ctrl+Enter)'}</span>
                </button>
              </div>
            </div>
          </div>

          {queryError ? (
            <div className="dbe-error-banner" role="alert" data-testid="dbe-query-error">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{queryError}</span>
            </div>
          ) : null}

          {queryResult ? (
            <>
              <div className="dbe-result-meta" data-testid="dbe-result-meta">
                <div className="dbe-result-meta__left">
                  <span>{queryResult.elapsedMs} ms</span>
                  <span>
                    {queryResult.columns.length > 0
                      ? `${queryResult.rows.length} rows`
                      : `${queryResult.affectedRows} affected`}
                  </span>
                  {queryResult.truncated ? (
                    <span className="dbe-pill dbe-pill--warn" data-testid="dbe-truncated-badge">
                      Truncated
                    </span>
                  ) : null}
                  {queryResult.readOnly ? (
                    <span className="dbe-pill dbe-pill--ok">RO</span>
                  ) : (
                    <span className="dbe-pill dbe-pill--warn">RW</span>
                  )}
                </div>
                {copiedCellLabel ? (
                  <span className="dbe-pill dbe-pill--ok" data-testid="dbe-copied-badge">
                    <Check size={10} aria-hidden="true" />
                    <span>{copiedCellLabel}</span>
                  </span>
                ) : null}
              </div>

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
                        <tr key={rowIdx}>
                          {row.map((cell, colIdx) => (
                            <td key={colIdx}>
                              <button
                                type="button"
                                className="dbe-cell-btn"
                                title="Click to copy cell value"
                                onClick={() => void handleCopyCell(cell)}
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
                  icon={<Check size={16} />}
                  title="Statement completed"
                  hint={`${queryResult.affectedRows} row(s) affected in ${queryResult.elapsedMs} ms.`}
                />
              )}
            </>
          ) : (
            <InstrumentEmpty
              icon={<Database size={16} />}
              title={
                selectedFile
                  ? 'Select a table or run a query'
                  : 'No local SQLite database selected'
              }
              hint={
                selectedFile
                  ? 'Click any table in the schema tree to preview 50 rows, or write SQL above and press Ctrl+Enter.'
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
