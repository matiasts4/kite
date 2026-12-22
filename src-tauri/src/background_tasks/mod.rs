pub mod process;
pub mod provider_tasks;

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
CREATE TABLE IF NOT EXISTS reactive_reminders (
    id TEXT PRIMARY KEY,
    owner_thread_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    tier TEXT NOT NULL DEFAULT 'now',
    due_at_unix_ms INTEGER,
    target_thread_id TEXT,
    condition_label TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    linked_watch_id TEXT,
    triggered_at_unix_ms INTEGER,
    delivered_tier TEXT,
    created_at_unix_ms INTEGER NOT NULL,
    updated_at_unix_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reactive_reminders_status_due
    ON reactive_reminders (status, kind, due_at_unix_ms);
CREATE INDEX IF NOT EXISTS idx_reactive_reminders_target
    ON reactive_reminders (target_thread_id, status);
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
    #[serde(default)]
    pub stop_requested: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WakeupNotice {
    pub task_ids: Vec<String>,
    pub owner_thread_id: String,
    pub from_addr: String,
    pub body: String,
}

#[cfg(test)]
mod test_wakeup_sink {
    use super::WakeupNotice;
    use std::cell::Cell;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    thread_local! {
        /// Number of live `TestWakeupGuard`s on the current test thread. While non-zero, live
        /// thread presence reconciliation is disabled so synthetic watch targets are not
        /// re-evaluated against process-global stores initialized by unrelated tests.
        static OFFLINE_PRESENCE_DEPTH: Cell<usize> = const { Cell::new(0) };
    }

    pub fn live_presence_offline() -> bool {
        OFFLINE_PRESENCE_DEPTH.with(|depth| depth.get() > 0)
    }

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
            OFFLINE_PRESENCE_DEPTH.with(|depth| depth.set(depth.get() + 1));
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
            OFFLINE_PRESENCE_DEPTH.with(|depth| depth.set(depth.get().saturating_sub(1)));
        }
    }

    pub fn try_capture_with_tasks(
        owner_thread_id: &str,
        from_addr: &str,
        body: &str,
        task_ids: &[String],
    ) -> bool {
        let Ok(mut map) = sinks().lock() else {
            return false;
        };
        let Some(entries) = map.get_mut(owner_thread_id) else {
            return false;
        };
        entries.push(WakeupNotice {
            task_ids: task_ids.to_vec(),
            owner_thread_id: owner_thread_id.to_string(),
            from_addr: from_addr.to_string(),
            body: body.to_string(),
        });
        true
    }

    #[allow(dead_code)]
    pub fn try_capture(owner_thread_id: &str, from_addr: &str, body: &str) -> bool {
        try_capture_with_tasks(owner_thread_id, from_addr, body, &[])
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

pub const SUBAGENT_WATCH_REJECT_MSG: &str =
    "Subagents are tracked natively via kite_subagent_wait / kite_subagent_read and are not background tasks.";

/// Returns `true` when `target_id` refers to a delegated subagent child thread
/// (carrying `parentThreadId`, `subagentRole`, `sideChat + startedByAgent`, or referenced
/// inside any parent's `subagentRuns`) or a cross-host `remote:<node>:thread:<tid>` address.
pub fn is_subagent_watch_target(target_id: &str) -> bool {
    let raw = target_id.trim();
    if raw.is_empty() {
        return false;
    }
    if raw.starts_with("subagent:") || raw.starts_with("remote:") {
        return true;
    }
    let clean = raw.strip_prefix("thread:").unwrap_or(raw).trim();
    if clean.is_empty() {
        return false;
    }
    let Ok(all) = crate::persist::threads().lock() else {
        return false;
    };
    if let Some(t) = all
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(clean))
    {
        let has_parent = t
            .get("parentThreadId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        let has_role = t
            .get("subagentRole")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        let is_agent_side = t.get("sideChat").and_then(Value::as_bool) == Some(true)
            && t.get("startedByAgent").and_then(Value::as_bool) == Some(true);
        if has_parent || has_role || is_agent_side {
            return true;
        }
    }
    all.iter().any(|parent| {
        parent
            .get("subagentRuns")
            .and_then(Value::as_array)
            .is_some_and(|runs| {
                runs.iter().any(|r| {
                    r.get("childThreadId").and_then(Value::as_str) == Some(clean)
                        || r.get("subagentId").and_then(Value::as_str) == Some(clean)
                })
            })
    })
}

fn collect_known_subagent_thread_ids(extra_runs: Option<&[Value]>) -> HashSet<String> {
    let mut ids = HashSet::new();
    if let Some(runs) = extra_runs {
        for r in runs {
            for key in ["childThreadId", "subagentId"] {
                if let Some(id) = r
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    if let Ok(all) = crate::persist::threads().lock() {
        for t in all.iter() {
            if let Some(tid) = t
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let has_parent = t
                    .get("parentThreadId")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                let has_role = t
                    .get("subagentRole")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                let is_agent_side = t.get("sideChat").and_then(Value::as_bool) == Some(true)
                    && t.get("startedByAgent").and_then(Value::as_bool) == Some(true);
                if has_parent || has_role || is_agent_side {
                    ids.insert(tid.to_string());
                }
            }
            if let Some(runs) = t.get("subagentRuns").and_then(Value::as_array) {
                for r in runs {
                    for key in ["childThreadId", "subagentId"] {
                        if let Some(id) = r
                            .get(key)
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            ids.insert(id.to_string());
                        }
                    }
                }
            }
        }
    }
    ids
}

fn normalize_target_kind(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "thread" => Ok("thread"),
        "teammate" => Ok("teammate"),
        "process" => Ok("process"),
        "terminal" => Ok("terminal"),
        "provider_task" => Ok("provider_task"),
        "subagent" => Err(SUBAGENT_WATCH_REJECT_MSG.to_string()),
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

    let stop_requested = target_kind == "provider_task"
        && status == "running"
        && last_notified_status.as_deref() == Some(provider_tasks::STOP_REQUESTED_MARKER);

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
        stop_requested,
    })
}

fn query_daemon_process_info(task_id: &str, max_chars: usize) -> Option<(bool, Option<u32>, Option<String>)> {
    if !can_inspect_live_threads() || !crate::core_daemon::is_external_daemon_owner() {
        return None;
    }
    let res = crate::core_daemon::send_core_daemon_rpc(
        "bg_task.process_info",
        Some(json!({ "taskId": task_id, "maxChars": max_chars })),
    )
    .ok()?;
    let running = res.get("running").and_then(Value::as_bool).unwrap_or(false);
    let pid = res.get("pid").and_then(Value::as_u64).map(|p| p as u32);
    let tail = res
        .get("outputTail")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some((running, pid, tail))
}

fn enrich_live_process_fields(rec: &mut BackgroundTaskRecord) -> bool {
    if rec.target_kind != "process" || rec.status != "running" {
        return false;
    }
    if process::is_process_running(&rec.id) {
        rec.pid = process::get_process_pid(&rec.id);
        if let Some(tail) = process::read_process_tail(&rec.id, LIVE_TAIL_PREVIEW_CHARS) {
            if !tail.is_empty() {
                rec.output_tail = Some(tail);
            }
        }
        return true;
    }
    if let Some((running, pid, tail)) = query_daemon_process_info(&rec.id, LIVE_TAIL_PREVIEW_CHARS) {
        if running {
            rec.pid = pid;
            if tail.is_some() {
                rec.output_tail = tail;
            }
            return true;
        }
    }
    false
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
    #[cfg(test)]
    if test_wakeup_sink::live_presence_offline() {
        return false;
    }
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
        "thread" | "teammate" => {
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
                if process::is_process_running(id)
                    || query_daemon_process_info(id, 0).is_some_and(|(running, _, _)| running)
                {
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
    if kind == "thread" && is_subagent_watch_target(target_id) {
        return Err(SUBAGENT_WATCH_REJECT_MSG.to_string());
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
            stop_requested: false,
        }
    };

    tx.commit()
        .map_err(|e| format!("Failed to commit watch record: {e}"))?;
    drop(conn);
    emit_background_tasks_updated(&clean_owner);
    if is_terminal_status(&record.status) || record.status == "waiting" {
        evaluate_wakeups_for_row(db_path, &record);
    }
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
        stop_requested: false,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn spawn_background_process_with_wait(
    owner_thread_id: &str,
    command: &str,
    cwd: &str,
    label: Option<&str>,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    max_chars: usize,
) -> Result<(BackgroundTaskRecord, Option<process::WaitOutcome>), String> {
    spawn_background_process_with_wait_at(
        &crate::persist::db_path(),
        owner_thread_id,
        command,
        cwd,
        label,
        wake_policy,
        batch_group,
        wait_for,
        wait_ms,
        timeout_ms,
        max_chars,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn spawn_background_process_with_wait_at(
    db_path: &Path,
    owner_thread_id: &str,
    command: &str,
    cwd: &str,
    label: Option<&str>,
    wake_policy: Option<&str>,
    batch_group: Option<&str>,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    max_chars: usize,
) -> Result<(BackgroundTaskRecord, Option<process::WaitOutcome>), String> {
    process::validate_wait_for(wait_for)?;
    let mut rec = spawn_background_process_at(
        db_path,
        owner_thread_id,
        command,
        cwd,
        label,
        wake_policy,
        batch_group,
    )?;

    let wants_wait =
        wait_for.is_some_and(|s| !s.trim().is_empty()) || wait_ms.is_some_and(|ms| ms > 0);
    if !wants_wait {
        return Ok((rec, None));
    }

    let effective_max = if max_chars == 0 {
        DEFAULT_READ_MAX_CHARS
    } else {
        max_chars
    };
    let outcome = process::wait_for_process_output(
        &rec.id,
        wait_for,
        wait_ms,
        timeout_ms,
        None,
        effective_max,
    )?;

    if outcome.exited {
        if let Ok(conn) = open_db_at(db_path) {
            if let Some(latest) = find_task_in_conn(&conn, &rec.id, Some(&rec.owner_thread_id)) {
                rec.status = latest.status;
                rec.exit_code = latest.exit_code.or(outcome.exit_code);
                rec.summary = latest.summary;
                rec.updated_at_unix_ms = latest.updated_at_unix_ms;
                rec.finished_at_unix_ms = latest.finished_at_unix_ms;
            }
        }
        if rec.exit_code.is_none() {
            rec.exit_code = outcome.exit_code;
        }
    }
    if !outcome.output.is_empty() {
        rec.output_tail = Some(truncate_tail_chars(&outcome.output, LIVE_TAIL_PREVIEW_CHARS));
    }

    Ok((rec, Some(outcome)))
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
    _include_subagents: bool,
) -> Value {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    }
    list_tasks_for_owner_with_runs_at(db_path, &clean_owner, None)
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
           AND target_kind != 'subagent'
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

    let known_subagent_ids = if all_db_rows.iter().any(|r| r.target_kind == "thread") {
        collect_known_subagent_thread_ids(subagent_runs)
    } else {
        HashSet::new()
    };

    let live_reconcile = can_inspect_live_threads();
    let mut stale_thread_updates: Vec<(String, &'static str, Option<String>)> = Vec::new();
    let mut stale_process_ids: Vec<String> = Vec::new();
    let mut visible: Vec<BackgroundTaskRecord> = Vec::new();
    for mut rec in all_db_rows {
        if rec.target_kind == "thread"
            && (rec.target_id.starts_with("remote:") || known_subagent_ids.contains(&rec.target_id))
        {
            continue;
        }
        if rec.target_kind == "process" && rec.status == "running" {
            let alive = enrich_live_process_fields(&mut rec);
            // Allow a short grace period right after DB insert before managed_processes registers the child.
            if !alive && live_reconcile && now.saturating_sub(rec.started_at_unix_ms) >= 5_000 {
                rec.status = "stopped".to_string();
                rec.summary = rec
                    .summary
                    .take()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| Some("Process is no longer running".to_string()));
                rec.finished_at_unix_ms = rec.finished_at_unix_ms.or(Some(now));
                rec.updated_at_unix_ms = now;
                stale_process_ids.push(rec.id.clone());
            }
        } else if rec.target_kind == "provider_task" && rec.status == "running" {
            provider_tasks::enrich_provider_task_output(&mut rec);
        } else if matches!(rec.target_kind.as_str(), "thread" | "teammate")
            && is_active_status(&rec.status)
            && live_reconcile
        {
            let (presence, _) = crate::dispatch_wire::protocol::thread_presence(&rec.target_id);
            if let Some(next_status) = presence_to_watch_status(presence, Some(&rec.status)) {
                if next_status != rec.status {
                    let next_summary = extract_thread_summary_snippet(&rec.target_id, presence)
                        .or_else(|| rec.summary.clone());
                    rec.status = next_status.to_string();
                    rec.summary = next_summary.clone();
                    rec.updated_at_unix_ms = now;
                    if is_terminal_status(next_status) {
                        rec.finished_at_unix_ms = rec.finished_at_unix_ms.or(Some(now));
                    }
                    stale_thread_updates.push((rec.id.clone(), next_status, next_summary));
                }
            }
        }

        let include = if is_active_status(&rec.status) {
            true
        } else {
            let settled_at = rec.finished_at_unix_ms.unwrap_or(rec.updated_at_unix_ms);
            settled_at >= cutoff
        };
        if include {
            visible.push(rec);
        }
    }

    for stale_id in stale_process_ids {
        let _ = conn.execute(
            "UPDATE background_tasks
             SET status = 'stopped',
                 summary = COALESCE(NULLIF(TRIM(summary), ''), 'Process is no longer running'),
                 last_notified_status = COALESCE(last_notified_status, 'stopped'),
                 updated_at_unix_ms = ?2,
                 finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?2)
             WHERE id = ?1 AND status = 'running'",
            params![stale_id, now],
        );
    }
    for (task_id, next_status, next_summary) in stale_thread_updates {
        let next_finished = is_terminal_status(next_status).then_some(now);
        let _ = conn.execute(
            "UPDATE background_tasks
             SET status = ?2,
                 summary = COALESCE(?3, summary),
                 updated_at_unix_ms = ?4,
                 finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?5)
             WHERE id = ?1",
            params![task_id, next_status, next_summary, now, next_finished],
        );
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
         WHERE target_kind != 'subagent'
         ORDER BY CASE WHEN status IN ('running', 'waiting') THEN 0 ELSE 1 END ASC,
                  updated_at_unix_ms DESC
         LIMIT ?1"
    );
    let mut raw_rows = Vec::new();
    if let Ok(mut stmt) = conn.prepare(&sql) {
        if let Ok(mapped) = stmt.query_map(params![effective_limit as i64], map_row) {
            for rec in mapped.flatten() {
                raw_rows.push(rec);
            }
        }
    }
    let known_subagent_ids = if raw_rows.iter().any(|r| r.target_kind == "thread") {
        collect_known_subagent_thread_ids(None)
    } else {
        HashSet::new()
    };
    let mut rows = Vec::with_capacity(raw_rows.len());
    for mut rec in raw_rows {
        if rec.target_kind == "thread"
            && (rec.target_id.starts_with("remote:") || known_subagent_ids.contains(&rec.target_id))
        {
            continue;
        }
        let _ = enrich_live_process_fields(&mut rec);
        rows.push(rec);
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

    let mut rec = find_task_in_conn(&conn, task_id_or_target, owner_thread_id)
        .filter(|r| {
            r.target_kind != "subagent"
                && !(r.target_kind == "thread" && is_subagent_watch_target(&r.target_id))
        })
        .ok_or_else(|| format!("Background task '{task_id_or_target}' not found"))?;

    let _ = enrich_live_process_fields(&mut rec);

    let raw_output = match rec.target_kind.as_str() {
        "process" => process::read_process_tail(&rec.id, effective_max)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                query_daemon_process_info(&rec.id, effective_max).and_then(|(_, _, tail)| tail)
            })
            .or_else(|| rec.summary.clone())
            .unwrap_or_default(),
        "provider_task" => provider_tasks::read_provider_task_log_tail(
            &rec.id,
            &rec.target_id,
            effective_max,
            None,
        )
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
        "thread" | "teammate" => {
            let live_or_final = if !can_inspect_live_threads() {
                String::new()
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

pub fn read_task_detail_with_wait(
    task_id: &str,
    caller_thread_id: Option<&str>,
    max_chars: usize,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    read_task_detail_with_wait_at(
        &crate::persist::db_path(),
        task_id,
        caller_thread_id,
        max_chars,
        wait_for,
        wait_ms,
        timeout_ms,
    )
}

pub fn read_task_detail_with_wait_at(
    db_path: &Path,
    task_id: &str,
    caller_thread_id: Option<&str>,
    max_chars: usize,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    process::validate_wait_for(wait_for)?;
    let effective_max = if max_chars == 0 {
        DEFAULT_READ_MAX_CHARS
    } else {
        max_chars
    };
    let wants_wait =
        wait_for.is_some_and(|s| !s.trim().is_empty()) || wait_ms.is_some_and(|ms| ms > 0);
    if !wants_wait {
        return read_task_detail_at(db_path, task_id, caller_thread_id, effective_max);
    }

    let rec = {
        let conn = open_db_at(db_path)?;
        find_task_in_conn(&conn, task_id, caller_thread_id)
            .filter(|r| {
                r.target_kind != "subagent"
                    && !(r.target_kind == "thread" && is_subagent_watch_target(&r.target_id))
            })
            .ok_or_else(|| format!("Background task '{task_id}' not found"))?
    };

    if rec.target_kind == "process"
        && (rec.status == "running" || process::is_process_running(&rec.id))
    {
        if let Ok(outcome) = process::wait_for_process_output(
            &rec.id,
            wait_for,
            wait_ms,
            timeout_ms,
            None,
            effective_max,
        ) {
            let mut detail =
                read_task_detail_at(db_path, task_id, caller_thread_id, effective_max)?;
            if let Some(obj) = detail.as_object_mut() {
                let output = truncate_tail_chars(&outcome.output, effective_max);
                if !output.is_empty() {
                    obj.insert("output".to_string(), json!(output));
                }
                if let Some(task_obj) = obj.get_mut("task").and_then(Value::as_object_mut) {
                    if !outcome.output.is_empty() {
                        task_obj.insert(
                            "outputTail".to_string(),
                            json!(truncate_tail_chars(
                                &outcome.output,
                                LIVE_TAIL_PREVIEW_CHARS
                            )),
                        );
                    }
                    if outcome.exited {
                        if let Some(code) = outcome.exit_code {
                            task_obj.insert("exitCode".to_string(), json!(code));
                        }
                    }
                }
                obj.insert("wait".to_string(), json!(outcome));
            }
            return Ok(detail);
        }
    }

    read_task_detail_at(db_path, task_id, caller_thread_id, effective_max)
}

pub fn write_task_stdin(
    task_id: &str,
    caller_thread_id: Option<&str>,
    input: &str,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    max_chars: usize,
) -> Result<Value, String> {
    write_task_stdin_at(
        &crate::persist::db_path(),
        task_id,
        caller_thread_id,
        input,
        wait_for,
        wait_ms,
        timeout_ms,
        max_chars,
    )
}

pub fn write_task_stdin_at(
    db_path: &Path,
    task_id: &str,
    caller_thread_id: Option<&str>,
    input: &str,
    wait_for: Option<&str>,
    wait_ms: Option<u64>,
    timeout_ms: Option<u64>,
    max_chars: usize,
) -> Result<Value, String> {
    process::validate_wait_for(wait_for)?;
    let rec = {
        let conn = open_db_at(db_path)?;
        find_task_in_conn(&conn, task_id, caller_thread_id)
            .filter(|r| {
                r.target_kind != "subagent"
                    && !(r.target_kind == "thread" && is_subagent_watch_target(&r.target_id))
            })
            .ok_or_else(|| format!("Background task '{task_id}' not found"))?
    };

    if rec.target_kind != "process" {
        return Err(format!(
            "Background task '{}' is of kind '{}'; stdin write is only supported for process tasks",
            rec.id, rec.target_kind
        ));
    }

    let effective_max = if max_chars == 0 {
        DEFAULT_READ_MAX_CHARS
    } else {
        max_chars
    };
    let outcome = process::write_process_stdin(
        &rec.id,
        input,
        wait_for,
        wait_ms,
        timeout_ms,
        effective_max,
    )?;

    Ok(json!({
        "task_id": rec.id,
        "written_bytes": input.len(),
        "matched": outcome.matched,
        "timed_out": outcome.timed_out,
        "exited": outcome.exited,
        "exit_code": outcome.exit_code,
        "wait_for": outcome.wait_for,
        "output": outcome.output,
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
        if rec.target_kind == "provider_task" {
            drop(conn);
            return provider_tasks::stop_provider_task_at(db_path, &rec);
        }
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
                let stopped_local = process::stop_managed_process(&rec.id).unwrap_or(false);
                if !stopped_local
                    && can_inspect_live_threads()
                    && crate::core_daemon::is_external_daemon_owner()
                {
                    let _ = crate::core_daemon::send_core_daemon_rpc(
                        "bg_task.stop",
                        Some(json!({ "taskId": rec.id })),
                    );
                }
            }
            "terminal" => {
                if can_inspect_live_threads() {
                    let _ = crate::terminal::terminate_terminal_sync(json!({
                        "sessionId": rec.target_id,
                    }));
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

    let now = now_unix_ms();
    // Mark provider_task rows as dismissed instead of deleting so subsequent log syncs cannot resurrect them.
    let updated_provider = if let Some(ref owner_id) = owner {
        tx.execute(
            "UPDATE background_tasks
             SET status = 'stopped',
                 summary = 'Dismissed by user',
                 last_notified_status = 'dismissed',
                 updated_at_unix_ms = ?1,
                 finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?1)
             WHERE owner_thread_id = ?2
               AND target_kind = 'provider_task'
               AND (id = ?3 OR id = ?4 OR target_id = ?3 OR target_id = ?4)",
            params![now, owner_id, raw, stripped],
        )
    } else {
        tx.execute(
            "UPDATE background_tasks
             SET status = 'stopped',
                 summary = 'Dismissed by user',
                 last_notified_status = 'dismissed',
                 updated_at_unix_ms = ?1,
                 finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?1)
             WHERE target_kind = 'provider_task'
               AND (id = ?2 OR id = ?3 OR target_id = ?2 OR target_id = ?3)",
            params![now, raw, stripped],
        )
    }
    .map_err(|e| format!("Failed to dismiss provider_task record: {e}"))?;

    let deleted = if let Some(ref owner_id) = owner {
        tx.execute(
            "DELETE FROM background_tasks
             WHERE owner_thread_id = ?1
               AND target_kind != 'provider_task'
               AND (id = ?2 OR id = ?3 OR target_id = ?2 OR target_id = ?3)",
            params![owner_id, raw, stripped],
        )
    } else {
        tx.execute(
            "DELETE FROM background_tasks
             WHERE target_kind != 'provider_task'
               AND (id = ?1 OR id = ?2 OR target_id = ?1 OR target_id = ?2)",
            params![raw, stripped],
        )
    }
    .map_err(|e| format!("Failed to delete watch record: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit unwatch tx: {e}"))?;
    drop(conn);

    for owner_id in affected_owners {
        emit_background_tasks_updated(&owner_id);
    }
    Ok(updated_provider + deleted > 0)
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
    drop(conn);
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
    if !can_inspect_live_threads() {
        return;
    }
    on_thread_state_changed_at(&crate::persist::db_path(), target_thread_id);
}

pub fn on_thread_state_changed_at(db_path: &Path, target_thread_id: &str) {
    let clean_tid = normalize_thread_id(target_thread_id);
    if clean_tid.is_empty() {
        return;
    }

    let (has_target_watches, has_pending_owner_wakeups, has_condition_reminders) = open_db_at(db_path)
        .and_then(|conn| {
            let target_watch = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM background_tasks
                        WHERE target_kind IN ('thread', 'teammate')
                          AND target_id = ?1
                    )",
                    params![clean_tid],
                    |row| row.get::<_, i64>(0),
                )
                .map(|v| v != 0)
                .map_err(|e| e.to_string())?;
            let pending_owner = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM background_tasks
                        WHERE owner_thread_id = ?1
                          AND wake_policy != 'none'
                          AND status IN ('done', 'stopped', 'error', 'waiting')
                          AND (last_notified_status IS NULL OR last_notified_status != status)
                    )",
                    params![clean_tid],
                    |row| row.get::<_, i64>(0),
                )
                .map(|v| v != 0)
                .map_err(|e| e.to_string())?;
            let cond_reminders = conn
                .query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM reactive_reminders
                        WHERE kind = 'condition'
                          AND status = 'pending'
                          AND target_thread_id = ?1
                    )",
                    params![clean_tid],
                    |row| row.get::<_, i64>(0),
                )
                .map(|v| v != 0)
                .map_err(|e| e.to_string())?;
            Ok((target_watch, pending_owner, cond_reminders))
        })
        .unwrap_or((false, false, false));

    if !has_target_watches && !has_pending_owner_wakeups && !has_condition_reminders {
        return;
    }

    let (presence, _block_kind) = if can_inspect_live_threads() {
        crate::dispatch_wire::protocol::thread_presence(&clean_tid)
    } else {
        (PresenceState::Done, None)
    };

    if has_target_watches || has_condition_reminders {
        let summary_snippet = if can_inspect_live_threads() {
            extract_thread_summary_snippet(&clean_tid, presence)
        } else {
            None
        };
        on_thread_presence_changed_at(db_path, &clean_tid, presence, summary_snippet.as_deref());
    }

    if has_pending_owner_wakeups && !matches!(presence, PresenceState::Blocked | PresenceState::Gone) {
        flush_pending_owner_wakeups_at(db_path, &clean_tid);
    }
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
             WHERE target_kind IN ('thread', 'teammate')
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
        evaluate_condition_reminders_for_thread_at(db_path, &clean_tid, presence, summary_snippet);
        return;
    };
    if !rows.is_empty() {
        let mut emitted_owners = HashSet::new();
        for row in &rows {
            if emitted_owners.insert(row.owner_thread_id.clone()) {
                emit_background_tasks_updated(&row.owner_thread_id);
            }
            evaluate_wakeups_for_row(db_path, row);
        }
    }
    evaluate_condition_reminders_for_thread_at(db_path, &clean_tid, presence, summary_snippet);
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
        task_ids: vec![row.id.clone()],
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
        task_ids: siblings.iter().map(|s| s.id.clone()).collect(),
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

    if siblings
        .iter()
        .any(|s| matches!(s.status.as_str(), "running" | "waiting"))
    {
        return Ok(None);
    }

    tx.execute(
        "UPDATE background_tasks
         SET last_notified_status = status
         WHERE owner_thread_id = ?1
           AND wake_policy = 'on_all'
           AND batch_group IS ?2
           AND status NOT IN ('running', 'waiting')",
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

pub fn revert_notified_status_at(db_path: &Path, task_ids: &[String]) {
    if task_ids.is_empty() {
        return;
    }
    let Ok(mut conn) = open_db_at(db_path) else {
        return;
    };
    let Ok(tx) = conn.transaction_with_behavior(TransactionBehavior::Immediate) else {
        return;
    };
    for id in task_ids {
        let clean = id.trim();
        if clean.is_empty() {
            continue;
        }
        let _ = tx.execute(
            "UPDATE background_tasks SET last_notified_status = NULL WHERE id = ?1",
            params![clean],
        );
    }
    let _ = tx.commit();
}

pub fn flush_pending_owner_wakeups_at(db_path: &Path, owner_thread_id: &str) {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return;
    }
    let pending: Vec<BackgroundTaskRecord> = {
        let Ok(conn) = open_db_at(db_path) else {
            return;
        };
        let sql = format!(
            "SELECT {SELECT_COLUMNS}
             FROM background_tasks
             WHERE owner_thread_id = ?1
               AND wake_policy != 'none'
               AND status IN ('done', 'stopped', 'error', 'waiting')
               AND (last_notified_status IS NULL OR last_notified_status != status)
             ORDER BY updated_at_unix_ms ASC, id ASC"
        );
        let Ok(mut stmt) = conn.prepare(&sql) else {
            return;
        };
        let Ok(rows) = stmt.query_map(params![clean_owner], map_row) else {
            return;
        };
        rows.flatten().collect()
    };
    for row in &pending {
        evaluate_wakeups_for_row(db_path, row);
    }
}

pub(crate) fn receipt_delivery_failed(receipt: &crate::dispatch::types::Receipt) -> bool {
    use crate::dispatch::types::ReceiptStatus;
    !matches!(
        receipt.status,
        ReceiptStatus::Queued | ReceiptStatus::Submitted | ReceiptStatus::Settled
    ) || receipt.error.is_some()
}

fn evaluate_wakeups_for_row(db_path: &Path, row: &BackgroundTaskRecord) {
    if let Ok(Some(notice)) = evaluate_wakeup_at(db_path, row) {
        deliver_reactive_wakeup_at(db_path, &notice);
    }
}

pub fn deliver_reactive_wakeup_at(db_path: &Path, notice: &WakeupNotice) {
    let clean_owner = normalize_thread_id(&notice.owner_thread_id);
    if clean_owner.is_empty() || notice.body.trim().is_empty() {
        return;
    }
    #[cfg(test)]
    if test_wakeup_sink::try_capture_with_tasks(
        &clean_owner,
        &notice.from_addr,
        &notice.body,
        &notice.task_ids,
    ) {
        return;
    }
    if !can_inspect_live_threads() {
        return;
    }

    let db_path_owned = db_path.to_path_buf();
    let task_ids = notice.task_ids.clone();
    let from_owned = notice.from_addr.clone();
    let body_owned = notice.body.clone();
    std::thread::spawn(move || {
        if crate::dispatch_wire::protocol::STOP.load(std::sync::atomic::Ordering::SeqCst) {
            if !task_ids.is_empty() {
                revert_notified_status_at(&db_path_owned, &task_ids);
            }
            return;
        }
        if crate::dispatch_wire::protocol::is_thread_killed(&clean_owner) {
            return;
        }
        let owner_addr = format!("thread:{clean_owner}");
        let now_ms = crate::dispatch_wire::protocol::now_ms();
        let should_revert = {
            let Ok(mut svc) = crate::dispatch_wire::protocol::service().lock() else {
                if !task_ids.is_empty() {
                    revert_notified_status_at(&db_path_owned, &task_ids);
                }
                return;
            };
            if !crate::dispatch_wire::protocol::guard_online(&svc) {
                true
            } else {
                crate::dispatch_wire::protocol::prepare(&mut svc, &owner_addr, None);
                let receipt = svc.send(crate::dispatch::policy::types::SendInput {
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
                receipt_delivery_failed(&receipt)
            }
        };
        if should_revert && !task_ids.is_empty() {
            revert_notified_status_at(&db_path_owned, &task_ids);
        }
    });
}

pub fn deliver_reactive_wakeup(owner_thread_id: &str, from_addr: &str, body: &str) {
    let notice = WakeupNotice {
        task_ids: Vec::new(),
        owner_thread_id: owner_thread_id.to_string(),
        from_addr: from_addr.to_string(),
        body: body.to_string(),
    };
    deliver_reactive_wakeup_at(&crate::persist::db_path(), &notice);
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
        "DELETE FROM background_tasks WHERE target_kind = 'subagent'",
        [],
    );

    let _ = conn.execute(
        "UPDATE background_tasks
         SET status = 'stopped',
             summary = COALESCE(NULLIF(TRIM(summary), ''), 'Stopped when app restarted'),
             last_notified_status = 'stopped',
             updated_at_unix_ms = ?1,
             finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?1)
         WHERE target_kind IN ('process', 'terminal', 'provider_task')
           AND status IN ('running', 'waiting')",
        params![now],
    );

    let active_thread_targets: Vec<String> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT DISTINCT target_id
             FROM background_tasks
             WHERE target_kind IN ('thread', 'teammate')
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
    let _ = evaluate_due_reminders_at(db_path, now);
}

// ============================================================================
// S3: Reactive Time-Based & Condition-Based Reminders
// ============================================================================

const REMINDER_SELECT_COLUMNS: &str = "
    id,
    owner_thread_id,
    agent_id,
    kind,
    title,
    message,
    tier,
    due_at_unix_ms,
    target_thread_id,
    condition_label,
    status,
    linked_watch_id,
    triggered_at_unix_ms,
    delivered_tier,
    created_at_unix_ms,
    updated_at_unix_ms
";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReactiveReminderRecord {
    pub id: String,
    pub owner_thread_id: String,
    pub agent_id: String,
    pub kind: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub tier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_at_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition_label: Option<String>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_watch_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub triggered_at_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivered_tier: Option<String>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

fn map_reminder_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReactiveReminderRecord> {
    Ok(ReactiveReminderRecord {
        id: row.get(0)?,
        owner_thread_id: row.get(1)?,
        agent_id: row.get(2)?,
        kind: row.get(3)?,
        title: row.get(4)?,
        message: row.get(5)?,
        tier: row.get(6)?,
        due_at_unix_ms: row.get(7)?,
        target_thread_id: row.get(8)?,
        condition_label: row.get(9)?,
        status: row.get(10)?,
        linked_watch_id: row.get(11)?,
        triggered_at_unix_ms: row.get(12)?,
        delivered_tier: row.get(13)?,
        created_at_unix_ms: row.get(14)?,
        updated_at_unix_ms: row.get(15)?,
    })
}

fn normalize_reminder_tier(raw: Option<&str>) -> crate::notifications::NotificationTier {
    match raw {
        Some(val) if !val.trim().is_empty() => {
            crate::notifications::NotificationTier::from_str_lossy(val)
        }
        _ => crate::notifications::NotificationTier::Now,
    }
}

fn civil_from_days(days_since_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn parse_clock_time_parts(text: &str) -> Option<(u32, u32)> {
    let lower = text.trim().to_ascii_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();
    for (idx, tok) in tokens.iter().enumerate() {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != ':');
        if clean.is_empty() {
            continue;
        }
        let next_ampm = tokens
            .get(idx + 1)
            .map(|s| s.trim_matches(|c: char| !c.is_ascii_alphabetic()))
            .filter(|s| matches!(*s, "am" | "pm"));
        let (core, ampm) = if let Some(stripped) = clean.strip_suffix("am") {
            (stripped, Some("am"))
        } else if let Some(stripped) = clean.strip_suffix("pm") {
            (stripped, Some("pm"))
        } else {
            (clean, next_ampm)
        };
        if let Some((h_str, m_str)) = core.split_once(':') {
            if let (Ok(mut h), Ok(m)) = (h_str.parse::<u32>(), m_str.parse::<u32>()) {
                if m < 60 && h <= 23 {
                    if ampm == Some("pm") && h < 12 {
                        h += 12;
                    } else if ampm == Some("am") && h == 12 {
                        h = 0;
                    }
                    return Some((h, m));
                }
            }
        } else if core.chars().all(|c| c.is_ascii_digit()) {
            let prev = idx.checked_sub(1).and_then(|i| tokens.get(i).copied());
            let prev2 = idx.checked_sub(2).and_then(|i| tokens.get(i).copied());
            let preceded_by_time_cue =
                matches!(prev, Some("las" | "la" | "at"))
                    || (matches!(prev, Some("a")) && matches!(prev2, Some("mañana" | "manana" | "hoy")))
                    || ampm.is_some();
            if preceded_by_time_cue {
                if let Ok(mut h) = core.parse::<u32>() {
                    if h <= 23 {
                        if ampm == Some("pm") && h < 12 {
                            h += 12;
                        } else if ampm == Some("am") && h == 12 {
                            h = 0;
                        }
                        return Some((h, 0));
                    }
                }
            }
        }
    }
    None
}

fn parse_iso_date_time(raw: &str, default_offset_minutes: i32) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.len() < 10 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    if bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return None;
    }
    let year: i64 = trimmed[0..4].parse().ok()?;
    let month: u32 = trimmed[5..7].parse().ok()?;
    let day: u32 = trimmed[8..10].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let rest = trimmed[10..].trim();
    let rest = rest
        .strip_prefix('T')
        .or_else(|| rest.strip_prefix('t'))
        .unwrap_or(rest)
        .trim();
    let (hour, min, sec, offset_mins) = if rest.is_empty() {
        (9u32, 0u32, 0u32, default_offset_minutes)
    } else {
        let (time_part, offset_mins) = if let Some(base) = rest.strip_suffix('Z').or_else(|| rest.strip_suffix('z')) {
            (base, 0)
        } else if let Some(pos) = rest.rfind(['+', '-']) {
            if pos >= 5 {
                let sign = if &rest[pos..=pos] == "-" { -1 } else { 1 };
                let off_str = &rest[pos + 1..];
                let parsed_off = if let Some((oh, om)) = off_str.split_once(':') {
                    oh.parse::<i32>().ok().zip(om.parse::<i32>().ok()).map(|(h, m)| sign * (h * 60 + m))
                } else if off_str.len() == 4 {
                    off_str[0..2].parse::<i32>().ok().zip(off_str[2..4].parse::<i32>().ok()).map(|(h, m)| sign * (h * 60 + m))
                } else {
                    None
                };
                if let Some(off) = parsed_off {
                    (&rest[..pos], off)
                } else {
                    (rest, default_offset_minutes)
                }
            } else {
                (rest, default_offset_minutes)
            }
        } else {
            (rest, default_offset_minutes)
        };
        let parts: Vec<&str> = time_part.split(':').collect();
        if parts.len() < 2 {
            return None;
        }
        let h: u32 = parts[0].parse().ok()?;
        let m: u32 = parts[1].parse().ok()?;
        let s: u32 = parts
            .get(2)
            .and_then(|p| p.split('.').next())
            .and_then(|p| p.parse().ok())
            .unwrap_or(0);
        if h > 23 || m > 59 || s > 59 {
            return None;
        }
        (h, m, s, offset_mins)
    };
    let days = days_from_civil(year, month, day);
    let local_secs = days * 86_400 + (hour as i64) * 3_600 + (min as i64) * 60 + (sec as i64);
    let utc_secs = local_secs - (offset_mins as i64) * 60;
    Some(utc_secs * 1000)
}

/// Parses natural-language Spanish/English time phrases (e.g. `"mañana a las 10"`,
/// `"en 30 minutos"`, `"tomorrow at 9:30am"`, `"in 2 hours"`, ISO-8601, or unix ms)
/// into a UTC unix timestamp in milliseconds.
pub fn parse_reminder_due_at_ms_with_offset(
    raw: &str,
    now_unix_ms: i64,
    tz_offset_minutes: i32,
) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(num) = trimmed.parse::<i64>() {
        if num >= 1_000_000_000_000 {
            return Some(num);
        }
        if num >= 1_000_000_000 {
            return Some(num * 1000);
        }
    }
    if let Some(iso) = parse_iso_date_time(trimmed, tz_offset_minutes) {
        return Some(iso);
    }

    let lower = trimmed.to_ascii_lowercase();
    let tokens: Vec<&str> = lower.split_whitespace().collect();

    // Relative offset: "en 15 minutos", "in 2 hours", etc.
    for (idx, tok) in tokens.iter().enumerate() {
        if matches!(*tok, "en" | "in") {
            if let Some(qty) = tokens.get(idx + 1).and_then(|s| s.parse::<i64>().ok()) {
                if let Some(unit) = tokens.get(idx + 2).map(|u| u.trim_matches(|c: char| !c.is_ascii_alphabetic())) {
                    let mult_ms = match unit {
                        "s" | "sec" | "secs" | "second" | "seconds" | "seg" | "segundo" | "segundos" => Some(1_000i64),
                        "m" | "min" | "mins" | "minute" | "minutes" | "minuto" | "minutos" => Some(60_000i64),
                        "h" | "hr" | "hrs" | "hour" | "hours" | "hora" | "horas" => Some(3_600_000i64),
                        "d" | "day" | "days" | "dia" | "dias" | "día" | "días" => Some(86_400_000i64),
                        _ => None,
                    };
                    if let Some(m) = mult_ms {
                        return Some(now_unix_ms.saturating_add(qty.saturating_mul(m)));
                    }
                }
            }
        }
    }

    let local_now_ms = now_unix_ms + (tz_offset_minutes as i64) * 60_000;
    let local_days = local_now_ms.div_euclid(86_400_000);
    let (year, month, day) = civil_from_days(local_days);

    let mentions_tomorrow = lower.contains("mañana") || lower.contains("manana") || lower.contains("tomorrow");
    let mentions_today = lower.contains("hoy") || lower.contains("today");
    let clock = parse_clock_time_parts(&lower);

    if mentions_tomorrow {
        let (h, m) = clock.unwrap_or((9, 0));
        let target_days = days_from_civil(year, month, day) + 1;
        let local_secs = target_days * 86_400 + (h as i64) * 3_600 + (m as i64) * 60;
        return Some((local_secs - (tz_offset_minutes as i64) * 60) * 1000);
    }

    if let Some((h, m)) = clock {
        let base_days = days_from_civil(year, month, day);
        let mut local_secs = base_days * 86_400 + (h as i64) * 3_600 + (m as i64) * 60;
        let mut utc_ms = (local_secs - (tz_offset_minutes as i64) * 60) * 1000;
        if !mentions_today && utc_ms <= now_unix_ms {
            local_secs += 86_400;
            utc_ms = (local_secs - (tz_offset_minutes as i64) * 60) * 1000;
        }
        return Some(utc_ms);
    }

    None
}

pub fn parse_reminder_due_at_ms(raw: &str, now_unix_ms: i64) -> Option<i64> {
    parse_reminder_due_at_ms_with_offset(raw, now_unix_ms, 0)
}

pub fn create_time_reminder(
    owner_thread_id: &str,
    agent_id: Option<&str>,
    title: &str,
    message: Option<&str>,
    due_at_unix_ms: i64,
    tier: Option<&str>,
) -> Result<ReactiveReminderRecord, String> {
    create_time_reminder_at(
        &crate::persist::db_path(),
        owner_thread_id,
        agent_id,
        title,
        message,
        due_at_unix_ms,
        tier,
    )
}

pub fn create_time_reminder_at(
    db_path: &Path,
    owner_thread_id: &str,
    agent_id: Option<&str>,
    title: &str,
    message: Option<&str>,
    due_at_unix_ms: i64,
    tier: Option<&str>,
) -> Result<ReactiveReminderRecord, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return Err("ownerThreadId is required.".to_string());
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("title is required.".to_string());
    }
    if due_at_unix_ms <= 0 {
        return Err("dueAtUnixMs must be positive.".to_string());
    }
    let resolved_agent = agent_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        .to_string();
    let clean_message = message
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(clean_title.to_string()));
    let resolved_tier = normalize_reminder_tier(tier).as_str().to_string();
    let now = now_unix_ms();
    let id = format!("rem_{}", uuid::Uuid::new_v4().simple());

    let conn = open_db_at(db_path)?;
    conn.execute(
        "INSERT INTO reactive_reminders (
            id, owner_thread_id, agent_id, kind, title, message, tier,
            due_at_unix_ms, target_thread_id, condition_label, status,
            linked_watch_id, triggered_at_unix_ms, delivered_tier,
            created_at_unix_ms, updated_at_unix_ms
        ) VALUES (?1, ?2, ?3, 'time', ?4, ?5, ?6, ?7, NULL, NULL, 'pending', NULL, NULL, NULL, ?8, ?8)",
        params![
            id,
            clean_owner,
            resolved_agent,
            clean_title,
            clean_message,
            resolved_tier,
            due_at_unix_ms,
            now
        ],
    )
    .map_err(|e| format!("Failed to persist time reminder: {e}"))?;
    drop(conn);

    emit_background_tasks_updated(&clean_owner);

    Ok(ReactiveReminderRecord {
        id,
        owner_thread_id: clean_owner,
        agent_id: resolved_agent,
        kind: "time".to_string(),
        title: clean_title.to_string(),
        message: clean_message,
        tier: resolved_tier,
        due_at_unix_ms: Some(due_at_unix_ms),
        target_thread_id: None,
        condition_label: None,
        status: "pending".to_string(),
        linked_watch_id: None,
        triggered_at_unix_ms: None,
        delivered_tier: None,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    })
}

pub fn create_condition_reminder(
    owner_thread_id: &str,
    agent_id: Option<&str>,
    title: &str,
    message: Option<&str>,
    target_thread_id: Option<&str>,
    condition_label: Option<&str>,
    tier: Option<&str>,
) -> Result<ReactiveReminderRecord, String> {
    create_condition_reminder_at(
        &crate::persist::db_path(),
        owner_thread_id,
        agent_id,
        title,
        message,
        target_thread_id,
        condition_label,
        tier,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn create_condition_reminder_at(
    db_path: &Path,
    owner_thread_id: &str,
    agent_id: Option<&str>,
    title: &str,
    message: Option<&str>,
    target_thread_id: Option<&str>,
    condition_label: Option<&str>,
    tier: Option<&str>,
) -> Result<ReactiveReminderRecord, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    if clean_owner.is_empty() {
        return Err("ownerThreadId is required.".to_string());
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("title is required.".to_string());
    }
    let clean_target = target_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty());
    let clean_condition = condition_label
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            clean_target
                .as_ref()
                .map(|tid| format!("When thread {tid} finishes"))
        });
    if clean_target.is_none() && clean_condition.is_none() {
        return Err("targetThreadId or conditionLabel is required for condition reminders.".to_string());
    }

    let linked_watch_id = if let Some(ref tid) = clean_target {
        let watch = register_watch_with_presence_at(
            db_path,
            &clean_owner,
            "thread",
            tid,
            clean_title,
            true,
            Some("none"),
            None,
            Some(PresenceState::Working),
        )?;
        Some(watch.id)
    } else {
        None
    };

    let resolved_agent = agent_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        .to_string();
    let clean_message = message
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(clean_title.to_string()));
    let resolved_tier = normalize_reminder_tier(tier).as_str().to_string();
    let now = now_unix_ms();
    let id = format!("rem_{}", uuid::Uuid::new_v4().simple());

    let conn = open_db_at(db_path)?;
    conn.execute(
        "INSERT INTO reactive_reminders (
            id, owner_thread_id, agent_id, kind, title, message, tier,
            due_at_unix_ms, target_thread_id, condition_label, status,
            linked_watch_id, triggered_at_unix_ms, delivered_tier,
            created_at_unix_ms, updated_at_unix_ms
        ) VALUES (?1, ?2, ?3, 'condition', ?4, ?5, ?6, NULL, ?7, ?8, 'pending', ?9, NULL, NULL, ?10, ?10)",
        params![
            id,
            clean_owner,
            resolved_agent,
            clean_title,
            clean_message,
            resolved_tier,
            clean_target,
            clean_condition,
            linked_watch_id,
            now
        ],
    )
    .map_err(|e| format!("Failed to persist condition reminder: {e}"))?;
    drop(conn);

    emit_background_tasks_updated(&clean_owner);

    Ok(ReactiveReminderRecord {
        id,
        owner_thread_id: clean_owner,
        agent_id: resolved_agent,
        kind: "condition".to_string(),
        title: clean_title.to_string(),
        message: clean_message,
        tier: resolved_tier,
        due_at_unix_ms: None,
        target_thread_id: clean_target,
        condition_label: clean_condition,
        status: "pending".to_string(),
        linked_watch_id,
        triggered_at_unix_ms: None,
        delivered_tier: None,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    })
}

pub fn list_reminders(
    owner_thread_id: Option<&str>,
    status: Option<&str>,
) -> Result<Vec<ReactiveReminderRecord>, String> {
    list_reminders_at(&crate::persist::db_path(), owner_thread_id, status)
}

pub fn list_reminders_at(
    db_path: &Path,
    owner_thread_id: Option<&str>,
    status: Option<&str>,
) -> Result<Vec<ReactiveReminderRecord>, String> {
    let conn = open_db_at(db_path)?;
    let clean_owner = owner_thread_id
        .map(normalize_thread_id)
        .filter(|s| !s.is_empty());
    let clean_status = status
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(|s| s.to_ascii_lowercase());

    let sql = match (clean_owner.is_some(), clean_status.is_some()) {
        (true, true) => format!(
            "SELECT {REMINDER_SELECT_COLUMNS} FROM reactive_reminders
             WHERE owner_thread_id = ?1 AND status = ?2
             ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
                      COALESCE(due_at_unix_ms, created_at_unix_ms) ASC"
        ),
        (true, false) => format!(
            "SELECT {REMINDER_SELECT_COLUMNS} FROM reactive_reminders
             WHERE owner_thread_id = ?1
             ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
                      COALESCE(due_at_unix_ms, created_at_unix_ms) ASC"
        ),
        (false, true) => format!(
            "SELECT {REMINDER_SELECT_COLUMNS} FROM reactive_reminders
             WHERE status = ?1
             ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
                      COALESCE(due_at_unix_ms, created_at_unix_ms) ASC"
        ),
        (false, false) => format!(
            "SELECT {REMINDER_SELECT_COLUMNS} FROM reactive_reminders
             ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END ASC,
                      COALESCE(due_at_unix_ms, created_at_unix_ms) ASC"
        ),
    };

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to prepare reminders query: {e}"))?;
    let rows: Vec<ReactiveReminderRecord> = match (clean_owner, clean_status) {
        (Some(o), Some(s)) => stmt
            .query_map(params![o, s], map_reminder_row)
            .map_err(|e| e.to_string())?
            .flatten()
            .collect(),
        (Some(o), None) => stmt
            .query_map(params![o], map_reminder_row)
            .map_err(|e| e.to_string())?
            .flatten()
            .collect(),
        (None, Some(s)) => stmt
            .query_map(params![s], map_reminder_row)
            .map_err(|e| e.to_string())?
            .flatten()
            .collect(),
        (None, None) => stmt
            .query_map([], map_reminder_row)
            .map_err(|e| e.to_string())?
            .flatten()
            .collect(),
    };
    Ok(rows)
}

pub fn cancel_reminder(reminder_id: &str) -> Result<ReactiveReminderRecord, String> {
    cancel_reminder_at(&crate::persist::db_path(), reminder_id)
}

pub fn cancel_reminder_at(
    db_path: &Path,
    reminder_id: &str,
) -> Result<ReactiveReminderRecord, String> {
    let clean_id = reminder_id.trim();
    if clean_id.is_empty() {
        return Err("reminderId is required.".to_string());
    }
    let now = now_unix_ms();
    let mut conn = open_db_at(db_path)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to start cancel reminder tx: {e}"))?;
    let sql = format!("SELECT {REMINDER_SELECT_COLUMNS} FROM reactive_reminders WHERE id = ?1 LIMIT 1");
    let mut rec = tx
        .query_row(&sql, params![clean_id], map_reminder_row)
        .map_err(|_| format!("Reminder '{clean_id}' not found."))?;
    tx.execute(
        "UPDATE reactive_reminders SET status = 'canceled', updated_at_unix_ms = ?2 WHERE id = ?1",
        params![clean_id, now],
    )
    .map_err(|e| format!("Failed to cancel reminder: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit cancel reminder tx: {e}"))?;
    drop(conn);

    rec.status = "canceled".to_string();
    rec.updated_at_unix_ms = now;
    emit_background_tasks_updated(&rec.owner_thread_id);
    Ok(rec)
}

fn deliver_triggered_reminder_at(
    db_path: &Path,
    reminder: &ReactiveReminderRecord,
    extra_summary: Option<&str>,
) -> String {
    let requested_tier = normalize_reminder_tier(Some(&reminder.tier));
    let outcome = crate::notifications::resolve_notification_tier_with_cap(
        crate::persist::ARGOS_PRIMARY_AGENT_ID,
        requested_tier,
        reminder.triggered_at_unix_ms.unwrap_or_else(now_unix_ms),
        crate::notifications::DEFAULT_NOW_PUSH_DAILY_CAP_PER_SOURCE,
    );
    let effective_tier = outcome.effective_tier;
    let base_msg = reminder
        .message
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&reminder.title);
    let body_text = match extra_summary.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => format!("{base_msg}\n{extra}"),
        None => base_msg.to_string(),
    };

    if can_inspect_live_threads() {
        let _ = crate::notifications::upsert_agent_proactive_notification_with_resolved_tier(
            &reminder.id,
            crate::persist::ARGOS_PRIMARY_AGENT_ID,
            "Argos",
            "argosReminder",
            &reminder.title,
            &body_text,
            false,
            outcome.clone(),
            false,
        );
    }

    if effective_tier == crate::notifications::NotificationTier::Now {
        let notice = WakeupNotice {
            task_ids: vec![reminder.id.clone()],
            owner_thread_id: reminder.owner_thread_id.clone(),
            from_addr: reminder
                .target_thread_id
                .as_ref()
                .map(|tid| format!("thread:{tid}"))
                .unwrap_or_else(|| format!("reminder:{}", reminder.id)),
            body: format!("Argos reminder: {} — {}", reminder.title, body_text),
        };
        deliver_reactive_wakeup_at(db_path, &notice);
    }

    effective_tier.as_str().to_string()
}

pub fn evaluate_due_reminders(now_unix_ms_opt: Option<i64>) -> Result<Vec<ReactiveReminderRecord>, String> {
    evaluate_due_reminders_at(
        &crate::persist::db_path(),
        now_unix_ms_opt.unwrap_or_else(now_unix_ms),
    )
}

pub fn evaluate_due_reminders_at(
    db_path: &Path,
    now_ms_val: i64,
) -> Result<Vec<ReactiveReminderRecord>, String> {
    let mut conn = open_db_at(db_path)?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("Failed to start due reminders tx: {e}"))?;

    let sql = format!(
        "SELECT {REMINDER_SELECT_COLUMNS}
         FROM reactive_reminders
         WHERE kind = 'time'
           AND status = 'pending'
           AND due_at_unix_ms IS NOT NULL
           AND due_at_unix_ms <= ?1
         ORDER BY due_at_unix_ms ASC"
    );
    let due: Vec<ReactiveReminderRecord> = {
        let mut stmt = tx.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![now_ms_val], map_reminder_row)
            .map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };

    let mut triggered = Vec::new();
    for mut rem in due {
        let changed = tx
            .execute(
                "UPDATE reactive_reminders
                 SET status = 'triggered',
                     triggered_at_unix_ms = ?2,
                     updated_at_unix_ms = ?2
                 WHERE id = ?1 AND status = 'pending'",
                params![rem.id, now_ms_val],
            )
            .map_err(|e| e.to_string())?;
        if changed > 0 {
            rem.status = "triggered".to_string();
            rem.triggered_at_unix_ms = Some(now_ms_val);
            rem.updated_at_unix_ms = now_ms_val;
            triggered.push(rem);
        }
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit due reminders tx: {e}"))?;
    drop(conn);

    if triggered.is_empty() {
        return Ok(triggered);
    }

    let mut emitted_owners = HashSet::new();
    for rem in &mut triggered {
        let delivered = deliver_triggered_reminder_at(db_path, rem, None);
        rem.delivered_tier = Some(delivered.clone());
        if let Ok(conn) = open_db_at(db_path) {
            let _ = conn.execute(
                "UPDATE reactive_reminders SET delivered_tier = ?2 WHERE id = ?1",
                params![rem.id, delivered],
            );
        }
        if emitted_owners.insert(rem.owner_thread_id.clone()) {
            emit_background_tasks_updated(&rem.owner_thread_id);
        }
    }
    Ok(triggered)
}

pub(crate) fn evaluate_condition_reminders_for_thread_at(
    db_path: &Path,
    target_thread_id: &str,
    presence: PresenceState,
    summary_snippet: Option<&str>,
) {
    if !matches!(
        presence,
        PresenceState::Done | PresenceState::Error | PresenceState::Gone | PresenceState::Idle
    ) {
        return;
    }
    let clean_tid = normalize_thread_id(target_thread_id);
    if clean_tid.is_empty() {
        return;
    }
    let now = now_unix_ms();

    let triggered = (|| -> Result<Vec<ReactiveReminderRecord>, String> {
        let mut conn = open_db_at(db_path)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let sql = format!(
            "SELECT {REMINDER_SELECT_COLUMNS}
             FROM reactive_reminders
             WHERE kind = 'condition'
               AND status = 'pending'
               AND target_thread_id = ?1
             ORDER BY created_at_unix_ms ASC"
        );
        let matching: Vec<ReactiveReminderRecord> = {
            let mut stmt = tx.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![clean_tid], map_reminder_row)
                .map_err(|e| e.to_string())?;
            rows.flatten().collect()
        };
        let mut out = Vec::new();
        for mut rem in matching {
            let changed = tx
                .execute(
                    "UPDATE reactive_reminders
                     SET status = 'triggered',
                         triggered_at_unix_ms = ?2,
                         updated_at_unix_ms = ?2
                     WHERE id = ?1 AND status = 'pending'",
                    params![rem.id, now],
                )
                .map_err(|e| e.to_string())?;
            if changed > 0 {
                rem.status = "triggered".to_string();
                rem.triggered_at_unix_ms = Some(now);
                rem.updated_at_unix_ms = now;
                out.push(rem);
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(out)
    })();

    let Ok(mut reminders) = triggered else {
        return;
    };
    if reminders.is_empty() {
        return;
    }
    let mut emitted_owners = HashSet::new();
    for rem in &mut reminders {
        let delivered = deliver_triggered_reminder_at(db_path, rem, summary_snippet);
        rem.delivered_tier = Some(delivered.clone());
        if let Ok(conn) = open_db_at(db_path) {
            let _ = conn.execute(
                "UPDATE reactive_reminders SET delivered_tier = ?2 WHERE id = ?1",
                params![rem.id, delivered],
            );
        }
        if emitted_owners.insert(rem.owner_thread_id.clone()) {
            emit_background_tasks_updated(&rem.owner_thread_id);
        }
    }
}
