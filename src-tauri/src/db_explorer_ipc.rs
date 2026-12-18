//! Database Explorer IPC commands for Phase 4 (Database Explorer & Services Hub).
//!
//! Discovers local SQLite/DuckDB files and redacted Postgres connection hints
//! within a canonical workspace, inspects SQLite schemas in strict read-only
//! mode, and executes bounded SQLite queries with read-only statement guards.

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

const MAX_DISCOVERY_DEPTH: usize = 4;
const MAX_VISITED_ENTRIES: usize = 5_000;
const MAX_DISCOVERED_DBS: usize = 64;
const MAX_CONFIG_READ_BYTES: usize = 128 * 1024;
const MAX_SCHEMA_OBJECTS: usize = 200;
const ROW_COUNT_CAP: u64 = 100_000;
const DEFAULT_MAX_ROWS: u32 = 100;
const MIN_MAX_ROWS: u32 = 1;
const HARD_MAX_ROWS: u32 = 200;
const SQLITE_BUSY_TIMEOUT_MS: u64 = 2_000;

const SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "__pycache__",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbFileEntryDto {
    pub name: String,
    pub relative_path: String,
    pub engine: String,
    pub size_bytes: u64,
    pub modified_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectionHintDto {
    pub id: String,
    pub env_key: String,
    pub source_file: String,
    pub engine: String,
    pub redacted_target: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbDiscoveryDto {
    pub workspace_path: String,
    pub files: Vec<DbFileEntryDto>,
    pub connection_hints: Vec<DbConnectionHintDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnSchemaDto {
    pub name: String,
    pub col_type: String,
    pub not_null: bool,
    pub default_value: Option<String>,
    pub is_primary_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableSchemaDto {
    pub name: String,
    pub kind: String,
    pub row_count: u64,
    pub row_count_capped: bool,
    pub columns: Vec<DbColumnSchemaDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbSchemaDto {
    pub relative_path: String,
    pub tables: Vec<DbTableSchemaDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryResultDto {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub elapsed_ms: u64,
    pub truncated: bool,
    pub affected_rows: u64,
    pub read_only: bool,
}

fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{stripped}");
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    raw.into_owned()
}

fn validate_workspace_dir(workspace_path: &str) -> Result<PathBuf, String> {
    let trimmed = workspace_path.trim();
    if trimmed.is_empty() {
        return Err("Workspace path cannot be empty.".to_string());
    }
    if trimmed.starts_with("\\\\") || trimmed.starts_with("//") {
        return Err("Access denied: UNC workspace paths are not allowed.".to_string());
    }
    let canonical = fs::canonicalize(Path::new(trimmed))
        .map_err(|err| format!("Invalid workspace directory '{trimmed}': {err}"))?;
    let meta = fs::metadata(&canonical)
        .map_err(|err| format!("Unable to inspect workspace directory '{trimmed}': {err}"))?;
    if !meta.is_dir() {
        return Err(format!("Workspace path '{trimmed}' is not a directory."));
    }
    Ok(canonical)
}

pub(crate) fn resolve_contained_db_path(
    canon_workspace: &Path,
    relative_db_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = relative_db_path.trim();
    if trimmed.is_empty() {
        return Err("Database path cannot be empty.".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Database path contains invalid null byte.".to_string());
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return Err("Database path must be relative to the workspace root.".to_string());
    }
    for comp in rel.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("Database path traversal outside workspace is not allowed.".to_string());
            }
            _ => {}
        }
    }

    let joined = canon_workspace.join(rel);
    let canon_file = fs::canonicalize(&joined)
        .map_err(|err| format!("Database file '{trimmed}' is not accessible: {err}"))?;
    if !canon_file.starts_with(canon_workspace) {
        return Err("Refusing to open database file outside canonical workspace root.".to_string());
    }
    let meta = fs::metadata(&canon_file)
        .map_err(|err| format!("Unable to inspect database file '{trimmed}': {err}"))?;
    if !meta.is_file() {
        return Err(format!("Database path '{trimmed}' is not a regular file."));
    }
    Ok(canon_file)
}

fn classify_db_extension(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "db" | "sqlite" | "sqlite3" => Some("sqlite"),
        "duckdb" => Some("duckdb"),
        _ => None,
    }
}

fn walk_for_db_files(
    canon_root: &Path,
    current_dir: &Path,
    depth: usize,
    visited: &mut usize,
    out: &mut Vec<DbFileEntryDto>,
) {
    if depth > MAX_DISCOVERY_DEPTH || *visited >= MAX_VISITED_ENTRIES || out.len() >= MAX_DISCOVERED_DBS {
        return;
    }
    let Ok(entries) = fs::read_dir(current_dir) else { return; };

    for entry in entries.flatten() {
        if *visited >= MAX_VISITED_ENTRIES || out.len() >= MAX_DISCOVERED_DBS { break; }
        *visited += 1;
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else { continue; };
        if file_type.is_symlink() { continue; }

        if file_type.is_dir() {
            let name_str = entry.file_name().to_string_lossy().into_owned();
            if SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(&name_str)) { continue; }
            walk_for_db_files(canon_root, &path, depth + 1, visited, out);
        } else if file_type.is_file() {
            let Some(engine) = classify_db_extension(&path) else { continue; };
            let Ok(canon_file) = fs::canonicalize(&path) else { continue; };
            if !canon_file.starts_with(canon_root) { continue; }
            let Ok(rel) = canon_file.strip_prefix(canon_root) else { continue; };
            let meta = fs::metadata(&canon_file).ok();
            out.push(DbFileEntryDto {
                name: entry.file_name().to_string_lossy().into_owned(),
                relative_path: rel.to_string_lossy().replace('\\', "/"),
                engine: engine.to_string(),
                size_bytes: meta.as_ref().map(|m| m.len()).unwrap_or(0),
                modified_ms: meta
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64),
            });
        }
    }
}

fn read_bounded_config(canon_root: &Path, filename: &str) -> Option<String> {
    let candidate = canon_root.join(filename);
    if !candidate.exists() { return None; }
    let canon_file = fs::canonicalize(&candidate).ok()?;
    if !canon_file.starts_with(canon_root) { return None; }
    let meta = fs::metadata(&canon_file).ok()?;
    if !meta.is_file() || meta.len() > MAX_CONFIG_READ_BYTES as u64 { return None; }
    let mut buf = Vec::with_capacity(meta.len() as usize);
    File::open(&canon_file).ok()?.take((MAX_CONFIG_READ_BYTES + 1) as u64).read_to_end(&mut buf).ok()?;
    (buf.len() <= MAX_CONFIG_READ_BYTES).then(|| String::from_utf8(buf).ok()).flatten()
}

/// Redacts a Postgres connection URL to `host[:port][/database]` without ever
/// exposing credentials, passwords, or query parameters.
pub(crate) fn redact_postgres_url(raw_value: &str) -> String {
    let trimmed = raw_value.trim().trim_matches('"').trim_matches('\'');
    let without_scheme = trimmed
        .strip_prefix("postgres://")
        .or_else(|| trimmed.strip_prefix("postgresql://"))
        .unwrap_or(trimmed);

    // Strip any query string or fragment that may hold tokens/passwords.
    let without_query = without_scheme
        .split(['?', '#'])
        .next()
        .unwrap_or(without_scheme);

    // Drop user[:password]@ authority prefix if present.
    let host_and_path = match without_query.rsplit_once('@') {
        Some((_, after_at)) => after_at,
        None => without_query,
    };

    let (host_port, db_name) = match host_and_path.split_once('/') {
        Some((hp, db)) => (hp.trim(), db.trim()),
        None => (host_and_path.trim(), ""),
    };

    if host_port.is_empty() && db_name.is_empty() {
        return "postgres (redacted)".to_string();
    }
    let host_label = if host_port.is_empty() { "localhost:5432" } else { host_port };
    if db_name.is_empty() { host_label.to_string() } else { format!("{host_label}/{db_name}") }
}

fn is_postgres_env_key(k: &str) -> bool {
    matches!(
        k,
        "DATABASE_URL" | "POSTGRES_URL" | "POSTGRESQL_URL" | "PG_URL" | "PGDATABASE" | "PGHOST" | "POSTGRES_DB"
    ) || k.ends_with("_DATABASE_URL")
        || k.ends_with("_POSTGRES_URL")
}

fn is_secret_key(k: &str) -> bool {
    k.contains("PASS") || k.contains("SECRET") || k.contains("TOKEN") || k.contains("KEY")
}

fn parse_env_postgres_hints(
    source_file: &str,
    raw: &str,
    seen: &mut HashSet<String>,
    out: &mut Vec<DbConnectionHintDto>,
) {
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') { continue; }
        let cleaned = trimmed.strip_prefix("export ").unwrap_or(trimmed).trim();
        let Some((raw_key, raw_val)) = cleaned.split_once('=') else { continue; };
        let (key, val) = (raw_key.trim(), raw_val.trim());
        if key.is_empty() || val.is_empty() { continue; }
        let key_upper = key.to_ascii_uppercase();
        if is_secret_key(&key_upper) { continue; }
        let val_lower = val.trim_matches('"').trim_matches('\'').to_ascii_lowercase();
        let is_pg_url = val_lower.starts_with("postgres://") || val_lower.starts_with("postgresql://");
        if !is_pg_url && !is_postgres_env_key(&key_upper) { continue; }
        let id = format!("{source_file}:{key}");
        if !seen.insert(id.clone()) { continue; }
        let redacted_target = if is_pg_url {
            redact_postgres_url(val)
        } else {
            format!("configured in {source_file} (redacted)")
        };
        out.push(DbConnectionHintDto {
            id,
            env_key: key.to_string(),
            source_file: source_file.to_string(),
            engine: "postgres".to_string(),
            redacted_target,
        });
    }
}

fn parse_compose_postgres_hints(
    source_file: &str,
    raw: &str,
    seen: &mut HashSet<String>,
    out: &mut Vec<DbConnectionHintDto>,
) {
    let has_pg = raw.lines().any(|l| {
        let low = l.trim().to_ascii_lowercase();
        low.starts_with("image:") && low.contains("postgres")
    });
    if !has_pg { return; }

    let (mut db_name, mut port_label, mut env_key) = (None, None, None);
    for line in raw.lines() {
        let trimmed = line.trim().trim_start_matches('-').trim();
        if trimmed.is_empty() || trimmed.starts_with('#') { continue; }
        if let Some((k, v)) = trimmed.split_once('=').or_else(|| trimmed.split_once(':')) {
            let key = k.trim();
            let val = v.trim().trim_matches('"').trim_matches('\'');
            let key_upper = key.to_ascii_uppercase();
            if key_upper == "POSTGRES_DB" || key_upper == "DATABASE_URL" {
                if env_key.is_none() { env_key = Some(key.to_string()); }
                if key_upper == "POSTGRES_DB" && !val.is_empty() && !val.contains("${") {
                    db_name = Some(val.to_string());
                }
            } else if trimmed.contains(":5432") && port_label.is_none() {
                if let Some((host_p, _)) = trimmed.split_once(":5432") {
                    let clean_p = host_p.trim_matches('"').trim_matches('\'').trim();
                    if !clean_p.is_empty() && clean_p.chars().all(|c| c.is_ascii_digit()) {
                        port_label = Some(clean_p.to_string());
                    }
                }
            }
        }
    }

    let env_key = env_key.unwrap_or_else(|| "POSTGRES_SERVICE".to_string());
    let id = format!("{source_file}:{env_key}");
    if !seen.insert(id.clone()) { return; }
    let port = port_label.as_deref().unwrap_or("5432");
    let redacted_target = match db_name {
        Some(db) => format!("localhost:{port}/{db}"),
        None => format!("localhost:{port}"),
    };
    out.push(DbConnectionHintDto {
        id,
        env_key,
        source_file: source_file.to_string(),
        engine: "postgres".to_string(),
        redacted_target,
    });
}

pub fn db_explorer_discover_sync(workspace_path: &str) -> Result<DbDiscoveryDto, String> {
    let canon_root = validate_workspace_dir(workspace_path)?;
    let display_path = clean_display_path(&canon_root);

    let mut files = Vec::new();
    let mut visited = 0usize;
    walk_for_db_files(&canon_root, &canon_root, 0, &mut visited, &mut files);
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));

    let mut connection_hints = Vec::new();
    let mut seen_hints = HashSet::new();

    for env_file in [".env", ".env.local", ".env.development"] {
        if let Some(raw) = read_bounded_config(&canon_root, env_file) {
            parse_env_postgres_hints(env_file, &raw, &mut seen_hints, &mut connection_hints);
        }
    }
    for compose_file in [
        "docker-compose.yml",
        "docker-compose.yaml",
        "compose.yml",
        "compose.yaml",
    ] {
        if let Some(raw) = read_bounded_config(&canon_root, compose_file) {
            parse_compose_postgres_hints(
                compose_file,
                &raw,
                &mut seen_hints,
                &mut connection_hints,
            );
        }
    }

    Ok(DbDiscoveryDto {
        workspace_path: display_path,
        files,
        connection_hints,
    })
}

fn escape_sqlite_ident(ident: &str) -> String {
    ident.replace('"', "\"\"")
}

pub fn db_explorer_sqlite_schema_sync(
    workspace_path: &str,
    relative_db_path: &str,
) -> Result<DbSchemaDto, String> {
    let canon_root = validate_workspace_dir(workspace_path)?;
    let canon_db = resolve_contained_db_path(&canon_root, relative_db_path)?;

    let conn = Connection::open_with_flags(
        &canon_db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| format!("Failed opening SQLite database: {err}"))?;
    let _ = conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS));

    let mut stmt = conn
        .prepare(
            "SELECT name, type FROM sqlite_master \
             WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' \
             ORDER BY type ASC, name ASC LIMIT ?1",
        )
        .map_err(|err| format!("Failed querying sqlite_master: {err}"))?;

    let objects: Vec<(String, String)> = stmt
        .query_map([MAX_SCHEMA_OBJECTS as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|err| format!("Failed iterating schema objects: {err}"))?
        .filter_map(Result::ok)
        .collect();

    let mut tables = Vec::with_capacity(objects.len());
    for (name, kind) in objects {
        let escaped = escape_sqlite_ident(&name);
        let pragma_sql = format!("PRAGMA table_info(\"{escaped}\")");
        let columns = match conn.prepare(&pragma_sql) {
            Ok(mut col_stmt) => col_stmt
                .query_map([], |row| {
                    let col_name: String = row.get(1)?;
                    let col_type: String = row.get::<_, Option<String>>(2)?.unwrap_or_default();
                    let not_null: i64 = row.get(3)?;
                    let default_val: Option<String> = row.get(4)?;
                    let pk: i64 = row.get(5)?;
                    Ok(DbColumnSchemaDto {
                        name: col_name,
                        col_type,
                        not_null: not_null != 0,
                        default_value: default_val,
                        is_primary_key: pk > 0,
                    })
                })
                .map(|rows| rows.filter_map(Result::ok).collect())
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        };

        let count_sql = format!(
            "SELECT COUNT(*) FROM (SELECT 1 FROM \"{escaped}\" LIMIT {})",
            ROW_COUNT_CAP + 1
        );
        let raw_count: u64 = conn
            .query_row(&count_sql, [], |row| row.get::<_, i64>(0))
            .map(|c| c.max(0) as u64)
            .unwrap_or(0);
        let row_count_capped = raw_count > ROW_COUNT_CAP;
        let row_count = raw_count.min(ROW_COUNT_CAP);

        tables.push(DbTableSchemaDto {
            name,
            kind,
            row_count,
            row_count_capped,
            columns,
        });
    }

    Ok(DbSchemaDto {
        relative_path: relative_db_path.replace('\\', "/"),
        tables,
    })
}

/// Strips leading whitespace, `-- ...` line comments, and `/* ... */` block comments.
fn strip_leading_sql_comments(sql: &str) -> Result<&str, String> {
    let mut s = sql;
    loop {
        s = s.trim_start();
        if let Some(rest) = s.strip_prefix("--") {
            match rest.find('\n') {
                Some(idx) => s = &rest[idx + 1..],
                None => return Ok(""),
            }
        } else if let Some(rest) = s.strip_prefix("/*") {
            match rest.find("*/") {
                Some(idx) => s = &rest[idx + 2..],
                None => return Err("Unterminated SQL block comment.".to_string()),
            }
        } else {
            return Ok(s);
        }
    }
}

/// Rejects multi-statement SQL containing `;` followed by another statement
/// outside string literals or comments.
fn reject_multi_statement_sql(sql: &str) -> Result<(), String> {
    #[derive(Copy, Clone)]
    enum Mode { Code, Single, Double, LineComment, BlockComment }
    let (bytes, len) = (sql.as_bytes(), sql.len());
    let (mut i, mut mode) = (0usize, Mode::Code);

    while i < len {
        let b = bytes[i];
        let next = if i + 1 < len { bytes[i + 1] } else { 0 };
        match mode {
            Mode::LineComment => {
                if b == b'\n' { mode = Mode::Code; }
                i += 1;
            }
            Mode::BlockComment => {
                if b == b'*' && next == b'/' { mode = Mode::Code; i += 2; } else { i += 1; }
            }
            Mode::Single => {
                if b == b'\'' && next == b'\'' { i += 2; } else {
                    if b == b'\'' { mode = Mode::Code; }
                    i += 1;
                }
            }
            Mode::Double => {
                if b == b'"' && next == b'"' { i += 2; } else {
                    if b == b'"' { mode = Mode::Code; }
                    i += 1;
                }
            }
            Mode::Code => {
                if b == b'-' && next == b'-' { mode = Mode::LineComment; i += 2; }
                else if b == b'/' && next == b'*' { mode = Mode::BlockComment; i += 2; }
                else if b == b'\'' { mode = Mode::Single; i += 1; }
                else if b == b'"' { mode = Mode::Double; i += 1; }
                else if b == b';' {
                    if !strip_leading_sql_comments(&sql[i + 1..])?.is_empty() {
                        return Err("Multi-statement SQL chains (';') are not permitted in DB Explorer.".to_string());
                    }
                    return Ok(());
                } else { i += 1; }
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_sql_statement(sql: &str, read_only: bool) -> Result<String, String> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err("SQL query cannot be empty.".to_string());
    }
    reject_multi_statement_sql(trimmed)?;

    let body = strip_leading_sql_comments(trimmed)?;
    if body.is_empty() {
        return Err("SQL query contains only comments.".to_string());
    }

    if read_only {
        let first_word: String = body
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect::<String>()
            .to_ascii_uppercase();
        match first_word.as_str() {
            "SELECT" | "WITH" | "EXPLAIN" => {}
            "PRAGMA" => {
                if body.contains('=') {
                    return Err(
                        "Mutating PRAGMA assignments are blocked in read-only mode.".to_string(),
                    );
                }
            }
            _ => {
                return Err(format!(
                    "Read-only mode only allows SELECT, WITH, PRAGMA, or EXPLAIN statements (got '{first_word}')."
                ));
            }
        }
    }

    Ok(trimmed.to_string())
}

fn sqlite_value_to_json(val: ValueRef<'_>) -> serde_json::Value {
    match val {
        ValueRef::Null => serde_json::Value::Null,
        ValueRef::Integer(n) => serde_json::Value::from(n),
        ValueRef::Real(f) => serde_json::Number::from_f64(f)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null),
        ValueRef::Text(bytes) => {
            serde_json::Value::String(String::from_utf8_lossy(bytes).into_owned())
        }
        ValueRef::Blob(bytes) => serde_json::Value::String(format!("<blob {} bytes>", bytes.len())),
    }
}

pub fn db_explorer_sqlite_query_sync(
    workspace_path: &str,
    relative_db_path: &str,
    sql: &str,
    read_only: bool,
    max_rows: Option<u32>,
) -> Result<DbQueryResultDto, String> {
    let canon_root = validate_workspace_dir(workspace_path)?;
    let canon_db = resolve_contained_db_path(&canon_root, relative_db_path)?;
    let validated_sql = validate_sql_statement(sql, read_only)?;
    let row_cap = max_rows
        .unwrap_or(DEFAULT_MAX_ROWS)
        .clamp(MIN_MAX_ROWS, HARD_MAX_ROWS) as usize;

    let flags = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX
    };
    let conn = Connection::open_with_flags(&canon_db, flags)
        .map_err(|err| format!("Failed opening SQLite database: {err}"))?;
    let _ = conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS));

    let started = Instant::now();
    let mut stmt = conn
        .prepare(&validated_sql)
        .map_err(|err| format!("SQL error: {err}"))?;

    let col_count = stmt.column_count();
    if col_count == 0 {
        let affected = stmt
            .execute([])
            .map_err(|err| format!("SQL execution failed: {err}"))? as u64;
        return Ok(DbQueryResultDto {
            columns: Vec::new(),
            rows: Vec::new(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            truncated: false,
            affected_rows: affected,
            read_only,
        });
    }

    let columns: Vec<String> = stmt
        .column_names()
        .into_iter()
        .map(ToString::to_string)
        .collect();

    let mut rows_out: Vec<Vec<serde_json::Value>> = Vec::new();
    let mut truncated = false;
    let mut rows = stmt
        .query([])
        .map_err(|err| format!("SQL query execution failed: {err}"))?;

    while let Some(row) = rows
        .next()
        .map_err(|err| format!("Failed reading result row: {err}"))?
    {
        if rows_out.len() >= row_cap {
            truncated = true;
            break;
        }
        let mut cells = Vec::with_capacity(col_count);
        for idx in 0..col_count {
            let val = row
                .get_ref(idx)
                .map_err(|err| format!("Failed reading column {idx}: {err}"))?;
            cells.push(sqlite_value_to_json(val));
        }
        rows_out.push(cells);
    }

    Ok(DbQueryResultDto {
        columns,
        rows: rows_out,
        elapsed_ms: started.elapsed().as_millis() as u64,
        truncated,
        affected_rows: 0,
        read_only,
    })
}

#[tauri::command]
pub async fn db_explorer_discover(workspace_path: String) -> Result<DbDiscoveryDto, String> {
    tauri::async_runtime::spawn_blocking(move || db_explorer_discover_sync(&workspace_path))
        .await
        .map_err(|err| format!("db_explorer_discover task failed: {err}"))?
}

#[tauri::command]
pub async fn db_explorer_sqlite_schema(
    workspace_path: String,
    relative_db_path: String,
) -> Result<DbSchemaDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        db_explorer_sqlite_schema_sync(&workspace_path, &relative_db_path)
    })
    .await
    .map_err(|err| format!("db_explorer_sqlite_schema task failed: {err}"))?
}

#[tauri::command]
pub async fn db_explorer_sqlite_query(
    workspace_path: String,
    relative_db_path: String,
    sql: String,
    read_only: bool,
    max_rows: Option<u32>,
) -> Result<DbQueryResultDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        db_explorer_sqlite_query_sync(&workspace_path, &relative_db_path, &sql, read_only, max_rows)
    })
    .await
    .map_err(|err| format!("db_explorer_sqlite_query task failed: {err}"))?
}

#[cfg(test)]
#[path = "db_explorer_ipc_tests.rs"]
mod tests;
