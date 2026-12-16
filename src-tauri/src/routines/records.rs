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
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

// Older records stored `author` as `{ "kind": "user" }`; the UI contract is "builder" | "agent".
pub(super) fn normalize_record(record: &Value) -> Value {
    let agent_authored = match record.get("author") {
        Some(Value::String(kind)) => kind == "agent",
        Some(Value::Object(object)) => object.get("kind").and_then(Value::as_str) == Some("agent"),
        _ => false,
    };
    let permission_mode = effective_permission_mode(record);
    let linked_skills = validate_linked_skill_refs(record.get("linkedSkillRefs")).unwrap_or_default();
    let precheck_expect = effective_precheck_expect(record).to_string();
    let missed_run_policy = effective_missed_run_policy(record).to_string();
    let missed_run_grace_secs = effective_missed_run_grace_secs(record);
    let node_id = effective_routine_node_id(record);
    let mut normalized = record.clone();
    if let Some(object) = normalized.as_object_mut() {
        object.insert(
            "author".to_string(),
            json!(if agent_authored { "agent" } else { "builder" }),
        );
        object.insert("permissionMode".to_string(), json!(permission_mode));
        object.insert("linkedSkillRefs".to_string(), json!(linked_skills));
        object.insert("precheckExpect".to_string(), json!(precheck_expect));
        object.insert("missedRunPolicy".to_string(), json!(missed_run_policy));
        object.insert(
            "missedRunGraceSecs".to_string(),
            json!(missed_run_grace_secs),
        );
        object.insert("nodeId".to_string(), json!(node_id));
        if effective_background_preset(record) == Some("commit_safety") {
            object.insert("isolationMode".to_string(), json!("none"));
            object.insert("commitPolicy".to_string(), json!("none"));
        } else if effective_background_preset(record) == Some("daily_commits") {
            object.insert("isolationMode".to_string(), json!("none"));
            if object
                .get("commitPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                object.insert("commitPolicy".to_string(), json!("local_only_guarded"));
            }
        }
    }
    normalized
}

// Optimistic concurrency token: a content hash of one agent's routines (64 lowercase hex characters).
pub(super) fn agent_revision(records: &[Value], agent_id: &str) -> String {
    let mut lines: Vec<String> = records
        .iter()
        .map(normalize_record)
        .filter(|record| record.get("agentId").and_then(Value::as_str) == Some(agent_id))
        .map(|record| record.to_string())
        .collect();
    lines.sort();
    let mut revision = String::with_capacity(64);
    for lane in 0u8..4 {
        let mut hasher = DefaultHasher::new();
        lane.hash(&mut hasher);
        agent_id.hash(&mut hasher);
        lines.hash(&mut hasher);
        revision.push_str(&format!("{:016x}", hasher.finish()));
    }
    revision
}

// Next scheduled time. Clock/cron cadences are evaluated in UTC: Studio has no local-calendar dependency.
pub(super) fn next_run_after(cadence: &Value, from_ms: i64) -> i64 {
    match cadence.get("kind").and_then(Value::as_str) {
        Some("interval") => {
            let seconds = cadence.get("seconds").and_then(Value::as_f64).unwrap_or(3600.0);
            return from_ms.saturating_add((seconds * 1000.0).round() as i64);
        }
        Some("cron") => {
            let expr = cadence
                .get("expr")
                .and_then(Value::as_str)
                .unwrap_or("0 * * * *");
            return next_cron_after(expr, from_ms);
        }
        Some("event" | "on_session_open") => {
            return from_ms.saturating_add(MS_PER_DAY * 365);
        }
        _ => {}
    }
    let hour = cadence.get("hour").and_then(Value::as_i64).unwrap_or(0);
    let minute = cadence.get("minute").and_then(Value::as_i64).unwrap_or(0);
    let weekdays: Option<Vec<i64>> = cadence
        .get("weekdays")
        .and_then(Value::as_array)
        .map(|days| days.iter().filter_map(Value::as_i64).collect());
    let first_day = from_ms.div_euclid(MS_PER_DAY);
    for offset in 0..=8 {
        let day = first_day + offset;
        let candidate = day * MS_PER_DAY + hour * MS_PER_HOUR + minute * MS_PER_MINUTE;
        // 1970-01-01 was a Thursday; weekdays use the cadence contract (1 = Sunday ... 7 = Saturday).
        let weekday = (day + 4).rem_euclid(7) + 1;
        let allowed = weekdays.as_ref().map_or(true, |days| days.contains(&weekday));
        if candidate > from_ms && allowed {
            return candidate;
        }
    }
    from_ms.saturating_add(MS_PER_DAY)
}

// Map all 7 supported agent engines (and aliases) onto their chat provider.
pub(super) fn chat_provider_for_engine(engine: &str) -> Option<&'static str> {
    match engine.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => Some("claude"),
        "codex" => Some("codex"),
        "cursor" | "cursor-agent" => Some("cursor"),
        "grok" => Some("grok"),
        "opencode" | "open-code" => Some("opencode"),
        "antigravity" | "agy" => Some("antigravity"),
        "gemini" => Some("gemini"),
        _ => None,
    }
}

pub(super) fn owned_by(record: &Value, agent_id: &str) -> bool {
    record.get("agentId").and_then(Value::as_str) == Some(agent_id)
}

pub(super) fn is_routine(record: &Value, agent_id: &str, routine_id: &str) -> bool {
    owned_by(record, agent_id) && record.get("id").and_then(Value::as_str) == Some(routine_id)
}

pub(super) fn ensure_revision(list: &[Value], agent_id: &str, expected: &str) -> RoutineResult<()> {
    if agent_revision(list, agent_id) == expected {
        return Ok(());
    }
    Err(RoutineCommandError::new(
        "routine_conflict",
        "These routines changed. Reload them before saving again.",
    ))
}

pub(super) fn ensure_name_free(
    list: &[Value],
    agent_id: &str,
    name: &str,
    except_id: Option<&str>,
) -> RoutineResult<()> {
    let wanted = name.to_lowercase();
    let taken = list.iter().any(|record| {
        owned_by(record, agent_id)
            && record.get("id").and_then(Value::as_str) != except_id
            && record
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(|existing| existing.to_lowercase() == wanted)
    });
    if taken {
        return Err(RoutineCommandError::new(
            "routine_duplicate_name",
            "This agent already has a routine with that name.",
        ));
    }
    Ok(())
}

pub(super) fn ensure_capacity(list: &[Value], agent_id: &str) -> RoutineResult<()> {
    if list.len() >= MAX_ROUTINES_TOTAL {
        return Err(RoutineCommandError::new(
            "routine_total_limit",
            "Kite Code already stores the maximum number of routines.",
        ));
    }
    if list.iter().filter(|record| owned_by(record, agent_id)).count() >= MAX_ROUTINES_PER_AGENT {
        return Err(RoutineCommandError::new(
            "routine_limit",
            "This agent already has 20 routines. Pause or remove one first.",
        ));
    }
    Ok(())
}

pub(super) fn agent_exists(agent_id: &str) -> bool {
    agents().lock().unwrap().iter().any(|agent| agent.id == agent_id)
}

pub fn routine_collection_snapshot() -> Value {
    let mut owner_ids: Vec<String> = agents()
        .lock()
        .unwrap()
        .iter()
        .map(|agent| agent.id.clone())
        .collect();
    let records: Vec<Value> = routines()
        .lock()
        .unwrap()
        .iter()
        .map(normalize_record)
        .collect();
    for record in &records {
        if let Some(owner) = record.get("agentId").and_then(Value::as_str) {
            if !owner_ids.iter().any(|id| id == owner) {
                owner_ids.push(owner.to_string());
            }
        }
    }
    let agent_revisions: Vec<Value> = owner_ids
        .iter()
        .map(|id| json!({ "agentId": id, "revision": agent_revision(&records, id) }))
        .collect();
    json!({
        "schemaVersion": SCHEMA_VERSION,
        "routines": records,
        "agentRevisions": agent_revisions,
        "runNowAvailability": { "available": true, "reason": "" }
    })
}

pub(super) fn reserve_run_request(request_id: &str, routine_id: &str) -> RoutineResult<Option<String>> {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    if let Some(existing) = requests.iter().find(|item| item.id == request_id) {
        if existing.routine_id != routine_id {
            return Err(invalid("The routine run request identifier is already in use."));
        }
        return match &existing.thread_id {
            Some(thread_id) => Ok(Some(thread_id.clone())),
            None => Err(RoutineCommandError::new(
                "routine_run_pending",
                "That routine run is already starting.",
            )),
        };
    }
    requests.push(RunRequest {
        id: request_id.to_string(),
        routine_id: routine_id.to_string(),
        thread_id: None,
    });
    if requests.len() > MAX_REMEMBERED_RUN_REQUESTS {
        requests.remove(0);
    }
    Ok(None)
}

pub(super) fn complete_run_request(request_id: &str, routine_id: &str, thread_id: &str) {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    if let Some(item) = requests.iter_mut().find(|item| item.id == request_id) {
        item.thread_id = Some(thread_id.to_string());
        return;
    }
    requests.push(RunRequest {
        id: request_id.to_string(),
        routine_id: routine_id.to_string(),
        thread_id: Some(thread_id.to_string()),
    });
}

pub(super) fn release_run_request(request_id: &str) {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    requests.retain(|item| !(item.id == request_id && item.thread_id.is_none()));
}

