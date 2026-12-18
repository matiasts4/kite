//! Two-stage silence supervisor, real background-task activity probe, and stall
//! diagnostics for subagent child threads.
//!
//! Stage 1 (`SUBAGENT_SOFT_STALL_SECS`, default 5m): marks the child thread and
//! synced parent `subagentRuns` entry as `stalled = true` with a concise reason
//! naming the stuck tool and any recent background task log error tail. Clears
//! automatically if activity resumes.
//!
//! Stage 2 (`SUBAGENT_HARD_SILENCE_TIMEOUT_SECS`, default 20m): cancels pending
//! approvals, stops the persistent/ACP session (terminating hung child OS
//! processes), kills any one-shot child handle, and settles the turn cleanly as
//! failed so orchestrators wake up and zombies never linger for hours.

use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::chat::subagents::{antigravity_brain_logs_dir, emit_subagent_event};
use crate::chat::threads::{chat_item, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist_async, threads};

use super::settle::finish_run;
use super::state::{bounded_notice, emit_notice_item, live_cv, live_turns, session_manager};
use super::turn::append_event;

/// Silence duration before a subagent is flagged as stalled in UI and MCP wait/read.
pub const SUBAGENT_SOFT_STALL_SECS: u64 = 300;
/// Total zero-activity silence duration before a hung subagent is automatically stopped.
pub const SUBAGENT_HARD_SILENCE_TIMEOUT_SECS: u64 = 1_200;
/// Default supervisor wake/poll cadence.
pub const DEFAULT_SUPERVISOR_POLL_MS: u64 = 5_000;
/// Maximum character length of a stuck task-log excerpt attached to stall diagnostics.
const MAX_STALL_LOG_EXCERPT_CHARS: usize = 320;
const MAX_STALL_TOOL_LABEL_CHARS: usize = 96;
const STALL_NOTICE_ID_PREFIX: &str = "stall-notice-";

#[derive(Clone, Debug)]
pub struct SilenceSupervisorConfig {
    pub soft_stall: Duration,
    pub hard_timeout: Duration,
    pub poll_interval: Duration,
    pub logs_dir_override: Option<PathBuf>,
    pub tasks_dir_override: Option<PathBuf>,
}

impl Default for SilenceSupervisorConfig {
    fn default() -> Self {
        Self {
            soft_stall: Duration::from_secs(SUBAGENT_SOFT_STALL_SECS),
            hard_timeout: Duration::from_secs(SUBAGENT_HARD_SILENCE_TIMEOUT_SECS),
            poll_interval: Duration::from_millis(DEFAULT_SUPERVISOR_POLL_MS),
            logs_dir_override: None,
            tasks_dir_override: None,
        }
    }
}

/// Returns `true` strictly for subagent / swarm-worker child threads (never
/// top-level interactive user conversations).
pub fn is_supervised_subagent_thread(thread: &Value) -> bool {
    let is_agent_side = thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        && thread.get("startedByAgent").and_then(Value::as_bool) == Some(true);
    if is_agent_side {
        return true;
    }
    ["parentThreadId", "swarmParentThreadId", "subagentRole", "swarmMemberName"]
        .iter()
        .any(|key| {
            thread
                .get(*key)
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        })
}

/// Spawns the 2-stage silence supervisor thread when `thread` is a supervised subagent.
pub fn spawn_subagent_silence_supervisor_if_needed(
    thread: &Value,
    thread_id: &str,
    run_id: &str,
) {
    if !is_supervised_subagent_thread(thread) {
        return;
    }
    let tid = thread_id.to_string();
    let rid = run_id.to_string();
    std::thread::spawn(move || {
        watch_subagent_silence(&tid, &rid, SilenceSupervisorConfig::default());
    });
}

fn system_time_to_unix_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn resolve_dirs_for_session(
    provider_session_id: Option<&str>,
    logs_override: Option<&Path>,
    tasks_override: Option<&Path>,
) -> (Option<PathBuf>, Option<PathBuf>) {
    let derived_logs = logs_override.map(Path::to_path_buf).or_else(|| {
        provider_session_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(antigravity_brain_logs_dir)
    });
    let derived_tasks = tasks_override.map(Path::to_path_buf).or_else(|| {
        derived_logs
            .as_deref()
            .and_then(Path::parent)
            .map(|p| p.join("tasks"))
    });
    (derived_logs, derived_tasks)
}

fn collect_task_log_paths(tasks_dir: &Path, task_ids: &HashSet<String>) -> Vec<PathBuf> {
    if !tasks_dir.is_dir() {
        return Vec::new();
    }
    if !task_ids.is_empty() {
        let mut out = Vec::new();
        for tid in task_ids {
            let segment = tid.rsplit('/').next().unwrap_or(tid.as_str()).trim();
            if segment.is_empty()
                || segment.contains("..")
                || segment.contains('/')
                || segment.contains('\\')
            {
                continue;
            }
            let p = tasks_dir.join(format!("{segment}.log"));
            if p.is_file() {
                out.push(p);
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    let Ok(entries) = fs::read_dir(tasks_dir) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("log") && p.is_file())
        .collect()
}

/// Returns `true` when an in-flight background command still shows fresh activity:
/// either stdout arrived within `max_age` or a matching `.log` file under
/// `<brain>/<cid>/.system_generated/tasks/` was modified within `max_age`.
pub fn has_fresh_bg_task_activity(
    provider_session_id: Option<&str>,
    task_ids: &HashSet<String>,
    stdout_silent_for: Duration,
    max_age: Duration,
) -> bool {
    has_fresh_bg_task_activity_in_dir(provider_session_id, task_ids, stdout_silent_for, max_age, None)
}

pub(crate) fn has_fresh_bg_task_activity_in_dir(
    provider_session_id: Option<&str>,
    task_ids: &HashSet<String>,
    stdout_silent_for: Duration,
    max_age: Duration,
    tasks_dir_override: Option<&Path>,
) -> bool {
    if stdout_silent_for < max_age {
        return true;
    }
    let (_, tasks_dir) = resolve_dirs_for_session(provider_session_id, None, tasks_dir_override);
    let Some(tasks_dir) = tasks_dir else {
        return false;
    };
    let paths = collect_task_log_paths(&tasks_dir, task_ids);
    if paths.is_empty() {
        return false;
    }
    let now = SystemTime::now();
    paths.iter().any(|p| {
        fs::metadata(p)
            .and_then(|m| m.modified())
            .ok()
            .is_some_and(|mtime| match now.duration_since(mtime) {
                Ok(age) => age <= max_age,
                Err(_) => true,
            })
    })
}

fn measure_fs_activity_signature(
    logs_dir: Option<&Path>,
    tasks_dir: Option<&Path>,
    task_ids: &HashSet<String>,
) -> Option<(u64, i64)> {
    let mut total_bytes: u64 = 0;
    let mut max_mtime_ms: i64 = 0;
    let mut found_any = false;

    if let Some(ld) = logs_dir {
        for name in ["transcript_full.jsonl", "transcript.jsonl"] {
            let p = ld.join(name);
            if let Ok(meta) = fs::metadata(&p) {
                if meta.is_file() {
                    total_bytes = total_bytes.saturating_add(meta.len());
                    if let Ok(mtime) = meta.modified() {
                        max_mtime_ms = max_mtime_ms.max(system_time_to_unix_ms(mtime));
                    }
                    found_any = true;
                    break;
                }
            }
        }
    }
    if let Some(td) = tasks_dir {
        for p in collect_task_log_paths(td, task_ids) {
            if let Ok(meta) = fs::metadata(&p) {
                total_bytes = total_bytes.saturating_add(meta.len());
                if let Ok(mtime) = meta.modified() {
                    max_mtime_ms = max_mtime_ms.max(system_time_to_unix_ms(mtime));
                }
                found_any = true;
            }
        }
    }
    found_any.then_some((total_bytes, max_mtime_ms))
}

fn read_tail_excerpt(path: &Path, max_chars: usize) -> Option<String> {
    const TAIL_BYTES: u64 = 4096;
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::with_capacity((len - start) as usize);
    file.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    let non_empty: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if non_empty.is_empty() {
        return None;
    }
    let error_lines: Vec<&str> = non_empty
        .iter()
        .copied()
        .filter(|l| {
            let lower = l.to_ascii_lowercase();
            lower.contains("error")
                || lower.contains("assert")
                || lower.contains("panic")
                || lower.contains("exception")
                || lower.contains("failed")
        })
        .collect();
    let chosen: Vec<&str> = if !error_lines.is_empty() {
        error_lines.into_iter().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect()
    } else {
        non_empty.into_iter().rev().take(3).collect::<Vec<_>>().into_iter().rev().collect()
    };
    let joined = chosen.join(" | ");
    Some(clip_chars(&joined, max_chars))
}

fn clip_chars(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = collapsed.chars().count();
    if count <= max_chars {
        collapsed
    } else {
        let head: String = collapsed.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{head}…")
    }
}

fn read_stuck_task_log_excerpt(
    provider_session_id: Option<&str>,
    task_ids: &HashSet<String>,
    tasks_dir_override: Option<&Path>,
) -> Option<String> {
    let (_, tasks_dir) = resolve_dirs_for_session(provider_session_id, None, tasks_dir_override);
    let tasks_dir = tasks_dir?;
    let mut paths = collect_task_log_paths(&tasks_dir, task_ids);
    if paths.is_empty() {
        return None;
    }
    paths.sort_by_key(|p| {
        fs::metadata(p)
            .and_then(|m| m.modified())
            .ok()
            .map(system_time_to_unix_ms)
            .unwrap_or(0)
    });
    let newest = paths.last()?;
    read_tail_excerpt(newest, MAX_STALL_LOG_EXCERPT_CHARS)
}

fn active_in_flight_tool_and_tasks(thread: &Value) -> (Option<String>, HashSet<String>) {
    let mut task_ids = HashSet::new();
    let mut tool_label: Option<String> = None;
    let Some(items) = thread.get("items").and_then(Value::as_array) else {
        return (None, task_ids);
    };
    for it in items.iter().rev() {
        let kind = it.get("kind").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "tool" | "command") {
            continue;
        }
        let status = it.get("status").and_then(Value::as_str).unwrap_or("");
        let in_flight = matches!(
            status,
            "running" | "in_progress" | "inProgress" | "pending" | "queued" | "started"
        ) || it.get("streaming").and_then(Value::as_bool) == Some(true);
        if !in_flight {
            continue;
        }
        if let Some(tid) = it
            .get("text")
            .and_then(Value::as_str)
            .and_then(super::antigravity_fallback::extract_background_task_id)
        {
            task_ids.insert(tid);
        }
        if tool_label.is_none() {
            let name = it
                .get("toolName")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("tool");
            let detail = it
                .get("command")
                .or_else(|| it.get("title"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != name);
            let raw = match detail {
                Some(d) => format!("{name}: {d}"),
                None => name.to_string(),
            };
            tool_label = Some(clip_chars(&raw, MAX_STALL_TOOL_LABEL_CHARS));
        }
    }
    (tool_label, task_ids)
}

fn format_silence_duration(secs: u64) -> String {
    if secs >= 60 {
        format!("{}m", (secs / 60).max(1))
    } else {
        format!("{secs}s")
    }
}

pub fn build_stall_reason(
    thread: &Value,
    silent_secs: u64,
    tasks_dir_override: Option<&Path>,
) -> String {
    let (tool_label, task_ids) = active_in_flight_tool_and_tasks(thread);
    let sid = thread.get("providerSessionId").and_then(Value::as_str);
    let log_excerpt = read_stuck_task_log_excerpt(sid, &task_ids, tasks_dir_override);
    let dur = format_silence_duration(silent_secs);
    match (tool_label, log_excerpt) {
        (Some(tool), Some(log)) => format!("Silent for {dur} on {tool} — {log}"),
        (Some(tool), None) => format!("Silent for {dur} on {tool}"),
        (None, Some(log)) => format!("Silent for {dur} — {log}"),
        (None, None) => format!("Silent for {dur} with no progress"),
    }
}

/// Formats an explicit `[STALL WARNING: ...]` line for `kite_subagent_wait` /
/// `kite_subagent_read` when a running subagent is marked stalled or has exceeded
/// `SUBAGENT_SOFT_STALL_SECS` without updates (and is not waiting on approval).
pub fn format_live_stall_warning(
    thread: &Value,
    now_unix_ms: i64,
    tasks_dir_override: Option<&Path>,
) -> Option<String> {
    let waiting = thread.get("status").and_then(Value::as_str) == Some("waiting")
        || thread.get("pendingApproval").is_some_and(|v| !v.is_null())
        || thread.get("pendingUserInput").is_some_and(|v| !v.is_null());
    if waiting {
        return None;
    }
    let updated_at = thread
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .or_else(|| thread.get("createdAtUnixMs").and_then(Value::as_i64))
        .unwrap_or(now_unix_ms);
    let silent_ms = now_unix_ms.saturating_sub(updated_at).max(0) as u64;
    let marked_stalled = thread.get("stalled").and_then(Value::as_bool) == Some(true);
    let soft_ms = SUBAGENT_SOFT_STALL_SECS.saturating_mul(1_000);
    if !marked_stalled && silent_ms < soft_ms {
        return None;
    }
    let reason = thread
        .get("stallReason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            build_stall_reason(
                thread,
                (silent_ms / 1_000).max(SUBAGENT_SOFT_STALL_SECS),
                tasks_dir_override,
            )
        });
    Some(format!(
        "[STALL WARNING: {reason}] — steer with `kite_subagent_send` or terminate cleanly with `kite_subagent_stop`."
    ))
}

/// Removes active stall markers from a thread (e.g., on settlement or recovery).
pub fn clear_stall_fields(obj: &mut Value) {
    if let Some(map) = obj.as_object_mut() {
        map.remove("stalled");
        map.remove("stalledSinceUnixMs");
        map.remove("stallReason");
    }
}

/// Snapshot of a child thread's active stall state for lock-free propagation to parent runs.
#[derive(Clone, Debug, Default)]
pub struct ChildStallSnapshot {
    pub stalled: bool,
    pub stalled_since_unix_ms: Option<i64>,
    pub stall_reason: Option<String>,
}

impl ChildStallSnapshot {
    pub fn from_thread(child: &Value) -> Self {
        let stalled = child.get("stalled").and_then(Value::as_bool) == Some(true);
        if !stalled {
            return Self::default();
        }
        Self {
            stalled: true,
            stalled_since_unix_ms: child.get("stalledSinceUnixMs").and_then(Value::as_i64),
            stall_reason: child
                .get("stallReason")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        }
    }

    pub fn apply_to_run(&self, run: &mut Value, is_terminal: bool) {
        if is_terminal || !self.stalled {
            clear_stall_fields(run);
            return;
        }
        run["stalled"] = json!(true);
        if let Some(ts) = self.stalled_since_unix_ms {
            run["stalledSinceUnixMs"] = json!(ts);
        }
        if let Some(ref reason) = self.stall_reason {
            run["stallReason"] = json!(reason);
        }
    }
}

/// Copies stall state from a child thread onto a parent `subagentRuns` entry,
/// clearing stall fields whenever the run is terminal or not stalled.
pub fn copy_stall_fields_to_run(child: &Value, run: &mut Value, is_terminal: bool) {
    ChildStallSnapshot::from_thread(child).apply_to_run(run, is_terminal);
}

fn emit_stall_notice_without_touch(thread_id: &str, run_id: &str, message: &str) {
    let item = chat_item(
        &format!("{STALL_NOTICE_ID_PREFIX}{run_id}"),
        "notice",
        &bounded_notice(message),
        false,
    );
    {
        if let Ok(mut live) = live_turns().lock() {
            if let Some(run) = live.runs.get_mut(run_id) {
                append_event(run, json!({ "kind": "upsert", "item": item.clone() }), true);
            }
        }
    }
    {
        if let Ok(mut all) = threads().lock() {
            if let Some(thread) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            {
                // Intentionally do NOT call `touch(thread)`: updatedAtUnixMs must remain
                // the honest last-real-activity timestamp while stalled.
                upsert_item(thread, &item);
            }
        }
    }
    live_cv().notify_all();
    persist_async();
}

fn update_stall_state_on_threads(
    child_thread_id: &str,
    stalled: bool,
    stalled_since_ms: Option<i64>,
    reason: Option<&str>,
) {
    let snap = ChildStallSnapshot {
        stalled,
        stalled_since_unix_ms: stalled_since_ms,
        stall_reason: reason.map(str::to_string),
    };
    let mut emitted: Option<(String, String, Value)> = None;
    {
        let Ok(mut all) = threads().lock() else {
            return;
        };
        let parent_id = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
            .and_then(|child| {
                snap.apply_to_run(child, false);
                child
                    .get("parentThreadId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            });

        if let Some(pid) = parent_id {
            if let Some(parent) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(pid.as_str()))
            {
                if let Some(runs) = parent.get_mut("subagentRuns").and_then(Value::as_array_mut) {
                    for run in runs.iter_mut() {
                        let matches = run.get("childThreadId").and_then(Value::as_str)
                            == Some(child_thread_id)
                            || run.get("subagentId").and_then(Value::as_str)
                                == Some(child_thread_id);
                        if !matches {
                            continue;
                        }
                        snap.apply_to_run(run, false);
                        if emitted.is_none() {
                            let sid = run
                                .get("subagentId")
                                .and_then(Value::as_str)
                                .unwrap_or(child_thread_id)
                                .to_string();
                            emitted = Some((pid.clone(), sid, run.clone()));
                        }
                    }
                }
            }
        }
    }

    if let Some((parent_tid, sub_id, run)) = emitted {
        emit_subagent_event(json!({
            "kind": "subagentRunUpdated",
            "threadId": parent_tid,
            "subagentId": sub_id,
            "run": run,
        }));
    }
    persist_async();
}

struct ThreadActivitySnapshot {
    waiting_for_approval: bool,
    updated_at_ms: i64,
    content_fingerprint: (usize, usize),
    provider_session_id: Option<String>,
    active_task_ids: HashSet<String>,
    has_healthy_nested_child: bool,
    thread_clone_for_reason: Option<Value>,
}

fn snapshot_child_activity(child_thread_id: &str, capture_thread: bool) -> Option<ThreadActivitySnapshot> {
    let Ok(all) = threads().lock() else {
        return None;
    };
    let child = all
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))?;
    let waiting_for_approval = child.get("status").and_then(Value::as_str) == Some("waiting")
        || child.get("pendingApproval").is_some_and(|v| !v.is_null())
        || child.get("pendingUserInput").is_some_and(|v| !v.is_null());
    let updated_at_ms = child
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let items = child.get("items").and_then(Value::as_array);
    let (item_count, total_text_len) = items.map_or((0, 0), |arr| {
        arr.iter()
            .filter(|it| {
                !it.get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id.starts_with(STALL_NOTICE_ID_PREFIX))
            })
            .fold((0usize, 0usize), |(cnt, len), it| {
                let delta = it.get("text").and_then(Value::as_str).map_or(0, str::len)
                    + it.get("status").and_then(Value::as_str).map_or(0, str::len);
                (cnt + 1, len + delta)
            })
    });
    let provider_session_id = child
        .get("providerSessionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (_, active_task_ids) = active_in_flight_tool_and_tasks(child);
    let has_healthy_nested_child = child
        .get("subagentRuns")
        .and_then(Value::as_array)
        .is_some_and(|runs| {
            runs.iter().any(|r| {
                let active = matches!(
                    r.get("status").and_then(Value::as_str),
                    Some("running" | "waiting" | "queued" | "pending")
                );
                let stalled = r.get("stalled").and_then(Value::as_bool) == Some(true);
                active && !stalled
            })
        });
    Some(ThreadActivitySnapshot {
        waiting_for_approval,
        updated_at_ms,
        content_fingerprint: (item_count, total_text_len),
        provider_session_id,
        active_task_ids,
        has_healthy_nested_child,
        thread_clone_for_reason: capture_thread.then(|| child.clone()),
    })
}

fn resolve_stall_reason(
    snap: Option<&ThreadActivitySnapshot>,
    silent_secs: u64,
    tasks_dir_override: Option<&Path>,
) -> String {
    let secs = silent_secs.max(1);
    snap.and_then(|s| s.thread_clone_for_reason.as_ref())
        .map(|t| build_stall_reason(t, secs, tasks_dir_override))
        .unwrap_or_else(|| format!("Silent for {}", format_silence_duration(secs)))
}

/// Supervises a single live subagent run until completion, marking Stage 1 soft
/// stall and auto-stopping at Stage 2 hard silence timeout.
pub fn watch_subagent_silence(
    thread_id: &str,
    run_id: &str,
    config: SilenceSupervisorConfig,
) {
    let initial = snapshot_child_activity(thread_id, false);
    let mut last_updated_at_ms = initial.as_ref().map_or(0, |s| s.updated_at_ms);
    let mut last_fp = initial.as_ref().map_or((0, 0), |s| s.content_fingerprint);
    let mut last_fs_sig = initial.as_ref().and_then(|s| {
        let (ld, td) = resolve_dirs_for_session(
            s.provider_session_id.as_deref(),
            config.logs_dir_override.as_deref(),
            config.tasks_dir_override.as_deref(),
        );
        measure_fs_activity_signature(ld.as_deref(), td.as_deref(), &s.active_task_ids)
    });
    let mut last_activity_at = Instant::now();
    let mut soft_stalled = false;
    let mut hard_timed_out = false;

    loop {
        {
            let guard = live_turns().lock().unwrap();
            let active = guard
                .runs
                .get(run_id)
                .is_some_and(|r| !r.finished && !r.closing);
            if !active {
                break;
            }
            let (next_guard, _) = live_cv()
                .wait_timeout(guard, config.poll_interval)
                .unwrap();
            let still_active = next_guard
                .runs
                .get(run_id)
                .is_some_and(|r| !r.finished && !r.closing);
            if !still_active {
                break;
            }
        }

        let need_reason = last_activity_at.elapsed() >= config.soft_stall;
        let Some(snap) = snapshot_child_activity(thread_id, need_reason) else {
            break;
        };

        if snap.waiting_for_approval {
            last_activity_at = Instant::now();
            if soft_stalled {
                soft_stalled = false;
                update_stall_state_on_threads(thread_id, false, None, None);
            }
            continue;
        }

        let (ld, td) = resolve_dirs_for_session(
            snap.provider_session_id.as_deref(),
            config.logs_dir_override.as_deref(),
            config.tasks_dir_override.as_deref(),
        );
        let curr_fs_sig =
            measure_fs_activity_signature(ld.as_deref(), td.as_deref(), &snap.active_task_ids);
        let activity_advanced = snap.updated_at_ms > last_updated_at_ms
            || snap.content_fingerprint != last_fp
            || (curr_fs_sig.is_some() && curr_fs_sig != last_fs_sig)
            || snap.has_healthy_nested_child;

        if activity_advanced {
            last_updated_at_ms = snap.updated_at_ms;
            last_fp = snap.content_fingerprint;
            last_fs_sig = curr_fs_sig;
            last_activity_at = Instant::now();
            if soft_stalled {
                soft_stalled = false;
                update_stall_state_on_threads(thread_id, false, None, None);
            }
            continue;
        }

        let silent_for = last_activity_at.elapsed();
        if !soft_stalled && silent_for >= config.soft_stall {
            let reason = resolve_stall_reason(
                Some(&snap),
                silent_for.as_secs(),
                config.tasks_dir_override.as_deref(),
            );
            let stalled_since = now_ms();
            soft_stalled = true;
            update_stall_state_on_threads(thread_id, true, Some(stalled_since), Some(&reason));
            emit_stall_notice_without_touch(
                thread_id,
                run_id,
                &format!("Subagent appears stalled ({reason}). Will auto-stop if inactivity continues."),
            );
        }

        if silent_for >= config.hard_timeout {
            hard_timed_out = true;
            break;
        }
    }

    if hard_timed_out {
        let snap = snapshot_child_activity(thread_id, true);
        let detail = resolve_stall_reason(
            snap.as_ref(),
            config.hard_timeout.as_secs(),
            config.tasks_dir_override.as_deref(),
        );
        let timeout_msg = format!("Subagent auto-stopped due to inactivity ({detail}).");
        emit_notice_item(thread_id, run_id, &timeout_msg);
        super::pipeline::cancel_host_approvals_for_thread(thread_id);
        let child = {
            let live = live_turns().lock().unwrap();
            live.runs.get(run_id).and_then(|run| run.child.clone())
        };
        if let Some(child) = child {
            if let Ok(mut ch) = child.lock() {
                let _ = ch.kill();
            }
        }
        if let Ok(mut manager) = session_manager().lock() {
            let _ = manager.stop(thread_id);
        }
        finish_run(run_id, false, false, &timeout_msg);
        crate::chat::subagents::sync_child_thread_to_parent(thread_id);
    }
}

#[cfg(test)]
#[path = "subagent_supervisor_tests.rs"]
mod tests;
