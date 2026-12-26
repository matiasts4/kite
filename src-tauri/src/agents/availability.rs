use super::crud::request_body;
use super::paths::plain_display_path;
use super::types::*;
use crate::chat::live_turns;
use crate::persist::{agents, db_connection, persist, threads};
use crate::terminal::engine_installed;
use serde_json::{json, Value};
use std::path::PathBuf;

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn studio_dir() -> PathBuf {
    crate::persist::db_path()
        .parent()
        .map(|dir| dir.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

pub(super) fn teammate_engine(value: Option<&str>) -> String {
    value
        .filter(|engine| TEAMMATE_ENGINES.contains(engine))
        .unwrap_or("antigravity")
        .to_string()
}

pub(crate) fn availability_snapshot() -> Value {
    let teammates: Vec<Value> = TEAMMATE_ENGINES
        .iter()
        .map(|engine| {
            json!({
                "engine": engine,
                "installed": engine_installed(engine),
                "verified": true
            })
        })
        .collect();
    json!({
        "schemaVersion": 1,
        "scope": "native",
        "phase": "ready",
        "hasProbed": true,
        "isLoading": false,
        "issue": Value::Null,
        "teammates": teammates
    })
}

#[tauri::command]
pub fn get_agent_availability(_request: Option<Value>) -> Value {
    availability_snapshot()
}

#[tauri::command]
pub fn probe_agent_availability(_request: Option<Value>) -> Value {
    crate::terminal::refresh_process_path_from_registry();
    availability_snapshot()
}

#[tauri::command]
pub fn reprobe_agent_availability(_request: Option<Value>) -> Value {
    crate::terminal::refresh_process_path_from_registry();
    availability_snapshot()
}

#[tauri::command]
pub async fn list_agent_rail_activity(request: Option<Value>) -> Result<Vec<Value>, String> {
    tokio::task::spawn_blocking(move || list_agent_rail_activity_sync(request))
        .await
        .map_err(|e| e.to_string())
}

pub fn list_agent_rail_activity_sync(request: Option<Value>) -> Vec<Value> {
    let conversations_limit = request_body(&request)
        .and_then(|req| req.get("conversationsLimit").or_else(|| req.get("limit")))
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1, 64))
        .unwrap_or(DEFAULT_RAIL_CONVERSATIONS_LIMIT);
    let agent_rows = agents().lock().unwrap().clone();
    let thread_rows = threads().lock().unwrap().clone();
    let running = {
        let live = live_turns().lock().unwrap();
        let mut rows = Vec::new();
        for (thread_id, run_id) in &live.by_thread {
            let Some(run) = live.runs.get(run_id) else { continue };
            if run.finished {
                continue;
            }
            let line = run
                .assistant_text
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .map(|line| line.chars().take(240).collect::<String>());
            rows.push((thread_id.clone(), line, run.started_at_ms));
        }
        rows
    };
    let active_autopilot = crate::local_autopilot::active_autopilot_agent_ids();
    let active_routines = crate::routines::active_routine_agent_ids();
    let active_playbooks = crate::agent_playbooks::active_playbook_agent_ids();

    agent_rows
        .into_iter()
        .map(|agent| {
            let mine: Vec<&Value> = thread_rows
                .iter()
                .filter(|thread| {
                    thread.get("profileId").and_then(|v| v.as_str()) == Some(agent.id.as_str())
                        && crate::chat::threads::archived_at_ms(thread).is_none()
                })
                .collect();
            let mut running_count = 0u64;
            let mut line = None;
            let mut at_unix_ms = None;
            let mut needs_you = false;
            let mut running_sources: Vec<&'static str> = Vec::new();
            let mut child_run_candidates: Vec<(u8, i64, String, Value)> = Vec::new();
            let mut unread_count: usize = 0;
            let mut total_conversation_count: usize = 0;

            for thread in &mine {
                let tid = thread.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let t_status = thread.get("status").and_then(Value::as_str).unwrap_or("idle");
                let is_child = thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
                    || thread.get("sideChat").and_then(Value::as_bool) == Some(true)
                    || thread
                        .get("parentThreadId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
                    || thread
                        .get("campaignId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
                    || thread
                        .get("campaignStage")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                let is_compacting =
                    crate::chat::runtime::context_pipeline::is_compaction_active_for_thread(tid);
                let live_run = (!is_compacting)
                    .then(|| running.iter().find(|(id, _, _)| id == tid))
                    .flatten();
                let has_pending_approval = thread
                    .get("pendingApproval")
                    .map(|value| !value.is_null())
                    .unwrap_or(false)
                    || t_status == "pendingApproval";
                let has_pending_user_input = thread
                    .get("pendingUserInput")
                    .map(|value| !value.is_null())
                    .unwrap_or(false);
                let is_waiting =
                    has_pending_approval || has_pending_user_input || t_status == "waiting";
                let is_running =
                    !is_compacting && (live_run.is_some() || (!is_child && t_status == "running"));
                let is_unread = !is_child
                    && !is_running
                    && !is_waiting
                    && t_status != "error"
                    && thread.get("unread").and_then(Value::as_bool) == Some(true);
                let is_pinned = thread.get("pinned").and_then(Value::as_bool) == Some(true);

                if let Some((_, run_line, started)) = live_run {
                    running_count += 1;
                    if !running_sources.contains(&"chat") {
                        running_sources.push("chat");
                    }
                    if line.is_none() {
                        line = run_line.clone();
                    }
                    at_unix_ms = Some(
                        at_unix_ms
                            .map(|current: i64| current.max(*started))
                            .unwrap_or(*started),
                    );
                } else if is_running {
                    running_count += 1;
                    if !running_sources.contains(&"chat") {
                        running_sources.push("chat");
                    }
                }
                if has_pending_approval || (!is_child && is_waiting) {
                    needs_you = true;
                }
                if let Some(updated) = thread.get("updatedAtUnixMs").and_then(|v| v.as_i64()) {
                    at_unix_ms = Some(
                        at_unix_ms
                            .map(|current: i64| current.max(updated))
                            .unwrap_or(updated),
                    );
                }
                if is_unread {
                    unread_count += 1;
                }
                if !is_child {
                    total_conversation_count += 1;
                    let (tier, status_str, attention_str) = if is_waiting {
                        let att = if has_pending_approval {
                            "approval"
                        } else if has_pending_user_input {
                            "input"
                        } else {
                            "waiting"
                        };
                        (0u8, "waiting", att)
                    } else if is_running {
                        (1u8, "running", "running")
                    } else if is_pinned && is_unread {
                        (2u8, "unread", "unread")
                    } else if is_pinned {
                        (3u8, "pinned", "pinned")
                    } else if is_unread {
                        (4u8, "unread", "unread")
                    } else if t_status == "error" {
                        (5u8, "error", "error")
                    } else {
                        (5u8, "idle", "idle")
                    };
                    let title = thread
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Active thread");
                    let created_at = thread.get("createdAtUnixMs").and_then(Value::as_i64);
                    let updated_at = thread.get("updatedAtUnixMs").and_then(Value::as_i64);
                    let sort_ts = if tier == 5 {
                        updated_at.or(created_at).unwrap_or(i64::MIN)
                    } else {
                        created_at
                            .or_else(|| live_run.map(|(_, _, started)| *started))
                            .or(updated_at)
                            .unwrap_or(i64::MAX)
                    };
                    let provider = thread.get("provider").and_then(Value::as_str);
                    let routine_id = thread
                        .get("routineId")
                        .or_else(|| thread.get("routine_id"))
                        .and_then(Value::as_str);
                    let latest_activity = live_run.and_then(|(_, run_line, _)| run_line.clone());

                    child_run_candidates.push((
                        tier,
                        sort_ts,
                        tid.to_string(),
                        json!({
                            "id": tid,
                            "title": title,
                            "status": status_str,
                            "attention": attention_str,
                            "threadId": tid,
                            "unread": thread.get("unread").and_then(Value::as_bool).unwrap_or(false),
                            "pinned": is_pinned,
                            "pendingApproval": has_pending_approval,
                            "pendingUserInput": has_pending_user_input,
                            "routineId": routine_id,
                            "provider": provider,
                            "createdAtUnixMs": created_at,
                            "updatedAtUnixMs": updated_at,
                            "latestActivity": latest_activity,
                        }),
                    ));
                }
            }
            if active_autopilot.contains(&agent.id) {
                running_sources.push("autopilot");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("AutoPilot loop running".to_string());
                }
            }
            if active_routines.contains(&agent.id) {
                running_sources.push("routine");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("Routine active".to_string());
                }
            }
            if active_playbooks.contains(&agent.id) {
                running_sources.push("playbook");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("Playbook stage running".to_string());
                }
            }
            let items_summary = crate::agent_items::agent_items_rail_summary(&agent.id);
            let pending_suggestions = crate::agent_suggestions::pending_suggestions_count(&agent.id);
            if items_summary.needs_you_count > 0 || items_summary.sensitive_approval_count > 0 {
                needs_you = true;
            }
            let runtime_quota = crate::account_switcher::get_auto_switch_runtime_status(&agent.engine);
            let mut usage_limited = runtime_quota.paused;
            let mut usage_limit_reason = runtime_quota.pause_reason.clone();
            for thread in &mine {
                if !usage_limited
                    && thread
                        .get("turnFailure")
                        .and_then(|f| f.get("kind"))
                        .and_then(Value::as_str)
                        == Some("usageLimit")
                {
                    usage_limited = true;
                    usage_limit_reason = thread
                        .get("turnFailure")
                        .and_then(|f| f.get("message"))
                        .and_then(Value::as_str)
                        .map(|s| s.chars().take(160).collect());
                }
            }
            child_run_candidates.sort_by(|a, b| {
                a.0.cmp(&b.0).then_with(|| {
                    if a.0 == 5 {
                        b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2))
                    } else {
                        a.1.cmp(&b.1).then_with(|| a.2.cmp(&b.2))
                    }
                })
            });
            let child_runs: Vec<Value> = child_run_candidates
                .into_iter()
                .take(conversations_limit)
                .map(|(_, _, _, value)| value)
                .collect();
            json!({
                "agentId": agent.id,
                "line": line,
                "atUnixMs": at_unix_ms,
                "needsYou": needs_you,
                "needsYouCount": items_summary.needs_you_count,
                "sensitiveApprovalCount": items_summary.sensitive_approval_count,
                "sensitiveModules": items_summary.sensitive_modules,
                "activeItemCount": items_summary.active_item_count,
                "pendingSuggestionsCount": pending_suggestions,
                "usageLimited": usage_limited,
                "usageLimitReason": usage_limit_reason,
                "childRuns": child_runs,
                "totalConversationCount": total_conversation_count,
                "runningCount": running_count,
                "unreadCount": unread_count,
                "runningSources": running_sources
            })
        })
        .collect()
}
