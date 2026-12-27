use crate::logger::log_trace;
use base64::Engine as _;
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Mutex;

#[path = "persist_pool.rs"]
mod persist_pool;

#[path = "persist_blobs.rs"]
mod persist_blobs;

pub use persist_blobs::{
    hydrate_thread_blobs, offload_large_thread_blobs, parse_blob_ref,
    run_background_cold_blob_compaction, BLOB_REF_PREFIX, COLD_BLOB_THRESHOLD_BYTES,
    SUMMARY_BACKFILL_BATCH_SIZE,
};
pub use persist_pool::{
    mark_all_domains_dirty, mark_app_state_dirty, mark_thread_dirty,
    mark_threads_structural_dirty, persist_app_state_async, persist_thread_async,
    persist_threads_only_async,
};

static PERSIST_CALLS: AtomicU64 = AtomicU64::new(0);
static SQLITE_FLUSH_COUNT: AtomicU64 = AtomicU64::new(0);
static STORES_INITIALIZED: AtomicBool = AtomicBool::new(false);

pub const MAX_HYDRATED_THREADS: usize = 32;
pub const MAX_IDLE_HYDRATED_THREADS: usize = 16;
pub const MAX_HYDRATED_BYTES: usize = 48 * 1024 * 1024;

#[cfg(test)]
thread_local! {
    static TEST_THREAD_TOUCHED_STORES: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn reset_test_thread_touched_stores() {
    TEST_THREAD_TOUCHED_STORES.with(|flag| flag.set(false));
}

#[cfg(test)]
pub(crate) fn test_thread_touched_stores() -> bool {
    TEST_THREAD_TOUCHED_STORES.with(|flag| flag.get())
}

const WAL_CHECKPOINT_CADENCE: u64 = 32;
const WAL_TRUNCATE_THRESHOLD_BYTES: u64 = 32 * 1024 * 1024;
const WAL_TRUNCATE_COOLDOWN_MS: i64 = 60_000;
pub const PERSIST_ASYNC_COALESCE_MS: u64 = 750;
static LAST_WAL_TRUNCATE_ATTEMPT_MS: AtomicI64 = AtomicI64::new(0);

#[cfg(test)]
pub fn persist_calls_count() -> u64 {
    PERSIST_CALLS.load(Ordering::Relaxed)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub display_name: String,
    pub created_at_unix_ms: i64,
    pub last_opened_at_unix_ms: i64,
    pub pinned: bool,
    pub available: bool,
}

fn deserialize_optional_bool_or_string<'de, D>(deserializer: D) -> Result<Option<bool>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<Value>::deserialize(deserializer)?;
    match opt {
        Some(Value::Bool(b)) => Ok(Some(b)),
        Some(Value::String(s)) => Ok(Some(s == "true" || s == "1")),
        Some(Value::Number(n)) => Ok(Some(n.as_i64() == Some(1))),
        _ => Ok(None),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub engine: String,
    #[serde(default)]
    pub purpose: String,
    #[serde(default)]
    pub brief: String,
    pub avatar: Option<String>,
    pub created_at_unix_ms: i64,
    pub pinned: bool,
    pub order: i32,
    #[serde(default)]
    pub memory_budget: Option<i64>,
    #[serde(default)]
    pub reflection_mode: Option<String>,
    #[serde(default)]
    pub allow_agent_scheduling: Option<bool>,
    #[serde(default)]
    pub allow_agent_messaging: Option<bool>,
    #[serde(default)]
    pub default_mode: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_bool_or_string")]
    pub default_plan: Option<bool>,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub default_provider_options: Vec<Value>,
    #[serde(default)]
    pub place_display_names: Vec<String>,
    #[serde(default)]
    pub disabled_plugin_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proactive_posture: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_node_id: Option<String>,
}

impl AgentProfile {
    pub fn effective_proactive_posture(&self) -> &str {
        match self.proactive_posture.as_deref().map(str::trim) {
            Some("proactive") => "proactive",
            Some("autonomous") => "autonomous",
            _ => "on_demand",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentProvenance {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reconciled_contract_version: Option<u32>,
}

pub fn app_data_folder() -> &'static str {
    kite_cli_core::user_path::app_data_folder_name(cfg!(windows), cfg!(debug_assertions))
}

#[cfg(test)]
pub(crate) fn is_isolated_test_appdata(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let norm = trimmed.to_ascii_lowercase().replace('\\', "/");
    let norm_trimmed = norm.trim_end_matches('/');
    let temp_norm = std::env::temp_dir()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('\\', "/");
    let temp_trimmed = temp_norm.trim_end_matches('/');
    (!temp_trimmed.is_empty() && norm_trimmed.starts_with(temp_trimmed))
        || norm_trimmed.contains("f5-routines-test")
        || norm_trimmed.contains("kite-test")
        || norm_trimmed.contains("kite-cargo-test")
        || (!norm_trimmed.ends_with("/appdata/roaming") && !norm_trimmed.ends_with("/.local/share"))
}

#[cfg(test)]
pub(crate) fn resolve_test_roaming_app_dir(appdata: Option<&str>, fallback: &Path) -> PathBuf {
    if let Some(raw) = appdata.filter(|raw| is_isolated_test_appdata(raw)) {
        return PathBuf::from(raw).join(app_data_folder());
    }
    fallback.join(app_data_folder())
}

#[path = "persist_fs_perms.rs"]
mod fs_perms;
pub(crate) use fs_perms::write_private_file;

pub fn roaming_app_dir() -> PathBuf {
    #[cfg(test)]
    {
        static TEST_APPDATA_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        let fallback = TEST_APPDATA_ROOT.get_or_init(|| {
            let dir = std::env::temp_dir().join(format!(
                "kite-cargo-test-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            let _ = fs::create_dir_all(&dir);
            #[cfg(unix)]
            set_private_dir_perms(&dir);
            dir
        });
        let override_dir = if cfg!(windows) {
            std::env::var("APPDATA").ok()
        } else {
            std::env::var("XDG_DATA_HOME")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| std::env::var("APPDATA").ok())
        };
        let resolved = resolve_test_roaming_app_dir(override_dir.as_deref(), fallback);
        let _ = fs::create_dir_all(&resolved);
        #[cfg(unix)]
        set_private_dir_perms(&resolved);
        return resolved;
    }
    #[cfg(not(test))]
    {
        let dir = kite_cli_core::user_path::kite_app_data_dir(cfg!(debug_assertions));
        let _ = fs::create_dir_all(&dir);
        #[cfg(unix)]
        set_private_dir_perms(&dir);
        dir
    }
}

pub fn db_path() -> PathBuf {
    roaming_app_dir().join("kite.sqlite")
}

pub fn state_path() -> PathBuf {
    roaming_app_dir().join("state.json")
}

pub fn seed_workspaces() -> Vec<Workspace> {
    vec![]
}

pub const ARGOS_PRIMARY_AGENT_ID: &str = "a1111111-1111-4111-8111-111111111111";

pub fn is_argos_primary_agent_id(id: &str) -> bool {
    id.trim() == ARGOS_PRIMARY_AGENT_ID
}

pub fn default_argos_primary_agent() -> AgentProfile {
    AgentProfile {
        id: ARGOS_PRIMARY_AGENT_ID.into(),
        name: "Argos".into(),
        engine: "antigravity".into(),
        purpose: "Primary system coordinator, voice & thread assistant, and multi-agent orchestrator".into(),
        brief: "Act as Kite's primary system agent and builder coordinator across threads, subagents, swarms, routines, tasks, and memory.".into(),
        avatar: None,
        created_at_unix_ms: 1791770226543,
        pinned: true,
        order: 0,
        memory_budget: Some(2800),
        reflection_mode: Some("auto".into()),
        allow_agent_scheduling: Some(true),
        allow_agent_messaging: Some(true),
        default_mode: Some("fullAccess".into()),
        default_plan: None,
        default_model: None,
        default_provider_options: vec![],
        place_display_names: vec![],
        disabled_plugin_ids: vec![],
        proactive_posture: Some("proactive".into()),
        default_node_id: None,
    }
}

pub fn seed_agents() -> Vec<AgentProfile> {
    vec![default_argos_primary_agent()]
}

/// Legacy default seeded agent IDs retained strictly for safe, non-destructive cleanup.
pub const LEGACY_SEEDED_ORION_AGENT_ID: &str = "c3333333-3333-4333-8333-333333333333";
pub const LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID: &str = "d4444444-4444-4444-8444-444444444444";
const LEGACY_SEEDED_CREATED_AT_UNIX_MS: i64 = 1791770226543;

/// Removes untouched legacy seeded `"Orion"` and `"Claude Code"` rows only when they still match
/// original seed defaults and have no referencing threads, routines, runs, or autonomy overrides.
/// Invoked automatically on startup during `load_or_migrate_sqlite`.
pub fn purge_untouched_legacy_seeded_agents_in_conn(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM agents
         WHERE created_at_unix_ms = ?1
           AND avatar IS NULL AND default_model IS NULL AND default_node_id IS NULL AND template_id IS NULL
           AND memory_budget = 2200 AND reflection_mode = 'ask'
           AND (brief = '' OR brief = purpose)
           AND default_provider_options = '[]' AND place_display_names = '[]'
           AND disabled_plugin_ids = '[]' AND linked_skill_refs = '[]'
           AND ((id = ?2 AND name = 'Orion' AND engine = 'antigravity' AND purpose = 'Autonomous software engineering and code analysis assistant')
             OR (id = ?3 AND name = 'Claude Code' AND engine = 'claude-code' AND purpose = 'Anthropic Claude coding agent in terminal'))
           AND NOT EXISTS (SELECT 1 FROM routine_runs WHERE agent_id = agents.id)
           AND NOT EXISTS (SELECT 1 FROM agent_autonomy_config WHERE agent_id = agents.id)
           AND NOT EXISTS (SELECT 1 FROM routines WHERE json_extract(data, '$.agentId') = agents.id)
           AND NOT EXISTS (SELECT 1 FROM threads WHERE json_extract(data, '$.profileId') = agents.id)",
        params![LEGACY_SEEDED_CREATED_AT_UNIX_MS, LEGACY_SEEDED_ORION_AGENT_ID, LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID],
    )
}

pub fn seed_paths() -> HashMap<String, String> {
    HashMap::new()
}

pub const SEEDED_HEALTH_CHECK_ROUTINE_ID: &str = "c1111111-1111-4111-8111-111111111111";
const LEGACY_SEEDED_HEALTH_CHECK_ROUTINE_ID: &str = "r1111111-1111-4111-8111-111111111111";

pub fn seed_routines() -> Vec<Value> {
    let now = 1791770226543i64;
    vec![
        json!({
            "id": SEEDED_HEALTH_CHECK_ROUTINE_ID,
            "agentId": ARGOS_PRIMARY_AGENT_ID,
            "name": "Daily Project Health Check",
            "prompt": "Inspect codebase health and verify repository status.",
            "cadence": { "kind": "interval", "seconds": 86400 },
            "routineMode": "look_around",
            "outputActions": ["notify_desktop"],
            "enabled": false,
            "author": { "kind": "user" },
            "workspaceId": Value::Null,
            "createdAtUnixMs": now, "nextRunAtUnixMs": now + 86400000,
            "lastRunAtUnixMs": Value::Null, "lastRunThreadId": Value::Null, "lastError": Value::Null
        })
    ]
}

pub fn seed_notifications() -> Vec<Value> {
    let now = 1791770226543i64;
    vec![
        json!({
            "id": "e1111111-1111-4111-8111-111111111111",
            "runId": "f2222222-2222-4222-8222-222222222222",
            "target": {
                "source": "codeThread",
                "id": "11111111-1111-4111-8111-111111111111"
            },
            "profileId": Value::Null,
            "routineId": Value::Null,
            "kind": {
                "kind": "settled",
                "outcome": "completed"
            },
            "resolution": "attended",
            "createdAtUnixMs": now,
            "isRead": false,
            "isWaitingForInput": false
        })
    ]
}

#[derive(Clone)]
pub struct DiskState {
    pub workspaces: Vec<Workspace>,
    pub paths: HashMap<String, String>,
    pub agents: Vec<AgentProfile>,
    pub threads: Vec<Value>,
    pub last_provider: String,
    pub last_model: Option<String>,
    pub last_effort: Option<String>,
    pub grid: Value,
    pub revision: u64,
    pub routines: Vec<Value>,
    pub notifications: Vec<Value>,
}

const SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    folder_path TEXT NOT NULL,
    created_at_unix_ms INTEGER NOT NULL,
    last_opened_at_unix_ms INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    available INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    engine TEXT NOT NULL,
    purpose TEXT NOT NULL,
    brief TEXT NOT NULL DEFAULT '',
    avatar TEXT,
    created_at_unix_ms INTEGER NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    memory_budget INTEGER,
    reflection_mode TEXT,
    allow_agent_scheduling INTEGER,
    allow_agent_messaging INTEGER,
    default_mode TEXT,
    default_plan TEXT,
    default_model TEXT,
    default_provider_options TEXT NOT NULL DEFAULT '[]',
    place_display_names TEXT NOT NULL DEFAULT '[]',
    disabled_plugin_ids TEXT NOT NULL DEFAULT '[]',
    linked_skill_refs TEXT NOT NULL DEFAULT '[]',
    proactive_posture TEXT,
    default_node_id TEXT,
    template_id TEXT,
    template_version INTEGER,
    reconciled_contract_version INTEGER
);
CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    summary_json TEXT,
    created_at_unix_ms INTEGER NOT NULL,
    updated_at_unix_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_threads_updated_at
    ON threads (updated_at_unix_ms);
CREATE TABLE IF NOT EXISTS thread_blobs (
    hash TEXT PRIMARY KEY,
    content BLOB NOT NULL,
    byte_len INTEGER NOT NULL,
    created_at_unix_ms INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS thread_search_fts USING fts5(
    thread_id UNINDEXED,
    workspace_id UNINDEXED,
    profile_id UNINDEXED,
    archived UNINDEXED,
    updated_at_unix_ms UNINDEXED,
    title,
    provider_model,
    body,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS thread_search_fts_map (
    thread_id TEXT PRIMARY KEY,
    fts_rowid INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routines (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at_unix_ms INTEGER
);
CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    created_at_unix_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_autonomy_config (
    agent_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at_unix_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS routine_runs (
    run_id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    trigger_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at_unix_ms INTEGER NOT NULL,
    finished_at_unix_ms INTEGER,
    thread_id TEXT,
    summary TEXT,
    changed_files_count INTEGER NOT NULL DEFAULT 0,
    retry_attempt INTEGER NOT NULL DEFAULT 0,
    error TEXT
);
CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started
    ON routine_runs (routine_id, started_at_unix_ms DESC);
CREATE TABLE IF NOT EXISTS agent_audit_log (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    thread_id TEXT,
    tool_name TEXT NOT NULL,
    tool_family TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reason TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    skill_event TEXT,
    created_at_unix_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_audit_agent_created
    ON agent_audit_log (agent_id, created_at_unix_ms DESC);
CREATE TABLE IF NOT EXISTS background_tasks (
    id TEXT PRIMARY KEY,
    owner_thread_id TEXT NOT NULL,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    outlive INTEGER NOT NULL DEFAULT 1,
    wake_policy TEXT NOT NULL DEFAULT 'on_each',
    batch_group TEXT,
    command TEXT,
    cwd TEXT,
    exit_code INTEGER,
    summary TEXT,
    last_notified_status TEXT,
    started_at_unix_ms INTEGER NOT NULL,
    updated_at_unix_ms INTEGER NOT NULL,
    finished_at_unix_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bg_tasks_owner_status
    ON background_tasks (owner_thread_id, status, updated_at_unix_ms DESC);
CREATE INDEX IF NOT EXISTS idx_bg_tasks_target
    ON background_tasks (target_kind, target_id);
CREATE TABLE IF NOT EXISTS turn_usage_ledger (
    run_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    thread_title TEXT NOT NULL DEFAULT '',
    workspace_id TEXT,
    agent_id TEXT,
    agent_name TEXT,
    routine_id TEXT,
    origin TEXT NOT NULL DEFAULT 'manual',
    provider TEXT NOT NULL DEFAULT 'unknown',
    model TEXT, effort TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0.0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    is_estimated INTEGER NOT NULL DEFAULT 0,
    quota_delta_pct REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'completed',
    started_at_unix_ms INTEGER NOT NULL,
    finished_at_unix_ms INTEGER NOT NULL,
    day_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turn_usage_finished
    ON turn_usage_ledger (finished_at_unix_ms DESC);
CREATE INDEX IF NOT EXISTS idx_turn_usage_agent
    ON turn_usage_ledger (agent_id, finished_at_unix_ms DESC);
CREATE INDEX IF NOT EXISTS idx_turn_usage_thread
    ON turn_usage_ledger (thread_id, finished_at_unix_ms DESC);
CREATE INDEX IF NOT EXISTS idx_turn_usage_provider
    ON turn_usage_ledger (provider, finished_at_unix_ms DESC);
CREATE TABLE IF NOT EXISTS quota_delta_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    window_name TEXT NOT NULL,
    prev_used_pct REAL NOT NULL,
    next_used_pct REAL NOT NULL,
    delta_pct REAL NOT NULL,
    prev_poll_ms INTEGER NOT NULL,
    curr_poll_ms INTEGER NOT NULL,
    attributed_runs INTEGER NOT NULL DEFAULT 0,
    day_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_delta_provider_poll
    ON quota_delta_ledger (provider, curr_poll_ms DESC);
";

pub(crate) fn configure_sqlite_pragmas(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA cache_size = -32000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 67108864;
         PRAGMA wal_autocheckpoint = 1000;",
    )
}

fn wal_path_for_db(db_file: &Path) -> PathBuf {
    PathBuf::from(format!("{}-wal", db_file.display()))
}

pub(crate) fn checkpoint_wal_on_conn(
    conn: &Connection,
    wal_path: Option<&Path>,
    force_truncate: bool,
) -> Result<(i64, i64, i64), rusqlite::Error> {
    let should_truncate = force_truncate
        || wal_path
            .and_then(|p| fs::metadata(p).ok())
            .is_some_and(|m| m.len() >= WAL_TRUNCATE_THRESHOLD_BYTES);
    let sql = if should_truncate {
        "PRAGMA wal_checkpoint(TRUNCATE)"
    } else {
        "PRAGMA wal_checkpoint(PASSIVE)"
    };
    conn.query_row(sql, [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
}

pub(crate) fn should_attempt_wal_truncate(wal_bytes: u64, now_ms: i64, last_attempt_ms: i64) -> bool {
    wal_bytes >= WAL_TRUNCATE_THRESHOLD_BYTES
        && (last_attempt_ms <= 0 || now_ms.saturating_sub(last_attempt_ms) >= WAL_TRUNCATE_COOLDOWN_MS)
}

fn maybe_checkpoint_wal(conn: &Connection) {
    let flush_num = SQLITE_FLUSH_COUNT.fetch_add(1, Ordering::Relaxed) + 1;
    let wal_path = wal_path_for_db(&db_path());
    let wal_bytes = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
    let now = crate::chat::utils::now_ms();
    let last_attempt = LAST_WAL_TRUNCATE_ATTEMPT_MS.load(Ordering::Relaxed);
    if should_attempt_wal_truncate(wal_bytes, now, last_attempt) {
        LAST_WAL_TRUNCATE_ATTEMPT_MS.store(now, Ordering::Relaxed);
        if let Err(error) = checkpoint_wal_on_conn(conn, Some(&wal_path), true) {
            log_trace(&format!("WAL truncate checkpoint failed: {error}"));
        }
    } else if flush_num % WAL_CHECKPOINT_CADENCE == 0 {
        if let Err(error) = checkpoint_wal_on_conn(conn, None, false) {
            log_trace(&format!("WAL passive checkpoint failed: {error}"));
        }
    }
}

pub fn is_daemon_process() -> bool {
    static IS_DAEMON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *IS_DAEMON.get_or_init(|| {
        std::env::args()
            .nth(1)
            .is_some_and(|arg| arg == "daemon" || arg == "--daemon" || arg == "kite-core")
    })
}

fn open_connection() -> Connection {
    let p = db_path();
    if let Some(parent) = p.parent() {
        let _ = fs::create_dir_all(parent);
        #[cfg(unix)]
        set_private_dir_perms(parent);
    }
    let conn = Connection::open(&p).expect("failed to open studio.sqlite");
    #[cfg(unix)]
    set_private_file_perms(&p);
    configure_sqlite_pragmas(&conn).expect("failed to configure sqlite pragmas");
    conn.execute_batch(SCHEMA_SQL)
        .expect("failed to initialize sqlite schema");
    for col in [
        "memory_budget INTEGER", "reflection_mode TEXT", "allow_agent_scheduling INTEGER",
        "allow_agent_messaging INTEGER", "default_mode TEXT", "default_plan TEXT", "default_model TEXT",
        "brief TEXT", "default_provider_options TEXT", "place_display_names TEXT", "disabled_plugin_ids TEXT",
        "linked_skill_refs TEXT NOT NULL DEFAULT '[]'",
        "proactive_posture TEXT",
        "default_node_id TEXT",
        "template_id TEXT",
        "template_version INTEGER",
        "reconciled_contract_version INTEGER",
    ] {
        let _ = conn.execute(&format!("ALTER TABLE agents ADD COLUMN {col}"), []);
    }
    crate::usage_ledger::ensure_turn_usage_effort_column(&conn);
    if let Err(error) = persist_blobs::ensure_threads_summary_and_blobs_schema(&conn) {
        log_trace(&format!("Failed to initialize threads summary_json/blobs schema: {error}"));
    }
    load_agent_provenance_cache_from_conn(&conn);
    if let Err(error) = crate::chat::search_fts::ensure_fts_schema_and_backfill(&conn) {
        log_trace(&format!("Failed to initialize thread FTS5 schema/backfill: {error}"));
    }
    conn
}

pub fn db_connection() -> &'static Mutex<Connection> {
    static CELL: std::sync::OnceLock<Mutex<Connection>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(open_connection()))
}

fn default_disk_state() -> DiskState {
    DiskState {
        workspaces: seed_workspaces(),
        paths: seed_paths(),
        agents: seed_agents(),
        threads: Vec::new(),
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: seed_routines(),
        notifications: seed_notifications(),
    }
}

fn load_legacy_state_json() -> Option<DiskState> {
    let path = state_path();
    let text = fs::read_to_string(&path).ok()?;
    let value = serde_json::from_str::<Value>(&text).ok()?;
    let mut state = default_disk_state();

    if let Some(items) = value.get("workspaces").and_then(|v| v.as_array()) {
        let parsed: Vec<Workspace> = items.iter().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
        if !parsed.is_empty() {
            state.workspaces = parsed;
        }
    }
    if let Some(map) = value.get("paths").and_then(|v| v.as_object()) {
        for (id, path) in map {
            if let Some(path) = path.as_str() {
                state.paths.insert(id.clone(), path.to_string());
            }
        }
    }
    if let Some(items) = value.get("agents").and_then(|v| v.as_array()) {
        let parsed: Vec<AgentProfile> = items.iter().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
        if !parsed.is_empty() {
            state.agents = parsed;
        }
    }
    if let Some(items) = value.get("threads").and_then(|v| v.as_array()) {
        state.threads = items.clone();
    }
    if let Some(provider) = value.get("lastProvider").and_then(|v| v.as_str()) {
        state.last_provider = provider.to_string();
    }
    if let Some(grid) = value.get("grid") {
        state.grid = grid.clone();
    }
    if let Some(revision) = value.get("revision").and_then(|v| v.as_u64()) {
        state.revision = revision.max(1);
    }
    Some(state)
}

const AGENT_COLUMNS_SQL: &str = "id, name, engine, purpose, avatar, created_at_unix_ms, pinned, sort_order, memory_budget, reflection_mode, allow_agent_scheduling, allow_agent_messaging, default_mode, default_plan, default_model, brief, default_provider_options, place_display_names, disabled_plugin_ids, proactive_posture, default_node_id";

fn map_agent_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentProfile> {
    let purpose: String = row.get(3)?;
    let brief: String = row
        .get::<_, Option<String>>(15)
        .ok()
        .flatten()
        .unwrap_or_else(|| purpose.clone());
    let default_plan_str: Option<String> = row.get(13).ok();
    let default_plan = default_plan_str.map(|s| s == "true" || s == "1");
    let default_provider_options: Vec<Value> = row
        .get::<_, Option<String>>(16)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let place_display_names: Vec<String> = row
        .get::<_, Option<String>>(17)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let disabled_plugin_ids: Vec<String> = row
        .get::<_, Option<String>>(18)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let name: String = row.get(1)?;
    let engine: String = row.get(2)?;
    Ok(AgentProfile {
        id: row.get(0)?,
        name,
        engine,
        purpose: if purpose.is_empty() { brief.clone() } else { purpose },
        brief,
        avatar: row.get(4)?,
        created_at_unix_ms: row.get(5)?,
        pinned: row.get::<_, i64>(6)? != 0,
        order: row.get::<_, i64>(7)? as i32,
        memory_budget: row.get(8).ok(),
        reflection_mode: row.get(9).ok(),
        allow_agent_scheduling: row.get::<_, Option<i64>>(10).ok().flatten().map(|v| v != 0),
        allow_agent_messaging: row.get::<_, Option<i64>>(11).ok().flatten().map(|v| v != 0),
        default_mode: row.get(12).ok(),
        default_plan,
        default_model: row.get(14).ok(),
        default_provider_options,
        place_display_names,
        disabled_plugin_ids,
        proactive_posture: row.get::<_, Option<String>>(19).ok().flatten(),
        default_node_id: row
            .get::<_, Option<String>>(20)
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("local")),
    })
}

pub(crate) fn read_workspaces_from_conn(
    conn: &Connection,
) -> Result<(Vec<Workspace>, HashMap<String, String>), rusqlite::Error> {
    let mut ws_stmt = conn.prepare(
        "SELECT id, display_name, folder_path, created_at_unix_ms, last_opened_at_unix_ms, pinned
         FROM workspaces ORDER BY sort_order ASC",
    )?;
    let ws_rows = ws_stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let display_name: String = row.get(1)?;
        let folder_path: String = row.get(2)?;
        let created_at_unix_ms: i64 = row.get(3)?;
        let last_opened_at_unix_ms: i64 = row.get(4)?;
        let pinned: bool = row.get::<_, i64>(5)? != 0;
        let available = Path::new(&folder_path).is_dir();
        Ok((
            Workspace {
                id: id.clone(),
                display_name,
                created_at_unix_ms,
                last_opened_at_unix_ms,
                pinned,
                available,
            },
            id,
            folder_path,
        ))
    })?;

    let mut workspaces = Vec::new();
    let mut paths = HashMap::new();
    for row in ws_rows.flatten() {
        workspaces.push(row.0);
        paths.insert(row.1, row.2);
    }
    Ok((workspaces, paths))
}

pub(crate) fn read_workspace_path_from_conn(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT folder_path FROM workspaces WHERE id = ?1",
        params![id],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .filter(|p| !p.is_empty())
}

pub(crate) fn read_agents_from_conn(conn: &Connection) -> Result<Vec<AgentProfile>, rusqlite::Error> {
    let sql = format!("SELECT {AGENT_COLUMNS_SQL} FROM agents ORDER BY sort_order ASC");
    let mut ag_stmt = conn.prepare(&sql)?;
    let ag_rows = ag_stmt.query_map([], map_agent_row)?;
    Ok(ag_rows.flatten().collect())
}

pub(crate) fn read_agent_by_id_from_conn(conn: &Connection, id: &str) -> Option<AgentProfile> {
    let sql = format!("SELECT {AGENT_COLUMNS_SQL} FROM agents WHERE id = ?1 LIMIT 1");
    conn.query_row(&sql, params![id], map_agent_row).ok()
}

pub fn load_agents_direct() -> Vec<AgentProfile> {
    let conn = db_connection().lock().unwrap();
    read_agents_from_conn(&conn).unwrap_or_default()
}

pub fn load_agent_by_id_direct(id: &str) -> Option<AgentProfile> {
    let conn = db_connection().lock().unwrap();
    read_agent_by_id_from_conn(&conn, id)
}

pub fn load_workspaces_direct() -> Vec<Workspace> {
    let conn = db_connection().lock().unwrap();
    read_workspaces_from_conn(&conn)
        .map(|(workspaces, _)| workspaces)
        .unwrap_or_default()
}

pub fn list_workspaces_direct() -> Vec<Workspace> {
    load_workspaces_direct()
}

pub fn load_workspace_path_direct(id: &str) -> Option<String> {
    persist_pool::with_read_conn(|conn| read_workspace_path_from_conn(conn, id))
}

pub(crate) fn all_workspace_paths_from_conn(conn: &Connection) -> HashMap<String, String> {
    let Ok(mut stmt) = conn.prepare("SELECT id, folder_path FROM workspaces") else {
        return HashMap::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }) else {
        return HashMap::new();
    };
    let mut paths = HashMap::new();
    for (id, folder_path) in rows.flatten() {
        paths.insert(id, folder_path);
    }
    paths
}

pub fn all_workspace_paths_direct() -> HashMap<String, String> {
    persist_pool::with_read_conn(|conn| Some(all_workspace_paths_from_conn(conn)))
        .unwrap_or_default()
}

pub fn is_thread_stub(thread: &Value) -> bool {
    thread.get("_kiteStub").and_then(Value::as_bool) == Some(true)
}

/// Converts a full thread JSON payload into a lightweight metadata stub with
/// `items: []`, stripped `subagentRuns[].items`, `"_kiteStub": true`, and `"itemCount"`.
pub fn to_thread_stub(thread: &Value) -> Value {
    let Some(src) = thread.as_object() else {
        return thread.clone();
    };
    let existing_count = if is_thread_stub(thread) {
        src.get("itemCount").and_then(Value::as_u64).unwrap_or(0)
    } else {
        0
    };
    let cur_len = src
        .get("items")
        .and_then(Value::as_array)
        .map(|items| items.len() as u64)
        .unwrap_or(0);
    let item_count = existing_count.max(cur_len);

    let mut stub = src.clone();
    if let Some(ts) = crate::chat::threads::last_turn_at_unix_ms(thread) {
        stub.insert("lastTurnAtUnixMs".to_string(), json!(ts));
    }
    if let Some(ts) = crate::chat::threads::last_completed_at_unix_ms(thread) {
        stub.insert("lastCompletedAtUnixMs".to_string(), json!(ts));
    }
    stub.insert("items".to_string(), json!([]));
    stub.insert("_kiteStub".to_string(), json!(true));
    stub.insert("itemCount".to_string(), json!(item_count));
    if let Some(runs) = stub.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            if let Some(run_obj) = run.as_object_mut() {
                if run_obj.contains_key("items") {
                    run_obj.insert("items".to_string(), json!([]));
                }
            }
        }
    }
    Value::Object(stub)
}

pub(crate) fn find_thread_from_conn(conn: &Connection, thread_id: &str) -> Option<Value> {
    if thread_id.trim().is_empty() {
        return None;
    }
    let mut thread = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
            params![thread_id],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(|v| !v.is_null())?;
    persist_blobs::hydrate_thread_blobs(conn, &mut thread);
    Some(thread)
}

pub fn find_thread_direct(thread_id: &str) -> Option<Value> {
    persist_pool::with_read_conn(|conn| find_thread_from_conn(conn, thread_id))
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct DockThreadAncestry {
    is_hidden_child: bool,
    parent_id: Option<String>,
}

fn dock_thread_ancestry(thread: &Value) -> DockThreadAncestry {
    let is_hidden_child = thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
        || thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        || ["swarmParentThreadId", "subagentRole", "swarmMemberName"]
            .iter()
            .any(|key| {
                thread
                    .get(*key)
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
            });
    let parent_id = ["parentThreadId", "swarmParentThreadId"]
        .iter()
        .find_map(|key| {
            thread
                .get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    DockThreadAncestry {
        is_hidden_child,
        parent_id,
    }
}

fn resolve_dock_owner_ancestry_with<F>(thread_id: &str, mut lookup: F) -> String
where
    F: FnMut(&str) -> Option<DockThreadAncestry>,
{
    let cleaned = thread_id
        .trim()
        .strip_prefix("thread:")
        .unwrap_or(thread_id.trim())
        .trim();
    if cleaned.is_empty() {
        return String::new();
    }

    let mut current = cleaned.to_string();
    let mut visited = std::collections::HashSet::with_capacity(8);
    visited.insert(current.clone());

    for _ in 0..8 {
        let Some(ancestry) = lookup(&current) else {
            break;
        };
        if !ancestry.is_hidden_child {
            break;
        }
        let Some(parent_raw) = ancestry.parent_id else {
            break;
        };
        let parent_clean = parent_raw
            .strip_prefix("thread:")
            .unwrap_or(parent_raw.as_str())
            .trim()
            .to_string();
        if parent_clean.is_empty() || !visited.insert(parent_clean.clone()) {
            break;
        }
        current = parent_clean;
    }

    current
}

/// Walks hidden subagent, swarm worker, and side-chat ancestry up to the root
/// visible thread that owns the RightDock scope. Normal top-level threads,
/// user-visible child threads (`startedByAgent == false && sideChat == false`),
/// and unknown synthetic IDs are returned unchanged.
#[cfg(test)]
pub(crate) fn resolve_dock_owner_thread_id_with<F>(thread_id: &str, mut lookup: F) -> String
where
    F: FnMut(&str) -> Option<Value>,
{
    resolve_dock_owner_ancestry_with(thread_id, |tid| lookup(tid).map(|t| dock_thread_ancestry(&t)))
}

/// Resolves the RightDock owner thread ID for `thread_id`, walking hidden subagent,
/// swarm worker, and side-chat ancestry up to the root visible parent thread.
/// Never holds `threads()` or `db_connection()` across external calls or nested locks.
pub fn resolve_dock_owner_thread_id(thread_id: &str) -> String {
    resolve_dock_owner_ancestry_with(thread_id, |tid| {
        if !is_daemon_process() {
            if let Ok(list) = threads().lock() {
                if let Some(ancestry) = list
                    .iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
                    .map(dock_thread_ancestry)
                {
                    return Some(ancestry);
                }
            }
        }
        find_thread_direct(tid).map(|t| dock_thread_ancestry(&t))
    })
}

pub(crate) fn list_threads_summaries_from_conn(conn: &Connection) -> Vec<Value> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT summary_json, CASE WHEN summary_json IS NULL OR summary_json = '' THEN data ELSE NULL END
         FROM threads ORDER BY updated_at_unix_ms ASC",
    ) else {
        return Vec::new();
    };
    let mut needs_backfill = false;
    let Ok(rows) = stmt.query_map([], |row| {
        let summary_opt: Option<String> = row.get(0)?;
        let fallback_opt: Option<String> = row.get(1)?;
        Ok((summary_opt, fallback_opt))
    }) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows.flatten() {
        match row {
            (Some(summary_str), _) if !summary_str.is_empty() => {
                if let Ok(v) = serde_json::from_str::<Value>(&summary_str) {
                    if !v.is_null() {
                        out.push(v);
                    }
                }
            }
            (_, Some(data_str)) => {
                needs_backfill = true;
                if let Ok(v) = serde_json::from_str::<Value>(&data_str) {
                    if !v.is_null() {
                        out.push(to_thread_stub(&v));
                    }
                }
            }
            _ => {}
        }
    }
    drop(stmt);
    if needs_backfill {
        let query_only: i64 = conn
            .query_row("PRAGMA query_only", [], |r| r.get(0))
            .unwrap_or(0);
        if query_only == 0 {
            let _ = persist_blobs::backfill_summary_json_batch(conn, SUMMARY_BACKFILL_BATCH_SIZE);
        }
    }
    out
}

pub fn list_threads_direct_summaries() -> Vec<Value> {
    let Ok(conn) = db_connection().lock() else {
        return Vec::new();
    };
    list_threads_summaries_from_conn(&conn)
}

pub fn find_agent_by_id(id: &str) -> Option<AgentProfile> {
    if is_daemon_process() {
        return load_agent_by_id_direct(id);
    }
    agents().lock().ok()?.iter().find(|a| a.id == id).cloned()
}

pub fn list_agents_snapshot() -> Vec<AgentProfile> {
    if is_daemon_process() {
        return load_agents_direct();
    }
    agents().lock().map(|g| g.clone()).unwrap_or_default()
}

pub fn list_workspaces_snapshot() -> Vec<Workspace> {
    if is_daemon_process() {
        return load_workspaces_direct();
    }
    workspaces().lock().map(|g| g.clone()).unwrap_or_default()
}

pub(crate) fn normalize_linked_skill_refs(refs: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in refs {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub fn get_agent_linked_skill_refs_in_conn(conn: &Connection, agent_id: &str) -> Vec<String> {
    if agent_id.trim().is_empty() {
        return Vec::new();
    }
    conn.query_row(
        "SELECT linked_skill_refs FROM agents WHERE id = ?1 LIMIT 1",
        params![agent_id],
        |row| row.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
    .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
    .map(|items| normalize_linked_skill_refs(&items))
    .unwrap_or_default()
}

pub fn set_agent_linked_skill_refs_in_conn(
    conn: &Connection,
    agent_id: &str,
    refs: &[String],
) -> Result<usize, String> {
    if agent_id.trim().is_empty() {
        return Err("agent_id is required".to_string());
    }
    let clean = normalize_linked_skill_refs(refs);
    let payload = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE agents SET linked_skill_refs = ?2 WHERE id = ?1",
        params![agent_id, payload],
    )
    .map_err(|e| e.to_string())
}

pub fn get_agent_linked_skill_refs(agent_id: &str) -> Vec<String> {
    if agent_id.trim().is_empty() {
        return Vec::new();
    }
    let Ok(conn) = db_connection().lock() else {
        return Vec::new();
    };
    get_agent_linked_skill_refs_in_conn(&conn, agent_id)
}

pub fn set_agent_linked_skill_refs(agent_id: &str, refs: &[String]) -> Result<(), String> {
    if agent_id.trim().is_empty() {
        return Err("agent_id is required".to_string());
    }
    initial_state();
    let updated = {
        let conn = db_connection().lock().map_err(|e| e.to_string())?;
        set_agent_linked_skill_refs_in_conn(&conn, agent_id, refs)?
    };
    if updated == 0 {
        let exists_in_mem = agents()
            .lock()
            .map(|list| list.iter().any(|a| a.id == agent_id))
            .unwrap_or(false);
        if exists_in_mem {
            persist();
            let conn = db_connection().lock().map_err(|e| e.to_string())?;
            let retry_updated = set_agent_linked_skill_refs_in_conn(&conn, agent_id, refs)?;
            if retry_updated == 0 {
                return Err(format!("Agent '{agent_id}' could not be updated in SQLite."));
            }
        } else {
            return Err(format!("Agent '{agent_id}' does not exist."));
        }
    }
    Ok(())
}

fn agent_provenance_cache() -> &'static Mutex<HashMap<String, AgentProvenance>> {
    static CELL: std::sync::OnceLock<Mutex<HashMap<String, AgentProvenance>>> =
        std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn normalize_provenance(provenance: &AgentProvenance) -> AgentProvenance {
    AgentProvenance {
        template_id: provenance
            .template_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        template_version: provenance.template_version,
        reconciled_contract_version: provenance.reconciled_contract_version,
    }
}

fn load_agent_provenance_cache_from_conn(conn: &Connection) {
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, template_id, template_version, reconciled_contract_version FROM agents",
    ) else {
        return;
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let id: String = row.get(0)?;
        let template_id = row
            .get::<_, Option<String>>(1)
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let template_version = row
            .get::<_, Option<i64>>(2)
            .ok()
            .flatten()
            .and_then(|n| u32::try_from(n).ok());
        let reconciled_contract_version = row
            .get::<_, Option<i64>>(3)
            .ok()
            .flatten()
            .and_then(|n| u32::try_from(n).ok());
        Ok((
            id,
            AgentProvenance {
                template_id,
                template_version,
                reconciled_contract_version,
            },
        ))
    }) else {
        return;
    };
    if let Ok(mut cache) = agent_provenance_cache().lock() {
        for (id, prov) in rows.flatten() {
            if prov != AgentProvenance::default() {
                cache.insert(id, prov);
            }
        }
    }
}

pub fn get_agent_provenance_in_conn(conn: &Connection, agent_id: &str) -> AgentProvenance {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return AgentProvenance::default();
    }
    conn.query_row(
        "SELECT template_id, template_version, reconciled_contract_version FROM agents WHERE id = ?1 LIMIT 1",
        params![aid],
        |row| {
            let template_id = row
                .get::<_, Option<String>>(0)
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let template_version = row
                .get::<_, Option<i64>>(1)
                .ok()
                .flatten()
                .and_then(|n| u32::try_from(n).ok());
            let reconciled_contract_version = row
                .get::<_, Option<i64>>(2)
                .ok()
                .flatten()
                .and_then(|n| u32::try_from(n).ok());
            Ok(AgentProvenance {
                template_id,
                template_version,
                reconciled_contract_version,
            })
        },
    )
    .unwrap_or_default()
}

pub fn set_agent_provenance_in_conn(
    conn: &Connection,
    agent_id: &str,
    provenance: &AgentProvenance,
) -> Result<usize, String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let clean = normalize_provenance(provenance);
    let tv = clean.template_version.map(i64::from);
    let rcv = clean.reconciled_contract_version.map(i64::from);
    conn.execute(
        "UPDATE agents SET template_id = ?2, template_version = ?3, reconciled_contract_version = ?4 WHERE id = ?1",
        params![aid, clean.template_id, tv, rcv],
    )
    .map_err(|e| e.to_string())
}

pub fn get_agent_provenance(agent_id: &str) -> AgentProvenance {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return AgentProvenance::default();
    }
    if !is_daemon_process() {
        if let Ok(cache) = agent_provenance_cache().lock() {
            if let Some(cached) = cache.get(aid) {
                return cached.clone();
            }
        }
    }
    let Ok(conn) = db_connection().lock() else {
        return AgentProvenance::default();
    };
    let prov = get_agent_provenance_in_conn(&conn, aid);
    if !is_daemon_process() && prov != AgentProvenance::default() {
        if let Ok(mut cache) = agent_provenance_cache().lock() {
            cache.insert(aid.to_string(), prov.clone());
        }
    }
    prov
}

pub fn set_agent_provenance(agent_id: &str, provenance: &AgentProvenance) -> Result<(), String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let clean = normalize_provenance(provenance);
    if let Ok(mut cache) = agent_provenance_cache().lock() {
        cache.insert(aid.to_string(), clean.clone());
    }
    if let Ok(conn) = db_connection().lock() {
        let updated = set_agent_provenance_in_conn(&conn, aid, &clean)?;
        drop(conn);
        if updated == 0 && stores_initialized() {
            if let Ok(list) = agents().try_lock() {
                let exists_in_mem = list.iter().any(|a| a.id == aid);
                drop(list);
                if exists_in_mem {
                    persist();
                    if let Ok(conn2) = db_connection().lock() {
                        let _ = set_agent_provenance_in_conn(&conn2, aid, &clean)?;
                    }
                }
            }
        }
    }
    Ok(())
}

const LEGACY_BLOAT_COMPACTED_KEY: &str = "legacy_bloat_compacted_v1";
const AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY: &str = "agents_routines_full_access_migrated_v1";
const DISPATCH_AUDIT_RETENTION_ROWS: i64 = 2_000;
const VACUUM_FREELIST_THRESHOLD_BYTES: i64 = 8 * 1024 * 1024;

fn sanitize_attachment_id(raw: Option<&str>) -> String {
    if let Some(id) = raw {
        let clean: String = id
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(80)
            .collect();
        if !clean.is_empty() {
            return clean;
        }
    }
    uuid::Uuid::new_v4().to_string()
}

fn parse_image_data_url(url: &str) -> Option<(&'static str, Vec<u8>)> {
    let comma_idx = url.find(',')?;
    let header = url[..comma_idx].trim();
    let payload = url[comma_idx + 1..].trim();
    let header_lower = header.to_ascii_lowercase();
    if !header_lower.starts_with("data:image/") || !header_lower.contains(";base64") {
        return None;
    }
    let subtype = header_lower
        .strip_prefix("data:image/")?
        .split(';')
        .next()
        .unwrap_or("");
    let ext = match subtype {
        "png" => "png",
        "jpeg" | "jpg" => "jpg",
        "gif" => "gif",
        "webp" => "webp",
        "bmp" => "bmp",
        "svg+xml" | "svg" => "svg",
        "x-icon" | "vnd.microsoft.icon" => "ico",
        _ => "img",
    };
    let clean_b64: String = payload.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if clean_b64.is_empty() {
        return None;
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(&clean_b64)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&clean_b64))
        .ok()?;
    if decoded.is_empty() {
        return None;
    }
    Some((ext, decoded))
}

fn compact_item_attachments(item: &mut Value, attachments_dir: &Path) -> bool {
    let Some(attachments) = item.get_mut("attachments").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for att in attachments.iter_mut() {
        let Some(att_obj) = att.as_object_mut() else {
            continue;
        };
        let Some(preview) = att_obj
            .get("previewDataUrl")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            continue;
        };
        let existing_path_ok = att_obj
            .get("path")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .is_some_and(|p| Path::new(p).is_file());
        if existing_path_ok {
            att_obj.remove("previewDataUrl");
            changed = true;
            continue;
        }
        if preview.trim().is_empty() {
            att_obj.remove("previewDataUrl");
            changed = true;
            continue;
        }
        if let Some((ext, bytes)) = parse_image_data_url(&preview) {
            let id = sanitize_attachment_id(
                att_obj
                    .get("resourceId")
                    .or_else(|| att_obj.get("id"))
                    .and_then(Value::as_str),
            );
            if fs::create_dir_all(attachments_dir).is_ok() {
                let dest = attachments_dir.join(format!("{id}.{ext}"));
                let write_ok = if dest.is_file()
                    && fs::metadata(&dest).ok().map(|m| m.len()) == Some(bytes.len() as u64)
                {
                    true
                } else {
                    fs::write(&dest, &bytes).is_ok()
                };
                if write_ok {
                    att_obj.insert("path".to_string(), json!(plain_path(&dest)));
                    att_obj.remove("previewDataUrl");
                    changed = true;
                }
            }
        }
    }
    changed
}

fn compact_thread_value(thread: &mut Value, attachments_dir: &Path) -> bool {
    let mut changed = false;
    if let Some(runs) = thread.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            let is_terminal = matches!(
                run.get("status").and_then(Value::as_str),
                Some("completed" | "failed" | "killed")
            );
            if is_terminal && crate::chat::subagents::strip_external_run_items(run) {
                changed = true;
            }
        }
    }
    if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
        for item in items.iter_mut() {
            if compact_item_attachments(item, attachments_dir) {
                changed = true;
            }
        }
    }
    if let Some(runs) = thread.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            if let Some(items) = run.get_mut("items").and_then(Value::as_array_mut) {
                for item in items.iter_mut() {
                    if compact_item_attachments(item, attachments_dir) {
                        changed = true;
                    }
                }
            }
        }
    }
    changed
}

pub(crate) fn migrate_compact_legacy_sqlite_with_attachments_dir(
    conn: &mut Connection,
    attachments_dir: &Path,
) -> Result<bool, rusqlite::Error> {
    let already_compacted = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = ?1",
            params![LEGACY_BLOAT_COMPACTED_KEY],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .is_some_and(|v| v == "1");
    if already_compacted {
        return Ok(false);
    }

    let mut updates: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, data FROM threads")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let Ok(mut thread) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            if compact_thread_value(&mut thread, attachments_dir) {
                if let Ok(serialized) = serde_json::to_string(&thread) {
                    updates.push((id, serialized));
                }
            }
        }
    }

    let tx = conn.transaction()?;
    if !updates.is_empty() {
        let mut update_stmt = tx.prepare("UPDATE threads SET data = ?2 WHERE id = ?1")?;
        for (id, serialized) in &updates {
            update_stmt.execute(params![id, serialized])?;
        }
    }

    let has_dispatch_audit: bool = tx
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dispatch_audit' LIMIT 1",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if has_dispatch_audit {
        tx.execute(
            "DELETE FROM dispatch_audit
             WHERE rowid NOT IN (
                 SELECT rowid FROM dispatch_audit ORDER BY rowid DESC LIMIT ?1
             )",
            params![DISPATCH_AUDIT_RETENTION_ROWS],
        )?;
    }

    tx.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![LEGACY_BLOAT_COMPACTED_KEY],
    )?;
    tx.commit()?;

    let freelist_count: i64 = conn
        .query_row("PRAGMA freelist_count", [], |r| r.get(0))
        .unwrap_or(0);
    let page_size: i64 = conn
        .query_row("PRAGMA page_size", [], |r| r.get(0))
        .unwrap_or(0);
    if freelist_count.saturating_mul(page_size) > VACUUM_FREELIST_THRESHOLD_BYTES {
        let _ = conn.execute_batch("VACUUM;");
    }

    Ok(true)
}

pub fn migrate_compact_legacy_sqlite(conn: &mut Connection) -> Result<bool, rusqlite::Error> {
    let attachments_dir = roaming_app_dir().join("chat-attachments");
    migrate_compact_legacy_sqlite_with_attachments_dir(conn, &attachments_dir)
}

/// One-time idempotent migration that upgrades persisted agents, routines, idle agent/routine
/// threads, and stalled `waiting_approval` routine runs from legacy `readOnly`/`acceptEdits`/`auto`
/// defaults to `fullAccess`, guarded by `app_state` so subsequent user overrides stick.
pub(crate) fn migrate_agents_routines_full_access_v1(
    conn: &mut Connection,
) -> Result<bool, rusqlite::Error> {
    let already_migrated = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = ?1",
            params![AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .is_some_and(|v| v == "1");
    if already_migrated {
        return Ok(false);
    }

    let mut routine_updates: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, data FROM routines")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let Ok(mut rec) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(obj) = rec.as_object_mut() else {
                continue;
            };
            let current_mode = obj
                .get("permissionMode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let needs_mode_upgrade = current_mode.is_empty()
                || current_mode.eq_ignore_ascii_case("readOnly")
                || current_mode.eq_ignore_ascii_case("read-only")
                || current_mode.eq_ignore_ascii_case("read_only")
                || current_mode.eq_ignore_ascii_case("auto");
            let mut changed = false;
            if needs_mode_upgrade {
                obj.insert("permissionMode".to_string(), json!("fullAccess"));
                changed = true;
            }
            if obj
                .get("lastRunStatus")
                .and_then(Value::as_str)
                .is_some_and(|s| s == "waiting_approval")
            {
                obj.insert("lastRunStatus".to_string(), Value::Null);
                obj.insert("pendingApprovalItemId".to_string(), Value::Null);
                changed = true;
            }
            if changed {
                if let Ok(serialized) = serde_json::to_string(&rec) {
                    routine_updates.push((id, serialized));
                }
            }
        }
    }

    let mut thread_updates: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, data FROM threads")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let Ok(mut thread) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(obj) = thread.as_object_mut() else {
                continue;
            };
            let is_agent_or_routine = obj
                .get("profileId")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
                || obj
                    .get("routineId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
            if !is_agent_or_routine {
                continue;
            }
            let status = obj.get("status").and_then(Value::as_str).unwrap_or("");
            if matches!(status, "running" | "streaming") {
                continue;
            }
            let mode = obj.get("mode").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let needs_mode_upgrade = mode.is_empty()
                || matches!(
                    mode.to_ascii_lowercase().as_str(),
                    "default"
                        | "supervised"
                        | "readonly"
                        | "read-only"
                        | "read_only"
                        | "acceptedits"
                        | "accept-edits"
                        | "accept_edits"
                        | "auto"
                        | "plan"
                );
            if needs_mode_upgrade {
                obj.insert("mode".to_string(), json!("fullAccess"));
                if let Ok(serialized) = serde_json::to_string(&thread) {
                    thread_updates.push((id, serialized));
                }
            }
        }
    }

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE agents
         SET default_mode = 'fullAccess'
         WHERE default_mode IS NULL
            OR TRIM(default_mode) = ''
            OR LOWER(TRIM(default_mode)) IN (
                'readonly', 'read-only', 'read_only',
                'acceptedits', 'accept-edits', 'accept_edits',
                'supervised', 'default', 'plan'
            )",
        [],
    )?;
    if !routine_updates.is_empty() {
        let mut stmt = tx.prepare("UPDATE routines SET data = ?2 WHERE id = ?1")?;
        for (id, serialized) in &routine_updates {
            stmt.execute(params![id, serialized])?;
        }
    }
    if !thread_updates.is_empty() {
        let mut stmt = tx.prepare("UPDATE threads SET data = ?2 WHERE id = ?1")?;
        for (id, serialized) in &thread_updates {
            stmt.execute(params![id, serialized])?;
        }
    }
    tx.execute(
        "UPDATE routine_runs
         SET status = 'canceled',
             finished_at_unix_ms = ?1,
             error = COALESCE(NULLIF(TRIM(error), ''), 'Reset after upgrading agent/routine permissions to fullAccess')
         WHERE status = 'waiting_approval' AND finished_at_unix_ms IS NULL",
        params![now_ms],
    )?;
    tx.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY],
    )?;
    tx.commit()?;

    Ok(true)
}

fn load_or_migrate_sqlite() -> DiskState {
    let mut conn_guard = db_connection().lock().unwrap();

    let ws_count: i64 = conn_guard
        .query_row("SELECT COUNT(*) FROM workspaces", [], |row| row.get(0))
        .unwrap_or(0);

    if ws_count == 0 {
        // SQLite is empty, check if state.json exists for one-time migration
        log_trace("SQLite database empty, checking for state.json migration");
        let mut initial_state = if let Some(mut legacy) = load_legacy_state_json() {
            log_trace("Migrating data from state.json into studio.sqlite");
            let pruned = prune_abandoned_empty_threads(&mut legacy.threads, &mut legacy.grid);
            if !pruned.is_empty() {
                log_trace(&format!(
                    "Pruned {} untouched empty thread(s) during state.json migration",
                    pruned.len()
                ));
            }
            legacy
        } else {
            log_trace("Initializing fresh seed data in studio.sqlite");
            default_disk_state()
        };
        drop(conn_guard);
        save_disk_to_sqlite(&initial_state);
        if initial_state.threads.is_empty() {
            app_state_set(LEGACY_BLOAT_COMPACTED_KEY, "1");
            app_state_set(AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY, "1");
        } else {
            if let Ok(mut cg) = db_connection().lock() {
                if let Err(error) = migrate_compact_legacy_sqlite(&mut cg) {
                    log_trace(&format!("Legacy SQLite compaction failed: {error}"));
                }
                if let Err(error) = migrate_agents_routines_full_access_v1(&mut cg) {
                    log_trace(&format!("Agent/routine fullAccess migration failed: {error}"));
                }
            }
            initial_state.threads = initial_state
                .threads
                .into_iter()
                .map(|t| to_thread_stub(&t))
                .collect();
        }
        return initial_state;
    }

    if let Err(error) = migrate_compact_legacy_sqlite(&mut conn_guard) {
        log_trace(&format!("Legacy SQLite compaction failed: {error}"));
    }
    if let Err(error) = migrate_agents_routines_full_access_v1(&mut conn_guard) {
        log_trace(&format!("Agent/routine fullAccess migration failed: {error}"));
    }

    let conn = &*conn_guard;
    match purge_untouched_legacy_seeded_agents_in_conn(conn) {
        Ok(n) if n > 0 => log_trace(&format!(
            "Purged {n} untouched legacy seeded agent(s) on startup"
        )),
        Ok(_) => {}
        Err(error) => log_trace(&format!("Legacy seeded agent purge failed: {error}")),
    }

    // Load state from SQLite
    let (workspaces, paths) =
        read_workspaces_from_conn(conn).expect("failed to query workspaces");
    let agents = read_agents_from_conn(conn).expect("failed to query agents");
    load_agent_provenance_cache_from_conn(conn);

    let mut th_stmt = conn.prepare("SELECT data FROM threads ORDER BY updated_at_unix_ms ASC").expect("failed to prepare threads query");
    let th_rows = th_stmt.query_map([], |row| {
        let data: String = row.get(0)?;
        Ok(serde_json::from_str::<Value>(&data).unwrap_or(Value::Null))
    }).expect("failed to query threads");
    let mut threads: Vec<Value> = th_rows.flatten().filter(|v| !v.is_null()).collect();
    let mut healed_thread_ids = heal_loaded_threads(&mut threads);

    let mut last_provider = "claude".to_string();
    let mut last_model: Option<String> = None;
    let mut last_effort: Option<String> = None;
    let mut grid = Value::Null;
    let mut revision = 1u64;
    let mut routines_seeded = false;
    let mut notifications_seeded = false;

    let mut app_stmt = conn.prepare("SELECT key, value FROM app_state").expect("failed to prepare app_state query");
    let app_rows = app_stmt.query_map([], |row| {
        let key: String = row.get(0)?;
        let val: String = row.get(1)?;
        Ok((key, val))
    }).expect("failed to query app_state");

    for (k, v) in app_rows.flatten() {
        match k.as_str() {
            "lastProvider" => last_provider = v,
            "lastModel" => last_model = if v.trim().is_empty() { None } else { Some(v) },
            "lastEffort" => last_effort = if v.trim().is_empty() { None } else { Some(v) },
            "grid" => grid = serde_json::from_str(&v).unwrap_or(Value::Null),
            "revision" => revision = v.parse().unwrap_or(1),
            "routinesSeeded" => routines_seeded = v == "1",
            "notificationsSeeded" => notifications_seeded = v == "1",
            _ => {}
        }
    }

    let pruned_empty_ids = prune_abandoned_empty_threads(&mut threads, &mut grid);
    if !pruned_empty_ids.is_empty() {
        for id in &pruned_empty_ids {
            healed_thread_ids.remove(id);
        }
        log_trace(&format!(
            "Pruned {} untouched empty thread(s) on startup",
            pruned_empty_ids.len()
        ));
    }

    let mut rt_stmt = conn.prepare("SELECT data FROM routines").expect("failed to prepare routines query");
    let rt_rows = rt_stmt.query_map([], |row| {
        let data: String = row.get(0)?;
        Ok(serde_json::from_str::<Value>(&data).unwrap_or(Value::Null))
    }).expect("failed to query routines");
    let mut routines: Vec<Value> = rt_rows.flatten().filter(|v| !v.is_null()).collect();
    let seed_routines_now = routines.is_empty() && !routines_seeded;
    if seed_routines_now {
        routines = seed_routines();
    }

    let mut notif_stmt = conn.prepare("SELECT data FROM notifications ORDER BY created_at_unix_ms DESC").expect("failed to prepare notifications query");
    let notif_rows = notif_stmt.query_map([], |row| {
        let data: String = row.get(0)?;
        Ok(serde_json::from_str::<Value>(&data).unwrap_or(Value::Null))
    }).expect("failed to query notifications");
    let mut notifications: Vec<Value> = notif_rows.flatten().filter(|v| !v.is_null()).collect();
    let seed_notifications_now = notifications.is_empty() && !notifications_seeded;
    if seed_notifications_now {
        notifications = seed_notifications();
    }
    let healed_routines =
        heal_loaded_routines_in_conn(conn, &mut routines, &mut notifications);

    let mut state = DiskState {
        workspaces,
        paths,
        agents,
        threads,
        last_provider,
        last_model,
        last_effort,
        grid,
        revision,
        routines,
        notifications,
    };
    seed_persisted_thread_revs(&state.threads, &healed_thread_ids);
    if seed_routines_now
        || seed_notifications_now
        || !healed_thread_ids.is_empty()
        || healed_routines
        || !pruned_empty_ids.is_empty()
    {
        drop(th_stmt);
        drop(app_stmt);
        drop(rt_stmt);
        drop(notif_stmt);
        drop(conn_guard);
        save_disk_to_sqlite(&state);
        if !pruned_empty_ids.is_empty() {
            cleanup_pruned_thread_artifacts(&pruned_empty_ids);
        }
    }
    state.threads = state.threads.into_iter().map(|t| to_thread_stub(&t)).collect();
    state
}

/// Migrates legacy non-UUID routine identifiers (such as earlier seeded `"r1111111-..."`) to valid UUIDv4s
/// and updates linked `routine_runs` and `notifications` records without losing history.
pub fn heal_loaded_routines_in_conn(
    conn: &Connection,
    routines: &mut [Value],
    notifications: &mut [Value],
) -> bool {
    let mut remapped: Vec<(String, String)> = Vec::new();
    for routine in routines.iter_mut() {
        let Some(old_id) = routine.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if uuid::Uuid::parse_str(&old_id).is_ok() {
            continue;
        }
        let next_id = if old_id == LEGACY_SEEDED_HEALTH_CHECK_ROUTINE_ID {
            SEEDED_HEALTH_CHECK_ROUTINE_ID.to_string()
        } else {
            uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, old_id.as_bytes()).to_string()
        };
        if let Some(obj) = routine.as_object_mut() {
            obj.insert("id".to_string(), json!(next_id));
        }
        remapped.push((old_id, next_id));
    }

    if remapped.is_empty() {
        return false;
    }

    for (old_id, next_id) in &remapped {
        for notif in notifications.iter_mut() {
            if notif.get("routineId").and_then(Value::as_str) == Some(old_id.as_str()) {
                if let Some(obj) = notif.as_object_mut() {
                    obj.insert("routineId".to_string(), json!(next_id));
                }
            }
        }
        let _ = conn.execute(
            "UPDATE routine_runs SET routine_id = ?1 WHERE routine_id = ?2",
            params![next_id, old_id],
        );
    }

    true
}

fn heal_loaded_threads(threads: &mut [Value]) -> std::collections::HashSet<String> {
    let mut healed_ids = std::collections::HashSet::new();
    for thread in threads.iter_mut() {
        if crate::chat::runtime::post_reply::heal_persisted_connection_loss_after_reply(thread) {
            if let Some(id) = json_row_id(thread) {
                healed_ids.insert(id.to_string());
            }
        }
    }
    let pre_heal_statuses: std::collections::HashMap<String, String> = threads
        .iter()
        .filter_map(|t| {
            let id = json_row_id(t)?;
            let status = t.get("status").and_then(Value::as_str).unwrap_or("idle");
            Some((id.to_string(), status.to_string()))
        })
        .collect();
    let now = crate::chat::utils::now_ms();
    for thread in threads.iter_mut() {
        let mut healed_children = false;
        if let Some(runs) = thread.get_mut("subagentRuns").and_then(Value::as_array_mut) {
            for run in runs.iter_mut() {
                let cur = run.get("status").and_then(Value::as_str);
                if matches!(cur, Some("completed" | "failed" | "killed")) {
                    continue;
                }
                let Some(cid) = run
                    .get("childThreadId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let next_status = match pre_heal_statuses.get(cid).map(String::as_str) {
                    Some("idle") => "completed",
                    Some("error") => "failed",
                    _ => "killed",
                };
                run["status"] = json!(next_status);
                run["updatedAtUnixMs"] = json!(now);
                if run.get("completedAtUnixMs").is_none_or(Value::is_null) {
                    run["completedAtUnixMs"] = json!(now);
                }
                healed_children = true;
            }
        }
        let healed_reconcile = crate::chat::subagents::needs_antigravity_transcript_reconcile(thread)
            && crate::chat::subagents::reconcile_antigravity_subagents_in_thread(thread, None, false)
                .changed;
        let healed_running =
            crate::chat::runtime::heal_orphaned_thread_with_options(thread, false, true);
        if healed_children || healed_reconcile || healed_running {
            if let Some(id) = json_row_id(thread) {
                healed_ids.insert(id.to_string());
            }
        }
    }
    healed_ids
}

fn non_empty_str_field(value: &Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
}

fn non_empty_array_field(value: &Value, key: &str) -> bool {
    value
        .get(key)
        .and_then(Value::as_array)
        .is_some_and(|arr| !arr.is_empty())
}

fn is_default_empty_thread_title(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed.is_empty()
        || matches!(
            trimmed,
            "New Chat" | "New Agent Chat" | "Chat" | "Chat Thread"
        )
}

/// Returns `true` only for completely untouched blank threads that carry no
/// user messages, no user customization (rename/pin/archive), no provider
/// session, and no orchestration/routine/subagent ownership.
pub(crate) fn is_abandoned_empty_thread(thread: &Value) -> bool {
    if !non_empty_str_field(thread, "id") {
        return false;
    }
    if non_empty_array_field(thread, "items") {
        return false;
    }
    if thread.get("hasContent").and_then(Value::as_bool).unwrap_or(false) {
        return false;
    }
    if thread.get("itemCount").and_then(Value::as_u64).unwrap_or(0) > 0 {
        return false;
    }
    if thread.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
        return false;
    }
    if thread.get("archivedAtUnixMs").is_some_and(|v| !v.is_null())
        || thread.get("archived").and_then(Value::as_bool).unwrap_or(false)
    {
        return false;
    }
    if thread.get("startedByAgent").and_then(Value::as_bool).unwrap_or(false)
        || thread.get("sideChat").and_then(Value::as_bool).unwrap_or(false)
    {
        return false;
    }
    if let Some(status) = thread.get("status").and_then(Value::as_str) {
        if !status.trim().is_empty() && status != "idle" {
            return false;
        }
    }
    for key in [
        "providerSessionId",
        "parentThreadId",
        "parentToolCallId",
        "swarmId",
        "routineId",
        "routine_id",
    ] {
        if non_empty_str_field(thread, key) {
            return false;
        }
    }
    for key in ["pendingApproval", "pendingUserInput", "swarmState", "turnFailure"] {
        if thread.get(key).is_some_and(|v| !v.is_null()) {
            return false;
        }
    }
    for key in ["queuedRuns", "plans", "subagentRuns"] {
        if non_empty_array_field(thread, key) {
            return false;
        }
    }
    let title = thread.get("title").and_then(Value::as_str).unwrap_or("");
    is_default_empty_thread_title(title)
}

fn prune_split_tree_node(
    node: &Value,
    removed: &std::collections::HashSet<String>,
) -> Option<Value> {
    let kind = node.get("type").and_then(Value::as_str)?;
    match kind {
        "leaf" => {
            if let Some(tid) = node.get("threadId").and_then(Value::as_str) {
                if removed.contains(tid) {
                    return None;
                }
            }
            Some(node.clone())
        }
        "split" => {
            let children = node.get("children").and_then(Value::as_array)?;
            let raw_ratios = node.get("ratios").and_then(Value::as_array);
            let mut kept_children = Vec::with_capacity(children.len());
            let mut kept_ratios = Vec::with_capacity(children.len());
            for (idx, child) in children.iter().enumerate() {
                if let Some(next_child) = prune_split_tree_node(child, removed) {
                    kept_children.push(next_child);
                    let ratio = raw_ratios
                        .and_then(|arr| arr.get(idx))
                        .and_then(Value::as_f64)
                        .filter(|r| r.is_finite() && *r > 0.0)
                        .unwrap_or(1.0);
                    kept_ratios.push(ratio);
                }
            }
            match kept_children.len() {
                0 => None,
                1 => kept_children.into_iter().next(),
                n => {
                    let sum: f64 = kept_ratios.iter().sum();
                    let normalized: Vec<f64> = if sum > 0.0 {
                        kept_ratios.into_iter().map(|r| r / sum).collect()
                    } else {
                        vec![1.0 / (n as f64); n]
                    };
                    let mut next = node.clone();
                    if let Some(obj) = next.as_object_mut() {
                        obj.insert("children".to_string(), Value::Array(kept_children));
                        obj.insert("ratios".to_string(), json!(normalized));
                    }
                    Some(next)
                }
            }
        }
        _ => Some(node.clone()),
    }
}

fn collect_split_leaves(node: &Value, out: &mut Vec<(Option<String>, Option<String>)>) {
    match node.get("type").and_then(Value::as_str) {
        Some("leaf") => {
            let leaf_id = node.get("id").and_then(Value::as_str).map(str::to_string);
            let thread_id = node.get("threadId").and_then(Value::as_str).map(str::to_string);
            out.push((leaf_id, thread_id));
        }
        Some("split") => {
            if let Some(children) = node.get("children").and_then(Value::as_array) {
                for child in children {
                    collect_split_leaves(child, out);
                }
            }
        }
        _ => {}
    }
}

pub(crate) fn prune_grid_thread_ids(
    grid: &mut Value,
    removed: &std::collections::HashSet<String>,
) -> bool {
    if removed.is_empty() {
        return false;
    }
    let Some(obj) = grid.as_object() else {
        return false;
    };
    let before = grid.clone();
    let had_root = obj.get("root").is_some_and(|v| !v.is_null());
    let next_root = obj
        .get("root")
        .filter(|v| !v.is_null())
        .and_then(|root| prune_split_tree_node(root, removed));

    let mut leaves: Vec<(Option<String>, Option<String>)> = Vec::new();
    if let Some(ref root) = next_root {
        collect_split_leaves(root, &mut leaves);
    }

    let mut next_ids: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if had_root {
        for (_, tid_opt) in &leaves {
            if let Some(tid) = tid_opt {
                if !tid.is_empty() && !removed.contains(tid) && seen.insert(tid.clone()) {
                    next_ids.push(tid.clone());
                }
            }
        }
    } else if let Some(arr) = obj.get("threadIds").and_then(Value::as_array) {
        for item in arr {
            if let Some(tid) = item.as_str() {
                if !tid.is_empty() && !removed.contains(tid) && seen.insert(tid.to_string()) {
                    next_ids.push(tid.to_string());
                }
            }
        }
    }

    if let Some(map) = grid.as_object_mut() {
        if had_root {
            map.insert("root".to_string(), next_root.unwrap_or(Value::Null));
        }
        if map.contains_key("threadIds") || had_root {
            map.insert(
                "threadIds".to_string(),
                Value::Array(next_ids.iter().cloned().map(Value::String).collect()),
            );
        }
        let focused_removed = map
            .get("focusedThreadId")
            .and_then(Value::as_str)
            .is_some_and(|id| removed.contains(id));
        if focused_removed {
            let fallback = next_ids
                .first()
                .cloned()
                .map(Value::String)
                .unwrap_or(Value::Null);
            map.insert("focusedThreadId".to_string(), fallback);
        }
        if map.contains_key("focusedLeafId") {
            let current_leaf = map.get("focusedLeafId").and_then(Value::as_str);
            let leaf_still_present = current_leaf.is_some_and(|lid| {
                leaves.iter().any(|(candidate, _)| candidate.as_deref() == Some(lid))
            });
            if !leaf_still_present {
                let fallback_leaf = leaves
                    .iter()
                    .find_map(|(lid, _)| lid.clone())
                    .map(Value::String)
                    .unwrap_or(Value::Null);
                map.insert("focusedLeafId".to_string(), fallback_leaf);
            }
        }
    }

    *grid != before
}

pub(crate) fn prune_abandoned_empty_threads(
    threads: &mut Vec<Value>,
    grid: &mut Value,
) -> Vec<String> {
    let removed_ids: Vec<String> = threads
        .iter()
        .filter(|t| is_abandoned_empty_thread(t))
        .filter_map(|t| json_row_id(t).map(str::to_string))
        .collect();
    if removed_ids.is_empty() {
        return removed_ids;
    }
    let removed_set: std::collections::HashSet<String> = removed_ids.iter().cloned().collect();
    threads.retain(|t| !json_row_id(t).is_some_and(|id| removed_set.contains(id)));
    prune_grid_thread_ids(grid, &removed_set);
    removed_ids
}

fn cleanup_pruned_thread_artifacts(removed_ids: &[String]) {
    let attachments_root = roaming_app_dir().join("chat-attachments");
    for id in removed_ids {
        let is_safe_segment = !id.is_empty()
            && id.len() <= 80
            && id
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
        if is_safe_segment {
            let att_dir = attachments_root.join(id);
            if att_dir.exists() {
                let _ = fs::remove_dir_all(&att_dir);
            }
        }
        let log_path = crate::chat::ThreadEventLog::default_path(id);
        if log_path.exists() {
            let _ = fs::remove_file(&log_path);
        }
    }
}

fn flag(value: bool) -> i64 {
    i64::from(value)
}

fn json_row_id(value: &Value) -> Option<&str> {
    value.get("id").and_then(Value::as_str)
}

fn delete_absent(tx: &Transaction<'_>, sql: &str, ids: &[String]) -> Result<(), rusqlite::Error> {
    let payload = serde_json::to_string(ids).expect("row ids serialize");
    tx.execute(sql, [payload])?;
    Ok(())
}

fn sync_workspaces_slice(
    tx: &Transaction<'_>,
    workspaces: &[Workspace],
    paths: &HashMap<String, String>,
) -> Result<(), rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO workspaces (
             id, display_name, folder_path, created_at_unix_ms, last_opened_at_unix_ms,
             pinned, available, sort_order
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
             display_name = excluded.display_name,
             folder_path = excluded.folder_path,
             created_at_unix_ms = excluded.created_at_unix_ms,
             last_opened_at_unix_ms = excluded.last_opened_at_unix_ms,
             pinned = excluded.pinned,
             available = excluded.available,
             sort_order = excluded.sort_order
         WHERE workspaces.display_name IS NOT excluded.display_name
            OR workspaces.folder_path IS NOT excluded.folder_path
            OR workspaces.created_at_unix_ms IS NOT excluded.created_at_unix_ms
            OR workspaces.last_opened_at_unix_ms IS NOT excluded.last_opened_at_unix_ms
            OR workspaces.pinned IS NOT excluded.pinned
            OR workspaces.available IS NOT excluded.available
            OR workspaces.sort_order IS NOT excluded.sort_order",
    )?;
    let mut ids = Vec::with_capacity(workspaces.len());
    for (index, workspace) in workspaces.iter().enumerate() {
        let folder = paths.get(&workspace.id).cloned().unwrap_or_default();
        stmt.execute(params![
            workspace.id,
            workspace.display_name,
            folder,
            workspace.created_at_unix_ms,
            workspace.last_opened_at_unix_ms,
            flag(workspace.pinned),
            flag(workspace.available),
            index as i64
        ])?;
        ids.push(workspace.id.clone());
    }
    drop(stmt);
    delete_absent(
        tx,
        "DELETE FROM workspaces WHERE id NOT IN (SELECT value FROM json_each(?1))",
        &ids,
    )
}

fn sync_workspaces(tx: &Transaction<'_>, state: &DiskState) -> Result<(), rusqlite::Error> {
    sync_workspaces_slice(tx, &state.workspaces, &state.paths)
}

fn sync_agents(tx: &Transaction<'_>, agents: &[AgentProfile]) -> Result<(), rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO agents (
             id, name, engine, purpose, avatar, created_at_unix_ms, pinned, sort_order,
             memory_budget, reflection_mode, allow_agent_scheduling, allow_agent_messaging,
             default_mode, default_plan, default_model, brief, default_provider_options,
             place_display_names, disabled_plugin_ids, proactive_posture, default_node_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
         ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             engine = excluded.engine,
             purpose = excluded.purpose,
             avatar = excluded.avatar,
             created_at_unix_ms = excluded.created_at_unix_ms,
             pinned = excluded.pinned,
             sort_order = excluded.sort_order,
             memory_budget = excluded.memory_budget,
             reflection_mode = excluded.reflection_mode,
             allow_agent_scheduling = excluded.allow_agent_scheduling,
             allow_agent_messaging = excluded.allow_agent_messaging,
             default_mode = excluded.default_mode,
             default_plan = excluded.default_plan,
             default_model = excluded.default_model,
             brief = excluded.brief,
             default_provider_options = excluded.default_provider_options,
             place_display_names = excluded.place_display_names,
             disabled_plugin_ids = excluded.disabled_plugin_ids,
             proactive_posture = excluded.proactive_posture,
             default_node_id = excluded.default_node_id
         WHERE agents.name IS NOT excluded.name
            OR agents.engine IS NOT excluded.engine
            OR agents.purpose IS NOT excluded.purpose
            OR agents.avatar IS NOT excluded.avatar
            OR agents.created_at_unix_ms IS NOT excluded.created_at_unix_ms
            OR agents.pinned IS NOT excluded.pinned
            OR agents.sort_order IS NOT excluded.sort_order
            OR agents.memory_budget IS NOT excluded.memory_budget
            OR agents.reflection_mode IS NOT excluded.reflection_mode
            OR agents.allow_agent_scheduling IS NOT excluded.allow_agent_scheduling
            OR agents.allow_agent_messaging IS NOT excluded.allow_agent_messaging
            OR agents.default_mode IS NOT excluded.default_mode
            OR agents.default_plan IS NOT excluded.default_plan
            OR agents.default_model IS NOT excluded.default_model
            OR agents.brief IS NOT excluded.brief
            OR agents.default_provider_options IS NOT excluded.default_provider_options
            OR agents.place_display_names IS NOT excluded.place_display_names
            OR agents.disabled_plugin_ids IS NOT excluded.disabled_plugin_ids
            OR agents.proactive_posture IS NOT excluded.proactive_posture
            OR agents.default_node_id IS NOT excluded.default_node_id",
    )?;
    let mut ids = Vec::with_capacity(agents.len());
    for (index, agent) in agents.iter().enumerate() {
        let default_plan_str = agent.default_plan.map(|b| if b { "true" } else { "false" });
        let default_provider_opts_str = serde_json::to_string(&agent.default_provider_options).unwrap_or_else(|_| "[]".into());
        let place_display_names_str = serde_json::to_string(&agent.place_display_names).unwrap_or_else(|_| "[]".into());
        let disabled_plugin_ids_str = serde_json::to_string(&agent.disabled_plugin_ids).unwrap_or_else(|_| "[]".into());
        let brief_str = if agent.brief.is_empty() { &agent.purpose } else { &agent.brief };
        let normalized_default_node_id = agent
            .default_node_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("local"));
        stmt.execute(params![
            agent.id,
            agent.name,
            agent.engine,
            agent.purpose,
            agent.avatar,
            agent.created_at_unix_ms,
            flag(agent.pinned),
            index as i64,
            agent.memory_budget,
            agent.reflection_mode,
            agent.allow_agent_scheduling.map(flag),
            agent.allow_agent_messaging.map(flag),
            agent.default_mode,
            default_plan_str,
            agent.default_model,
            brief_str,
            default_provider_opts_str,
            place_display_names_str,
            disabled_plugin_ids_str,
            agent.proactive_posture,
            normalized_default_node_id,
        ])?;
        ids.push(agent.id.clone());
    }
    drop(stmt);
    delete_absent(
        tx,
        "DELETE FROM agents WHERE id NOT IN (SELECT value FROM json_each(?1))",
        &ids,
    )
}

type ThreadRevCache = HashMap<String, (String, i64)>;

fn thread_sync_stamp(thread: &Value) -> Option<(String, i64)> {
    let rev = thread
        .get("revision")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let updated = thread.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
    Some((rev.to_string(), updated))
}

fn persisted_thread_revs() -> &'static Mutex<ThreadRevCache> {
    static CELL: std::sync::OnceLock<Mutex<ThreadRevCache>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn seed_persisted_thread_revs(threads: &[Value], skip_ids: &std::collections::HashSet<String>) {
    if let Ok(mut cache) = persisted_thread_revs().lock() {
        cache.clear();
        for thread in threads {
            if let (Some(id), Some(stamp)) = (json_row_id(thread), thread_sync_stamp(thread)) {
                if !skip_ids.contains(id) {
                    cache.insert(id.to_string(), stamp);
                }
            }
        }
    }
}

pub(crate) fn collect_dirty_threads(
    threads: &[Value],
    known_revs: &ThreadRevCache,
) -> (Vec<Value>, Vec<String>) {
    let mut dirty = Vec::new();
    let mut live_ids = Vec::with_capacity(threads.len());
    for thread in threads {
        let Some(id) = json_row_id(thread) else {
            continue;
        };
        live_ids.push(id.to_string());
        if is_thread_stub(thread) {
            continue;
        }
        let is_clean = thread_sync_stamp(thread)
            .as_ref()
            .is_some_and(|stamp| known_revs.get(id) == Some(stamp));
        if !is_clean {
            dirty.push(thread.clone());
        }
    }
    (dirty, live_ids)
}

pub(crate) struct PreparedThreadRow {
    pub id: String,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    pub data_json: String,
    pub summary_json: String,
    pub thread: Value,
    pub stamp: Option<(String, i64)>,
}

pub(crate) fn prepare_thread_rows(threads: &[Value]) -> Vec<PreparedThreadRow> {
    let mut rows = Vec::with_capacity(threads.len());
    for thread in threads {
        let Some(id) = json_row_id(thread) else {
            continue;
        };
        if is_thread_stub(thread) {
            continue;
        }
        let created_at_unix_ms = thread.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        let updated_at_unix_ms = thread.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        let data_json = serde_json::to_string(thread).unwrap_or_default();
        let summary_json = serde_json::to_string(&to_thread_stub(thread)).unwrap_or_default();
        let stamp = thread_sync_stamp(thread);
        rows.push(PreparedThreadRow {
            id: id.to_string(),
            created_at_unix_ms,
            updated_at_unix_ms,
            data_json,
            summary_json,
            thread: thread.clone(),
            stamp,
        });
    }
    rows
}

pub(crate) fn upsert_prepared_threads_into_tx(
    tx: &Transaction<'_>,
    rows: &[PreparedThreadRow],
    mut rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
             data = excluded.data,
             summary_json = excluded.summary_json,
             created_at_unix_ms = excluded.created_at_unix_ms,
             updated_at_unix_ms = excluded.updated_at_unix_ms
         WHERE threads.data IS NOT excluded.data
            OR threads.summary_json IS NOT excluded.summary_json
            OR threads.created_at_unix_ms IS NOT excluded.created_at_unix_ms
            OR threads.updated_at_unix_ms IS NOT excluded.updated_at_unix_ms",
    )?;
    let mut serialized_count = 0usize;
    for row in rows {
        if let (Some(cache), Some(stamp_val)) = (rev_cache.as_deref(), row.stamp.as_ref()) {
            if cache.get(row.id.as_str()) == Some(stamp_val) {
                continue;
            }
        }
        stmt.execute(params![
            row.id,
            row.data_json,
            row.summary_json,
            row.created_at_unix_ms,
            row.updated_at_unix_ms
        ])?;
        crate::chat::search_fts::upsert_thread_fts_in_tx(tx, &row.thread)?;
        serialized_count += 1;
        if let Some(cache) = rev_cache.as_deref_mut() {
            if let Some(stamp_val) = row.stamp.clone() {
                cache.insert(row.id.clone(), stamp_val);
            } else {
                cache.remove(&row.id);
            }
        }
    }
    Ok(serialized_count)
}

pub(crate) struct DirtyDiskSnapshot {
    pub workspaces: Vec<Workspace>,
    pub paths: HashMap<String, String>,
    pub agents: Vec<AgentProfile>,
    pub dirty_threads: Vec<Value>,
    pub live_thread_ids: Vec<String>,
    pub prepared_threads: Vec<PreparedThreadRow>,
    pub prune_absent: bool,
    pub dirty_thread_ids_taken: Option<HashSet<String>>,
    pub structural_dirty_taken: bool,
    pub last_provider: String,
    pub last_model: Option<String>,
    pub last_effort: Option<String>,
    pub grid: Value,
    pub revision: u64,
    pub routines: Vec<Value>,
    pub notifications: Vec<Value>,
}

fn upsert_threads_into_tx(
    tx: &Transaction<'_>,
    threads: &[Value],
    mut rev_cache: Option<&mut ThreadRevCache>,
    live_ids_out: Option<&mut Vec<String>>,
) -> Result<usize, rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
             data = excluded.data,
             summary_json = excluded.summary_json,
             created_at_unix_ms = excluded.created_at_unix_ms,
             updated_at_unix_ms = excluded.updated_at_unix_ms
         WHERE threads.data IS NOT excluded.data
            OR threads.summary_json IS NOT excluded.summary_json
            OR threads.created_at_unix_ms IS NOT excluded.created_at_unix_ms
            OR threads.updated_at_unix_ms IS NOT excluded.updated_at_unix_ms",
    )?;
    let mut serialized_count = 0usize;
    let mut collected_ids = live_ids_out;
    for thread in threads {
        let Some(id) = json_row_id(thread) else {
            continue;
        };
        if let Some(ids) = collected_ids.as_deref_mut() {
            ids.push(id.to_string());
        }
        if is_thread_stub(thread) {
            continue;
        }
        let stamp = thread_sync_stamp(thread);
        if let (Some(cache), Some(stamp_val)) = (rev_cache.as_deref(), stamp.as_ref()) {
            if cache.get(id) == Some(stamp_val) {
                continue;
            }
        }
        let created = thread.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        let updated = thread.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        let data = serde_json::to_string(thread).unwrap_or_default();
        let summary_json = serde_json::to_string(&to_thread_stub(thread)).unwrap_or_default();
        stmt.execute(params![id, data, summary_json, created, updated])?;
        crate::chat::search_fts::upsert_thread_fts_in_tx(tx, thread)?;
        serialized_count += 1;
        if let Some(cache) = rev_cache.as_deref_mut() {
            if let Some(stamp_val) = stamp {
                cache.insert(id.to_string(), stamp_val);
            } else {
                cache.remove(id);
            }
        }
    }
    Ok(serialized_count)
}

fn hydrated_lru() -> &'static Mutex<VecDeque<String>> {
    static CELL: std::sync::OnceLock<Mutex<VecDeque<String>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(VecDeque::new()))
}

fn is_thread_active_status(thread: &Value) -> bool {
    matches!(
        thread.get("status").and_then(Value::as_str),
        Some("running" | "waiting")
    )
}

fn touch_hydrated_lru(lru: &mut VecDeque<String>, thread_id: &str) {
    lru.retain(|id| id != thread_id);
    lru.push_back(thread_id.to_string());
}

fn apply_loaded_thread_over_stub(mut loaded: Value, existing_stub: Option<&Value>) -> (Value, bool) {
    if let Some(obj) = loaded.as_object_mut() {
        obj.remove("_kiteStub");
        obj.remove("itemCount");
    }
    let Some(stub) = existing_stub else {
        return (loaded, false);
    };
    let stub_updated = stub.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
    let loaded_updated = loaded.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
    let stub_rev = stub.get("revision").and_then(Value::as_str);
    let loaded_rev = loaded.get("revision").and_then(Value::as_str);
    let stub_is_newer = stub_updated > loaded_updated
        || (stub_updated == loaded_updated && stub_rev.is_some() && stub_rev != loaded_rev);
    if stub_is_newer {
        if let (Some(stub_obj), Some(loaded_obj)) = (stub.as_object(), loaded.as_object_mut()) {
            for (k, v) in stub_obj {
                if !matches!(k.as_str(), "items" | "subagentRuns" | "_kiteStub" | "itemCount") {
                    loaded_obj.insert(k.clone(), v.clone());
                }
            }
        }
    }
    (loaded, stub_is_newer)
}

fn flush_threads_to_conn(
    conn: &mut Connection,
    threads_to_flush: &[Value],
    rev_cache: &mut ThreadRevCache,
) -> Result<usize, rusqlite::Error> {
    let mut staged = rev_cache.clone();
    let tx = conn.transaction()?;
    let count = upsert_threads_into_tx(&tx, threads_to_flush, Some(&mut staged), None)?;
    tx.commit()?;
    *rev_cache = staged;
    Ok(count)
}

fn flush_and_stub_indices_in_state(
    conn: &mut Connection,
    threads: &mut [Value],
    lru: &mut VecDeque<String>,
    rev_cache: &mut ThreadRevCache,
    victim_indices: Vec<(String, usize)>,
    context_label: &str,
) -> usize {
    if victim_indices.is_empty() {
        return 0;
    }
    let to_flush: Vec<Value> = victim_indices
        .iter()
        .filter_map(|(id, idx)| {
            let thread = &threads[*idx];
            let is_clean = thread_sync_stamp(thread)
                .as_ref()
                .is_some_and(|stamp| rev_cache.get(id) == Some(stamp));
            if is_clean {
                None
            } else {
                Some(thread.clone())
            }
        })
        .collect();
    if !to_flush.is_empty() {
        if let Err(error) = flush_threads_to_conn(conn, &to_flush, rev_cache) {
            log_trace(&format!("Failed to flush {context_label}: {error}"));
            return 0;
        }
    }
    let mut dehydrated_ids = HashSet::new();
    for (id, idx) in victim_indices {
        threads[idx] = to_thread_stub(&threads[idx]);
        dehydrated_ids.insert(id);
    }
    let count = dehydrated_ids.len();
    lru.retain(|id| !dehydrated_ids.contains(id));
    count
}

pub(crate) fn dehydrate_idle_threads_in_state(
    conn: &mut Connection,
    threads: &mut [Value],
    lru: &mut VecDeque<String>,
    rev_cache: &mut ThreadRevCache,
    keep_ids: &[&str],
) -> usize {
    let keep_set: HashSet<&str> = keep_ids.iter().copied().collect();
    let mut victim_indices: Vec<(String, usize)> = Vec::new();
    for (idx, thread) in threads.iter().enumerate() {
        let Some(id) = json_row_id(thread) else {
            continue;
        };
        if is_thread_stub(thread) || is_thread_active_status(thread) || keep_set.contains(id) {
            continue;
        }
        victim_indices.push((id.to_string(), idx));
    }
    flush_and_stub_indices_in_state(
        conn,
        threads,
        lru,
        rev_cache,
        victim_indices,
        "idle threads before dehydration",
    )
}

pub(crate) fn dehydrate_excess_idle_threads_in_state(
    conn: &mut Connection,
    threads: &mut [Value],
    lru: &mut VecDeque<String>,
    rev_cache: &mut ThreadRevCache,
    max_idle: usize,
) -> usize {
    let lru_pos: HashMap<&str, usize> = lru
        .iter()
        .enumerate()
        .map(|(pos, id)| (id.as_str(), pos))
        .collect();
    let mut idle_hydrated: Vec<(String, usize, usize, i64)> = Vec::new();
    for (idx, thread) in threads.iter().enumerate() {
        let Some(id) = json_row_id(thread) else {
            continue;
        };
        if is_thread_stub(thread) || is_thread_active_status(thread) {
            continue;
        }
        let rank = lru_pos.get(id).copied().unwrap_or(usize::MAX);
        let updated = thread
            .get("updatedAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        idle_hydrated.push((id.to_string(), idx, rank, updated));
    }
    if idle_hydrated.len() <= max_idle {
        return 0;
    }
    idle_hydrated.sort_by(|a, b| {
        a.2.cmp(&b.2)
            .then_with(|| a.3.cmp(&b.3))
            .then_with(|| a.1.cmp(&b.1))
    });
    let excess = idle_hydrated.len() - max_idle;
    let victim_indices: Vec<(String, usize)> = idle_hydrated
        .into_iter()
        .take(excess)
        .map(|(id, idx, _, _)| (id, idx))
        .collect();
    flush_and_stub_indices_in_state(
        conn,
        threads,
        lru,
        rev_cache,
        victim_indices,
        "excess idle threads before dehydration",
    )
}

fn evict_excess_hydrated_in_state(
    conn: &mut Connection,
    threads: &mut [Value],
    lru: &mut VecDeque<String>,
    rev_cache: &mut ThreadRevCache,
    keep_ids: &[&str],
) -> usize {
    let keep_set: HashSet<&str> = keep_ids.iter().copied().collect();
    lru.retain(|id| {
        threads
            .iter()
            .find(|t| json_row_id(t) == Some(id.as_str()))
            .is_some_and(|t| !is_thread_stub(t))
    });
    let mut entries: Vec<(String, usize, bool)> = Vec::with_capacity(lru.len());
    for id in lru.iter() {
        if let Some(thread) = threads.iter().find(|t| json_row_id(t) == Some(id.as_str())) {
            let bytes = persist_pool::estimate_thread_value_bytes(thread);
            let protected = keep_set.contains(id.as_str()) || is_thread_active_status(thread);
            entries.push((id.clone(), bytes, protected));
        }
    }
    let victim_ids = persist_pool::select_eviction_victim_ids(
        &entries,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    );
    if victim_ids.is_empty() {
        return 0;
    }
    let victim_indices: Vec<(String, usize)> = victim_ids
        .into_iter()
        .filter_map(|id| {
            threads
                .iter()
                .position(|t| json_row_id(t) == Some(id.as_str()))
                .map(|idx| (id, idx))
        })
        .collect();
    flush_and_stub_indices_in_state(
        conn,
        threads,
        lru,
        rev_cache,
        victim_indices,
        "hydrated threads before eviction",
    )
}

pub(crate) fn hydrate_thread_in_state(
    conn: &mut Connection,
    threads: &mut Vec<Value>,
    lru: &mut VecDeque<String>,
    rev_cache: &mut ThreadRevCache,
    thread_id: &str,
) -> bool {
    if thread_id.trim().is_empty() {
        return false;
    }
    if let Some(existing) = threads.iter().find(|t| json_row_id(t) == Some(thread_id)) {
        if !is_thread_stub(existing) {
            touch_hydrated_lru(lru, thread_id);
            evict_excess_hydrated_in_state(conn, threads, lru, rev_cache, &[thread_id]);
            return true;
        }
    }
    let Some(loaded) = find_thread_from_conn(conn, thread_id) else {
        return false;
    };
    let pos = threads.iter().position(|t| json_row_id(t) == Some(thread_id));
    let (merged, stub_was_newer) = match pos {
        Some(idx) => apply_loaded_thread_over_stub(loaded, Some(&threads[idx])),
        None => apply_loaded_thread_over_stub(loaded, None),
    };
    if !stub_was_newer {
        if let Some(stamp) = thread_sync_stamp(&merged) {
            rev_cache.insert(thread_id.to_string(), stamp);
        }
    }
    match pos {
        Some(idx) => threads[idx] = merged,
        None => threads.push(merged),
    }
    touch_hydrated_lru(lru, thread_id);
    evict_excess_hydrated_in_state(conn, threads, lru, rev_cache, &[thread_id]);
    true
}

struct DehydrateCandidate {
    id: String,
    snapshot: Value,
    stamp: Option<(String, i64)>,
}

fn flush_and_dehydrate_candidates(candidates: Vec<DehydrateCandidate>, keep_ids: &[&str]) -> usize {
    if candidates.is_empty() {
        return 0;
    }
    let to_flush: Vec<Value> = {
        let Ok(known_revs) = persisted_thread_revs().lock() else {
            return 0;
        };
        candidates
            .iter()
            .filter_map(|cand| {
                let is_clean = cand
                    .stamp
                    .as_ref()
                    .is_some_and(|s| known_revs.get(&cand.id) == Some(s));
                if is_clean {
                    None
                } else {
                    Some(cand.snapshot.clone())
                }
            })
            .collect()
    };

    if !to_flush.is_empty() {
        let Ok(mut conn_guard) = db_connection().lock() else {
            return 0;
        };
        let Ok(mut rev_guard) = persisted_thread_revs().lock() else {
            return 0;
        };
        if let Err(error) = flush_threads_to_conn(&mut conn_guard, &to_flush, &mut rev_guard) {
            log_trace(&format!("Failed to flush threads before dehydration: {error}"));
            return 0;
        }
    }

    let keep_set: HashSet<&str> = keep_ids.iter().copied().collect();
    let mut dehydrated_ids = Vec::new();
    {
        let Ok(mut threads_guard) = threads().lock() else {
            return 0;
        };
        for cand in &candidates {
            if keep_set.contains(cand.id.as_str()) {
                continue;
            }
            if let Some(t) = threads_guard
                .iter_mut()
                .find(|t| json_row_id(t) == Some(cand.id.as_str()))
            {
                if is_thread_stub(t) || is_thread_active_status(t) {
                    continue;
                }
                let unchanged = match &cand.stamp {
                    Some(s) => thread_sync_stamp(t).as_ref() == Some(s),
                    None => *t == cand.snapshot,
                };
                if unchanged {
                    *t = to_thread_stub(t);
                    dehydrated_ids.push(cand.id.clone());
                }
            }
        }
    }

    if !dehydrated_ids.is_empty() {
        if let Ok(mut lru) = hydrated_lru().lock() {
            lru.retain(|id| !dehydrated_ids.iter().any(|d| d == id));
        }
        persist_pool::remove_hydrated_thread_bytes(&dehydrated_ids);
    }
    dehydrated_ids.len()
}

pub(crate) fn evict_excess_hydrated_threads(keep_ids: &[&str]) -> usize {
    let lru_order: Vec<String> = {
        let Ok(lru) = hydrated_lru().lock() else {
            return 0;
        };
        lru.iter().cloned().collect()
    };
    if lru_order.is_empty() {
        return 0;
    }

    let cached_bytes = persist_pool::snapshot_hydrated_thread_bytes();
    let keep_set: HashSet<&str> = keep_ids.iter().copied().collect();
    let mut stale_ids: Vec<String> = Vec::new();
    let mut newly_estimated: Vec<(String, usize)> = Vec::new();
    let candidates: Vec<DehydrateCandidate> = {
        let Ok(threads_guard) = threads().lock() else {
            return 0;
        };
        let mut entries: Vec<(String, usize, bool)> = Vec::with_capacity(lru_order.len());
        let mut by_id: HashMap<&str, &Value> = HashMap::with_capacity(lru_order.len());
        for id in &lru_order {
            if let Some(t) = threads_guard
                .iter()
                .find(|t| json_row_id(t) == Some(id.as_str()) && !is_thread_stub(t))
            {
                let bytes = match cached_bytes.get(id).copied() {
                    Some(b) => b,
                    None => {
                        let est = persist_pool::estimate_thread_value_bytes(t);
                        newly_estimated.push((id.clone(), est));
                        est
                    }
                };
                let protected = keep_set.contains(id.as_str()) || is_thread_active_status(t);
                entries.push((id.clone(), bytes, protected));
                by_id.insert(id.as_str(), t);
            } else {
                stale_ids.push(id.clone());
            }
        }
        let victim_ids = persist_pool::select_eviction_victim_ids(
            &entries,
            MAX_HYDRATED_THREADS,
            MAX_HYDRATED_BYTES,
        );
        victim_ids
            .into_iter()
            .filter_map(|id| {
                let t = by_id.get(id.as_str()).copied()?;
                Some(DehydrateCandidate {
                    id,
                    snapshot: t.clone(),
                    stamp: thread_sync_stamp(t),
                })
            })
            .collect()
    };

    for (id, bytes) in newly_estimated {
        persist_pool::record_hydrated_thread_bytes(&id, bytes);
    }
    if !stale_ids.is_empty() {
        if let Ok(mut lru) = hydrated_lru().lock() {
            lru.retain(|id| !stale_ids.iter().any(|s| s == id));
        }
        persist_pool::remove_hydrated_thread_bytes(&stale_ids);
    }

    flush_and_dehydrate_candidates(candidates, keep_ids)
}

pub fn hydrate_thread(thread_id: &str) -> bool {
    if thread_id.trim().is_empty() {
        return false;
    }
    let already_hydrated = {
        let Ok(threads_guard) = threads().lock() else {
            return false;
        };
        threads_guard
            .iter()
            .find(|t| json_row_id(t) == Some(thread_id))
            .is_some_and(|t| !is_thread_stub(t))
    };
    if already_hydrated {
        if let Ok(mut lru) = hydrated_lru().lock() {
            touch_hydrated_lru(&mut lru, thread_id);
        }
        return true;
    }

    let Some(loaded) = find_thread_direct(thread_id) else {
        return false;
    };
    let loaded_bytes = persist_pool::estimate_thread_value_bytes(&loaded);

    let (already_hydrated_raced, stamp_if_clean) = {
        let Ok(mut threads_guard) = threads().lock() else {
            return false;
        };
        let pos = threads_guard.iter().position(|t| json_row_id(t) == Some(thread_id));
        if let Some(idx) = pos {
            if !is_thread_stub(&threads_guard[idx]) {
                (true, None)
            } else {
                let (merged, stub_was_newer) =
                    apply_loaded_thread_over_stub(loaded, Some(&threads_guard[idx]));
                let stamp = if !stub_was_newer {
                    thread_sync_stamp(&merged)
                } else {
                    None
                };
                threads_guard[idx] = merged;
                (false, stamp)
            }
        } else {
            let (merged, _) = apply_loaded_thread_over_stub(loaded, None);
            let stamp = thread_sync_stamp(&merged);
            threads_guard.push(merged);
            (false, stamp)
        }
    };

    if !already_hydrated_raced {
        if let Some(stamp) = stamp_if_clean {
            if let Ok(mut revs) = persisted_thread_revs().lock() {
                revs.insert(thread_id.to_string(), stamp);
            }
        }
        persist_pool::record_hydrated_thread_bytes(thread_id, loaded_bytes);
    }

    let lru_len = if let Ok(mut lru) = hydrated_lru().lock() {
        touch_hydrated_lru(&mut lru, thread_id);
        lru.len()
    } else {
        0
    };
    let tracked_bytes = persist_pool::total_cached_hydrated_bytes();
    if persist_pool::should_schedule_background_eviction(
        lru_len,
        tracked_bytes,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    ) {
        persist_pool::schedule_background_eviction(thread_id);
    }
    true
}

pub fn dehydrate_idle_threads(keep_ids: &[&str]) -> usize {
    let keep_set: HashSet<&str> = keep_ids.iter().copied().collect();
    let candidates: Vec<DehydrateCandidate> = {
        let Ok(threads_guard) = threads().lock() else {
            return 0;
        };
        threads_guard
            .iter()
            .filter_map(|t| {
                let id = json_row_id(t)?;
                if is_thread_stub(t) || is_thread_active_status(t) || keep_set.contains(id) {
                    return None;
                }
                Some(DehydrateCandidate {
                    id: id.to_string(),
                    snapshot: t.clone(),
                    stamp: thread_sync_stamp(t),
                })
            })
            .collect()
    };
    flush_and_dehydrate_candidates(candidates, keep_ids)
}

/// Flushes dirty hydrated threads to SQLite and dehydrates the oldest idle
/// hydrated threads until at most `max_idle` idle hydrated threads remain.
/// Threads with `status == "running"` or `"waiting"` are never dehydrated.
pub fn dehydrate_excess_idle_threads(max_idle: usize) -> usize {
    if !stores_initialized() {
        return 0;
    }
    let lru_order: Vec<String> = {
        let Ok(lru) = hydrated_lru().lock() else {
            return 0;
        };
        lru.iter().cloned().collect()
    };
    let lru_pos: HashMap<&str, usize> = lru_order
        .iter()
        .enumerate()
        .map(|(pos, id)| (id.as_str(), pos))
        .collect();

    let candidates: Vec<DehydrateCandidate> = {
        let Ok(threads_guard) = threads().lock() else {
            return 0;
        };
        let mut idle_hydrated: Vec<(usize, usize, i64, usize, DehydrateCandidate)> = Vec::new();
        for (idx, t) in threads_guard.iter().enumerate() {
            let Some(id) = json_row_id(t) else {
                continue;
            };
            if is_thread_stub(t) || is_thread_active_status(t) {
                continue;
            }
            let (tracked_tier, rank) = match lru_pos.get(id).copied() {
                Some(pos) => (1usize, pos),
                None => (0usize, 0usize),
            };
            let updated = t
                .get("updatedAtUnixMs")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            idle_hydrated.push((
                tracked_tier,
                rank,
                updated,
                idx,
                DehydrateCandidate {
                    id: id.to_string(),
                    snapshot: t.clone(),
                    stamp: thread_sync_stamp(t),
                },
            ));
        }
        if idle_hydrated.len() <= max_idle {
            return 0;
        }
        idle_hydrated.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.cmp(&b.1))
                .then_with(|| a.2.cmp(&b.2))
                .then_with(|| a.3.cmp(&b.3))
        });
        let excess = idle_hydrated.len() - max_idle;
        idle_hydrated
            .into_iter()
            .take(excess)
            .map(|(_, _, _, _, cand)| cand)
            .collect()
    };
    flush_and_dehydrate_candidates(candidates, &[])
}

fn prune_absent_threads(
    tx: &Transaction<'_>,
    live_ids: &[String],
    rev_cache: Option<&mut ThreadRevCache>,
) -> Result<(), rusqlite::Error> {
    let payload = serde_json::to_string(live_ids).expect("row ids serialize");
    let absent_ids = crate::chat::search_fts_map::select_absent_thread_ids(tx, &payload)?;
    if !absent_ids.is_empty() {
        delete_absent(
            tx,
            "DELETE FROM threads WHERE id NOT IN (SELECT value FROM json_each(?1))",
            live_ids,
        )?;
        for id in &absent_ids {
            crate::chat::search_fts::delete_thread_fts_in_tx(tx, id)?;
        }
    }
    if let Some(cache) = rev_cache {
        let live_set: std::collections::HashSet<&str> = live_ids.iter().map(String::as_str).collect();
        cache.retain(|k, _| live_set.contains(k.as_str()));
    }
    Ok(())
}

fn sync_threads(
    tx: &Transaction<'_>,
    threads: &[Value],
    mut rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    let mut ids = Vec::with_capacity(threads.len());
    let serialized_count =
        upsert_threads_into_tx(tx, threads, rev_cache.as_deref_mut(), Some(&mut ids))?;
    prune_absent_threads(tx, &ids, rev_cache)?;
    Ok(serialized_count)
}

fn sync_dirty_threads_with_prune(
    tx: &Transaction<'_>,
    dirty_threads: &[Value],
    live_thread_ids: &[String],
    prune_absent: bool,
    mut rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    let serialized_count =
        upsert_threads_into_tx(tx, dirty_threads, rev_cache.as_deref_mut(), None)?;
    if prune_absent {
        prune_absent_threads(tx, live_thread_ids, rev_cache)?;
    }
    Ok(serialized_count)
}

fn sync_routines(tx: &Transaction<'_>, routines: &[Value]) -> Result<(), rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO routines (id, data, enabled, last_run_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
             data = excluded.data,
             enabled = excluded.enabled,
             last_run_at_unix_ms = excluded.last_run_at_unix_ms
         WHERE routines.data IS NOT excluded.data
            OR routines.enabled IS NOT excluded.enabled
            OR routines.last_run_at_unix_ms IS NOT excluded.last_run_at_unix_ms",
    )?;
    let mut ids = Vec::new();
    for routine in routines {
        let Some(id) = json_row_id(routine) else {
            continue;
        };
        let enabled = routine.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let last_run: Option<i64> = routine.get("lastRunAtUnixMs").and_then(Value::as_i64);
        let data = serde_json::to_string(routine).unwrap_or_default();
        stmt.execute(params![id, data, flag(enabled), last_run])?;
        ids.push(id.to_string());
    }
    drop(stmt);
    delete_absent(
        tx,
        "DELETE FROM routines WHERE id NOT IN (SELECT value FROM json_each(?1))",
        &ids,
    )
}

fn sync_notifications(tx: &Transaction<'_>, notifications: &[Value]) -> Result<(), rusqlite::Error> {
    let mut stmt = tx.prepare(
        "INSERT INTO notifications (id, data, read, created_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET
             data = excluded.data,
             read = excluded.read,
             created_at_unix_ms = excluded.created_at_unix_ms
         WHERE notifications.data IS NOT excluded.data
            OR notifications.read IS NOT excluded.read
            OR notifications.created_at_unix_ms IS NOT excluded.created_at_unix_ms",
    )?;
    let mut ids = Vec::new();
    for notification in notifications {
        let Some(id) = json_row_id(notification) else {
            continue;
        };
        let is_read = notification.get("isRead").and_then(Value::as_bool).unwrap_or(false);
        let created = notification.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        let data = serde_json::to_string(notification).unwrap_or_default();
        stmt.execute(params![id, data, flag(is_read), created])?;
        ids.push(id.to_string());
    }
    drop(stmt);
    delete_absent(
        tx,
        "DELETE FROM notifications WHERE id NOT IN (SELECT value FROM json_each(?1))",
        &ids,
    )
}

fn sync_app_state_fields(
    tx: &Transaction<'_>,
    last_provider: &str,
    last_model: Option<&str>,
    last_effort: Option<&str>,
    grid: &Value,
    revision: u64,
) -> Result<(), rusqlite::Error> {
    let grid = serde_json::to_string(grid).unwrap_or_default();
    let revision = revision.to_string();
    let last_model_val = last_model.unwrap_or("");
    let last_effort_val = last_effort.unwrap_or("");
    let rows = [
        ("lastProvider", last_provider),
        ("lastModel", last_model_val),
        ("lastEffort", last_effort_val),
        ("grid", grid.as_str()),
        ("revision", revision.as_str()),
        ("routinesSeeded", "1"),
        ("notificationsSeeded", "1"),
    ];
    let mut stmt = tx.prepare(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value
         WHERE app_state.value IS NOT excluded.value",
    )?;
    for (key, value) in rows {
        stmt.execute(params![key, value])?;
    }
    Ok(())
}

fn apply_disk_state(
    tx: &Transaction<'_>,
    state: &DiskState,
    rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    sync_workspaces(tx, state)?;
    sync_agents(tx, &state.agents)?;
    let serialized_threads = sync_threads(tx, &state.threads, rev_cache)?;
    sync_routines(tx, &state.routines)?;
    sync_notifications(tx, &state.notifications)?;
    sync_app_state_fields(
        tx,
        &state.last_provider,
        state.last_model.as_deref(),
        state.last_effort.as_deref(),
        &state.grid,
        state.revision,
    )?;
    Ok(serialized_threads)
}

fn apply_dirty_disk_snapshot(
    tx: &Transaction<'_>,
    snapshot: &DirtyDiskSnapshot,
    rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    persist_pool::apply_dirty_disk_snapshot_with_mask(tx, snapshot, rev_cache, persist_pool::DOMAIN_ALL)
}

pub(crate) fn write_disk_state_with_cache(
    conn: &mut Connection,
    state: &DiskState,
    rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    let mut staged_cache = rev_cache.as_deref().cloned();
    let tx = conn.transaction()?;
    let serialized_threads = apply_disk_state(&tx, state, staged_cache.as_mut())?;
    tx.commit()?;
    if let (Some(cache), Some(staged)) = (rev_cache, staged_cache) {
        *cache = staged;
    }
    Ok(serialized_threads)
}

pub(crate) fn write_dirty_disk_state_with_cache(
    conn: &mut Connection,
    snapshot: &DirtyDiskSnapshot,
    rev_cache: Option<&mut ThreadRevCache>,
) -> Result<usize, rusqlite::Error> {
    write_dirty_disk_state_with_mask(conn, snapshot, rev_cache, persist_pool::DOMAIN_ALL)
}

pub(crate) fn write_dirty_disk_state_with_mask(
    conn: &mut Connection,
    snapshot: &DirtyDiskSnapshot,
    rev_cache: Option<&mut ThreadRevCache>,
    mask: u8,
) -> Result<usize, rusqlite::Error> {
    let mut staged_cache = rev_cache.as_deref().cloned();
    let tx = conn.transaction()?;
    let serialized_threads = persist_pool::apply_dirty_disk_snapshot_with_mask(
        &tx,
        snapshot,
        staged_cache.as_mut(),
        mask,
    )?;
    tx.commit()?;
    if let (Some(cache), Some(staged)) = (rev_cache, staged_cache) {
        *cache = staged;
    }
    Ok(serialized_threads)
}

#[allow(dead_code)]
fn write_disk_state(conn: &mut Connection, state: &DiskState) -> Result<(), rusqlite::Error> {
    write_disk_state_with_cache(conn, state, None).map(|_| ())
}

pub fn save_disk_to_sqlite(state: &DiskState) {
    let mut conn_guard = db_connection().lock().unwrap();
    let mut rev_guard = persisted_thread_revs().lock().unwrap();
    if let Err(error) = write_disk_state_with_cache(&mut conn_guard, state, Some(&mut rev_guard)) {
        log_trace(&format!("Failed to commit sqlite transaction: {error}"));
    } else {
        maybe_checkpoint_wal(&conn_guard);
    }
}

fn save_dirty_disk_to_sqlite_with_mask(snapshot: &DirtyDiskSnapshot, mask: u8) -> bool {
    let commit_ok = {
        let mut conn_guard = db_connection().lock().unwrap();
        let tx = match conn_guard.transaction() {
            Ok(tx) => tx,
            Err(error) => {
                log_trace(&format!("Failed to begin sqlite transaction: {error}"));
                return false;
            }
        };
        let apply_res =
            persist_pool::apply_dirty_disk_snapshot_with_mask(&tx, snapshot, None, mask);
        match apply_res.and_then(|_| tx.commit()) {
            Ok(()) => {
                maybe_checkpoint_wal(&conn_guard);
                true
            }
            Err(error) => {
                log_trace(&format!("Failed to commit sqlite transaction: {error}"));
                false
            }
        }
        // conn_guard is strictly dropped here before locking persisted_thread_revs()!
    };
    if !commit_ok {
        return false;
    }
    if mask & persist_pool::DOMAIN_THREADS != 0 {
        let mut rev_guard = persisted_thread_revs().lock().unwrap();
        if snapshot.prune_absent {
            let live_set: HashSet<&str> = snapshot
                .live_thread_ids
                .iter()
                .map(String::as_str)
                .collect();
            rev_guard.retain(|k, _| live_set.contains(k.as_str()));
        }
        for row in &snapshot.prepared_threads {
            if let Some(stamp_val) = row.stamp.clone() {
                rev_guard.insert(row.id.clone(), stamp_val);
            } else {
                rev_guard.remove(&row.id);
            }
        }
    }
    true
}

struct PersistStores {
    workspaces: Mutex<Vec<Workspace>>,
    paths: Mutex<HashMap<String, String>>,
    agents: Mutex<Vec<AgentProfile>>,
    threads: Mutex<Vec<Value>>,
    last_provider: Mutex<String>,
    last_model: Mutex<Option<String>>,
    last_effort: Mutex<Option<String>>,
    grid: Mutex<Value>,
    revision: Mutex<u64>,
    routines: Mutex<Vec<Value>>,
    notifications: Mutex<Vec<Value>>,
}

fn stores() -> &'static PersistStores {
    #[cfg(test)]
    TEST_THREAD_TOUCHED_STORES.with(|flag| flag.set(true));
    static STORES: std::sync::OnceLock<PersistStores> = std::sync::OnceLock::new();
    STORES.get_or_init(|| {
        let state = load_or_migrate_sqlite();
        STORES_INITIALIZED.store(true, Ordering::Relaxed);
        PersistStores {
            workspaces: Mutex::new(state.workspaces),
            paths: Mutex::new(state.paths),
            agents: Mutex::new(state.agents),
            threads: Mutex::new(state.threads),
            last_provider: Mutex::new(state.last_provider),
            last_model: Mutex::new(state.last_model),
            last_effort: Mutex::new(state.last_effort),
            grid: Mutex::new(state.grid),
            revision: Mutex::new(state.revision),
            routines: Mutex::new(state.routines),
            notifications: Mutex::new(state.notifications),
        }
    })
}

pub fn stores_initialized() -> bool {
    STORES_INITIALIZED.load(Ordering::Relaxed)
}

pub fn initial_state() {
    let _ = stores();
}

pub fn workspaces() -> &'static Mutex<Vec<Workspace>> {
    &stores().workspaces
}

pub fn paths() -> &'static Mutex<HashMap<String, String>> {
    &stores().paths
}

pub fn agents() -> &'static Mutex<Vec<AgentProfile>> {
    &stores().agents
}

pub fn threads() -> &'static Mutex<Vec<Value>> {
    &stores().threads
}

pub fn last_provider() -> &'static Mutex<String> {
    &stores().last_provider
}

pub fn last_model() -> &'static Mutex<Option<String>> {
    &stores().last_model
}

pub fn last_effort() -> &'static Mutex<Option<String>> {
    &stores().last_effort
}

pub fn grid_slot() -> &'static Mutex<Value> {
    &stores().grid
}

pub fn revision_counter() -> &'static Mutex<u64> {
    &stores().revision
}

pub fn routines() -> &'static Mutex<Vec<Value>> {
    &stores().routines
}

pub fn notifications() -> &'static Mutex<Vec<Value>> {
    &stores().notifications
}

pub(crate) fn persist_dirty_now() {
    let mask = persist_pool::take_dirty_domains();
    if mask == 0 {
        return;
    }
    PERSIST_CALLS.fetch_add(1, Ordering::Relaxed);
    let snapshot = persist_pool::snapshot_dirty_disk_state_with_mask(mask);
    if !save_dirty_disk_to_sqlite_with_mask(&snapshot, mask) {
        persist_pool::restore_dirty_thread_ids(
            snapshot.dirty_thread_ids_taken,
            snapshot.structural_dirty_taken,
        );
        persist_pool::restore_dirty_domains(mask);
    }
}

pub fn persist() {
    persist_pool::mark_all_domains_dirty();
    persist_dirty_now();
}

/// Schedules a coalesced background SQLite flush for thread updates.
/// Defaults strictly to `DOMAIN_THREADS`; use `persist_all_async()` for
/// workspace/agent/routine/notification/app-state mutations.
pub fn persist_async() {
    persist_pool::mark_threads_dirty();
    persist_pool::schedule_persist_async();
}

/// Schedules a coalesced background SQLite flush across all domains.
pub fn persist_all_async() {
    persist_pool::mark_all_domains_dirty();
    persist_pool::schedule_persist_async();
}

pub fn flush_persist_async() {
    persist_pool::flush_persist_async_impl();
}

pub fn next_revision() -> String {
    let mut counter = revision_counter().lock().unwrap();
    *counter = counter.saturating_add(1);
    format!("{:064x}", *counter)
}

pub fn workspace_path(id: &str) -> Option<String> {
    if is_daemon_process() {
        return load_workspace_path_direct(id);
    }
    paths().lock().unwrap().get(id).cloned().filter(|p| !p.is_empty())
}

pub fn all_workspace_paths() -> HashMap<String, String> {
    if is_daemon_process() {
        return all_workspace_paths_direct();
    }
    paths().lock().unwrap().clone()
}

fn plain_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(text.as_ref()).to_string()
}

pub fn remember_workspace(workspace: Workspace, folder: PathBuf) -> Value {
    let canonical = folder.canonicalize().unwrap_or(folder);
    let key = plain_path(&canonical);
    {
        let paths = paths().lock().unwrap();
        if let Some((id, _)) = paths.iter().find(|(_, existing)| *existing == &key) {
            let id = id.clone();
            drop(paths);
            if let Some(existing) = workspaces().lock().unwrap().iter().find(|w| w.id == id) {
                return serde_json::to_value(existing).unwrap_or(Value::Null);
            }
        }
    }
    paths().lock().unwrap().insert(workspace.id.clone(), key);
    workspaces().lock().unwrap().push(workspace.clone());
    persist();
    serde_json::to_value(workspace).unwrap_or(Value::Null)
}

pub fn save_grid(grid: Value) {
    *grid_slot().lock().unwrap() = grid;
    persist_pool::persist_app_state_async();
}

pub fn load_grid() -> Value {
    json!({
        "grid": grid_slot().lock().unwrap().clone(),
        "recoveryNotices": [],
        "readOnly": false
    })
}

pub fn body<'a>(request: &'a Option<Value>) -> Option<&'a Value> {
    request.as_ref().map(|value| value.get("request").unwrap_or(value))
}

pub fn app_state_get(key: &str) -> Option<String> {
    persist_pool::with_read_conn(|conn| {
        conn.query_row(
            "SELECT value FROM app_state WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .ok()
    })
}

pub fn app_state_set_checked(key: &str, value: &str) -> Result<(), rusqlite::Error> {
    db_connection().lock().unwrap().execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn app_state_set(key: &str, value: &str) {
    let _ = app_state_set_checked(key, value);
}

#[cfg(test)]
#[path = "persist_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "persist_pool_tests.rs"]
mod persist_pool_tests;

#[cfg(test)]
mod provenance_tests {
    use super::*;

    #[test]
    fn agent_provenance_roundtrips_in_conn_and_cache() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
        conn.execute(
            "INSERT INTO agents (id, name, engine, purpose, created_at_unix_ms, pinned, sort_order)
             VALUES (?1, 'Tester', 'claude-code', 'Check provenance', 1, 0, 0)",
            params!["prov-conn-1"],
        )
        .unwrap();

        assert_eq!(
            get_agent_provenance_in_conn(&conn, "prov-conn-1"),
            AgentProvenance::default()
        );

        let prov = AgentProvenance {
            template_id: Some("  ship-guard  ".to_string()),
            template_version: Some(2),
            reconciled_contract_version: Some(2),
        };
        let updated = set_agent_provenance_in_conn(&conn, "prov-conn-1", &prov).unwrap();
        assert_eq!(updated, 1);

        let loaded = get_agent_provenance_in_conn(&conn, "prov-conn-1");
        assert_eq!(loaded.template_id.as_deref(), Some("ship-guard"));
        assert_eq!(loaded.template_version, Some(2));
        assert_eq!(loaded.reconciled_contract_version, Some(2));

        let mem_id = format!("mem-only-prov-{}", uuid::Uuid::new_v4());
        set_agent_provenance(&mem_id, &loaded).unwrap();
        assert_eq!(get_agent_provenance(&mem_id), loaded);

        set_agent_provenance(&mem_id, &AgentProvenance::default()).unwrap();
        assert_eq!(get_agent_provenance(&mem_id), AgentProvenance::default());
    }

    #[test]
    fn seed_baseline_is_argos_only_and_purge_preserves_custom_rows() {
        let seeded = seed_agents();
        assert_eq!(seeded.len(), 1);
        assert_eq!(seeded[0].id, ARGOS_PRIMARY_AGENT_ID);
        assert_eq!(seeded[0].name, "Argos");
        let routines = seed_routines();
        assert_eq!(routines[0]["agentId"].as_str(), Some(ARGOS_PRIMARY_AGENT_ID));

        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
        conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, memory_budget, reflection_mode) VALUES (?1, 'Orion', 'antigravity', 'Autonomous software engineering and code analysis assistant', 'Autonomous software engineering and code analysis assistant', ?2, 2200, 'ask')", params![LEGACY_SEEDED_ORION_AGENT_ID, LEGACY_SEEDED_CREATED_AT_UNIX_MS]).unwrap();
        conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, memory_budget, reflection_mode) VALUES (?1, 'Claude Code', 'claude-code', 'Anthropic Claude coding agent in terminal', 'Custom brief', ?2, 2200, 'ask')", params![LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID, LEGACY_SEEDED_CREATED_AT_UNIX_MS]).unwrap();
        conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms) VALUES ('custom-1', 'Builder', 'codex', 'Custom', 'Custom', 1)", []).unwrap();
        assert_eq!(purge_untouched_legacy_seeded_agents_in_conn(&conn).unwrap(), 1);
        let remaining: Vec<String> = conn.prepare("SELECT id FROM agents ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(remaining, vec!["custom-1".to_string(), LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID.to_string()]);
    }
}

