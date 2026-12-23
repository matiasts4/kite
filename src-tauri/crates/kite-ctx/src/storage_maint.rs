//! SQLite store maintenance: online backup, backup/salvage repair, and garbage collection.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, ContextStore};

/// Default number of recent `cache_ledger_lines` retained per session during GC.
pub const DEFAULT_LEDGER_LINES_KEEP_PER_SESSION: usize = 512;

/// Summary returned by [`backup_store`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupReport {
    pub source_path: PathBuf,
    pub backup_path: PathBuf,
    pub bytes: u64,
    pub quick_check: String,
    pub pruned_backups: usize,
    pub kept_backups: usize,
}

/// Summary returned by [`repair_store`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RepairReport {
    pub db_path: PathBuf,
    pub strategy: String,
    pub quarantine_path: Option<PathBuf>,
    pub source_backup: Option<PathBuf>,
    pub quick_check: String,
    pub salvaged_rows: BTreeMap<String, usize>,
    pub total_salvaged_rows: usize,
}

/// Summary returned by [`gc_store`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GcReport {
    pub dry_run: bool,
    pub older_than_days: u64,
    pub expired_ccr_entries: usize,
    pub deleted_ccr_chunks: usize,
    pub stale_fold_sessions: usize,
    pub trimmed_ledger_lines: usize,
    #[serde(default)]
    pub pruned_read_records: usize,
    #[serde(default)]
    pub pruned_tool_cache: usize,
    pub vacuumed: bool,
    pub db_bytes_before: Option<u64>,
    pub db_bytes_after: Option<u64>,
}

const CORE_SALVAGE_TABLES: &[&str] = &[
    "ccr_entries",
    "ccr_chunks",
    "read_records",
    "shared_entries",
    "tool_cache",
    "kv_sessions",
    "ledger_events",
    "browser_snapshots",
    "browser_chrome",
    "browser_recipes",
    "model_pricing",
    "browser_cost_runs",
    "pm_observations",
    "pm_observation_versions",
    "pm_relations",
    "pm_sessions",
    "pm_sync_state",
    "ctx_economy_config",
    "turn_guard_state",
    "repo_envelopes",
    "loop_guard_events",
    "repo_env_facts",
    "forgotten_env_facts",
    "folded_sessions",
    "session_injections",
    "tool_prune_evidence",
    "tool_prune_pending",
    "tool_prune_applied",
    "repo_activity",
    "fold_sessions",
    "cache_ledger_lines",
    "cache_ledger_folds",
];

fn now_unix_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn verify_quick_check(path: &Path) -> Result<String> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let mut rows = stmt.query([])?;
    let mut results = Vec::new();
    while let Some(row) = rows.next()? {
        let line: String = row.get(0)?;
        results.push(line);
    }
    if results.len() == 1 && results[0].eq_ignore_ascii_case("ok") {
        Ok("ok".to_string())
    } else {
        Err(CtxError::InvalidInput(format!(
            "PRAGMA quick_check failed for '{}': {}",
            path.display(),
            results.join("; ")
        )))
    }
}

fn remove_sqlite_sidecars(db_path: &Path) {
    let base = db_path.as_os_str().to_string_lossy();
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{base}{suffix}"));
        if sidecar.exists() {
            let _ = std::fs::remove_file(sidecar);
        }
    }
}

fn quarantine_existing_db(db_path: &Path) -> Result<Option<PathBuf>> {
    if !db_path.exists() {
        remove_sqlite_sidecars(db_path);
        return Ok(None);
    }
    let ts = now_unix_secs();
    let base = db_path.as_os_str().to_string_lossy();
    let mut candidate = PathBuf::from(format!("{base}.corrupt.{ts}.bak"));
    let mut idx = 1usize;
    while candidate.exists() {
        candidate = PathBuf::from(format!("{base}.corrupt.{ts}.{idx}.bak"));
        idx += 1;
    }
    std::fs::rename(db_path, &candidate)?;
    remove_sqlite_sidecars(db_path);
    Ok(Some(candidate))
}

fn unique_backup_path(backup_dir: &Path) -> PathBuf {
    let stamp = now_unix_nanos();
    let mut candidate = backup_dir.join(format!("store-backup-{stamp}.db"));
    let mut seq = 1usize;
    while candidate.exists() {
        candidate = backup_dir.join(format!("store-backup-{stamp}-{seq}.db"));
        seq += 1;
    }
    candidate
}

fn is_managed_backup_file(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.starts_with("store-backup-") && name.ends_with(".db")
}

/// Create an online-consistent SQLite backup via `VACUUM INTO`, verify it with
/// `PRAGMA quick_check`, and prune backups older than the newest `keep_n.max(1)`.
pub fn backup_store(db_path: &Path, backup_dir: &Path, keep_n: usize) -> Result<BackupReport> {
    if !db_path.exists() {
        return Err(CtxError::NotFound(format!(
            "database does not exist: {}",
            db_path.display()
        )));
    }
    std::fs::create_dir_all(backup_dir)?;

    let backup_path = unique_backup_path(backup_dir);
    let backup_str = backup_path.to_string_lossy().to_string();

    {
        let conn = Connection::open(db_path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute("VACUUM INTO ?1", params![backup_str])?;
    }

    let quick_check = verify_quick_check(&backup_path)?;
    let bytes = std::fs::metadata(&backup_path)?.len();

    let keep = keep_n.max(1);
    let mut managed: Vec<(SystemTime, String, PathBuf)> = Vec::new();
    for entry in std::fs::read_dir(backup_dir)? {
        let entry = entry?;
        let path = entry.path();
        if is_managed_backup_file(&path) {
            let mtime = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(UNIX_EPOCH);
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_string();
            managed.push((mtime, name, path));
        }
    }

    // Sort newest first (mtime descending, filename descending as tie-breaker).
    managed.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let mut pruned_backups = 0usize;
    for (_, _, old_path) in managed.iter().skip(keep) {
        if std::fs::remove_file(old_path).is_ok() {
            remove_sqlite_sidecars(old_path);
            pruned_backups += 1;
        }
    }
    let kept_backups = managed.len().saturating_sub(pruned_backups);

    Ok(BackupReport {
        source_path: db_path.to_path_buf(),
        backup_path,
        bytes,
        quick_check,
        pruned_backups,
        kept_backups,
    })
}

fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
    let sql = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let Ok(mut rows) = stmt.query([]) else {
        return Vec::new();
    };
    let mut cols = Vec::new();
    while let Ok(Some(row)) = rows.next() {
        if let Ok(name) = row.get::<_, String>(1) {
            cols.push(name);
        }
    }
    cols
}

fn salvage_table(src: &Connection, dst: &Connection, table: &str) -> usize {
    let src_cols = table_columns(src, table);
    if src_cols.is_empty() {
        return 0;
    }
    let dst_cols: HashSet<String> = table_columns(dst, table).into_iter().collect();
    let shared_cols: Vec<String> = src_cols
        .into_iter()
        .filter(|c| dst_cols.contains(c))
        .collect();
    if shared_cols.is_empty() {
        return 0;
    }

    let col_list = shared_cols.join(", ");
    let placeholders = (1..=shared_cols.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");
    let select_sql = format!("SELECT {col_list} FROM {table}");
    let insert_sql = format!("INSERT OR IGNORE INTO {table} ({col_list}) VALUES ({placeholders})");

    let Ok(mut sel) = src.prepare(&select_sql) else {
        return 0;
    };
    let Ok(mut ins) = dst.prepare(&insert_sql) else {
        return 0;
    };
    let Ok(mut rows) = sel.query([]) else {
        return 0;
    };

    let mut copied = 0usize;
    while let Ok(Some(row)) = rows.next() {
        let mut vals: Vec<rusqlite::types::Value> = Vec::with_capacity(shared_cols.len());
        let mut row_ok = true;
        for idx in 0..shared_cols.len() {
            match row.get::<_, rusqlite::types::Value>(idx) {
                Ok(v) => vals.push(v),
                Err(_) => {
                    row_ok = false;
                    break;
                }
            }
        }
        if !row_ok {
            continue;
        }
        if ins
            .execute(rusqlite::params_from_iter(vals.iter()))
            .is_ok()
        {
            copied += 1;
        }
    }
    copied
}

/// Repair a SQLite store either by restoring from a verified backup (`from_backup = Some(...)`)
/// or by salvaging readable rows from core tables into a fresh schema-v8 database.
pub fn repair_store(db_path: &Path, from_backup: Option<&Path>) -> Result<RepairReport> {
    if let Some(backup_path) = from_backup {
        if !backup_path.exists() {
            return Err(CtxError::NotFound(format!(
                "backup file does not exist: {}",
                backup_path.display()
            )));
        }
        verify_quick_check(backup_path)?;
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let quarantine_path = quarantine_existing_db(db_path)?;
        std::fs::copy(backup_path, db_path)?;
        let quick_check = verify_quick_check(db_path)?;
        return Ok(RepairReport {
            db_path: db_path.to_path_buf(),
            strategy: "from_backup".to_string(),
            quarantine_path,
            source_backup: Some(backup_path.to_path_buf()),
            quick_check,
            salvaged_rows: BTreeMap::new(),
            total_salvaged_rows: 0,
        });
    }

    if !db_path.exists() {
        return Err(CtxError::NotFound(format!(
            "database does not exist: {}",
            db_path.display()
        )));
    }
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let base = db_path.as_os_str().to_string_lossy();
    let temp_path = PathBuf::from(format!("{base}.salvage.{}.tmp.db", now_unix_nanos()));
    let mut salvaged_rows = BTreeMap::new();
    let mut total_salvaged_rows = 0usize;

    {
        let fresh_store = ContextStore::open(&temp_path)?;
        let src_conn = Connection::open(db_path)?;
        fresh_store.with_conn(|dst_conn| {
            dst_conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
            let tx = dst_conn.transaction()?;
            for table in CORE_SALVAGE_TABLES {
                let count = salvage_table(&src_conn, &tx, table);
                if count > 0 {
                    salvaged_rows.insert((*table).to_string(), count);
                    total_salvaged_rows += count;
                }
            }
            tx.commit()?;
            dst_conn.execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA wal_checkpoint(TRUNCATE);
                 PRAGMA journal_mode = DELETE;",
            )?;
            Ok(())
        })?;
    }

    let quick_check = verify_quick_check(&temp_path)?;
    let quarantine_path = quarantine_existing_db(db_path)?;
    std::fs::rename(&temp_path, db_path)?;
    remove_sqlite_sidecars(&temp_path);

    Ok(RepairReport {
        db_path: db_path.to_path_buf(),
        strategy: "salvage".to_string(),
        quarantine_path,
        source_backup: None,
        quick_check,
        salvaged_rows,
        total_salvaged_rows,
    })
}

/// Garbage-collect expired `ccr_entries`/`ccr_chunks`, stale `fold_sessions` older than
/// `older_than_days`, and `cache_ledger_lines` beyond the 512 most recent rows per session.
pub fn gc_store(store: &ContextStore, older_than_days: u64, dry_run: bool) -> Result<GcReport> {
    let now = now_unix_secs();
    let cutoff_secs = now.saturating_sub((older_than_days as i64).saturating_mul(86_400));
    let db_bytes_before = store
        .path()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len());

    let mut report = store.with_conn(|conn| {
        let expired_ccr_entries: usize = conn.query_row(
            "SELECT COUNT(*) FROM ccr_entries WHERE expires_at <= ?1",
            params![now],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let deleted_ccr_chunks: usize = conn.query_row(
            "SELECT COUNT(*) FROM ccr_chunks WHERE hash IN (SELECT hash FROM ccr_entries WHERE expires_at <= ?1)",
            params![now],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let stale_fold_sessions: usize = conn.query_row(
            "SELECT COUNT(*) FROM fold_sessions
             WHERE CASE WHEN updated_at > 10000000000 THEN updated_at < ?1 * 1000 ELSE updated_at < ?1 END",
            params![cutoff_secs],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let trimmed_ledger_lines: usize = conn.query_row(
            "SELECT COUNT(*) FROM (
                SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY seq DESC, id DESC) AS rn
                FROM cache_ledger_lines
             ) WHERE rn > ?1",
            params![DEFAULT_LEDGER_LINES_KEEP_PER_SESSION as i64],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let rr_cutoff = now.saturating_sub((older_than_days.max(1) as i64).saturating_mul(86_400));
        let rr_snap_cutoff = now.saturating_sub(crate::read_cache::DEFAULT_SESSION_READ_TTL_SECS);
        let pruned_read_records: usize = conn.query_row(
            "SELECT COUNT(*) FROM read_records WHERE created_at < ?1",
            params![rr_cutoff],
            |r| r.get::<_, i64>(0),
        )? as usize;

        let pruned_tool_cache: usize = conn.query_row(
            "SELECT COUNT(*) FROM tool_cache WHERE created_at < ?1 OR expires_at <= ?2",
            params![cutoff_secs, now],
            |r| r.get::<_, i64>(0),
        )? as usize;

        if !dry_run {
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM ccr_chunks WHERE hash IN (SELECT hash FROM ccr_entries WHERE expires_at <= ?1)",
                params![now],
            )?;
            tx.execute("DELETE FROM ccr_entries WHERE expires_at <= ?1", params![now])?;
            tx.execute(
                "DELETE FROM fold_sessions
                 WHERE CASE WHEN updated_at > 10000000000 THEN updated_at < ?1 * 1000 ELSE updated_at < ?1 END",
                params![cutoff_secs],
            )?;
            tx.execute(
                "DELETE FROM cache_ledger_lines WHERE id IN (
                    SELECT id FROM (
                        SELECT id, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY seq DESC, id DESC) AS rn
                        FROM cache_ledger_lines
                    ) WHERE rn > ?1
                )",
                params![DEFAULT_LEDGER_LINES_KEEP_PER_SESSION as i64],
            )?;
            tx.execute("DELETE FROM read_records WHERE created_at < ?1", params![rr_cutoff])?;
            tx.execute(
                "UPDATE read_records SET content_snapshot = '' WHERE created_at < ?1 AND length(content_snapshot) > 0",
                params![rr_snap_cutoff],
            )?;
            tx.execute(
                "DELETE FROM tool_cache WHERE created_at < ?1 OR expires_at <= ?2",
                params![cutoff_secs, now],
            )?;
            tx.execute("DELETE FROM browser_snapshots WHERE created_at < ?1", params![cutoff_secs])?;
            tx.execute("DELETE FROM turn_guard_state WHERE updated_at < ?1", params![cutoff_secs])?;
            tx.commit()?;

            conn.execute_batch(
                "PRAGMA wal_checkpoint(TRUNCATE);
                 VACUUM;",
            )?;
        }

        Ok(GcReport {
            dry_run,
            older_than_days,
            expired_ccr_entries,
            deleted_ccr_chunks,
            stale_fold_sessions,
            trimmed_ledger_lines,
            pruned_read_records,
            pruned_tool_cache,
            vacuumed: !dry_run,
            db_bytes_before,
            db_bytes_after: None,
        })
    })?;

    report.db_bytes_after = store
        .path()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len());

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_sample_data(store: &ContextStore) {
        store
            .with_conn(|conn| {
                let now = now_unix_secs();
                conn.execute(
                    "INSERT INTO ccr_entries (
                        hash, original_text, compressed_preview, strategy, tool_name,
                        original_tokens, compressed_tokens, created_at, last_accessed_at, expires_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        "validhash00112233",
                        "full original text",
                        "preview",
                        "auto_ccr",
                        "cargo",
                        50,
                        10,
                        now,
                        now,
                        now + 3600
                    ],
                )?;
                conn.execute(
                    "INSERT INTO fold_sessions (session_id, state_json, parent_session_id, updated_at)
                     VALUES (?1, ?2, NULL, ?3)",
                    params!["sess-live", "{\"blocks\":[]}", now],
                )?;
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn backup_creates_verified_snapshot_and_prunes_older_than_keep_n() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("store.db");
        let backup_dir = dir.path().join("backups");

        let store = ContextStore::open(&db_path).unwrap();
        seed_sample_data(&store);
        drop(store);

        let r1 = backup_store(&db_path, &backup_dir, 2).unwrap();
        assert_eq!(r1.quick_check, "ok");
        assert!(r1.backup_path.exists());
        assert!(r1.bytes > 0);
        assert_eq!(r1.kept_backups, 1);
        assert_eq!(r1.pruned_backups, 0);

        std::thread::sleep(Duration::from_millis(5));
        let r2 = backup_store(&db_path, &backup_dir, 2).unwrap();
        assert_eq!(r2.kept_backups, 2);
        assert_eq!(r2.pruned_backups, 0);

        std::thread::sleep(Duration::from_millis(5));
        let r3 = backup_store(&db_path, &backup_dir, 2).unwrap();
        assert_eq!(r3.quick_check, "ok");
        assert_eq!(r3.kept_backups, 2);
        assert_eq!(r3.pruned_backups, 1);
        assert!(!r1.backup_path.exists(), "oldest backup must be pruned");
        assert!(r2.backup_path.exists());
        assert!(r3.backup_path.exists());
    }

    #[test]
    fn repair_from_backup_quarantines_corrupt_db_and_restores_verified_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("store.db");
        let backup_dir = dir.path().join("backups");

        {
            let store = ContextStore::open(&db_path).unwrap();
            seed_sample_data(&store);
        }
        let backup = backup_store(&db_path, &backup_dir, 2).unwrap();

        // Corrupt live DB on disk
        std::fs::write(&db_path, b"not a valid sqlite file").unwrap();

        let report = repair_store(&db_path, Some(&backup.backup_path)).unwrap();
        assert_eq!(report.strategy, "from_backup");
        assert_eq!(report.quick_check, "ok");
        let quarantine = report.quarantine_path.expect("corrupt DB must be quarantined");
        assert!(quarantine.exists());

        let restored = ContextStore::open(&db_path).unwrap();
        restored
            .with_conn(|conn| {
                let text: String = conn.query_row(
                    "SELECT original_text FROM ccr_entries WHERE hash = 'validhash00112233'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(text, "full original text");
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn repair_without_backup_salvages_readable_rows_into_fresh_v8_db() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("salvage_target.db");

        {
            let store = ContextStore::open(&db_path).unwrap();
            seed_sample_data(&store);
        }

        let report = repair_store(&db_path, None).unwrap();
        assert_eq!(report.strategy, "salvage");
        assert_eq!(report.quick_check, "ok");
        assert!(report.total_salvaged_rows >= 2);
        assert_eq!(report.salvaged_rows.get("ccr_entries").copied(), Some(1));
        assert_eq!(report.salvaged_rows.get("fold_sessions").copied(), Some(1));
        assert!(report.quarantine_path.as_ref().is_some_and(|p| p.exists()));

        let reopened = ContextStore::open(&db_path).unwrap();
        reopened
            .with_conn(|conn| {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM fold_sessions WHERE session_id = 'sess-live'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(count, 1);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn gc_store_respects_dry_run_and_prunes_expired_stale_and_excess_ledger_rows() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("gc.db");
        let store = ContextStore::open(&db_path).unwrap();
        let now = now_unix_secs();
        let old_ts = now - (10 * 86_400);

        store
            .with_conn(|conn| {
                // 1 expired + 1 active CCR entry with chunks
                conn.execute(
                    "INSERT INTO ccr_entries VALUES ('exp01', 'old', 'p', 's', 't', 10, 5, ?1, ?1, ?2)",
                    params![old_ts, now - 10],
                )?;
                conn.execute(
                    "INSERT INTO ccr_chunks (hash, start_line, end_line, content) VALUES ('exp01', 1, 1, 'old')",
                    [],
                )?;
                conn.execute(
                    "INSERT INTO ccr_entries VALUES ('live01', 'new', 'p', 's', 't', 10, 5, ?1, ?1, ?2)",
                    params![now, now + 3600],
                )?;
                conn.execute(
                    "INSERT INTO ccr_chunks (hash, start_line, end_line, content) VALUES ('live01', 1, 1, 'new')",
                    [],
                )?;

                // 1 stale + 1 fresh fold_session
                conn.execute(
                    "INSERT INTO fold_sessions VALUES ('fold-old', '{}', NULL, ?1)",
                    params![old_ts],
                )?;
                conn.execute(
                    "INSERT INTO fold_sessions VALUES ('fold-new', '{}', NULL, ?1)",
                    params![now],
                )?;

                // 520 cache_ledger_lines for sess-a (expect 8 trimmed) and 10 for sess-b (expect 0 trimmed)
                for seq in 1..=520 {
                    conn.execute(
                        "INSERT INTO cache_ledger_lines (
                            session_id, seq, at_ms, input_tokens, cached_tokens, output_tokens,
                            new_content, comp_repay, ttl_repay
                        ) VALUES ('sess-a', ?1, ?2, 100, 80, 10, 20, 0, 0)",
                        params![seq, now * 1000 + seq],
                    )?;
                }
                for seq in 1..=10 {
                    conn.execute(
                        "INSERT INTO cache_ledger_lines (
                            session_id, seq, at_ms, input_tokens, cached_tokens, output_tokens,
                            new_content, comp_repay, ttl_repay
                        ) VALUES ('sess-b', ?1, ?2, 100, 80, 10, 20, 0, 0)",
                        params![seq, now * 1000 + seq],
                    )?;
                }
                Ok(())
            })
            .unwrap();

        let dry = gc_store(&store, 7, true).unwrap();
        assert!(dry.dry_run);
        assert!(!dry.vacuumed);
        assert_eq!(dry.expired_ccr_entries, 1);
        assert_eq!(dry.deleted_ccr_chunks, 1);
        assert_eq!(dry.stale_fold_sessions, 1);
        assert_eq!(dry.trimmed_ledger_lines, 8);

        // Dry run must not mutate rows
        store
            .with_conn(|conn| {
                let ccr_count: i64 = conn.query_row("SELECT COUNT(*) FROM ccr_entries", [], |r| r.get(0))?;
                assert_eq!(ccr_count, 2);
                Ok(())
            })
            .unwrap();

        let real = gc_store(&store, 7, false).unwrap();
        assert!(!real.dry_run);
        assert!(real.vacuumed);
        assert_eq!(real.expired_ccr_entries, 1);
        assert_eq!(real.deleted_ccr_chunks, 1);
        assert_eq!(real.stale_fold_sessions, 1);
        assert_eq!(real.trimmed_ledger_lines, 8);
        assert!(real.db_bytes_before.is_some());
        assert!(real.db_bytes_after.is_some());

        store
            .with_conn(|conn| {
                let ccr_count: i64 = conn.query_row("SELECT COUNT(*) FROM ccr_entries", [], |r| r.get(0))?;
                let chunk_count: i64 = conn.query_row("SELECT COUNT(*) FROM ccr_chunks", [], |r| r.get(0))?;
                let fold_count: i64 = conn.query_row("SELECT COUNT(*) FROM fold_sessions", [], |r| r.get(0))?;
                let sess_a_lines: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM cache_ledger_lines WHERE session_id = 'sess-a'",
                    [],
                    |r| r.get(0),
                )?;
                let sess_a_min_seq: i64 = conn.query_row(
                    "SELECT MIN(seq) FROM cache_ledger_lines WHERE session_id = 'sess-a'",
                    [],
                    |r| r.get(0),
                )?;
                let sess_b_lines: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM cache_ledger_lines WHERE session_id = 'sess-b'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ccr_count, 1);
                assert_eq!(chunk_count, 1);
                assert_eq!(fold_count, 1);
                assert_eq!(sess_a_lines, 512);
                assert_eq!(sess_a_min_seq, 9);
                assert_eq!(sess_b_lines, 10);
                Ok(())
            })
            .unwrap();
    }
}
