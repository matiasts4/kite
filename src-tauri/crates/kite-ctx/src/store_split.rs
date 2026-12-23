//! Atomic storage split: migrates legacy monolithic `store.db` into hot-path
//! `ctx.db` and durable `memory.db` with verified backups, row-count parity,
//! retention pruning, and rollback safety.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::storage_maint::backup_store;
use crate::store::{now_unix_secs, ContextStore, ENV_DB_PATH};

/// Environment override for the durable project-memory SQLite database path.
pub const ENV_MEMORY_DB_PATH: &str = "KITE_MEMORY_DB_PATH";

/// Default retention window (days) for `read_records` during legacy split migration.
pub const DEFAULT_READ_RECORDS_RETENTION_DAYS: u64 = 7;

/// Default retention window (days) for `tool_cache` during legacy split migration.
pub const DEFAULT_TOOL_CACHE_RETENTION_DAYS: u64 = 14;

/// All durable project-memory base tables moved into `memory.db`.
pub const PM_TABLES: &[&str] = &[
    "pm_observations",
    "pm_observation_versions",
    "pm_relations",
    "pm_sessions",
    "pm_prompts",
    "pm_sync_cursors",
    "pm_recovery_tokens",
    "pm_meta",
    "pm_sync_state",
];

/// All hot-path context/telemetry/economy base tables moved into `ctx.db`.
pub const HOT_TABLES: &[&str] = &[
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
    "epistemic_seen",
];

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

fn non_empty_env(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Default path for the hot-path database (`KITE_CTX_DB_PATH` override if set,
/// else `~/.kite/ctx/ctx.db`).
pub fn default_ctx_db_path() -> PathBuf {
    if let Some(over) = non_empty_env(ENV_DB_PATH) {
        return over;
    }
    home_dir().join(".kite").join("ctx").join("ctx.db")
}

/// Default path for the durable project-memory database:
/// 1. `KITE_MEMORY_DB_PATH` override if set.
/// 2. If `KITE_CTX_DB_PATH` ends with `ctx.db`, use sibling `memory.db`.
/// 3. Else if `KITE_CTX_DB_PATH` is set to another file, reuse that file for
///    backwards compatibility with isolated tests.
/// 4. Else `~/.kite/ctx/memory.db`.
pub fn default_memory_db_path() -> PathBuf {
    if let Some(over) = non_empty_env(ENV_MEMORY_DB_PATH) {
        return over;
    }
    if let Some(ctx_over) = non_empty_env(ENV_DB_PATH) {
        if ctx_over
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("ctx.db"))
        {
            return ctx_over.with_file_name("memory.db");
        }
        return ctx_over;
    }
    home_dir().join(".kite").join("ctx").join("memory.db")
}

/// Legacy monolithic database path (`~/.kite/ctx/store.db`).
pub fn legacy_store_db_path() -> PathBuf {
    home_dir().join(".kite").join("ctx").join("store.db")
}

/// Resolved hot-path context database path for callers that do not auto-split:
/// prefers explicit `KITE_CTX_DB_PATH`, then `ctx.db` if already present (or when
/// no legacy `store.db` exists), falling back to legacy `store.db` pre-migration.
pub fn resolved_ctx_db_path() -> PathBuf {
    if let Some(over) = non_empty_env(ENV_DB_PATH) {
        return over;
    }
    let ctx = default_ctx_db_path();
    if ctx.exists() {
        return ctx;
    }
    let legacy = legacy_store_db_path();
    if legacy.exists() {
        return legacy;
    }
    ctx
}

/// Given a hot-path [`ContextStore`], returns the paired `memory.db` store when
/// `ctx_store` points to a split `ctx.db` (sibling `memory.db` exists or
/// `KITE_MEMORY_DB_PATH` is explicitly set); otherwise returns `ctx_store.clone()`
/// for full compatibility with `:memory:` and single-file test stores.
pub fn resolve_memory_store_for_ctx(ctx_store: &ContextStore) -> ContextStore {
    let Some(path) = ctx_store.db_path() else {
        return ctx_store.clone();
    };
    let is_ctx_db = path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("ctx.db"));
    if !is_ctx_db {
        return ctx_store.clone();
    }
    let mem_path = non_empty_env(ENV_MEMORY_DB_PATH).unwrap_or_else(|| path.with_file_name("memory.db"));
    if mem_path == path || (!mem_path.exists() && non_empty_env(ENV_MEMORY_DB_PATH).is_none()) {
        return ctx_store.clone();
    }
    ContextStore::open(&mem_path).unwrap_or_else(|_| ctx_store.clone())
}

/// Default backup directory (`~/.kite/ctx/backups`).
pub fn default_backup_dir() -> PathBuf {
    home_dir().join(".kite").join("ctx").join("backups")
}

/// Options controlling [`split_legacy_store`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SplitOptions {
    pub dry_run: bool,
    pub read_records_retention_days: u64,
    pub tool_cache_retention_days: u64,
}

impl Default for SplitOptions {
    fn default() -> Self {
        Self {
            dry_run: false,
            read_records_retention_days: DEFAULT_READ_RECORDS_RETENTION_DAYS,
            tool_cache_retention_days: DEFAULT_TOOL_CACHE_RETENTION_DAYS,
        }
    }
}

/// Report returned by [`split_legacy_store`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SplitMigrationReport {
    pub dry_run: bool,
    pub performed: bool,
    pub skipped_reason: Option<String>,
    pub legacy_path: PathBuf,
    pub ctx_path: PathBuf,
    pub memory_path: PathBuf,
    pub backup_path: Option<PathBuf>,
    pub legacy_bytes: u64,
    pub ctx_bytes: u64,
    pub memory_bytes: u64,
    pub pm_table_counts: BTreeMap<String, usize>,
    pub hot_table_counts: BTreeMap<String, usize>,
    pub pruned_read_records: usize,
    pub pruned_tool_cache: usize,
    pub quick_check_ctx: String,
    pub quick_check_memory: String,
}

impl SplitMigrationReport {
    fn skipped(
        legacy_path: &Path,
        ctx_path: &Path,
        memory_path: &Path,
        dry_run: bool,
        reason: &str,
    ) -> Self {
        Self {
            dry_run,
            performed: false,
            skipped_reason: Some(reason.to_string()),
            legacy_path: legacy_path.to_path_buf(),
            ctx_path: ctx_path.to_path_buf(),
            memory_path: memory_path.to_path_buf(),
            backup_path: None,
            legacy_bytes: fs::metadata(legacy_path).map(|m| m.len()).unwrap_or(0),
            ctx_bytes: fs::metadata(ctx_path).map(|m| m.len()).unwrap_or(0),
            memory_bytes: fs::metadata(memory_path).map(|m| m.len()).unwrap_or(0),
            pm_table_counts: BTreeMap::new(),
            hot_table_counts: BTreeMap::new(),
            pruned_read_records: 0,
            pruned_tool_cache: 0,
            quick_check_ctx: String::new(),
            quick_check_memory: String::new(),
        }
    }
}

struct TempCleanup {
    paths: Vec<PathBuf>,
    committed: bool,
}

impl Drop for TempCleanup {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        for p in &self.paths {
            let _ = fs::remove_file(p);
            remove_sidecars(p);
        }
    }
}

fn remove_sidecars(db_path: &Path) {
    let base = db_path.as_os_str().to_string_lossy();
    for suffix in ["-wal", "-shm"] {
        let sidecar = PathBuf::from(format!("{base}{suffix}"));
        if sidecar.exists() {
            let _ = fs::remove_file(sidecar);
        }
    }
}

fn now_unix_nanos() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn tmp_db_path(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("store.db");
    target.with_file_name(format!("{name}.tmp"))
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        params![table],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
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

fn count_rows(conn: &Connection, table: &str) -> Result<usize> {
    if !table_exists(conn, table) {
        return Ok(0);
    }
    let sql = format!("SELECT COUNT(*) FROM {table}");
    let count: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    Ok(count.max(0) as usize)
}

fn count_rows_older_than(conn: &Connection, table: &str, col: &str, cutoff: i64) -> Result<usize> {
    if !table_exists(conn, table) {
        return Ok(0);
    }
    if !table_columns(conn, table).iter().any(|c| c == col) {
        return Ok(0);
    }
    let sql = format!("SELECT COUNT(*) FROM {table} WHERE {col} < ?1");
    let count: i64 = conn.query_row(&sql, params![cutoff], |r| r.get(0))?;
    Ok(count.max(0) as usize)
}

fn copy_table(
    src: &Connection,
    dst: &Connection,
    table: &str,
    where_clause: Option<(&str, i64)>,
    replace_seeded: bool,
) -> Result<usize> {
    if !table_exists(src, table) {
        return Ok(0);
    }
    let src_cols = table_columns(src, table);
    if src_cols.is_empty() {
        return Ok(0);
    }
    let dst_cols: HashSet<String> = table_columns(dst, table).into_iter().collect();
    let shared: Vec<String> = src_cols
        .into_iter()
        .filter(|c| dst_cols.contains(c))
        .collect();
    if shared.is_empty() {
        return Ok(0);
    }

    if replace_seeded && count_rows(src, table)? > 0 {
        dst.execute(&format!("DELETE FROM {table}"), [])?;
    }

    let col_list = shared.join(", ");
    let placeholders = (1..=shared.len())
        .map(|i| format!("?{i}"))
        .collect::<Vec<_>>()
        .join(", ");

    let select_sql = match where_clause {
        Some((cond, _)) => format!("SELECT {col_list} FROM {table} WHERE {cond}"),
        None => format!("SELECT {col_list} FROM {table}"),
    };
    let insert_sql = format!("INSERT OR REPLACE INTO {table} ({col_list}) VALUES ({placeholders})");

    let mut sel = src.prepare(&select_sql)?;
    let mut ins = dst.prepare(&insert_sql)?;
    let mut rows = match where_clause {
        Some((_, cutoff)) => sel.query(params![cutoff])?,
        None => sel.query([])?,
    };

    let mut copied = 0usize;
    while let Some(row) = rows.next()? {
        let mut vals = Vec::with_capacity(shared.len());
        for idx in 0..shared.len() {
            vals.push(row.get::<_, rusqlite::types::Value>(idx)?);
        }
        ins.execute(rusqlite::params_from_iter(vals.iter()))?;
        copied += 1;
    }
    Ok(copied)
}

fn quick_check_ok(path: &Path) -> Result<String> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        out.push(row.get::<_, String>(0)?);
    }
    if out.len() == 1 && out[0].eq_ignore_ascii_case("ok") {
        Ok("ok".to_string())
    } else {
        Err(CtxError::InvalidInput(format!(
            "PRAGMA quick_check failed for '{}': {}",
            path.display(),
            out.join("; ")
        )))
    }
}

fn build_memory_tmp(
    src: &Connection,
    mem_tmp: &Path,
) -> Result<(BTreeMap<String, usize>, String)> {
    let _ = fs::remove_file(mem_tmp);
    remove_sidecars(mem_tmp);

    let mut expected = BTreeMap::new();
    let mut actual = BTreeMap::new();

    {
        let store = ContextStore::open(mem_tmp)?;
        store.with_conn(|dst| {
            dst.execute_batch("PRAGMA foreign_keys = OFF;")?;
            let tx = dst.transaction()?;
            for &table in PM_TABLES {
                let src_count = count_rows(src, table)?;
                expected.insert(table.to_string(), src_count);
                let replace_seeded = table == "pm_meta";
                let copied = copy_table(src, &tx, table, None, replace_seeded)?;
                actual.insert(table.to_string(), copied);
            }
            tx.execute(
                "INSERT INTO pm_observations_fts(pm_observations_fts) VALUES('rebuild')",
                [],
            )?;
            tx.execute(
                "INSERT INTO pm_prompts_fts(pm_prompts_fts) VALUES('rebuild')",
                [],
            )?;
            tx.commit()?;
            dst.execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA wal_checkpoint(TRUNCATE);
                 VACUUM;",
            )?;
            Ok(())
        })?;
        store.with_conn(|dst| {
            for &table in PM_TABLES {
                let exp = expected.get(table).copied().unwrap_or(0);
                if table == "pm_meta" && exp == 0 {
                    // Freshly seeded pm_meta rows are expected when legacy had none.
                    continue;
                }
                let got = count_rows(dst, table)?;
                if got != exp {
                    return Err(CtxError::InvalidInput(format!(
                        "memory.db parity mismatch for '{table}': expected {exp}, got {got}"
                    )));
                }
            }
            Ok(())
        })?;
    }

    remove_sidecars(mem_tmp);
    let qc = quick_check_ok(mem_tmp)?;
    Ok((actual, qc))
}

fn build_ctx_tmp(
    src: &Connection,
    ctx_tmp: &Path,
    read_cutoff: i64,
    tool_cache_cutoff: i64,
) -> Result<(BTreeMap<String, usize>, usize, usize, String)> {
    let _ = fs::remove_file(ctx_tmp);
    remove_sidecars(ctx_tmp);

    let mut expected = BTreeMap::new();
    let mut actual = BTreeMap::new();
    let mut pruned_read_records = 0usize;
    let mut pruned_tool_cache = 0usize;

    {
        let store = ContextStore::open(ctx_tmp)?;
        store.with_conn(|dst| {
            dst.execute_batch("PRAGMA foreign_keys = OFF;")?;
            let tx = dst.transaction()?;
            for &table in HOT_TABLES {
                let src_count = count_rows(src, table)?;
                expected.insert(table.to_string(), src_count);
                let (where_clause, replace_seeded) = match table {
                    "read_records" => {
                        let has_col = table_columns(src, table).iter().any(|c| c == "created_at");
                        (
                            if has_col {
                                Some(("created_at >= ?1", read_cutoff))
                            } else {
                                None
                            },
                            false,
                        )
                    }
                    "tool_cache" => {
                        let has_col = table_columns(src, table).iter().any(|c| c == "created_at");
                        (
                            if has_col {
                                Some(("created_at >= ?1", tool_cache_cutoff))
                            } else {
                                None
                            },
                            false,
                        )
                    }
                    "model_pricing" => (None, true),
                    _ => (None, false),
                };
                let copied = copy_table(src, &tx, table, where_clause, replace_seeded)?;
                if table == "read_records" {
                    pruned_read_records = src_count.saturating_sub(copied);
                } else if table == "tool_cache" {
                    pruned_tool_cache = src_count.saturating_sub(copied);
                }
                actual.insert(table.to_string(), copied);
            }
            tx.execute(
                "INSERT INTO ccr_chunks_fts(ccr_chunks_fts) VALUES('rebuild')",
                [],
            )?;
            tx.commit()?;
            dst.execute_batch(
                "PRAGMA foreign_keys = ON;
                 PRAGMA wal_checkpoint(TRUNCATE);
                 VACUUM;",
            )?;
            Ok(())
        })?;
        store.with_conn(|dst| {
            for &table in HOT_TABLES {
                let exp = expected.get(table).copied().unwrap_or(0);
                let got = count_rows(dst, table)?;
                if table == "model_pricing" && exp == 0 {
                    continue;
                }
                if table == "read_records" {
                    if got + pruned_read_records != exp {
                        return Err(CtxError::InvalidInput(format!(
                            "ctx.db parity mismatch for 'read_records': copied {got} + pruned {pruned_read_records} != source {exp}"
                        )));
                    }
                } else if table == "tool_cache" {
                    if got + pruned_tool_cache != exp {
                        return Err(CtxError::InvalidInput(format!(
                            "ctx.db parity mismatch for 'tool_cache': copied {got} + pruned {pruned_tool_cache} != source {exp}"
                        )));
                    }
                } else if got != exp {
                    return Err(CtxError::InvalidInput(format!(
                        "ctx.db parity mismatch for '{table}': expected {exp}, got {got}"
                    )));
                }
            }
            Ok(())
        })?;
    }

    remove_sidecars(ctx_tmp);
    let qc = quick_check_ok(ctx_tmp)?;
    Ok((actual, pruned_read_records, pruned_tool_cache, qc))
}

/// Atomically split a legacy monolithic `store.db` into `ctx.db` and `memory.db`.
pub fn split_legacy_store(
    legacy_path: &Path,
    ctx_path: &Path,
    memory_path: &Path,
    backup_dir: &Path,
    opts: &SplitOptions,
) -> Result<SplitMigrationReport> {
    if !legacy_path.exists() {
        return Ok(SplitMigrationReport::skipped(
            legacy_path,
            ctx_path,
            memory_path,
            opts.dry_run,
            "legacy store does not exist",
        ));
    }
    if ctx_path.exists() && memory_path.exists() {
        return Ok(SplitMigrationReport::skipped(
            legacy_path,
            ctx_path,
            memory_path,
            opts.dry_run,
            "split stores already exist",
        ));
    }
    if ctx_path.exists() ^ memory_path.exists() {
        return Err(CtxError::InvalidInput(format!(
            "partial split state detected (ctx.db exists={}, memory.db exists={}); inspect or remove the partial file before retrying split",
            ctx_path.exists(),
            memory_path.exists()
        )));
    }

    let now = now_unix_secs();
    let read_cutoff = now.saturating_sub((opts.read_records_retention_days as i64).saturating_mul(86_400));
    let tool_cache_cutoff =
        now.saturating_sub((opts.tool_cache_retention_days as i64).saturating_mul(86_400));
    let legacy_bytes = fs::metadata(legacy_path).map(|m| m.len()).unwrap_or(0);

    if opts.dry_run {
        let src = Connection::open_with_flags(legacy_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        src.busy_timeout(Duration::from_secs(5))?;
        let mut pm_counts = BTreeMap::new();
        for &t in PM_TABLES {
            pm_counts.insert(t.to_string(), count_rows(&src, t)?);
        }
        let mut hot_counts = BTreeMap::new();
        for &t in HOT_TABLES {
            hot_counts.insert(t.to_string(), count_rows(&src, t)?);
        }
        let pruned_read_records = count_rows_older_than(&src, "read_records", "created_at", read_cutoff)?;
        let pruned_tool_cache = count_rows_older_than(&src, "tool_cache", "created_at", tool_cache_cutoff)?;
        return Ok(SplitMigrationReport {
            dry_run: true,
            performed: false,
            skipped_reason: None,
            legacy_path: legacy_path.to_path_buf(),
            ctx_path: ctx_path.to_path_buf(),
            memory_path: memory_path.to_path_buf(),
            backup_path: None,
            legacy_bytes,
            ctx_bytes: 0,
            memory_bytes: 0,
            pm_table_counts: pm_counts,
            hot_table_counts: hot_counts,
            pruned_read_records,
            pruned_tool_cache,
            quick_check_ctx: "dry_run".to_string(),
            quick_check_memory: "dry_run".to_string(),
        });
    }

    if let Some(p) = ctx_path.parent() {
        if !p.as_os_str().is_empty() {
            fs::create_dir_all(p)?;
        }
    }
    if let Some(p) = memory_path.parent() {
        if !p.as_os_str().is_empty() {
            fs::create_dir_all(p)?;
        }
    }
    fs::create_dir_all(backup_dir)?;

    let backup = backup_store(legacy_path, backup_dir, 5)?;

    let mem_tmp = tmp_db_path(memory_path);
    let ctx_tmp = tmp_db_path(ctx_path);
    let mut cleanup = TempCleanup {
        paths: vec![mem_tmp.clone(), ctx_tmp.clone()],
        committed: false,
    };

    let (pm_table_counts, quick_check_memory, hot_table_counts, pruned_read_records, pruned_tool_cache, quick_check_ctx) = {
        let src = Connection::open_with_flags(legacy_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        src.busy_timeout(Duration::from_secs(5))?;
        let (pm_counts, qc_mem) = build_memory_tmp(&src, &mem_tmp)?;
        let (hot_counts, pruned_rr, pruned_tc, qc_ctx) =
            build_ctx_tmp(&src, &ctx_tmp, read_cutoff, tool_cache_cutoff)?;
        (pm_counts, qc_mem, hot_counts, pruned_rr, pruned_tc, qc_ctx)
    };

    // Commit phase: atomic rename of memory.db then ctx.db with rollback if the second fails.
    fs::rename(&mem_tmp, memory_path)?;
    if let Err(err) = fs::rename(&ctx_tmp, ctx_path) {
        let _ = fs::rename(memory_path, &mem_tmp);
        return Err(err.into());
    }
    cleanup.committed = true;

    // Archive legacy store.db out of the live path (removing WAL/SHM sidecars).
    let archive_name = format!("store-legacy-{}.db", now_unix_nanos());
    let archive_path = backup_dir.join(archive_name);
    if fs::rename(legacy_path, &archive_path).is_err() {
        let _ = fs::copy(legacy_path, &archive_path);
        let _ = fs::remove_file(legacy_path);
    }
    remove_sidecars(legacy_path);

    let ctx_bytes = fs::metadata(ctx_path).map(|m| m.len()).unwrap_or(0);
    let memory_bytes = fs::metadata(memory_path).map(|m| m.len()).unwrap_or(0);

    Ok(SplitMigrationReport {
        dry_run: false,
        performed: true,
        skipped_reason: None,
        legacy_path: legacy_path.to_path_buf(),
        ctx_path: ctx_path.to_path_buf(),
        memory_path: memory_path.to_path_buf(),
        backup_path: Some(backup.backup_path),
        legacy_bytes,
        ctx_bytes,
        memory_bytes,
        pm_table_counts,
        hot_table_counts,
        pruned_read_records,
        pruned_tool_cache,
        quick_check_ctx,
        quick_check_memory,
    })
}

struct LockFileGuard {
    path: PathBuf,
}

impl Drop for LockFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn acquire_split_lock(lock_path: &Path) -> Option<LockFileGuard> {
    if let Some(p) = lock_path.parent() {
        let _ = fs::create_dir_all(p);
    }
    for _ in 0..4 {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(_) => {
                return Some(LockFileGuard {
                    path: lock_path.to_path_buf(),
                });
            }
            Err(_) => {
                // Reclaim stale lock older than 60s.
                let is_stale = fs::metadata(lock_path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|m| m.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(60));
                if is_stale {
                    let _ = fs::remove_file(lock_path);
                    continue;
                }
                return None;
            }
        }
    }
    None
}

/// Automatically split `~/.kite/ctx/store.db` on first open when no explicit DB path
/// env overrides are active and neither `ctx.db` nor `memory.db` exists yet.
pub fn ensure_default_split_if_needed() -> Result<Option<SplitMigrationReport>> {
    if non_empty_env(ENV_DB_PATH).is_some() || non_empty_env(ENV_MEMORY_DB_PATH).is_some() {
        return Ok(None);
    }
    let legacy = legacy_store_db_path();
    let ctx = default_ctx_db_path();
    let memory = default_memory_db_path();
    if !legacy.is_file() || ctx.exists() || memory.exists() {
        return Ok(None);
    }
    let lock_path = legacy.with_file_name("store-split.lock");
    let mut guard = acquire_split_lock(&lock_path);
    if guard.is_none() {
        // Another process holds the split lock; wait briefly with bounded backoff
        // so callers do not race to open empty ctx.db/memory.db files mid-migration.
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(50));
            if ctx.exists() && memory.exists() {
                return Ok(None);
            }
            if let Some(g) = acquire_split_lock(&lock_path) {
                guard = Some(g);
                break;
            }
        }
    }
    let Some(_guard) = guard else {
        return Err(CtxError::InvalidInput(
            "storage split lock busy; deferring to legacy store".to_string(),
        ));
    };
    if !legacy.is_file() || (ctx.exists() && memory.exists()) {
        return Ok(None);
    }
    if ctx.exists() ^ memory.exists() {
        return Err(CtxError::InvalidInput(format!(
            "partial split state detected (ctx.db exists={}, memory.db exists={})",
            ctx.exists(),
            memory.exists()
        )));
    }
    let report = split_legacy_store(
        &legacy,
        &ctx,
        &memory,
        &default_backup_dir(),
        &SplitOptions::default(),
    )?;
    Ok(Some(report))
}

#[cfg(test)]
#[path = "store_split_tests.rs"]
mod tests;
