//! Isolated disposable SQLite WAL store for `~/.kite/audit-telemetry.db`.

use crate::audit_telemetry::config::{
    env_toggle_override, read_audit_config, resolve_audit_config_path, resolve_audit_db_path,
};
use crate::audit_telemetry::types::{
    AuditStatusSnapshot, CompactionAuditEvent, SpaceAuditEvent,
};
use rusqlite::{params, Connection, OpenFlags};
use std::fs;
use std::path::{Path, PathBuf};

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS audit_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS compaction_audit_events (
    event_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT,
    trigger TEXT NOT NULL,
    engine TEXT NOT NULL,
    outcome TEXT NOT NULL,
    tokens_before INTEGER,
    tokens_after INTEGER,
    tokens_freed INTEGER,
    reduction_pct REAL,
    post_token_source TEXT NOT NULL DEFAULT 'unknown',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    masked_tool_outputs INTEGER NOT NULL DEFAULT 0,
    dropped_reasoning_blocks INTEGER NOT NULL DEFAULT 0,
    error_reason TEXT,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compaction_audit_created
    ON compaction_audit_events (created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_compaction_audit_thread
    ON compaction_audit_events (thread_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS space_audit_events (
    event_id TEXT PRIMARY KEY,
    backend TEXT NOT NULL,
    operation TEXT NOT NULL,
    origin TEXT NOT NULL,
    tx_id TEXT,
    repo_key TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    reused_warm_slot INTEGER,
    strategy TEXT,
    outcome TEXT NOT NULL,
    files_changed INTEGER NOT NULL DEFAULT 0,
    dirty_files INTEGER NOT NULL DEFAULT 0,
    path_overlaps INTEGER NOT NULL DEFAULT 0,
    contract_overlaps INTEGER NOT NULL DEFAULT 0,
    symbol_conflicts INTEGER NOT NULL DEFAULT 0,
    public_deltas INTEGER NOT NULL DEFAULT 0,
    slot_recycled INTEGER,
    error_code TEXT,
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_space_audit_created
    ON space_audit_events (created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_space_audit_backend_op
    ON space_audit_events (backend, operation, created_at_ms DESC);
"#;

pub fn open_readonly(path: &Path) -> Result<Connection, String> {
    if !path.is_file() {
        return Err(format!("database file not found: {}", path.display()));
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)
        .map_err(|e| format!("failed to open {} read-only: {e}", path.display()))?;
    let _ = conn.pragma_update(None, "busy_timeout", 2500);
    let _ = conn.pragma_update(None, "query_only", true);
    Ok(conn)
}

fn open_readwrite_init(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create audit db dir {}: {e}", parent.display()))?;
    }
    let conn = Connection::open(path)
        .map_err(|e| format!("failed to open audit db {}: {e}", path.display()))?;
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.pragma_update(None, "busy_timeout", 3000);
    let _ = conn.pragma_update(None, "synchronous", "NORMAL");
    conn.execute_batch(SCHEMA_SQL)
        .map_err(|e| format!("failed to initialize audit db schema: {e}"))?;
    let _ = conn.execute(
        "INSERT OR REPLACE INTO audit_meta (key, value) VALUES ('schema_version', '1')",
        [],
    );
    Ok(conn)
}

pub fn insert_compaction_event_at(
    db_path: &Path,
    event: &CompactionAuditEvent,
) -> Result<(), String> {
    let conn = open_readwrite_init(db_path)?;
    conn.execute(
        "INSERT OR REPLACE INTO compaction_audit_events (
            event_id, thread_id, provider, model, trigger, engine, outcome,
            tokens_before, tokens_after, tokens_freed, reduction_pct,
            post_token_source, duration_ms, masked_tool_outputs, dropped_reasoning_blocks,
            error_reason, created_at_ms
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7,
            ?8, ?9, ?10, ?11,
            ?12, ?13, ?14, ?15,
            ?16, ?17
        )",
        params![
            event.event_id,
            event.thread_id,
            event.provider,
            event.model,
            event.trigger,
            event.engine,
            event.outcome,
            event.tokens_before.map(|v| v as i64),
            event.tokens_after.map(|v| v as i64),
            event.tokens_freed.map(|v| v as i64),
            event.reduction_pct,
            event.post_token_source,
            event.duration_ms as i64,
            event.masked_tool_outputs as i64,
            event.dropped_reasoning_blocks as i64,
            event.error_reason,
            event.created_at_ms,
        ],
    )
    .map_err(|e| format!("failed to insert compaction audit event: {e}"))?;
    Ok(())
}

pub fn insert_space_event_at(db_path: &Path, event: &SpaceAuditEvent) -> Result<(), String> {
    let conn = open_readwrite_init(db_path)?;
    conn.execute(
        "INSERT OR REPLACE INTO space_audit_events (
            event_id, backend, operation, origin, tx_id, repo_key,
            duration_ms, reused_warm_slot, strategy, outcome,
            files_changed, dirty_files, path_overlaps, contract_overlaps,
            symbol_conflicts, public_deltas, slot_recycled, error_code, created_at_ms
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6,
            ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14,
            ?15, ?16, ?17, ?18, ?19
        )",
        params![
            event.event_id,
            event.backend,
            event.operation,
            event.origin,
            event.tx_id,
            event.repo_key,
            event.duration_ms as i64,
            event.reused_warm_slot.map(|b| if b { 1i64 } else { 0i64 }),
            event.strategy,
            event.outcome,
            event.files_changed as i64,
            event.dirty_files as i64,
            event.path_overlaps as i64,
            event.contract_overlaps as i64,
            event.symbol_conflicts as i64,
            event.public_deltas as i64,
            event.slot_recycled.map(|b| if b { 1i64 } else { 0i64 }),
            event.error_code,
            event.created_at_ms,
        ],
    )
    .map_err(|e| format!("failed to insert space audit event: {e}"))?;
    Ok(())
}

fn sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{}", db_path.display(), suffix))
}

/// Removes only the isolated `audit-telemetry.db` (and its `-wal`/`-shm` sidecars).
/// Returns `true` if the database existed and was deleted.
pub fn clear_audit_db_at(db_path: &Path) -> Result<bool, String> {
    let mut removed_any = false;
    for candidate in [
        db_path.to_path_buf(),
        sidecar_path(db_path, "-wal"),
        sidecar_path(db_path, "-shm"),
    ] {
        if candidate.exists() {
            fs::remove_file(&candidate)
                .map_err(|e| format!("failed to remove {}: {e}", candidate.display()))?;
            if candidate == db_path {
                removed_any = true;
            }
        }
    }
    Ok(removed_any)
}

pub fn clear_audit_db() -> Result<bool, String> {
    let db_path = resolve_audit_db_path();
    clear_audit_db_at(&db_path)
}

pub fn inspect_audit_db_status_at(
    config_path: &Path,
    db_path: &Path,
    enabled: bool,
    env_override: Option<bool>,
    updated_at_ms: i64,
) -> AuditStatusSnapshot {
    let db_exists = db_path.is_file();
    let mut db_bytes = if db_exists {
        fs::metadata(db_path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };
    for suffix in ["-wal", "-shm"] {
        let p = sidecar_path(db_path, suffix);
        if p.is_file() {
            db_bytes = db_bytes.saturating_add(fs::metadata(&p).map(|m| m.len()).unwrap_or(0));
        }
    }

    let mut compaction_events = 0u64;
    let mut space_events = 0u64;
    let mut oldest_event_ms: Option<i64> = None;
    let mut newest_event_ms: Option<i64> = None;

    if db_exists {
        if let Ok(conn) = open_readonly(db_path) {
            compaction_events = conn
                .query_row("SELECT COUNT(*) FROM compaction_audit_events", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0)
                .max(0) as u64;
            space_events = conn
                .query_row("SELECT COUNT(*) FROM space_audit_events", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0)
                .max(0) as u64;

            let c_bounds: (Option<i64>, Option<i64>) = conn
                .query_row(
                    "SELECT MIN(created_at_ms), MAX(created_at_ms) FROM compaction_audit_events",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap_or((None, None));
            let s_bounds: (Option<i64>, Option<i64>) = conn
                .query_row(
                    "SELECT MIN(created_at_ms), MAX(created_at_ms) FROM space_audit_events",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap_or((None, None));

            oldest_event_ms = match (c_bounds.0, s_bounds.0) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
            newest_event_ms = match (c_bounds.1, s_bounds.1) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                (None, None) => None,
            };
        }
    }

    AuditStatusSnapshot {
        enabled: env_override.unwrap_or(enabled),
        env_override,
        updated_at_ms,
        config_path: config_path.to_string_lossy().into_owned(),
        db_path: db_path.to_string_lossy().into_owned(),
        db_exists,
        db_bytes,
        compaction_events,
        space_events,
        oldest_event_ms,
        newest_event_ms,
    }
}

pub fn inspect_audit_db_status() -> AuditStatusSnapshot {
    let cfg = read_audit_config();
    let env_ovr = env_toggle_override();
    inspect_audit_db_status_at(
        &resolve_audit_config_path(),
        &resolve_audit_db_path(),
        cfg.enabled,
        env_ovr,
        cfg.updated_at_ms,
    )
}
