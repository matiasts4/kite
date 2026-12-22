#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn ensure_routine_runs_columns(conn: &rusqlite::Connection) -> Result<(), String> {
    let mut existing = HashSet::new();
    let mut stmt = conn
        .prepare("PRAGMA table_info(routine_runs)")
        .map_err(|e| format!("Failed to inspect routine_runs schema: {e}"))?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to read routine_runs columns: {e}"))?;
    for col in cols.flatten() {
        existing.insert(col);
    }
    for col in [
        "worktree_branch",
        "worktree_path",
        "commit_sha",
        "approval_item_id",
        "node_id",
    ] {
        if !existing.contains(col) {
            conn.execute(
                &format!("ALTER TABLE routine_runs ADD COLUMN {col} TEXT"),
                [],
            )
            .map_err(|e| format!("Failed to add routine_runs.{col}: {e}"))?;
        }
    }
    Ok(())
}

pub fn record_routine_run_in_conn(
    conn: &rusqlite::Connection,
    run: &RoutineRunRecord,
) -> Result<(), String> {
    ensure_routine_runs_columns(conn)?;
    conn.execute(
        "INSERT OR REPLACE INTO routine_runs (
            run_id, routine_id, agent_id, trigger_kind, status,
            started_at_unix_ms, finished_at_unix_ms, thread_id,
            summary, changed_files_count, retry_attempt, error,
            worktree_branch, worktree_path, commit_sha, approval_item_id, node_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        rusqlite::params![
            run.run_id,
            run.routine_id,
            run.agent_id,
            run.trigger_kind,
            run.status,
            run.started_at_unix_ms,
            run.finished_at_unix_ms,
            run.thread_id,
            run.summary,
            run.changed_files_count,
            run.retry_attempt,
            run.error,
            run.worktree_branch,
            run.worktree_path,
            run.commit_sha,
            run.approval_item_id,
            run.node_id,
        ],
    )
    .map(|_| ())
    .map_err(|e| format!("Failed to persist routine_runs record: {e}"))
}

pub fn record_routine_run(run: &RoutineRunRecord) -> Result<(), String> {
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    record_routine_run_in_conn(&conn, run)
}

pub fn list_routine_runs_in_conn(
    conn: &rusqlite::Connection,
    routine_id: Option<&str>,
    agent_id: Option<&str>,
    limit: usize,
) -> Result<Vec<RoutineRunRecord>, String> {
    ensure_routine_runs_columns(conn)?;
    let capped = limit.clamp(1, 200) as i64;
    let (sql, p1, p2): (&str, Option<String>, Option<String>) = match (routine_id, agent_id) {
        (Some(rid), Some(aid)) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE routine_id = ?1 AND agent_id = ?2 ORDER BY started_at_unix_ms DESC LIMIT ?3",
            Some(rid.to_string()),
            Some(aid.to_string()),
        ),
        (Some(rid), None) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE routine_id = ?1 ORDER BY started_at_unix_ms DESC LIMIT ?2",
            Some(rid.to_string()),
            None,
        ),
        (None, Some(aid)) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE agent_id = ?1 ORDER BY started_at_unix_ms DESC LIMIT ?2",
            None,
            Some(aid.to_string()),
        ),
        (None, None) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs ORDER BY started_at_unix_ms DESC LIMIT ?1",
            None,
            None,
        ),
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mapper = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RoutineRunRecord> {
        Ok(RoutineRunRecord {
            run_id: row.get(0)?,
            routine_id: row.get(1)?,
            agent_id: row.get(2)?,
            trigger_kind: row.get(3)?,
            status: row.get(4)?,
            started_at_unix_ms: row.get(5)?,
            finished_at_unix_ms: row.get(6)?,
            thread_id: row.get(7)?,
            summary: row.get(8)?,
            changed_files_count: row.get(9)?,
            retry_attempt: row.get(10)?,
            error: row.get(11)?,
            worktree_branch: row.get(12)?,
            worktree_path: row.get(13)?,
            commit_sha: row.get(14)?,
            approval_item_id: row.get(15)?,
            node_id: row.get(16)?,
        })
    };
    let rows = match (p1, p2) {
        (Some(a), Some(b)) => stmt.query_map(rusqlite::params![a, b, capped], mapper),
        (Some(a), None) => stmt.query_map(rusqlite::params![a, capped], mapper),
        (None, Some(b)) => stmt.query_map(rusqlite::params![b, capped], mapper),
        (None, None) => stmt.query_map(rusqlite::params![capped], mapper),
    }
    .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        if let Ok(rec) = item {
            out.push(rec);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn list_routine_runs(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request);
    let routine_id = req.and_then(|r| r.get("routineId")).and_then(Value::as_str);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(Value::as_str);
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .unwrap_or(50) as usize;
    let conn = db_connection()
        .lock()
        .map_err(|_| invalid("Database lock unavailable."))?;
    let runs = list_routine_runs_in_conn(&conn, routine_id, agent_id, limit).map_err(|e| invalid(&e))?;
    Ok(json!({ "runs": runs }))
}

pub fn dispatch_output_actions(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    thread_id: Option<&str>,
    summary: &str,
    failed: bool,
    chain_depth: u8,
) {
    let actions: Vec<String> = routine
        .get("outputActions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let routine_name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");

    for action in &actions {
        match action.as_str() {
            "notify_desktop" => {
                let agent_name = agents()
                    .lock()
                    .ok()
                    .and_then(|list| list.iter().find(|a| a.id == agent_id).map(|a| a.name.clone()))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| routine_name.to_string());
                let clean_thread_id = thread_id.map(str::trim).filter(|s| !s.is_empty());
                let target_id = clean_thread_id.unwrap_or(routine_id);
                let title = if failed {
                    format!("Routine failed: {routine_name}")
                } else {
                    format!("Routine: {routine_name}")
                };
                let clean_body = sanitize_routine_notification_summary(summary, routine_name, 160);
                let dedup_key = format!("routine_{routine_id}_{target_id}");
                let event_kind = if failed {
                    "routineFailed"
                } else {
                    "routineDigest"
                };
                let requested_tier = if failed {
                    crate::notifications::NotificationTier::Now
                } else {
                    crate::notifications::NotificationTier::Digest
                };
                if let Some(tid) = clean_thread_id {
                    if crate::notifications::enrich_existing_routine_notification(
                        &dedup_key,
                        agent_id,
                        &agent_name,
                        routine_id,
                        tid,
                        event_kind,
                        &title,
                        &clean_body,
                        requested_tier,
                    ) {
                        continue;
                    }
                }
                let _ = crate::notifications::upsert_agent_proactive_notification_with_tier(
                    &dedup_key,
                    agent_id,
                    &agent_name,
                    event_kind,
                    &title,
                    &clean_body,
                    false,
                    requested_tier,
                );
            }
            "announce_via_argos" => {
                if let Some(app) = crate::get_app_handle() {
                    let agent_name = agents()
                        .lock()
                        .ok()
                        .and_then(|list| list.iter().find(|a| a.id == agent_id).map(|a| a.name.clone()))
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| routine_name.to_string());
                    let clean_summary =
                        sanitize_routine_notification_summary(summary, routine_name, 240);
                    let status = if failed { "failed" } else { "succeeded" };
                    let message = if failed {
                        format!("Routine '{routine_name}' failed: {clean_summary}")
                    } else {
                        format!("Routine '{routine_name}': {clean_summary}")
                    };
                    let already_persisted =
                        thread_id.is_some() || actions.iter().any(|a| a == "notify_desktop");
                    let _ = app.emit(
                        "kite:agent-announce",
                        json!({
                            "source": "routine",
                            "agentId": agent_id,
                            "agentName": agent_name,
                            "routineId": routine_id,
                            "routineName": routine_name,
                            "threadId": thread_id,
                            "status": status,
                            "message": message,
                            "summary": clean_summary,
                            "failed": failed,
                            "alreadyPersisted": already_persisted,
                        }),
                    );
                }
            }
            "create_kite_task_on_findings" => {
                if failed || !summary.trim().is_empty() {
                    let _ = crate::tickets::ticket_call(Some(json!({
                        "tool": "save_issue",
                        "title": format!("[Routine] {routine_name}"),
                        "description": summary,
                        "state": "Todo",
                        "priority": if failed { "high" } else { "medium" },
                        "labels": ["routine-finding"],
                        "sourceAgent": agent_id,
                        "sourceThreadId": thread_id,
                    })));
                }
            }
            "notify_teammate" => {
                if let Some(target_id) = routine
                    .get("notifyTeammateId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let _ = crate::dispatch_wire::send_agent(
                        target_id,
                        summary,
                        agent_id,
                        routine_name,
                        None,
                    );
                }
            }
            _ => {}
        }
    }

    if !failed && chain_depth < 3 {
        let _ = dispatch_routine_event_internal(
            "on_routine_complete",
            &json!({
                "sourceRoutineId": routine_id,
                "agentId": agent_id,
                "threadId": thread_id,
                "summary": summary,
            }),
            now_ms(),
            chain_depth + 1,
        );
    }
}

pub(super) fn dispatch_routine_event_with<E, S, R>(
    event_kind: &str,
    payload: &Value,
    now: i64,
    chain_depth: u8,
    mut execute_fn: E,
    mut sleep_secs_fn: S,
    mut record_skipped_fn: R,
) -> RoutineResult<Value>
where
    E: FnMut(&str, &str, &Value, &str, i64) -> RoutineResult<(String, String)>,
    S: FnMut(u64),
    R: FnMut(&RoutineRunRecord),
{
    if !SUPPORTED_EVENT_KINDS.contains(&event_kind) {
        return Err(invalid("Unsupported routine eventKind."));
    }
    let source_routine_filter = payload.get("sourceRoutineId").and_then(Value::as_str);
    let candidates: Vec<(String, String, Value, u64)> = {
        let list = routines().lock().unwrap();
        list.iter()
            .filter_map(|rec| {
                if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
                    return None;
                }
                if is_routine_expired(rec, now) {
                    return None;
                }
                let cad = rec.get("cadence")?;
                if cad.get("kind").and_then(Value::as_str) != Some("event") {
                    return None;
                }
                if cad.get("eventKind").and_then(Value::as_str) != Some(event_kind) {
                    return None;
                }
                if let Some(req_src) = cad.get("sourceRoutineId").and_then(Value::as_str) {
                    if source_routine_filter != Some(req_src) {
                        return None;
                    }
                }
                let aid = rec.get("agentId").and_then(Value::as_str)?.to_string();
                let rid = rec.get("id").and_then(Value::as_str)?.to_string();
                let quota_held = rec
                    .get("quotaHoldUntilMs")
                    .and_then(Value::as_i64)
                    .is_some_and(|until| until > now);
                if !agent_allows_scheduling(&aid) || is_routine_currently_running(rec) || quota_held {
                    return None;
                }
                let debounce = cad.get("debounceSecs").and_then(Value::as_u64).unwrap_or(30);
                Some((aid, rid, rec.clone(), debounce))
            })
            .collect()
    };

    let mut triggered = Vec::new();
    let mut skipped = Vec::new();

    for (agent_id, routine_id, record, debounce_secs) in candidates {
        let debounced = {
            let mut map = last_event_trigger_map().lock().unwrap();
            let cooldown_ms = (debounce_secs as i64).saturating_mul(1000);
            if let Some(prev_ms) = map.get(&routine_id) {
                if cooldown_ms > 0 && now.saturating_sub(*prev_ms) < cooldown_ms {
                    true
                } else {
                    map.insert(routine_id.clone(), now);
                    false
                }
            } else {
                map.insert(routine_id.clone(), now);
                false
            }
        };

        if debounced {
            record_skipped_fn(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.clone(),
                agent_id: agent_id.clone(),
                trigger_kind: event_kind.to_string(),
                status: "skipped".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some("Debounced within cooldown window.".to_string()),
                changed_files_count: 0,
                retry_attempt: 0,
                error: None,
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            skipped.push(routine_id);
            continue;
        }

        let max_retries = record
            .get("maxRetries")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .min(3);
        let mut last_err = None;
        let mut succeeded_thread = None;
        for attempt in 0..=max_retries {
            match execute_fn(
                &agent_id,
                &routine_id,
                &record,
                event_kind,
                attempt as i64,
            ) {
                Ok((tid, _)) => {
                    succeeded_thread = Some(tid);
                    last_err = None;
                    break;
                }
                Err(err) => {
                    let is_unavailable = err.code.as_str() == "routine_runtime_unavailable";
                    last_err = Some(err);
                    // Sleep backoff between retries for transient errors outside runtime_unavailable
                    if attempt < max_retries && !is_unavailable {
                        let delay = retry_backoff_secs((attempt + 1) as u32);
                        if delay > 0 {
                            sleep_secs_fn(delay);
                        }
                    } else {
                        break;
                    }
                }
            }
        }
        if let Some(tid) = succeeded_thread {
            let _ = chain_depth;
            triggered.push(json!({ "routineId": routine_id, "threadId": tid }));
        } else if let Some(err) = last_err {
            dispatch_output_actions(
                &agent_id,
                &routine_id,
                &record,
                None,
                &err.message,
                true,
                chain_depth,
            );
            skipped.push(routine_id);
        }
    }

    Ok(json!({
        "eventKind": event_kind,
        "triggered": triggered,
        "skipped": skipped,
    }))
}

pub fn dispatch_routine_event_internal(
    event_kind: &str,
    payload: &Value,
    now: i64,
    chain_depth: u8,
) -> RoutineResult<Value> {
    dispatch_routine_event_with(
        event_kind,
        payload,
        now,
        chain_depth,
        execute_routine_record_with_meta,
        |secs| std::thread::sleep(Duration::from_secs(secs)),
        |rec| {
            let _ = record_routine_run(rec);
        },
    )
}

pub fn dispatch_routine_event_async(event_kind: &str, payload: Value) {
    #[cfg(test)]
    if !crate::persist::stores_initialized() {
        return;
    }
    let kind = event_kind.trim().to_string();
    if !SUPPORTED_EVENT_KINDS.contains(&kind.as_str()) {
        return;
    }
    std::thread::spawn(move || {
        if matches!(kind.as_str(), "on_git_commit" | "on_branch_change") {
            if let Some(dir_str) = payload.get("path").and_then(Value::as_str) {
                sync_git_snapshot_for_dir(Path::new(dir_str));
            }
        }
        let _ = dispatch_routine_event_internal(&kind, &payload, now_ms(), 0);
    });
}

#[tauri::command]
pub fn dispatch_routine_event(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Event dispatch request is required."))?;
    let event_kind = req
        .get("eventKind")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let payload = req.get("payload").cloned().unwrap_or_else(|| json!({}));
    dispatch_routine_event_internal(event_kind, &payload, now_ms(), 0)
}

