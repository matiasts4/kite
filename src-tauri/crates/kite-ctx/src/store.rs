use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

use crate::error::Result;

/// Environment override used by tests and isolated callers for the SQLite database path.
pub const ENV_DB_PATH: &str = "KITE_CTX_DB_PATH";

/// Current SQLite schema revision tracked via `PRAGMA user_version` to skip redundant DDL.
pub const CURRENT_SCHEMA_VERSION: i64 = 10;

/// Default path for the hot-path SQLite database (`~/.kite/ctx/ctx.db`, or legacy `store.db` pre-split).
pub fn default_db_path() -> PathBuf {
    crate::store_split::resolved_ctx_db_path()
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

    /// Alias for `db_path()` exposing the optional backing file path.
    pub fn path(&self) -> Option<&Path> {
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
    if !has_column(conn, "model_pricing", "cache_write_5m_usd_per_1m") {
        conn.execute(
            "ALTER TABLE model_pricing ADD COLUMN cache_write_5m_usd_per_1m REAL NOT NULL DEFAULT 0.0",
            [],
        )?;
    }
    if !has_column(conn, "model_pricing", "cache_write_1h_usd_per_1m") {
        conn.execute(
            "ALTER TABLE model_pricing ADD COLUMN cache_write_1h_usd_per_1m REAL NOT NULL DEFAULT 0.0",
            [],
        )?;
    }
    if !has_column(conn, "ledger_events", "effective_tokens") {
        conn.execute(
            "ALTER TABLE ledger_events ADD COLUMN effective_tokens REAL",
            [],
        )?;
    }
    if !has_column(conn, "ledger_events", "overhead_kind") {
        conn.execute(
            "ALTER TABLE ledger_events ADD COLUMN overhead_kind TEXT",
            [],
        )?;
    }
    if !has_column(conn, "pm_observations", "origin_node") {
        conn.execute(
            "ALTER TABLE pm_observations ADD COLUMN origin_node TEXT NOT NULL DEFAULT 'local'",
            [],
        )?;
    }
    if !has_column(conn, "pm_observations", "updated_seq") {
        conn.execute(
            "ALTER TABLE pm_observations ADD COLUMN updated_seq INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !has_column(conn, "pm_observations", "content_hash") {
        conn.execute(
            "ALTER TABLE pm_observations ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    if !has_column(conn, "pm_observations", "deleted_at") {
        conn.execute(
            "ALTER TABLE pm_observations ADD COLUMN deleted_at INTEGER",
            [],
        )?;
    }
    if !has_column(conn, "pm_relations", "sync_id") {
        conn.execute(
            "ALTER TABLE pm_relations ADD COLUMN sync_id TEXT",
            [],
        )?;
    }
    if !has_column(conn, "pm_relations", "marked_by_actor") {
        conn.execute(
            "ALTER TABLE pm_relations ADD COLUMN marked_by_actor TEXT NOT NULL DEFAULT 'agent'",
            [],
        )?;
    }
    if !has_column(conn, "pm_relations", "model_provenance") {
        conn.execute(
            "ALTER TABLE pm_relations ADD COLUMN model_provenance TEXT",
            [],
        )?;
    }
    if !has_column(conn, "pm_relations", "updated_seq") {
        conn.execute(
            "ALTER TABLE pm_relations ADD COLUMN updated_seq INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !has_column(conn, "pm_sessions", "status") {
        conn.execute(
            "ALTER TABLE pm_sessions ADD COLUMN status TEXT NOT NULL DEFAULT 'active'",
            [],
        )?;
    }
    if !has_column(conn, "pm_sessions", "origin_node") {
        conn.execute(
            "ALTER TABLE pm_sessions ADD COLUMN origin_node TEXT NOT NULL DEFAULT 'local'",
            [],
        )?;
    }
    if !has_column(conn, "pm_sessions", "updated_seq") {
        conn.execute(
            "ALTER TABLE pm_sessions ADD COLUMN updated_seq INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }

    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_pm_observations_updated_seq
            ON pm_observations(updated_seq);
        CREATE INDEX IF NOT EXISTS idx_pm_observations_deleted_at
            ON pm_observations(deleted_at);
        CREATE INDEX IF NOT EXISTS idx_pm_relations_sync_id
            ON pm_relations(sync_id);
        ",
    )?;

    seed_pm_meta(conn)?;

    if prior_version > 0 && prior_version < 9 {
        backfill_pm_v9_metadata(conn)?;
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
            effective_tokens REAL,
            overhead_kind TEXT,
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
            cache_write_5m_usd_per_1m REAL NOT NULL DEFAULT 0.0,
            cache_write_1h_usd_per_1m REAL NOT NULL DEFAULT 0.0,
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
            origin_node TEXT NOT NULL DEFAULT 'local',
            updated_seq INTEGER NOT NULL DEFAULT 0,
            content_hash TEXT NOT NULL DEFAULT '',
            deleted_at INTEGER,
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
            sync_id TEXT,
            marked_by_actor TEXT NOT NULL DEFAULT 'agent',
            model_provenance TEXT,
            updated_seq INTEGER NOT NULL DEFAULT 0,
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
            status TEXT NOT NULL DEFAULT 'active',
            origin_node TEXT NOT NULL DEFAULT 'local',
            updated_seq INTEGER NOT NULL DEFAULT 0,
            started_at INTEGER NOT NULL,
            ended_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_sessions_project
            ON pm_sessions(project_key, ended_at DESC);

        CREATE TABLE IF NOT EXISTS pm_prompts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sync_id TEXT NOT NULL UNIQUE,
            project_key TEXT NOT NULL,
            session_id TEXT,
            role TEXT NOT NULL DEFAULT 'user',
            content TEXT NOT NULL,
            content_hash TEXT NOT NULL DEFAULT '',
            origin_node TEXT NOT NULL DEFAULT 'local',
            updated_seq INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_prompts_project_created
            ON pm_prompts(project_key, created_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS pm_prompts_fts USING fts5(
            content,
            content='pm_prompts',
            content_rowid='id',
            tokenize='porter unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS trg_pm_prompts_ai AFTER INSERT ON pm_prompts BEGIN
            INSERT INTO pm_prompts_fts(rowid, content) VALUES (new.id, new.content);
        END;
        CREATE TRIGGER IF NOT EXISTS trg_pm_prompts_ad AFTER DELETE ON pm_prompts BEGIN
            INSERT INTO pm_prompts_fts(pm_prompts_fts, rowid, content) VALUES ('delete', old.id, old.content);
        END;
        CREATE TRIGGER IF NOT EXISTS trg_pm_prompts_au AFTER UPDATE ON pm_prompts BEGIN
            INSERT INTO pm_prompts_fts(pm_prompts_fts, rowid, content) VALUES ('delete', old.id, old.content);
            INSERT INTO pm_prompts_fts(rowid, content) VALUES (new.id, new.content);
        END;

        CREATE TABLE IF NOT EXISTS pm_sync_cursors (
            peer_id TEXT NOT NULL,
            direction TEXT NOT NULL,
            last_seq INTEGER NOT NULL DEFAULT 0,
            last_synced_at INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            PRIMARY KEY (peer_id, direction)
        );

        CREATE TABLE IF NOT EXISTS pm_recovery_tokens (
            token TEXT PRIMARY KEY,
            cwd TEXT NOT NULL,
            available_projects_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_recovery_tokens_expires
            ON pm_recovery_tokens(expires_at);

        CREATE TABLE IF NOT EXISTS pm_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS pm_sync_state (
            project_key TEXT NOT NULL,
            source_key TEXT NOT NULL,
            mtime_ms INTEGER,
            byte_len INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            synced_at INTEGER NOT NULL,
            PRIMARY KEY (project_key, source_key)
        );

        CREATE TABLE IF NOT EXISTS ctx_economy_config (
            scope_key TEXT NOT NULL,
            key TEXT NOT NULL,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (scope_key, key)
        );

        CREATE TABLE IF NOT EXISTS turn_guard_state (
            session_id TEXT PRIMARY KEY,
            host TEXT NOT NULL,
            repo_key TEXT NOT NULL,
            turn_key TEXT NOT NULL,
            segment INTEGER NOT NULL,
            cum_turns INTEGER NOT NULL,
            nudges_done INTEGER NOT NULL,
            aborted INTEGER NOT NULL,
            abort_delivered INTEGER NOT NULL,
            st_json TEXT NOT NULL,
            whole_json TEXT NOT NULL,
            events_json TEXT NOT NULL,
            judge_last INTEGER NOT NULL,
            judge_gap INTEGER NOT NULL,
            judge_calls INTEGER NOT NULL,
            judge_tokens REAL NOT NULL,
            writer_tokens REAL NOT NULL,
            last_edit INTEGER NOT NULL,
            last_verify INTEGER NOT NULL,
            last_verify_failed INTEGER NOT NULL,
            edits INTEGER NOT NULL,
            verifications INTEGER NOT NULL,
            judge_pending_json TEXT,
            nudge_ready TEXT,
            held_json TEXT,
            cursor_offset INTEGER NOT NULL DEFAULT 0,
            cursor_step_index INTEGER NOT NULL DEFAULT -1,
            turn_seq INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS repo_envelopes (
            repo_key TEXT NOT NULL,
            host TEXT NOT NULL,
            level TEXT NOT NULL,
            resolved_turns_json TEXT NOT NULL,
            resolved_snaps_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, host)
        );

        CREATE TABLE IF NOT EXISTS loop_guard_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            host TEXT NOT NULL,
            repo_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            reason TEXT NOT NULL,
            tool_calls INTEGER NOT NULL,
            envelope REAL,
            shadow INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_loop_guard_events_repo
            ON loop_guard_events(repo_key, created_at DESC);

        CREATE TABLE IF NOT EXISTS repo_env_facts (
            repo_key TEXT NOT NULL,
            host TEXT NOT NULL,
            fact_id TEXT NOT NULL,
            layer TEXT NOT NULL,
            family TEXT NOT NULL,
            state TEXT NOT NULL,
            high_stakes INTEGER NOT NULL,
            drift INTEGER NOT NULL,
            params_json TEXT NOT NULL,
            confirms_json TEXT NOT NULL,
            contradicts_json TEXT NOT NULL,
            fire_num INTEGER NOT NULL,
            fire_den INTEGER NOT NULL,
            seq_now INTEGER NOT NULL,
            promoted_at INTEGER,
            retired_at INTEGER,
            detector_json TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, host, fact_id)
        );

        CREATE TABLE IF NOT EXISTS forgotten_env_facts (
            repo_key TEXT NOT NULL,
            host TEXT NOT NULL,
            fact_id TEXT NOT NULL,
            layer TEXT NOT NULL,
            claim TEXT NOT NULL,
            record_json TEXT NOT NULL,
            evidence_json TEXT,
            forgotten_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, host, fact_id)
        );

        CREATE TABLE IF NOT EXISTS folded_sessions (
            session_id TEXT NOT NULL,
            host TEXT NOT NULL,
            repo_key TEXT NOT NULL,
            transcript_path TEXT,
            status TEXT NOT NULL,
            imported INTEGER NOT NULL DEFAULT 0,
            prompts INTEGER,
            effective_tokens REAL,
            priced_by TEXT,
            optimizer_tokens REAL NOT NULL DEFAULT 0,
            folded_at INTEGER NOT NULL,
            PRIMARY KEY (session_id, host)
        );

        CREATE TABLE IF NOT EXISTS session_injections (
            session_id TEXT NOT NULL,
            host TEXT NOT NULL,
            repo_key TEXT NOT NULL,
            injected_ids_json TEXT NOT NULL,
            rendered_block TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (session_id, host)
        );

        CREATE TABLE IF NOT EXISTS tool_prune_evidence (
            repo_key TEXT NOT NULL,
            scope_target TEXT NOT NULL,
            role TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            tool_desc TEXT NOT NULL DEFAULT '',
            ever_used INTEGER NOT NULL DEFAULT 0,
            used_count INTEGER NOT NULL DEFAULT 0,
            unused_sessions INTEGER NOT NULL DEFAULT 0,
            unused_prompts INTEGER NOT NULL DEFAULT 0,
            live_unused_sessions INTEGER NOT NULL DEFAULT 0,
            live_unused_prompts INTEGER NOT NULL DEFAULT 0,
            high_risk INTEGER NOT NULL DEFAULT 0,
            last_seen_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, scope_target, role, tool_name)
        );

        CREATE TABLE IF NOT EXISTS tool_prune_pending (
            repo_key TEXT NOT NULL,
            scope_target TEXT NOT NULL,
            role TEXT NOT NULL,
            items_json TEXT NOT NULL,
            target_root TEXT NOT NULL,
            proposed_at INTEGER NOT NULL,
            refused_reason TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, scope_target, role)
        );

        CREATE TABLE IF NOT EXISTS tool_prune_applied (
            repo_key TEXT NOT NULL,
            scope_target TEXT NOT NULL,
            role TEXT NOT NULL,
            target_path TEXT NOT NULL,
            item_name TEXT NOT NULL,
            status TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, scope_target, role, target_path, item_name)
        );

        CREATE TABLE IF NOT EXISTS repo_activity (
            repo_key TEXT NOT NULL,
            scope_target TEXT NOT NULL,
            last_activity_at INTEGER NOT NULL,
            PRIMARY KEY (repo_key, scope_target)
        );

        CREATE TABLE IF NOT EXISTS fold_sessions (
            session_id TEXT PRIMARY KEY,
            state_json TEXT NOT NULL,
            parent_session_id TEXT,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cache_ledger_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            at_ms INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            cached_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            new_content INTEGER NOT NULL,
            comp_repay INTEGER NOT NULL,
            ttl_repay INTEGER NOT NULL,
            fold_seq INTEGER,
            model TEXT,
            provider TEXT,
            cred_fp TEXT,
            effort_fp TEXT,
            sys_fp TEXT,
            canon_sys_fp TEXT,
            body_digest TEXT,
            divergence_offset INTEGER,
            divergence_class TEXT,
            primary_cause TEXT,
            prov_arm TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cache_ledger_lines_session
            ON cache_ledger_lines(session_id, seq);

        CREATE TABLE IF NOT EXISTS cache_ledger_folds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            fold_seq INTEGER NOT NULL,
            block_id TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            removed_tokens INTEGER NOT NULL,
            summary_tokens INTEGER NOT NULL,
            divergence_start_tokens INTEGER NOT NULL,
            view_before INTEGER NOT NULL,
            view_after INTEGER NOT NULL,
            repay_tokens INTEGER NOT NULL DEFAULT 0,
            requests_after INTEGER NOT NULL DEFAULT 0,
            turns_to_next_fold INTEGER,
            UNIQUE(session_id, fold_seq)
        );
        CREATE TABLE IF NOT EXISTS epistemic_seen (scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, repo_key TEXT NOT NULL, rel_path TEXT NOT NULL, symbol_fqn TEXT NOT NULL, body_blake3 TEXT NOT NULL, sig_blake3 TEXT NOT NULL, body_snapshot TEXT NOT NULL, delivered_turn INTEGER NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (scope_kind, scope_id, repo_key, rel_path, symbol_fqn));
        CREATE INDEX IF NOT EXISTS idx_epistemic_scope ON epistemic_seen(scope_kind, scope_id, repo_key);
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

fn seed_pm_meta(conn: &Connection) -> Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NODE_SEED_COUNTER: AtomicU64 = AtomicU64::new(1);

    let now = now_unix_secs();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let ctr = NODE_SEED_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let seed = format!("kite-node|{pid}|{nanos}|{ctr}");
    let node_id = format!("node-{}", &crate::tokens::sha256_hex(&seed)[..16]);

    conn.execute(
        "INSERT OR IGNORE INTO pm_meta (key, value, updated_at) VALUES ('node_id', ?1, ?2)",
        rusqlite::params![node_id, now],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO pm_meta (key, value, updated_at) VALUES ('change_seq', '0', ?1)",
        rusqlite::params![now],
    )?;
    Ok(())
}

fn backfill_pm_v9_metadata(conn: &Connection) -> Result<()> {
    let now = now_unix_secs();

    // Ensure external-content FTS5 index is synchronized before running metadata UPDATEs
    // so `trg_pm_observations_au` never hits SQLITE_CORRUPT_VTAB on partial/recreated FTS tables.
    // Note: for external-content FTS5 tables, `SELECT COUNT(*) FROM <fts>` reads the content
    // table rather than the index; `<fts>_docsize` reflects the true indexed document count.
    let obs_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM pm_observations", [], |r| r.get(0))
        .unwrap_or(0);
    let fts_docsize_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM pm_observations_fts_docsize", [], |r| {
            r.get(0)
        })
        .unwrap_or(-1);
    if obs_count != fts_docsize_count {
        conn.execute(
            "INSERT INTO pm_observations_fts(pm_observations_fts) VALUES('rebuild')",
            [],
        )?;
    }

    let mut seq: i64 = conn
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM pm_meta WHERE key = 'change_seq'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    // Backfill content_hash and updated_seq for legacy observations.
    let mut obs_rows: Vec<(i64, String, String, String, i64)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, title, content, content_hash, updated_seq
             FROM pm_observations
             WHERE content_hash = '' OR updated_seq = 0
             ORDER BY id ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            obs_rows.push((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));
        }
    }
    for (id, title, content, existing_hash, existing_seq) in obs_rows {
        let next_hash = if existing_hash.is_empty() {
            crate::tokens::sha256_hex(&format!("{}\n{}", title.trim(), content.trim()))
        } else {
            existing_hash
        };
        let next_seq = if existing_seq == 0 {
            seq += 1;
            seq
        } else {
            existing_seq
        };
        conn.execute(
            "UPDATE pm_observations SET content_hash = ?1, updated_seq = ?2 WHERE id = ?3",
            rusqlite::params![next_hash, next_seq, id],
        )?;
    }

    // Backfill sync_id and updated_seq for legacy relations.
    let mut rel_rows: Vec<(i64, i64, i64, String, Option<String>, i64)> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, source_id, target_id, relation, sync_id, updated_seq
             FROM pm_relations
             WHERE sync_id IS NULL OR sync_id = '' OR updated_seq = 0
             ORDER BY id ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            rel_rows.push((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ));
        }
    }
    for (id, src, dst, rel, existing_sid, existing_seq) in rel_rows {
        let sid = match existing_sid.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => s.to_string(),
            _ => {
                let hash = crate::tokens::sha256_hex(&format!("rel|{id}|{src}|{dst}|{rel}"));
                format!("rel-{}", &hash[..16])
            }
        };
        let next_seq = if existing_seq == 0 {
            seq += 1;
            seq
        } else {
            existing_seq
        };
        conn.execute(
            "UPDATE pm_relations SET sync_id = ?1, updated_seq = ?2 WHERE id = ?3",
            rusqlite::params![sid, next_seq, id],
        )?;
    }

    // Backfill updated_seq for legacy sessions.
    let mut sess_ids: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT session_id FROM pm_sessions WHERE updated_seq = 0 ORDER BY started_at ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            sess_ids.push(r.get(0)?);
        }
    }
    for sid in sess_ids {
        seq += 1;
        conn.execute(
            "UPDATE pm_sessions SET updated_seq = ?1 WHERE session_id = ?2",
            rusqlite::params![seq, sid],
        )?;
    }

    conn.execute(
        "UPDATE pm_meta SET value = ?1, updated_at = ?2 WHERE key = 'change_seq'",
        rusqlite::params![seq.to_string(), now],
    )?;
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
                assert!(version >= 6);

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

    #[test]
    fn migrates_v6_database_to_v7_preserving_all_existing_data_and_adding_economy_tables() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v6.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 6;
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
                    'v6keep0011223344', 'existing v6 payload', 'preview', 'auto_ccr', 'cargo', 120, 15, 10, 10, 9999999999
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
                INSERT INTO kv_sessions VALUES ('sess-v6', 'anthropic', 5, 'prefix-v6', 500, 2400, 4);
                CREATE TABLE model_pricing (
                    model_pattern TEXT PRIMARY KEY,
                    input_usd_per_1m REAL NOT NULL,
                    cached_input_usd_per_1m REAL NOT NULL,
                    output_usd_per_1m REAL NOT NULL,
                    image_tokens_per_shot INTEGER NOT NULL DEFAULT 1300,
                    updated_at INTEGER NOT NULL
                );
                INSERT INTO model_pricing VALUES ('custom-v6', 2.0, 0.2, 8.0, 1024, 42);
                CREATE TABLE ledger_events (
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
                INSERT INTO ledger_events (
                    session_id, agent, provider, model, category, command_or_tool,
                    raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at
                ) VALUES (
                    'sess-v6', 'kite', 'anthropic', 'sonnet', 'cmd_filter', 'cargo test',
                    1000, 200, 800, 1, 5, 12345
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
                assert!(version >= 8);

                let ccr_text: String = conn.query_row(
                    "SELECT original_text FROM ccr_entries WHERE hash = 'v6keep0011223344'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ccr_text, "existing v6 payload");

                let prefix_hits: i64 = conn.query_row(
                    "SELECT prefix_hits FROM kv_sessions WHERE session_id = 'sess-v6'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(prefix_hits, 4);

                let (cw5, cw1h): (f64, f64) = conn.query_row(
                    "SELECT cache_write_5m_usd_per_1m, cache_write_1h_usd_per_1m FROM model_pricing WHERE model_pattern = 'custom-v6'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                assert_eq!(cw5, 0.0);
                assert_eq!(cw1h, 0.0);

                let (eff, kind): (Option<f64>, Option<String>) = conn.query_row(
                    "SELECT effective_tokens, overhead_kind FROM ledger_events WHERE session_id = 'sess-v6'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                assert!(eff.is_none());
                assert!(kind.is_none());

                let economy_tables: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                        'ctx_economy_config', 'turn_guard_state', 'repo_envelopes',
                        'loop_guard_events', 'repo_env_facts', 'forgotten_env_facts',
                        'folded_sessions', 'session_injections', 'tool_prune_evidence',
                        'tool_prune_pending', 'tool_prune_applied', 'repo_activity'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(economy_tables, 12);

                let loop_idx: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_loop_guard_events_repo'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(loop_idx, 1);

                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn migrates_v7_database_to_v8_preserving_all_existing_data_and_adding_fold_and_ledger_tables() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v7.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 7;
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
                    'v7keep0011223344', 'existing v7 payload', 'preview', 'auto_ccr', 'cargo', 120, 15, 10, 10, 9999999999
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
                CREATE TABLE model_pricing (
                    model_pattern TEXT PRIMARY KEY,
                    input_usd_per_1m REAL NOT NULL,
                    cached_input_usd_per_1m REAL NOT NULL,
                    output_usd_per_1m REAL NOT NULL,
                    image_tokens_per_shot INTEGER NOT NULL DEFAULT 1300,
                    cache_write_5m_usd_per_1m REAL NOT NULL DEFAULT 0.0,
                    cache_write_1h_usd_per_1m REAL NOT NULL DEFAULT 0.0,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE ledger_events (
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
                    effective_tokens REAL,
                    overhead_kind TEXT,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE ctx_economy_config (
                    scope_key TEXT NOT NULL,
                    key TEXT NOT NULL,
                    value_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (scope_key, key)
                );
                INSERT INTO ctx_economy_config VALUES ('__global__', 'shadow', 'true', 100);
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        assert_eq!(store.path(), Some(db_path.as_path()));
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert_eq!(version, CURRENT_SCHEMA_VERSION);
                assert!(version >= 8);

                let ccr_text: String = conn.query_row(
                    "SELECT original_text FROM ccr_entries WHERE hash = 'v7keep0011223344'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ccr_text, "existing v7 payload");

                let shadow_val: String = conn.query_row(
                    "SELECT value_json FROM ctx_economy_config WHERE scope_key = '__global__' AND key = 'shadow'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(shadow_val, "true");

                let v8_tables: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                        'fold_sessions', 'cache_ledger_lines', 'cache_ledger_folds'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(v8_tables, 3);

                let ledger_idx: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_cache_ledger_lines_session'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(ledger_idx, 1);

                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn migrates_v8_database_to_v9_losslessly_with_unified_memory_schema() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy_v8.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "
                PRAGMA user_version = 8;
                CREATE TABLE pm_observations (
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
                INSERT INTO pm_observations (
                    sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, pinned, status, revision_count, created_at, updated_at
                ) VALUES (
                    'pm_v8_keep_001', 'kite', 'project', 'architecture', 'arch/v8',
                    'V8 Observation', 'Preserved across v8 to v9 migration', 'Preserved summary',
                    'manual', 'spec', 1, 'active', 1, 1000, 1000
                );
                INSERT INTO pm_observations (
                    sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                    source_kind, source_ref, pinned, status, revision_count, created_at, updated_at
                ) VALUES (
                    'pm_v8_keep_002', 'kite', 'project', 'decision', 'dec/v8',
                    'V8 Decision', 'Second preserved observation', 'Second summary',
                    'manual', 'spec', 0, 'active', 1, 1001, 1001
                );
                CREATE TABLE pm_relations (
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
                INSERT INTO pm_relations (
                    source_id, target_id, relation, reason, evidence, confidence, judgment_status, created_at, updated_at
                ) VALUES (1, 2, 'related', 'Connected', 'Spec', 0.9, 'confirmed', 1002, 1002);
                CREATE TABLE pm_sessions (
                    session_id TEXT PRIMARY KEY,
                    project_key TEXT NOT NULL,
                    agent_id TEXT,
                    title TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    started_at INTEGER NOT NULL,
                    ended_at INTEGER NOT NULL
                );
                INSERT INTO pm_sessions VALUES (
                    'sess-v8', 'kite', 'architect', 'V8 Session', 'Summary text', 1000, 1010
                );
                ",
            )
            .unwrap();
        }

        let store = ContextStore::open(&db_path).unwrap();
        store
            .with_conn(|conn| {
                let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
                assert!(version >= 9);
                assert_eq!(version, CURRENT_SCHEMA_VERSION);

                // Verify existing observation preserved and new v9 columns populated.
                let (title, origin_node, updated_seq, content_hash, deleted_at): (
                    String,
                    String,
                    i64,
                    String,
                    Option<i64>,
                ) = conn.query_row(
                    "SELECT title, origin_node, updated_seq, content_hash, deleted_at
                     FROM pm_observations WHERE sync_id = 'pm_v8_keep_001'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )?;
                assert_eq!(title, "V8 Observation");
                assert_eq!(origin_node, "local");
                assert!(updated_seq >= 1);
                assert_eq!(content_hash.len(), 64);
                assert!(deleted_at.is_none());

                // Verify existing relation preserved and backfilled.
                let (rel_sync_id, actor, rel_seq): (Option<String>, String, i64) = conn.query_row(
                    "SELECT sync_id, marked_by_actor, updated_seq FROM pm_relations WHERE id = 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                assert!(rel_sync_id.as_deref().unwrap_or("").starts_with("rel-"));
                assert_eq!(actor, "agent");
                assert!(rel_seq >= 1);

                // Verify existing session preserved and new columns populated.
                let (status, s_origin, s_seq): (String, String, i64) = conn.query_row(
                    "SELECT status, origin_node, updated_seq FROM pm_sessions WHERE session_id = 'sess-v8'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                assert_eq!(status, "active");
                assert_eq!(s_origin, "local");
                assert!(s_seq >= 1);

                // Verify new v9 tables exist.
                let v9_tables: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                        'pm_prompts', 'pm_prompts_fts', 'pm_sync_cursors', 'pm_recovery_tokens', 'pm_meta'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(v9_tables, 5);

                // Verify new v9 indexes exist.
                let v9_indexes: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN (
                        'idx_pm_observations_updated_seq',
                        'idx_pm_observations_deleted_at',
                        'idx_pm_relations_sync_id',
                        'idx_pm_prompts_project_created'
                    )",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(v9_indexes, 4);

                // Verify pm_meta seeded with node_id and change_seq.
                let node_id: String = conn.query_row(
                    "SELECT value FROM pm_meta WHERE key = 'node_id'",
                    [],
                    |r| r.get(0),
                )?;
                assert!(node_id.starts_with("node-"));
                let change_seq: i64 = conn.query_row(
                    "SELECT CAST(value AS INTEGER) FROM pm_meta WHERE key = 'change_seq'",
                    [],
                    |r| r.get(0),
                )?;
                assert!(change_seq >= 4);

                // Verify pm_prompts FTS5 trigger works.
                conn.execute(
                    "INSERT INTO pm_prompts (sync_id, project_key, content, content_hash, created_at)
                     VALUES ('prm_test_1', 'kite', 'Investigate SQLite FTS5 porter tokenization', 'h1', 2000)",
                    [],
                )?;
                let prompt_hits: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM pm_prompts_fts WHERE pm_prompts_fts MATCH '\"tokenization\"'",
                    [],
                    |r| r.get(0),
                )?;
                assert_eq!(prompt_hits, 1);

                Ok(())
            })
            .unwrap();
    }
}
