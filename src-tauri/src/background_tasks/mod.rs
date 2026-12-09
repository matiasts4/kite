pub mod process;

#[cfg(test)]
mod tests;

use std::collections::HashSet;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::dispatch::mcp::truncate_tail_chars;
use crate::dispatch::port::Port;
use crate::dispatch::presence::PresenceState;
use crate::dispatch::types::{Caller, Family};

const RECENT_FINISHED_WINDOW_MS: i64 = 30 * 60 * 1000;
const OWNER_TASK_LIST_CAP: usize = 20;
const DEFAULT_ALL_TASKS_LIMIT: usize = 50;
const DEFAULT_READ_MAX_CHARS: usize = 8_000;
const LIVE_TAIL_PREVIEW_CHARS: usize = 800;
const SUMMARY_MAX_CHARS: usize = 1_500;
const SINGLE_WAKEUP_SUMMARY_CHARS: usize = 1_200;
const BATCH_MEMBER_SUMMARY_CHARS: usize = 320;
const BATCH_DIGEST_MAX_CHARS: usize = 12_000;

const BACKGROUND_TASKS_SCHEMA_SQL: &str = "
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
";

const SELECT_COLUMNS: &str = "
    id,
    owner_thread_id,
    target_kind,
    target_id,
    title,
    status,
    outlive,
    wake_policy,
    batch_group,
    command,
    cwd,
    exit_code,
    summary,
    last_notified_status,
    started_at_unix_ms,
    updated_at_unix_ms,
    finished_at_unix_ms
";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTaskRecord {
    pub id: String,
    pub owner_thread_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub title: String,
    pub status: String,
    pub outlive: bool,
    pub wake_policy: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub batch_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_notified_status: Option<String>,
    pub started_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeupNotice {
    pub owner_thread_id: String,
    pub from_addr: String,
    pub body: String,
}

#[cfg(test)]
mod test_wakeup_sink {
    use super::WakeupNotice;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    fn sinks() -> &'static Mutex<HashMap<String, Vec<WakeupNotice>>> {
        static CELL: OnceLock<Mutex<HashMap<String, Vec<WakeupNotice>>>> = OnceLock::new();
        CELL.get_or_init(|| Mutex::new(HashMap::new()))
    }

    pub struct TestWakeupGuard {
        owner_thread_id: String,
    }

    impl TestWakeupGuard {
        pub fn for_owner(owner_thread_id: &str) -> Self {
            let clean = super::normalize_thread_id(owner_thread_id);
            if let Ok(mut map) = sinks().lock() {
                map.insert(clean.clone(), Vec::new());
            }
            Self {
                owner_thread_id: clean,
            }
        }

        pub fn take(&self) -> Vec<WakeupNotice> {
            let Ok(mut map) = sinks().lock() else {
                return Vec::new();
            };
            map.get_mut(&self.owner_thread_id)
                .map(std::mem::take)
                .unwrap_or_default()
        }
    }

    impl Drop for TestWakeupGuard {
        fn drop(&mut self) {
            if let Ok(mut map) = sinks().lock() {
                map.remove(&self.owner_thread_id);
            }
        }
    }

    pub fn try_capture(owner_thread_id: &str, from_addr: &str, body: &str) -> bool {
        let Ok(mut map) = sinks().lock() else {
            return false;
        };
        let Some(entries) = map.get_mut(owner_thread_id) else {
            return false;
        };
        entries.push(WakeupNotice {
            owner_thread_id: owner_thread_id.to_string(),
            from_addr: from_addr.to_string(),
            body: body.to_string(),
        });
        true
    }
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_thread_id(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix("thread:")
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

fn normalize_target_kind(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "thread" => Ok("thread"),
        "subagent" => Ok("subagent"),
        "teammate" => Ok("teammate"),
        "process" => Ok("process"),
        "terminal" => Ok("terminal"),
        other => Err(format!("Unsupported background task target_kind: {other}")),
    }
}

fn normalize_target_id(kind: &str, raw: &str) -> String {
    let trimmed = raw.trim();
    match kind {
        "thread" | "teammate" => trimmed
            .strip_prefix("thread:")
            .unwrap_or(trimmed)
            .trim()
            .to_string(),
        "subagent" => trimmed
            .strip_prefix("thread:")
            .or_else(|| trimmed.strip_prefix("subagent:"))
            .unwrap_or(trimmed)
            .trim()
            .to_string(),
        "terminal" => trimmed
            .strip_prefix("session:")
            .unwrap_or(trimmed)
            .trim()
            .to_string(),
        _ => trimmed.to_string(),
    }
}

fn normalize_wake_policy(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .unwrap_or("on_each")
        .to_ascii_lowercase()
        .as_str()
    {
        "on_all" | "onall" | "all" => "on_all",
        "none" | "off" => "none",
        _ => "on_each",
    }
}

fn normalize_batch_group(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn is_active_status(status: &str) -> bool {
    matches!(status, "running" | "waiting")
}

fn is_terminal_status(status: &str) -> bool {
    matches!(status, "done" | "error" | "stopped")
}

fn derive_command_title(command: &str) -> String {
    let first_line = command
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Background process");
    let count = first_line.chars().count();
    if count <= 60 {
        first_line.to_string()
    } else {
        let prefix: String = first_line.chars().take(57).collect();
        format!("{prefix}...")
    }
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(BACKGROUND_TASKS_SCHEMA_SQL)
        .map_err(|e| format!("Failed to initialize background_tasks schema: {e}"))
}

fn open_db_at(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let conn =
        Connection::open(db_path).map_err(|e| format!("Failed to open sqlite db: {e}"))?;
    crate::persist::configure_sqlite_pragmas(&conn)
        .map_err(|e| format!("Failed to configure sqlite pragmas: {e}"))?;
    ensure_schema(&conn)?;
    Ok(conn)
}

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<BackgroundTaskRecord> {
    let id: String = row.get(0)?;
    let owner_thread_id: String = row.get(1)?;
    let target_kind: String = row.get(2)?;
    let target_id: String = row.get(3)?;
    let title: String = row.get(4)?;
    let status: String = row.get(5)?;
    let outlive: bool = row.get::<_, i64>(6)? != 0;
    let wake_policy: String = row.get(7)?;
    let batch_group: Option<String> = row.get(8)?;
    let command: Option<String> = row.get(9)?;
    let cwd: Option<String> = row.get(10)?;
    let exit_code: Option<i32> = row.get::<_, Option<i64>>(11)?.map(|v| v as i32);
    let summary: Option<String> = row.get(12)?;
    let last_notified_status: Option<String> = row.get(13)?;
    let started_at_unix_ms: i64 = row.get(14)?;
    let updated_at_unix_ms: i64 = row.get(15)?;
    let finished_at_unix_ms: Option<i64> = row.get(16)?;

    let subagent_id = if target_kind == "subagent" {
        Some(
            id.strip_prefix("subagent:")
                .unwrap_or(&target_id)
                .to_string(),
        )
    } else {
        None
    };

    Ok(BackgroundTaskRecord {
        id,
        owner_thread_id,
        target_kind,
        target_id,
        title,
        status,
        outlive,
        wake_policy,
        batch_group,
        command,
        cwd,
        pid: None,
        exit_code,
        summary,
        output_tail: None,
        last_notified_status,
        started_at_unix_ms,
        updated_at_unix_ms,
        finished_at_unix_ms,
        subagent_id,
    })
}

fn enrich_live_process_fields(rec: &mut BackgroundTaskRecord) {
    if rec.target_kind == "process" && rec.status == "running" {
        rec.pid = process::get_process_pid(&rec.id);
        if let Some(tail) = process::read_process_tail(&rec.id, LIVE_TAIL_PREVIEW_CHARS) {
            if !tail.is_empty() {
                rec.output_tail = Some(tail);
            }
        }
    }
}

fn read_thread_snapshot<T, F>(thread_id: &str, hydrate_gui: bool, extract: F) -> Option<T>
where
    F: FnOnce(&Value) -> Option<T>,
{
    if cfg!(test) && !crate::persist::stores_initialized() {
        return None;
    }
    if crate::persist::is_daemon_process() {
        return crate::persist::find_thread_direct(thread_id).and_then(|t| extract(&t));
    }
    if hydrate_gui {
        crate::persist::hydrate_thread(thread_id);
    }
    let list = crate::persist::threads().lock().ok()?;
    let thread = list
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))?;
    extract(thread)
}

fn can_inspect_live_threads() -> bool {
    !cfg!(test) || crate::persist::stores_initialized()
}

fn presence_to_watch_status(state: PresenceState, prev_status: Option<&str>) -> Option<&'static str> {
    match state {
        PresenceState::Working => Some("running"),
        PresenceState::Blocked => Some("waiting"),
        PresenceState::Done => Some("done"),
        PresenceState::Error => Some("error"),
        PresenceState::Gone => Some("stopped"),
        PresenceState::Idle => match prev_status {
            Some("running" | "waiting") => Some("done"),
            None => Some("running"),
            _ => None,
        },
        PresenceState::Unknown => match prev_status {
            None => Some("running"),
            _ => None,
        },
    }
}

fn inspect_live_target_status(
    target_kind: &str,
    target_id: &str,
    task_id: Option<&str>,
    prev_status: Option<&str>,
) -> Option<&'static str> {
    match target_kind {
        "thread" | "teammate" | "subagent" => {
            if !can_inspect_live_threads() {
                return if prev_status.is_none() {
                    Some("running")
                } else {
                    None
                };
            }
            let (state, _) = crate::dispatch_wire::protocol::thread_presence(target_id);
            presence_to_watch_status(state, prev_status)
        }
        "process" => {
            if let Some(id) = task_id {
                if process::is_process_running(id) {
                    return Some("running");
                }
            }
            if prev_status.is_none() {
                Some("running")
            } else {
                None
            }
        }
        "terminal" => {
            if can_inspect_live_threads() && crate::terminal::has_local_terminal_instance(target_id) {
                return Some("running");
            }
            if prev_status.is_none() {
                Some("running")
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn emit_background_tasks_updated(owner_thread_id: &str) {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return;
    }
    let payload = json!({ "ownerThreadId": clean_owner });
    crate::core_daemon::broadcast_daemon_ui_event("kite:background-tasks-updated", payload.clone());
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit("kite:background-tasks-updated", payload);
    }
}

pub fn register_watch(
    owner_thread_id: &str,
    target_kind: &str,
    target_id: &str,
    title: &str,
    outlive: bool,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
) -> Result<BackgroundTaskRecord, String> {
    register_watch_at(
        &crate::persist::db_path(),
        owner_thread_id,
        target_kind,
        target_id,
        title,
        outlive,
        wake_policy,
        batch_group,
    )
}

pub fn register_watch_at(
    db_path: &Path,
    owner_thread_id: &str,
    target_kind: &str,
    target_id: &str,
    title: &str,
    outlive: bool,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
) -> Result<BackgroundTaskRecord, String> {
    register_watch_with_presence_at(
        db_path,
        owner_thread_id,
        target_kind,
        target_id,
        title,
        outlive,
        wake_policy,
        batch_group,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn register_watch_with_presence_at(
    db_path: &Path,
    owner_thread_id: &str,
    target_kind: &str,
    target_id: &str,
    title: &str,
    outlive: bool,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
    presence_override: Option<PresenceState>,
) -> Result<BackgroundTaskRecord, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return Err("owner_thread_id is required".to_string());
    }
    let kind = normalize_target_kind(target_kind)?;
    let clean_target = normalize_target_id(kind, target_id);
    if clean_target.is_empty() {
        return Err("target_id is required".to_string());
    }
    let clean_wake = normalize_wake_policy(wake_policy);
    let clean_batch = normalize_batch_group(batch_group);
    let clean_title = title.trim();
    let now = now_unix_ms();

    let mut conn = open_db_at(db_path)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to begin transaction: {e}"))?;

    let existing_sql = format!(
        "SELECT {SELECT_COLUMNS}
         FROM background_tasks
         WHERE owner_thread_id = ?1 AND target_kind = ?2 AND target_id = ?3
         ORDER BY updated_at_unix_ms DESC
         LIMIT 1"
    );
    let existing = tx
        .query_row(
            &existing_sql,
            params![clean_owner, kind, clean_target],
            map_row,
        )
        .ok();

    let record = if let Some(mut rec) = existing {
        let next_title = if clean_title.is_empty() {
            rec.title.clone()
        } else {
            clean_title.to_string()
        };
        let mut next_status = rec.status.clone();
        let mut next_finished = rec.finished_at_unix_ms;
        let mut next_last_notified = rec.last_notified_status.clone();
        let mut next_exit_code = rec.exit_code;

        if is_terminal_status(&rec.status) {
            let live_status = match presence_override {
                Some(state) => presence_to_watch_status(state, Some(&rec.status)),
                None => inspect_live_target_status(
                    kind,
                    &clean_target,
                    Some(&rec.id),
                    Some(&rec.status),
                ),
            };
            if let Some(status_str) = live_status {
                if is_active_status(status_str) {
                    next_status = status_str.to_string();
                    next_finished = None;
                    next_last_notified = None;
                    next_exit_code = None;
                } else {
                    next_status = status_str.to_string();
                    next_finished = next_finished.or(Some(now));
                }
            }
        }

        tx.execute(
            "UPDATE background_tasks
             SET title = ?2,
                 status = ?3,
                 outlive = ?4,
                 wake_policy = ?5,
                 batch_group = ?6,
                 exit_code = ?7,
                 last_notified_status = ?8,
                 updated_at_unix_ms = ?9,
                 finished_at_unix_ms = ?10
             WHERE id = ?1",
            params![
                rec.id,
                next_title,
                next_status,
                outlive as i64,
                clean_wake,
                clean_batch,
                next_exit_code,
                next_last_notified,
                now,
                next_finished,
            ],
        )
        .map_err(|e| format!("Failed to update watch record: {e}"))?;

        rec.title = next_title;
        rec.status = next_status;
        rec.outlive = outlive;
        rec.wake_policy = clean_wake.to_string();
        rec.batch_group = clean_batch;
        rec.exit_code = next_exit_code;
        rec.last_notified_status = next_last_notified;
        rec.updated_at_unix_ms = now;
        rec.finished_at_unix_ms = next_finished;
        rec
    } else {
        let id = format!("bg_{}", uuid::Uuid::new_v4());
        let resolved_title = if clean_title.is_empty() {
            format!("{kind}:{clean_target}")
        } else {
            clean_title.to_string()
        };
        let initial_status = match presence_override {
            Some(state) => presence_to_watch_status(state, None).unwrap_or("running"),
            None => inspect_live_target_status(kind, &clean_target, Some(&id), None)
                .unwrap_or("running"),
        };
        let finished_at = if is_terminal_status(initial_status) {
            Some(now)
        } else {
            None
        };

        tx.execute(
            "INSERT INTO background_tasks (
                id, owner_thread_id, target_kind, target_id, title, status, outlive,
                wake_policy, batch_group, command, cwd, exit_code, summary,
                last_notified_status, started_at_unix_ms, updated_at_unix_ms, finished_at_unix_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, NULL, NULL, NULL, NULL, ?10, ?11, ?12)",
            params![
                id,
                clean_owner,
                kind,
                clean_target,
                resolved_title,
                initial_status,
                outlive as i64,
                clean_wake,
                clean_batch,
                now,
                now,
                finished_at,
            ],
        )
        .map_err(|e| format!("Failed to insert watch record: {e}"))?;

        let subagent_id = if kind == "subagent" {
            Some(clean_target.clone())
        } else {
            None
        };

        BackgroundTaskRecord {
            id,
            owner_thread_id: clean_owner.clone(),
            target_kind: kind.to_string(),
            target_id: clean_target,
            title: resolved_title,
            status: initial_status.to_string(),
            outlive,
            wake_policy: clean_wake.to_string(),
            batch_group: clean_batch,
            command: None,
            cwd: None,
            pid: None,
            exit_code: None,
            summary: None,
            output_tail: None,
            last_notified_status: None,
            started_at_unix_ms: now,
            updated_at_unix_ms: now,
            finished_at_unix_ms: finished_at,
            subagent_id,
        }
    };

    tx.commit()
        .map_err(|e| format!("Failed to commit watch record: {e}"))?;
    emit_background_tasks_updated(&clean_owner);
    Ok(record)
}

pub fn spawn_background_process(
    owner_thread_id: &str,
    command: &str,
    cwd: &str,
    label: Option<&str>,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
) -> Result<BackgroundTaskRecord, String> {
    spawn_background_process_at(
        &crate::persist::db_path(),
        owner_thread_id,
        command,
        cwd,
        label,
        wake_policy,
        batch_group,
    )
}

pub fn spawn_background_process_at(
    db_path: &Path,
    owner_thread_id: &str,
    command: &str,
    cwd: &str,
    label: Option<&str>,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
) -> Result<BackgroundTaskRecord, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return Err("owner_thread_id is required".to_string());
    }
    let trimmed_cmd = command.trim();
    if trimmed_cmd.is_empty() {
        return Err("command is required".to_string());
    }

    let task_id = format!("bg_{}", uuid::Uuid::new_v4());
    let title = label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| derive_command_title(trimmed_cmd));
    let clean_wake = normalize_wake_policy(wake_policy);
    let clean_batch = normalize_batch_group(batch_group);
    let clean_cwd = (!cwd.trim().is_empty()).then(|| cwd.trim().to_string());
    let now = now_unix_ms();

    {
        let conn = open_db_at(db_path)?;
        conn.execute(
            "INSERT INTO background_tasks (
                id, owner_thread_id, target_kind, target_id, title, status, outlive,
                wake_policy, batch_group, command, cwd, exit_code, summary,
                last_notified_status, started_at_unix_ms, updated_at_unix_ms, finished_at_unix_ms
            ) VALUES (?1, ?2, 'process', ?1, ?3, 'running', 1, ?4, ?5, ?6, ?7, NULL, NULL, NULL, ?8, ?9, NULL)",
            params![
                task_id,
                clean_owner,
                title,
                clean_wake,
                clean_batch,
                trimmed_cmd,
                clean_cwd,
                now,
                now,
            ],
        )
        .map_err(|e| format!("Failed to persist background process row: {e}"))?;
    }

    let db_path_cb = db_path.to_path_buf();
    let pid = match process::spawn_managed_process(
        task_id.clone(),
        trimmed_cmd,
        cwd.trim(),
        move |tid, code, tail_str| {
            complete_process_task_at(&db_path_cb, &tid, code, &tail_str);
        },
    ) {
        Ok(pid) => pid,
        Err(err) => {
            if let Ok(conn) = open_db_at(db_path) {
                let _ = conn.execute("DELETE FROM background_tasks WHERE id = ?1", params![task_id]);
            }
            return Err(err);
        }
    };

    emit_background_tasks_updated(&clean_owner);

    Ok(BackgroundTaskRecord {
        id: task_id.clone(),
        owner_thread_id: clean_owner,
        target_kind: "process".to_string(),
        target_id: task_id,
        title,
        status: "running".to_string(),
        outlive: true,
        wake_policy: clean_wake.to_string(),
        batch_group: clean_batch,
        command: Some(trimmed_cmd.to_string()),
        cwd: clean_cwd,
        pid: Some(pid),
        exit_code: None,
        summary: None,
        output_tail: None,
        last_notified_status: None,
        started_at_unix_ms: now,
        updated_at_unix_ms: now,
        finished_at_unix_ms: None,
        subagent_id: None,
    })
}

fn complete_process_task_at(db_path: &Path, task_id: &str, exit_code: i32, tail_str: &str) {
    let stop_requested = process::consume_stop_requested(task_id);
    let now = now_unix_ms();

    let updated = (|| -> Result<Option<BackgroundTaskRecord>, String> {
        let mut conn = open_db_at(db_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("Failed to start completion tx: {e}"))?;
        let select_sql = format!("SELECT {SELECT_COLUMNS} FROM background_tasks WHERE id = ?1 LIMIT 1");
        let Ok(mut row) = tx.query_row(&select_sql, params![task_id], map_row) else {
            return Ok(None);
        };

        let already_stopped = row.status == "stopped" || stop_requested;
        let final_status = if already_stopped {
            "stopped"
        } else if exit_code == 0 {
            "done"
        } else {
            "error"
        };

        let trimmed_tail = tail_str.trim();
        let next_summary = if !trimmed_tail.is_empty() {
            Some(truncate_tail_chars(trimmed_tail, SUMMARY_MAX_CHARS))
        } else if already_stopped {
            row.summary.clone().or_else(|| Some("Stopped by user".to_string()))
        } else {
            Some(format!("Process exited with code {exit_code}"))
        };

        let finished_at = row.finished_at_unix_ms.or(Some(now));
        tx.execute(
            "UPDATE background_tasks
             SET status = ?2,
                 exit_code = ?3,
                 summary = ?4,
                 updated_at_unix_ms = ?5,
                 finished_at_unix_ms = ?6
             WHERE id = ?1",
            params![
                task_id,
                final_status,
                exit_code as i64,
                next_summary,
                now,
                finished_at,
            ],
        )
        .map_err(|e| format!("Failed to update completed process row: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit completed process row: {e}"))?;

        row.status = final_status.to_string();
        row.exit_code = Some(exit_code);
        row.summary = next_summary;
        row.updated_at_unix_ms = now;
        row.finished_at_unix_ms = finished_at;
        Ok(Some(row))
    })();

    if let Ok(Some(row)) = updated {
        emit_background_tasks_updated(&row.owner_thread_id);
        evaluate_wakeups_for_row(db_path, &row);
    }
}

fn map_subagent_run_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "working" | "running" => "running",
        "waiting" => "waiting",
        "completed" | "done" => "done",
        "failed" | "error" => "error",
        "killed" | "stopped" => "stopped",
        _ => "running",
    }
}

fn map_subagent_run_to_record(
    owner_thread_id: &str,
    run: &Value,
    now: i64,
) -> Option<BackgroundTaskRecord> {
    let sub_id = run
        .get("subagentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let child_tid = run
        .get("childThreadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let raw_status = run
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("running");
    let status = map_subagent_run_status(raw_status);

    let started_at = run
        .get("startedAtUnixMs")
        .and_then(Value::as_i64)
        .unwrap_or(now);
    let updated_at = run
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .unwrap_or(started_at);
    let completed_at = run.get("completedAtUnixMs").and_then(Value::as_i64);

    if is_terminal_status(status) {
        let settled_at = completed_at.unwrap_or(updated_at);
        if now.saturating_sub(settled_at) > RECENT_FINISHED_WINDOW_MS {
            return None;
        }
    }

    let title = run
        .get("swarmMemberName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            run.get("role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            run.get("typeName")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("Subagent")
        .to_string();

    let summary = run
        .get("latestActivity")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_tail_chars(s, SUMMARY_MAX_CHARS));

    Some(BackgroundTaskRecord {
        id: format!("subagent:{sub_id}"),
        owner_thread_id: owner_thread_id.to_string(),
        target_kind: "subagent".to_string(),
        target_id: child_tid.unwrap_or(sub_id).to_string(),
        title,
        status: status.to_string(),
        outlive: false,
        wake_policy: "on_each".to_string(),
        batch_group: None,
        command: None,
        cwd: None,
        pid: None,
        exit_code: None,
        summary,
        output_tail: None,
        last_notified_status: None,
        started_at_unix_ms: started_at,
        updated_at_unix_ms: updated_at,
        finished_at_unix_ms: completed_at,
        subagent_id: Some(sub_id.to_string()),
    })
}

fn sort_and_cap_owner_tasks(tasks: &mut Vec<BackgroundTaskRecord>) {
    tasks.sort_by(|a, b| {
        let a_rank = if is_active_status(&a.status) { 0u8 } else { 1u8 };
        let b_rank = if is_active_status(&b.status) { 0u8 } else { 1u8 };
        a_rank
            .cmp(&b_rank)
            .then_with(|| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms))
            .then_with(|| b.started_at_unix_ms.cmp(&a.started_at_unix_ms))
    });
    let active_count = tasks.iter().filter(|t| is_active_status(&t.status)).count();
    let keep = active_count.max(OWNER_TASK_LIST_CAP);
    if tasks.len() > keep {
        tasks.truncate(keep);
    }
}

fn summarize_task_list(tasks: Vec<BackgroundTaskRecord>) -> Value {
    let active_count = tasks.iter().filter(|t| t.status == "running").count();
    let waiting_count = tasks.iter().filter(|t| t.status == "waiting").count();
    json!({
        "tasks": tasks,
        "activeCount": active_count,
        "waitingCount": waiting_count,
    })
}

pub fn list_tasks_for_owner(owner_thread_id: &str, include_subagents: bool) -> Value {
    list_tasks_for_owner_at(&crate::persist::db_path(), owner_thread_id, include_subagents)
}

pub fn list_tasks_for_owner_at(
    db_path: &Path,
    owner_thread_id: &str,
    include_subagents: bool,
) -> Value {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    }
    let runs = if include_subagents {
        read_thread_snapshot(&clean_owner, false, |t| {
            t.get("subagentRuns").and_then(Value::as_array).cloned()
        })
    } else {
        None
    };
    list_tasks_for_owner_with_runs_at(db_path, &clean_owner, runs.as_deref())
}

pub(crate) fn list_tasks_for_owner_with_runs_at(
    db_path: &Path,
    owner_thread_id: &str,
    subagent_runs: Option<&[Value]>,
) -> Value {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    }
    let now = now_unix_ms();
    let cutoff = now.saturating_sub(RECENT_FINISHED_WINDOW_MS);

    let Ok(conn) = open_db_at(db_path) else {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    };

    let sql = format!(
        "SELECT {SELECT_COLUMNS}
         FROM background_tasks
         WHERE owner_thread_id = ?1
         ORDER BY CASE WHEN status IN ('running', 'waiting') THEN 0 ELSE 1 END ASC,
                  updated_at_unix_ms DESC"
    );
    let mut all_db_rows = Vec::new();
    if let Ok(mut stmt) = conn.prepare(&sql) {
        if let Ok(mapped) = stmt.query_map(params![clean_owner], map_row) {
            for rec in mapped.flatten() {
                all_db_rows.push(rec);
            }
        }
    }

    let mut represented_targets: HashSet<String> = HashSet::new();
    let mut visible: Vec<BackgroundTaskRecord> = Vec::new();
    for mut rec in all_db_rows {
        represented_targets.insert(rec.id.clone());
        represented_targets.insert(rec.target_id.clone());
        if let Some(ref sid) = rec.subagent_id {
            represented_targets.insert(sid.clone());
        }
        let include = if is_active_status(&rec.status) {
            true
        } else {
            let settled_at = rec.finished_at_unix_ms.unwrap_or(rec.updated_at_unix_ms);
            settled_at >= cutoff
        };
        if include {
            enrich_live_process_fields(&mut rec);
            visible.push(rec);
        }
    }

    if let Some(runs) = subagent_runs {
        for run in runs {
            let sub_id = run
                .get("subagentId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let child_tid = run
                .get("childThreadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if (!sub_id.is_empty() && represented_targets.contains(sub_id))
                || (!child_tid.is_empty() && represented_targets.contains(child_tid))
                || (!sub_id.is_empty()
                    && represented_targets.contains(&format!("subagent:{sub_id}")))
            {
                continue;
            }
            if let Some(mapped) = map_subagent_run_to_record(&clean_owner, run, now) {
                visible.push(mapped);
            }
        }
    }

    sort_and_cap_owner_tasks(&mut visible);
    summarize_task_list(visible)
}

pub fn list_all_tasks(limit: usize) -> Value {
    list_all_tasks_at(&crate::persist::db_path(), limit)
}

pub fn list_all_tasks_at(db_path: &Path, limit: usize) -> Value {
    let effective_limit = if limit == 0 {
        DEFAULT_ALL_TASKS_LIMIT
    } else {
        limit
    };
    let Ok(conn) = open_db_at(db_path) else {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    };
    let sql = format!(
        "SELECT {SELECT_COLUMNS}
         FROM background_tasks
         ORDER BY CASE WHEN status IN ('running', 'waiting') THEN 0 ELSE 1 END ASC,
                  updated_at_unix_ms DESC
         LIMIT ?1"
    );
    let mut rows = Vec::new();
    if let Ok(mut stmt) = conn.prepare(&sql) {
        if let Ok(mapped) = stmt.query_map(params![effective_limit as i64], map_row) {
            for mut rec in mapped.flatten() {
                enrich_live_process_fields(&mut rec);
                rows.push(rec);
            }
        }
    }
    summarize_task_list(rows)
}

fn find_task_in_conn(
    conn: &Connection,
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
) -> Option<BackgroundTaskRecord> {
    let raw = task_id_or_target.trim();
    if raw.is_empty() {
        return None;
    }
    let stripped = raw
        .strip_prefix("thread:")
        .or_else(|| raw.strip_prefix("session:"))
        .or_else(|| raw.strip_prefix("subagent:"))
        .unwrap_or(raw)
        .trim();
    let owner = owner_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty());

    if let Some(owner_id) = owner {
        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE owner_thread_id = ?1
               AND (id = ?2 OR id = ?3 OR target_id = ?2 OR target_id = ?3)
             ORDER BY updated_at_unix_ms DESC
             LIMIT 1"
        );
        conn.query_row(&sql, params![owner_id, raw, stripped], map_row)
            .ok()
    } else {
        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE (id = ?1 OR id = ?2 OR target_id = ?1 OR target_id = ?2)
             ORDER BY updated_at_unix_ms DESC
             LIMIT 1"
        );
        conn.query_row(&sql, params![raw, stripped], map_row).ok()
    }
}

fn find_subagent_run_for_owner(
    owner_thread_id: &str,
    task_id_or_target: &str,
) -> Option<(String, Value)> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return None;
    }
    let raw = task_id_or_target.trim();
    let stripped = raw
        .strip_prefix("subagent:")
        .or_else(|| raw.strip_prefix("thread:"))
        .unwrap_or(raw)
        .trim();
    if stripped.is_empty() {
        return None;
    }

    let runs = read_thread_snapshot(&clean_owner, true, |t| {
        t.get("subagentRuns").and_then(Value::as_array).cloned()
    })?;
    let matched = runs.into_iter().find(|r| {
        r.get("subagentId").and_then(Value::as_str) == Some(stripped)
            || r.get("childThreadId").and_then(Value::as_str) == Some(stripped)
            || r.get("parentToolCallId").and_then(Value::as_str) == Some(stripped)
            || r.get("subagentId").and_then(Value::as_str) == Some(raw)
            || r.get("childThreadId").and_then(Value::as_str) == Some(raw)
    })?;
    let sub_id = matched
        .get("subagentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(stripped)
        .to_string();
    Some((sub_id, matched))
}

fn read_subagent_detail_text(owner_thread_id: &str, subagent_id: &str) -> String {
    let Some(detail) = crate::chat::subagents::build_subagent_detail(owner_thread_id, subagent_id)
    else {
        return String::new();
    };
    let items_text: Vec<String> = detail
        .get("items")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                    if matches!(kind, "assistant" | "error") {
                        item.get("text")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    } else {
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    if !items_text.is_empty() {
        return items_text.join("\n");
    }
    detail
        .get("latestActivity")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

pub fn read_task_detail(
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
    max_chars: usize,
) -> Result<Value, String> {
    read_task_detail_at(
        &crate::persist::db_path(),
        task_id_or_target,
        owner_thread_id,
        max_chars,
    )
}

pub fn read_task_detail_at(
    db_path: &Path,
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
    max_chars: usize,
) -> Result<Value, String> {
    let effective_max = if max_chars == 0 {
        DEFAULT_READ_MAX_CHARS
    } else {
        max_chars
    };
    let conn = open_db_at(db_path)?;

    let mut rec = if let Some(found) = find_task_in_conn(&conn, task_id_or_target, owner_thread_id) {
        found
    } else if let Some(owner) = owner_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty())
    {
        let Some((_, run)) = find_subagent_run_for_owner(&owner, task_id_or_target) else {
            return Err(format!("Background task '{task_id_or_target}' not found"));
        };
        map_subagent_run_to_record(&owner, &run, now_unix_ms())
            .ok_or_else(|| format!("Background task '{task_id_or_target}' not found"))?
    } else {
        return Err(format!("Background task '{task_id_or_target}' not found"));
    };

    enrich_live_process_fields(&mut rec);

    let raw_output = match rec.target_kind.as_str() {
        "process" => process::read_process_tail(&rec.id, effective_max)
            .filter(|s| !s.is_empty())
            .or_else(|| rec.summary.clone())
            .unwrap_or_default(),
        "terminal" => {
            let tail = if can_inspect_live_threads() {
                crate::dispatch_wire::protocol::terminal_tail(&rec.target_id)
            } else {
                String::new()
            };
            if !tail.trim().is_empty() {
                tail
            } else {
                rec.summary.clone().unwrap_or_default()
            }
        }
        "thread" | "teammate" | "subagent" => {
            let is_transcript_only_subagent = rec.target_kind == "subagent"
                && rec.subagent_id.as_deref() == Some(rec.target_id.as_str());
            let live_or_final = if !can_inspect_live_threads() {
                String::new()
            } else if is_transcript_only_subagent {
                read_subagent_detail_text(&rec.owner_thread_id, &rec.target_id)
            } else {
                let mut port = crate::dispatch_wire::protocol::LivePort;
                port.read_final_response(Family::Thread, &rec.target_id)
                    .unwrap_or_default()
            };
            if !live_or_final.trim().is_empty() {
                live_or_final
            } else {
                rec.summary.clone().unwrap_or_default()
            }
        }
        _ => rec.summary.clone().unwrap_or_default(),
    };

    let output = truncate_tail_chars(&raw_output, effective_max);
    Ok(json!({
        "task": rec,
        "output": output,
    }))
}

pub fn stop_task(
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
    force_outlive: bool,
) -> Result<Value, String> {
    stop_task_at(
        &crate::persist::db_path(),
        task_id_or_target,
        owner_thread_id,
        force_outlive,
    )
}

pub fn stop_task_at(
    db_path: &Path,
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
    _force_outlive: bool,
) -> Result<Value, String> {
    let now = now_unix_ms();

    let mut conn = open_db_at(db_path)?;
    if let Some(mut rec) = find_task_in_conn(&conn, task_id_or_target, owner_thread_id) {
        let next_summary = rec
            .summary
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| "Stopped by user".to_string());
        let finished_at = rec.finished_at_unix_ms.or(Some(now));

        {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| format!("Failed to start stop_task tx: {e}"))?;
            tx.execute(
                "UPDATE background_tasks
                 SET status = 'stopped',
                     summary = ?2,
                     last_notified_status = 'stopped',
                     updated_at_unix_ms = ?3,
                     finished_at_unix_ms = ?4
                 WHERE id = ?1",
                params![rec.id, next_summary, now, finished_at],
            )
            .map_err(|e| format!("Failed to mark task stopped: {e}"))?;
            tx.commit()
                .map_err(|e| format!("Failed to commit stop_task tx: {e}"))?;
        }
        drop(conn);

        rec.status = "stopped".to_string();
        rec.summary = Some(next_summary);
        rec.last_notified_status = Some("stopped".to_string());
        rec.updated_at_unix_ms = now;
        rec.finished_at_unix_ms = finished_at;

        match rec.target_kind.as_str() {
            "process" => {
                let _ = process::stop_managed_process(&rec.id);
            }
            "terminal" => {
                if can_inspect_live_threads() {
                    let _ = crate::terminal::terminate_terminal_sync(json!({
                        "sessionId": rec.target_id,
                    }));
                }
            }
            "subagent" => {
                if can_inspect_live_threads() {
                    let sub_target = rec.subagent_id.as_deref().unwrap_or(&rec.target_id);
                    let _ = crate::chat::subagents::cancel_subagent_thread(
                        &rec.owner_thread_id,
                        sub_target,
                    );
                }
            }
            "thread" | "teammate" => {
                if can_inspect_live_threads() {
                    crate::chat::cancel_turn(&rec.target_id);
                }
            }
            _ => {}
        }

        emit_background_tasks_updated(&rec.owner_thread_id);
        return Ok(json!({
            "ok": true,
            "stopped": true,
            "task": rec,
        }));
    }
    drop(conn);

    if let Some(owner) = owner_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty())
    {
        if let Some((sub_id, run)) = find_subagent_run_for_owner(&owner, task_id_or_target) {
            let _ = crate::chat::subagents::cancel_subagent_thread(&owner, &sub_id)?;
            emit_background_tasks_updated(&owner);
            let target_id = run
                .get("childThreadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&sub_id);
            return Ok(json!({
                "ok": true,
                "stopped": true,
                "targetKind": "subagent",
                "targetId": target_id,
                "subagentId": sub_id,
            }));
        }
    }

    Err(format!("Background task '{task_id_or_target}' not found"))
}

pub fn unwatch_task(
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
) -> Result<bool, String> {
    unwatch_task_at(&crate::persist::db_path(), task_id_or_target, owner_thread_id)
}

pub fn unwatch_task_at(
    db_path: &Path,
    task_id_or_target: &str,
    owner_thread_id: Option<&str>,
) -> Result<bool, String> {
    let raw = task_id_or_target.trim();
    if raw.is_empty() {
        return Ok(false);
    }
    let stripped = raw
        .strip_prefix("thread:")
        .or_else(|| raw.strip_prefix("session:"))
        .or_else(|| raw.strip_prefix("subagent:"))
        .unwrap_or(raw)
        .trim();
    let owner = owner_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty());

    let mut conn = open_db_at(db_path)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to start unwatch tx: {e}"))?;

    let affected_owners: Vec<String> = if let Some(ref owner_id) = owner {
        let mut stmt = tx
            .prepare(
                "SELECT DISTINCT owner_thread_id
                 FROM background_tasks
                 WHERE owner_thread_id = ?1
                   AND (id = ?2 OR id = ?3 OR target_id = ?2 OR target_id = ?3)",
            )
            .map_err(|e| format!("Failed to prepare unwatch select: {e}"))?;
        let rows = stmt
            .query_map(params![owner_id, raw, stripped], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Failed to query unwatch owners: {e}"))?;
        rows.flatten().collect()
    } else {
        let mut stmt = tx
            .prepare(
                "SELECT DISTINCT owner_thread_id
                 FROM background_tasks
                 WHERE id = ?1 OR id = ?2 OR target_id = ?1 OR target_id = ?2",
            )
            .map_err(|e| format!("Failed to prepare unwatch select: {e}"))?;
        let rows = stmt
            .query_map(params![raw, stripped], |r| r.get::<_, String>(0))
            .map_err(|e| format!("Failed to query unwatch owners: {e}"))?;
        rows.flatten().collect()
    };

    if affected_owners.is_empty() {
        return Ok(false);
    }

    let deleted = if let Some(ref owner_id) = owner {
        tx.execute(
            "DELETE FROM background_tasks
             WHERE owner_thread_id = ?1
               AND (id = ?2 OR id = ?3 OR target_id = ?2 OR target_id = ?3)",
            params![owner_id, raw, stripped],
        )
    } else {
        tx.execute(
            "DELETE FROM background_tasks
             WHERE id = ?1 OR id = ?2 OR target_id = ?1 OR target_id = ?2",
            params![raw, stripped],
        )
    }
    .map_err(|e| format!("Failed to delete watch record: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit unwatch tx: {e}"))?;

    for owner_id in affected_owners {
        emit_background_tasks_updated(&owner_id);
    }
    Ok(deleted > 0)
}

pub fn clear_completed_tasks(owner_thread_id: &str) -> Result<usize, String> {
    clear_completed_tasks_at(&crate::persist::db_path(), owner_thread_id)
}

pub fn clear_completed_tasks_at(db_path: &Path, owner_thread_id: &str) -> Result<usize, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return Ok(0);
    }
    let conn = open_db_at(db_path)?;
    let deleted = conn
        .execute(
            "DELETE FROM background_tasks
             WHERE owner_thread_id = ?1 AND status IN ('done', 'error', 'stopped')",
            params![clean_owner],
        )
        .map_err(|e| format!("Failed to clear completed tasks: {e}"))?;
    if deleted > 0 {
        emit_background_tasks_updated(&clean_owner);
    }
    Ok(deleted)
}

fn extract_thread_summary_snippet(thread_id: &str, state: PresenceState) -> Option<String> {
    match state {
        PresenceState::Blocked => {
            let snippet = read_thread_snapshot(thread_id, false, |t| {
                if let Some(approval) = t.get("pendingApproval").filter(|v| !v.is_null()) {
                    let title = approval
                        .get("title")
                        .or_else(|| approval.get("tool"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Tool approval");
                    let detail = approval
                        .get("command")
                        .or_else(|| approval.get("detail"))
                        .or_else(|| approval.get("text"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    return Some(match detail {
                        Some(d) => format!("Waiting for approval: {title} ({d})"),
                        None => format!("Waiting for approval: {title}"),
                    });
                }
                if let Some(input) = t.get("pendingUserInput").filter(|v| !v.is_null()) {
                    let prompt = input
                        .get("prompt")
                        .or_else(|| input.get("question"))
                        .or_else(|| input.get("title"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Waiting for user input");
                    return Some(prompt.to_string());
                }
                Some("Waiting for user approval or input".to_string())
            });
            snippet.map(|s| truncate_tail_chars(&s, SUMMARY_MAX_CHARS))
        }
        PresenceState::Error => {
            let err_msg = read_thread_snapshot(thread_id, true, |t| {
                t.pointer("/turnFailure/message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            });
            let text = err_msg.unwrap_or_else(|| {
                let final_text = crate::chat::subagents::extract_final_assistant_text(thread_id);
                if !final_text.is_empty() {
                    final_text
                } else {
                    crate::dispatch_wire::protocol::thread_tail(thread_id)
                }
            });
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| truncate_tail_chars(trimmed, SUMMARY_MAX_CHARS))
        }
        PresenceState::Done | PresenceState::Idle => {
            let final_text = crate::chat::subagents::extract_final_assistant_text(thread_id);
            let chosen = if !final_text.trim().is_empty() {
                final_text
            } else {
                crate::dispatch_wire::protocol::thread_tail(thread_id)
            };
            let trimmed = chosen.trim();
            (!trimmed.is_empty()).then(|| truncate_tail_chars(trimmed, SUMMARY_MAX_CHARS))
        }
        PresenceState::Gone => Some("Stopped".to_string()),
        PresenceState::Working | PresenceState::Unknown => None,
    }
}

pub fn on_thread_state_changed(target_thread_id: &str) {
    on_thread_state_changed_at(&crate::persist::db_path(), target_thread_id);
}

pub fn on_thread_state_changed_at(db_path: &Path, target_thread_id: &str) {
    let clean_tid = normalize_thread_id(target_thread_id);
    if clean_tid.is_empty() {
        return;
    }

    let has_watches = open_db_at(db_path)
        .and_then(|conn| {
            conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM background_tasks
                    WHERE target_kind IN ('thread', 'teammate', 'subagent')
                      AND target_id = ?1
                )",
                params![clean_tid],
                |row| row.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|e| e.to_string())
        })
        .unwrap_or(false);

    if !has_watches {
        return;
    }

    let (presence, _block_kind) = if can_inspect_live_threads() {
        crate::dispatch_wire::protocol::thread_presence(&clean_tid)
    } else {
        (PresenceState::Done, None)
    };
    let summary_snippet = if can_inspect_live_threads() {
        extract_thread_summary_snippet(&clean_tid, presence)
    } else {
        None
    };

    on_thread_presence_changed_at(db_path, &clean_tid, presence, summary_snippet.as_deref());
}

pub(crate) fn on_thread_presence_changed_at(
    db_path: &Path,
    target_thread_id: &str,
    presence: PresenceState,
    summary_snippet: Option<&str>,
) {
    let clean_tid = normalize_thread_id(target_thread_id);
    if clean_tid.is_empty() {
        return;
    }
    let now = now_unix_ms();

    let updated_rows = (|| -> Result<Vec<BackgroundTaskRecord>, String> {
        let mut conn = open_db_at(db_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("Failed to start thread state tx: {e}"))?;

        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE target_kind IN ('thread', 'teammate', 'subagent')
               AND target_id = ?1"
        );
        let rows: Vec<BackgroundTaskRecord> = {
            let mut stmt = tx
                .prepare(&sql)
                .map_err(|e| format!("Failed to prepare thread watch query: {e}"))?;
            let mapped = stmt
                .query_map(params![clean_tid], map_row)
                .map_err(|e| format!("Failed to query thread watch rows: {e}"))?;
            mapped.flatten().collect()
        };

        let mut changed = Vec::new();
        for mut row in rows {
            if row.status == "stopped"
                && !matches!(presence, PresenceState::Working | PresenceState::Blocked)
            {
                continue;
            }
            let Some(next_status) = presence_to_watch_status(presence, Some(&row.status)) else {
                continue;
            };

            let next_finished = if is_terminal_status(next_status) {
                row.finished_at_unix_ms.or(Some(now))
            } else {
                None
            };
            let next_last_notified = if next_status == "running" {
                None
            } else {
                row.last_notified_status.clone()
            };
            let next_summary = summary_snippet
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_tail_chars(s, SUMMARY_MAX_CHARS))
                .or_else(|| row.summary.clone());

            tx.execute(
                "UPDATE background_tasks
                 SET status = ?2,
                     summary = ?3,
                     last_notified_status = ?4,
                     updated_at_unix_ms = ?5,
                     finished_at_unix_ms = ?6
                 WHERE id = ?1",
                params![
                    row.id,
                    next_status,
                    next_summary,
                    next_last_notified,
                    now,
                    next_finished,
                ],
            )
            .map_err(|e| format!("Failed to update thread watch row: {e}"))?;

            row.status = next_status.to_string();
            row.summary = next_summary;
            row.last_notified_status = next_last_notified;
            row.updated_at_unix_ms = now;
            row.finished_at_unix_ms = next_finished;
            changed.push(row);
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit thread state tx: {e}"))?;
        Ok(changed)
    })();

    let Ok(rows) = updated_rows else {
        return;
    };
    if rows.is_empty() {
        return;
    }

    let mut emitted_owners = HashSet::new();
    for row in &rows {
        if emitted_owners.insert(row.owner_thread_id.clone()) {
            emit_background_tasks_updated(&row.owner_thread_id);
        }
        evaluate_wakeups_for_row(db_path, row);
    }
}

pub fn on_terminal_exited(session_id: &str, exit_code: i64) {
    on_terminal_exited_at(&crate::persist::db_path(), session_id, exit_code);
}

pub fn on_terminal_exited_at(db_path: &Path, session_id: &str, exit_code: i64) {
    let clean_sid = normalize_target_id("terminal", session_id);
    if clean_sid.is_empty() {
        return;
    }

    let has_watches = open_db_at(db_path)
        .and_then(|conn| {
            conn.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM background_tasks
                    WHERE target_kind = 'terminal' AND target_id = ?1
                )",
                params![clean_sid],
                |row| row.get::<_, i64>(0),
            )
            .map(|v| v != 0)
            .map_err(|e| e.to_string())
        })
        .unwrap_or(false);

    if !has_watches {
        return;
    }

    let tail = if can_inspect_live_threads() {
        crate::dispatch_wire::protocol::terminal_tail(&clean_sid)
    } else {
        String::new()
    };
    let trimmed_tail = tail.trim();
    let snippet = if !trimmed_tail.is_empty() {
        truncate_tail_chars(trimmed_tail, SUMMARY_MAX_CHARS)
    } else {
        format!("Terminal exited with code {exit_code}")
    };
    let now = now_unix_ms();

    let updated_rows = (|| -> Result<Vec<BackgroundTaskRecord>, String> {
        let mut conn = open_db_at(db_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("Failed to start terminal exit tx: {e}"))?;

        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE target_kind = 'terminal' AND target_id = ?1"
        );
        let rows: Vec<BackgroundTaskRecord> = {
            let mut stmt = tx
                .prepare(&sql)
                .map_err(|e| format!("Failed to prepare terminal watch query: {e}"))?;
            let mapped = stmt
                .query_map(params![clean_sid], map_row)
                .map_err(|e| format!("Failed to query terminal watch rows: {e}"))?;
            mapped.flatten().collect()
        };

        let mut changed = Vec::new();
        for mut row in rows {
            let next_status = if row.status == "stopped" {
                "stopped"
            } else if exit_code == 0 {
                "done"
            } else {
                "error"
            };
            let finished_at = row.finished_at_unix_ms.or(Some(now));
            tx.execute(
                "UPDATE background_tasks
                 SET status = ?2,
                     exit_code = ?3,
                     summary = ?4,
                     updated_at_unix_ms = ?5,
                     finished_at_unix_ms = ?6
                 WHERE id = ?1",
                params![
                    row.id,
                    next_status,
                    exit_code,
                    snippet,
                    now,
                    finished_at,
                ],
            )
            .map_err(|e| format!("Failed to update terminal watch row: {e}"))?;

            row.status = next_status.to_string();
            row.exit_code = Some(exit_code as i32);
            row.summary = Some(snippet.clone());
            row.updated_at_unix_ms = now;
            row.finished_at_unix_ms = finished_at;
            changed.push(row);
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit terminal exit tx: {e}"))?;
        Ok(changed)
    })();

    let Ok(rows) = updated_rows else {
        return;
    };
    let mut emitted_owners = HashSet::new();
    for row in &rows {
        if emitted_owners.insert(row.owner_thread_id.clone()) {
            emit_background_tasks_updated(&row.owner_thread_id);
        }
        evaluate_wakeups_for_row(db_path, row);
    }
}

fn format_from_addr(row: &BackgroundTaskRecord) -> String {
    match row.target_kind.as_str() {
        "thread" | "teammate" | "subagent" => format!("thread:{}", row.target_id),
        "terminal" => format!("session:{}", row.target_id),
        "process" => format!("bg:{}", row.id),
        other => format!("{other}:{}", row.target_id),
    }
}

fn build_single_wakeup(row: &BackgroundTaskRecord) -> WakeupNotice {
    let from_addr = format_from_addr(row);
    let mut lines = vec![format!(
        "Background task update: \"{}\" ({}: {}) is now {}.",
        row.title, row.target_kind, row.target_id, row.status
    )];
    if let Some(code) = row.exit_code {
        lines.push(format!("Exit code: {code}"));
    }
    if row.status == "waiting" {
        lines.push(
            "Action needed: the watched target is blocked waiting for approval or user input."
                .to_string(),
        );
    }
    if row.target_kind == "process" {
        lines.push(format!(
            "To inspect full captured output, call `kite_bg_task` with action=\"read\" and task_id=\"{}\".",
            row.id
        ));
    }
    if let Some(ref summary) = row.summary {
        let trimmed = summary.trim();
        if !trimmed.is_empty() {
            lines.push(format!(
                "Summary:\n{}",
                truncate_tail_chars(trimmed, SINGLE_WAKEUP_SUMMARY_CHARS)
            ));
        }
    }
    WakeupNotice {
        owner_thread_id: row.owner_thread_id.clone(),
        from_addr,
        body: lines.join("\n"),
    }
}

fn build_batch_wakeup(
    owner_thread_id: &str,
    batch_group: Option<&str>,
    siblings: &[BackgroundTaskRecord],
) -> WakeupNotice {
    let from_addr = batch_group
        .map(|group| format!("batch:{group}"))
        .or_else(|| siblings.first().map(format_from_addr))
        .unwrap_or_else(|| "background-tasks".to_string());
    let group_label = batch_group
        .map(|g| format!("\"{g}\""))
        .unwrap_or_else(|| "(ungrouped)".to_string());

    let mut lines = vec![format!(
        "Background task batch {group_label} settled ({} task(s)):",
        siblings.len()
    )];
    for member in siblings {
        let mut item = format!(
            "- [{}] {} ({}: {})",
            member.status, member.title, member.target_kind, member.target_id
        );
        if let Some(code) = member.exit_code {
            item.push_str(&format!(" exit={code}"));
        }
        if let Some(ref summary) = member.summary {
            let one_line = summary
                .trim()
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim();
            if !one_line.is_empty() {
                item.push_str(&format!(
                    " — {}",
                    truncate_tail_chars(one_line, BATCH_MEMBER_SUMMARY_CHARS)
                ));
            }
        }
        lines.push(item);
    }
    let body = truncate_tail_chars(&lines.join("\n"), BATCH_DIGEST_MAX_CHARS);
    WakeupNotice {
        owner_thread_id: owner_thread_id.to_string(),
        from_addr,
        body,
    }
}

pub fn evaluate_wakeup_at(
    db_path: &Path,
    row: &BackgroundTaskRecord,
) -> Result<Option<WakeupNotice>, String> {
    let mut conn = open_db_at(db_path)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to begin wakeup evaluation tx: {e}"))?;

    let select_sql = format!("SELECT {SELECT_COLUMNS} FROM background_tasks WHERE id = ?1 LIMIT 1");
    let Ok(current) = tx.query_row(&select_sql, params![row.id], map_row) else {
        return Ok(None);
    };

    if current.wake_policy == "none" || current.status == "running" {
        return Ok(None);
    }
    if current.last_notified_status.as_deref() == Some(current.status.as_str()) {
        return Ok(None);
    }

    if current.status == "waiting" || current.status == "error" {
        tx.execute(
            "UPDATE background_tasks SET last_notified_status = ?2 WHERE id = ?1",
            params![current.id, current.status],
        )
        .map_err(|e| format!("Failed to update last_notified_status: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit single wakeup tx: {e}"))?;
        return Ok(Some(build_single_wakeup(&current)));
    }

    if current.status != "done" && current.status != "stopped" {
        return Ok(None);
    }

    if current.wake_policy != "on_all" {
        tx.execute(
            "UPDATE background_tasks SET last_notified_status = ?2 WHERE id = ?1",
            params![current.id, current.status],
        )
        .map_err(|e| format!("Failed to update last_notified_status: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit on_each wakeup tx: {e}"))?;
        return Ok(Some(build_single_wakeup(&current)));
    }

    let siblings: Vec<BackgroundTaskRecord> = {
        let batch_sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE owner_thread_id = ?1
               AND wake_policy = 'on_all'
               AND batch_group IS ?2
             ORDER BY started_at_unix_ms ASC, id ASC"
        );
        let mut stmt = tx
            .prepare(&batch_sql)
            .map_err(|e| format!("Failed to prepare batch query: {e}"))?;
        let mapped = stmt
            .query_map(params![current.owner_thread_id, current.batch_group], map_row)
            .map_err(|e| format!("Failed to query batch siblings: {e}"))?;
        mapped.flatten().collect()
    };

    if siblings.iter().any(|s| s.status == "running") {
        return Ok(None);
    }

    tx.execute(
        "UPDATE background_tasks
         SET last_notified_status = status
         WHERE owner_thread_id = ?1
           AND wake_policy = 'on_all'
           AND batch_group IS ?2
           AND status != 'running'",
        params![current.owner_thread_id, current.batch_group],
    )
    .map_err(|e| format!("Failed to mark batch siblings notified: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit on_all wakeup tx: {e}"))?;

    Ok(Some(build_batch_wakeup(
        &current.owner_thread_id,
        current.batch_group.as_deref(),
        &siblings,
    )))
}

fn evaluate_wakeups_for_row(db_path: &Path, row: &BackgroundTaskRecord) {
    if let Ok(Some(notice)) = evaluate_wakeup_at(db_path, row) {
        deliver_reactive_wakeup(&notice.owner_thread_id, &notice.from_addr, &notice.body);
    }
}

pub fn deliver_reactive_wakeup(owner_thread_id: &str, from_addr: &str, body: &str) {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() || body.trim().is_empty() {
        return;
    }
    #[cfg(test)]
    if test_wakeup_sink::try_capture(&clean_owner, from_addr, body) {
        return;
    }
    if cfg!(test) && !crate::persist::stores_initialized() {
        return;
    }

    let from_owned = from_addr.to_string();
    let body_owned = body.to_string();
    std::thread::spawn(move || {
        if crate::dispatch_wire::protocol::STOP.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        if crate::dispatch_wire::protocol::is_thread_killed(&clean_owner) {
            return;
        }
        let owner_addr = format!("thread:{clean_owner}");
        let now_ms = crate::dispatch_wire::protocol::now_ms();
        let Ok(mut svc) = crate::dispatch_wire::protocol::service().lock() else {
            return;
        };
        if !crate::dispatch_wire::protocol::guard_online(&svc) {
            return;
        }
        crate::dispatch_wire::protocol::prepare(&mut svc, &owner_addr, None);
        let _receipt = svc.send(crate::dispatch::policy::types::SendInput {
            id: format!("bgwatch:{}:{}:{}", clean_owner, now_ms, uuid::Uuid::new_v4()),
            address: owner_addr,
            body: body_owned,
            caller: Caller::Agent,
            force: false,
            allow_queue: true,
            only_ready: false,
            wrap: Some(true),
            from: from_owned,
            mounted: false,
            source: None,
            label: Some("background-task-wakeup".to_string()),
            now_ms,
            profile_id: None,
            system: true,
            presentation_emitted: false,
        });
    });
}

pub fn reconcile_on_startup() {
    reconcile_on_startup_at(&crate::persist::db_path());
}

pub fn reconcile_on_startup_at(db_path: &Path) {
    let now = now_unix_ms();
    let Ok(conn) = open_db_at(db_path) else {
        return;
    };

    let _ = conn.execute(
        "UPDATE background_tasks
         SET status = 'stopped',
             summary = COALESCE(NULLIF(TRIM(summary), ''), 'Stopped when app restarted'),
             last_notified_status = 'stopped',
             updated_at_unix_ms = ?1,
             finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?1)
         WHERE target_kind IN ('process', 'terminal')
           AND status IN ('running', 'waiting')",
        params![now],
    );

    let active_thread_targets: Vec<String> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT target_id
             FROM background_tasks
             WHERE target_kind IN ('thread', 'teammate', 'subagent')
               AND status IN ('running', 'waiting')",
        ) else {
            return;
        };
        let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
            return;
        };
        rows.flatten().collect()
    };
    drop(conn);

    for tid in active_thread_targets {
        on_thread_state_changed_at(db_path, &tid);
    }
}
