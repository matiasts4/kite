use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

use crate::error::Result;

/// Environment override used by tests and isolated callers for the SQLite database path.
pub const ENV_DB_PATH: &str = "KITE_CTX_DB_PATH";

/// Current SQLite schema revision tracked via `PRAGMA user_version` to skip redundant DDL.
pub const CURRENT_SCHEMA_VERSION: i64 = 6;

/// Default path under `~/.kite/ctx/store.db`.
pub fn default_db_path() -> PathBuf {
    if let Ok(override_path) = std::env::var(ENV_DB_PATH) {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);

    home.join(".kite").join("ctx").join("store.db")
}

/// Current UNIX timestamp in seconds.
pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// Shared SQLite persistence layer backing CCR, read deduplication, shared handoffs,
/// KV-prefix tracking, and token-savings telemetry.
#[derive(Clone)]
pub struct ContextStore {
    conn: Arc<Mutex<Connection>>,
    path: Option<PathBuf>,
    on_savings_hook: Arc<Mutex<Option<Arc<dyn Fn() + Send + Sync>>>>,
}

impl ContextStore {
    /// Open or initialize the SQLite database at the given path.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path_ref = path.as_ref();
        if let Some(parent) = path_ref.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let mut conn = Connection::open(path_ref)?;
        ensure_initialized(&mut conn, false)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: Some(path_ref.to_path_buf()),
            on_savings_hook: Arc::new(Mutex::new(None)),
        })
    }

    /// Open the default database (`KITE_CTX_DB_PATH` or `~/.kite/ctx/store.db`).
    pub fn open_default() -> Result<Self> {
        Self::open(default_db_path())
    }

    /// Open an isolated in-memory database (useful for tests).
    pub fn open_in_memory() -> Result<Self> {
        let mut conn = Connection::open_in_memory()?;
        ensure_initialized(&mut conn, true)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: None,
            on_savings_hook: Arc::new(Mutex::new(None)),
        })
    }

    /// Register (or clear) a thread-safe callback invoked after savings/cost mutations commit.
    pub fn set_on_savings_hook(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        let mut guard = self
            .on_savings_hook
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = hook;
    }

    /// Invoke the registered post-mutation savings hook (if any) outside any mutex lock.
    pub fn notify_savings_recorded(&self) {
        let hook = {
            let guard = self
                .on_savings_hook
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.clone()
        };
        if let Some(cb) = hook {
            cb();
        }
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Execute a closure with exclusive access to the underlying SQLite connection.
    pub fn with_conn<F, T>(&self, f: F) -> Result<T>
    where
        F: FnOnce(&mut Connection) -> Result<T>,
    {
        let mut guard = self
            .conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        f(&mut guard)
    }
}

fn ensure_initialized(conn: &mut Connection, is_memory: bool) -> Result<()> {
    conn.busy_timeout(Duration::from_secs(5))?;
    let initial_version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap_or(0);
    if is_memory || initial_version < CURRENT_SCHEMA_VERSION {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;
        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version: i64 = tx
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        if is_memory || version < CURRENT_SCHEMA_VERSION {
            if version > 0 && version < 5 && has_column(&tx, "ccr_chunks_fts", "hash") {
                tx.execute_batch("DROP TABLE IF EXISTS ccr_chunks_fts;")?;
            }
            init_schema(&tx)?;
            migrate_schema(&tx, version)?;
            tx.execute_batch(&format!("PRAGMA user_version = {CURRENT_SCHEMA_VERSION};"))?;
        }
        tx.commit()?;
    } else {
        conn.execute_batch(
            "PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;
    }
    Ok(())
}

fn has_column(conn: &Connection, table: &str, col_name: &str) -> bool {
    let sql = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return false;
    };
    let Ok(mut rows) = stmt.query([]) else {
        return false;
    };
    while let Ok(Some(row)) = rows.next() {
        if let Ok(name) = row.get::<_, String>(1) {
            if name == col_name {
                return true;
            }
        }
    }
    false
}

fn migrate_schema(conn: &Connection, prior_version: i64) -> Result<()> {
    if !has_column(conn, "kv_sessions", "prefix_hits") {
        conn.execute(
            "ALTER TABLE kv_sessions ADD COLUMN prefix_hits INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if prior_version > 0 && prior_version < 5 {
        let mut to_index: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT e.hash, e.original_text
                 FROM ccr_entries e
                 WHERE NOT EXISTS (SELECT 1 FROM ccr_chunks c WHERE c.hash = e.hash)",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                to_index.push((r.get(0)?, r.get(1)?));
            }
        }
        for (hash, original) in to_index {
            crate::ccr_store::index_ccr_chunks(conn, &hash, &original)?;
        }
    }
    Ok(())
}

fn init_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS ccr_entries (
            hash TEXT PRIMARY KEY,
            original_text TEXT NOT NULL,
            compressed_preview TEXT NOT NULL,
            strategy TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            original_tokens INTEGER NOT NULL,
            compressed_tokens INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            last_accessed_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ccr_expires ON ccr_entries(expires_at);
        CREATE INDEX IF NOT EXISTS idx_ccr_lru ON ccr_entries(last_accessed_at);

        CREATE TABLE IF NOT EXISTS ccr_chunks (
            id INTEGER PRIMARY KEY,
            hash TEXT NOT NULL,
            start_line INTEGER NOT NULL,
            end_line INTEGER NOT NULL,
            content TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ccr_chunks_hash ON ccr_chunks(hash);

        CREATE VIRTUAL TABLE IF NOT EXISTS ccr_chunks_fts USING fts5(
            content,
            content='ccr_chunks',
            content_rowid='id',
            tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS trg_ccr_chunks_ai AFTER INSERT ON ccr_chunks BEGIN
            INSERT INTO ccr_chunks_fts(rowid, content) VALUES (new.id, new.content);
        END;
        CREATE TRIGGER IF NOT EXISTS trg_ccr_chunks_ad AFTER DELETE ON ccr_chunks BEGIN
            INSERT INTO ccr_chunks_fts(ccr_chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
        END;
        CREATE TRIGGER IF NOT EXISTS trg_ccr_chunks_au AFTER UPDATE ON ccr_chunks BEGIN
            INSERT INTO ccr_chunks_fts(ccr_chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
            INSERT INTO ccr_chunks_fts(rowid, content) VALUES (new.id, new.content);
        END;

        CREATE TABLE IF NOT EXISTS read_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            canonical_path TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            mode TEXT NOT NULL,
            line_start INTEGER NOT NULL,
            line_end INTEGER NOT NULL,
            turn_index INTEGER NOT NULL,
            status TEXT NOT NULL,
            ccr_hash TEXT,
            content_snapshot TEXT NOT NULL,
            tokens INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_read_session_path
            ON read_records(session_id, canonical_path, id DESC);

        CREATE TABLE IF NOT EXISTS shared_entries (
            scope TEXT NOT NULL,
            scope_id TEXT NOT NULL,
            key_name TEXT NOT NULL,
            source_agent TEXT NOT NULL,
            source_provider TEXT NOT NULL,
            compressed_text TEXT NOT NULL,
            ccr_hash TEXT NOT NULL,
            original_tokens INTEGER NOT NULL,
            compressed_tokens INTEGER NOT NULL,
            transforms_json TEXT NOT NULL,
            tree_hash TEXT,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            PRIMARY KEY (scope, scope_id, key_name)
        );
        CREATE INDEX IF NOT EXISTS idx_shared_expires ON shared_entries(expires_at);

        CREATE TABLE IF NOT EXISTS tool_cache (
            cache_key TEXT PRIMARY KEY,
            workspace_root TEXT NOT NULL,
            tree_hash TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            args_hash TEXT NOT NULL,
            compressed_output TEXT NOT NULL,
            ccr_hash TEXT,
            raw_tokens INTEGER NOT NULL,
            compressed_tokens INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tool_cache_tree ON tool_cache(workspace_root, tree_hash);

        CREATE TABLE IF NOT EXISTS kv_sessions (
            session_id TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            frozen_message_count INTEGER NOT NULL,
            last_prefix_hash TEXT NOT NULL,
            last_turn_at INTEGER NOT NULL,
            total_cached_tokens INTEGER NOT NULL,
            prefix_hits INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS ledger_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            agent TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            category TEXT NOT NULL,
            command_or_tool TEXT NOT NULL,
            raw_tokens INTEGER NOT NULL,
            compressed_tokens INTEGER NOT NULL,
            tokens_saved INTEGER NOT NULL,
            cache_hit INTEGER NOT NULL,
            overhead_ms INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ledger_created ON ledger_events(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ledger_session ON ledger_events(session_id);

        CREATE TABLE IF NOT EXISTS browser_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            tab_id TEXT NOT NULL,
            origin TEXT NOT NULL,
            canonical_route TEXT NOT NULL,
            full_hash TEXT NOT NULL,
            structure_hash TEXT NOT NULL,
            chrome_hash TEXT,
            turn_index INTEGER NOT NULL,
            status TEXT NOT NULL,
            ccr_hash TEXT,
            nodes_json TEXT NOT NULL,
            tokens INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_browser_snapshots_lookup
            ON browser_snapshots(session_id, tab_id, origin, canonical_route, id DESC);

        CREATE TABLE IF NOT EXISTS browser_chrome (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            origin TEXT NOT NULL,
            landmark_role TEXT NOT NULL,
            chrome_hash TEXT NOT NULL,
            ccr_hash TEXT,
            compact_text TEXT NOT NULL,
            summary_label TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(session_id, origin, landmark_role)
        );

        CREATE TABLE IF NOT EXISTS browser_recipes (
            recipe_key TEXT PRIMARY KEY,
            origin TEXT NOT NULL,
            route_pattern TEXT NOT NULL,
            structure_hash TEXT NOT NULL,
            landmark_keys_json TEXT NOT NULL,
            intent TEXT NOT NULL,
            steps_json TEXT NOT NULL,
            success_count INTEGER NOT NULL DEFAULT 0,
            failure_count INTEGER NOT NULL DEFAULT 0,
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            quarantined INTEGER NOT NULL DEFAULT 0,
            last_verified_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_browser_recipes_origin_route
            ON browser_recipes(origin, route_pattern, quarantined);

        CREATE TABLE IF NOT EXISTS model_pricing (
            model_pattern TEXT PRIMARY KEY,
            input_usd_per_1m REAL NOT NULL,
            cached_input_usd_per_1m REAL NOT NULL,
            output_usd_per_1m REAL NOT NULL,
            image_tokens_per_shot INTEGER NOT NULL DEFAULT 1300,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS browser_cost_runs (
            session_id TEXT PRIMARY KEY,
            thread_id TEXT,
            agent TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            last_origin TEXT NOT NULL DEFAULT '',
            action_count INTEGER NOT NULL DEFAULT 0,
            raw_tokens INTEGER NOT NULL DEFAULT 0,
            delivered_tokens INTEGER NOT NULL DEFAULT 0,
            tokens_saved INTEGER NOT NULL DEFAULT 0,
            screenshot_count INTEGER NOT NULL DEFAULT 0,
            screenshot_dedup_hits INTEGER NOT NULL DEFAULT 0,
            recipe_replays INTEGER NOT NULL DEFAULT 0,
            ax_stubs INTEGER NOT NULL DEFAULT 0,
            ax_diffs INTEGER NOT NULL DEFAULT 0,
            chrome_strips INTEGER NOT NULL DEFAULT 0,
            baseline_usd REAL NOT NULL DEFAULT 0.0,
            actual_usd REAL NOT NULL DEFAULT 0.0,
            saved_usd REAL NOT NULL DEFAULT 0.0,
            started_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_browser_cost_runs_updated
            ON browser_cost_runs(updated_at DESC);

        CREATE TABLE IF NOT EXISTS pm_observations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            project_key TEXT NOT NULL,
            scope TEXT NOT NULL DEFAULT 'project',
            obs_type TEXT NOT NULL,
            topic_key TEXT,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            source_kind TEXT NOT NULL DEFAULT 'manual',
            source_ref TEXT NOT NULL DEFAULT '',
            source_agent TEXT,
            session_id TEXT,
            pinned INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active',
            review_after INTEGER,
            revision_count INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_observations_topic
            ON pm_observations(project_key, topic_key);
        CREATE INDEX IF NOT EXISTS idx_pm_observations_type_status
            ON pm_observations(project_key, obs_type, status);
        CREATE INDEX IF NOT EXISTS idx_pm_observations_pinned_updated
            ON pm_observations(project_key, pinned DESC, updated_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS pm_observations_fts USING fts5(
            title,
            content,
            topic_key,
            content='pm_observations',
            content_rowid='id',
            tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS trg_pm_observations_ai AFTER INSERT ON pm_observations BEGIN
            INSERT INTO pm_observations_fts(rowid, title, content, topic_key)
            VALUES (new.id, new.title, new.content, COALESCE(new.topic_key, ''));
        END;
        CREATE TRIGGER IF NOT EXISTS trg_pm_observations_ad AFTER DELETE ON pm_observations BEGIN
            INSERT INTO pm_observations_fts(pm_observations_fts, rowid, title, content, topic_key)
            VALUES ('delete', old.id, old.title, old.content, COALESCE(old.topic_key, ''));
        END;
        CREATE TRIGGER IF NOT EXISTS trg_pm_observations_au AFTER UPDATE ON pm_observations BEGIN
            INSERT INTO pm_observations_fts(pm_observations_fts, rowid, title, content, topic_key)
            VALUES ('delete', old.id, old.title, old.content, COALESCE(old.topic_key, ''));
            INSERT INTO pm_observations_fts(rowid, title, content, topic_key)
            VALUES (new.id, new.title, new.content, COALESCE(new.topic_key, ''));
        END;

        CREATE TABLE IF NOT EXISTS pm_observation_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            observation_id INTEGER NOT NULL REFERENCES pm_observations(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_observation_versions_obs
            ON pm_observation_versions(observation_id, revision DESC);

        CREATE TABLE IF NOT EXISTS pm_relations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER NOT NULL REFERENCES pm_observations(id) ON DELETE CASCADE,
            target_id INTEGER NOT NULL REFERENCES pm_observations(id) ON DELETE CASCADE,
            relation TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            evidence TEXT NOT NULL DEFAULT '',
            confidence REAL NOT NULL DEFAULT 1.0,
            judgment_status TEXT NOT NULL DEFAULT 'proposed',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_relations_unique
            ON pm_relations(source_id, target_id, relation);
        CREATE INDEX IF NOT EXISTS idx_pm_relations_source
            ON pm_relations(source_id);
        CREATE INDEX IF NOT EXISTS idx_pm_relations_target
            ON pm_relations(target_id);

        CREATE TABLE IF NOT EXISTS pm_sessions (
            session_id TEXT PRIMARY KEY,
            project_key TEXT NOT NULL,
            agent_id TEXT,
            title TEXT NOT NULL,
            summary TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_sessions_project
            ON pm_sessions(project_key, ended_at DESC);

        CREATE TABLE IF NOT EXISTS pm_sync_state (
            project_key TEXT NOT NULL,
            source_key TEXT NOT NULL,
            mtime_ms INTEGER,
            byte_len INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            synced_at INTEGER NOT NULL,
            PRIMARY KEY (project_key, source_key)
        );
        ",
    )?;
    seed_default_model_pricing(conn)?;
    Ok(())
}

fn seed_default_model_pricing(conn: &Connection) -> Result<()> {
    const DEFAULTS: &[(&str, f64, f64, f64, i64)] = &[
        ("opus", 15.0, 1.50, 75.0, 1600),
        ("sonnet", 3.0, 0.30, 15.0, 1300),
        ("haiku", 0.80, 0.08, 4.0, 1000),
        ("gemini-4-neon", 2.50, 0.25, 15.0, 1024),
        ("neon", 2.50, 0.25, 15.0, 1024),
        ("gemini-4-hydrogen", 1.25, 0.125, 7.50, 768),
        ("hydrogen", 1.25, 0.125, 7.50, 768),
        ("gemini-pro", 1.25, 0.31, 10.0, 1024),
        ("pro", 1.25, 0.31, 10.0, 1024),
        ("flash", 0.30, 0.075, 2.50, 768),
        ("gpt-5", 2.50, 0.625, 10.0, 1100),
        ("gpt-4o", 2.50, 0.625, 10.0, 1100),
        ("mini", 0.40, 0.10, 1.60, 768),
        ("grok", 3.0, 0.75, 15.0, 1100),
        ("default", 3.0, 0.30, 15.0, 1300),
    ];
    for (pattern, input, cached, output, img_tokens) in DEFAULTS {
        conn.execute(
            "INSERT OR IGNORE INTO model_pricing (
                model_pattern, input_usd_per_1m, cached_input_usd_per_1m,
                output_usd_per_1m, image_tokens_per_shot, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
            rusqlite::params![pattern, input, cached, output, img_tokens],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_v2_database_to_v3_without_losing_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v2.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 2;
                CREATE TABLE ccr_entries (
                    hash TEXT PRIMARY KEY,
                    original_text TEXT NOT NULL,
                    compressed_preview TEXT NOT NULL,
                    strategy TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    original_tokens INTEGER NOT NULL,
                    compressed_tokens INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    last_accessed_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                INSERT INTO ccr_entries VALUES (
                    'abc12345', 'full payload', 'preview', 'auto_ccr', 'test', 100, 10, 1, 1, 9999999999
                );
                CREATE TABLE kv_sessions (
                    session_id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    frozen_message_count INTEGER NOT NULL,
                    last_prefix_hash TEXT NOT NULL,
                    last_turn_at INTEGER NOT NULL,
                    total_cached_tokens INTEGER NOT NULL,
                    prefix_hits INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO kv_sessions VALUES ('s1', 'anthropic', 3, 'h1', 100, 500, 2);
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert_eq!(version, CURRENT_SCHEMA_VERSION);

                let ccr_text: String = conn.query_row(
                    "SELECT original_text FROM ccr_entries WHERE hash = 'abc12345'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ccr_text, "full payload");

                let prefix_hits: i64 = conn.query_row(
                    "SELECT prefix_hits FROM kv_sessions WHERE session_id = 's1'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(prefix_hits, 2);

                let table_count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                        'browser_snapshots', 'browser_chrome', 'browser_recipes', 'model_pricing', 'browser_cost_runs'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(table_count, 5);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn migrates_v3_database_to_v4_without_losing_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v3.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 3;
                CREATE TABLE browser_recipes (
                    recipe_key TEXT PRIMARY KEY,
                    origin TEXT NOT NULL,
                    route_pattern TEXT NOT NULL,
                    structure_hash TEXT NOT NULL,
                    landmark_keys_json TEXT NOT NULL,
                    intent TEXT NOT NULL,
                    steps_json TEXT NOT NULL,
                    success_count INTEGER NOT NULL DEFAULT 0,
                    failure_count INTEGER NOT NULL DEFAULT 0,
                    consecutive_failures INTEGER NOT NULL DEFAULT 0,
                    quarantined INTEGER NOT NULL DEFAULT 0,
                    last_verified_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL
                );
                INSERT INTO browser_recipes VALUES (
                    'rk-1', 'http://localhost:5173', '/', 'sh-1', '[]', 'open dash', '[]', 2, 0, 0, 0, 100, 9999999999, 100
                );
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert_eq!(version, CURRENT_SCHEMA_VERSION);
                let intent: String = conn.query_row(
                    "SELECT intent FROM browser_recipes WHERE recipe_key = 'rk-1'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(intent, "open dash");
                let pricing_count: i64 =
                    conn.query_row("SELECT COUNT(*) FROM model_pricing", [], |r| r.get(0))?;
                assert!(pricing_count >= 10);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn migrates_v4_database_to_v5_with_indexed_ccr_chunks_and_fts5() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v4.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 4;
                CREATE TABLE ccr_entries (
                    hash TEXT PRIMARY KEY,
                    original_text TEXT NOT NULL,
                    compressed_preview TEXT NOT NULL,
                    strategy TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    original_tokens INTEGER NOT NULL,
                    compressed_tokens INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    last_accessed_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                INSERT INTO ccr_entries VALUES (
                    'deadbeef01234567',
                    'alpha line\nerror[E0425]: cannot find value foo\nomega line',
                    'preview',
                    'auto_ccr',
                    'cargo',
                    20,
                    5,
                    1,
                    1,
                    9999999999
                );
                CREATE VIRTUAL TABLE ccr_chunks_fts USING fts5(
                    hash UNINDEXED,
                    line_start UNINDEXED,
                    line_end UNINDEXED,
                    content,
                    tokenize='porter unicode61'
                );
                INSERT INTO ccr_chunks_fts VALUES (
                    'deadbeef01234567', 1, 3, 'alpha line\nerror[E0425]: cannot find value foo\nomega line'
                );
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert_eq!(version, CURRENT_SCHEMA_VERSION);
                let idx_exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_ccr_chunks_hash'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(idx_exists, 1);
                let chunk_count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM ccr_chunks WHERE hash = 'deadbeef01234567'",
                    [],
                    |r| r.get(0),
                )?;
                assert!(chunk_count >= 1);
                let fts_hits: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM ccr_chunks_fts JOIN ccr_chunks c ON c.id = ccr_chunks_fts.rowid WHERE c.hash = 'deadbeef01234567' AND ccr_chunks_fts MATCH '\"E0425\"'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(fts_hits, 1);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn migrates_v5_database_to_v6_with_project_memory_and_fts5() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v5.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 5;
                CREATE TABLE ccr_entries (
                    hash TEXT PRIMARY KEY,
                    original_text TEXT NOT NULL,
                    compressed_preview TEXT NOT NULL,
                    strategy TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    original_tokens INTEGER NOT NULL,
                    compressed_tokens INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    last_accessed_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL
                );
                INSERT INTO ccr_entries VALUES (
                    'v5keep0011223344', 'existing v5 payload', 'preview', 'auto_ccr', 'test', 20, 5, 1, 1, 9999999999
                );
                CREATE TABLE kv_sessions (
                    session_id TEXT PRIMARY KEY,
                    provider TEXT NOT NULL,
                    frozen_message_count INTEGER NOT NULL,
                    last_prefix_hash TEXT NOT NULL,
                    last_turn_at INTEGER NOT NULL,
                    total_cached_tokens INTEGER NOT NULL,
                    prefix_hits INTEGER NOT NULL DEFAULT 0
                );
                INSERT INTO kv_sessions VALUES ('sess-v5', 'anthropic', 4, 'prefix-1', 200, 1200, 3);
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert_eq!(version, CURRENT_SCHEMA_VERSION);
                assert_eq!(version, 6);

                let ccr_text: String = conn.query_row(
                    "SELECT original_text FROM ccr_entries WHERE hash = 'v5keep0011223344'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ccr_text, "existing v5 payload");

                let prefix_hits: i64 = conn.query_row(
                    "SELECT prefix_hits FROM kv_sessions WHERE session_id = 'sess-v5'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(prefix_hits, 3);

                let pm_tables: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                        'pm_observations', 'pm_observation_versions', 'pm_relations',
                        'pm_sessions', 'pm_sync_state', 'pm_observations_fts'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(pm_tables, 6);

                let rel_unique_idx: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_pm_relations_unique'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(rel_unique_idx, 1);

                conn.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, pinned, status, revision_count, created_at, updated_at
                    ) VALUES (
                        'sync-1', 'kite', 'project', 'architecture', 'arch/ctx',
                        'Shared context layer', 'SQLite WAL plus FTS5 porter index', 'SQLite WAL plus FTS5',
                        'manual', 'spec', 1, 'active', 1, 100, 100
                    )",
                    [],
                )?;
                let hits: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM pm_observations_fts WHERE pm_observations_fts MATCH '\"FTS5\"'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(hits, 1);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn rolls_back_failed_migration_atomically_without_bumping_user_version() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("atomic_rollback.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            // Create a corrupted kv_sessions schema where `kv_sessions` is a VIEW so
            // `ALTER TABLE kv_sessions ADD COLUMN prefix_hits` inside `migrate_schema` fails.
            conn.execute_batch(
                "
                PRAGMA user_version = 5;
                CREATE VIEW kv_sessions AS SELECT 's' AS session_id;
                ",
            )
            .unwrap();
        }

        let err = ContextStore::open(&db_path).err().expect("migration must fail");
        let _ = err;

        let conn = Connection::open(&db_path).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 5, "failed migration must roll back user_version");
        let pm_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'pm_observations'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pm_count, 0, "failed migration must roll back DDL tables");
    }
}
