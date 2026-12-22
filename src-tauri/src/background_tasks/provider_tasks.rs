use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::chat::runtime::antigravity_fallback::{
    classify_system_message, extract_background_task_id, extract_manage_task_status_updates,
    extract_unquoted_arg_str, is_provider_bg_task_tool, parse_transcript_step_line,
    tool_call_is_daemon, SystemMessageKind, TranscriptStep, TranscriptToolCall,
};
use crate::chat::subagents::antigravity_brain_logs_dir;
use crate::dispatch::mcp::truncate_tail_chars;

use super::{
    emit_background_tasks_updated, find_task_in_conn, map_row, normalize_thread_id, now_unix_ms,
    open_db_at, BackgroundTaskRecord, LIVE_TAIL_PREVIEW_CHARS, SELECT_COLUMNS, SUMMARY_MAX_CHARS,
};

pub const PROVIDER_ANTIGRAVITY: &str = "antigravity";
pub const STOP_REQUESTED_MARKER: &str = "stop_requested";
const MAX_TASK_LOG_READ_BYTES: u64 = 64 * 1024;
const MAX_TASK_TITLE_CHARS: usize = 64;
const MAX_TASK_COMMAND_CHARS: usize = 512;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderTaskMeta {
    pub provider: String,
    pub task_id: String,
    pub title: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub is_daemon: bool,
    pub started_at_unix_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProjectedProviderTask {
    task_id: String,
    title: String,
    command: Option<String>,
    cwd: Option<String>,
    status: &'static str,
    summary: Option<String>,
    started_at_unix_ms: i64,
    finished_at_unix_ms: Option<i64>,
}

pub fn provider_task_record_id(owner_thread_id: &str, provider: &str, task_id: &str) -> String {
    let clean_owner = normalize_thread_id(owner_thread_id);
    let clean_provider = provider.trim().to_ascii_lowercase();
    let clean_task = task_id.trim();
    format!("provider:{clean_provider}:{clean_owner}:{clean_task}")
}

fn infer_session_id_from_logs_dir(logs_dir: &Path) -> Option<String> {
    let sys_dir = logs_dir.parent()?;
    if sys_dir.file_name().and_then(|n| n.to_str()) != Some(".system_generated") {
        return None;
    }
    let session_dir = sys_dir.parent()?;
    let name = session_dir.file_name()?.to_str()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

fn task_id_matches_session(task_id: &str, expected_session_id: Option<&str>) -> bool {
    let Some(expected) = expected_session_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some((prefix, segment)) = task_id.trim().split_once('/') else {
        return false;
    };
    prefix == expected
        && !segment.is_empty()
        && !segment.contains('/')
        && !segment.contains('\\')
        && !segment.contains("..")
}

pub fn is_stop_requested(rec: &BackgroundTaskRecord) -> bool {
    rec.target_kind == "provider_task"
        && rec.status == "running"
        && rec.last_notified_status.as_deref() == Some(STOP_REQUESTED_MARKER)
}

fn validate_provider_record(record_id: &str) -> &'static str {
    let _ = record_id;
    PROVIDER_ANTIGRAVITY
}

fn clamp_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let keep = max_chars.saturating_sub(3);
    let prefix: String = trimmed.chars().take(keep).collect();
    format!("{prefix}...")
}

fn first_non_empty_line(raw: &str) -> Option<&str> {
    raw.lines().map(str::trim).find(|line| !line.is_empty())
}

fn extract_tool_call_task_fields(
    tc: &TranscriptToolCall,
) -> (String, Option<String>, Option<String>, bool) {
    let (_, clean_name) = crate::acp::strip_mcp_prefix(&tc.name, &Value::Null);
    let lower = clean_name.to_ascii_lowercase();
    let is_daemon = tool_call_is_daemon(tc);
    let cwd = extract_unquoted_arg_str(&tc.args, &["Cwd", "cwd"]);

    if lower == "schedule" {
        let cron = extract_unquoted_arg_str(&tc.args, &["CronExpression", "cronExpression"]);
        let duration = extract_unquoted_arg_str(&tc.args, &["DurationSeconds", "durationSeconds"]);
        let prompt = extract_unquoted_arg_str(&tc.args, &["Prompt", "prompt"]);
        let title = if let Some(ref c) = cron {
            clamp_chars(&format!("Schedule: {c}"), MAX_TASK_TITLE_CHARS)
        } else if let Some(ref d) = duration {
            clamp_chars(&format!("Timer: {d}s"), MAX_TASK_TITLE_CHARS)
        } else if let Some(line) = prompt.as_deref().and_then(first_non_empty_line) {
            clamp_chars(line, MAX_TASK_TITLE_CHARS)
        } else {
            "Scheduled task".to_string()
        };
        let command = cron
            .or_else(|| duration.map(|d| format!("timer:{d}s")))
            .or(prompt)
            .map(|s| clamp_chars(&s, MAX_TASK_COMMAND_CHARS));
        return (title, command, cwd, is_daemon);
    }

    let summary = extract_unquoted_arg_str(&tc.args, &["toolSummary", "label", "summary"]);
    let cmd_line =
        extract_unquoted_arg_str(&tc.args, &["CommandLine", "command_line", "command", "cmd"]);
    let title = summary
        .as_deref()
        .and_then(first_non_empty_line)
        .or_else(|| cmd_line.as_deref().and_then(first_non_empty_line))
        .map(|s| clamp_chars(s, MAX_TASK_TITLE_CHARS))
        .unwrap_or_else(|| {
            if is_daemon {
                "Background server".to_string()
            } else {
                "Background command".to_string()
            }
        });
    let command = cmd_line.map(|s| clamp_chars(&s, MAX_TASK_COMMAND_CHARS));
    (title, command, cwd, is_daemon)
}

fn resolve_antigravity_task_log_path(
    target_id: &str,
    fallback_logs_dir: Option<&Path>,
) -> Option<PathBuf> {
    let trimmed = target_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (conv_opt, segment) = match trimmed.rsplit_once('/') {
        Some((conv, seg)) => (Some(conv.trim()), seg.trim()),
        None => (None, trimmed),
    };
    if segment.is_empty()
        || segment.contains("..")
        || segment.contains('/')
        || segment.contains('\\')
        || segment.contains(':')
    {
        return None;
    }
    let logs_dir = if let Some(dir) = fallback_logs_dir {
        dir.to_path_buf()
    } else if let Some(conv) = conv_opt {
        antigravity_brain_logs_dir(conv)?
    } else {
        return None;
    };
    let tasks_dir = logs_dir.parent()?.join("tasks");
    let candidate = tasks_dir.join(format!("{segment}.log"));
    candidate.is_file().then_some(candidate)
}

pub fn read_provider_task_log_tail(
    record_id: &str,
    target_id: &str,
    max_chars: usize,
    fallback_logs_dir: Option<&Path>,
) -> Option<String> {
    if max_chars == 0 {
        return None;
    }
    let _ = validate_provider_record(record_id);
    let path = resolve_antigravity_task_log_path(target_id, fallback_logs_dir)?;
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let start = len.saturating_sub(MAX_TASK_LOG_READ_BYTES);
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        return None;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    if buf.is_empty() {
        return None;
    }
    let text = String::from_utf8_lossy(&buf);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_tail_chars(trimmed, max_chars))
}

pub fn enrich_provider_task_output(rec: &mut BackgroundTaskRecord) {
    if rec.target_kind != "provider_task" || rec.status != "running" {
        return;
    }
    if let Some(tail) =
        read_provider_task_log_tail(&rec.id, &rec.target_id, LIVE_TAIL_PREVIEW_CHARS, None)
    {
        rec.output_tail = Some(tail);
    }
}

fn upsert_provider_task_in_conn(
    conn: &Connection,
    owner_thread_id: &str,
    meta: &ProviderTaskMeta,
    status: &str,
    summary: Option<&str>,
    finished_at_unix_ms: Option<i64>,
    insert_only_if_active: bool,
) -> Result<bool, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    let clean_task_id = meta.task_id.trim();
    if clean_owner.is_empty() || clean_task_id.is_empty() {
        return Ok(false);
    }
    let record_id = provider_task_record_id(&clean_owner, &meta.provider, clean_task_id);
    let now = now_unix_ms();
    let started_at = if meta.started_at_unix_ms > 0 {
        meta.started_at_unix_ms
    } else {
        now
    };
    let clean_summary = summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_tail_chars(s, SUMMARY_MAX_CHARS));
    let is_active = matches!(status, "running" | "waiting");

    let select_sql = format!(
        "SELECT {SELECT_COLUMNS} FROM background_tasks WHERE id = ?1 AND owner_thread_id = ?2 LIMIT 1"
    );
    let existing = conn
        .query_row(&select_sql, params![record_id, clean_owner], map_row)
        .ok();

    if let Some(row) = existing {
        // Never resurrect a settled task or overwrite an explicit user dismissal.
        if row.status == "stopped" && row.last_notified_status.as_deref() == Some("dismissed") {
            return Ok(false);
        }
        if is_active && matches!(row.status.as_str(), "done" | "error" | "stopped") {
            return Ok(false);
        }
        let next_title = if !meta.title.trim().is_empty()
            && row.title != meta.title
            && matches!(
                row.title.as_str(),
                "Background command" | "Background server" | "Scheduled task"
            ) {
            meta.title.trim().to_string()
        } else {
            row.title.clone()
        };
        let next_command = row.command.clone().or_else(|| meta.command.clone());
        let next_cwd = row.cwd.clone().or_else(|| meta.cwd.clone());
        let next_summary = clean_summary.clone().or_else(|| row.summary.clone());
        let next_finished = if is_active {
            None
        } else {
            row.finished_at_unix_ms.or(finished_at_unix_ms).or(Some(now))
        };
        let next_last_notified = if is_active {
            row.last_notified_status.clone()
        } else {
            Some(status.to_string())
        };
        let changed = row.status != status
            || row.title != next_title
            || row.command != next_command
            || row.cwd != next_cwd
            || row.summary != next_summary
            || row.finished_at_unix_ms != next_finished
            || row.last_notified_status != next_last_notified;
        if !changed {
            return Ok(false);
        }
        conn.execute(
            "UPDATE background_tasks
             SET title = ?2,
                 status = ?3,
                 command = ?4,
                 cwd = ?5,
                 summary = ?6,
                 last_notified_status = ?7,
                 updated_at_unix_ms = ?8,
                 finished_at_unix_ms = ?9
             WHERE id = ?1 AND owner_thread_id = ?10",
            params![
                record_id,
                next_title,
                status,
                next_command,
                next_cwd,
                next_summary,
                next_last_notified,
                now,
                next_finished,
                clean_owner,
            ],
        )
        .map_err(|e| format!("Failed to update provider_task row: {e}"))?;
        return Ok(true);
    }

    if insert_only_if_active && !is_active {
        return Ok(false);
    }

    let final_finished = if is_active {
        None
    } else {
        finished_at_unix_ms.or(Some(now))
    };
    let last_notified = (!is_active).then(|| status.to_string());
    conn.execute(
        "INSERT INTO background_tasks (
            id, owner_thread_id, target_kind, target_id, title, status, outlive,
            wake_policy, batch_group, command, cwd, exit_code, summary,
            last_notified_status, started_at_unix_ms, updated_at_unix_ms, finished_at_unix_ms
        ) VALUES (?1, ?2, 'provider_task', ?3, ?4, ?5, 1, 'none', NULL, ?6, ?7, NULL, ?8, ?9, ?10, ?11, ?12)",
        params![
            record_id,
            clean_owner,
            clean_task_id,
            meta.title.trim(),
            status,
            meta.command,
            meta.cwd,
            clean_summary,
            last_notified,
            started_at,
            now,
            final_finished,
        ],
    )
    .map_err(|e| format!("Failed to insert provider_task row: {e}"))?;
    Ok(true)
}

pub fn upsert_provider_task_at(
    db_path: &Path,
    owner_thread_id: &str,
    meta: &ProviderTaskMeta,
) -> Result<bool, String> {
    let conn = open_db_at(db_path)?;
    let changed = upsert_provider_task_in_conn(&conn, owner_thread_id, meta, "running", None, None, false)?;
    drop(conn);
    if changed {
        emit_background_tasks_updated(owner_thread_id);
    }
    Ok(changed)
}

pub fn settle_provider_task_at(
    db_path: &Path,
    owner_thread_id: &str,
    provider: &str,
    task_id: &str,
    status: &str,
    summary: Option<&str>,
) -> Result<bool, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    let clean_task_id = task_id.trim();
    if clean_owner.is_empty() || clean_task_id.is_empty() {
        return Ok(false);
    }
    let normalized_status = match status {
        "done" | "error" | "stopped" => status,
        _ => "done",
    };
    let record_id = provider_task_record_id(&clean_owner, provider, clean_task_id);
    let now = now_unix_ms();
    let clean_summary = summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_tail_chars(s, SUMMARY_MAX_CHARS));

    let conn = open_db_at(db_path)?;
    let changed = conn
        .execute(
            "UPDATE background_tasks
             SET status = ?2,
                 summary = COALESCE(?3, summary),
                 last_notified_status = ?2,
                 updated_at_unix_ms = ?4,
                 finished_at_unix_ms = COALESCE(finished_at_unix_ms, ?4)
             WHERE id = ?1
               AND owner_thread_id = ?5
               AND status IN ('running', 'waiting')",
            params![record_id, normalized_status, clean_summary, now, clean_owner],
        )
        .map_err(|e| format!("Failed to settle provider_task row: {e}"))?;
    drop(conn);

    if changed > 0 {
        emit_background_tasks_updated(&clean_owner);
    }
    Ok(changed > 0)
}

fn collect_projected_tasks_from_steps(
    steps: &[TranscriptStep],
    expected_session_id: Option<&str>,
) -> Vec<ProjectedProviderTask> {
    let mut tool_calls_by_step: HashMap<i64, TranscriptToolCall> = HashMap::new();
    let mut manage_task_steps: HashMap<i64, (String, Option<String>)> = HashMap::new();
    let mut tasks_by_id: HashMap<String, ProjectedProviderTask> = HashMap::new();
    let mut task_start_step: HashMap<String, i64> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut known_subagent_ids: HashSet<String> = HashSet::new();
    let mut invoke_steps: HashSet<i64> = HashSet::new();

    for step in steps {
        match step.step_type.as_str() {
            "PLANNER_RESPONSE" => {
                for (idx, tc) in step.tool_calls.iter().enumerate() {
                    let expected = step.step_index + 1 + idx as i64;
                    let (_, clean) = crate::acp::strip_mcp_prefix(&tc.name, &Value::Null);
                    let clean_lower = clean.to_ascii_lowercase();
                    if clean_lower == "invoke_subagent" {
                        invoke_steps.insert(expected);
                    } else if clean_lower == "manage_task" {
                        let action = extract_unquoted_arg_str(&tc.args, &["Action", "action"])
                            .unwrap_or_default()
                            .to_ascii_lowercase();
                        let tid = extract_unquoted_arg_str(&tc.args, &["TaskId", "task_id", "taskId"]);
                        manage_task_steps.insert(expected, (action, tid));
                    }
                    tool_calls_by_step.insert(expected, tc.clone());
                }
            }
            "GENERIC" => {
                if invoke_steps.contains(&step.step_index) {
                    if let Some(obj) = crate::acp::parse_output_json(Some(&step.content)) {
                        if let Some(cid) = obj
                            .get("conversationId")
                            .or_else(|| obj.get("conversation_id"))
                            .and_then(Value::as_str)
                        {
                            known_subagent_ids.insert(cid.trim().to_string());
                        }
                    }
                    continue;
                }
                if let Some(task_id) = extract_background_task_id(&step.content) {
                    let Some(tc) = tool_calls_by_step.get(&step.step_index) else {
                        continue;
                    };
                    if !is_provider_bg_task_tool(&tc.name)
                        || known_subagent_ids.contains(&task_id)
                        || !task_id_matches_session(&task_id, expected_session_id)
                    {
                        continue;
                    }
                    let (title, command, cwd, _is_daemon) = extract_tool_call_task_fields(tc);
                    let started = step.created_at_ms.unwrap_or_else(now_unix_ms);
                    task_start_step.insert(task_id.clone(), step.step_index);
                    if !tasks_by_id.contains_key(&task_id) {
                        order.push(task_id.clone());
                    }
                    tasks_by_id.insert(
                        task_id.clone(),
                        ProjectedProviderTask {
                            task_id,
                            title,
                            command,
                            cwd,
                            status: "running",
                            summary: None,
                            started_at_unix_ms: started,
                            finished_at_unix_ms: None,
                        },
                    );
                }
                if let Some((action, task_id_opt)) = manage_task_steps.get(&step.step_index) {
                    let failed = matches!(step.status.as_str(), "ERROR" | "FAILED")
                        || step
                            .content
                            .contains("Encountered error in step execution:");
                    if !failed {
                        let ts = step.created_at_ms.unwrap_or_else(now_unix_ms);
                        if action == "kill" {
                            if let Some(tid) = task_id_opt {
                                if let Some(entry) = tasks_by_id.get_mut(tid) {
                                    entry.status = "stopped";
                                    entry.finished_at_unix_ms = Some(ts);
                                    entry.summary = Some("Stopped".to_string());
                                }
                            }
                        } else {
                            for (tid, is_running) in extract_manage_task_status_updates(&step.content)
                            {
                                if let Some(entry) = tasks_by_id.get_mut(&tid) {
                                    if !is_running {
                                        entry.status = "done";
                                        entry.finished_at_unix_ms = Some(ts);
                                    } else if entry.status != "running" {
                                        entry.status = "running";
                                        entry.finished_at_unix_ms = None;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "SYSTEM_MESSAGE" => {
                let ts = step.created_at_ms.unwrap_or_else(now_unix_ms);
                match classify_system_message(&step.content) {
                    SystemMessageKind::TaskFinished { sender, output } => {
                        if let Some(entry) = tasks_by_id.get_mut(&sender) {
                            entry.status = "done";
                            entry.finished_at_unix_ms = Some(ts);
                            if !output.trim().is_empty() {
                                entry.summary = Some(truncate_tail_chars(&output, SUMMARY_MAX_CHARS));
                            }
                        }
                    }
                    SystemMessageKind::TaskCanceled { sender, output } => {
                        if let Some(entry) = tasks_by_id.get_mut(&sender) {
                            entry.status = "stopped";
                            entry.finished_at_unix_ms = Some(ts);
                            if !output.trim().is_empty() {
                                entry.summary = Some(truncate_tail_chars(&output, SUMMARY_MAX_CHARS));
                            } else {
                                entry.summary = Some("Canceled".to_string());
                            }
                        }
                    }
                    SystemMessageKind::SystemTeardown => {
                        for (tid, entry) in tasks_by_id.iter_mut() {
                            if entry.status == "running"
                                && task_start_step
                                    .get(tid)
                                    .is_some_and(|start_idx| *start_idx < step.step_index)
                            {
                                entry.status = "stopped";
                                entry.finished_at_unix_ms = Some(ts);
                                entry.summary =
                                    Some("Stopped when provider session closed".to_string());
                            }
                        }
                    }
                    SystemMessageKind::StillRunning { .. } | SystemMessageKind::Other => {}
                }
            }
            _ => {}
        }
    }

    order
        .into_iter()
        .filter_map(|id| tasks_by_id.remove(&id))
        .collect()
}

fn load_transcript_steps_from_logs_dir(logs_dir: &Path) -> Vec<TranscriptStep> {
    let full = logs_dir.join("transcript_full.jsonl");
    let compact = logs_dir.join("transcript.jsonl");
    let path = if full.is_file() {
        full
    } else if compact.is_file() {
        compact
    } else {
        return Vec::new();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut steps: Vec<TranscriptStep> = raw
        .lines()
        .filter_map(|line| parse_transcript_step_line(line.trim()))
        .collect();
    steps.sort_by_key(|s| s.step_index);
    steps
}

pub fn sync_antigravity_provider_tasks_from_logs_for_session_at(
    db_path: &Path,
    owner_thread_id: &str,
    logs_dir: &Path,
    expected_session_id: &str,
) -> Result<usize, String> {
    let clean_owner = normalize_thread_id(owner_thread_id);
    let clean_session = expected_session_id.trim();
    if clean_owner.is_empty() || clean_session.is_empty() {
        return Ok(0);
    }
    let steps = load_transcript_steps_from_logs_dir(logs_dir);
    if steps.is_empty() {
        return Ok(0);
    }
    let projected = collect_projected_tasks_from_steps(&steps, Some(clean_session));
    if projected.is_empty() {
        return Ok(0);
    }

    let conn = open_db_at(db_path)?;
    let mut changed_count = 0usize;
    for task in projected {
        let meta = ProviderTaskMeta {
            provider: PROVIDER_ANTIGRAVITY.to_string(),
            task_id: task.task_id,
            title: task.title,
            command: task.command,
            cwd: task.cwd,
            is_daemon: false,
            started_at_unix_ms: task.started_at_unix_ms,
        };
        if upsert_provider_task_in_conn(
            &conn,
            &clean_owner,
            &meta,
            task.status,
            task.summary.as_deref(),
            task.finished_at_unix_ms,
            true,
        )? {
            changed_count += 1;
        }
    }
    drop(conn);

    if changed_count > 0 {
        emit_background_tasks_updated(&clean_owner);
    }
    Ok(changed_count)
}

pub fn sync_antigravity_provider_tasks_from_logs_at(
    db_path: &Path,
    owner_thread_id: &str,
    logs_dir: &Path,
) -> Result<usize, String> {
    let Some(session_id) = infer_session_id_from_logs_dir(logs_dir) else {
        return Ok(0);
    };
    sync_antigravity_provider_tasks_from_logs_for_session_at(
        db_path,
        owner_thread_id,
        logs_dir,
        &session_id,
    )
}

pub fn sync_antigravity_provider_tasks_from_logs_for_session(
    owner_thread_id: &str,
    logs_dir: &Path,
    expected_session_id: &str,
) {
    let _ = sync_antigravity_provider_tasks_from_logs_for_session_at(
        &crate::persist::db_path(),
        owner_thread_id,
        logs_dir,
        expected_session_id,
    );
}

pub fn sync_antigravity_provider_tasks_from_logs(owner_thread_id: &str, logs_dir: &Path) {
    let _ = sync_antigravity_provider_tasks_from_logs_at(
        &crate::persist::db_path(),
        owner_thread_id,
        logs_dir,
    );
}

pub fn sync_antigravity_provider_task_from_item(
    owner_thread_id: &str,
    expected_session_id: Option<&str>,
    item: &Value,
) {
    sync_antigravity_provider_task_from_item_at(
        &crate::persist::db_path(),
        owner_thread_id,
        expected_session_id,
        item,
    );
}

pub fn sync_antigravity_provider_task_from_item_at(
    db_path: &Path,
    owner_thread_id: &str,
    expected_session_id: Option<&str>,
    item: &Value,
) {
    let tool_name = item
        .get("toolName")
        .or_else(|| item.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if !is_provider_bg_task_tool(tool_name) {
        return;
    }
    let text = item.get("text").and_then(Value::as_str).unwrap_or("");
    let Some(task_id) = extract_background_task_id(text) else {
        return;
    };
    if !task_id_matches_session(&task_id, expected_session_id) {
        return;
    }
    let args = item
        .get("args")
        .or_else(|| item.get("input"))
        .cloned()
        .unwrap_or(Value::Null);
    let tc = TranscriptToolCall {
        name: tool_name.to_string(),
        args,
    };
    let (mut title, command, cwd, is_daemon) = extract_tool_call_task_fields(&tc);
    if matches!(title.as_str(), "Background command" | "Background server") {
        if let Some(item_title) = item
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            title = clamp_chars(item_title, MAX_TASK_TITLE_CHARS);
        }
    }
    let meta = ProviderTaskMeta {
        provider: PROVIDER_ANTIGRAVITY.to_string(),
        task_id,
        title,
        command,
        cwd,
        is_daemon,
        started_at_unix_ms: now_unix_ms(),
    };
    let _ = upsert_provider_task_at(db_path, owner_thread_id, &meta);
}

pub fn stop_provider_task_at(
    db_path: &Path,
    rec: &BackgroundTaskRecord,
) -> Result<Value, String> {
    if rec.status != "running" && rec.status != "waiting" {
        return Ok(json!({
            "ok": true,
            "stopped": true,
            "stopRequested": false,
            "task": rec,
        }));
    }

    // Re-sync transcript first: if the provider already settled this task, reflect it without touching the chat.
    if let Some((conv_id, _)) = rec.target_id.rsplit_once('/') {
        if let Some(logs_dir) = antigravity_brain_logs_dir(conv_id) {
            let _ = sync_antigravity_provider_tasks_from_logs_for_session_at(
                db_path,
                &rec.owner_thread_id,
                &logs_dir,
                conv_id,
            );
            if let Ok(conn) = open_db_at(db_path) {
                if let Some(refreshed) =
                    find_task_in_conn(&conn, &rec.id, Some(&rec.owner_thread_id))
                {
                    if refreshed.status != "running" && refreshed.status != "waiting" {
                        return Ok(json!({
                            "ok": true,
                            "stopped": true,
                            "stopRequested": false,
                            "task": refreshed,
                        }));
                    }
                }
            }
        }
    }

    // Option A: never inject a user/system prompt into the conversation for provider-owned tasks.
    Ok(json!({
        "ok": false,
        "stopped": false,
        "stopRequested": false,
        "error": "Provider-managed background tasks cannot be stopped directly from the tasks menu without sending a chat turn. Dismiss it from this list or use kite_bg_task for direct stop control.",
        "task": rec,
    }))
}

#[cfg(test)]
#[path = "provider_tasks_tests.rs"]
mod tests;
