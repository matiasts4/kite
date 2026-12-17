import { invokeFlatCommand, isTauriEnvironment } from './core';

export type DbEngine = 'sqlite' | 'duckdb' | 'postgres';

export interface DbFileEntryDto {
  name: string;
  relativePath: string;
  engine: 'sqlite' | 'duckdb' | string;
  sizeBytes: number;
  modifiedMs: number | null;
}

export interface DbConnectionHintDto {
  id: string;
  envKey: string;
  sourceFile: string;
  engine: string;
  redactedTarget: string;
}

export interface DbDiscoveryDto {
  workspacePath: string;
  files: DbFileEntryDto[];
  connectionHints: DbConnectionHintDto[];
}

export interface DbColumnSchemaDto {
  name: string;
  colType: string;
  notNull: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
}

export interface DbTableSchemaDto {
  name: string;
  kind: 'table' | 'view' | string;
  rowCount: number;
  rowCountCapped: boolean;
  columns: DbColumnSchemaDto[];
}

export interface DbSchemaDto {
  relativePath: string;
  tables: DbTableSchemaDto[];
}

export type DbCellValue = string | number | boolean | null;

export interface DbQueryResultDto {
  columns: string[];
  rows: DbCellValue[][];
  elapsedMs: number;
  truncated: boolean;
  affectedRows: number;
  readOnly: boolean;
}

export async function discoverWorkspaceDatabases(workspacePath: string): Promise<DbDiscoveryDto> {
  if (!isTauriEnvironment()) {
    return {
      workspacePath,
      files: [],
      connectionHints: [],
    };
  }
  return invokeFlatCommand<DbDiscoveryDto>('db_explorer_discover', {
    workspacePath,
  });
}

export async function getSqliteSchema(
  workspacePath: string,
  relativeDbPath: string
): Promise<DbSchemaDto> {
  return invokeFlatCommand<DbSchemaDto>('db_explorer_sqlite_schema', {
    workspacePath,
    relativeDbPath,
  });
}

export async function runSqliteQuery(
  workspacePath: string,
  relativeDbPath: string,
  sql: string,
  readOnly: boolean = true,
  maxRows?: number | null
): Promise<DbQueryResultDto> {
  return invokeFlatCommand<DbQueryResultDto>('db_explorer_sqlite_query', {
    workspacePath,
    relativeDbPath,
    sql,
    readOnly,
    maxRows: maxRows ?? null,
  });
}
