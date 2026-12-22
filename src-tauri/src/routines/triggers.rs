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
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::github_events::*;

pub(super) fn read_git_head_and_branch(dir: &Path) -> Option<(String, String)> {
    let out = crate::git::run_git(dir, &["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines().map(str::trim).filter(|s| !s.is_empty());
    let head = lines.next()?.to_string();
    let branch = lines.next().unwrap_or("HEAD").to_string();
    Some((head, branch))
}

pub(super) fn sync_git_snapshot_for_dir(dir: &Path) {
    let Some(state) = read_git_head_and_branch(dir) else {
        return;
    };
    let canon_target = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let workspaces = crate::persist::list_workspaces_snapshot();
    let mut matched_ids = Vec::new();
    for ws in workspaces {
        if let Some(p) = crate::persist::workspace_path(&ws.id) {
            let pb = PathBuf::from(p);
            let canon_ws = pb.canonicalize().unwrap_or(pb);
            if canon_ws == canon_target {
                matched_ids.push(ws.id);
            }
        }
    }
    if matched_ids.is_empty() {
        return;
    }
    if let Ok(mut snapshots) = git_workspace_snapshots().lock() {
        for id in matched_ids {
            snapshots.insert(id, state.clone());
        }
    }
}

pub(super) fn evaluate_git_snapshot_transitions(
    snapshots: &mut HashMap<String, (String, String)>,
    observed: Vec<(String, PathBuf, String, String)>,
) -> Vec<(&'static str, Value)> {
    let mut events = Vec::new();
    let mut seen_ids = HashSet::new();
    for (ws_id, dir, head, branch) in observed {
        seen_ids.insert(ws_id.clone());
        match snapshots.get(&ws_id).cloned() {
            None => {
                // Skip initial baseline on first observation so startup never emits catch-up events.
                snapshots.insert(ws_id, (head, branch));
            }
            Some((prev_head, prev_branch)) => {
                if prev_branch != branch {
                    snapshots.insert(ws_id.clone(), (head.clone(), branch.clone()));
                    events.push((
                        "on_branch_change",
                        json!({
                            "workspaceId": ws_id,
                            "path": dir.to_string_lossy(),
                            "branch": branch,
                            "previousBranch": prev_branch,
                            "head": head,
                        }),
                    ));
                } else if prev_head != head {
                    snapshots.insert(ws_id.clone(), (head.clone(), branch.clone()));
                    events.push((
                        "on_git_commit",
                        json!({
                            "workspaceId": ws_id,
                            "path": dir.to_string_lossy(),
                            "branch": branch,
                            "head": head,
                            "previousHead": prev_head,
                        }),
                    ));
                }
            }
        }
    }
    snapshots.retain(|id, _| seen_ids.contains(id));
    events
}

pub(super) fn has_enabled_git_event_routines() -> bool {
    let Ok(list) = routines().lock() else {
        return false;
    };
    list.iter().any(|rec| {
        if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
            return false;
        }
        let Some(cad) = rec.get("cadence") else {
            return false;
        };
        cad.get("kind").and_then(Value::as_str) == Some("event")
            && matches!(
                cad.get("eventKind").and_then(Value::as_str),
                Some("on_git_commit" | "on_branch_change")
            )
    })
}

pub fn poll_workspace_git_events(now: i64) {
    if !crate::persist::stores_initialized() {
        return;
    }
    let dispatch_events = has_enabled_git_event_routines();
    let workspaces = crate::persist::list_workspaces_snapshot();
    let mut observed = Vec::new();
    for ws in workspaces {
        let Some(path_str) = crate::persist::workspace_path(&ws.id) else {
            continue;
        };
        let dir = PathBuf::from(path_str);
        if !dir.is_dir() {
            continue;
        }
        if let Some((head, branch)) = read_git_head_and_branch(&dir) {
            observed.push((ws.id, dir, head, branch));
        }
    }
    let events = {
        let Ok(mut snaps) = git_workspace_snapshots().lock() else {
            return;
        };
        evaluate_git_snapshot_transitions(&mut snaps, observed)
    };
    for (kind, payload) in events {
        if kind == "on_git_commit" {
            if let (Some(dir_str), Some(prev), Some(head)) = (
                payload.get("path").and_then(Value::as_str),
                payload.get("previousHead").and_then(Value::as_str),
                payload.get("head").and_then(Value::as_str),
            ) {
                let dir_path = Path::new(dir_str);
                let touches_odd = crate::hidden_exec::hidden_command("git")
                    .args(["diff", "--name-only", prev, head])
                    .current_dir(dir_path)
                    .output()
                    .ok()
                    .filter(|out| out.status.success())
                    .map(|out| {
                        String::from_utf8_lossy(&out.stdout)
                            .lines()
                            .any(|line| line.trim().replace('\\', "/").starts_with("odd/tasks/"))
                    })
                    .unwrap_or(false);
                if touches_odd {
                    crate::agent_mind::learning::sync_odd_learnings_for_workspace_dir(dir_path);
                }
            }
        }
        if dispatch_events {
            let _ = dispatch_routine_event_internal(kind, &payload, now, 0);
        }
    }
}

pub(super) fn is_session_open_routine(record: &Value) -> bool {
    if record
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        == Some("on_session_open")
    {
        return true;
    }
    if record
        .pointer("/trigger/type")
        .and_then(Value::as_str)
        .map(str::trim)
        == Some("on_session_open")
    {
        return true;
    }
    let Some(cad) = record.get("cadence") else {
        return false;
    };
    match cad.get("kind").and_then(Value::as_str).map(str::trim) {
        Some("on_session_open") => true,
        Some("event") => {
            cad.get("eventKind").and_then(Value::as_str).map(str::trim) == Some("on_session_open")
        }
        _ => false,
    }
}

pub(super) fn session_open_cooldown_key(routine_id: &str, workspace_id: Option<&str>) -> String {
    let scope = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("global");
    format!("{routine_id}::{scope}")
}

pub(super) fn routine_matches_workspace_scope(record: &Value, workspace_id: Option<&str>) -> bool {
    let Some(target_ws) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    match record
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => true,
        Some(rec_ws) => rec_ws == target_ws,
    }
}

pub(super) fn trigger_session_open_routines_with<E>(
    workspace_id: Option<&str>,
    now: i64,
    mut execute_fn: E,
) -> usize
where
    E: FnMut(&str, &str, &Value, &str, i64) -> RoutineResult<(String, String)>,
{
    let normalized_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let candidates: Vec<(String, String, String, Value)> = {
        let Ok(list) = routines().lock() else {
            return 0;
        };
        list.iter()
            .filter_map(|rec| {
                if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
                    return None;
                }
                if is_routine_expired(rec, now)
                    || !is_session_open_routine(rec)
                    || !routine_matches_workspace_scope(rec, normalized_ws)
                {
                    return None;
                }
                let aid = rec.get("agentId").and_then(Value::as_str)?.to_string();
                if !crate::agents::is_workspace_allowed_for_agent_places(
                    &aid,
                    normalized_ws,
                    rec.get("workspaceId").and_then(Value::as_str),
                ) {
                    return None;
                }
                let rid = rec.get("id").and_then(Value::as_str)?.to_string();
                let quota_held = rec
                    .get("quotaHoldUntilMs")
                    .and_then(Value::as_i64)
                    .is_some_and(|until| until > now);
                if !agent_allows_scheduling(&aid) || is_routine_currently_running(rec) || quota_held {
                    return None;
                }
                let cooldown_key = session_open_cooldown_key(&rid, normalized_ws);
                let persisted_last = rec.get("lastRunAtUnixMs").and_then(Value::as_i64);
                let (mem_last, other_scope_ran_in_session) = last_event_trigger_map()
                    .lock()
                    .ok()
                    .map(|m| {
                        let hit = m.get(&cooldown_key).copied();
                        let is_global_routine = rec
                            .get("workspaceId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .is_none();
                        let other = normalized_ws.is_some()
                            && is_global_routine
                            && hit.is_none()
                            && m.keys().any(|k| k.starts_with(&format!("{rid}::")));
                        (hit, other)
                    })
                    .unwrap_or((None, false));
                let effective_persisted = if other_scope_ran_in_session {
                    None
                } else {
                    persisted_last
                };
                let latest = match (effective_persisted, mem_last) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (a, b) => a.or(b),
                };
                if let Some(prev) = latest {
                    if now.saturating_sub(prev) < SESSION_OPEN_MIN_COOLDOWN_MS {
                        return None;
                    }
                }
                let mut exec_rec = rec.clone();
                if let Some(ws) = normalized_ws {
                    let has_ws = exec_rec
                        .get("workspaceId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty());
                    if !has_ws {
                        exec_rec["workspaceId"] = json!(ws);
                    }
                }
                Some((aid, rid, cooldown_key, exec_rec))
            })
            .collect()
    };

    let mut triggered = 0usize;
    for (agent_id, routine_id, cooldown_key, record) in candidates {
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.insert(cooldown_key, now);
        }
        if execute_fn(&agent_id, &routine_id, &record, "on_session_open", 0).is_ok() {
            triggered += 1;
        }
    }
    triggered
}

pub fn trigger_session_open_routines_for_workspace_at(
    workspace_id: Option<&str>,
    now: i64,
) -> usize {
    if !crate::persist::stores_initialized() {
        return 0;
    }
    trigger_session_open_routines_with(
        workspace_id,
        now,
        |agent_id, routine_id, record, trigger_kind, attempt| {
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                if !in_flight.insert(routine_id.to_string()) {
                    return Err(invalid("Routine already in flight."));
                }
            }
            match execute_routine_record_with_meta(
                agent_id,
                routine_id,
                record,
                trigger_kind,
                attempt,
            ) {
                Ok(res) => Ok(res),
                Err(err) => {
                    if let Ok(mut in_flight) = in_flight_routines().lock() {
                        in_flight.remove(routine_id);
                    }
                    Err(err)
                }
            }
        },
    )
}

pub fn trigger_session_open_routines_for_workspace(workspace_id: Option<&str>) -> usize {
    trigger_session_open_routines_for_workspace_at(workspace_id, now_ms())
}

pub fn trigger_session_open_routines_at(now: i64) -> usize {
    trigger_session_open_routines_for_workspace_at(None, now)
}

pub fn trigger_session_open_routines() -> usize {
    trigger_session_open_routines_at(now_ms())
}

pub fn ensure_starter_routine_for_posture(
    agent_id: &str,
    agent_name: &str,
    posture: &str,
    workspace_id: Option<&str>,
) {
    let aid = agent_id.trim();
    if aid.is_empty() || !crate::persist::stores_initialized() {
        return;
    }
    let clean_posture = posture.trim();
    if matches!(clean_posture, "proactive" | "autonomous") {
        let matched_template = crate::persist::get_agent_provenance(aid)
            .template_id
            .as_deref()
            .and_then(crate::agent_templates::find_agent_template)
            .or_else(|| {
                let clean_name = agent_name.trim();
                crate::agent_templates::AGENT_TEMPLATES.iter().find(|tpl| {
                    tpl.id == aid
                        || (!clean_name.is_empty() && tpl.name.eq_ignore_ascii_case(clean_name))
                })
            });
        if matched_template.is_some_and(|tpl| {
            !tpl.suggested_routines
                .iter()
                .any(|sr| sr.routine_mode == "look_around")
        }) {
            return;
        }
    }
    let resolved_ws: Value = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|raw| {
            if is_uuid(raw) {
                return Some(json!(raw));
            }
            let raw_path = Path::new(raw);
            let raw_canon = raw_path.canonicalize().ok();
            for ws in crate::persist::list_workspaces_snapshot() {
                if ws.id == raw || ws.display_name.eq_ignore_ascii_case(raw) {
                    return Some(json!(ws.id));
                }
                if let Some(mapped) = crate::persist::workspace_path(&ws.id) {
                    let mapped_pb = PathBuf::from(&mapped);
                    if mapped == raw
                        || raw_canon
                            .as_ref()
                            .zip(mapped_pb.canonicalize().ok())
                            .is_some_and(|(a, b)| a == &b)
                    {
                        return Some(json!(ws.id));
                    }
                }
            }
            None
        })
        .unwrap_or(Value::Null);

    let mut changed = false;
    {
        let Ok(mut list) = routines().lock() else {
            return;
        };
        if matches!(clean_posture, "proactive" | "autonomous") {
            let has_enabled_look_around = list.iter().any(|rec| {
                owned_by(rec, aid)
                    && rec.get("enabled").and_then(Value::as_bool) == Some(true)
                    && effective_routine_mode(rec) == "look_around"
            });
            if has_enabled_look_around {
                return;
            }
            let now = now_ms();
            if let Some(disabled_starter) = list.iter_mut().find(|rec| {
                owned_by(rec, aid)
                    && rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && rec.get("enabled").and_then(Value::as_bool) != Some(true)
            }) {
                disabled_starter["enabled"] = json!(true);
                disabled_starter["nextRunAtUnixMs"] =
                    json!(next_run_after(&disabled_starter["cadence"], now));
                if disabled_starter
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .is_none()
                    && !resolved_ws.is_null()
                {
                    disabled_starter["workspaceId"] = resolved_ws;
                }
                changed = true;
            } else if ensure_capacity(&list, aid).is_ok() {
                let clean_name = agent_name.trim();
                let base_title = if clean_name.is_empty() {
                    "Proactive Look-Around".to_string()
                } else {
                    format!("{clean_name} — Proactive Look-Around")
                };
                let mut candidate_name: String = base_title.chars().take(MAX_NAME_CHARS).collect();
                let mut suffix = 2usize;
                while ensure_name_free(&list, aid, &candidate_name, None).is_err() {
                    let tag = format!(" ({suffix})");
                    let head_len = MAX_NAME_CHARS.saturating_sub(tag.chars().count());
                    candidate_name =
                        format!("{}{tag}", base_title.chars().take(head_len).collect::<String>());
                    suffix += 1;
                }
                let cadence = json!({ "kind": "interval", "seconds": 3600 });
                let record = json!({
                    "id": Uuid::new_v4().to_string(),
                    "agentId": aid,
                    "name": candidate_name,
                    "prompt": "Perform a read-only look-around sweep of the workspace for open workspace specs or tasks, failing checks, hygiene issues, or actionable next steps. Check kite_memory(action=\"search_project\") before broad scans and track last inspected commits/items via kite_routine KV notepad (notepad_get/notepad_set). Keep existing pending suggestions accurate with kite_agent_suggest (update stale items, resolve completed work, or delete obsolete duplicates without dismiss), emit :::suggestion blocks for new concrete improvements, or reply HEARTBEAT_OK if nothing needs attention.",
                    "cadence": cadence,
                    "triggerType": "schedule",
                    "missedRunPolicy": "skip",
                    "maxRetries": 0,
                    "outputActions": ["notify_desktop"],
                    "notifyTeammateId": Value::Null,
                    "precheckCommand": Value::Null,
                    "precheckExpect": "zero",
                    "oneShot": false,
                    "deadlineUnixMs": Value::Null,
                    "routineMode": "look_around",
                    "backgroundPreset": Value::Null,
                    "isolationMode": "none",
                    "linkedSkillRefs": [],
                    "commitPolicy": "none",
                    "sensitiveApprovalPolicy": "inherit_strict",
                    "starterPosture": true,
                    "lastRunStatus": Value::Null,
                    "pendingApprovalItemId": Value::Null,
                    "enabled": true,
                    "author": "builder",
                    "workspaceId": resolved_ws,
                    "permissionMode": default_permission_mode_for_agent(Some(aid)),
                    "createdAtUnixMs": now,
                    "nextRunAtUnixMs": next_run_after(&cadence, now),
                    "lastRunAtUnixMs": Value::Null,
                    "lastRunThreadId": Value::Null,
                    "lastError": Value::Null
                });
                list.push(record);
                changed = true;
            }
        } else if clean_posture == "on_demand" {
            for rec in list.iter_mut() {
                if owned_by(rec, aid)
                    && rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && rec.get("enabled").and_then(Value::as_bool) == Some(true)
                {
                    rec["enabled"] = json!(false);
                    changed = true;
                }
            }
        }
    }
    if changed {
        persist();
    }
}

pub(super) fn enabled_or_active_routine_agent_ids() -> Vec<String> {
    let mut ids: HashSet<String> = active_routine_agent_ids();
    if let Ok(list) = routines().lock() {
        for rec in list.iter() {
            if rec.get("enabled").and_then(Value::as_bool) == Some(true) {
                if let Some(aid) = rec.get("agentId").and_then(Value::as_str).map(str::trim) {
                    if !aid.is_empty() {
                        ids.insert(aid.to_string());
                    }
                }
            }
        }
    }
    let mut sorted: Vec<String> = ids.into_iter().collect();
    sorted.sort();
    sorted
}

pub fn run_hourly_skill_curator_housekeeping_at(now: i64) -> usize {
    if crate::estop::is_estop_active() {
        return 0;
    }
    let prev = LAST_SKILL_CURATOR_HOUSEKEEPING_MS.load(Ordering::Relaxed);
    if prev > 0 && now.saturating_sub(prev) < MS_PER_HOUR {
        return 0;
    }
    let agents_to_curate = enabled_or_active_routine_agent_ids();
    if agents_to_curate.is_empty() {
        return 0;
    }
    if LAST_SKILL_CURATOR_HOUSEKEEPING_MS
        .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return 0;
    }
    let root = crate::agent_mind::agents_root();
    let mut ran = 0usize;
    for aid in agents_to_curate {
        if crate::estop::is_estop_active() {
            break;
        }
        let _ = crate::agent_mind::skills::run_agent_skill_curator_at(&root, &aid, false, false);
        ran += 1;
    }
    ran
}

pub fn start_routine_scheduler() {
    if SCHEDULER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // Wait briefly for initial_state() to finish loading stores before firing session-open routines.
        for _ in 0..50 {
            if crate::persist::stores_initialized() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if crate::persist::stores_initialized() {
            let startup_now = now_ms();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = trigger_session_open_routines_at(startup_now);
            })
            .await;
        }
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(
            ROUTINE_TICK_INTERVAL_SECS,
        ));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip the immediate startup tick so initial state loading finishes before evaluating due routines.
        interval.tick().await;
        loop {
            interval.tick().await;
            let now = now_ms();
            let _ = tokio::task::spawn_blocking(move || {
                let count = tick_due_routines_at(now);
                poll_workspace_git_events(now);
                poll_github_events(now);
                let _ = run_hourly_skill_curator_housekeeping_at(now);
                let _ = run_nightly_memory_consolidation_at(now);
                let _ = run_workspace_signal_backlog_seed_at(now);
                let _ = crate::plugin_runtime::scheduler::tick_scheduled_sidecars_at(now);
                count
            })
            .await;
        }
    });
}

